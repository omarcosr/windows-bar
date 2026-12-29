import { Column, Row, Text, View } from "@tarve/core";
import { HoverTip } from "../../../menu/hover-tip";
import { formatDate, formatDayMonth, formatNamedDate, formatWeekdayDate } from "../../../native/locale-format";
import { lineBox, numeric, ui, risen, onWhite, LIGHT_TEXT } from "../../../theme";
import { Tile, columnTime, compactView } from "../../ui";
import { dockVertical } from "../../../services/taskbar-prefs";
import { defineWidget } from "../../types";
import { Colon, SegmentDigit, clickSetting, clockClick, clockMenu, clockParts, clockState, hourFormatSetting, timeText, weekdayName, type HourFormat } from "./shared";

import { t, language } from "../../../i18n";
/** The clock's date line in the chosen style: names in the UI language, numbers in Windows' regional format. */
function dateText(now: Date, style: string) {
  switch (style) {
    case "short":
      return formatDate(now, "short");
    case "long":
      return formatNamedDate(now, "long", language);
    case "dayMonth":
      return formatNamedDate(now, "weekdayMonthDay", language);
    default:
      return formatWeekdayDate(now, formatDate(now, "short"), language);
  }
}

/** Large time with seconds over the short date. */
export const clock = defineWidget({
  type: "clocks-clock",
  name: t("widgets.clocks.digital.clock"),
  description: t("widgets.clocks.digital.largeTimeWithSeconds"),
  category: "clock",
  defaultConfig: { hourFormat: "system", showSeconds: true, showDate: true, dateStyle: "weekday", click: "panel" },
  settings: [
    hourFormatSetting,
    // A side-edge column's compact tile shows neither seconds nor the date's style.
    { kind: "toggle", key: "showSeconds", label: t("widgets.clocks.digital.showSeconds"), when: () => !dockVertical() },
    { kind: "toggle", key: "showDate", label: t("widgets.clocks.digital.showDate") },
    {
      kind: "choice",
      key: "dateStyle",
      label: t("widgets.clocks.digital.dateFormat"),
      description: t("widgets.clocks.digital.datesInWindowsRegional"),
      when: (c) => c.showDate && !dockVertical(),
      options: [
        { value: "weekday", label: t("widgets.clocks.digital.weekdayAndShortDate") },
        { value: "short", label: t("widgets.clocks.digital.windowsShortDate11") },
        { value: "dayMonth", label: t("widgets.clocks.digital.weekdayDayAndMonth") },
        { value: "long", label: t("widgets.clocks.digital.windowsLongDate") },
      ],
    },
    clickSetting,
  ],
  setup(ctx) {
    return clockState(ctx, () => (ctx.config.showSeconds ? "second" : "minute"));
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const now = state.now;
    // Compact (side-edge column): the time over day and month, as Windows' vertical taskbar clock. A 12-hour time
    // too wide for the column takes two lines there, and the date gives way (the peek shows it).
    const compact = compactView(preview);
    // Over the date it is a line like its neighbours', so their baselines meet; alone it is larger.
    const lines = ui.tile.lines;
    const big = compact || ctx.config.showDate ? lines.primary : Math.round(ui.tile.height * 0.5);
    const format = ctx.config.hourFormat as HourFormat;
    const seconds = ctx.config.showSeconds && !compact;
    const time = timeText(now, format, { seconds });
    const shown = compact ? columnTime(time, timeText(now, format, { seconds, marker: false }), big, 600) : { lines: [time], size: big };
    const dated = ctx.config.showDate && shown.lines.length === 1;
    const line = (text: string | undefined) =>
      text ? (
        <Text size={shown.size} weight={600} color={ui.text} style={{ ...numeric, lineHeight: lines.lineHeight }}>
          {text}
        </Text>
      ) : null;
    const click = clockClick(ctx);
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile padding={{ left: 12, right: 12 }} onClick={click.onClick}>
          <Column style={{ align: "center", gap: lines.gap, ...(dated ? risen() : {}) }}>
            {line(shown.lines[0])}
            {line(shown.lines[1])}
            {dated ? (
              <Text size={lines.secondary} color={ui.muted} style={{ ...numeric, lineHeight: lines.lineHeight }}>
                {compact ? formatDayMonth(now) : dateText(now, String(ctx.config.dateStyle))}
              </Text>
            ) : null}
          </Column>
        </Tile>
      </HoverTip>
    );
  },
});

/** One split-flap card: dark halves split by a hairline, the digit across both. */
function Flap(props: { text: string; h: number }) {
  const w = Math.round(props.h * 0.68);
  return (
    <View style={{ width: w, height: props.h, radius: 4, background: "#2a2a2e", align: "center", justify: "center", overflow: "hidden" }}>
      <View style={{ position: "absolute", left: 0, right: 0, top: 0, height: props.h / 2, background: "#323237" }} />
      <Text size={Math.round(props.h * 0.78)} weight={700} color={LIGHT_TEXT} style={{ ...numeric, lineHeight: 1 }}>
        {props.text}
      </Text>
      <View style={{ position: "absolute", left: 0, right: 0, top: props.h / 2 - 0.5, height: 1, background: "#0c0c0e" }} />
    </View>
  );
}

