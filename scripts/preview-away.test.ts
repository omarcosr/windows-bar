import { expect, mock, test } from "bun:test";
import type { ShellEvent } from "../src/native/shell-events";
import { ownProcess } from "./own-process";

const own = ownProcess(import.meta.path);

test.if(own)("a preview's clock ignores the bar's cover, rests with the session locked or the display off, and catches up after", async () => {
  const real = await import("../src/native/shell-events");
  const listeners = new Set<(event: ShellEvent) => void>();
  mock.module("../src/native/shell-events", () => ({
    ...real,
    onShellEvent: (fn: (event: ShellEvent) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  }));
  const emit = (event: ShellEvent) => [...listeners].forEach((fn) => fn(event));
  const { setDockCovered } = await import("../src/services/poller");
  const { clockGroup, every, onClock } = await import("../src/services/clock");
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  let ticks = 0;
  const [sub, group] = clockGroup(() => onClock(every("second"), () => ticks++));
  group.rest(false);
  const during = async (ms: number) => {
    const before = ticks;
    await sleep(ms);
    return ticks - before;
  };

  setDockCovered(true);
  expect(await during(1300)).toBeGreaterThan(0);
  setDockCovered(false);

  const aways: [ShellEvent, ShellEvent][] = [
    [{ type: "session", locked: true }, { type: "session", locked: false }],
    [{ type: "screen", on: false }, { type: "screen", on: true }],
  ];
  for (const [away, back] of aways) {
    emit(away);
    expect(await during(2300)).toBe(0);
    const before = ticks;
    emit(back);
    expect(ticks - before).toBe(1);
    expect(await during(1300)).toBeGreaterThan(0);
  }
  sub.cancel();
}, 30_000);
