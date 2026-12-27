import { afterAll, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aiUsage, forecast, nextForecastChange, refreshCodex, resetLabel, type UsageWindow } from "../src/services/ai-usage";

const MIN = 60_000;
const HOUR = 60 * MIN;
const WEEK = 168 * HOUR;
const T0 = Date.UTC(2025, 4, 14, 12, 0, 0);

afterAll(() => setSystemTime());

/** A window of `length` with `elapsed` of it gone at T0. */
const win = (used: number, length: number, elapsed: number): UsageWindow => ({ used, resetsAt: T0 + length - elapsed, windowMs: length });

/** What the tip shows for `w` at `now`. */
function shown(w: UsageWindow, now: number) {
  setSystemTime(new Date(now));
  const f = forecast(w, now);
  return f?.kind === "runsOut" ? `runsOut ${resetLabel(f.at)}` : (f?.kind ?? "none");
}

test("at the average pace, a window that hits 100 % before its reset runs out then", () => {
  // 40 % in the first hour of 5: 100 % 2.5 h in, 1.5 h from now, before the reset 4 h away.
  expect(forecast(win(40, 5 * HOUR, HOUR), T0)).toEqual({ kind: "runsOut", at: T0 + 1.5 * HOUR });
  setSystemTime(new Date(T0));
  expect(resetLabel(T0 + 1.5 * HOUR)).toBe("1 h 30 min");
  // 50 % in 2 of 7 days: out on day 4.
  expect(forecast(win(50, WEEK, 48 * HOUR), T0)).toEqual({ kind: "runsOut", at: T0 + 48 * HOUR });
});

test("a window whose pace reaches 100 % only after the reset lasts", () => {
  expect(forecast(win(30, 5 * HOUR, 2.5 * HOUR), T0)).toEqual({ kind: "lasts" });
  expect(forecast(win(50, 5 * HOUR, 2.5 * HOUR), T0)).toEqual({ kind: "lasts" });
});

test("100 % is used up, not a forecast", () => {
  expect(forecast(win(100, 5 * HOUR, HOUR), T0)).toEqual({ kind: "usedUp" });
  expect(forecast({ used: 100, resetsAt: null }, T0)).toEqual({ kind: "usedUp" });
});

test("nothing is said when the pace can't be known", () => {
  expect(forecast(null, T0)).toBeNull();
  expect(forecast({ used: 40, resetsAt: null, windowMs: 5 * HOUR }, T0)).toBeNull();
  expect(forecast({ used: 40, resetsAt: T0 + HOUR }, T0)).toBeNull();
  expect(forecast({ used: 40, resetsAt: T0, windowMs: 5 * HOUR }, T0)).toBeNull();
  expect(forecast({ used: 100, resetsAt: T0 - MIN, windowMs: 5 * HOUR }, T0)).toBeNull();
  // 10 min of 5 h is under 5 % of the window.
  expect(forecast(win(30, 5 * HOUR, 10 * MIN), T0)).toBeNull();
  expect(forecast(win(30, 5 * HOUR, 16 * MIN), T0)?.kind).toBe("runsOut");
  expect(forecast(win(1, 5 * HOUR, HOUR), T0)).toBeNull();
  expect(forecast(win(0, 5 * HOUR, HOUR), T0)).toBeNull();
});

test("the wakes land exactly when the shown forecast changes, and nothing changes between them", () => {
  const cases = [win(40, 5 * HOUR, HOUR + 7_000), win(90, 5 * HOUR, 4 * HOUR), win(30, 5 * HOUR, 5 * MIN), win(10, WEEK, 6 * HOUR), win(50, WEEK, 2 * HOUR), win(99, 5 * HOUR, 30 * MIN)];
  for (const w of cases) {
    let now = T0;
    for (let step = 0; step < 60; step++) {
      const next = nextForecastChange(w, now);
      const before = shown(w, now);
      if (next === null) {
        // Nothing moves before the reset.
        for (let t = now; t < w.resetsAt!; t += (w.resetsAt! - now) / 7) expect(shown(w, t)).toBe(before);
        expect(shown(w, w.resetsAt! - 1)).toBe(before);
        break;
      }
      expect(next).toBeGreaterThan(now);
      for (const t of [now + (next - now) / 3, now + (2 * (next - now)) / 3, next - 1]) expect(shown(w, t)).toBe(before);
      // The clock lands 15 ms after a wake.
      now = next + 15;
      expect(shown(w, now)).not.toBe(before);
    }
  }
});

test("Codex windows take their length from window_minutes", () => {
  const home = mkdtempSync(join(tmpdir(), "codex-"));
  const previous = process.env.CODEX_HOME;
  try {
    const day = join(home, "sessions", "2025", "05", "14");
    mkdirSync(day, { recursive: true });
    setSystemTime();
    const now = Math.floor(Date.now() / 1000);
    const rate_limits = {
      primary: { used_percent: 40, window_minutes: 120, resets_at: now + 3600 },
      secondary: { used_percent: 20, window_minutes: 10080, resets_at: now + 86400 },
    };
    writeFileSync(join(day, "rollout.jsonl"), `${JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits } })}\n`);
    process.env.CODEX_HOME = home;
    refreshCodex();
    expect(aiUsage.codex.session?.windowMs).toBe(120 * MIN);
    expect(aiUsage.codex.weekly?.windowMs).toBe(WEEK);
    // 40 % in the first hour of 2: 100 % comes 1.5 h from now, after the reset in 1 h.
    expect(forecast(aiUsage.codex.session)?.kind).toBe("lasts");
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
