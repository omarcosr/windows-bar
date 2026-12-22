import { expect, mock, test } from "bun:test";
import * as ffi from "../src/native/ffi";

// A borderless game over the whole screen, still the window in front; what Windows says of it changes.
const realFfi = { ...ffi };
const game = { visible: 1, minimized: 0, cloaked: 0 };
const bytes = (view: Uint8Array) => new DataView(view.buffer, view.byteOffset, view.byteLength);
const rect = (view: Uint8Array, offset: number) => [0, 0, 1920, 1080].forEach((v, i) => bytes(view).setInt32(offset + i * 4, v, true));
const windows: Record<string, (...args: any[]) => unknown> = {
  GetForegroundWindow: () => 42,
  GetWindowThreadProcessId: () => 1,
  GetClassNameW: () => 0,
  IsWindowVisible: () => game.visible,
  IsIconic: () => game.minimized,
  IsZoomed: () => 0,
  MonitorFromWindow: () => 7,
  GetMonitorInfoW: (_monitor, info: Uint8Array) => (rect(info, 4), rect(info, 20), 1),
  DwmGetWindowAttribute: (_hwnd, attribute: number, out: Uint8Array) => {
    if (attribute === 14 /* DWMWA_CLOAKED */) bytes(out).setUint32(0, game.cloaked, true);
    else rect(out, 0);
    return 0;
  },
};
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(windows, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
}));
const { fullscreenAppActive } = await import("../src/native/win32");
mock.module("../src/native/ffi", () => realFfi);

test("a borderless game gone from the screen no longer counts as full screen, even while still in front", () => {
  expect(fullscreenAppActive(null)).toBe(true);
  for (const gone of [{ visible: 0 }, { minimized: 1 }, { cloaked: 1 }]) {
    Object.assign(game, { visible: 1, minimized: 0, cloaked: 0 }, gone);
    expect(fullscreenAppActive(null)).toBe(false);
  }
});
