import { store, toRaw } from "@tarve/core";
import { ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { RoundButton, Tile, glyphs } from "../../ui";
import { defineWidget, type WidgetContext } from "../../types";
import { FLASH_MS, Stack, buttonSize, clock, endsAt, flashBackground, minuteOptions, persist, ring, Ring } from "./shared";
import { onConfigSaved } from "../../../config";
import { onClock } from "../../../services/clock";

import { t } from "../../../i18n";
type Phase = "focus" | "short" | "long";
const PHASE_LABEL: Record<Phase, string> = { focus: t("widgets.productivity.pomodoro.focus"), short: t("widgets.productivity.pomodoro.break"), long: t("widgets.productivity.pomodoro.longBreak") };
const phaseColor = (phase: Phase) => ({ focus: ui.red, short: ui.green, long: ui.blue })[phase];

interface Run {
  phase: Phase;
  running: boolean;
  endsAt: number;
  left: number;
  total: number;
  round: number;
  /** Until when its end flashes, on every bar it is on. */
  flashUntil?: number;
}

interface Config {
  focus: string;
  short: string;
  long: string;
  rounds: string;
  autoStart: boolean;
  sound: boolean;
  run?: Run;
}

const actions = new WeakMap<object, { toggle(): void; skip(): void; reset(): void }>();

function minutes(ctx: WidgetContext<Config>, phase: Phase) {
  return Math.max(1, Number(ctx.config[phase]) || 1) * 60_000;
}

export default defineWidget<Config, ReturnType<typeof makeState>>({
  type: "productivity-pomodoro",
  name: t("widgets.productivity.pomodoro.name"),
  description: t("widgets.productivity.pomodoro.roundsOfFocusAnd"),
  category: "productivity",
  defaultConfig: { focus: "25", short: "5", long: "15", rounds: "4", autoStart: false, sound: true },
  settings: [
    { kind: "choice", key: "focus", label: t("widgets.productivity.pomodoro.focus"), options: minuteOptions([15, 20, 25, 30, 45, 50, 60, 90]) },
    { kind: "choice", key: "short", label: t("widgets.productivity.pomodoro.break"), options: minuteOptions([3, 5, 10, 15]) },
    { kind: "choice", key: "long", label: t("widgets.productivity.pomodoro.longBreak"), options: minuteOptions([10, 15, 20, 30]) },
    {
      kind: "choice",
      key: "rounds",
      label: t("widgets.productivity.pomodoro.longBreakEvery"),
      options: [2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: t("widgets.productivity.pomodoro.rounds", { count: n }) })),
    },
    { kind: "toggle", key: "autoStart", label: t("widgets.productivity.pomodoro.startNextPhaseAutomatically") },
    { kind: "toggle", key: "sound", label: t("widgets.productivity.pomodoro.soundWhenPhaseEnds") },
  ],
  setup(ctx) {
    const state = makeState(minutes(ctx, "focus"), ctx.config.run);
    const save = persist(
      ctx,
      () => ({ phase: state.phase, running: state.running, endsAt: state.endsAt, left: state.left, total: state.total, round: state.round, flashUntil: state.flashUntil }),
      (run) => {
        Object.assign(state, run, { now: Date.now() });
        sub.update();
      },
    );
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
    const start = () => {
      state.endsAt = Date.now() + state.left;
      state.running = true;
    };
    const pause = () => {
      state.left = Math.max(0, state.endsAt - Date.now());
      state.running = false;
    };
    const next = (finished: boolean) => {
      if (state.phase === "focus") {
        state.round++;
        const every = Math.max(1, Number(ctx.config.rounds) || 4);
        state.phase = state.round % every === 0 ? "long" : "short";
      } else state.phase = "focus";
      state.total = state.left = minutes(ctx, state.phase);
      const keep = finished ? ctx.config.autoStart : state.running;
      state.running = false;
      if (keep) start();
    };
    const finish = () => {
      ring(ctx, state, ctx.config.sound);
      next(true);
    };
    // Its phase ran out while the bar was closed: the next one is ready, silent and not started (no
    // chain of phases run unseen), flashing only for what the end flash had left.
    if (state.running && state.endsAt <= Date.now()) {
      const endedAt = state.endsAt;
      state.running = false;
      next(false);
      state.flashUntil = endedAt + FLASH_MS;
      save();
    }
    // Durations changed in the settings while idle (also before a restart): show the new length.
    const fit = () => {
      if (!state.running && state.left === state.total && state.total !== minutes(ctx, state.phase))
        state.total = state.left = minutes(ctx, state.phase);
    };
    fit();
    ctx.onDispose(onConfigSaved(fit));
    actions.set(toRaw(state), {
      toggle: replan(() => {
        state.flashUntil = 0;
        // Over already, before the clock's wake got to say so.
        if (state.running && Date.now() >= state.endsAt) finish();
        else if (state.running) pause();
        else start();
        state.now = Date.now();
      }),
      skip: replan(() => {
        state.flashUntil = 0;
        const was = state.running;
        if (was) pause();
        state.running = was;
        next(false);
        state.now = Date.now();
      }),
      reset: replan(() => {
        state.running = false;
        state.flashUntil = 0;
        state.phase = "focus";
        state.round = 0;
        state.total = state.left = minutes(ctx, "focus");
        state.now = Date.now();
      }),
    });
    return state;
  },
  menu({ state }) {
    const a = actions.get(toRaw(state))!;
    return [
      [
        { label: state.running ? t("widgets.productivity.pomodoro.pause") : t("widgets.productivity.pomodoro.start"), icon: state.running ? "pause" : "play", onSelect: a.toggle },
        { label: t("widgets.productivity.pomodoro.skipTo", { p0: state.phase === "focus" ? t("widgets.productivity.pomodoro.break2") : t("widgets.productivity.pomodoro.focus2") }), icon: "skip-forward", onSelect: a.skip },
        { label: t("widgets.productivity.pomodoro.restartCycle"), icon: "skip-back", onSelect: a.reset },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const a = actions.get(toRaw(state));
    const left = preview && !state.running ? 17 * 60_000 + 42_000 : state.running ? state.endsAt - state.now : state.left;
    const progress = state.total ? 1 - left / state.total : 0;
    const round = (state.round % 100) + (state.phase === "focus" ? 1 : 0);
      const tip = () => [
        t("widgets.productivity.pomodoro.roundOf", { p0: PHASE_LABEL[state.phase], round, rounds: ctx.config.rounds }),
        state.running ? t("widgets.productivity.pomodoro.leftEndsAt", { p0: clock(state.endsAt - Date.now()), p1: endsAt(state.endsAt - Date.now()) }) : `${clock(state.left)} · ${state.left === state.total ? t("widgets.productivity.pomodoro.readyToStart") : t("widgets.productivity.pomodoro.paused")}`,
        state.running ? t("widgets.productivity.pomodoro.clickToPause") : t("widgets.productivity.pomodoro.clickToStart"),
      ];
      const button = buttonSize();
      return (
        <HoverTip id={`tip:${ctx.instanceId}`} tip={tip} disabled={preview}>
          <Tile onClick={a?.toggle} background={flashBackground(state)} padding={{ left: 8, right: 8 }} style={{ minWidth: ui.tile.height >= 46 ? 160 : 150 }}>
            <Ring value={progress} color={phaseColor(state.phase)} label={String(round)} />
            <Stack label={state.running || state.left !== state.total ? PHASE_LABEL[state.phase] : t("widgets.productivity.pomodoro.ready", { p0: PHASE_LABEL[state.phase] })} value={clock(left)} />
          <RoundButton size={button} onClick={() => a?.skip()}>
            {glyphs.next(Math.round(button / 2))}
          </RoundButton>
        </Tile>
      </HoverTip>
    );
  },
});

function makeState(total: number, saved?: Run) {
  return store({
    phase: "focus" as Phase,
    running: false,
    endsAt: 0,
    left: total,
    total,
    round: 0,
    ...saved,
    now: Date.now(),
    flashUntil: 0,
  });
}
