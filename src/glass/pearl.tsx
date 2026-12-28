import { ImageData, View, store, viewport, type AppHandle } from "@tarve/core";
import { config, pearlDark, waveBar } from "../config";
import { dockUi } from "../dock/state";
import { barOpacity } from "../menu/popup";
import { dockCovered } from "../services/poller";
import { dockEdge } from "../services/taskbar-prefs";
import { ease, inside, type Body, type Pearl, type Raster, type Side } from "./crystal";
import { setGlassEdge, type EdgeColour } from "./state";

/**
 * The colours of mother-of-pearl, over the glass drawPearl made: a wide, slow run of pale tones that
 * flows when the pointer crosses the bar or another app comes in front, and then rests. They are
 * drawn straight on two canvases, so neither window renders while they move.
 */

type RGB = [number, number, number];

/** Silver white, rose, lilac, white, ice, water, white, champagne. */
const NACRE: RGB[] = [[252, 250, 252], [255, 220, 230], [248, 200, 226], [222, 206, 252], [244, 244, 255], [202, 226, 255], [196, 238, 240], [248, 252, 252], [255, 238, 222]];
/** A black pearl's light, on its graphite: silver, silver with a breath of rose, and a warmer grey from below. */
const SILVER: RGB = [222, 226, 240];
const ROSE: RGB = [250, 212, 226];
const PEWTER: RGB = [234, 234, 226];

/** The tones change so slowly that one point every so many logical px is enough. */
const CELL = 6;
/** How deep the coloured edge reaches, in logical px. */
const RIM = 14;

const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const at = (x: number, y: number) => hash(x * 1.7 + y * 57.3);
function smooth(x: number, y: number) {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  let u = x - X;
  let v = y - Y;
  u = u * u * u * (u * (u * 6 - 15) + 10);
  v = v * v * v * (v * (v * 6 - 15) + 10);
  return (at(X, Y) * (1 - u) + at(X + 1, Y) * u) * (1 - v) + (at(X, Y + 1) * (1 - u) + at(X + 1, Y + 1) * u) * v;
}

/** Where a point stands in the run of tones: slanted like the vein of a shell. */
function vein(x: number, y: number, flow: number) {
  const u = x / 225 + y / 130;
  const v = y / 180 - x / 1100;
  return 0.95 * smooth(u * 0.8 + flow * 0.55, v + 3.1) + 0.75 * smooth(u * 0.5 - flow * 0.35 + 7.7, v * 0.9 + flow * 0.25 + 1.4) + x / 1500 + flow * 0.16;
}

function tone(list: RGB[], t: number, into: number[]) {
  const s = (t - Math.floor(t)) * list.length;
  const i = Math.floor(s);
  const f = s - i;
  const k = f * f * (3 - 2 * f);
  const m = list[i % list.length]!;
  const n = list[(i + 1) % list.length]!;
  for (let c = 0; c < 3; c++) into[c] = m[c]! + (n[c]! - m[c]!) * k;
}

interface Look {
  dark: boolean;
  /** 0–1. */
  clear: number;
  /** Strength of the colours; 1 is the default. */
  strength: number;
}

/** The pointer's light, in logical px of the bar. */
interface Light {
  x: number;
  y: number;
  near: number;
}
const NONE: Light = { x: 0, y: 0, near: 0 };

/** The bar's colours: one pixel per CELL. */
interface Field {
  picture: ImageData;
  veins: Float32Array;
  turned: boolean;
}

function makeField(w: number, h: number): Field {
  const [width, height] = [Math.ceil(w / CELL) + 2, Math.ceil(h / CELL) + 2];
  return { picture: new ImageData(width, height), veins: new Float32Array(width * height), turned: h > w };
}

/** The satin of a black pearl: wide light along its top, cool turning to rose, and a pool of it at the foot, which drift apart as it flows. */
function paintSatin(field: Field, look: Look, flow: number, light: Light) {
  const { data, width, height } = field.picture;
  const long = (Math.max(width, height) - 2) * CELL;
  const thick = (Math.min(width, height) - 2) * CELL;
  const drift = 0.2 * Math.sin((flow - START) * 1.3);
  const bump = (v: number) => Math.exp(-v * v);
  for (let j = 0, i = 0; j < height; j++)
    for (let k = 0; k < width; k++, i += 4) {
      const [along, across] = field.turned ? [j * CELL, k * CELL] : [k * CELL, j * CELL];
      const at = along / long;
      const down = across / thick;
      const pool = bump((at - 0.4 - drift) / 0.24);
      const rose = ease(0.3, 0.75, at + drift);
      const top = 0.1 * bump(down / (0.4 + 0.14 * rose - 0.1 * pool));
      const foot = 0.065 * bump((1 - down) / 0.42) * pool;
      const near = light.near && 0.07 * light.near * bump((k * CELL - light.x) / 150) * bump((j * CELL - light.y) / 90);
      const all = top + foot + near;
      for (let q = 0; q < 3; q++) {
        const c = (SILVER[q]! + (ROSE[q]! - SILVER[q]!) * rose) * (top + near) + PEWTER[q]! * foot;
        data[i + q] = 230 + (c / Math.max(all, 1e-6) - 230) * look.strength;
      }
      data[i + 3] = 255 * all;
    }
}

