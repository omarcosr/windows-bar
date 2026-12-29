import { afterAll, expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Subprocess } from "bun";
import { parseTaskbarState } from "../src/native/taskbar-snapshot";
import { buildWatchdog } from "./build-watchdog";

// No watchdog of these tests reaches the taskbar of this machine's Explorer: each one whose dock
// says it hid the taskbar takes for Explorer's taskbar a window class no window has (NO_TASKBAR) or
// a stand-in Explorer's (fakeExplorer), which gets each of its messages.
const exe = buildWatchdog(true);
const NAME = "windowsbar-watchdog.exe";
const k = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
  GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
  TerminateProcess: { args: ["ptr", "u32"], returns: "i32" },
  QueryFullProcessImageNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  DuplicateHandle: { args: ["i64", "ptr", "ptr", "ptr", "u32", "i32", "u32"], returns: "i32" },
  CreateEventW: { args: ["ptr", "i32", "i32", "ptr"], returns: "ptr" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
  CreateJobObjectW: { args: ["ptr", "ptr"], returns: "ptr" },
  SetInformationJobObject: { args: ["ptr", "i32", "ptr", "u32"], returns: "i32" },
  AssignProcessToJobObject: { args: ["ptr", "ptr"], returns: "i32" },
  TerminateJobObject: { args: ["ptr", "u32"], returns: "i32" },
  IsProcessInJob: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
}).symbols;
const u = dlopen("user32.dll", {
  FindWindowExW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
  IsWindowVisible: { args: ["u64"], returns: "i32" },
  SendMessageTimeoutW: { args: ["u64", "u32", "u64", "i64", "u32", "u32", "ptr"], returns: "i64" },
}).symbols;
const a = dlopen("advapi32.dll", {
  OpenProcessToken: { args: ["i64", "u32", "ptr"], returns: "i32" },
  GetTokenInformation: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
  LookupPrivilegeValueW: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  AdjustTokenPrivileges: { args: ["u64", "i32", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
}).symbols;

type Handle = NonNullable<ReturnType<typeof k.OpenProcess>>;

/** The file `process` runs from. */
function image(process: Handle): string | null {
  const name = new Uint16Array(1024);
  const size = new Uint32Array([name.length]);
  if (!k.QueryFullProcessImageNameW(process, 0, ptr(name), ptr(size))) return null;
  return String.fromCharCode(...name.subarray(0, size[0]));
}

/** The process of Explorer's taskbar in this session (not in Session 0), found as the launcher finds it; 0 without one. */
function explorerTaskbar(): number {
  const tray = Buffer.from("Shell_TrayWnd\0", "utf16le");
  for (let window = u.FindWindowExW(null, null, tray, null); window; window = u.FindWindowExW(null, window, tray, null)) {
    const pid = new Uint32Array(1);
    u.GetWindowThreadProcessId(window, ptr(pid));
    const process = k.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid[0]!);
    if (!process) continue;
    const name = image(process);
    k.CloseHandle(process);
    if (name?.toLowerCase().endsWith("\\explorer.exe")) return pid[0]!;
  }
  return 0;
}

/** Whether process `pid`'s token is elevated (TokenElevation): 1 or 0. */
function elevated(pid: number): number {
  const process = open(pid, 0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */);
  const token = new BigUint64Array(1);
  const elevation = new Uint32Array(1);
  if (a.OpenProcessToken(BigInt(process as unknown as number), 0x8 /* TOKEN_QUERY */, ptr(token))) {
    a.GetTokenInformation(token[0]!, 20 /* TokenElevation */, ptr(elevation), 4, ptr(new Uint32Array(1)));
    k.CloseHandle(Number(token[0]) as never);
  }
  k.CloseHandle(process);
  return elevation[0]!;
}

/**
 * `check`, run with this process's debug privilege laid aside, then as it was. An elevated
 * administrator's PowerShell turns it on (its .NET does), and a step of GitHub's runners runs as one
 * under pwsh: so enabled, it opens any process whatever its DACL, which Explorer's token, the
 * watchdog's, does not.
 */
function withoutDebugPrivilege<T>(check: () => T): T {
  const token = new BigUint64Array(1);
  if (!a.OpenProcessToken(-1n, 0x28 /* TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY */, ptr(token))) throw new Error("OpenProcessToken failed");
  // TOKEN_PRIVILEGES with one LUID_AND_ATTRIBUTES: the count, the LUID, its attributes (0: disabled).
  const off = new Uint32Array(4);
  off[0] = 1;
  if (!a.LookupPrivilegeValueW(null, ptr(Buffer.from("SeDebugPrivilege\0", "utf16le")), ptr(off, 4))) throw new Error("LookupPrivilegeValueW failed");
  // What it changed (nothing where the privilege is not held, or not enabled).
  const before = new Uint32Array(4);
  try {
    if (!a.AdjustTokenPrivileges(token[0]!, 0, ptr(off), off.byteLength, ptr(before), ptr(new Uint32Array(1)))) throw new Error("AdjustTokenPrivileges failed");
    try {
      return check();
    } finally {
      if (before[0]) a.AdjustTokenPrivileges(token[0]!, 0, ptr(before), before.byteLength, null, null);
    }
  } finally {
    k.CloseHandle(Number(token[0]) as never);
  }
}

// The watchdog starts as a child of Explorer's taskbar process: without it there is none to start.
const withTaskbar = test.skipIf(!explorerTaskbar());

/** Taken for Explorer's taskbar by the watchdog of a dock given this: no window has the class, so it waits as for an Explorer that ended. */
const NO_TASKBAR = { WINDOWSBAR_WATCHDOG_TASKBAR: "WindowsBarTest.NoTaskbar" };

const temp = mkdtempSync(join(tmpdir(), "windowsbar-watchdog-"));
const started: Subprocess[] = [];
afterAll(async () => {
  for (const child of started) child.kill();
  endDoubles();
  // Their watchdogs end a moment after them, and their files can be deleted then.
  for (let tries = 1; ; tries++) {
    try {
      return rmSync(temp, { recursive: true, force: true });
    } catch (error) {
      if (tries === 30) throw error;
      await Bun.sleep(100);
    }
  }
});

/**
 * Stands in for the dock's exe, which a watchdog starts again: it notes how it was started in
 * `<its path>.log`, then runs for a while. With no console, as the dock.
 */
const DOUBLE = `
  import { appendFileSync } from "node:fs";
  import { dlopen, ptr } from "bun:ffi";
  const { OpenProcessToken, GetTokenInformation } = dlopen("advapi32.dll", {
    OpenProcessToken: { args: ["i64", "u32", "ptr"], returns: "i32" },
    GetTokenInformation: { args: ["u64", "i32", "ptr", "u32", "ptr"], returns: "i32" },
  }).symbols;
  const token = new BigUint64Array(1);
  OpenProcessToken(-1n, 0x8 /* TOKEN_QUERY */, ptr(token));
  const elevated = new Uint32Array(1);
  GetTokenInformation(token[0], 20 /* TokenElevation */, ptr(elevated), 4, ptr(new Uint32Array(1)));
  const env = process.env;
  appendFileSync(process.execPath + ".log", JSON.stringify({ pid: process.pid, args: process.argv.slice(2), cwd: process.cwd(), marker: env.WINDOWSBAR_TEST_MARKER ?? null, user: env.USERNAME ?? null, elevated: elevated[0] }) + "\\n");
  setTimeout(() => {}, 20_000);`;
const doubleExe = join(temp, "double", "WindowsBar.exe");
mkdirSync(dirname(doubleExe));
writeFileSync(join(temp, "double", "dock.js"), DOUBLE);
const built = Bun.spawnSync([process.execPath, "build", "--compile", "--windows-hide-console", join(temp, "double", "dock.js"), "--outfile", doubleExe], { stdout: "pipe", stderr: "pipe" });
if (built.exitCode !== 0) throw new Error(`The dock's double did not build: ${built.stderr}`);

/**
 * Stands in for Explorer: an explorer.exe whose window, of the class in CLASS, a watchdog given that
 * class takes for Explorer's taskbar. It answers ABM_GETSTATE, ABM_SETSTATE and ABM_REMOVE as
 * Explorer does (WM_COPYDATA, as SHAppBarMessage sends them), and WM_APP + 1 with its state, for the
 * tests. It starts in STATE (auto-hide by default) and hidden unless VISIBLE, as the dock leaves
 * Explorer's taskbar; with REHIDE_MS it hides its window that long after auto-hide goes off, as
 * Explorer may. With SECONDARIES, as many taskbars of other displays (CLASS with ".Secondary"),
 * hidden. At the bottom of the screen and fully transparent: drawn nowhere, never clicked.
 */
const FAKE_EXPLORER = `
  import { dlopen, JSCallback, ptr, read } from "bun:ffi";
  const u = dlopen("user32.dll", {
    RegisterClassW: { args: ["ptr"], returns: "u16" },
    CreateWindowExW: { args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"], returns: "u64" },
    DefWindowProcW: { args: ["u64", "u32", "u64", "ptr"], returns: "i64" },
    ShowWindow: { args: ["u64", "i32"], returns: "i32" },
    PeekMessageW: { args: ["ptr", "ptr", "u32", "u32", "u32"], returns: "i32" },
    TranslateMessage: { args: ["ptr"], returns: "i32" },
    DispatchMessageW: { args: ["ptr"], returns: "i64" },
    SetLayeredWindowAttributes: { args: ["u64", "u32", "u8", "u32"], returns: "i32" },
    GetSystemMetrics: { args: ["i32"], returns: "i32" },
  }).symbols;
  const { GetModuleHandleW } = dlopen("kernel32.dll", { GetModuleHandleW: { args: ["ptr"], returns: "u64" } }).symbols;
  const env = process.env;
  const text = (value) => Buffer.from(value + "\\0", "utf16le");
  let state = Number(env.STATE ?? 1);
  let window = 0n;
  const proc = new JSCallback((hwnd, message, wParam, lParam) => {
    // WM_COPYDATA: COPYDATASTRUCT { dwData, cbData, lpData }; APPBARDATA's lParam at 32, the message at 40.
    if (message === 0x4a && read.u32(lParam, 8) === 64) {
      const data = read.ptr(lParam, 16);
      const command = read.u32(data, 40);
      if (command === 4) return BigInt(state);
      if (command === 10) {
        const was = state;
        state = Number(read.i64(data, 32)) & 3;
        console.log("setstate " + state);
        if (env.REHIDE_MS && was & 1 && !(state & 1))
          setTimeout(() => {
            u.ShowWindow(window, 0);
            console.log("rehidden");
          }, Number(env.REHIDE_MS));
        return 1n;
      }
      if (command === 1) {
        console.log("remove " + read.u32(data, 4));
        return 1n;
      }
      return 0n;
    }
    if (message === 0x8001) return BigInt(state);
    return BigInt(u.DefWindowProcW(hwnd, message, wParam, lParam));
  }, { args: ["u64", "u32", "u64", "ptr"], returns: "i64" });
  const register = (name) => {
    // WNDCLASSW: lpfnWndProc at 8, hInstance at 24, lpszClassName at 64.
    const wc = new BigUint64Array(9);
    wc[1] = BigInt(proc.ptr);
    wc[3] = BigInt(GetModuleHandleW(null));
    wc[8] = BigInt(ptr(name));
    if (!u.RegisterClassW(ptr(wc))) throw new Error("RegisterClassW");
  };
  const name = text(env.CLASS);
  const secondaryName = text(env.CLASS + ".Secondary");
  register(name);
  register(secondaryName);
  const width = u.GetSystemMetrics(0);
  const height = u.GetSystemMetrics(1);
  // WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE; WS_POPUP.
  const create = (cls) => {
    const made = u.CreateWindowExW(0x80000 | 0x20 | 0x80 | 0x8000000, ptr(cls), text("stand-in taskbar"), 0x80000000, 0, height - 48, width, 48, null, null, null, null);
    u.SetLayeredWindowAttributes(made, 0, 0, 2 /* LWA_ALPHA */);
    return made;
  };
  window = create(name);
  if (env.VISIBLE) u.ShowWindow(window, 8 /* SW_SHOWNA */);
  const secondaries = Array.from({ length: Number(env.SECONDARIES ?? 0) }, () => create(secondaryName));
  console.log([window, ...secondaries].join(" "));
  const msg = new Uint8Array(48);
  setInterval(() => {
    while (u.PeekMessageW(ptr(msg), null, 0, 0, 1)) {
      u.TranslateMessage(ptr(msg));
      u.DispatchMessageW(ptr(msg));
    }
  }, 5);`;
const fakeExplorerExe = join(temp, "explorer", "explorer.exe");
mkdirSync(dirname(fakeExplorerExe));
writeFileSync(join(temp, "explorer", "explorer.js"), FAKE_EXPLORER);
const builtExplorer = Bun.spawnSync([process.execPath, "build", "--compile", "--windows-hide-console", join(temp, "explorer", "explorer.js"), "--outfile", fakeExplorerExe], { stdout: "pipe", stderr: "pipe" });
if (builtExplorer.exitCode !== 0) throw new Error(`The stand-in Explorer did not build: ${builtExplorer.stderr}`);

let explorers = 0;
/** A stand-in Explorer (FAKE_EXPLORER): the env that has a watchdog take it for Explorer's taskbar, what it was told, whether it shows and its state. */
async function fakeExplorer(options: { state?: number; visible?: boolean; rehideMs?: number; secondaries?: number } = {}) {
  const className = `WindowsBarTest.Taskbar.${process.pid}.${++explorers}`;
  const env = {
    ...process.env,
    CLASS: className,
    STATE: String(options.state ?? 1),
    ...(options.visible ? { VISIBLE: "1" } : {}),
    ...(options.rehideMs ? { REHIDE_MS: String(options.rehideMs) } : {}),
    ...(options.secondaries ? { SECONDARIES: String(options.secondaries) } : {}),
  };
  const child = Bun.spawn([fakeExplorerExe], { stdout: "pipe", stderr: "inherit", env });
  started.push(child);
  const told: string[] = [];
  let hwnd = 0;
  let secondaries: number[] = [];
  const ready = Promise.withResolvers<void>();
  void (async () => {
    let text = "";
    for await (const chunk of child.stdout) {
      text += new TextDecoder().decode(chunk);
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
        if (!hwnd) {
          [hwnd = 0, ...secondaries] = line.split(" ").map(Number);
          ready.resolve();
        } else told.push(line);
      }
    }
  })();
  await ready.promise;
  return {
    env: { WINDOWSBAR_WATCHDOG_TASKBAR: className },
    /** What it was told, once its output so far is read (exitCode holds this thread meanwhile). */
    told: async () => (await Bun.sleep(100), told),
    visible: () => u.IsWindowVisible(BigInt(hwnd)) === 1,
    /** Whether each of its taskbars of other displays shows. */
    secondariesVisible: () => secondaries.map((secondary) => u.IsWindowVisible(BigInt(secondary)) === 1),
    state: () => {
      const answer = new BigInt64Array(1);
      return u.SendMessageTimeoutW(BigInt(hwnd), 0x8001, 0n, 0n, 2 /* SMTO_ABORTIFHUNG */, 2000, ptr(answer)) ? Number(answer[0]) : null;
    },
  };
}

