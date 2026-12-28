import { expect, test } from "bun:test";
import { SNAP, colourOf, dropMotion, dropPace, dropShape, dropSpan, gradientOf, liftOf, paintAt, parsePaint, readableMs, type DropFrame, type DropShape, type DropShown } from "../src/menu/drop-shape";

/**
 * The liquid drop's pure part (menu/drop-shape.ts): the surfaces' paints read back, the silhouette
 * along its way (a swell of the bar at the tile, a neck that snaps into two round ends, at rest the
 * surface's box, never past the window), and the motion: paced by size and both speeds, and
 * continuous through a close turned around or an opening cut short. menu/drop-contour.test.ts
 * measures its outline at every frame.
 */

const FULL = { from: -4000, to: 8000, radius: 0, thick: 72 };
/** A tall panel above a full bottom bar at 150 %: 8 px from the bar, its tile left of its middle. */
const PANEL: DropFrame = { left: 100, right: 640, near: 12, far: 12 + 1500, anchor: 260, radius: 21, scale: 1.5, lift: liftOf(1500, 1.5, 1, 12), room: 10.5, bar: FULL };
/** A one-line tip at 100 %. */
const TIP: DropFrame = { left: 0, right: 150, near: 8, far: 8 + 32, anchor: 60, radius: 14, scale: 1, lift: liftOf(32, 1, 1, 8), room: 7, bar: FULL };

const at = (value: number, springs = 0): DropShown => ({ at: value, content: 0, springs });
const points = (shape: DropShape) => shape.fill.flatMap((seg) => (seg[0] === "Z" ? [] : seg.slice(1).reduce<[number, number][]>((all, v, i, list) => (i % 2 ? all : [...all, [v as number, list[i + 1] as number]]), [])));
const lowest = (shape: DropShape) => Math.min(...points(shape).map(([, y]) => y));
const subpaths = (shape: DropShape) => shape.edge.filter((seg) => seg[0] === "M").length;

test("paints read back as the surfaces draw them", () => {
  expect(colourOf("#2c2c2c")).toEqual([44, 44, 44, 1]);
  expect(colourOf("rgba(249,249,249,0.4)")).toEqual([249, 249, 249, 0.4]);
  expect(colourOf("rgb(249,249,249)")).toEqual([249, 249, 249, 1]);
  const dark = parsePaint("linear-gradient(180deg, rgba(39,39,39,0.9), rgba(30,30,30,0.9) 70%)");
  expect(dark).toEqual({ angle: 180, stops: [{ colour: [39, 39, 39, 0.9], at: 0 }, { colour: [30, 30, 30, 0.9], at: 0.7 }] });
  const box = { x: 0, y: 0, width: 100, height: 100 };
  expect(paintAt(dark, box, 50, 0)).toEqual([39, 39, 39, 0.9]);
  expect(paintAt(dark, box, 50, 100)).toEqual([30, 30, 30, 0.9]);
  // The pearl's stops without places spread between the ends, as CSS lays them.
  const pearl = parsePaint("linear-gradient(118deg, #f8f6fa, #f6e4ec 18%, #ece0f6 36%, #f2f3fb 52%, #dfeaf8 68%, #e0f0f2 82%, #f7f3ec)");
  expect(pearl.angle).toBe(118);
  expect(pearl.stops.map((s) => s.at)).toEqual([0, 0.18, 0.36, 0.52, 0.68, 0.82, 1]);
  expect(parsePaint("rgba(222,226,240,0.17)")).toEqual({ angle: null, stops: [{ at: 0, colour: [222, 226, 240, 0.17] }] });
});

test("a surface's paint as a gradient object is the one its CSS draws; a plain colour is one of that colour alone", () => {
  expect(gradientOf("linear-gradient(180deg, rgba(39,39,39,0.9), rgba(30,30,30,0.9) 70%)")).toEqual({
    type: "linear",
    angle: 180,
    stops: [{ color: "rgba(39,39,39,0.9)", offset: 0 }, { color: "rgba(30,30,30,0.9)", offset: 0.7 }],
  });
  expect(gradientOf("rgba(222,226,240,0.17)")).toEqual({ type: "linear", angle: 180, stops: [{ color: "rgba(222,226,240,0.17)", offset: 0 }, { color: "rgba(222,226,240,0.17)", offset: 1 }] });
});

