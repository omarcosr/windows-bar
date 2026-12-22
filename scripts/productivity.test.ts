import { afterAll, afterEach, expect, jest, mock, test } from "bun:test";
import * as sound from "../src/native/productivity-sound";
import { formatTasks, parseTasks } from "../src/widgets/builtin/productivity/tasks";

const real = { ...sound };
let rings = 0;
mock.module("../src/native/productivity-sound", () => ({ ...real, systemSound: () => void rings++ }));
const { default: timer } = await import("../src/widgets/builtin/productivity/timer");
const { default: pomodoro } = await import("../src/widgets/builtin/productivity/pomodoro");
afterEach(() => void jest.useRealTimers());
afterAll(() => void mock.module("../src/native/productivity-sound", () => real));

test("a task whose text starts like a done mark can be ticked and unticked", () => {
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

/** The widget's state and the click on the first item of its menu (start, then pause). */
function place(widget: any) {
  const disposers: (() => void)[] = [];
  const config = { ...widget.defaultConfig, preset: "1", focus: "1", short: "1" };
  const state = widget.setup({ config, instanceId: "test", onDispose: (fn: () => void) => disposers.push(fn) });
  return { state, click: () => widget.menu({ state })[0][0].onSelect(), dispose: () => disposers.forEach((fn) => fn()) };
}

for (const [name, widget] of [["timer", timer], ["pomodoro", pomodoro]] as const) {
  test(`a click as the ${name} runs out, before the clock's wake, rings instead of pausing at 0:00`, () => {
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
