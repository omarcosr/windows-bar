import { Circle, Column, Line, Path, Pressable, Row, Svg, Text, View, store } from "@tarve/core";
import { batteryWatch, system } from "../../../services/system";
import { onShellEvent } from "../../../native/shell-events";
import { numeric, ui, veil } from "../../../theme";
import { HitReach, Tile, compactView, dockButton, ringSize } from "../../ui";
import { hideTip, hoverTip, tipName } from "../../../menu/hover-tip";
import { hidePeek } from "../../../menu/widget-peek";
import { tileDragProps } from "../../../dock/state";
import { fullForm } from "../../form";
import { defineWidget, type WidgetContext } from "../../types";
import {
  Bolt,
  Metric,
  Plug,
  Ring,
  battery,
  batteryClickSetting,
  chargeMark,
  batteryLabel,
  batteryMenu,
  batteryTip,
  batteryTone,
  noBattery,
  openBatteryFlyout,
  batteryHover,
  type BatteryReading,
} from "./shared";

import { t as tr } from "../../../i18n";
/** Every battery tile follows Windows' power notifications and hides itself on a desktop without a battery. */
function batterySetup(ctx: { onDispose(fn: () => void): void }) {
  ctx.onDispose(batteryWatch.acquire());
  return {};
}

/**
 * Blinks `state[key]` every `ms` only while the battery charges: the ticker starts on a power
 * notification and stops itself once charging stops, so an idle tile wakes nothing.
 */
function chargeBlink<K extends string>(ctx: WidgetContext<object>, state: Record<K, boolean>, key: K, ms: number) {
  ctx.onDispose(batteryWatch.acquire());
  const tick = ctx.ticker(ms, () => {
    if (system.battery.charging) state[key] = !state[key];
    else {
      state[key] = false;
      tick.stop();
    }
  });
  const sync = () => {
    if (system.battery.charging) tick.start();
  };
  sync();
  ctx.onDispose(onShellEvent((event) => event.type === "power" && sync()));
}

const base = {
  category: "system" as const,
  defaultConfig: { click: "panel" },
  settings: [batteryClickSetting],
  hidden: noBattery,
  menu: batteryMenu,
};

/** A battery tile's node (its tip's id): the panel opens over it. */
const tileId = (ctx: { instanceId: string }) => `tip:${ctx.instanceId}`;

/** "⚡ 100%": the charge, with the bolt or the plug beside it (on one line, centred). */
function Percent(props: { b: BatteryReading; size?: number }) {
  const size = props.size ?? ui.tile.lines.primary;
  return (
    <Row style={{ align: "center", gap: 2, shrink: 0 }}>
      {chargeMark(props.b, size - 2)}
      <Text size={size} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1 }}>
        {`${props.b.percent}%`}
      </Text>
    </Row>
  );
}

// ---------- Bateria: the battery outline filling up ----------

function BatteryShape(props: { b: BatteryReading; width: number; height: number }) {
  const { b, width, height } = props;
  const inner = width - 4;
  const fill = Math.max(2, Math.round((inner * Math.min(100, b.percent)) / 100));
  return (
    <Row style={{ align: "center", gap: 1, shrink: 0 }}>
      <View
        style={{
          width,
          height,
          radius: 4,
          borderWidth: 1.5,
          borderColor: veil(0.45),
          padding: 1,
          direction: "row",
          align: "center",
        }}
      >
        <View
          style={{
            width: fill,
            height: height - 5,
            radius: 2,
            background: batteryTone(b),
            transition: { width: { duration: 500, easing: "easeOut" } },
          }}
        />
        {b.plugged ? (
          <View style={{ position: "absolute", left: 0, top: 0, width: width - 3, height: height - 3, align: "center", justify: "center" }}>
            {chargeMark(b, height - 3, ui.text)}
          </View>
        ) : null}
      </View>
      <View style={{ width: 2, height: height / 2.4, radius: 1, background: veil(0.45) }} />
    </Row>
  );
}

