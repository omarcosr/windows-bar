import { afterAll, expect, mock, test } from "bun:test";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";

// The main bar (no --bar argument) opening Windows' Start: as before, SC_TASKLIST to Explorer's main
// taskbar, a stand-in no window has the handle of; no UI Automation, no other display's taskbar.
const TRAY = 0x7fff4001;
const posted: [hwnd: number, message: number, wParam: bigint][] = [];
const lookups: (string | null)[] = [];
let uiaOpened = 0;

const user32: Record<string, (...args: any[]) => unknown> = {
  FindWindowExW: (_parent, after, cls) => {
    const c = cls ? Buffer.from(cls as Uint8Array).toString("utf16le").replace(/\0.*$/s, "") : null;
    lookups.push(c);
    return c === "Shell_TrayWnd" && !after ? TRAY : 0;
  },
  GetWindowThreadProcessId: () => 1,
  PostMessageW: (hwnd, message, wParam) => (posted.push([Number(hwnd), message, BigInt(wParam)]), 1),
};
const realFfi = { ...ffi };
const realTarve = { ...tarve };
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(user32, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
}));
mock.module("@tarve/core", () => ({
  ...realTarve,
  openPluginLibrary: (path: string, symbols: any, owner: string) => {
    if (path === "ole32.dll") uiaOpened++;
    return realTarve.openPluginLibrary(path, symbols, owner);
  },
}));
const { mainBar } = await import("../src/runtime/bar");
const { openStartMenu } = await import("../src/native/desktop");
afterAll(() => {
  mock.module("../src/native/ffi", () => realFfi);
  mock.module("@tarve/core", () => realTarve);
});

test("the main bar opens and closes Start with SC_TASKLIST to Explorer's taskbar, as before: no UI Automation started, no other display's taskbar looked for", async () => {
  expect(mainBar).toBe(true);
  openStartMenu();
  openStartMenu();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect({ posted, uiaOpened, lookups: [...new Set(lookups)] }).toEqual({ posted: [[TRAY, 0x112, 0xf130n], [TRAY, 0x112, 0xf130n]], uiaOpened: 0, lookups: ["Shell_TrayWnd"] });
});
