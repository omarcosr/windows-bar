import { Column, Row, Text } from "@tarve/core";
import { HoverTip } from "../../../menu/hover-tip";
import { utcLabel, zoneTime, type ZoneTime } from "../../../native/clocks-zones";
import { numeric, ui } from "../../../theme";
import { Tile, columnTime, compactView } from "../../ui";
import { defineWidget } from "../../types";
import { AnalogFace, Caption, clickSetting, clockClick, clockMenu, clockState, demoNow, hourFormatSetting, timeText, zoneChoices, type HourFormat } from "./shared";

import { t } from "../../../i18n";
/** A zone's time, or (gallery only) a demo one so the preview is never empty. */
function zoneOrDemo(value: string, now: Date, preview: boolean, demo: { label: string; offset: number }): ZoneTime | null {
  const z = zoneTime(value, now);
  if (z || !preview) return z;
  return { ...demo, wall: new Date(now.getTime() + demo.offset * 60_000) };
}

/** "amanhã"/"ontem" when the zone's date differs from the local one. */
function dayShift(z: ZoneTime, now: Date) {
  const there = Date.UTC(z.wall.getUTCFullYear(), z.wall.getUTCMonth(), z.wall.getUTCDate());
  const here = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return there > here ? t("widgets.clocks.world.tomorrow") : there < here ? t("widgets.clocks.world.yesterday") : "";
}

/** Hands and hour ticks on a dark face. */
export const analog = defineWidget({
  type: "clocks-analog",
  name: t("widgets.clocks.world.minimalAnalog"),
  description: t("widgets.clocks.world.handsAndHourMarks"),
  category: "clock",
  defaultConfig: { showSeconds: true, ticks: "all", click: "panel" },
  settings: [
    { kind: "toggle", key: "showSeconds", label: t("widgets.clocks.world.secondHand") },
    {
      kind: "choice",
      key: "ticks",
      label: t("widgets.clocks.world.marks"),
      options: [
        { value: "all", label: t("widgets.clocks.world.everyHour") },
        { value: "quarters", label: t("widgets.clocks.world.only1236") },
      ],
    },
    clickSetting,
  ],
  setup(ctx) {
    return clockState(ctx, () => (ctx.config.showSeconds ? "second" : "minute"));
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const size = Math.round(ui.tile.height - 6);
    const click = clockClick(ctx);
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile padding={{ left: 3, right: 3 }} onClick={click.onClick}>
          <AnalogFace size={size} now={preview ? demoNow() : state.now} seconds={ctx.config.showSeconds} ticks={ctx.config.ticks === "quarters" ? "quarters" : "all"} />
        </Tile>
      </HoverTip>
    );
  },
});

const demos = [
  { label: t("widgets.clocks.world.newYork"), offset: -240 },
  { label: t("widgets.clocks.world.london"), offset: 60 },
  { label: t("widgets.clocks.world.tokyo"), offset: 540 },
];

