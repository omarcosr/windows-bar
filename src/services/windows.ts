import { store } from "@tarve/core";
import { basename, dirname, join } from "node:path";
import {
  storeAppId,
  packagedAppId,
  windowPid,
  activateWindow,
  foregroundWindow,
  listTaskbarWindows,
  minimizeWindow,
  closeWindow,
  activateDesktop,
  isWindowVisible,
  cloakedOff,
  isCloaked,
  isMinimized,
  isToolWindow,
  ownerOf,
  appProcessOf,
  exePathOf,
  terminateProcess,
  type HWND,
  type TopWindow, monitorOf } from "../native/win32";
import { readFileSync } from "node:fs";
import { config, configDir, onConfigSaved } from "../config";
import { writeFileAtomic } from "../runtime/atomic-file";
import { barDisplay, mainBar, type BarDisplay } from "../runtime/bar";
import { openUri, showInFolder } from "../native/desktop";
import { explorerButtonRank } from "./explorer-buttons";
import { onShellEvent } from "../native/shell-events";
import { buttonsOnOwnDisplayOnly, onTaskbarPrefsChange, taskbarPrefs } from "./taskbar-prefs";
import { popupSystemMenu, sysCommand, SC_RESTORE } from "../native/system-menu";
import { Answers, descriptions, programs } from "./shell-worker";

export interface AppWindow {
  hwnd: HWND;
  title: string;
  minimized: boolean;
}

export interface RunningApp {
  /**
   * The app's identity as the taskbar groups it: its AppUserModelID (from the window, its process,
   * the package or the Store frame) as "shell:appsfolder\\<id>", lower-cased; the exe path for plain Win32 apps.
   */
  key: string;
  /** What its icon is read from and what starts it again: the package entry or the exe. */
  exe: string;
  /** The lower-cased program path behind the windows. */
  program: string;
  /** Grouped by an AppUserModelID the window or package sets, not by the program path. */
  explicitId: boolean;
  name: string;
  /** In the order they opened, so previews and menus list them in a stable order. */
  windows: AppWindow[];
  /** The same windows front to back (most recently used first), for activation. */
  recent: HWND[];
}

export const desktop = store({
  apps: [] as RunningApp[],
  /** Windows asking for attention (FlashWindowEx), until they are activated. */
  flashing: [] as number[],
  /** Key of the app whose window was last in front (the dock itself excluded). */
  activeKey: "",
  /** The window in front itself (0 for none), for per-window buttons when the taskbar does not combine. */
  activeHwnd: 0,
});

/** The window asks for attention (FlashWindowEx) and Windows shows that on its buttons (TaskbarFlashing). */
export const flashing = (hwnd: number) => taskbarPrefs.flashing && desktop.flashing.includes(hwnd);

/** The window in front before the dock was clicked: set at start, then by foreground events (noteForeground) and refreshes. */
let lastForeground: HWND | null = foregroundWindow();
/** Keys in the order apps first appeared, so icons keep their place when focus changes. */
let appOrder: string[] = [];
let signature = "";
/** When each window was first seen, to keep a stable order inside an app. */
const firstSeen = new Map<HWND, number>();
/** The app each window was last grouped under, so an app keeps its place while its window is briefly unlisted. */
const keyOf = new Map<HWND, string>();
/** The windows of the last refresh, as listed (title, process). */
let lastListed = new Map<HWND, TopWindow>();
/** Every app with a window that has a button on some taskbar, this bar's or another's, in appOrder. */
let everyApp: RunningApp[] = [];
/** The app in front for screen time (frontApp). */
let inFront: RunningApp | undefined;

/**
 * The order of the windows inside each app, kept across dock restarts (an update, a crash): the
 * windows already open at start then keep the places they had instead of taking the z-order.
 * Keyed by window and process, so a reused handle does not inherit a place.
 */
