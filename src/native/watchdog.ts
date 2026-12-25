// Built by scripts/build-watchdog.ts (bun run build:watchdog) from watchdog/; embedded in the exe and in app packs.
import helper from "../../dist/watchdog/release/windowsbar-watchdog.exe" with { type: "file" };
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dlopen } from "./ffi";

const NAME = "windowsbar-watchdog.exe";
const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "i64" },
  DuplicateHandle: { args: ["i64", "i64", "i64", "ptr", "u32", "i32", "u32"], returns: "i32" },
  CloseHandle: { args: ["i64"], returns: "i32" },
}).symbols;
const CURRENT_PROCESS = -1;
const SYNCHRONIZE = 0x0010_0000;
const PROCESS_DUP_HANDLE = 0x0040;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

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
 * Starts the watchdog of this dock, outside its job: when the dock ends without giving the taskbar
 * back (killed, crashed, its job ended), it removes the dock's AppBar and restores the state kept
 * in `snapshot`. Resolves with its pid once it is armed: from then on no older watchdog restores
 * the taskbar.
 */
export async function startWatchdog(dir: string, dockWindow: number, snapshot: string): Promise<number> {
  const launcher = spawn(install(dir), ["launch", String(dockWindow), snapshot], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const chunks: Buffer[] = [];
  launcher.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const exited = new Promise<number>((resolve, reject) => {
    launcher.on("error", reject);
    launcher.on("close", (code) => resolve(code ?? -1));
  });
  if (launcher.pid) launcher.stdin.end(`${handOver(launcher.pid)}\n`);
  const code = await exited;
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (code !== 0) throw new Error(`Watchdog launch failed: ${code} ${text}`);
  return Number(text);
}

/**
 * A handle of this process, put into process `pid`, the launcher, to hand on to the watchdog: with
 * Explorer's token, the watchdog may not open this process itself (an elevated dock). Its value
 * there, or "" when it could not be put there.
 */
function handOver(pid: number): string {
  const launcher = kernel32.OpenProcess(PROCESS_DUP_HANDLE, 0, pid);
  if (!launcher) return "";
  const value = new BigUint64Array(1);
  const ok = kernel32.DuplicateHandle(CURRENT_PROCESS, CURRENT_PROCESS, launcher, new Uint8Array(value.buffer), SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, 0);
  kernel32.CloseHandle(launcher);
  return ok ? String(value[0]) : "";
}
