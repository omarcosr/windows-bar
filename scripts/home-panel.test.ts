import { describe, expect, test } from "bun:test";
import {
  blockGap,
  buttonsWithGreeting,
  clearPlan,
  clockText,
  contrast,
  coverTint,
  createAimGuard,
  createClickGuard,
  createInFlight,
  dayPart,
  dndShown,
  eventsOn,
  firstDayOf,
  firstName,
  greetingNameOf,
  groupToasts,
  homeNeeds,
  hourFormatOf,
  listCapOf,
  markedDays,
  monthGrid,
  nextListChange,
  nextRelativeChange,
  nextWholeSecond,
  panelCap,
  relativeTime,
  rowHeight,
  rowsToDraw,
  secondsOf,
  seekAt,
  shiftMonth,
  shownToasts,
  staggerDelay,
  startPageOf,
  swipeOutcome,
  unitRows,
  unitsToDraw,
  type RGB,
} from "../src/panels/home-logic";
import { defaultOptions, normalizePanel } from "../src/panels/options";
import { shareCalendar, sharedCalendar, type CalendarEvent } from "../src/services/online-ical";

const MIN = 60_000;
const HOUR = 3_600_000;
const at = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

describe("notification list", () => {
  const toast = (id: number, app: string) => ({ id, app });
  const byApp = (t: { app: string }) => t.app;

  test("an app with several toasts is one unit, where its newest was; a lone one stays a row", () => {
    const items = [toast(1, "Teams"), toast(2, "Mail"), toast(3, "Teams"), toast(4, "Storage"), toast(5, "Teams")];
    const units = groupToasts(items, byApp, new Set());
    expect(units.map((u) => [u.key, u.items.map((i) => i.id), u.open])).toEqual([
      ["Teams", [1, 3, 5], false],
      ["Mail", [2], false],
      ["Storage", [4], false],
    ]);
  });

  test("an open group shows all of its toasts under a title row; a one-toast group never counts as open", () => {
    const units = groupToasts([toast(1, "Teams"), toast(2, "Teams"), toast(3, "Mail")], byApp, new Set(["Teams", "Mail"]));
    expect(units.map((u) => u.open)).toEqual([true, false]);
    expect(units.map(unitRows)).toEqual([3, 1]);
  });

  test("twenty toasts of one app do not bury the rest", () => {
    const items = [...Array.from({ length: 20 }, (_, i) => toast(i, "Teams")), toast(20, "Mail"), toast(21, "Storage")];
    const units = groupToasts(items, byApp, new Set());
    expect(units.length).toBe(3);
    expect(unitsToDraw(units, 6)).toBe(3);
  });

  test("a page draws whole units, at least one, about `rows` rows", () => {
    const open = groupToasts([...Array.from({ length: 8 }, (_, i) => toast(i, "A")), toast(8, "B"), toast(9, "C")], byApp, new Set(["A"]));
    expect(unitsToDraw(open, 0)).toBe(0);
    expect(unitsToDraw(open, 3)).toBe(1);
    expect(unitsToDraw(open, 10)).toBe(2);
    expect(unitsToDraw(open, 11)).toBe(3);
  });

  test("the panel is about 660 px at most, less on a small screen", () => {
    expect(panelCap(1392)).toBe(660);
    expect(panelCap(728)).toBe(524);
    expect(panelCap(400)).toBe(360);
  });

  test("a click acts only on the row pressed while the list was still, and not once the list moved meanwhile", () => {
    const aim = createAimGuard();
    aim.down("a", 1000);
    expect(aim.accepts("a")).toBe(true);
    expect(aim.accepts("b")).toBe(false);
    // Row a closes: b slides under the pointer; a press on it during the move is not aimed.
    aim.moves(1100, 380);
    expect(aim.accepts("a")).toBe(false);
    aim.down("b", 1200);
    expect(aim.accepts("b")).toBe(false);
    // Once still, a new press is.
    aim.down("b", 1500);
    expect(aim.accepts("b")).toBe(true);
    // A toast arrives between press and release.
    aim.moves(1510, 380);
    expect(aim.accepts("b")).toBe(false);
  });
});

