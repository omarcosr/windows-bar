// First: errors.log hears console.error and uncaught errors from here on, the config's load errors included.
import { appLoaded, maskSecrets } from "./services/error-log";
import { createApp, requestSingleInstance, toRaw, type AppHandle, type ScreenInfo, type SingleInstance } from "@tarve/core";
import appIcon from "../assets/icon.png";
import { barWidgets, config, configFromMain, followsAppColor, onConfigSaved, reservesSpace, saveConfig, sealPlainSecrets } from "./config";
import { startAutoHide } from "./dock/auto-hide";
import { DOCK_TITLE, DockView } from "./dock/Dock";
import { dockUi, placeTrayOverDock } from "./dock/state";
import { surfaceChanged } from "./dock/surfaces";
import { setGalleryOpener } from "./dock/widget-menu";
import { initGlass } from "./glass/glass-window";
import { initWave, waveRise } from "./dock/wave-window";
import { initCover } from "./glass/cover";
import { GALLERY_TITLE, GalleryView, PREVIEW_PREFIX, followGallerySight, galleryTarget, openGalleryAt, prepareGallery, releaseGallery, setGalleryWindow, type GalleryPage } from "./gallery/Gallery";
import { setRestarter, t } from "./i18n";
import { initChartPanel } from "./menu/chart-panel";
import { initColorPicker, pickingColor } from "./menu/color-picker";
import { glyph, initDockMenu, showDockMenu } from "./menu/dock-menu";
import { initDragGhost } from "./menu/drag-ghost";
import { initHoverTip } from "./menu/hover-tip";
import { initMediaFlyout } from "./menu/media-flyout";
import { onScreen } from "./menu/on-screen";
import { initPanels } from "./menu/panel";
import { hidePeek, initWidgetPeek } from "./menu/widget-peek";
import { prepareHome } from "./panels/home";
import { prepareQuick } from "./panels/quick";
import { prepareDisks } from "./panels/disks";
import { hidePreview, initWindowPreview } from "./menu/window-preview";
import { DockWindow } from "./native/dock-window";
import { forgetPointerOnLeave, wheelAtPointer } from "./native/pointer-return";
import { watchHoverBlocks } from "./menu/hover-blocks";
import { labelTask } from "./native/ffi";
import { waitForProcessExit, windowProcesses } from "./native/process-wait";
import { HSHELL, onShellEvent, startShellEvents } from "./native/shell-events";
import { setDockScale } from "./native/shell-icon";
import { explorerTray, refreshRate, showOwnWindowOnTaskbar } from "./native/win32";
import { barScreen, mainBar, type BarDisplay } from "./runtime/bar";
import { onMainMessage, onQuitFromMain, tellMain } from "./runtime/bar-channel";
import { endBars, onBarMessage, onBarWindow, onDisplayBar, startBars, tellBars } from "./runtime/bar-processes";
import { probeEvents } from "./runtime/perf-probe";
import { ownCommand, run } from "./runtime/proc";
import { watchAppColor } from "./services/app-color";
import { migrateAutostart, readAutostart, setAutostart } from "./services/autostart";
import { exitApp } from "./services/exit";
import { releaseTrayIcon } from "./services/taskbar-host";
import { watchStalls } from "./services/stall-log";
import { dockAlign, dockEdge, dockVertical, onTaskbarPrefsChange, taskbarPrefs, watchTaskbarPrefs } from "./services/taskbar-prefs";
import { checkNow, restartToUpdate, startUpdater, updateNow, updater, updateStarted } from "./services/updater";
import { clearFlashing, launch, markFlashing, noteForeground, scheduleRefresh, setBarDisplays, windowGone, windowShown } from "./services/windows";
import { ui, windowOverlapPx } from "./theme";
import "./widgets/builtin";
import { disposeWidget, setWidgetApp } from "./widgets/host";
import { dockRoom } from "./widgets/magnify";
import { allWidgets, getWidget } from "./widgets/registry";
import { confirmTyped } from "./widgets/settings";
// A stray network error (e.g. ECONNRESET from a widget's fetch) must not take the whole dock down.
appLoaded();
/** The widgets placed on every bar: the main one's and the other displays'. */
const placedWidgets = () => [...config.widgets, ...(config.secondaryWidgets ?? [])];
// A widget's secret as typed, wherever an error carries it (a secret iCal link, a key in a URL's path).
maskSecrets(() => placedWidgets().flatMap((w) => (getWidget(w.type)?.settings ?? []).flatMap((s) => (s.kind === "text" && s.secret ? [w.config[s.key]] : []))));

