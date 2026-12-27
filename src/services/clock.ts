import { onShellEvent } from "../native/shell-events";
import { dockAway, dockCovered, onDockCoveredChange } from "./poller";

/**
 * One clock for the whole dock, like the taskbar clock: Explorer keeps a single timer armed for the
 * next moment the time it shows changes (SetTimer to the next minute, or second with "show seconds"),
 * not one interval per thing that shows the time.
 *
 * Subscribers say when they next need to wake (a time boundary, a countdown's next whole second,
 * a deadline); the service keeps one setTimeout armed for the earliest of them, calls every due
 * subscriber in the same macrotask (their store writes coalesce into one render) and stops when
 * nobody is subscribed. While the dock is covered by a full-screen app the wakes rest (unless a
 * subscriber asks otherwise, like a countdown that must ring); each catches up once when it returns.
 * A wall-clock jump (time set, resume from sleep) is noticed on the next wake and on the shell's
 * power/display/setting broadcasts, and re-syncs everyone.
 */

export type ClockUnit = "second" | "minute" | "hour" | "day";

/** When to wake next (epoch ms) from `now`, or null to sleep until `update()`. `covered`: the dock is behind a full-screen app. */
export type NextWake = (now: number, covered: boolean) => number | null;

export interface ClockSubscription {
  /** Re-reads `next` (the state it depends on changed: a countdown started, data arrived). */
  update(): void;
  cancel(): void;
}

interface Sub {
  next: NextWake;
  fire: (now: number) => void;
  at: number | null;
  last: number;
  group?: Group;
}

interface Group {
  resting: boolean;
  seen: () => boolean;
  subs: Set<Sub>;
  cancels: Set<() => void>;
}

/**
 * Subscriptions that rest and wake together: a gallery preview's clocks, while it cannot be seen.
 * They ignore the dock's full-screen cover, not a locked session or a display that is off; whether
 * they can be seen is asked as a wake comes due.
 */
export interface ClockGroup {
  /** Rests them all, or wakes them, each catching up once on a wake missed meanwhile. */
  rest(resting: boolean): void;
  /** Asked when a wake comes due: false skips it (the next due one asks again). */
  sight(seen: () => boolean): void;
  /** Whoever missed a wake while unseen catches up once (unless resting); for when it is seen again. */
  catchUp(): void;
  /** Whether `fn` is the cancel of one of them. */
  owns(fn: () => void): boolean;
}

/** Landing just after the boundary, so `new Date()` in the callback already shows the new value. */
const SLACK = 15;
/** A wall clock that moved this far from the monotonic one was set (or the PC slept). */
const JUMP = 2_000;

const subs = new Set<Sub>();
let timer: ReturnType<typeof setTimeout> | undefined;
let armedFor = Infinity;
let offset = Date.now() - performance.now();
let offEvents: (() => void) | undefined;
const stats = { wakes: 0, fires: 0 };

