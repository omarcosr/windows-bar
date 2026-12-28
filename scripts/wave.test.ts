import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Wave, crestTop, overshoot, type WaveSettings, type WaveSpan } from "../src/dock/wave";
import { paintCrest, type CrestFrame } from "../src/dock/wave-paint";

/** His bar: elastic motion at 65 (motion.ts bounceOf), the icons' bell over 44 px slots. */
const SETTINGS: WaveSettings = { height: 12, reach: 84, rise: 340, bounce: 0.59, still: false };
/** His screen's width, a full bar's square ends. */
const FULL: WaveSpan = { start: 0, length: 2560, corner: 0 };
/** A floating bar, its rounded ends 12 px each. */
const FLOATING: WaveSpan = { start: 700, length: 500, corner: 12 };

const profile = (wave: Wave, span = FULL, step = 1) => {
  const count = Math.floor(span.length / step) + 1;
  const out = new Float32Array(count);
  wave.heights(span, span.start, span.length, count, out);
  return out;
};
const highest = (a: Float32Array) => a.reduce((m, v) => Math.max(m, v), 0);
const peakAt = (a: Float32Array, span = FULL, step = 1) => span.start + a.indexOf(highest(a)) * step;
const most = (a: Float32Array, b: Float32Array) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

/** Steps a 240 Hz display's frames for `seconds`; the frame it came to rest on (Infinity: it did not). */
function run(wave: Wave, seconds: number, each?: (frame: number) => void) {
  const frames = Math.round(seconds * 240);
  for (let i = 0; i < frames; i++) {
    each?.(i);
    if (!wave.step(1 / 240)) return i + 1;
  }
  return Infinity;
}

test("at rest the edge is straight, and nothing runs", () => {
  const wave = new Wave(SETTINGS);
  expect(wave.flat).toBe(true);
  expect(wave.moving).toBe(false);
  expect(wave.step(1 / 240)).toBe(false);
  expect(wave.extent(FULL)).toBeNull();
  expect(highest(profile(wave))).toBe(0);
});

test("the pointer raises one crest under it, overshooting its height a little with elastic motion, and none elsewhere", () => {
  const wave = new Wave(SETTINGS);
  expect(wave.pointer(800)).toBe(true);
  let top = 0;
  run(wave, 2, () => (top = Math.max(top, highest(profile(wave, FULL, 4)))));
  expect(top).toBeGreaterThan(SETTINGS.height * 1.1);
  expect(top).toBeLessThanOrEqual(crestTop(SETTINGS) + 0.01);
  const edge = profile(wave);
  expect(highest(edge)).toBeCloseTo(SETTINGS.height, 2);
  expect(Math.abs(peakAt(edge) - 800)).toBeLessThanOrEqual(1);
  // One crest: rising to its peak and falling from it, flat everywhere else.
  const risen = [...edge.keys()].filter((i) => edge[i]! > 0);
  expect(risen.at(-1)! - risen[0]! + 1).toBe(risen.length);
  expect(risen.length).toBeLessThanOrEqual(2 * SETTINGS.reach + 1);
  const turns = edge.slice(1, -1).filter((v, i) => (v - edge[i]!) * (edge[i + 2]! - v) < 0).length;
  expect(turns).toBe(1);
  // Smooth: no step between neighbouring px.
  expect(Math.max(...edge.slice(1).map((v, i) => Math.abs(v - edge[i]!)))).toBeLessThan(0.3);
});

test("without bounce it rises to its height without overshooting", () => {
  const wave = new Wave({ ...SETTINGS, bounce: 0 });
  wave.pointer(400);
  let top = 0;
  run(wave, 2, () => (top = Math.max(top, highest(profile(wave, FULL, 4)))));
  expect(top).toBeLessThanOrEqual(SETTINGS.height + 0.01);
  expect(overshoot(0)).toBe(0);
  expect(crestTop({ height: 12, bounce: 0.59 })).toBeCloseTo(12 * (1 + overshoot(0.59)), 5);
});

test("it follows the pointer a little behind, leaning back and trailing, then sinks back flat and stops", () => {
  const wave = new Wave(SETTINGS);
  // 1200 px/s for 0.8 s, as a hand sweeps along the bar.
  expect(run(wave, 0.8, (i) => wave.pointer(200 + i * 5))).toBe(Infinity);
  const pointer = 200 + (0.8 * 240 - 1) * 5;
  const edge = profile(wave);
  const peak = peakAt(edge);
  expect(peak).toBeLessThan(pointer);
  expect(peak).toBeGreaterThan(pointer - 160);
  // Longer behind it than ahead.
  const [from, to] = wave.extent(FULL)!;
  expect(peak - from).toBeGreaterThan((to - peak) * 1.3);
  wave.pointer(null);
  const settled = run(wave, 5);
  expect(settled).toBeLessThan(240 * 2);
  expect(wave.flat).toBe(true);
  expect(wave.moving).toBe(false);
  expect(highest(profile(wave))).toBe(0);
  expect(wave.step(1 / 240)).toBe(false);
});

