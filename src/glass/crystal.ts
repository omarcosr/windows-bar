/**
 * The bar's glass, computed per pixel. The material is the wallpaper, blurred and toned (`material`);
 * a body of glass bends it at its rounded edge (Snell, a little more for blue than for red) and
 * catches a thin light from above, in the colour and strength of the wallpaper behind that point. Rasters hold premultiplied RGBA. Where the scene is empty the
 * glass stays see-through and only its light is drawn.
 *
 * Imports nothing: scene-worker.ts also runs this file's source text in a Worker.
 */
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** A rounded box of glass, in the raster's (device) px. */
export interface Body {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

/** Lengths in logical px. */
export interface Glass {
  /** Width of the curved edge. */
  bevel: number;
  /** How far behind the glass the picture lies: more bends it further. */
  depth: number;
  /** How far apart red and blue bend. */
  dispersion: number;
  /** Strength of the light on it. */
  light: number;
  /** Share of the blurred wallpaper in the material, 0–1. */
  frost: number;
  /** The material's own colour (0–255) and its share (0–1). */
  tint: readonly [number, number, number, number];
  /** Share of the wallpaper's main colour added to that one, 0–1. */
  tone: number;
  /** Light glass, written on in ink: as bright as ink needs (LIGHTEST) instead of as dark as white text needs (READABLE). */
  bright?: boolean;
}

const GRAIN = 64;
/** Uniform noise, 0–1: added before a colour is rounded, it breaks up the bands of a dark, slow gradient. */
const noise = Float32Array.from({ length: GRAIN * GRAIN }, (_, i) => {
  let h = Math.imul(i + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
});
/** What rounds the colour at a pixel up or down (a clamped array rounds to the nearest). */
const grain = (x: number, y: number) => noise[(y % GRAIN) * GRAIN + (x % GRAIN)]! - 0.5;

export const raster = (width: number, height: number): Raster => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });

/** The way out of the box at the point last given to `distance`. */
const out = { x: 0, y: 0 };

/** Signed distance to a rounded box, negative inside. */
function distance(px: number, py: number, b: Body) {
  const cx = px - (b.x + b.w / 2);
  const cy = py - (b.y + b.h / 2);
  const r = Math.min(b.r, b.w / 2, b.h / 2);
  const qx = Math.abs(cx) - b.w / 2 + r;
  const qy = Math.abs(cy) - b.h / 2 + r;
  const sx = cx < 0 ? -1 : 1;
  const sy = cy < 0 ? -1 : 1;
  if (qx > 0 && qy > 0) {
    const l = Math.hypot(qx, qy);
    out.x = (qx / l) * sx;
    out.y = (qy / l) * sy;
    return l - r;
  }
  out.x = qx > qy ? sx : 0;
  out.y = qx > qy ? 0 : sy;
  return Math.max(qx, qy) - r;
}

function sample(s: Raster, x: number, y: number, c: number) {
  const fx = Math.max(0, Math.min(s.width - 1.001, x - 0.5));
  const fy = Math.max(0, Math.min(s.height - 1.001, y - 0.5));
  const x0 = fx | 0;
  const y0 = fy | 0;
  const tx = fx - x0;
  const ty = fy - y0;
  const i = (y0 * s.width + x0) * 4 + c;
  const j = i + s.width * 4;
  const d = s.data;
  return (d[i]! * (1 - tx) + d[i + 4]! * tx) * (1 - ty) + (d[j]! * (1 - tx) + d[j + 4]! * tx) * ty;
}

