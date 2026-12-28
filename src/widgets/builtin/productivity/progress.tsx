import { Circle, Column, Row, Svg, Text, store } from "@tarve/core";
import { lineBox, numeric, ui } from "../../../theme";
import { Meter, Tile } from "../../ui";
import { HoverTip } from "../../../menu/hover-tip";
import { Ring, Stack } from "./shared";
import { defineWidget } from "../../types";
import { launch } from "../../../services/windows";
import { every, onClock, type ClockUnit } from "../../../services/clock";

import { t, formatDecimal, language } from "../../../i18n";
import { formatDuration, formatNamedDate, formatTime } from "../../../native/locale-format";
const DAY_MS = 86_400_000;
const METER = 5;

/**
 * A store with `now`, moved by the shared clock only on the `unit` boundary the face shows (the
 * minute, the hour, the day): the year's ~365 dots are redrawn once a day, not on a 30 s check.
 */
function ticking(unit: ClockUnit) {
  return (ctx: { onDispose(fn: () => void): void }) => {
    const state = store({ now: Date.now() });
    ctx.onDispose(onClock(every(unit), (now) => (state.now = now)).cancel);
    return state;
  };
}

const percent = (v: number) => `${Math.floor(Math.max(0, Math.min(1, v)) * 100)}%`;

const exact = (v: number) => `${formatDecimal((Math.max(0, Math.min(1, v)) * 100), 1)}%`;

const styleSetting = {
  kind: "choice" as const,
  key: "style" as const,
  label: t("widgets.productivity.progress.style"),
  options: [
    { value: "bar", label: t("widgets.productivity.progress.bar") },
    { value: "ring", label: t("widgets.productivity.progress.ring") },
  ],
};

/** The colour of a period's progress: the same choice for the day, the month and the year. */
const colorSetting = {
  kind: "choice" as const,
  key: "color" as const,
  label: t("widgets.productivity.progress.color"),
  options: [
    { value: "accent", label: t("widgets.productivity.progress.blue") },
    { value: "green", label: t("widgets.productivity.progress.green") },
    { value: "orange", label: t("widgets.productivity.progress.orange") },
  ],
};
const progressColor = (color: unknown) => (color === "green" ? ui.green : color === "orange" ? ui.amber : ui.blue);

/**
 * Title and share over a meter, the detail line under it when the three fit inside the tile's
 * border (from the 46 px bar; on a shorter one it moves to the tooltip). "ring" draws the share as
 * a ring beside two lines. A click opens the calendar flyout, as the taskbar clock does.
 */
function Bar(props: { id: string; preview: boolean; title: string; detail: string; tip: string[]; value: number; color: string; width: number; style?: string }) {
  // Inside the tile's 10 px padding and 1 px border.
  const inner = props.width - 22;
  const room = ui.tile.height - 2;
  const rows = lineBox(11, 1.15) + METER + lineBox(9, 1.15);
  const tall = rows + 2 <= room;
  const gap = tall ? Math.min(4, Math.floor((room - rows) / 2)) : 3;
  const tip = () => [`${props.title}: ${exact(props.value)}`, ...props.tip, t("widgets.productivity.progress.clickToOpenCalendar")];
  const open = props.preview ? undefined : () => launch("ms-actioncenter:");
  if (props.style === "ring") {
    return (
      <HoverTip id={props.id} tip={tip} disabled={props.preview}>
        <Tile icon={<Ring value={props.value} color={props.color} size={ui.app.icon - 4} />} value={percent(props.value)} padding={{ left: 8, right: 12 }} onClick={open}>
          <Ring value={props.value} color={props.color} label={String(Math.floor(Math.max(0, Math.min(1, props.value)) * 100))} />
          <Stack label={props.title} value={props.detail} valueSize={ui.tile.height < 32 ? 11 : 12} valueWeight={600} />
        </Tile>
      </HoverTip>
    );
  }
  return (
    <HoverTip id={props.id} tip={tip} disabled={props.preview}>
      <Tile icon={<Ring value={props.value} color={props.color} size={ui.app.icon - 4} />} value={percent(props.value)} width={props.width} padding={{ left: 10, right: 10 }} onClick={open}>
        <Column style={{ flex: 1, gap, justify: "center" }}>
          <Row style={{ align: "center", gap: 6 }}>
            <Text size={11} weight={600} color={ui.text} style={{ flex: 1, lineHeight: 1.15 }}>
              {props.title}
            </Text>
            <Text size={11} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1.15 }}>
              {percent(props.value)}
            </Text>
          </Row>
          <Meter value={props.value} width={inner} color={props.color} height={METER} />
          {tall ? (
            <Text size={9} color={ui.muted} style={{ ...numeric, lineHeight: 1.15 }}>
              {props.detail}
            </Text>
          ) : null}
        </Column>
      </Tile>
    </HoverTip>
  );
}