function paintField(field: Field, look: Look, flow: number, light: Light) {
  if (look.dark) return paintSatin(field, look, flow, light);
  const { data, width, height } = field.picture;
  const { clear, strength } = look;
  const rest = [249, 248, 250];
  const share = strength * 0.72;
  const alpha = 255 * (0.9 - 0.46 * clear);
  const c = [0, 0, 0];
  for (let j = 0, i = 0; j < height; j++)
    for (let k = 0; k < width; k++, i += 4) {
      const x = k * CELL;
      const y = j * CELL;
      const dx = (x - light.x) / 210;
      const dy = (y - light.y) / 110;
      const near = light.near && light.near * Math.exp(-dx * dx - dy * dy);
      const [along, across] = field.turned ? [y, x] : [x, y];
      const v = vein(along, across, flow) + near * 0.1;
      field.veins[j * width + k] = v;
      tone(NACRE, v, c);
      // The lustre: a satin light in wide stretches, and by the pointer.
      const satin = smooth(along / 250 + across / 300 + flow * 0.6 + 20, across / 300 + 4.2) - 0.5;
      const add = satin * 10 + near * 8;
      for (let q = 0; q < 3; q++) data[i + q] = rest[q]! + (c[q]! - rest[q]!) * share + add;
      data[i + 3] = alpha;
    }
}

/** The bar's coloured edge: only the pixels it shows in, as [index, strength, depth, x, y, how much it faces the light] in logical px. */
interface Rim {
  picture: ImageData;
  /** Its picture's place on the bar, in logical px. */
  x: number;
  y: number;
  points: Float32Array;
  /** Each point's alpha before the wave's crest takes any of it (fadePearlRim). */
  alpha: Float32Array;
  /** Which of the points each px of the picture is; -1: none. */
  at: Int32Array;
}

function makeRim(w: number, h: number, r: number, scale: number, dark: boolean, inner?: Side): Rim {
  const box = {
    x: inner === "right" ? Math.max(0, w - RIM) : 0,
    y: inner === "bottom" ? Math.max(0, h - RIM) : 0,
    w: inner === "left" || inner === "right" ? Math.min(w, RIM) : w,
    h: inner === "top" || inner === "bottom" ? Math.min(h, RIM) : h,
  };
  const picture = new ImageData(Math.max(1, Math.round(box.w * scale)), Math.max(1, Math.round(box.h * scale)));
  const body: Body = { x: 0, y: 0, w, h, r };
  const way = { x: 0, y: 0 };
  const points: number[] = [];
  const at = new Int32Array(picture.width * picture.height).fill(-1);
  for (let j = 0, i = 0; j < picture.height; j++)
    for (let k = 0; k < picture.width; k++, i += 4) {
      const x = box.x + (k + 0.5) / scale;
      const y = box.y + (j + 0.5) / scale;
      const d = inside(x, y, body, inner, way);
      if (d < 0) continue;
      // A black pearl has a hairline alone.
      const a = dark ? Math.exp(-(((d - 0.5) / 0.55) ** 2)) : 0.88 * Math.exp(-(((d - 3.2) / 1.9) ** 2)) + 0.13 * Math.exp(-(((d - 6) / 5) ** 2));
      if (a <= 0.012) continue;
      at[i / 4] = points.length / 6;
      points.push(i, a, d, x, y, inner ? 1 : Math.max(0, -way.y));
    }
  return { picture, x: box.x, y: box.y, points: Float32Array.from(points), alpha: new Float32Array(points.length / 6), at };
}

