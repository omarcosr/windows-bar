import { Row, Text, View } from "@tarve/core";
import { openQuickSettings } from "../../native/desktop";
import { DockWindow } from "../../native/dock-window";
import { stepVolume, wheelNotchDelta } from "../../native/status";
import { launch } from "../../services/windows";
import { status, statusPoller } from "../../services/status";
import { ui, veil } from "../../theme";
import { Tile } from "../ui";
import { HoverTip } from "../../menu/hover-tip";
import { defineWidget } from "../types";
import { Plug } from "./hardware/shared";

import { t } from "../../i18n";
/*
 * The notification area's system icons are glyphs of Windows' icon font (Segoe Fluent Icons on
 * Windows 11, Segoe MDL2 Assets before it), the same characters the taskbar draws, at its 16 px.
 */
const FONT = "Segoe Fluent Icons, Segoe MDL2 Assets";
const SIZE = 16;

function Glyph(props: { code: number; color?: string; under?: number }) {
  const glyph = (code: number, color: string) => (
    <Text size={SIZE} color={color} style={{ fontFamily: FONT, lineHeight: 1 }}>
      {String.fromCharCode(code)}
    </Text>
  );
  if (props.under === undefined) return glyph(props.code, props.color ?? ui.text);
  // The full set of arcs dimmed under the lit ones, as Windows 11 draws signal strength and volume.
  return (
    <View style={{ position: "relative", width: SIZE, height: SIZE }}>
      <View style={{ position: "absolute", left: 0, top: 0 }}>{glyph(props.under, veil(0.3))}</View>
      <View style={{ position: "absolute", left: 0, top: 0 }}>{glyph(props.code, props.color ?? ui.text)}</View>
    </View>
  );
}

/** Wifi1-3 / Wifi (E872-E874, E701); with a warning sign without internet (WifiWarning1-4, EB60-EB63). */
function NetworkGlyph() {
  if (status.network === "none") return <Glyph code={0xf384 /* NetworkOffline */} />;
  if (status.network === "wifi") {
    // Signal quality (0-100) from the WLAN service, in the taskbar's four steps.
    const bars = status.signal >= 75 ? 4 : status.signal >= 50 ? 3 : status.signal >= 25 ? 2 : 1;
    if (!status.internet) return <Glyph code={0xeb5f + bars} under={0xeb63} />;
    return <Glyph code={[0xe872, 0xe873, 0xe874, 0xe701][bars - 1]!} under={0xe701} />;
  }
  return <Glyph code={status.internet ? 0xe839 /* Ethernet */ : 0xeb55 /* EthernetError */} />;
}

/** Mute (E74F) or Volume0-3 (E992-E995) by level over the dimmed full set of waves, as the taskbar's speaker. */
function VolumeGlyph() {
  if (!status.hasAudio || status.muted) return <Glyph code={0xe74f} />;
  const v = status.volume;
  return <Glyph code={v === 0 ? 0xe992 : v <= 33 ? 0xe993 : v <= 66 ? 0xe994 : 0xe995} under={0xe995} />;
}

/** Battery0-10 (E850-E859, E83F) and BatteryCharging0-10 (E85A-E862, E83E, EA93) in 10 % steps. */
const BATTERY = [0xe850, 0xe851, 0xe852, 0xe853, 0xe854, 0xe855, 0xe856, 0xe857, 0xe858, 0xe859, 0xe83f];
const CHARGING = [0xe85a, 0xe85b, 0xe85c, 0xe85d, 0xe85e, 0xe85f, 0xe860, 0xe861, 0xe862, 0xe83e, 0xea93];

function BatteryGlyph() {
  const step = Math.round(Math.max(0, Math.min(100, status.battery)) / 10);
  if (status.charging) return <Glyph code={CHARGING[step]!} />;
  if (!status.plugged) return <Glyph code={BATTERY[step]!} />;
  // On mains without charging (full, or held at a charge limit) Windows 11 draws a plug over the battery's
  // top edge, a glyph of its tray's private font (SysBatt Fluent Icons) that Segoe Fluent Icons lacks.
  return (
    <View style={{ position: "relative", width: SIZE, height: SIZE }}>
      <Glyph code={BATTERY[step]!} />
      <View style={{ position: "absolute", left: 4.5, top: 0 }}>
        <Plug size={7} color={ui.text} />
      </View>
    </View>
  );
}