let targets = 0;
/** A path of its own for the dock's exe to start again: the double, linked there. */
function target() {
  const dir = join(temp, `relaunch-${++targets}`);
  mkdirSync(dir);
  const path = join(dir, "WindowsBar.exe");
  linkSync(doubleExe, path);
  return path;
}

const doubles: number[] = [];
/** The starts of `target` as each noted itself, once one did or `ms` passed. */
async function relaunched(target: string, ms = 0): Promise<{ pid: number; args: string[]; cwd: string; marker: string | null; user: string | null; elevated: number }[]> {
  const log = `${target}.log`;
  const read = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  for (const until = performance.now() + ms; !read().endsWith("\n") && performance.now() < until; ) await Bun.sleep(50);
  const starts = read().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  doubles.push(...starts.map((start) => start.pid));
  return starts;
}

/** Ends the doubles still running, which hold their files. */
function endDoubles() {
  for (const pid of doubles.splice(0)) {
    const process = k.OpenProcess(0x1001 /* PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
    if (!process) continue;
    // Its pid may name another process by now.
    if (image(process)?.toLowerCase().startsWith(temp.toLowerCase())) k.TerminateProcess(process, 0);
    k.CloseHandle(process);
  }
}

let snapshots = 0;
/** A snapshot path of its own (a watchdog lock of its own), with `text` in it, or missing. */
function snapshot(text?: string) {
  const path = join(temp, `taskbar-state-${++snapshots}.json`);
  if (text !== undefined) writeFileSync(path, text);
  return path;
}

let titles = 0;
/** A window title of its own: the window of each dock given it has the same class and title, as two docks' windows. */
const title = () => `WindowsBar test dock ${process.pid}.${++titles}`;

const DOCK = `
  if (process.env.ERROR_LOG) (await import(process.env.ERROR_LOG)).appLoaded();
  const { startWatchdog, taskbarHidden, taskbarRestored, watchdogEnded, secondaryTaskbarsHidden, barWindows } = await import(process.env.MODULE);
  const { dlopen, ptr, read } = await import("bun:ffi");
  if (process.env.DENY) {
    // An empty DACL: not even its user may open it.
    const { InitializeAcl, SetSecurityInfo } = dlopen("advapi32.dll", {
      InitializeAcl: { args: ["ptr", "u32", "u32"], returns: "i32" },
      SetSecurityInfo: { args: ["i64", "i32", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    }).symbols;
    const acl = new Uint8Array(8);
    InitializeAcl(ptr(acl), acl.length, 2 /* ACL_REVISION */);
    // This process, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION.
    const error = SetSecurityInfo(-1n, 6, 4, null, null, ptr(acl), null);
    if (error) throw new Error("SetSecurityInfo: " + error);
  }
  const { CreateWindowExW } = dlopen("user32.dll", {
    CreateWindowExW: { args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  }).symbols;
  const text = (value) => Buffer.from(value + "\\0", "utf16le");
  const window = process.env.WINDOW_TITLE ? Number(CreateWindowExW(0, text("STATIC"), text(process.env.WINDOW_TITLE), 0, 0, 0, 0, 0, null, null, null, null)) : 0;
  const relaunch = process.env.RELAUNCH ? { exe: process.env.RELAUNCH, afterMs: Number(process.env.AFTER_MS) } : undefined;
  console.log("ready");
  setInterval(() => {}, 1 << 30);
  for await (const line of console) {
    // "hide <state>": the state from before handed over (taskbarHidden); "restored": given back while it ran.
    if (line.trim().startsWith("hide")) console.log(taskbarHidden(Number(line.trim().split(" ")[1] ?? 0)) ? "hidden" : "not held");
    else if (line.trim() === "restored") {
      taskbarRestored();
      console.log("restored");
    } else if (line.trim().startsWith("watch")) {
      // "watch <pid>": "ended" once that watchdog has ended (watchdogEnded).
      watchdogEnded(Number(line.trim().split(" ")[1])).then(() => console.log("ended"), (error) => console.log(error.message));
    } else if (line.trim() === "window") console.log(String(window));
    else if (line.trim() === "secondaries") {
      // Explorer's taskbars on other displays hidden too.
      secondaryTaskbarsHidden(true);
      console.log("told");
    } else if (line.trim().startsWith("bars")) {
      // "bars <window> ...": the windows of its bars on other displays.
      barWindows(line.trim().split(" ").slice(1).map(Number));
      console.log("told");
    } else if (line.trim() === "exit") process.exit(0);
    // A native access violation, as in Tarve's code or through FFI.
    else if (line.trim() === "segfault") read.u8(16);
    // A rejection that cannot even be printed (see services/error-log.ts).
    else if (line.trim() === "fatal") Promise.reject({ [Symbol.for("nodejs.util.inspect.custom")]() { throw new Error("not printable"); } });
    else console.log(await startWatchdog(process.env.DIR, window, process.env.SNAPSHOT, relaunch).catch((error) => error.message));
  }`;

interface Dock {
  process: Subprocess<"pipe", "pipe", "inherit" | "ignore">;
  /** The next line it prints. */
  line(): Promise<string>;
}

interface DockOptions {
  dir?: string;
  deny?: boolean;
  /** The exe its watchdog starts again after a crash, and how long it must have run. */
  relaunch?: { exe: string; afterMs: number };
  env?: Record<string, string>;
  /** Its stderr is dropped: Bun prints a crash's report there. */
  quiet?: boolean;
}

/**
 * A process standing in for the dock, with the app's code: once started (see start) it starts its
 * watchdog as the dock does. Killing it is the dock dying.
 */
async function dock(path: string, options: DockOptions = {}): Promise<Dock> {
  const env = {
    ...process.env,
    // Not the bar: its watchdog starts only with a stand-in taskbar.
    ...NO_TASKBAR,
    MODULE: join(import.meta.dir, "..", "src", "native", "watchdog.ts"),
    DIR: options.dir ?? join(temp, "installed"),
    SNAPSHOT: path,
    ...(options.deny ? { DENY: "1" } : {}),
    ...(options.relaunch ? { RELAUNCH: options.relaunch.exe, AFTER_MS: String(options.relaunch.afterMs) } : {}),
    ...options.env,
  };
  const child = Bun.spawn([process.execPath, "-e", DOCK], { stdin: "pipe", stdout: "pipe", stderr: options.quiet ? "ignore" : "inherit", env });
  started.push(child);
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const line = async () => {
    while (!text.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) return text.trim();
      text += decoder.decode(chunk.value, { stream: true });
    }
    const end = text.indexOf("\n");
    const first = text.slice(0, end).trim();
    text = text.slice(end + 1);
    return first;
  };
  expect(await line()).toBe("ready");
  return { process: child, line };
}

/** Writes `line` to `dock`. */
async function tell(dock: Dock, line: string) {
  dock.process.stdin.write(`${line}\n`);
  await dock.process.stdin.flush();
}

/** Has `dock` start its watchdog; resolves with what it printed: the watchdog's pid, or why there is none. */
async function start(dock: Dock) {
  await tell(dock, "go");
  return dock.line();
}

function open(pid: number, access = 0x0010_1000 /* SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION */): Handle {
  const handle = k.OpenProcess(access, 0, pid);
  if (!handle) throw new Error(`process ${pid} cannot be opened`);
  return handle;
}

/** The exit code once the process ends within `ms`, or null while it runs. */
function exitCode(process: Handle, ms: number): number | null {
  if (k.WaitForSingleObject(process, ms) !== 0) return null;
  const code = new Uint32Array(1);
  k.GetExitCodeProcess(process, ptr(code));
  return code[0]!;
}

/** Ends `child` with exit code `code`, as a crash, Task Manager or Stop-Process gives it. */
function end(child: Subprocess, code: number) {
  const process = open(child.pid, 0x0001 /* PROCESS_TERMINATE */);
  k.TerminateProcess(process, code);
  k.CloseHandle(process);
}

/** A stand-in dock and its watchdog, armed; with `hide`, the dock has said it hid the taskbar, whose state from before was `hide` (0 for true). */
async function watched(path: string, options: DockOptions & { hide?: boolean | number } = {}) {
  const standIn = await dock(path, options);
  const pid = await start(standIn);
  expect(pid).toMatch(/^\d+$/);
  if (options.hide !== undefined && options.hide !== false) {
    await tell(standIn, `hide ${Number(options.hide === true ? 0 : options.hide)}`);
    expect(await standIn.line()).toBe("hidden");
  }
  return { dock: standIn.process, watching: open(Number(pid)), standIn, pid: Number(pid) };
}

withTaskbar("it waits for the dock, then does nothing without a snapshot", async () => {
  const path = snapshot();
  const { dock, watching } = await watched(path);
  expect(exitCode(watching, 300)).toBeNull();
  dock.kill();
  expect(exitCode(watching, 3000)).toBe(0);
  expect(existsSync(path)).toBe(false);
}, 15_000);

withTaskbar("a dock learns that its watchdog has ended while it runs (watchdogEnded), and not before", async () => {
  const { dock, watching, standIn, pid } = await watched(snapshot());
  await tell(standIn, `watch ${pid}`);
  const said = standIn.line();
  expect(await Promise.race([said, Bun.sleep(500).then(() => "still running")])).toBe("still running");
  // Ended in Task Manager.
  const terminate = open(pid, 0x0001 /* PROCESS_TERMINATE */);
  k.TerminateProcess(terminate, 1);
  k.CloseHandle(terminate);
  expect(await said).toBe("ended");
  expect(exitCode(watching, 1000)).toBe(1);
  dock.kill();
}, 15_000);

withTaskbar("after any end of a dock that hid the taskbar, an exit, a kill or a crash, it gives the state back and shows the taskbar, then drops the snapshot once it holds", async () => {
  const ends: Record<string, (standIn: Dock) => unknown> = {
    exit: (standIn) => tell(standIn, "exit"),
    kill: (standIn) => end(standIn.process, 1),
    crash: (standIn) => end(standIn.process, 0xc000_0005 /* access violation */),
  };
  const results = await Promise.all(
    Object.entries(ends).map(async ([name, finish]) => {
      const explorer = await fakeExplorer();
      const path = snapshot("0");
      const { standIn, watching } = await watched(path, { env: explorer.env, hide: true });
      await finish(standIn);
      const code = exitCode(watching, 10_000);
      return [name, { code, visible: explorer.visible(), state: explorer.state(), snapshot: existsSync(path), told: await explorer.told() }];
    }),
  );
  const restored = { code: 0, visible: true, state: 0, snapshot: false, told: ["setstate 0"] };
  expect(Object.fromEntries(results)).toEqual({ exit: restored, kill: restored, crash: restored });
}, 30_000);

/** No window has this handle: the window of a bar on another display, gone with the dock. */
const GONE_BAR = 0x7ffe_0001;

withTaskbar("after any end of a dock that also hid Explorer's taskbars on other displays, told after its watchdog was armed, it shows every one of them, by class, and lets go of the strips of the dock's bars whose windows went with it", async () => {
  const ends: Record<string, (standIn: Dock) => unknown> = {
    exit: (standIn) => tell(standIn, "exit"),
    kill: (standIn) => end(standIn.process, 1),
    crash: (standIn) => end(standIn.process, 0xc000_0005 /* access violation */),
  };
  const results = await Promise.all(
    Object.entries(ends).map(async ([name, finish]) => {
      const explorer = await fakeExplorer({ secondaries: 2 });
      const { standIn, watching } = await watched(snapshot("0"), { env: explorer.env, hide: true });
      await tell(standIn, "secondaries");
      expect(await standIn.line()).toBe("told");
      await tell(standIn, `bars ${GONE_BAR}`);
      expect(await standIn.line()).toBe("told");
      await finish(standIn);
      const code = exitCode(watching, 10_000);
      return [name, { code, visible: explorer.visible(), secondaries: explorer.secondariesVisible(), told: await explorer.told() }];
    }),
  );
  const restored = { code: 0, visible: true, secondaries: [true, true], told: [`remove ${GONE_BAR}`, "setstate 0"] };
  expect(Object.fromEntries(results)).toEqual({ exit: restored, kill: restored, crash: restored });
}, 30_000);

withTaskbar("a dock that hid none of Explorer's taskbars on other displays has its watchdog leave them as they are", async () => {
  const explorer = await fakeExplorer({ secondaries: 1 });
  const { standIn, watching } = await watched(snapshot("0"), { env: explorer.env, hide: true });
  end(standIn.process, 1);
  expect(exitCode(watching, 10_000)).toBe(0);
  expect({ visible: explorer.visible(), secondaries: explorer.secondariesVisible(), told: await explorer.told() }).toEqual({ visible: true, secondaries: [false], told: ["setstate 0"] });
}, 20_000);

withTaskbar("Explorer hiding its taskbar again a while after auto-hide goes off, as on a busy machine, gets it shown again before the snapshot goes", async () => {
  const explorer = await fakeExplorer({ rehideMs: 1200 });
  const path = snapshot("0");
  const { standIn, watching } = await watched(path, { env: explorer.env, hide: true });
  const since = performance.now();
  await tell(standIn, "exit");
  expect(exitCode(watching, 10_000)).toBe(0);
  // Seen to hold for 2 s once shown again.
  expect(performance.now() - since).toBeGreaterThan(3000);
  expect({ visible: explorer.visible(), state: explorer.state(), snapshot: existsSync(path), told: await explorer.told() }).toEqual({ visible: true, state: 0, snapshot: false, told: ["setstate 0", "rehidden"] });
}, 20_000);

withTaskbar("a taskbar the dock gave back before its exit, that holds, is left alone, and the snapshot goes", async () => {
  const explorer = await fakeExplorer({ state: 0, visible: true });
  const path = snapshot("0");
  const { standIn, watching } = await watched(path, { env: explorer.env, hide: true });
  await tell(standIn, "exit");
  expect(exitCode(watching, 10_000)).toBe(0);
  expect({ visible: explorer.visible(), snapshot: existsSync(path), told: await explorer.told() }).toEqual({ visible: true, snapshot: false, told: [] });
}, 20_000);

withTaskbar("a newer dock's watchdog armed while it checks the taskbar stops it, and the snapshot stays for that dock", async () => {
  const explorer = await fakeExplorer();
  const path = snapshot("0");
  const older = await watched(path, { env: explorer.env, hide: true });
  const newer = await dock(path, { env: explorer.env });
  // It waits for the lock the older watchdog holds while its dock runs, and takes it while that one checks.
  const launching = start(newer);
  await Bun.sleep(300);
  older.dock.kill();
  expect(await launching).toMatch(/^\d+$/);
  expect(exitCode(older.watching, 5000)).toBe(0);
  expect({ snapshot: readFileSync(path, "utf8"), told: await explorer.told() }).toEqual({ snapshot: "0", told: ["setstate 0"] });
}, 20_000);

/** taskbar-state.json as each case leaves it at `path`, and whether the watchdog can write and drop it. */
const SNAPSHOTS: Record<string, { leave: (path: string) => void; writable: boolean }> = {
  garbage: { leave: (path) => writeFileSync(path, "hidden"), writable: true },
  empty: { leave: (path) => writeFileSync(path, ""), writable: true },
  // Made, then the power went before anything was written: an exclusive write left the snapshot so, the new one only its temporary file.
  "cut between create and write": { leave: (path) => (writeFileSync(path, ""), writeFileSync(`${path}.tmp`, "")), writable: true },
  "a directory": { leave: (path) => mkdirSync(path), writable: false },
  // Refused as a full disk refuses it.
  unwritable: { leave: (path) => (writeFileSync(path, "x"), chmodSync(path, 0o444)), writable: false },
};

withTaskbar("whatever the snapshot holds (garbage, empty, cut short, a directory, unwritable), after an exit, a kill or a crash it gives back the state the dock handed it in memory, shown, and repairs then drops the snapshot where it can", async () => {
  const ends: Record<string, (standIn: Dock) => unknown> = {
    exit: (standIn) => tell(standIn, "exit"),
    kill: (standIn) => end(standIn.process, 1),
    crash: (standIn) => end(standIn.process, 0xc000_0005 /* access violation */),
  };
  const cases = Object.entries(SNAPSHOTS).flatMap(([name, kind]) => Object.entries(ends).map(([how, finish]) => ({ name: `${name}, ${how}`, kind, finish })));
  const results = await Promise.all(
    cases.map(async ({ name, kind, finish }) => {
      const explorer = await fakeExplorer();
      const path = snapshot();
      kind.leave(path);
      // The user's own auto-hide: a 0 left by a fallback would turn it off.
      const { standIn, watching } = await watched(path, { env: explorer.env, hide: 1 });
      await finish(standIn);
      exitCode(watching, 15_000);
      return [name, { visible: explorer.visible(), state: explorer.state(), snapshot: kind.writable ? existsSync(path) : "kept" }] as const;
    }),
  );
  expect(Object.fromEntries(results)).toEqual(Object.fromEntries(cases.map(({ name, kind }) => [name, { visible: true, state: 1, snapshot: kind.writable ? false : "kept" }])));
}, 60_000);

/**
 * A watchdog launched as an older dock launched it: handed the dock and its hidden event, set (the
 * dock hid the taskbar), but no state byte. The snapshot is then all it has.
 */
async function bareWatchdog(path: string, env: Record<string, string>) {
  const standIn = await dock(path, { env });
  const launcher = Bun.spawn([exe, "launch", "0", path], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, ...env } });
  const into = open(launcher.pid, 0x0040 /* PROCESS_DUP_HANDLE */);
  const handles = new BigUint64Array(2);
  expect(k.DuplicateHandle(-1n /* this process */, open(standIn.process.pid), into, ptr(handles), 0, 0, 2 /* DUPLICATE_SAME_ACCESS */)).toBe(1);
  expect(k.DuplicateHandle(-1n, k.CreateEventW(null, 1, 1 /* set */, null), into, ptr(handles, 8), 0, 0, 2)).toBe(1);
  launcher.stdin.write(`${handles[0]} ${handles[1]}\n`);
  await launcher.stdin.end();
  const pid = (await new Response(launcher.stdout).text()).trim();
  expect({ code: await launcher.exited, pid }).toEqual({ code: 0, pid: expect.stringMatching(/^\d+$/) });
  return { standIn, watching: open(Number(pid)) };
}

