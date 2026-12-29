import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { Window, createApp, toRaw, type AppHandle } from "@tarve/core";
import type { RadioStates, WifiEntry, WifiStatus } from "../src/native/radios";
import { ownProcess } from "./own-process";
import { errors, loadPanels } from "./panel-harness";

/**
 * The Wi-Fi page the network tile opens Quick Settings on (hardware-network, toggleQuick(anchor,
 * "wifi")) comes on screen at the height it rests at, on the process's first opening too, through the
 * real popup window (initPanels), placed left of every monitor. The radios, the WLAN service's list and
 * scans and the connection are the test's, not this PC's: one variant per process, each its own first
 * opening, with Wi-Fi on, off, no Wi-Fi adapter, and a list still unknown when the panel opens (the
 * WLAN service answers only once the test lets it).
 */
const VARIANTS = ["on", "off", "noAdapter", "unknown"] as const;
type Variant = (typeof VARIANTS)[number];
const own = ownProcess(import.meta.path, { variants: [...VARIANTS], moves: true });
const variant = process.env.WINDOWSBAR_OWN_VARIANT as Variant;

const user32 = dlopen("user32.dll", { IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 }, GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 } }).symbols;
const dwm = dlopen("dwmapi.dll", { DwmGetWindowAttribute: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } }).symbols;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const entry = (ssid: string, signal: number, connected = false): WifiEntry => ({
  ssid,
  hex: Buffer.from(ssid).toString("hex"),
  signal,
  secured: true,
  auth: 7,
  cipher: 4,
  profile: connected ? ssid : "",
  connected,
  guid: new Uint8Array(16),
});
const NEARBY = [entry("Casa5G", 82, true), entry("Casa_24G", 64), entry("Vizinho_502", 58), entry("NET_2G7F3A", 18)];
const ROWS = NEARBY.map((n) => `qs-net-${n.ssid}`);

/** What each variant's machine has: its radios' switches, what the WLAN service lists and the connection in use. */
const MACHINE: Record<Variant, { radios: RadioStates; list: WifiStatus; entries: WifiEntry[]; network: "wifi" | "ethernet" | "none" }> = {
  on: { radios: { wifi: true, bluetooth: false }, list: "ok", entries: NEARBY, network: "wifi" },
  off: { radios: { wifi: false, bluetooth: false }, list: "off", entries: [], network: "none" },
  noAdapter: { radios: { wifi: null, bluetooth: false }, list: "noAdapter", entries: [], network: "ethernet" },
  unknown: { radios: { wifi: true, bluetooth: false }, list: "ok", entries: NEARBY, network: "wifi" },
};
const machine = MACHINE[variant] ?? MACHINE.on;
/** The list's reads the WLAN service has not answered yet (variant "unknown", until the test lets them go). */
const heldReads: (() => void)[] = [];
let holdingReads = variant === "unknown";

let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let popup: AppHandle;
let quickPanel: import("../src/menu/panel").PanelSpec;
const blurs: string[] = [];
beforeAll(async () => {
  if (!own) return;
  const radiosNative = { ...(await import("../src/native/radios")) };
  mock.module("../src/native/radios", () => ({
    ...radiosNative,
    watchRadios: (onChange: (states: RadioStates) => void) => {
      let open = true;
      setTimeout(() => open && onChange({ ...machine.radios }), 1);
      return { refresh() {}, close: () => void (open = false) };
    },
    readWifiNetworks: () =>
      new Promise<{ status: WifiStatus; entries: WifiEntry[] }>((answer) => {
        const reply = () => answer({ status: machine.list, entries: machine.entries.map((e) => ({ ...e })) });
        if (holdingReads) heldReads.push(reply);
        else setTimeout(reply, 1);
      }),
    // No scan starts: one under way adds its "Searching…" line to the page's header, on every opening alike.
    scanWifi: async () => ({ status: machine.list, scanning: [] }),
    readDevices: async () => [],
    watchDevices: () => () => {},
  }));
  const statusNative = { ...(await import("../src/native/status")) };
  mock.module("../src/native/status", () => ({
    ...statusNative,
    readNetwork: async () => ({ kind: machine.network, internet: machine.network !== "none", signal: machine.network === "wifi" ? 82 : 0, name: machine.network === "wifi" ? "Casa5G" : "" }),
    watchNetwork: () => () => {},
    watchWlanNotifications: () => ({ ready: Promise.resolve(true), close() {} }),
  }));
  // Every store the Wi-Fi page reads as the process has them before anything read: put back once the harness filled them.
  const cold = await Promise.all(
    [import("../src/services/status").then((s) => s.status), import("../src/services/radios").then((s) => s.radios)].map((store) => store.then((s) => [s, structuredClone(toRaw(s))] as const)),
  );
  m = await loadPanels();
  for (const [store, value] of cold) Object.assign(store, structuredClone(value));
  const { quickRuntime, quick } = await import("../src/panels/quick-pages");
  quickRuntime.live = true;
  quick.entered = false;
  ({ quickPanel } = await import("../src/panels/quick"));
  const { DockWindow } = await import("../src/native/dock-window");
  const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
  taskbarPrefs.edge = "bottom";
  const left = user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 4000;
  const place = DockWindow.placePopup.bind(DockWindow);
  DockWindow.placePopup = (width, height, gap, area, center, fallback, past) => place(width, height, gap, { ...area, x: left }, center === null ? null : center - area.x + left, fallback, past);
  app = createApp(() => <Window title="wifi first frame" width={200} height={200} />, { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) });
  await app.ready;
  app.hide();
  popup = await m.panel.initPanels(app);
  popup.onFocusChange((focused, change) => void (focused || blurs.push(change.to ?? "another program's window")));
}, 60_000);
afterAll(() => app?.close());