describe("the user's options", () => {
  test("by default the panel is today's: greeting, clock, date, music and notifications, the calendar a page away", () => {
    const home = defaultOptions("home");
    const blocks = home.lists.blocks.order.filter((b) => !home.lists.blocks.hidden.includes(b));
    expect(blocks).toEqual(["greeting", "clock", "date", "music", "notifications"]);
    expect(buttonsWithGreeting(blocks)).toBe(true);
    expect(startPageOf("calendar", blocks)).toBe("calendar");
    expect(homeNeeds(blocks, home.lists.music.order, home.values.dndSwitch)).toEqual({ media: true, notifications: true, quiet: true, position: true });
  });

  test("the greeting's name, the clock's seconds and hours, the week's first day", () => {
    expect(greetingNameOf("account", "Zé", "Marcos")).toBe("Marcos");
    expect(greetingNameOf("custom", "  Zé ", "Marcos")).toBe("Zé");
    expect(greetingNameOf("custom", "", "Marcos")).toBe("");
    expect(greetingNameOf("none", "Zé", "Marcos")).toBe("");
    expect([secondsOf("windows", true), secondsOf("windows", false), secondsOf("on", false), secondsOf("off", true)]).toEqual([true, false, true, false]);
    expect([hourFormatOf("windows"), hourFormatOf("h12"), hourFormatOf("h24")]).toEqual(["system", "12", "24"]);
    expect([firstDayOf("windows", 3), firstDayOf("monday", 0), firstDayOf("sunday", 1), firstDayOf("saturday", 1)]).toEqual([3, 1, 0, 6]);
  });

  test("the open panel reads only for what it shows", () => {
    expect(homeNeeds(["clock", "date"], ["timeline"], true)).toEqual({ media: false, notifications: false, quiet: false, position: false });
    expect(homeNeeds(["notifications"], [], false)).toEqual({ media: false, notifications: true, quiet: false, position: false });
    expect(homeNeeds(["music"], ["player", "output"], true)).toEqual({ media: true, notifications: false, quiet: false, position: false });
  });

  test("the calendar on the first page: the panel opens there; the buttons follow the greeting or get a row of their own", () => {
    expect(startPageOf("calendar", ["clock", "calendar"])).toBe("home");
    expect(startPageOf("home", ["calendar"])).toBe("home");
    expect(buttonsWithGreeting(["clock", "greeting"])).toBe(false);
    expect(buttonsWithGreeting([])).toBe(false);
    expect([blockGap(undefined, "clock"), blockGap("greeting", "clock"), blockGap("date", "music"), blockGap("notifications", "date")]).toEqual([0, 2, 12, 12]);
  });

  test("a muted app's toasts are neither listed nor counted, and Clear all never removes them unseen", () => {
    const items = [
      { id: 1, aumid: "Teams" },
      { id: 2, aumid: "Mail" },
      { id: 3, aumid: "Teams" },
    ];
    expect(shownToasts(items, [])).toBe(items);
    expect(shownToasts(items, ["Teams"]).map((i) => i.id)).toEqual([2]);
  });

  test("Clear all removes only what was listed when clicked: everything at once only with no app muted and nothing arrived", () => {
    const now = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(clearPlan([1, 2, 3], now, [])).toEqual({ all: true });
    // A muted app, even with none of its toasts listed: by id, so one arriving meanwhile stays.
    expect(clearPlan([1, 2, 3], now, ["Slack"])).toEqual({ all: false, ids: [1, 2, 3] });
    expect(clearPlan([1, 2, 3], [...now, { id: 4 }], ["Slack"])).toEqual({ all: false, ids: [1, 2, 3] });
    // A toast arriving during the rows' exit (muted or not) stays.
    expect(clearPlan([1, 2], [{ id: 9 }, ...now.slice(0, 2)], [])).toEqual({ all: false, ids: [1, 2] });
    // One dismissed elsewhere meanwhile is not asked for again.
    expect(clearPlan([1, 2, 3], [{ id: 1 }, { id: 3 }], [])).toEqual({ all: false, ids: [1, 3] });
  });

  test("the Do not disturb switch shows only where Windows lets it be set and read", () => {
    expect(dndShown(true, true, false)).toBe(true);
    expect(dndShown(true, false, false)).toBe(false);
    expect(dndShown(true, true, null)).toBe(false);
    expect(dndShown(false, true, true)).toBe(false);
  });

  test("rows grow with their lines and the text size, never below the icon; a list of N items before it scrolls", () => {
    const two = rowHeight(true, 2);
    expect(rowHeight(false, 2)).toBe(60);
    expect(rowHeight(true, 1)).toBeLessThan(two);
    expect(rowHeight(true, 4)).toBeGreaterThan(two);
    expect(rowHeight(true, 2, (s) => s * 1.3)).toBeGreaterThan(two);
    expect(rowHeight(true, 2, (s) => s, (p) => Math.round(p * 0.75))).toBeLessThan(two);
    const rows = (n: number) => n * 85;
    expect(listCapOf(0, 400, rows)).toBe(400);
    expect(listCapOf(3, 400, rows)).toBe(263);
    expect(listCapOf(20, 400, rows)).toBe(400);
  });

  test("stored options that are not valid fall back to today's, and the panel always keeps a block", () => {
    const home = normalizePanel("home", { lists: { blocks: { hidden: ["greeting", "clock", "date", "music", "notifications", "calendar"] } }, values: { lines: 9, maxItems: 1, mutedApps: ["", "Teams", "Teams"] } });
    expect(home.lists.blocks.order.length - home.lists.blocks.hidden.length).toBeGreaterThanOrEqual(1);
    expect(home.values.lines).toBe(4);
    expect(home.values.maxItems).toBe(2);
    expect(home.values.mutedApps).toEqual(["Teams"]);
  });
});

