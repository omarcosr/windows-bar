import { store } from "@tarve/core";
import { t } from "../i18n";
import {
  ACM_INTERFACE_ARRIVAL,
  ACM_INTERFACE_REMOVAL,
  ACM_SCAN_COMPLETE,
  ACM_SCAN_FAIL,
  disconnectWifi,
  forgetWifi,
  hexOf,
  joinWifi,
  mergeNetworks,
  readDevices,
  readWifiNetworks,
  scanWifi,
  setDeviceConnected,
  setRadio,
  watchDevices,
  watchRadios,
  type BluetoothDevice,
  type JoinResult,
  type RadioKind,
  type RadioResult,
  type WifiNetwork,
  type WifiStatus,
} from "../native/radios";
import { watchWlanNotifications } from "../native/status";

/** Quick settings' Wi-Fi and Bluetooth: the switches (null: no such radio), nearby networks and paired devices. */
export const radios = store({
  wifi: null as boolean | null,
  bluetooth: null as boolean | null,
  networks: [] as WifiNetwork[],
  devices: [] as BluetoothDevice[],
  /** A scan asked for when the networks page opened has not ended yet. */
  scanning: false,
  /** The SSID being joined, "" when none. */
  joining: "",
  /** What the last action, or the network list, could not do; "" when nothing failed. */
  error: "",
  /** The switches were read once. */
  ready: false,
});

function assign(next: Partial<typeof radios>) {
  // Only write what changed, so a notification that changes nothing repaints nothing.
  for (const [key, value] of Object.entries(next)) {
    const current = (radios as Record<string, unknown>)[key];
    if (Array.isArray(value) ? JSON.stringify(current) !== JSON.stringify(value) : current !== value) (radios as Record<string, unknown>)[key] = value;
  }
}

const ACM = 0x8;
const MSM_RADIO_STATE_CHANGE = 7;

/** Starts `start` for the first user and stops it after the last; each release counts once. */
function shared(start: () => () => void) {
  let users = 0;
  let stop: (() => void) | null = null;
  return {
    acquire(): () => void {
      if (users++ === 0) stop = start();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--users === 0) {
          stop?.();
          stop = null;
        }
      };
    },
  };
}

/** The radios' answers so far (their switches, or a failure): what readRadiosOnce waits for. */
let radioAnswers = 0;
const onceReads: (() => void)[] = [];
function answered() {
  radioAnswers++;
  // After the turn: the watch is not closed from inside its own callback.
  for (const release of onceReads.splice(0)) queueMicrotask(release);
}

/**
 * The Wi-Fi and Bluetooth switches, from the radios' own StateChanged events; the radios are found
 * again when a Wi-Fi adapter arrives or leaves (WLAN ACM interface arrival and removal).
 */
export const radiosPoller = shared(() => {
  let watch: ReturnType<typeof watchRadios> | null = null;
  let wlan: ReturnType<typeof watchWlanNotifications> | null = null;
  try {
    watch = watchRadios((states) => {
      assign({ ...states, ready: true });
      answered();
    }, answered);
    wlan = watchWlanNotifications(({ source, code }) => {
      if (source === ACM && (code === ACM_INTERFACE_ARRIVAL || code === ACM_INTERFACE_REMOVAL)) watch?.refresh();
    });
  } catch (error) {
    console.error("[radios]", error);
    assign({ ready: true });
    answered();
  }
  return () => {
    watch?.close();
    wlan?.close();
  };
});

/** Reads the switches once, then lets the radios go: the answer stays in the store, and a failure lets them go too. */
export function readRadiosOnce() {
  if (onceReads.length) return;
  const before = radioAnswers;
  const release = radiosPoller.acquire();
  if (radioAnswers !== before) release();
  else onceReads.push(release);
}

let networkReads = 0;
/** The list's own error (location), cleared once the list reads again. */
let listError = "";

