// Builds the taskbar watchdog (watchdog/, Rust) that src/native/watchdog.ts embeds in the app:
//   bun run build:watchdog   (or cargo build --release in watchdog/)
// Needs Rust with its MSVC toolchain (rustup, Visual Studio Build Tools). Cargo does nothing when
// the exe is up to date.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
export const watchdogExe = join(root, "dist", "watchdog", "release", "windowsbar-watchdog.exe");

/** Builds the watchdog and returns its path; `quiet` keeps cargo's output unless it fails. */
export function buildWatchdog(quiet = false): string {
  const r = spawnSync("cargo", ["build", "--release"], { cwd: join(root, "watchdog"), stdio: quiet ? "pipe" : "inherit", encoding: "utf8", windowsHide: true });
  if (r.error) throw new Error(`cargo is needed to build the taskbar watchdog (https://rustup.rs): ${r.error.message}`);
  if (r.status !== 0) throw new Error(`cargo build of the taskbar watchdog failed (${r.status})${quiet ? `\n${r.stderr}` : ""}`);
  return watchdogExe;
}

if (import.meta.main) buildWatchdog();
