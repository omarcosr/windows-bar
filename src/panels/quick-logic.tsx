import type { BluetoothDevice, WifiNetwork } from "../native/radios";
import type { NetworkKind } from "../native/status";
import type { PowerMode, PowerPlan } from "../services/power-mode";
import type { TrayIcon } from "../services/taskbar-host";

/**
 * What the quick settings panel (quick.tsx) decides without drawing anything: the order of the
 * networks, which tile the network is, what a row offers, the battery's time left. Kept apart so
 * the tests reach it without a window.
 */

/** The panel's pages; "main" is the first. */
export type QuickPage = "main" | "wifi" | "bluetooth" | "sound" | "power" | "session" | "restart" | "shutdown" | "restartOthers" | "shutdownOthers" | "forget";

/** Networks as the Wi-Fi page lists them: the connected one first, then the strongest, then by name. */
export function sortNetworks(list: readonly WifiNetwork[]): WifiNetwork[] {
  return [...list].sort((a, b) => Number(b.connected) - Number(a.connected) || b.signal - a.signal || a.ssid.localeCompare(b.ssid));
}

/** Signal quality (0–100) in the taskbar's four steps. */
export const signalBars = (signal: number) => (signal >= 75 ? 4 : signal >= 50 ? 3 : signal >= 25 ? 2 : 1);

/** Wifi1–3 and Wifi (E872–E874, E701) by signal, as the taskbar draws it. */
export const wifiGlyph = (signal: number) => [0xe872, 0xe873, 0xe874, 0xe701][signalBars(signal) - 1]!;

/**
 * The network tile is Wi-Fi when the PC has a Wi-Fi radio; before the radios were read once, when it
 * is on Wi-Fi now (so the tile does not change its kind as the panel opens). Otherwise it shows the cable.
 */
export function networkTileKind(wifi: boolean | null, radiosReady: boolean, network: NetworkKind): "wifi" | "wired" {
  if (wifi !== null) return "wifi";
  return !radiosReady && network === "wifi" ? "wifi" : "wired";
}

/** What a network's row offers once picked. */
export function networkActions(n: WifiNetwork): { connect: boolean; password: boolean; disconnect: boolean; forget: boolean } {
  return { connect: !n.connected, password: !n.connected && n.secured && !n.known, disconnect: n.connected, forget: n.known };
}

/** A join sends the typed key while the row shows the password form: a new secured network, or Windows asked again (`asking`). */
export const sendsKey = (n: WifiNetwork, asking: boolean) => asking || networkActions(n).password;

/**
 * What a join's answer does to the Wi-Fi page's entry, if `joined` is still the network picked:
 * ask for the password (again), leave the row once joined, or keep what was typed for another try.
 * Once another network (or none) was picked, the answer touches nothing there.
 */
export function joinStep(result: "ok" | "password" | "failed", joined: string, picked: string): "ask" | "done" | "retry" | "moved" {
  if (joined !== picked) return "moved";
  return result === "password" ? "ask" : result === "ok" ? "done" : "retry";
}

/** Where a click on a background icon anchors its app's popup when it comes from the keyboard (`clickCount` 0): the icon's centre; none (the pointer) otherwise or while its box is unknown. */
export function keyClickAnchor(clickCount: number, box: { x: number; y: number; width: number; height: number } | null) {
  if (clickCount > 0 || !box) return undefined;
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

/** A key WPA2/WPA3-Personal takes: 8 to 63 characters, or 64 hexadecimal digits. */
export const passwordFits = (password: string) => (password.length >= 8 && password.length <= 63) || /^[0-9a-f]{64}$/i.test(password);

/** The connected devices first, then by name. */
export function sortDevices(list: readonly BluetoothDevice[]): BluetoothDevice[] {
  return [...list].sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
}

/** The device a connect or disconnect is pending on, and which of the two was clicked (true: connect). */
export type DeviceBusy = { id: string; connect: boolean } | null;

/**
 * A device row's button: while its request is pending it keeps the direction clicked, whatever the
 * device reports meanwhile (it flips to connected as the connect succeeds), and takes no second
 * request; the other rows wait for it too.
 */
export function deviceButton(connected: boolean, id: string, busy: DeviceBusy): { label: "connect" | "disconnect" | "connecting" | "disconnecting"; disabled: boolean } {
  if (busy?.id === id) return { label: busy.connect ? "connecting" : "disconnecting", disabled: true };
  return { label: connected ? "disconnect" : "connect", disabled: !!busy };
}

/** A device's failed request (its id and the text the service gave), shown on its row while that is still the page's error. */
export type DeviceFailure = { id: string; text: string } | null;

/** The text device `id`'s row shows: its own last failure, while still current. */
export const deviceFailureText = (id: string, failure: DeviceFailure, error: string) => (failure?.id === id && error && failure.text === error ? error : "");

/** The page's notice: the error, unless a device row already shows it. */
export const devicePageError = (failure: DeviceFailure, error: string) => (error && failure?.text !== error ? error : "");

/**
 * A mixer slider moved to `value`: the volume to write, and whether the app is unmuted too, as
 * Windows' mixer does when a muted app's slider is raised.
 */
export function mixerMove(row: { volume: number; muted: boolean }, value: number): { volume: number; unmute: boolean } {
  return { volume: value, unmute: row.muted && value > row.volume };
}

/** Battery0-10 (E850-E859, E83F) and BatteryCharging0-10 (E85A-E862, E83E, EA93) in 10 % steps. */
const BATTERY = [0xe850, 0xe851, 0xe852, 0xe853, 0xe854, 0xe855, 0xe856, 0xe857, 0xe858, 0xe859, 0xe83f];
const CHARGING = [0xe85a, 0xe85b, 0xe85c, 0xe85d, 0xe85e, 0xe85f, 0xe860, 0xe861, 0xe862, 0xe83e, 0xea93];

/** The taskbar's battery glyph for a charge of `percent`, charging or not. */
export const batteryGlyph = (percent: number, charging: boolean) => (charging ? CHARGING : BATTERY)[Math.round(Math.max(0, Math.min(100, percent)) / 10)]!;

/** Hours and minutes of Windows' battery estimate; null without one, or under a minute. */
export function timeLeft(seconds: number | null): { h: number; m: number } | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 60) return null;
  const minutes = Math.round(seconds / 60);
  return { h: Math.floor(minutes / 60), m: minutes % 60 };
}

