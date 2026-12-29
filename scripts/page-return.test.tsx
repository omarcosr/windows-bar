import { afterAll, beforeAll, expect, test } from "bun:test";
import { dlopen, FFIType } from "bun:ffi";
import { Window, createApp, type AppHandle } from "@tarve/core";
import { ownProcess } from "./own-process";
import { acted, errors, loadPanels } from "./panel-harness";

/**
 * A page that comes back (Esc) takes a click on what the user pressed there before from the first
 * frame after it: through the real popup window (initPanels), placed beside a bottom dock as on the
 * bar (on a screen-sized area left of every monitor, where the real cursor never is), its pages
 * moving natively on their own clock, Esc posted to the window as the keyboard sends it, and the
 * pointer still on the screen (Tarve's own input at that screen point, as the window's client sees
 * it then). Home's date, Quick Settings' power button and a program's row in Processor: clicked,
 * Esc, and the same point clicked again 0 to 200 ms after Esc's release opens the page again; the
 * page going away takes nothing meanwhile. Every service is the test's own (panel-harness).
 */
const own = ownProcess(import.meta.path, { moves: true });
const user32 = dlopen("user32.dll", {
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  GetDpiForWindow: { args: [FFIType.u64], returns: FFIType.u32 },
}).symbols;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let popup: AppHandle;
let windowRect: typeof import("../src/native/win32").windowRect;
let taskbarPrefs: typeof import("../src/services/taskbar-prefs").taskbarPrefs;
let config: typeof import("../src/config").config;
/** What the native side hit with each press, in order. */
const hits: string[] = [];
/** Where the focus went each time the panel's window lost it. */
const blurs: string[] = [];

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels({ running: true });
  ({ windowRect } = await import("../src/native/win32"));
  const { DockWindow } = await import("../src/native/dock-window");
  ({ taskbarPrefs } = await import("../src/services/taskbar-prefs"));
  ({ config } = await import("../src/config"));
  const left = user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 4000;
  const place = DockWindow.placePopup.bind(DockWindow);
  // As the bar places it: above a bottom dock (its own placement), below a top one, centred on the tile beside a side one.
  DockWindow.placePopup = (width, height, gap, area, center, fallback) => {
    const edge = taskbarPrefs.edge;
    if (edge === "top") return { x: left, y: area.y + 56 + gap };
    if (edge === "left" || edge === "right") return { x: left, y: Math.round(area.y + area.height / 2 - height / 2) };
    return place(width, height, gap, { ...area, x: left }, center === null ? null : center - area.x + left, fallback);
  };
  // The tile beside a side dock is the one that placement centres on: the area's middle (with a dock window, DockWindow.along reads it).
  const along = DockWindow.along.bind(DockWindow);
  DockWindow.along = (p, area) => (taskbarPrefs.edge === "left" || taskbarPrefs.edge === "right" ? area.y + area.height / 2 : along(p, area));
  app = createApp(() => <Window title="page return" width={200} height={200} />, { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) });
  await app.ready;
  app.hide();
  popup = await m.panel.initPanels(app);
  popup.onFocusChange((focused, change) => void (focused || blurs.push(change.to ?? "another program's window")));
  popup.onEvent((e) => {
    if (e.type === "pointer" && e.phase === "down") hits.push(e.id ?? "nothing");
  });
}, 60_000);
afterAll(() => app?.close());

