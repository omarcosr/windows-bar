import { afterAll, beforeAll, expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { Window, createApp, type AppHandle, type WindowFocusChange } from "@tarve/core";
import { ownProcess } from "./own-process";
import { acted, errors, loadPanels } from "./panel-harness";
import { virtualCursor } from "./virtual-cursor";
import type { Box, Sample, WindowState } from "./panel-switch-worker";

/**
 * A switch from one panel to another, and a close, as the screen has them from the click on: the
 * real popup windows (initPanels) above a bottom dock, the four panels with their own pollers
 * (acquire and release: processor, disks and Quick Settings read this PC; Home's notifications come
 * from a stand-in that holds the store as the service does, "off" and empty once let go), on the
 * half of the primary screen the real pointer is not on. Sampled off the test's thread
 * (panel-switch-worker): what each window draws (PrintWindow), whether it shows, and whose window
 * the pointer goes to. No real mouse: a click on a tile is the press taking the focus as Windows
 * says, then togglePanel; a click on a window is posted to it; a rest on a tile is its hover call.
 *   1. The panel coming in shows its content from its first frame on screen: never an empty card.
 *   2. The panel going (a switch, a close) keeps what it shows until it is off screen: its pollers
 *      are let go only then, and what it draws does not change meanwhile.
 *   3. A press on the card going stays with its window, which does nothing with it and is not
 *      activated by it; its margin and its empty room let the pointer through.
 */
const own = ownProcess(import.meta.path);
const user32 = dlopen("user32.dll", {
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  GetDpiForWindow: { args: [FFIType.u64], returns: FFIType.u32 },
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
}).symbols;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.timeOrigin + performance.now();

type Spec = import("../src/menu/panel").PanelSpec;
type Id = "processor" | "disks" | "quick" | "home";
let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let sampler: Worker;
let config: typeof import("../src/config").config;
let specs: Record<Id, Spec>;
const IDS: Id[] = ["processor", "disks", "quick", "home"];
/** The focus listener panel.tsx gave each of its windows, by the window's id. */
const focusListeners = new Map<string, (focused: boolean, change: WindowFocusChange) => void>();
/** Each focus change Windows reported to a panel's window, and when the run under way began: a panel not open in time says what took it away. */
const focusLog: { t: number; id?: string; focused: boolean; change: string }[] = [];
/** Where the focus went each time a panel's window lost it, as Windows reported it (not the press on a tile the test hands panel.tsx). */
const blurs: { t: number; to: string }[] = [];
/** Panel `id` closed since `since`, told apart: by a blur (another window took the focus, which closes it, as a click elsewhere does) or by itself; nothing while it is open. */
const closedSince = (id: string, since: number) => {
  if (m.panel.panelOpen(id)) return {};
  const to = blurs.filter((b) => b.t >= since).map((b) => b.to);
  return { closed: to.length ? `by a blur: the focus went to ${to.join(", ")}` : "by itself" };
};
/** First openings in beforeAll that showed no frame, and why. */
const unrested: Record<string, unknown>[] = [];
let runStart = 0;
/** Each release of a panel's pollers, as it runs. */
const released: { id: string; t: number }[] = [];
/** Where each panel rests above tile-b: its frame in its window (window px) and on the screen. */
const rest: Record<string, { inWindow: Box; onScreen: Box }> = {};

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels({ running: true });
  const { DockWindow } = await import("../src/native/dock-window");
  const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
  ({ config } = await import("../src/config"));
  taskbarPrefs.edge = "bottom";
  const real = new Int32Array(2);
  user32.GetCursorPos(ptr(real));
  const width = user32.GetSystemMetrics(0 /* SM_CXSCREEN */);
  // The tiles a little apart in the middle of the test's half, across the bottom dock.
  const middle = real[0]! < width / 2 ? width - 420 : 420;
  DockWindow.along = () => middle;
  DockWindow.nodeCenter = (id: string) => (id === "tile-a" ? middle - 100 : id === "tile-b" ? middle + 100 : null);
  // The pollers of the four panels as they are, Quick Settings' too; Home's notifications from a stand-in.
  const { quickRuntime } = await import("../src/panels/quick-pages");
  quickRuntime.live = true;
  const notifications = await import("../src/services/notifications");
  const items = [...notifications.notifications.items];
  let users = 0;
  notifications.notificationsPoller.acquire = () => {
    if (users++ === 0) Object.assign(notifications.notifications, { status: "ok", items, count: items.length });
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (--users === 0) Object.assign(notifications.notifications, { status: "off", items: [], count: 0 });
    };
  };
  const watched = (spec: Spec): Spec => ({
    ...spec,
    acquire: spec.acquire && (() => {
      const release = spec.acquire!();
      return () => {
        released.push({ id: spec.id, t: now() });
        release();
      };
    }),
  });
  const { processorPanel } = await import("../src/panels/processor");
  const { disksPanel } = await import("../src/panels/disks");
  const { quickPanel } = await import("../src/panels/quick");
  const { homePanel } = await import("../src/panels/home");
  specs = { processor: watched(processorPanel), disks: watched(disksPanel), quick: watched(quickPanel), home: watched(homePanel) };
  app = createApp(() => <Window title="panel switch" width={200} height={200} frameless resizable={false} skipTaskbar level="alwaysOnTop" chrome="none" style={{ background: "#ff00ff" }} />, { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) });
  await app.ready;
  app.hide();
  virtualCursor().set(user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 600, user32.GetSystemMetrics(1 /* SM_CYSCREEN */) / 2);
  const openWindow = app.openWindow.bind(app);
  app.openWindow = (view, options) => {
    const window = openWindow(view, options);
    const listen = window.onFocusChange.bind(window);
    window.onFocusChange = (listener) => {
      focusListeners.set(options?.id ?? "", listener);
      return listen((focused, change) => {
        focusLog.push({ t: now(), id: options?.id, focused, change: JSON.stringify(change) });
        if (!focused) blurs.push({ t: now(), to: change.to ?? "another program's window" });
        listener(focused, change);
      });
    };
    return window;
  };
  await m.panel.initPanels(app);
  sampler = new Worker(new URL("./panel-switch-worker.ts", import.meta.url).href);
  m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());
  // Each alone above tile-b; the second window is made after the first entrance.
  for (const id of IDS) {
    const since = now();
    m.panel.togglePanel(specs[id], "tile-b");
    await sleep(1300);
    const window = windows()[0]!;
    const onScreen = await frameOf(window);
    const r = rectOf(window);
    if (onScreen) rest[id] = { onScreen, inWindow: { left: onScreen.left - r.left, top: onScreen.top - r.top, right: onScreen.right - r.left, bottom: onScreen.bottom - r.top } };
    else unrested.push({ notOpened: id, open: m.panel.panelOpen(id), ...closedSince(id, since) });
    await closeAll();
  }
}, 120_000);
afterAll(() => {
  sampler?.terminate();
  app?.close();
});

