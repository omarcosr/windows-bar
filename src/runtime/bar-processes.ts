import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { toRaw } from "@tarve/core";
import { config, mergeBarConfig, onConfigSaved, saveConfig, secondaryDefaults } from "../config";
import { PACK_FOLDER, type BarDisplay, type FromMain, type ToMain } from "./bar";
import { MARK, lines } from "./bar-channel";
import { ownCommand } from "./proc";

/**
 * The main bar's side of the others (runtime/bar.ts): one process of this same program per other
 * display that is to have a bar, `--bar x,y`, its channel the pipes of its standard input and output
 * (bar-channel.ts). It follows the displays as they come, go and move (a display that moved or became
 * the primary one is another origin: its bar ends and one starts where it is now) and the setting.
 * Bars that end unasked start again after growing waits, a few times; then that is logged once and
 * they wait for the displays or the setting to change. With no other display, or the setting on the
 * primary display alone, nothing runs: no process, timer or query.
 */

/** The first wait before a bar that ended unasked starts again; each next one is twice as long. */
const FIRST_RETRY_MS = 1000;
/** How many times a bar starts again before it is given up. */
const RESTARTS = 5;
/** A bar that ran this long before it ended starts its count of restarts again. */
const STABLE_MS = 60_000;
/** Windows reports a change of the displays in steps: the bars follow once it has settled. */
const SETTLE_MS = 500;
/** How long a bar asked to end has before its process is ended. */
const END_MS = 5000;

interface Screen extends BarDisplay {
  primary: boolean;
}

/** What the bars follow of the app: its displays. */
export interface BarsHost {
  screens(): Promise<{ screens: readonly Screen[] }>;
  onScreensChange(listener: (screens: Screen[]) => void): () => void;
}

export interface BarsOptions {
  /** Windows shows its taskbar on every display (taskbarPrefs.mmEnabled): multiMonitor "system" has bars there. */
  systemBars(): boolean;
  /** Runs `fn` when that may have changed. */
  onSystemChange(fn: () => void): unknown;
  /** How a bar is started, before `--bar x,y`: this program by default. */
  command?: readonly string[];
  firstRetryMs?: number;
}

interface Bar {
  key: string;
  display: BarDisplay;
  child: ChildProcess;
  started: number;
  /** Asked to end: its end is no failure. */
  asked: boolean;
  /** Its process has ended: what it wrote just before may still be read after that. */
  exited: boolean;
  /** Its window lies in its place (ToMain "placed"). */
  placed: boolean;
  /** Its window, as it told (ToMain "window"); 0 until then. */
  window: number;
  /** The last of its config messages merged. */
  seq: number;
  killTimer?: ReturnType<typeof setTimeout>;
  ended: Promise<void>;
  /** The folder of its copy of this process's pack (packCopy), removed once it has ended. */
  folder?: string;
}

const bars = new Map<string, Bar>();
/** The bars that ended unasked, by display: how often since they last ran long, and the wait before the next start. */
const failures = new Map<string, { count: number; codes: string[]; timer?: ReturnType<typeof setTimeout>; gaveUp?: boolean }>();
let host: BarsHost | undefined;
let options: BarsOptions | undefined;
/** Every bar is ending, and none starts (endBars). */
let ending = false;
let lastActive = false;
let lastWanted = "";
let settle: ReturnType<typeof setTimeout> | undefined;
let turn = Promise.resolve();
/** The last message of each kind that holds a state, told to each bar that starts later too. */
const lasting = new Map<FromMain["type"], FromMain>();

const keyOf = (display: BarDisplay) => `${display.x},${display.y}`;

/** The setting gives the other displays bars. */
const active = () => config.multiMonitor === "all" || (config.multiMonitor === "system" && !!options?.systemBars());

const displayListeners = new Set<(display: BarDisplay, on: boolean) => void>();
const windowListeners = new Set<(display: BarDisplay, window: number) => void>();
const messageListeners = new Set<(message: ToMain, display: BarDisplay) => void>();
const endedListeners = new Set<(display: BarDisplay) => void>();

/**
 * Runs `fn` with a display's origin when its bar lies in its place there (true) and when it no longer
 * does or is gone (false): Windows' taskbar there is hidden or shown again. Returns the unsubscribe.
 */
export function onDisplayBar(fn: (display: BarDisplay, on: boolean) => void): () => void {
  displayListeners.add(fn);
  return () => displayListeners.delete(fn);
}

/**
 * Runs `fn` with a display's origin and its bar's window once the bar tells it, before it docks its
 * AppBar, and with 0 once that bar's process has ended (after onDisplayBar's false): a bar ended before
 * it lay in its place has its strip let go too. Returns the unsubscribe.
 */
export function onBarWindow(fn: (display: BarDisplay, window: number) => void): () => void {
  windowListeners.add(fn);
  return () => windowListeners.delete(fn);
}

/** Runs `fn` for each message a bar sends, with its display; returns the unsubscribe. */
export function onBarMessage(fn: (message: ToMain, display: BarDisplay) => void): () => void {
  messageListeners.add(fn);
  return () => messageListeners.delete(fn);
}