// What the dock's parseTaskbarState (src/native/taskbar-snapshot.ts) makes of each text: the watchdog
// must read it the same.
const TEXTS = ["0", "1", "2", "3", " 1\r\n", "\t2\n", "", " \n", "4", "01", "+1", "1 1", "1.0", "-0", "\uFEFF1", "\u00A01", "hidden"];

withTaskbar("with no state handed over in memory it reads the snapshot by the dock's rule, and with none it can read gives the taskbar back shown without auto-hide", async () => {
  const results = await Promise.all(
    TEXTS.map(async (text) => {
      const explorer = await fakeExplorer();
      const path = snapshot(text);
      const { standIn, watching } = await bareWatchdog(path, explorer.env);
      standIn.process.kill();
      exitCode(watching, 15_000);
      // Auto-hide alone: Windows no longer keeps always-on-top, which its taskbar always is.
      return [JSON.stringify(text), { visible: explorer.visible(), autoHide: ((explorer.state() ?? -1) & 1) === 1 }] as const;
    }),
  );
  expect(Object.fromEntries(results)).toEqual(Object.fromEntries(TEXTS.map((text) => [JSON.stringify(text), { visible: true, autoHide: ((parseTaskbarState(text) ?? 0) & 1) === 1 }])));
  expect(TEXTS.map(parseTaskbarState)).toEqual([0, 1, 2, 3, 1, 2, null, null, null, null, null, null, null, null, null, null, null]);
}, 90_000);

