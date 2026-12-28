import { expect, test } from "bun:test";
import { SNAP, dropMotion, dropPace, dropShape, liftOf, pastBody, type DropFrame, type DropPath } from "../src/menu/drop-shape";
import { ownProcess } from "./own-process";

/**
 * The drop's outline measured at every frame (menu/drop-shape.ts), as the popups draw it: liquid at
 * each one (no part of it turns sharper over any WINDOW of its length than a circle of R_CONVEX where
 * it bulges, R_CONCAVE where it curves in: a corner where segments join counts in its window), its
 * sides sweeping from each foot to its far side through one inflection at most, its area, place and
 * speed without jumps (at 240 frames a second, slowed down), where it meets the bar within the bar's
 * straight run, the surface's rounded box inside it while its content shows, and the body falling
 * back to its place after the parting no quicker than it rose. For a tip, a menu and a tall panel, at
 * a floating bar's end and out of a wave's crest, smooth and elastic, the stretch and the speed at
 * both ends of their ranges: opening, closing, and turned around at many moments, at 240 and 60
 * frames a second.
 */

/** Logical px: what the eye reads as round where the outline bulges (its ends, its shoulders) and where it curves in (its fillets, its waist). */
const R_CONVEX = 5;
const R_CONCAVE = 2;
/**
 * Logical px: how round the two ends are at least as they part. Each closes a waist some 7 px wide
 * and they touch, so neither can be rounder than half of it; facing each other across a gap they may
 * be only as round as that half and the gap allow, up to R_CONVEX.
 */
const R_PARTING = 3.5;
/** Logical px of outline a turn is measured over: a point is a sharp turn within it. */
const WINDOW = 1;
/** Logical px: a part of the outline rounder than this is straight to the eye; its bends either way count as no inflection. */
const STRAIGHT = 500;

type Pt = [number, number];
type Case = { name: string; frame: DropFrame; size: number };

/**
 * A surface above a bar's straight run (`from`-`to` along it) at scale `s`, logical px; `crest`, a wave's
 * crest under its tile as high as the gap to the surface lets it (wave-window.tsx waveFront), or none.
 */
function surface(name: string, s: number, width: number, height: number, tile: number, amount: number, run = { from: -2000, to: 4000 }, crest = false): Case {
  const left = 400 * s;
  const radius = Math.min(14, width / 2, height / 2) * s;
  const near = 8 * s;
  const anchor = Math.max(left + radius, Math.min(left + width * s - radius, left + tile * s));
  const frame: DropFrame = {
    left,
    right: left + width * s,
    near,
    far: near + height * s,
    anchor,
    radius,
    scale: s,
    lift: liftOf(height * s, s, amount, crest ? 0 : near),
    room: 7 * s,
    bar: { from: run.from * s, to: run.to * s, radius: 24 * s, thick: 48 * s },
    front: crest ? (x) => near * Math.exp(-(((x - anchor) / (40 * s)) ** 2)) : null,
  };
  return { name, frame, size: Math.sqrt(width * height) };
}

const SIZES = [
  (amount: number) => surface("tip", 1, 150, 32, 40, amount),
  (amount: number) => surface("menu", 1.25, 280, 240, 70, amount),
  // As tall as the screen leaves room for: 8 px from its edge.
  (amount: number) => {
    const c = surface("tall panel", 1.5, 380, 1000, 300, amount);
    return { ...c, frame: { ...c.frame, beyond: 8 * 1.5 } };
  },
  // Its tile by the surface's end, as a tray panel held inside the screen has it.
  (amount: number) => surface("tray panel", 1, 380, 700, 365, amount),
  // A floating bar's last tile, 4 px inside where its rounded end starts: the panel overhangs the end.
  (amount: number) => surface("tall panel at a floating bar's end", 1, 380, 1000, 320, amount, { from: -600, to: 400 + 320 + 28 }),
  // Its first tile, the panel's middle over it: about half the panel lies past the end. And a bar shorter than the panel.
  (amount: number) => surface("tall panel half past a floating bar's end", 1, 380, 1000, 190, amount, { from: 400 + 190 - 28, to: 2000 }),
  (amount: number) => surface("tall panel wider than its bar", 1, 380, 1000, 190, amount, { from: 400 + 70, to: 400 + 310 }),
  (amount: number) => surface("menu out of a wave's crest", 1.25, 280, 240, 70, amount, undefined, true),
];

