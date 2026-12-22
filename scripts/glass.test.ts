import { expect, test } from "bun:test";
import { buildScene, drawGlass, material, raster, toneOf, type Glass, type Raster } from "../src/glass/crystal";

const clear: Glass = { bevel: 13, depth: 16, dispersion: 0.9, light: 1, frost: 0, tint: [26, 32, 50, 0.42], tone: 0 };
const body = { x: 40, y: 20, w: 120, h: 40, r: 14 };

/** A wallpaper of one colour, or `at(x, y)`. */
function wall(at: (x: number, y: number) => [number, number, number]): Raster {
  const r = raster(200, 80);
  for (let y = 0; y < 80; y++) for (let x = 0; x < 200; x++) r.data.set([...at(x, y), 255], (y * 200 + x) * 4);
  return r;
}
const pixel = (r: Raster, x: number, y: number) => [...r.data.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 4)];
const luminance = ([r, g, b]: number[]) => (r! * 0.2126 + g! * 0.7152 + b! * 0.0722) / 255;

test("white text stays readable over the glass on a white wallpaper", () => {
  const white = wall(() => [255, 255, 255]);
  const { shown } = buildScene(white, { bodies: [body], glass: clear, scale: 1 });
  // WCAG contrast of white on the middle of the body, where the text is.
  const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = pixel(shown, 100, 45);
  expect(1.05 / (0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!) + 0.05)).toBeGreaterThan(4.5);
});

test("a frosted bar shows no shape of the wallpaper, only its colours", () => {
  const stripes = wall((x) => (x % 40 < 20 ? [0, 0, 0] : [90, 90, 90]));
  const made = material(stripes, { ...clear, frost: 1 });
  const row = Array.from({ length: 120 }, (_, i) => luminance(pixel(made, 40 + i, 40)));
  // Sharp, the stripes are 0.2 apart through this tint.
  expect(Math.max(...row) - Math.min(...row)).toBeLessThan(0.05);
});

test("the apps past the bar show through the glass, not a black patch", () => {
  const nothing = raster(200, 80);
  const shown = raster(200, 80);
  drawGlass(shown, nothing, body, clear, 1, 0);
  expect(pixel(shown, 100, 50)[3]!).toBeLessThan(30);
});

test("a floating bar draws nothing away from its glass", () => {
  const { shown } = buildScene(wall(() => [80, 90, 200]), { bodies: [body], glass: clear, scale: 1 });
  expect(pixel(shown, 2, 2)[3]).toBe(0);
});

test("the full bar covers its strip and casts nothing over the app above it", () => {
  const slab = { x: 0, y: 16, w: 200, h: 64, r: 0 };
  const { shown } = buildScene(wall(() => [80, 90, 200]), { bodies: [], glass: clear, scale: 1, slab });
  for (const x of [2, 100, 197]) {
    expect(pixel(shown, x, 14)[3]).toBe(0);
    expect(pixel(shown, x, 79)[3]).toBe(255);
  }
});

test("the edge is lit by the wallpaper behind it: brighter, and in its colour, where that is bright", () => {
  const half = wall((x) => (x < 100 ? [0, 0, 0] : [250, 110, 20]));
  const slab = { x: 0, y: 16, w: 200, h: 64, r: 0 };
  const { shown } = buildScene(half, { bodies: [], glass: { ...clear, frost: 1 }, scale: 1, slab });
  const [dark, bright] = [pixel(shown, 10, 16), pixel(shown, 190, 16)];
  expect(luminance(bright)).toBeGreaterThan(luminance(dark) * 1.5);
  expect(bright[0]!).toBeGreaterThan(bright[2]! * 1.3);
});

test("the wallpaper's main colour is its colourful part's, not the black around it", () => {
  const [r, g, b] = toneOf(wall((x) => (x < 170 ? [4, 4, 6] : [240, 90, 10])));
  expect(r).toBe(255);
  expect(g / r).toBeCloseTo(90 / 240, 1);
  expect(b).toBeLessThan(40);
});
