import { Column, Row, Text, View } from "@tarve/core";
import { HoverTip } from "../../../menu/hover-tip";
import { firstDayOfWeek } from "../../../native/clocks-zones";
import { formatNamedDate } from "../../../native/locale-format";
import { clockTip } from "../../../services/clock-tooltip";
import { weather, weatherLabel, weatherPoller } from "../../../services/weather";
import { lineBox, numeric, ui } from "../../../theme";
import { DayMark, Tile } from "../../ui";
import { defineWidget } from "../../types";
import { Caption, clickSetting, clockClick, clockMenu, clockState, hourFormatSetting, monthName, timeText, weekdayName, type HourFormat } from "./shared";

import { t, language } from "../../../i18n";
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The current temperature, or a demo one in the gallery before the first fetch. */
const temperature = (preview: boolean) => (weather.ready ? `${weather.temperature}°` : preview ? "24°" : "–");
const conditions = (preview: boolean) => (weather.ready ? weatherLabel(weather.code) : preview ? t("widgets.clocks.calendar.clearSky") : "");

/** The long date, split into the weekday and the rest when the format starts with it. */
function longDate(d: Date) {
  const text = formatNamedDate(d, "long", language);
  const comma = text.indexOf(", ");
  return comma > 0 ? { head: capital(text.slice(0, comma)), rest: text.slice(comma + 2) } : { head: weekdayName(d, true), rest: text };
}

/** The full date in large type. */
export const date = defineWidget({
  type: "clocks-date",
  name: t("widgets.clocks.calendar.date"),
  description: t("widgets.clocks.calendar.fullDateInLarge"),
  category: "clock",
  defaultConfig: { click: "panel" },
  settings: [clickSetting],
  setup(ctx) {
    return clockState(ctx, () => "day");
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const d = longDate(state.now);
    const l = ui.tile.lines;
    // The weekday's line closes up where both lines would not fit inside the tile's border (the 40–42 px bars).
    const head = lineBox(l.primary + 3, 1.1) + lineBox(l.secondary, 1.15) <= ui.tile.height - 2 ? 1.1 : 1;
    const click = clockClick(ctx, "calendar");
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile icon={<DayMark now={state.now} />} padding={{ left: 12, right: 12 }} onClick={click.onClick}>
          <Column style={{ gap: 0 }}>
            <Text size={ui.tile.lines.primary + 3} weight={700} color={ui.text} style={{ lineHeight: head }}>
              {d.head}
            </Text>
            <Text size={ui.tile.lines.secondary} weight={500} color={ui.muted} style={{ ...numeric, lineHeight: 1.15 }}>
              {d.rest}
            </Text>
          </Column>
        </Tile>
      </HoverTip>
    );
  },
});

/** A tear-off calendar page: month on a red band, the day number below. */
export const dayNumber = defineWidget({
  type: "clocks-day",
  name: t("widgets.clocks.calendar.dayOfMonth"),
  description: t("widgets.clocks.calendar.calendarSheetWithMonth"),
  category: "clock",
  defaultConfig: { showWeekday: true, click: "panel" },
  // The weekday fits only on a tile of 34 px or more (the 46 px bar up).
  settings: [{ kind: "toggle", key: "showWeekday", label: t("widgets.clocks.calendar.showWeekday"), when: () => ui.tile.height >= 34 }, clickSetting],
  setup(ctx) {
    return clockState(ctx, () => "day");
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const now = state.now;
    const h = ui.tile.height;
    const band = Math.round(h * 0.3);
    // The weekday needs a 36 px page (the 48 px bar): on a shorter one it would be cut off at the
    // bottom edge, so it moves to the tooltip.
    const weekday = ctx.config.showWeekday && h >= 34;
    const click = clockClick(ctx, "calendar");
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile icon={<DayMark now={now} />} width={Math.round(h * 0.95)} padding={0} gap={0} background="#f5f5f7" onClick={click.onClick} style={{ direction: "column", align: "stretch" }}>
          <Row style={{ height: band, background: ui.red, align: "center", justify: "center" }}>
            <Text size={Math.max(7, Math.min(13, Math.round(band * 0.62)))} weight={700} color="#fff" style={{ lineHeight: 1 }}>
              {monthName(now).toUpperCase()}
            </Text>
          </Row>
          <Column style={{ flex: 1, align: "center", justify: "center", gap: 0 }}>
            <Text size={Math.round(h * (weekday ? 0.4 : 0.48))} weight={700} color="#1c1c1f" style={{ ...numeric, lineHeight: 1 }}>
              {String(now.getDate())}
            </Text>
            {weekday ? (
              <Text size={Math.max(8, Math.round(h * 0.17))} weight={600} color="#6e6e73" style={{ lineHeight: 1 }}>
                {weekdayName(now)}
              </Text>
            ) : null}
          </Column>
        </Tile>
      </HoverTip>
    );
  },
});