describe("header", () => {
  test("the greeting follows the time of day", () => {
    expect(dayPart(4)).toBe("evening");
    expect(dayPart(5)).toBe("morning");
    expect(dayPart(11)).toBe("morning");
    expect(dayPart(12)).toBe("afternoon");
    expect(dayPart(17)).toBe("afternoon");
    expect(dayPart(18)).toBe("evening");
    expect(dayPart(23)).toBe("evening");
  });

  test("the first name of a display name, none from a login or an e-mail", () => {
    expect(firstName("Marcos Silva")).toBe("Marcos");
    expect(firstName("  Marcos  ")).toBe("Marcos");
    expect(firstName("Silva, Marcos")).toBe("Marcos");
    expect(firstName("marcos@outlook.com")).toBe("");
    expect(firstName("DOMAIN\\marcos")).toBe("");
    expect(firstName("")).toBe("");
  });
});

describe("relative time", () => {
  const now = at(2026, 12, 25, 15, 30);
  test("now, minutes, hours, yesterday, weekday, date", () => {
    expect(relativeTime(now - 20_000, now)).toEqual({ kind: "now" });
    expect(relativeTime(now + 5 * MIN, now)).toEqual({ kind: "now" });
    expect(relativeTime(now - 5 * MIN, now)).toEqual({ kind: "minutes", n: 5 });
    expect(relativeTime(now - 59 * MIN, now)).toEqual({ kind: "minutes", n: 59 });
    expect(relativeTime(now - 2 * HOUR, now)).toEqual({ kind: "hours", n: 2 });
    expect(relativeTime(at(2026, 12, 25, 0, 5), now)).toEqual({ kind: "hours", n: 15 });
    // Late yesterday, within 12 hours: still hours.
    expect(relativeTime(at(2026, 12, 25, 1, 0), at(2026, 12, 25, 9, 0))).toEqual({ kind: "hours", n: 8 });
    expect(relativeTime(at(2026, 12, 24, 23, 0), at(2026, 12, 25, 9, 0))).toEqual({ kind: "hours", n: 10 });
    expect(relativeTime(at(2026, 12, 24, 10, 0), now)).toEqual({ kind: "yesterday" });
    expect(relativeTime(at(2026, 12, 21, 10, 0), now).kind).toBe("weekday");
    expect(relativeTime(at(2026, 12, 10, 10, 0), now).kind).toBe("date");
  });

  test("the next change is never later than the label actually changes, and never early for nothing", () => {
    const starts = [now - 10_000, now - 7 * MIN - 3_000, now - 3 * HOUR - 17 * MIN, at(2026, 12, 24, 20, 0), at(2026, 12, 23, 9, 0), at(2026, 12, 19, 12, 0)];
    for (const t0 of starts) {
      let t = now;
      for (let step = 0; step < 6; step++) {
        const next = nextRelativeChange(t0, t);
        // Walk minute by minute to the first real change.
        let real: number | null = null;
        for (let probe = t + MIN / 4; probe < t + 9 * 24 * HOUR; probe += MIN / 4) {
          if (JSON.stringify(relativeTime(t0, probe)) !== JSON.stringify(relativeTime(t0, t))) {
            real = probe;
            break;
          }
        }
        if (real === null) {
          expect(next).toBeNull();
          break;
        }
        expect(next).not.toBeNull();
        expect(next!).toBeLessThanOrEqual(real);
        expect(real - next!).toBeLessThan(MIN / 4 + 1);
        t = next!;
      }
    }
  });

  test("the list wakes for its soonest change, never for dates", () => {
    expect(nextListChange([now - 10 * 24 * HOUR], now)).toBeNull();
    expect(nextListChange([now - 2 * HOUR - 30 * MIN, now - 90_000], now)).toBe(now - 90_000 + 2 * MIN);
  });
});

