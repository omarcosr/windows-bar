import type { AppHandle, ScreenInfo } from "@tarve/core";
import { dlopen, type Pointer } from "./ffi";
import {
  monitorOf,
  ABS_ALWAYSONTOP,
  ABS_AUTOHIDE,
  cursorPos,
  enableWindow,
  explorerSecondaryTrays,
  explorerTray,
  fullscreenAppActive,
  isWindow,
  isWindowVisible,
  removeAppBarAsync,
  setTaskbarState,
  setTaskbarStateAsync,
  showWindow,
  showWindowAsync,
  showWindowOffThread,
  foregroundWindow,
  exePathOf,
  taskbarStateAsync,
  windowClass,
  windowPid,
  windowsLike,
  SW_HIDE,
  SW_SHOWNA,
  windowRect,
  type HWND,
} from "./win32";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { dropTaskbarState, readTaskbarState, writeTaskbarState } from "./taskbar-snapshot";
import { configDir } from "../config";
import { barScreen, mainBar, type BarDisplay } from "../runtime/bar";
import { exitApp, onExit } from "../services/exit";
import { onShellEvent, type ShellEvent } from "./shell-events";
import { setDockCovered } from "../services/poller";
import type { TaskbarEdge } from "../services/taskbar-prefs";
import { setWindowPeek } from "@tarve/core";

const dwmapi = dlopen("dwmapi.dll", {
  DwmSetWindowAttribute: { args: ["ptr", "u32", "ptr", "u32"], returns: "i32" },
});

/**
 * Hides the window through DWM (DWMWA_CLOAK) or shows it again: it is not drawn and takes no
 * pointer input, but stays where it is in the z-order and keeps its AppBar.
 */
export function cloak(hwnd: HWND, on: boolean) {
  const DWMWA_CLOAK = 13;
  dwmapi.symbols.DwmSetWindowAttribute(hwnd, DWMWA_CLOAK, new Uint8Array(new Uint32Array([on ? 1 : 0]).buffer), 4);
}

/** Processes that draw the shell's own surfaces: Start, Search and the taskbar's flyouts. */
const SHELL_HOSTS = /\\(StartMenuExperienceHost|SearchHost|SearchApp|ShellExperienceHost|ShellHost)\.exe$/i;
/** Explorer's taskbar windows: in front while the keyboard is on the taskbar. */
const EXPLORER_TASKBAR = new Set(["Shell_TrayWnd", "Shell_SecondaryTrayWnd"]);
/** Explorer's Task View / Alt+Tab windows. */
const EXPLORER_SWITCHER = new Set(["XamlExplorerHostIslandWindow", "MultitaskingViewFrame"]);
const shellHosts = new Map<number, boolean>();

/** Whether the window in front is part of the shell (Start, Search, a flyout, the taskbar; Task View with `switcher`). */
export function shellSurfaceInFront(switcher = true) {
  const fg = foregroundWindow();
  if (!fg) return false;
  const cls = windowClass(fg);
  if (EXPLORER_TASKBAR.has(cls) || (switcher && EXPLORER_SWITCHER.has(cls))) return true;
  const pid = windowPid(fg);
  let host = shellHosts.get(pid);
  if (host === undefined) {
    host = SHELL_HOSTS.test(exePathOf(pid));
    if (shellHosts.size > 64) shellHosts.clear();
    shellHosts.set(pid, host);
  }
  return host;
}

/** Stays visible while a window is peeked from the preview, like the real taskbar. */
function excludeFromPeek(hwnd: HWND) {
    setWindowPeek(hwnd, { excluded: true });
}

export interface DockWindowOptions {
  mode: "floating" | "full";
  /** Windows' own taskbar alignment; a floating dock follows it to the left edge. */
  align: "center" | "left";
  /** Docks the window as an AppBar: it then spans the reserved strip and the view lays itself out in it. */
  reserveSpace: boolean;
  hideNativeTaskbar: boolean;
  bottomMargin: number;
  /** Logical px the window reaches up over the app above the strip, hiding its bottom frame line. */
  stripOverlap: number;
  /** Bar height in logical px (config.barHeight): the reserved strip follows it. */
  barHeight: number;
  /** The screen edge Windows' taskbar is set to (Settings > Taskbar > Taskbar location). */
  edge: TaskbarEdge;
}

/** Explorer's taskbar while the dock hides it, and the state to give it back. */
interface HiddenTaskbar {
  hwnd: HWND;
  /**
   * Its state from before (ABS_* bits), once known and handed over: kept in the snapshot or told the
   * watchdog (#hideTaskbar). Null until then, and Windows' taskbar is not hidden while it is.
   */
  state: number | null;
  /** Given back (#restoreTaskbar, #restoreTaskbarNow): the calls still queued for it do nothing. */
  restored: boolean;
}

/**
 * The taskbar state from before the dock hid it (taskbar-snapshot.ts), kept until it is given back
 * and seen to hold. The next dock and the watchdog read it too; the watchdog drops it after the
 * dock's exit.
 */
const SNAPSHOT = join(configDir, "taskbar-state.json");

/**
 * How long Explorer's taskbar must hold the state given back before it counts as taken (#settle):
 * Explorer may hide it once more a moment after auto-hide goes off, later on a busy machine.
 */
const SETTLE_MS = 1000;
/** How long a restore tries before it gives up (the watchdog goes on after an exit). */
const SETTLE_LIMIT_MS = 4000;
/**
 * How long a quit keeps the dock drawn for Windows' taskbar to come back on screen beneath or beside
 * it (close(), the exit handler), so the edge is never left with neither: Explorer shows it ~270 ms
 * after the restore (measured). One slower, or not running, is not waited for: the dock goes, and
 * the taskbar comes when Explorer gets to it.
 */
const CLOSE_WAIT_MS = 1000;
/**
 * How long Windows' taskbar stays shown with no watchdog alive before one is tried again: what keeps
 * one from starting passes within seconds (Explorer restarting, an older watchdog still restoring,
 * which a launch waits 10 s for, see watchdog/src/main.rs).
 */
const HIDE_RETRY_MS = 10_000;
/**
 * How long a watchdog must stay alive to count as running. One that ends sooner failed as one that
 * cannot start, and the next is tried after HIDE_RETRY_MS; one that ran longer (ended in Task Manager,
 * a crash) is replaced at once. Either way, one start every 10 s at most.
 */
const WATCHDOG_ALIVE_MS = 10_000;

/**
 * The built exe, which the watchdog starts again when it crashed after running a minute: a quicker
 * crash would only come again. `bun src/main.tsx` and `tarve dev` are not started again.
 */
const RELAUNCH = /\\bun(\.exe)?$/i.test(process.execPath) ? undefined : { exe: process.execPath, afterMs: 60_000 };

/** ABS_* bits, as the snapshot and the watchdog keep the state, the way app.setTaskbarState takes them. */
const stateOf = (bits: number) => ({ autoHide: !!(bits & ABS_AUTOHIDE), alwaysOnTop: !!(bits & ABS_ALWAYSONTOP) });

/** Explorer's taskbar `hwnd` shows: visible and, unless `state` auto-hides it (it then slides off), inside its monitor. */
function taskbarShown(hwnd: HWND, state: number) {
  if (!isWindowVisible(hwnd)) return false;
  if (state & ABS_AUTOHIDE) return true;
  const r = windowRect(hwnd);
  const m = monitorOf(hwnd).monitor;
  return r.right > r.left && r.bottom > r.top && r.left >= m.left && r.top >= m.top && r.right <= m.right && r.bottom <= m.bottom;
}

