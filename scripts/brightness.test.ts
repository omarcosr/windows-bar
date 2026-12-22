import { afterAll, expect, jest, mock, test } from "bun:test";
import * as native from "../src/native/actions-native";

// An external monitor over DDC/CI: one call at a time, each ending when the test says so.
const real = { ...native };
const monitor = { level: 50 };
const calls: ((ok: boolean) => void)[] = [];
let turn: Promise<unknown> = Promise.resolve();
const inTurn = (work: () => Promise<unknown>) => (turn = turn.then(work));
mock.module("../src/native/actions-native", () => ({
  ...real,
  readBrightness: () => inTurn(() => new Promise((resolve) => calls.push(() => resolve({ source: "ddc", level: monitor.level })))),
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
const { actions, brightnessPoller, stepBrightness } = await import("../src/services/actions-state");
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
  expect(monitor.level).toBe(60);
  expect(actions.brightness).toBe(60);
  release();
});
