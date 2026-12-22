import { afterAll, afterEach, expect, jest, mock, test } from "bun:test";
import * as shellEvents from "../src/native/shell-events";
import type { ShellEvent } from "../src/native/shell-events";

const real = { ...shellEvents };
const listeners = new Set<(event: ShellEvent) => void>();
mock.module("../src/native/shell-events", () => ({
  ...real,
  onShellEvent: (fn: (event: ShellEvent) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
}));
const { refreshLoop } = await import("../src/services/remote");
const { onTaskbarPrefsChange, taskbarPrefs, watchTaskbarPrefs } = await import("../src/services/taskbar-prefs");
const { forecast, forecastPoller } = await import("../src/services/weather-media-forecast");
const realFetch = globalThis.fetch;
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});
afterAll(() => void mock.module("../src/native/shell-events", () => real));

const emit = (event: object) => {
  for (const fn of [...listeners]) fn(event as ShellEvent);
};
const flush = async () => {
  for (let i = 0; i < 1000; i++) await Promise.resolve();
};

test("a placed forecast widget keeps updating after another one (the gallery's preview) is let go", async () => {
  let temperature = 10;
  const empty = { time: [], temperature_2m: [], weather_code: [], precipitation_probability: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_probability_max: [], precipitation_sum: [], sunrise: [], sunset: [] };
  globalThis.fetch = (async (url: string) =>
    Response.json(
      url.includes("ipwho.is")
        ? { success: true, latitude: 1, longitude: 1, city: "X" }
        : { current: { temperature_2m: temperature, weather_code: 0 }, ...(url.includes("hourly=") ? { hourly: empty, daily: empty } : {}) },
    )) as unknown as typeof fetch;
  jest.useFakeTimers();
  const release = forecastPoller.acquire();
  await flush();
  expect(forecast.temperature).toBe(10);
  forecastPoller.acquire()();
  temperature = 20;
  jest.advanceTimersByTime(16 * 60_000);
  await flush();
  expect(forecast.temperature).toBe(20);
  release();
});

test("a taskbar setting still reaches one user of a shared listener after another leaves", async () => {
  await watchTaskbarPrefs();
  let calls = 0;
  const listener = () => void calls++;
  const release = onTaskbarPrefsChange(listener);
  onTaskbarPrefsChange(listener)();
  jest.useFakeTimers();
  // Not what Windows is set to: the next read sees a change.
  taskbarPrefs.allDesktops = !taskbarPrefs.allDesktops;
  emit({ type: "display" });
  jest.advanceTimersByTime(300);
  expect(calls).toBe(1);
  release();
});

test("the network coming back while a run still hangs has it tried again once it fails", async () => {
  jest.useFakeTimers();
  let runs = 0;
  let fail = () => {};
  const loop = refreshLoop(
    () => {
      runs++;
      return new Promise((_resolve, reject) => {
        fail = () => reject(new Error("timeout"));
      });
    },
    { every: 15 * 60_000 },
  );
  emit({ type: "network" });
  jest.advanceTimersByTime(2_000);
  fail();
  await flush();
  expect(runs).toBe(2);
  // One retry for it: failing again backs off.
  fail();
  await flush();
  expect(runs).toBe(2);
  loop.stop();
});
