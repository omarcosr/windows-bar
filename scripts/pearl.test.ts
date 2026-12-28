import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { light, shown } from "../src/dock/blend";
import { blurred, buildScene, raster, type Glass, type Raster } from "../src/glass/crystal";

const appData = mkdtempSync(join(tmpdir(), "windowsbar-pearl-"));
afterAll(() => rmSync(appData, { recursive: true, force: true }));

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const result = Bun.spawnSync([process.execPath, "-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, APPDATA: appData },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
}

test("text reads over the pearl on any wallpaper, however clear and coloured it is set", () => {
  const worst = run<Record<string, number>>(`
    import { config } from "./src/config.ts";
    import { buildScene, raster } from "./src/glass/crystal.ts";
    import { nacreOver, pearlOf } from "./src/glass/pearl.tsx";
    import { ui } from "./src/theme.ts";
    const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const light = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const [W, H] = [1200, 76];
    const body = { x: 0, y: 28, w: W, h: 48, r: 0 };
    const worst = {};
    for (const material of ["pearl", "pearlDark"]) {
      config.material = material;
      // Secondary text is what is hardest to read: its colour at its opacity over the pearl.
      const [r, g, b, a] = ui.muted.match(/[\\d.]+/g).map(Number);
      let least = 99;
      for (const wallpaper of [[0, 0, 0], [255, 255, 255], [20, 60, 250], [250, 40, 20]]) for (const clear of [0, 55, 100]) for (const colour of [0, 60, 100]) {
        Object.assign(config, { pearlClear: clear, pearlColour: colour });
        const wall = raster(W, H);
        for (let i = 0; i < wall.data.length; i += 4) wall.data.set([...wallpaper, 255], i);
        const pearl = pearlOf("top");
        const { shown } = buildScene(wall, { pearl, bodies: [], glass: {}, scale: 1, slab: body });
        nacreOver(shown, body, pearl, 1);
        for (let y = 38; y < 70; y += 4) for (let x = 0; x < W; x += 4) {
          const at = [...shown.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)];
          const text = [r, g, b].map((v, c) => v * a + at[c] * (1 - a));
          least = Math.min(least, contrast(light(text), light(at)));
        }
      }
      worst[material] = least;
    }
    console.log(JSON.stringify(worst));
    process.exit(0);`);
  expect(worst.pearl!).toBeGreaterThan(4.5);
  expect(worst.pearlDark!).toBeGreaterThan(4.5);
}, 40_000);

test("text reads over a black pearl that lies over a white app, however clear it is set", () => {
  const least = run<number>(`
    import { config } from "./src/config.ts";
    import { buildScene, raster } from "./src/glass/crystal.ts";
    import { nacreOver, pearlOf } from "./src/glass/pearl.tsx";
    import { ui } from "./src/theme.ts";
    const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const light = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const [W, H] = [600, 48];
    config.material = "pearlDark";
    const [r, g, b, a] = ui.muted.match(/[\\d.]+/g).map(Number);
    let least = 99;
    for (const clear of [55, 80, 100]) for (const colour of [0, 60, 100]) {
      Object.assign(config, { pearlClear: clear, pearlColour: colour });
      const body = { x: 0, y: 0, w: W, h: H, r: 0 };
      const pearl = pearlOf("top");
      // Over apps there is no wallpaper: Windows' blur of the app shows where the pearl lets it.
      const { shown } = buildScene(raster(W, H), { pearl, bodies: [], glass: {}, scale: 1, slab: body, shadow: 0 });
      nacreOver(shown, body, pearl, 1);
      for (let y = 10; y < 38; y += 4) for (let x = 0; x < W; x += 4) {
        const i = (y * W + x) * 4;
        const at = [0, 1, 2].map((c) => shown.data[i + c] + 255 * (1 - shown.data[i + 3] / 255));
        const text = [r, g, b].map((v, c) => v * a + at[c] * (1 - a));
        least = Math.min(least, contrast(light(text), light(at)));
      }
    }
    console.log(JSON.stringify(least));
    process.exit(0);`);
  expect(least).toBeGreaterThan(4.5);
}, 40_000);

test("white text reads over glass that lies over a white app, from the opacity Settings calls readable up", () => {
  const contrasts = run<Record<string, number>>(`
    import { config } from "./src/config.ts";
    import { glassOverApps, glassUi } from "./src/glass/state.ts";
    import { readableBarOpacity } from "./src/menu/popup.ts";
    import { modeShown } from "./src/theme.ts";
    // The dark glass, whatever mode Windows is in (light glass has its own test in color-mode.test.ts).
    modeShown.light = false;
    const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const light = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const contrasts = {};
    for (const material of ["crystal", "ice", "smoke", "light"]) for (const tone of [[90, 110, 160], [255, 255, 255]]) {
      config.material = material;
      glassUi.tone = tone;
      // Under it the bar's text takes its strongest ink and Settings says it may not read.
      const [r, g, b, a] = glassOverApps(readableBarOpacity() / 100).match(/[\\d.]+/g).map(Number);
      contrasts[material + " " + tone] = 1.05 / (light([r, g, b].map((v) => v * a + 255 * (1 - a))) + 0.05);
    }
    console.log(JSON.stringify(contrasts));
    process.exit(0);`);
  expect(Object.entries(contrasts).filter(([, contrast]) => contrast < 4.5)).toEqual([]);
});

test("the pearl's colours do not flow on a bar put away, where nobody sees them", () => {
  const drawn = run<{ away: number; seen: number }>(`
    // The pearl's frames run on a clock the test turns.
    const due = [];
    globalThis.setTimeout = (fn) => due.push(fn);
    const { dockUi } = await import("./src/dock/state.ts");
    const { setPearl, stirPearl } = await import("./src/glass/pearl.tsx");
    let puts = 0;
    const bar = { canvas: () => ({ getContext: () => ({ putImageData: () => puts++ }) }) };
    setPearl(bar, { x: 0, y: 0, w: 600, h: 48, r: 12, scale: 1 });
    const stirred = () => {
      due.length = 0;
      stirPearl(0.35);
      for (let n = 0; n < 5 && due.length; n++) due.shift()();
    };
    dockUi.autoHidden = true;
    stirred();
    const away = puts;
    dockUi.autoHidden = false;
    stirred();
    console.log(JSON.stringify({ away, seen: puts - away }));
    process.exit(0);`);
  expect(drawn.away).toBe(0);
  expect(drawn.seen).toBeGreaterThan(0);
});

test("under the wave's crest the line at the pearl's very edge goes with it, its coloured edge only as the crest is high, and the crest is told the line as it is without it", () => {
  const got = run<Record<string, { told: number[]; under: number[]; beside: number[] }>>(`
    import { config } from "./src/config.ts";
    import { taskbarPrefs } from "./src/services/taskbar-prefs.ts";
    import { fadePearlRim, pearlLineAt, setPearl } from "./src/glass/pearl.tsx";
    taskbarPrefs.edge = "bottom";
    const got = {};
    for (const material of ["pearl", "pearlDark"]) {
      config.material = material;
      let shown;
      const bar = { canvas: () => ({ getContext: () => ({ putImageData: (picture) => (shown = picture) }) }) };
      setPearl(bar, { x: 0, y: 0, w: 600, h: 48, r: 0, scale: 1, inner: "top" });
      // A crest just risen out of the line at px 100: all of the line taken, little of the rest.
      const line = new Float32Array(600);
      const band = new Float32Array(600);
      line[100] = 1;
      band[100] = 0.25;
      fadePearlRim({ line, band });
      const told = [0, 0, 0, 0];
      pearlLineAt(100, told);
      const alpha = (x) => [0, 3].map((y) => shown.data[(y * shown.width + x) * 4 + 3]);
      got[material] = { told, under: alpha(100), beside: alpha(300) };
      setPearl(null);
      fadePearlRim(null);
    }
    console.log(JSON.stringify(got));
    process.exit(0);`);
  for (const { told, under, beside } of Object.values(got)) {
    expect(told[3]!).toBeGreaterThan(20);
    expect(under[0]).toBe(0);
    expect(beside[0]!).toBeGreaterThan(20);
  }
  expect(got.pearl!.under[1]! / got.pearl!.beside[1]!).toBeCloseTo(0.75, 1);
});

test("blurred as light, a pale spot carries further over a dark ground than blurred as the screen's values", () => {
  const spot = raster(101, 41);
  for (let i = 0; i < spot.data.length; i += 4) spot.data.set([10, 10, 10, 255], i);
  for (let y = 10; y < 31; y++) for (let x = 40; x < 61; x++) spot.data.set([240, 240, 240, 255], (y * 101 + x) * 4);
  const at = (r: Raster) => r.data[(20 * 101 + 50) * 4]!;
  const plain = blurred(spot, 12);
  const lit = blurred(spot, 12, { into: light, back: shown });
  expect(at(lit)).toBeGreaterThan(at(plain) + 20);
  // An even ground stays as it is.
  const even = raster(20, 20);
  for (let i = 0; i < even.data.length; i += 4) even.data.set([77, 130, 200, 255], i);
  expect([...blurred(even, 5, { into: light, back: shown }).data.subarray(840, 844)]).toEqual([77, 130, 200, 255]);
});

test("a white bar leaves the central's dark cards with light text", () => {
  const [onBar, inCentral] = run<[string, string]>(`
    import { config } from "./src/config.ts";
    import { ui } from "./src/theme.ts";
    import { setDarkCards } from "./src/widgets/form.ts";
    config.material = "pearl";
    const onBar = ui.text;
    setDarkCards(true);
    console.log(JSON.stringify([onBar, ui.text]));
    process.exit(0);`);
  const red = (hex: string) => parseInt(hex.slice(1, 3), 16);
  expect(red(onBar)).toBeLessThan(80);
  expect(red(inCentral)).toBeGreaterThan(200);
});

test("the full bar's lit edge is there both over the wallpaper and over an app's colour", () => {
  const glass: Glass = { bevel: 13, depth: 16, dispersion: 0.9, light: 1, frost: 1, tint: [26, 32, 50, 0.42], tone: 0 };
  const flat = (height: number): Raster => {
    const wall = raster(200, height);
    for (let i = 0; i < wall.data.length; i += 4) wall.data.set([40, 44, 60, 255], i);
    return wall;
  };
  // Over the wallpaper the picture has room above the bar; over an app's colour it is the bar alone.
  const over = buildScene(flat(76), { bodies: [], glass, scale: 1, slab: { x: 0, y: 28, w: 200, h: 48, r: 0 } }).shown;
  const alone = buildScene(flat(48), { bodies: [], glass, scale: 1, slab: { x: 0, y: 0, w: 200, h: 48, r: 0 } }).shown;
  const line = (r: Raster, y: number) => r.data[(y * 200 + 100) * 4]! - r.data[((y + 2) * 200 + 100) * 4]!;
  expect(line(over, 28)).toBeGreaterThan(10);
  expect(line(alone, 0)).toBeGreaterThan(10);
});

test("the full bar of glass paints nothing over the app above it", () => {
  const covered = run<number>(`
    import { config } from "./src/config.ts";
    import { barOverlapPx } from "./src/theme.ts";
    Object.assign(config, { material: "crystal", mode: "full", reserveSpace: true, fullFollowsApp: true });
    console.log(JSON.stringify(barOverlapPx()));
    process.exit(0);`);
  expect(covered).toBe(0);
});

test("another material never changes the room the bar takes on the screen", () => {
  const rooms = run<number[]>(`
    import { config } from "./src/config.ts";
    import { windowOverlapPx } from "./src/theme.ts";
    Object.assign(config, { reserveSpace: true, autoHide: false, fullFollowsApp: true, stripFollowsApp: true });
    const rooms = ["floating", "full"].flatMap((mode) => ["default", "pearl", "pearlDark", "light", "crystal", "ice", "smoke"].map((material) => {
      Object.assign(config, { mode, material });
      return windowOverlapPx();
    }));
    console.log(JSON.stringify(rooms));
    process.exit(0);`);
  expect(new Set(rooms).size).toBe(1);
  expect(rooms[0]!).toBeGreaterThan(0);
});

test("the pearl keeps its light over an app of any grey", () => {
  const body = (grey: number, dark: boolean) => {
    const wall = raster(200, 66);
    for (let i = 0; i < wall.data.length; i += 4) wall.data.set([grey, grey, grey, 255], i);
    const { shown } = buildScene(wall, { pearl: { dark, clear: 0.55 }, bodies: [{ x: 10, y: 9, w: 180, h: 48, r: 16 }], glass: {} as Glass, scale: 1, shadow: 8 });
    return shown.data[(33 * 200 + 100) * 4]!;
  };
  for (const grey of [0, 128, 240, 255]) {
    expect(body(grey, false)).toBeGreaterThan(180);
    expect(body(grey, true)).toBeGreaterThan(10);
  }
});