const ORDER_FILE = join(configDir, "window-order.json");
const savedOrder = new Map<string, number>();
try {
  const list = JSON.parse(readFileSync(ORDER_FILE, "utf8")) as [string, number][];
  for (const [id, seq] of list) savedOrder.set(id, seq);
} catch {
  // No order saved yet.
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** The windows whose order was last saved. */
let orderSaved = "";
/** Every bar lists every window before it keeps its own (refreshWindows): the main one keeps the file, the others read it as they start. */
function saveOrder(windows: readonly TopWindow[]) {
  if (!mainBar) return;
  const ids = windows.map((w) => Number(w.hwnd)).join();
  if (ids === orderSaved) return;
  orderSaved = ids;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const list = windows.filter((w) => firstSeen.has(w.hwnd)).map((w) => [`${Number(w.hwnd)}:${w.pid}`, firstSeen.get(w.hwnd)!]);
    try {
      writeFileAtomic(ORDER_FILE, JSON.stringify(list));
    } catch (error) {
      console.error("[windows] window order", error);
    }
  }, 2000);
}
/** After every saved place, so a new window always comes after them. */
let seenCounter = Math.max(-1, ...savedOrder.values()) + 1;

interface Identity {
  key: string;
  exe: string;
  explicitId: boolean;
}

/** Store apps run inside ApplicationFrameHost.exe; each is told apart by its AppUserModelID. */
const appIdCache = new Map<HWND, string>();
/** Packaged desktop apps (their AppUserModelID, or "" for plain Win32), by process id and program (an id is reused by a later process). */
const packageCache = new Map<string, string>();
/**
 * The windows' AppUserModelIDs ("" when none), by window, read off the dock's thread
 * (shell-worker.ts): a Store app frame's own one, and for any other window what Explorer's
 * resolver gives it, else the one set on the window.
 */
const frameIds = new Answers<string>((hwnd) => ({ op: "windowId", hwnd: Number(hwnd), resolver: false }));
const windowIds = new Answers<string>((hwnd) => ({ op: "windowId", hwnd: Number(hwnd), resolver: true }));
/**
 * Each program's app as its windows last resolved it, where the button shows the program itself:
 * a new window whose ID is still being read is grouped by its exe into that app, so a new Chrome
 * window goes straight to Chrome's button, and moves only if its ID says otherwise.
 */
const programApps = new Map<string, Identity>();
/** Lookups a refresh waits on. */
const awaited = new Set<Promise<unknown>>();

/**
 * A lookup's answer if it is in; else undefined, and once it lands the list is refreshed again if
 * `changes` says the answer changes what was shown meanwhile.
 */
function known<T>(answers: Answers<T>, key: string, changes: (value: T) => boolean = () => true): T | undefined {
  const value = answers.get(key);
  if (value === undefined) {
    const pending = answers.wait(key);
    if (!awaited.has(pending)) {
      awaited.add(pending);
      void pending.then((answer) => {
        awaited.delete(pending);
        if (changes(answer)) scheduleRefresh();
      });
    }
  }
  return value;
}

/** The taskbar's key for an AppUserModelID. */
export const appIdKey = (id: string) => `shell:appsfolder\\${id}`.toLowerCase();

/**
 * The app a window belongs to, resolved as the taskbar does: the AppUserModelID Explorer's resolver
 * gives the window (its own, its process's or its shortcut's: Chrome profiles and web apps, the
 * Store frame), then its process's package, then the exe path. Undefined while the window's ID (or
 * the program behind it) is still being read.
 */
function identityOf(hwnd: HWND, exe: string, pid: number): Identity | undefined {
  if (/\\ApplicationFrameHost\.exe$/i.test(exe)) {
    // The frame's own AppUserModelID first: it is there even while the app is minimized and its
    // CoreWindow (the process asked by storeAppId) is gone.
    let id = appIdCache.get(hwnd);
    if (!id) {
      const key = String(Number(hwnd));
      const own = known(frameIds, key, (found) => !!found);
      id = own || storeAppId(hwnd);
      if (own !== undefined) {
        if (id) appIdCache.set(hwnd, id);
        // Read again on the next refresh: the frame may get its ID later.
        else frameIds.forget(key);
      }
    }
    return id ? { key: appIdKey(id), exe: `shell:AppsFolder\\${id}`, explicitId: true } : { key: exe.toLowerCase(), exe, explicitId: false };
  }
  const processKey = `${pid}:${exe}`;
  let packaged = packageCache.get(processKey);
  if (packaged === undefined) {
    packaged = packagedAppId(pid);
    packageCache.set(processKey, packaged);
  }
  // Not for the dock's own windows (the widgets window): the property store asks the window's
  // thread, which is the dock's, and it stalled the dock ~300 ms on every open.
  // Explorer's resolver also knows the ID a process sets for itself (VS Code, Electron and Squirrel
  // apps) or got from the shortcut that started it; the window's property store has neither.
  let own = pid === process.pid ? "" : known(windowIds, String(Number(hwnd)));
  // A default ID is the program's own path (known folder as a GUID): grouped by the program.
  if (own && /^(\{[0-9a-f-]{36}\}|[a-z]:)\\/i.test(own)) own = "";
  // A packaged process's ID is known at once: its windows go to its package meanwhile.
  if (own === undefined && !packaged) return undefined;
  const id = own || packaged;
  if (!id) return { key: exe.toLowerCase(), exe, explicitId: false };
  // A packaged app shows its package entry (name, logo); a Win32 app keeps its exe for the icon.
  if (packaged) return { key: appIdKey(id), exe: `shell:AppsFolder\\${packaged}`, explicitId: true };
  // A window whose AppUserModelID belongs to another app than its process shows that app's Start
  // entry, as the taskbar does: Explorer's Control Panel windows (Network Connections) carry
  // Microsoft.Windows.ControlPanel and get the Control Panel's icon, not explorer.exe's folder.
  const program = known(programs, id);
  if (program === undefined) return undefined;
  if (program && program !== exe.toLowerCase()) return { key: appIdKey(id), exe: `shell:AppsFolder\\${id}`, explicitId: true };
  return { key: appIdKey(id), exe, explicitId: true };
}