const hwnd = () => BigInt(popup.nativeHandle() as unknown as number);
const cloaked = new Uint32Array(1);
/** Whether the popup's window is on screen: visible and not cloaked (popup.ts keeps it cloaked until its content is drawn). */
function shown() {
  if (!user32.IsWindowVisible(hwnd())) return false;
  dwm.DwmGetWindowAttribute(hwnd(), 14 /* DWMWA_CLOAKED */, ptr(cloaked), 4);
  return cloaked[0] === 0;
}
const areaHeight = () => {
  const area = m.panel.panelAreaId();
  return popup.layout([area])?.[area]?.borderHeight ?? NaN;
};
/** The network rows drawn now. */
function rows() {
  const boxes = popup.layout(ROWS);
  return ROWS.filter((id) => (boxes?.[id]?.borderHeight ?? 0) > 0).length;
}

/** Every frame the popup draws from now on: whether it is on screen, and the page area's height. */
function record() {
  const frames: { t: number; shown: boolean; area: number }[] = [];
  let on = true;
  let last = -Infinity;
  const tick = (t: number) => {
    if (!on) return;
    popup.requestAnimationFrame(tick);
    if (t - last < 2) return;
    last = t;
    frames.push({ t: performance.now(), shown: shown(), area: areaHeight() });
  };
  popup.requestAnimationFrame(tick);
  return { frames, stop: () => void (on = false) };
}

async function until<T>(get: () => T | undefined, ms: number): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (let got = get(); performance.now() < end; got = get()) {
    if (got !== undefined) return got;
    await sleep(4);
  }
  return get();
}

/** Opens Quick Settings on its Wi-Fi page and closes it: the area's height on its first frame on screen, lowest, highest and settled, and the rows drawn on that first frame; `during` runs once it settled. */
async function opening(name: string, during?: () => Promise<unknown>) {
  const blurred = blurs.length;
  const seen = record();
  void m.panel.openPanel(quickPanel, "", { page: "wifi" });
  const first = await until(() => seen.frames.find((f) => f.shown), 3000);
  const drawn = rows();
  await sleep(1200);
  const rest = areaHeight();
  const closed = m.panel.panelOpen(quickPanel.id) ? {} : { closed: blurs.length > blurred ? `by a blur: the focus went to ${blurs.slice(blurred).join(", ")}` : "by itself" };
  seen.stop();
  const onScreen = seen.frames.filter((f) => f.shown).map((f) => Math.round(f.area));
  const after = await during?.();
  await m.panel.closePanel();
  await sleep(400);
  return { name, first: first ? Math.round(first.area) : "never on screen", rest: Math.round(rest), low: Math.min(...onScreen), high: Math.max(...onScreen), rows: drawn, after: after ?? null, ...closed };
}

test.if(own)(`the network tile's Wi-Fi page comes on screen at the height it rests at (${variant})`, async () => {
  const { prepareQuick } = await import("../src/panels/quick");
  // The bar starts with the network tile, whose click opens Quick Settings on its Wi-Fi page.
  prepareQuick(() => [{ id: "network-1", type: "hardware-network", config: {} }]);
  await sleep(500);
  const runs = [
    await opening("first opening", async () => {
      if (!holdingReads) return undefined;
      // The WLAN service answers once the page has settled: the list comes, and the height moves to it.
      const before = areaHeight();
      const seen = record();
      holdingReads = false;
      for (const reply of heldReads.splice(0)) reply();
      await sleep(1200);
      seen.stop();
      const heights = seen.frames.map((f) => Math.round(f.area));
      const settled = Math.round(areaHeight());
      return { grew: settled > before, between: heights.some((h) => h > before && h < settled), rows: rows() };
    }),
    await opening("reopened"),
  ];
  console.log(JSON.stringify({ variant, runs }));
  const wrong = runs.filter((r) => r.first !== r.rest || r.low !== r.rest || r.high !== r.rest || "closed" in r);
  expect(wrong).toEqual([]);
  const listed = machine.list === "ok" ? NEARBY.length : 0;
  // No network is drawn that the WLAN service has not listed; once listed, each from the first frame.
  expect(runs.map((r) => r.rows)).toEqual(variant === "unknown" ? [0, listed] : [listed, listed]);
  if (variant === "unknown") expect(runs[0]!.after).toEqual({ grew: true, between: true, rows: listed });
  expect(errors).toEqual([]);
}, 60_000);
