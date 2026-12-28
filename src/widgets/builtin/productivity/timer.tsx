import { store, toRaw } from "@tarve/core";
import { ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { RoundButton, Tile, glyphs } from "../../ui";
import { defineWidget } from "../../types";
import type { DockMenuItem } from "../../../menu/dock-menu";
import { FLASH_MS, Stack, buttonSize, clock, endsAt, flashBackground, minuteOptions, persist, ring, Ring, PlayToggle } from "./shared";
import { onClock } from "../../../services/clock";
import { formatTime } from "../../../native/locale-format";

import { t } from "../../../i18n";
const PRESETS = [1, 3, 5, 10, 15, 20, 25, 30, 45, 60];

interface Run {
  active: boolean;
  running: boolean;
  endsAt: number;
  left: number;
  total: number;
  /** When a countdown ran out unseen (the bar was closed), until dismissed; 0: none. */
  endedAt?: number;
  /** Until when its end flashes, on every bar it is on; a click on one mutes them all. */
  flashUntil?: number;
}

interface Config {
  preset: string;
  sound: boolean;
  run?: Run;
}

const actions = new WeakMap<object, { click(): void; startFor(min: number): void; add(min: number): void; cancel(): void; toggle(): void }>();

export default defineWidget<Config, ReturnType<typeof makeState>>({
  type: "productivity-timer",
  name: t("widgets.productivity.timer.name"),
  description: t("widgets.productivity.timer.oneClickCountdownOther"),
  category: "productivity",
  defaultConfig: { preset: "5", sound: true },
  settings: [
    { kind: "choice", key: "preset", label: t("widgets.productivity.timer.clickTime"), options: minuteOptions(PRESETS) },
    { kind: "toggle", key: "sound", label: t("widgets.productivity.timer.soundWhenDone") },
  ],
  setup(ctx) {
    const state = makeState(ctx.config.run);
    const save = persist(
      ctx,
      () => ({ active: state.active, running: state.running, endsAt: state.endsAt, left: state.left, total: state.total, endedAt: state.endedAt, flashUntil: state.flashUntil }),
      (run) => {
        Object.assign(state, run, { now: Date.now() });
        sub.update();
      },
    );
    const finish = () => {
      state.running = false;
      state.active = false;
      state.left = 0;
      ring(ctx, state, ctx.config.sound);
    };
    // Ran out while the bar was closed: finished and silent, flashing only for what its end flash had
    // left, then saying when it ended until a click or another countdown.
    if (state.running && state.endsAt <= Date.now()) {
      Object.assign(state, { running: false, active: false, left: 0, flashUntil: state.endsAt + FLASH_MS, endedAt: state.endsAt });
      save();
    }
    // On the shared clock, only when the shown value changes: the next whole second of the countdown
    // (its end rings even behind a full-screen app) and each half-second frame of the end flash.
    // An idle one wakes nothing.
    const sub = onClock((now, covered) => {
      const left = state.endsAt - now;
      if (state.running) return covered || left <= 0 ? state.endsAt : now + (left % 1000 || 1000);
      if (state.now < state.flashUntil) return covered ? null : Math.min(Math.floor(now / 500) * 500 + 500, state.flashUntil);
      return null;
    }, (now) => {
      if (state.running && now >= state.endsAt) {
        finish();
        save();
      }
      // While counting, redraw when the shown second changes; while flashing, each frame and its end.
      if (state.running) {
        if (Math.ceil((state.endsAt - now) / 1000) !== Math.ceil((state.endsAt - state.now) / 1000)) state.now = now;
      } else if (state.now < state.flashUntil) state.now = now;
    });
    ctx.onDispose(sub.cancel);
    /** Runs an action, then re-plans the wake (started, paused, cancelled) and saves the new state. */
    const replan = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => {
      fn(...args);
      sub.update();
      save();
    };
    const startFor = (min: number) => {
      state.endedAt = 0;
      state.total = state.left = min * 60_000;
      state.endsAt = Date.now() + state.left;
      state.running = true;
      state.active = true;
      state.flashUntil = 0;
      state.now = Date.now();
    };
    const toggle = () => {
      if (!state.active) return startFor(Number(ctx.config.preset) || 5);
      if (state.running) {
        const left = state.endsAt - Date.now();
        // Over already, before the clock's wake got to say so.
        if (left <= 0) finish();
        else {
          state.left = left;
          state.running = false;
        }
      } else {
        state.endsAt = Date.now() + state.left;
        state.running = true;
      }
      state.now = Date.now();
    };
    actions.set(toRaw(state), {
      click: replan(() => {
        if (Date.now() < state.flashUntil || state.endedAt) {
          state.flashUntil = 0;
          state.endedAt = 0;
          state.now = Date.now();
        } else toggle();
      }),
      toggle: replan(toggle),
      startFor: replan(startFor),
      add: replan((min: number) => {
        if (!state.active) return startFor(min);
        state.total += min * 60_000;
        if (state.running) state.endsAt += min * 60_000;
        else state.left += min * 60_000;
        state.now = Date.now();
      }),
      cancel: replan(() => {
        state.running = false;
        state.active = false;
        state.flashUntil = 0;
        state.now = Date.now();
      }),
    });
    return state;
  },
  menu({ state }) {
    const a = actions.get(toRaw(state))!;
    const control: DockMenuItem[] = state.active
      ? [
          { label: state.running ? t("widgets.productivity.timer.pause") : t("widgets.productivity.timer.resume"), icon: state.running ? "pause" : "play", onSelect: a.toggle },
          { label: `+${t("native.duration.minutes", { m: 1 })}`, icon: "plus", onSelect: () => a.add(1) },
          { label: `+${t("native.duration.minutes", { m: 5 })}`, icon: "plus", onSelect: () => a.add(5) },
          { label: t("widgets.productivity.timer.cancel"), icon: "x", danger: true, onSelect: a.cancel },
        ]
      : [];
    return [control, PRESETS.map((m) => ({ label: t("widgets.productivity.timer.startMin", { m }), icon: "play" as const, onSelect: () => a.startFor(m) }))].filter((s) => s.length);
  },
  View({ state, ctx, preview }) {
    const a = actions.get(toRaw(state));
    const idle = !state.active;
    const left = preview && idle ? 3 * 60_000 + 12_000 : idle ? (Number(ctx.config.preset) || 5) * 60_000 : state.running ? state.endsAt - state.now : state.left;
    const progress = preview && idle ? 0.36 : idle ? 0 : 1 - left / state.total;
    const flashing = state.now < state.flashUntil;
    const ended = !flashing && !!state.endedAt;
    const b = buttonSize();
      const tip = () => {
        const preset = Number(ctx.config.preset) || 5;
        if (Date.now() < state.flashUntil) return [t("widgets.productivity.timer.timesUp"), t("widgets.productivity.timer.clickToMute")];
        if (state.endedAt) return [t("widgets.productivity.timer.endedAt", { p0: formatTime(new Date(state.endedAt)) }), t("widgets.productivity.timer.clickToDismiss")];
        if (!state.active) return [t("widgets.productivity.timer.minTimer", { preset }), t("widgets.productivity.timer.clickToStartOther")];
        const rest = state.running ? state.endsAt - Date.now() : state.left;
        return [
          t("widgets.productivity.timer.leftOfDone", { p0: clock(rest), p1: clock(state.total), p2: Math.floor(Math.max(0, Math.min(1, 1 - rest / state.total)) * 100) }),
          state.running ? t("widgets.productivity.timer.endsAt", { p0: endsAt(rest) }) : t("widgets.productivity.timer.paused"),
          state.running ? t("widgets.productivity.timer.clickToPause") : t("widgets.productivity.timer.clickToResume"),
        ];
      };
      return (
        <HoverTip id={`tip:${ctx.instanceId}`} tip={tip} disabled={preview}>
          <Tile onClick={a?.click} background={flashBackground(state)} style={{ minWidth: 124 }}>
            <Ring value={flashing || ended ? 1 : progress} color={flashing || ended ? ui.amber : ui.blue} />
            <Stack
              label={flashing || ended ? t("widgets.productivity.timer.timesUp") : idle && !preview ? t("widgets.productivity.timer.name") : state.running || preview ? t("widgets.productivity.timer.left") : t("widgets.productivity.timer.paused")}
            value={flashing ? "0:00" : ended ? formatTime(new Date(state.endedAt)) : clock(left)}
            valueColor={idle && !preview && !ended ? ui.muted : ui.text}
          />
          {state.active ? (
            <PlayToggle running={state.running} size={b} onClick={() => a?.toggle()} />
          ) : null}
        </Tile>
      </HoverTip>
    );
  },
});

function makeState(saved?: Run) {
  return store({ active: false, running: false, endsAt: 0, left: 0, total: 1, endedAt: 0, ...saved, now: Date.now(), flashUntil: 0 });
}