const hwndOf = (window: AppHandle) => BigInt(window.nativeHandle() as unknown as number);
const windows = () => m.panel.panelWindows();
const rectOf = (window: AppHandle): Box => {
  const r = new Int32Array(4);
  user32.GetWindowRect(hwndOf(window), ptr(r));
  return { left: r[0]!, top: r[1]!, right: r[2]!, bottom: r[3]! };
};
const scaleOf = (window: AppHandle) => user32.GetDpiForWindow(hwndOf(window)) / 96;
/** The panel's frame in `window`, physical screen px. */
async function frameOf(window: AppHandle): Promise<Box | undefined> {
  const box = (await window.layoutAsync(["pn-frame"]))?.["pn-frame"];
  if (!box || box.borderWidth <= 0) return undefined;
  const r = rectOf(window);
  const s = scaleOf(window);
  return { left: r.left + box.x * s, top: r.top + box.y * s, right: r.left + (box.x + box.borderWidth) * s, bottom: r.top + (box.y + box.borderHeight) * s };
}
const inset = (b: Box, by: number): Box => ({ left: b.left + by, top: b.top + by, right: b.right - by, bottom: b.bottom - by });
const onScreen = (w: WindowState | undefined) => !!w && w.shown && !w.cloaked && w.alpha > 0;
async function closeAll() {
  await m.panel.closePanel();
  await sleep(350);
}
function sample(ms: number, boxes: (Box | null)[], points: { x: number; y: number }[]): Promise<Sample[]> {
  return new Promise((done, fail) => {
    sampler.onmessage = (e) => done(e.data);
    sampler.onerror = (e) => fail(new Error(`sampler: ${e.message}`));
    sampler.postMessage({ hwnds: windows().map((w) => Number(hwndOf(w))), boxes, points, ms });
  });
}
/** A click at screen point `p` as Windows posts it to `window`: the pointer onto it, its button down and up. */
async function clickIn(window: AppHandle, p: { x: number; y: number }) {
  const r = rectOf(window);
  const at = BigInt((Math.round(p.x - r.left) & 0xffff) | ((Math.round(p.y - r.top) & 0xffff) << 16));
  user32.PostMessageW(hwndOf(window), 0x200 /* WM_MOUSEMOVE */, 0n, at);
  user32.PostMessageW(hwndOf(window), 0x201 /* WM_LBUTTONDOWN */, 1n, at);
  await sleep(40);
  user32.PostMessageW(hwndOf(window), 0x202 /* WM_LBUTTONUP */, 0n, at);
}

