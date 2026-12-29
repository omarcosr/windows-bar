import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";
import { buildWatchdog } from "./build-watchdog";

// The main bar (no --bar argument) hiding Windows' taskbars on the displays other bars lie on
// (DockWindow.setDisplayBar), on stand-in windows: no window has these handles, so a call that got
// past the fakes would reach nothing.
const TRAY = 0x7fff1001;
const DOCK = 0x7fff1002;
const LEFT_TRAY = 0x7fff1003;
const RIGHT_TRAY = 0x7fff1004;
const LEFT_BAR = 0x7fff1005;

type Box = [left: number, top: number, right: number, bottom: number];
/** The displays: the primary one, one left of it and lower (negative x), one right of it. */
const DISPLAYS: Box[] = [
  [0, 0, 2560, 1600],
  [-1920, 200, 0, 1280],
  [2560, 0, 4480, 1080],
];
const displays: Box[] = [];
const LEFT = { x: -1920, y: 200 };
const RIGHT = { x: 2560, y: 0 };

interface Win {
  cls: string;
  title?: string;
  box: Box;
  visible: boolean;
}
/** The top-level windows, in z-order. */
const windows = new Map<number, Win>();
/** Explorer's taskbars' auto-hide, which ABM_SETSTATE sets for all of them. */
const explorer = { autoHide: false };
/** Classes FindWindowEx was asked for, in order. */
const lookups: (string | null)[] = [];
/** Strips Explorer was told to let go of (ABM_REMOVE), by window. */
const removed: number[] = [];
/** Each ShowWindowAsync hiding a taskbar of another display, with what the watchdog had been told then. */
const secondaryHides: { tray: number; told: boolean }[] = [];

const decode = (text: unknown) => (text ? Buffer.from(text as Uint8Array).toString("utf16le").replace(/\0.*$/s, "") : null);
const write = (buffer: Uint8Array, text: string) => (new Uint8Array(buffer.buffer, buffer.byteOffset).set(Buffer.from(text, "utf16le")), text.length);
const displayOf = (box: Box) => displays.findIndex((d) => box[0] >= d[0] && box[1] >= d[1] && box[0] < d[2] && box[1] < d[3]);
const show = (hwnd: number, cmd: number) => {
  const window = windows.get(Number(hwnd));
  if (window?.cls === "Shell_SecondaryTrayWnd" && cmd === 0) secondaryHides.push({ tray: Number(hwnd), told: keeper.secondaries });
  if (window) window.visible = cmd !== 0;
  return 1;
};

