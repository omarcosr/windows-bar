import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "../config";
import { onShellEvent } from "../native/shell-events";
import { onExit } from "./exit";
import { dockAway, onDockCoveredChange } from "./poller";

/**
 * Logs each time the JS thread did not get back to its event loop for more than STALL_MS (a
 * synchronous native call, a long task) to stalls.log in the app's data folder: the local time it
 * began and how long it lasted. A TICK_MS interval tells it by how late it fires, so a stall reads
 * up to TICK_MS short and one under STALL_MS + TICK_MS may go unseen. Rests while the session is
 * locked or the display is off.
 */
const TICK_MS = 100;
const STALL_MS = 200;
// The tick after a sleep (or a display off that froze the process) is as late as the sleep was long,
// and the resume or display event may come after it: a stall is written only once this has passed.
const SETTLE_MS = 10_000;
const MAX_BYTES = 256 * 1024;
const LOG = join(configDir, "stalls.log");

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
function stamp(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function write(text: string) {
  if (!text) return;
  try {
    mkdirSync(configDir, { recursive: true });
    if (existsSync(LOG) && statSync(LOG).size > MAX_BYTES) renameSync(LOG, `${LOG}.1`);
    // Appends through writeFileSync: Tarve's txiki.js runtime has no appendFileSync.
    writeFileSync(LOG, text, { flag: "a" });
  } catch (error) {
    console.error("[stalls]", error);
  }
}

export function watchStalls() {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = 0;
  const tick = () => {
    const now = performance.now();
    const late = now - last - TICK_MS;
    last = now;
    if (late <= STALL_MS) return;
    const line = `${stamp(Date.now() - late)} ${Math.round(late)} ms\n`;
    pending.add(line);
    setTimeout(() => pending.delete(line) && write(line), SETTLE_MS).unref?.();
  };
  const run = () => {
    clearInterval(timer);
    timer = undefined;
    if (dockAway()) return;
    last = performance.now();
    timer = setInterval(tick, TICK_MS);
    timer.unref?.();
  };
  let away = dockAway();
  onDockCoveredChange(() => {
    if (dockAway() === away) return;
    away = dockAway();
    pending.clear();
    run();
  });
  onShellEvent((event) => {
    if (event.type !== "resume") return;
    pending.clear();
    last = performance.now();
  });
  onExit(() => write([...pending].join("")));
  run();
}