test("born as a round swell of the bar at its tile, it grows into the surface's box", () => {
  expect(dropShape(PANEL, at(0)).fill).toEqual([]);
  const born = dropShape(PANEL, at(0.08));
  // Joined to the bar (it reaches into it), about its tile, much smaller than the surface.
  expect(lowest(born)).toBeLessThan(0);
  expect(born.body.left).toBeLessThan(PANEL.anchor);
  expect(born.body.right).toBeGreaterThan(PANEL.anchor);
  expect(born.body.right - born.body.left).toBeLessThan((PANEL.right - PANEL.left) / 4);
  // Low: mostly still sunk in the bar, it rises less than 50 px from it.
  expect(born.body.far).toBeLessThan(50 * PANEL.scale);
  const grown = dropShape(PANEL, at(0.66));
  // Grown to the surface's size: its corners still rounder than at rest, the box fitted inside them a little smaller.
  expect(grown.body.right - grown.body.left).toBeGreaterThan(0.97 * (PANEL.right - PANEL.left));
  expect(grown.body.right - grown.body.left).toBeLessThanOrEqual(PANEL.right - PANEL.left + 2 * PANEL.room);
  expect(grown.body.far - grown.body.near).toBeGreaterThan(0.97 * (PANEL.far - PANEL.near));
  expect(lowest(grown)).toBeLessThan(0);
  expect(subpaths(grown)).toBe(1);
});

test("it lifts on a neck that snaps into two round ends, apart, and rests as the surface's box", () => {
  for (const frame of [PANEL, TIP]) {
    const stretched = dropShape(frame, at(SNAP - 1e-6));
    // One outline, joined to the bar, the body lifted past where it rests.
    expect(subpaths(stretched)).toBe(1);
    expect(lowest(stretched)).toBeLessThan(0);
    expect(stretched.body.near).toBeGreaterThan(frame.near + 0.9 * frame.lift);
    // Snapped: the body's outline closed on its own, all of it off the bar; what is left on the bar apart.
    const snapped = dropShape(frame, at(SNAP + 1e-6));
    expect(subpaths(snapped)).toBe(2);
    const body = snapped.fill.slice(0, snapped.fill.findIndex((seg) => seg[0] === "Z") + 1);
    expect(Math.min(...points({ ...snapped, fill: body }).map(([, y]) => y))).toBeGreaterThan(0);
    const rest = dropShape(frame, at(1));
    for (const side of ["left", "right", "near", "far"] as const) expect(rest.body[side]).toBeCloseTo(frame[side], 9);
    expect(subpaths(rest)).toBe(1);
  }
});

test("an elastic overshoot stays inside what the window shows and off the bar", () => {
  for (const frame of [PANEL, TIP])
    for (let v = 0; v <= 1; v += 0.002) {
      const { body } = dropShape(frame, at(v, 0.75));
      expect(body.left).toBeGreaterThanOrEqual(frame.left - frame.room - 1e-9);
      expect(body.right).toBeLessThanOrEqual(frame.right + frame.room + 1e-9);
      expect(body.far).toBeLessThanOrEqual(frame.far + frame.lift + frame.room + 1e-9);
      if (v > SNAP) expect(body.near).toBeGreaterThan(frame.near - 4 * frame.scale);
    }
  // Elastic, the body swings past its place towards the bar after the parting and back; smooth, it does not.
  for (const frame of [PANEL, TIP]) {
    const nears = (springs: number) => Array.from({ length: 99 }, (_, i) => dropShape(frame, at(SNAP + ((1 - SNAP) * (i + 1)) / 100, springs)).body.near);
    expect(Math.min(...nears(0))).toBeGreaterThanOrEqual(frame.near - 1e-9);
    expect(Math.min(...nears(0.75))).toBeLessThan(frame.near);
  }
});