type Point = { x: number; y: number };
const hwnd = () => BigInt(popup.nativeHandle() as unknown as number);
const scale = () => user32.GetDpiForWindow(hwnd()) / 96;
const rect = () => windowRect(Number(popup.nativeHandle()) as never);
const input = (i: Record<string, unknown>) => popup.debug({ type: "input", ...i } as Parameters<AppHandle["debug"]>[0]);
/** A still pointer at screen point `p` (physical px), where the popup's client sees it now (logical px). */
const client = (p: Point) => ({ x: (p.x - rect().left) / scale(), y: (p.y - rect().top) / scale() });
/** Node `id` of the page shown, in physical screen px: its layout box lies in its page's scroll content, which its offset shifts. */
async function onScreen(id: string): Promise<Point | undefined> {
  const scroll = m.panel.panelScrollId();
  const boxes = await popup.layoutAsync([id, scroll]);
  const b = boxes?.[id];
  const y = (b?.y ?? 0) - (boxes?.[scroll]?.scrollY ?? 0);
  return b && b.borderWidth > 0 ? { x: rect().left + (b.x + b.borderWidth / 2) * scale(), y: rect().top + (y + b.borderHeight / 2) * scale() } : undefined;
}
function click(at: Point) {
  const p = client(at);
  for (const action of ["move", "down", "up"]) input({ action, ...p });
}
const key = (up: boolean) => user32.PostMessageW(hwnd(), up ? 0x101 : 0x100, 0x1bn /* VK_ESCAPE */, BigInt(1 | (0x01 << 16) | (up ? 0xc0000000 : 0)));
/** Panel `id` closed since `blurred` blurs were seen, told apart: by a blur (another window took the focus, which closes it, as a click elsewhere does) or by itself; nothing while it is open. */
const closedSince = (id: string, blurred: number) =>
  m.panel.panelOpen(id) ? {} : { closed: blurs.length > blurred ? `by a blur: the focus went to ${blurs.slice(blurred).join(", ")}` : "by itself" };

/**
 * Opens `spec` on `first`, clicks `lead` (which opens `next`), then for each delay: Esc (held 60 ms,
 * as a hand presses it), and `delay` ms after its release a click at the same screen point. The page
 * that comes back is judged by what is shown: while the surface's edge still moves to uncover `lead`,
 * the click finds the bare surface and opens nothing (`behind`); anything else must open `next`.
 */
async function returns(name: string, spec: import("../src/menu/panel").PanelSpec, first: string, lead: string, next: string, setup = () => {}) {
  const failed: Record<string, unknown>[] = [];
  const blurred = blurs.length;
  await m.panel.openPanel(spec, "", { page: first });
  setup();
  await sleep(700);
  const at = await onScreen(lead);
  if (!at) return [{ name, missing: lead, ...closedSince(spec.id, blurred) }];
  // The pointer comes onto it, then the first click.
  input({ action: "move", ...client({ x: at.x - 3, y: at.y }) });
  await sleep(30);
  click(at);
  await sleep(700);
  if (m.panel.panelPage() !== next) return [{ name, notOpened: next, page: m.panel.panelPage(), ...closedSince(spec.id, blurred) }];
  for (const delay of [0, 25, 50, 100, 150, 200]) {
    const seen = frames(lead);
    key(false);
    await sleep(60);
    key(true);
    await sleep(delay);
    acted.length = 0;
    const from = hits.length;
    const clicked = performance.now();
    click(at);
    await sleep(700);
    const page = m.panel.panelPage();
    const later = seen().filter((f) => f.t >= clicked);
    const hit = hits.slice(from);
    const edgeMoving = later.length > 1 && Math.abs(later[0]!.area - later.at(-1)!.area) > 0.5;
    const bare = hit.length > 0 && hit.every((id) => id === "pn-frame" || id.startsWith("pn-frame/"));
    if (page === first && !acted.length && bare && edgeMoving) behind.push(`${name} at ${delay} ms`);
    else if (page !== next || acted.length) failed.push({ name, delay, page, hit, acted: [...acted] });
    // Back on the page it opens, as before the next round.
    if (page !== next) {
      click(at);
      await sleep(700);
    }
  }
  await m.panel.closePanel();
  await sleep(300);
  return failed;
}
/** Clicks that came while the edge had not yet uncovered what they were aimed at. */
const behind: string[] = [];

