import { createApp, requestSingleInstance, type AppHandle, type ScreenInfo } from "@tarve/core";
import appIcon from "../assets/icon.png";
import { config, followsAppColor, onConfigSaved, reservesSpace, saveConfig } from "./config";
import { startAutoHide } from "./dock/auto-hide";
import { DOCK_TITLE, DockView } from "./dock/Dock";
import { dockUi } from "./dock/state";
import { surfaceChanged } from "./dock/surfaces";
import { setGalleryOpener } from "./dock/widget-menu";
import { GALLERY_TITLE, GalleryView, PREVIEW_PREFIX, setGalleryPage, type GalleryPage } from "./gallery/Gallery";
import { setRestarter, t } from "./i18n";
import { chartPanelOpen, initChartPanel } from "./menu/chart-panel";
import { glyph, initDockMenu, menuOpen, showDockMenu } from "./menu/dock-menu";
import { initDragGhost } from "./menu/drag-ghost";
import { initHoverTip } from "./menu/hover-tip";
import { initMediaFlyout, mediaFlyoutOpen } from "./menu/media-flyout";
import { hidePeek, initWidgetPeek, peekOpen } from "./menu/widget-peek";
import { hidePreview, initWindowPreview, previewOpen } from "./menu/window-preview";
import { DockWindow } from "./native/dock-window";
import { holdProcessMutex, waitForProcessExit, windowProcess } from "./native/process-wait";
import { HSHELL, onShellEvent, startShellEvents } from "./native/shell-events";
import { setDockScale } from "./native/shell-icon";
import { explorerTray, showOwnWindowOnTaskbar, windowExists } from "./native/win32";
import { probeEvents } from "./runtime/perf-probe";
import { run, sleep } from "./runtime/proc";
import { watchAppColor } from "./services/app-color";
import { migrateAutostart, readAutostart, setAutostart } from "./services/autostart";
import { exitApp } from "./services/exit";
import { dockAlign, dockEdge, dockVertical, onTaskbarPrefsChange, watchTaskbarPrefs } from "./services/taskbar-prefs";
import { checkNow, restartToUpdate, startUpdater, updateNow, updater } from "./services/updater";
import { clearFlashing, launch, markFlashing, noteForeground, scheduleRefresh, windowGone, windowShown } from "./services/windows";
import { stripOverlapPx, ui } from "./theme";
import "./widgets/builtin";
import { disposeWidget, setWidgetApp } from "./widgets/host";
import { dockRoom } from "./widgets/magnify";
import { allWidgets } from "./widgets/registry";
// A stray network error (e.g. ECONNRESET from a widget's fetch) must not take the whole dock down.
process.on("unhandledRejection", (error) => console.error("[unhandledRejection]", error));
process.on("uncaughtException", (error) => console.error("[uncaughtException]", error));

// Command-line jobs the installer runs (package.json tarve.installer), then exit:
//   --autostart on|off  the "start with Windows" entry
//   --quit              close a running dock (before installing over it or uninstalling)
const argv = process.argv.slice(2);
if (argv.includes("--autostart")) {
  const on = argv[argv.indexOf("--autostart") + 1] !== "off";
  await setAutostart(on);
  exitApp(0);
}

// One dock per user: a second launch (exe or bun start) is handed to the running one.
// requestSingleInstance waits up to ~10 s for a previous dock that is still quitting, then rejects
// when it can neither reach nor become the first instance: this process then exits.
const claimInstance = () =>
  requestSingleInstance({ id: "WindowsBar.Dock" }).catch((error: unknown) => {
    console.error("[instance]", error);
    return null;
  });
/**
 * Held by every dock process until it ends. Tarve lets the instance go as the app closes, while the
 * process still gives the strip, Explorer's taskbar and the tray back for a few seconds: a dock
 * started then waits for it (two tray hosts at once forward each tray message to each other, each
 * until its 2 s timeout, and both hang), and so does `--quit`, which installers follow with file
 * writes.
 */
