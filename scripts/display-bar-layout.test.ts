import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";
import { buildWatchdog } from "./build-watchdog";

// A bar that is not the main one (--bar -1920,200): the display left of the primary one and lower,
// at negative coordinates. Stand-in windows only: no window has these handles.
const DOCK = 0x7fff2001;
const TRAY = 0x7fff2002;
const LEFT_TRAY = 0x7fff2003;

type Box = [left: number, top: number, right: number, bottom: number];
const PRIMARY: Box = [0, 0, 2560, 1600];
const LEFT: Box = [-1920, 200, 0, 1280];
/** The displays, each with its scale, refresh rate and the strip an AppBar reserves at its bottom (physical px). */
const displays: { box: Box; scale: number; hz: number; strip: number }[] = [];

interface Win {
  cls: string;
  box: Box;
  visible: boolean;
}
const windows = new Map<number, Win>();
/** Calls that touch Windows' taskbar, its state or a watchdog: a bar that is not the main one makes none. */
const touched: string[] = [];

const displayAt = (x: number, y: number) => displays.findIndex(({ box: d }) => x >= d[0] && y >= d[1] && x < d[2] && y < d[3]);
const user32: Record<string, (...args: any[]) => unknown> = {
  FindWindowExW: (_parent, after, cls) => {
    const c = cls ? Buffer.from(cls as Uint8Array).toString("utf16le").replace(/\0.*$/s, "") : null;
    const found = [...windows].filter(([, w]) => w.cls === c).map(([hwnd]) => hwnd);
    return found[after ? found.indexOf(Number(after)) + 1 : 0] ?? 0;
  },
  GetWindowThreadProcessId: () => 1,
  IsWindowVisible: (hwnd) => (windows.get(Number(hwnd))?.visible ? 1 : 0),
  ShowWindowAsync: (hwnd) => (touched.push(`ShowWindowAsync ${hwnd}`), 1),
  ShowWindow: (hwnd) => (touched.push(`ShowWindow ${hwnd}`), 1),
  SHAppBarMessage: (message) => (touched.push(`SHAppBarMessage ${message}`), 0),
  GetWindowRect: (hwnd, rect: Uint8Array) => (new Int32Array(rect.buffer, rect.byteOffset, 4).set(windows.get(Number(hwnd))?.box ?? [0, 0, 0, 0]), 1),
  MonitorFromWindow: (hwnd) => {
    const box = windows.get(Number(hwnd))?.box ?? [0, 0, 0, 0];
    return displayAt((box[0] + box[2]) / 2, (box[1] + box[3]) / 2) + 1;
  },
  MonitorFromPoint: (point: bigint) => displayAt(Number(BigInt.asIntN(32, point & 0xffffffffn)), Number(BigInt.asIntN(32, point >> 32n))) + 1,
  GetMonitorInfoW: (monitor, info: Uint8Array) => {
    const d = displays[Number(monitor) - 1];
    if (!d) return 0;
    new Int32Array(info.buffer, info.byteOffset, 9).set([...d.box, ...d.box], 1);
    // MONITORINFOEXW: the device name after it.
    if (info.length >= 104) info.set(Buffer.from(`\\\\.\\DISPLAY${Number(monitor)}\0`, "utf16le"), 40);
    return 1;
  },
  EnumDisplaySettingsW: (device: Uint8Array, _mode, devMode: Uint8Array) => {
    const n = Number(/DISPLAY(\d+)/.exec(Buffer.from(device).toString("utf16le"))?.[1]);
    new DataView(devMode.buffer, devMode.byteOffset).setUint32(184, displays[n - 1]?.hz ?? 0, true);
    return 1;
  },
  GetDC: () => 1,
  // The screen's DC: the primary display's rate.
  GetDeviceCaps: () => displays[0]!.hz,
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
    path === "user32.dll" || path === "shell32.dll"
      ? { symbols: new Proxy({}, { get: (_all, name: string) => async () => (touched.push(`${path} ${name}`), 0) }) }
      : realTarve.openPluginLibrary(path, symbols, owner),
}));
const realBar = { ...(await import("../src/runtime/bar")) };
// Loaded as the main bar's, before the bar is faked: it listens to no main one on this process's input.
await import("../src/runtime/bar-channel");
const barDisplay = { x: LEFT[0], y: LEFT[1] };
mock.module("../src/runtime/bar", () => ({
  ...realBar,
  barDisplay,
  mainBar: false,
  barScreen: <S extends { x: number; y: number; primary: boolean }>(screens: readonly S[]) => screens.find((s) => s.x === barDisplay.x && s.y === barDisplay.y),
}));
// The dock embeds the watchdog's exe, which a clean checkout has not built yet; the watchdog is faked here.
buildWatchdog(true);
const realWatchdog = { ...(await import("../src/native/watchdog")) };
mock.module("../src/native/watchdog", () => ({
  ...realWatchdog,
  startWatchdog: async () => (touched.push("startWatchdog"), 1),
  taskbarHidden: () => (touched.push("taskbarHidden"), true),
  taskbarRestored: () => void touched.push("taskbarRestored"),
  secondaryTaskbarsHidden: () => void touched.push("secondaryTaskbarsHidden"),
  barWindows: () => void touched.push("barWindows"),
}));

