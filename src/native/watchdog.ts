// Built by scripts/build-watchdog.ts (bun run build:watchdog) from watchdog/; embedded in the exe and in app packs.
import helper from "../../dist/watchdog/release/windowsbar-watchdog.exe" with { type: "file" };
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { dlopen, toArrayBuffer } from "./ffi";

const NAME = "windowsbar-watchdog.exe";
const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "i64" },
  DuplicateHandle: { args: ["i64", "i64", "i64", "ptr", "u32", "i32", "u32"], returns: "i32" },
  CloseHandle: { args: ["i64"], returns: "i32" },
  CreateEventW: { args: ["ptr", "i32", "i32", "ptr"], returns: "i64" },
  SetEvent: { args: ["i64"], returns: "i32" },
  ResetEvent: { args: ["i64"], returns: "i32" },
  CreateFileMappingW: { args: ["i64", "ptr", "u32", "u32", "u32", "ptr"], returns: "i64" },
  MapViewOfFile: { args: ["i64", "u32", "u32", "u32", "u64"], returns: "ptr" },
}).symbols;
const CURRENT_PROCESS = -1;
const SYNCHRONIZE = 0x0010_0000;
const PROCESS_DUP_HANDLE = 0x0040;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SECTION_MAP_READ = 0x0004;
/** The state byte before the dock hides the taskbar, and after it gave it back: nothing to give back. */
const NO_STATE = 0xff;
/**
 * The memory shared with the watchdog (watchdog/src/main.rs reads it so): at 0 the state byte; at 1,
 * 1 while Explorer's taskbars on other displays are hidden too; from 4 on, BAR_WINDOWS window
 * handles (32 bits each, 0 for none) of the bars on other displays.
 */
const SECTION_BYTES = 64;
const BAR_WINDOWS = (SECTION_BYTES - 4) / 4;

/** Set once this dock hides Explorer's taskbar (taskbarHidden): only then does its watchdog give it back. Unnamed: the watchdog gets a handle. */
let hidden = 0n;
/**
 * Memory shared with the watchdog (SECTION_BYTES), its first byte the state to give the taskbar back
 * (ABS_* bits), or NO_STATE. Not on disk: a full or failing disk cannot keep it from the watchdog.
 */
let section = 0n;
let state: Uint8Array | null = null;
/** The armed watchdog holds `section`. */
let stateHeld = false;