/** What the power tile names: the power mode, else the active plan (plans that offer no modes). */
export function powerName(mode: PowerMode | null, plans: readonly PowerPlan[]): { mode: PowerMode } | { plan: string } | null {
  if (mode) return { mode };
  const active = plans.find((p) => p.active);
  return active ? { plan: active.name } : null;
}

/**
 * The tray's hidden icons that it still hosts, as hosted now (a new picture, a new tip): an icon
 * the tray let go of, or that its app hid, is no longer listed.
 */
export function backgroundIcons(hidden: readonly TrayIcon[], hosted: readonly TrayIcon[]): TrayIcon[] {
  const live = new Map(hosted.map((icon) => [icon.key, icon]));
  return hidden.flatMap((icon) => {
    const now = live.get(icon.key);
    return now && !now.hidden && now.image ? [now] : [];
  });
}

// ---------- the first page as the user set it (panels/options.ts) ----------

/** What this PC has for the items that need hardware, as the services read it; null while not read. */
export interface QuickHardware {
  bluetooth: boolean | null;
  brightness: boolean | null;
  audio: boolean | null;
  microphone: boolean | null;
  dnd: boolean | null;
  battery: boolean | null;
}

const NEEDS: Readonly<Record<string, keyof QuickHardware>> = {
  "tiles:bluetooth": "bluetooth",
  "sliders:brightness": "brightness",
  "sliders:volume": "audio",
  "actions:micMute": "microphone",
  "actions:dnd": "dnd",
  "footer:battery": "battery",
};

/**
 * Whether item `item` of list `list` works on this PC: true when it needs nothing or its hardware is
 * there, false once its service said it is not, null while not read. The panel draws an item only
 * when true; the settings page says "not available" only when false.
 */
export function itemWorks(list: string, item: string, hw: QuickHardware): boolean | null {
  const need = NEEDS[`${list}:${item}`];
  return need ? hw[need] : true;
}

/** `items` in rows of at most `columns`, as even as they go, the longer rows first (7 in 4: 4 + 3). */
export function balancedRows<T>(items: readonly T[], columns: number): T[][] {
  if (!items.length) return [];
  const rows = Math.ceil(items.length / Math.max(1, Math.floor(columns)));
  const base = Math.floor(items.length / rows);
  const longer = items.length % rows;
  const out: T[][] = [];
  let at = 0;
  for (let r = 0; r < rows; r++) {
    const size = base + (r < longer ? 1 : 0);
    out.push(items.slice(at, (at += size)));
  }
  return out;
}

export type FooterCell = "battery" | "lock" | "settings" | "power" | "customise";

/**
 * The footer's row: the user's items in their order (the battery only with one; the privacy line
 * goes above the row), and the Customise button before the first button, else last.
 */
export function footerRow(items: readonly string[], hasBattery: boolean): FooterCell[] {
  const cells = items.filter((i): i is FooterCell => i === "lock" || i === "settings" || i === "power" || (i === "battery" && hasBattery));
  const at = cells.findIndex((c) => c !== "battery");
  cells.splice(at < 0 ? cells.length : at, 0, "customise");
  return cells;
}

export type MainPoller = "status" | "radios" | "devices" | "brightness" | "theme" | "quiet" | "power" | "mic" | "privacy";

/**
 * What the first page polls for the items the user shows (those of the blocks shown), whether or not
 * this PC turns out to have them: an item that needs hardware is only known to work once its poller
 * answered. Nothing for what is off.
 */
export function mainPollers(shown: { tiles: readonly string[]; sliders: readonly string[]; actions: readonly string[]; footer: readonly string[] }): Set<MainPoller> {
  const out = new Set<MainPoller>();
  const has = (list: readonly string[], ...items: string[]) => items.some((i) => list.includes(i));
  if (has(shown.tiles, "network", "sound") || has(shown.sliders, "volume") || has(shown.footer, "battery")) out.add("status");
  if (has(shown.tiles, "network", "bluetooth")) out.add("radios");
  if (has(shown.tiles, "bluetooth")) out.add("devices");
  if (has(shown.tiles, "power")) out.add("power");
  if (has(shown.sliders, "brightness")) out.add("brightness");
  if (has(shown.actions, "darkMode")) out.add("theme");
  if (has(shown.actions, "dnd")) out.add("quiet");
  if (has(shown.actions, "micMute")) out.add("mic");
  if (has(shown.footer, "privacy")) out.add("privacy");
  return out;
}