const DOCK_MUTEX = "Local\\WindowsBar.Dock";
function holdDock() {
  if (!holdProcessMutex(DOCK_MUTEX, 15_000)) console.error("[instance] the previous dock did not end in 15 s");
}
// Started again by a dock that was closing when this launch reached it: wait until it is gone.
const after = argv.indexOf("--after");
if (after >= 0) waitForProcessExit(Number(argv[after + 1]), 15_000);
// Its process is let go a few ms after its mutex, and only then are its files free to replace.
const quitting = argv.includes("--quit") ? windowProcess(DOCK_TITLE) : 0;
let instance = await claimInstance();
if (argv.includes("--quit")) {
  // The running dock got "--quit" and closes: return once its process has ended.
  instance?.release();
  holdDock();
  waitForProcessExit(quitting, 15_000);
  exitApp(0);
}
// A dock that is quitting can still answer on its pipe (its window already gone): then it is not
// a running dock to hand over to, so ask again until it has let the pipe go.
for (let i = 0; instance && !instance.primary && !windowExists(DOCK_TITLE) && i < 6; i++) {
  await sleep(700);
  instance = await claimInstance();
}
if (!instance?.primary) exitApp(instance ? 0 : 1);
const primary = instance;
holdDock();

let dockWindow: DockWindow | undefined;
let pendingSize: [number, number] | undefined;
let entranceTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The dock shows itself once its size and place stop changing at start (the widgets, the app list
 * and the AppBar settle within a few frames), with 1.5 s at most; until then it draws nothing.
 */
function settleEntrance() {
  if (dockUi.shown || !dockWindow) return;
  clearTimeout(entranceTimer);
  entranceTimer = setTimeout(() => (dockUi.shown = true), 160);
}
let gallery: AppHandle | undefined;

// The settings/widgets window is listed on the dock while it is open, like any app.
showOwnWindowOnTaskbar(GALLERY_TITLE);

function openGallery(page: GalleryPage = "widgets") {
  setGalleryPage(page);
  if (gallery) {
    gallery.activate();
    return;
  }
  dockUi.editing = true;
  surfaceChanged();
  gallery = app.openWindow(GalleryView, { id: "gallery", closeBehavior: "exit" });
  gallery.ready.then(() => gallery?.activate());
  gallery.closed.then(() => {
    gallery = undefined;
    dockUi.editing = false;
    surfaceChanged();
    for (const w of allWidgets()) disposeWidget(PREVIEW_PREFIX + w.type);
  });
}

function openSettings() {
  openGallery("settings");
}

/** Right-click on the bar itself, outside any widget. */
function openBarMenu() {
  hidePreview(true);
  hidePeek();
  const full = config.mode === "full";
  showDockMenu({
    title: "WindowsBar",
    subtitle: full ? t("app.fullBar") : t("app.floatingDock"),
    sections: [
      [
        { label: t("app.barSettings"), icon: "settings", onSelect: openSettings },
        { label: "Widgets…", icon: glyph.grid, onSelect: () => openGallery() },
      ],
      [
        {
          label: full ? t("app.useFloatingDock") : t("app.useFullBar"),
          icon: glyph.bar,
          onSelect: () => {
            config.mode = full ? "floating" : "full";
            saveConfig();
          },
        },
        {
          label: config.hoverPreview ? t("app.turnOffWindowPreviews") : t("app.turnOnWindowPreviews"),
          icon: glyph.eye,
          onSelect: () => {
            config.hoverPreview = !config.hoverPreview;
            saveConfig();
          },
        },
      ],
      [
        { label: t("app.windowsTaskbarSettings"), icon: "settings", onSelect: () => launch("ms-settings:taskbar") },
        { label: t("app.taskManager"), icon: glyph.activity, onSelect: () => launch("taskmgr.exe") },
      ],
      [{ label: t("app.quitWindowsbar"), icon: "x", danger: true, onSelect: quit }],
    ],
  });
}

