import { Circle, Path, Svg, Text, View, type Child } from "@tarve/core";
import { system } from "../../../services/system";
import { launch } from "../../../services/windows";
import { openQuickSettings } from "../../../native/desktop";
import { panelHover } from "../../../menu/panel";
import { toggleProcessor } from "../../../panels/processor";
import { toggleQuick } from "../../../panels/quick";
import { numeric, ui, onWhite } from "../../../theme";
import type { DockMenuItem } from "../../../menu/dock-menu";
import type { WidgetSetting } from "../../types";
import { ringSize } from "../../ui";

import { t } from "../../../i18n";
export const amber = () => ui.amber;

/** "On click" of the processor's tiles (CPU and RAM, rings, top programs, temperatures): the processor panel, or Task Manager. */
export const processorClickSetting: WidgetSetting<{ click: string }> = {
  kind: "choice",
  key: "click",
  label: t("widgets.hardware.top.onClick"),
  options: [
    { value: "panel", label: t("widgets.hardware.top.openPanel") },
    { value: "taskManager", label: t("widgets.hardware.top.openTaskManager") },
  ],
};

const taskManager = (config: { click?: unknown }) => config.click === "taskManager";

/** A processor tile's click: the panel above node `anchor` on `segment`, or Task Manager when chosen. */
export const processorClick = (anchor: string, config: { click?: unknown }, segment: "cpu" | "memory") =>
  taskManager(config) ? () => launch("taskmgr.exe") : () => toggleProcessor(anchor, segment);

/** Its hover: the panel, when the click opens it and the panel opens on hover. */
export const processorHover = (anchor: string, config: { click?: unknown }, segment: "cpu" | "memory") =>
  taskManager(config) ? undefined : panelHover("processor", anchor, () => toggleProcessor(anchor, segment));

/** Its tip's last line: what the click opens. */
export const processorClickTip = (config: { click?: unknown }) => (taskManager(config) ? t("widgets.system.clickTaskManager") : t("widgets.system.clickPanel"));

/** Load colour: green, amber from 65 %, red from 85 % (as the "CPU e RAM" tile). */
export const loadTone = (v: number) => (v >= 85 ? ui.danger : v >= 65 ? amber() : ui.green);

/** SVG arc path of `fraction` of a circle, clockwise from 12 o'clock. */
function arcPath(cx: number, cy: number, r: number, fraction: number) {
  const a = fraction * Math.PI * 2;
  const x = cx + r * Math.sin(a);
  const y = cy - r * Math.cos(a);
  return `M ${cx} ${cy - r} A ${r} ${r} 0 ${fraction > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}`;
}

/** A progress ring with optional content centred inside. */
export function Ring(props: { value: number; color: string; size?: number; stroke?: number; children?: Child }) {
  const size = props.size ?? ringSize();
  const stroke = props.stroke ?? 3;
  const r = (size - stroke) / 2;
  const c = size / 2;
  const f = Math.max(0, Math.min(1, props.value));
  return (
    <View style={{ width: size, height: size, shrink: 0 }}>
      <Svg width={size} height={size} viewBox={[0, 0, size, size]}>
        <Circle cx={c} cy={c} r={r} fill="none" stroke={ui.track} stroke-width={stroke} />
        {f >= 0.999 ? (
          <Circle cx={c} cy={c} r={r} fill="none" stroke={props.color} stroke-width={stroke} />
        ) : f > 0.005 ? (
          <Path d={arcPath(c, c, r, f)} fill="none" stroke={props.color} stroke-width={stroke} stroke-linecap="round" />
        ) : null}
      </Svg>
      {props.children ? (
        <View style={{ position: "absolute", left: 0, top: 0, width: size, height: size, align: "center", justify: "center" }}>
          {props.children}
        </View>
      ) : null}
    </View>
  );
}

const markColor = () => (onWhite() ? "#8a6200" : "#ffd60a");

/** Lightning bolt, the Windows battery "charging" mark. */
export function Bolt(props: { size: number; color?: string }) {
  return (
    <Svg width={props.size} height={props.size} viewBox="0 0 24 24">
      <Path d="M13.5 2 4.5 13.5h6L9.5 22l10-12.5h-6.2L13.5 2Z" fill={props.color ?? markColor()} stroke="none" />
    </Svg>
  );
}

/** Mains plug, the Windows 11 battery mark when plugged in without charging (full, or held at a charge limit). */
export function Plug(props: { size: number; color?: string }) {
  return (
    <Svg width={props.size} height={props.size} viewBox="0 0 24 24">
      <Path d="M8 2h2v5H8V2Zm6 0h2v5h-2V2ZM5 8h14v3a6 6 0 0 1-5 5.9V22h-4v-5.1A6 6 0 0 1 5 11V8Z" fill={props.color ?? markColor()} stroke="none" />
    </Svg>
  );
}

