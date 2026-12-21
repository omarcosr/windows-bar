import { expect, test } from "bun:test";
import type { NotifyIconMessage } from "../src/native/tray-host";
import { onNotifyIcon, tray } from "../src/services/taskbar-host";

// NOTIFYICONDATA uFlags and Shell_NotifyIcon messages, as shellapi.h defines them.
const NIF_MESSAGE = 0x1;
const NIF_TIP = 0x4;
const NIF_SHOWTIP = 0x80;
const NIM_ADD = 0;
const NIM_MODIFY = 1;
const NIM_SETVERSION = 4;

const call = (m: Partial<NotifyIconMessage>): NotifyIconMessage => ({
  message: NIM_MODIFY,
  hwnd: 0,
  uid: 0,
  flags: 0,
  callback: 0,
  tip: "",
  state: 0,
  stateMask: 0,
  version: 0,
  guid: "",
  ...m,
});
const icon = (hwnd: number) => tray.icons.find((i) => i.hwnd === hwnd);

test("an icon first seen in a modify that asks for the standard tooltip is clicked as a version-4 one", () => {
  onNotifyIcon(call({ hwnd: 0x40001, flags: NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP, callback: 0x8001, tip: "GPU" }));
  expect(icon(0x40001)?.version).toBe(4);
});

test("an icon added without a version stays a legacy one, whatever its later modifies carry", () => {
  onNotifyIcon(call({ message: NIM_ADD, hwnd: 0x40002, flags: NIF_MESSAGE | NIF_TIP, callback: 0x8001, tip: "old" }));
  onNotifyIcon(call({ hwnd: 0x40002, flags: NIF_TIP | NIF_SHOWTIP, tip: "old 2" }));
  expect(icon(0x40002)?.version).toBe(0);
});

test("the version an app sets wins over the one inferred", () => {
  onNotifyIcon(call({ hwnd: 0x40003, flags: NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP, callback: 0x8001, tip: "x" }));
  onNotifyIcon(call({ message: NIM_SETVERSION, hwnd: 0x40003, version: 3 }));
  onNotifyIcon(call({ hwnd: 0x40003, flags: NIF_TIP | NIF_SHOWTIP, tip: "y" }));
  expect(icon(0x40003)?.version).toBe(3);
});