/** The program's name as the taskbar shows it (its FileDescription, read off the dock's thread); the file name until then and without one. */
export const prettyName = (exe: string) => {
  const described = /\.exe$/i.test(exe) ? (descriptions.get(exe.toLowerCase()) ?? "") : "";
  if (described) return described;
  const raw = basename(exe).replace(/\.(exe|lnk)$/i, "");
  return raw.charAt(0).toUpperCase() + raw.slice(1);
};

/**
 * Windows the shell said are going away (HSHELL_WINDOWDESTROYED, sent while the window still
 * exists, and also when it is hidden). Explorer drops the button right then; the list skips them
 * the same way instead of waiting for the window to be gone, until the shell shows one again.
 */
const closing = new Set<number>();

/** HSHELL_WINDOWDESTROYED: the button goes at once, as on the taskbar. */
export function windowGone(hwnd: number) {
  closing.add(hwnd);
  scheduleRefresh();
}

/** HSHELL_WINDOWCREATED: a hidden window shown again gets its button back. */
export function windowShown(hwnd: number) {
  closing.delete(hwnd);
  scheduleRefresh();
}

export function refreshWindows() {
  const allDesktops = taskbarPrefs.allDesktops;
  const hideTools = config.hideToolWindows;
  const all = listTaskbarWindows(allDesktops, hideTools);
  // A window already on the dock keeps its button while its title is empty for a moment (apps
  // clear it while they change it), as Explorer's taskbar does: measured, VS Code keeps its button
  // there with an empty title. Hidden, cloaked (another desktop) or destroyed windows still go.
  // Tool windows are filtered selectively here so toggling hideToolWindows keeps normal windows.
  const seen = new Set(all.map((w) => w.hwnd));
  for (const [hwnd, info] of lastListed)
    if (!seen.has(hwnd) && isWindowVisible(hwnd) && !cloakedOff(hwnd, allDesktops) && !(hideTools && isToolWindow(hwnd)))
      all.push({ ...info, minimized: isMinimized(hwnd) });
  lastListed = new Map(all.map((w) => [w.hwnd, w]));
  const listed = new Set(all.map((w) => w.hwnd as unknown as number));
  for (const hwnd of closing) if (!listed.has(hwnd)) closing.delete(hwnd);
  const windows = all.filter((w) => !closing.has(w.hwnd as unknown as number));
  const here = listsHere();
  if (here) lastDisplay = new Map();
  // The windows this bar shows; null: all of them.
  const shown = here
    ? new Set(
        windows
          .filter((w) => {
            const display = displayOf(w.hwnd);
            lastDisplay.set(Number(w.hwnd), display);
            return here(display);
          })
          .map((w) => w.hwnd),
      )
    : null;
  // EVENT_SYSTEM_FOREGROUND alone does not tell (measured): a file manager that restored itself
  // raised none, and a window being minimized raised a late one, after that of the window now in front.
  const fg = foregroundWindow();
  if (fg && (!ownProcess(windowPid(fg)) || windows.some((w) => w.hwnd === fg))) lastForeground = fg;
  const groups = new Map<string, RunningApp>();
  // The app in front is the one owning the last non-dock foreground window; the desktop or a
  // window that is not on the taskbar leaves no app active, as on the Windows taskbar.
  let activeKey = "";
  let activeHwnd = 0;
  let frontKey = "";
  const front = buttonOf(lastForeground, (h) => windows.some((w) => w.hwnd === h));
  /** Old key → new one of windows whose app changed since the last refresh (their ID arrived). */
  const moved = new Map<string, string>();
  for (const w of windows) {
    if (!w.exe) continue;
    const program = w.exe.toLowerCase();
    const resolved = identityOf(w.hwnd, w.exe, w.pid);
    if (resolved && resolved.exe === w.exe) programApps.set(program, resolved);
    const identity = resolved ?? programApps.get(program) ?? { key: program, exe: w.exe, explicitId: false };
    const key = identity.key;
    let group = groups.get(key);
    if (!group) {
      const exe = identity.exe;
      // Its name, read off the dock's thread, renames the button when it lands.
      if (/\.exe$/i.test(exe)) known(descriptions, exe.toLowerCase());
      group = { key, exe, program, explicitId: identity.explicitId, name: exe.startsWith("shell:") ? w.title : prettyName(exe), windows: [], recent: [] };
      groups.set(key, group);
    }
    if (!firstSeen.has(w.hwnd)) {
      const saved = savedOrder.get(`${Number(w.hwnd)}:${w.pid}`);
      firstSeen.set(w.hwnd, saved ?? seenCounter++);
    }
    const before = keyOf.get(w.hwnd);
    if (before && before !== key && !moved.has(before)) moved.set(before, key);
    keyOf.set(w.hwnd, key);
    group.windows.push({ hwnd: w.hwnd, title: w.title, minimized: w.minimized });
    group.recent.push(w.hwnd);
    if (front && w.hwnd === front && !w.minimized) {
      frontKey = key;
      if (!shown || shown.has(w.hwnd)) {
        activeKey = key;
        activeHwnd = Number(w.hwnd);
      }
    }
  }
  // A window grouped by its exe until its ID arrived moves to its app: when that leaves its old
  // button empty, the app takes that button's place, not the end.
  for (const [from, to] of moved) {
    if (groups.has(from) || appOrder.includes(to)) continue;
    const at = appOrder.indexOf(from);
    if (at >= 0) appOrder[at] = to;
  }
  const alive = new Set(windows.map((w) => w.hwnd));
  // A window still on screen but briefly off the list (cloaked while it starts or on another
  // desktop, a title that is empty for a moment, its app ID still resolving) keeps its place and
  // its app's: Explorer keeps a button until the window is hidden or destroyed. Without this it
  // came back at the end, and windows and icons swapped places.
  for (const hwnd of firstSeen.keys()) {
    if (alive.has(hwnd) || isWindowVisible(hwnd)) continue;
    firstSeen.delete(hwnd);
    keyOf.delete(hwnd);
  }
  for (const hwnd of appIdCache.keys()) if (!alive.has(hwnd)) appIdCache.delete(hwnd);
  const aliveIds = new Set(windows.map((w) => String(Number(w.hwnd))));
  frameIds.retain((hwnd) => aliveIds.has(hwnd));
  windowIds.retain((hwnd) => aliveIds.has(hwnd));
  const processes = new Set(windows.map((w) => `${w.pid}:${w.exe}`));
  for (const id of packageCache.keys()) if (!processes.has(id)) packageCache.delete(id);
  if (desktop.flashing.some((h) => !alive.has(h as unknown as HWND)))
    desktop.flashing = desktop.flashing.filter((h) => alive.has(h as unknown as HWND));
  for (const group of groups.values()) group.windows.sort((a, b) => firstSeen.get(a.hwnd)! - firstSeen.get(b.hwnd)!);
  const lingering = new Set(keyOf.values());
  appOrder = appOrder.filter((key) => groups.has(key) || lingering.has(key));
  if (!appOrder.length && groups.size) {
    // At start the apps already open take the places Explorer's own buttons have, not the z-order:
    // listed now, they move there once Explorer's buttons are read (off the JS thread). Apps opened
    // meanwhile keep their places after them.
    placeStartApps(windows.map((w) => w.hwnd)).catch((error) => console.error("[windows]", error));
  }
  for (const key of groups.keys()) if (!appOrder.includes(key)) appOrder.push(key);
  everyApp = appOrder.filter((key) => groups.has(key)).map((key) => groups.get(key)!);
  // An app shows here with those of its windows this bar shows, the others on their own bars.
  const apps = !shown
    ? everyApp
    : everyApp.flatMap((a) => {
        const windows = a.windows.filter((w) => shown.has(w.hwnd));
        if (windows.length === a.windows.length) return [a];
        return windows.length ? [{ ...a, windows, recent: a.recent.filter((h) => shown.has(h)) }] : [];
      });
  inFront = otherBars() ? groups.get(frontKey) : apps.find((a) => a.key === activeKey);
  saveOrder(windows);
  // Only touch the store when something visible changed, so idle polling paints nothing.
  const next =
    apps
      .map((a) => `${a.key}=${a.name}:${a.windows.map((w) => `${w.hwnd}${w.minimized ? "m" : ""}${w.title}`).join(",")}:${a.recent.join(",")}`)
      .join("|") +
    "#" +
    activeKey +
    "#" +
    activeHwnd;
  if (next !== signature) {
    signature = next;
    if (activeHwnd !== desktop.activeHwnd) clearFlashing(activeHwnd);
    if (!patchApps(apps)) desktop.apps = apps;
    desktop.activeKey = activeKey;
    desktop.activeHwnd = activeHwnd;
  }
}

