/**
 * Draws the crest (dock/wave.ts) into a picture of its window, pixel by pixel: the bar going on past
 * its edge, each column in the colours of the bar's own row just inside its edge (`top`) with the grain
 * of its glass (`detail`), over what the bar lets through there (`under`). Premultiplied, 0–255.
 */

import { raster, type Raster } from "../glass/crystal";
import { alphaFor, layOver, light as lightOf, shown as valueOf } from "./blend";

export type Edge = "bottom" | "top" | "left" | "right";

/** What the bar lets through under its colours: nothing (the app shows), one colour, colours by px across the window (4 each, from its innermost) or along it, or a picture of it (`x`, `y`: its corner on the screen; outOfBar). */
export type Under =
  | { kind: "none" }
  | { kind: "flat"; colour: readonly number[] }
  | { kind: "across"; colours: Float32Array }
  | { kind: "along"; colours: Float32Array }
  | { kind: "picture"; rgba: Uint8Array | Uint8ClampedArray; width: number; height: number; x: number; y: number };

/** `px`: what is added to the bar's colours at each px, 4 a px, `length` px a row, `rows` of them going out from the edge line; the first px along lies at `from` of the window, and `share` is how much of it shows at each. */
export interface Detail {
  px: Int16Array;
  length: number;
  rows: number;
  from: number;
  share: Float32Array;
}
export interface CrestFrame {
  edge: Edge;
  /** The window's size, device px. */
  width: number;
  height: number;
  /** Px of the window past the edge line (`room`) and inside the bar (`inside`), across it. */
  room: number;
  inside: number;
  /** The window's px along it drawn now, `from` to `to`; the others keep what they show. All of them when unset. */
  from?: number;
  to?: number;
  /** How high the crest stands over the edge line at each of the window's px along it, device px. */
  heights: Float32Array;
  /** The bar's colours at each of the window's px along it (4 a px); inside the bar, `bare`: without the lights the dock draws over them there itself (`top` when none). */
  top: Float32Array;
  bare?: Float32Array;
  /** Those lights by themselves (4 a px along the window), where the dock's window draws them over the bar's, which lies in one of its own: `top` is without them then. */
  pools?: Float32Array | null;
  /** The screen lays windows over each other in linear light (blend.ts), and what is under the bar's colours lies in another window than they do. */
  linear?: boolean;
  /** The screen lays the crest's window over what is behind it in linear light too, whatever lies under the bar's colours. */
  linearScreen?: boolean;
  /** The glass's grain past the edge line (glass/state.ts edgeDetail), or none. */
  detail?: Detail | null;
  under: Under;
  /** For a picture: the window's corner on the screen, device px. */
  left: number;
  topEdge: number;
  /** A light along the crest's outline, `line` px deep (4 a px along the window), or none; past the edge line alone: the dock draws the rest of it (wave-window.tsx follow). */
  light: Float32Array | null;
  line: number;
  /** Px past the edge line painted with what is under alone where the crest is not: the strip the dock leaves out there. */
  ground?: number;
  /** Inside the bar, how high the crest stands where it has taken all the rim there, device px; it takes it smoothly as it rises. */
  fade?: number;
}

/**
 * How far either side of an outline its edge is spread, device px, where there is room for it: twice
 * as wide as a px. A line one px wide spread over one px alone goes from one bright row to two dim ones
 * and back along a slope, which shows as dashes.
 */
const SOFT = 1;

/** How much of a px lies inside an edge its middle is `d` px inside of (its signed distance), the edge spread `r` px either side: straight at a half px, as the px's own area, smooth at SOFT. */
function covered(d: number, r: number) {
  const t = d <= -r ? 0 : d >= r ? 1 : (d + r) / (2 * r);
  return t + (t * t * (3 - 2 * t) - t) * Math.min(1, (r - 0.5) / 0.5);
}

