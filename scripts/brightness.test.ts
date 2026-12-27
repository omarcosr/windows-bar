import { afterAll, expect, jest, mock, test } from "bun:test";
import * as native from "../src/native/actions-native";

// An external monitor over DDC/CI: one call at a time, each ending when the test says so.
const real = { ...native };
const monitor = { level: 50, source: "ddc" as "ddc" | "panel" | null };
const calls: ((ok: boolean) => void)[] = [];
let turn: Promise<unknown> = Promise.resolve();
const inTurn = (work: () => Promise<unknown>) => (turn = turn.then(work));
mock.module("../src/native/actions-native", () => ({
  ...real,
  readBrightness: () => inTurn(() => new Promise((resolve) => calls.push(() => resolve(monitor.source ? { source: monitor.source, level: monitor.level } : null)))),
  setBrightness: (_source: string, level: number) =>
    inTurn(
      () =>
        new Promise((resolve) =>
          calls.push((ok) => {
            if (ok) monitor.level = level;
            resolve(ok);
          }),
        ),
    ),
}));
const { actions, brightnessPoller, changeBrightness, stepBrightness } = await import("../src/services/actions-state");
afterAll(() => {
  jest.useRealTimers();
  mock.module("../src/native/actions-native", () => real);
});

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
const answer = async (ok = true) => {
  await flush();
  calls.shift()!(ok);
  await flush();
};
const answerAll = async () => {
  await flush();
  while (calls.length) await answer();
};

test("a brightness widget keeps following the monitor's own buttons after another one is removed", async () => {
  jest.useFakeTimers();
  const first = brightnessPoller.acquire();
  const second = brightnessPoller.acquire();
  await answerAll();
  second();
  monitor.level = 80;
  jest.advanceTimersByTime(61_000);
  await answerAll();
  expect(actions.brightness).toBe(80);
  first();
});

test("a step the monitor refuses leaves the level it took before shown", async () => {
  jest.useFakeTimers();
  monitor.level = 50;
  const release = brightnessPoller.acquire();
  await answerAll();
  stepBrightness(10);
  await flush();
  stepBrightness(10);
  await answer(true);
  await answer(false);
  await answerAll();
  expect(monitor.level).toBe(60);
  expect(actions.brightness).toBe(60);
  release();
});

test("a drag shows each level asked for at once, never an older one, not even from a read made before it", async () => {
  jest.useFakeTimers();
  monitor.level = 50;
  const release = brightnessPoller.acquire();
  await answerAll();
  jest.advanceTimersByTime(61_000); // the minute's read, still on its way when the drag starts
  const shown: number[] = [];
  for (const level of [55, 60, 65]) {
    changeBrightness(level);
    shown.push(actions.brightness);
  }
  await flush();
  while (calls.length) {
    await answer();
    shown.push(actions.brightness);
  }
  expect(shown).toEqual([55, 60, 65, 65, 65, 65, 65]);
  expect(monitor.level).toBe(65);
  release();
});

test("held keys add up while the monitor still takes the earlier steps", async () => {
  jest.useFakeTimers();
  monitor.level = 50;
  const release = brightnessPoller.acquire();
  await answerAll();
  for (let i = 0; i < 3; i++) {
    changeBrightness(actions.brightness + 1); // PanelSlider's arrow key: one step from the value shown
    stepBrightness(10); // the widget's +
    await flush();
  }
  expect(actions.brightness).toBe(83);
  await answerAll();
  expect(monitor.level).toBe(83);
  expect(actions.brightness).toBe(83);
  release();
});

test("a level the monitor refuses gives way to its own, read again", async () => {
  jest.useFakeTimers();
  monitor.level = 50;
  const release = brightnessPoller.acquire();
  await answerAll();
  changeBrightness(80);
  expect(actions.brightness).toBe(80);
  await answer(false);
  expect(calls.length).toBe(1);
  await answerAll();
  expect(monitor.level).toBe(50);
  expect(actions.brightness).toBe(50);
  release();
});

test("the minute's check runs only while the source is the external monitor: ddc, panel, none, ddc", async () => {
  jest.useFakeTimers();
  const polled = async () => {
    jest.advanceTimersByTime(61_000);
    await flush();
    const read = calls.length > 0;
    await answerAll();
    return read;
  };
  monitor.source = "ddc";
  const release = brightnessPoller.acquire();
  await answerAll();
  expect(await polled()).toBe(true);
  for (const source of ["panel", null, "ddc"] as const) {
    monitor.source = source;
    brightnessPoller.acquire()(); // a new read, as a display change makes
    await answerAll();
    expect(actions.brightnessSource).toBe(source ?? "none");
    expect(await polled()).toBe(source === "ddc");
  }
  release();
});