/** There the light crosses more glass: the same tone, fuller. `kept`: how much of it shows at (x, y), where the wave's crest takes it. */
function paintRim(rim: Rim, field: Field, look: Look, light: Light, kept?: (x: number, y: number) => number) {
  const { data } = rim.picture;
  const { points, alpha } = rim;
  const { veins } = field;
  const width = field.picture.width;
  const { dark, strength } = look;
  const c = [0, 0, 0];
  for (let n = 0, m = 0; n < points.length; n += 6, m++) {
    const i = points[n]!;
    const x = points[n + 3]!;
    const y = points[n + 4]!;
    const dx = (x - light.x) / 170;
    const dy = (y - light.y) / 90;
    const near = light.near && light.near * Math.exp(-dx * dx - dy * dy);
    if (dark) {
      for (let k = 0; k < 3; k++) data[i + k] = SILVER[k]!;
      alpha[m] = 255 * points[n + 1]! * (0.18 - 0.05 * points[n + 5]! + 0.2 * near);
    } else {
      const X = x / CELL;
      const Y = y / CELL;
      const I = X | 0;
      const J = Y | 0;
      const q = J * width + I;
      const v = (veins[q]! * (1 - X + I) + veins[q + 1]! * (X - I)) * (1 - Y + J) + (veins[q + width]! * (1 - X + I) + veins[q + width + 1]! * (X - I)) * (Y - J);
      tone(NACRE, v + 0.07 + points[n + 2]! * 0.008, c);
      for (let k = 0; k < 3; k++) data[i + k] = 255 - (255 - c[k]!) * 1.25 * strength;
      alpha[m] = 255 * Math.min(1, points[n + 1]! * (0.72 + 0.28 * near));
    }
    data[i + 3] = kept ? alpha[m]! * kept(x, y) : alpha[m]!;
  }
}

/** How much of the coloured edge the wave's crest has taken at each device px along the bar (dock/wave-window.tsx), and of the line at its very edge, which goes up with it; none while it stands none. */
let rimTaken: { line: Float32Array; band: Float32Array } | null = null;

/** How much of the coloured edge of `s` shows at its (x, y), where the crest takes it from the side it stands on; none taken: undefined. */
function rimKept(s: { w: number; h: number; scale: number }) {
  const taken = rimTaken;
  if (!taken?.line.length) return undefined;
  const side = FACING[dockEdge()];
  const thick = Math.max(1, Math.round(s.scale)) / s.scale;
  return (x: number, y: number) => {
    const depth = side === "top" ? y : side === "bottom" ? s.h - y : side === "left" ? x : s.w - x;
    if (depth > RIM) return 1;
    const along = side === "top" || side === "bottom" ? x : y;
    const of = depth < thick ? taken.line : taken.band;
    return 1 - of[Math.max(0, Math.min(of.length - 1, Math.floor(along * s.scale)))]!;
  };
}

/** The coloured edge's outermost px `k` device px along the bar, none of it taken by a crest: straight RGBA (0-255) into `out`; false where there is none. */
export function pearlLineAt(k: number, out: number[]): boolean {
  const rim = shape?.rim;
  if (!rim) return false;
  const { width, height, data } = rim.picture;
  const side = FACING[dockEdge()];
  const x = side === "left" ? 0 : side === "right" ? width - 1 : Math.max(0, Math.min(width - 1, k));
  const y = side === "top" ? 0 : side === "bottom" ? height - 1 : Math.max(0, Math.min(height - 1, k));
  const p = y * width + x;
  const m = rim.at[p]!;
  if (m < 0) return false;
  for (let c = 0; c < 3; c++) out[c] = data[p * 4 + c]!;
  out[3] = rim.alpha[m]!;
  return true;
}

/** The wave's crest has taken `taken` of the coloured edge along the bar (rimTaken); drawn at once. */
export function fadePearlRim(taken: { line: Float32Array; band: Float32Array } | null) {
  if (!taken && !rimTaken) return;
  rimTaken = taken;
  if (!shape || !window) return;
  const kept = rimKept(shape);
  const { points, alpha, picture } = shape.rim;
  for (let n = 0, m = 0; n < points.length; n += 6, m++) picture.data[points[n]! + 3] = kept ? alpha[m]! * kept(points[n + 3]!, points[n + 4]!) : alpha[m]!;
  window.canvas(RIM_ID).getContext("2d").putImageData(picture, 0, 0);
}

const share = (v: unknown) => Math.max(0, Math.min(1, (Number(v) || 0) / 100));
/** Where the colours stand on a bar nothing touched yet. */
const START = 0.9;

/** The pearl of the bar, at the user's options. */
export const pearlOf = (inner?: Side, dark = pearlDark()): Pearl => ({ dark, clear: share(config.pearlClear), inner });
const lookOf = (dark: boolean): Look => ({ dark, clear: share(config.pearlClear), strength: share(config.pearlColour) / 0.6 });

