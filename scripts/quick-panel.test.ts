import { expect, test } from "bun:test";
import type { BluetoothDevice, WifiNetwork } from "../src/native/radios";
import type { TrayIcon } from "../src/services/taskbar-host";
import {
  backgroundIcons,
  balancedRows,
  batteryGlyph,
  deviceButton,
  deviceFailureText,
  devicePageError,
  footerRow,
  itemWorks,
  joinStep,
  keyClickAnchor,
  mainPollers,
  mixerMove,
  networkActions,
  networkTileKind,
  passwordFits,
  powerName,
  sendsKey,
  signalBars,
  sortDevices,
  sortNetworks,
  timeLeft,
  wifiGlyph,
} from "../src/panels/quick-logic";

const net = (ssid: string, signal: number, extra: Partial<WifiNetwork> = {}): WifiNetwork => ({ ssid, signal, secured: true, known: false, connected: false, ...extra });

test("networks list the connected one first, then the strongest, then by name", () => {
  const list = [net("Café", 40), net("Casa", 30, { connected: true }), net("Vizinho", 90), net("Alpha", 40)];
  expect(sortNetworks(list).map((n) => n.ssid)).toEqual(["Casa", "Vizinho", "Alpha", "Café"]);
  // The store's list is left as it was.
  expect(list[0]!.ssid).toBe("Café");
});

