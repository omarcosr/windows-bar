import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { layOver, light, shown } from "../src/dock/blend";
import { Wave, crestTop, overshoot, type WaveSettings, type WaveSpan } from "../src/dock/wave";
import { outOfBar, paintCrest, type CrestFrame } from "../src/dock/wave-paint";
import { raster } from "../src/glass/crystal";
import { edgeDetail, edgeRow } from "../src/glass/state";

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

test("raised again at any moment of its sinking, it stays within its top", () => {
  for (let wait = 0; wait < 240; wait += 4) {
    const wave = new Wave(SETTINGS);
    wave.pointer(800);
    run(wave, 2);
    wave.pointer(null);
    run(wave, wait / 240);
    wave.pointer(800);
    let top = 0;
    run(wave, 1, () => (top = Math.max(top, highest(profile(wave, FULL, 4)))));
    expect(top).toBeLessThanOrEqual(crestTop(SETTINGS) + 0.01);
  }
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

test("a config from before loads: its height drawn as the nearest of low, medium and high, its old movement as the bar's", () => {
  const load = (stored: Record<string, unknown>) => {
    const appData = mkdtempSync(join(tmpdir(), "windowsbar-wave-config-"));
    try {
      mkdirSync(join(appData, "windows-bar"), { recursive: true });
      writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, widgets: [], mode: "floating", barEdge: "wave", ...stored }));
      const code = `const c = await import("./src/config.ts"); console.log(JSON.stringify({ edge: c.config.barEdge, mode: c.config.mode, height: c.waveHeight(), level: c.waveLevel(), motion: c.waveMotion(), wave: c.waveBar() })); process.exit(0);`;
      const result = Bun.spawnSync([process.execPath, "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
      return JSON.parse(new TextDecoder().decode(result.stdout).trim().split("\n").at(-1)!);
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  };
  expect(load({ waveHeight: 30, waveMotion: "always" })).toEqual({ edge: "wave", mode: "floating", height: 18, level: "high", motion: "bar", wave: true });
  expect(load({ waveHeight: 8, waveMotion: "elastic" })).toMatchObject({ height: 8, level: "low", motion: "elastic" });
  expect(load({ waveHeight: 13 })).toMatchObject({ height: 12, level: "medium", motion: "bar" });
});

test("the crest's width, speed and motion are as set", () => {
  const code = `
    const { config } = await import("./src/config.ts");
    const { waveCrest } = await import("./src/widgets/magnify.ts");
    const { bounce } = await import("./src/motion.ts");
    const crest = (set) => (Object.assign(config, { waveWidth: 100, waveSpeed: 100, waveMotion: "bar", motion: "smooth", elasticity: 60 }, set), waveCrest(44));
    console.log(JSON.stringify({
      base: crest({}), wide: crest({ waveWidth: 200 }), narrow: crest({ waveWidth: 50 }), tooWide: crest({ waveWidth: 900 }),
      fast: crest({ waveSpeed: 200 }), slow: crest({ waveSpeed: 25 }),
      elastic: crest({ waveMotion: "elastic" }), barElastic: crest({ motion: "elastic" }), smoothOnElastic: crest({ motion: "elastic", waveMotion: "smooth" }), unknown: crest({ motion: "elastic", waveMotion: "always" }),
      bounce: (config.elasticity = 60, bounce()),
    }));
    process.exit(0);`;
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-wave-crest-"));
  const result = Bun.spawnSync([process.execPath, "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  rmSync(appData, { recursive: true, force: true });
  type Crest = { reach: number; rise: number; bounce: number };
  const got = JSON.parse(new TextDecoder().decode(result.stdout).trim().split("\n").at(-1)!) as Record<"base" | "wide" | "narrow" | "tooWide" | "fast" | "slow" | "elastic" | "barElastic" | "smoothOnElastic" | "unknown", Crest> & { bounce: number };
  const { base } = got;
  expect(base.bounce).toBe(0);
  // Width: % of the icons' bell, held to 75–200; the crest drawn is that wide.
  expect(got.wide.reach).toBeCloseTo(base.reach * 2, 6);
  expect(got.narrow.reach).toBeCloseTo(base.reach * 0.75, 6);
  expect(got.tooWide.reach).toBeCloseTo(base.reach * 2, 6);
  const extent = (c: Crest) => {
    const wave = new Wave({ height: 12, ...c, still: false });
    wave.pointer(1280);
    run(wave, 3);
    const [from, to] = wave.extent(FULL)!;
    return to - from;
  };
  expect(extent(got.wide)).toBeCloseTo(extent(base) * 2, 0);
  // Speed: % of the bar's pace; twice as fast rises in half the time.
  expect(got.fast.rise).toBeCloseTo(base.rise / 2, 6);
  expect(got.slow.rise).toBeCloseTo(base.rise * 4, 6);
  const risenAt = (c: Crest, seconds: number) => {
    const wave = new Wave({ height: 12, ...c, still: false });
    wave.pointer(1280);
    run(wave, seconds);
    return wave.crest.risen;
  };
  expect(risenAt(got.fast, base.rise / 4000)).toBeGreaterThan(risenAt(base, base.rise / 4000) + 0.1);
  // Motion: elastic springs at the user's elasticity whatever the bar's; smooth never; "bar" (and what an earlier build stored) as the bar.
  expect(got.elastic.bounce).toBeCloseTo(got.bounce, 6);
  expect(got.elastic.rise).not.toBe(base.rise);
  expect(got.barElastic).toEqual(got.elastic);
  expect(got.smoothOnElastic).toEqual(base);
  expect(got.unknown).toEqual(got.elastic);
  const overshoots = (c: Crest) => {
    const wave = new Wave({ height: 12, ...c, still: false });
    wave.pointer(1280);
    let top = 0;
    run(wave, 3, () => (top = Math.max(top, wave.crest.risen)));
    return top;
  };
  expect(overshoots(got.elastic)).toBeGreaterThan(1.01);
  expect(overshoots(base)).toBeLessThanOrEqual(1);
});

// ---------- the crest's window ----------

test("once the crest stands still nothing runs, also after the app's colour changed and the bar no longer paints it; the light of the app in front comes onto it with its plate and goes with it", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-wave-window-"));
  // A dark bar, as chosen in Settings, whatever Windows' mode: the light raises its red over a dark ground.
  mkdirSync(join(appData, "windows-bar"));
  writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, colorMode: "dark" }));
  // The crest's window and the dock's are made up: nothing is shown, nothing of the bar's touched.
  const code = `
    import { mock } from "bun:test";
    let shows = 0;
    class Layered {
      hwnd = 0;
      shown = false;
      picture(width, height) { return (shot = { pixels: new Uint32Array(width * height), stride: width, height }); }
      show() { shows++; this.shown = true; }
      hide() { this.shown = false; }
      restack() {}
      dispose() {}
    }
    let shot;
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
    const { edgePool, initWave, plateGoes, refreshWave, waveColour, wavePointer } = await import("./src/dock/wave-window.tsx");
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
    // The pointer rests; the plate sets out a moment after it is told to, and takes a while.
    wavePointer(600);
    await sleep(1500);
    const red = () => (shot.pixels[(shot.height - 1) * shot.stride + 600] >>> 16) & 255;
    const steady = async () => { const before = shows; await sleep(300); return shows - before; };
    const plate = { x: 1500 };
    const go = (to) => setTimeout(() => (plate.x = to), 80);
    edgePool("app:red", { colour: "rgba(255,0,0,0.5)", reach: 100, centre: 0.5, shown: 1, plate: "a" })({ measureAsync: async () => ({ x: plate.x, y: 0, width: 40, height: 40 }) });
    const lights = { dark: red() };
    const stage = async (name, move) => { move(); await sleep(900); lights[name] = red(); lights[name + "Still"] = await steady(); };
    await stage("came", () => (plateGoes("a", true, 400), go(580)));
    await stage("hidden", () => plateGoes("a", false, 120));
    await stage("back", () => plateGoes("a", true, 120));
    // Another widget's plate, hidden with its last light on it, changes nothing.
    await stage("other", () => {
      edgePool("b:blue", { colour: "rgba(0,0,255,0.9)", reach: 100, centre: 0.5, shown: 1, plate: "b" })({ measureAsync: async () => ({ x: 580, y: 0, width: 40, height: 40 }) });
      plateGoes("b", false, 120);
    });
    await stage("away", () => (plateGoes("a", true, 400), go(1500)));
    result.lights = lights;
    console.log(JSON.stringify(result));
    process.exit(0);`;
  try {
    const run = Bun.spawnSync([process.execPath, "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    const out = new TextDecoder().decode(run.stdout).trim();
    if (!out) throw new Error(new TextDecoder().decode(run.stderr));
    const got = JSON.parse(out.split("\n").at(-1)!);
    const { lights, ...rests } = got;
    expect(rests).toEqual({ followOff: { risen: true, still: 0 }, autoHide: { risen: true, still: 0 } });
    // With HDR on, the bar's dark ground shows paler, and the light stands out less over it.
    expect(lights.came).toBeGreaterThan(lights.dark + 30);
    expect(lights).toEqual({ dark: lights.dark, came: lights.came, hidden: lights.dark, back: lights.came, other: lights.came, away: lights.dark, cameStill: 0, hiddenStill: 0, backStill: 0, otherStill: 0, awayStill: 0 });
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
  const { pixels, f } = frame([0, 2.5, 2.5, 2.5, 5, 5, 5]);
  const at = (x: number, out: number) => ARGB(pixels[(f.height - 1 - out) * f.width + x]!);
  const bar = [16 + 200 * 0.2, 24 + 100 * 0.2, 72, 255].map(Math.round);
  // Where the crest stands none: nothing.
  for (let out = 0; out < f.room; out++) expect(at(0, out)).toEqual([0, 0, 0, 0]);
  // Under its outline the bar's colour; the px whose middle the outline crosses half of it.
  expect(at(2, 0)).toEqual(bar);
  expect(at(2, 1)).toEqual(bar);
  expect(at(2, 2)).toEqual(bar.map((v) => Math.round(v * 0.5)));
  expect(at(2, 3)).toEqual([0, 0, 0, 0]);
  // Between two rows it is spread over both, as much past the outline as is missing inside it.
  for (let out = 0; out < 4; out++) expect(at(5, out)).toEqual(bar);
  expect(at(5, 4)[3]).toBe(215);
  expect(at(5, 5)[3]).toBe(40);
  expect(at(5, 6)).toEqual([0, 0, 0, 0]);
});

test("past the edge the crest takes along what lies behind the bar, on every edge: what the edge shows goes on into the strip below it and spreads, in the colours further in, with no hard cut", () => {
  const [deep, length] = [6, 120];
  for (const edge of ["bottom", "top", "left", "right"] as const) {
    const rows = edge === "bottom" || edge === "top";
    const innerFirst = edge === "top" || edge === "left";
    const inner = rows ? raster(length, deep) : raster(deep, length);
    // `k` px in from the edge: 20 * k, and across it a slanting stripe, 3 px along for each px in.
    const red = (k: number, i: number) => (Math.abs(i - 60 - 3 * k) <= 1 ? 200 : 20 * k);
    for (let k = 0; k < deep; k++) for (let i = 0; i < length; i++) inner.data.set([red(k, i), 0, 0, 255], (rows ? (innerFirst ? deep - 1 - k : k) * length + i : i * deep + (innerFirst ? deep - 1 - k : k)) * 4);
    const got = outOfBar(inner, edge);
    expect([got.width, got.height]).toEqual(rows ? [length, 2 * deep] : [2 * deep, length]);
    const shown = (across: number, i: number) => got.data[(rows ? across * length + i : i * 2 * deep + across) * 4]!;
    const within = (k: number, i: number) => shown(innerFirst ? deep - 1 - k : deep + k, i);
    const past = (k: number, i: number) => shown(innerFirst ? deep + k : deep - 1 - k, i);
    const steepest = (line: (i: number) => number) => Math.max(...Array.from({ length: length - 1 }, (_, i) => Math.abs(line(i + 1) - line(i))));
    for (let k = 0; k < deep; k++) {
      for (let i = 0; i < length; i++) {
        expect(within(k, i)).toBe(red(k, i));
        if (!k) expect(past(0, i)).toBe(within(0, i));
      }
      // Far from the stripe, the colour as far in.
      expect(Math.abs(past(k, 5) - 20 * k)).toBeLessThanOrEqual(1);
      // The stripe spreads: no px beside another of a colour far from its own, and nowhere brighter than at the edge.
      if (k >= 2) expect(steepest((i) => past(k, i))).toBeLessThanOrEqual(30);
      expect(Math.max(...Array.from({ length }, (_, i) => past(k, i))) - 20 * k).toBeLessThanOrEqual(k ? 170 : 200);
    }
    // From two px out on it stands over where the bar has it in the strip, not over the edge's own px alone.
    expect(past(3, 60 + 3) - past(3, 5)).toBeGreaterThan(10);
  }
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
  const pooled = frame([0, 0.5, 4], { inside: 2, bare });
  const pooledAt = (out: number) => ARGB(pooled.pixels[(pooled.f.height - 1 - (out + 2)) * 3 + 2]!);
  expect(pooledAt(-1)).toEqual([0, 0, 0, 255]);
  expect(pooledAt(0)).toEqual(at(3, 0));
  const light = new Float32Array(3 * 4);
  light.set([255 * 0.25, 255 * 0.25, 255 * 0.25, 255 * 0.25], 2 * 4);
  const lit = frame([3.5, 3.5, 3.5], { light, line: 1 });
  const litAt = (out: number) => ARGB(lit.pixels[(lit.f.height - 1 - out) * lit.f.width + 2]!);
  const plain = ARGB(frame([3.5, 3.5, 3.5]).pixels[(lit.f.height - 1) * 3 + 2]!);
  expect(litAt(0)).toEqual(plain);
  expect(litAt(1)).toEqual(plain);
  expect(litAt(2)[0]).toBeGreaterThan(plain[0]!);
});

test("the light along the crest's outline is as bright wherever its height falls between two rows of px, and none of it inside the bar", () => {
  // A crest 2 to 3 px high in steps of a tenth, over a black app and a dark bar.
  const heights = Array.from({ length: 11 }, (_, i) => 2 + i / 10);
  const n = heights.length;
  const top = new Float32Array(n * 4);
  const light = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    top.set([26, 26, 26, 255], i * 4);
    light.set([71, 71, 71, 71], i * 4);
  }
  const { pixels, f } = frame(heights, { top, light, inside: 1, under: { kind: "none" } });
  const dark = frame(heights, { top, inside: 1, under: { kind: "none" } });
  const row = (p: Uint32Array, x: number, out: number) => ARGB(p[(f.height - 1 - (out + 1)) * f.width + x]!)[0]!;
  // What the light adds, as the eye takes it: about the square of the screen's values.
  const added = heights.map((_, x) => [0, 1, 2, 3].reduce((sum, out) => sum + row(pixels, x, out) ** 2 - row(dark.pixels, x, out) ** 2, 0));
  for (const v of added) expect(Math.abs(v / added[0]! - 1)).toBeLessThan(0.2);
  for (let x = 0; x < n; x++) expect(row(pixels, x, -1)).toBe(row(dark.pixels, x, -1));
});

test("a sloping outline shows as one line, not dashes, over an app on a screen that lays see-through px as they are and on one that lays them in linear light", () => {
  // Up three px over 60: through every place between two rows.
  const heights = Array.from({ length: 60 }, (_, i) => 3 + i / 20);
  const n = heights.length;
  const top = new Float32Array(n * 4);
  const line = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    top.set([38, 42, 54, 255], i * 4);
    line.set([110, 113, 122, 122], i * 4);
  }
  for (const linearScreen of [false, true]) {
    const { pixels, f } = frame(heights, { top, light: line, line: 1, under: { kind: "none" }, linearScreen });
    const over = (x: number, out: number) => {
      const [r, g, b, a] = ARGB(pixels[(f.height - 1 - out) * f.width + x]!) as [number, number, number, number];
      const to = [12, 16, 24, 255];
      layOver(to, r, g, b, a, linearScreen);
      return light(to[1]!);
    };
    // What the line adds in its brightest row, over the crest: all of it in one row and half in each of two would show as dashes.
    const body = light(42);
    const seen = heights.slice(2, -2).map((_, i) => Math.max(...Array.from({ length: f.room }, (_, out) => over(i + 2, out))) - body);
    expect(Math.min(...seen) / Math.max(...seen)).toBeGreaterThan(0.6);
  }
});

test("on the strip the light along the outline leaves no px the app shows through, however little of it the crest covers", () => {
  const heights = Array.from({ length: 101 }, (_, i) => i / 100);
  const top = new Float32Array(heights.length * 4);
  const light = new Float32Array(heights.length * 4);
  for (let i = 0; i < heights.length; i++) {
    // A dark bar at 60 %, the app's light and the pointer's over it.
    top.set([10, 10, 14, 153], i * 4);
    light.set([150, 170, 190, 190], i * 4);
  }
  const { pixels, f } = frame(heights, { top, light, ground: 3, under: { kind: "flat", colour: [31, 31, 31, 255] } });
  for (let x = 0; x < heights.length; x++) for (let out = 0; out < 3; out++) expect(ARGB(pixels[(f.height - 1 - out) * f.width + x]!)[3]).toBe(255);
});

test("the glass's grain goes on past the edge px by px, and the row inside the edge is not drawn out into stripes", () => {
  const [width, height] = [200, 40];
  const glass = raster(width, height);
  // An even glass with a grain of its own at each px.
  const grain = (x: number, y: number) => Math.round(Math.sin(x * 12.9898 + y * 78.233) * 6);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) glass.data.set([60 + grain(x, y), 70 + grain(x, y), 80 + grain(x, y), 255], (y * width + x) * 4);
  const body = { x: 0, y: 0, w: width, h: height, r: 0 };
  const row = edgeRow(glass, body, "top", 1);
  const px = edgeDetail(glass, body, "top", 1, 8);
  const top = Float32Array.from(row.rgba);
  const { pixels, f } = frame(Array(width).fill(6), { top, under: { kind: "none" }, detail: { px, length: width, rows: 8, from: 0, share: new Float32Array(width).fill(1) } });
  const at = (x: number, out: number) => ARGB(pixels[(f.height - 1 - out) * width + x]!)[0]!;
  let along = 0;
  let out = 0;
  for (let x = 20; x < 180; x++)
    for (let k = 0; k < 5; k++) {
      expect(Math.abs(at(x, k) - glass.data[((1 + k) * width + x) * 4]!)).toBeLessThanOrEqual(2);
      along += Math.abs(at(x, k) - at(x + 1, k));
      out += Math.abs(at(x, k) - at(x, k + 1 > 4 ? 3 : k + 1));
    }
  // As much from row to row as along a row: stripes have none from row to row.
  expect(out / along).toBeGreaterThan(0.6);
});

test("on the ground the strip is left out on, what is under fills the px past the line around the crest and in what it leaves of its outline px; only the px drawn now change", () => {
  const { pixels, f } = frame([0, 2.5, 2.5, 2.5, 0], { ground: 3, from: 0, to: 4 });
  const at = (x: number, out: number) => ARGB(pixels[(f.height - 1 - out) * f.width + x]!);
  const under = [200, 100, 0, 255];
  const bar = [16 + 200 * 0.2, 24 + 100 * 0.2, 72, 255].map(Math.round);
  for (let out = 0; out < 3; out++) expect(at(0, out)).toEqual(under);
  for (let out = 3; out < f.room; out++) expect(at(0, out)).toEqual([0, 0, 0, 0]);
  expect(at(2, 0)).toEqual(bar);
  expect(at(2, 1)).toEqual(bar);
  // Half of each as light, which no screen value halfway between them gives.
  expect(at(2, 2)).toEqual(bar.map((v, c) => Math.round(shown((light(v) + light(under[c]!)) / 2))));
  expect(at(2, 3)).toEqual([0, 0, 0, 0]);
  for (let out = 0; out < f.room; out++) expect(pixels[(f.height - 1 - out) * f.width + 4]).toBe(0xdeadbeef);
});
