import { Column, Row, Text, View, store } from "@tarve/core";
import { weather, weatherLabel, weatherPoller } from "../../services/weather";
import { Tile, columnTime, compactView } from "../ui";
import { homeClick, homeClickSetting, homeClickTip, homeHover } from "../../panels/home";
import { clockTip } from "../../services/clock-tooltip";
import { launch } from "../../services/windows";
import { numeric, ui } from "../../theme";
import { defineWidget } from "../types";
import { formatTime, formatWeekday, formatWeekdayDay } from "../../native/locale-format";
import { every, onClock } from "../../services/clock";

import { t, language } from "../../i18n";
/** "seg." → "Seg": Windows' abbreviated weekday in the UI language, capitalised for the label. */
const weekday = (d: Date) => formatWeekday(d, language);

export default defineWidget({
  type: "clock-weather",
  name: t("widgets.clockWeather.clockAndWeather"),
  description: t("widgets.clockWeather.timeDayAndTemperature"),
  category: "clock",
  // The time follows Windows' regional format, the weekday the UI language.
  defaultConfig: { showWeather: true, click: "panel" },
  settings: [
    { kind: "toggle", key: "showWeather", label: t("widgets.clockWeather.showTemperature"), description: t("widgets.clockWeather.circleWithCurrentTemperature") },
    homeClickSetting,
  ],
  setup(ctx) {
    const state = store({ now: new Date() });
    // Moves on the minute boundary (the shared clock), so the time never lags a full minute.
    ctx.onDispose(onClock(every("minute"), (now) => (state.now = new Date(now))).cancel);
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(weatherPoller.acquire());
    return state;
  },
  menu() {
    return [
      [
        { label: t("widgets.clockWeather.openWindowsClock"), icon: "bell", onSelect: () => launch("ms-clock:") },
        { label: t("widgets.clockWeather.adjustDateAndTime"), icon: "settings", onSelect: () => launch("ms-settings:dateandtime") },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const now = state.now;
    const compact = ui.tile.height < 44;
    const head = compact ? 15 : 25;
    // Below the red band: the circle only where it fits whole (from the 48 px bar), else plain text.
    const room = ui.tile.height - head;
    const badge = compact ? 16 : 22;
    const circle = room >= badge + 3;
    const tip = () => [
      ...clockTip(),
      weather.ready ? `${weather.city ? `${weather.city}: ` : ""}${weather.temperature}° · ${weatherLabel(weather.code)}` : "",
      homeClickTip(ctx.config),
    ];
    // The gallery's sample until the dock's own fetch has a reading.
    const temperature = weather.ready ? `${weather.temperature}°` : preview ? "24°" : "–";
    const time = formatTime(now);
    const size = compact ? 12 : 16;
    // In a side-edge column the time is the tile: a 12-hour time too wide for it on two lines (columnTime).
    const shown = compactView(preview) ? columnTime(time, formatTime(now, { marker: false }), size, 700) : { lines: [time], size };
    const line = (text: string | undefined) =>
      text ? (
        <Text size={shown.size} weight={700} color="#fff" style={numeric}>
          {text}
        </Text>
      ) : null;
    return (
      // A clock: a click opens the Home panel (or the notification center), as the taskbar clock opens its flyout.
      <Tile
        background="#000"
        padding={0}
        gap={0}
        onClick={homeClick(ctx.config, `tip:${ctx.instanceId}`)}
        panelHover={homeHover(ctx.config, `tip:${ctx.instanceId}`)}
        preview={preview}
        tip={{ id: `tip:${ctx.instanceId}`, lines: tip }}
        // At least 66 px, wider for a 12-hour time ("10:09 PM" at 16 px is 71 px).
        style={{ direction: "column", align: "stretch", minWidth: 66 }}
      >
        <Row style={{ height: head, background: ui.red, align: "center", justify: "center", padding: { left: 6, right: 6 } }}>
          {/* One element: the side-edge column's minimal tile keeps the band's first. */}
          <Column style={{ align: "center", gap: 0 }}>
            {line(shown.lines[0])}
            {line(shown.lines[1])}
          </Column>
        </Row>
        <Row style={{ flex: 1, align: "center", justify: "between", gap: 4, padding: { left: 6, right: 5 } }}>
          {compact ? (
            // The Windows-height bar (48 px) has room for one line: "Ter 17".
            <Text size={10} weight={700} color="#fff" style={{ ...numeric, lineHeight: 1, shrink: 0 }}>
              {formatWeekdayDay(now, language)}
            </Text>
          ) : (
            <Column style={{ gap: 0 }}>
              <Text size={9} weight={600} color={ui.muted}>
                {weekday(now)}
              </Text>
              <Text size={12} weight={700} color="#fff" style={{ ...numeric, lineHeight: 1 }}>
                {String(now.getDate())}
              </Text>
            </Column>
          )}
          {!ctx.config.showWeather ? null : circle ? (
            <View style={{ width: badge, height: badge, radius: badge / 2, background: "#d8d8dc", align: "center", justify: "center" }}>
              <Text size={compact ? 8 : 9} weight={700} color="#111" style={{ ...numeric, lineHeight: 1 }}>
                {temperature}
              </Text>
            </View>
          ) : (
            <Text size={10} weight={700} color="#d8d8dc" style={{ ...numeric, lineHeight: 1 }}>
              {temperature}
            </Text>
          )}
        </Row>
      </Tile>
    );
  },
});
