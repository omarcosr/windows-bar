import { expect, test } from "bun:test";
import { layOver, light } from "../src/dock/blend";
import { litPicture, litSlices } from "../src/widgets/lit-picture";

const DARK = [40, 42, 48];
const LIGHT = [242, 243, 248];
const bright = (v: number[]) => 0.2126 * light(v[0]!) + 0.7152 * light(v[1]!) + 0.0722 * light(v[2]!);

/** The light a line adds across itself at each degree around the top-left corner, over `on`. */
function aroundCorner(scale: number, colour: number[], on: number[], linear: boolean) {
  const [width, height, radius] = [Math.round(124 * scale), Math.round(36 * scale), 12 * scale];
  const picture = litPicture({ width, height, radius, line: scale, ground: linear ? null : on, edge: { colour, top: 0.6, bottom: 0.6 } });
  const added = (x: number, y: number) => {
    if (x < 0 || y < 0) return 0;
    const p = (y * width + x) * 4;
    const to = [...on, 255];
    layOver(to, picture.rgba[p]!, picture.rgba[p + 1]!, picture.rgba[p + 2]!, picture.rgba[p + 3]!, linear);
    return bright(to) - bright(on);
  };
  const between = (x: number, y: number) => {
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [u, v] = [x - i, y - j];
    return added(i, j) * (1 - u) * (1 - v) + added(i + 1, j) * u * (1 - v) + added(i, j + 1) * (1 - u) * v + added(i + 1, j + 1) * u * v;
  };
  return Array.from({ length: 81 }, (_, i) => {
    const turn = ((i + 5) * Math.PI) / 180;
    let sum = 0;
    for (let out = -3 * scale; out <= 3 * scale; out += 0.125) sum += between(radius - (radius - scale / 2 + out) * Math.cos(turn) - 0.5, radius - (radius - scale / 2 + out) * Math.sin(turn) - 0.5) * 0.125;
    return sum;
  });
}

test.each([
  ["white", [255, 255, 255], DARK],
  ["the accent", [0, 120, 215], DARK],
  ["orange", [255, 159, 10], DARK],
  ["ink", [22, 26, 43], LIGHT],
  ["purple", [191, 90, 242], LIGHT],
])("a line in %s around a corner is as bright all the way, laid in the screen's values and in linear light", (_, colour, on) => {
  for (const scale of [1, 1.25, 1.5, 2])
    for (const linear of [false, true]) {
      const lights = aroundCorner(scale, colour, on, linear);
      const mean = lights.reduce((a, b) => a + b) / lights.length;
      const off = Math.sqrt(lights.reduce((a, v) => a + (v - mean) ** 2, 0) / lights.length) / mean;
      expect(off, `scale ${scale}, linear ${linear}`).toBeLessThan(0.06);
    }
});

test("nothing of it is cut off at the box's sides, and one of a size and look is one picture", () => {
  const box = { width: 60, height: 36, radius: 12, line: 1, ground: DARK, fill: { colour: [255, 255, 255], top: 0.2, bottom: 0.1 }, edge: { colour: [255, 255, 255], top: 0.6, bottom: 0.2 } };
  const { rgba } = litPicture(box);
  const alpha = (x: number, y: number) => rgba[(y * 60 + x) * 4 + 3]!;
  expect(alpha(0, 0)).toBe(0);
  // The line at the top, the fill alone in the middle.
  expect(alpha(30, 0)).toBeGreaterThan(alpha(30, 18) * 2);
  expect(alpha(0, 18)).toBe(alpha(59, 18));
  expect(litPicture({ ...box })).toBe(litPicture(box));
});

test("cut in three to stretch, it is the same box at any width", () => {
  const look = { height: 40, radius: 10, line: 1, ground: null, fill: { colour: [60, 140, 235], top: 0.18, bottom: 0.06 }, edge: { colour: [111, 170, 240], top: 0.29, bottom: 0.07 } };
  const [left, middle, right] = litSlices({ ...look, width: 26 });
  const wide = litPicture({ ...look, width: 90 });
  const column = (of: { rgba: Uint8Array | Uint8ClampedArray; width: number }, x: number) => Array.from({ length: 40 * 4 }, (_, i) => of.rgba[((i >> 2) * of.width + x) * 4 + (i & 3)]);
  for (let x = 0; x < 12; x++) {
    expect(column(left, x)).toEqual(column(wide, x));
    expect(column(right, x)).toEqual(column(wide, 78 + x));
  }
  for (const x of [0, 1]) expect(column(middle, x)).toEqual(column(wide, 45));
});

test("a faint fill in a colour goes down in even steps, with no stripes", () => {
  const { rgba } = litPicture({ width: 40, height: 40, radius: 10, line: 1, ground: null, fill: { colour: [235, 235, 240], top: 0.18, bottom: 0.06 } });
  for (let y = 3; y < 37; y++) for (let c = 0; c < 4; c++) expect(rgba[(y * 40 + 20) * 4 + c]!).toBeLessThanOrEqual(rgba[((y - 1) * 40 + 20) * 4 + c]!);
});