/** Draws the resting colours into a picture of the pearl (premultiplied), for the settings. */
export function nacreOver(target: Raster, body: Body, pearl: Pearl, scale: number) {
  const [w, h] = [body.w / scale, body.h / scale];
  const look = lookOf(pearl.dark);
  const field = makeField(w, h);
  const rim = makeRim(w, h, body.r / scale, scale, pearl.dark, pearl.inner);
  paintField(field, look, START, NONE);
  paintRim(rim, field, look, NONE);
  const colours = field.picture;
  const [bx, by] = [Math.round(body.x), Math.round(body.y)];
  const [rx, ry] = [Math.round(rim.x * scale), Math.round(rim.y * scale)];
  const way = { x: 0, y: 0 };
  const t = target.data;
  const over = (i: number, from: Uint8ClampedArray, p: number, a: number) => {
    for (let c = 0; c < 3; c++) t[i + c] = t[i + c]! * (1 - a) + from[p + c]! * a;
    t[i + 3] = t[i + 3]! + a * (255 - t[i + 3]!);
  };
  const mixed = new Uint8ClampedArray(4);
  for (let y = 0; y < Math.round(body.h); y++)
    for (let x = 0; x < Math.round(body.w); x++) {
      const i = ((by + y) * target.width + bx + x) * 4;
      const cover = Math.max(0, Math.min(1, 0.5 + inside(bx + x + 0.5, by + y + 0.5, body, pearl.inner, way)));
      if (!cover) continue;
      const X = (x + 0.5) / scale / CELL;
      const Y = (y + 0.5) / scale / CELL;
      const p = ((Y | 0) * colours.width + (X | 0)) * 4;
      const [fx, fy] = [X % 1, Y % 1];
      for (let c = 0; c < 4; c++) {
        const d = colours.data;
        const below = p + colours.width * 4;
        mixed[c] = (d[p + c]! * (1 - fx) + d[p + 4 + c]! * fx) * (1 - fy) + (d[below + c]! * (1 - fx) + d[below + 4 + c]! * fx) * fy;
      }
      over(i, mixed, 0, (mixed[3]! / 255) * cover);
      const [kx, ky] = [x - rx, y - ry];
      if (kx < 0 || ky < 0 || kx >= rim.picture.width || ky >= rim.picture.height) continue;
      const q = (ky * rim.picture.width + kx) * 4;
      over(i, rim.picture.data, q, (rim.picture.data[q + 3]! / 255) * cover);
    }
}

// ---------- on the bar ----------

const COLOURS_ID = "pearl-colours";
const RIM_ID = "pearl-rim";

interface Layer {
  /** The bar in its window, in logical px. */
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  scale: number;
  inner?: Side;
}
const layer = store({ n: 0 });
let shape: (Layer & { dark: boolean; field: Field; rim: Rim }) | null = null;
let window: AppHandle | null = null;

const flow = { v: START, to: START, s: 0 };
const spot = { v: 0, to: 0, s: 0 };
const near = { v: 0, to: 0, s: 0 };
let tall = 0;

function paint() {
  if (!shape) return;
  const look = lookOf(shape.dark);
  const light = { x: spot.v, y: tall, near: near.v };
  paintField(shape.field, look, flow.v, light);
  paintRim(shape.rim, shape.field, look, light, rimKept(shape));
  if (waveBar()) setGlassEdge("pearl", fieldEdge(shape.field, shape.w, shape.h, FACING[dockEdge()]));
}

const FACING = { bottom: "top", top: "bottom", left: "right", right: "left" } as const;

/** The colours along the field's `inner` edge, as the wave's crest over it takes them (glass/state.ts glassEdge). */
function fieldEdge(field: Field, w: number, h: number, inner: Side, count = 64): EdgeColour[] {
  const { data, width } = field.picture;
  const across = inner === "left" || inner === "right";
  const length = across ? h : w;
  // Texel k shows the colour at k * CELL (PearlLayer places the canvas half a cell back).
  const line = (inner === "top" || inner === "left" ? 0 : across ? w : h) / CELL;
  const colours: EdgeColour[] = [];
  const c = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const at = (((i + 0.5) / count) * length) / CELL;
    const [X, Y] = across ? [line, at] : [at, line];
    const [k, j] = [Math.floor(X), Math.floor(Y)];
    const [fx, fy] = [X - k, Y - j];
    const p = (j * width + k) * 4;
    const below = p + width * 4;
    for (let q = 0; q < 4; q++) c[q] = (data[p + q]! * (1 - fx) + data[p + 4 + q]! * fx) * (1 - fy) + (data[below + q]! * (1 - fx) + data[below + 4 + q]! * fx) * fy;
    colours.push([(i + 0.5) / count, [c[0]!, c[1]!, c[2]!, c[3]! / 255]]);
  }
  return colours;
}