describe("media", () => {
  test("times and the seek bar", () => {
    expect(clockText(0)).toBe("0:00");
    expect(clockText(187.9)).toBe("3:07");
    expect(clockText(3729)).toBe("1:02:09");
    expect(seekAt(50, 200, 240)).toBe(60);
    expect(seekAt(-10, 200, 240)).toBe(0);
    expect(seekAt(500, 200, 240)).toBe(240);
    expect(seekAt(10, 0, 240)).toBe(0);
  });

  test("the position text wakes on each whole second while playing, never past the end or paused", () => {
    expect(nextWholeSecond(10.25, 1_000, 1_000, 200, true)).toBe(1_750);
    expect(nextWholeSecond(10.25, 1_000, 2_000, 200, true)).toBe(2_750);
    expect(nextWholeSecond(10.25, 1_000, 1_000, 200, false)).toBeNull();
    expect(nextWholeSecond(199.5, 0, 0, 200, true)).toBe(500);
    expect(nextWholeSecond(200, 0, 0, 200, true)).toBeNull();
  });

  test("the card's text stays readable on every cover, light and dark", () => {
    const covers: RGB[] = [
      [255, 255, 255],
      [250, 240, 120],
      [255, 220, 0],
      [0, 0, 0],
      [20, 30, 120],
      [220, 30, 40],
      [40, 200, 90],
      [120, 220, 255],
      [180, 90, 255],
      [128, 128, 128],
    ];
    for (const c of covers)
      for (const light of [false, true]) {
        const tint = coverTint(c, light);
        const ink = tint.ink.match(/\d+/g)!.slice(0, 3).map(Number) as RGB;
        expect(Math.min(contrast(ink, tint.from), contrast(ink, tint.to))).toBeGreaterThanOrEqual(7);
      }
  });
});