type Mode = "click" | "hover";
/** A tile's hover for `spec` (its look opens on hover). */
const hoverOf = (spec: Spec, anchor: string, opened: () => void) =>
  m.panel.panelHover(spec.id as Id, anchor, () => {
    opened();
    m.panel.togglePanel(spec, anchor);
  })!;

/**
 * Panel `from` open above tile-a (clicked, or on hover), then `to` (null: a close) by a click on
 * tile-b or a rest on it; what the screen had of both from the click on, judged by 1-3.
 */
async function run(from: Id, to: Id | null, mode: Mode) {
  const failed: Record<string, unknown>[] = [];
  const name = `${from} > ${to ?? "close"} (${mode}, ${config.motion})`;
  let click = 0;
  const hoverA = mode === "hover" ? hoverOf(specs[from], "tile-a", () => {}) : null;
  const hoverB = mode === "hover" && to ? hoverOf(specs[to], "tile-b", () => (click = now())) : null;
  runStart = now();
  if (hoverA) hoverA(true);
  else m.panel.togglePanel(specs[from], "tile-a");
  await sleep(1300);
  const shown = windows();
  // The window showing it: the one on screen.
  const states = (await sample(30, shown.map(() => null), [])).at(-1)!.w;
  const xi = states.findIndex(onScreen);
  if (xi < 0 || !m.panel.panelOpen(from)) {
    const why = { open: m.panel.panelOpen(from), shown: m.panel.panelShownId(), windows: states.map((w) => [w.shown, w.cloaked, w.alpha]) };
    await closeAll();
    return [{ run: name, notOpened: from, ...closedSince(from, runStart), ...why, focus: focusLog.filter((e) => e.t >= runStart).map((e) => ({ ...e, t: Math.round(e.t - runStart) })) }];
  }
  const first = shown[xi]!;
  const frame = (await frameOf(first))!;
  const r = rectOf(first);
  const s = scaleOf(first);
  const yi = 1 - xi;
  const coming = to ? rest[to]! : null;
  // Points on the card going beyond the window coming in (as wide as its frame and the margin its shadow takes), in its margin, and in its empty room above it.
  const strip = coming ? Math.min(frame.right, coming.onScreen.left - 8 * s - 2) : frame.right;
  const x = (frame.left + strip) / 2;
  const card = [0.25, 0.5, 0.75].map((f) => ({ x, y: frame.top + (frame.bottom - frame.top) * f }));
  const margin = [
    { x: frame.left - 4 * s, y: (frame.top + frame.bottom) / 2 },
    { x: frame.left + 20 * s, y: frame.top - 4 * s },
  ];
  const room = [{ x: frame.left + 20 * s, y: frame.top - 40 * s }];
  const boxes: (Box | null)[] = [null, null];
  boxes[xi] = inset({ left: frame.left - r.left, top: frame.top - r.top, right: frame.right - r.left, bottom: frame.bottom - r.top }, 4 * s);
  if (coming && shown.length > 1) boxes[yi] = inset(coming.inWindow, 4 * s);
  else if (coming) failed.push({ run: name, oneWindow: true });
  const pressed = acted.length;
  const releasedBefore = released.length;
  const seen = sample(1100, boxes, [...card, ...margin, ...room]);
  await sleep(80);
  if (!to) {
    click = now();
    void m.panel.closePanel();
  } else if (hoverB) {
    hoverA!(false);
    hoverB(true);
  } else {
    // The press on tile-b takes the focus, as Windows says: to the dock, the button under the pointer there.
    focusListeners.get(xi === 0 ? "panel" : "panel-2")?.(false, { to: "main", pointerTarget: "tile-b" });
    await sleep(40);
    click = now();
    m.panel.togglePanel(specs[to], "tile-b");
  }
  // A click on the card going, soon after.
  if (to) {
    await sleep(30);
    await clickIn(first, card[1]!);
  }
  const shots = (await seen).filter((shot) => shot.t >= click);
  if (!click) return [{ run: name, neverSwitched: true }];
  const leaving = shots.filter((shot) => onScreen(shot.w[xi]));
  // 1. From its first frame on screen, the panel coming in draws its content (as at rest, but for its entrance's scale).
  if (to) {
    const inks = shots.filter((shot) => onScreen(shot.w[yi])).map((shot) => ({ t: Math.round(shot.t - click), ink: shot.w[yi]!.ink }));
    const restInk = inks.at(-1)?.ink ?? 0;
    const empty = inks.filter((k) => k.ink < restInk * 0.6);
    if (!inks.length || !restInk) failed.push({ run: name, comingNeverShown: true });
    else if (empty.length) failed.push({ run: name, emptyFrames: empty.length, of: inks.length, first: empty[0], restInk });
    if (!m.panel.panelOpen(to)) failed.push({ run: name, notOpened: to, shown: m.panel.panelShownId(), ...closedSince(to, click) });
  }
  // 2. What the panel going draws does not change while it is on screen, and its pollers go once it is off.
  const changed = leaving.filter((shot) => shot.w[xi]!.changed > 0.01);
  if (changed.length) failed.push({ run: name, leavingChanged: changed.length, of: leaving.length, most: Math.max(...changed.map((shot) => shot.w[xi]!.changed)), at: Math.round(changed[0]!.t - click) });
  const release = released.slice(releasedBefore).find((r) => r.id === from);
  if (specs[from].acquire && !release) failed.push({ run: name, neverReleased: from });
  if (release) {
    const shownAfter = shots.filter((shot) => shot.t > release.t + 3 && onScreen(shot.w[xi]) && shot.w[xi]!.alpha > 0.1);
    if (shownAfter.length) failed.push({ run: name, releasedWhileShown: Math.round(release.t - click), alpha: shownAfter[0]!.w[xi]!.alpha });
  }
  // 3. Presses on the card going stay with its window, which a click does not activate; its margin and room let them through.
  if (to) {
    // Until its fade is all but over: at its last steps Windows hides it.
    const after = leaving.filter((shot) => shot.t >= click + 5 && shot.w[xi]!.alpha >= 0.1);
    const passed = after.filter((shot) => shot.at.slice(0, card.length).some((at) => at !== xi));
    if (passed.length) failed.push({ run: name, cardPassed: passed.length, of: after.length, at: Math.round(passed[0]!.t - click), to: passed[0]!.at });
    const taken = after.filter((shot) => shot.at.slice(card.length).some((at) => at === xi));
    if (taken.length) failed.push({ run: name, marginTaken: taken.length, of: after.length, at: taken[0]!.at });
    const activates = after.filter((shot) => !shot.w[xi]!.noActivate);
    if (activates.length) failed.push({ run: name, activatedByClick: activates.length, of: after.length });
    if (acted.length !== pressed) failed.push({ run: name, acted: acted.slice(pressed) });
  }
  if (hoverB) hoverB(false);
  await closeAll();
  return failed;
}