/** The colours go on the bar at `at`, drawn by `on`; null takes them away. */
export function setPearl(on: AppHandle | null, at?: Layer) {
  window = on;
  if (!on || !at) {
    if (shape) layer.n++;
    shape = null;
    setGlassEdge("pearl", []);
    return;
  }
  const same = shape && (["x", "y", "w", "h", "r", "scale", "inner"] as const).every((k) => shape![k] === at[k]) && shape.dark === pearlDark();
  if (!same) shape = { ...at, dark: pearlDark(), field: makeField(at.w, at.h), rim: makeRim(at.w, at.h, at.r, at.scale, pearlDark(), at.inner) };
  if (!waveBar()) setGlassEdge("pearl", []);
  paint();
  layer.n++;
}

/** The colours of the pearl, over the picture of its glass. */
export function PearlLayer(props: { x?: number; y?: number }) {
  if (layer.n < 0 || !shape) return null;
  const { field, rim, w, h, r, scale } = shape;
  const box = { position: "absolute", pointerEvents: "none" } as const;
  return (
    <View style={{ ...box, left: props.x ?? shape.x, top: props.y ?? shape.y, width: w, height: h, radius: r, overflow: "hidden", opacity: barOpacity() }}>
      <canvas
        id={COLOURS_ID}
        width={field.picture.width}
        height={field.picture.height}
        onDraw={(ctx) => ctx.putImageData(field.picture, 0, 0)}
        style={{ ...box, left: -CELL / 2, top: -CELL / 2, width: field.picture.width * CELL, height: field.picture.height * CELL }}
      />
      <canvas
        id={RIM_ID}
        width={rim.picture.width}
        height={rim.picture.height}
        onDraw={(ctx) => ctx.putImageData(rim.picture, 0, 0)}
        style={{ ...box, left: rim.x, top: rim.y, width: rim.picture.width / scale, height: rim.picture.height / scale }}
      />
    </View>
  );
}

/** Moves `s` for `dt` seconds on a spring of `ms`, without passing its place; false once there. */
function towards(s: { v: number; to: number; s: number }, ms: number, dt: number) {
  const w = (2 * Math.PI) / (ms / 1000);
  const h = dt / 4;
  for (let i = 0; i < 4; i++) {
    s.s += (w * w * (s.to - s.v) - 2 * w * s.s) * h;
    s.v += s.s * h;
  }
  if (Math.abs(s.to - s.v) > 0.004 || Math.abs(s.s) > 0.02) return true;
  s.v = s.to;
  s.s = 0;
  return false;
}

/** The colours move this often: they are too soft and slow to show more. */
const FRAME_MS = 33;
let timer: ReturnType<typeof setTimeout> | undefined;
let last = 0;

function frame() {
  timer = undefined;
  if (!shape || !window) return;
  const now = performance.now();
  const dt = Math.min(0.06, (now - last) / 1000);
  last = now;
  const moving = [towards(flow, 2600, dt), towards(spot, 420, dt), towards(near, near.to ? 220 : 700, dt)].some(Boolean);
  paint();
  window.canvas(COLOURS_ID).getContext("2d").putImageData(shape.field.picture, 0, 0);
  window.canvas(RIM_ID).getContext("2d").putImageData(shape.rim.picture, 0, 0);
  if (moving) timer = setTimeout(frame, FRAME_MS);
}

function wake() {
  if (timer || !shape) return;
  last = performance.now() - FRAME_MS;
  timer = setTimeout(frame, 0);
}

/** The colours flow on (or back) by `by`; not on a bar put away or covered, where nobody sees them. */
export function stirPearl(by: number) {
  if (!shape || viewport().reducedMotion || dockUi.autoHidden || dockCovered()) return;
  flow.to += by;
  wake();
}

let seen: number | null = null;
/** The pointer is at (x, y) of the bar, in logical px. */
export function pearlPointer(x: number, y: number) {
  if (!shape || viewport().reducedMotion) return;
  const along = shape.h > shape.w ? y : x;
  if (seen !== null) flow.to += Math.abs(along - seen) * 0.0006;
  seen = along;
  if (near.v < 0.02) spot.v = x;
  spot.to = x;
  tall = y;
  near.to = 1;
  wake();
}

export function pearlPointerGone() {
  seen = null;
  if (!near.to) return;
  near.to = 0;
  wake();
}