const realAppData = process.env.APPDATA;
const sandbox = mkdtempSync(join(tmpdir(), "windowsbar-display-bar-"));
process.env.APPDATA = sandbox;
const { configDir } = await import("../src/config");
const { DockWindow } = await import("../src/native/dock-window");
const { barMonitor } = await import("../src/native/edge-sensor");
const { refreshRate } = await import("../src/native/win32");
process.env.APPDATA = realAppData;
afterAll(() => {
  mock.module("../src/native/ffi", () => realFfi);
  mock.module("@tarve/core", () => realTarve);
  mock.module("../src/runtime/bar", () => realBar);
  mock.module("../src/native/watchdog", () => realWatchdog);
  rmSync(sandbox, { recursive: true, force: true });
});

/** What the dock asked of its window, in order: a move (physical px) or a docking. */
const asked: (string | { x: number; y: number; width: number; height: number })[] = [];
let screensChanged = () => {};
const app: any = {
  nativeHandle: () => DOCK,
  screens: async () => ({
    screens: displays.map(({ box: [left, top, right, bottom], scale, strip }) => ({
      primary: left === 0 && top === 0,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      scale,
      workArea: { x: left, y: top, width: right - left, height: bottom - top - strip },
    })),
  }),
  // The display the window is on.
  screen: async () => (await app.screens()).screens[user32.MonitorFromWindow!(DOCK) as number - 1],
  onScreensChange: (fn: () => void) => ((screensChanged = fn), () => {}),
  onAppBarChange: () => () => {},
  // Docked at the bottom of the display the window is on, Explorer reserves the strip and puts the window on it.
  appBar: (edge: string | null, options?: { size: number }) => {
    asked.push(edge === null ? "let go" : `dock ${edge} ${options?.size}`);
    for (const d of displays) d.strip = 0;
    const d = displays[(user32.MonitorFromWindow!(DOCK) as number) - 1];
    if (edge !== "bottom" || !d) return;
    d.strip = Math.round(options!.size * d.scale);
    windows.get(DOCK)!.box = [d.box[0], d.box[3] - d.strip, d.box[2], d.box[3]];
  },
  setBounds: (bounds: { x: number; y: number; width: number; height: number }) => {
    const { x, y, width, height } = bounds;
    asked.push({ x, y, width, height });
    windows.get(DOCK)!.box = [x, y, x + width, y + height];
  },
  taskbarState: async () => (touched.push("taskbarState"), { autoHide: false, alwaysOnTop: false }),
  setTaskbarState: async () => (touched.push("setTaskbarState"), {}),
};

const BAR = { mode: "floating", align: "center", reserveSpace: false, hideNativeTaskbar: false, bottomMargin: 8, stripOverlap: 0, barHeight: 48, edge: "bottom" } as const;
type Options = Parameters<typeof DockWindow.attach>[1];