/** A cubic's point and first derivative at `t`. */
function cubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number) {
  const u = 1 - t;
  const at = (i: 0 | 1) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i];
  const d1 = (i: 0 | 1) => 3 * u * u * (p1[i] - p0[i]) + 6 * u * t * (p2[i] - p1[i]) + 3 * t * t * (p3[i] - p2[i]);
  return { p: [at(0), at(1)] as Pt, d: [d1(0), d1(1)] as Pt };
}

const turnOf = (a: Pt, b: Pt) => Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);

type Step = { length: number; turn: number; at: Pt };
/**
 * A path's subpaths, flattened: their points, and their way as steps along them, each as long as it
 * is and turning as it does (signed: negative where it bulges, the way the outline runs), a join
 * between segments a step of no length.
 */
function pieces(path: DropPath) {
  const subpaths: { points: Pt[]; steps: Step[]; first: Pt | null; last: Pt | null; closed: boolean }[] = [];
  let at: Pt = [0, 0];
  let start: Pt = [0, 0];
  let sub: (typeof subpaths)[number] | null = null;
  const dirOf = (v: Pt) => {
    const l = Math.hypot(v[0], v[1]);
    return l > 1e-9 ? ([v[0] / l, v[1] / l] as Pt) : null;
  };
  const head = (dir: Pt | null, p: Pt) => {
    if (!dir) return;
    if (sub!.last) sub!.steps.push({ length: 0, turn: turnOf(sub!.last, dir), at: p });
    sub!.first ??= dir;
  };
  for (const seg of path) {
    if (seg[0] === "M") {
      at = start = [seg[1], seg[2]];
      sub = { points: [at], steps: [], first: null, last: null, closed: false };
      subpaths.push(sub);
    } else if (seg[0] === "L" || seg[0] === "Z") {
      const to: Pt = seg[0] === "L" ? [seg[1], seg[2]] : start;
      const d = dirOf([to[0] - at[0], to[1] - at[1]]);
      head(d, at);
      if (d) {
        sub!.steps.push({ length: Math.hypot(to[0] - at[0], to[1] - at[1]), turn: 0, at });
        sub!.last = d;
      }
      sub!.points.push(to);
      if (seg[0] === "Z") {
        sub!.closed = true;
        if (sub!.first && sub!.last) sub!.steps.push({ length: 0, turn: turnOf(sub!.last, sub!.first), at: to });
      }
      at = to;
    } else {
      const p0 = at;
      const p1: Pt = [seg[1], seg[2]];
      const p2: Pt = [seg[3], seg[4]];
      const p3: Pt = [seg[5], seg[6]];
      const N = 24;
      let prev: { p: Pt; dir: Pt } | null = null;
      for (let i = 0; i <= N; i++) {
        const { p, d } = cubic(p0, p1, p2, p3, i / N);
        if (i) sub!.points.push(p);
        const dir = dirOf(d);
        if (!dir) continue;
        if (!prev) head(dir, p);
        else sub!.steps.push({ length: Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1]), turn: turnOf(prev.dir, dir), at: p });
        prev = { p, dir };
        sub!.last = dir;
      }
      at = p3;
    }
  }
  return subpaths;
}

/** Over each `window` of a piece's length (its turn spread evenly along each step): how far it turns, signed, and where. */
function windows(steps: Step[], window: number) {
  const ends = [0];
  const turned = [0];
  for (const s of steps) {
    ends.push(ends.at(-1)! + s.length);
    turned.push(turned.at(-1)! + s.turn);
  }
  /** How far it has turned `x` along: a step of no length turns at once, after it. */
  const turnAt = (x: number) => {
    // The last boundary at or before x: every step ending there has turned, and part of the next.
    let lo = 0;
    let hi = ends.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ends[mid]! <= x) lo = mid;
      else hi = mid - 1;
    }
    const s = steps[lo];
    if (!s || s.length === 0 || x < ends[lo]!) return turned[lo]!;
    return turned[lo]! + s.turn * Math.min(1, (x - ends[lo]!) / s.length);
  };
  const out: { turn: number; at: Pt }[] = [];
  for (let i = 0; i < ends.length; i++) {
    const at = steps[Math.min(i, steps.length - 1)]?.at ?? [0, 0];
    out.push({ turn: turnAt(ends[i]! + window) - turnAt(ends[i]! - 1e-9), at }, { turn: turnAt(ends[i]! + 1e-9) - turnAt(ends[i]! - window), at });
  }
  return out;
}

