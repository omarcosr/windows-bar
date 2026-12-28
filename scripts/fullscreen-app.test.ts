import { expect, mock, test } from "bun:test";
import * as ffi from "../src/native/ffi";

// A borderless game over the whole screen, still the window in front; what Windows says of it changes.
const realFfi = { ...ffi };
const game = { visible: 1, minimized: 0, cloaked: 0, zoomed: 0, style: 0 };
const GAME = 42;
/** The displays, and the one each window is on: the game's, and a bar's (another process's window in these tests). */
const displays: Record<number, number[]> = { 1: [0, 0, 1920, 1080], 2: [-1920, -200, 0, 880] };
const displayOf: Record<number, number> = { [GAME]: 1 };
const bytes = (view: Uint8Array) => new DataView(view.buffer, view.byteOffset, view.byteLength);
const rect = (view: Uint8Array, offset: number, display = displayOf[GAME]!) => displays[display]!.forEach((v, i) => bytes(view).setInt32(offset + i * 4, v, true));
const windows: Record<string, (...args: any[]) => unknown> = {
  GetForegroundWindow: () => GAME,
  GetWindowThreadProcessId: () => 1,
  GetClassNameW: () => 0,
  IsWindowVisible: () => game.visible,
  IsIconic: () => game.minimized,
  IsZoomed: () => game.zoomed,
  GetWindowLongPtrW: () => game.style,
  MonitorFromWindow: (hwnd) => displayOf[Number(hwnd)] ?? 1,
  GetMonitorInfoW: (monitor, info: Uint8Array) => (rect(info, 4, Number(monitor)), rect(info, 20, Number(monitor)), 1),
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

test("a maximized window counts as full screen only without its frame", () => {
  Object.assign(game, { visible: 1, minimized: 0, cloaked: 0, zoomed: 1 });
  const WS_MAXIMIZE = 0x1000000;
  for (const [style, full] of [
    [WS_MAXIMIZE, true], // a browser's video, a borderless game
    [WS_MAXIMIZE | 0xc00000 | 0x40000, false],
    [WS_MAXIMIZE | 0xc00000, false],
    [WS_MAXIMIZE | 0x40000, false], // its own title bar
    [WS_MAXIMIZE | 0x800000, true], // WS_BORDER alone is part of WS_CAPTION
  ] as const) {
    game.style = style;
    expect(fullscreenAppActive(null)).toBe(full);
  }
  Object.assign(game, { zoomed: 0, style: 0x40000 });
  expect(fullscreenAppActive(null)).toBe(true);
});

test("full screen on one display counts only for the bar on that display, at negative coordinates too", () => {
  Object.assign(game, { visible: 1, minimized: 0, cloaked: 0, zoomed: 0, style: 0 });
  const [PRIMARY_BAR, LEFT_BAR] = [43, 44];
  Object.assign(displayOf, { [PRIMARY_BAR]: 1, [LEFT_BAR]: 2 });
  try {
    expect([fullscreenAppActive(PRIMARY_BAR), fullscreenAppActive(LEFT_BAR)]).toEqual([true, false]);
    displayOf[GAME] = 2;
    expect([fullscreenAppActive(PRIMARY_BAR), fullscreenAppActive(LEFT_BAR)]).toEqual([false, true]);
  } finally {
    displayOf[GAME] = 1;
  }
});
