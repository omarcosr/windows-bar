import { mock } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { BunFfiBridge, Text } from "@tarve/core";
import type { NativeEvent } from "@tarve/core/protocol";
import type { PanelSpec } from "../src/menu/panel";

/**
 * The four panels for a test that draws them (PanelSurface in a window of its own), with demo data:
 * every service they reach is the test's own, noting what reached it in `acted`, so nothing
 * restarts, shuts down, sleeps, signs out, locks, ends a program, forgets or joins a network, or
 * changes a volume or a track. Load it before any of the panels' modules.
 */

export const errors: string[] = [];
/** What reached a service or another window, in order. */
export const acted: string[] = [];
/** What Windows answers a restart or shutdown asked (`others`: past other accounts signed in); none starts here, whatever it answers. */
export const answer = { session: (_others: boolean): "started" | "failed" | "othersSignedIn" => "failed" };

/**
 * Tarve's own bridge to the native side, which also hands the test what assistive technology sends
 * (UI Automation's Invoke is a click with no pointer detail; a slider's steps are accessibleAction):
 * `assistive` delivers it as the native side would, to the nodes as last drawn.
 */
export const bridge = new BunFfiBridge();
let deliver: ((event: NativeEvent) => void) | undefined;
const start = bridge.start.bind(bridge);
bridge.start = (document, onEvent) => {
  deliver = onEvent;
  start(document, onEvent);
};
export const assistive = (event: { type: "click"; id: string } | { type: "accessibleAction"; id: string; node: string; action: "increment" | "decrement" | "setValue"; value?: number }) => deliver!(event as NativeEvent);

export const note =
  (name: string, result?: unknown) =>
  (...args: unknown[]) => (acted.push(`${name}(${args.map((a) => JSON.stringify(a) ?? "").join(", ")})`), result);

/** A captured picture (8-bit RGB or RGBA PNG, as Tarve writes them): the colour at device pixel (x, y). */
export function readPng(path: string) {
  const png = readFileSync(path);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const bpp = png[25] === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * bpp;
  const rows: Uint8Array[] = [];
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)]!;
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const prev = rows[row - 1] ?? new Uint8Array(stride);
    const out = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      out[i] = (line[i]! + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!) & 255;
    }
    rows.push(out);
  }
  return { width, height, at: (x: number, y: number) => [...rows[y]!.subarray(x * bpp, x * bpp + 3)] };
}

/** The page a test covers the one it leaves with: a line of text, nothing to press. */
export const LEFT = "left";
export const coverPage = (panel: typeof import("../src/menu/panel"), spec: PanelSpec): PanelSpec => ({ ...spec, View: () => (panel.panelPage() === LEFT ? <Text>left</Text> : spec.View()) });

export type PanelWalk = { id: "processor" | "disks" | "quick" | "home"; first: string; path: string[]; setup?: () => void };
/** Every page of the four panels as the user reaches it (a path from its first page), with what it shows set up (`quick`: Quick Settings' own state). */
export const panelWalks = (quick: Record<string, unknown>): PanelWalk[] => [
  { id: "processor", first: "main", path: ["process", "confirm"] },
  { id: "disks", first: "main", path: [] },
  { id: "quick", first: "main", path: ["wifi"], setup: () => Object.assign(quick, { picked: "Vizinho_502", asking: true, typed: true, passwordOk: true }) },
  { id: "quick", first: "main", path: ["wifi"], setup: () => Object.assign(quick, { picked: "Casa 2.4G", asking: false }) },
  { id: "quick", first: "main", path: ["wifi", "forget"], setup: () => Object.assign(quick, { forgetting: "Casa 2.4G" }) },
  { id: "quick", first: "main", path: ["bluetooth"] },
  { id: "quick", first: "main", path: ["sound"] },
  { id: "quick", first: "main", path: ["power"] },
  { id: "quick", first: "main", path: ["session", "restart"] },
  { id: "quick", first: "main", path: ["session", "shutdown"] },
  { id: "quick", first: "main", path: ["session", "restartOthers"] },
  { id: "quick", first: "main", path: ["session", "shutdownOthers"] },
  { id: "home", first: "home", path: ["calendar"] },
  { id: "home", first: "home", path: ["players"] },
  { id: "home", first: "home", path: ["output"] },
  { id: "home", first: "calendar", path: ["home"] },
];