/** How many times a piece's bend changes side along `steps`, parts nearly straight (rounder than `straight`) left out. */
function inflections(steps: Step[], straight: number) {
  let side = 0;
  let changes = 0;
  for (const s of steps) {
    if (s.length <= 0 || Math.abs(s.turn) * straight < s.length) continue;
    const now = Math.sign(s.turn);
    if (side && now !== side) changes++;
    side = now;
  }
  return changes;
}

const area = (points: Pt[]) => {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[(i + 1) % points.length]!;
    sum += x0 * y1 - x1 * y0;
  }
  return Math.abs(sum) / 2;
};

/** Whether `p` is inside the polygons (nonzero winding). */
function inside(polys: Pt[][], p: Pt) {
  let wind = 0;
  for (const poly of polys)
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      if (a[1] <= p[1] !== b[1] <= p[1]) {
        const x = a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
        if (x > p[0]) wind += b[1] > a[1] ? 1 : -1;
      }
    }
  return wind !== 0;
}

/**
 * What a frame's outline shows that must hold: the tightest it turns where it bulges (against what
 * may be there) and where it curves in (px, over WINDOW), how often its sides change their bend while
 * it is one outline, its area, its bounds, and the farthest past the bar's straight run it meets the
 * bar (px; 0 inside it). The outline is the stroked edge: where it reaches the bar it goes on along the
 * bar's straight edge, so the turn it meets the bar at counts too.
 */
function measure(c: Case, path: DropPath, fill: DropPath) {
  const s = c.frame.scale;
  const window = WINDOW * s;
  let convex = { r: Infinity, least: R_CONVEX * s, at: [0, 0] as Pt };
  let concave = { r: Infinity, at: [0, 0] as Pt };
  let past = 0;
  let bends = 0;
  const bar = c.frame.bar;
  const run = { from: bar.from + bar.radius, to: bar.to - bar.radius };
  const subs = pieces(path);
  for (const sub of subs) {
    const steps = [...sub.steps];
    // Open ends lying on the bar go on along it, away from the shape.
    if (!sub.closed && sub.first && sub.last) {
      const a = sub.points[0]!;
      const b = sub.points.at(-1)!;
      if (Math.abs(a[1] - (c.frame.front?.(a[0]) ?? 0)) < 0.01 * s) steps.unshift({ length: window, turn: 0, at: a }, { length: 0, turn: turnOf([1, 0], sub.first), at: a });
      if (Math.abs(b[1] - (c.frame.front?.(b[0]) ?? 0)) < 0.01 * s) steps.push({ length: 0, turn: turnOf(sub.last, [1, 0]), at: b }, { length: window, turn: 0, at: b });
    }
    // Facing another part across a gap, its end may be only as round as that gap allows.
    const others = subs.filter((o) => o !== sub).flatMap((o) => o.points);
    const reach = Math.max(...others.map((o) => o[1]), -Infinity) + 2 * R_CONVEX * s;
    const near = sub.points.filter((p) => p[1] < reach);
    let gap = Infinity;
    for (const p of near) for (const o of others) gap = Math.min(gap, Math.hypot(o[0] - p[0], o[1] - p[1]));
    const facing = (at: Pt) => others.some((o) => Math.hypot(o[0] - at[0], o[1] - at[1]) < gap + 2 * R_CONVEX * s);
    for (const w of windows(steps, window)) {
      const r = window / Math.abs(w.turn);
      if (w.turn < 0 && r < R_CONVEX * s) {
        const least = facing(w.at) ? Math.min(R_CONVEX * s, R_PARTING * s + gap) : R_CONVEX * s;
        if (r / least < convex.r / convex.least) convex = { r, least, at: w.at };
      }
      if (w.turn > 0 && r < concave.r) concave = { r, at: w.at };
    }
    for (const [x, y] of sub.points) if (y < 1 * s) past = Math.max(past, run.from - x, x - run.to);
    // Joined to the bar, from each foot to the farthest it reaches.
    if (subs.length === 1 && !sub.closed) {
      let top = 0;
      let travelled = 0;
      let most = -Infinity;
      for (let i = 0; i < sub.steps.length; i++) {
        travelled += sub.steps[i]!.length;
        if (sub.steps[i]!.at[1] > most) {
          most = sub.steps[i]!.at[1];
          top = i;
        }
      }
      bends = Math.max(inflections(sub.steps.slice(0, top + 1), STRAIGHT * s), inflections(sub.steps.slice(top), STRAIGHT * s));
    }
  }
  const all = pieces(fill).map((p) => area(p.points));
  const points = pieces(fill).flatMap((p) => p.points);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    convex,
    concave,
    past,
    bends,
    area: all.reduce((a, b) => a + b, 0),
    box: points.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : [0, 0, 0, 0],
  };
}