/** Writes `frame` into `pixels` (0xAARRGGBB premultiplied, `stride` px a row): the crest, and what is under it on the ground; nothing elsewhere. */
export function paintCrest(pixels: Uint32Array, stride: number, frame: CrestFrame) {
  const { edge, width, height, room, inside, heights, top, under, light, line } = frame;
  const bare = frame.bare ?? top;
  const pools = frame.pools ?? null;
  const linear = frame.linear ?? false;
  const detail = frame.detail ?? null;
  const ground = frame.ground ?? 0;
  const fade = frame.fade ?? 1;
  const screen = frame.linearScreen ?? false;
  const [first, last] = [frame.from ?? 0, (frame.to ?? (edge === "bottom" || edge === "top" ? width : height)) - 1];
  const along = edge === "bottom" || edge === "top" ? width : height;
  const across = room + inside;
  // Window px of the k-th px across, counted out from the innermost.
  const outward = edge === "bottom" || edge === "right";
  const rows = edge === "bottom" || edge === "top";
  const c = [0, 0, 0, 0];
  const shows = [0, 0, 0, 0];
  const full = [0, 0, 0, 0];
  for (let i = frame.from ?? 0; i < (frame.to ?? along); i++) {
    const h = Math.min(room, heights[i]!);
    const t = i * 4;
    const lit = h > 0 && light && light[t + 3]! > 0;
    const s = Math.max(0, Math.min(1, h / fade));
    const taken = s * s * (3 - 2 * s);
    // Px measured across the outline, not up its column: its distance by how fast that changes from px to px (fwidth).
    const slope = (heights[Math.min(last, i + 1)]! - heights[Math.max(first, i - 1)]!) / Math.max(1, Math.min(last, i + 1) - Math.max(first, i - 1));
    const perPx = 1 / Math.sqrt(1 + slope * slope);
    // All of the line stays past the bar's edge, where the dock draws it.
    const spread = Math.max(0.5, Math.min(SOFT, h - line));
    for (let k = 0; k < across; k++) {
      // The px spans [k - inside, k - inside + 1] out from the edge line.
      const low = k - inside;
      const x = rows ? i : outward ? across - 1 - k : k;
      const y = rows ? (outward ? across - 1 - k : k) : i;
      const p = y * stride + x;
      const grounded = low >= 0 && low < ground;
      const d = (h - low - 0.5) * perPx;
      const cover = h <= 0 ? 0 : low < 0 ? taken : covered(d, spread);
      if (cover <= 0) {
        if (grounded) {
          underAt(under, frame, x, y, k, c);
          pixels[p] = pack(c[0]!, c[1]!, c[2]!, c[3]!);
        } else pixels[p] = 0;
        continue;
      }
      underAt(under, frame, x, y, k, c);
      const colours = low < 0 ? bare : top;
      let r = colours[t]!, g = colours[t + 1]!, b = colours[t + 2]!, a = colours[t + 3]!;
      if (detail && low >= 0) {
        const n = Math.max(0, Math.min(detail.length - 1, i - detail.from));
        const q = (Math.min(detail.rows - 1, low) * detail.length + n) * 4;
        const s = detail.share[n]!;
        a = Math.max(0, Math.min(255, a + detail.px[q + 3]! * s));
        r = Math.max(0, Math.min(a, r + detail.px[q]! * s));
        g = Math.max(0, Math.min(a, g + detail.px[q + 1]! * s));
        b = Math.max(0, Math.min(a, b + detail.px[q + 2]! * s));
      }
      const over = low >= 0 ? pools : null;
      for (let q = 0; q < 4; q++) shows[q] = c[q]!;
      layOver(shows, r, g, b, a, linear);
      if (over) layOver(shows, over[t]!, over[t + 1]!, over[t + 2]!, over[t + 3]!, linear);
      // The part of this px in the line along the outline, which lies in what the crest covers of it.
      const on = lit && low >= 0 ? cover - covered(d - line, spread) : 0;
      if (on > 0) {
        // With the line over them: in the window that draws the lights, or the bar's colours too.
        for (let q = 0; q < 4; q++) full[q] = c[q]!;
        const own = over ?? null;
        if (own) layOver(full, r, g, b, a, linear);
        const keep = 1 - light![t + 3]! / 255;
        const [r1, g1, b1, a1] = own ? [own[t]!, own[t + 1]!, own[t + 2]!, own[t + 3]!] : [r, g, b, a];
        layOver(full, light![t]! + r1 * keep, light![t + 1]! + g1 * keep, light![t + 2]! + b1 * keep, light![t + 3]! + a1 * keep, linear);
      }
      const solidPx = shows[3]! >= 254.5 && (!grounded || c[3]! >= 254.5);
      if (solidPx && (on > 0 || cover < 1)) {
        // What lies in the px each by its share of it, as light: as bright wherever the outline falls between two rows.
        const rest = grounded ? 1 - cover : 0;
        const all = cover + rest;
        const mean = (q: number) => ((cover - on) * lightOf(shows[q]!) + (on > 0 ? on * lightOf(full[q]!) : 0) + (rest > 0 ? rest * lightOf(c[q]!) : 0)) / all;
        const [mr, mg, mb] = [mean(0), mean(1), mean(2)];
        if (all >= 0.999) {
          pixels[p] = pack(valueOf(mr), valueOf(mg), valueOf(mb), 255);
          continue;
        }
        if (screen) {
          const alpha = alphaFor(all, 0.2126 * mr + 0.7152 * mg + 0.0722 * mb);
          pixels[p] = pack(valueOf(mr) * alpha, valueOf(mg) * alpha, valueOf(mb) * alpha, 255 * alpha);
          continue;
        }
      }
      const share = on > 0 ? seen(on, shows[0]! + shows[1]! + shows[2]!, full[0]! + full[1]! + full[2]!) : 0;
      // Where the outline crosses the px, what is under shows in the rest of it on the ground, else nothing.
      const rest = grounded ? 1 - cover : 0;
      const at = (q: number) => Math.max(0, Math.min(255, shows[q]! * cover + (share && (full[q]! - shows[q]!) * share) + c[q]! * rest));
      const solid = at(3);
      pixels[p] = pack(Math.min(solid, at(0)), Math.min(solid, at(1)), Math.min(solid, at(2)), solid);
    }
  }
}