test("signal quality falls in the taskbar's four steps and glyphs", () => {
  expect([0, 24, 25, 49, 50, 74, 75, 100].map(signalBars)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  expect(wifiGlyph(10)).toBe(0xe872);
  expect(wifiGlyph(100)).toBe(0xe701);
});

test("the network tile is Wi-Fi with a radio, the cable without one, and holds Wi-Fi until the radios are read", () => {
  expect(networkTileKind(true, true, "ethernet")).toBe("wifi");
  expect(networkTileKind(false, true, "none")).toBe("wifi");
  expect(networkTileKind(null, true, "ethernet")).toBe("wired");
  expect(networkTileKind(null, true, "wifi")).toBe("wired");
  expect(networkTileKind(null, false, "wifi")).toBe("wifi");
  expect(networkTileKind(null, false, "ethernet")).toBe("wired");
});

test("a network's row offers what fits it", () => {
  expect(networkActions(net("New", 80))).toEqual({ connect: true, password: true, disconnect: false, forget: false });
  expect(networkActions(net("Saved", 80, { known: true }))).toEqual({ connect: true, password: false, disconnect: false, forget: true });
  expect(networkActions(net("Open", 80, { secured: false }))).toEqual({ connect: true, password: false, disconnect: false, forget: false });
  expect(networkActions(net("Here", 80, { known: true, connected: true }))).toEqual({ connect: false, password: false, disconnect: true, forget: true });
});

test("the typed key goes with the join whenever the row shows the password form", () => {
  // A new secured network shows the form at once: its first password is sent, not thrown away.
  expect(sendsKey(net("New", 80), false)).toBe(true);
  // A saved or open network joins without one, until Windows asks for it.
  expect(sendsKey(net("Saved", 80, { known: true }), false)).toBe(false);
  expect(sendsKey(net("Saved", 80, { known: true }), true)).toBe(true);
  expect(sendsKey(net("Open", 80, { secured: false }), false)).toBe(false);
});

test("a join's answer acts on its own row only; a failure keeps what was typed for another try", () => {
  expect(joinStep("password", "Casa", "Casa")).toBe("ask");
  expect(joinStep("ok", "Casa", "Casa")).toBe("done");
  expect(joinStep("failed", "Casa", "Casa")).toBe("retry");
  // Another network (or none) picked meanwhile: its entry is left alone.
  for (const result of ["ok", "password", "failed"] as const) {
    expect(joinStep(result, "Casa", "Vizinho")).toBe("moved");
    expect(joinStep(result, "Casa", "")).toBe("moved");
  }
});

test("a background icon activated from the keyboard anchors at its centre; a pointer click at the pointer", () => {
  const box = { x: 100, y: 200, width: 57, height: 57 };
  expect(keyClickAnchor(0, box)).toEqual({ x: 129, y: 229 });
  expect(keyClickAnchor(1, box)).toBeUndefined();
  expect(keyClickAnchor(2, box)).toBeUndefined();
  expect(keyClickAnchor(0, null)).toBeUndefined();
});

test("a WPA-Personal key is 8 to 63 characters or 64 hex digits", () => {
  expect(passwordFits("1234567")).toBe(false);
  expect(passwordFits("12345678")).toBe(true);
  expect(passwordFits("x".repeat(63))).toBe(true);
  expect(passwordFits("x".repeat(64))).toBe(false);
  expect(passwordFits("ab".repeat(32))).toBe(true);
});

test("devices list the connected first, then by name", () => {
  const dev = (name: string, connected: boolean): BluetoothDevice => ({ id: name, name, connected, kind: "audio" });
  expect(sortDevices([dev("Mouse", false), dev("Fones", true), dev("Alto", false)]).map((d) => d.name)).toEqual(["Fones", "Alto", "Mouse"]);
});

test("raising a muted app's slider unmutes it; lowering or moving an unmuted one does not", () => {
  expect(mixerMove({ volume: 30, muted: true }, 45)).toEqual({ volume: 45, unmute: true });
  expect(mixerMove({ volume: 30, muted: true }, 20)).toEqual({ volume: 20, unmute: false });
  expect(mixerMove({ volume: 30, muted: false }, 80)).toEqual({ volume: 80, unmute: false });
});

test("the battery's time left in hours and minutes, none without an estimate", () => {
  expect(timeLeft(null)).toBeNull();
  expect(timeLeft(30)).toBeNull();
  expect(timeLeft(45 * 60)).toEqual({ h: 0, m: 45 });
  expect(timeLeft(2 * 3600 + 14 * 60 + 40)).toEqual({ h: 2, m: 15 });
});

test("the power tile names the mode, else the active plan", () => {
  const plans = [
    { id: "a", name: "Balanced", active: false },
    { id: "b", name: "Ultimate Performance", active: true },
  ];
  expect(powerName("performance", plans)).toEqual({ mode: "performance" });
  expect(powerName(null, plans)).toEqual({ plan: "Ultimate Performance" });
  expect(powerName(null, [])).toBeNull();
});

test("the background icons are the tray's hidden ones it still hosts, as hosted now", () => {
  const icon = (key: string, extra: Partial<TrayIcon> = {}): TrayIcon => ({
    key,
    hwnd: 1,
    uid: 1,
    guid: "",
    callback: 1,
    version: 4,
    versionKnown: true,
    tip: key,
    image: `${key}.png`,
    hidden: false,
    exe: "",
    promoted: false,
    showTip: true,
    ...extra,
  });
  const hidden = [icon("a"), icon("b"), icon("c"), icon("d")];
  const hosted = [icon("a", { image: "a2.png" }), icon("b", { hidden: true }), icon("d", { image: "" }), icon("e")];
  expect(backgroundIcons(hidden, hosted).map((i) => [i.key, i.image])).toEqual([["a", "a2.png"]]);
  expect(backgroundIcons(hidden, [])).toEqual([]);
});

test("battery glyphs step by ten, charging or not", () => {
  expect(batteryGlyph(0, false)).toBe(0xe850);
  expect(batteryGlyph(54, false)).toBe(0xe855);
  expect(batteryGlyph(100, false)).toBe(0xe83f);
  expect(batteryGlyph(100, true)).toBe(0xea93);
  expect(batteryGlyph(140, true)).toBe(0xea93);
});

test("a device's button keeps the direction clicked while busy, even as the device flips, and takes no second request", () => {
  const connecting = { id: "hp", connect: true };
  // The connect succeeds: the device reads connected before the answer comes.
  expect(deviceButton(false, "hp", connecting)).toEqual({ label: "connecting", disabled: true });
  expect(deviceButton(true, "hp", connecting)).toEqual({ label: "connecting", disabled: true });
  const disconnecting = { id: "hp", connect: false };
  expect(deviceButton(false, "hp", disconnecting)).toEqual({ label: "disconnecting", disabled: true });
  // The other rows wait; once answered, the row follows the device again.
  expect(deviceButton(false, "kb", connecting)).toEqual({ label: "connect", disabled: true });
  expect(deviceButton(true, "hp", null)).toEqual({ label: "disconnect", disabled: false });
  expect(deviceButton(false, "hp", null)).toEqual({ label: "connect", disabled: false });
});

test("a device's failure shows on its own row while it is the page's error, and not twice", () => {
  const failure = { id: "hp", text: "WH-1000XM5 didn't answer." };
  expect(deviceFailureText("hp", failure, failure.text)).toBe(failure.text);
  expect(deviceFailureText("kb", failure, failure.text)).toBe("");
  expect(devicePageError(failure, failure.text)).toBe("");
  // A later error (or none) belongs to the page.
  expect(deviceFailureText("hp", failure, "Bluetooth did not turn on.")).toBe("");
  expect(devicePageError(failure, "Bluetooth did not turn on.")).toBe("Bluetooth did not turn on.");
  expect(deviceFailureText("hp", failure, "")).toBe("");
  expect(devicePageError(null, "x")).toBe("x");
  expect(devicePageError(null, "")).toBe("");
});

test("rows are as even as they go, never wider than the columns chosen, the longer first", () => {
  const sizes = (n: number, columns: number) => balancedRows(Array.from({ length: n }, (_, i) => i), columns).map((r) => r.length);
  expect(sizes(4, 3)).toEqual([2, 2]);
  expect(sizes(5, 3)).toEqual([3, 2]);
  expect(sizes(7, 4)).toEqual([4, 3]);
  expect(sizes(6, 4)).toEqual([3, 3]);
  expect(sizes(6, 3)).toEqual([3, 3]);
  expect(sizes(5, 2)).toEqual([2, 2, 1]);
  expect(sizes(3, 2)).toEqual([2, 1]);
  expect(sizes(1, 4)).toEqual([1]);
  expect(sizes(0, 3)).toEqual([]);
  // The items keep the user's order across the rows.
  expect(balancedRows(["a", "b", "c", "d", "e"], 3)).toEqual([["a", "b", "c"], ["d", "e"]]);
});

test("an item that needs hardware works once its service found it, not while unread, never without", () => {
  const hw = { bluetooth: true, brightness: null, audio: true, microphone: false, dnd: true, battery: false };
  expect(itemWorks("tiles", "bluetooth", hw)).toBe(true);
  expect(itemWorks("sliders", "brightness", hw)).toBeNull();
  expect(itemWorks("actions", "micMute", hw)).toBe(false);
  expect(itemWorks("footer", "battery", hw)).toBe(false);
  // Nothing needed: always.
  for (const [list, item] of [["tiles", "network"], ["tiles", "power"], ["actions", "cast"], ["footer", "lock"]] as const) expect(itemWorks(list, item, hw)).toBe(true);
});

test("the footer's row keeps the user's order, the battery only with one, and Customise always in it", () => {
  expect(footerRow(["battery", "privacy", "lock", "settings", "power"], true)).toEqual(["battery", "customise", "lock", "settings", "power"]);
  expect(footerRow(["battery", "privacy", "lock", "settings", "power"], false)).toEqual(["customise", "lock", "settings", "power"]);
  expect(footerRow(["power", "battery", "lock"], true)).toEqual(["customise", "power", "battery", "lock"]);
  // Every item off, or only the privacy line: Customise alone.
  expect(footerRow([], true)).toEqual(["customise"]);
  expect(footerRow(["privacy"], true)).toEqual(["customise"]);
  expect(footerRow(["battery"], true)).toEqual(["battery", "customise"]);
});

test("the first page polls only for what the user shows", () => {
  const none = { tiles: [], sliders: [], actions: [], footer: [] };
  expect([...mainPollers(none)]).toEqual([]);
  expect([...mainPollers({ ...none, tiles: ["network", "bluetooth", "sound", "power"], sliders: ["brightness", "volume"], actions: ["dnd", "darkMode", "micMute", "screenshot", "colorPicker", "cast"], footer: ["battery", "privacy", "lock", "settings", "power"] })].sort()).toEqual(
    ["brightness", "devices", "mic", "power", "privacy", "quiet", "radios", "status", "theme"],
  );
  // A hidden brightness slider, microphone or privacy line costs nothing; actions that need no service poll nothing.
  expect([...mainPollers({ ...none, sliders: ["volume"], actions: ["screenshot", "colorPicker", "cast"], footer: ["lock", "power"] })]).toEqual(["status"]);
  expect([...mainPollers({ ...none, tiles: ["bluetooth"] })].sort()).toEqual(["devices", "radios"]);
  expect([...mainPollers({ ...none, footer: ["battery"] })]).toEqual(["status"]);
});