test("each frame of a sweep changes the edge by about a pixel at most, coming, going and coming back", () => {
  const wave = new Wave(SETTINGS);
  let before = profile(wave, FULL, 2);
  let worst = 0;
  run(wave, 2.5, (i) => {
    wave.pointer(i < 300 ? 100 + i * 3.5 : i < 360 ? null : 1200 - (i - 360) * 3.5);
    const now = profile(wave, FULL, 2);
    worst = Math.max(worst, most(now, before));
    before = now;
  });
  // 840 px/s along the bar.
  expect(worst).toBeLessThan(1.25);
});

test("on a floating bar it fades to nothing before the rounded corners, lower near them, without a kink", () => {
  for (const at of [FLOATING.start + 4, FLOATING.start + FLOATING.length - 30]) {
    const wave = new Wave(SETTINGS);
    wave.pointer(at);
    run(wave, 2);
    const step = 0.25;
    const edge = profile(wave, FLOATING, step);
    const along = (i: number) => FLOATING.start + i * step;
    // Nothing on the corners nor past them.
    expect(highest(edge.filter((_, i) => along(i) <= FLOATING.start + FLOATING.corner || along(i) >= FLOATING.start + FLOATING.length - FLOATING.corner))).toBe(0);
    expect(wave.heightAt(FLOATING.start - 5, FLOATING)).toBe(0);
    expect(highest(edge)).toBeGreaterThan(0.5);
    expect(highest(edge)).toBeLessThan(SETTINGS.height * 0.9);
    // Smooth: its slope changes little from one quarter px to the next.
    const slope = edge.slice(1).map((v, i) => (v - edge[i]!) / step);
    expect(Math.max(...slope.slice(1).map((v, i) => Math.abs(v - slope[i]!)))).toBeLessThan(0.05);
  }
  // In the middle it is whole.
  const wave = new Wave(SETTINGS);
  wave.pointer(FLOATING.start + FLOATING.length / 2);
  run(wave, 2);
  expect(highest(profile(wave, FLOATING))).toBeCloseTo(SETTINGS.height, 2);
});

test("a full bar's square end cuts the crest: nothing past it", () => {
  const wave = new Wave(SETTINGS);
  wave.pointer(10);
  run(wave, 2);
  expect(wave.heightAt(5, FULL)).toBeGreaterThan(10);
  expect(wave.heightAt(-1, FULL)).toBe(0);
  expect(wave.extent(FULL)![0]).toBe(0);
});

test("with Windows' animations off, or the look's None, the edge stays straight", () => {
  const wave = new Wave({ ...SETTINGS, still: true });
  expect(wave.pointer(700)).toBe(false);
  expect(wave.step(1 / 240)).toBe(false);
  expect(wave.flat).toBe(true);
  // Turned off under way, it is straight at once.
  const moving = new Wave(SETTINGS);
  moving.pointer(700);
  run(moving, 0.2);
  expect(moving.flat).toBe(false);
  expect(moving.set({ ...SETTINGS, still: true })).toBe(false);
  expect(moving.flat).toBe(true);
  expect(highest(profile(moving))).toBe(0);
});

test("its height follows the setting", () => {
  for (const height of [6, 12, 24]) {
    const wave = new Wave({ ...SETTINGS, height });
    wave.pointer(850);
    run(wave, 2);
    expect(highest(profile(wave))).toBeCloseTo(height, 2);
  }
});

test("a config from before, still holding the wave's movement, loads; the height is held to 6–24 px", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-wave-config-"));
  try {
    mkdirSync(join(appData, "windows-bar"), { recursive: true });
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, widgets: [], mode: "floating", barEdge: "wave", waveHeight: 30, waveMotion: "always" }));
    const code = `const c = await import("./src/config.ts"); console.log(JSON.stringify({ edge: c.config.barEdge, mode: c.config.mode, height: c.waveHeight(), wave: c.waveBar() })); process.exit(0);`;
    const result = Bun.spawnSync([process.execPath, "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    const out = new TextDecoder().decode(result.stdout).trim().split("\n").at(-1)!;
    expect(JSON.parse(out)).toEqual({ edge: "wave", mode: "floating", height: 24, wave: true });
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
});