describe("notifications", () => {
  test("a swipe past 40 % of the row or a flick sends it away", () => {
    expect(swipeOutcome(170, 600, 400)).toBe("dismiss");
    expect(swipeOutcome(-170, 600, 400)).toBe("dismiss");
    expect(swipeOutcome(100, 600, 400)).toBe("back");
    expect(swipeOutcome(80, 100, 400)).toBe("dismiss");
    expect(swipeOutcome(30, 20, 400)).toBe("back");
  });

  test("a page at a time", () => {
    expect(rowsToDraw(120, 20)).toBe(20);
    expect(rowsToDraw(5, 20)).toBe(5);
    expect(rowsToDraw(0, 20)).toBe(0);
  });

  test("clear all staggers from the top and stays short", () => {
    expect(staggerDelay(0, 20)).toBe(0);
    expect(staggerDelay(1, 3)).toBe(28);
    expect(staggerDelay(19, 20)).toBeLessThanOrEqual(260);
    expect(staggerDelay(0, 1)).toBe(0);
  });

  test("the panel closing for a toast it opens lets go of the list only once the opening has settled", async () => {
    const calls = createInFlight();
    let released = 0;
    calls.release([], () => released++);
    expect(released).toBe(1);

    let finish!: (opened: boolean) => void;
    void calls.add(new Promise<boolean>((resolve) => (finish = resolve)));
    let failed!: (error: Error) => void;
    void calls.add(new Promise<boolean>((_, reject) => (failed = reject))).catch(() => {});
    calls.release([Promise.resolve(true)], () => released++);
    await Bun.sleep(5);
    expect(released).toBe(1);
    finish(true);
    await Bun.sleep(5);
    expect(released).toBe(1);
    failed(new Error("refused"));
    await Bun.sleep(5);
    expect(released).toBe(2);

    // Settled calls are not waited for again.
    calls.release([], () => released++);
    expect(released).toBe(3);
  });

  test("clear all takes a single click, not the second one of a double click or one just after the rows moved", () => {
    const guard = createClickGuard(500);
    guard.moved(1_000);
    expect(guard.accepts(1_200, 1)).toBe(false);
    expect(guard.accepts(1_600, 1)).toBe(true);
    expect(guard.accepts(1_600, 2)).toBe(false);
    expect(guard.accepts(1_600, 0)).toBe(true);
  });
});

describe("calendar", () => {
  test("six weeks from the first weekday, the month's days marked", () => {
    const grid = monthGrid(2026, 11, 0);
    expect(grid).toHaveLength(42);
    // December 2026 starts on a Tuesday: two days of November first on a Sunday-first grid.
    expect(grid[0]).toMatchObject({ month: 10, day: 29, inMonth: false });
    expect(grid[2]).toMatchObject({ month: 11, day: 1, inMonth: true });
    const monday = monthGrid(2026, 11, 1);
    expect(monday[1]).toMatchObject({ month: 11, day: 1 });
    expect(monday.filter((d) => d.inMonth)).toHaveLength(31);
  });

  test("months move across years", () => {
    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
  });

  test("a day's events, all-day first, and the days that have any", () => {
    const day = at(2026, 12, 25);
    const events = [
      { start: at(2026, 12, 25, 14), end: at(2026, 12, 25, 15), allDay: false, id: "a" },
      { start: day, end: at(2026, 12, 26), allDay: true, id: "b" },
      { start: at(2026, 12, 24, 22), end: at(2026, 12, 25, 1), allDay: false, id: "c" },
      { start: at(2026, 12, 26), end: at(2026, 12, 27), allDay: true, id: "d" },
      { start: at(2026, 12, 25, 9), end: at(2026, 12, 25, 9), allDay: false, id: "e" },
    ];
    expect(eventsOn(events, day).map((e) => e.id)).toEqual(["b", "c", "e", "a"]);
    const marks = markedDays(events, [at(2026, 12, 24), day, at(2026, 12, 26), at(2026, 12, 27)]);
    expect([...marks].sort()).toEqual([at(2026, 12, 24), day, at(2026, 12, 26)].sort());
  });

  test("the iCal widgets' events are shared once each, and go with the widgets", () => {
    const e = (uid: string, start: number): CalendarEvent => ({ uid, title: uid, location: "", start, end: start + HOUR, allDay: false });
    shareCalendar("w1", { events: [e("x", 2), e("y", 1)], from: 0, to: 10 });
    shareCalendar("w2", { events: [e("x", 2), e("z", 3)], from: -5, to: 8 });
    expect(sharedCalendar.events.map((v) => v.uid)).toEqual(["y", "x", "z"]);
    expect([sharedCalendar.from, sharedCalendar.to, sharedCalendar.sources]).toEqual([-5, 10, 2]);
    shareCalendar("w1", null);
    shareCalendar("w2", null);
    expect(sharedCalendar.events).toEqual([]);
    expect(sharedCalendar.sources).toBe(0);
  });
});