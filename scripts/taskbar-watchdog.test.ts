import { afterAll, expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { buildWatchdog } from "./build-watchdog";

// Every snapshot here is missing or invalid: no watchdog of these tests restores the taskbar of
// this machine's Explorer.
const exe = buildWatchdog(true);
const NAME = "windowsbar-watchdog.exe";
const k = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
  GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
  QueryFullProcessImageNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  DuplicateHandle: { args: ["i64", "ptr", "ptr", "ptr", "u32", "i32", "u32"], returns: "i32" },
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
}).symbols;

type Handle = NonNullable<ReturnType<typeof k.OpenProcess>>;

/** The file `process` runs from. */
function image(process: Handle): string | null {
  const name = new Uint16Array(1024);
  const size = new Uint32Array([name.length]);
  if (!k.QueryFullProcessImageNameW(process, 0, ptr(name), ptr(size))) return null;
  return String.fromCharCode(...name.subarray(0, size[0]));
}

/** Whether Explorer's taskbar runs in this session (not in Session 0), found as the launcher finds it. */
function explorerTaskbar(): boolean {
  const tray = Buffer.from("Shell_TrayWnd\0", "utf16le");
  for (let window = u.FindWindowExW(null, null, tray, null); window; window = u.FindWindowExW(null, window, tray, null)) {
    const pid = new Uint32Array(1);
    u.GetWindowThreadProcessId(window, ptr(pid));
    const process = k.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid[0]!);
    if (!process) continue;
    const name = image(process);
    k.CloseHandle(process);
    if (name?.toLowerCase().endsWith("\\explorer.exe")) return true;
  }
  return false;
}

// The watchdog starts as a child of Explorer's taskbar process: without it there is none to start.
const withTaskbar = test.skipIf(!explorerTaskbar());

const temp = mkdtempSync(join(tmpdir(), "windowsbar-watchdog-"));
const started: Subprocess[] = [];
afterAll(async () => {
  for (const child of started) child.kill();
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

let snapshots = 0;
/** A snapshot path of its own (a watchdog lock of its own), with `text` in it, or missing. */
function snapshot(text?: string) {
  const path = join(temp, `taskbar-state-${++snapshots}.json`);
  if (text !== undefined) writeFileSync(path, text);
  return path;
}

const DOCK = `
  const { startWatchdog } = await import(process.env.MODULE);
  if (process.env.DENY) {
    // An empty DACL: not even its user may open it.
    const { dlopen, ptr } = await import("bun:ffi");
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
  console.log("ready");
  setInterval(() => {}, 1 << 30);
  for await (const _ of console) console.log(await startWatchdog(process.env.DIR, 0, process.env.SNAPSHOT).catch((error) => error.message));`;

interface Dock {
  process: Subprocess<"pipe", "pipe", "inherit">;
  /** The next line it prints. */
  line(): Promise<string>;
}

/**
 * A process standing in for the dock, with the app's code: once started (see start) it starts its
 * watchdog as the dock does. Killing it is the dock dying.
 */
async function dock(path: string, options: { dir?: string; deny?: boolean } = {}): Promise<Dock> {
  const env = { ...process.env, MODULE: join(import.meta.dir, "..", "src", "native", "watchdog.ts"), DIR: options.dir ?? join(temp, "installed"), SNAPSHOT: path, ...(options.deny ? { DENY: "1" } : {}) };
  const child = Bun.spawn([process.execPath, "-e", DOCK], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env });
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

/** Has `dock` start its watchdog; resolves with what it printed: the watchdog's pid, or why there is none. */
async function start(dock: Dock) {
  dock.process.stdin.write("go\n");
  await dock.process.stdin.flush();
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

/** A stand-in dock and its watchdog, armed. */
async function watched(path: string, options: { dir?: string; deny?: boolean } = {}) {
  const standIn = await dock(path, options);
  const pid = await start(standIn);
  expect(pid).toMatch(/^\d+$/);
  return { dock: standIn.process, watching: open(Number(pid)) };
}

withTaskbar("it waits for the dock, then does nothing when a normal exit deleted the snapshot", async () => {
  const path = snapshot();
  const { dock, watching } = await watched(path);
  expect(exitCode(watching, 300)).toBeNull();
  dock.kill();
  expect(exitCode(watching, 3000)).toBe(0);
  expect(existsSync(path)).toBe(false);
}, 15_000);

withTaskbar("a snapshot it cannot read is left as it is, and the taskbar alone", async () => {
  const path = snapshot("hidden");
  const { dock, watching } = await watched(path);
  dock.kill();
  expect(exitCode(watching, 3000)).toBe(3);
  expect(readFileSync(path, "utf8")).toBe("hidden");
}, 15_000);

// Stands in for an elevated dock, which a watchdog with Explorer's token cannot open either.
withTaskbar("it watches a dock that it may not open itself", async () => {
  const { dock, watching } = await watched(snapshot(), { deny: true });
  expect(k.OpenProcess(0x0010_1000 /* SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION */, 0, dock.pid)).toBeNull();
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
  // As the dock hands over its own handle.
  const into = open(launcher.pid, 0x0040 /* PROCESS_DUP_HANDLE */);
  const handle = new BigUint64Array(1);
  expect(k.DuplicateHandle(-1n /* this process */, open(olderDock.process.pid), into, ptr(handle), 0, 0, 2 /* DUPLICATE_SAME_ACCESS */)).toBe(1);
  launcher.stdin.write(`${handle[0]}\n`);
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