export const batteryFill = defineWidget({
  ...base,
  type: "hardware-battery",
  name: tr("widgets.hardware.battery.battery"),
  description: tr("widgets.hardware.battery.batteryChargeInIcon"),
  setup: batterySetup,
  View({ ctx, preview }) {
    const b = battery(preview);
    return (
      <Tile icon={<BatteryShape b={b} width={28} height={15} />} value={`${b.percent}%`} onClick={() => openBatteryFlyout(tileId(ctx), ctx.config)} panelHover={batteryHover(tileId(ctx), ctx.config)} preview={preview} tip={batteryTip(tileId(ctx), preview, ctx.config)}>
        <BatteryShape b={b} width={28} height={15} />
        <Metric label={batteryLabel(b)} value={`${b.percent}%`} />
      </Tile>
    );
  },
});

// ---------- Anel de bateria: ring with a pulsing bolt while charging, a plug on mains ----------

export const batteryRing = defineWidget({
  ...base,
  type: "hardware-battery-ring",
  name: tr("widgets.hardware.battery.batteryRing"),
  description: tr("widgets.hardware.battery.chargeInRingSpark"),
  setup(ctx) {
    const state = store({ pulse: false });
    chargeBlink(ctx, state, "pulse", 700);
    return state;
  },
  View({ state, ctx, preview }) {
    const b = battery(preview);
    return (
      <Tile lead="round" icon={<Ring value={b.percent / 100} color={batteryTone(b)} size={ui.app.icon - 4} />} value={`${b.percent}%`} onClick={() => openBatteryFlyout(tileId(ctx), ctx.config)} panelHover={batteryHover(tileId(ctx), ctx.config)} preview={preview} tip={batteryTip(tileId(ctx), preview, ctx.config)}>
        <Ring value={b.percent / 100} color={batteryTone(b)}>
          {b.charging ? (
            <View style={{ opacity: state.pulse ? 1 : 0.45, transition: { opacity: { duration: 600, easing: "easeInOut" } } }}>
              <Bolt size={Math.round(ringSize() * 0.5)} />
            </View>
          ) : b.plugged ? (
            <Plug size={Math.round(ringSize() * 0.5)} />
          ) : (
            <Text size={Math.round(ringSize() * 0.35)} weight={700} color={ui.text} style={numeric}>
              {String(b.percent)}
            </Text>
          )}
        </Ring>
        <Metric label={b.plugged ? tr("widgets.hardware.battery.pluggedIn") : tr("widgets.hardware.battery.battery")} value={`${b.percent}%`} />
      </Tile>
    );
  },
});

// ---------- Líquido: a square tank whose water level is the charge ----------

/** Water colours: blue normally, amber when low, red when critical (plugged in keeps it blue). */
function waterColors(b: BatteryReading) {
  if (!b.plugged && b.percent <= 10) return { water: "#ff453a", deep: "#d92d22", air: "#ff8a80" };
  if (!b.plugged && b.percent <= 20) return { water: "#ff9f0a", deep: "#e07f00", air: "#ffc46b" };
  return { water: "#3d8cff", deep: "#2a6fe0", air: "#6aaeff" };
}

/** Top edge of the water: two gentle wave crests across the tank, as one closed shape down to the floor. */
function waterPath(size: number, level: number) {
  const y = size * (1 - level);
  const amp = Math.min(2.6, size * 0.05);
  const q = size / 4;
  return `M 0 ${y.toFixed(2)} C ${(q * 0.5).toFixed(2)} ${(y - amp).toFixed(2)} ${(q * 1.5).toFixed(2)} ${(y - amp).toFixed(2)} ${(q * 2).toFixed(2)} ${y.toFixed(2)} S ${(q * 3.5).toFixed(2)} ${(y + amp).toFixed(2)} ${size} ${y.toFixed(2)} L ${size} ${size} L 0 ${size} Z`;
}

