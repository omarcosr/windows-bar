import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";

/**
 * taskbar-state.json: the state of Windows' taskbar (ABS_* bits) from before the dock hid it, for
 * the next dock and the watchdog, which reads it by the same rule (watchdog/src/main.rs,
 * parse_state): one digit 0-3, with spaces, tabs or line breaks around it at most. Anything else,
 * an empty file included, is unknown: null.
 */
export function parseTaskbarState(text: string): number | null {
  const digit = /^[ \t\r\n]*([0-3])[ \t\r\n]*$/.exec(text)?.[1];
  return digit === undefined ? null : Number(digit);
}

/** The state kept at `path`; null when it is unknown: missing, unreadable (a directory too) or not as parseTaskbarState takes it. */
export function readTaskbarState(path: string): number | null {
  try {
    return parseTaskbarState(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Keeps `state` at `path`, never leaving it empty or cut short: written to a file beside it and
 * flushed to the disk, then put in its place. False when the disk refused (full, read-only, a
 * directory in the way); `path` then keeps what it had.
 */
export function writeTaskbarState(path: string, state: number): boolean {
  const temp = `${path}.tmp`;
  try {
    const fd = openSync(temp, "w");
    try {
      writeSync(fd, String(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    return true;
  } catch (error) {
    console.error("[dock] taskbar state not kept", error);
    try {
      rmSync(temp, { force: true });
    } catch {
      // A directory in its way: the next write fails the same, and says so.
    }
    return false;
  }
}

/** Drops the state kept at `path`, once it was given back. */
export function dropTaskbarState(path: string) {
  try {
    rmSync(path, { force: true });
  } catch (error) {
    // A directory in its way: no state is read from it either.
    console.error("[dock] taskbar state not dropped", error);
  }
}