/** Three box passes each way, near a gaussian; with `curve`, of what the values stand for (the light they give, dock/blend.ts), not of the values. */
export function blurred(s: Raster, radius: number, curve?: { into: (value: number) => number; back: (of: number) => number }): Raster {
  const lights = curve ? Float32Array.from({ length: 256 }, (_, v) => curve.into(v)) : null;
  let from = new Float32Array(s.data);
  if (lights) for (let i = 0; i < from.length; i++) if (i % 4 !== 3) from[i] = lights[from[i]!]!;
  let to = new Float32Array(from.length);
  const pass = (count: number, lines: number, step: number, line: number) => {
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < 4; c++) {
        const base = l * line + c;
        const at = (k: number) => from[base + Math.max(0, Math.min(count - 1, k)) * step]!;
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += at(k);
        for (let k = 0; k < count; k++) {
          to[base + k * step] = sum / (2 * radius + 1);
          sum += at(k + radius + 1) - at(k - radius);
        }
      }
    }
    [from, to] = [to, from];
  };
  for (let i = 0; i < 3; i++) {
    pass(s.width, s.height, 4, s.width * 4);
    pass(s.height, s.width, s.width * 4, 4);
  }
  if (curve) for (let i = 0; i < from.length; i++) if (i % 4 !== 3) from[i] = curve.back(from[i]!);
  return { width: s.width, height: s.height, data: new Uint8ClampedArray(from) };
}

/** The light on the upper part of the glass, fading to nothing at its bottom. */
const SHEEN = 0.11;

/** What the glass does to one point: where each colour is read (offsets, 0–5), then its light. */
const LIGHT = 6;
const o = new Float64Array(7);

/** The optics at a point `depth` logical px inside the edge, `down` of the way from the body's top to its bottom. */
function optics(depth: number, down: number, g: Glass) {
  const u = 1 - Math.min(1, Math.max(0, depth) / g.bevel);
  const u3 = u * u * u;
  const rise = 1 - u3 * u;
  const slope = u === 0 ? 0 : Math.min(7, (u3 / Math.pow(Math.max(1e-6, rise), 0.75)) * 0.95);
  const nz = 1 / Math.sqrt(1 + slope * slope);
  const nx = out.x * slope * nz;
  const ny = out.y * slope * nz;
  const thick = g.depth + g.bevel * 0.95 * Math.pow(rise, 0.25);
  for (let c = 0; c < 3; c++) {
    const eta = 1 / (1.5 + (c - 1) * 0.11 * g.dispersion);
    const bend = eta * nz - Math.sqrt(1 - eta * eta * (1 - nz * nz));
    const reach = thick / (eta - bend * nz);
    o[c * 2] = bend * nx * reach;
    o[c * 2 + 1] = bend * ny * reach;
  }
  // A hairline along the edge, lit from above and fading down the sides, over a soft fall of light.
  const line = Math.exp(-(depth - 0.6) * (depth - 0.6) * 2);
  const up = (1 - out.y) / 2;
  o[LIGHT] = (line * (0.2 + 0.7 * up * up) + 0.08 * u * u * up + SHEEN * (1 - Math.min(1, Math.max(0, down))) ** 2) * g.light;
}

const colour = new Float64Array(4);

/**
 * `v` (channel `c` of the material) under a light of strength `add`: the light is the blurred
 * wallpaper's own, read back out of the material, over a little white. A screen, so it never
 * flattens what is already bright.
 */
function lit(v: number, c: number, add: number, g: Glass) {
  const share = g.tint[3];
  const behind = Math.max(0, (v - g.tint[c]! * share) / Math.max(0.1, 1 - share));
  return v + add * Math.min(255, 80 + 1.15 * behind) * (1 - v / 255);
}

/** The colour seen at (x, y) through the optics in `o`, into `colour`: premultiplied RGBA. */
function see(x: number, y: number, scale: number, scene: Raster, g: Glass) {
  for (let c = 0; c < 3; c++) {
    const qx = x + o[c * 2]! * scale;
    const qy = y + o[c * 2 + 1]! * scale;
    colour[c] = sample(scene, qx, qy, c);
    if (c === 1) colour[3] = sample(scene, qx, qy, 3);
  }
  const add = Math.min(1, o[LIGHT]!);
  for (let c = 0; c < 3; c++) colour[c] = lit(colour[c]!, c, add, g);
  colour[3] = colour[3]! + add * (255 - colour[3]!);
}

