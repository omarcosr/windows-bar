import type { CanvasGradient, CanvasRenderingContext2D, Gradient } from "@tarve/core";
import type { SurfaceLook } from "../panels/options";

/**
 * The liquid drop's pure part (menu/drop.tsx): the surfaces' CSS paints read back, the way that moves
 * it, and its silhouette at any point of that way: a smooth union of distance fields (the bar, a
 * neck, the body), traced along its outline.
 */

type Seg = ["M", number, number] | ["L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];
export type DropPath = Seg[];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Edge = "bottom" | "top" | "left" | "right";
export type Rgba = [number, number, number, number];

// ---------- paints: the CSS fills and edges the surfaces are drawn with ----------

/** A CSS colour or linear gradient as stops (colour and place, 0-1) along `angle` (deg, CSS's: 180 runs down); a plain colour has no angle. */
export interface Paint {
  angle: number | null;
  stops: { at: number; colour: Rgba }[];
}

/** The parts of `text` split by `sep` outside parentheses. */
function topLevel(text: string, sep: string) {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(text.slice(from).trim());
  return parts.filter(Boolean);
}

/** `#rgb`, `#rrggbb`, `rgb()` or `rgba()` as channels and alpha; transparent for anything else. */
export function colourOf(text: string): Rgba {
  const s = text.trim();
  if (s.startsWith("#")) {
    const hex = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join("") : s.slice(1, 7);
    return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)).concat(1) as Rgba;
  }
  const m = /^rgba?\(([^)]*)\)$/.exec(s);
  if (!m) return [0, 0, 0, 0];
  const v = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1];
}

/** A surface's `background` or `borderColor` (menu/popup.ts) as a Paint. */
export function parsePaint(css: string): Paint {
  const s = css.trim();
  if (!s.startsWith("linear-gradient(")) return { angle: null, stops: [{ at: 0, colour: colourOf(s) }] };
  const parts = topLevel(s.slice(s.indexOf("(") + 1, s.lastIndexOf(")")), ",");
  let angle = 180;
  if (parts[0] && /^-?[\d.]+deg$/.test(parts[0])) angle = parseFloat(parts.shift()!);
  const stops = parts.map((part) => {
    const [colour, at] = topLevel(part, " ");
    return { colour: colourOf(colour ?? ""), at: at?.endsWith("%") ? parseFloat(at) / 100 : NaN };
  });
  // As CSS places stops given no place: the ends at the ends, the others evenly between the known ones.
  if (stops.length && Number.isNaN(stops[0]!.at)) stops[0]!.at = 0;
  if (stops.length && Number.isNaN(stops.at(-1)!.at)) stops.at(-1)!.at = 1;
  for (let i = 1; i < stops.length; i++) {
    if (!Number.isNaN(stops[i]!.at)) continue;
    let j = i;
    while (Number.isNaN(stops[j]!.at)) j++;
    const from = stops[i - 1]!.at;
    for (let n = i; n < j; n++) stops[n]!.at = from + ((stops[j]!.at - from) * (n - i + 1)) / (j - i + 1);
  }
  return { angle, stops };
}