const app = createApp(
  () => (
    <DockView
      onContextMenu={openBarMenu}
      onSize={(width, height) => {
        if (dockWindow) dockWindow.setContentSize(width, height);
        else pendingSize = [width, height];
        settleEntrance();
      }}
    />
  ),
  {
    // GPU (D3D11): the CPU renderer cost ~4x more CPU while animating; see docs/performance.md.
    renderer: "auto",
    // Frames at the display's refresh rate, as Windows draws its own UI; Tarve's default of 60 fps
    // stepped every hover, press and slide on a 120/240 Hz screen (docs/performance.md). The popups
    // opened with app.openWindow inherit it.
    maxFps: null,
    // The button and Shift/Ctrl of each press: the taskbar's modified clicks on app buttons (apps.tsx).
    pointerEvents: true,
    appIdentity: { id: "WindowsBar.Dock", name: "WindowsBar", icon: appIcon },
    icon: appIcon,
    closeBehavior: "exit",
    onError: ({ error, source }) => console.error(`[${source}]`, error),
  },
);
setWidgetApp(app);
// The app can close at any point of the start below (`--quit` as its window appears): what is left
// of the start then fails on the closed app, so the taskbar is given back and the dock exits here.
const shutdown = app.closed.then(() => {
  const dock = dockWindow;
  if (!dock) exitApp(0);
  dock.dispose();
  // Explorer hides its taskbar again a moment after the restore (see settleTaskbar).
  return dock.settleTaskbar().finally(() => exitApp(0));
});
/**
 * Closing: a launch that reaches this dock now (`WindowsBar.exe --quit` and a new start right after,
 * as an update or a rebuild does) is answered, so the new process exits as handed over, yet this
 * dock can no longer open anything and the user is left with no dock. That launch is started again
 * at once, told to wait for this process to end (`--after <pid>`) before it claims the instance.
 */
let closing = false;
let relaunched = false;
function quit() {
  closing = true;
  app.close();
}
function relaunch(args: string[]) {
  if (relaunched) return;
  relaunched = true;
  const exe = process.execPath;
  const script = /\\(?:bun|node|tjs)(\.exe)?$/i.test(exe) && process.argv[1] ? [process.argv[1]] : [];
  run([exe, ...script, ...args.filter((arg, i) => arg !== "--after" && args[i - 1] !== "--after"), "--after", String(process.pid)]);
}
setRestarter(() => {
  relaunch([]);
  quit();
});
primary.onSecondInstance(({ args }) => {
  if (args.includes("--quit")) quit();
  else if (closing) relaunch(args);
  else if (args.includes("--settings")) openSettings();
  else if (args.includes("--update")) void updateNow();
  else openGallery();
});
// The registry is the truth for "start with Windows" (the user may have changed it elsewhere).
void migrateAutostart().then(readAutostart).then((on) => {
  if (config.autostart !== on) config.autostart = on;
});
setGalleryOpener(() => openGallery());

await app.ready;
probeEvents("dock", app);

// The dock lays itself on the primary display (DockWindow.layout): it snaps to that display's
// pixels and reads its icons at them. A new scale gives the strip another overlap (stripOverlapPx);
// a window not attached yet reads its options then.
const followScale = (screens: readonly ScreenInfo[]) => {
  const primary = screens.find((s) => s.primary);
  if (primary && setDockScale(primary.scale) && dockWindow) applyNative();
};
void app.screens().then(({ screens }) => followScale(screens));
app.onScreensChange(followScale);

watchTaskbarPrefs();
/**
 * Covers the 1–2 px frame line of the app above the strip. Constant while the strip is on, also
 * while no colour is known yet, so the dock never shifts when the colour comes and goes.
 */
export const stripOverlap = () => (followsAppColor() && dockEdge() === "bottom" ? stripOverlapPx() : 0);

const nativeOptions = () => ({
  mode: config.mode,
  align: dockAlign(),
  reserveSpace: reservesSpace(),
  hideNativeTaskbar: config.hideNativeTaskbar,
  bottomMargin: config.bottomMargin,
  barHeight: ui.dock.height,
  stripOverlap: stripOverlap(),
  edge: dockEdge(),
});
// The foreground window's moves, coalesced: at most one check per 50 ms, and always one after the
// last move, so the final size of an F11 or a game switching to full screen is never missed.
let moveTimer: ReturnType<typeof setTimeout> | undefined;
let movePending = false;
// One more check once the moves have settled: an app going full screen from maximized (Tauri,
// Electron) may drop its title bar after its last move, and a style change sends no event.
let settleTimer: ReturnType<typeof setTimeout> | undefined;
const onForegroundMoved = () => {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => dockWindow?.checkFullscreen(), 300);
  if (moveTimer) {
    movePending = true;
    return;
  }
  dockWindow?.checkFullscreen();
  moveTimer = setTimeout(() => {
    moveTimer = undefined;
    if (!movePending) return;
    movePending = false;
    onForegroundMoved();
  }, 50);
};
// Shell events: full-screen notices, window lifecycle, attention requests. No polling needed.
startShellEvents((event) => {
  if (event.type === "fullscreen") return dockWindow?.checkFullscreen();
  if (event.type === "moved") return onForegroundMoved();
  if (event.type === "foreground") {
    dockWindow?.checkFullscreen();
    noteForeground(event.hwnd);
    clearFlashing(event.hwnd);
    return scheduleRefresh();
  }
  if (event.type === "windowState") return scheduleRefresh();
  if (event.type !== "shell") return;
  switch (event.code) {
    case HSHELL.FLASH:
      return markFlashing(event.hwnd);
    case HSHELL.WINDOWACTIVATED:
    case HSHELL.RUDEAPPACTIVATED:
      clearFlashing(event.hwnd);
      dockWindow?.checkFullscreen();
      return scheduleRefresh();
    case HSHELL.WINDOWCREATED:
      return windowShown(event.hwnd);
    case HSHELL.WINDOWDESTROYED:
      return windowGone(event.hwnd);
    case HSHELL.REDRAW:
      return scheduleRefresh();
  }
});

