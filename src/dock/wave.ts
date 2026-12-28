/**
 * The crest the pointer raises on the bar's inner edge (config.barEdge "wave"): its shape and how it
 * moves, apart from any window. Lengths are logical px: `along` the edge from any fixed origin, heights
 * out past it.
 *
 * At rest the edge is straight. The pointer on the bar raises one crest under it, on the bell the
 * icons' wave grows on (widgets/magnify.ts), which follows the pointer a little behind, leans back as it
 * runs and sinks back once the pointer leaves, on a spring that overshoots with elastic motion.
 */

export interface WaveSettings {
  /** How high the crest rises over the edge. */
  height: number;
  /** Half its width: the icons' bell. */
  reach: number;
  /** About how long it takes to rise or sink, in ms. */
  rise: number;
  /** How far it overshoots then, 0 for none (motion.ts bounce). */
  bounce: number;
  /** Nothing moves: the edge stays straight (Windows' animations off, the look's "none"). */
  still: boolean;
}

/** The stretch of edge the crest lies on: `length` from `start`, whose rounded ends, `corner` long each, it keeps clear of (0: square ends). */
export interface WaveSpan {
  start: number;
  length: number;
  corner: number;
}

interface Spring {
  v: number;
  to: number;
  s: number;
}

const springAt = (v: number): Spring => ({ v, to: v, s: 0 });

/** Moves `x` for `dt` s on a spring of about `ms` a swing; `damping` 1 does not overshoot. */
function pull(x: Spring, ms: number, damping: number, dt: number) {
  const w = (2 * Math.PI) / (ms / 1000);
  const steps = Math.max(1, Math.ceil(dt / 0.002));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    x.s += (w * w * (x.to - x.v) - 2 * damping * w * x.s) * h;
    x.v += x.s * h;
  }
}

/** Whether `x` is within `near` of its place and nearly still: then it is put there. */
function rests(x: Spring, near: number) {
  if (Math.abs(x.to - x.v) > near || Math.abs(x.s) > near * 10) return false;
  x.v = x.to;
  x.s = 0;
  return true;
}

/** The raised cosine the icons grow on: 1 at 0, 0 from 1 on. */
const bell = (u: number) => (u <= -1 || u >= 1 ? 0 : (1 + Math.cos(Math.PI * u)) / 2);
const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** The crest follows the pointer as closely as the icons do (magnifyStyles: 60 ms once following). */
const FOLLOW_MS = 110;
/** The lean follows the crest's speed this softly, and is whole at this speed (px/s). */
const LEAN_MS = 160;
const LEAN_SPEED = 1500;
/** Leaning, it reaches this much further behind. */
const LEAN_BEHIND = 0.8;
/** Of the crest's reach, how far from a rounded end it is whole again. */
const TAPER = 0.6;

/** How far a spring of `bounce` overshoots its place, as a share of the way (none at 0). */
export function overshoot(bounce: number) {
  const damping = 1 - Math.max(0, Math.min(0.95, bounce));
  return damping >= 1 ? 0 : Math.exp((-Math.PI * damping) / Math.sqrt(1 - damping * damping));
}

/** The most a crest of `settings` rises over the edge, overshoot included. */
export const crestTop = (settings: Pick<WaveSettings, "height" | "bounce">) => settings.height * (1 + overshoot(settings.bounce));

export class Wave {
  settings: WaveSettings;
  /** Where the crest is along the edge, how far risen (0 none, 1 its height), and how far it leans (-1 to 1, with its way). */
  #at = springAt(0);
  #risen = springAt(0);
  #lean = springAt(0);
  #pointer: number | null = null;
  #moving = false;

  constructor(settings: WaveSettings) {
    this.settings = settings;
  }

  /** Whether a step would change its shape. */
  get moving() {
    return this.#moving;
  }