/** A request to Explorer that the dock's own close turned away (DockWindow.close): its operation ends there, unlogged. */
const TURNED_AWAY = new Error("Turned away by the dock's close");

/** A popup's room: the work area of the dock's screen, physical px. */
interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Owns the native side of the dock window: reserves the strip as an AppBar (app.appBar; the window
 * then covers it), or sizes a free dock to its content at the bottom of its monitor, on this bar's
 * display (runtime/bar.ts). The main bar alone hides Windows' taskbars, its own display's and those
 * of the displays other bars lie on (setDisplayBar), and runs the watchdog.
 */
export class DockWindow {
  #app: AppHandle;
  #hwnd: HWND;
  #options: DockWindowOptions;
  #size = { width: 0, height: 0 };
  /** Logical thickness of the current AppBar, or -1 while not docked. */
  #reserved = -1;
  /** Logical overlap the current AppBar was docked with. */
  #overlap = 0;
  #scale = 1;
  #layoutRun = 0;
  /** The window covers the hidden taskbar's own strip (off the bottom edge, see #hiddenState). */
  #covering = false;
  #taskbar: HiddenTaskbar | null = null;
  /** Hidden taskbars whose restore has not ended: what an exit gives back at once (#restoreTaskbarNow). */
  #unrestored = new Set<HiddenTaskbar>();
  /**
   * Calls that wait on Explorer (app.taskbarState/setTaskbarState, ShowWindow on its taskbar) run
   * on native threads instead of holding this thread 90-500 ms each. Queued here, they reach
   * Explorer one after another in the order the dock asks for them, as when they blocked.
   */
  #explorer: Promise<void> = Promise.resolve();
  /** Operations in #explorer not ended yet. */
  #queued = 0;
  #rehideQueued: { taskbar: HiddenTaskbar; force: boolean } | null = null;
  #hiddenForFullscreen = false;
  #offShell: () => void;
  #offScreens: () => void;
  #offAppBar: () => void;
  #lostChecks = 0;
  #redock: ReturnType<typeof setTimeout> | undefined;
  /** The watchdog's start, under way or done (#armWatchdog); null until one is tried, and after one failed or ended. */
  #watchdog: Promise<typeof import("./watchdog") | null> | null = null;
  /** native/watchdog.ts once loaded: whatever watchdog runs, it tells it the taskbar was given back. */
  #watchdogs: typeof import("./watchdog") | null = null;
  /** The pid of the watchdog started last, and when it was armed (performance.now). */
  #watchdogPid = 0;
  #watchdogArmedAt = 0;
  /** In a run of watchdogs that could not start or ended right after, logged once (#watchdogFailed). */
  #watchdogFailing = false;
  /** A watchdog is armed: after the exit it checks the taskbar again and drops the snapshot. */
  #armed = false;
  /** The next try to hide the taskbar, left shown with no watchdog (#showWithoutWatchdog). */
  #hideRetry: ReturnType<typeof setTimeout> | undefined;
  /** The displays the other bars lie on, by origin ("x,y"; setDisplayBar), and each bar's window (0: not found). */
  #displayBars = new Map<string, number>();
  /** The windows the other bars told, by their display's origin (setBarWindow), placed or not yet. */
  #barWindows = new Map<string, number>();
  /** Explorer's taskbars on other displays (Shell_SecondaryTrayWnd) the dock hid, by window: given back by window, wherever Explorer moved them since. */
  #secondaryHidden = new Set<number>();
  #secondariesQueued = false;
  #disposed = false;