function showListStatus(status: WifiStatus) {
  const text = status === "location" ? t("services.radios.location") : "";
  if (text) assign({ error: (listError = text) });
  else if (listError) {
    if (radios.error === listError) assign({ error: "" });
    listError = "";
  }
}

/** The WLAN service answers late while it scans: of overlapping reads only the newest is shown. */
function refreshNetworks() {
  const read = ++networkReads;
  readWifiNetworks().then(
    ({ status, entries }) => {
      if (read !== networkReads) return;
      assign({ networks: mergeNetworks(entries) });
      showListStatus(status);
    },
    (error) => console.error("[radios]", error),
  );
}

/** Reads the networks the WLAN service saw last once, asking for no scan: the list stays for whatever shows it next. */
export function readNetworksOnce() {
  refreshNetworks();
}

/**
 * Nearby networks while their page is open: read at once, a scan asked for, then read again after
 * every WLAN notification (scans ending, networks coming and going, connections, profiles, the radio).
 */
export const networksPoller = shared(() => {
  const scanning = new Set<string>();
  // Scans that ended while the request was on its way: those interfaces are not waited for.
  let asking: Set<string> | null = new Set();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(refreshNetworks, 100);
  };
  let wlan: ReturnType<typeof watchWlanNotifications> | null = null;
  try {
    wlan = watchWlanNotifications(({ source, code, guid }) => {
      if (source === ACM && (code === ACM_SCAN_COMPLETE || code === ACM_SCAN_FAIL || code === ACM_INTERFACE_REMOVAL)) {
        asking?.add(hexOf(guid));
        scanning.delete(hexOf(guid));
        assign({ scanning: scanning.size > 0 });
      }
      if (source === ACM || code === MSM_RADIO_STATE_CHANGE) later();
    });
  } catch (error) {
    console.error("[radios]", error);
  }
  refreshNetworks();
  wlan?.ready
    .then(async (registered) => {
      // Without notifications the end of a scan would never be known: none is asked for.
      if (!registered || closed) return;
      const { status, scanning: started } = await scanWifi();
      if (closed) return;
      for (const id of started) if (!asking?.has(id)) scanning.add(id);
      asking = null;
      assign({ scanning: scanning.size > 0 });
      if (status === "location") showListStatus(status);
    })
    .catch((error) => console.error("[radios]", error));
  return () => {
    closed = true;
    clearTimeout(timer);
    wlan?.close();
    scanning.clear();
    assign({ scanning: false });
  };
});

let deviceReads = 0;

function refreshDevices(): Promise<void> {
  const read = ++deviceReads;
  return readDevices().then(
    (devices) => void (read === deviceReads && devices && assign({ devices })),
    (error) => console.error("[bluetooth]", error),
  );
}

/** Paired devices while their page is open: read at once, then after DevQuery reports a change (a burst read once). */
export const devicesPoller = shared(() => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  void refreshDevices();
  let stop: (() => void) | null = null;
  try {
    stop = watchDevices(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void refreshDevices(), 100);
    });
  } catch (error) {
    console.error("[bluetooth]", error);
  }
  return () => {
    clearTimeout(timer);
    stop?.();
  };
});

async function switchRadio(kind: RadioKind, on: boolean): Promise<boolean> {
  assign({ error: "" });
  let result: RadioResult;
  try {
    result = await setRadio(kind, on);
  } catch (error) {
    console.error("[radios]", error);
    result = "failed";
  }
  if (result === "ok") {
    // Shown at once; the radio's StateChanged confirms it.
    assign(kind === "wifi" ? { wifi: on } : { bluetooth: on });
    return true;
  }
  const missing = kind === "wifi" ? t("services.radios.noWifi") : t("services.radios.noBluetooth");
  assign({ error: result === "denied" ? t("services.radios.denied") : result === "missing" ? missing : t("services.radios.switchFailed") });
  return false;
}

