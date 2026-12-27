import { Circle, Column, Path, Pressable, Row, Svg, Text, View, type Child } from "@tarve/core";
import { media, mediaControls, mediaPosition, openPlayer, sourceName, useMedia } from "../../../services/media";
import { HoverTip } from "../../../menu/hover-tip";
import type { DockMenuItem } from "../../../menu/dock-menu";
import { MediaHover, hideMediaFlyout, toggleMediaFlyout } from "../../../menu/media-flyout";
import { devicePx, numeric, ui } from "../../../theme";
import { RoundButton, Tile, glyphs, ringSize } from "../../ui";
import { defineWidget, type WidgetContext } from "../../types";

import { t as tr } from "../../../i18n";
/** What the tiles draw: the Windows media session, or a demo track in the gallery when nothing plays. */
function track(preview: boolean, progress: number) {
  if (preview && !(media.active && media.title)) {
    return { active: true, title: "Blinding Lights", artist: "The Weeknd", playing: true, progress: 0.42, position: 84, duration: 200 };
  }
  const active = media.active && !!media.title;
  const second = media.artist || (media.app ? sourceName(media.app) : "");
  return {
    active,
    title: active ? media.title : tr("widgets.weatherMedia.media.nothingPlaying"),
    artist: active ? second : tr("widgets.weatherMedia.media.openPlayer"),
    playing: media.playing,
    progress,
    position: mediaPosition(),
    duration: media.duration,
  };
}

/** The media flyout on hover stays off by default, as these tiles were released without it. */
const defaultConfig = { hideWhenIdle: true, hoverFlyout: false, flyoutVolume: true };

const idleSetting = {
  kind: "toggle",
  key: "hideWhenIdle",
  label: tr("widgets.weatherMedia.media.hideWhenNothingIs"),
  description: tr("widgets.weatherMedia.media.disappearsFromDockWhile"),
} as const;

const flyoutSettings = [
  { kind: "toggle", key: "hoverFlyout", label: tr("widgets.nowPlaying.panelOnHover"), description: tr("widgets.nowPlaying.largeArtTimeControls") },
  { kind: "toggle", key: "flyoutVolume", label: tr("widgets.nowPlaying.volumeInPanel"), description: tr("widgets.nowPlaying.overallVolumeOfDefault") },
] as const;

function setup<C extends object>(ctx: WidgetContext<C>): { progress: number } {
  ctx.onDispose(useMedia());
  ctx.onDispose(hideMediaFlyout);
  // Read at render: mediaClock (each whole second while playing) re-renders with a new position.
  return {
    get progress() {
      return media.duration ? mediaPosition() / media.duration : 0;
    },
  };
}

function hidden<C extends typeof defaultConfig>({ ctx }: { ctx: WidgetContext<C> }) {
  return ctx.config.hideWhenIdle && !(media.active && media.title);
}

/** The node the flyout opened by a click stands over: the tile's tip. */
const anchorOf = (ctx: WidgetContext<object>) => `tip:${ctx.instanceId}`;

function menu<C extends typeof defaultConfig>({ ctx }: { ctx: WidgetContext<C> }): DockMenuItem[][] {
  const items: DockMenuItem[] = [
    { label: media.playing ? tr("widgets.weatherMedia.media.pause") : tr("widgets.weatherMedia.media.play"), icon: media.playing ? "pause" : "play", onSelect: mediaControls.playPause },
    { label: tr("widgets.weatherMedia.media.next"), icon: "skip-forward", onSelect: mediaControls.next },
    { label: tr("widgets.weatherMedia.media.previous"), icon: "skip-back", onSelect: mediaControls.previous },
  ];
  const sections = [items];
  const extra: DockMenuItem[] = [];
  // Without the panel on hover it opens from here: the tiles' clicks already play, pause or open the player.
  if (!ctx.config.hoverFlyout) extra.push({ label: tr("widgets.nowPlaying.showMediaPanel"), icon: { fluent: 0xe8d6 /* Audio */ }, onSelect: () => void toggleMediaFlyout(anchorOf(ctx), ctx.config.flyoutVolume) });
  if (media.app) extra.push({ label: tr("widgets.weatherMedia.media.open", { p0: sourceName(media.app) }), icon: { fluent: 0xe8a7 /* OpenInNewWindow */ }, onSelect: () => openPlayer() });
  if (extra.length) sections.push(extra);
  return sections;
}