  private constructor(app: AppHandle, hwnd: HWND, options: DockWindowOptions) {
    this.#app = app;
    this.#hwnd = hwnd;
    this.#options = options;
    excludeFromPeek(hwnd);
    this.#offShell = onShellEvent((event) => this.#onShellEvent(event));
    // Monitors added or removed, resolution, scale or work area changed: lay out again and check
    // that the strip is still reserved.
    this.#offScreens = app.onScreensChange(() => {
      // Auto-hide turned off outside the dock (Windows' settings, another program) gives the hidden
      // taskbar its strip back, below the dock's: only the work area tells, the taskbar stays hidden.
      this.#rehideTaskbar(true);
      void this.layout();
      void this.#verifyReservation();
    });
    // Explorer tells every AppBar when a full-screen app opens or closes (ABN_FULLSCREENAPP).
    this.#offAppBar = app.onAppBarChange(({ change }) => {
      if (change === "fullscreenOpen" || change === "fullscreenClose") this.checkFullscreen();
    });
    if (DockWindow.#hidesTaskbar(options)) this.#hideTaskbar();
    // The watchdog also starts the dock again after a crash; a hide starts it otherwise. Not queued:
    // the AppBar waits for nothing it does. The main bar's alone.
    if (mainBar && !this.#taskbar) void this.#armWatchdog();
    // Exiting without dispose() and settleTaskbar() first leaves no time for the queued calls (an
    // update's restart exits so): given back now, the window held until the taskbar is on screen.
    onExit(() => {
      this.dispose();
      this.#restoreTaskbarNow(true);
    });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.once(signal, () => {
        this.dispose();
        // The restore dispose() queued, once it holds (see #settle).
        void this.settleTaskbar().finally(() => exitApp(0));
      });
    }
    this.layout();
  }

  static #current: DockWindow | null = null;
  /** The dock's window; null once disposed (the dock is quitting). */
  static handle(): HWND | null {
    const dock = DockWindow.#current;
    return dock && !dock.#disposed ? dock.#hwnd : null;
  }

  static #vertical(dock: DockWindow) {
    return dock.#options.edge === "left" || dock.#options.edge === "right";
  }

  /** A point's coordinate along the dock: x on a horizontal dock, y on a vertical one (physical px). */
  static along(p: { x: number; y: number } | null | undefined, area: Area): number {
    const dock = DockWindow.#current;
    const vertical = !!dock && DockWindow.#vertical(dock);
    if (!p) return vertical ? area.y + area.height / 2 : area.x + area.width / 2;
    return vertical ? p.y : p.x;
  }

  /** The centre of a laid-out node's box along the dock, in physical screen px. */
  static #center(dock: DockWindow, box: { x: number; y: number; borderWidth: number; borderHeight: number }) {
    const r = windowRect(dock.#hwnd);
    return DockWindow.#vertical(dock) ? r.top + (box.y + box.borderHeight / 2) * dock.#scale : r.left + (box.x + box.borderWidth / 2) * dock.#scale;
  }

  /** Centre of a dock node (by id) along the dock, in physical screen px; null if it is not laid out. */
  static nodeCenter(id: string): number | null {
    const dock = DockWindow.#current;
    if (!dock) return null;
    const box = dock.#app.layout([id])?.[id];
    return box ? DockWindow.#center(dock, box) : null;
  }

  /** A dock node's border box on screen (physical px); null if it is not laid out. */
  static nodeScreenRect(id: string): { x: number; y: number; width: number; height: number } | null {
    const dock = DockWindow.#current;
    if (!dock) return null;
    const box = dock.#app.layout([id])?.[id];
    if (!box) return null;
    const r = windowRect(dock.#hwnd);
    const s = dock.#scale;
    return { x: Math.round(r.left + box.x * s), y: Math.round(r.top + box.y * s), width: Math.round(box.borderWidth * s), height: Math.round(box.borderHeight * s) };
  }

  /** nodeCenter without blocking the JS thread: resolves once the renderer answers. */
  static async nodeCenterAsync(id: string): Promise<number | null> {
    const dock = DockWindow.#current;
    if (!dock) return null;
    const box = (await dock.#app.layoutAsync([id]).catch(() => undefined))?.[id];
    if (!box || dock.#disposed) return null;
    return DockWindow.#center(dock, box);
  }

  /**
   * Where a popup (menu, preview, tip, flyout) of `width` x `height` physical px opens: beside the
   * dock on its inner side (above a bottom dock, below a top one, right of a left one, left of a
   * right one), `gap` px away, centred on `center` (a coordinate along the dock, see nodeCenter)
   * or the pointer, and kept inside `area`. The taskbar opens its flyouts the same way. `past`: px
   * past the dock's window the bar's edge reaches (its wave), which the gap is kept from.
   */
  static placePopup(width: number, height: number, gap: number, area: Area, center: number | null, fallback = 56, past = 0): { x: number; y: number } {
    const dock = DockWindow.#current;
    const edge = dock ? dock.#options.edge : "bottom";
    const scale = dock ? dock.#scale : 1;
    const vertical = edge === "left" || edge === "right";
    const at = center ?? DockWindow.along(cursorPos(), area);
    const clampX = (x: number) => Math.max(area.x + gap, Math.min(Math.round(x), area.x + area.width - width - gap));
    const clampY = (y: number) => Math.max(area.y + gap, Math.min(Math.round(y), area.y + area.height - height - gap));
    // A floating dock in its strip sits inside the strip's margin.
    const inset = dock && dock.#spansStrip() && dock.#options.mode === "floating" ? Math.round(dock.#options.bottomMargin * scale) : 0;
    const r = dock ? windowRect(dock.#hwnd) : null;
    const thick = Math.round(fallback * scale);
    const away = gap + past;
    if (vertical) {
      const y = clampY(at - height / 2);
      if (edge === "left") return { x: (r ? r.right - inset : area.x + thick) + away, y };
      return { x: (r ? r.left + inset : area.x + area.width - thick) - away - width, y };
    }
    const x = clampX(at - width / 2);
    if (edge === "top") return { x, y: (r ? r.bottom - inset : area.y + thick) + away };
    return { x, y: Math.max(area.y + gap, (r ? r.top + inset : area.y + area.height - thick) - away - height) };
  }

  /**
   * Whether the pointer is on dock node `id` now (physical screen px), across the whole bar where
   * its HitReach reaches.
   */
  static pointerOn(id: string): boolean {
    const dock = DockWindow.#current;
    if (!dock) return false;
    const box = dock.#app.layout([id])?.[id];
    if (!box) return false;
    const r = windowRect(dock.#hwnd);
    const p = cursorPos();
    const s = dock.#scale;
    const x0 = r.left + box.x * s;
    const y0 = r.top + box.y * s;
    const inX = p.x >= x0 && p.x <= x0 + box.borderWidth * s;
    const inY = p.y >= y0 && p.y <= y0 + box.borderHeight * s;
    const inBar = p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    return inBar && (DockWindow.#vertical(dock) ? inY : inX);
  }

  /** The window spans a whole strip (its own AppBar, or the hidden taskbar's) rather than hugging the dock. */
  #spansStrip() {
    return this.#reserved > 0 || this.#covering;
  }

  /**
   * Whether the press a blur's `pointerTarget` names landed on dock node `anchor`: the node itself
   * or one inside its span along the dock (a button's HitReach reaches across the bar, not along it).
   */
  static pressedOn(anchor: string, target: string | undefined): boolean {
    const dock = DockWindow.#current;
    if (!dock || !target) return false;
    if (target === anchor) return true;
    const boxes = dock.#app.layout([anchor, target]);
    const a = boxes?.[anchor];
    const t = boxes?.[target];
    if (!a || !t) return false;
    return DockWindow.#vertical(dock)
      ? t.y >= a.y - 0.5 && t.y + t.borderHeight <= a.y + a.borderHeight + 0.5
      : t.x >= a.x - 0.5 && t.x + t.borderWidth <= a.x + a.borderWidth + 0.5;
  }

  /** The full-width bar replaces the Windows taskbar, so it always hides it. */
  static #hidesTaskbar(options: DockWindowOptions) {
    return options.hideNativeTaskbar || options.mode === "full";
  }

  /** Takes over the app's window; call after `app.ready`. */
  static attach(app: AppHandle, options: DockWindowOptions): DockWindow {
    const handle = app.nativeHandle();
    if (!handle) throw new Error("dock window has no native handle");
    return (DockWindow.#current = new DockWindow(app, Number(handle) as Pointer, options));
  }

  get hwnd() {
    return this.#hwnd;
  }

  update(options: Partial<DockWindowOptions>) {
    const before = this.#options;
    // New settings may fix what made the reservation fail: allow re-registering again.
    this.#lostChecks = 0;
    this.#options = { ...before, ...options };
    const hide = DockWindow.#hidesTaskbar(this.#options);
    if (DockWindow.#hidesTaskbar(before) !== hide) {
      if (hide) this.#hideTaskbar();
      else this.#restoreTaskbar();
    } else if (hide && before.edge !== this.#options.edge) {
      // Moved to another edge: auto-hide at the bottom, the normal state elsewhere.
      this.#rehideTaskbar(true);
    }
    this.layout();
  }

  /** Its thickness in physical px as last asked for. */
  #asked = 0;

  /** Done once the window is as its settings make it: Explorer docks it a moment after it is asked to, and at most every 0.4 s (#dock). */
  static async placed() {
    const dock = DockWindow.#current;
    if (!dock) return;
    await dock.layout();
    const until = performance.now() + 1000;
    while (!dock.#disposed && performance.now() < until) {
      const r = windowRect(dock.#hwnd);
      if (Math.abs((DockWindow.#vertical(dock) ? r.right - r.left : r.bottom - r.top) - dock.#asked) <= 1) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  /** Border-box size in logical px, as reported by the dock view's onSize. */
  setContentSize(width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    if (width === this.#size.width && height === this.#size.height) return;
    this.#size = { width, height };
    this.layout();
  }

  async layout() {
    if (this.#disposed) return;
    const run = ++this.#layoutRun;
    const full = this.#options.mode === "full";
    // The main bar stands in for the main taskbar, which Explorer keeps on the primary display and
    // moves to the display the user makes the main one; another bar lies on its own display.
    const screens = (await this.#app.screens().catch(() => undefined))?.screens;
    if (run !== this.#layoutRun || this.#disposed) return;
    const screen = screens && barScreen(screens);
    if (!screen && !mainBar) {
      // Its display gone: no strip is taken on the one Windows moves the window to.
      if (screens) this.#unreserve();
      return;
    }
    if (screen) this.#scale = screen.scale;

    const edge = this.#options.edge;
    const replaced = this.#replacedTaskbar(screen);
    // Off the bottom edge Windows does not auto-hide its taskbar: it stays in the normal state,
    // hidden, and keeps its strip reserved. The bar and the strip-spanning dock cover that strip.
    if (edge !== "bottom" && replaced && (this.#options.reserveSpace || full)) {
      this.#unreserve();
      if (!this.#size.width) return;
      const r = windowRect(replaced);
      if (r.right - r.left <= 0 || r.bottom - r.top <= 0) return;
      this.#covering = true;
      this.#setBounds({ x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, physical: true });
      return;
    }
    this.#covering = false;

    if (this.#options.reserveSpace) {
      // Not before the first render: the strip's thickness depends on the dock's size.
      if (!this.#size.width) return;
      // The window spans the reserved strip and the view adds the margins.
      const thickness = this.#options.barHeight + (full ? 0 : this.#options.bottomMargin * 2);
      if (screen) this.#moveToScreen(screen, edge);
      this.#dock(edge, thickness, edge === "bottom" ? this.#options.stripOverlap : 0);
      return;
    }
    this.#unreserve();
    if (!screen || !this.#size.width) return;

    const scale = screen.scale;
    const vertical = edge === "left" || edge === "right";
    // The full bar is as thick as the bar height, not its measured content: that fills the window
    // across, so a taller window (the floating dock's edit room, kept on a switch to full) never shrank back.
    const thick = Math.ceil(this.#options.barHeight * scale);
    const width = full ? (vertical ? thick : screen.width) : Math.ceil(this.#size.width * scale);
    const height = full ? (vertical ? screen.height : thick) : Math.ceil(this.#size.height * scale);
    const margin = full ? 0 : Math.round(this.#options.bottomMargin * scale);
    // With the taskbar hidden the dock takes its place; otherwise it stays beside what it reserves.
    const outer = replaced ? screen : screen.workArea;
    // Along the edge: centred, or at its start (left, or top on a side edge) like the taskbar's icons.
    const start = this.#options.align === "left";
    const x = vertical
      ? edge === "left" ? outer.x + margin : outer.x + outer.width - margin - width
      : full ? screen.x : start ? screen.x + margin : screen.x + Math.round((screen.width - width) / 2);
    const y = vertical
      ? full ? screen.y : start ? screen.y + margin : screen.y + Math.round((screen.height - height) / 2)
      : edge === "top" ? outer.y + margin : outer.y + outer.height - margin - height;
    this.#setBounds({ x, y, width, height, physical: true });
  }

  /**
   * Docks the window as an AppBar on the bottom edge, `thickness` logical px reserved and the window
   * `overlap` px over the app above. Only a new thickness or overlap docks again: every ABM_SETPOS
   * makes Explorer recompute the work area and move windows. app.appBar reaches Explorer's
   * Shell_TrayWnd past the dock's own tray host, re-docks on ABN_POSCHANGED and moves the window
   * without touching its z-order (behind a full-screen app it stays behind).
   */
  #dock(edge: TaskbarEdge, thickness: number, overlap: number) {
    this.#asked = (thickness + overlap) * this.#scale;
    if (thickness === this.#reserved && overlap === this.#overlap && edge === this.#reservedEdge) return;
    this.#reserved = thickness;
    this.#overlap = overlap;
    this.#reservedEdge = edge;
    // A new work area holds the window manager (cursor included) for ~0.65 s whatever the app does
    // (measured with a bare AppBar), so a burst of changes (the bar height or margin slider dragged)
    // docks once now and once more with the last values when it settles.
    if (this.#dockSettle) {
      this.#dockPending = true;
      return;
    }
    this.#applyDock();
  }

  #dockSettle: ReturnType<typeof setTimeout> | undefined;
  #dockPending = false;
  /** The last move #moveToScreen made: off which display (its monitor rect) to which screen. */
  #movedTo = "";

  /**
   * An AppBar docks on the display its window is on: off `screen`, the strip is released and the
   * window moved to `screen`'s `edge`, so #dock reserves it there. Once for a display it is moved
   * off to a screen: every docking changes a work area, which runs layout() again
   * (app.onScreensChange), before the window may be seen to have moved.
   */
  #moveToScreen(screen: ScreenInfo, edge: TaskbarEdge) {
    const m = monitorOf(this.#hwnd).monitor;
    const move = `${m.left},${m.top},${m.right},${m.bottom}>${screen.x},${screen.y},${screen.width},${screen.height}`;
    if ((m.left === screen.x && m.top === screen.y) || this.#movedTo === move) return;
    this.#movedTo = move;
    this.#unreserve();
    const r = windowRect(this.#hwnd);
    const width = Math.min(r.right - r.left, screen.width);
    const height = Math.min(r.bottom - r.top, screen.height);
    this.#setBounds({
      x: edge === "right" ? screen.x + screen.width - width : screen.x,
      y: edge === "bottom" ? screen.y + screen.height - height : screen.y,
      width,
      height,
      physical: true,
    });
  }

  /**
   * Windows' taskbar the dock takes the place of: the main bar's while it hides it (#hideTaskbar).
   * Another bar's is the one on its display while the settings have the main bar hide Windows'
   * taskbar, which it does there once this bar lies in its place (setDisplayBar).
   */
  #replacedTaskbar(screen: ScreenInfo | undefined): HWND | null {
    if (mainBar) return this.#taskbar?.hwnd ?? null;
    if (!screen || !DockWindow.#hidesTaskbar(this.#options)) return null;
    return explorerSecondaryTrays().find((tray) => DockWindow.#isOn(tray, screen)) ?? null;
  }

  /** Whether window `hwnd` is on the display whose origin is `display`. */
  static #isOn(hwnd: HWND, display: BarDisplay) {
    const m = monitorOf(hwnd).monitor;
    return m.left === display.x && m.top === display.y;
  }

  /** app.appBar and app.setBounds calls waiting in #explorer. */
  #placesQueued = 0;

  /**
   * Sends app.appBar or app.setBounds in the order the dock asks for them. An appBar (`bar`; Tarve
   * docks on its own thread) waits for every taskbar call asked for before it: the taskbar
   * auto-hides before the dock's AppBar takes its strip, as when they blocked. A setBounds waits
   * for the appBar and setBounds calls before it: on a bar not let go yet it would dock it again.
   */
  #place(send: () => void, bar: boolean) {
    if (!(bar ? this.#queued : this.#placesQueued)) return send();
    this.#placesQueued++;
    this.#enqueue(() => {
      this.#placesQueued--;
      send();
    });
  }

  #appBar(edge: TaskbarEdge | null, options?: { size: number; overlap: number }) {
    // Disposed, the strip was let go at once (#unreserve): a docking still queued must not take it again.
    this.#place(() => (edge === null || !this.#disposed) && this.#app.appBar(edge, options), true);
  }

  #setBounds(bounds: { x: number; y: number; width: number; height: number; physical: true }) {
    this.#asked = DockWindow.#vertical(this) ? bounds.width : bounds.height;
    this.#place(() => this.#app.setBounds(bounds), false);
  }

  #applyDock() {
    this.#appBar(this.#reservedEdge, { size: this.#reserved, overlap: this.#overlap });
    this.#dockSettle = setTimeout(() => {
      this.#dockSettle = undefined;
      if (!this.#dockPending || this.#reserved <= 0 || this.#disposed) return;
      this.#dockPending = false;
      this.#applyDock();
    }, 400);
  }

  #reservedEdge: TaskbarEdge = "bottom";

  /**
   * Lets go of the strip. Disposed (a quit, an exit, an update's restart), at once, ahead of any
   * taskbar call still queued: the exit's hold waits for Windows' taskbar, and both strips stayed
   * reserved meanwhile.
   */
  #unreserve() {
    if (this.#reserved <= 0 && !(this.#disposed && this.#placesQueued)) return;
    this.#reserved = -1;
    this.#dockPending = false;
    clearTimeout(this.#redock);
    if (this.#disposed) this.#app.appBar(null);
    else this.#appBar(null);
  }

  /** Runs `op` after the operations queued before it (see #explorer); a failure is logged. */
  #enqueue(op: () => void | Promise<void>) {
    this.#queued++;
    this.#explorer = this.#explorer
      .then(op)
      .catch((error) => void (error !== TURNED_AWAY && console.error("[dock] taskbar", error)))
      .finally(() => {
        this.#queued--;
      });
  }

  /** Hides Windows' taskbar, the main bar alone: the other bars ask it to (setDisplayBar). */
  #hideTaskbar() {
    if (this.#taskbar || !mainBar) return;
    const tray = explorerTray();
    if (!tray) return;
    clearTimeout(this.#hideRetry);
    const taskbar: HiddenTaskbar = { hwnd: tray, state: null, restored: false };
    this.#taskbar = taskbar;
    this.#unrestored.add(taskbar);
    this.#enqueue(async () => {
      // Armed first: from then on no older dock's watchdog gives the taskbar back or touches the
      // snapshot, which this reads and writes next.
      const watchdog = await this.#armWatchdog();
      // Given back since: the restore queued after this finds nothing changed.
      if (this.#taskbar !== taskbar) return;
      if (!watchdog) return this.#showWithoutWatchdog();
      const state = await this.#stateFound(taskbar);
      if (this.#taskbar !== taskbar) return;
      // Handed over before anything changes: on disk for the next dock, and in the watchdog's memory,
      // which a full disk cannot keep it from.
      const kept = writeTaskbarState(SNAPSHOT, state);
      if (!watchdog.taskbarHidden(state) && !kept) {
        // Or it would give back a state it does not know after the exit.
        watchdog.taskbarRestored();
        console.error("[dock] Windows' taskbar is left shown: neither the disk nor the watchdog took its state");
        this.#taskbar = null;
        this.#unrestored.delete(taskbar);
        void this.layout();
        return;
      }
      taskbar.state = state;
      await this.#setTaskbarState(stateOf(this.#hiddenState(state)));
      if (this.#taskbar !== taskbar) return;
      // Async: a plain ShowWindow on Explorer's window waits for its busy thread (up to ~300 ms).
      showWindowAsync(taskbar.hwnd, SW_HIDE);
      this.#applySecondaries();
    });
  }

  /**
   * The bar on the display whose origin is `display` (physical px, runtime/bar.ts) lies in its place
   * (`on`), or no longer: it left, or its process ended, however it ended. Windows' taskbar on that
   * display is hidden while the dock hides Windows' taskbar at all (the settings), hidden again when
   * Explorer shows it or restarts, and given back once `on` goes false, the setting goes off or the
   * dock ends. A bar's window gone with `on` false (a kill, a crash) has its strip let go. The main
   * bar's alone; displays without a bar keep Windows' taskbar.
   */
  setDisplayBar(display: { x: number; y: number }, on: boolean) {
    // Quitting (disposed), a bar that goes still gives its display's taskbar back.
    if (!mainBar || (this.#disposed && on)) return;
    const key = `${display.x},${display.y}`;
    if (on) this.#displayBars.set(key, this.#barWindows.get(key) || this.#barWindowOn(display));
    else {
      const window = this.#displayBars.get(key);
      if (!this.#displayBars.delete(key)) return;
      this.#releaseGone(window);
    }
    this.#tellBarWindows();
    // Quitting, at once, as its bar goes: the restore queued may still wait for the main taskbar.
    if (this.#disposed) this.#applySecondaries();
    else this.#syncSecondaries();
  }

  /**
   * The window of the bar on `display`, as that bar told it before it docked its AppBar; 0 once its
   * process ended. A bar ended before it lay in its place (a kill, a crash) has its strip let go too,
   * here or, should the dock end first, by the watchdog. The main bar's alone.
   */
  setBarWindow(display: { x: number; y: number }, window: number) {
    if (!mainBar || (this.#disposed && window)) return;
    const key = `${display.x},${display.y}`;
    const before = this.#barWindows.get(key);
    if (window) this.#barWindows.set(key, window);
    else {
      if (!this.#barWindows.delete(key)) return;
      this.#releaseGone(before);
    }
    this.#tellBarWindows();
  }

  /** Explorer keeps the strip of an AppBar whose window is gone reserved: let go. */
  #releaseGone(window: number | undefined) {
    if (window && !isWindow(window)) removeAppBarAsync(window).catch((error: unknown) => console.error("[dock] bar's strip", error));
  }

  /** The window of the bar on `display`: one like the dock's, of another process (each bar is a process with the whole app), on that display; 0 when none is. */
  #barWindowOn(display: BarDisplay): number {
    return Number(windowsLike(this.#hwnd).find((window) => DockWindow.#isOn(window, display)) ?? 0);
  }

  /** Hands the bars' windows to the watchdog, which lets go of the strip of each one gone once the dock has ended. */
  #tellBarWindows() {
    this.#watchdogs?.barWindows([...new Set([...this.#displayBars.values(), ...this.#barWindows.values()])].filter(Boolean));
  }

  /** Brings Explorer's taskbars on the other displays in line (#applySecondaries) after the calls queued before. */
  #syncSecondaries() {
    if (this.#secondariesQueued) return;
    this.#secondariesQueued = true;
    this.#enqueue(() => {
      this.#secondariesQueued = false;
      this.#applySecondaries();
    });
  }

  /**
   * Hides Windows' taskbar on each display a bar lies on (setDisplayBar) while the main one is hidden
   * with its state handed over (#hideTaskbar), and shows each one hidden that is not to be now: its
   * bar gone, the main one given back, or moved by Explorer to a display without a bar. Found on
   * their displays at each call and given back by window, never by a place they may have left. The
   * watchdog learns first: after a kill or crash it shows every one hidden, wherever it is. Quitting
   * (disposed), none is hidden anew and each stays hidden until its bar has gone: the bars end with
   * the dock (runtime/bar-processes.ts endBars), and a taskbar and a bar never lie there at once.
   */
  #applySecondaries() {
    if (!this.#displayBars.size && !this.#secondaryHidden.size) return;
    const wanted = new Set<number>();
    if (this.#disposed) {
      for (const tray of this.#secondaryHidden) {
        if (!isWindow(tray)) continue;
        const m = monitorOf(tray).monitor;
        if (this.#displayBars.has(`${m.left},${m.top}`)) wanted.add(tray);
      }
    } else if (this.#taskbar && this.#taskbar.state !== null && this.#displayBars.size) {
      for (const tray of explorerSecondaryTrays()) {
        const m = monitorOf(tray).monitor;
        if (this.#displayBars.has(`${m.left},${m.top}`)) wanted.add(Number(tray));
      }
    }
    for (const tray of this.#secondaryHidden) if (!wanted.has(tray)) this.#showSecondary(tray);
    if (!wanted.size) return;
    this.#watchdogs?.secondaryTaskbarsHidden(true);
    for (const tray of wanted) {
      this.#secondaryHidden.add(tray);
      // Async, as the main one's.
      if (isWindowVisible(tray)) showWindowAsync(tray, SW_HIDE);
    }
  }

  /** Gives back a taskbar of another display the dock hid, unless Explorer dropped it since; posted, so an exit gives it back too. */
  #showSecondary(tray: number) {
    this.#secondaryHidden.delete(tray);
    if (isWindow(tray) && !isWindowVisible(tray)) showWindowAsync(tray, SW_SHOWNA);
    if (!this.#secondaryHidden.size) this.#watchdogs?.secondaryTaskbarsHidden(false);
  }

  /**
   * No watchdog is alive to give Windows' taskbar back should the dock end (a kill, a crash): it is
   * shown, and another is tried every HIDE_RETRY_MS (#retryHide).
   */
  #showWithoutWatchdog() {
    this.#restoreTaskbar();
    void this.layout();
    clearTimeout(this.#hideRetry);
    this.#hideRetry = setTimeout(() => void this.#retryHide(), HIDE_RETRY_MS);
  }

  /**
   * Starts a watchdog again for the taskbar left shown with none, and hides the taskbar once it has
   * stayed alive WATCHDOG_ALIVE_MS: hidden at once, a watchdog that always ends right after it starts
   * would have it hidden and shown again at every try.
   */
  async #retryHide() {
    if (this.#disposed || !DockWindow.#hidesTaskbar(this.#options)) return;
    const watchdog = await this.#armWatchdog();
    // Hidden since by a change of settings.
    if (this.#disposed || this.#taskbar) return;
    if (!watchdog) return this.#showWithoutWatchdog();
    clearTimeout(this.#hideRetry);
    // Ended before then, it clears this and tries again later (#watchdogEnded).
    this.#hideRetry = setTimeout(
      () => {
        this.#watchdogFailing = false;
        if (!this.#disposed && DockWindow.#hidesTaskbar(this.#options)) this.#hideTaskbar();
      },
      WATCHDOG_ALIVE_MS - (performance.now() - this.#watchdogArmedAt),
    );
  }

  /**
   * The state to give Windows' taskbar back. Hidden, a dock before this one hid it and nothing gave
   * it back yet: the snapshot that dock left or, unknown, shown without auto-hide. Shown, it may be
   * Explorer showing it in a dock's state (after a power cut, a kill then the Start key, Explorer
   * back while the watchdog waits): a snapshot not given back yet wins while the taskbar auto-hides
   * as a dock keeps it (#hiddenState). Otherwise it is its own: the user changed it since, or no
   * dock hid it.
   */
  async #stateFound(taskbar: HiddenTaskbar) {
    taskbar.hwnd = explorerTray() ?? taskbar.hwnd;
    const kept = readTaskbarState(SNAPSHOT);
    if (!isWindowVisible(taskbar.hwnd)) return kept ?? 0;
    const own = await this.#taskbarState();
    return kept !== null && (own & ABS_AUTOHIDE) === (this.#hiddenState(kept) & ABS_AUTOHIDE) ? kept : own;
  }

  /**
   * A helper outside this process and its job that gives the taskbar back after the dock ends,
   * however it ends (an exit, a kill, a crash, its job ending), and starts the dock again after a
   * crash (native/watchdog.ts). Resolves with it once it is armed: from then on no older dock's
   * watchdog gives the taskbar back. A failed start is logged (#watchdogFailed) and resolves null;
   * it is tried again the next time the taskbar is to be hidden. One that ends while the dock runs
   * is started again (#watchdogEnded).
   */
  async #armWatchdog() {
    const start = (this.#watchdog ??= this.#launchWatchdog());
    const watchdog = await start;
    if (watchdog) this.#armed = true;
    else if (this.#watchdog === start) this.#watchdog = null;
    return watchdog;
  }

  async #launchWatchdog() {
    try {
      // Left by the PowerShell watchdog of earlier versions.
      rmSync(join(configDir, "restore-taskbar.ps1"), { force: true });
      // Loaded here: the helper is a build output, and without it only the watchdog fails.
      const watchdog = (this.#watchdogs = await import("./watchdog"));
      const pid = await watchdog.startWatchdog(join(configDir, "watchdog"), this.#hwnd, SNAPSHOT, RELAUNCH);
      this.#watchdogPid = pid;
      this.#watchdogArmedAt = performance.now();
      // Bars placed before the first watchdog had no memory to be told in.
      this.#tellBarWindows();
      watchdog.watchdogEnded(pid).then(
        () => this.#watchdogEnded(pid),
        (error: unknown) => console.error("[dock] watchdog", error),
      );
      return watchdog;
    } catch (error) {
      this.#watchdogFailed(error);
      return null;
    }
  }

  /**
   * The armed watchdog ended while the dock runs. After a run (ended in Task Manager, a crash),
   * another is started at once. Ended right after it started, it failed as one that cannot start,
   * and another would end as fast: Windows' taskbar is shown until one stays alive
   * (#showWithoutWatchdog).
   */
  #watchdogEnded(pid: number) {
    if (this.#disposed || pid !== this.#watchdogPid) return;
    this.#watchdog = null;
    this.#armed = false;
    if (performance.now() - this.#watchdogArmedAt < WATCHDOG_ALIVE_MS) {
      this.#watchdogFailed(new Error("The watchdog ended right after it started"));
      if (DockWindow.#hidesTaskbar(this.#options)) this.#showWithoutWatchdog();
      return;
    }
    this.#watchdogFailing = false;
    console.error("[dock] the watchdog ended: another is started");
    void this.#armWatchdog().then((watchdog) => {
      if (!watchdog && this.#taskbar && !this.#disposed) this.#showWithoutWatchdog();
    });
  }

  /** A watchdog could not start, or ended right after: logged once for a run of them, until one stays alive. */
  #watchdogFailed(error: unknown) {
    if (!this.#watchdogFailing) console.error("[dock] watchdog", error);
    this.#watchdogFailing = true;
  }

  /**
   * Gives the taskbar back after every call queued before it and, once it holds (#settle), lets the
   * watchdog know and drops the snapshot. Quitting, with a watchdog armed, both stay: the watchdog
   * checks the taskbar again once this process has ended, when nothing here can hide it any more
   * (nor a call Tarve still runs, see #setTurnedAway), and drops the snapshot then.
   */
  #restoreTaskbar() {
    const taskbar = this.#taskbar;
    if (!taskbar) return;
    this.#taskbar = null;
    this.#enqueue(async () => {
      try {
        // Those of the other displays first: shown at once, with nothing to wait for.
        this.#applySecondaries();
        if (taskbar.restored) return;
        // Null: the hide ended before changing anything (see #hideTaskbar).
        if (taskbar.state !== null && (await this.#settle(taskbar)) && !this.#setTurnedAway && !(this.#disposed && this.#armed)) {
          // Or the watchdog would give this state back after the exit, over one the user chose since.
          this.#watchdogs?.taskbarRestored();
          dropTaskbarState(SNAPSHOT);
        }
        taskbar.restored = true;
        this.#unrestored.delete(taskbar);
      } finally {
        // Ended without seeing it on screen: a quit waits no longer.
        this.#onScreen?.();
      }
    });
  }

  /**
   * Gives `taskbar` its state back and shows it, until it holds them SETTLE_MS in a row: visible, on
   * its monitor unless it auto-hides, and with that auto-hide as Explorer answers. Explorer hides its
   * taskbar once more a moment after auto-hide goes off (measured: within 150 ms), later on a busy
   * machine. True once it held, false after SETTLE_LIMIT_MS.
   */
  async #settle(taskbar: HiddenTaskbar) {
    const state = taskbar.state!;
    const until = performance.now() + SETTLE_LIMIT_MS;
    let since = -1;
    while (performance.now() < until) {
      const tray = explorerTray();
      const autoHide = tray ? await this.#readTaskbarState() : null;
      if (tray && autoHide !== null && (autoHide & ABS_AUTOHIDE) === (state & ABS_AUTOHIDE) && taskbarShown(tray, state)) {
        if (since < 0) {
          since = performance.now();
          this.#onScreen?.();
        } else if (performance.now() - since >= SETTLE_MS) return true;
      } else {
        since = -1;
        if (tray) {
          taskbar.hwnd = tray;
          if (autoHide !== null && (autoHide & ABS_AUTOHIDE) !== (state & ABS_AUTOHIDE)) await this.#writeTaskbarState(state);
          // A plain ShowWindow, on a worker.
          if (!isWindowVisible(tray)) await showWindowOffThread(tray, SW_SHOWNA);
        }
        // Explorer is not running: no taskbar to wait for.
        else this.#onScreen?.();
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  /**
   * Explorer's taskbar state as ABS_* bits; null when Explorer does not answer. Disposed, the dock
   * is quitting: its window may have closed, and Tarve answers no request then.
   */
  async #readTaskbarState(): Promise<number | null> {
    if (this.#disposed) return taskbarStateAsync();
    const state = await this.#app.taskbarState().catch((error: unknown) => this.#turnedAway(error));
    return state.error ? null : (state.autoHide ? ABS_AUTOHIDE : 0) | (state.alwaysOnTop ? ABS_ALWAYSONTOP : 0);
  }

  async #writeTaskbarState(state: number) {
    if (this.#disposed) await setTaskbarStateAsync(state);
    else await this.#setTaskbarState(stateOf(state));
  }

  /**
   * Gives the taskbar back before returning, with blocking calls: the session or the process ends
   * right after, with no time for the queued ones nor to see this hold. An exit (`untilShown`) holds
   * the process, and the dock's window drawn with it, until the taskbar is on screen or CLOSE_WAIT_MS
   * passed (see close()); a session end does not wait for it. The snapshot stays: the watchdog gives
   * the taskbar back once more after the exit and drops it then; with none, the next dock gives this
   * state back.
   */
  #restoreTaskbarNow(untilShown = false) {
    this.#taskbar = null;
    for (const tray of [...this.#secondaryHidden]) this.#showSecondary(tray);
    const pending = [...this.#unrestored];
    this.#unrestored.clear();
    for (const taskbar of pending) taskbar.restored = true;
    const last = pending.filter((taskbar) => taskbar.state !== null).pop();
    // None got past its snapshot: Explorer's state was not changed.
    if (!last || last.state === null) return;
    setTaskbarState(last.state);
    showWindow(last.hwnd, SW_SHOWNA);
    if (!untilShown) return;
    for (const until = performance.now() + CLOSE_WAIT_MS; performance.now() < until; Bun.sleepSync(10)) {
      const tray = explorerTray();
      if (!tray || taskbarShown(tray, last.state)) return;
    }
  }

  /**
   * Done once the restore dispose() queued has ended, after the calls before it: the taskbar held
   * (#settle), or the watchdog goes on after the exit. Call after dispose(), before the process exits.
   */
  async settleTaskbar() {
    await this.#explorer;
  }

  /**
   * Gets out of the way of a full-screen window as soon as one takes the screen, and comes back
   * over it while Start, Search, a taskbar flyout or Task View is in front, as Explorer's taskbar
   * does. Driven by the shell's full-screen notice to the dock's AppBar and by shell events
   * (foreground change, foreground window resized, a window shown, gone, minimized or cloaked);
   * what decides is the window in front
   * (fullscreenAppActive), never the notice itself.
   *
   * Explorer drops its taskbar to the bottom of the z-order and raises it again for Start; raising
   * a window above the app in front takes foreground rights only the shell has (measured: the
   * dock's HWND_TOPMOST was ignored, it stayed under the app and lost "always on top" for good).
   * So the dock stays on top and is cloaked instead (not drawn, no input, AppBar kept: a hidden
   * AppBar loses its strip, windows grow over it and look full-screen themselves).
   */
  checkFullscreen() {
    if (this.#disposed) return false;
    const fullscreen = !shellSurfaceInFront() && fullscreenAppActive(this.#hwnd);
    if (fullscreen !== this.#hiddenForFullscreen) {
      this.#hiddenForFullscreen = fullscreen;
      // Nothing the dock draws can be seen now: pollers and timers rest until it returns.
      setDockCovered(fullscreen);
      this.#applyCloak();
      // With the dock still on top, Explorer does not take the app for full screen and shows its
      // own taskbar over it: it stays hidden in full screen too.
      this.#rehideTaskbar();
    }
    return fullscreen;
  }

  #autoHidden = false;

  /** Auto-hide (dock/auto-hide.ts) has put the dock away: cloaked like in full screen, pointer goes through. */
  setAutoHidden(on: boolean) {
    if (this.#disposed || on === this.#autoHidden) return;
    this.#autoHidden = on;
    this.#applyCloak();
  }

  #applyCloak() {
    const on = this.#hiddenForFullscreen || this.#autoHidden;
    cloak(this.#hwnd, on);
    for (const fn of DockWindow.#cloakListeners) fn(on);
  }

  static #cloakListeners = new Set<(on: boolean) => void>();

  /** Tells `fn` whether the dock is cloaked, now and at each change: its glass and wave windows go with it. */
  static onCloak(fn: (on: boolean) => void) {
    DockWindow.#cloakListeners.add(fn);
    const dock = DockWindow.#current;
    if (dock) fn(dock.#hiddenForFullscreen || dock.#autoHidden);
  }

  /** Whether the dock is cloaked now (full screen, put away by auto-hide). */
  static cloaked(): boolean {
    const dock = DockWindow.#current;
    return !!dock && (dock.#hiddenForFullscreen || dock.#autoHidden);
  }

  /** Physical px per logical px on the dock's screen. */
  static scale(): number {
    const dock = DockWindow.#current;
    return dock ? dock.#scale : 1;
  }

  /**
   * Explorer showing its taskbar again (Start menu, notifications) and Explorer restarting. The
   * AppBar itself is docked again by app.appBar on TaskbarCreated (Tarve 0.13.4); a reservation that
   * still went missing is caught by #verifyReservation. Screens and work areas come from
   * app.onScreensChange, full screen from app.onAppBarChange and the shell events in main.tsx.
   */
  #onShellEvent(event: ShellEvent) {
          if (this.#disposed) return;
          if (event.type === "trayShown" || event.type === "explorerRestarted") this.#rehideTaskbar();
          // Restart, shut down or log off: Windows kills the dock (and its watchdog) without an exit, and
          // Explorer keeps the auto-hide state across the restart (StuckRects3), so the next session had no
          // taskbar at all until the dock started again. Put Explorer's own state back now, while it still
          // runs: the next session starts with Windows' taskbar, which the dock hides when it starts.
          // Windows ends the process once the handler returns (shell-events.ts), so not queued.
          if (event.type === "sessionEnd") this.#restoreTaskbarNow();
  }

  /** Releases the AppBar and docks it anew after a short pause, so Explorer is ready for AppBars. */
  #reregister() {
    this.#unreserve();
    this.#redock = setTimeout(() => void this.layout(), 1500);
  }

  /**
   * The state the hidden taskbar is kept in, whose state from before is `state`: auto-hide at the
   * bottom, so the dock's own AppBar takes the strip; elsewhere Windows ignores auto-hide (Settings
   * says so too), so there it stays in the user's state without auto-hide and keeps its strip, which
   * the dock covers.
   */
  #hiddenState(state: number) {
    return this.#options.edge === "bottom" ? ABS_AUTOHIDE : state & ~ABS_AUTOHIDE;
  }

  /** Explorer's taskbar state as ABS_* bits; with no answer from the shell, both off (as SHAppBarMessage's 0). */
  async #taskbarState() {
    const state = await this.#app.taskbarState().catch((error: unknown) => this.#turnedAway(error));
    if (state.error) console.error("[dock] taskbar state", state.error);
    return (state.autoHide ? ABS_AUTOHIDE : 0) | (state.alwaysOnTop ? ABS_ALWAYSONTOP : 0);
  }

  /**
   * An app.setTaskbarState the app's close turned away ("Native window closed"). Tarve runs it on a
   * native thread of its own, which the close does not stop: it may still reach Explorer after the
   * restore, so the snapshot stays for the watchdog, which gives the taskbar back after the exit.
   */
  #setTurnedAway = false;

  /** Sets Explorer's taskbar state; Tarve leaves it alone when it already is so. */
  async #setTaskbarState(state: { autoHide: boolean; alwaysOnTop?: boolean }) {
    const answer = await this.#app.setTaskbarState(state).catch((error: unknown) => {
      this.#setTurnedAway = true;
      return this.#turnedAway(error);
    });
    if (answer.error) console.error("[dock] taskbar state", answer.error);
  }

  /** close() was called: what Tarve turns away from then on, the close did. */
  #closing = false;
  /** A quit waiting for Windows' taskbar to show (close()): called once it is on screen, or the restore ended. */
  #onScreen: (() => void) | undefined;

  /** A request Tarve turned away: expected once the dock closes its app itself, a failure otherwise. */
  #turnedAway(error: unknown): never {
    throw this.#closing ? TURNED_AWAY : error;
  }

  /** Explorer shows the taskbar again on its own (Start menu, notifications, Explorer restart). */
  #rehideTaskbar(force = false) {
    const taskbar = this.#taskbar;
    if (!taskbar) return;
    // One re-hide waiting is enough for a burst of "shown again" events.
    if (this.#rehideQueued?.taskbar === taskbar) {
      this.#rehideQueued.force ||= force;
      return;
    }
    const request = (this.#rehideQueued = { taskbar, force });
    this.#enqueue(async () => {
      if (this.#rehideQueued === request) this.#rehideQueued = null;
      // Given back since: the restore queued after this one does the rest. Hidden only with its state
      // handed over (#hideTaskbar).
      const state = taskbar.state;
      if (this.#taskbar !== taskbar || state === null) return;
      const tray = explorerTray();
      if (tray && tray !== taskbar.hwnd) taskbar.hwnd = tray;
      if (tray && (request.force || isWindowVisible(tray))) {
        const watchdog = await this.#armWatchdog();
        if (!watchdog) return this.#showWithoutWatchdog();
        watchdog.taskbarHidden(state);
        // ABM_SETSTATE makes Explorer lay its taskbar out again, which shows it once more: only the
        // auto-hide bit is given, which Tarve sets only when it differs, or the two keep answering
        // each other (26 rounds in 30 s while the widgets window opened).
        await this.#setTaskbarState({ autoHide: !!(this.#hiddenState(state) & ABS_AUTOHIDE) });
        if (this.#taskbar !== taskbar) return;
        // Async: a plain ShowWindow on Explorer's window waits for its busy thread (up to ~300 ms).
        showWindowAsync(tray, SW_HIDE);
      }
      // Those of the other displays too: shown again, new after Explorer's restart, or moved.
      this.#applySecondaries();
    });
  }

  /**
   * Checks, on every screens change, that the strip is really reserved: the work area must end
   * where the strip starts. Explorer re-docks moved bars itself (ABN_POSCHANGED); one that dropped
   * the AppBar gets it registered anew, twice at most until the reservation holds again.
   */
  async #verifyReservation() {
    if (this.#reserved <= 0 || this.#disposed || this.#hiddenForFullscreen) return;
    const screen = await this.#app.screen().catch(() => undefined);
    if (!screen || this.#reserved <= 0 || this.#disposed) return;
    const r = windowRect(this.#hwnd);
    const over = Math.round(this.#overlap * screen.scale);
    const w = screen.workArea;
    const edge = this.#reservedEdge;
    // The work area must end where the strip starts.
    const ok =
      edge === "bottom" ? Math.abs(w.y + w.height - (r.top + over)) <= 1
      : edge === "top" ? Math.abs(w.y - r.bottom) <= 1
      : edge === "left" ? Math.abs(w.x - r.right) <= 1
      : Math.abs(w.x + w.width - r.left) <= 1;
    this.#lostChecks = ok ? 0 : this.#lostChecks + 1;
    if (!ok && this.#lostChecks <= 2) this.#reregister();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#offShell();
    this.#offScreens();
    this.#offAppBar();
    clearTimeout(this.#redock);
    clearTimeout(this.#dockSettle);
    clearTimeout(this.#hideRetry);
    try {
      this.#unreserve();
    } catch {
      // The window is already gone, and its AppBar with it.
    }
    this.#restoreTaskbar();
  }

  /**
   * Quits: lets go of the strip and gives the taskbar back (dispose), then closes the app. Closed
   * first, the window takes its AppBar with it, and the work area that moves then had the dock ask
   * Explorer to hide its taskbar again just as the close turned every unanswered request away.
   * Closed only once Windows' taskbar is on screen (#onScreen) or CLOSE_WAIT_MS passed, or the edge
   * is left with neither: the window, an AppBar no more, stays drawn while the taskbar takes the
   * strip beneath or beside it.
   */
  close() {
    this.#closing = true;
    // Still drawn while it waits, but quit: a click must not launch an app or open a menu.
    enableWindow(this.#hwnd, false);
    // Changed by this dock: the restore dispose() queues brings it back.
    const hidden = [...this.#unrestored].some((taskbar) => taskbar.state !== null);
    this.dispose();
    if (!hidden) return this.#app.close();
    const close = () => {
      clearTimeout(wait);
      this.#onScreen = undefined;
      this.#app.close();
    };
    const wait = setTimeout(close, CLOSE_WAIT_MS);
    this.#onScreen = close;
  }

    /** The first of `ids` whose dock node holds the point (window coordinates, logical px), or null. */
      static nodeAt(ids: readonly string[], x: number, y: number): string | null {
        const dock = DockWindow.#current;
        if (!dock) return null;
        const boxes = dock.#app.layout([...ids]);
        for (const id of ids) {
          const b = boxes?.[id];
          if (b && x >= b.x && x < b.x + b.borderWidth && y >= b.y && y < b.y + b.borderHeight) return id;
        }
        return null;
      }
}
