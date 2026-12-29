import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Text, View, Window, createTestRenderer, signal, store, type TestRenderer } from "@tarve/core";
import type { NativeEvent } from "@tarve/core/protocol";
import type { PanelSpec } from "../src/menu/panel";
import { ownProcess } from "./own-process";
import { assistive, bridge, errors, loadPanels, readPng } from "./panel-harness";

/**
 * How a panel's pages move, on the native motion clock stepped by the test (one 16 ms frame at a
 * time), so each value is the transition's own at that frame's time, whatever the machine's load:
 * going back, the page area's height follows the same curve as going forward from the first frame
 * (no catch-up, no jump), at every speed, with and without bounce, on a scrolling page and when Esc
 * comes mid-way; a page left mid-slide comes back from where it is; a page that grows by itself
 * glides with the moving edge; with reduced motion a page change is immediate. The surface keeps its
 * window's side by the bar, as the popup does (PanelWindow).
 */
const own = ownProcess(import.meta.path, { moves: true });

let m: Awaited<ReturnType<typeof loadPanels>>;
let r: TestRenderer;
let config: typeof import("../src/config").config;
let taskbarPrefs: typeof import("../src/services/taskbar-prefs").taskbarPrefs;
const side = signal<"start" | "center" | "end">("end");
const grown = store({ more: false });

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels();
  config = (await import("../src/config")).config;
  taskbarPrefs = (await import("../src/services/taskbar-prefs")).taskbarPrefs;
  r = await createTestRenderer(
    () => (
      <Window title="page motion" width={520} height={1300} theme={m.barTheme()}>
        <View style={{ height: "100%", padding: 12, justify: side }}>
          <m.panel.PanelSurface />
        </View>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, bridge, onError: ({ error, source }) => errors.push(`[${source}] ${error instanceof Error ? error.message : String(error)}`) },
  );
}, 120_000);
afterAll(() => r?.close());

const FRAME = 16;
/** Every change drawn, the motion clock held still. */
async function quiet() {
  let last = "";
  for (let same = 0; same < 3; ) {
    await new Promise((done) => setTimeout(done, 5));
    const s = await r.inspect();
    const now = `${s.frames} ${s.layouts} ${s.paints}`;
    same = now === last ? same + 1 : 0;
    last = now;
  }
}
/** One frame of the motion clock, and what it draws. */
async function frame() {
  await r.advanceMotion(FRAME);
  await quiet();
}
async function rest() {
  for (let i = 0; i < 6; i++) {
    await r.advanceMotion(500);
    await quiet();
  }
}
const box = async (id: string) => (await r.app.layoutAsync([id]))?.[id];
const areaHeight = async () => (await box(m.panel.panelAreaId()))!.borderHeight;

function dock(edge: "top" | "bottom" | "left") {
  taskbarPrefs.edge = edge;
  side.value = edge === "top" ? "start" : edge === "bottom" ? "end" : "center";
}
const look = (values: Record<string, unknown>) => (config.panels = { "@look": values });

/** The area's height on each frame from `change` (made with the clock still) until it rests, as the share of its way there. */
async function curve(change: () => void) {
  const from = await areaHeight();
  change();
  await quiet();
  const heights: number[] = [await areaHeight()];
  for (let i = 0; i < 60; i++) {
    await frame();
    heights.push(await areaHeight());
  }
  const to = heights.at(-1)!;
  return { from, to, share: heights.map((h) => (to === from ? 1 : (h - from) / (to - from))) };
}

const blank: PanelSpec = { id: "blank", width: 360, View: () => <View style={{ height: 40 }} /> };
/**
 * Shows `spec` on `page` with its pages drawn afresh, as each popup opening does: shown again over
 * itself, a page keeps its node and Tarve tells no size it already told.
 */
async function open(spec: PanelSpec, page: string) {
  m.panel.previewPanel(blank, 1100, { page: "blank" });
  await quiet();
  m.panel.previewPanel(spec, 1100, { page });
}

const home = () => m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());