/**
 * Writes `apps` over the list shown when only what its buttons hold changed (titles, minimized, the
 * windows' z-order, a name that landed): the same apps with the same windows in the same order.
 * Changed in place, a render hears only the values it read (a label its title, a preview the order),
 * and an icon-only dock is not rendered again for a console's progress in its title. False when an
 * app or a window came, went or moved: the list is replaced.
 */
function patchApps(apps: RunningApp[]): boolean {
  const shown = desktop.apps;
  const same = (a: RunningApp, s: RunningApp) => a.key === s.key && a.windows.length === s.windows.length && a.windows.every((w, i) => w.hwnd === s.windows[i]!.hwnd);
  if (shown.length !== apps.length || !apps.every((a, i) => same(a, shown[i]!))) return false;
  apps.forEach((a, i) => {
    const s = shown[i]!;
    Object.assign(s, { exe: a.exe, program: a.program, explicitId: a.explicitId, name: a.name });
    a.windows.forEach((w, j) => Object.assign(s.windows[j]!, { title: w.title, minimized: w.minimized }));
    if (a.recent.join() !== s.recent.join()) s.recent = a.recent;
  });
  return true;
}

/**
 * Sorts the apps of the windows open at start (`started`) by Explorer's buttons, once their IDs
 * are read: a window grouped by its exe until then can turn out to be several apps (Chrome
 * profiles, web apps), each of which takes its own button's place.
 */
