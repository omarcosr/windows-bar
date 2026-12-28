import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** The local date and time of an epoch ms, to the millisecond: how the app's logs stamp their lines. */
export function localStamp(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * Appends to a log in the app's data folder; past maxBytes it becomes `<file>.1` (the one before is
 * dropped) and a new one starts. Throws what the disk does. Every bar (runtime/bar.ts) appends to the
 * same logs: one that another bar renamed or holds as it is checked is appended to as it is.
 */
export function appendCapped(file: string, text: string, maxBytes: number) {
  mkdirSync(dirname(file), { recursive: true });
  try {
    if (existsSync(file) && statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
  } catch (error) {
    if (!["ENOENT", "EBUSY", "EPERM", "EACCES"].includes(String((error as NodeJS.ErrnoException).code))) throw error;
  }
  writeFileSync(file, text, { flag: "a" });
}