/** The shadow a body casts at a point, 0–1: gone `reach` px past the body, where its picture may end. */
const shadowAt = (x: number, y: number, body: Body, scale: number, strength: number, reach: number) =>
  strength * Math.exp(-Math.max(0, distance(x, y - 2 * scale, body)) / (6 * scale)) * Math.max(0, 1 - Math.max(0, distance(x, y, body)) / reach);

/** How far a shadow reaches past its body, in logical px. */
const SHADOW_REACH = 22;

/** Draws one body of glass over `target`, its shadow reaching `shadow` logical px; the glass bends `scene`. */
export function drawGlass(target: Raster, scene: Raster, body: Body, g: Glass, scale = 1, shadow = SHADOW_REACH) {
  const ss = 3;
  const reach = Math.max(1, shadow * scale);
  const x0 = Math.max(0, Math.floor(body.x - reach));
  const x1 = Math.min(target.width, Math.ceil(body.x + body.w + reach));
  const y0 = Math.max(0, Math.floor(body.y - reach));
  const y1 = Math.min(target.height, Math.ceil(body.y + body.h + reach));
  const t = target.data;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const far = distance(x + 0.5, y + 0.5, body);
      const i = (y * target.width + x) * 4;
      if (shadow > 0 && far > -2) {
        const s = shadowAt(x + 0.5, y + 0.5, body, scale, 0.28, reach);
        for (let c = 0; c < 3; c++) t[i + c] = t[i + c]! * (1 - s);
        t[i + 3] = t[i + 3]! + s * (255 - t[i + 3]!);
      }
      if (far > 1) continue;
      let r = 0, gr = 0, b = 0, a = 0, cover = 0;
      // The flat inside bends nothing: one point is enough.
      const n = far > -g.bevel * scale ? ss : 1;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const qx = x + (sx + 0.5) / n;
          const qy = y + (sy + 0.5) / n;
          const d = -distance(qx, qy, body);
          const w = Math.max(0, Math.min(1, 0.5 + d * n)) / (n * n);
          if (w === 0) continue;
          optics(d / scale, (qy - body.y) / body.h, g);
          see(qx, qy, scale, scene, g);
          r += colour[0]! * w;
          gr += colour[1]! * w;
          b += colour[2]! * w;
          a += colour[3]! * w;
          cover += w;
        }
      }
      const e = cover === 1 ? grain(x, y) : 0;
      t[i] = t[i]! * (1 - cover) + r + e;
      t[i + 1] = t[i + 1]! * (1 - cover) + gr + e;
      t[i + 2] = t[i + 2]! * (1 - cover) + b + e;
      t[i + 3] = t[i + 3]! * (1 - cover) + a;
    }
  }
}

// ---------- the scene behind the bar ----------

/** The brightest the material gets (luminance, 0–1), so white text reads over it on any wallpaper. */
export const READABLE = 0.42;
/** The darkest light glass gets, so ink reads over it on any wallpaper. */
export const LIGHTEST = 0.8;
/** Wide enough that no edge of the wallpaper is left, only soft patches of its colours. The full bar is long: there they flow. */
const BLUR = { body: 20, slab: 44 };
/** A blur greys the colours it mixes. */
const SATURATION = 1.45;

/** The wallpaper's main colour, at full brightness: its colourful parts count most. */
export function toneOf(wall: Raster): [number, number, number] {
  const sum = [0, 0, 0];
  for (let i = 0; i < wall.data.length; i += 28) {
    const [r, g, b] = [wall.data[i]!, wall.data[i + 1]!, wall.data[i + 2]!];
    const weight = Math.max(r, g, b) - Math.min(r, g, b) + 1;
    sum[0]! += r * weight;
    sum[1]! += g * weight;
    sum[2]! += b * weight;
  }
  const most = Math.max(...sum) || 1;
  return sum.map((v) => Math.round((v / most) * 255)) as [number, number, number];
}