async function placeStartApps(started: HWND[]) {
  const rank = await explorerButtonRank();
  if (!rank) return;
  // Each refresh asks for what the last answers lead to: a window's ID, then the program behind it.
  for (let round = 0; ; round++) {
    refreshWindows();
    if (round === 2 || !awaited.size) break;
    await Promise.all(awaited);
  }
  const exes = new Map(desktop.apps.map((a) => [a.key, a.exe]));
  const ranks = new Map<string, number>();
  for (const hwnd of started) {
    const key = keyOf.get(hwnd);
    const exe = key === undefined ? undefined : exes.get(key);
    if (exe !== undefined) ranks.set(key!, rank(exe));
  }
  const ranked = appOrder.filter((key) => ranks.has(key)).sort((a, b) => ranks.get(a)! - ranks.get(b)!);
  appOrder = [...ranked, ...appOrder.filter((key) => !ranks.has(key))];
  refreshWindows();
}

/** The primary display, "x,y" of its origin: Windows puts it at the virtual screen's. */
const PRIMARY = "0,0";
/** This bar's display. */
const OWN = barDisplay ? `${barDisplay.x},${barDisplay.y}` : PRIMARY;

/** The display a window is on, "x,y" of its origin: the one MonitorFromWindow picks, for a minimized window the one it is restored to. */
function displayOf(hwnd: HWND): string {
  const { monitor } = monitorOf(hwnd);
  return `${monitor.left},${monitor.top}`;
}

/** Each listed window's display at the last refresh, while the bars list windows by display. */
let lastDisplay = new Map<number, string>();