/** Three small analog faces for three zones. */
export const worldClocks = defineWidget({
  type: "clocks-world",
  name: t("widgets.clocks.world.worldClocks"),
  description: t("widgets.clocks.world.threeAnalogDialsFor"),
  category: "clock",
  defaultConfig: { zone1: "America/New_York", zone2: "Europe/London", zone3: "Asia/Tokyo", click: "panel" },
  settings: [
    { kind: "choice", key: "zone1", label: t("widgets.clocks.world.timeZoneN", { n: 1 }), options: zoneChoices },
    { kind: "choice", key: "zone2", label: t("widgets.clocks.world.timeZoneN", { n: 2 }), options: zoneChoices },
    { kind: "choice", key: "zone3", label: t("widgets.clocks.world.timeZoneN", { n: 3 }), options: zoneChoices },
    clickSetting,
  ],
  setup(ctx) {
    return clockState(ctx, () => "minute");
  },
  menu: clockMenu,
  View({ state, ctx, preview }) {
    const now = state.now;
    // City names under the faces need a 36 px tile; on the 40 px bar the faces fill the tile and the
    // names are in the tooltip (11 px faces under names were unreadable).
    const labels = ui.tile.height >= 34;
    const size = Math.round(labels ? ui.tile.height - 17 : ui.tile.height - 6);
    const zones = [ctx.config.zone1, ctx.config.zone2, ctx.config.zone3].map((v, i) => zoneOrDemo(v, now, preview, demos[i]!));
    const click = clockClick(ctx, "home", () =>
      zones
        .filter((z): z is ZoneTime => !!z)
        .map((z) => {
          const shift = dayShift(z, now);
          return `${z.label}: ${timeText(z.wall, "system", { utc: true })} (${utcLabel(z.offset)})${shift ? ` · ${shift}` : ""}`;
        }),
    );
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile padding={{ left: 8, right: 8 }} gap={8} onClick={click.onClick}>
          {zones.map((z) =>
            z ? (
              <Column style={{ align: "center", gap: 1, minWidth: labels ? Math.max(size, 34) : size }}>
                <AnalogFace size={size} now={z.wall} utc ticks="quarters" />
                {labels ? (
                  <Text size={8} weight={600} color={ui.muted} style={{ lineHeight: 1 }}>
                    {z.label.length > 9 ? z.label.slice(0, 8) + "…" : z.label}
                  </Text>
                ) : null}
              </Column>
            ) : (
              <Column style={{ align: "center", width: Math.max(size, 34) }}>
                <Caption>—</Caption>
              </Column>
            ),
          )}
        </Tile>
      </HoverTip>
    );
  },
});

/** One extra city in big digits with its UTC offset. */
export const worldTime = defineWidget({
  type: "clocks-world-time",
  name: t("widgets.clocks.world.worldTime"),
  description: t("widgets.clocks.world.oneExtraCityIn"),
  category: "clock",
  defaultConfig: { zone: "windows:0", hourFormat: "system", click: "panel" },
  settings: [
    { kind: "choice", key: "zone", label: t("widgets.clocks.world.city"), description: t("widgets.clocks.world.additionalClocksComeFrom"), options: zoneChoices },
    hourFormatSetting,
    clickSetting,
  ],
  setup(ctx) {
    return clockState(ctx, () => "minute");
  },
  menu: clockMenu,
  hidden({ ctx }) {
    return !zoneTime(ctx.config.zone);
  },
  View({ state, ctx, preview }) {
    const now = state.now;
    const z = zoneOrDemo(ctx.config.zone, now, preview, demos[2]!);
    const shift = z ? dayShift(z, now) : "";
    const click = clockClick(ctx);
    const format = ctx.config.hourFormat as HourFormat;
    const size = Math.round(ui.tile.height * 0.42);
    const time = z ? timeText(z.wall, format, { utc: true }) : "--:--";
    const compact = !!z && compactView(preview);
    // In a side-edge column: a 12-hour time too wide for it on two lines (columnTime); the row there stacks them.
    const shown = compact && z ? columnTime(time, timeText(z.wall, format, { utc: true, marker: false }), size, 700) : { lines: [time], size };
    const line = (text: string | undefined) =>
      text ? (
        <Text size={shown.size} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1.05 }}>
          {text}
        </Text>
      ) : null;
    return (
      <HoverTip id={click.id} tip={click.tip} panelHover={click.panelHover} disabled={preview}>
        <Tile padding={{ left: 12, right: 12 }} onClick={click.onClick}>
          <Column style={{ gap: 0 }}>
            <Row style={{ gap: 5, align: "end" }}>
              {line(shown.lines[0])}
              {line(shown.lines[1])}
              {/* The column's square holds the time and the city alone: the day there is the peek's. */}
              {shift && !compact ? <Caption color={ui.orange}>{shift}</Caption> : null}
            </Row>
            {/* A Text of Caption's look, not Caption: in a side-edge column the compact tile fits a Text it holds to its width; there the city alone, and not under a time on two lines. */}
            {compact && shown.lines.length > 1 ? null : (
              <Text size={ui.tile.lines.secondary - 1} weight={600} color={ui.muted} style={{ ...numeric, lineHeight: 1.1 }}>
                {z ? (compact ? z.label : `${z.label} · ${utcLabel(z.offset)}`) : t("widgets.clocks.world.timeZoneUnavailable")}
              </Text>
            )}
          </Column>
        </Tile>
      </HoverTip>
    );
  },
});
