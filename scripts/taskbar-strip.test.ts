import { afterAll, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";
import * as proc from "../src/runtime/proc";

// Explorer's taskbar at the bottom of the screen: it reserves its strip unless it auto-hides.
const explorer = { autoHide: false, visible: true };
const realFfi = { ...ffi };
const realProc = { ...proc };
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
// The watchdog's launcher.
mock.module("../src/runtime/proc", () => ({ ...realProc, output: async () => ({ code: 0, stdout: '{"ReturnValue":0}' }) }));

const realAppData = process.env.APPDATA;
const sandbox = mkdtempSync(join(tmpdir(), "windowsbar-strip-"));
process.env.APPDATA = sandbox;
const { configDir } = await import("../src/config");
const { DockWindow } = await import("../src/native/dock-window");
process.env.APPDATA = realAppData;
mock.module("../src/native/ffi", () => realFfi);
afterAll(() => {
  mock.module("@tarve/core", () => realTarve);
  mock.module("../src/runtime/proc", () => realProc);
  rmSync(sandbox, { recursive: true, force: true });
});

test("the dock takes the bottom of the screen back when auto-hide is turned off outside it", async () => {
  expect(configDir.startsWith(sandbox)).toBe(true);
  mkdirSync(configDir, { recursive: true });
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
  const dock = DockWindow.attach(app, {
    mode: "full", align: "center", reserveSpace: true, hideNativeTaskbar: true, bottomMargin: 8, stripOverlap: 0, barHeight: 48, edge: "bottom",
  });
  try {
    await settle();
    expect(explorer).toEqual({ autoHide: true, visible: false });

    // Windows' settings, or another program: the taskbar stays hidden, and its strip is reserved again.
    explorer.autoHide = false;
    workAreaChanged();
    await settle();
    expect(explorer).toEqual({ autoHide: true, visible: false });
  } finally {
    dock.dispose();
    await dock.settleTaskbar(0);
  }
});