test.if(own)("a page that comes back takes a click at a still pointer from the first frame after Esc, and the page going away takes nothing", async () => {
  taskbarPrefs.edge = "bottom";
  const failed = [
    ...(await returns("Home: the date", m.specs.home, "home", "hp-date", "calendar", () => m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime()))),
    ...(await returns("Quick Settings: the power button", m.specs.quick, "main", "qs-session", "session")),
    ...(await returns("Processor: a program's row", m.specs.processor, "main", "pp-row-chrome", "process")),
  ];
  if (behind.length) console.log(`before the edge uncovered it: ${behind.join(", ")}`);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 120_000);

type Frame = { t: number; page: string; area: number; lead?: number };
/** Every frame the popup draws from now until the returned function is called: its page, the page area's height, and `lead`'s middle on the screen (physical px). */
function frames(lead: string) {
  const out: Frame[] = [];
  let on = true;
  const area = m.panel.panelAreaId();
  let last = -Infinity;
  const tick = (t: number) => {
    if (on) popup.requestAnimationFrame(tick);
    // Callbacks of one frame share its time.
    if (t - last < 2) return;
    last = t;
    const scroll = m.panel.panelScrollId();
    const box = popup.layout([area, lead, scroll]);
    const l = box?.[lead];
    const y = (l?.y ?? 0) - (box?.[scroll]?.scrollY ?? 0);
    out.push({ t, page: m.panel.panelPage(), area: box?.[area]?.borderHeight ?? NaN, lead: l && l.borderWidth > 0 ? rect().top + (y + l.borderHeight / 2) * scale() : undefined });
  };
  popup.requestAnimationFrame(tick);
  return () => ((on = false), out);
}

/** How many frames the page area's height changed on, and whether it only went one way. */
function steps(list: Frame[]) {
  const deltas = list.slice(1).map((f, i) => f.area - list[i]!.area);
  const oneWay = deltas.every((d) => d >= -0.5) || deltas.every((d) => d <= 0.5);
  return { oneWay, moving: deltas.filter((d) => Math.abs(d) > 0.5).length };
}

type Look = { animation: string; speed: number };
/**
 * `lead` on `first` opens `next`; Esc (after `escAfter` ms: mid-way when short) brings `first` back.
 * Each frame from the first after Esc: `lead` within 1 px of where it rested before, and the page
 * area's height moving to its target over frames (one way, for a look without bounce). How fast it
 * moves at each frame's time is page-motion's to judge, on a clock the test steps: here a frame's
 * layout is read when its callback runs, whatever the machine's load. Returns the failures and the
 * frame gaps of both moves.
 */
async function lands(name: string, spec: import("../src/menu/panel").PanelSpec, first: string, lead: string, next: string, look: Look, edge: string, escAfter = 700, setup = () => {}) {
  taskbarPrefs.edge = edge as typeof taskbarPrefs.edge;
  config.panels = { "@look": { ...look, ...(spec.id === "quick" && name.includes("scroll") ? { maxHeight: 400 } : {}) } } as typeof config.panels;
  const setting = `${name} | ${edge} ${look.animation} ${look.speed}% | Esc after ${escAfter} ms`;
  const blurred = blurs.length;
  await m.panel.openPanel(spec, "", { page: first });
  setup();
  await sleep(700);
  const at = await onScreen(lead);
  if (!at) return { failed: [{ setting, missing: lead, ...closedSince(spec.id, blurred) }], gaps: [] as number[][] };
  const forward = frames(lead);
  click(at);
  await sleep(escAfter);
  const went = forward();
  if (escAfter >= 700 && m.panel.panelPage() !== next) return { failed: [{ setting, notOpened: next, ...closedSince(spec.id, blurred) }], gaps: [] };
  const back = frames(lead);
  key(false);
  await sleep(60);
  key(true);
  await sleep(800);
  const all = back();
  const failed: Record<string, unknown>[] = [];
  const came = all.findIndex((f) => f.page === first);
  const after = came < 0 ? [] : all.slice(came);
  if (!after.length || all.at(-1)!.page !== first) failed.push({ setting, notBack: all.at(-1)?.page });
  const off = after.filter((f) => f.lead === undefined || Math.abs(f.lead - at.y) > 1);
  if (off.length) failed.push({ setting, leadOff: off.slice(0, 4).map((f) => `#${after.indexOf(f)}:${f.lead === undefined ? "hidden" : +(f.lead - at.y).toFixed(1)}`), of: after.length });
  const moving = after.length && Math.abs(after[0]!.area - after.at(-1)!.area) > 0.5;
  if (look.animation !== "none" && moving) {
    const here = steps(after);
    if (here.moving < 3) failed.push({ setting, movingFrames: here.moving });
    if (look.animation === "smooth" && !here.oneWay) failed.push({ setting, notOneWay: after.map((f) => Math.round(f.area)).join(",") });
  }
  await m.panel.closePanel();
  await sleep(300);
  const gap = (list: Frame[]) => list.slice(1).map((f, i) => f.t - list[i]!.t);
  return { failed, gaps: [gap(went), gap(after)] };
}