// Command-line jobs the installer runs (package.json tarve.installer), then exit:
//   --autostart on|off  the "start with Windows" entry
//   --quit              close a running dock (before installing over it or uninstalling)
const argv = process.argv.slice(2);
if (argv.includes("--autostart")) {
  const on = argv[argv.indexOf("--autostart") + 1] !== "off";
  // Always 0: any other code makes Tarve reject the installed update pack as one that failed to start,
  // and stops the uninstaller.
  await setAutostart(on).catch((error: unknown) => console.error("[autostart]", error));
  exitApp(0);
}

// One dock per user: a second launch (exe or bun start) is handed to the running one. A closing
// dock keeps the instance until its process ends (holdUntilExit), as it still gives the strip,
// Explorer's taskbar and the tray back for a few seconds: a launch then waits for it (two tray hosts
// at once forward each tray message to each other, each until its 2 s timeout, and both hang), up
// to ~10 s, then rejects: this process then exits. The bars of the other displays are its own
// processes (runtime/bar-processes.ts): they claim nothing, and start once they have its settings.
const claimInstance = () =>
  requestSingleInstance({ id: "WindowsBar.Dock", holdUntilExit: true }).catch((error: unknown) => {
    console.error("[instance]", error);
    return null;
  });
let primary: SingleInstance | undefined;
if (mainBar) {
  // The instance is let go as the dock's process starts exiting; the process ends a moment later, once
  // the other displays' bars have ended, and only then are its files free to replace. Each bar has a
  // window of that title: waiting for all of them is waiting for that process.
  const quitting = argv.includes("--quit") ? windowProcesses(DOCK_TITLE) : [];
  let instance = await claimInstance();
  if (argv.includes("--quit")) {
    // The running dock got "--quit" and closes: asking again waits until its process has ended, as
    // installers write files right after this returns.
    if (instance && !instance.primary) instance = await claimInstance();
    instance?.release();
    const end = Date.now() + 15_000;
    for (const pid of quitting) waitForProcessExit(pid, Math.max(0, end - Date.now()));
    exitApp(0);
  }
  if (!instance?.primary) exitApp(instance ? 0 : 1);
  primary = instance;
} else await configFromMain();
watchStalls();
sealPlainSecrets();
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
/** Samples per pixel of the GPU windows: without them the corners of gradient fills, borders and clips come out as steps. */
const MSAA = 8;
let gallery: AppHandle | undefined;

// The settings/widgets window is listed on the dock while it is open, like any app.
if (mainBar) showOwnWindowOnTaskbar(GALLERY_TITLE);

/** Opens the settings window, or brings it to the front: in the main bar, once openGalleryAt has set where. */
function showGallery() {
  if (gallery) {
    gallery.activate();
    return;
  }
  surfaceChanged();
  prepareGallery();
  gallery = app.openWindow(GalleryView, { id: "gallery", msaa: MSAA, closeBehavior: "exit", pointerEvents: true });
  wheelAtPointer(gallery);
  const unfollow = followGallerySight(gallery);
  gallery.ready.then(() => gallery?.activate());
  gallery.closed.then(() => {
    gallery = undefined;
    unfollow();
    if (confirmTyped(placedWidgets().map((w) => w.config))) saveConfig();
    dockUi.editing = false;
    surfaceChanged();
    for (const w of allWidgets()) disposeWidget(PREVIEW_PREFIX + w.type);
    releaseGallery();
  });
}
setGalleryWindow(showGallery);

/** Opens the settings window on `page`, at a placed widget's options; in another bar, the main bar's window. */
function openGallery(page: GalleryPage = "placed", widget?: string) {
  openGalleryAt({ page, widget });
}

function openSettings(page: GalleryPage = "appearance") {
  openGallery(page);
}

if (mainBar) {
  // The gallery sets dockUi.editing as its pages change: the other bars show their edit controls with this one's.
  const state = toRaw(dockUi);
  let editing = state.editing;
  Object.defineProperty(state, "editing", {
    enumerable: true,
    configurable: true,
    get: () => editing,
    set: (on: boolean) => {
      if (on === editing) return;
      editing = on;
      tellBars({ type: "editing", on });
    },
  });
} else {
  onMainMessage((message) => {
    if (message.type === "editing") dockUi.editing = message.on;
  });
}

/**
 * Right-click on the bar itself, outside any widget: Task Manager and the bar's settings, as on the
 * Windows 11 taskbar. Options live in the settings app; quitting is on the tray icon's menu.
 */