/** With the option on, resting on the tile opens the media flyout, which then stands in for its tip. */
function Flyout(props: { ctx: WidgetContext<typeof defaultConfig>; preview: boolean; name: string; children: Child }) {
  const { ctx } = props;
  return (
    <MediaHover id={`media:${ctx.instanceId}`} disabled={props.preview || !ctx.config.hoverFlyout} showVolume={ctx.config.flyoutVolume} name={props.name}>
      {props.children}
    </MediaHover>
  );
}

/** The tile's tip, none while the flyout opens on hover in its place. */
function songTip(ctx: WidgetContext<typeof defaultConfig>, t: { active: boolean; title: string; artist: string }) {
  return ctx.config.hoverFlyout ? undefined : { id: anchorOf(ctx), lines: () => (t.active ? [t.title, t.artist] : [tr("widgets.weatherMedia.media.nothingPlaying")]) };
}

const playTip = (ctx: WidgetContext<object>) => ({ id: `${anchorOf(ctx)}:play`, lines: () => [media.playing ? tr("widgets.weatherMedia.media.pause") : tr("widgets.weatherMedia.media.play")] });

const line = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } as const;

/** "3:07" */
function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function TrackText(props: { title: string; artist: string; open?: () => void }) {
  const lines = ui.tile.lines;
  const body = (
    <Column style={{ flex: 1, gap: lines.gap, minWidth: 0 }}>
      <Text size={lines.primary - 1} weight={650} color={ui.text} style={{ ...line, lineHeight: lines.lineHeight }}>
        {props.title}
      </Text>
      <Text size={lines.secondary - 1} color={ui.muted} style={{ ...line, lineHeight: lines.lineHeight }}>
        {props.artist}
      </Text>
    </Column>
  );
  if (!props.open) return body;
  return (
    <Pressable onClick={props.open} focusable={false} style={{ flex: 1, minWidth: 0, cursor: "pointer", opacity: 1, hover: { opacity: 0.75 }, transition: { opacity: { duration: 120, easing: "easeOut" } } }}>
      {body}
    </Pressable>
  );
}

const nowCompact = defineWidget({
  type: "weather-media-now-compact",
  name: tr("widgets.weatherMedia.media.nowPlayingCompact"),
  description: tr("widgets.weatherMedia.media.titleArtistAndPlay"),
  category: "media",
  defaultConfig,
  settings: [idleSetting, ...flyoutSettings],
  setup: (ctx) => setup(ctx),
  hidden: (p) => hidden(p),
  menu: (p) => menu(p),
  View({ state, ctx, preview }) {
    const t = track(preview, state.progress);
    return (
      <Flyout ctx={ctx} preview={preview} name={t.title}>
        <Tile icon={<RoundButton onClick={mediaControls.playPause} background={ui.blue}>{t.playing ? glyphs.pause(14, "#fff") : glyphs.play(14, "#fff")}</RoundButton>} width={176} padding={{ left: 10, right: (ui.tile.height - ui.tile.control) / 2 }} preview={preview} tip={songTip(ctx, t)}>
          <TrackText title={t.title} artist={t.artist} open={t.active && !preview ? () => openPlayer() : undefined} />
          <RoundButton onClick={mediaControls.playPause} background={ui.blue} tip={playTip(ctx)}>
            {t.playing ? glyphs.pause(14, "#fff") : glyphs.play(14, "#fff")}
          </RoundButton>
        </Tile>
      </Flyout>
    );
  },
});

/** A ring from 12 o'clock clockwise, `p` of the way round. */
function ringPath(cx: number, cy: number, r: number, p: number) {
  const a = Math.min(0.9999, Math.max(0, p)) * Math.PI * 2;
  const x = cx + Math.sin(a) * r;
  const y = cy - Math.cos(a) * r;
  return `M${cx} ${cy - r}A${r} ${r} 0 ${a > Math.PI ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}`;
}