/** The glass with the wallpaper's colour in its own: added to a dark tint, taken off a light one where the colour lacks. */
export function toned(g: Glass, [r, gr, b]: readonly [number, number, number]): Glass {
  const [tr, tg, tb, share] = g.tint;
  if (g.bright) return { ...g, tint: [tr - (255 - r) * g.tone, tg - (255 - gr) * g.tone, tb - (255 - b) * g.tone, share] };
  return { ...g, tint: [tr + r * g.tone, tg + gr * g.tone, tb + b * g.tone, share] };
}

/** What the bar is made of: the wallpaper, blurred by `frost` and mixed with the glass's own colour. */
export function material(wall: Raster, g: Glass, scale = 1, blur = BLUR.body): Raster {
  const soft = g.frost > 0 ? blurred(wall, Math.max(1, Math.round(blur * scale))) : wall;
  const made = raster(wall.width, wall.height);
  const [tr, tg, tb, share] = g.tint;
  const from = wall.data;
  const to = made.data;
  for (let i = 0; i < to.length; i += 4) {
    const mix = (c: number) => from[i + c]! * (1 - g.frost) + soft.data[i + c]! * g.frost;
    let r = mix(0), gr = mix(1), b = mix(2);
    const grey = r * 0.2126 + gr * 0.7152 + b * 0.0722;
    r = Math.max(0, grey + (r - grey) * SATURATION) * (1 - share) + tr * share;
    gr = Math.max(0, grey + (gr - grey) * SATURATION) * (1 - share) + tg * share;
    b = Math.max(0, grey + (b - grey) * SATURATION) * (1 - share) + tb * share;
    const light = (r * 0.2126 + gr * 0.7152 + b * 0.0722) / 255;
    const p = i / 4;
    // Not the grain the drawing adds later at the same pixel.
    const e = grain(p % wall.width, Math.floor(p / wall.width) + 23);
    if (g.bright) {
      // Towards white, keeping the hue: what is darker than LIGHTEST comes up to it.
      const lift = light < LIGHTEST ? (1 - LIGHTEST) / Math.max(0.01, 1 - light) : 1;
      to[i] = 255 - (255 - r) * lift + e;
      to[i + 1] = 255 - (255 - gr) * lift + e;
      to[i + 2] = 255 - (255 - b) * lift + e;
    } else {
      const keep = light > READABLE ? READABLE / light : 1;
      to[i] = r * keep + e;
      to[i + 1] = gr * keep + e;
      to[i + 2] = b * keep + e;
    }
    to[i + 3] = from[i + 3]!;
  }
  return made;
}

// ---------- mother-of-pearl ----------

export type Side = "top" | "bottom" | "left" | "right";

