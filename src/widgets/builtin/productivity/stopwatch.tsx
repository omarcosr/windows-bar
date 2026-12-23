import { Row, Text, store, toRaw } from "@tarve/core";
import { ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { RoundButton, Tile, glyphs } from "../../ui";
import { FluentGlyph } from "../../../menu/dock-menu";
import { defineWidget } from "../../types";
import { showDockMenu } from "../../../menu/dock-menu";
import { Stack, buttonSize, clockTenths, persist } from "./shared";
import { onClock } from "../../../services/clock";

import { t as tr } from "../../../i18n";
interface Run {
  running: boolean;
  startAt: number;
  acc: number;
  laps: number[];
}

interface Config {
  run?: Run;
}

const actions = new WeakMap<object, { toggle(): void; lap(): void; reset(): void; showLaps(): void }>();

/** Segoe Fluent Icons glyphs, as the Windows Clock app's stopwatch draws its lap and reset buttons. */
const fluent = (code: number) => (size: number, color: string = ui.text) => (
  <Text size={size} color={color} style={{ fontFamily: "Segoe Fluent Icons, Segoe MDL2 Assets", lineHeight: 1 }}>
    {String.fromCharCode(code)}
  </Text>
);
const flag = fluent(0xe7c1 /* Flag */);
const resetGlyph = fluent(0xe72c /* Refresh */);

export default defineWidget<Config, ReturnType<typeof makeState>>({
  type: "productivity-stopwatch",
  name: tr("widgets.productivity.stopwatch.stopwatch"),
  description: tr("widgets.productivity.stopwatch.startPauseAndRecord"),
  category: "productivity",
  defaultConfig: {},
  setup(ctx) {
    const state = makeState(ctx.config.run);
    const save = persist(ctx, () => ({ running: state.running, startAt: state.startAt, acc: state.acc, laps: [...state.laps] }));
    const elapsed = () => state.acc + (state.running ? Date.now() - state.startAt : 0);
    // Tenths only move while it runs and the dock is visible: the shared clock wakes on the next
    // tenth of the elapsed time only then (a covered dock catches up once when it is back).
    const sub = onClock(
      (now, covered) => (state.running && !covered ? now + 100 - ((state.acc + now - state.startAt) % 100) : null),
      (now) => {
        if (state.running) state.now = now;
      },
    );
    ctx.onDispose(sub.cancel);
    actions.set(toRaw(state), {
      toggle: () => {
        if (state.running) {
          state.acc = elapsed();
          state.running = false;
        } else {
          state.startAt = Date.now();
          state.running = true;
        }
        state.now = Date.now();
        sub.update();
        save();
      },
      lap: () => {
        if (!state.running) return;
        state.laps = [...state.laps, elapsed()];
        save();
      },
      reset: () => {
        state.running = false;
        state.acc = 0;
        state.laps = [];
        state.now = Date.now();
        sub.update();
        save();
      },
      showLaps: () => {
        const laps = state.laps;
        showDockMenu({
          title: tr("widgets.productivity.stopwatch.laps"),
          subtitle: laps.length ? tr("widgets.productivity.stopwatch.lapTotal", { count: laps.length, total: clockTenths(elapsed()) }) : tr("widgets.productivity.stopwatch.noLapsYet"),
          sections: [
            laps
              .map((t, i) => ({ label: tr("widgets.productivity.stopwatch.lap", { n: i + 1, p1: clockTenths(t - (laps[i - 1] ?? 0)), p2: clockTenths(t) }), onSelect: () => {} }))
              .reverse(),
          ].filter((s) => s.length),
        });
      },
    });
    return state;
  },
  menu({ state }) {
    const a = actions.get(toRaw(state))!;
    return [
      [
        { label: state.running ? tr("widgets.productivity.stopwatch.pause") : state.acc ? tr("widgets.productivity.stopwatch.resume") : tr("widgets.productivity.stopwatch.start"), icon: state.running ? "pause" : "play", onSelect: a.toggle },
        ...(state.running ? [{ label: tr("widgets.productivity.stopwatch.recordLap"), icon: "star" as const, onSelect: a.lap }] : []),
        { label: tr("widgets.productivity.stopwatch.seeLaps", { p0: state.laps.length }), icon: "info", onSelect: () => setTimeout(a.showLaps, 0) },
        { label: tr("widgets.productivity.stopwatch.reset"), icon: "x", onSelect: a.reset },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const a = actions.get(toRaw(state));
    const demo = preview && !state.running && !state.acc;
    const ms = demo ? 83_400 : state.acc + (state.running ? state.now - state.startAt : 0);
    const laps = demo ? 2 : state.laps.length;
    const lapTime = laps && !demo ? state.laps[laps - 1]! - (state.laps[laps - 2] ?? 0) : 41_200;
    const b = buttonSize();
      const tip = () => {
        const total = state.acc + (state.running ? Date.now() - state.startAt : 0);
        const last = state.laps.slice(-3).map((t, i, all) => {
          const n = state.laps.length - all.length + i;
          return tr("widgets.productivity.stopwatch.lap2", { n: n + 1, p1: clockTenths(t - (state.laps[n - 1] ?? 0)) });
        });
        return [tr("widgets.productivity.stopwatch.total", { p0: clockTenths(total), p1: state.running ? "" : total ? tr("widgets.productivity.stopwatch.paused") : "" }), ...last, state.running ? tr("widgets.productivity.stopwatch.clickToPauseFlag") : tr("widgets.productivity.stopwatch.clickToStart")];
      };
      return (
        <HoverTip id={`tip:${ctx.instanceId}`} tip={tip} disabled={preview}>
          <Tile icon={<FluentGlyph code={0xe916} size={ui.app.icon - 4} color={ui.text} />} value={clockTenths(ms)} valueColor={ms || state.running ? ui.text : ui.muted} onClick={a?.toggle} style={{ minWidth: 156 }}>
            <Stack
              label={laps ? tr("widgets.productivity.stopwatch.lap3", { laps, p1: clockTenths(lapTime) }) : state.running ? tr("widgets.productivity.stopwatch.stopwatch") : ms ? tr("widgets.productivity.stopwatch.paused2") : tr("widgets.productivity.stopwatch.stopwatch")}
            value={clockTenths(ms)}
              valueColor={ms || state.running ? ui.text : ui.muted}
            />
            <Row style={{ gap: 4 }}>
            {state.running || demo ? (
                <RoundButton size={b} onClick={() => a?.lap()}>
                  {flag(Math.round(b / 2))}
                </RoundButton>
              ) : ms ? (
                <RoundButton size={b} onClick={() => a?.reset()}>
                  {resetGlyph(Math.round(b / 2))}
                </RoundButton>
            ) : null}
            <RoundButton size={b} background={state.running ? undefined : ui.green} onClick={() => a?.toggle()}>
              {state.running ? glyphs.pause(Math.round(b * 0.45)) : glyphs.play(Math.round(b * 0.45), "#fff")}
            </RoundButton>
          </Row>
        </Tile>
      </HoverTip>
    );
  },
});

function makeState(saved?: Run) {
  return store({ running: false, startAt: 0, acc: 0, ...saved, laps: [...(saved?.laps ?? [])], now: Date.now() });
}