/**
 * How much of a colour to lay over another for `share` of a px in it to look as bright as it is (`from`
 * and `to`: the px without and with all of it). The screen's values are about the root of its light:
 * mixed as they are, a thin pale line between two rows of px dims there, and shows as dashes.
 */
function seen(share: number, from: number, to: number) {
  if (share >= 1 || Math.abs(to - from) < 1) return Math.min(1, share);
  return (Math.sqrt(from * from + share * (to * to - from * from)) - from) / (to - from);
}

/** What lies under the bar's colours at window px (x, y), the `k`-th px out from the innermost, into `out`. */
function underAt(under: Under, frame: CrestFrame, x: number, y: number, k: number, out: number[]) {
  switch (under.kind) {
    case "none":
      out[0] = out[1] = out[2] = out[3] = 0;
      return;
    case "flat":
      for (let q = 0; q < 4; q++) out[q] = under.colour[q]!;
      return;
    case "across": {
      const n = Math.min(under.colours.length / 4 - 1, k) * 4;
      for (let q = 0; q < 4; q++) out[q] = under.colours[n + q]!;
      return;
    }
    case "along": {
      const n = (frame.edge === "bottom" || frame.edge === "top" ? x : y) * 4;
      for (let q = 0; q < 4; q++) out[q] = under.colours[n + q]!;
      return;
    }
    case "picture": {
      const px = Math.max(0, Math.min(under.width - 1, frame.left + x - under.x));
      const py = Math.max(0, Math.min(under.height - 1, frame.topEdge + y - under.y));
      const p = (py * under.width + px) * 4;
      for (let q = 0; q < 4; q++) out[q] = under.rgba[p + q]!;
    }
  }
}

