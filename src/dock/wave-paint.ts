/**
 * Draws the crest (dock/wave.ts) into a picture of its window, pixel by pixel: the bar going on past
 * its edge, each column in the colours of the bar's own row just inside its edge (`top`), over what the
 * bar lets through there (`under`). Premultiplied, 0–255.
 */

export type Edge = "bottom" | "top" | "left" | "right";

/** What the bar lets through under its colours: nothing (the app shows), one colour, colours by px across the window (4 each, from its innermost), or a picture of what lies there (`x`, `y`: its corner on the screen). */
export type Under =
  | { kind: "none" }
  | { kind: "flat"; colour: readonly number[] }
  | { kind: "across"; colours: Float32Array }
  | { kind: "picture"; rgba: Uint8Array | Uint8ClampedArray; width: number; height: number; x: number; y: number };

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
  under: Under;
  /** For a picture: the window's corner on the screen, device px. */
  left: number;
  topEdge: number;
  /** A light along the crest's outline, `line` px deep (4 a px along the window), or none. */
  light: Float32Array | null;
  line: number;
  /** Px past the edge line painted with what is under alone where the crest is not: the strip the dock leaves out there. */
  ground?: number;
  /** Inside the bar, how high the crest stands where it has taken all the rim there, device px; it takes it smoothly as it rises. */
  fade?: number;
}

/** Writes `frame` into `pixels` (0xAARRGGBB premultiplied, `stride` px a row): the crest, and what is under it on the ground; nothing elsewhere. */
export function paintCrest(pixels: Uint32Array, stride: number, frame: CrestFrame) {
  const { edge, width, height, room, inside, heights, top, under, light, line } = frame;
  const bare = frame.bare ?? top;
  const ground = frame.ground ?? 0;
  const fade = frame.fade ?? 1;
  const along = edge === "bottom" || edge === "top" ? width : height;
  const across = room + inside;
  // Window px of the k-th px across, counted out from the innermost.
  const outward = edge === "bottom" || edge === "right";
  const rows = edge === "bottom" || edge === "top";
  const c = [0, 0, 0, 0];
  for (let i = frame.from ?? 0; i < (frame.to ?? along); i++) {
    const h = Math.min(room, heights[i]!);
    const t = i * 4;
    const lit = h > 0 && light && light[t + 3]! > 0;
    const s = Math.max(0, Math.min(1, h / fade));
    const taken = s * s * (3 - 2 * s);
    for (let k = 0; k < across; k++) {
      // The px spans [k - inside, k - inside + 1] out from the edge line.
      const low = k - inside;
      const x = rows ? i : outward ? across - 1 - k : k;
      const y = rows ? (outward ? across - 1 - k : k) : i;
      const p = y * stride + x;
      const grounded = low >= 0 && low < ground;
      const cover = h <= 0 ? 0 : low < 0 ? taken : Math.min(1, h - low);
      if (cover <= 0) {
        if (grounded) {
          underAt(under, frame, x, y, k, c);
          pixels[p] = pack(c[0]!, c[1]!, c[2]!, c[3]!);
        } else pixels[p] = 0;
        continue;
      }
      underAt(under, frame, x, y, k, c);
      const colours = low < 0 ? bare : top;
      const ta = colours[t + 3]!;
      const keep = 1 - ta / 255;
      let r = colours[t]! + c[0]! * keep, g = colours[t + 1]! + c[1]! * keep, b = colours[t + 2]! + c[2]! * keep, a = ta + c[3]! * keep;
      if (lit) {
        // The part of this px in the line along the outline.
        const on = Math.max(0, Math.min(low + 1, h) - Math.max(low, h - line));
        if (on > 0) {
          const la = light![t + 3]! * on;
          const k2 = 1 - la / 255;
          r = light![t]! * on + r * k2;
          g = light![t + 1]! * on + g * k2;
          b = light![t + 2]! * on + b * k2;
          a = la + a * k2;
        }
      }
      // Where the outline crosses the px, what is under shows in the rest of it on the ground, else nothing.
      const rest = grounded ? 1 - cover : 0;
      pixels[p] = pack(r * cover + c[0]! * rest, g * cover + c[1]! * rest, b * cover + c[2]! * rest, a * cover + c[3]! * rest);
    }
  }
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
    case "picture": {
      const px = Math.max(0, Math.min(under.width - 1, frame.left + x - under.x));
      const py = Math.max(0, Math.min(under.height - 1, frame.topEdge + y - under.y));
      const p = (py * under.width + px) * 4;
      for (let q = 0; q < 4; q++) out[q] = under.rgba[p + q]!;
    }
  }
}

/** 0xAARRGGBB of premultiplied channels. */
const pack = (r: number, g: number, b: number, a: number) => ((Math.round(a) << 24) | (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)) >>> 0;