withTaskbar("with Explorer's taskbar gone, it gives up and leaves the snapshot repaired with the state handed over, for the next dock", async () => {
  for (const [name, { leave }] of Object.entries(SNAPSHOTS).filter(([, kind]) => kind.writable)) {
    const path = snapshot();
    leave(path);
    const { dock, watching } = await watched(path, { env: { ...NO_TASKBAR, WINDOWSBAR_WATCHDOG_WAIT_MS: "500" }, hide: 1 });
    dock.kill();
    expect({ name, code: exitCode(watching, 10_000), snapshot: readFileSync(path, "utf8") }).toEqual({ name, code: 0, snapshot: "1" });
  }
}, 30_000);

withTaskbar("a taskbar the dock gave back while it ran is left alone after its exit, whatever the user set since", async () => {
  const explorer = await fakeExplorer({ state: 1, visible: true });
  const path = snapshot();
  const { standIn, watching } = await watched(path, { env: explorer.env, hide: true });
  await tell(standIn, "restored");
  expect(await standIn.line()).toBe("restored");
  await tell(standIn, "exit");
  expect(exitCode(watching, 10_000)).toBe(0);
  expect({ state: explorer.state(), visible: explorer.visible(), told: await explorer.told() }).toEqual({ state: 1, visible: true, told: [] });
}, 20_000);

