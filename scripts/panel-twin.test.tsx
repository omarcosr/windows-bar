import { afterAll, beforeAll, expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { Window, createApp, type AppHandle, type WindowFocusChange } from "@tarve/core";
import { ownProcess } from "./own-process";
import { errors, loadPanels } from "./panel-harness";
import { virtualCursor } from "./virtual-cursor";
import type { Sample, Shot, WindowState } from "./panel-twin-worker";

/**
 * The panel's two windows taking turns (panel.tsx's Slot), the real popup windows (initPanels) above
 * a bottom dock, on the half of the primary screen the real pointer is not on (off every screen
 * Tarve draws no frames), as Windows has them, sampled off the test's thread (panel-twin-worker):
 * whether each shows, is cloaked and at what opacity, and whose window the pointer goes to. Every
 * service is the test's own (panel-harness); no real mouse: keys are posted to the windows, and what
 * Windows says of a focus change is handed to the panel's own listener.
 */
const own = ownProcess(import.meta.path, { moves: true });
const user32 = dlopen("user32.dll", {
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  GetDpiForWindow: { args: [FFIType.u64], returns: FFIType.u32 },
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  SetWindowPos: { args: [FFIType.u64, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const dwm = dlopen("dwmapi.dll", {
  DwmGetWindowAttribute: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const cloaked = (hwnd: bigint) => {
  const out = new Int32Array(1);
  dwm.DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, ptr(out), 4);
  return out[0] !== 0;
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.timeOrigin + performance.now();

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };
let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let sampler: Worker;
/** The focus listener panel.tsx gave each of its windows, by the window's id. */
const focusListeners = new Map<string, (focused: boolean, change: WindowFocusChange) => void>();
/** While set, the panel's second window fails to open. */
let refuseSecond = false;
const rejections: string[] = [];

beforeAll(async () => {
  if (!own) return;
  process.on("unhandledRejection", (reason) => void rejections.push(String(reason)));
  m = await loadPanels({ running: true });
  const { DockWindow } = await import("../src/native/dock-window");
  const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
  taskbarPrefs.edge = "bottom";
  const real = new Int32Array(2);
  user32.GetCursorPos(ptr(real));
  const width = user32.GetSystemMetrics(0 /* SM_CXSCREEN */);
  // Its tile in the middle of the test's half, across the bottom dock.
  const middle = real[0]! < width / 2 ? width - 300 : 300;
  DockWindow.along = () => middle;
  // The test's main window: a backdrop of one colour behind the panel's windows, for what the screen shows of them.
  app = createApp(() => <Window title="panel twin" width={200} height={200} frameless resizable={false} skipTaskbar level="alwaysOnTop" chrome="none" style={{ background: "#ff00ff" }} />, { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) });
  await app.ready;
  app.hide();
  virtualCursor().set(user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 600, user32.GetSystemMetrics(1 /* SM_CYSCREEN */) / 2);
  const openWindow = app.openWindow.bind(app);
  app.openWindow = (view, options) => {
    if (options?.id === "panel-2" && refuseSecond) throw new Error("the test refuses the second window");
    const window = openWindow(view, options);
    const listen = window.onFocusChange.bind(window);
    window.onFocusChange = (listener) => {
      focusListeners.set(options?.id ?? "", listener);
      return listen(listener);
    };
    return window;
  };
  await m.panel.initPanels(app);
  sampler = new Worker(new URL("./panel-twin-worker.ts", import.meta.url).href);
  m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());
}, 60_000);
afterAll(() => {
  sampler?.terminate();
  app?.close();
});

const hwndOf = (window: AppHandle) => BigInt(window.nativeHandle() as unknown as number);
/** The panel's windows: the first, and the second once made. */
const windows = () => m.panel.panelWindows();
/** What Windows has of the panel's windows (and whose window the pointer goes to at `points`) for `ms`, sampled from now. */
function sample(ms: number, points: Point[] = []): Promise<Sample[]> {
  return new Promise((done) => {
    sampler.onmessage = (e) => done(e.data);
    sampler.postMessage({ hwnds: windows().map((w) => Number(hwndOf(w))), points, ms });
  });
}
const onScreen = (w: WindowState | undefined) => !!w && w.shown && !w.cloaked && w.alpha > 0;
/** When window `i` first comes on screen at or after `from` (Infinity: never). */
const firstOnScreen = (shots: Sample[], i: number, from: number) => shots.find((s) => s.t >= from && onScreen(s.w[i]))?.t ?? Infinity;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
/** The panel's frame in `window`, physical screen px. */
async function frameOf(window: AppHandle): Promise<Box | undefined> {
  const box = (await window.layoutAsync(["pn-frame"]))?.["pn-frame"];
  if (!box || box.borderWidth <= 0) return undefined;
  const r = new Int32Array(4);
  user32.GetWindowRect(hwndOf(window), ptr(r));
  const s = user32.GetDpiForWindow(hwndOf(window)) / 96;
  return { left: r[0]! + box.x * s, top: r[1]! + box.y * s, right: r[0]! + (box.x + box.borderWidth) * s, bottom: r[1]! + (box.y + box.borderHeight) * s };
}
/** Esc tapped in `window`, as Windows sends it to the window with the keyboard. */
async function escapeIn(window: AppHandle) {
  const key = (up: boolean) => user32.PostMessageW(hwndOf(window), up ? 0x101 : 0x100, 0x1bn /* VK_ESCAPE */, BigInt(1 | (0x01 << 16) | (up ? 0xc0000000 : 0)));
  key(false);
  await sleep(30);
  key(true);
}
async function closeAll() {
  await m.panel.closePanel();
  await sleep(300);
}

test.if(own)("without its second window a switch shows the next panel in the one window, and the next switch tries to make it again", async () => {
  const { home, quick } = m.specs;
  refuseSecond = true;
  m.panel.togglePanel(home, "tile-a");
  // Its entrance, then the idle moment the second window is made at.
  await sleep(1500);
  m.panel.togglePanel(quick, "tile-b");
  await sleep(900);
  const shown = (await sample(40)).at(-1)?.w ?? [];
  const alone = { open: m.panel.panelOpen(quick.id), windows: windows().length, onScreen: shown.map(onScreen) };
  refuseSecond = false;
  m.panel.togglePanel(home, "tile-a");
  await sleep(900);
  const after = { open: m.panel.panelOpen(home.id), windows: windows().length };
  await closeAll();
  expect(alone).toEqual({ open: true, windows: 1, onScreen: [true] });
  expect(after).toEqual({ open: true, windows: 2 });
  expect(rejections).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("a press on another tile leaves the panel as it is until the next one's first frame, which its click brings as soon as one opening from closed", async () => {
  const { home, quick } = m.specs;
  const failed: Record<string, unknown>[] = [];
  const fromClosed: number[] = [];
  const switched: number[] = [];
  for (let i = 0; i < 3; i++) {
    const seen = sample(500);
    await sleep(60);
    const click = now();
    m.panel.togglePanel(home, "tile-a");
    fromClosed.push(firstOnScreen(await seen, 0, click) - click);
    await sleep(600);
    await closeAll();
  }
  for (let i = 0; i < 3; i++) {
    m.panel.togglePanel(home, "tile-a");
    await sleep(900);
    const seen = sample(700);
    await sleep(60);
    // The press on tile-b takes the focus, as Windows says: to the dock, the button under the pointer there.
    const press = now();
    focusListeners.get("panel")!(false, { to: "main", pointerTarget: "tile-b" });
    await sleep(60);
    const click = now();
    m.panel.togglePanel(quick, "tile-b");
    const shots = await seen;
    switched.push(firstOnScreen(shots, 1, click) - click);
    // Whole from the press until the next one is on screen, its fade in starting (it starts this one's fade out).
    const revealed = shots.find((s) => s.t >= click && s.w[1]!.shown && !s.w[1]!.cloaked)?.t ?? Infinity;
    const before = shots.filter((s, k) => s.t < revealed && (s.t >= press || shots[k + 1]?.t! > press));
    const dimmed = before.filter((s) => !onScreen(s.w[0]) || s.w[0]!.alpha < 0.99);
    if (dimmed.length) failed.push({ run: i, firstDimmed: dimmed[0]!.t - press, lowest: Math.min(...dimmed.map((s) => (onScreen(s.w[0]) ? s.w[0]!.alpha : 0))) });
    if (!m.panel.panelOpen(quick.id)) failed.push({ run: i, notOpened: m.panel.panelShownId() });
    await sleep(400);
    await closeAll();
  }
  // One frame's leeway (vsync) either way.
  if (median(switched) > median(fromClosed) + 17) failed.push({ switched, fromClosed });
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("the window a switch leaves keeps the presses on its card, its margin letting them through to what is below, and takes them again once a panel opens in it", async () => {
  const { home, quick } = m.specs;
  const failed: Record<string, unknown>[] = [];
  // Where each rests alone.
  const rest: Record<string, Box> = {};
  for (const spec of [home, quick]) {
    m.panel.togglePanel(spec, "tile-a");
    await sleep(900);
    const at = await frameOf(windows()[0]!);
    if (at) rest[spec.id] = at;
    await closeAll();
  }
  expect(rest.home && rest.quick).toBeTruthy();
  // Points on the frame of `outer` in the strips that reach past `inner`'s window (its frame and the margin its shadow takes).
  const margin = 8 * (user32.GetDpiForWindow(hwndOf(windows()[0]!)) / 96) + 2;
  const beyond = (outer: Box, inner: Box): Point[] => {
    const along = (from: number, to: number) => [0.25, 0.5, 0.75].map((f) => from + (to - from) * f);
    const points: Point[] = [];
    if (outer.left < inner.left - margin - 2) points.push(...along(outer.top, outer.bottom).map((y) => ({ x: (outer.left + inner.left - margin) / 2, y })));
    if (outer.right > inner.right + margin + 2) points.push(...along(outer.top, outer.bottom).map((y) => ({ x: (outer.right + inner.right + margin) / 2, y })));
    if (outer.top < inner.top - margin - 2) points.push(...along(outer.left, outer.right).map((x) => ({ x, y: (outer.top + inner.top - margin) / 2 })));
    return points;
  };
  // The first is the one whose frame reaches past the other's most.
  const [first, next, points] = [
    [home, quick, beyond(rest.home!, rest.quick!)] as const,
    [quick, home, beyond(rest.quick!, rest.home!)] as const,
  ].reduce((best, pair) => (pair[2].length > best[2].length ? pair : best));
  expect(points.length).toBeGreaterThan(0);
  // In its margin, outside its card, by those points.
  const outer = rest[first.id]!;
  const scale = user32.GetDpiForWindow(hwndOf(windows()[0]!)) / 96;
  const aside = points.map((p) => (Math.abs(p.x - outer.left) < Math.abs(p.x - outer.right) ? { x: outer.left - 4 * scale, y: p.y } : { x: outer.right + 4 * scale, y: p.y }));
  for (let i = 0; i < 3; i++) {
    m.panel.togglePanel(first, "tile-a");
    await sleep(900);
    const seen = sample(700, [...points, ...aside]);
    await sleep(60);
    const click = now();
    m.panel.togglePanel(next, "tile-b");
    const shots = await seen;
    const from = firstOnScreen(shots, 1, click);
    // From the click until the first one (in the first window, as any opening from closed) is all but gone.
    const leaving = shots.filter((s) => s.t >= click + 5 && onScreen(s.w[0]) && s.w[0]!.alpha >= 0.1);
    const passed = leaving.filter((s) => s.at.slice(0, points.length).some((at) => at !== 0));
    if (passed.length) failed.push({ run: i, passed: passed.length, at: passed[0]!.t - click, of: leaving.length });
    const taken = leaving.filter((s) => s.at.slice(points.length).includes(0));
    if (taken.length) failed.push({ run: i, marginTaken: taken.length, at: taken[0]!.t - click, of: leaving.length });
    if (from === Infinity) failed.push({ run: i, nextNeverShown: true });
    await sleep(400);
    await closeAll();
  }
  // Opened in it again, that window takes the pointer on its frame and its margin.
  m.panel.togglePanel(first, "tile-a");
  await sleep(900);
  const again = (await sample(40, [...points, ...aside])).at(-1);
  if (!again?.at.every((at) => at === 0)) failed.push({ takenAgain: again?.at });
  await closeAll();
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("a second switch soon after one lets the window still fading out fade on from where it is: no window leaves the screen but at the end of its fade, and the panels shown never thin out", async () => {
  const { home, quick, processor } = m.specs;
  const failed: Record<string, unknown>[] = [];
  // How long after the second panel came on screen (the first one starting to fade out) the third is clicked.
  for (const delay of [20, 45, 70]) {
    m.panel.togglePanel(home, "tile-a");
    await sleep(900);
    const seen = sample(1000);
    await sleep(60);
    const click = now();
    m.panel.togglePanel(quick, "tile-b");
    const coming = hwndOf(windows()[1]!);
    while (now() < click + 1000 && !(user32.IsWindowVisible(coming) && !cloaked(coming))) await sleep(1);
    await sleep(delay);
    const second = now();
    m.panel.togglePanel(processor, "tile-c");
    const shots = (await seen).filter((s) => s.t >= click);
    for (let k = 1; k < shots.length; k++)
      for (const i of [0, 1]) {
        const was = shots[k - 1]!.w[i]!;
        if (onScreen(was) && !shots[k]!.w[i]!.shown && was.alpha > 0.3) failed.push({ delay, window: i, hiddenAt: was.alpha, since: Math.round(shots[k]!.t - second) });
      }
    // Until the third one's entrance is over, what the two show together (each over the other) stays near whole.
    const cameOn = (i: number) => shots.find((s, k) => s.t > second && k > 0 && onScreen(s.w[i]) && !onScreen(shots[k - 1]!.w[i]))?.t ?? Infinity;
    const third = Math.min(cameOn(0), cameOn(1));
    const thin = shots.filter((s) => s.t >= second && s.t < third + 300 && 1 - s.w.reduce((left, w) => left * (onScreen(w) ? 1 - w.alpha : 1), 1) < 0.75);
    if (thin.length) failed.push({ delay, thin: thin.length, since: Math.round(thin[0]!.t - second) });
    if (third === Infinity) failed.push({ delay, thirdNeverShown: true });
    await sleep(500);
    if (!m.panel.panelOpen(processor.id)) failed.push({ delay, notOpened: m.panel.panelShownId() });
    await closeAll();
  }
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("Esc in the window a switch leaves closes the panel coming in, as in its own window", async () => {
  const { home, quick } = m.specs;
  const failed: Record<string, unknown>[] = [];
  for (const delay of [0, 20, 60, 120]) {
    m.panel.togglePanel(home, "tile-a");
    await sleep(900);
    const first = windows()[0]!;
    m.panel.togglePanel(quick, "tile-b");
    await sleep(delay);
    await escapeIn(first);
    await sleep(600);
    const left = (await sample(40)).at(-1)?.w.map(onScreen);
    if (m.panel.panelOpen() || left?.some(Boolean)) failed.push({ delay, open: m.panel.panelShownId(), onScreen: left });
    await closeAll();
  }
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("the window a switch leaves, and the one a panel comes back to, show nothing outside their panels: no frame edge", async () => {
  const { home, quick } = m.specs;
  const failed: Record<string, unknown>[] = [];
  const rest: Record<string, Box> = {};
  for (const spec of [quick, home]) {
    m.panel.togglePanel(spec, "tile-a");
    await sleep(900);
    const at = await frameOf(windows()[0]!);
    if (at) rest[spec.id] = at;
    if (spec === quick) await closeAll();
  }
  expect(rest.home && rest.quick).toBeTruthy();
  // Home open in the first window: its room, from a little above the taller panel down to the bar.
  const first = hwndOf(windows()[0]!);
  const scale = user32.GetDpiForWindow(first) / 96;
  const r = new Int32Array(4);
  user32.GetWindowRect(first, ptr(r));
  const region = { left: r[0]!, right: r[2]!, top: Math.round(Math.min(rest.home!.top, rest.quick!.top) - 80 * scale), bottom: r[3]! };
  // Each panel with the margin its shadow takes, and the way its fade and entrance move it towards the bar and back.
  const keep = [rest.home!, rest.quick!].map((b) => ({ left: b.left - 8 * scale - 2, right: b.right + 8 * scale + 2, top: b.top - 20 * scale, bottom: b.bottom + 20 * scale }));
  app.setBounds({ x: region.left, y: region.top, width: region.right - region.left, height: region.bottom - region.top, physical: true });
  app.show({ activate: false });
  await sleep(300);
  user32.SetWindowPos(BigInt(app.nativeHandle() as unknown as number), first, 0, 0, 0, 0, 0x13 /* SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE */);
  await sleep(150);
  for (let i = 0; i < 3; i++) {
    // Home to Quick Settings (the first window leaves), and back (it is the one the panel comes back to, the second leaving).
    const seen = new Promise<Shot[]>((done) => {
      sampler.onmessage = (e) => done(e.data);
      sampler.postMessage({ hwnds: [], points: [], ms: 1200, region, keep });
    });
    await sleep(100);
    m.panel.togglePanel(quick, "tile-b");
    await sleep(500);
    m.panel.togglePanel(home, "tile-a");
    const shots = await seen;
    const stray = shots.filter((s) => s.stray);
    if (stray.length) failed.push({ run: i, stray: stray.length, of: shots.length, most: Math.max(...stray.map((s) => s.stray)), first: stray[0]!.first, box: stray[0]!.box, keep });
    if (shots.length < 30) failed.push({ run: i, fewCaptures: shots.length });
    await sleep(400);
  }
  await closeAll();
  app.hide();
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);