/** The mark beside a battery: the bolt while charging, the plug on mains otherwise, none on battery. */
export function chargeMark(b: BatteryReading, size: number, color?: string) {
  if (b.charging) return <Bolt size={size} color={color} />;
  if (b.plugged) return <Plug size={size} color={color} />;
  return null;
}

/**
 * Label above, value below: the two text lines of a metric tile. `widest`: the longest the value
 * gets, whose room it keeps, so the tile and the dock after it hold still as the value changes.
 */
export function Metric(props: { label: string; value: string; color?: string; width?: number; widest?: string }) {
  const l = ui.tile.lines;
  const value = (text: string, hidden?: boolean) => (
    <Text size={l.primary} weight={700} color={props.color ?? ui.text} style={{ ...numeric, lineHeight: l.lineHeight, ...(hidden ? { opacity: 0 } : {}) }}>
      {text}
    </Text>
  );
  return (
    <View style={{ direction: "column", justify: "center", gap: l.gap, width: props.width, shrink: 0 }}>
      <Text size={l.secondary - 1} weight={600} color={ui.muted} style={{ lineHeight: l.lineHeight }}>
        {props.label}
      </Text>
      {props.widest ? (
        <View style={{ position: "relative" }}>
          {value(props.widest, true)}
          <View style={{ position: "absolute", left: 0, top: 0 }}>{value(props.value)}</View>
        </View>
      ) : (
        value(props.value)
      )}
    </View>
  );
}

// ---------- Battery ----------

export interface BatteryReading {
  percent: number;
  /** On AC power (GetSystemPowerStatus ACLineStatus), as the taskbar battery icon shows the plug. */
  plugged: boolean;
  /** Taking charge (BatteryFlag 8): not when full or held at a charge limit on mains. */
  charging: boolean;
  demo: boolean;
}

/** The live battery, or demo values in the gallery on a machine without one. */
export function battery(preview: boolean): BatteryReading {
  const b = system.battery;
  if (b.hasBattery) return { percent: b.percent, plugged: b.plugged, charging: b.charging, demo: false };
  return { percent: preview ? 72 : 0, plugged: preview, charging: preview, demo: true };
}

export const batteryTone = (b: BatteryReading) => (b.plugged ? ui.green : b.percent <= 10 ? ui.danger : b.percent <= 20 ? amber() : ui.green);

export const batteryLabel = (b: BatteryReading) =>
  b.charging
    ? t("widgets.hardware.shared.charging")
    : b.plugged
      ? b.percent >= 100
        ? t("widgets.hardware.shared.charged")
        : t("widgets.hardware.battery.pluggedIn")
      : t("widgets.hardware.shared.onBattery");

const pluggedState = (b: BatteryReading) =>
  b.charging ? t("widgets.hardware.shared.charging2") : b.percent >= 100 ? t("widgets.hardware.shared.charged2") : t("widgets.hardware.shared.notCharging2");

/** What a battery tile's click opens: the dock's quick settings panel (its power page) or Windows' own quick settings. */
export interface BatteryClick {
  click?: string;
}

export const batteryClickSetting: WidgetSetting<{ click: string }> = {
  kind: "choice",
  key: "click",
  label: t("widgets.hardware.shared.onClick"),
  options: [
    { value: "panel", label: t("widgets.hardware.shared.openPanel") },
    { value: "windows", label: t("widgets.hardware.shared.openWindowsQuickSettings") },
  ],
};

/** The battery tip, worded as the taskbar battery icon's; `id` is the tile's node, which the panel opens over. */
export const batteryTip = (id: string, preview: boolean, config: BatteryClick = {}) => ({
  id,
  lines: () => {
    const b = battery(preview);
    return [
      b.plugged ? t("widgets.hardware.shared.batteryPluggedIn", { percent: b.percent, p1: pluggedState(b) }) : t("widgets.hardware.shared.batteryRemaining", { percent: b.percent }),
      config.click === "windows" ? t("widgets.hardware.shared.clickQuickSettings") : t("widgets.hardware.shared.clickPanel"),
    ];
  },
});

/** Click on a battery tile (node `id`): the panel's power page, or Windows' quick settings as clicking the taskbar battery icon. */
export const openBatteryFlyout = (id: string, config: BatteryClick) => (config.click === "windows" ? openQuickSettings() : toggleQuick(id, "power"));

/** A battery tile's hover: the panel's power page, when its click opens it and the panel opens on hover. */
export const batteryHover = (id: string, config: BatteryClick) => (config.click === "windows" ? undefined : panelHover("quick", id, () => toggleQuick(id, "power")));

export function batteryMenu(): DockMenuItem[][] {
  return [
    [
      { label: t("widgets.hardware.shared.powerBattery"), icon: "settings", onSelect: () => launch("ms-settings:powersleep") },
      { label: t("widgets.hardware.shared.energySaver"), icon: "settings", onSelect: () => launch("ms-settings:batterysaver") },
    ],
  ];
}

export const noBattery = () => !system.battery.hasBattery;