withTaskbar("a dock that never hid the taskbar has nothing to give back, whatever snapshot it found", async () => {
  const { dock, watching } = await watched(snapshot("0"), { env: NO_TASKBAR });
  dock.kill();
  // It would wait for Explorer's taskbar to give the state back to.
  expect(exitCode(watching, 3000)).toBe(0);
}, 15_000);

withTaskbar("with no Explorer taskbar it keeps trying, holds up no newer dock's watchdog, and stops once that one is armed", async () => {
  const path = snapshot("0");
  const exe = target();
  const older = await watched(path, { env: NO_TASKBAR, hide: true, relaunch: { exe, afterMs: 0 } });
  end(older.dock, 0xc000_0005 /* access violation */);
  expect(exitCode(older.watching, 2500)).toBeNull();
  const newer = await dock(path, { env: NO_TASKBAR });
  const since = performance.now();
  const pid = await start(newer);
  expect(pid).toMatch(/^\d+$/);
  // Armed as with no older watchdog, well within the 10 s it is given.
  expect(performance.now() - since).toBeLessThan(3000);
  expect(exitCode(older.watching, 2500)).toBe(0);
  expect(readFileSync(path, "utf8")).toBe("0");
  // The newer dock runs: its crashed predecessor is not started again.
  await Bun.sleep(1500);
  expect(await relaunched(exe)).toEqual([]);
  const watching = open(Number(pid));
  newer.process.kill();
  expect(exitCode(watching, 3000)).toBe(0);
}, 20_000);

