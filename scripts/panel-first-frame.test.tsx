import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { Window, createApp, toRaw, type AppHandle } from "@tarve/core";
import { ownProcess } from "./own-process";
import { errors, loadPanels } from "./panel-harness";

/**
 * Every panel comes on screen at the height it rests at: the page area's height on the first frame
 * the popup shows (visible and uncloaked) is its height once the entrance has settled, on the first
 * opening of the process and on reopenings. Through the real popup window (initPanels), placed left
 * of every monitor. Processor, Disks and Quick Settings hold their own pollers (they read this PC,
 * starting empty as at the bar's start); Home's toasts come through the real notification service,
 * whose worker is the test's: it lists made-up toasts and answers a read asked as a panel opens only
 * once that panel is on screen (a read still under way as it comes); its folder watch fires only when
 * the test says Windows wrote. Nothing reads this PC's notifications.
 */
const own = ownProcess(import.meta.path);
const user32 = dlopen("user32.dll", {
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
}).symbols;
const dwm = dlopen("dwmapi.dll", { DwmGetWindowAttribute: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } }).symbols;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** How long the test's brightness device takes to answer: well past a panel's first frame (~30 ms after the click). */
const BRIGHTNESS_MS = 150;

type Spec = import("../src/menu/panel").PanelSpec;
type Toast = { id: number; app: string; aumid: string; title: string; body: string; at: number; icon: string };

/** What Action Center holds: the toasts the test's worker lists. */
const center: Toast[] = [];
const toast = (id: number, app: string): Toast => ({ id, app, aumid: app, title: `Message ${id}`, body: "Short text.", at: Date.now() - 60_000, icon: process.execPath });
/** Replies to reads asked while a panel opens, let go once it is on screen; and to removals, while the test holds them. */
const held: (() => void)[] = [];
const heldRemovals: (() => void)[] = [];
let holding = false;
let holdingRemovals = false;
/** What the listener answers: "denied" once the leave to read notifications is gone. */
let access: "ok" | "denied" = "ok";
/** The consent store's leave (native/privacy.ts notificationConsent), the user's and the machine's. */
let consent = "Allow|Allow";
/** The watches' callbacks: Windows wrote its notifications folder; the consent store changed. */
const writes: (() => void)[] = [];
const consentWrites: (() => void)[] = [];

class TestWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  unref() {}
  terminate() {}
  postMessage(request: { seq: number; op: string }) {
    const value =
      request.op === "list"
        ? access === "ok"
          ? { status: "ok", items: center.map((t) => ({ ...t })), targets: center.map((t) => [t.id, { app: t.aumid, protocol: "", launchArgs: "" }]) }
          : { status: access, items: [], targets: [] }
        : request.op === "checkIds" || request.op === "remove";
    const reply = () => this.onmessage?.({ data: { seq: request.seq, value } });
    if (holding && request.op === "list") held.push(reply);
    else if (holdingRemovals && request.op === "remove") heldRemovals.push(reply);
    else setTimeout(reply, 1);
  }
}

/** The notification service's worker once made: the test's. */
let made: TestWorker | null = null;
/** The source of the service's worker (services/notifications.ts startWorker), by the line only it has: its blobs and their URLs. */
const SERVICE_SOURCE = "core.serve({ ...bunFfi, openReadonly });";
const serviceBlobs = new WeakSet<Blob>();
const serviceUrls = new Set<string>();

/** The service's worker is the test's (it never throws, or the service would read on its own thread); every other worker is real. */
function takeTheServicesWorker() {
  const RealBlob = globalThis.Blob;
  const RealWorker = globalThis.Worker;
  const createObjectURL = URL.createObjectURL.bind(URL);
  globalThis.Blob = new Proxy(RealBlob, {
    construct(target, args: [unknown[]?, BlobPropertyBag?]) {
      const blob = Reflect.construct(target, args) as Blob;
      if (args[0]?.some((part) => typeof part === "string" && part.includes(SERVICE_SOURCE))) serviceBlobs.add(blob);
      return blob;
    },
  });
  URL.createObjectURL = (blob: Blob) => {
    const url = createObjectURL(blob);
    if (serviceBlobs.has(blob)) serviceUrls.add(url);
    return url;
  };
  (globalThis as Record<string, unknown>).Worker = class {
    constructor(url: string | URL, options?: WorkerOptions) {
      if (!serviceUrls.has(String(url))) return new RealWorker(url, options);
      return (made = new TestWorker());
    }
  };
}