function openBarMenu() {
  hidePreview(true);
  hidePeek();
  showDockMenu({
    dismissOnly: true,
    sections: [
      [
        { label: t("app.taskManager"), icon: glyph.activity, onSelect: () => launch("taskmgr.exe") },
        { label: t("app.barSettings"), icon: "settings", onSelect: () => openSettings() },
      ],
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
    msaa: MSAA,
    // Frames at the display's refresh rate, as Windows draws its own UI; Tarve's default of 60 fps
    // stepped every hover, press and slide on a 120/240 Hz screen (docs/performance.md). The popups
    // opened with app.openWindow inherit it.
    maxFps: null,
    // The button and Shift/Ctrl of each press: the taskbar's modified clicks on app buttons (widgets/builtin/apps/presses.ts).
    pointerEvents: true,
    // The view follows the stores alone: hover and pointer handlers fire on every move over the
    // dock, and each render runs the whole dock. The popups opened with app.openWindow inherit it.
    renderAfterHandlers: false,
    appIdentity: { id: "WindowsBar.Dock", name: "WindowsBar", icon: appIcon },
    icon: appIcon,
    closeBehavior: "exit",
    onError: ({ error, source }) => console.error(`[${source}]`, error),
  },
);
setWidgetApp(app);
/**
 * Every window of the process is drawn on one thread, and Windows asks the front one first: a dock
 * that draws each frame of a 240 Hz display leaves none to its popups, its glass and the settings
 * window until its animation ends. Every other frame is theirs.
 */
function pace() {
  const hz = refreshRate();
  app.setMaxFps(hz > 120 ? hz / 2 : null);
}
pace();
app.onScreensChange(pace);
/**
 * Closing: a launch that reaches this dock before its app has closed is still answered, so the new
 * process exits as handed over, yet this dock can no longer open anything and the user is left with
 * no dock. That launch is started again once the app has closed: launches are turned away from then
 * on, so it waits for this process to end.
 */
let closing = false;
let relaunchArgs: string[] | undefined;
let appClosed = false;
/** The start ran to its end (updateStarted): a close from then on is no failed start. */
let started = false;
/** Windows ends the session: the close that may come with it was asked for, as a quit. */
let sessionEnding = false;
onShellEvent((event) => {
  if (event.type !== "sessionEnd") return;
  sessionEnding = true;
  // Windows ends every bar now: none is started again.
  void endBars();
});
// The app can close at any point of the start below (`--quit` as its window appears, its window
// lost): the start stops at its next step (step), the taskbar is given back and the dock exits here.
// With 0 only for a close that was asked for or came once the start had ended: an update on trial
// that exits otherwise (its window lost, Tarve's start failing) is rolled back, not kept.
const shutdown = app.closed.then(async () => {
  appClosed = true;
  const code = closing || sessionEnding || started ? 0 : 1;
  if (relaunchArgs) relaunch(relaunchArgs);
  // The other displays' bars end before this process does: its files are free to replace once it has.
  const barsEnded = endBars();
  const dock = dockWindow;
  if (!dock) {
    await barsEnded;
    exitApp(code);
  }
  dock.dispose();
  // Explorer may hide its taskbar again a moment after the restore (see DockWindow.settleTaskbar).
  return Promise.all([dock.settleTaskbar(), barsEnded]).finally(() => exitApp(code));
});
/** What a step of the start gives once the app is closing: it never settles, so the start goes no further. */
const stopped = new Promise<never>(() => {});
/**
 * One step of the start below. None runs once the app is closing (a quit or restart, its window
 * lost), and one under way ends the start there; what it throws because of the close is no error.
 * A step that fails while the app stays open is a failed start, reported as an uncaught error.
 */
async function step<T>(run: () => T | PromiseLike<T>): Promise<T> {
  if (closing || appClosed) return stopped;
  try {
    const value = await run();
    if (!closing && !appClosed) return value;
  } catch (error) {
    // Tarve turns the window's requests away and settles app.closed in one call: by the next task
    // shutdown has run.
    await new Promise((resolve) => setTimeout(resolve));
    if (!closing && !appClosed) throw error;
  }
  return stopped;
}
function quit() {
  closing = true;
  // The other displays' bars go with this one, not after it: each display's taskbar comes back as its bar goes (DockWindow.setDisplayBar).
  void endBars();
  if (dockWindow) dockWindow.close();
  else {
    // Closed before it is ready, Tarve reports its window as lost.
    const close = () => app.close();
    void app.ready.then(close, close);
  }
}
function relaunch(args: string[]) {
  run([...ownCommand(), ...args]);
}
if (mainBar) {
  setRestarter(() => {
    relaunchArgs ??= [];
    quit();
  });
  primary?.onSecondInstance(({ args }) => {
    // A bar whose pack failed as it started runs the exe's own code, which may be older than the bars and come here.
    if (args.includes("--bar")) return;
    if (args.includes("--quit")) quit();
    else if (closing) relaunchArgs ??= args;
    else if (args.includes("--settings")) openSettings();
    else if (args.includes("--update")) void updateNow();
    else openGallery();
  });
  // The registry is the truth for "start with Windows" (the user may have changed it elsewhere).
  void migrateAutostart().then(readAutostart).then((on) => {
    if (config.autostart !== on) config.autostart = on;
  });
  // A bar of another display opens the settings here (openGalleryAt there).
  onBarMessage((message) => {
    if (message.type === "settings") openGalleryAt(galleryTarget(message));
  });
} else onQuitFromMain(quit);
setGalleryOpener((widget) => openGallery("placed", widget), openSettings);

await step(() => app.ready);
probeEvents("dock", app);

// The dock lays itself on its display (DockWindow.layout; barScreen): it snaps to that display's
// pixels and reads its icons at them. A new scale gives the strip another overlap (stripOverlapPx);
// a window not attached yet reads its options then.
const followScale = (screens: readonly ScreenInfo[]) => {
  const screen = barScreen(screens);
  if (screen && setDockScale(screen.scale) && dockWindow) applyNative();
};
void step(() => app.screens()).then(({ screens }) => followScale(screens));
app.onScreensChange(followScale);

const taskbarMeasured = watchTaskbarPrefs();
const nativeOptions = () => ({
  mode: config.mode,
  align: dockAlign(),
  reserveSpace: reservesSpace(),
  hideNativeTaskbar: config.hideNativeTaskbar,
  bottomMargin: config.bottomMargin,
  barHeight: ui.dock.height,
  // Covers the 1–2 px frame line of the app above the strip.
  stripOverlap: windowOverlapPx(),
  edge: dockEdge(),
});
// The foreground window's moves, coalesced: at most one check per 50 ms, and always one after the
// last move, so the final size of an F11 or a game switching to full screen is never missed.
let moveTimer: ReturnType<typeof setTimeout> | undefined;
let movePending = false;
// One more check once things have settled: an app going full screen from maximized (Tauri,
// Electron) may drop its title bar after its last move, and a style change sends no event. A game
// closing may still be the window in front when its last event comes.
let settleTimer: ReturnType<typeof setTimeout> | undefined;
const settleFullscreen = () => {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => dockWindow?.checkFullscreen(), 300);
};
const checkFullscreen = () => {
  settleFullscreen();
  dockWindow?.checkFullscreen();
};
const onForegroundMoved = () => {
  settleFullscreen();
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
startShellEvents((event) => labelTask(`shell event ${event.type}`, () => {
  if (event.type === "moved") return onForegroundMoved();
  if (event.type === "foreground") {
    checkFullscreen();
    noteForeground(event.hwnd);
    clearFlashing(event.hwnd);
    return scheduleRefresh();
  }
  if (event.type === "windowState") {
    checkFullscreen();
    return scheduleRefresh();
  }
  if (event.type !== "shell") return;
  switch (event.code) {
    case HSHELL.FLASH:
      return markFlashing(event.hwnd);
    case HSHELL.WINDOWACTIVATED:
    case HSHELL.RUDEAPPACTIVATED:
      clearFlashing(event.hwnd);
      checkFullscreen();
      return scheduleRefresh();
    case HSHELL.FULLSCREENENTER:
    case HSHELL.FULLSCREENEXIT:
      return checkFullscreen();
    case HSHELL.WINDOWCREATED:
      checkFullscreen();
      return windowShown(event.hwnd);
    case HSHELL.WINDOWDESTROYED:
      // A borderless game can close with no full-screen notice, and no foreground event when nothing takes its place.
      checkFullscreen();
      return windowGone(event.hwnd);
    case HSHELL.REDRAW:
      return scheduleRefresh();
  }
}));

// Started at logon (a Task Scheduler task, services/autostart.ts), the dock can be up before
// Explorer's taskbar exists: it has nothing to hide or take the place of yet. Wait for Explorer to
// announce it (TaskbarCreated, see shell-events.ts); 30 s at most, for a PC without Explorer's shell.
if (!explorerTray()) {
  await step(
    () =>
      new Promise<void>((resolve) => {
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
      }),
  );
}
// The strip is reserved at the taskbar's height from the start: applyNative only follows changes
// once the windows below are open.
await step(() => taskbarMeasured);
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
// Told before its AppBar docks: should this bar end before it lies in its place, the main one lets its strip go.
if (!mainBar) tellMain({ type: "window", hwnd: Number(dockWindow.hwnd) });
forgetPointerOnLeave(app);
watchHoverBlocks(app);
// Started (or restarted by an update) under a full-screen app: no shell event comes until it changes.
dockWindow.checkFullscreen();
// The logical length of the dock's edge of its monitor (DockWindow.layout; barScreen): its width,
// or height on a side edge, the room the dock may take.
const followScreen = () =>
  void step(() => app.screens()).then(({ screens }) => {
    const screen = barScreen(screens);
    const width = screen ? (dockVertical() ? screen.height : screen.width) / screen.scale : 0;
    if (width && Math.abs(dockRoom.screen - width) > 0.5) dockRoom.screen = width;
  });
followScreen();
app.onScreensChange(followScreen);
if (pendingSize) dockWindow.setContentSize(...pendingSize);
settleEntrance();
setTimeout(() => (dockUi.shown = true), 1500);
/** One of the dock's flyouts is up (a tip is none). */
const flyoutUp = () => onScreen().some((s) => s.name !== "tip");
watchAppColor(() => DockWindow.handle(), followsAppColor, flyoutUp, waveRise);
startAutoHide(app, () => dockWindow, () => flyoutUp() || pickingColor());
await step(() => initGlass(app));
await step(() => initWave(app));
await step(() => initCover(app));
await step(() => initDockMenu(app));
await step(() => initWindowPreview(app));
await step(() => initHoverTip(app));
await step(() => initDragGhost(app));
await step(() => initWidgetPeek(app));
await step(() => initMediaFlyout(app));
await step(() => initChartPanel(app));
await step(() => initPanels(app));
await step(() => initColorPicker(app));

onConfigSaved(applyNative);
onTaskbarPrefsChange(applyNative);
if (mainBar) {
  // The tray host lies over the dock as Explorer's tray over its taskbar (dock/state.ts); it is the main bar's alone.
  placeTrayOverDock();
  app.onWindowChange(({ change }) => {
    if (change === "move") placeTrayOverDock();
  });
  app.onScreensChange(placeTrayOverDock);
  onConfigSaved(placeTrayOverDock);
  // A right click on a tray icon of the dock ends when the button comes up (pointerEvents above).
  app.onEvent((event) => {
    if (event.type === "pointer" && event.phase === "up" && event.button === 2) releaseTrayIcon();
  });
}
// A new edge turns the room along it from the screen's width to its height or back.
onTaskbarPrefsChange(followScreen);

if (mainBar) {
  app.tray({
    tooltip: "WindowsBar",
    onClick: () => openGallery(),
    menu: [
      { id: "settings", label: t("app.settings"), onSelect: () => openSettings() },
      { id: "widgets", label: t("app.widgets"), onSelect: () => openGallery() },
      { id: "update", label: t("app.checkForUpdates"), onSelect: () => (updater.status === "ready" ? void restartToUpdate() : void checkNow()) },
      { type: "separator" },
      { id: "quit", label: t("app.quit"), onSelect: quit },
    ],
  });
}

if (process.argv.includes("--widgets")) openGallery();
if (process.argv.includes("--settings")) openSettings();

started = true;
if (mainBar) {
  updateStarted();
  startUpdater();
}
// What the bar's tiles open is read before their first click, as tiles and options change.
prepareHome(barWidgets);
prepareQuick(barWidgets);
prepareDisks(barWidgets);

if (mainBar) {
  // The other displays' bars, once this one is up: Windows' taskbar on each display hides under its bar,
  // and the windows of a display without one have their buttons here.
  const placed = new Map<string, BarDisplay>();
  onDisplayBar((display, on) => {
    if (on) placed.set(`${display.x},${display.y}`, display);
    else placed.delete(`${display.x},${display.y}`);
    setBarDisplays([...placed.values()]);
    dockWindow?.setDisplayBar(display, on);
  });
  onBarWindow((display, window) => dockWindow?.setBarWindow(display, window));
  startBars(app, { systemBars: () => taskbarPrefs.mmEnabled, onSystemChange: onTaskbarPrefsChange });
} else void step(() => DockWindow.placed()).then(() => tellMain({ type: "placed", on: true }));

await shutdown;