/** Glass with a light of its own: from what is behind it, it takes the colour and a little of the brightness. */
export interface Pearl {
  dark: boolean;
  /** How much of what is behind shows through, 0–1. */
  clear: number;
  /** The full bar: its one edge, the side towards the desktop. */
  inner?: Side;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const unit = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const ease = (from: number, to: number, v: number) => {
  const t = unit((v - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** How far inside `body` a point lies (px), and in `way` where its nearest edge faces. */
export function inside(x: number, y: number, body: Body, inner: Side | undefined, way: { x: number; y: number }) {
  if (!inner) {
    const d = -distance(x, y, body);
    way.x = out.x;
    way.y = out.y;
    return d;
  }
  way.x = inner === "left" ? -1 : inner === "right" ? 1 : 0;
  way.y = inner === "top" ? -1 : inner === "bottom" ? 1 : 0;
  return inner === "top" ? y - body.y : inner === "bottom" ? body.y + body.h - y : inner === "left" ? x - body.x : body.x + body.w - x;
}

/** The pearl's glass, without the colours that flow in it (pearl.ts). */
export function drawPearl(target: Raster, wall: Raster, body: Body, pearl: Pearl, scale = 1, shadow = SHADOW_REACH) {
  const { dark, clear, inner } = pearl;
  // Over apps there is no picture: Windows' blur shows through what the glass leaves open.
  const bare = wall.data[3] === 0;
  const milk = blurred(wall, Math.max(1, Math.round((13 - 9 * clear) * scale)));
  const sharp = blurred(wall, Math.max(1, Math.round(1.2 * scale)));
  const bevel = 12;
  const [near, far] = dark ? [[18, 19, 23], [13, 14, 17]] : [[230, 235, 245], [158, 168, 198]];
  const base = near!.map((v, c) => mix(v, far![c]!, clear));
  const chroma = dark ? 0.06 * clear : mix(0.05, 0.34, clear);
  const lift = dark ? 0.08 * clear : mix(0.07, 0.34, clear);
  // Light text on a black pearl over a white app needs at least 0.75 of the pearl.
  const solid = bare ? (dark ? Math.max(0.75, 0.92 - 0.3 * clear) : 0.92 - 0.3 * clear) : 1;
  const reach = inner ? 0 : Math.max(1, shadow * scale);
  const x0 = Math.max(0, Math.floor(body.x - reach));
  const x1 = Math.min(target.width, Math.ceil(body.x + body.w + reach));
  const y0 = Math.max(0, Math.floor(body.y - reach));
  const y1 = Math.min(target.height, Math.ceil(body.y + body.h + reach));
  const t = target.data;
  const way = { x: 0, y: 0 };
  const seen = [0, 0, 0];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const d = inside(x + 0.5, y + 0.5, body, inner, way);
      const i = (y * target.width + x) * 4;
      if (!inner && shadow > 0 && d < 2) {
        const s = shadowAt(x + 0.5, y + 0.5, body, scale, 0.34, reach);
        for (let c = 0; c < 3; c++) t[i + c] = t[i + c]! * (1 - s);
        t[i + 3] = t[i + 3]! + s * (255 - t[i + 3]!);
        inside(x + 0.5, y + 0.5, body, inner, way);
      }
      const cover = unit(0.5 + d);
      if (cover === 0) continue;
      const depth = d / scale;
      // A black pearl is smooth graphite: no thick edge bends or catches light in it.
      const u = dark ? 0 : unit(1 - Math.max(0, depth) / bevel);
      const crisp = ease(0, 0.75, u);
      const up = unit(-way.y);
      const down = unit(way.y);
      const side = Math.max(0, 1 - up - down);
      // The thick edge bends the picture, blue further than red.
      for (let c = 0; c < 3; c++) {
        const bend = u * u * u * 15 * (1 + (c - 1) * 0.1) * scale;
        const px = x + 0.5 - way.x * bend;
        const py = y + 0.5 - way.y * bend;
        const v = sample(milk, px, py, c);
        seen[c] = bare ? 128 : crisp > 0 ? v + (sample(sharp, px, py, c) - v) * crisp : v;
      }
      const grey = seen[0]! * 0.2126 + seen[1]! * 0.7152 + seen[2]! * 0.0722;
      for (let c = 0; c < 3; c++) seen[c] = grey + (seen[c]! - grey) * 1.35;
      // The colour behind fits whole: a channel cut at the top would change its hue.
      let room = 1;
      for (let c = 0; c < 3; c++) {
        const from = base[c]! + grey * lift;
        const add = (seen[c]! - grey) * chroma;
        if (add && from + add > 252) room = Math.min(room, Math.max(0, 252 - from) / add);
      }
      room = 0.35 + 0.65 * room;
      const fall = body.w >= body.h ? (y + 0.5 - body.y) / body.h : (x + 0.5 - body.x) / body.w;
      const glow = dark ? 0 : Math.min(1, 0.3 * (1 - unit(fall)) ** 2 + 0.55 * u * u * down + 0.3 * u * up);
      const line = dark ? 0 : Math.exp(-(((depth - 0.6) / 0.66) ** 2)) * (up + down * 0.7 + side * 0.8);
      const e = cover === 1 ? grain(x, y) : 0;
      const alpha = cover * (solid + (1 - solid) * line);
      for (let c = 0; c < 3; c++) {
        let v = base[c]! + (seen[c]! - grey) * chroma * room + grey * lift;
        if (!bare) v += (seen[c]! - v) * 0.4 * u * u * (1 - 0.6 * up);
        v += (255 - v) * glow;
        v += (255 - v) * line;
        t[i + c] = t[i + c]! * (1 - cover) + v * alpha + e;
      }
      t[i + 3] = t[i + 3]! * (1 - cover) + 255 * alpha;
    }
  }
}

export interface SceneJob {
  /** Made of pearl instead of `glass`. */
  pearl?: Pearl;
  bodies: Body[];
  glass: Glass;
  scale: number;
  /** How far the bodies' shadows may reach, in logical px (all the way when unset, none at 0). */
  shadow?: number;
  /** The full bar: one flat slab of the material across the screen. */
  slab?: Body;
  /** The slab's side towards the desktop, the top unless given: the one with an edge. */
  inner?: Side;
}

export interface SceneResult {
  /** What the glass window shows. */
  shown: Raster;
  /** The wallpaper's main colour. */
  tone: [number, number, number];
}

/** The slab: light falls on its upper part, with a hairline along its inner side. */
function drawSlab(target: Raster, made: Raster, slab: Body, g: Glass, scale: number, inner: Side) {
  const { width, height, data } = target;
  const line = Math.max(1, Math.round(scale));
  const x0 = Math.max(0, Math.round(slab.x));
  const y0 = Math.max(0, Math.round(slab.y));
  const x1 = Math.min(width, Math.round(slab.x + slab.w));
  const y1 = Math.min(height, Math.round(slab.y + slab.h));
  for (let y = y0; y < y1; y++) {
    const fall = SHEEN * (1 - (y - y0) / (y1 - y0)) ** 2;
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const edge = inner === "top" ? y < y0 + line : inner === "bottom" ? y >= y1 - line : inner === "left" ? x < x0 + line : x >= x1 - line;
      const add = Math.min(1, (edge ? 0.42 : fall) * g.light);
      const e = grain(x, y);
      for (let c = 0; c < 3; c++) data[i + c] = lit(made.data[i + c]!, c, add, g) + e;
      data[i + 3] = 255;
    }
  }
}

export function buildScene(wall: Raster, job: SceneJob): SceneResult {
  const { slab, scale } = job;
  const tone = toneOf(wall);
  if (job.pearl) {
    const shown = raster(wall.width, wall.height);
    for (const body of slab ? [slab] : job.bodies) drawPearl(shown, wall, body, job.pearl, scale, job.shadow);
    return { shown, tone };
  }
  const glass = toned(job.glass, tone);
  const behind = material(wall, glass, scale, slab ? BLUR.slab : BLUR.body);
  const shown = raster(wall.width, wall.height);
  if (slab) drawSlab(shown, behind, slab, glass, scale, job.inner ?? "top");
  for (const body of job.bodies) drawGlass(shown, behind, body, glass, scale, job.shadow);
  return { shown, tone };
}

export type SceneRequest = { seq: number; wall?: Raster; job: SceneJob };
export type SceneReply = { seq: number; result?: SceneResult; error?: string };

/** Runs in the Worker: answers each request; a request without a wallpaper uses the last one given. */
export function serve() {
  let wall: Raster | undefined;
  (globalThis as unknown as { onmessage: (event: MessageEvent<SceneRequest>) => void }).onmessage = (event) => {
    const { seq, job } = event.data;
    wall = event.data.wall ?? wall;
    try {
      postMessage({ seq, result: buildScene(wall!, job) } satisfies SceneReply);
    } catch (error) {
      postMessage({ seq, error: String(error) } satisfies SceneReply);
    }
  };
}