const WINDOWS: Record<string, [number, number]> = { full: [0, 24], work: [9, 18], "work8": [8, 17], "work10": [10, 19] };
/** A whole hour in the regional format: "09:00" / "9:00 AM". */
const hourAt = (hour: number) => formatTime(new Date(2000, 0, 1, hour % 24));
const rangeText = (range: string) => `${hourAt(WINDOWS[range]![0])}–${hourAt(WINDOWS[range]![1])}`;

export const dayProgress = defineWidget({
  type: "productivity-day",
  name: t("widgets.productivity.progress.dayProgress"),
  description: t("widgets.productivity.progress.howMuchOfDay"),
  category: "productivity",
  defaultConfig: { range: "full", style: "bar", color: "accent" },
  settings: [
    styleSetting,
    colorSetting,
    {
      kind: "choice",
      key: "range",
      label: t("widgets.productivity.progress.period"),
      options: [
        { value: "full", label: t("widgets.productivity.progress.wholeDay") },
        { value: "work8", label: rangeText("work8") },
        { value: "work", label: rangeText("work") },
        { value: "work10", label: rangeText("work10") },
      ],
    },
  ],
  setup: ticking("minute"),
  View({ state, ctx, preview }) {
    const [from, to] = WINDOWS[String(ctx.config.range)] ?? WINDOWS.full!;
    const d = new Date(state.now);
    const hours = d.getHours() + d.getMinutes() / 60;
    const value = (hours - from) / (to - from);
    const leftMin = Math.max(0, Math.round((to - hours) * 60));
    const detail = value >= 1 ? (from === 0 ? t("widgets.productivity.progress.dayOver") : t("widgets.productivity.progress.workdayOver")) : value < 0 ? t("widgets.productivity.progress.startsAtH", { from: hourAt(from) }) : t("widgets.productivity.progress.hLeft", { p0: formatDuration(leftMin) });
    const tip = [t("widgets.productivity.progress.period2", { p0: from === 0 ? t("widgets.productivity.progress.wholeDay0000") : `${hourAt(from)}–${hourAt(to)}` }), value >= 1 || value < 0 ? detail : t("widgets.productivity.progress.hMinLeftUntil", { p0: formatDuration(leftMin), p1: hourAt(to) })];
    return <Bar id={`tip:${ctx.instanceId}`} preview={preview} style={String(ctx.config.style)} title={from === 0 ? t("widgets.productivity.progress.today") : t("widgets.productivity.progress.workday")} detail={detail} tip={tip} value={value} color={progressColor(ctx.config.color)} width={132} />;
  },
});