/** Where the surface's rounded box, fitted to `box` (its corners scaled with it), shows outside the silhouette `fill`: the farthest point out, or null. */
function outside(c: Case, fill: DropPath, box: { left: number; right: number; near: number; far: number }) {
  const f = c.frame;
  const polys = pieces(fill).map((p) => p.points);
  const rx = f.radius * ((box.right - box.left) / (f.right - f.left));
  const ry = f.radius * ((box.far - box.near) / (f.far - f.near));
  // A hair inside its edge: antialiasing aside.
  const inset = 0.25 * f.scale;
  const corners: [number, number, number, number][] = [
    [box.right - rx, box.far - ry, 0, Math.PI / 2],
    [box.left + rx, box.far - ry, Math.PI / 2, Math.PI],
    [box.left + rx, box.near + ry, Math.PI, 1.5 * Math.PI],
    [box.right - rx, box.near + ry, 1.5 * Math.PI, 2 * Math.PI],
  ];
  for (const [cx, cy, a0, a1] of corners)
    for (let i = 0; i <= 8; i++) {
      const a = a0 + ((a1 - a0) * i) / 8;
      const p: Pt = [cx + (rx - inset) * Math.cos(a), cy + (ry - inset) * Math.sin(a)];
      if (!inside(polys, p)) return p;
    }
  for (let i = 1; i < 16; i++) {
    const x = box.left + rx + ((box.right - box.left - 2 * rx) * i) / 16;
    const y = box.near + ry + ((box.far - box.near - 2 * ry) * i) / 16;
    for (const p of [[x, box.near + inset], [x, box.far - inset], [box.left + inset, y], [box.right - inset, y]] as Pt[]) if (!inside(polys, p)) return p;
  }
  return null;
}

type Look = { motion: "smooth" | "elastic"; amount: number; speed: number };
/** One run: opening (true) or closing at each of `turns` (ms in, after the last), to rest; every frame's outline. */
function play(c: Case, look: Look, start: 0 | 1, turns: number[], frameMs: number) {
  const pace = dropPace({ motion: look.motion, bounce: 0.59, speed: 1, dropSpeed: look.speed }, c.size);
  const m = dropMotion();
  m.set(start);
  let open = start === 0;
  m.turn(open, pace);
  const frames: (ReturnType<typeof measure> & { drawn: boolean; at: number; near: number; out: Pt | null; parts: number[] })[] = [];
  const shapeNow = () => {
    const shown = m.shown();
    const shape = dropShape(c.frame, shown);
    // As the popup draws it (drop.tsx show): while its surface is not whole or anything shows past its body.
    const drawn = shown.content < 1 || pastBody(shown);
    const out = drawn && shown.content > 0 ? outside(c, shape.fill, shape.body) : null;
    // Its body's sides, and where its feet stand while it is joined to the bar.
    const b = shape.body;
    const edge = pieces(shape.edge);
    const feet = edge.length === 1 && !edge[0]!.closed ? [edge[0]!.points[0]![0], edge[0]!.points.at(-1)![0]] : [NaN, NaN];
    return { ...measure(c, shape.edge, shape.fill), drawn, at: shown.at, near: shape.split, out, parts: [b.left, b.near, b.right, b.far, ...feet] };
  };
  let left = [...turns];
  let t = 0;
  let since = 0;
  for (let n = 0; n < 20_000; n++) {
    const moving = m.step(frameMs);
    t += frameMs;
    since += frameMs;
    frames.push(shapeNow());
    if (left.length && since >= left[0]!) {
      left = left.slice(1);
      since = 0;
      open = !open;
      m.turn(open, pace);
      continue;
    }
    if (!moving && !left.length) break;
  }
  return { frames, t };
}