// ---------- the crest's window ----------

test("once the crest stands still nothing runs, also after the app's colour changed and the bar no longer paints it", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-wave-window-"));
  // The crest's window and the dock's are made up: nothing is shown, nothing of the bar's touched.
  const code = `
    import { mock } from "bun:test";
    let shows = 0;
    class Layered {
      hwnd = 0;
      shown = false;
      picture(width, height) { return { pixels: new Uint32Array(width * height), stride: width }; }
      show() { shows++; this.shown = true; }
      hide() { this.shown = false; }
      restack() {}
      dispose() {}
    }
    mock.module("./src/native/layered-window.ts", () => ({ LayeredWindow: Layered }));
    const core = await import("@tarve/core");
    mock.module("@tarve/core", () => ({ ...core, setWindowPeek: () => {} }));
    const win32 = await import("./src/native/win32.ts");
    mock.module("./src/native/win32.ts", () => ({ ...win32, windowRect: () => ({ left: 0, top: 1030, right: 1920, bottom: 1080 }), lastRefresh: () => ({ at: 0, period: 1000 / 60 }) }));
    const picture = await import("./src/native/desktop-picture.ts");
    mock.module("./src/native/desktop-picture.ts", () => ({ ...picture, wallpaperPixels: async () => null }));
    const dockWindow = await import("./src/native/dock-window.ts");
    mock.module("./src/native/dock-window.ts", () => ({ ...dockWindow, cloak: () => {} }));
    const { DockWindow } = dockWindow;
    Object.assign(DockWindow, { handle: () => 1, scale: () => 1, cloaked: () => false, onCloak: () => () => {} });
    const { config } = await import("./src/config.ts");
    const { GLASS_BAR } = await import("./src/glass/state.ts");
    const { dockUi } = await import("./src/dock/state.ts");
    const { initWave, refreshWave, waveColour, wavePointer } = await import("./src/dock/wave-window.tsx");
    Object.assign(config, { mode: "full", material: "default", reserveSpace: true, autoHide: false, fullFollowsApp: true, barEdge: "wave", waveHeight: 12, motion: "elastic", pointerLight: false });
    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
    const app = {
      onWindowChange: () => () => {},
      requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 16),
      layoutAsync: async (ids) => Object.fromEntries(ids.filter((id) => id === GLASS_BAR).map((id) => [id, { x: 0, y: 2, width: 1920, height: 48, borderWidth: 1920, borderHeight: 48 }])),
    };
    dockUi.shown = true;
    initWave(app);
    await sleep(400);
    /** The app's colour changes with no crest up, the bar stops painting it, the pointer raises a crest and rests: the frames drawn once it stands still. */
    const after = async (stop) => {
      waveColour("rgb(0,0,0)", "rgb(200,0,0)", 60, 8, 50);
      await sleep(150);
      stop();
      refreshWave();
      await sleep(100);
      wavePointer(600);
      await sleep(2000);
      const before = shows;
      await sleep(400);
      const still = shows - before;
      wavePointer(null);
      await sleep(1500);
      return { risen: before > 0, still };
    };
    const result = {
      followOff: await after(() => (config.fullFollowsApp = false)),
      autoHide: await after(() => Object.assign(config, { fullFollowsApp: true, autoHide: true })),
    };
    console.log(JSON.stringify(result));
    process.exit(0);`;
  try {
    const run = Bun.spawnSync([process.execPath, "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    const out = new TextDecoder().decode(run.stdout).trim();
    if (!out) throw new Error(new TextDecoder().decode(run.stderr));
    const got = JSON.parse(out.split("\n").at(-1)!);
    expect(got).toEqual({ followOff: { risen: true, still: 0 }, autoHide: { risen: true, still: 0 } });
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 40_000);

// ---------- the crest's picture ----------

const ARGB = (v: number) => [(v >>> 16) & 255, (v >>> 8) & 255, v & 255, v >>> 24];

function frame(heights: number[], over: Partial<CrestFrame> = {}): { pixels: Uint32Array; f: CrestFrame } {
  const width = heights.length;
  const room = 8;
  const inside = over.inside ?? 0;
  const top = new Float32Array(width * 4);
  // The bar's row: a dark blue at 80 %, premultiplied.
  for (let i = 0; i < width; i++) top.set([20 * 0.8, 30 * 0.8, 90 * 0.8, 255 * 0.8], i * 4);
  const f: CrestFrame = { edge: "bottom", width, height: room + inside, room, inside, heights: Float32Array.from(heights), top, under: { kind: "flat", colour: [200, 100, 0, 255] }, left: 0, topEdge: 0, light: null, line: 1, ...over };
  const pixels = new Uint32Array(width * f.height).fill(0xdeadbeef);
  paintCrest(pixels, width, f);
  return { pixels, f };
}

test("the crest's picture is the bar's colours over what it lets through, up to its outline, and nothing else", () => {
  const { pixels, f } = frame([0, 2.5, 5]);
  const at = (x: number, out: number) => ARGB(pixels[(f.height - 1 - out) * f.width + x]!);
  const bar = [16 + 200 * 0.2, 24 + 100 * 0.2, 72, 255].map(Math.round);
  // Where the crest stands none: nothing.
  for (let out = 0; out < f.room; out++) expect(at(0, out)).toEqual([0, 0, 0, 0]);
  // Under its outline the bar's colour; the px the outline crosses as much of it as the crest covers.
  expect(at(1, 0)).toEqual(bar);
  expect(at(1, 1)).toEqual(bar);
  expect(at(1, 2)).toEqual(bar.map((v) => Math.round(v * 0.5)));
  expect(at(1, 3)).toEqual([0, 0, 0, 0]);
  for (let out = 0; out < 5; out++) expect(at(2, out)).toEqual(bar);
  expect(at(2, 5)).toEqual([0, 0, 0, 0]);
});

test("inside the bar the crest takes its rim smoothly as it rises, all its px alike, all of it `fade` px high, without the lights the dock draws there, and a light runs along its outline only", () => {
  const { pixels, f } = frame([0.5, 1, 2, 4, 6], { inside: 2, fade: 4 });
  const at = (x: number, out: number) => ARGB(pixels[(f.height - 1 - (out + f.inside)) * f.width + x]!);
  // Smoothstep of the height over `fade`: 0.043, 0.156, a half, all.
  expect([0, 1, 2, 3, 4].map((x) => at(x, -1)[3])).toEqual([11, 40, 128, 255, 255]);
  for (let x = 0; x < 5; x++) expect(at(x, -2)).toEqual(at(x, -1));
  // The pools of light the dock draws over the bar: on the crest past the edge, not again under them inside it.
  const bare = new Float32Array(3 * 4);
  for (let i = 0; i < 3; i++) bare.set([0, 0, 0, 255], i * 4);
  const pooled = frame([0, 0.5, 3], { inside: 2, bare });
  const pooledAt = (out: number) => ARGB(pooled.pixels[(pooled.f.height - 1 - (out + 2)) * 3 + 2]!);
  expect(pooledAt(-1)).toEqual([0, 0, 0, 255]);
  expect(pooledAt(0)).toEqual(at(3, 0));
  const light = new Float32Array(3 * 4);
  light.set([255 * 0.25, 255 * 0.25, 255 * 0.25, 255 * 0.25], 2 * 4);
  const lit = frame([0, 0, 3], { light, line: 1 });
  const litAt = (out: number) => ARGB(lit.pixels[(lit.f.height - 1 - out) * lit.f.width + 2]!);
  const plain = ARGB(frame([0, 0, 3]).pixels[(lit.f.height - 1) * 3 + 2]!);
  expect(litAt(0)).toEqual(plain);
  expect(litAt(1)).toEqual(plain);
  expect(litAt(2)[0]).toBeGreaterThan(plain[0]!);
});

test("on the ground the strip is left out on, what is under fills the px past the line around the crest and in what it leaves of its outline px; only the px drawn now change", () => {
  const { pixels, f } = frame([0, 2.5, 0], { ground: 3, from: 0, to: 2 });
  const at = (x: number, out: number) => ARGB(pixels[(f.height - 1 - out) * f.width + x]!);
  const under = [200, 100, 0, 255];
  const bar = [16 + 200 * 0.2, 24 + 100 * 0.2, 72, 255].map(Math.round);
  for (let out = 0; out < 3; out++) expect(at(0, out)).toEqual(under);
  for (let out = 3; out < f.room; out++) expect(at(0, out)).toEqual([0, 0, 0, 0]);
  expect(at(1, 0)).toEqual(bar);
  expect(at(1, 1)).toEqual(bar);
  expect(at(1, 2)).toEqual(bar.map((v, c) => Math.round((v + under[c]!) / 2)));
  expect(at(1, 3)).toEqual([0, 0, 0, 0]);
  for (let out = 0; out < f.room; out++) expect(pixels[(f.height - 1 - out) * f.width + 2]).toBe(0xdeadbeef);
});