/** Split-flap digits, as on an airport board. */
export const flip = defineWidget({
  type: "clocks-flip",
  name: t("widgets.clocks.digital.flipClock"),
  description: t("widgets.clocks.digital.flippingCardDigitsLike"),
  category: "clock",
  defaultConfig: { hourFormat: "system", showSeconds: false, click: "panel" },
  settings: [hourFormatSetting, { kind: "toggle", key: "showSeconds", label: t("widgets.clocks.digital.showSeconds") }, clickSetting],
  setup(ctx) {
    return clockState(ctx, () => (ctx.config.showSeconds ? "second" : "minute"));
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const p = clockParts(state.now, ctx.config.hourFormat as HourFormat);
    const h = Math.round(ui.tile.height - 12);
    const pair = (s: string, size = h) => (
      <Row style={{ gap: 2 }}>
        {s.padStart(2, " ").split("").map((c) => (
          <Flap text={c} h={size} />
        ))}
      </Row>
    );
    // Minimal (side-edge column): the hours over the minutes.
    const stacked = (
      <Column style={{ gap: 2, align: "center" }}>
        {pair(p.hh, 16)}
        {pair(p.mm, 16)}
      </Column>
    );
    const click = clockClick(ctx);
    const mark = p.suffix ? (
      <Text size={9} weight={700} color={ui.muted}>
        {p.suffix}
      </Text>
    ) : null;
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile icon={stacked} padding={{ left: 6, right: 6 }} gap={4} onClick={click.onClick}>
          {p.suffixBefore ? mark : null}
          {pair(p.hh)}
          <Colon h={h} color={ui.muted} />
          {pair(p.mm)}
          {ctx.config.showSeconds ? <Colon h={h} color={ui.muted} /> : null}
          {ctx.config.showSeconds ? pair(p.ss) : null}
          {p.suffixBefore ? null : mark}
        </Tile>
      </HoverTip>
    );
  },
});

const segmentColors = () => ({ green: ui.green, red: ui.danger, blue: ui.blue, orange: ui.amber });

/** Seven-segment digits with the weekday and the date beside them. */
export const segment = defineWidget({
  type: "clocks-segment",
  name: t("widgets.clocks.digital.segmentClock"),
  description: t("widgets.clocks.digital.sevenSegmentDigitsWith"),
  category: "clock",
  defaultConfig: { hourFormat: "system", color: "green", showSeconds: false, click: "panel" },
  settings: [
    hourFormatSetting,
    { kind: "toggle", key: "showSeconds", label: t("widgets.clocks.digital.blinkColonEverySecond") },
    {
      kind: "choice",
      key: "color",
      label: t("widgets.clocks.digital.color"),
      options: [
        { value: "green", label: t("widgets.clocks.digital.green") },
        { value: "red", label: t("widgets.clocks.digital.red") },
        { value: "blue", label: t("widgets.clocks.digital.blue") },
        { value: "orange", label: t("widgets.clocks.digital.orange") },
      ],
    },
    clickSetting,
  ],
  setup(ctx) {
    return clockState(ctx, () => (ctx.config.showSeconds ? "second" : "minute"));
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const now = state.now;
    const p = clockParts(now, ctx.config.hourFormat as HourFormat);
    const color = segmentColors()[ctx.config.color as "green"] ?? ui.green;
    const h = Math.round(ui.tile.height * 0.56);
    const digits = (s: string, size = h) => s.padStart(2, " ").split("").map((c) => <SegmentDigit digit={c} h={size} color={color} />);
    // AM/PM on a third line where three fit inside the tile's border, else after the weekday.
    const third = !!p.suffix && 3 * lineBox(9, 1.15) <= ui.tile.height - 2;
    const day = weekdayName(now).toUpperCase();
    // Minimal (side-edge column): the hours over the minutes.
    const stacked = (
      <Column style={{ gap: 3, align: "center" }}>
        <Row style={{ gap: 2 }}>{digits(p.hh, 15)}</Row>
        <Row style={{ gap: 2 }}>{digits(p.mm, 15)}</Row>
      </Column>
    );
    const click = clockClick(ctx);
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile icon={stacked} padding={{ left: 10, right: 10 }} gap={8} background={onWhite() ? undefined : "#0a0a0c"} onClick={click.onClick}>
          <Row style={{ gap: 3, align: "center" }}>
            {digits(p.hh)}
            <Colon h={h} color={color} on={!ctx.config.showSeconds || now.getSeconds() % 2 === 0} />
            {digits(p.mm)}
          </Row>
          <Column style={{ gap: 0 }}>
            <Text size={9} weight={700} color={color} style={{ lineHeight: 1.15 }}>
              {p.suffix && !third ? `${day} ${p.suffix}` : day}
            </Text>
            <Text size={9} weight={600} color={ui.muted} style={{ ...numeric, lineHeight: 1.15 }}>
              {formatNamedDate(now, "shortMonthDay", language).toUpperCase()}
            </Text>
            {third ? (
              <Text size={9} weight={600} color={ui.muted} style={{ lineHeight: 1.15 }}>
                {p.suffix}
              </Text>
            ) : null}
          </Column>
        </Tile>
      </HoverTip>
    );
  },
});