const user32: Record<string, (...args: any[]) => unknown> = {
  FindWindowExW: (_parent, after, cls, title) => {
    const c = decode(cls);
    const t = decode(title);
    lookups.push(c);
    const found = [...windows].filter(([, w]) => w.cls === c && (t === null || w.title === t)).map(([hwnd]) => hwnd);
    return found[after ? found.indexOf(Number(after)) + 1 : 0] ?? 0;
  },
  GetWindowThreadProcessId: () => 1,
  IsWindowVisible: (hwnd) => (windows.get(Number(hwnd))?.visible ? 1 : 0),
  IsWindow: (hwnd) => (windows.has(Number(hwnd)) ? 1 : 0),
  ShowWindowAsync: show,
  ShowWindow: show,
  GetWindowRect: (hwnd, rect: Uint8Array) => (new Int32Array(rect.buffer, rect.byteOffset, 4).set(windows.get(Number(hwnd))?.box ?? [0, 0, 0, 0]), 1),
  MonitorFromWindow: (hwnd) => displayOf(windows.get(Number(hwnd))?.box ?? [0, 0, 0, 0]) + 1,
  GetMonitorInfoW: (monitor, info: Uint8Array) => {
    const d = displays[Number(monitor) - 1] ?? [0, 0, 0, 0];
    new Int32Array(info.buffer, info.byteOffset, 9).set([...d, ...d], 1);
    return 1;
  },
  GetClassNameW: (hwnd, text: Uint8Array) => write(text, windows.get(Number(hwnd))?.cls ?? ""),
  InternalGetWindowText: (hwnd, text: Uint8Array) => write(text, windows.get(Number(hwnd))?.title ?? ""),
  // shell32's, through the same fake: ABM_REMOVE, ABM_GETSTATE, ABM_SETSTATE.
  SHAppBarMessage: (message: number, data: Uint8Array) => {
    const view = new DataView(data.buffer, data.byteOffset);
    if (message === 1) removed.push(Number(view.getBigUint64(8, true)));
    if (message === 4) return explorer.autoHide ? 1 : 0;
    if (message === 10) explorer.autoHide = (view.getUint32(40, true) & 1) !== 0;
    return 1;
  },
};
const realFfi = { ...ffi };
const realTarve = { ...tarve };
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(user32, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
}));
mock.module("@tarve/core", () => ({
  ...realTarve,
  setWindowPeek() {},
  openPluginLibrary: (path: string, symbols: any, owner: string) =>
    path === "user32.dll"
      ? { symbols: { ShowWindow: async (hwnd: number, cmd: number) => show(hwnd, cmd), SetWindowPos: async () => 0 } }
      : path === "shell32.dll"
        ? { symbols: { SHAppBarMessage: async (message: number, data: Uint8Array) => user32.SHAppBarMessage!(message, data) } }
        : realTarve.openPluginLibrary(path, symbols, owner),
}));
/** What the dock told the watchdog: the taskbar hidden, the other displays' taskbars hidden, the bars' windows. */
const keeper = { secondaries: false, bars: [] as number[], restored: 0 };
// The dock embeds the watchdog's exe, which a clean checkout has not built yet; the watchdog is faked here.
buildWatchdog(true);
const realWatchdog = { ...(await import("../src/native/watchdog")) };
mock.module("../src/native/watchdog", () => ({
  ...realWatchdog,
  startWatchdog: async () => 1,
  watchdogEnded: () => new Promise<void>(() => {}),
  taskbarHidden: () => true,
  taskbarRestored: () => void keeper.restored++,
  secondaryTaskbarsHidden: (on: boolean) => void (keeper.secondaries = on),
  barWindows: (bars: readonly number[]) => void (keeper.bars = [...bars]),
}));
const exitHandlers: (() => void)[] = [];
const realExit = { ...(await import("../src/services/exit")) };
mock.module("../src/services/exit", () => ({ ...realExit, onExit: (fn: () => void) => (exitHandlers.push(fn), () => {}) }));
const shellListeners = new Set<(event: { type: string }) => void>();
const realShellEvents = { ...(await import("../src/native/shell-events")) };
mock.module("../src/native/shell-events", () => ({
  ...realShellEvents,
  onShellEvent: (listener: (event: { type: string }) => void) => (shellListeners.add(listener), () => void shellListeners.delete(listener)),
}));

const realAppData = process.env.APPDATA;
const sandbox = mkdtempSync(join(tmpdir(), "windowsbar-display-bars-"));
process.env.APPDATA = sandbox;
const { configDir } = await import("../src/config");
const { DockWindow } = await import("../src/native/dock-window");
process.env.APPDATA = realAppData;
afterAll(() => {
  mock.module("../src/native/ffi", () => realFfi);
  mock.module("@tarve/core", () => realTarve);
  mock.module("../src/native/watchdog", () => realWatchdog);
  mock.module("../src/services/exit", () => realExit);
  mock.module("../src/native/shell-events", () => realShellEvents);
  rmSync(sandbox, { recursive: true, force: true });
});

let screensChanged = () => {};
const app: any = {
  nativeHandle: () => DOCK,
  screens: async () => ({
    screens: displays.map(([left, top, right, bottom]) => ({ primary: left === 0 && top === 0, x: left, y: top, width: right - left, height: bottom - top, scale: 1.5, workArea: { x: left, y: top, width: right - left, height: bottom - top } })),
  }),
  screen: async () => (await app.screens()).screens[0],
  onScreensChange: (fn: () => void) => ((screensChanged = fn), () => {}),
  onAppBarChange: () => () => {},
  appBar() {},
  setBounds() {},
  taskbarState: async () => ({ autoHide: explorer.autoHide, alwaysOnTop: false }),
  setTaskbarState: async (state: { autoHide: boolean }) => ((explorer.autoHide = state.autoHide), { ...state }),
};

const FULL_BAR = { mode: "full", align: "center", reserveSpace: true, hideNativeTaskbar: true, bottomMargin: 8, stripOverlap: 0, barHeight: 48, edge: "bottom" } as const;
type Dock = ReturnType<typeof DockWindow.attach>;