withTaskbar("it gives up on Explorer's taskbar after its time, then starts the crashed dock again", async () => {
  const exe = target();
  const { dock, watching } = await watched(snapshot("1"), { env: { ...NO_TASKBAR, WINDOWSBAR_WATCHDOG_WAIT_MS: "2000" }, hide: true, relaunch: { exe, afterMs: 0 } });
  end(dock, 0xc000_0005 /* access violation */);
  expect(exitCode(watching, 1000)).toBeNull();
  expect(exitCode(watching, 5000)).toBe(0);
  expect(await relaunched(exe, 5000)).toHaveLength(1);
  endDoubles();
}, 20_000);

withTaskbar("it starts a dock that crashed after its time again, once, as the user starts it", async () => {
  const exe = target();
  // In a job, as under a terminal: the dock started again is not in it.
  const job = k.CreateJobObjectW(null, null)!;
  const standIn = await dock(snapshot(), { relaunch: { exe, afterMs: 300 }, env: { WINDOW_TITLE: title(), WINDOWSBAR_TEST_MARKER: "the dock's" } });
  expect(k.AssignProcessToJobObject(job, open(standIn.process.pid, 0x0101 /* PROCESS_SET_QUOTA | PROCESS_TERMINATE */))).toBe(1);
  const pid = await start(standIn);
  const watching = open(Number(pid));
  await Bun.sleep(400);
  end(standIn.process, 0xc000_0005 /* access violation */);
  expect(exitCode(watching, 3000)).toBe(0);
  const [relaunch] = await relaunched(exe, 5000);
  // Its exe alone, from its folder, with the user's environment rather than the dock's, and Explorer's
  // token, not an elevated dock's: elevated only where Explorer is (an administrator without a split
  // token, as on GitHub's runners).
  expect({ ...relaunch!, cwd: relaunch!.cwd.toLowerCase() }).toEqual({
    pid: expect.any(Number),
    args: [],
    cwd: dirname(exe).toLowerCase(),
    marker: null,
    user: process.env.USERNAME ?? null,
    elevated: elevated(explorerTaskbar()),
  });
  // It outlives the watchdog, outside the dock's job.
  const again = open(relaunch!.pid);
  expect(exitCode(again, 0)).toBeNull();
  const inJob = new Int32Array([1]);
  k.IsProcessInJob(again, job, ptr(inJob));
  expect(inJob[0]).toBe(0);
  await Bun.sleep(1000);
  expect(await relaunched(exe)).toHaveLength(1);
  endDoubles();
  k.CloseHandle(job);
}, 20_000);

