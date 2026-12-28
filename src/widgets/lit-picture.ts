import type { ImageRgbaSource } from "@tarve/core";
import { alphaFor, laidShare, light, shown } from "../dock/blend";

/** A colour (0–255) see-through from `top` to `bottom` down a box. */
export interface Paint {
  colour: readonly number[];
  top: number;
  bottom: number;
}

export interface Lit {
  fill?: Paint | null;
  /** The line along the outline. */
  edge?: Paint | null;
  /** The colour (0–255) it lies on in its own window, which lays it there in the screen's own values; null: in another window, which Windows lays it over in linear light. */
  ground: readonly number[] | null;
}

export interface LitBox extends Lit {
  /** Device px. */
  width: number;
  height: number;
  radius: number;
  /** How thick the line along its outline is, device px. */
  line: number;
}

/**
 * How far either side of an outline it is spread, device px. At half a px, as a px's own area, a line
 * one px wide goes from one bright px to two dim ones and back around a corner.
 */
const SOFT = 0.75;

/** How much of a px lies inside an outline its middle is `d` px inside of. */
function covered(d: number) {
  if (d <= -SOFT) return 0;
  if (d >= SOFT) return 1;
  const t = (d + SOFT) / (2 * SOFT);
  return t + (t * t * (3 - 2 * t) - t) * ((SOFT - 0.5) / 0.5);
}

const WEIGHTS = [0.2126, 0.7152, 0.0722];

/** The alpha that lays `share` of the light `colour` gives at `alpha`, over what `ground` tells (Lit). */
function partOf(colour: readonly number[], alpha: number, share: number, ground: Lit["ground"]) {
  if (share <= 0 || alpha <= 0) return 0;
  if (share >= 1) return alpha;
  if (!ground) {
    const luminance = colour.reduce((sum, v, c) => sum + WEIGHTS[c]! * light(v), 0);
    return alphaFor(share * laidShare(alpha, luminance), luminance);
  }
  // By the channel that shows most.
  let [most, found] = [0, alpha * share];
  for (let c = 0; c < 3; c++) {
    const [from, span] = [ground[c]!, colour[c]! - ground[c]!];
    const added = light(from + span * alpha) - light(from);
    if (Math.abs(added) * WEIGHTS[c]! <= most) continue;
    most = Math.abs(added) * WEIGHTS[c]!;
    found = (shown(light(from) + added * share) - from) / span;
  }
  return Math.max(0, Math.min(alpha, found));
}

const KEPT = 32;
/** What `make` gives for a box, kept for the last boxes asked for. */
function kept<T>(make: (box: LitBox, key: string) => T) {
  const all = new Map<string, T>();
  return (box: LitBox) => {
    const key = `lit:${JSON.stringify(box)}`;
    const made = all.get(key) ?? make(box, key);
    all.delete(key);
    all.set(key, made);
    if (all.size > KEPT) all.delete(all.keys().next().value!);
    return made;
  };
}

/**
 * A rounded box's fill and the line along its outline. Tarve draws a border in a gradient with hardly
 * any smoothing around its corners, whatever the window's msaa: here each px takes its share of them by
 * its distance from the outline. A px partly in them gives that part of their light, not of their
 * alpha, which would leave it dimmer.
 */
export const litPicture = kept(draw);

function draw(box: LitBox, cacheKey: string): ImageRgbaSource {
  const { width, height, line, fill, edge, ground } = box;
  const rgba = new Uint8Array(width * height * 4);
  // The spread stays in the box.
  const pull = SOFT - 0.5;
  const [halfW, halfH] = [width / 2 - pull, height / 2 - pull];
  const r = Math.max(0, Math.min(box.radius - pull, halfW, halfH));
  for (let y = 0; y < height; y++) {
    const t = (y + 0.5) / height;
    const at = (paint: Paint | null | undefined) => (paint ? paint.top + (paint.bottom - paint.top) * t : 0);
    const [fillAt, edgeAt] = [at(fill), at(edge)];
    const down = Math.abs(y + 0.5 - height / 2) - (halfH - r);
    for (let x = 0; x < width; x++) {
      const along = Math.abs(x + 0.5 - width / 2) - (halfW - r);
      const inside = r - Math.hypot(Math.max(along, 0), Math.max(down, 0)) - Math.min(Math.max(along, down), 0);
      const cover = covered(inside);
      const e = edge ? partOf(edge.colour, edgeAt, cover - covered(inside - line), ground) : 0;
      const f = fill ? partOf(fill.colour, fillAt, cover, ground) * (1 - e) : 0;
      if (e + f <= 0) continue;
      const p = (y * width + x) * 4;
      const a = Math.round((e + f) * 255);
      // The colour for the alpha as it is kept: rounded each by itself, a faint fill shows stripes.
      for (let c = 0; c < 3; c++) rgba[p + c] = Math.round((((edge ? edge.colour[c]! * e : 0) + (fill ? fill.colour[c]! * f : 0)) / (e + f) / 255) * a);
      rgba[p + 3] = a;
    }
  }
  return { rgba, width, height, premultiplied: true, cacheKey };
}

/** That box at any width: its two ends, `width / 2 - 1` px of it each, and the px between them to stretch. */
export const litSlices = kept((box, key) => {
  const whole = draw(box, key);
  const cut = (x: number, width: number): ImageRgbaSource => {
    const rgba = new Uint8Array(width * box.height * 4);
    for (let y = 0; y < box.height; y++) rgba.set(whole.rgba.subarray((y * box.width + x) * 4, (y * box.width + x + width) * 4), y * width * 4);
    return { rgba, width, height: box.height, premultiplied: true, cacheKey: `${key}:${x}` };
  };
  const end = box.width / 2 - 1;
  return [cut(0, end), cut(end, 2), cut(end + 2, end)] as const;
});