/** The frames whose change from the one before is out of all proportion to the changes about it: a jump. */
function jumps(values: number[], floor: number) {
  const steps = values.slice(1).map((v, i) => Math.abs(v - values[i]!));
  const out: number[] = [];
  for (let i = 0; i < steps.length; i++) {
    const around = Math.max(steps[i - 1] ?? 0, steps[i + 1] ?? 0, steps[i - 2] ?? 0, steps[i + 2] ?? 0);
    if (steps[i]! > 3 * around + floor) out.push(i + 1);
  }
  return out;
}

const RUNS: [string, 0 | 1, number[]][] = [
  ["opening", 0, []],
  ["closing", 1, []],
  ["opening turned at 40 ms", 0, [40]],
  ["opening turned at 45 %", 0, [0.45]],
  ["opening turned at 75 %", 0, [0.75]],
  ["opening turned at 90 %, again 30 ms on", 0, [0.9, 30]],
  ["closing turned at 30 %", 1, [0.3]],
  ["closing turned at 70 %, again 50 ms on", 1, [0.7, 50]],
];

/**
 * Logical px per 240th of a second by which the speed of a side of its body, or of a foot, may change
 * in one frame more than about it: 60 px/s, under a px from one 60 fps frame to the next. Its way
 * speeds up and slows down smoothly; a step in speed is a jolt. Its bounds are no such part: where
 * the body grows past a foot that stands still, they go from the one's speed to the other's.
 */
const SPEED_STEP = 0.25;

// Bun 1.5.0 can crash in this file's arrays in a process with Workers, which other test files start.
const own = ownProcess(import.meta.path, { timeout: 600_000 });

