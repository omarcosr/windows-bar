import { Row } from "@tarve/core";
import { launch } from "../../../services/windows";
import { openQuickSettings } from "../../../native/desktop";
import { panelHover } from "../../../menu/panel";
import { toggleQuick } from "../../../panels/quick";
import { changeVolume, status, statusPoller, toggleMute } from "../../../services/status";
import { ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { Meter, Tile } from "../../ui";
import { defineWidget } from "../../types";
import { fluent, G, Glyph, Percent, volumeGlyph, volumeWheel } from "./shared";

import { t } from "../../../i18n";
/** Default playback device (the taskbar speaker's IAudioEndpointVolume, read by services/status). */
export default defineWidget({
  type: "actions-audio-output",
  name: t("widgets.actions.audioOutput.audioOutput"),
  description: t("widgets.actions.audioOutput.volumeOfDefaultPlayback"),
  category: "media",
  defaultConfig: { showMeter: true, click: "panel" },
  settings: [
    { kind: "toggle", key: "showMeter", label: t("widgets.actions.audioOutput.showVolumeBar") },
    {
      kind: "choice",
      key: "click",
      label: t("widgets.actions.audioOutput.onClick"),
      options: [
        { value: "panel", label: t("widgets.actions.audioOutput.openPanel") },
        { value: "windows", label: t("widgets.actions.audioOutput.openWindowsVolumeQuick") },
        { value: "mute", label: t("widgets.actions.audioOutput.muteOrUnmute") },
      ],
    },
  ],
  setup(ctx) {
    // "flyout", the released default, was labelled Windows' volume (quick settings): a widget that has it keeps opening that.
    if (ctx.config.click === "flyout") {
      ctx.config.click = "windows";
      ctx.save();
    }
    ctx.onDispose(statusPoller.acquire());
    // The wheel over it steps the volume, as over the tray's speaker (tray-status.tsx).
    volumeWheel(ctx, `tip:${ctx.instanceId}:audio`);
    return {};
  },
  hidden: () => !status.hasAudio,
  menu() {
    const steps = [0, 25, 50, 75, 100].map((v) => ({
      label: v === 0 ? "Volume 0%" : `Volume ${v}%`,
      icon: fluent(volumeGlyph(v, false)),
      onSelect: () => changeVolume(v),
    }));
    return [
      [
        { label: status.muted ? t("widgets.actions.audioOutput.unmute") : t("widgets.actions.audioOutput.mute"), icon: fluent(status.muted ? G.volume[3] : G.volumeMute), onSelect: toggleMute },
        { label: t("widgets.actions.audioOutput.raise10"), icon: fluent(G.plus), onSelect: () => changeVolume(status.volume + 10) },
        { label: t("widgets.actions.audioOutput.lower10"), icon: fluent(G.minus), onSelect: () => changeVolume(status.volume - 10) },
      ],
      steps,
      [
        { label: t("widgets.actions.audioOutput.soundSettings"), icon: fluent(G.settings), onSelect: () => launch("ms-settings:sound") },
        { label: t("widgets.actions.audioOutput.volumeMixer"), icon: fluent(G.settings), onSelect: () => launch("ms-settings:apps-volume") },
      ],
    ];
  },
  View({ ctx, preview }) {
    const demo = preview && !status.hasAudio;
    const level = demo ? 60 : status.volume;
    const muted = demo ? false : status.muted;
    // The panel's sound page (volume, outputs, mixer) by default; Windows' quick settings, or the old one-click mute.
    const click = ctx.config.click;
    const mute = click === "mute";
    const anchor = `tip:${ctx.instanceId}:audio`;
    const tip = () => [
      status.muted ? t("widgets.actions.audioOutput.muted", { p0: status.audioDevice || t("widgets.actions.audioOutput.speakers") }) : `${status.audioDevice || t("widgets.actions.audioOutput.speakers")}: ${status.volume}%`,
      mute ? (status.muted ? t("widgets.actions.audioOutput.clickToUnmute") : t("widgets.actions.audioOutput.clickToMute")) : click === "windows" ? t("widgets.actions.audioOutput.clickToAdjustVolume") : t("widgets.actions.audioOutput.clickPanel"),
    ];
    const onClick = mute ? toggleMute : click === "windows" ? openQuickSettings : () => toggleQuick(anchor, "sound");
    return (
      <HoverTip id={anchor} tip={tip} disabled={preview} panelHover={mute || click === "windows" ? undefined : panelHover("quick", anchor, () => toggleQuick(anchor, "sound"))}>
        <Tile icon={<Glyph code={volumeGlyph(level, muted)} color={muted ? ui.muted : ui.text} />} value={`${Math.round(level)}%`} valueColor={muted ? ui.muted : undefined} padding={{ left: 12, right: 12 }} gap={8} onClick={preview ? undefined : onClick}>
          <Glyph code={volumeGlyph(level, muted)} color={muted ? ui.muted : ui.text} />
          {ctx.config.showMeter ? <Meter value={muted ? 0 : level / 100} width={48} color={ui.blue} /> : null}
          <Row style={{ width: 34, justify: "end" }}>
            <Percent value={level} color={muted ? ui.muted : ui.text} />
          </Row>
        </Tile>
      </HoverTip>
    );
  },
});