export const batteryLiquid = defineWidget({
  ...base,
  type: "hardware-battery-liquid",
  name: tr("widgets.hardware.battery.liquidBattery"),
  description: tr("widgets.hardware.battery.squareThatFillsWith"),
  setup: batterySetup,
  View({ ctx, preview }) {
    const b = battery(preview);
    const size = ui.tile.height;
    const c = waterColors(b);
    // Kept a little below the top at 100 % so the wave still shows, and visible at 0 %.
    const level = 0.06 + 0.82 * (Math.max(0, Math.min(100, b.percent)) / 100);
    const text = Math.round(size * 0.36);
    // A tile of its own colours, with what Tile gives its siblings: tip, name, the bar's height, no keyboard.
    const inDock = !preview && !fullForm();
    const hover = inDock ? batteryHover(tileId(ctx), ctx.config) : undefined;
    const tip = batteryTip(tileId(ctx), preview, ctx.config);
    const hovering = inDock
      ? (on: boolean) => {
          hoverTip(tip.id, tip.lines, on);
          hover?.(on);
        }
      : undefined;
    const drag = inDock ? tileDragProps() : {};
    const onClick = () => {
      hideTip();
      hidePeek();
      openBatteryFlyout(tileId(ctx), ctx.config);
    };
    return (
      <Pressable
        id={preview ? undefined : tileId(ctx)}
        aria-label={inDock ? tipName(tip.lines) : undefined}
        {...dockButton}
        onClick={onClick}
        onPointerMove={hovering && (() => hovering(true))}
        onPointerLeave={hovering && (() => hovering(false))}
        {...drag}
        style={{
          position: "relative",
          shrink: 0,
          radius: 0,
          cursor: "pointer",
          // Its own colours fill the whole tile: the hover only dims it a little.
          opacity: 1,
          hover: { opacity: 0.9 },
          active: { opacity: 0.8 },
          transition: { opacity: { duration: 140, easing: "easeOut" } },
        }}
      >
        {inDock ? <HitReach height={size} onClick={onClick} onHover={hovering} drag={drag} /> : null}
        <View style={{ width: size, height: size, radius: Math.round(size * 0.24), overflow: "hidden", background: c.air }}>
          <Svg width={size} height={size} viewBox={[0, 0, size, size]}>
            <Path d={waterPath(size, level)} fill={c.water} stroke="none" />
          </Svg>
          <View style={{ position: "absolute", left: 0, top: 0, width: size, height: size, direction: "row", align: "center", justify: "center", gap: 2 }}>
            {chargeMark(b, Math.round(text * 0.85), "#ffffff")}
            <Text size={text} weight={800} color="#ffffff" style={{ ...numeric, lineHeight: 1 }}>
              {String(b.percent)}
            </Text>
          </View>
        </View>
      </Pressable>
    );
  },
});

// ---------- Núcleo: 12 cells ----------

const CELLS = 12;

export const batteryCore = defineWidget({
  ...base,
  type: "hardware-battery-core",
  name: tr("widgets.hardware.battery.batteryCore"),
  description: tr("widgets.hardware.battery.twelveCellsLightUp"),
  setup(ctx) {
    const state = store({ blink: false });
    chargeBlink(ctx, state, "blink", 600);
    return state;
  },
  View({ state, ctx, preview }) {
    const b = battery(preview);
    const lit = Math.round((b.percent / 100) * CELLS);
    const tone = batteryTone(b);
    const h = Math.min(18, ui.tile.height - 16);
    // Compact (side-edge column): the cells lie flat and stack, filling from the bottom.
    const compact = compactView(preview);
    return (
      <Tile gap={8} onClick={() => openBatteryFlyout(tileId(ctx), ctx.config)} panelHover={batteryHover(tileId(ctx), ctx.config)} preview={preview} tip={batteryTip(tileId(ctx), preview, ctx.config)}>
        <View style={{ direction: compact ? "column" : "row", gap: compact ? 1 : 2, align: "center" }}>
          {Array.from({ length: CELLS }, (_, k) => {
            const i = compact ? CELLS - 1 - k : k;
            const on = i < lit;
            const charging = b.charging && i === lit && lit < CELLS;
            return (
              <View
                key={i}
                style={{
                  width: compact ? 18 : 4,
                  height: compact ? 2 : h,
                  radius: 1.5,
                  background: on ? tone : charging && state.blink ? tone : ui.track,
                  opacity: charging && state.blink ? 0.6 : 1,
                  transition: { background: { duration: 300, easing: "easeOut" } },
                }}
              />
            );
          })}
        </View>
        <Percent b={b} />
      </Tile>
    );
  },
});

// ---------- Pontos: dot-matrix ----------

const DOT_COLS = 10;
const DOT_ROWS = 3;

