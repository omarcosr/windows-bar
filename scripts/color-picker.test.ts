import { expect, test } from "bun:test";
import type { ScreenInfo } from "@tarve/core";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  colorAt,
  gridLayout,
  hexOf,
  inkOn,
  loupeSize,
  paintGrid,
  placeLoupe,
  rgbOf,
  sampleGrid,
  virtualScreen,
  zoomBy,
  ZOOMS,
  type Shot,
} from "../src/menu/color-picker.tsx";

const screen = (x: number, y: number, width: number, height: number, scale: number, primary = false): ScreenInfo => ({
  x,
  y,
  width,
  height,
  scale,
  primary,
  workArea: { x, y, width, height: height - 48 },
});
/** A 150 % primary, a 100 % monitor to its left (lower) and a 125 % one above its right end: negative coordinates both ways. */
const screens = [screen(0, 0, 2560, 1440, 1.5, true), screen(-1920, 200, 1920, 1080, 1), screen(2560, -1200, 1920, 1200, 1.25)];
const inside = (box: { x: number; y: number; width: number; height: number }, s: ScreenInfo) =>
  box.x >= s.x && box.y >= s.y && box.x + box.width <= s.x + s.width && box.y + box.height <= s.y + s.height;

test("colours convert between 0xRRGGBB and #rrggbb", () => {
  expect(hexOf(0x0a84ff)).toBe("#0a84ff");
  expect(hexOf(0)).toBe("#000000");
  expect(hexOf(0xffffff)).toBe("#ffffff");
  for (const rgb of [0, 1, 0x00ff00, 0x123456, 0xfedcba, 0xffffff]) expect(rgbOf(hexOf(rgb))).toBe(rgb);
  expect(rgbOf("#0A84FF")).toBe(0x0a84ff);
  for (const bad of ["0a84ff", "#0a84f", "#0a84fff", "#0a84fg", "", "#fff"]) expect(rgbOf(bad)).toBeNull();
  expect(inkOn(0xffffff)).toBe(0);
  expect(inkOn(0xffff00)).toBe(0);
  expect(inkOn(0)).toBe(0xffffff);
  expect(inkOn(0x0a84ff)).toBe(0xffffff);
});

test("the screen copies are read as RGB at physical points, negative ones too, and -1 between monitors", () => {
  // Each pixel's colour says where it is in its copy: red the column, green the row, blue the monitor.
  const shot = (x: number, y: number, id: number): Shot => {
    const width = 40;
    const height = 30;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) data.set([col, row, id, 255], (row * width + col) * 4);
    return { x, y, width, height, data };
  };
  const rgb = (col: number, row: number, id: number) => (col << 16) | (row << 8) | id;
  // Side by side at x = 0, one in negative x, a little offset vertically, as monitors of different heights are.
  const shots = [shot(0, 190, 1), shot(-40, 200, 2)];
  expect(colorAt(shots, 0, 190)).toBe(rgb(0, 0, 1));
  expect(colorAt(shots, 5, 197)).toBe(rgb(5, 7, 1));
  expect(colorAt(shots, -1, 200)).toBe(rgb(39, 0, 2));
  expect(colorAt(shots, -40, 229)).toBe(rgb(0, 29, 2));
  expect(colorAt(shots, -41, 200)).toBe(-1);
  expect(colorAt(shots, -1, 199)).toBe(-1);
  expect(colorAt(shots, 40, 200)).toBe(-1);
  expect(colorAt(shots, 0, 220)).toBe(-1);
  // A 5×5 grid across the seam, its middle at (0, 205).
  const grid = sampleGrid(shots, 0, 205, 5);
  expect(grid.length).toBe(25);
  expect(grid[12]).toBe(rgb(0, 15, 1));
  expect(grid[2 * 5 + 0]).toBe(rgb(38, 5, 2));
  expect(grid[2 * 5 + 1]).toBe(rgb(39, 5, 2));
  expect(grid[2 * 5 + 4]).toBe(rgb(2, 15, 1));
  expect(grid[0]).toBe(rgb(38, 3, 2));
  // Above the left copy and left of the other: nothing.
  expect(sampleGrid(shots, -20, 198, 3)[0]).toBe(-1);
});

test("the loupe sits beside the pointer, at the scale of the pointer's monitor, and never leaves it", () => {
  expect(virtualScreen(screens)).toEqual({ left: -1920, top: -1200, right: 4480, bottom: 1440 });

  const a = placeLoupe({ x: 100, y: 100 }, screens);
  const loupe = loupeSize();
  expect(a).toEqual({ x: 115, y: 115, width: Math.round(loupe.width * 1.5), height: Math.round(loupe.height * 1.5), scale: 1.5 });

  // Right and bottom edges of the primary: it goes to the left of and above the pointer.
  const right = placeLoupe({ x: 2550, y: 100 }, screens);
  expect(right.x + right.width).toBe(2550 - 15);
  const bottom = placeLoupe({ x: 100, y: 1435 }, screens);
  expect(bottom.y + bottom.height).toBe(1435 - 15);

  // The bottom-right corner of the 100 % monitor, all in negative x.
  const corner = placeLoupe({ x: -1, y: 1279 }, screens);
  expect(corner.scale).toBe(1);
  expect(corner).toMatchObject({ width: loupe.width, height: loupe.height });
  expect(corner.x + corner.width).toBe(-1 - 10);
  expect(corner.y + corner.height).toBe(1279 - 10);

  // The 125 % monitor above, in negative y.
  const up = placeLoupe({ x: 2600, y: -1190 }, screens);
  expect(up).toMatchObject({ x: 2600 + 13, y: -1190 + 13, scale: 1.25 });

  // Off every monitor (the gap left of the primary's top): on the primary.
  expect(placeLoupe({ x: -100, y: 50 }, screens).scale).toBe(1.5);

  // Anywhere on any monitor, the whole loupe is on that monitor.
  for (const s of screens) {
    for (let fx = 0; fx <= 1; fx += 0.125) {
      for (let fy = 0; fy <= 1; fy += 0.125) {
        const p = { x: Math.min(s.x + s.width - 1, Math.round(s.x + fx * s.width)), y: Math.min(s.y + s.height - 1, Math.round(s.y + fy * s.height)) };
        const box = placeLoupe(p, screens);
        expect(box.scale).toBe(s.scale);
        expect(inside(box, s)).toBe(true);
        // Never under the pointer, which would hide the pixel it shows.
        expect(p.x >= box.x && p.x < box.x + box.width && p.y >= box.y && p.y < box.y + box.height).toBe(false);
      }
    }
  }
});