let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let popup: AppHandle;
let specs: Record<string, Spec>;
let service: typeof import("../src/services/notifications");
/** The service's own dismissal, as the harness had none of its own yet. */
let dismiss: typeof import("../src/services/notifications").dismissNotification;
let config: typeof import("../src/config").config;
/** As the bar saves a change (addWidget, a tile's setting): to the test's own APPDATA. */
let saveConfig: typeof import("../src/config").saveConfig;
let prepareHome: typeof import("../src/panels/home").prepareHome;
let prepareQuick: typeof import("../src/panels/quick").prepareQuick;
let prepareDisks: typeof import("../src/panels/disks").prepareDisks;
/** Where the focus went each time the popup's window lost it (a blur closes the panel). */
const blurs: string[] = [];
beforeAll(async () => {
  if (!own) return;
  takeTheServicesWorker();
  // Should the service read on its own thread anyway, it finds no database: nothing of this PC's notifications is read.
  const sqlite = { ...(await import("../src/runtime/sqlite")) };
  mock.module("../src/runtime/sqlite", () => ({
    ...sqlite,
    openReadonly: async (path: string) => {
      if (/notifications/i.test(path)) throw new Error("this PC's notifications are never read here");
      return sqlite.openReadonly(path);
    },
  }));
  // Copied before the mocks take their place: the mock's own exports would lead back to it.
  const shellEvents = { ...(await import("../src/native/shell-events")) };
  mock.module("../src/native/shell-events", () => ({
    ...shellEvents,
    onWatchChange: (ids: Parameters<typeof shellEvents.onWatchChange>[0], fn: () => void, settle?: number) =>
      ids.includes("notifications") ? (writes.push(fn), () => void writes.splice(writes.indexOf(fn), 1)) : ids.includes("consentStore") ? (consentWrites.push(fn), () => void consentWrites.splice(consentWrites.indexOf(fn), 1)) : shellEvents.onWatchChange(ids, fn, settle),
  }));
  const privacyNative = { ...(await import("../src/native/privacy")) };
  mock.module("../src/native/privacy", () => ({ ...privacyNative, notificationConsent: () => consent }));
  // A brightness device that answers late (a monitor over DDC/CI takes tens of ms, more when busy): the test's, not this PC's.
  const actionsNative = { ...(await import("../src/native/actions-native")) };
  mock.module("../src/native/actions-native", () => ({ ...actionsNative, readBrightness: () => sleep(BRIGHTNESS_MS).then(() => ({ source: "panel" as const, level: 40 })) }));
  service = await import("../src/services/notifications");
  const acquire = service.notificationsPoller.acquire;
  dismiss = service.dismissNotification;
  // Every store the panels read as the process has them before anything read: put back once the harness filled them.
  const cold = await Promise.all(
    [
      import("../src/services/status").then((s) => s.status),
      import("../src/services/actions-state").then((s) => s.actions),
      import("../src/services/quiet").then((s) => s.quiet),
      import("../src/services/radios").then((s) => s.radios),
      import("../src/services/power-mode").then((s) => s.power),
      import("../src/services/audio-mixer").then((s) => s.mixer),
      import("../src/services/privacy").then((s) => s.privacy),
      import("../src/services/hardware-perf").then((s) => s.processDetail),
      import("../src/services/hardware-perf").then((s) => s.disks),
    ].map((store) => store.then((s) => [s, structuredClone(toRaw(s))] as const)),
  );
  m = await loadPanels({ running: true });
  ({ config, saveConfig } = await import("../src/config"));
  for (const [store, value] of cold) Object.assign(store, structuredClone(value));
  // The service as the bar has it: nothing listed before the first hold.
  service.notificationsPoller.acquire = acquire;
  Object.assign(service.notifications, { status: "off", items: [], count: 0 });
  center.push(toast(3001, "Mail"), toast(3002, "Teams"), toast(3003, "Slack"));
  // Processor, Disks and Quick Settings read this PC (brightness the test's), from nothing read yet.
  const { quickRuntime, quick } = await import("../src/panels/quick-pages");
  quickRuntime.live = true;
  quick.entered = false;
  const { processorPanel } = await import("../src/panels/processor");
  const { disksPanel } = await import("../src/panels/disks");
  ({ prepareDisks } = await import("../src/panels/disks"));
  const { quickPanel } = await import("../src/panels/quick");
  ({ prepareQuick } = await import("../src/panels/quick"));
  const home = await import("../src/panels/home");
  prepareHome = home.prepareHome;
  specs = { processor: processorPanel, disks: disksPanel, quick: quickPanel, home: home.homePanel };
  const { DockWindow } = await import("../src/native/dock-window");
  const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
  taskbarPrefs.edge = "bottom";
  const left = user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 4000;
  const place = DockWindow.placePopup.bind(DockWindow);
  DockWindow.placePopup = (width, height, gap, area, center, fallback) => place(width, height, gap, { ...area, x: left }, center === null ? null : center - area.x + left, fallback);
  app = createApp(() => <Window title="first frame" width={200} height={200} />, { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) });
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

type Frame = { t: number; shown: boolean; area: number };
/** Every frame the popup draws from now on: whether it is on screen, and the page area's height. */
function record() {
  const frames: Frame[] = [];
  let on = true;
  let last = -Infinity;
  const tick = (t: number) => {
    if (!on) return;
    popup.requestAnimationFrame(tick);
    // Callbacks of one frame share its time.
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

const latencies: number[] = [];
/**
 * Opens `spec` on `page` and closes it: the page area's height on its first frame on screen, the
 * lowest and highest through the entrance, and once it has settled. `toasts`: which of those toasts'
 * rows are drawn on that first frame; `atFirst` runs then (the reads asked as it opened not answered
 * yet), `during` once it has settled.
 */
async function opening(name: string, spec: Spec, page: string, options: { toasts?: number[]; atFirst?: () => void; during?: () => Promise<unknown> } = {}) {
  holding = true;
  const blurred = blurs.length;
  const seen = record();
  const asked = performance.now();
  void m.panel.openPanel(spec, "", { page });
  const first = await until(() => seen.frames.find((f) => f.shown), 3000);
  const ids = (options.toasts ?? []).map((id) => `hp-note-${id}`);
  const boxes = ids.length ? popup.layout(ids) : {};
  const drawn = ids.filter((id) => (boxes?.[id]?.borderHeight ?? 0) > 0);
  options.atFirst?.();
  holding = false;
  for (const reply of held.splice(0)) reply();
  await sleep(1200);
  const rest = areaHeight();
  // Closed meanwhile (the test's own failure, not the panel's height): by a blur, or by itself.
  const closed = m.panel.panelOpen(spec.id) ? {} : { closed: blurs.length > blurred ? `by a blur: the focus went to ${blurs.slice(blurred).join(", ")}` : "by itself" };
  seen.stop();
  const onScreen = seen.frames.filter((f) => f.shown).map((f) => Math.round(f.area));
  await options.during?.();
  await m.panel.closePanel();
  await sleep(400);
  if (first) latencies.push(first.t - asked);
  return { name, first: first ? Math.round(first.area) : "never on screen", rest: Math.round(rest), low: Math.min(...onScreen), high: Math.max(...onScreen), ms: first ? Math.round(first.t - asked) : NaN, ...(ids.length ? { drawn } : {}), ...closed };
}

const ALL_TOASTS = [3001, 3002, 3003, 3004];
const drop = (id: number) => void center.splice(center.findIndex((t) => t.id === id), 1);

test.if(own)("every panel comes on screen at the height it rests at: first opening and reopenings", async () => {
  // The status tile holds the status as long as it is on the bar.
  const { statusPoller } = await import("../src/services/status");
  statusPoller.acquire();
  // The bar starts (main.tsx) behind a full-screen app, with no tile opening Home (its clock opens Windows' notification center) or the drives; the network tile opens Quick Settings on its Wi-Fi page.
  const { setDockCovered } = await import("../src/services/poller");
  setDockCovered(true);
  config.widgets = [
    { id: "status-1", type: "tray-status", config: {} },
    { id: "audio-1", type: "actions-audio-output", config: {} },
    { id: "network-1", type: "hardware-network", config: {} },
    { id: "clock-1", type: "clock-weather", config: { click: "windows" } },
  ];
  prepareHome(() => config.widgets);
  prepareQuick(() => config.widgets);
  prepareDisks(() => config.widgets);
  await sleep(300);
  const followedUnasked = writes.length + consentWrites.length;
  // Then, still covered, the clock's click turns to the panel and a storage tile is added (dock/state.ts addWidget); then the app goes.
  config.widgets.find((w) => w.id === "clock-1")!.config.click = "panel";
  saveConfig();
  config.widgets.push({ id: "storage-1", type: "hardware-storage", config: {} });
  saveConfig();
  await sleep(300);
  setDockCovered(false);
  await sleep(BRIGHTNESS_MS + 300);
  const runs = [await opening("Home, first opening", specs.home!, "home"), await opening("Home, reopened", specs.home!, "home")];
  // A toast arrives while it is closed: Windows writes its folder.
  center.unshift(toast(3004, "Chrome"));
  for (const wrote of writes) wrote();
  await sleep(300);
  runs.push(await opening("Home, reopened after a toast came", specs.home!, "home"));

  // Home closes while a dismissal is under way: Action Center answers only once it has gone.
  let dismissed: Promise<boolean> | undefined;
  runs.push(await opening("Home, closed during a dismissal", specs.home!, "home", { during: async () => ((holdingRemovals = true), (dismissed = dismiss(3002)), await sleep(50)) }));
  holdingRemovals = false;
  for (const reply of heldRemovals.splice(0)) reply();
  const gone = await dismissed;
  drop(3002);
  const storeWhileClosed = { status: service.notifications.status, items: service.notifications.items.length };
  // Reopened: the toast dismissed is not drawn, and the others take a click from the first frame (their targets kept).
  let kept: Promise<boolean> | undefined;
  runs.push(
    await opening("Home, reopened after that dismissal", specs.home!, "home", {
      toasts: [3002],
      atFirst: () => ((holdingRemovals = true), (kept = dismiss(3001))),
      during: async () => {
        holdingRemovals = false;
        for (const reply of heldRemovals.splice(0)) reply();
        await kept;
      },
    }),
  );
  const keptTarget = await kept;
  drop(3001);

  // The leave to read notifications is revoked while Home is closed: the consent store changes.
  consent = "Deny|Allow";
  access = "denied";
  for (const changed of consentWrites) changed();
  runs.push(await opening("Home, opened once its leave was revoked", specs.home!, "home", { toasts: ALL_TOASTS }));
  consent = "Allow|Allow";
  access = "ok";
  for (const changed of consentWrites) changed();
  await sleep(300);

  m.homeHarness.state.start = "calendar";
  runs.push(await opening("Home on the calendar", specs.home!, "calendar"), await opening("Home on the calendar, reopened", specs.home!, "calendar"));
  m.homeHarness.state.start = "home";
  for (const page of ["main", "wifi", "sound", "power"]) runs.push(await opening(`Quick Settings: ${page}`, specs.quick!, page), await opening(`Quick Settings: ${page}, reopened`, specs.quick!, page));
  for (const id of ["processor", "disks"]) runs.push(await opening(`${id}, first opening`, specs[id]!, "main"), await opening(`${id}, reopened`, specs[id]!, "main"));

  // The clock goes: nothing of the notifications is followed any more.
  config.widgets = config.widgets.filter((w) => w.id !== "clock-1");
  saveConfig();
  await sleep(50);
  const followedAfter = writes.length + consentWrites.length;

  const sorted = [...latencies].sort((a, b) => a - b);
  console.log(JSON.stringify({ runs, firstFrameMs: { p50: Math.round(sorted[Math.floor((sorted.length - 1) / 2)]!), max: Math.round(sorted.at(-1)!) } }));
  expect(made).not.toBeNull();
  expect(runs.filter((r) => r.first !== r.rest || r.low !== r.rest || r.high !== r.rest || (r.drawn?.length ?? 0) > 0)).toEqual([]);
  expect({ followedUnasked, gone, storeWhileClosed, keptTarget, followedAfter }).toEqual({ followedUnasked: 0, gone: true, storeWhileClosed: { status: "off", items: 0 }, keptTarget: true, followedAfter: 0 });
  expect(errors).toEqual([]);
}, 240_000);