export const monthProgress = defineWidget({
  type: "productivity-month",
  name: t("widgets.productivity.progress.monthProgress"),
  description: t("widgets.productivity.progress.howMuchOfMonth"),
  category: "productivity",
  defaultConfig: { style: "bar", color: "green" },
  settings: [styleSetting, colorSetting],
  // The month's bar moves under 1 px an hour (112 px for ~720 h).
  setup: ticking("hour"),
  View({ state, ctx, preview }) {
    const d = new Date(state.now);
    const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    const days = Math.round((end - start) / DAY_MS);
    const value = (state.now - start) / (end - start);
    const left = days - d.getDate();
    const month = formatNamedDate(d, "shortMonthYear", language);
    return (
      <Bar
        id={`tip:${ctx.instanceId}`}
        preview={preview}
        style={String(ctx.config.style)}
        tip={[t("widgets.productivity.progress.dayOf", { p0: d.getDate(), days }), left === 0 ? t("widgets.productivity.progress.lastDayOfMonth") : t("widgets.productivity.progress.dayLeft", { count: left })]}
        title={month.charAt(0).toUpperCase() + month.slice(1)}
        detail={t("widgets.productivity.progress.dayOf2", { p0: d.getDate(), days, p2: left === 0 ? t("widgets.productivity.progress.lastDay") : t("widgets.productivity.progress.left", { left }) })}
        value={value}
        color={progressColor(ctx.config.color)}
        width={132}
      />
    );
  },
});

/** The year as GitHub-style columns of weeks (rows Sunday–Saturday), one dot per day. */
export const yearProgress = defineWidget({
  type: "productivity-year",
  name: t("widgets.productivity.progress.yearProgress"),
  description: t("widgets.productivity.progress.yearAsGridOf"),
  category: "productivity",
  defaultConfig: { color: "accent" },
  settings: [colorSetting],
  setup: ticking("day"),
  View({ state, ctx, preview }) {
    const d = new Date(state.now);
    const y = d.getFullYear();
    const jan1 = new Date(y, 0, 1);
    const days = Math.round((new Date(y + 1, 0, 1).getTime() - jan1.getTime()) / DAY_MS);
    const today = Math.floor((new Date(y, d.getMonth(), d.getDate()).getTime() - jan1.getTime()) / DAY_MS + 0.5);
    const offset = jan1.getDay();
    const cols = Math.ceil((days + offset) / 7);
    const cell = Math.max(3, Math.min(5, Math.floor((ui.tile.height - 10) / 7)));
    const r = cell * 0.36;
    const w = cols * cell;
    const h = 7 * cell;
    const color = progressColor(ctx.config.color);
    const dots = [];
    for (let i = 0; i < days; i++) {
      const k = i + offset;
      const fill = i < today ? color : i === today ? ui.text : ui.track;
      dots.push(<Circle cx={Math.floor(k / 7) * cell + cell / 2} cy={(k % 7) * cell + cell / 2} r={r} fill={fill} stroke="none" />);
    }
    const left = days - today - 1;
    // Three lines from a 44 px tile; from 34 px the year and the share share a line over the days
    // left; below that (the 40 px bar) only the first line fits and the rest is in the tooltip.
    const stacked = ui.tile.height >= 44;
    const showLeft = ui.tile.height >= 34;
    const tip = () => [t("widgets.productivity.progress.ofYear", { y, p1: exact(today / days) }), t("widgets.productivity.progress.dayOf", { p0: today + 1, days }), left === 0 ? t("widgets.productivity.progress.lastDayOfYear") : t("widgets.productivity.progress.dayLeft", { count: left })];
    return (
      <HoverTip id={`tip:${ctx.instanceId}`} tip={tip} disabled={preview}>
        <Tile padding={{ left: 10, right: 10 }} gap={8} onClick={preview ? undefined : () => launch("ms-actioncenter:")}>
          <Svg width={w} height={h} viewBox={[0, 0, w, h]}>
            {dots}
          </Svg>
          <Column style={{ gap: 0, align: "end", justify: "center" }}>
            <Row style={{ gap: stacked ? 0 : 4, align: "baseline", direction: stacked ? "column" : "row", alignSelf: "end" }}>
              <Text size={11} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1.2, alignSelf: "end" }}>
                {String(y)}
              </Text>
              <Text size={11} weight={700} color={color} style={{ ...numeric, lineHeight: 1.2, alignSelf: "end" }}>
                {percent(today / days)}
              </Text>
            </Row>
            {showLeft ? (
              <Text size={9} color={ui.muted} style={{ ...numeric, lineHeight: 1.2 }}>
                {t("widgets.productivity.progress.dLeft", { left, count: left })}
              </Text>
            ) : null}
          </Column>
        </Tile>
      </HoverTip>
    );
  },
});