/** Weekday, date, time and the weather in one tile. */
export const today = defineWidget({
  type: "clocks-today",
  name: t("widgets.clocks.calendar.today"),
  description: t("widgets.clocks.calendar.weekdayDateTimeAnd"),
  category: "clock",
  defaultConfig: { hourFormat: "system", showWeather: true, click: "panel" },
  settings: [hourFormatSetting, { kind: "toggle", key: "showWeather", label: t("widgets.clocks.calendar.showWeather") }, clickSetting],
  setup(ctx) {
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(weatherPoller.acquire());
    return clockState(ctx, () => "minute");
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const now = state.now;
    const click = clockClick(ctx, "calendar", () => [
      ...clockTip(),
      weather.ready ? `${weather.city ? `${weather.city}: ` : ""}${weather.temperature}° · ${weatherLabel(weather.code)}` : "",
    ]);
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile icon={<DayMark now={now} />} padding={{ left: 12, right: 12 }} gap={12} onClick={click.onClick}>
          <Column style={{ gap: 0 }}>
            <Text size={ui.tile.lines.primary} weight={700} color={ui.text} style={{ lineHeight: 1.15 }}>
              {weekdayName(now, true)}
            </Text>
            <Caption>{formatNamedDate(now, "monthDay", language)}</Caption>
          </Column>
          <Text size={Math.round(ui.tile.height * 0.4)} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1 }}>
            {timeText(now, ctx.config.hourFormat as HourFormat)}
          </Text>
          {ctx.config.showWeather && (weather.ready || preview) ? (
            <Column style={{ gap: 0, align: "end" }}>
              <Text size={ui.tile.lines.primary + 2} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1.1 }}>
                {temperature(preview)}
              </Text>
              <Caption>{conditions(preview)}</Caption>
            </Column>
          ) : null}
        </Tile>
      </HoverTip>
    );
  },
});

/** The week as a strip of days from Windows' first weekday, today marked with the temperature. */
export const week = defineWidget({
  type: "clocks-week",
  name: t("widgets.clocks.calendar.sevenDays"),
  description: t("widgets.clocks.calendar.weekAsStripWith"),
  category: "clock",
  defaultConfig: { showWeather: true, click: "panel" },
  settings: [{ kind: "toggle", key: "showWeather", label: t("widgets.clocks.calendar.showTodaysTemperature") }, clickSetting],
  setup(ctx) {
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(weatherPoller.acquire());
    return clockState(ctx, () => "day");
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const now = state.now;
    const first = firstDayOfWeek();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() - first + 7) % 7));
    const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
    // Wide enough for "QUA"/"SÁB" on the highlighted day at every bar height.
    const cell = Math.max(22, Math.round(ui.tile.height * 0.62));
    const click = clockClick(ctx, "calendar");
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile padding={{ left: 6, right: 8 }} gap={2} onClick={click.onClick}>
          {days.map((d) => {
            const isToday = d.getDate() === now.getDate() && d.getMonth() === now.getMonth();
            return (
              <View style={{ width: cell, height: ui.tile.height - (ui.tile.height < 34 ? 4 : 8), radius: ui.tile.height < 34 ? 6 : 8, background: isToday ? ui.blue : "transparent", align: "center", justify: "center", gap: 1 }}>
                <Text size={8} weight={700} color={isToday ? "#fff" : ui.muted} style={{ lineHeight: 1 }}>
                  {weekdayName(d).slice(0, 3).toUpperCase()}
                </Text>
                <Text size={ui.tile.lines.primary} weight={700} color={isToday ? "#fff" : ui.text} style={{ ...numeric, lineHeight: 1.05 }}>
                  {String(d.getDate())}
                </Text>
              </View>
            );
          })}
          {ctx.config.showWeather && (weather.ready || preview) ? (
            <Column style={{ gap: 0, align: "center", padding: { left: 4 } }}>
              <Text size={ui.tile.lines.primary + 2} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1.1 }}>
                {temperature(preview)}
              </Text>
              <Caption>{t("widgets.clocks.calendar.today2")}</Caption>
            </Column>
          ) : null}
        </Tile>
      </HoverTip>
    );
  },
});
