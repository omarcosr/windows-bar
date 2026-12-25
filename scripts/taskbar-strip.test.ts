import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";
import { buildWatchdog } from "./build-watchdog";

// The dock embeds the watchdog, which is faked below.
buildWatchdog(true);
const realWatchdog = { ...(await import("../src/native/watchdog")) };

// Explorer's taskbar at the bottom of the screen: it reserves its strip unless it auto-hides.
const explorer = { autoHide: false, visible: true };
const realFfi = { ...ffi };
const realTarve = { ...tarve };
// No window has these handles: a call that got past the fakes would reach nothing.
const TRAY = 0x7fff0001;
const DOCK = 0x7fff0002;
const user32: Record<string, (...args: any[]) => unknown> = {
  FindWindowExW: () => TRAY,
  GetWindowThreadProcessId: () => 1,
  IsWindowVisible: () => (explorer.visible ? 1 : 0),
  ShowWindowAsync: (_hwnd, cmd: number) => ((explorer.visible = cmd !== 0), 1),
};
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(user32, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
}));
mock.module("@tarve/core", () => ({ ...realTarve, setWindowPeek() {} }));
// Resolves once the watchdog is armed.
const armed = async () => 1;
let watchdog: () => Promise<number> = armed;
mock.module("../src/native/watchdog", () => ({ ...realWatchdog, startWatchdog: () => watchdog() }));

const realAppData = process.env.APPDATA;
const sandbox = mkdtempSync(join(tmpdir(), "windowsbar-strip-"));
process.env.APPDATA = sandbox;
const { configDir } = await import("../src/config");
const { DockWindow } = await import("../src/native/dock-window");
process.env.APPDATA = realAppData;
mock.module("../src/native/ffi", () => realFfi);
afterAll(() => {
  mock.module("@tarve/core", () => realTarve);
  mock.module("../src/native/watchdog", () => realWatchdog);
  rmSync(sandbox, { recursive: true, force: true });
});

let workAreaChanged = () => {};
const screen = { primary: true, x: 0, y: 0, width: 2560, height: 1600, scale: 1.5, workArea: { x: 0, y: 0, width: 2560, height: 1528 } };
const app: any = {
  nativeHandle: () => DOCK,
  screens: async () => ({ screens: [screen] }),
  screen: async () => screen,
  onScreensChange: (fn: () => void) => ((workAreaChanged = fn), () => {}),
  onAppBarChange: () => () => {},
  appBar() {},
  setBounds() {},
  taskbarState: async () => ({ autoHide: explorer.autoHide, alwaysOnTop: false }),
  setTaskbarState: async (state: { autoHide: boolean }) => ((explorer.autoHide = state.autoHide), { ...state }),
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A dock that hides Explorer's taskbar, for `fn`; it quits after. */
type Dock = ReturnType<typeof DockWindow.attach>;

async function withDock(fn: (dock: Dock) => Promise<void>) {
  expect(configDir.startsWith(sandbox)).toBe(true);
  mkdirSync(configDir, { recursive: true });
  Object.assign(explorer, { autoHide: false, visible: true });
  const dock = DockWindow.attach(app, {
    mode: "full", align: "center", reserveSpace: true, hideNativeTaskbar: true, bottomMargin: 8, stripOverlap: 0, barHeight: 48, edge: "bottom",
  });
  try {
    await fn(dock);
  } finally {
    dock.dispose();
    await dock.settleTaskbar(0);
  }
}

test("the dock takes the bottom of the screen back when auto-hide is turned off outside it", () =>
  withDock(async () => {
    await settle();
    expect(explorer).toEqual({ autoHide: true, visible: false });

    // Windows' settings, or another program: the taskbar stays hidden, and its strip is reserved again.
    explorer.autoHide = false;
    workAreaChanged();
    await settle();
    expect(explorer).toEqual({ autoHide: true, visible: false });
  }));

test("Explorer's taskbar is hidden only once the watchdog is armed", async () => {
  let arm: ((pid: number) => void) | undefined;
  watchdog = () => new Promise((resolve) => (arm = resolve));
  try {
    await withDock(async () => {
      await settle();
      expect(explorer).toEqual({ autoHide: false, visible: true });
      arm!(1);
      await settle();
      expect(explorer).toEqual({ autoHide: true, visible: false });
    });
  } finally {
    watchdog = armed;
  }
});

const failed = new Error("Watchdog launch failed: 1 Explorer's taskbar is not running");

test("a watchdog that cannot start is logged, and the taskbar is hidden all the same", async () => {
  watchdog = async () => Promise.reject(failed);
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await withDock(async () => {
      await settle();
      expect(explorer).toEqual({ autoHide: true, visible: false });
      expect(logged).toHaveBeenCalledWith("[dock] watchdog", failed);
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
  }
});

test("a watchdog that could not start is started again the next time the taskbar is hidden, and only then", async () => {
  let launches = 0;
  watchdog = async () => (++launches === 1 ? Promise.reject(failed) : 1);
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const hideAgain = async (dock: Dock) => {
    dock.update({ mode: "floating", hideNativeTaskbar: false });
    await settle();
    dock.update({ mode: "full", hideNativeTaskbar: true });
    await settle();
  };
  try {
    await withDock(async (dock) => {
      await settle();
      expect(launches).toBe(1);
      await hideAgain(dock);
      expect(launches).toBe(2);
      expect(explorer).toEqual({ autoHide: true, visible: false });
      // Armed, it watches for the rest of the dock's life.
      await hideAgain(dock);
      expect(launches).toBe(2);
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
  }
});