/** Turns Wi-Fi on or off, as quick settings' Wi-Fi button does. */
export const setWifi = (on: boolean) => switchRadio("wifi", on);

/** Turns Bluetooth on or off, as quick settings' Bluetooth button does. */
export const setBluetooth = (on: boolean) => switchRadio("bluetooth", on);

/** The error text a join leaves, "" for none: asking for a password is not an error. */
export function joinError(result: JoinResult, ssid: string): string {
  switch (result) {
    case "ok":
    case "password":
      return "";
    case "wrongPassword":
      return t("services.radios.wrongPassword");
    case "badPassword":
      return t("services.radios.badPassword");
    case "enterprise":
      return t("services.radios.enterprise");
    case "unsupported":
      return t("services.radios.unsupported");
    case "location":
      return t("services.radios.location");
    case "notFound":
      return t("services.radios.notFound");
    case "noAdapter":
      return t("services.radios.noWifi");
    case "failed":
      return t("services.radios.joinFailed", { ssid });
  }
}

/**
 * Connects to `ssid`: "password" when it needs one (or the one given is wrong), "failed" with the
 * reason in `error`. Open, WPA2-Personal and WPA3-Personal networks; enterprise ones are left to
 * Windows' settings. The password is neither logged nor kept.
 */
export async function joinNetwork(ssid: string, password?: string): Promise<"ok" | "password" | "failed"> {
  assign({ joining: ssid, error: "" });
  let result: JoinResult;
  try {
    result = await joinWifi(ssid, password);
  } catch (error) {
    console.error("[radios] join failed:", error instanceof Error ? error.name : "error");
    result = "failed";
  }
  if (radios.joining === ssid) assign({ joining: "" });
  assign({ error: joinError(result, ssid) });
  refreshNetworks();
  return result === "ok" ? "ok" : result === "password" || result === "wrongPassword" || result === "badPassword" ? "password" : "failed";
}

/** Disconnects from the current Wi-Fi network. */
export async function leaveNetwork(): Promise<boolean> {
  assign({ error: "" });
  const ok = await disconnectWifi().catch((error) => {
    console.error("[radios]", error);
    return false;
  });
  if (!ok) assign({ error: t("services.radios.leaveFailed") });
  refreshNetworks();
  return ok;
}

/** Forgets a saved network (its profiles). */
export async function forgetNetwork(ssid: string): Promise<boolean> {
  assign({ error: "" });
  const ok = await forgetWifi(ssid).catch((error) => {
    console.error("[radios]", error);
    return false;
  });
  if (!ok) assign({ error: t("services.radios.forgetFailed") });
  refreshNetworks();
  return ok;
}

async function switchDevice(id: string, on: boolean): Promise<"ok" | "failed" | "unsupported"> {
  assign({ error: "" });
  const result = await setDeviceConnected(id, on).catch((error) => {
    console.error("[bluetooth]", error);
    return "failed" as const;
  });
  // The list shows the device's new state by the time the request is answered.
  if (result === "ok") await refreshDevices();
  if (result === "failed" || result === "noAnswer") {
    const name = radios.devices.find((device) => device.id === id)?.name ?? "";
    assign({ error: !on ? t("services.radios.disconnectFailed", { name }) : result === "noAnswer" ? t("services.radios.noAnswer", { name }) : t("services.radios.connectFailed", { name }) });
  }
  return result === "noAnswer" ? "failed" : result;
}

/**
 * Connects a paired audio device: "ok" once it is connected, "failed" when it did not answer in the
 * time Windows gives it (off or out of range: `error` says so) or could not be asked; "unsupported"
 * for devices Windows connects only from ms-settings:bluetooth.
 */
export const connectDevice = (id: string) => switchDevice(id, true);

/** Disconnects a paired audio device: "ok" once it is disconnected; otherwise as for connectDevice. */
export const disconnectDevice = (id: string) => switchDevice(id, false);