test("the magnified grid fills its side with an odd number of pixels, the middle one centred, at every scale and zoom", () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3]) {
    for (const zoom of ZOOMS) {
      const { side, cell, count, start } = gridLayout(scale, zoom);
      expect(count % 2).toBe(1);
      expect(start).toBeLessThanOrEqual(0);
      expect(start).toBeGreaterThan(-cell);
      expect(start + count * cell).toBeGreaterThanOrEqual(side);
      expect(start + (count - 1) * cell).toBeLessThan(side);
      const middle = start + (count >> 1) * cell + cell / 2;
      expect(Math.abs(middle - side / 2)).toBeLessThanOrEqual(0.5);
    }
  }
});

test("the grid shows each sample in its cell, the middle one framed, none where no monitor is", () => {
  for (const scale of [1, 1.5, 2.25]) {
    const layout = gridLayout(scale, 11);
    const { side, cell, count, start, frame } = layout;
    const samples = new Int32Array(count * count).map((_, i) => (i % 7 === 3 ? -1 : (i * 0x050301) & 0xffffff));
    const mid = count >> 1;
    samples[mid * count + mid] = 0xf0f0f0;
    const picture = { width: side, height: side, data: new Uint8ClampedArray(side * side * 4) };
    paintGrid(picture, samples, layout);
    const at = (x: number, y: number) => {
      const o = (y * side + x) * 4;
      expect(picture.data[o + 3]).toBe(255);
      return (picture.data[o]! << 16) | (picture.data[o + 1]! << 8) | picture.data[o + 2]!;
    };
    // The middle of the bitmap is the middle pixel's colour, untouched.
    expect(at(Math.floor(side / 2), Math.floor(side / 2))).toBe(0xf0f0f0);
    // Its frame: black on a light colour, then a white line.
    const x0 = start + mid * cell;
    expect(at(x0 - 1, x0 + Math.floor(cell / 2))).toBe(0x000000);
    expect(at(x0 + cell + frame - 1, x0 + Math.floor(cell / 2))).toBe(0x000000);
    expect(at(x0 - frame - 1, x0 + Math.floor(cell / 2))).toBe(0xffffff);
    // Every other cell's inside (off its grid line and the frame) is its sample, the gaps a dark grey.
    for (const [i, j] of [[0, 0], [1, 2], [count - 1, count - 1], [mid, 0], [0, mid]] as const) {
      const cx = Math.max(0, start + i * cell) + 1 + Math.floor((Math.min(side, start + (i + 1) * cell) - Math.max(0, start + i * cell) - 1) / 2);
      const cy = Math.max(0, start + j * cell) + 1 + Math.floor((Math.min(side, start + (j + 1) * cell) - Math.max(0, start + j * cell) - 1) / 2);
      if (cx >= side || cy >= side) continue;
      const sample = samples[j * count + i]!;
      expect(at(cx, cy)).toBe(sample < 0 ? 0x202020 : sample);
    }
  }
});

test("the wheel zooms a step a notch, in parts of a notch too, within the steps there are", () => {
  expect(zoomBy(2, 0, 120)).toEqual({ index: 3, rest: 0 });
  expect(zoomBy(2, 0, -120)).toEqual({ index: 1, rest: 0 });
  expect(zoomBy(2, 0, 240)).toEqual({ index: 4, rest: 0 });
  let state = { index: 2, rest: 0 };
  for (const delta of [40, 40]) state = zoomBy(state.index, state.rest, delta);
  expect(state).toEqual({ index: 2, rest: 80 });
  state = zoomBy(state.index, state.rest, 40);
  expect(state).toEqual({ index: 3, rest: 0 });
  expect(zoomBy(ZOOMS.length - 1, 0, 360).index).toBe(ZOOMS.length - 1);
  expect(zoomBy(0, 0, -360).index).toBe(0);
});

test("a config.json that still holds the old recent colours loads, with its settings", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-picker-"));
  try {
    mkdirSync(join(appData, "windows-bar"), { recursive: true });
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 2, previewDelay: 777, recentColors: ["#FF0000", "oops"] }));
    const result = Bun.spawnSync(
      [process.execPath, "-e", `const { config } = await import("./src/config.ts"); await import("./src/menu/color-picker.tsx"); console.log(JSON.stringify(config.previewDelay)); process.exit(0);`],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 20_000 },
    );
    const out = new TextDecoder().decode(result.stdout).trim().split("\n").at(-1) ?? "";
    if (!out) throw new Error(new TextDecoder().decode(result.stderr));
    expect(JSON.parse(out)).toBe(777);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 30_000);