/** `running`: each program shown runs, as a sample would find it (its page offers End task). */
export async function loadPanels(options: { running?: boolean } = {}) {
  const mocked = async (path: string, own: Record<string, unknown>) => {
    const real = await import(path);
    mock.module(path, () => ({ ...real, ...own }));
  };
  const no = Promise.resolve(false);
  const ends = (name: string) => (others?: boolean) => (note(name)(others), answer.session(!!others));
  await mocked("../src/native/desktop", { restart: ends("restart"), shutDown: ends("shutDown"), signOut: note("signOut"), sleep: note("sleep"), openUri: note("openUri", no), openNotificationCenter: note("openNotificationCenter") });
  await mocked("../src/services/session", { restart: ends("restart"), shutDown: ends("shutDown"), signOut: note("signOut"), sleep: note("sleep"), lock: note("lock", false), openCast: note("openCast", no), openScreenSnip: note("openScreenSnip", no) });
  await mocked("../src/services/radios", {
    setWifi: note("setWifi", no),
    setBluetooth: note("setBluetooth", no),
    joinNetwork: note("joinNetwork", Promise.resolve("failed")),
    leaveNetwork: note("leaveNetwork", no),
    forgetNetwork: note("forgetNetwork", no),
    connectDevice: note("connectDevice", Promise.resolve("failed")),
    disconnectDevice: note("disconnectDevice", Promise.resolve("failed")),
  });
  await mocked("../src/services/audio-mixer", { selectOutput: note("selectOutput", no), setSessionVolume: note("setSessionVolume", no), setSessionMuted: note("setSessionMuted", no) });
  await mocked("../src/services/power-mode", { setPowerMode: note("setPowerMode", no), setPowerPlan: note("setPowerPlan", no) });
  await mocked("../src/services/status", { changeVolume: note("changeVolume"), toggleMute: note("toggleMute") });
  await mocked("../src/services/actions-state", { changeBrightness: note("changeBrightness"), toggleMicMute: note("toggleMicMute"), toggleTheme: note("toggleTheme") });
  await mocked("../src/services/quiet", { setDnd: note("setDnd", no) });
  await mocked("../src/services/windows", { launch: note("launch"), openFileLocation: note("openFileLocation") });
  const running = (name: string) => ({ name, pids: [4000, 4001], path: `C:\\Program Files\\${name}\\${name}.exe`, count: 2, cpu: 4.2, ram: 300 * 1024 ** 2, protected: false, own: false });
  await mocked("../src/services/hardware-perf", { endProcessGroup: note("endProcessGroup", { ended: 0, gone: 0, failed: 0 }), ...(options.running ? { processInfo: running } : {}) });
  await mocked("../src/services/notifications", { dismissNotification: note("dismissNotification", no), clearNotifications: note("clearNotifications", no), openNotification: note("openNotification", no) });
  await mocked("../src/services/media", {
    useMedia: () => () => {},
    refreshSeekable: () => {},
    seekMedia: note("seekMedia", no),
    mediaControls: { playPause: note("playPause"), next: note("next"), previous: note("previous") },
    openPlayer: note("openPlayer"),
    selectSource: note("selectSource"),
  });
  await mocked("../src/widgets/builtin/tray", { leftClickTrayIcon: note("leftClickTrayIcon"), rightClickTrayIcon: note("rightClickTrayIcon") });
  await mocked("../src/menu/color-picker", { pickColor: note("pickColor", Promise.resolve(null)) });
  await mocked("../src/dock/widget-menu", { openBarSettings: note("openBarSettings") });
  // The system's uptime (the processor panel's): fixed, so a minute turning between two looks at a page changes nothing.
  await mocked("node:os", { uptime: () => 5 * 86_400 + 3 * 3_600 });
  const hoverTip = await import("../src/menu/hover-tip");
  mock.module("../src/menu/hover-tip", () => ({ ...hoverTip, hoverTipAt: () => {} }));
  const notifications = await import("../src/services/notifications");
  notifications.notificationsPoller.acquire = () => () => {};
  const panel = await import("../src/menu/panel");
  // Customise as the settings window hands it over (gallery/Panels.tsx): the panel gives way, then the settings open (here, only noted).
  const { setPanelSettingsOpener } = await import("../src/panels/options");
  setPanelSettingsOpener((id) => {
    void panel.closePanel();
    note("openPanelSettings")(id);
  });
  const { barTheme } = await import("../src/menu/popup");
  const { processorPanel, processorState } = await import("../src/panels/processor");
  const { disksPanel } = await import("../src/panels/disks");
  const { quickPanel } = await import("../src/panels/quick");
  const { quick, quickRuntime } = await import("../src/panels/quick-pages");
  const { Pressable } = await import("../src/menu/page-controls");
  const { homePanel, homeHarness } = await import("../src/panels/home");
  const demo = await import("./panel-demo");
  const { demoQuick } = await import("./quick-demo");
  quickRuntime.live = false;
  homeHarness.dndSource.hold = () => () => {};
  Object.assign(homeHarness.actionCenter, { dismiss: note("dismiss", no), clear: note("clear", no), open: note("open", no) });
  demo.demoSystem();
  demo.demoProcesses();
  demo.demoDisks();
  demoQuick(mkdtempSync(join(process.env.TEMP ?? ".", "panels-")));
  // No program's icon, which comes in its own time: what each page shows is the same from one run to the next.
  const { processDetail } = await import("../src/services/hardware-perf");
  const { mixer } = await import("../src/services/audio-mixer");
  for (const list of [processDetail.topCpu, processDetail.topRam, mixer.sessions]) for (const item of list) item.path = "";
  processorState.selected = "chrome";
  const items = ["Mail", "Teams"].map((app, i) => ({ id: 3000 + i, app, aumid: app, title: `Message ${i + 1}`, body: "Short text.", at: Date.now() - (i + 1) * 60_000, icon: "" }));
  Object.assign(notifications.notifications, { status: "ok", items, count: items.length });
  const { media, mediaSeek } = await import("../src/services/media");
  const track = { appId: "Player", title: "Midnight City", artist: "M83", playing: false, current: true };
  const other = { appId: "Radio", title: "Morning", artist: "", playing: false, current: false };
  Object.assign(media, { active: true, title: track.title, artist: track.artist, album: "", app: track.appId, playing: false, position: 74, duration: 200, sampledAt: Date.now(), art: "", sources: [track, other] });
  Object.assign(mediaSeek, { app: track.appId, title: track.title, enabled: true });
  // The players' names as Start lists them, read off the thread: in before any page shows them, so each run shows the same.
  const { startNames } = await import("../src/services/shell-worker");
  await Promise.all(media.sources.map((s) => startNames.wait(s.appId)));
  const specs = { processor: demo.still(processorPanel), disks: demo.still(disksPanel), quick: quickPanel, home: demo.still(homePanel) };
  return { panel, barTheme, specs, quick, Pressable, processorState, processDetail, homeHarness };
}
