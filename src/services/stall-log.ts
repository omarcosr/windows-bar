import { join } from "node:path";
import { configDir } from "../config";
import { takeHeld, type HeldTime } from "../native/ffi";
import { onShellEvent } from "../native/shell-events";
import { barDisplay } from "../runtime/bar";
import { onExit } from "./exit";
import { appendCapped, localStamp } from "./log-file";
import { dockAway, onDockCoveredChange } from "./poller";

/**
 * Logs each time the JS thread did not get back to its event loop for more than STALL_MS (a
 * synchronous native call, a long task) to stalls.log in the app's data folder: the local time it
 * began, how long it lasted and what is known of why. A TICK_MS interval tells it by how late it
 * fires, so a stall reads up to TICK_MS short and one under STALL_MS + TICK_MS may go unseen. Rests
 * while the session is locked or the display is off.
 *
 * Why, over the interval since the tick before (the stall and up to TICK_MS more): the CPU time
 * the JS thread used (near all of it: it was computing; near none: it waited, on a window that
 * does not answer, a lock, the disk), the process's (its other threads too), and each native call
 * or labelled task (ffi.ts) that held the thread HELD_MS or more, with the JS caller of one long call.
 */
const TICK_MS = 100;
const STALL_MS = 200;
// The tick after a sleep (or a display off that froze the process) is as late as the sleep was long,
// and the resume or display event may come after it: a stall is written only once this has passed.
const SETTLE_MS = 10_000;
const MAX_BYTES = 256 * 1024;
const LOG = join(configDir, "stalls.log");
// Past the longest timer step ffi.ts times on: one step alone is a short call's rounding.
const HELD_MS = 20;
const HELD_SHOWN = 4;
/** Each bar's process writes to the same log (runtime/bar.ts): the lines of another display's bar say which. */
const BAR = barDisplay ? ` [bar ${barDisplay.x},${barDisplay.y}]` : "";

function write(text: string) {
  if (!text) return;
  try {
    appendCapped(LOG, text, MAX_BYTES);
  } catch (error) {
    console.error("[stalls]", error);
  }
}

type CpuUsage = { user: number; system: number };
const threadCpuUsage = (process as { threadCpuUsage?: () => CpuUsage }).threadCpuUsage;
const cpuMs = ({ user, system }: CpuUsage) => (user + system) / 1000;
/** CPU ms used so far by this thread (undefined where the runtime cannot tell) and by the whole process. */
const cpu = () => ({ thread: threadCpuUsage && cpuMs(threadCpuUsage.call(process)), process: cpuMs(process.cpuUsage()) });

function describeHeld({ kind, name, ms, longest, site }: HeldTime) {
  const calls = ms > longest ? ` in several calls, the longest ${Math.round(longest)} ms` : "";
  return `${kind} ${name} ${Math.round(ms)} ms${calls}${site ? ` at ${site}` : ""}`;
}

function why(interval: number, before: ReturnType<typeof cpu>, after: ReturnType<typeof cpu>, holds: HeldTime[]) {
  let thread = "JS thread CPU unknown";
  if (before.thread !== undefined && after.thread !== undefined) {
    const used = after.thread - before.thread;
    const share = used / interval;
    thread = `JS thread CPU ${Math.round(used)} ms of ${Math.round(interval)} (${share >= 0.75 ? "busy" : share <= 0.25 ? "waiting" : "partly busy"})`;
  }
  const shown = holds.filter((h) => h.ms >= HELD_MS).sort((a, b) => b.ms - a.ms).slice(0, HELD_SHOWN);
  const by = shown.length ? `held by ${shown.map(describeHeld).join("; ")}` : `no native call (ffi.ts) or labelled task measured ${HELD_MS} ms or more`;
  return `${thread}, process CPU ${Math.round(after.process - before.process)} ms, ${by}`;
}

export function watchStalls() {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = 0;
  let used = cpu();
  const begin = () => {
    last = performance.now();
    used = cpu();
    takeHeld();
  };
  const tick = () => {
    const now = performance.now();
    const interval = now - last;
    const late = interval - TICK_MS;
    last = now;
    const holds = takeHeld();
    const before = used;
    used = cpu();
    if (late <= STALL_MS) return;
    const line = `${localStamp(Date.now() - late)}${BAR} ${Math.round(late)} ms: ${why(interval, before, used, holds)}\n`;
    pending.add(line);
    setTimeout(() => pending.delete(line) && write(line), SETTLE_MS).unref?.();
  };
  const run = () => {
    clearInterval(timer);
    timer = undefined;
    if (dockAway()) return;
    begin();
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
    begin();
  });
  onExit(() => write([...pending].join("")));
  run();
}
