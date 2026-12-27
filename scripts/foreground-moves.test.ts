import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-moves-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData, DO_NOT_TRACK: "1" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    const out = new TextDecoder().decode(result.stdout);
    if (!out) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

/**
 * shell-events.ts with the window in front and the thread each window names as its owner faked
 * (`owners`, `front`); the hooks it makes are real ones, on the test's own thread (a hidden window
 * makes it a GUI thread) or on a thread that cannot be hooked. Windows raise no move events for a
 * hidden window, so the live hook is what is checked. Nothing outside the test process is hooked.
 * `beforeHook(options)` runs before each hook is made; `failLive` refuses the next hook on the
 * live thread, as a failure that is not the thread's.
 */
const PRELUDE = `
  import { mock } from "bun:test";
  import * as tarve from "@tarve/core";
  import * as ffi from "./src/native/ffi.ts";
  import { dlopen } from "bun:ffi";
  const real = { tarve: { ...tarve }, ffi: { ...ffi } };
  const kernel = dlopen("kernel32.dll", { GetCurrentThreadId: { args: [], returns: "u32" } }).symbols;
  const user = dlopen("user32.dll", {
    CreateWindowExW: { args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  }).symbols;
  const text = (s) => Buffer.from(s + "\\0", "utf16le");
  const mine = Number(user.CreateWindowExW(0, text("STATIC"), text("moves"), 0, 0, 0, 10, 10, null, null, null, null));
  const guiThread = kernel.GetCurrentThreadId();
  // A thread that runs but never made a window: what a console window names as its owner (the
  // console app's own thread, conhost owning the window).
  const worker = new Worker(URL.createObjectURL(new Blob([
    'import { dlopen } from "bun:ffi";' +
    'postMessage(dlopen("kernel32.dll", { GetCurrentThreadId: { args: [], returns: "u32" } }).symbols.GetCurrentThreadId());' +
    'setInterval(() => {}, 1000);',
  ], { type: "application/typescript" })));
  const plainThread = await new Promise((resolve) => (worker.onmessage = (event) => resolve(event.data)));
  // No thread has this id: SetWinEventHook refuses it as one that ended.
  const ENDED = 0x7ffffff0;
  const owners = new Map([[mine, { thread: guiThread, pid: 4 }]]);
  let front = 0;
  mock.module("./src/native/ffi.ts", () => ({
    ...real.ffi,
    dlopen: (path, symbols) => {
      const lib = real.ffi.dlopen(path, symbols);
      if (path.toLowerCase() !== "user32.dll" || !("GetForegroundWindow" in symbols)) return lib;
      return {
        ...lib,
        symbols: {
          ...lib.symbols,
          GetForegroundWindow: () => front,
          GetWindowThreadProcessId: (hwnd, out) => {
            const owner = owners.get(Number(hwnd));
            if (!owner) return lib.symbols.GetWindowThreadProcessId(hwnd, out);
            new DataView(out.buffer, out.byteOffset).setUint32(0, owner.pid, true);
            return owner.thread;
          },
        },
      };
    },
  }));
  let core;
  let failLive = false;
  let beforeHook = () => {};
  const hooks = [];
  mock.module("@tarve/core", () => ({
    ...real.tarve,
    messageWindow: (options) => {
      if (options.className === "WindowsBarShellEvents") {
        core = options;
        return { hwnd: 0n, messageIds: {}, dispose() {} };
      }
      beforeHook(options);
      if (failLive && options.winEvents?.some((range) => range.thread === guiThread)) {
        failLive = false;
        throw new Error("messageWindow: SetWinEventHook(0x800b..0x800b) failed");
      }
      const window = real.tarve.messageWindow(options);
      hooks.push({ options, window });
      return window;
    },
  }));
  const logged = [];
  console.error = (...args) => logged.push(args.map(String).join(" ").split("\\n")[0]);
  const events = await import("./src/native/shell-events.ts");
  const seen = [];
  events.startShellEvents((event) => seen.push(event));
  const done = (result) => {
    worker.terminate();
    console.log(JSON.stringify(result));
    process.exit(0);
  };
`;

const FAILED = "[shell-events] Error: messageWindow: SetWinEventHook(0x800b..0x800b) failed";

test("the foreground window's thread that cannot be hooked logs nothing unless the hook failed for a live window thread, and its moves are followed again after", () => {
  const result = run<{ expectedLogged: string[]; followed: boolean; realLogged: string[]; retried: boolean }>(`${PRELUDE}
    // Its thread ended between the look-up and the hook; a console window; one of the dock's own.
    owners.set(0x1001, { thread: ENDED, pid: 4 }).set(0x1002, { thread: plainThread, pid: 4 }).set(0x1003, { thread: guiThread, pid: process.pid });
    // A hook on the window's thread for EVENT_OBJECT_LOCATIONCHANGE is in place.
    const followed = () => hooks.some(({ options, window }) => !window.disposed && options.winEvents.some((range) => range.min === 0x800b && range.thread === guiThread));
    // EVENT_SYSTEM_FOREGROUND, as the core window reports it.
    const toFront = (hwnd) => {
      front = hwnd;
      core.onMessage({ type: "winEvent", event: 3, hwnd: BigInt(hwnd), idObject: 0, idChild: 0, thread: 0, time: 0 });
    };
    toFront(0x1001);
    toFront(0x1002);
    const expectedLogged = [...logged];
    toFront(mine);
    const following = followed();
    toFront(0x1003);
    failLive = true;
    toFront(mine);
    const realLogged = logged.slice(expectedLogged.length);
    // In front again (a dialog of the same thread closed, say): the hook is tried again.
    toFront(mine);
    done({ expectedLogged, followed: following, realLogged, retried: followed() });`);
  expect(result).toEqual({ expectedLogged: [], followed: true, realLogged: [FAILED], retried: true });
}, 30_000);

test("a watched window whose thread ends as its destroy hook is made is reported gone, and nothing is logged", () => {
  const result = run<{ destroyed: number[]; logged: string[] }>(`${PRELUDE}
    owners.set(0x2001, { thread: ENDED, pid: 4 });
    // Its thread ends (its window with it) while the hook on it is made.
    beforeHook = (options) => {
      if (options.winEvents?.some((range) => range.thread === ENDED)) owners.set(0x2001, { thread: 0, pid: 0 });
    };
    events.watchDestroyed([0x2001]);
    // Past DESTROY_SETTLE.
    await Bun.sleep(600);
    done({ destroyed: seen.filter((event) => event.type === "destroyed").map((event) => event.hwnd), logged });`);
  expect(result).toEqual({ destroyed: [0x2001], logged: [] });
}, 30_000);
