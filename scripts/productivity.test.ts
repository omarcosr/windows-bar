import { afterAll, afterEach, expect, jest, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownProcess } from "./own-process";

// It places the productivity widgets: behind scripts/no-effects.ts, in a process of its own.
const own = ownProcess(import.meta.path, { walls: "walls" });
const sound = own ? await import("../src/native/productivity-sound") : ({} as never);
const { formatTasks, parseTasks } = own ? await import("../src/widgets/builtin/productivity/tasks") : ({} as never);

const real = { ...sound };
let rings = 0;
if (own) mock.module("../src/native/productivity-sound", () => ({ ...real, systemSound: () => void rings++ }));
// The widgets load the dock's config module: a sandbox APPDATA keeps the real config out of reach.
const appData = mkdtempSync(join(tmpdir(), "windowsbar-productivity-"));
const realAppData = process.env.APPDATA;
process.env.APPDATA = appData;
const { default: timer } = own ? await import("../src/widgets/builtin/productivity/timer") : ({} as never);
const { default: pomodoro } = own ? await import("../src/widgets/builtin/productivity/pomodoro") : ({} as never);
const { default: stopwatch } = own ? await import("../src/widgets/builtin/productivity/stopwatch") : ({} as never);
const { t: i18n } = own ? await import("../src/i18n") : ({} as never);
const { saveConfig } = own ? await import("../src/config") : ({} as never);
const { formatTime } = own ? await import("../src/native/locale-format") : ({} as never);
afterEach(() => void jest.useRealTimers());
afterAll(() => {
  if (own) mock.module("../src/native/productivity-sound", () => real);
  process.env.APPDATA = realAppData;
  rmSync(appData, { recursive: true, force: true });
});

test.if(own)("a task whose text starts like a done mark can be ticked and unticked", () => {
  const setDone = (raw: string, done: boolean) => {
    const tasks = parseTasks(raw);
    tasks[0]!.done = done;
    return formatTasks(tasks);
  };
  for (const text of ["x ray", "[x] ray", "✓ ray", "[ ] ray"]) {
    const ticked = setDone(`[ ] ${text}; b`, true);
    expect(parseTasks(ticked)).toEqual([{ text, done: true }, { text: "b", done: false }]);
    expect(parseTasks(setDone(ticked, false))).toEqual([{ text, done: false }, { text: "b", done: false }]);
  }
});

/**
 * The widget placed with `config` (what the bar saves for it), its state, how many times it saved,
 * and the click on an item of its menu (the first: start, then pause).
 */
function place(widget: any, config: Record<string, any> = { ...widget.defaultConfig, preset: "1", focus: "1", short: "1" }, instanceId = "test") {
  const disposers: (() => void)[] = [];
  const saved = { count: 0 };
  const state = widget.setup({ config, instanceId, save: () => void saved.count++, onDispose: (fn: () => void) => disposers.push(fn) });
  const item = (n: number) => widget.menu({ state })[0][n].onSelect();
  return { widget, config, state, saved, item, click: () => item(0), dispose: () => disposers.forEach((fn) => fn()) };
}

/** The bar closed, and started again `ms` later with the config it had saved. */
function restart(placed: ReturnType<typeof place>, ms: number) {
  placed.dispose();
  jest.setSystemTime(Date.now() + ms);
  return place(placed.widget, JSON.parse(JSON.stringify(placed.config)));
}

for (const [name, widget] of [["timer", timer], ["pomodoro", pomodoro]] as const) {
  test.if(own)(`a click as the ${name} runs out, before the clock's wake, rings instead of pausing at 0:00`, () => {
    jest.useFakeTimers();
    rings = 0;
    const { state, click, dispose } = place(widget);
    click();
    jest.setSystemTime(state.endsAt + 5);
    click();
    expect(rings).toBe(1);
    expect(state.running).toBe(false);
    if (name === "pomodoro") expect(state.phase).toBe("short");
    else expect(state.active).toBe(false);
    dispose();
  });
}

test.if(own)("a running or paused timer, pomodoro and stopwatch come back after a restart, the time the bar was closed counted", () => {
  jest.useFakeTimers();
  for (const widget of [timer, pomodoro]) {
    let w = place(widget);
    w.click();
    w = restart(w, 20_000);
    expect(w.state.running).toBe(true);
    expect(w.state.endsAt - Date.now()).toBe(40_000);
    w.click();
    w = restart(w, 3_600_000);
    expect(w.state.running).toBe(false);
    expect(w.state.left).toBe(40_000);
    w.dispose();
  }
  let s = place(stopwatch);
  s.click();
  jest.setSystemTime(Date.now() + 5_000);
  s.item(1);
  s = restart(s, 15_000);
  expect(s.state.running).toBe(true);
  expect(s.state.acc + Date.now() - s.state.startAt).toBe(20_000);
  expect(s.state.laps).toEqual([5_000]);
  s.click();
  s = restart(s, 3_600_000);
  expect(s.state.running).toBe(false);
  expect(s.state.acc).toBe(20_000);
  s.dispose();
});