const nowMini = defineWidget({
  type: "weather-media-now-mini",
  name: tr("widgets.weatherMedia.media.nowPlayingMini"),
  description: tr("widgets.weatherMedia.media.roundPlayPauseButton"),
  category: "media",
  defaultConfig,
  settings: [idleSetting, ...flyoutSettings],
  setup: (ctx) => setup(ctx),
  hidden: (p) => hidden(p),
  menu: (p) => menu(p),
  View({ state, ctx, preview }) {
    const t = track(preview, state.progress);
    const size = ui.tile.height;
    const ring = ringSize();
    const stroke = 2.4;
    const r = ring / 2 - stroke / 2;
    return (
      <Flyout ctx={ctx} preview={preview} name={t.title}>
      <HoverTip id={anchorOf(ctx)} tip={() => (t.active ? [t.title, t.artist] : [tr("widgets.weatherMedia.media.nothingPlaying")])} disabled={preview || ctx.config.hoverFlyout}>
        <Tile width={size} padding={0} onClick={preview ? undefined : mediaControls.playPause} style={{ justify: "center" }}>
          <View style={{ width: ring, height: ring, align: "center", justify: "center" }}>
            <View style={{ position: "absolute", left: 0, top: 0 }}>
              <Svg width={ring} height={ring} viewBox={[0, 0, ring, ring]}>
                <Circle cx={ring / 2} cy={ring / 2} r={r} fill="none" stroke={ui.track} stroke-width={stroke} />
                {t.progress > 0 ? (
                  <Path d={ringPath(ring / 2, ring / 2, r, t.progress)} fill="none" stroke={ui.blue} stroke-width={stroke} stroke-linecap="round" />
                ) : null}
              </Svg>
            </View>
            {t.playing ? glyphs.pause(Math.round(ring * 0.4)) : glyphs.play(Math.round(ring * 0.4))}
          </View>
        </Tile>
      </HoverTip>
      </Flyout>
    );
  },
});

const nowBar = defineWidget({
  type: "weather-media-now-bar",
  name: tr("widgets.weatherMedia.media.nowPlayingBar"),
  description: tr("widgets.weatherMedia.media.songWithProgressBar"),
  category: "media",
  defaultConfig: { ...defaultConfig, showTime: true },
  settings: [idleSetting, { kind: "toggle", key: "showTime", label: tr("widgets.weatherMedia.media.showTime"), description: tr("widgets.weatherMedia.media.timePlayedAndDuration") }, ...flyoutSettings],
  setup: (ctx) => setup(ctx),
  hidden: (p) => hidden(p),
  menu: (p) => menu(p),
  View({ state, ctx, preview }) {
    const t = track(preview, state.progress);
    const lines = ui.tile.lines;
    const bar = devicePx(3);
    const showTime = ctx.config.showTime && t.duration > 0;
    const open = t.active && !preview ? () => openPlayer() : undefined;
    const text = (
      <Text size={lines.primary - 1} weight={650} color={ui.text} style={{ ...line, lineHeight: lines.lineHeight }}>
        {t.active && t.artist ? `${t.title} — ${t.artist}` : t.title}
      </Text>
    );
    return (
      <Flyout ctx={ctx} preview={preview} name={t.title}>
      <Tile icon={<RoundButton onClick={mediaControls.playPause} background={ui.blue}>{t.playing ? glyphs.pause(14, "#fff") : glyphs.play(14, "#fff")}</RoundButton>} width={250} padding={{ left: 10, right: (ui.tile.height - ui.tile.control) / 2 }} gap={6} preview={preview} tip={songTip(ctx, t)}>
        <Column style={{ flex: 1, gap: 4, minWidth: 0 }}>
          {open ? (
            <Pressable onClick={open} focusable={false} style={{ minWidth: 0, cursor: "pointer", opacity: 1, hover: { opacity: 0.75 }, transition: { opacity: { duration: 120, easing: "easeOut" } } }}>
              {text}
            </Pressable>
          ) : (
            text
          )}
          <Row style={{ align: "center", gap: 6 }}>
            {showTime ? (
              <Text size={9} color={ui.muted} style={{ ...numeric, lineHeight: 1 }}>
                {clock(t.position)}
              </Text>
            ) : null}
            <View style={{ flex: 1, height: bar, radius: bar / 2, background: ui.track, overflow: "hidden" }}>
              <View
                style={{
                  width: `${Math.round(t.progress * 1000) / 10}%`,
                  height: bar,
                  radius: bar / 2,
                  background: ui.blue,
                  transition: { width: { duration: 900, easing: "linear" } },
                }}
              />
            </View>
            {showTime ? (
              <Text size={9} color={ui.muted} style={{ ...numeric, lineHeight: 1 }}>
                {clock(t.duration)}
              </Text>
            ) : null}
          </Row>
        </Column>
        <Row style={{ gap: 5, align: "center" }}>
          <RoundButton onClick={mediaControls.playPause} background={ui.blue} tip={playTip(ctx)}>
            {t.playing ? glyphs.pause(14, "#fff") : glyphs.play(14, "#fff")}
          </RoundButton>
          <RoundButton onClick={mediaControls.next} tip={{ id: `${anchorOf(ctx)}:next`, lines: () => [tr("widgets.weatherMedia.media.next")] }}>{glyphs.next(13)}</RoundButton>
        </Row>
      </Tile>
      </Flyout>
    );
  },
});

export default [nowCompact, nowMini, nowBar];