export const batteryDots = defineWidget({
  ...base,
  type: "hardware-battery-dots",
  name: tr("widgets.hardware.battery.dotBattery"),
  description: tr("widgets.hardware.battery.dotMatrixThatFills"),
  setup: batterySetup,
  View({ ctx, preview }) {
    const b = battery(preview);
    const total = DOT_COLS * DOT_ROWS;
    const lit = Math.round((b.percent / 100) * total);
    const tone = batteryTone(b);
    const dot = 4;
    const gap = 2.5;
    const w = DOT_COLS * dot + (DOT_COLS - 1) * gap;
    const h = DOT_ROWS * dot + (DOT_ROWS - 1) * gap;
    return (
      <Tile gap={8} onClick={() => openBatteryFlyout(tileId(ctx), ctx.config)} panelHover={batteryHover(tileId(ctx), ctx.config)} preview={preview} tip={batteryTip(tileId(ctx), preview, ctx.config)}>
        <Svg width={w} height={h} viewBox={[0, 0, w, h]}>
          {Array.from({ length: total }, (_, i) => {
            // Column by column, bottom to top, like a filling tank.
            const col = Math.floor(i / DOT_ROWS);
            const row = DOT_ROWS - 1 - (i % DOT_ROWS);
            return (
              <Circle
                key={i}
                cx={col * (dot + gap) + dot / 2}
                cy={row * (dot + gap) + dot / 2}
                r={dot / 2}
                fill={i < lit ? tone : ui.track}
                stroke="none"
              />
            );
          })}
        </Svg>
        <Percent b={b} />
      </Tile>
    );
  },
});

// ---------- Medidor: E–F fuel gauge ----------

export const batteryGauge = defineWidget({
  ...base,
  type: "hardware-battery-gauge",
  name: tr("widgets.hardware.battery.batteryGauge"),
  description: tr("widgets.hardware.battery.fuelNeedleFromE"),
  setup: batterySetup,
  View({ ctx, preview }) {
    const b = battery(preview);
    const w = 44;
    const h = Math.min(26, ui.tile.height - 10);
    const cx = w / 2;
    const cy = h - 3;
    const r = Math.min(w / 2 - 4, h - 6);
    // 180° (E, left) to 0° (F, right).
    const angle = Math.PI * (1 - Math.max(0, Math.min(100, b.percent)) / 100);
    const nx = cx + (r - 2) * Math.cos(angle);
    const ny = cy - (r - 2) * Math.sin(angle);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const a = Math.PI * (1 - t);
      return { x1: cx + r * Math.cos(a), y1: cy - r * Math.sin(a), x2: cx + (r - 4) * Math.cos(a), y2: cy - (r - 4) * Math.sin(a), t };
    });
    const low = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${(cx + r * Math.cos(Math.PI * 0.8)).toFixed(2)} ${(cy - r * Math.sin(Math.PI * 0.8)).toFixed(2)}`;
    const gauge = (
      <Svg width={w} height={h} viewBox={[0, 0, w, h]}>
        <Path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke={ui.track} stroke-width={3} stroke-linecap="round" />
        <Path d={low} fill="none" stroke={ui.danger} stroke-width={3} stroke-linecap="round" stroke-opacity={0.8} />
        {ticks.map((t) => (
          <Line key={t.t} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} stroke={ui.muted} stroke-width={1} />
        ))}
        <Line x1={cx} y1={cy} x2={nx} y2={ny} stroke={batteryTone(b)} stroke-width={2} stroke-linecap="round" />
        <Circle cx={cx} cy={cy} r={2.5} fill={ui.text} stroke="none" />
      </Svg>
    );
    return (
      // Minimal (side-edge column): the gauge alone.
      <Tile icon={gauge} value={`${Math.round(b.percent)}%`} gap={6} onClick={() => openBatteryFlyout(tileId(ctx), ctx.config)} panelHover={batteryHover(tileId(ctx), ctx.config)} preview={preview} tip={batteryTip(tileId(ctx), preview, ctx.config)}>
        <Text size={9} weight={700} color={ui.danger}>
          E
        </Text>
        {gauge}
        <Text size={9} weight={700} color={ui.muted}>
          F
        </Text>
        <Percent b={b} />
      </Tile>
    );
  },
});