test.if(own)("going back, the page area's height follows the forward move's curve frame by frame from the first", async () => {
  const failed: Record<string, unknown>[] = [];
  const cases = [
    ...(["bottom", "left"] as const).flatMap((edge) => ["smooth", "elastic"].flatMap((animation) => [50, 100, 200].map((speed) => ({ edge, animation, speed, scroll: false })))),
    { edge: "bottom" as const, animation: "smooth", speed: 100, scroll: true },
    { edge: "bottom" as const, animation: "elastic", speed: 100, scroll: true },
  ];
  for (const c of cases) {
    dock(c.edge);
    const spec = c.scroll ? m.specs.quick : m.specs.home;
    look({ animation: c.animation, speed: c.speed, ...(c.scroll ? { maxHeight: 400 } : {}) });
    await open(spec, c.scroll ? "main" : "home");
    home();
    await rest();
    const next = c.scroll ? "session" : "calendar";
    const forward = await curve(() => m.panel.showPage(next));
    await rest();
    const back = await curve(() => m.panel.backPage());
    await rest();
    const setting = `${c.scroll ? "Quick (scrolls)" : "Home"} ${c.edge} ${c.animation} ${c.speed}%`;
    if (Math.abs(forward.to - forward.from) < 40) failed.push({ setting, noMove: [forward.from, forward.to] });
    const off = back.share.map((s, i) => +(s - forward.share[i]!).toFixed(3)).filter((d) => Math.abs(d) > 0.02);
    if (off.length) failed.push({ setting, back: back.share.slice(0, 6).map((s) => +s.toFixed(3)), forward: forward.share.slice(0, 6).map((s) => +s.toFixed(3)) });
  }
  // Esc while the calendar still comes in: the height turns back from where it is, never faster than it moved.
  dock("bottom");
  look({ animation: "smooth", speed: 100 });
  await open(m.specs.home, "home");
  home();
  await rest();
  const heights: number[] = [];
  m.panel.showPage("calendar");
  await quiet();
  for (let i = 0; i < 6; i++) {
    await frame();
    heights.push(await areaHeight());
  }
  m.panel.backPage();
  await quiet();
  heights.push(await areaHeight());
  for (let i = 0; i < 30; i++) {
    await frame();
    heights.push(await areaHeight());
  }
  const steps = heights.slice(1).map((h, i) => Math.abs(h - heights[i]!));
  const fastest = Math.max(...steps.slice(0, 5));
  if (Math.max(...steps.slice(5)) > fastest * 1.2 + 1) failed.push({ reversal: heights.map(Math.round).join(",") });
  config.panels = {} as typeof config.panels;
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 170_000);

/** The leftmost pixel of node `id`'s row that stands out from the surface (its text), in layout px, on the window's picture now. */
async function leftEdge(id: string, file: string) {
  const b = (await box(id))!;
  const frameBox = (await box("pn-frame"))!;
  const path = join(process.env.TEMP ?? ".", file);
  await r.capture(path);
  const png = readPng(path);
  const scale = (await r.inspect()).scale;
  const y = Math.round((b.y + b.borderHeight / 2) * scale);
  const ground = png.at(Math.round((frameBox.x + 4) * scale), y);
  for (let x = Math.round((frameBox.x + 6) * scale); x < Math.round((frameBox.x + frameBox.borderWidth - 6) * scale); x++) {
    const p = png.at(x, y);
    if (Math.abs(p[0]! - ground[0]!) + Math.abs(p[1]! - ground[1]!) + Math.abs(p[2]! - ground[2]!) > 45) return x / scale;
  }
  return undefined;
}

test.if(own)("Esc while the page left still slides away: it comes back from where it is, not from its place", async () => {
  dock("bottom");
  look({ animation: "smooth", speed: 100 });
  await open(m.specs.home, "home");
  home();
  await rest();
  const resting = (await leftEdge("hp-date", "motion-rest.png"))!;
  m.panel.showPage("calendar");
  await quiet();
  // 32 ms into the slide (of about 200): the date is visible, its page partly faded and shifted left.
  for (let i = 0; i < 2; i++) await frame();
  const before = (await leftEdge("hp-date", "motion-left.png"))!;
  m.panel.backPage();
  await quiet();
  const offsets = [+(before - resting).toFixed(1)];
  for (let i = 0; i < 20; i++) {
    await frame();
    const x = await leftEdge("hp-date", `motion-back-${i}.png`);
    offsets.push(x === undefined ? NaN : +(x - resting).toFixed(1));
  }
  config.panels = {} as typeof config.panels;
  // It was off its place as Esc came, and the first frame after shows it near there, then nearer each frame.
  expect(offsets[0]).toBeLessThan(-6);
  expect(Math.abs(offsets[1]! - offsets[0]!)).toBeLessThan(Math.abs(offsets[0]!) / 2);
  for (let i = 2; i < offsets.length; i++) expect(Math.abs(offsets[i]!)).toBeLessThanOrEqual(Math.abs(offsets[i - 1]!) + 0.6);
  expect(Math.abs(offsets.at(-1)!)).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("beside a bottom dock a page that grows by itself glides with the top edge: what is at its top stays shown", async () => {
  dock("bottom");
  const growing: PanelSpec = {
    id: "disks",
    width: 360,
    View: () => (
      <View style={{ gap: 8 }}>
        <Text id="grow-title">Title</Text>
        {grown.more ? <View style={{ height: 160 }} /> : null}
        <View style={{ height: 120 }} />
      </View>
    ),
  };
  look({ animation: "smooth", speed: 100 });
  grown.more = false;
  await open(growing, "main");
  await rest();
  const start = (await box("grow-title"))!.y;
  grown.more = true;
  await quiet();
  const ys: number[] = [];
  const hidden: number[] = [];
  for (let i = 0; i < 30; i++) {
    const title = (await box("grow-title"))!;
    const area = (await box(m.panel.panelAreaId()))!;
    ys.push(+title.y.toFixed(1));
    if (title.y < area.y - 0.5) hidden.push(i);
    await frame();
  }
  grown.more = false;
  config.panels = {} as typeof config.panels;
  // Shown on every frame, it moves up with the edge, a step at a time, to 168 px above where it was.
  expect(hidden).toEqual([]);
  expect(start - ys[0]!).toBeLessThan(40);
  expect(start - ys.at(-1)!).toBeCloseTo(168, 0);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("with reduced motion Esc shows the page that comes back at once, never a blank frame", async () => {
  dock("bottom");
  look({ animation: "smooth", speed: 100 });
  const environment = (reducedMotion: boolean) => assistive({ type: "environment", fontScale: 1, reducedMotion, pointer: "fine" } as unknown as NativeEvent as never);
  environment(true);
  await quiet();
  await open(m.specs.home, "home");
  home();
  await rest();
  m.panel.showPage("calendar");
  await rest();
  m.panel.backPage();
  // The first frame after Esc, the clock still.
  await quiet();
  const b = (await box("hp-date"))!;
  const scale = (await r.inspect()).scale;
  const path = join(process.env.TEMP ?? ".", "motion-reduced.png");
  await r.capture(path);
  const png = readPng(path);
  const y = Math.round((b.y + b.borderHeight / 2) * scale);
  let contrast = 0;
  const ground = png.at(Math.round((b.x - 6) * scale), y);
  for (let x = Math.round(b.x * scale); x < Math.round((b.x + b.borderWidth) * scale); x++) {
    const p = png.at(x, y);
    contrast = Math.max(contrast, Math.abs(p[0]! - ground[0]!) + Math.abs(p[1]! - ground[1]!) + Math.abs(p[2]! - ground[2]!));
  }
  environment(false);
  config.panels = {} as typeof config.panels;
  expect(m.panel.panelPage()).toBe("home");
  expect(contrast).toBeGreaterThan(150);
  expect(errors).toEqual([]);
}, 60_000);