  /** Where the crest is along the edge and how far it has risen (0 none, 1 its height). */
  get crest() {
    return { at: this.#at.v, risen: Math.max(0, this.#risen.v) };
  }

  /** Whether the edge is straight now. */
  get flat() {
    return this.#risen.v <= 0;
  }

  /** New settings; true when it moves now. */
  set(settings: WaveSettings) {
    this.settings = settings;
    if (settings.still) this.settle();
    return this.#moving;
  }

  /** The pointer is at `along` on the bar, or left it (null); true when it moves now. */
  pointer(along: number | null) {
    if (this.settings.still) return false;
    this.#pointer = along;
    if (along === null) this.#risen.to = 0;
    else {
      // Risen from nothing, the crest comes up where the pointer is.
      if (this.#risen.v <= 0.002 && Math.abs(this.#risen.s) < 0.05) {
        this.#at = springAt(along);
        this.#lean = springAt(0);
      }
      this.#at.to = along;
      this.#risen.to = 1;
    }
    this.#moving = true;
    return true;
  }

  /** Moves it on by `dt` seconds; true while it still moves. */
  step(dt: number) {
    if (!this.#moving) return false;
    const { rise, bounce } = this.settings;
    pull(this.#at, FOLLOW_MS, 1, dt);
    this.#lean.to = Math.max(-1, Math.min(1, this.#at.s / LEAN_SPEED));
    pull(this.#lean, LEAN_MS, 1, dt);
    pull(this.#risen, rise, 1 - Math.max(0, Math.min(0.95, bounce)), dt);
    // Raised again while it sinks, it would swing past crestTop, all the room its window has.
    const most = 1 + overshoot(bounce);
    if (this.#risen.v > most) Object.assign(this.#risen, { v: most, s: Math.min(0, this.#risen.s) });
    const rest = [rests(this.#at, 0.05), rests(this.#lean, 0.002), rests(this.#risen, 0.002)];
    this.#moving = !rest.every(Boolean);
    if (!this.#moving && this.#pointer === null) this.settle();
    return this.#moving;
  }

  /** Comes to rest at once, flat. */
  settle() {
    this.#risen = springAt(0);
    this.#lean = springAt(0);
    this.#at = springAt(this.#at.v);
    this.#pointer = null;
    this.#moving = false;
  }

  /** How far the crest's ends lie from where it peaks, before it and after it along the edge: further on the side it leans from. */
  #reaches() {
    const { reach } = this.settings;
    const lean = this.#lean.v;
    const behind = reach * (1 + LEAN_BEHIND * Math.abs(lean));
    return lean >= 0 ? { before: behind, after: reach } : { before: reach, after: behind };
  }

  /** Where along `span` the crest stands above the edge: [from, to], or null while the edge is straight. */
  extent(span: WaveSpan): [number, number] | null {
    if (this.flat) return null;
    const { before, after } = this.#reaches();
    const ends = span.corner ? span.corner : 0;
    const from = Math.max(this.#at.v - before, span.start + ends);
    const to = Math.min(this.#at.v + after, span.start + span.length - ends);
    return to > from ? [from, to] : null;
  }

  /** How high the crest stands at `along` on `span`. */
  heightAt(along: number, span: WaveSpan) {
    const risen = this.#risen.v;
    if (risen <= 0) return 0;
    const d = along - this.#at.v;
    const { before, after } = this.#reaches();
    const lift = bell(d / (d < 0 ? before : after));
    if (!lift) return 0;
    return this.settings.height * risen * lift * taper(along, span, this.settings.reach);
  }

  /** The heights at `count` points from `from` to `from + length` along `span` (the first at `from`, the last at its end), into `out`. */
  heights(span: WaveSpan, from: number, length: number, count: number, out: Float32Array) {
    const last = Math.max(1, count - 1);
    for (let i = 0; i < count; i++) out[i] = this.heightAt(from + (i / last) * length, span);
  }
}

/** 0 to 1 along `span` at `along`: nothing on or past its rounded ends, whole a little past them; its square ends cut. */
function taper(along: number, span: WaveSpan, reach: number) {
  const fromEnd = Math.min(along - span.start, span.start + span.length - along);
  if (fromEnd < 0) return 0;
  if (!span.corner) return 1;
  return smooth((fromEnd - span.corner) / (TAPER * reach));
}
