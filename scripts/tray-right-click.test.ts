import { afterAll, expect, mock, test } from "bun:test";
import { dlopen } from "../src/native/ffi";
import * as win32 from "../src/native/win32";

// The secondary button as the dock reads it from the system: set here, never pressed for real.
let held = false;
mock.module("../src/native/win32", () => ({ ...win32, secondaryButtonDown: () => held }));
const { clickTrayIcon, onNotifyIcon, releaseTrayIcon, tray } = await import("../src/services/taskbar-host");

const U = dlopen("user32.dll", {
  CreateWindowExW: { args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  DestroyWindow: { args: ["ptr"], returns: "i32" },
  PeekMessageW: { args: ["ptr", "ptr", "u32", "u32", "u32"], returns: "i32" },
}).symbols;

// winuser.h / shellapi.h values.
const WM_MOUSEMOVE = 0x200;
const WM_RBUTTONDOWN = 0x204;
const WM_RBUTTONUP = 0x205;
const WM_CONTEXTMENU = 0x7b;
const NIF_MESSAGE = 0x1;
const NIM_ADD = 0;
const NIM_SETVERSION = 4;
const CALLBACK = 0x400 + 77;

// The icon's owner: a hidden window of this thread, whose queue the test reads.
const owner = U.CreateWindowExW(0, new Uint16Array([..."STATIC"].map((c) => c.charCodeAt(0)).concat(0)), null, 0, 0, 0, 0, 0, null, null, null, null);
afterAll(() => U.DestroyWindow(owner));

const base = { hwnd: owner, uid: 1, flags: NIF_MESSAGE, callback: CALLBACK, tip: "", state: 0, stateMask: 0, version: 0, guid: "" };
onNotifyIcon({ ...base, message: NIM_ADD });
onNotifyIcon({ ...base, message: NIM_SETVERSION, version: 4 });
const icon = tray.icons.find((i) => i.hwnd === owner)!;

/** The callback events the owner received since the last call (a version-4 icon: the event in lParam's low word). */
function received() {
  const msg = new Uint8Array(48);
  const view = new DataView(msg.buffer);
  const events: number[] = [];
  while (U.PeekMessageW(msg, owner, CALLBACK, CALLBACK, 1 /* PM_REMOVE */)) events.push(Number(view.getBigInt64(24, true) & 0xffffn));
  return events;
}

test("a right click held on a tray icon reaches its app's menu only once the button comes up", () => {
  held = true;
  clickTrayIcon(icon, "right", null);
  expect(received()).toEqual([WM_MOUSEMOVE, WM_RBUTTONDOWN]);
  held = false;
  releaseTrayIcon();
  expect(received()).toEqual([WM_RBUTTONUP, WM_CONTEXTMENU]);
});

test("a right click asked for with no button held (the Menu key) plays whole at once", () => {
  held = false;
  clickTrayIcon(icon, "right", null);
  expect(received()).toEqual([WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_CONTEXTMENU]);
  releaseTrayIcon();
  expect(received()).toEqual([]);
});