/** Whether `exe` holds `bytes`, and nothing else. */
function holds(exe: string, bytes: Buffer): boolean {
  try {
    return readFileSync(exe).equals(bytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The watchdog as a file of its own, in a folder of `dir` named after its content: Windows cannot
 * run it from inside the app's executable, and a newer one goes beside an older one still running,
 * whose file cannot be replaced. One running from this folder holds this content (its file cannot
 * be written while it runs), so a file that differs runs nowhere and is written again.
 */
function install(dir: string): string {
  const bytes = readFileSync(helper);
  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const folder = join(dir, version);
  const exe = join(folder, NAME);
  mkdirSync(folder, { recursive: true });
  // Left by a write that did not finish.
  for (const name of readdirSync(folder)) if (name.endsWith(".tmp")) rmSync(join(folder, name), { force: true });
  if (!holds(exe, bytes)) {
    const temp = `${exe}.tmp`;
    const fd = openSync(temp, "w");
    try {
      writeFileSync(fd, bytes);
      // On disk before the rename, or a power cut could leave the name on an empty file.
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, exe);
  }
  for (const old of readdirSync(dir)) {
    if (old === version) continue;
    try {
      rmSync(join(dir, old), { recursive: true, force: true });
    } catch {
      // An older watchdog still runs from it; a later start removes it.
    }
  }
  return exe;
}

/**
 * Whether this process is the bar: built (not run by bun.exe), run from source (bun start, tarve
 * dev), or a test whose watchdog restores a stand-in taskbar. A test or script whose fakes did not
 * load must not have the user's taskbar hidden: the dock hides it only once its watchdog is armed.
 */
function mayStart() {
  if (!/^bun(\.exe)?$/i.test(basename(process.execPath))) return true;
  if (process.env.WINDOWSBAR_WATCHDOG_TASKBAR) return true;
  return resolve(Bun.main).toLowerCase() === resolve(import.meta.dir, "..", "main.tsx").toLowerCase();
}

/** Started again by the watchdog after a crash: the dock's exe, and how long it must have run (ms). */
export interface Relaunch {
  exe: string;
  afterMs: number;
}

/**
 * Starts the watchdog of this dock, outside its job: once the dock has ended, however it ended, it
 * removes the dock's AppBar and gives the taskbar back the state taskbarHidden() handed it (or, with
 * none, the one kept in `snapshot`, else shown without auto-hide), unless the dock gave it back
 * itself (taskbarRestored); when it crashed after `relaunch.afterMs`, it starts `relaunch.exe`
 * again. Resolves with its pid once it is armed: from then on no older watchdog restores the
 * taskbar.
 */
export async function startWatchdog(dir: string, dockWindow: number, snapshot: string, relaunch?: Relaunch): Promise<number> {
  if (!mayStart()) throw new Error("Not the bar: only the built bar, src/main.tsx or a test with a stand-in taskbar (WINDOWSBAR_WATCHDOG_TASKBAR) starts the watchdog");
  hidden ||= kernel32.CreateEventW(null, 1, 0, null);
  if (!section) {
    section = kernel32.CreateFileMappingW(-1n /* INVALID_HANDLE_VALUE: memory only */, null, 0x04 /* PAGE_READWRITE */, 0, SECTION_BYTES, null);
    const view = section ? kernel32.MapViewOfFile(section, 0x02 /* FILE_MAP_WRITE */, 0, 0, BigInt(SECTION_BYTES)) : null;
    state = view ? new Uint8Array(toArrayBuffer(view, 0, SECTION_BYTES)) : null;
    if (state) state[0] = NO_STATE;
  }
  const args = ["launch", String(dockWindow), snapshot, ...(relaunch ? [relaunch.exe, String(relaunch.afterMs)] : [])];
  const launcher = spawn(install(dir), args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const chunks: Buffer[] = [];
  launcher.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const exited = new Promise<number>((resolve, reject) => {
    launcher.on("error", reject);
    launcher.on("close", (code) => resolve(code ?? -1));
  });
  let stateGiven = "";
  if (launcher.pid) {
    stateGiven = state ? handOver(launcher.pid, section, SECTION_MAP_READ) : "";
    launcher.stdin.end(`${handOver(launcher.pid, CURRENT_PROCESS, SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION)} ${handOver(launcher.pid, hidden, SYNCHRONIZE)} ${stateGiven}\n`);
  }
  const code = await exited;
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (code !== 0) throw new Error(`Watchdog launch failed: ${code} ${text}`);
  stateHeld = !!stateGiven;
  return Number(text);
}

/**
 * This dock is about to hide Explorer's taskbar, whose state from before is `bits` (ABS_*): its
 * watchdog gives it back should the dock end without doing so. Whether the watchdog holds the state.
 */
export function taskbarHidden(bits: number): boolean {
  if (state) state[0] = bits;
  if (hidden) kernel32.SetEvent(hidden);
  return stateHeld && !!hidden;
}

/**
 * Resolves once the watchdog `pid` (startWatchdog) has ended: while its dock runs, only when it was
 * ended from outside (Task Manager) or crashed. Rejects when it cannot be watched.
 */
export async function watchdogEnded(pid: number): Promise<void> {
  // A library of its own: its async calls queue on a thread of their own, which this wait holds.
  const { openPluginLibrary } = await import("@tarve/core");
  const library = openPluginLibrary(
    "kernel32.dll",
    {
      OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
      WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32", async: true },
      CloseHandle: { args: ["ptr"], returns: "i32" },
    },
    "windows-bar",
  );
  try {
    const watchdog = library.symbols.OpenProcess(SYNCHRONIZE, 0, pid);
    if (!watchdog) throw new Error(`Watchdog ${pid} cannot be watched`);
    try {
      await library.symbols.WaitForSingleObject(watchdog, 0xffff_ffff /* INFINITE */);
    } finally {
      library.symbols.CloseHandle(watchdog);
    }
  } finally {
    library.close();
  }
}

/** This dock gave the taskbar back and saw it hold: its watchdog leaves it alone, whatever the user sets after. */
export function taskbarRestored() {
  if (hidden) kernel32.ResetEvent(hidden);
  if (state) {
    state[0] = NO_STATE;
    state[1] = 0;
  }
}

/**
 * This dock hides Explorer's taskbars on other displays too (`on`, told before it hides one), or none
 * any more: should it end without giving them back, its watchdog shows every one hidden, by class,
 * wherever it is. Only while the taskbar is hidden (taskbarHidden).
 */
export function secondaryTaskbarsHidden(on: boolean) {
  if (state) state[1] = on ? 1 : 0;
}

/** The windows of the bars on other displays, the first BAR_WINDOWS: once the dock has ended, its watchdog lets go of the strip of each one gone, and takes none of them for another dock. */
export function barWindows(windows: readonly number[]) {
  if (!state) return;
  const view = new DataView(state.buffer, state.byteOffset, SECTION_BYTES);
  for (let i = 0; i < BAR_WINDOWS; i++) view.setUint32(4 + i * 4, windows[i] ?? 0, true);
}

/**
 * `handle` (of this process, with `access`) put into process `pid`, the launcher, to hand on to
 * the watchdog: with Explorer's token, the watchdog may not open this process itself (an elevated
 * dock). Its value there, or "" when it could not be put there.
 */
function handOver(pid: number, handle: number | bigint, access: number): string {
  const launcher = kernel32.OpenProcess(PROCESS_DUP_HANDLE, 0, pid);
  if (!launcher) return "";
  const value = new BigUint64Array(1);
  const ok = kernel32.DuplicateHandle(CURRENT_PROCESS, handle, launcher, new Uint8Array(value.buffer), access, 0, 0);
  kernel32.CloseHandle(launcher);
  return ok ? String(value[0]) : "";
}
