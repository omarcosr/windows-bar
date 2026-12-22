import { expect, test } from "bun:test";
import { allWhite, mainColour } from "../src/services/main-colour";

const pixels = (...runs: [count: number, colour: [number, number, number, number]][]) => runs.flatMap(([n, c]) => Array.from({ length: n }, () => c).flat());

test("an icon's light has the hue most of its colourful pixels share, not that of its black and white parts", () => {
  const [r, g, b] = mainColour(pixels([60, [10, 10, 12, 255]], [20, [255, 255, 255, 255]], [15, [0, 90, 200, 255]], [5, [200, 30, 20, 255]]))!;
  expect(b).toBeGreaterThan(g);
  expect(g).toBeGreaterThan(r);
});

test("a dark colour still gives a light bright enough to see", () => {
  expect(Math.max(...mainColour(pixels([10, [60, 10, 90, 255]]))!)).toBe(255);
});

test("a grey icon and an empty one have no colour of their own", () => {
  expect(mainColour(pixels([50, [128, 128, 130, 255]]))).toBeNull();
  expect(mainColour(pixels([50, [255, 0, 0, 0]]))).toBeNull();
});

test("a half transparent premultiplied edge does not darken the colour into another", () => {
  const solid = mainColour(pixels([10, [200, 40, 40, 255]]), true)!;
  const edge = mainColour(pixels([10, [120, 24, 24, 153]]), true)!;
  edge.forEach((v, c) => expect(Math.abs(v - solid[c]!)).toBeLessThan(3));
});

test("a tray icon made for a dark taskbar is told from one with colours of its own", () => {
  const icon = (...pixels: number[][]) => Uint8Array.from(pixels.flat());
  expect(allWhite(icon([255, 255, 255, 255], [240, 240, 242, 140], [0, 0, 0, 0]))).toBe(true);
  expect(allWhite(icon([255, 255, 255, 255], [20, 120, 230, 255]))).toBe(false);
  expect(allWhite(icon([30, 30, 32, 255], [40, 40, 44, 255]))).toBe(false);
  expect(allWhite(icon([0, 0, 0, 0]))).toBe(false);
});