test.if(own)("a countdown that ran out while the bar was closed comes back finished, silent, with no chain of pomodoro phases", () => {
  jest.useFakeTimers();
  rings = 0;
  let t = place(timer);
  t.click();
  t = restart(t, 10 * 60_000);
  let p = place(pomodoro, { ...pomodoro.defaultConfig, focus: "1", short: "1", autoStart: true });
  p.click();
  p = restart(p, 10 * 60_000);
  jest.advanceTimersByTime(2_000);
  expect(rings).toBe(0);
  expect(t.state.active).toBe(false);
  expect(t.state.running).toBe(false);
  expect(p.state.phase).toBe("short");
  expect(p.state.round).toBe(1);
  expect(p.state.running).toBe(false);
  t.dispose();
  p.dispose();
});

/** The first node of a widget's drawn tile whose props pass `test`. */
function findNode(node: any, test: (props: any) => boolean): any {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) return node.map((child) => findNode(child, test)).find(Boolean);
  return test(node.props ?? {}) ? node.props : findNode(node.props?.children, test);
}

test.if(own)("a timer that ran out unseen while the bar was closed says when it ended, across another restart, until a click", () => {
  jest.useFakeTimers();
  const tile = (w: ReturnType<typeof place>) => w.widget.View({ state: w.state, ctx: { instanceId: "test", config: w.config }, preview: false });
  const shown = (w: ReturnType<typeof place>) => {
    const { label, value } = findNode(tile(w), (p) => "label" in p && "value" in p);
    return { label, value };
  };
  const tap = (w: ReturnType<typeof place>) => findNode(tile(w), (p) => typeof p.onClick === "function" && "background" in p).onClick();
  let t = place(timer);
  t.click();
  const ended = t.state.endsAt;
  t = restart(t, 10 * 60_000);
  t = restart(t, 60_000);
  const timesUp = { label: i18n("widgets.productivity.timer.timesUp"), value: formatTime(new Date(ended)) };
  expect(shown(t)).toEqual(timesUp);
  tap(t);
  expect(shown(t)).not.toEqual(timesUp);
  expect(t.state.active).toBe(false);
  t = restart(t, 1_000);
  expect(shown(t)).not.toEqual(timesUp);
  t.dispose();
  let s = place(timer);
  s.click();
  s = restart(s, 10 * 60_000);
  s.click();
  expect(s.state.running).toBe(true);
  expect(shown(s).label).not.toBe(timesUp.label);
  s.dispose();
});

test.if(own)("a counter on two bars is one: what one bar saved shows on the other as the config brings it, and saves nothing there", () => {
  for (const widget of [timer, pomodoro, stopwatch]) {
    const here = place(widget);
    const there = place(widget, JSON.parse(JSON.stringify(here.config)));
    here.click();
    // The main bar writes the change and hands every bar the config (runtime/bar.ts).
    there.config.run = JSON.parse(JSON.stringify(here.config.run));
    saveConfig();
    expect(there.state.running).toBe(true);
    expect(there.saved.count).toBe(0);
    if ("endsAt" in here.state) expect(there.state.endsAt).toBe(here.state.endsAt);
    else expect(there.state.startAt).toBe(here.state.startAt);
    // Its own save heard back is no change.
    const before = { ...here.state };
    saveConfig();
    expect({ ...here.state }).toEqual(before);
    here.dispose();
    there.dispose();
  }
});

test.if(own)("a countdown on two bars ends on both, rung by the one whose end came first: its flash is the other's, and a click mutes both", () => {
  jest.useFakeTimers();
  for (const [widget, config] of [
    [timer, { ...timer.defaultConfig, preset: "1" }],
    [pomodoro, { ...pomodoro.defaultConfig, focus: "1", short: "1", autoStart: true }],
  ] as const) {
    rings = 0;
    const here = place(widget, config);
    const there = place(widget, JSON.parse(JSON.stringify(config)));
    const hand = (from: typeof here, to: typeof here) => {
      to.config.run = JSON.parse(JSON.stringify(from.config.run));
      saveConfig();
    };
    here.click();
    hand(here, there);
    jest.setSystemTime(here.state.endsAt + 5);
    here.click();
    hand(here, there);
    jest.advanceTimersByTime(1_000);
    expect(rings).toBe(1);
    expect(there.state.flashUntil).toBe(here.state.flashUntil);
    expect(there.state.flashUntil).toBeGreaterThan(Date.now());
    if (widget === pomodoro) expect([there.state.phase, there.state.running]).toEqual(["short", true]);
    else expect(there.state.active).toBe(false);
    if (widget === timer) {
      there.click();
      hand(there, here);
      expect(here.state.flashUntil).toBe(0);
    }
    here.dispose();
    there.dispose();
  }
});

test.if(own)("a timer saves when it starts and ends, not on the ticks between, and a gallery preview never saves", () => {
  jest.useFakeTimers();
  const w = place(timer);
  const start = Date.now();
  w.click();
  expect(w.saved.count).toBe(1);
  jest.advanceTimersByTime(30_000);
  expect(w.state.now).toBeGreaterThan(start + 25_000);
  expect(w.saved.count).toBe(1);
  jest.advanceTimersByTime(45_000);
  expect(w.state.active).toBe(false);
  expect(w.saved.count).toBe(2);
  w.dispose();
  const shown = place(timer, { ...timer.defaultConfig }, "preview:productivity-timer");
  shown.click();
  shown.click();
  expect(shown.saved.count).toBe(0);
  expect(shown.config.run).toBeUndefined();
  shown.dispose();
});