export const css = (c: Rgba) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.round(c[3] * 1000) / 1000})`;

/** Where a CSS gradient at `angle` runs across `box`: its start and end points. */
function gradientLine(angle: number, box: Box) {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const half = (Math.abs(box.width * dx) + Math.abs(box.height * dy)) / 2;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return { x0: cx - dx * half, y0: cy - dy * half, x1: cx + dx * half, y1: cy + dy * half };
}

/** The colour `paint` laid over `box` has at point (x, y). */
export function paintAt(paint: Paint, box: Box, x: number, y: number): Rgba {
  const { stops } = paint;
  if (paint.angle === null || stops.length < 2) return stops[0]?.colour ?? [0, 0, 0, 0];
  const l = gradientLine(paint.angle, box);
  const len = (l.x1 - l.x0) ** 2 + (l.y1 - l.y0) ** 2;
  const t = len ? ((x - l.x0) * (l.x1 - l.x0) + (y - l.y0) * (l.y1 - l.y0)) / len : 0;
  if (t <= stops[0]!.at) return stops[0]!.colour;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!;
    const b = stops[i]!;
    if (t > b.at) continue;
    const k = b.at > a.at ? (t - a.at) / (b.at - a.at) : 1;
    return a.colour.map((v, n) => v + (b.colour[n]! - v) * k) as Rgba;
  }
  return stops.at(-1)!.colour;
}

export function fillStyle(ctx: CanvasRenderingContext2D, paint: Paint, box: Box): string | CanvasGradient {
  if (paint.angle === null || paint.stops.length < 2) return css(paint.stops[0]?.colour ?? [0, 0, 0, 0]);
  const l = gradientLine(paint.angle, box);
  const gradient = ctx.createLinearGradient(l.x0, l.y0, l.x1, l.y1);
  for (const stop of paint.stops) gradient.addColorStop(Math.max(0, Math.min(1, stop.at)), css(stop.colour));
  return gradient;
}

/** A CSS colour or linear gradient as the gradient object a style bound to a signal takes (its CSS text shows black there, docs/tarve-gaps.md). */
export function gradientOf(text: string): Gradient {
  const { angle, stops } = parsePaint(text);
  const list = stops.length > 1 ? stops : [0, 1].map((at) => ({ at, colour: stops[0]?.colour ?? ([0, 0, 0, 0] as Rgba) }));
  return { type: "linear", angle: angle ?? 180, stops: list.map((stop) => ({ color: css(stop.colour), offset: stop.at })) };
}

// ---------- motion ----------

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (v: number) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
/** `smooth` as `v` goes from `a` to `b`. */
const ease = (a: number, b: number, v: number) => smooth((v - a) / (b - a));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Of a turn's time: the share it takes to come up to speed, and where it starts to ease to rest; even between. */
const RAMP = 0.12;
const EASE_FROM = 0.55;
const TOP_SPEED = 1 / ((2 / 3) * RAMP + (EASE_FROM - RAMP) + (2 / 3) * (1 - EASE_FROM));
/**
 * The share of its way a turn has come at `s` of its time: its speed rising from none, even, then
 * falling to none. Its first and last frames move as well, which a start eased into would not.
 */
const way = (s: number) => {
  const t = clamp01(s);
  if (t < RAMP) {
    const u = t / RAMP;
    return TOP_SPEED * RAMP * (u * u - u ** 3 / 3);
  }
  if (t < EASE_FROM) return TOP_SPEED * (t - RAMP / 3);
  const u = (t - EASE_FROM) / (1 - EASE_FROM);
  return TOP_SPEED * (EASE_FROM - RAMP / 3 + (1 - EASE_FROM) * (u - u ** 3 / 3));
};
const wayRate = (s: number) => {
  const t = clamp01(s);
  if (t < RAMP) {
    const u = t / RAMP;
    return TOP_SPEED * u * (2 - u);
  }
  if (t < EASE_FROM) return TOP_SPEED;
  const u = (t - EASE_FROM) / (1 - EASE_FROM);
  return TOP_SPEED * (1 - u * u);
};
/** A rise that is under way without a jolt, quickest a third in, with a long gentle end. */
const rise = (s: number) => {
  const t = clamp01(s);
  return 1 - (1 - t) ** 3 * (1 + 3 * t);
};
/** What a speed carried into a turn adds at `s` of its time (per unit of speed and of time): all of it as it turns, none at its end. */
const carry = (s: number) => {
  const t = clamp01(s);
  return t * (1 - t) ** 2;
};
const carryRate = (s: number) => {
  const t = clamp01(s);
  return (1 - t) * (1 - 3 * t);
};
/** The share of its time at which a turn has come `share` of its way. */
function wayAt(share: number) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (way(mid) < share) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * How long a whole opening and a whole close take (ms), at the look's motion and both its speeds;
 * elastic, how far its springs overshoot (motion.ts bounce).
 */
export interface DropPace {
  springs: boolean;
  bounce: number;
  open: number;
  close: number;
}

/** How long (ms at 100 %) an opening takes until its content is whole, by the surface's size (√ of its area, logical px): a tip, a menu, a tall panel. */
const READABLE: readonly (readonly [number, number])[] = [
  [60, 280],
  [260, 400],
  [620, 500],
];

export function readableMs(size: number) {
  const [first] = READABLE;
  if (size <= first![0]) return first![1];
  for (let i = 1; i < READABLE.length; i++) {
    const [s1, ms1] = READABLE[i]!;
    const [s0, ms0] = READABLE[i - 1]!;
    if (size <= s1) return ms0 + ((ms1 - ms0) * (size - s0)) / (s1 - s0);
  }
  return READABLE.at(-1)![1];
}

/*
 * Where along the drop's way (0: closed, 1: open) each part of it plays, as keys (way, value) the
 * shape goes through. Growing out of the bar, the longest of it, the swell becomes a mound, a round
 * body on a waist narrower than it, and the surface's body on a neck, rising to its place; the neck
 * stretches as the body lifts past it and parts; the ends sink back into the body and the bar as it
 * glides to its place. The content fades in meanwhile, from the neck's stretch on. A close goes the
 * same way back.
 */
/** Where the neck parts. */
export const SNAP = 0.72;
/**
 * How much of the drop is still what the bar is made of at `at` along its way: all of it as it comes
 * out, and none, all the surface's, as it parts from the bar.
 */
export const barShare = (at: number) => 1 - ease(0.38, SNAP, at);
/** By here both ends are back in the body and the bar. */
const DRAWN_BACK = 0.96;
/** How far it has grown to the surface's width and height. */
const GROW_W: Keys = [[0, 0], [0.1, 0.14], [0.2, 0.36], [0.3, 0.6], [0.4, 0.82], [0.5, 0.95], [0.6, 0.995], [0.66, 1]];
const GROW_H: Keys = [[0, 0], [0.1, 0.08], [0.2, 0.2], [0.3, 0.4], [0.4, 0.66], [0.5, 0.88], [0.6, 0.98], [0.66, 1]];
/** How far it has headed from its tile to the surface's middle: once it stands out of the bar, at the pace it grows wider (GROW_W), so that neither of its sides heads back. */
const CENTRE: Keys = [[0.07, 0], [0.2, 0.256], [0.3, 0.535], [0.4, 0.79], [0.5, 0.942], [0.6, 0.994], [0.66, 1]];
/** The share of its height still in the bar. */
const SUNK: Keys = [[0, 1], [0.08, 0.75], [0.16, 0.45], [0.22, 0.18], [0.28, 0]];
/** How far it has risen to its place, and past it by its lift. */
const PLACE: Keys = [[0, 0], [0.34, 1]];
const LIFT: Keys = [[0.28, 0], [0.45, 0.3], [SNAP, 1]];
/** How round its corners are, from a round body (1) to the surface's (0); its far ones, the surface's by the time its content shows. */
const ROUND: Keys = [[0, 1], [0.22, 1], [0.32, 0.75], [0.42, 0.42], [0.52, 0.18], [0.62, 0.07], [SNAP, 0.03], [0.85, 0]];
const ROUND_FAR: Keys = [[0, 1], [0.22, 1], [0.34, 0.8], [0.46, 0.45], [0.56, 0.12], [0.62, 0]];
/** Where its foot joins it, from low on a round body (0) to by the neck (1), along its outline; how far round its underside at least, by a half turn, once it has a waist. */
const GATHER: Keys = [[0.24, 0], [0.5, 1]];
const UNDER: Keys = [[0.17, 0], [0.24, 0.62], [0.4, 0.75], [0.55, 0.85], [SNAP, 0.9]];
/**
 * How far round its underside it joins at most: on a round body, short of its bottom, where the flank
 * would have no height to turn in (by a half turn); then, as it gets a waist, how much of the way there
 * from its lowest point that limit keeps (along its outline: by the turn, it would run the length of
 * a nearly flat underside within a frame).
 */
const ROUND_UNDER = 0.8;
const UNDER_REACH: Keys = [[0.28, 1], [0.5, 0.3], [SNAP, 0]];
/** How far its least height over the bar (LOW_FLANK) holds, until the body has risen off the bar. */
const LOW: Keys = [[0.3, 1], [0.42, 0]];
/** The least height of that joint over the bar, by the height it shows: its sides' inflection while it is a mound. */
const INFLECTION: Keys = [[0, 0.45], [0.1, 0.5], [0.16, 0.45], [0.21, 0.22], [0.26, 0.08], [0.34, 0]];
/** How far its waist has narrowed from past its sides to the neck's as it parts; how far it has turned, by the turn of its whole flank. */
const NARROW: Keys = [[0.16, 0], [0.3, 0.4], [0.46, 0.68], [0.6, 0.88], [SNAP, 1]];
const WAIST_TURN: Keys = [[0, 0.5], [0.16, 0.45], [0.26, 0.4], [0.45, 0.45], [SNAP, 0.5]];
/** How far up its flank its waist lies: high while its skirts flare, about half way, where the two halves of a round waist turn alike, at the neck. */
const WAIST_AT: Keys = [[0.26, 0.55], [0.5, 0.48], [SNAP, 0.46]];
/** How far its skirts run along the bar, by how far its waist is from the corner its flank turns about there. */
const SKIRT: Keys = [[0, 1.4], [0.26, 1.9], [0.5, 1.7], [SNAP, 1.6]];
/** How far its underside sags towards the neck. */
const SAGGING: Keys = [[0.34, 0], [0.5, 1], [SNAP, 1], [0.9, 0]];
/** Its neck heads from its tile to where it parts; while low in the bar its body keeps to where its feet may stand. */
const NECK_WAY = [0.06, 0.6] as const;
const SPREAD = [0.28, 0.52] as const;
const TALL = [0.3, 0.6] as const;
const CONTENT = [0.62, 0.82] as const;
const WOBBLE = [0.4, 0.85] as const;
/** The time a close takes, as a share of an opening's until its content is whole, until all of it but its last swell is back in the bar. */
const CLOSE_SHARE = 0.7;
/** A turn's least time, as a share of a whole one: one cut short a few frames in still turns without a jolt. */
const LEAST_TURN = 0.3;

/** `size`: the surface's, √ of its area in logical px (readableMs). */
export function dropPace(look: Pick<SurfaceLook, "motion" | "bounce" | "speed" | "dropSpeed">, size: number): DropPace {
  const readable = readableMs(size) / (look.speed * look.dropSpeed);
  return {
    springs: look.motion === "elastic",
    bounce: look.bounce,
    open: readable / wayAt(CONTENT[1]),
    close: (CLOSE_SHARE * readable) / wayAt(0.95),
  };
}

/** What shows of the drop: where along its way it is, how far its content has faded in, and how far its springs overshoot (0: they do not). */
export interface DropShown {
  at: number;
  content: number;
  springs: number;
}

/**
 * The drop's way between closed and open. Each turn goes from where it shows, at the speed it shows,
 * to its end, where it comes to rest: an opening cut short or a close turned around never jumps nor
 * changes pace at once.
 */
export function dropMotion() {
  let at = 0;
  let speed = 0;
  let open = false;
  let springs = 0;
  let turn = { from: 0, speed: 0, to: 0, ms: 1, t: 1 };
  return {
    get open() {
      return open;
    },
    /** Where along its way it is (0: closed, 1: open). */
    get at() {
      return at;
    },
    shown: (): DropShown => ({ at, content: ease(CONTENT[0], CONTENT[1], at), springs }),
    /** Heads open (`next`) or closed at `pace`, from where it shows; on its way there already, it goes on. */
    turn(next: boolean, pace: DropPace) {
      springs = pace.springs ? pace.bounce : 0;
      if (next === open && turn.t < turn.ms) return;
      open = next;
      const to = next ? 1 : 0;
      turn = { from: at, speed, to, ms: (next ? pace.open : pace.close) * (LEAST_TURN + (1 - LEAST_TURN) * Math.abs(to - at)), t: 0 };
    },
    /** At `value` (0: closed, 1: open), resting. */
    set(value: number) {
      at = value;
      speed = 0;
      open = value >= 1;
      turn = { from: value, speed: 0, to: value, ms: 1, t: 1 };
    },
    /** Moves `ms` on; whether anything is left to move. */
    step(ms: number) {
      if (turn.t >= turn.ms) return false;
      turn.t = Math.min(turn.ms, turn.t + ms);
      const s = turn.t / turn.ms;
      at = turn.to + (turn.from - turn.to) * (1 - way(s)) + turn.speed * turn.ms * carry(s);
      speed = ((turn.to - turn.from) * wayRate(s)) / turn.ms + turn.speed * carryRate(s);
      return turn.t < turn.ms;
    },
    /** About how long until it rests open (ms), were it to head there now. */
    leftMs(pace: DropPace) {
      if (open && turn.t < turn.ms) return turn.ms - turn.t;
      return open && at >= 1 ? 0 : pace.open * (LEAST_TURN + (1 - LEAST_TURN) * (1 - at));
    },
  };
}

// ---------- geometry ----------

/**
 * The surface at rest in the drop's own frame, physical px: x along the bar, y away from it, the
 * bar's straight edge at y 0. `near` is its gap to the bar, `far` its far edge; `anchor` where along x
 * its tile is; `lift` how far past its place the body lifts as the neck stretches; `room` how far
 * past its box the window shows on its sides (its margin), which an overshoot stays inside; `beyond`
 * how far past its far edge the screen goes on, which its body stays inside (none: far enough). `bar` is
 * the bar's body along x (`from`-`to`, its corners' `radius`, its `thick`ness); `front`, where its
 * edge is a wave, how far past its straight edge the wave is at x; `skirt` how far the silhouette goes
 * on along the bar's edge past each foot, where there is room, for what draws it to fade out over.
 */
export interface DropFrame {
  left: number;
  right: number;
  near: number;
  far: number;
  anchor: number;
  radius: number;
  scale: number;
  lift: number;
  room: number;
  beyond?: number;
  bar: { from: number; to: number; radius: number; thick: number };
  front?: ((x: number) => number) | null;
  skirt?: number;
}

export interface DropShape {
  /** The silhouette, closed (into the bar where it is joined to it). */
  fill: DropPath;
  /** Its outline, which the border follows: open where it meets the bar. */
  edge: DropPath;
  /** The body's near edge: nearer the bar than it is neck (or what is left of one), painted from the bar's colour to the surface's. */
  split: number;
  /** Where along x the neck is. */
  neck: number;
  /** Where along x its feet stand on the bar; the neck's place while none do. */
  feet: [number, number];
  /** Where along x it ends on the bar, past its feet by its skirts. */
  ends: [number, number];
  /** The box the surface is fitted to while its content shows: inside the silhouette's body. */
  body: { left: number; right: number; near: number; far: number };
  bounds: { x0: number; y0: number; x1: number; y1: number };
}

/** Logical px the silhouette reaches into the bar where it is joined to it: no seam between them. */
export const INTO_BAR = 2;
/** Logical px: the neck's half width at its waist as it parts, visibly thick. */
const WAIST = 3.5;
/** Logical px: half the width of the swell it is born as, at most. */
const SWELL = 14;
/** Logical px the neck keeps from the surface's corners. */
const NECK = 12;
/** Logical px, and the share of its lift, by which an elastic body falls past its place towards the bar, by its springs. */
const OVERSHOOT = 3;
const DIP = 0.15;
/** How far an elastic body swells past its size as it wobbles, by its size. */
const WOBBLE_SIZE = 0.035;
/** Of the gap under the body, how far its underside sags towards the neck while they are joined. */
const SAG = 0.12;
/** Logical px a body low in the bar leaves for its skirts beside it. */
const SKIRTS = 14;
/** How unequal the legs of the foot's upper part to the corner it turns about may be. */
const BALANCE = 1.3;
/** Logical px: how far over the bar the foot joins the body at least, until the body has risen (LOW). */
const LOW_FLANK = 8;

/** How far along x a silhouette of `f` ever reaches: what its window shows either side of the surface. */
export const dropSpan = (f: DropFrame) => [f.left - f.room, f.right + f.room] as const;

/** Logical px the neck stretches at least as it parts, from the highest the bar's edge reaches to the body. */
const NECK_MIN = 14;
/**
 * How far the body lifts past its place, physical px: some 16 px on a panel at the look's amount 1,
 * 28 at 2, 4 at 0; less on a small surface (a tip); more where the bar's edge (a wave's crest) comes
 * within `clear` physical px of the surface.
 */
export const liftOf = (thickness: number, scale: number, amount: number, clear: number) =>
  Math.max((4 + 12 * amount) * scale * Math.max(0.45, Math.min(1, thickness / (100 * scale))), NECK_MIN * scale - clear);

const softMin = (a: number, b: number, w: number) => (a + b - Math.sqrt((a - b) ** 2 + w * w)) / 2;
const softMax = (a: number, b: number, w: number) => (a + b + Math.sqrt((a - b) ** 2 + w * w)) / 2;
/** A wobble from `a` to `b` along the way: none and still at both ends, `n` swings, about 1 at its height. */
function swing(a: number, b: number, v: number, n: number) {
  const u = (v - a) / (b - a);
  if (u <= 0 || u >= 1) return 0;
  return Math.sin(2 * Math.PI * n * u) * u * (1 - u) ** 2 * 6.75;
}

type Keys = readonly (readonly [number, number])[];
/**
 * The value at `x` through `keys` (place, value): monotone between them and without a corner at any
 * (Fritsch-Carlson); still at an end key it stays at past it, moving at the way's own ends.
 */
function keyed(keys: Keys, x: number) {
  const n = keys.length;
  if (x <= keys[0]![0]) return keys[0]![1];
  if (x >= keys[n - 1]![0]) return keys[n - 1]![1];
  let i = 0;
  while (x > keys[i + 1]![0]) i++;
  const slope = (j: number) => {
    const [xj, yj] = keys[j]!;
    if (j === 0 || j === n - 1) {
      if (xj > 0 && xj < 1) return 0;
      const [xo, yo] = keys[j === 0 ? 1 : j - 1]!;
      return (yo - yj) / (xo - xj);
    }
    const [x0, y0] = keys[j - 1]!;
    const [x1, y1] = keys[j + 1]!;
    const dl = (yj - y0) / (xj - x0);
    const dr = (y1 - yj) / (x1 - xj);
    if (dl * dr <= 0) return 0;
    const hl = xj - x0;
    const hr = x1 - xj;
    return (3 * (hl + hr)) / ((2 * hr + hl) / dl + (hr + 2 * hl) / dr);
  };
  const [x0, y0] = keys[i]!;
  const [x1, y1] = keys[i + 1]!;
  const h = x1 - x0;
  const t = (x - x0) / h;
  const m0 = slope(i) * h;
  const m1 = slope(i + 1) * h;
  const d = y1 - y0;
  return y0 + t * (m0 + t * (3 * d - 2 * m0 - m1 + t * (m0 + m1 - 2 * d)));
}

/** A point of the outline and the way it runs there (rad; clockwise round the silhouette, the bar below). */
interface Node {
  x: number;
  y: number;
  a: number;
}
/** A cubic's points: its start, its handles, its end. */
type Cubic = [number, number, number, number, number, number, number, number];

/**
 * The cubic from `p` to `q` along their tangents: its handles towards where the two meet, as far as
 * a circle's arc (an ellipse's, between unequal legs) of its turn puts them, so it bends one way only
 * and joins the next without a corner. Straight on where the tangents never meet ahead.
 */
function cubic(p: Node, q: Node): Cubic {
  const ca = Math.cos(p.a);
  const sa = Math.sin(p.a);
  const cb = Math.cos(q.a);
  const sb = Math.sin(q.a);
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const chord = Math.hypot(dx, dy);
  const cross = ca * sb - sa * cb;
  let s = chord / 3;
  let t = s;
  if (Math.abs(cross) > 1e-9) {
    const s0 = (dx * sb - dy * cb) / cross;
    const t0 = (ca * dy - sa * dx) / cross;
    if (s0 > 0 && t0 > 0 && s0 + t0 < 4 * chord) {
      const turn = Math.abs(Math.atan2(cross, ca * cb + sa * sb));
      const share = turn > 1e-6 ? ((4 / 3) * Math.tan(turn / 4)) / Math.tan(turn / 2) : 2 / 3;
      s = share * s0;
      t = share * t0;
    }
  }
  return [p.x, p.y, p.x + s * ca, p.y + s * sa, q.x - t * cb, q.y - t * sb, q.x, q.y];
}

/** The point at `t` along `c`, and the way it runs there. */
function pointOf(c: Cubic, t: number): Node {
  const u = 1 - t;
  const x = u * u * u * c[0] + 3 * u * u * t * c[2] + 3 * u * t * t * c[4] + t * t * t * c[6];
  const y = u * u * u * c[1] + 3 * u * u * t * c[3] + 3 * u * t * t * c[5] + t * t * t * c[7];
  let dx = u * u * (c[2] - c[0]) + 2 * u * t * (c[4] - c[2]) + t * t * (c[6] - c[4]);
  let dy = u * u * (c[3] - c[1]) + 2 * u * t * (c[5] - c[3]) + t * t * (c[7] - c[5]);
  if (dx * dx + dy * dy < 1e-18) {
    dx = c[6] - c[0];
    dy = c[7] - c[1];
  }
  return { x, y, a: Math.atan2(dy, dx) };
}

/** `c` cut at `t`: the part before and the part after. */
function splitAt(c: Cubic, t: number): [Cubic, Cubic] {
  const mix = (a: number, b: number) => a + (b - a) * t;
  const [x0, y0, x1, y1, x2, y2, x3, y3] = c;
  const ax = mix(x0, x1);
  const ay = mix(y0, y1);
  const bx = mix(x1, x2);
  const by = mix(y1, y2);
  const cx = mix(x2, x3);
  const cy = mix(y2, y3);
  const dx = mix(ax, bx);
  const dy = mix(ay, by);
  const ex = mix(bx, cx);
  const ey = mix(by, cy);
  const fx = mix(dx, ex);
  const fy = mix(dy, ey);
  return [
    [x0, y0, ax, ay, dx, dy, fx, fy],
    [fx, fy, ex, ey, cx, cy, x3, y3],
  ];
}

/** An angle along the left half of the outline (0 along its far side, π along its underside), which atan2 may give a turn off. */
const upward = (a: number) => (a < -Math.PI / 2 ? a + 2 * Math.PI : a);

/** The first `t` (0-1) where `test`, rising along it, reaches 0: bisected. */
function tWhere(test: (t: number) => number) {
  if (test(0) >= 0) return 0;
  if (test(1) <= 0) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (test(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The body: its box (`near` where its near corners end), its corners' radii along and across the bar
 * (`rF` the far ones, `rN` the near ones), and its underside's lowest point, `sag` below its near
 * edge at `bot` along the bar (the neck's place).
 */
interface Body {
  left: number;
  right: number;
  near: number;
  far: number;
  bot: number;
  sag: number;
  rF: [number, number];
  rN: [number, number];
}

/** Half the body's underside (as `halfOf`), from under its lowest point to its near corner: how far it sags, and how tilted it leaves the corner. */
function sagOf(b: Body, m: 1 | -1) {
  const wall = m === 1 ? b.left : -b.right;
  const bot = m * b.bot;
  const rNx = Math.min(b.rN[0], Math.max(0, bot - wall));
  const run = bot - wall - rNx;
  // No more tilted at the corner than lets the corner still turn round.
  const sag = run > 1e-9 ? Math.min(b.sag, 0.2 * run, (0.32 * run * b.rN[1]) / Math.max(rNx, 1e-9)) : 0;
  return { wall, bot, rNx, sag, tilt: run > 1e-9 ? Math.atan((2 * sag) / run) : 0 };
}

/**
 * Half the body's outline in a frame where that half lies left (`m` 1: its left half; -1: its right
 * one, x mirrored): from its lowest point along its underside, round its near corner, up its side and
 * round its far corner to the middle of its far side. Its underside sags as a shallow arc.
 */
function halfOf(b: Body, m: 1 | -1): Node[] {
  const { wall, bot, rNx, sag, tilt } = sagOf(b, m);
  const top = (m * (b.left + b.right)) / 2;
  const rFx = Math.min(b.rF[0], top - wall);
  return [
    { x: bot, y: b.near - sag, a: Math.PI },
    { x: wall + rNx, y: b.near, a: Math.PI - tilt },
    { x: wall, y: b.near + b.rN[1], a: Math.PI / 2 },
    { x: wall, y: b.far - b.rF[1], a: Math.PI / 2 },
    { x: wall + rFx, y: b.far, a: 0 },
    { x: top, y: b.far, a: 0 },
  ];
}

/** What stays of a frame along the whole way: the surface's size and corners, where it is born and parts, and where its feet may stand. */
function layoutOf(f: DropFrame) {
  const k = f.scale;
  const e = f.front ?? (() => 0);
  const W2 = (f.right - f.left) / 2;
  const H = f.far - f.near;
  const r0 = Math.min(f.radius, W2, H / 2);
  // Its feet stand on the bar's straight run, inside the window.
  const lo = Math.max(f.bar.from + f.bar.radius, f.left - f.room) + 2 * k;
  const hi = Math.min(f.bar.to - f.bar.radius, f.right + f.room) - 2 * k;
  const inside = (x: number, a: number, b: number) => (a > b ? (a + b) / 2 : Math.max(a, Math.min(b, x)));
  const swell = Math.min(SWELL * k, W2, H / 2);
  // Born at its tile under the surface's straight near edge, with room for its skirts. It parts where
  // its flanks, which join the body `join` either side of it, keep off the surface's corners, and its
  // feet, some twice the neck's height past that, stand on the bar's straight run.
  const born = inside(inside(f.anchor, f.left + r0 + NECK * k, f.right - r0 - NECK * k), lo + 3 * swell, hi - 3 * swell);
  const neck = f.near - e(f.anchor) + f.lift;
  const join = WAIST * k + 0.5 * neck;
  const c = inside(inside(f.anchor, f.left + r0 + NECK * k + join, f.right - r0 - NECK * k - join), lo + join + 2 * neck, hi - join - 2 * neck);
  return { k, e, W2, H, r0, lo, hi, swell, born, c, join, middle: (f.left + f.right) / 2 };
}
type Layout = ReturnType<typeof layoutOf>;

/** The body at `p` along the way, and the box the surface is fitted to: inside it, in from its corners where they are rounder than the surface's. */
function bodyAt(f: DropFrame, l: Layout, p: number, springs: number) {
  const { k, e, W2, H, r0, swell } = l;
  const wob = springs * swing(WOBBLE[0], WOBBLE[1], p, 1.5);
  let hw = lerp(swell, W2, keyed(GROW_W, p)) * (1 + WOBBLE_SIZE * wob);
  let hh = lerp(1.6 * swell, H, keyed(GROW_H, p)) * (1 - 0.6 * WOBBLE_SIZE * wob);
  // An overshoot stays inside the window's room.
  if (hw > W2) hw = W2 + f.room * Math.tanh((hw - W2) / f.room);
  if (hh > H) hh = H + f.room * Math.tanh((hh - H) / f.room);
  const nc = lerp(l.born, l.c, ease(NECK_WAY[0], NECK_WAY[1], p));
  // While low in the bar it keeps SKIRTS off the ends of where its feet may stand, for them to turn in:
  // more would push it off its tile and let it swing back. Risen, it may overhang. They take only what
  // the body leaves of that run: taking of the body's, it would shrink as they grow. Each limit is
  // eased in: met at once, the body would change speed at once.
  const spread = ease(SPREAD[0], SPREAD[1], p);
  const wanted = Math.max(0, softMin(SKIRTS * k, 1.6 * Math.max(0, (1 - keyed(SUNK, p)) * hh), 2 * k));
  const skirts = (1 - spread) * Math.max(0, softMin(wanted, softMax((l.hi - l.lo) / 2 - hw, 0, 2 * k), 2 * k));
  const cx = lerp(l.born, l.middle, keyed(CENTRE, p));
  const lo = l.lo + skirts;
  const hi = l.hi - skirts;
  const mid = (lo + hi) / 2;
  const free = softMax((hi - lo) / 2 - hw, 0, 2 * k);
  const kept = mid + softMin(softMax(cx - mid, -free, Math.min(2 * k, free)), free, Math.min(2 * k, free));
  const left = lerp(softMax(kept - hw, lo, 2 * k), cx - hw, spread);
  const right = Math.max(left + 0.1 * k, lerp(softMin(kept + hw, hi, 2 * k), cx + hw, spread));
  const half = (right - left) / 2;
  // Wide before it is tall: a tall panel's body is round until it is nearly as wide as the panel.
  // Wide enough, it lets go of that limit altogether.
  const loose = ease(TALL[1], TALL[1] + 0.1, p);
  hh = softMin(hh, 2 * half * lerp(0.8, Math.max(0.8, H / (2 * W2)), ease(TALL[0], TALL[1], p)) + loose * H, 0.05 * hh * (1 - loose));
  // Up to its place, past it by its lift until the neck parts, and back as smoothly; an elastic one
  // falls on past its place towards the bar, by a few px and a share of its fall, three quarters of the
  // way back, and settles. Over a wave's crest it rises off the crest as it gets there, by LOW_FLANK at
  // least, for its neck to have room.
  let up: number;
  if (p <= SNAP) up = Math.max(f.lift * keyed(LIFT, p), Math.max(0, e(nc) + LOW_FLANK * k - f.near) * keyed(PLACE, p));
  else {
    const u = (p - SNAP) / (1 - SNAP);
    up = f.lift * (1 - u) ** 2 * (1 + 2 * u) - springs * (OVERSHOOT * k + DIP * f.lift) * (u / 0.75) ** 6 * ((1 - u) / 0.25) ** 2;
  }
  const near = lerp(e(nc), f.near, keyed(PLACE, p)) + up - keyed(SUNK, p) * hh;
  let far = near + hh;
  if (f.beyond !== undefined && far > f.far) {
    // A panel as tall as the screen leaves room for stretches on its neck without leaving the screen.
    far = f.far + (f.beyond > 0 ? f.beyond * Math.tanh((far - f.far) / f.beyond) : 0);
    hh = far - near;
  }
  const round = keyed(ROUND, p);
  // Round, its corners take all of its width but stay near circles: a wide, low body is no lens with
  // sharp ends, and none at all once its content shows. Its smaller side eased in: its corners would
  // change pace as a tall one grows wider.
  const smaller = softMin(hh / 2, half, 2 * k);
  const ry = Math.min(hh / 2, lerp(r0, smaller, round));
  const rx = Math.min(half, lerp(r0, softMin(half, lerp(1.5, 1, ease(TALL[0], CONTENT[0], p)) * smaller, 2 * k), round));
  const body: Body = {
    left,
    right,
    near,
    far,
    // Its lowest point is under its middle while it is round, then the neck's place as its near corners leave room.
    bot: lerp((left + right) / 2, softMax(left + rx, softMin(right - rx, nc, 2 * k), 2 * k), 1 - round),
    sag: SAG * Math.max(0, near - e(nc)) * keyed(SAGGING, p),
    rF: [rx, ry],
    rN: [rx, ry],
  };
  // The surface is fitted to its sides and far edge, and in from its near edge as far as its near
  // corners are rounder than the surface's, scaled (a box of corners r in from a circle's of R by R - r
  // lies inside it), and as a sagging underside leaves them tilted, flatter by about half the tilt over
  // their width; until its content shows, to the body. Its far corners are the surface's, scaled, by
  // the time its content shows.
  const tilted = Math.max(...([1, -1] as const).map((m) => {
    const s = sagOf(body, m);
    return 0.5 * s.rNx * Math.tan(s.tilt);
  }));
  const inset = (Math.max(0, Math.max(rx, ry) - r0 * Math.min(half / W2, hh / H)) + tilted) * ease(CONTENT[0] - 0.1, CONTENT[0], p);
  const roundFar = keyed(ROUND_FAR, p);
  body.rF = [lerp((r0 * half) / W2, rx, roundFar), lerp((r0 * (hh - inset)) / H, ry, roundFar)];
  return { body, box: { left, right, near: near + inset, far } };
}

/**
 * Where the foot joins half the body (`halfOf`): `s` along its outline from the neck, but no steeper
 * than `steep` (rad), at least `reach` of the way to where it runs at ROUND_UNDER, not short of `from`
 * along x, and at least `least` over the bar, each limit eased in over `w` of its length (else the
 * joint changes speed at once as it meets one); the joint, and that half's outline on from it.
 */
function junction(nodes: Node[], s: number, steep: number, reach: number, from: number, least: number, e: (x: number) => number, w: number) {
  const cubs = nodes.slice(0, -1).map((n, i) => cubic(n, nodes[i + 1]!));
  const lengths = cubs.map((c) => {
    let sum = 0;
    let at = pointOf(c, 0);
    for (let j = 1; j <= 6; j++) {
      const next = pointOf(c, j / 6);
      sum += Math.hypot(next.x - at.x, next.y - at.y);
      at = next;
    }
    return sum;
  });
  const total = lengths.reduce((a, b) => a + b, 0);
  const locate = (at: number) => {
    let rest = Math.max(0, Math.min(total, at));
    for (let i = 0; i < cubs.length; i++) {
      const w = lengths[i]!;
      if (rest <= w || i === cubs.length - 1) return { i, t: w > 0 ? Math.min(1, rest / w) : 0 };
      rest -= w;
    }
    return { i: 0, t: 0 };
  };
  const over = (at: number) => {
    const { i, t } = locate(at);
    const n = pointOf(cubs[i]!, t);
    return n.y - e(n.x) - least;
  };
  /** Where `below` turns false between `lo` (true) and `hi` (false). */
  const edge = (below: (at: number) => boolean, lo: number, hi: number) => {
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (below(mid)) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const angle = (at: number) => {
    const { i, t } = locate(at);
    return upward(pointOf(cubs[i]!, t).a);
  };
  const inside = (at: number) => {
    const { i, t } = locate(at);
    return pointOf(cubs[i]!, t).x >= from;
  };
  // The outline turns steeper and rises all the way; it runs away from its middle as far as its wall.
  const wall = lengths[0]! + lengths[1]!;
  const flat = Math.PI * ROUND_UNDER;
  // That share taken along x: along the outline, the joint would change speed as it passed from the
  // underside onto the corner, which move unlike each other.
  const round = angle(0) > flat ? edge((v) => angle(v) > flat, 0, total) : 0;
  const xAt = (at: number) => {
    const { i, t } = locate(at);
    return pointOf(cubs[i]!, t).x;
  };
  const flatX = lerp(xAt(0), xAt(round), reach);
  const flatTo = reach >= 1 ? round : edge((v) => xAt(v) > flatX, 0, round);
  const steepTo = angle(total) < steep ? edge((v) => angle(v) >= steep, 0, total) : total;
  const insideTo = inside(wall) ? total : edge(inside, 0, wall);
  const overTo = over(0) < 0 ? edge((v) => over(v) < 0, 0, total) : 0;
  const soft = Math.min(w, 0.1 * total);
  const at = softMax(overTo, softMin(insideTo, softMin(steepTo, softMax(s, flatTo, soft), soft), soft), soft);
  const { i, t } = locate(at);
  const J = pointOf(cubs[i]!, t);
  J.a = upward(J.a);
  // Which way it runs about the joint: along its chord over `soft` either side. As the joint passes a
  // node, where the outline's turn changes at once, that still turns smoothly; on an arc it is the
  // tangent.
  const back = locate(at - soft);
  const on = locate(at + soft);
  const A = pointOf(cubs[back.i]!, back.t);
  const B = pointOf(cubs[on.i]!, on.t);
  const lean = soft > 1e-6 ? upward(Math.atan2(B.y - A.y, B.x - A.x)) : J.a;
  return { J, lean, rest: [splitAt(cubs[i]!, t)[1], ...cubs.slice(i + 1)] };
}

/**
 * The foot from the bar to the joint `J`, in its half's frame: a concave flank of two cubics, from the
 * bar's tangent at its foot through its waist, turned `turn` of the way and `at` of the way up to the
 * corner its upper part turns about, to the joint's, so that the side sweeps into the body through
 * one inflection. Its waist heads for `waist` along x, that corner kept short of `inner` (the neck's
 * middle); its skirt runs `skirt` times as far along the bar as the waist is from the corner the flank
 * turns about there, not past `lo`. Laid out by the way the body runs about the joint (`lean`), it
 * meets the joint along the body's tangent there.
 */
function footOf(J: Node, lean: number, e: (x: number) => number, k: number, turn: number, at: number, waist: number, skirt: number, lo: number, inner: number) {
  const sinP = Math.max(0.02, Math.sin(lean));
  const cosP = Math.cos(lean);
  const height = Math.max(0, J.y - e(J.x));
  // Turned from the bar's slope where its foot will about be (a wave's crest), so it bends one way only.
  const slope = (x: number) => Math.atan((e(x + 0.5 * k) - e(x - 0.5 * k)) / k);
  const bar = slope(J.x - 2 * height);
  const most0 = Math.max(0, lean - bar);
  const free = bar + turn * most0;
  // Where the ends of the run leave it less room than that takes, it rises as steeply as fits: by the
  // room and the height its lower part has (from the corner its upper part turns about, as far as evenly
  // laid), of which its waist takes `c1` and `at` by the way it runs.
  const leg0 = ((1 - at) * height) / (Math.sin(free) + (1 - at) * sinP);
  const c1 = 1 + at * (skirt - 1);
  const G = Math.max(0.05 * k, J.x - leg0 * cosP - lo) / Math.max(1e-6, height - leg0 * sinP);
  const fits = Math.atan2(c1, G) + Math.asin(Math.min(1, at / Math.hypot(G, c1)));
  const phi = softMin(softMax(free, fits, 0.1), bar + 0.9 * most0, Math.min(0.1, 0.1 * most0));
  const sF = Math.sin(phi);
  const cF = Math.cos(phi);
  const cot = cF / sF;
  // Back along the body's tangent to the corner its upper part turns about: as far as puts the waist
  // where it heads (the waist moves linearly with it), but that corner over the bar, short of `inner`,
  // and from the joint between 1/BALANCE and BALANCE times as far as from the waist: else that part
  // runs straight at one end and folds at the other; each limit eased in over a px, else the foot
  // changes speed at once as it meets one.
  const coef = -cosP + (1 - at) * sinP * cot;
  // Where its waist hardly moves with that corner, the corner stays short: it does not leap to the far limit.
  const want = ((waist - J.x + (1 - at) * (J.y - e(waist)) * cot) * coef) / (coef * coef + 0.01);
  const legs = (ratio: number) => (ratio * (1 - at) * height) / (sF + ratio * (1 - at) * sinP);
  let most = Math.min((0.6 * height) / sinP, legs(BALANCE));
  if (cosP < 0) most = Math.min(most, Math.max(0, (inner - J.x) / -cosP));
  const soft = Math.min(k, 0.25 * legs(1));
  const b = softMin(most, softMax(legs(1 / BALANCE), want, soft), soft);
  const x2 = J.x - b * cosP;
  const y2 = J.y - b * Math.sin(lean);
  let leg = Math.max(0, y2 - e(x2)) / sF;
  for (let i = 0; i < 2; i++) leg = Math.max(0, y2 - e(x2 - leg * cF)) / sF;
  const x1 = x2 - leg * cF;
  const y1 = y2 - leg * sF;
  const W: Node = { x: x1 + at * (x2 - x1), y: y1 + at * (y2 - y1), a: phi };
  // The flatter the waist, the farther its skirt runs: a steep one's would bend sharply at the waist.
  const toWaist = at * leg;
  const run = (1 + (skirt - 1) * cF) * toWaist;
  // Eased against `lo`: stopped there at once, the foot would jolt.
  const fx = x1 - Math.max(0, softMin(run, Math.max(0, x1 - lo), Math.min(4 * k, run)));
  const F: Node = { x: fx, y: e(fx), a: slope(fx) };
  return { F, W, lower: cubic(F, W), upper: cubic(W, J) };
}

/** The drop joined to the bar at `p` (past SNAP, as it would be): its body, the surface's box, and each half's joint and foot. */
function joinedAt(f: DropFrame, l: Layout, p: number, springs: number) {
  const { body, box } = bodyAt(f, l, p, springs);
  const half = (body.right - body.left) / 2;
  // Until the body has risen, its flanks are no lower than LOW_FLANK: lower, they would fold.
  const shows = Math.max(0, body.far - l.e(body.bot));
  const least = Math.max(keyed(INFLECTION, p) * shows, Math.min(0.45 * shows, LOW_FLANK * l.k) * keyed(LOW, p));
  // From low on a round body to by the neck, as far either side of it.
  const along = lerp(0.8 * half, l.join, keyed(GATHER, p));
  const steep = Math.PI * keyed(UNDER, p);
  const reach = keyed(UNDER_REACH, p);
  const narrow = keyed(NARROW, p);
  const turn = keyed(WAIST_TURN, p);
  const at = keyed(WAIST_AT, p);
  const skirt = keyed(SKIRT, p);
  const sides = ([1, -1] as const).map((m) => {
    const e = (x: number) => l.e(m * x);
    const nodes = halfOf(body, m);
    const lo = m === 1 ? l.lo : -l.hi;
    // Its flank stays where its feet may stand, its skirt shortened to fit.
    const { J, lean, rest } = junction(nodes, along, steep, reach, lo + 0.5 * Math.max(0, body.near - l.e(body.bot)), least, e, 3 * l.k);
    const wall = m === 1 ? body.left : -body.right;
    const waist = lerp(wall - 0.1 * half, m * body.bot - WAIST * l.k, narrow);
    const foot = footOf(J, lean, e, l.k, turn, at, waist, skirt, lo, m * body.bot - 0.5 * WAIST * l.k);
    return { ...foot, J, rest, bot: nodes[0]! };
  });
  return { body, box, sides };
}

/** A right half's cubics (in its mirrored frame, from the neck up) as they run on round the outline. */
const mirrored = (cubs: Cubic[]) => cubs.map((c): Cubic => [-c[6], c[7], -c[4], c[5], -c[2], c[3], -c[0], c[1]]).reverse();

function trace(path: DropPath, cubs: Cubic[]) {
  path.push(["M", cubs[0]![0], cubs[0]![1]]);
  for (const c of cubs) if (Math.abs(c[6] - c[0]) + Math.abs(c[7] - c[1]) + Math.abs(c[2] - c[0]) + Math.abs(c[3] - c[1]) > 1e-9) path.push(["C", c[2], c[3], c[4], c[5], c[6], c[7]]);
}

/** The body's box at `shown`: what the surface is fitted to while its content shows. */
export function dropBody(f: DropFrame, shown: DropShown) {
  return bodyAt(f, layoutOf(f), clamp01(shown.at), shown.springs).box;
}

/** Whether anything of the drop shows past its body at `shown`: its foot, its neck, or an end drawing back. */
export const pastBody = (shown: DropShown) => shown.at > 0 && shown.at < DRAWN_BACK;

/**
 * The silhouette at `shown`: one chain of cubics from the bar round the body and back, joined without
 * a corner at every node. Joined, its feet stand on the bar and its flanks sweep into the body; parted
 * (past SNAP), the outline at the parting cut across its waist, each end closed by a round cap: the
 * body's end retracts into it, up its flank, as it glides to its place, and the bar's sinks into it.
 */
export function dropShape(f: DropFrame, shown: DropShown): DropShape {
  const fill: DropPath = [];
  const edge: DropPath = [];
  const l = layoutOf(f);
  const { k, e } = l;
  const p = clamp01(shown.at);
  const now = joinedAt(f, l, p, shown.springs);
  const none: DropShape = { fill, edge, split: now.body.near, neck: l.c, feet: [l.c, l.c], ends: [l.c, l.c], body: now.box, bounds: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  if (p <= 0 || now.body.far - e(now.body.bot) <= 0.05 * k) return none;
  let feet: [number, number] = [l.c, l.c];
  let ends = feet;
  const onEdge = (x: number): Node => ({ x, y: e(x), a: Math.atan((e(x + 0.5 * k) - e(x - 0.5 * k)) / k) });
  /** The open chain `cubs`, on the bar at both ends, closed into the bar along its straight edge: over a wave it takes in all of it there, which shows no shape of its own inside the drop. */
  const onBar = (cubs: Cubic[]) => {
    const from = edge.length;
    feet = [cubs[0]![0], cubs.at(-1)![6]];
    const skirt = f.skirt ?? 0;
    const x0 = Math.min(feet[0], Math.max(feet[0] - skirt, l.lo - 2 * k));
    const x1 = Math.max(feet[1], Math.min(feet[1] + skirt, l.hi + 2 * k));
    ends = [x0, x1];
    trace(edge, skirt ? [cubic(onEdge(x0), onEdge(feet[0])), ...cubs, cubic(onEdge(feet[1]), onEdge(x1))] : cubs);
    fill.push(...edge.slice(from));
    fill.push(["L", x1, -INTO_BAR * k], ["L", x0, -INTO_BAR * k], ["Z"]);
  };
  if (p <= SNAP) {
    const [L, R] = now.sides;
    onBar([L!.lower, L!.upper, ...L!.rest, ...mirrored([R!.lower, R!.upper, ...R!.rest])]);
  } else {
    const was = joinedAt(f, l, SNAP, shown.springs);
    // The two ends touch where it parted, half way up its waist; each then springs home, quickest as
    // it parts, as a stretched neck does, and balls up as it goes: its flank widens by half the gap
    // opened, so its round end rounds out with it.
    const pinch = (was.sides[0]!.W.y + was.sides[1]!.W.y) / 2;
    // Where along x the waist's middle was.
    const middle = (was.sides[0]!.W.x - was.sides[1]!.W.x) / 2;
    const home = 1 - (1 - clamp01((p - SNAP) / (DRAWN_BACK - SNAP))) ** 2;
    const low = now.sides[0]!.bot.y - (was.sides[0]!.bot.y - pinch) * (1 - home);
    const high = pinch - (pinch - e(middle)) * home;
    const balled = Math.min(Math.max(0, low - high) / 2, 2 * k);
    // The body's: its flank as it was, carried with the body, cut where a round cap from its lowest
    // point (at the pinch, then rising into the body) meets it.
    const body = now.sides.map((s, i) => {
      const then = was.sides[i]!;
      const W: Node = { x: then.W.x + s.bot.x - then.bot.x - balled, y: then.W.y + s.bot.y - then.bot.y, a: then.W.a };
      const flank = cubic(W, s.J);
      const B: Node = { x: lerp((i === 0 ? 1 : -1) * middle + s.bot.x - then.bot.x, s.bot.x, home), y: low, a: Math.PI };
      const t = tWhere((t) => {
        const C = pointOf(flank, t);
        return C.y - B.y - Math.abs(C.x - B.x) * Math.tan((Math.PI - upward(C.a)) / 2);
      });
      const C = pointOf(flank, t);
      C.a = upward(C.a);
      return [cubic(B, C), splitAt(flank, t)[1], ...s.rest];
    });
    const from = edge.length;
    trace(edge, [...body[0]!, ...mirrored(body[1]!)]);
    edge.push(["Z"]);
    fill.push(...edge.slice(from));
    // The bar's: its flank as it parted, cut where a round cap from its top (at the pinch, then
    // sinking to the bar) meets it.
    if (pastBody(shown)) {
      const bar = was.sides.map((s, i) => {
        const A: Node = { x: (i === 0 ? 1 : -1) * middle, y: high, a: 0 };
        // Its foot spreads with its flank: else the flank's turn into the bar tightens as it widens.
        const eh = (x: number) => e((i === 0 ? 1 : -1) * x);
        const fx = s.F.x - balled;
        const F: Node = { x: fx, y: eh(fx), a: Math.atan((eh(fx + 0.5 * k) - eh(fx - 0.5 * k)) / k) };
        const lower = cubic(F, { ...s.W, x: s.W.x - balled });
        const t = tWhere((t) => {
          const D = pointOf(lower, t);
          return D.y - A.y + Math.abs(A.x - D.x) * Math.tan(D.a / 2);
        });
        return [splitAt(lower, t)[0], cubic(pointOf(lower, t), A)];
      });
      onBar([...bar[0]!, ...mirrored(bar[1]!)]);
    }
  }
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const seg of fill)
    for (let i = 1; i + 1 < seg.length; i += 2) {
      const x = seg[i] as number;
      const y = seg[i + 1] as number;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  return { fill, edge, split: now.body.near, neck: l.c, feet, ends, body: now.box, bounds: { x0, y0, x1, y1 } };
}

/** Whether openings drop now: the look's "drop", where things move at all. */
export const dropsNow = (look: SurfaceLook, reducedMotion: boolean) => look.opening === "drop" && look.motion !== "none" && !reducedMotion;