test("a small surface lifts less than a panel, the look's stretch matters at both ends, a crest close by stretches the neck", () => {
  const panel = (amount: number) => liftOf(1500, 1.5, amount, 12);
  expect(TIP.lift).toBeLessThan(PANEL.lift / PANEL.scale);
  expect(panel(0)).toBeLessThanOrEqual(6 * 1.5);
  expect(panel(2)).toBeGreaterThanOrEqual(3 * panel(0) + 0.5 * panel(1));
  expect(panel(2)).toBeGreaterThan(panel(1));
  // A wave's crest right under the surface: the neck still stretches 14 px from it.
  expect(liftOf(1500, 1.5, 0, 0)).toBeGreaterThanOrEqual(14 * 1.5);
});

test("over a wave it comes out of the crest and keeps to the front where it meets the bar", () => {
  // A menu 8 px over the bar at 150 %, a crest under its tile as high as that gap.
  const s = 1.5;
  const front = (x: number) => 12 * Math.exp(-(((x - 420) / (40 * s)) ** 2));
  const f: DropFrame = { left: 300, right: 720, near: 12, far: 12 + 360, anchor: 420, radius: 12, scale: s, lift: liftOf(360, s, 1, 0), room: 10.5, bar: FULL, front };
  const [lo, hi] = dropSpan(f);
  for (const v of [0.1, 0.15, 0.3, 0.5, SNAP - 0.01, SNAP + 0.05, 0.8]) {
    const shape = dropShape(f, at(v));
    // Born out of the crest's top.
    if (v === 0.1) {
      expect(Math.abs((shape.body.left + shape.body.right) / 2 - f.anchor)).toBeLessThan(3);
      expect(shape.body.near).toBeLessThan(front(f.anchor));
      expect(shape.body.far).toBeGreaterThan(front(f.anchor));
    }
    for (const [x, y] of points(shape)) {
      expect(x).toBeGreaterThanOrEqual(lo - 1e-9);
      expect(x).toBeLessThanOrEqual(hi + 1e-9);
    }
    // Where it is closed into the bar, it follows the front.
    const into = shape.fill.filter((seg) => seg[0] === "L") as ["L", number, number][];
    for (const [, x, y] of into) expect(y).toBeLessThan(front(x));
  }
});

/** √ of the area (logical px) of a one-line tip, a menu and a tall panel. */
const SIZES = { tip: Math.sqrt(150 * 32), menu: Math.sqrt(280 * 240), panel: Math.sqrt(380 * 1000) };
const pace = (motion: "smooth" | "elastic", size: number, speed = 1, dropSpeed = 1) => dropPace({ motion, bounce: 0.59, speed, dropSpeed }, size);

/** An opening (or a close from rest) stepped at `ms` a frame: each frame's values, from the first. */
function run(p: ReturnType<typeof dropPace>, open = true, ms = 1) {
  const m = dropMotion();
  m.set(open ? 0 : 1);
  m.turn(open, p);
  const seen: (DropShown & { t: number })[] = [];
  let t = 0;
  for (let more = true; more; ) {
    more = m.step(ms);
    seen.push({ t: (t += ms), ...m.shown() });
  }
  return { m, seen, t };
}
const readable = (p: ReturnType<typeof dropPace>) => run(p).seen.find((s) => s.content >= 1)!.t;

test("readable as its size asks: a tip in about 280 ms, a menu 400, a tall panel 500, elastic too; a close in some 70 % of that", () => {
  for (const motion of ["smooth", "elastic"] as const)
    for (const [name, ms] of [["tip", 280], ["menu", 400], ["panel", 500]] as const) {
      expect(Math.abs(readableMs(SIZES[name]) - ms)).toBeLessThanOrEqual(ms * 0.05);
      const p = pace(motion, SIZES[name]);
      expect(Math.abs(readable(p) - ms)).toBeLessThanOrEqual(ms * 0.1);
      // All of it but its last swell back in the bar.
      const closed = run(p, false).seen.find((s) => s.at <= 0.05)!.t;
      expect(Math.abs(closed - 0.7 * ms)).toBeLessThanOrEqual(0.7 * ms * 0.1);
      // A spring may go on settling once the content is whole.
      expect(run(p).t).toBeGreaterThanOrEqual(readable(p));
    }
});

