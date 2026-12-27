import { store } from "@tarve/core";
import { keyboardLayout, readNetwork, readVolume, setMuted, setVolume, watchEndpoint, watchNetwork, type EndpointState, type NetworkKind } from "../native/status";
import { powerStatus } from "../native/win32";
import { HSHELL, onShellEvent } from "../native/shell-events";
import { foregroundApp } from "./windows";

/** What the right end of the Windows taskbar shows: network, volume, battery, input language. */
export const status = store({
  network: "none" as NetworkKind,
  internet: false,
  signal: 0,
  ssid: "",
  hasAudio: false,
  /** The default playback device's name ("Alto-falantes (Realtek(R) Audio)"). */
  audioDevice: "",
  volume: 0,
  muted: false,
  hasBattery: false,
  battery: 0,
  /** On mains (the taskbar draws its charging glyph); `charging`: the battery takes charge. */
  plugged: false,
  charging: false,
  /** Windows' estimate of the battery time left, null while it has none. */
  batterySeconds: null as number | null,
  language: "",
  layout: "",
  /** The input language's full name, for the hover tip. */
  languageName: "",
});

function assign(next: Partial<typeof status>) {
  // Only write what changed, so a notification that changes nothing repaints nothing.
  for (const [key, value] of Object.entries(next)) {
    if ((status as Record<string, unknown>)[key] !== value) (status as Record<string, unknown>)[key] = value;
  }
}

function refreshBattery() {
  const power = powerStatus();
  assign({ hasBattery: power.hasBattery, battery: power.percent, plugged: power.plugged, charging: power.charging, batterySeconds: power.secondsLeft });
}

let networkReads = 0;

/** Wi-Fi answers later than a cable (the WLAN service): of overlapping reads only the newest is shown. */
function refreshNetwork() {
  const read = ++networkReads;
  readNetwork().then(
    (net) => {
      if (read === networkReads) assign({ network: net.kind, internet: net.internet, signal: net.signal, ssid: net.name });
    },
    (error) => console.error("[network]", error),
  );
}

function applyVolume(volume: EndpointState | null) {
  assign({ hasAudio: !!volume, audioDevice: volume?.device ?? "", volume: volume?.level ?? 0, muted: volume?.muted ?? false });
}

export function refreshLanguage() {
  const kb = keyboardLayout(foregroundApp());
  assign({ language: kb.language, layout: kb.layout, languageName: kb.name });
}

function watchStatus() {
  refreshBattery();
  refreshNetwork();
  const offPower = onShellEvent((event) => {
    if (event.type === "power") refreshBattery();
  });
  const offVolume = watchEndpoint(0, applyVolume);
  const offNetwork = watchNetwork(refreshNetwork);
  return () => {
    offPower();
    offVolume();
    offNetwork();
  };
}

let statusUsers = 0;
let stopStatus: (() => void) | null = null;

/**
 * Everything follows the system's own notifications, as the taskbar's icons do: the default speaker's
 * volume and mute (IAudioEndpointVolumeCallback, IMMNotificationClient), the network
 * (NotifyNetworkConnectivityHintChange, route and WLAN notifications) and the battery (WM_POWERBROADCAST).
 * Shared by its users: the watchers start with the first and stop after the last (starting them costs ~8 ms).
 */
export const statusPoller = {
  acquire(): () => void {
    if (statusUsers++ === 0) stopStatus = watchStatus();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--statusUsers === 0) {
        stopStatus?.();
        stopStatus = null;
      }
    };
  },
};

/**
 * Master volume (0..100) of the default device: shown at once, then confirmed by its change notification;
 * a level the device refuses gives way to its own, read again.
 */
export function changeVolume(level: number) {
  const next = Math.round(Math.max(0, Math.min(100, level)));
  assign({ volume: next, muted: next === 0 ? status.muted : false });
  if (!setVolume(next)) applyVolume(readVolume());
}

/** Mute toggle of the default device, as the speaker button in quick settings. */
export function toggleMute() {
  if (setMuted(!status.muted)) assign({ muted: !status.muted });
}
/**
 * The input language is per window: it is read again when the shell says it changed
 * (HSHELL_LANGUAGE) and when another window comes forward, as the taskbar's language button does.
 */
export const languagePoller = {
  acquire(): () => void {
    refreshLanguage();
    return onShellEvent((event) => {
      if (event.type === "foreground" || (event.type === "shell" && event.code === HSHELL.LANGUAGE)) refreshLanguage();
    });
  },
};
