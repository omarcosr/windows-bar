import { Path, Svg, Circle, Text, View, Column, toRaw } from "@tarve/core";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, configDir, onConfigSaved } from "../../../config";
import { mainBar } from "../../../runtime/bar";
import { systemSound } from "../../../native/productivity-sound";
import { numeric, ui, onWhite } from "../../../theme";
import { formatTime } from "../../../native/locale-format";
import { t } from "../../../i18n";
import type { WidgetContext } from "../../types";
import { RoundButton, glyphs, ringSize } from "../../ui";

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** m:ss, or h:mm:ss from an hour on. */
export function clock(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Stopwatch format with tenths: m:ss.d (h:mm:ss.d from an hour on). */
export function clockTenths(ms: number) {
  const t = Math.max(0, Math.floor(ms / 100));
  const tenth = t % 10;
  const sec = Math.floor(t / 10);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}.${tenth}` : `${m}:${s}.${tenth}`;
}

/** A progress ring (track + arc from 12 o'clock), drawn with straight segments; as large as every ring on the bar (ringSize) unless `size` says. */
export function Ring(props: { value: number; size?: number; color: string; width?: number; label?: string }) {
  const { color } = props;
  const size = props.size ?? ringSize();
  const w = props.width ?? 3;
  const r = (size - w) / 2;
  const c = size / 2;
  const v = clamp01(props.value);
  const steps = Math.max(2, Math.ceil(v * 64));
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI / 2 + (i / steps) * v * Math.PI * 2;
    pts.push(`${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`);
  }
  return (
    <View style={{ width: size, height: size, shrink: 0, align: "center", justify: "center" }}>
      <View style={{ position: "absolute", left: 0, top: 0 }}>
        <Svg width={size} height={size} viewBox={[0, 0, size, size]}>
          <Circle cx={c} cy={c} r={r} fill="none" stroke={ui.track} stroke-width={w} />
          {v > 0.001 ? <Path d={`M ${pts.join(" L ")}`} fill="none" stroke={color} stroke-width={w} stroke-linecap="round" stroke-linejoin="round" /> : null}
        </Svg>
      </View>
      {props.label ? (
        <Text size={Math.max(8, Math.round(size * 0.3))} weight={700} color={ui.text} style={numeric}>
          {props.label}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Keeps a counter's state in its instance config under `run`, so a restart of the bar (every update
 * is one) brings it back: call the returned save on each change of state, never per tick. The state
 * holds wall-clock instants, so the time the bar was closed counts. A gallery preview never writes.
 * The same widget on several bars (the other displays' share their widgets) is one counter: a state
 * another bar saved is handed to `take` as the config brings it.
 */
export function persist<T extends object>(ctx: WidgetContext<{ run?: T }>, snapshot: () => T, take: (run: T) => void) {
  if (ctx.instanceId.startsWith("preview:")) return () => {};
  const text = (run: T | undefined) => JSON.stringify(toRaw(run) ?? null);
  let saved = text(ctx.config.run);
  ctx.onDispose(
    onConfigSaved(() => {
      const run = ctx.config.run;
      if (text(run) === saved) return;
      saved = text(run);
      if (run) take(structuredClone(toRaw(run)));
    }),
  );
  return () => {
    const run = snapshot();
    saved = text(run);
    ctx.config.run = run;
    ctx.save();
  };
}

export const FLASH_MS = 10_000;

const RINGS = join(configDir, "rings");
/** How long a claim on an end is kept: far longer than the moment between two bars' ends of one counter. */
const CLAIM_KEPT_MS = 86_400_000;

/**
 * Whether this bar sounds the end at `at` of the counter `id`: the same widget on several bars sounds
 * once. One of the main bar's is only there; one of the other displays' bars, which share theirs, is
 * sounded by whichever claims that end first (a file made only when it is not there yet).
 */
function soundsHere(id: string, at: number): boolean {
  if (config.widgets.some((w) => w.id === id)) return mainBar;
  if (mainBar || !config.secondaryWidgets?.some((w) => w.id === id)) return true;
  try {
    mkdirSync(RINGS, { recursive: true });
    writeFileSync(join(RINGS, `${encodeURIComponent(id)}@${at}`), "", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    console.error("[productivity] could not claim the end of", id, error);
    return true;
  }
  for (const name of readdirSync(RINGS)) if (Number(name.slice(name.lastIndexOf("@") + 1)) < Date.now() - CLAIM_KEPT_MS) rmSync(join(RINGS, name), { force: true });
  return true;
}

/** Ends a countdown at its `endsAt`: a flashing tile on each bar it is on, and the Windows sound-scheme beep (if enabled) from one of them. */
export function ring(ctx: WidgetContext<object>, state: { flashUntil: number; endsAt: number }, sound: boolean) {
  state.flashUntil = Date.now() + FLASH_MS;
  if (sound && soundsHere(ctx.instanceId, state.endsAt)) systemSound("asterisk");
}

/** The tile background while it flashes (alternating every half second), else undefined. */
export function flashBackground(state: { flashUntil: number; now: number }, color = "#5a3a12") {
  if (state.now >= state.flashUntil) return undefined;
  const lit = Math.floor(state.now / 500) % 2;
  if (onWhite()) return lit ? "#ffd9a0" : "#ffecc9";
  return lit ? color : "#3a2a12";
}

export const minuteOptions = (values: number[]) => values.map((v) => ({ value: String(v), label: t("native.duration.minutes", { m: v }) }));
/**
 * A caption over a value, the two text lines of the productivity tiles. Sized from the tile so both
 * fit without clipping at every bar height (the 40 px bar's 28 px tile included): the 48 px bar keeps
 * the 10/15 px pair, a short tile shrinks the value and tightens the lines.
 */
export function Stack(props: { label: string; value: string; labelColor?: string; valueColor?: string; valueWeight?: number; valueSize?: number; numericValue?: boolean }) {
  const short = ui.tile.height < 32;
  const big = props.valueSize ?? (short ? 13 : ui.tile.height >= 46 ? 16 : 15);
  const small = short ? 9 : 10;
  return (
    // grow, not flex: 1: with a 0 basis a tile sized by its content (progress "ring", a timer past
    // its minimum width) leaves the text no room.
    <Column style={{ grow: 1, minWidth: 0, gap: 0, justify: "center" }}>
      <Text size={small} weight={600} color={props.labelColor ?? ui.muted} style={{ lineHeight: 1.15, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {props.label}
      </Text>
      <Text
        size={big}
        weight={props.valueWeight ?? 700}
        color={props.valueColor ?? ui.text}
        style={{ ...(props.numericValue === false ? {} : numeric), lineHeight: 1.15, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
      >
        {props.value}
      </Text>
    </Column>
  );
}

/** The wall clock `ms` from now, in Windows' short time format ("15:42"). */
export const endsAt = (ms: number) => formatTime(new Date(Date.now() + Math.max(0, ms)));

/** The start/pause button of the counters (timer, stopwatch): one look for both. */
export function PlayToggle(props: { running: boolean; size: number; onClick: () => void }) {
  const glyph = Math.round(props.size * 0.45);
  return (
    <RoundButton size={props.size} onClick={props.onClick}>
      {props.running ? glyphs.pause(glyph) : glyphs.play(glyph)}
    </RoundButton>
  );
}

/** The side of the round buttons inside a productivity tile: 22 px, 26 px on tall bars. */
export const buttonSize = () => Math.min(ui.tile.height >= 46 ? 26 : 22, ui.tile.height - 6);