/** Three displays, Explorer's taskbar on each shown, the dock's window on the primary one and the left display's bar's window on its own. */
function reset() {
  displays.splice(0, displays.length, ...DISPLAYS.map((d) => [...d] as Box));
  windows.clear();
  windows.set(TRAY, { cls: "Shell_TrayWnd", box: [0, 1552, 2560, 1600], visible: true });
  windows.set(LEFT_TRAY, { cls: "Shell_SecondaryTrayWnd", box: [-1920, 1232, 0, 1280], visible: true });
  windows.set(RIGHT_TRAY, { cls: "Shell_SecondaryTrayWnd", box: [2560, 1032, 4480, 1080], visible: true });
  windows.set(DOCK, { cls: "Tarve.Window", title: "WindowsBar Dock", box: [0, 1528, 2560, 1600], visible: true });
  windows.set(LEFT_BAR, { cls: "Tarve.Window", title: "WindowsBar Dock", box: [-1920, 1208, 0, 1280], visible: true });
  explorer.autoHide = false;
  Object.assign(keeper, { secondaries: false, bars: [], restored: 0 });
  lookups.length = 0;
  removed.length = 0;
  secondaryHides.length = 0;
  mkdirSync(configDir, { recursive: true });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const visible = () => ({ main: windows.get(TRAY)!.visible, left: windows.get(LEFT_TRAY)?.visible, right: windows.get(RIGHT_TRAY)?.visible });

async function withDock(fn: (dock: Dock) => Promise<void>) {
  reset();
  const dock = DockWindow.attach(app, FULL_BAR);
  try {
    await settle();
    await fn(dock);
  } finally {
    dock.dispose();
    await dock.settleTaskbar();
  }
}

test("a bar placed on a display has Windows' taskbar there hidden with the main one, the watchdog told first; a display without a bar keeps its taskbar", () =>
  withDock(async (dock) => {
    expect(visible()).toEqual({ main: false, left: true, right: true });
    dock.setDisplayBar(LEFT, true);
    await settle();
    expect(visible()).toEqual({ main: false, left: false, right: true });
    expect(secondaryHides).toEqual([{ tray: LEFT_TRAY, told: true }]);
    // The bar's window, for its strip should it be killed.
    expect(keeper.bars).toEqual([LEFT_BAR]);
  }));

test("placed before the main taskbar is hidden, a bar's display has its taskbar hidden only once the main one is", async () => {
  reset();
  explorer.autoHide = false;
  const dock = DockWindow.attach(app, { ...FULL_BAR, mode: "floating", hideNativeTaskbar: false });
  try {
    dock.setDisplayBar(LEFT, true);
    await settle();
    expect(visible()).toEqual({ main: true, left: true, right: true });
    dock.update({ hideNativeTaskbar: true });
    await settle();
    expect(visible()).toEqual({ main: false, left: false, right: true });
  } finally {
    dock.dispose();
    await dock.settleTaskbar();
  }
});

test("hidden again when Explorer shows it, and after Explorer restarts with new taskbar windows", () =>
  withDock(async (dock) => {
    dock.setDisplayBar(LEFT, true);
    await settle();
    windows.get(LEFT_TRAY)!.visible = true;
    for (const listener of [...shellListeners]) listener({ type: "trayShown" });
    await settle();
    expect(visible()).toEqual({ main: false, left: false, right: true });

    // Explorer restarted: its taskbars are new windows, shown.
    windows.delete(LEFT_TRAY);
    windows.get(TRAY)!.visible = true;
    windows.set(LEFT_TRAY + 0x100, { cls: "Shell_SecondaryTrayWnd", box: [-1920, 1232, 0, 1280], visible: true });
    for (const listener of [...shellListeners]) listener({ type: "explorerRestarted" });
    await settle();
    expect({ main: windows.get(TRAY)!.visible, left: windows.get(LEFT_TRAY + 0x100)!.visible, right: windows.get(RIGHT_TRAY)!.visible }).toEqual({ main: false, left: false, right: true });
  }));

test("a taskbar Explorer moved to a display without a bar (the displays arranged anew) is given back, though no place it was hidden at has it", () =>
  withDock(async (dock) => {
    dock.setDisplayBar(LEFT, true);
    await settle();
    // The left display now at another origin: its bar is for the old one.
    displays[1] = [-1920, 0, 0, 1080];
    windows.get(LEFT_TRAY)!.box = [-1920, 1032, 0, 1080];
    screensChanged();
    await settle();
    expect(visible()).toEqual({ main: false, left: true, right: true });
  }));

test("given back when its bar leaves, when the setting goes off, and as its bar goes when the dock quits", async () => {
  await withDock(async (dock) => {
    dock.setDisplayBar(LEFT, true);
    dock.setDisplayBar(RIGHT, true);
    await settle();
    expect(visible()).toEqual({ main: false, left: false, right: false });
    dock.setDisplayBar(LEFT, false);
    await settle();
    expect(visible()).toEqual({ main: false, left: true, right: false });
    dock.update({ mode: "floating", hideNativeTaskbar: false });
    await dock.settleTaskbar();
    expect(visible()).toEqual({ main: true, left: true, right: true });
    expect(keeper.secondaries).toBe(false);
  });
  await withDock(async (dock) => {
    dock.setDisplayBar(LEFT, true);
    dock.setDisplayBar(RIGHT, true);
    await settle();
    expect(visible()).toEqual({ main: false, left: false, right: false });
    // The main taskbar comes back with the dock; each other one only as its bar goes, in the same step.
    dock.dispose();
    await dock.settleTaskbar();
    expect(visible()).toEqual({ main: true, left: false, right: false });
    windows.delete(LEFT_BAR);
    dock.setDisplayBar(LEFT, false);
    expect(visible()).toEqual({ main: true, left: true, right: false });
    await settle();
    expect({ removed, secondaries: keeper.secondaries }).toEqual({ removed: [LEFT_BAR], secondaries: true });
    // Quitting, a bar placed late hides nothing.
    dock.setDisplayBar(LEFT, true);
    expect(visible()).toEqual({ main: true, left: true, right: false });
    dock.setDisplayBar(RIGHT, false);
    expect(visible()).toEqual({ main: true, left: true, right: true });
    expect(keeper.secondaries).toBe(false);
  });
});

test("an exit (an update's restart) and a session end give every taskbar back before returning", async () => {
  for (const end of ["exit", "session end"] as const) {
    await withDock(async (dock) => {
      dock.setDisplayBar(LEFT, true);
      dock.setDisplayBar(RIGHT, true);
      await settle();
      expect({ end, ...visible() }).toEqual({ end, main: false, left: false, right: false });
      if (end === "exit") exitHandlers.at(-1)!();
      else for (const listener of [...shellListeners]) listener({ type: "sessionEnd" });
      expect({ end, ...visible() }).toEqual({ end, main: true, left: true, right: true });
    });
  }
});

test("a bar's window gone as its bar ends (a kill, a crash) has its strip let go; one still there lets go itself", () =>
  withDock(async (dock) => {
    dock.setDisplayBar(LEFT, true);
    await settle();
    dock.setDisplayBar(LEFT, false);
    await settle();
    expect(removed).toEqual([]);
    dock.setDisplayBar(LEFT, true);
    await settle();
    windows.delete(LEFT_BAR);
    dock.setDisplayBar(LEFT, false);
    await settle();
    expect({ removed, bars: keeper.bars }).toEqual({ removed: [LEFT_BAR], bars: [] });
  }));

test("a bar that ends after it told its window but before it lay in its place has its strip let go; the watchdog knows that window meanwhile", () =>
  withDock(async (dock) => {
    await settle();
    dock.setBarWindow(LEFT, LEFT_BAR);
    await settle();
    expect(keeper.bars).toEqual([LEFT_BAR]);
    // Still there as its process ends: it let go itself.
    dock.setBarWindow(LEFT, 0);
    await settle();
    expect({ removed, bars: keeper.bars }).toEqual({ removed: [], bars: [] });
    dock.setBarWindow(LEFT, LEFT_BAR);
    windows.delete(LEFT_BAR);
    dock.setBarWindow(LEFT, 0);
    await settle();
    expect({ removed, bars: keeper.bars }).toEqual({ removed: [LEFT_BAR], bars: [] });
    // Never placed: Windows' taskbar on its display was never hidden.
    expect(visible().left).toBe(true);
  }));

test("with no bar on another display, Explorer's taskbars there are never looked for: re-hides, Explorer's restarts and screen changes run as with one display", () =>
  withDock(async () => {
    windows.get(TRAY)!.visible = true;
    for (const listener of [...shellListeners]) listener({ type: "trayShown" });
    for (const listener of [...shellListeners]) listener({ type: "explorerRestarted" });
    screensChanged();
    await settle();
    expect(visible()).toEqual({ main: false, left: true, right: true });
    expect(lookups.filter((cls) => cls !== "Shell_TrayWnd")).toEqual([]);
  }));