if (own) for (const motion of ["smooth", "elastic"] as const)
  for (const amount of [0, 2])
    for (const speed of [0.25, 3])
      test(`a ${motion} drop at stretch ${amount * 100} % and speed ${speed * 100} % is liquid at every frame`, () => {
        const bad: string[] = [];
        for (const make of SIZES) {
          const c = make(amount);
          const whole = play(c, { motion, amount, speed }, 0, [], 1000 / 240).t;
          for (const [name, start, at] of RUNS)
            for (const frameMs of [1000 / 240, 1000 / 60]) {
              // Turns given as shares of a whole opening (under 1) are that far into it.
              const turns = at.map((v) => (v < 1 ? Math.max(frameMs, v * whole) : v));
              const { frames } = play(c, { motion, amount, speed }, start, turns, frameMs);
              const label = `${c.name}, ${name} at ${Math.round(1000 / frameMs)} fps`;
              const s = c.frame.scale;
              frames.forEach((f, i) => {
                const where = (at: [number, number]) => `${at.map((v) => Math.round(v)).join(",")} (${(f.at * 100).toFixed(1)} % of its way)`;
                if (f.convex.r < f.convex.least) bad.push(`${label}, frame ${i}: a bulge as sharp as a radius of ${(f.convex.r / s).toFixed(2)} px (at least ${(f.convex.least / s).toFixed(2)}) at ${where(f.convex.at)}`);
                if (f.concave.r < R_CONCAVE * s) bad.push(`${label}, frame ${i}: a fold as sharp as a radius of ${(f.concave.r / s).toFixed(2)} px at ${where(f.concave.at)}`);
                if (f.past > 0.5 * s) bad.push(`${label}, frame ${i}: it meets the bar ${(f.past / s).toFixed(1)} px past its straight run`);
                if (f.box[3]! > c.frame.far + (c.frame.beyond ?? Infinity)) bad.push(`${label}, frame ${i}: off the screen by ${((f.box[3]! - c.frame.far - c.frame.beyond!) / s).toFixed(1)} px`);
                if (f.bends > 1) bad.push(`${label}, frame ${i}: a side with ${f.bends} inflections (${(f.at * 100).toFixed(1)} % of its way)`);
                if (f.out) bad.push(`${label}, frame ${i}: the content outside the silhouette at ${where(f.out)}`);
              });
              // Jumps where frames are close enough to tell one from the motion (at 300 % a tip opens in some 30
              // frames at 240 a second, 8 at 60), and only over frames it is drawn at: closed, it is gone; whole,
              // the surface shows in its place.
              if (frameMs > 1000 / 240 || speed > 1) continue;
              const runs: number[][] = [[]];
              frames.forEach((f, i) => {
                if (f.drawn && f.area > 0) runs.at(-1)!.push(i);
                else if (runs.at(-1)!.length) runs.push([]);
              });
              for (const run of runs) {
                const shown = run.map((i) => frames[i]!);
                for (const j of jumps(shown.map((f) => f.area), 0.0005 * (c.frame.right - c.frame.left) * (c.frame.far - c.frame.near) + 4 * s * s)) bad.push(`${label}, frame ${run[j]}: its area jumps`);
                for (const k of [0, 1, 2, 3]) {
                  const side = shown.map((f) => f.box[k]!);
                  for (const j of jumps(side, 1.5 * s)) bad.push(`${label}, frame ${run[j]}: its ${["left", "near", "right", "far"][k]} side jumps`);
                }
                for (const k of [0, 1, 2, 3, 4, 5]) {
                  const part = shown.map((f) => f.parts[k]!);
                  // Over each stretch it is there for: its feet are gone once it has parted.
                  for (let from = 0; from < part.length; ) {
                    let to = from;
                    while (to < part.length && !Number.isNaN(part[to])) to++;
                    const way = part.slice(from, to);
                    for (const j of jumps(way.slice(1).map((v, i) => v - way[i]!), SPEED_STEP * s))
                      bad.push(`${label}, frame ${run[from + j + 1]}: its ${["body's left side", "body's near side", "body's right side", "body's far side", "left foot", "right foot"][k]}'s speed jumps`);
                    from = to + 1;
                  }
                }
              }
              // Growing, its body never gets narrower: its wobble comes later.
              if (name === "opening") {
                const grown = frames.filter((f) => f.drawn && f.area > 0 && f.at <= 0.4).map((f) => ({ at: f.at, wide: f.parts[2]! - f.parts[0]! }));
                const shrinks = grown.findIndex((f, i) => i > 0 && f.wide < grown[i - 1]!.wide - 0.05 * s);
                if (shrinks > 0) bad.push(`${label}: its body shrinks as it grows, at ${(grown[shrinks]!.at * 100).toFixed(1)} % of its way`);
              }
              // Nor does it sway: each of its sides heads one way, out, but for a couple of px; where the
              // bar ends under the surface, it stands on the bar first and slides over its end as it rises.
              if (name === "opening" && motion === "smooth") {
                const over = c.frame.bar.from > c.frame.left || c.frame.bar.to < c.frame.right;
                const most = over ? 0.05 * (c.frame.right - c.frame.left) : 2 * s;
                for (const [k, way] of [[0, -1], [2, 1]] as const) {
                  let farthest = -Infinity;
                  let back = 0;
                  for (const f of frames) if (f.drawn && f.area > 0) back = Math.max(back, (farthest = Math.max(farthest, way * f.parts[k]!)) - way * f.parts[k]!);
                  if (back > most) bad.push(`${label}: its body sways, its ${k ? "right" : "left"} side ${(back / s).toFixed(1)} px back`);
                }
              }
              // Parted, the body glides back to its place no quicker than it rose past it.
              if (name === "opening") {
                const rate = frames.slice(1).map((f, i) => ({ at: f.at, v: f.near - frames[i]!.near, risen: frames[i]!.near > 0 }));
                const rose = Math.max(...rate.filter((r) => r.at <= SNAP && r.risen).map((r) => r.v));
                const fell = Math.max(...rate.filter((r) => r.at > SNAP).map((r) => -r.v));
                if (fell > rose + 1e-9) bad.push(`${label}: after the parting the body falls quicker than it rose (${(fell / s).toFixed(2)} px a frame against ${(rose / s).toFixed(2)})`);
              }
            }
        }
        // Each kind of failure: how many frames, and the first.
        const kinds: Record<string, string> = {};
        for (const kind of ["a bulge", "a fold", "past its straight run", "inflections", "content outside", "area jumps", "side jumps", "speed jumps", "shrinks", "sways", "off the screen", "falls quicker"]) {
          const all = bad.filter((b) => b.includes(kind));
          if (all.length) kinds[kind] = `${all.length} frames, first: ${all[0]}`;
        }
        expect(kinds).toEqual({});
      }, 300_000);