test.if(own)("going back the panel's height moves over frames to its place, and the page that comes back is at its place from its first frame", async () => {
  const home = () => m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());
  const calendarFirst = () => (home(), (m.homeHarness.state.start = "calendar"));
  const smooth = { animation: "smooth", speed: 100 };
  const runs = [
    ...["bottom", "top", "left"].map((edge) => () => lands("Home grows back", m.specs.home, "home", "hp-date", "calendar", smooth, edge, 700, home)),
    ...["bottom", "top", "right"].map((edge) => () => lands("Home shrinks back", m.specs.home, "calendar", "hp-home", "home", smooth, edge, 700, calendarFirst)),
    ...[50, 200].map((speed) => () => lands("Home grows back", m.specs.home, "home", "hp-date", "calendar", { animation: "smooth", speed }, "bottom", 700, home)),
    () => lands("Home grows back", m.specs.home, "home", "hp-date", "calendar", { animation: "elastic", speed: 100 }, "bottom", 700, home),
    () => lands("Home grows back", m.specs.home, "home", "hp-date", "calendar", { animation: "none", speed: 100 }, "bottom", 700, home),
    // Esc while the calendar still comes in.
    () => lands("Home, Esc mid-way", m.specs.home, "home", "hp-date", "calendar", smooth, "bottom", 90, home),
    () => lands("Quick Settings, a scrolling page", m.specs.quick, "main", "qs-session", "session", smooth, "bottom", 700, () => popup.scrollTo(m.panel.panelScrollId(), { y: "end" })),
  ];
  const failed: Record<string, unknown>[] = [];
  const forwardGaps: number[] = [];
  const backGaps: number[] = [];
  for (const run of runs) {
    const result = await run();
    failed.push(...result.failed);
    forwardGaps.push(...(result.gaps[0] ?? []));
    backGaps.push(...(result.gaps[1] ?? []));
  }
  const p = (list: number[], q: number) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)] ?? NaN;
  console.log(`frame gaps ms: forward median ${p(forwardGaps, 0.5).toFixed(1)} p95 ${p(forwardGaps, 0.95).toFixed(1)} max ${Math.max(...forwardGaps).toFixed(1)} | back median ${p(backGaps, 0.5).toFixed(1)} p95 ${p(backGaps, 0.95).toFixed(1)} max ${Math.max(...backGaps).toFixed(1)}`);
  config.panels = {} as typeof config.panels;
  taskbarPrefs.edge = "bottom";
  expect(failed).toEqual([]);
  expect(p(backGaps, 0.95)).toBeLessThanOrEqual(p(forwardGaps, 0.95) * 1.5 + 2);
  expect(errors).toEqual([]);
}, 120_000);
