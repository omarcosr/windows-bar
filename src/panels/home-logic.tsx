/**
 * The Home panel's arithmetic, kept apart from its view so tests reach it without a window or the
 * native side: the greeting, a notification's relative time and when it next changes, the month
 * grid, the cover's tint, the seek bar, swipes, the list's pages and the clear-all guard.
 */

const MINUTE = 60_000;
const HOUR = 3_600_000;

// ---------- header ----------

export type DayPart = "morning" | "afternoon" | "evening";

/** Good morning from 5:00, afternoon from 12:00, evening from 18:00 until 5:00. */
export function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/** The first name in a display name: "Marcos Silva" → "Marcos", "Silva, Marcos" → "Marcos"; "" for none (an e-mail, a login). */
export function firstName(display: string): string {
  let name = display.trim();
  if (!name || name.includes("@") || name.includes("\\")) return "";
  const comma = name.indexOf(",");
  if (comma > 0) name = name.slice(comma + 1).trim();
  return name.split(/\s+/)[0] ?? "";
}

// ---------- relative time ----------

export type Relative =
  | { kind: "now" }
  | { kind: "minutes"; n: number }
  | { kind: "hours"; n: number }
  | { kind: "yesterday" }
  | { kind: "weekday"; at: number }
  | { kind: "date"; at: number };

const midnight = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const nextMidnight = (t: number) => {
  const d = new Date(midnight(t));
  d.setDate(d.getDate() + 1);
  return d.getTime();
};
/** Whole local days from the day of `at` to the day of `now`. */
function daysBetween(at: number, now: number) {
  const a = new Date(midnight(at));
  const b = new Date(midnight(now));
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000);
}

/**
 * How long ago `at` was, as Action Center says it: now, minutes, hours (today, or within 12 hours),
 * yesterday, the weekday within a week, else the date. A time ahead of `now` (a clock set back) is "now".
 */
export function relativeTime(at: number, now: number): Relative {
  const age = Math.max(0, now - at);
  if (age < MINUTE) return { kind: "now" };
  if (age < HOUR) return { kind: "minutes", n: Math.floor(age / MINUTE) };
  const days = daysBetween(at, now);
  if (days === 0 || age < 12 * HOUR) return { kind: "hours", n: Math.floor(age / HOUR) };
  if (days === 1) return { kind: "yesterday" };
  if (days < 7) return { kind: "weekday", at };
  return { kind: "date", at };
}

const sameRelative = (a: Relative, b: Relative) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The first moment after `now` when relativeTime(at, …) reads differently: the next whole minute or
 * hour of its age, or a local midnight. Null once it shows a date, which no longer changes.
 */
export function nextRelativeChange(at: number, now: number): number | null {
  const current = relativeTime(at, now);
  if (current.kind === "date") return null;
  if (now < at) return at + MINUTE;
  const age = now - at;
  const candidates = [nextMidnight(now)];
  if (age < HOUR) candidates.push(at + (Math.floor(age / MINUTE) + 1) * MINUTE);
  else if (age < 24 * HOUR) candidates.push(at + (Math.floor(age / HOUR) + 1) * HOUR, at + 12 * HOUR);
  candidates.sort((a, b) => a - b);
  for (const t of candidates) if (t > now && !sameRelative(relativeTime(at, t), current)) return t;
  // Every candidate kept the label (a midnight within the 12 hours): the next one after them.
  return nextRelativeChange(at, candidates[candidates.length - 1]!);
}

/** The earliest change among `times` (epoch ms), or null when none will change. */
export function nextListChange(times: readonly number[], now: number): number | null {
  let next: number | null = null;
  for (const at of times) {
    const t = nextRelativeChange(at, now);
    if (t !== null && (next === null || t < next)) next = t;
  }
  return next;
}

// ---------- media ----------

/** "3:07", "1:02:09". */
export function clockText(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The seconds a press `x` px into a seek bar `width` px wide picks, of a track `duration` s long. */
export function seekAt(x: number, width: number, duration: number) {
  if (width <= 0 || duration <= 0) return 0;
  return Math.max(0, Math.min(1, x / width)) * duration;
}

/** The epoch ms at which a position sampled at `sampledAt` reaches its next whole second, or null when it will not (paused, at the end). */
export function nextWholeSecond(position: number, sampledAt: number, now: number, duration: number, playing: boolean): number | null {
  if (!playing) return null;
  const at = position + (now - sampledAt) / 1000;
  const next = Math.floor(at) + 1;
  if (duration && next > duration) return null;
  return sampledAt + (next - position) * 1000;
}

export type RGB = [number, number, number];

function toHsl([r, g, b]: RGB): [number, number, number] {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rr ? ((gg - bb) / d + (gg < bb ? 6 : 0)) / 6 : max === gg ? ((bb - rr) / d + 2) / 6 : ((rr - gg) / d + 4) / 6;
  return [h, s, l];
}

function toRgb([h, s, l]: [number, number, number]): RGB {
  if (!s) return [l, l, l].map((v) => Math.round(v * 255)) as RGB;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    const u = (t + 1) % 1;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  return [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)].map((v) => Math.round(v * 255)) as RGB;
}