/** Runs a stand-in dock whose watchdog starts `exe` again after 300 ms, for 400 ms, then has `end` end it. */
async function crash(exe: string, end: (dock: Dock) => unknown, options: DockOptions = {}) {
  const standIn = await dock(snapshot(), { relaunch: { exe, afterMs: 300 }, ...options });
  const watching = open(Number(await start(standIn)));
  await Bun.sleep(400);
  await end(standIn);
  return { code: await standIn.process.exited, watchdog: exitCode(watching, 5000) };
}

withTaskbar("a crash's exit code starts the dock again: Bun's crash handler, a JS error it cannot handle, an abort, a fail-fast, an access violation", async () => {
  const codes = [3, 7, 134, 0xc000_0409, 0xc000_0005];
  const exes = codes.map(() => target());
  await Promise.all(codes.map((code, i) => crash(exes[i]!, (standIn) => end(standIn.process, code))));
  const starts = await Promise.all(exes.map((exe) => relaunched(exe, 5000)));
  expect(Object.fromEntries(codes.map((code, i) => [code.toString(16), starts[i]!.length]))).toEqual(Object.fromEntries(codes.map((code) => [code.toString(16), 1])));
  endDoubles();
}, 30_000);

withTaskbar("an access violation is a crash of Bun's (exit 3), and starts the dock again", async () => {
  const exe = target();
  // DO_NOT_TRACK: Bun sends no crash report.
  expect(await crash(exe, (standIn) => tell(standIn, "segfault"), { quiet: true, env: { DO_NOT_TRACK: "1" } })).toEqual({ code: 3, watchdog: 0 });
  expect(await relaunched(exe, 5000)).toHaveLength(1);
  endDoubles();
}, 20_000);

withTaskbar("a JS error the dock cannot even print ends it with 7, not Task Manager's 1, and starts it again", async () => {
  const exe = target();
  const env = { ERROR_LOG: join(import.meta.dir, "..", "src", "services", "error-log.ts"), APPDATA: join(temp, "appdata") };
  expect(await crash(exe, (standIn) => tell(standIn, "fatal"), { quiet: true, env })).toEqual({ code: 7, watchdog: 0 });
  expect(await relaunched(exe, 5000)).toHaveLength(1);
  endDoubles();
}, 20_000);

withTaskbar("a bar of the dock on another display, its window like the dock's and still there as the dock crashed, is no other dock: the dock is started again", async () => {
  const exe = target();
  const windowTitle = title();
  const bar = await dock(snapshot(), { env: { WINDOW_TITLE: windowTitle } });
  await tell(bar, "window");
  const barWindow = await bar.line();
  const { watchdog } = await crash(
    exe,
    async (standIn) => {
      await tell(standIn, `bars ${barWindow}`);
      expect(await standIn.line()).toBe("told");
      end(standIn.process, 0xc000_0005 /* access violation */);
    },
    { env: { WINDOW_TITLE: windowTitle } },
  );
  expect(watchdog).toBe(0);
  expect(await relaunched(exe, 5000)).toHaveLength(1);
  endDoubles();
}, 20_000);

withTaskbar("no start again after an exit, a kill, a crash before its time, while another dock runs or an update is on trial", async () => {
  const crashed = (standIn: Dock) => end(standIn.process, 0xc000_0005 /* access violation */);
  const cases: Record<string, { end: (dock: Dock) => unknown; afterMs?: number; trial?: boolean; anotherDock?: boolean }> = {
    exit: { end: (standIn) => tell(standIn, "exit") },
    "Task Manager": { end: (standIn) => end(standIn.process, 1) },
    "Stop-Process": { end: (standIn) => end(standIn.process, 0xffff_ffff) },
    "crash before its time": { end: crashed, afterMs: 60_000 },
    "update on trial": { end: crashed, trial: true },
    "another dock running": { end: crashed, anotherDock: true },
  };
  const ended = await Promise.all(
    Object.entries(cases).map(async ([name, { end, afterMs = 300, trial, anotherDock }]) => {
      const exe = target();
      if (trial) writeFileSync(`${exe}.update-trial`, "");
      const windowTitle = title();
      if (anotherDock) await dock(snapshot(), { env: { WINDOW_TITLE: windowTitle } });
      const { watchdog } = await crash(exe, end, { relaunch: { exe, afterMs }, env: { WINDOW_TITLE: windowTitle } });
      return { name, exe, watchdog };
    }),
  );
  // A start would have noted itself by now.
  await Bun.sleep(2000);
  const results = await Promise.all(ended.map(async ({ name, exe, watchdog }) => [name, { watchdog, starts: (await relaunched(exe)).length }]));
  expect(Object.fromEntries(results)).toEqual(Object.fromEntries(Object.keys(cases).map((name) => [name, { watchdog: 0, starts: 0 }])));
  endDoubles();
}, 30_000);