/** Runs `fn` with a bar's display when its process has ended, asked or not; returns the unsubscribe. */
export function onBarEnded(fn: (display: BarDisplay) => void): () => void {
  endedListeners.add(fn);
  return () => endedListeners.delete(fn);
}

function emit<A extends unknown[]>(listeners: Set<(...args: A) => void>, ...args: A) {
  for (const fn of listeners) {
    try {
      fn(...args);
    } catch (error) {
      console.error("[bars]", error);
    }
  }
}

function write(bar: Bar, line: string) {
  if (bar.asked || bar.child.exitCode !== null || !bar.child.stdin?.writable) return;
  bar.child.stdin.write(`${line}\n`);
}

/** Tells every running bar `message`; "editing" and "taskbarHeight" are told to the bars that start later too. */
export function tellBars(message: FromMain) {
  if (message.type === "editing" || message.type === "taskbarHeight") lasting.set(message.type, message);
  for (const bar of bars.values()) write(bar, JSON.stringify(message));
}

function sendConfig(bar: Bar, json = JSON.stringify(toRaw(config))) {
  write(bar, `{"type":"config","ack":${bar.seq},"config":${json}}`);
}

let telling = false;
// Every save, here or merged from a bar, goes to every bar: once per turn, whatever number of saves it took.
onConfigSaved(() => {
  if (!bars.size || telling) return;
  telling = true;
  queueMicrotask(() => {
    telling = false;
    const json = JSON.stringify(toRaw(config));
    for (const bar of bars.values()) sendConfig(bar, json);
  });
});

function receive(bar: Bar, text: string) {
  let message: ToMain;
  try {
    message = JSON.parse(text);
  } catch {
    return console.error("[bars] not a message from", bar.key, text.slice(0, 200));
  }
  // A change saved just before it ended still counts.
  if (message.type === "config") {
    bar.seq = Math.max(bar.seq, message.seq);
    mergeBarConfig(message.changed);
  } else if (bar.exited && (message.type === "placed" || message.type === "window")) {
    // Read after its end (ended): no bar lies on that display any more, nor is its window to be let go there.
    return;
  } else if (message.type === "placed" && message.on !== bar.placed) {
    bar.placed = message.on;
    emit(displayListeners, bar.display, message.on);
  } else if (message.type === "window" && message.hwnd && message.hwnd !== bar.window) {
    bar.window = message.hwnd;
    emit(windowListeners, bar.display, message.hwnd);
  }
  emit(messageListeners, message, bar.display);
}

/** What Tarve publishes of the pack this process runs from (pack-host.js bootPack). */
interface PackHost {
  directory: string;
  active?: string;
}
let copiesCleared = false;

function removeFolder(folder: string) {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Still held: it goes with the others at the next start (packCopy).
  }
}

/**
 * With this process running from a pack: a new folder holding a copy of that pack alone, for a bar's
 * Tarve to boot from (PACK_FOLDER). Tarve marks a pack in its folder as starting while it starts it
 * (3 s, or until an exit with 0) and rejects one it finds so marked: a process killed or crashing then
 * leaves the mark, and one starting meanwhile from the same folder rejects, deletes and marks the pack.
 */
function packCopy(): string | undefined {
  const host = (globalThis as Record<symbol, PackHost | undefined>)[Symbol.for("tarve.packHost")];
  if (!host?.active) return undefined;
  const root = join(dirname(host.directory), "bars");
  if (!copiesCleared) {
    copiesCleared = true;
    // Left by bars of an earlier main bar that ended first.
    removeFolder(root);
  }
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, "bar-"));
  const pack = `${host.active}.tarve`;
  try {
    copyFileSync(join(host.directory, pack), join(folder, pack));
  } catch (error) {
    removeFolder(folder);
    throw error;
  }
  return folder;
}

function startBar(display: BarDisplay) {
  // Filled here, not as a bar draws it: the first bar gets it with its first configuration.
  if (config.secondaryWidgets === null) {
    config.secondaryWidgets = secondaryDefaults();
    saveConfig();
  }
  const key = keyOf(display);
  const [exe, ...args] = options?.command ?? ownCommand();
  const dev = /\\bun(\.exe)?$/i.test(process.execPath);
  let child: ChildProcess;
  let folder: string | undefined;
  try {
    folder = packCopy();
    const env = folder === undefined ? undefined : { ...process.env, [PACK_FOLDER]: folder };
    child = spawn(exe!, [...args, "--bar", key], { stdio: ["pipe", "pipe", dev ? "inherit" : "ignore"], windowsHide: true, env });
  } catch (error) {
    if (folder !== undefined) removeFolder(folder);
    return failed(key, Date.now(), String(error));
  }
  let settled: () => void = () => {};
  const bar: Bar = { key, display, child, started: Date.now(), asked: false, exited: false, placed: false, window: 0, seq: 0, ended: new Promise((resolve) => (settled = resolve)), folder };
  bars.set(key, bar);
  let done = false;
  const end = (code: string) => {
    if (done) return;
    done = true;
    ended(bar, code);
    settled();
  };
  child.on("exit", (code, signal) => end(String(code ?? signal)));
  child.on("error", (error) => {
    // Also when it could not be ended; it could not start when it has no pid.
    if (child.pid === undefined || child.exitCode !== null) end(error.message);
    else console.error("[bars]", key, error);
  });
  child.stdin?.on("error", () => {});
  child.stdout?.setEncoding("utf8");
  child.stdout?.on(
    "data",
    lines((line) => {
      if (line.startsWith(MARK)) receive(bar, line.slice(MARK.length));
      else if (dev) console.log(`[bar ${key}]`, line);
    }),
  );
  sendConfig(bar);
  for (const message of lasting.values()) write(bar, JSON.stringify(message));
}