/** The other displays have bars of ours too (config.multiMonitor): Windows' own taskbars there, or not. */
export function otherBars(): boolean {
  return config.multiMonitor === "all" || (config.multiMonitor === "system" && taskbarPrefs.mmEnabled);
}

/** The other displays whose bar of ours lies in its place, as the main one knows them (setBarDisplays): none until one tells it is placed. */
let barDisplays = new Set<string>();

/** Tells the main bar which displays have a bar of ours placed: a window on any other has its button on the main bar, and moves at once. */
export function setBarDisplays(displays: readonly BarDisplay[]) {
  const next = new Set(displays.map((d) => `${d.x},${d.y}`));
  if (next.size === barDisplays.size && [...next].every((d) => barDisplays.has(d))) return;
  barDisplays = next;
  if (pollers) refreshWindows();
}

/**
 * Which displays' windows this bar lists (by their display, displayOf), as Windows' taskbars do; null:
 * all of them. With bars of ours on the other displays, Windows' "Show my taskbar apps on"
 * (MMTaskbarMode), "where the window is open" while Windows' own are on the main display only: all
 * taskbars; the main one and the one where the window is open; or only that one, the main bar
 * standing in for a display without a bar of ours. Without them the main bar is Windows' main taskbar,
 * beside Windows' own on the other displays.
 */
function listsHere(): ((display: string) => boolean) | null {
  if (!otherBars()) {
    if (!mainBar) return (display) => display === OWN;
    return buttonsOnOwnDisplayOnly() ? (display) => display === PRIMARY : null;
  }
  const mode = taskbarPrefs.mmEnabled ? taskbarPrefs.mmMode : 2;
  if (mode === 0 || (mode === 1 && mainBar)) return null;
  if (!mainBar) return (display) => display === OWN;
  return (display) => display === PRIMARY || !barDisplays.has(display);
}

/** How this bar combines buttons: Windows' setting for its main taskbar, or for the others (MMTaskbarGlomLevel). */
export const barGlom = () => (mainBar ? taskbarPrefs.glom : taskbarPrefs.mmGlom);

/** Acquired windowsPollers. */
let pollers = 0;

/**
 * The list follows the shell's own signals (main.tsx): the shell hook (created, destroyed,
 * activated, title redrawn) and WinEvents (foreground, minimized/restored, cloaked), as
 * Explorer's task band does. Acquiring it reads the list once; nothing is polled.
 */
export const windowsPoller = {
  acquire(): () => void {
    let watched = `${config.hideToolWindows}:${config.multiMonitor}`;
    pollers++;
    refreshWindows();
    // While bars list windows by display, a window dragged (or Win+Shift+arrowed) to another display
    // changes bar, and so do displays coming, going or moving; a change of the settings relists them.
    const offMoved = onShellEvent((event) => {
      if ((event.type !== "moved" && event.type !== "display") || !listsHere()) return;
      if (event.type === "display" || lastDisplay.get(event.hwnd) !== displayOf(event.hwnd as unknown as HWND)) scheduleRefresh();
    });
    const offPrefs = onTaskbarPrefsChange(scheduleRefresh);
    const offConfig = onConfigSaved(() => {
      const now = `${config.hideToolWindows}:${config.multiMonitor}`;
      if (now === watched) return;
      watched = now;
      scheduleRefresh();
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      pollers--;
      offMoved();
      offPrefs();
      offConfig();
    };
  },
};

let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let refreshAgain = false;

/**
 * The first shell event of a burst refreshes at once, as the taskbar answers it; the rest of the
 * burst (a window opening fires several) coalesce into one more refresh 30 ms later. Waiting for
 * the burst to end first put 30 ms or more between a click and its button changing.
 */
export function scheduleRefresh() {
  if (refreshTimer) {
    refreshAgain = true;
    return;
  }
  refreshWindows();
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    if (!refreshAgain) return;
    refreshAgain = false;
    scheduleRefresh();
  }, 30);
}

/** An app called FlashWindowEx: its icon asks for attention until the window is activated. */
export function markFlashing(hwnd: number) {
  if (!desktop.flashing.includes(hwnd)) desktop.flashing.push(hwnd);
}

export function clearFlashing(hwnd: number) {
  const i = desktop.flashing.indexOf(hwnd);
  if (i >= 0) desktop.flashing.splice(i, 1);
}