test("the drop's speed divides its times, on top of the look's", () => {
  const base = readable(pace("smooth", SIZES.menu));
  for (const [speed, dropSpeed] of [[1, 0.25], [1, 3], [2, 1], [0.5, 2]] as const) expect(Math.abs(readable(pace("smooth", SIZES.menu, speed, dropSpeed)) - base / (speed * dropSpeed))).toBeLessThanOrEqual(2);
});

test("the content fades in while the neck stretches, and a menu at 60 fps shows its neck", () => {
  const { seen } = run(pace("smooth", SIZES.menu));
  expect(seen.find((s) => s.content > 0)!.at).toBeLessThan(SNAP);
  for (const motion of ["smooth", "elastic"] as const) {
    const necks = run(pace(motion, SIZES.menu), true, 1000 / 60).seen.filter((s) => s.at > 0.44 && s.at < SNAP);
    expect(necks.length).toBeGreaterThanOrEqual(3);
  }
});

/** What shows of the drop as a few numbers: the body's box, the neck, the content. */
function look(frame: DropFrame, m: ReturnType<typeof dropMotion>) {
  const shown = m.shown();
  const shape = dropShape(frame, shown);
  return [shape.body.left, shape.body.right, shape.body.near, shape.body.far, shape.neck, shown.content * 100];
}

/** The most anything that shows moves in one millisecond over runs of `spans` ms, turning around after each. */
function worstStep(frame: DropFrame, p: ReturnType<typeof dropPace>, spans: number[]) {
  const m = dropMotion();
  m.set(0);
  let open = true;
  m.turn(open, p);
  let before = look(frame, m);
  let worst = 0;
  let turnJump = 0;
  for (const span of spans) {
    for (let i = 0; i < span; i++) {
      m.step(1);
      const now = look(frame, m);
      worst = Math.max(worst, ...now.map((v, k) => Math.abs(v - before[k]!)));
      before = now;
    }
    open = !open;
    m.turn(open, p);
    const turned = look(frame, m);
    turnJump = Math.max(turnJump, ...turned.map((v, k) => Math.abs(v - before[k]!)));
  }
  return { worst, turnJump };
}

test("a close turned around and an opening cut short go on from where they show, in both motions", () => {
  for (const frame of [PANEL, TIP])
    for (const motion of ["smooth", "elastic"] as const) {
      const p = pace(motion, frame === TIP ? SIZES.tip : SIZES.panel);
      // Opened and closed whole: the fastest anything moves as it is meant to.
      const plain = worstStep(frame, p, [1200, 1200]).worst;
      for (const turns of [[60], [140, 30], [200, 20, 15], [250, 60, 200, 10], [330, 40], [500, 25, 8, 12], [90, 400]]) {
        const { worst, turnJump } = worstStep(frame, p, [...turns, 1200, 1200]);
        // Turning itself moves nothing, and nothing then jumps: no step moves much faster than a whole opening or close does.
        expect(turnJump).toBeLessThan(1e-6);
        expect(worst).toBeLessThanOrEqual(plain * 2);
      }
    }
}, 30_000);

test("turned around, it keeps its speed: no step of its way changes pace at once", () => {
  const p = pace("smooth", SIZES.menu);
  /** The most its speed changes in a millisecond (its way per ms). */
  const most = (ats: number[]) => {
    const speeds = ats.slice(1).map((v, i) => v - ats[i]!);
    return Math.max(...speeds.slice(1).map((v, i) => Math.abs(v - speeds[i]!)));
  };
  // A whole close, its quicker half, speeds up and slows down this fast at most.
  const whole = dropMotion();
  whole.set(1);
  whole.turn(false, p);
  const closing = [1];
  while (whole.step(1)) closing.push(whole.at);
  const plain = most(closing);
  for (const turnAt of [20, 90, 200, 330]) {
    const m = dropMotion();
    m.turn(true, p);
    const ats: number[] = [0];
    for (let i = 0; i < turnAt; i++) (m.step(1), ats.push(m.at));
    m.turn(false, p);
    for (let i = 0; i < 40; i++) (m.step(1), ats.push(m.at));
    // Across the turn too, its speed changes little more than a whole close's does.
    expect(most(ats)).toBeLessThan(1.5 * plain);
  }
});