const pairs = IDS.flatMap((from) => IDS.filter((to) => to !== from).map((to) => [from, to] as const));
for (const motion of ["smooth", "elastic"] as const)
  for (const mode of ["click", "hover"] as const)
    test.if(own)(`every switch (${mode}, ${motion}): the panel coming in has its content from its first frame, the one going keeps what it shows and its pollers until it is gone, and a press on it stays with it`, async () => {
      expect(unrested).toEqual([]);
      expect(Object.keys(rest).sort()).toEqual([...IDS].sort());
      Object.assign(config, { motion, elasticity: 60, panels: mode === "hover" ? { "@look": { openOn: "hover" } } : {} });
      const failed: Record<string, unknown>[] = [];
      for (const [from, to] of pairs) failed.push(...(await run(from, to, mode)));
      Object.assign(config, { panels: {} });
      expect(failed).toEqual([]);
      expect(errors).toEqual([]);
    }, 180_000);

for (const motion of ["smooth", "elastic"] as const)
  test.if(own)(`a close (${motion}): the panel keeps what it shows and its pollers until it is gone`, async () => {
    Object.assign(config, { motion, elasticity: 60, panels: {} });
    const failed: Record<string, unknown>[] = [];
    for (const id of IDS) failed.push(...(await run(id, null, "click")));
    expect(failed).toEqual([]);
    expect(errors).toEqual([]);
  }, 120_000);