/** The window whose taskbar button stands for `hwnd`: itself, or the first owner up its chain that has one. */
function buttonOf(hwnd: HWND | null, listed: (h: HWND) => boolean): HWND | null {
  for (let h = hwnd, i = 0; h && i < 8; h = ownerOf(h), i++) if (listed(h)) return h;
  return null;
}

/** This process, or another bar of ours (the same program): no app's, unless one of its windows has a button (settings). */
function ownProcess(pid: number) {
  return pid === process.pid || exePathOf(pid).toLowerCase() === process.execPath.toLowerCase();
}

/** Other apps' windows, and this app's own taskbar windows (settings); not the bars or their popups. */
function countsAsApp(hwnd: HWND) {
  return !ownProcess(windowPid(hwnd)) || everyApp.some((a) => a.windows.some((w) => w.hwnd === hwnd));
}

/**
 * Starts a program, a pinned shortcut, a document or a URI (ms-settings:, shell:AppsFolder\\…) with
 * ShellExecute, as the taskbar does; a bare program starts in its own folder.
 */
export function launch(path: string) {
  const directory = /^[a-z]:\\.*\.exe$/i.test(path) ? dirname(path) : undefined;
  void openUri(path, directory).then((opened) => {
    if (!opened) console.error("[windows] Não foi possível abrir", path);
  });
}

/** Taskbar click: open, bring forward, cycle windows or minimize, as Windows does. */
export function activateApp(key: string, launchPath?: string) {
  // Decide on the live state, not on the last refresh or a foreground event still on its way:
  // a window minimized, restored or activated a moment ago would flip the click's meaning.
  refreshWindows();
  const app = desktop.apps.find((a) => a.key === key);
  if (!app || app.windows.length === 0) {
    if (launchPath) launch(launchPath);
    return;
  }
  // Like the Windows taskbar: the app in front hides on click, any other app comes forward.
  // A dialog in front counts for the window that owns it, as its taskbar button shows active.
  const front = buttonOf(lastForeground, (h) => app.windows.some((w) => w.hwnd === h));
  const inFront = app.windows.some((w) => w.hwnd === front && !w.minimized);
  if (inFront) {
    for (const w of app.windows) if (!w.minimized) minimizeWindow(w.hwnd);
    lastForeground = null;
    activateNext(app);
  } else {
    // The most recently used window comes forward (restored if it was minimized).
    const minimized = new Set(app.windows.filter((w) => w.minimized).map((w) => w.hwnd));
    const target = app.recent.find((h) => !minimized.has(h)) ?? app.recent[0]!;
    activateWindow(target);
    // Known at once, not when the foreground event arrives: a quick second click minimizes it.
    lastForeground = target;
  }
}

/**
 * After the app in front is minimized, the window under it takes the keyboard, as when the taskbar
 * minimizes it; the desktop when no window is left.
 */
function activateNext(app: RunningApp) {
  const mine = new Set(app.windows.map((w) => w.hwnd));
  // The list the click just read, top to bottom (EnumWindows order): the first app window still
  // on screen is the one under it. With apps of every desktop listed, the other desktops' windows
  // are in it too, cloaked.
  const next = [...lastListed.values()].find((w) => !mine.has(w.hwnd) && !w.minimized && !ownProcess(w.pid) && !isCloaked(w.hwnd));
  if (next) {
    activateWindow(next.hwnd);
    lastForeground = next.hwnd;
  } else activateDesktop();
}

/** A foreground change reported by the shell; the dock's own windows do not count, nor one on its way out (minimized). */
export function noteForeground(hwnd: number) {
  const h = hwnd as unknown as HWND;
  if (countsAsApp(h) && !isMinimized(h)) lastForeground = h;
}

/** The last window in front that is not one of the dock's own. */
export function foregroundApp(): HWND | null {
  return lastForeground;
}

/** The app in front, as of the last refresh: wherever its window is while there are bars on the other displays, else the one this bar marks. */
export function frontApp(): RunningApp | undefined {
  return inFront;
}

/** Every running app with a button on some taskbar, with all its windows, as of the last refresh: this bar's are desktop.apps. */
export function runningApps(): readonly RunningApp[] {
  return everyApp;
}

export function focusWindow(hwnd: HWND) {
  activateWindow(hwnd);
  lastForeground = hwnd;
}

export function openFileLocation(path: string) {
  if (!showInFolder(path)) console.error("[windows] Não foi possível abrir o local de", path);
}