function networkTip() {
  const access = status.internet ? t("widgets.trayStatus.internetAccess") : t("widgets.trayStatus.noInternetAccess");
  if (status.network === "none") return [t("widgets.trayStatus.notConnected"), t("widgets.trayStatus.noConnectionsAvailable")];
  if (status.network === "wifi") return [status.ssid || "Wi-Fi", access];
  return [t("widgets.trayStatus.network"), access];
}

/** "Fone de ouvido (CORSAIR …): 36%", with the device's own name, as the taskbar's volume tip. */
function volumeTip() {
  if (!status.hasAudio) return [t("widgets.trayStatus.noAudioOutputDevice")];
  const device = status.audioDevice || t("widgets.trayStatus.speakers");
  return [status.muted ? t("widgets.trayStatus.muted", { device }) : `${device}: ${status.volume}%`];
}

function batteryTip() {
  const pct = Math.round(status.battery);
  if (!status.plugged) return [t("widgets.trayStatus.batteryRemaining", { pct })];
  if (status.charging) return [t("widgets.trayStatus.batteryAvailablePluggedIn", { pct })];
  return [pct >= 100 ? t("widgets.trayStatus.batteryPluggedInCharged", { pct }) : t("widgets.trayStatus.batteryPluggedInNotCharging", { pct })];
}

/** The speaker's dock node, where the wheel changes the volume. */
const volumeId = (instanceId: string) => `tray-volume:${instanceId}`;

/** Network, volume and battery in one block, as Windows groups them; a click opens Quick Settings. */
export default defineWidget({
  type: "tray-status",
  sideForm: "full",
  name: t("widgets.trayStatus.networkVolumeAndBattery"),
  description: t("widgets.trayStatus.connectionVolumeAndBattery"),
  category: "system",
  defaultConfig: {},
  setup(ctx) {
    ctx.onDispose(statusPoller.acquire());
    // The wheel over the speaker steps the volume, one step a notch, as on the Windows 11 taskbar.
    // Partial notches (fine-grained wheels) add up until a whole one, as WHEEL_DELTA does.
    let notches = 0;
    let off: (() => void) | null = null;
    let disposed = false;
    // The app handle is set right after the first render.
    queueMicrotask(() => {
      if (disposed) return;
      off = ctx.app.onEvent((event) => {
        if (event.type !== "pointer" || event.phase !== "wheel" || !event.deltaY) return;
        const dock = DockWindow.handle();
        if (!dock || !DockWindow.pointerOn(volumeId(ctx.instanceId))) return;
        const delta = event.deltaY / wheelNotchDelta();
        if (Math.sign(delta) !== Math.sign(notches)) notches = 0;
        notches += delta;
        // Wheel up (negative deltaY) raises the volume.
        for (; Math.abs(notches) >= 1; notches -= Math.sign(notches)) stepVolume(dock, notches < 0);
      });
    });
    ctx.onDispose(() => {
      disposed = true;
      off?.();
    });
    return {};
  },
  menu() {
    return [
      [{ label: t("widgets.trayStatus.quickSettings"), icon: "settings", onSelect: openQuickSettings }],
      [
        { label: t("widgets.trayStatus.networkInternet"), icon: "settings", onSelect: () => launch("ms-settings:network") },
        { label: t("widgets.trayStatus.sound"), icon: "settings", onSelect: () => launch("ms-settings:sound") },
        { label: t("widgets.trayStatus.powerBattery"), icon: "settings", onSelect: () => launch("ms-settings:powersleep") },
      ],
    ];
  },
  View({ ctx, preview }) {
    // Each icon has its own tip, as on the taskbar.
    const id = (part: string) => `tip:${ctx.instanceId}:${part}`;
    return (
      <Tile padding={{ left: 12, right: 12 }} onClick={openQuickSettings} side="full">
        <Row style={{ align: "center", gap: 10 }}>
          <HoverTip id={id("net")} tip={networkTip} disabled={preview} side="full">
            <NetworkGlyph />
          </HoverTip>
          <HoverTip id={id("volume")} tip={volumeTip} disabled={preview} side="full">
            <View id={preview ? undefined : volumeId(ctx.instanceId)}>
              <VolumeGlyph />
            </View>
          </HoverTip>
          {status.hasBattery ? (
            <HoverTip id={id("battery")} tip={batteryTip} disabled={preview} side="full">
              <BatteryGlyph />
            </HoverTip>
          ) : null}
        </Row>
      </Tile>
    );
  },
});