/** The primary display and the bar's; the dock's window starts on the primary one, where Windows opens it; Explorer's taskbar on each. */
function reset() {
  displays.splice(0, displays.length, { box: [...PRIMARY], scale: 1.5, hz: 60, strip: 0 }, { box: [...LEFT], scale: 1.25, hz: 144, strip: 0 });
  windows.clear();
  windows.set(DOCK, { cls: "Tarve.Window", box: [0, 0, 1600, 100], visible: true });
  windows.set(TRAY, { cls: "Shell_TrayWnd", box: [0, 1552, 2560, 1600], visible: false });
  windows.set(LEFT_TRAY, { cls: "Shell_SecondaryTrayWnd", box: [-1920, 1232, 0, 1280], visible: true });
  asked.length = 0;
  touched.length = 0;
  mkdirSync(configDir, { recursive: true });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** A bar on the left display with `options`, its content `width` x 48 logical px, for `fn`. */
async function withBar(options: Partial<Options>, fn: (dock: ReturnType<typeof DockWindow.attach>) => Promise<void>, width = 800) {
  reset();
  const dock = DockWindow.attach(app, { ...BAR, ...options });
  try {
    dock.setContentSize(width, 48);
    await settle();
    await fn(dock);
  } finally {
    dock.dispose();
    await dock.settleTaskbar();
    // Neither its start, its life nor its end touched Windows' taskbar, its state or a watchdog.
    expect(touched).toEqual([]);
  }
}

test("a free floating dock lies on its own display, centred at the bottom, at its scale: negative coordinates and all", () =>
  withBar({}, async () => {
    // 800 x 48 logical px at 1.25, 8 px (10 physical) above the display's bottom edge, 1080 px below its top at 200.
    expect(asked).toEqual([{ x: -1920 + (1920 - 1000) / 2, y: 1280 - 10 - 60, width: 1000, height: 60 }]);
    expect(DockWindow.scale()).toBe(1.25);
  }));

test("on every edge, at its start, and as the full bar, it lies on its own display's edge", async () => {
  const cases: [Partial<Options>, { x: number; y: number; width: number; height: number }][] = [
    [{ edge: "top" }, { x: -1460, y: 210, width: 1000, height: 60 }],
    [{ edge: "left" }, { x: -1910, y: 200 + (1080 - 60) / 2, width: 1000, height: 60 }],
    [{ edge: "right" }, { x: -10 - 1000, y: 200 + (1080 - 60) / 2, width: 1000, height: 60 }],
    [{ align: "left" }, { x: -1910, y: 1210, width: 1000, height: 60 }],
    [{ mode: "full" }, { x: -1920, y: 1220, width: 1920, height: 60 }],
  ];
  for (const [options, place] of cases) await withBar(options, async () => expect({ options, place: asked.at(-1) }).toEqual({ options, place }));
});

test("reserving a strip, it moves to its own display before it docks as an AppBar there", () =>
  withBar({ reserveSpace: true }, async () => {
    expect(asked[0]).toEqual({ x: -1920, y: 1280 - 100, width: 1600, height: 100 });
    expect(asked.slice(1)).toEqual(["dock bottom 64"]);
  }));

test("a new scale or resolution of its display lays it out anew there", () =>
  withBar({}, async () => {
    // Taller: its origin stays (a new width moves a display left of the primary one, making it another).
    displays[1]!.scale = 2;
    displays[1]!.box = [-1920, 200, 0, 1400];
    screensChanged();
    await settle();
    expect(DockWindow.scale()).toBe(2);
    expect(asked.at(-1)).toEqual({ x: -1920 + (1920 - 1600) / 2, y: 1400 - 16 - 96, width: 1600, height: 96 });
  }));

test("with its display gone it lets go of its strip and takes none on the display Windows moves its window to", () =>
  withBar({ reserveSpace: true }, async () => {
    asked.length = 0;
    displays.splice(1, 1);
    windows.get(DOCK)!.box = [0, 1500, 1600, 1600];
    screensChanged();
    await settle();
    expect(asked).toEqual(["let go"]);
  }));

test("off the bottom edge, with the settings hiding Windows' taskbar, it covers its own display's taskbar strip, which the main bar hides there", () =>
  withBar({ mode: "full", reserveSpace: true, edge: "top" }, async () => {
    windows.get(LEFT_TRAY)!.box = [-1920, 200, 0, 248];
    screensChanged();
    await settle();
    expect(asked.at(-1)).toEqual({ x: -1920, y: 200, width: 1920, height: 48 });
    expect(asked).not.toContain("dock top 48");
  }));

test("asked to hide a display's taskbar (setDisplayBar), it does nothing: the main bar alone does", () =>
  withBar({ mode: "full", hideNativeTaskbar: true }, async (dock) => {
    dock.setDisplayBar({ x: -1920, y: 200 }, true);
    await settle();
  }));

test("its auto-hide edge and its refresh rate are its own display's", () => {
  reset();
  expect(barMonitor()).toEqual({ left: -1920, top: 200, right: 0, bottom: 1280 });
  expect(refreshRate()).toBe(144);
});
