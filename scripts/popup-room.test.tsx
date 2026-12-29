import { afterAll, beforeAll, expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { Window, createApp, type AppHandle } from "@tarve/core";
import { ownProcess } from "./own-process";
import { errors, loadPanels } from "./panel-harness";
import { virtualCursor } from "./virtual-cursor";

/**
 * A page change in the real panel popup (initPanels) as Windows shows it: placed beside a bottom, a
 * top and a side dock as on the bar, what DWM composes for the window captured off the test's
 * thread (PrintWindow) while a page change runs, and the clicks posted to the window as the mouse
 * sends them, at a cursor of the test's own (virtualCursor): Tarve hit-tests them where that cursor
 * is, as it does the real one. The popup shows on the primary screen, on the half the real pointer
 * is not on: off every screen Tarve draws no frames (nobody sees them), and the page change would
 * not run as on the bar. Every service is the test's own (panel-harness).
 */
const own = ownProcess(import.meta.path, { moves: true });
const user32 = dlopen("user32.dll", {
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  GetDpiForWindow: { args: [FFIType.u64], returns: FFIType.u32 },
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
  GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
  SetWindowPos: { args: [FFIType.u64, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wall = () => performance.timeOrigin + performance.now();

type Edge = "bottom" | "top" | "left" | "right";
/** `t`: when it was taken, `end` when its picture was done (PrintWindow takes tens of ms under software rendering); `cloaked`: off screen as it was taken (null: that changed meanwhile, so whether it showed is unknown); `shape`: the box of the part the window's shape keeps (null: all of it, or unknown); `kind`: GetWindowRgnBox's answer as it was taken (null: the shape changed meanwhile). */
type Capture = { t: number; end: number; rect: number[]; cloaked: boolean | null; shape: number[] | null; kind: number | null; top: number; bottom: number; left: number; right: number };
let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let popup: AppHandle;
let cursor: ReturnType<typeof virtualCursor>;
let taskbarPrefs: typeof import("../src/services/taskbar-prefs").taskbarPrefs;
let config: typeof import("../src/config").config;
let frames: Worker;
let screenFrames: Worker;
/** Where the cursor waits between clicks: off every monitor, left of the popup. */
let away = { x: 0, y: 0 };
/** What the native side hit with each press, in order. */
const hits: string[] = [];
/** Where the focus went each time the panel's window lost it. */
const blurs: string[] = [];

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels({ running: true });
  const { DockWindow } = await import("../src/native/dock-window");
  ({ taskbarPrefs } = await import("../src/services/taskbar-prefs"));
  // Home as the bar shows it with a few notifications: its date lies far from the bar's side.
  const { notifications } = await import("../src/services/notifications");
  const items = ["Mail", "Teams", "Phone", "Store", "Photos", "Clock"].map((name, i) => ({ id: 3100 + i, app: name, aumid: name, title: `Message ${i + 1}`, body: "Short text.", at: Date.now() - (i + 1) * 60_000, icon: "" }));
  Object.assign(notifications, { status: "ok", items, count: items.length });
  away = { x: user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 600, y: user32.GetSystemMetrics(1 /* SM_CYSCREEN */) / 2 };
  const real = new Int32Array(2);
  user32.GetCursorPos(ptr(real));
  const width = user32.GetSystemMetrics(0 /* SM_CXSCREEN */);
  // The middle of the test's half: the tile above a bottom dock or below a top one, a side dock's popup against it.
  const middle = real[0]! < width / 2 ? width - 300 : 300;
  const side = () => taskbarPrefs.edge === "left" || taskbarPrefs.edge === "right";
  const place = DockWindow.placePopup.bind(DockWindow);
  // As the bar places it (DockWindow.placePopup, which reads the edge from the dock window): above a
  // bottom dock, below a top one, beside a side one centred on its tile; on the test's half.
  DockWindow.placePopup = (width, height, gap, area, center, fallback = 56) => {
    const { x, y } = place(width, height, gap, area, center, fallback);
    if (taskbarPrefs.edge === "top") return { x, y: area.y + Math.round((fallback * gap) / 8) + gap };
    if (!side()) return { x, y };
    const beside = taskbarPrefs.edge === "left" ? middle - 220 : middle + 220 - width;
    return { x: beside, y: Math.max(area.y + gap, Math.min(Math.round((center ?? area.y + area.height / 2) - height / 2), area.y + area.height - height - gap)) };
  };
  // Where the tile is along the dock, as DockWindow measures it with a dock window: on the test's half
  // across a bottom or top one, at the cursor's height beside a side one.
  DockWindow.along = (p, area) => (side() ? (p?.y ?? area.y + area.height / 2) : middle);
  ({ config } = await import("../src/config"));
  // The test's main window: a backdrop of one colour behind the popup, for what the screen shows of it (screen-frames-worker).
  app = createApp(() => <Window title="popup room" width={200} height={200} frameless resizable={false} skipTaskbar level="alwaysOnTop" chrome="none" style={{ background: "#ff00ff" }} />, { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) });
  await app.ready;
  app.hide();
  cursor = virtualCursor();
  cursor.set(away.x, away.y);
  popup = await m.panel.initPanels(app);
  popup.onFocusChange((focused, change) => void (focused || blurs.push(change.to ?? "another program's window")));
  popup.onEvent((e) => {
    if (e.type === "pointer" && e.phase === "down") hits.push(e.id ?? "nothing");
  });
  frames = new Worker(new URL("./popup-frames-worker.ts", import.meta.url).href);
  screenFrames = new Worker(new URL("./screen-frames-worker.ts", import.meta.url).href);
  m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());
}, 60_000);
afterAll(() => {
  frames?.terminate();
  screenFrames?.terminate();
  app?.close();
});

type Point = { x: number; y: number };
const hwnd = () => BigInt(popup.nativeHandle() as unknown as number);
const scale = () => user32.GetDpiForWindow(hwnd()) / 96;
const rect = () => {
  const r = new Int32Array(4);
  user32.GetWindowRect(hwnd(), ptr(r));
  return [...r];
};
const post = (message: number, wParam: bigint, lParam: bigint) => user32.PostMessageW(hwnd(), message, wParam, lParam);
/** A click at screen point `p` (physical px) as the mouse sends it: the cursor there, the messages in client px of the window where it is now. */
function click(p: Point) {
  cursor.set(p.x, p.y);
  const [left, top] = rect();
  const at = BigInt((Math.round(p.x - left!) & 0xffff) | ((Math.round(p.y - top!) & 0xffff) << 16));
  post(0x200 /* WM_MOUSEMOVE */, 0n, at);
  post(0x201 /* WM_LBUTTONDOWN */, 1n, at);
  post(0x202 /* WM_LBUTTONUP */, 0n, at);
}
const key = (up: boolean) => post(up ? 0x101 : 0x100, 0x1bn /* VK_ESCAPE */, BigInt(1 | (0x01 << 16) | (up ? 0xc0000000 : 0)));
/** Esc, held as a hand taps it. */
async function escape() {
  key(false);
  await sleep(30);
  key(true);
}
/** Node `id` in physical screen px, its middle and its box; one inside the page shown lies in its scroll's content, which the offset shifts. */
async function onScreen(id: string, inPage = id !== "pn-frame") {
  const scroll = m.panel.panelScrollId();
  const boxes = await popup.layoutAsync([id, scroll]);
  const b = boxes?.[id];
  if (!b || b.borderWidth <= 0) return undefined;
  const [left, top] = rect();
  const y = b.y - (inPage ? (boxes?.[scroll]?.scrollY ?? 0) : 0);
  return {
    x: left! + (b.x + b.borderWidth / 2) * scale(),
    y: top! + (y + b.borderHeight / 2) * scale(),
    left: left! + b.x * scale(),
    right: left! + (b.x + b.borderWidth) * scale(),
    top: top! + y * scale(),
    bottom: top! + (y + b.borderHeight) * scale(),
  };
}
/** What DWM has of the popup's window, captured again and again for `ms`. */
function captures(ms: number): Promise<Capture[]> {
  return new Promise((done) => {
    frames.onmessage = (e) => done(e.data);
    frames.postMessage({ hwnd: Number(hwnd()), ms });
  });
}
type Box = { left: number; top: number; right: number; bottom: number };
type Ask = { region: Box; core: Box; row: number; back: number[]; panel?: number[]; ms: number };
type Shot = { t: number; alpha: number; left: number; right: number };
/** What the screen shows over the backdrop (screen-frames-worker): `core`'s median colour once, or with `panel` its opacity again and again. */
function screen(ask: Ask & { panel: number[] }): Promise<Shot[]>;
function screen(ask: Ask): Promise<number[]>;
function screen(ask: Ask) {
  return new Promise((done) => {
    screenFrames.onmessage = (e) => done(e.data);
    screenFrames.postMessage(ask);
  });
}
/** Whose window Windows sends the pointer to at screen point `p`. */
const under = (p: Point) => (Number(user32.WindowFromPoint(BigInt(Math.round(p.x) >>> 0) | (BigInt(Math.round(p.y) >>> 0) << 32n))) === Number(hwnd()) ? "popup" : "below");

/**
 * Opens `spec` on its first page, goes to page `from` when given, then captures what Windows shows of
 * the window while `change` brings a taller page in. In every capture the window has the place and
 * size it had at rest, and the surface's side by the bar (its bottom above a bottom dock, its top
 * below a top one; beside a side one, each edge only moves outwards) is where it was: no frame of the
 * page before shows anywhere else. Meanwhile only the strip the surface's edge travels takes the
 * pointer, at each end it grows towards (beside a side dock both): the far end of the room lets it
 * through all along, and the strip just past the edge takes it from the frame the edge starts to move
 * on. A panel that closed meanwhile is told apart: by a blur (another window took the focus, which
 * closes it, as a click elsewhere does) or by itself.
 */
async function stays(name: string, spec: import("../src/menu/panel").PanelSpec, edge: Edge, from: string | null, change: () => Promise<void> | void, along?: number) {
  const setting = `${name} | ${edge}`;
  taskbarPrefs.edge = edge;
  // Beside a side dock the panel is centred on the cursor's height (DockWindow.along, above).
  cursor.set(away.x, along ?? away.y);
  const blurred = blurs.length;
  const closed = () => !m.panel.panelOpen(spec.id) && [{ setting, closed: blurs.length > blurred ? `by a blur: the focus went to ${blurs.slice(blurred).join(", ")}` : "by itself" }];
  await m.panel.openPanel(spec, "");
  await sleep(700);
  if (from) {
    m.panel.showPage(from);
    await sleep(700);
  }
  const before = await onScreen("pn-frame");
  const rest = rect();
  const gone = closed();
  if (gone) return gone;
  if (!before) return [{ setting, missing: "pn-frame" }];
  // The ends of the room it grows towards: up above a bottom dock, down below a top one and beside a
  // side one near the screen's top, both ways beside a side one elsewhere.
  const ends = edge === "bottom" ? (["top"] as const) : edge === "top" || along !== undefined ? (["bottom"] as const) : (["top", "bottom"] as const);
  const far = { top: { x: before.x, y: rest[1]! + 20 }, bottom: { x: before.x, y: rest[3]! - 20 } };
  const strip = { top: before.top - 10 * scale(), bottom: before.bottom + 10 * scale() };
  const seen = captures(650);
  const pointer: { top: string; bottom: string }[] = [];
  let sampling = true;
  void seen.then(() => (sampling = false));
  const sample = async () => {
    for (; sampling; await sleep(4)) pointer.push({ top: under(far.top), bottom: under(far.bottom) });
  };
  const sampled = sample();
  await sleep(80);
  const changeAt = wall();
  await change();
  const raw = await seen;
  const all = raw.filter((c) => c.cloaked === false);
  await sampled;
  const after = await onScreen("pn-frame");
  const goneAfter = closed();
  await m.panel.closePanel();
  await sleep(250);
  if (goneAfter) return goneAfter;
  if (!after || after.bottom - after.top <= before.bottom - before.top + 20) return [{ setting, notTaller: [before, after] }];
  const side = edge === "left" || edge === "right";
  const barSide = (c: Capture) => c.rect[1]! + (edge === "bottom" ? c.bottom : c.top);
  // At rest: the pictures done before the change began.
  const resting = all.filter((c) => c.end < changeAt).slice(0, 3).map(barSide);
  const failed: Record<string, unknown>[] = [];
  if (!resting.length) failed.push({ setting, noPictureAtRest: all.length });
  // A page change never takes it off screen.
  if (raw.some((c) => c.cloaked === true)) failed.push({ setting, hidden: raw.filter((c) => c.cloaked === true).length });
  const moved = all.filter((c) => c.rect.join() !== rest.join());
  if (moved.length) failed.push({ setting, windowMoved: `${rest.join()} -> ${moved[0]!.rect.join()}`, captures: moved.length });
  // Beside a side dock it grows both ways, each edge only outwards (a picture taken while one frame
  // replaces another may hold some of each); near a screen's end it shifts in the window as it grows.
  const off =
    along !== undefined
      ? []
      : side
        ? all.filter((c, i) => c.top < 0 || (i > 0 && (c.top > all[i - 1]!.top + 1.5 || c.bottom < all[i - 1]!.bottom - 1.5)))
        : all.filter((c) => c.top < 0 || Math.abs(barSide(c) - resting[0]!) > 1.5);
  if (off.length) failed.push({ setting, staleFrames: off.length, of: all.length, first: { top: off[0]!.top, bottom: off[0]!.bottom, rect: off[0]!.rect.join() } });
  // The margin along the window's top edge stays clear: no frame or caption is painted over the window.
  const framed = all.filter((c) => c.top >= 0 && c.top < Math.floor(8 * scale()));
  if (framed.length) failed.push({ setting, paintedOver: framed.length, of: all.length });
  if (new Set(resting).size > 1) failed.push({ setting, unsteadyAtRest: resting });
  // Only what the surface reaches during the change (its box in each capture and at the end, with the
  // margin its shadow takes) takes the pointer: the shape in force in each capture stays inside that
  // at both ends, and each far end of the room lets the pointer through unless the surface comes that far.
  const margin = 2 * 8 * scale() + 2;
  const drawn = all.filter((c) => c.top >= 0);
  const reach = { top: Math.min(after.top - rest[1]!, ...drawn.map((c) => c.top)) - margin, bottom: Math.max(after.bottom - rest[1]!, ...drawn.map((c) => c.bottom)) + margin };
  const loose = all.filter((c) => {
    if (c.kind === null) return false;
    const [top, bottom] = c.shape ? [c.shape[1]!, c.shape[3]!] : [0, c.rect[3]! - c.rect[1]!];
    return top < reach.top || bottom > reach.bottom;
  });
  if (loose.length) failed.push({ setting, roomTookPointer: `${loose.length} of ${all.length} captures`, reach, first: { kind: loose[0]!.kind, shape: loose[0]!.shape?.join(), top: loose[0]!.top, bottom: loose[0]!.bottom } });
  for (const end of ["top", "bottom"] as const) {
    const farIn = far[end].y - rest[1]!;
    const taken = farIn < reach.top || farIn > reach.bottom ? pointer.filter((p) => p[end] !== "below") : [];
    if (taken.length) failed.push({ setting, end, farTookPointer: `${taken.length} of ${pointer.length} samples`, far: farIn, reach });
  }
  // At each end it grows towards: from the frame that edge starts to move on, the shape in force as
  // that frame shows takes the strip just past it.
  let grew = 0;
  for (const end of ends) {
    const edgeOf = (c: Capture) => (end === "top" ? -c.top : c.bottom);
    const stripIn = strip[end] - rest[1]!;
    const moving = all.filter((c) => c.top >= 0 && edgeOf(c) - edgeOf(all[0]!) > 1.5);
    grew += moving.length;
    const stripLost = moving.filter((c) => c.kind !== null && (c.shape ? stripIn < c.shape[1]! || stripIn >= c.shape[3]! : c.kind === 1));
    if (stripLost.length) failed.push({ setting, end, stripLetThrough: `${stripLost.length} of ${moving.length} captures`, strip: stripIn, first: stripLost[0]?.shape?.join() });
  }
  if (!grew) failed.push({ setting, stripLetThrough: "the edge never moved" });
  return failed;
}

test.if(own)("a page change to a taller page never moves or resizes the window, and Windows never shows the page before anywhere else", async () => {
  const failed: Record<string, unknown>[] = [];
  for (const edge of ["bottom", "top", "left", "right"] as const) {
    failed.push(...(await stays("Home: Esc from the calendar", m.specs.home, edge, "calendar", escape)));
    failed.push(...(await stays("Quick Settings: Esc from Wi-Fi", m.specs.quick, edge, "wifi", escape)));
    failed.push(...(await stays("Quick Settings to Sound", m.specs.quick, edge, null, () => m.panel.showPage("sound"))));
  }
  // Beside a side dock, its tile near the screen's top: the surface shifts in the room, the window stays.
  failed.push(...(await stays("Home: Esc from the calendar, near the top", m.specs.home, "left", "calendar", escape, 60)));
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 120_000);

test.if(own)("Home: the date clicked, Esc, and a click at the same point 0, 50 and 100 ms after Esc's release opens the calendar again", async () => {
  const lost: Record<string, unknown>[] = [];
  for (const edge of ["bottom", "top", "left"] as const) {
    taskbarPrefs.edge = edge;
    cursor.set(away.x, away.y);
    await m.panel.openPanel(m.specs.home, "");
    await sleep(700);
    const at = await onScreen("hp-date");
    if (!at) {
      lost.push({ edge, missing: "hp-date" });
      continue;
    }
    click(at);
    await sleep(700);
    if (m.panel.panelPage() !== "calendar") lost.push({ edge, firstClick: m.panel.panelPage() });
    for (const delay of [0, 50, 100]) {
      await escape();
      await sleep(delay);
      const from = hits.length;
      click(at);
      await sleep(700);
      if (m.panel.panelPage() !== "calendar") {
        lost.push({ edge, delay, page: m.panel.panelPage(), hit: hits.slice(from) });
        click(at);
        await sleep(700);
      }
    }
    // At rest the room the window keeps around the surface lets the pointer through to what is below.
    const frame = (await onScreen("pn-frame"))!;
    const beside = edge === "top" ? { x: frame.x, y: frame.bottom + 40 } : { x: frame.x, y: frame.top - 40 };
    if (under(beside) !== "below" || under(frame) !== "popup") lost.push({ edge, pointerBeside: under(beside), onSurface: under(frame) });
    cursor.set(away.x, away.y);
    await m.panel.closePanel();
    await sleep(250);
  }
  expect(lost).toEqual([]);
  expect(errors).toEqual([]);
}, 120_000);

/**
 * One panel open, another (of another width) opens in its place, each way the bar switches: a panel
 * opening another; a close (Esc) and, as the first fades out, a click on another tile; from one
 * opened on hover to another tile's on hover; and to a click on another tile. Over a backdrop of one
 * colour, what the screen shows where both lie: never absent and never faint (the next one comes in,
 * in a window of its own, as the first fades out; one that had begun to fade stops until then), and
 * along a row through it never off the place both share: the middle of the tile across a bottom or
 * top dock, the bar's side beside a right one (where the fade and the entrance move it by up to 10 px).
 */
test.if(own)("switching panels, every way, crossfades the first one into the next one's entrance: never absent, never faint, never off its place", async () => {
  type PanelId = import("../src/panels/options").PanelId;
  const { home, quick } = m.specs;
  const failed: Record<string, unknown>[] = [];
  // Half the first one's opacity as its fade began, less what the median of a surface with content on it may take off.
  const FLOOR = 0.35;
  const backdrop = () => BigInt(app.nativeHandle() as unknown as number);
  const hover = (spec: typeof home, at: string) => m.panel.panelHover(spec.id as PanelId, at, () => m.panel.togglePanel(spec, at))!;
  const ways: { name: string; hover: boolean; first: () => void; next: () => Promise<void> | void; edges: Edge[] }[] = [
    { name: "a panel opening another", hover: false, first: () => void m.panel.openPanel(home, ""), next: () => void m.panel.openPanel(quick, ""), edges: ["bottom", "top", "right"] },
    {
      name: "a close, then a click",
      hover: false,
      first: () => m.panel.togglePanel(home, "tile-a"),
      next: async () => {
        void m.panel.closePanel();
        await sleep(60);
        m.panel.togglePanel(quick, "tile-b");
      },
      edges: ["bottom"],
    },
    {
      name: "hover to hover",
      hover: true,
      first: () => hover(home, "tile-a")(true),
      next: () => {
        hover(home, "tile-a")(false);
        hover(quick, "tile-b")(true);
      },
      edges: ["bottom"],
    },
    {
      name: "hover to click",
      hover: true,
      first: () => hover(home, "tile-a")(true),
      next: () => {
        hover(home, "tile-a")(false);
        m.panel.togglePanel(quick, "tile-b");
      },
      edges: ["bottom"],
    },
  ];
  for (const edge of ["bottom", "top", "right"] as const) {
    taskbarPrefs.edge = edge;
    cursor.set(away.x, away.y);
    config.panels = {} as typeof config.panels;
    // Where each rests, alone.
    const rest: Record<string, Box> = {};
    for (const spec of [home, quick]) {
      await m.panel.openPanel(spec, "");
      await sleep(700);
      const at = await onScreen("pn-frame");
      if (at) rest[spec.id] = at;
      await m.panel.closePanel();
      await sleep(300);
    }
    const [a, b] = [rest.home, rest.quick];
    if (!a || !b) {
      failed.push({ edge, missing: rest });
      continue;
    }
    const pad = Math.round(24 * scale());
    const region = { left: Math.floor(Math.min(a.left, b.left)) - pad, top: Math.floor(Math.min(a.top, b.top)) - pad, right: Math.ceil(Math.max(a.right, b.right)) + pad, bottom: Math.ceil(Math.max(a.bottom, b.bottom)) + pad };
    const both = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
    const [w, h] = [both.right - both.left, both.bottom - both.top];
    const core = { left: Math.round(both.left + w * 0.2), top: Math.round(both.top + h * 0.2), right: Math.round(both.right - w * 0.2), bottom: Math.round(both.bottom - h * 0.2) };
    const row = Math.round((core.top + core.bottom) / 2);
    const placeOf = (s: { left: number; right: number }) => (edge === "right" ? s.right : (s.left + s.right) / 2);
    if (Math.abs(placeOf(a) - placeOf(b)) > 1.5) failed.push({ edge, placesDiffer: [placeOf(a), placeOf(b)] });
    // The backdrop over the region, right below the popup.
    app.setBounds({ x: region.left, y: region.top, width: region.right - region.left, height: region.bottom - region.top, physical: true });
    app.show({ activate: false });
    await sleep(300);
    const behind = () => user32.SetWindowPos(backdrop(), hwnd(), 0, 0, 0, 0, 0x13 /* SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE */);
    const back = await screen({ region, core, row, back: [], ms: 0 });
    await m.panel.openPanel(home, "");
    await sleep(700);
    behind();
    await sleep(100);
    const panel = await screen({ region, core, row, back: [], ms: 0 });
    await m.panel.closePanel();
    await sleep(300);
    if (Math.max(...back.map((v, i) => Math.abs(v - panel[i]!))) < 100) {
      failed.push({ edge, backdrop: back, panel });
      app.hide();
      continue;
    }
    for (const way of ways.filter((w) => w.edges.includes(edge))) {
      const setting = `${way.name} | ${edge}`;
      config.panels = way.hover ? { "@look": { openOn: "hover" } } : {};
      way.first();
      for (let i = 0; i < 40 && !m.panel.panelOpen(home.id); i++) await sleep(50);
      await sleep(700);
      behind();
      const seen = screen({ region, core, row, back, panel, ms: 700 });
      await sleep(80);
      const from = performance.timeOrigin + performance.now();
      await way.next();
      const shots = (await seen).filter((s) => s.t >= from);
      if (!m.panel.panelOpen(quick.id)) failed.push({ setting, notOpened: m.panel.panelShownId() });
      // Each of its windows is as wide as one panel and its shadow, no wider.
      const widest = Math.max(a.right - a.left, b.right - b.left) + 2 * Math.round(8 * scale()) + 1;
      for (const w of m.panel.panelWindows()) {
        const r = new Int32Array(4);
        user32.GetWindowRect(BigInt(w.nativeHandle() as unknown as number), ptr(r));
        if (r[2]! - r[0]! > widest) failed.push({ setting, windowWidth: r[2]! - r[0]!, widest });
      }
      hover(home, "tile-a")?.(false);
      // Only there the pointer came onto quick's tile.
      if (way.name === "hover to hover") hover(quick, "tile-b")(false);
      await m.panel.closePanel();
      await sleep(300);
      config.panels = {} as typeof config.panels;
      if (shots.length < 20) failed.push({ setting, fewCaptures: shots.length });
      const lowest = Math.min(...shots.map((s) => s.alpha));
      const faint = shots.filter((s) => s.alpha < FLOOR);
      if (faint.length) failed.push({ setting, faint: faint.length, absent: shots.filter((s) => s.alpha < 0.1).length, of: shots.length, lowest });
      const slide = edge === "right" ? 10 * scale() : 0;
      const off = shots.filter((s) => s.left >= 0 && (placeOf(s) - placeOf(a) < -2 * scale() || placeOf(s) - placeOf(a) > slide + 2 * scale()));
      if (off.length) failed.push({ setting, offPlace: off.length, of: shots.length, first: off[0], at: placeOf(a) });
    }
    app.hide();
    await sleep(200);
  }
  config.panels = {} as typeof config.panels;
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 180_000);

/**
 * Beside a side dock, its tile near the screen's top, where the surface lies against the room's
 * end: a page change to a shorter page, with smooth, elastic and no movement (the look really
 * applies it; none is how it changes with Windows' animations off). In every capture the surface
 * lies inside the window and the part its shape keeps, and one of its edges or its middle stays
 * still as it shrinks (also while a spring overshoots): its top, against the room's end, where it
 * rests.
 */
test.if(own)("beside a side dock near a screen's end, a shorter page neither cuts the surface nor shifts it, smooth, elastic or without motion", async () => {
  const failed: Record<string, unknown>[] = [];
  taskbarPrefs.edge = "left";
  for (const motion of ["smooth", "elastic", "none"] as const) {
    config.motion = motion === "none" ? "smooth" : motion;
    config.panels = (motion === "none" ? { "@look": { animation: "none" } } : {}) as typeof config.panels;
    cursor.set(away.x, 60);
    await m.panel.openPanel(m.specs.home, "");
    await sleep(1000);
    const applied = m.panel.panelLookNow().motion;
    if (applied !== motion) failed.push({ motion, applied });
    const before = await onScreen("pn-frame");
    const seen = captures(1100);
    await sleep(80);
    m.panel.showPage("calendar");
    const raw = await seen;
    const after = await onScreen("pn-frame");
    await m.panel.closePanel();
    await sleep(300);
    if (!before || !after || after.bottom - after.top > before.bottom - before.top - 40) {
      failed.push({ motion, notShorter: [before, after] });
      continue;
    }
    const all = raw.filter((c) => c.cloaked === false && c.top >= 0);
    const cut = all.filter((c) => c.top <= 0 || c.bottom >= c.rect[3]! - c.rect[1]! - 1 || (c.shape && (c.top < c.shape[1]! || c.bottom >= c.shape[3]!)));
    if (cut.length) failed.push({ motion, cut: cut.length, of: all.length, first: { top: cut[0]!.top, bottom: cut[0]!.bottom, shape: cut[0]!.shape?.join(), rect: cut[0]!.rect.join() } });
    // Its top, middle or bottom stays still (a picture taken while one frame replaces another may
    // hold some of each: a few px either way); against the room's top end, its top.
    const still = (["top", "bottom"] as const).map((edge) => Math.max(...all.map((c) => Math.abs(c[edge] - all[0]![edge]))));
    const middle = Math.max(...all.map((c) => Math.abs(c.top + c.bottom - all[0]!.top - all[0]!.bottom) / 2));
    if (Math.min(...still, middle) > 4 * scale()) failed.push({ motion, shifted: { top: still[0], middle, bottom: still[1] }, of: all.length });
    if (Math.abs(after.top - before.top) > 1.5) failed.push({ motion, restsElsewhere: after.top - before.top });
  }
  config.motion = "smooth";
  config.panels = {} as typeof config.panels;
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 60_000);

/**
 * A panel opened on hover: a click on the strip its edge travels while it grows, outside the surface
 * drawn there, takes the focus (as Windows activates a window clicked) but does not pin it, so it goes
 * once the pointer left it; a click on the surface pins it.
 */
test.if(own)("a click on the strip outside a hover panel's surface while it grows does not pin it; one on the surface does", async () => {
  const { LEAVE_MS } = await import("../src/menu/panel-life");
  taskbarPrefs.edge = "bottom";
  config.panels = { "@look": { openOn: "hover" } };
  const stays: Record<string, boolean> = {};
  for (const where of ["strip", "surface"] as const) {
    cursor.set(away.x, away.y);
    const hover = m.panel.panelHover("home", "tile", () => m.panel.togglePanel(m.specs.home, "tile", { page: "calendar" }))!;
    hover(true);
    for (let i = 0; i < 40 && !m.panel.panelOpen(); i++) await sleep(50);
    await sleep(700);
    const surface = (await onScreen("pn-frame"))!;
    let at = { x: surface.x, y: surface.y };
    if (where === "strip") {
      m.panel.showPage("home");
      at = { x: surface.x, y: surface.top - 10 * scale() };
    }
    click(at);
    popup.debug({ type: "input", action: "windowFocus" } as Parameters<AppHandle["debug"]>[0]);
    await sleep(60);
    // The pointer leaves the panel and its tile.
    cursor.set(away.x, away.y);
    post(0x2a3 /* WM_MOUSELEAVE */, 0n, 0n);
    hover(false);
    await sleep(LEAVE_MS + 600);
    stays[where] = m.panel.panelOpen();
    await m.panel.closePanel();
    await sleep(250);
  }
  config.panels = {} as typeof config.panels;
  expect(stays).toEqual({ strip: false, surface: true });
  expect(errors).toEqual([]);
}, 60_000);