// Started at logon (a Task Scheduler task, services/autostart.ts), the dock can be up before
// Explorer's taskbar exists: it has nothing to hide or take the place of yet. Wait for Explorer to
// announce it (TaskbarCreated, see shell-events.ts); 30 s at most, for a PC without Explorer's shell.
if (!explorerTray()) {
  await new Promise<void>((resolve) => {
    const done = () => {
      off();
      clearTimeout(giveUp);
      resolve();
    };
    const off = onShellEvent((event) => {
      if (event.type === "explorerRestarted" && explorerTray()) done();
    });
    const giveUp = setTimeout(done, 30_000);
    if (explorerTray()) done();
  });
}
// Settings changed in the gallery (saved) or in Windows (taskbar alignment, height) apply to the
// native window right away; nothing is polled.
let applied = JSON.stringify(nativeOptions());
const applyNative = () => {
  const next = JSON.stringify(nativeOptions());
  if (next === applied) return;
  applied = next;
  dockWindow?.update(nativeOptions());
};
dockWindow = DockWindow.attach(app, nativeOptions());
// Started (or restarted by an update) under a full-screen app: no shell event comes until it changes.
dockWindow.checkFullscreen();
// The logical length of the dock's edge of its monitor, the primary one (DockWindow.layout): its
// width, or height on a side edge, the room the dock may take.
const followScreen = () =>
  void app.screens().then(({ screens }) => {
    const screen = screens.find((s) => s.primary);
    const width = screen ? (dockVertical() ? screen.height : screen.width) / screen.scale : 0;
    if (width && Math.abs(dockRoom.screen - width) > 0.5) dockRoom.screen = width;
  });
followScreen();
app.onScreensChange(followScreen);
if (pendingSize) dockWindow.setContentSize(...pendingSize);
settleEntrance();
setTimeout(() => (dockUi.shown = true), 1500);
watchAppColor(
  () => DockWindow.handle(),
  followsAppColor,
  () => previewOpen() || menuOpen() || mediaFlyoutOpen(),
);
startAutoHide(app, () => dockWindow, () => previewOpen() || menuOpen() || mediaFlyoutOpen() || peekOpen() || chartPanelOpen());
await initDockMenu(app);
await initWindowPreview(app);
await initHoverTip(app);
await initDragGhost(app);
await initWidgetPeek(app);
await initMediaFlyout(app);
await initChartPanel(app);

onConfigSaved(applyNative);
onTaskbarPrefsChange(applyNative);
// A new edge turns the room along it from the screen's width to its height or back.
onTaskbarPrefsChange(followScreen);

app.tray({
  tooltip: "WindowsBar",
  onClick: () => openGallery(),
  menu: [
    { id: "settings", label: t("app.settings"), onSelect: openSettings },
    { id: "widgets", label: "Widgets…", onSelect: () => openGallery() },
    { id: "update", label: t("app.checkForUpdates"), onSelect: () => (updater.status === "ready" ? restartToUpdate() : void checkNow()) },
    { type: "separator" },
    { id: "quit", label: t("app.quit"), onSelect: quit },
  ],
});

if (process.argv.includes("--widgets")) openGallery();
if (process.argv.includes("--settings")) openSettings();

startUpdater();

await shutdown;