// Stands in for an elevated dock, which a watchdog with Explorer's token cannot open either.
withTaskbar("it watches a dock that it may not open itself", async () => {
  const { dock, watching } = await watched(snapshot(), { deny: true });
  expect(withoutDebugPrivilege(() => k.OpenProcess(0x0010_1000 /* SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION */, 0, dock.pid))).toBeNull();
  expect(exitCode(watching, 300)).toBeNull();
  dock.kill();
  expect(exitCode(watching, 3000)).toBe(0);
}, 15_000);

withTaskbar("a later dock's watchdog is armed only once the earlier one is done", async () => {
  const path = snapshot();
  const earlier = await watched(path);
  const later = await dock(path);
  let second: string | undefined;
  const launching = start(later).then((pid) => (second = pid));
  await Bun.sleep(500);
  expect(second).toBeUndefined();
  earlier.dock.kill();
  await launching;
  // Its lock goes with its thread, once it is done; the process itself ends a moment later.
  expect(exitCode(earlier.watching, 3000)).toBe(0);
  expect(second).toMatch(/^\d+$/);
  const watching = open(Number(second));
  later.process.kill();
  expect(exitCode(watching, 3000)).toBe(0);
}, 15_000);

withTaskbar("a start that gave up on an older dock leaves nothing behind that blocks the next one", async () => {
  const path = snapshot();
  const older = await watched(path);
  const later = await dock(path);
  expect(await start(later)).toContain("not armed");
  older.dock.kill();
  expect(exitCode(older.watching, 3000)).toBe(0);
  const pid = await start(later);
  expect(pid).toMatch(/^\d+$/);
  const watching = open(Number(pid));
  later.process.kill();
  expect(exitCode(watching, 3000)).toBe(0);
}, 30_000);

withTaskbar("the dock's job ending does not end its watchdog", async () => {
  // A job that ends its processes once closed and lets none break away, like a terminal's.
  const job = k.CreateJobObjectW(null, null)!;
  const limits = new Uint8Array(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION
  new DataView(limits.buffer).setUint32(16, 0x2000, true); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  expect(k.SetInformationJobObject(job, 9, ptr(limits), limits.byteLength)).toBe(1);
  const dying = await dock(snapshot());
  expect(k.AssignProcessToJobObject(job, open(dying.process.pid, 0x0101 /* PROCESS_SET_QUOTA | PROCESS_TERMINATE */))).toBe(1);
  const pid = await start(dying);
  expect(pid).toMatch(/^\d+$/);
  const watching = open(Number(pid));
  const inJob = new Int32Array(1);
  k.IsProcessInJob(watching, job, ptr(inJob));
  expect(inJob[0]).toBe(0);
  k.TerminateJobObject(job, 99);
  expect(await dying.process.exited).toBe(99);
  expect(exitCode(watching, 3000)).toBe(0);
  k.CloseHandle(job);
}, 15_000);

withTaskbar("a newer watchdog starts beside an older one still running from its folder", async () => {
  const dir = join(temp, "beside");
  mkdirSync(join(dir, "older"), { recursive: true });
  const olderExe = join(dir, "older", NAME);
  copyFileSync(exe, olderExe);
  const olderDock = await dock(snapshot());
  const launcher = Bun.spawn([olderExe, "launch", "0", snapshot()], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  // As the dock hands over its own handle and its hidden event's.
  const into = open(launcher.pid, 0x0040 /* PROCESS_DUP_HANDLE */);
  const handles = new BigUint64Array(2);
  expect(k.DuplicateHandle(-1n /* this process */, open(olderDock.process.pid), into, ptr(handles), 0, 0, 2 /* DUPLICATE_SAME_ACCESS */)).toBe(1);
  expect(k.DuplicateHandle(-1n, k.CreateEventW(null, 1, 0, null), into, ptr(handles, 8), 0, 0, 2)).toBe(1);
  launcher.stdin.write(`${handles[0]} ${handles[1]}\n`);
  await launcher.stdin.end();
  const olderPid = (await new Response(launcher.stdout).text()).trim();
  expect({ code: await launcher.exited, pid: olderPid }).toEqual({ code: 0, pid: expect.stringMatching(/^\d+$/) });
  const older = open(Number(olderPid));
  expect(await start(await dock(snapshot(), { dir }))).toMatch(/^\d+$/);
  expect(existsSync(olderExe)).toBe(true);
  olderDock.process.kill();
  expect(exitCode(older, 3000)).toBe(0);
  // Once that one has ended, its folder goes.
  expect(await start(await dock(snapshot(), { dir }))).toMatch(/^\d+$/);
  expect(existsSync(join(dir, "older"))).toBe(false);
}, 15_000);

withTaskbar("an installed watchdog that was cut short is written again before it runs", async () => {
  const dir = join(temp, "damaged");
  const first = await watched(snapshot(), { dir });
  const file = image(first.watching)!;
  first.dock.kill();
  expect(exitCode(first.watching, 3000)).toBe(0);
  writeFileSync(file, readFileSync(exe).subarray(0, 4096));
  // Left by a write that did not finish.
  const partial = `${file}.4242.tmp`;
  writeFileSync(partial, "MZ");
  const second = await watched(snapshot(), { dir });
  expect(image(second.watching)).toBe(file);
  expect(readFileSync(file).equals(readFileSync(exe))).toBe(true);
  expect(existsSync(partial)).toBe(false);
}, 15_000);

test("a test or script that is not the bar, without a stand-in taskbar, cannot start the real watchdog: its dock never hides Windows' taskbar", async () => {
  const dir = join(temp, "not-the-bar");
  const notTheBar = await dock(snapshot(), { dir, env: { WINDOWSBAR_WATCHDOG_TASKBAR: "" } });
  expect(await start(notTheBar)).toStartWith("Not the bar");
  expect(existsSync(dir)).toBe(false);
});