/** `line` (4 a px) softened along it into `to`: the mean of `radius` px either side, twice; `spare` is written over. */
function softened(line: Float32Array, radius: number, to: Float32Array, spare: Float32Array) {
  const last = line.length / 4 - 1;
  let from = line;
  for (const out of [spare, to]) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += from[Math.max(0, Math.min(last, i)) * 4 + c]!;
      for (let i = 0; i <= last; i++) {
        out[i * 4 + c] = sum / (2 * radius + 1);
        sum += from[Math.min(last, i + radius + 1) * 4 + c]! - from[Math.max(0, i - radius) * 4 + c]!;
      }
    }
    from = out;
  }
}

/** The part of the way out within which the crest leaves the very line of px at the bar's edge for the colours of the strip below it (outOfBar). */
export const LEAVES_EDGE = 1 / 4;

/**
 * What lies behind the bar, taken along out of it by the crest: `inner`, the picture inside the bar's
 * edge as deep as the crest rises, twice as deep across, its other half past the edge. There the line
 * of px at the edge goes on into the mean of the strip below it (a stripe slanting along the edge has
 * one side of that line dark where the bar right under it is bright, and would stand in the crest as a
 * hard upright cut), softer the further out, in the broad colours of what lies as far inside. That
 * itself, mirrored, would turn each stripe across the edge back in a sharp corner.
 */
export function outOfBar(inner: Raster, edge: Edge): Raster {
  const rows = edge === "bottom" || edge === "top";
  const { data } = inner;
  const deep = rows ? inner.height : inner.width;
  const length = rows ? inner.width : inner.height;
  const out = rows ? raster(length, 2 * deep) : raster(2 * deep, length);
  const innerFirst = edge === "top" || edge === "left";
  const from = (k: number, i: number) => (rows ? k * length + i : i * deep + k) * 4;
  const to = (k: number, i: number) => (rows ? k * length + i : i * 2 * deep + k) * 4;
  const lines = () => new Float32Array(length * 4);
  const [first, strip, line, soft, softStrip, broad, firstBroad, stripBroad, spare] = [lines(), lines(), lines(), lines(), lines(), lines(), lines(), lines(), lines()];
  // The k-th line of px in from the edge.
  const read = (k: number, into: Float32Array) => {
    const own = innerFirst ? deep - 1 - k : k;
    for (let i = 0; i < length; i++) for (let c = 0; c < 4; c++) into[i * 4 + c] = data[from(own, i) + c]!;
  };
  const thick = Math.ceil(deep / 2);
  for (let k = 0; k < thick; k++) {
    read(k, line);
    if (!k) first.set(line);
    for (let i = 0; i < strip.length; i++) strip[i] = strip[i]! + line[i]! / thick;
  }
  softened(first, 2 * deep, firstBroad, spare);
  softened(strip, 2 * deep, stripBroad, spare);
  for (let k = 0; k < deep; k++) {
    const [within, past] = innerFirst ? [deep - 1 - k, deep + k] : [deep + k, deep - 1 - k];
    read(k, line);
    softened(line, 2 * deep, broad, spare);
    softened(first, k, soft, spare);
    softened(strip, k, softStrip, spare);
    const t = Math.min(1, k / (deep * LEAVES_EDGE));
    const left = t * t * (3 - 2 * t);
    for (let i = 0; i < length; i++)
      for (let c = 0; c < 4; c++) {
        const n = i * 4 + c;
        out.data[to(within, i) + c] = line[n]!;
        out.data[to(past, i) + c] = broad[n]! + (soft[n]! - firstBroad[n]!) * (1 - left) + (softStrip[n]! - stripBroad[n]!) * left;
      }
  }
  return out;
}

/** 0xAARRGGBB of premultiplied channels. */
const pack = (r: number, g: number, b: number, a: number) => ((Math.round(a) << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;