function endBar(bar: Bar) {
  if (bar.asked) return;
  write(bar, JSON.stringify({ type: "quit" } satisfies FromMain));
  bar.asked = true;
  bar.killTimer = setTimeout(() => bar.child.kill(), END_MS);
}

function ended(bar: Bar, code: string) {
  bar.exited = true;
  if (bar.folder !== undefined) removeFolder(bar.folder);
  clearTimeout(bar.killTimer);
  if (bars.get(bar.key) === bar) bars.delete(bar.key);
  if (bar.placed) {
    bar.placed = false;
    emit(displayListeners, bar.display, false);
  }
  if (bar.window) emit(windowListeners, bar.display, 0);
  emit(endedListeners, bar.display);
  if (ending) return;
  if (bar.asked) {
    // Its display may be wanted again meanwhile (a quick unplug and plug).
    if (active()) apply();
    return;
  }
  failed(bar.key, bar.started, code);
}

/** A bar ended unasked, or could not start: it starts again after a wait twice the last, or is given up. */
function failed(key: string, started: number, code: string) {
  const failure = failures.get(key) ?? { count: 0, codes: [] };
  failures.set(key, failure);
  if (Date.now() - started >= STABLE_MS) Object.assign(failure, { count: 0, codes: [] });
  failure.count++;
  failure.codes.push(code);
  if (failure.count > RESTARTS) {
    failure.gaveUp = true;
    console.error(`[bars] the bar of the display at ${key} ended ${failure.count} times (${failure.codes.join(", ")}): not started again until the displays or the setting change`);
    return;
  }
  failure.timer = setTimeout(
    () => {
      failure.timer = undefined;
      apply();
    },
    (options?.firstRetryMs ?? FIRST_RETRY_MS) * 2 ** (failure.count - 1),
  );
}

/** Brings the bars in line with the displays and the setting, one pass at a time. */
function apply() {
  clearTimeout(settle);
  settle = undefined;
  turn = turn.then(reconcile).catch((error) => console.error("[bars]", error));
}

async function reconcile() {
  if (ending || !host) return;
  const on = active();
  lastActive = on;
  const screens = on ? (await host.screens()).screens : [];
  if (ending) return;
  const wanted = new Map<string, BarDisplay>();
  if (on && active()) for (const s of screens) if (!s.primary) wanted.set(keyOf(s), { x: s.x, y: s.y });
  const topology = [...wanted.keys()].sort().join(" ");
  if (topology !== lastWanted) {
    lastWanted = topology;
    // Other displays, or the setting changed: a bar given up gets its starts again.
    for (const failure of failures.values()) clearTimeout(failure.timer);
    failures.clear();
  }
  for (const bar of bars.values()) if (!wanted.has(bar.key)) endBar(bar);
  for (const [key, display] of wanted) {
    const failure = failures.get(key);
    // One still ending is started again once it has (ended).
    if (bars.has(key) || failure?.timer || failure?.gaveUp) continue;
    startBar(display);
  }
}

/** Follows the displays or the setting once they have settled; nothing while no bar runs nor is to. */
export function syncBars() {
  if (!host || ending || (!active() && !bars.size && !failures.size)) return;
  clearTimeout(settle);
  settle = setTimeout(apply, SETTLE_MS);
}

/** Starts the bars of the other displays and follows them; called once, by the main bar once it is up. */
export function startBars(app: BarsHost, barOptions: BarsOptions) {
  host = app;
  options = barOptions;
  lastActive = active();
  app.onScreensChange(syncBars);
  const modeChanged = () => {
    if (active() !== lastActive) syncBars();
  };
  onConfigSaved(modeChanged);
  barOptions.onSystemChange(modeChanged);
  if (lastActive) apply();
}

/**
 * Ends every bar and starts none until resumeBars: a quit, an update or the session's end. Settles once
 * their processes have ended, those that do not end in END_MS ended by force.
 */
export async function endBars(): Promise<void> {
  ending = true;
  clearTimeout(settle);
  for (const failure of failures.values()) clearTimeout(failure.timer);
  failures.clear();
  const all = [...bars.values()];
  for (const bar of all) endBar(bar);
  await Promise.all(all.map((bar) => bar.ended));
}

/** The bars start again after endBars (an update that could not be installed). */
export function resumeBars() {
  if (!ending) return;
  ending = false;
  lastWanted = "";
  if (host && active()) apply();
}