const css = ([r, g, b]: RGB, alpha = 1) => (alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`);

/** WCAG relative luminance, 0–1. */
export function luminance([r, g, b]: RGB) {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two colours, 1–21. */
export function contrast(a: RGB, b: RGB) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

export interface Tint {
  /** The card's two gradient stops (top left, bottom right), solid. */
  from: RGB;
  to: RGB;
  background: string;
  /** Text and glyphs on it, and the second line's. */
  ink: string;
  muted: string;
  /** The seek bar's rail and fill; the play button's disc and its glyph. */
  rail: string;
  fill: string;
  disc: string;
  discInk: string;
  /** A control's hover plate on the card. */
  hover: string;
}

/**
 * The music card's colours from the cover's main colour (or the bar's accent): its hue kept, the
 * lightness pinned where text stays readable whatever the cover, dark on the dark material and
 * pale on white pearl, and the ink that contrasts with both gradient stops.
 */
export function coverTint(colour: RGB, light: boolean): Tint {
  const [h, s] = toHsl(colour);
  const sat = Math.min(s, light ? 0.6 : 0.55);
  const darkInk: RGB = [20, 22, 30];
  const lightInk: RGB = [250, 250, 252];
  const ink = light ? darkInk : lightInk;
  // Yellows and greens are bright at any lightness: the stops move away from the ink until it reads at 7:1.
  let lift = 0;
  let from: RGB;
  let to: RGB;
  do {
    from = toRgb([h, sat, light ? 0.86 + lift : 0.27 - lift]);
    to = toRgb([(h + 0.04) % 1, sat * 0.85, light ? 0.8 + lift : 0.19 - lift]);
    lift += 0.02;
  } while (Math.min(contrast(ink, from), contrast(ink, to)) < 7 && lift < 0.19);
  const useDark = light;
  const fill = toRgb([h, Math.min(1, sat + 0.15), useDark ? 0.36 : 0.78]);
  return {
    from,
    to,
    background: `linear-gradient(135deg, ${css(from)}, ${css(to)})`,
    ink: css(ink),
    muted: css(ink, useDark ? 0.68 : 0.72),
    rail: css(ink, useDark ? 0.16 : 0.2),
    fill: css(fill),
    disc: css(ink),
    discInk: css(useDark ? from : to),
    hover: css(ink, 0.1),
  };
}

// ---------- notifications ----------

export type Swipe = "dismiss" | "back";

/**
 * A row let go `dx` px from where the drag began, after `ms`: away when it travelled past 40 % of
 * its width, or flicked (over 0.6 px/ms and 40 px), else back into place.
 */
export function swipeOutcome(dx: number, ms: number, width: number): Swipe {
  const distance = Math.abs(dx);
  if (width > 0 && distance >= width * 0.4) return "dismiss";
  if (distance >= 40 && ms > 0 && distance / ms >= 0.6) return "dismiss";
  return "back";
}

/** How many rows of `total` to draw: `shown` so far (a page at a time), never more than there are. */
export function rowsToDraw(total: number, shown: number) {
  return Math.max(0, Math.min(total, shown));
}

/** One app's toasts as the list shows them: one row, or a group (its newest with "+N", or all of it when open). */
export interface ToastUnit<T> {
  key: string;
  items: T[];
  open: boolean;
}

/**
 * Toasts (newest first) by sender: an app with several is one unit, where its newest one was, so
 * twenty from one app do not bury the rest; the units whose key `open` holds show all of theirs.
 */
export function groupToasts<T>(items: readonly T[], keyOf: (item: T) => string, open: ReadonlySet<string>): ToastUnit<T>[] {
  const units = new Map<string, ToastUnit<T>>();
  for (const item of items) {
    const key = keyOf(item);
    const unit = units.get(key);
    if (unit) unit.items.push(item);
    else units.set(key, { key, items: [item], open: false });
  }
  return [...units.values()].map((unit) => ({ ...unit, open: unit.items.length > 1 && open.has(unit.key) }));
}

/** The rows a unit draws: an open group its title row and each toast, else one. */
export const unitRows = (unit: ToastUnit<unknown>) => (unit.open ? unit.items.length + 1 : 1);

/** How many of the units to draw for about `rows` rows: whole units, at least one. */
export function unitsToDraw(units: readonly ToastUnit<unknown>[], rows: number) {
  let drawn = 0;
  let count = 0;
  // A unit that starts within the page is drawn whole: an opened group never hides itself.
  while (count < units.length && drawn < rows) {
    drawn += unitRows(units[count]!);
    count++;
  }
  return count;
}

/**
 * The panel's height at most (logical px), on a screen whose work area is `workHeight` tall: about
 * 660 px, so a long list scrolls inside it instead of filling the screen, and less on a small one.
 */
export function panelCap(workHeight: number, cap = 660, share = 0.72) {
  return Math.round(Math.max(360, Math.min(cap, workHeight * share)));
}

// ---------- the user's options (panels/options.ts) ----------

/** The name the greeting says: the account's first name, the one the user typed, or none. */
export function greetingNameOf(choice: "account" | "custom" | "none", custom: string, account: string) {
  if (choice === "none") return "";
  return choice === "custom" ? custom.trim() : account;
}

/** Whether the clock shows seconds: as the taskbar's clock (`windows`), or as the user chose. */
export const secondsOf = (choice: "windows" | "on" | "off", windows: boolean) => (choice === "windows" ? windows : choice === "on");

/** The clocks' hour format (clocks/shared.tsx) for the panel's choice. */
export const hourFormatOf = (choice: "windows" | "h12" | "h24"): "system" | "12" | "24" => (choice === "h12" ? "12" : choice === "h24" ? "24" : "system");

/** The week's first day (0 Sunday … 6 Saturday): Windows' (`windows`), or the one the user chose. */
export function firstDayOf(choice: "windows" | "monday" | "sunday" | "saturday", windows: number) {
  return choice === "monday" ? 1 : choice === "sunday" ? 0 : choice === "saturday" ? 6 : windows;
}

/** What the open panel reads, from what it shows: no session watch without music, no toast read without notifications. */
export function homeNeeds(blocks: readonly string[], music: readonly string[], dndSwitch: boolean) {
  const notes = blocks.includes("notifications");
  const tunes = blocks.includes("music");
  return { media: tunes, notifications: notes, quiet: notes && dndSwitch, position: tunes && music.includes("timeline") };
}

/** The toasts the panel lists and counts: none from an app the user muted. */
export function shownToasts<T extends { aumid: string }>(items: readonly T[], muted: readonly string[]): readonly T[] {
  return muted.length ? items.filter((item) => !muted.includes(item.aumid)) : items;
}

/**
 * What Clear all removes once its rows have left: the toasts `shown` when it was clicked that are
 * still there (`now`), by id; everything at once only while no app is muted and nothing came or
 * went meanwhile, so no toast the user did not see (a muted app's, one just arrived) is removed.
 */
export function clearPlan(shown: readonly number[], now: readonly { id: number }[], muted: readonly string[]): { all: true } | { all: false; ids: number[] } {
  const present = new Set(now.map((item) => item.id));
  const ids = shown.filter((id) => present.has(id));
  return !muted.length && ids.length === shown.length && present.size === shown.length ? { all: true } : { all: false, ids };
}

/** Home's Do not disturb switch: shown when the user wants it and Windows lets it be set and read. */
export const dndShown = (option: boolean, canSet: boolean, dnd: boolean | null) => option && canSet && dnd !== null;

/** The page the panel opens on: the calendar's, unless the calendar is on the first page. */
export const startPageOf = (start: "home" | "calendar", blocks: readonly string[]) => (start === "calendar" && blocks.includes("calendar") ? "home" : start);

/** The header's buttons sit in the greeting's row while it comes first, else in a row of their own above the blocks. */
export const buttonsWithGreeting = (blocks: readonly string[]) => blocks[0] === "greeting";

/** The space above a block: little between the greeting, the clock and the date, a gap elsewhere; none for the first. */
export function blockGap(before: string | undefined, block: string) {
  if (!before) return 0;
  const head = ["greeting", "clock", "date"];
  return head.includes(before) && head.includes(block) ? 2 : 12;
}

/**
 * A toast row's height (logical px, the gap under it included): its padding, then the app's line,
 * the title and `lines` of text (none without a body) at the panel's text scale, at least the icon.
 */
export function rowHeight(body: boolean, lines: number, text: (size: number) => number = (s) => s, space: (px: number) => number = (p) => p) {
  const appLine = Math.max(16, Math.ceil(text(11.5) * 1.35));
  const title = Math.ceil(text(13) * 1.25);
  const content = appLine + 1 + title + (body ? 1 + Math.ceil(text(12) * 1.3 * lines) : 0);
  return Math.max(40, content) + 2 * space(8) + space(4);
}

/** The list's height (logical px) for its first `maxItems` items (`rowsOf`: their rows' height) and its padding; 0: the room the panel leaves, `room`. */
export const listCapOf = (maxItems: number, room: number, rowsOf: (items: number) => number, pad = 8) => (maxItems ? Math.min(room, rowsOf(maxItems) + pad) : room);

/**
 * Clicks on the list's rows while it moves (a row closing, a group opening, a scroll): one counts
 * only when the press began on that row with the list still, and the list did not move before it
 * ended, so it never lands on a row that slid under the pointer.
 */
export function createAimGuard() {
  let stillAt = 0;
  let movedAt = -Infinity;
  let press = { key: "", at: -Infinity, still: false };
  return {
    /** The rows under the pointer move from `now` for `ms`. */
    moves(now: number, ms: number) {
      movedAt = now;
      stillAt = Math.max(stillAt, now + ms);
    },
    down(key: string, now: number) {
      press = { key, at: now, still: now >= stillAt };
    },
    accepts(key: string) {
      return press.key === key && press.still && movedAt < press.at;
    },
  };
}

/**
 * Action Center calls a click started (a toast opened, then dismissed) that need the list held: the
 * panel closing lets go of the list only once they have settled.
 */
export function createInFlight() {
  const calls = new Set<Promise<unknown>>();
  return {
    add<T>(call: Promise<T>): Promise<T> {
      calls.add(call);
      const done = () => void calls.delete(call);
      call.then(done, done);
      return call;
    },
    /** Runs `release` at once, or once these calls and `more` have all settled. */
    release(more: readonly Promise<unknown>[], release: () => void) {
      const owed = [...calls, ...more];
      if (owed.length) void Promise.allSettled(owed).then(release);
      else release();
    },
  };
}

/** The delay before row `index` leaves in a clear all: staggered from the top, the whole run kept short. */
export function staggerDelay(index: number, count: number, step = 28, longest = 260) {
  const each = count > 1 ? Math.min(step, longest / (count - 1)) : 0;
  return Math.round(index * each);
}

/**
 * Clear all can be undone by nothing: a click on it counts only as a single click, and not within a
 * double-click time of the moment the panel opened or the rows under the pointer moved (the second
 * click of a double click meant for something else, landing on it).
 */
export function createClickGuard(doubleClickMs: number) {
  let quietUntil = 0;
  return {
    /** The layout under the pointer changed (opened, a row went). */
    moved(now: number) {
      quietUntil = Math.max(quietUntil, now + doubleClickMs);
    },
    accepts(now: number, clickCount: number) {
      return clickCount <= 1 && now >= quietUntil;
    },
  };
}

// ---------- calendar ----------

export interface GridDay {
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
  /** Local midnight. */
  start: number;
}

/** The 6 weeks shown for `month` (0–11) of `year`, starting on `firstDay` (0 Sunday … 6 Saturday). */
export function monthGrid(year: number, month: number, firstDay: number): GridDay[] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - firstDay + 7) % 7;
  const days: GridDay[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(year, month, 1 - lead + i);
    days.push({ year: d.getFullYear(), month: d.getMonth(), day: d.getDate(), inMonth: d.getMonth() === month, start: d.getTime() });
  }
  return days;
}

/** `month` moved by `by` months: {year, month}. */
export function shiftMonth(year: number, month: number, by: number) {
  const d = new Date(year, month + by, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

/** Which of the days (local midnights, ascending) have an event: the grid's dots. */
export function markedDays(events: readonly { start: number; end: number }[], dayStarts: readonly number[]): Set<number> {
  const marked = new Set<number>();
  const ends = dayStarts.map(nextMidnight);
  for (const e of events)
    dayStarts.forEach((day, i) => {
      if (e.start < ends[i]! && (e.end > day || (e.end === e.start && e.start >= day))) marked.add(day);
    });
  return marked;
}

/** The events that touch the local day starting at `dayStart`, all-day ones first. */
export function eventsOn<E extends { start: number; end: number; allDay: boolean }>(events: readonly E[], dayStart: number): E[] {
  const end = nextMidnight(dayStart);
  return events.filter((e) => e.start < end && (e.end > dayStart || (e.end === e.start && e.start >= dayStart))).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
}