/** The next local `unit` boundary after `now` (local midnight for "day", DST-safe). */
export function nextBoundary(unit: ClockUnit, now = Date.now()): number {
  if (unit === "second") return Math.floor(now / 1000) * 1000 + 1000;
  // Every zone offset is whole minutes, so local and UTC minutes start together.
  if (unit === "minute") return Math.floor(now / 60_000) * 60_000 + 60_000;
  const d = new Date(now);
  if (unit === "hour") {
    d.setMinutes(0, 0, 0);
    return d.getTime() + 3_600_000;
  }
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Wakes on each local `unit` boundary while the dock is visible. */
export const every =
  (unit: ClockUnit | (() => ClockUnit)): NextWake =>
  (now, covered) =>
    covered ? null : nextBoundary(typeof unit === "function" ? unit() : unit, now);

function call(sub: Sub, now: number) {
  sub.last = now;
  stats.fires++;
  try {
    sub.fire(now);
  } catch (error) {
    console.error("[clock]", error);
  }
}

function plan(sub: Sub, now: number) {
  try {
    sub.at = sub.group?.resting ? null : sub.next(now, sub.group ? dockAway() : dockCovered());
  } catch (error) {
    console.error("[clock]", error);
    sub.at = null;
  }
}

/** Whether `group` can be seen, asked once per `asked` for groups sharing a question. */
function seen(group: Group, asked = new Map<() => boolean, boolean>()) {
  let answer = asked.get(group.seen);
  if (answer === undefined) {
    try {
      answer = group.seen();
    } catch (error) {
      console.error("[clock]", error);
      answer = true;
    }
    asked.set(group.seen, answer);
  }
  return answer;
}

/** Back in sight: whoever of `which` had a wake due while resting catches up once. */
function catchUp(which: Iterable<Sub>, now: number) {
  for (const sub of [...which]) {
    let due: number | null = null;
    try {
      due = sub.next(sub.last, false);
    } catch {}
    if (due !== null && due <= now && subs.has(sub)) call(sub, now);
  }
}

function arm() {
  let earliest = Infinity;
  for (const sub of subs) if (sub.at !== null && sub.at < earliest) earliest = sub.at;
  if (earliest === armedFor && timer) return;
  clearTimeout(timer);
  timer = undefined;
  armedFor = earliest;
  if (earliest === Infinity) return;
  timer = setTimeout(wake, Math.max(0, earliest - Date.now()) + SLACK);
}

/** The wall clock jumped against the monotonic one: time was set, or the PC slept. */
function jumped() {
  const now = Date.now();
  const next = now - performance.now();
  const moved = Math.abs(next - offset) > JUMP;
  offset = next;
  return moved;
}

function wake() {
  timer = undefined;
  armedFor = Infinity;
  stats.wakes++;
  if (jumped()) return resync(true);
  const now = Date.now();
  const due = [...subs].filter((sub) => sub.at !== null && sub.at <= now);
  const asked = new Map<() => boolean, boolean>();
  for (const sub of due) if (subs.has(sub) && (!sub.group || seen(sub.group, asked))) call(sub, now);
  for (const sub of due) if (subs.has(sub)) plan(sub, now);
  arm();
}

/** Re-plans everyone; `all` also fires those awake (the time they show may be wrong after a jump). */
function resync(all: boolean) {
  const now = Date.now();
  const covered = dockCovered();
  const asked = new Map<() => boolean, boolean>();
  for (const sub of [...subs]) {
    const awake = sub.group ? !sub.group.resting && !dockAway() && seen(sub.group, asked) : !covered;
    if (all && awake && subs.has(sub)) call(sub, now);
    if (subs.has(sub)) plan(sub, now);
  }
  arm();
}

function listen() {
  const offCover = onDockCoveredChange(() => {
    const now = Date.now();
    if (!dockCovered()) catchUp([...subs].filter((sub) => !sub.group), now);
    if (!dockAway()) {
      const asked = new Map<() => boolean, boolean>();
      catchUp([...subs].filter((sub) => sub.group && !sub.group.resting && seen(sub.group, asked)), now);
    }
    resync(false);
  });
  const offShell = onShellEvent((event) => {
    // WM_POWERBROADCAST (resume reports a power status change), WM_DISPLAYCHANGE (monitors wake),
    // WM_SETTINGCHANGE / WM_TIMECHANGE (time or zone set): re-check against the monotonic clock.
    const type = (event as { type: string }).type;
    if (type === "power" || type === "display" || type === "setting" || type === "time" || type === "resume") {
      if (jumped()) resync(true);
    }
  });
  return () => {
    offCover();
    offShell();
  };
}

let joining: Group | undefined;

/**
 * Runs `make`; the subscriptions it makes form a group that rests (at first) and wakes together,
 * a wake catching up once on one missed meanwhile.
 */
export function clockGroup<T>(make: () => T): [T, ClockGroup] {
  const group: Group = { resting: true, seen: () => true, subs: new Set(), cancels: new Set() };
  const outer = joining;
  joining = group;
  let made: T;
  try {
    made = make();
  } finally {
    joining = outer;
  }
  return [
    made,
    {
      rest(resting) {
        if (group.resting === resting) return;
        group.resting = resting;
        const now = Date.now();
        if (!resting && seen(group)) catchUp(group.subs, now);
        for (const sub of group.subs) if (subs.has(sub)) plan(sub, now);
        arm();
      },
      sight(fn) {
        group.seen = fn;
      },
      catchUp() {
        if (!group.resting) catchUp(group.subs, Date.now());
      },
      owns: (fn) => group.cancels.has(fn),
    },
  ];
}

/** Subscribes `fire` to the shared clock; it runs whenever `next` comes due. */
export function onClock(next: NextWake, fire: (now: number) => void): ClockSubscription {
  const now = Date.now();
  const group = joining;
  const sub: Sub = { next, fire, at: null, last: now, group };
  if (!subs.size) {
    offset = now - performance.now();
    offEvents = listen();
  }
  subs.add(sub);
  group?.subs.add(sub);
  plan(sub, now);
  arm();
  const cancel = () => {
    group?.subs.delete(sub);
    if (!subs.delete(sub)) return;
    if (!subs.size) {
      offEvents?.();
      offEvents = undefined;
    }
    arm();
  };
  group?.cancels.add(cancel);
  return {
    update() {
      if (!subs.has(sub)) return;
      plan(sub, Date.now());
      arm();
    },
    cancel,
  };
}

/** Timer wakes and subscriber calls since start (for benchmarks). */
export function clockStats() {
  return { ...stats, subscribers: subs.size, armed: timer !== undefined };
}