/**
 * Processes End task leaves alone: the shell's own, which draw the desktop, Start, Search, the
 * flyouts and every Store app's frame, and Windows' core ones.
 */
const SHELL_PROCESS = /\\(explorer|ApplicationFrameHost|ShellExperienceHost|StartMenuExperienceHost|SearchHost|SearchApp|ShellHost|dwm|csrss|lsass|wininit|winlogon|services|smss)\.exe$/i;

/**
 * "Encerrar tarefa": ends the processes behind the app's windows on this bar at once, as the
 * taskbar does with End task on; Windows' own processes and the bars are left alone.
 */
export function endTask(key: string) {
  const app = desktop.apps.find((a) => a.key === key);
  if (!app) return;
  const pids = new Set(app.windows.map((w) => appProcessOf(w.hwnd)));
  for (const pid of pids) {
    if (!pid || ownProcess(pid) || SHELL_PROCESS.test(exePathOf(pid))) continue;
    if (!terminateProcess(pid)) console.error("[windows] Não foi possível encerrar o processo", pid);
  }
}

export function closeApp(key: string) {
  const app = desktop.apps.find((a) => a.key === key);
  app?.windows.forEach((w) => closeWindow(w.hwnd));
}
/**
 * A click on one window's own button (the taskbar set to never combine): the window in front
 * minimizes, any other comes forward (restored if minimized), as Explorer's ungrouped button does.
 */
export function activateWindowButton(hwnd: HWND) {
  refreshWindows();
  const app = desktop.apps.find((a) => a.windows.some((w) => w.hwnd === hwnd));
  const win = app?.windows.find((w) => w.hwnd === hwnd);
  if (!app || !win) return;
  const front = buttonOf(lastForeground, (h) => h === hwnd);
  if (front === hwnd && !win.minimized) {
    minimizeWindow(hwnd);
    lastForeground = null;
    activateNext({ ...app, windows: [win], recent: [hwnd] });
  } else {
    activateWindow(hwnd);
    lastForeground = hwnd;
  }
}
/** Ctrl+Shift+click: the pinned shortcut or program started with the shell's "runas" verb (UAC prompt), as the taskbar does. */
export function launchAsAdmin(path: string) {
  const directory = /^[a-z]:\\.*\.exe$/i.test(path) ? dirname(path) : undefined;
  void openUri(path, directory, "runas").then((opened) => {
    if (!opened) console.error("[windows] Não foi possível abrir como administrador", path);
  });
}
/**
 * Ctrl+click, as on the taskbar: the app's windows take turns in front, in the button's order; the
 * first press brings the most recently used one. Nothing open: the app starts.
 */
export function cycleApp(key: string, launchPath?: string) {
  refreshWindows();
  const app = desktop.apps.find((a) => a.key === key);
  if (!app || app.windows.length === 0) {
    if (launchPath) launch(launchPath);
    return;
  }
  const front = buttonOf(lastForeground, (h) => app.windows.some((w) => w.hwnd === h));
  const index = app.windows.findIndex((w) => w.hwnd === front && !w.minimized);
  const target = index < 0 ? (app.recent[0] ?? app.windows[0]!.hwnd) : app.windows[(index + 1) % app.windows.length]!.hwnd;
  activateWindow(target);
  lastForeground = target;
}
/**
 * Shift+right-click on a one-window button: that window's own system menu at the pointer
 * (WM_POPUPSYSTEMMENU, as Explorer posts it). False when the app has several windows (group menu).
 */
export function showWindowSystemMenu(key: string, x: number, y: number): boolean {
  const app = desktop.apps.find((a) => a.key === key);
  if (!app || app.windows.length !== 1) return false;
  const hwnd = app.windows[0]!.hwnd;
  lastForeground = hwnd;
  return popupSystemMenu(hwnd, x, y);
}
/** The group menu's "Restaurar todas as janelas": SC_RESTORE to each minimized window, as the taskbar sends it. */
export function restoreApp(key: string) {
  const app = desktop.apps.find((a) => a.key === key);
  for (const w of app?.windows ?? []) if (w.minimized) sysCommand(w.hwnd, SC_RESTORE);
}
/** The group menu's "Minimizar todas as janelas": SC_MINIMIZE to each window on screen. */
export function minimizeApp(key: string) {
  const app = desktop.apps.find((a) => a.key === key);
  for (const w of app?.windows ?? []) if (!w.minimized) minimizeWindow(w.hwnd);
}
