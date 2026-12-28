import { View, memo, signal, viewport, type AppHandle, type CanvasRenderingContext2D, type Gradient, type Reactive, type Style, type Transform } from "@tarve/core";
import { config, followsAppColor, glassBar, reservesSpace } from "../config";
import { alphaFor, light as lightOf } from "../dock/blend";
import { barAlong, barHairline, barPools, overBar, screenLinear, waveFront, waveReach } from "../dock/wave-window";
import { GLASS_BAR, glassOf } from "../glass/state";
import { DockWindow } from "../native/dock-window";
import { monitorOf, screenPicture, type Rect } from "../native/win32";
import { surfaceLook } from "../panels/options";
import { appColor } from "../services/app-color";
import { dockEdge } from "../services/taskbar-prefs";
import { ui } from "../theme";
import { POOL_AT, POOL_MID } from "../widgets/lights";
import { lookNow } from "./look";
import { MARGIN, barOpacity, barTone, glassPictureOpacity, popupFrame, surfacePaint, surfaceShadow } from "./popup";
import { INTO_BAR, SNAP, barShare, colourOf, css, dropBody, dropMotion, dropPace, dropShape, dropSpan, dropsNow, fillStyle, gradientOf, liftOf, paintAt, parsePaint, pastBody, type Box, type DropFrame, type DropPath, type DropShown, type Edge, type Paint, type Rgba } from "./drop-shape";

/**
 * The look's "drop" opening (panels/options.ts): a popup is born out of the bar as a swell of it at the
 * tile that opened it, fills its box with round shoulders on a foot fused to the bar, rises, and its
 * foot narrows into a neck that thins and snaps; the ends draw back into the bar and the body as it
 * settles, and its content fades in meanwhile. A close goes the same way back (drop-shape.ts).
 *
 * All of it is drawn in the popup's own window (createPopup), whose room reaches the bar, and past
 * the surface's far side as far as the body lifts: a canvas under the surface draws the silhouette
 * and the surface's content goes from transparent to whole over it, moved and sized as the
 * silhouette's body is; its own fill and border show only at rest, where they and the silhouette are one. One value moves it, from where it is to where it heads, so a close
 * turned around or an opening cut short goes on from where it shows. Only the canvas, two opacities
 * and the surface's transform change per frame: the popup's view is not rendered for it.
 */

// ---------- in a popup's window ----------

/** What a popup tells its drop (createPopup). */
export interface DropHost {
  handle: () => AppHandle | undefined;
  /** The surface's border box on screen now, physical px; null while it has none. */
  surface: () => Box | null;
  /** Its window's box on screen now, physical px. */
  window: () => Box | null;
  scale: () => number;
  /** Where along the dock the tile that opened it is, physical px; null: unknown (its middle). */
  anchor: () => number | null;
  /** The silhouette now reaches (or no longer does) into the room the window has past its shape towards the bar. */
  reaching: () => void;
  /**
   * How far its content has faded in (0-1), and where the surface shows (`to`) instead of where it lies
   * (`from`), window px, null at rest: for what DWM draws over the window (live thumbnails).
   */
  content?: (shown: number, moved: { from: Box; to: Box } | null) => void;
}

/** The farthest from the bar's edge (logical px) a surface is still beside it, from the top of its wave's crest where it has one: farther, it has nothing to hang from. */
const BESIDE = 24;
/** How far up from the bar (logical px) a body still fused to it turns from the bar's colour to its own. */
const FOOT_BLEND = 20;
/** How far past its feet (logical px) a drop goes on over the bar's edge, fading out: it ends in no line there, and what the bar shows a frame later or lit otherwise passes into it. */
const SKIRT = 14;
/** Steps the bar's pixels fade out in up that foot. */
const FOOT_STEPS = 5;
/** Physical px between the stops a drop paints the bar's pixels it reaches over with. */
const ROW_STEP = 6;
/** Logical px either side the bar's colour is taken over for a drop's body, and between the points it is taken at: what it is made of where it comes out, without the stripes a light or the wallpaper lays on it. */
const BODY_AROUND = 84;
const BODY_STEP = 12;
/** How far up a drop the lights on the bar's edge go on in it, by its height: drawn out with it as far as they are round, and never less than they fall into the bar. */
const LIGHT_UP = 0.8;
/** Steps such a light is drawn in from its middle out: it is laid as the screen lays it over the bar (overBar), which no two stops tell. */
const LIGHT_STEPS = 10;
/** Logical px between the points the line along the bar's edge is taken at for a drop's outline. */
const LINE_STEP = 8;
/** Physical px either side each of them is taken over. */
const ROW_AROUND = 16;
/** Physical px between the points along the bar a drop follows the wave's front at: closer than the wave's outline is drawn through (wave-paint.ts pointsFor). */
const WAVE_STEP = 4;

/** Physical px either side the drop's edges are spread over as it moves, on top of the px each edge takes itself. */
const SOFT = 0.35;

const mixed = (a: Rgba, b: Rgba, share: number) => a.map((v, c) => v + (b[c]! - v) * share) as Rgba;

/** A surface's fill and border as CSS (popup.ts surfacePaint). */
interface SurfacePaints {
  fill: string;
  border: string;
}
const CLEAR = gradientOf("rgba(0,0,0,0)");

/** The surface where it rests. */
const AT_REST: Transform = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
/** The side of a popup away from the bar on each edge. */
const AWAY = { bottom: "top", top: "bottom", left: "right", right: "left" } as const;
type SurfaceShadow = Exclude<Style["boxShadow"], undefined>;

let made = 0;
let turns = 0;

/**
 * The bar `surface` (physical px, on screen) is beside: the dock's edge, the line of the bar's body
 * facing the surface, how far the surface is from it, the bar's span along the edge, its thickness
 * and its corners' radius (a floating bar's); null where it has nothing to hang from.
 */
export function barBeside(surface: Box, scale: number) {
  const rect = DockWindow.nodeScreenRect(GLASS_BAR);
  if (!rect) return null;
  const edge = dockEdge();
  const across = edge === "bottom" || edge === "top";
  const line = edge === "bottom" ? rect.y : edge === "top" ? rect.y + rect.height : edge === "left" ? rect.x + rect.width : rect.x;
  const near = edge === "bottom" ? line - surface.y - surface.height : edge === "top" ? surface.y - line : edge === "left" ? surface.x - line : line - surface.x - surface.width;
  const from = across ? rect.x : rect.y;
  const to = from + (across ? rect.width : rect.height);
  const start = across ? surface.x : surface.y;
  const meets = start < to && from < start + (across ? surface.width : surface.height);
  const clear = near - Math.ceil(waveReach() * scale);
  const thick = across ? rect.height : rect.width;
  const radius = config.mode === "full" ? 0 : Math.min(ui.dock.radius * scale, thick / 2);
  return clear >= -scale && clear <= BESIDE * scale && meets ? { edge, line, near, from, to, thick, radius } : null;
}

/** What the screen shows in a rectangle (physical px): where a drop reads the bar it meets. A harness drawing a screen of its own reads that one here. */
export const dropScreen = { read: (rect: Rect) => screenPicture(rect) };

/** Physical px into the bar its colour is read at: past the hairline along a glass bar's edge (glass/crystal.ts drawSlab). */
const readDepth = (scale: number) => Math.max(2, Math.round(2 * scale));

/**
 * The bar's colour where the neck meets it until what the screen shows there is read: the app's where
 * the bar is painted in it (Dock.tsx tintedBar), glass made for that colour where the bar is glass
 * over it (the glass's tint over the colour, as glass/crystal.ts makes it, as opaque as its picture
 * is drawn), else its own at its opacity.
 */
function barColour(): Rgba {
  const strip = config.mode === "full" && reservesSpace() && followsAppColor() ? appColor.color : null;
  const tone = barTone();
  if (!strip) return [tone[0] ?? 0, tone[1] ?? 0, tone[2] ?? 0, barOpacity()];
  const under = colourOf(strip);
  if (!glassBar()) return under;
  const share = glassOf().tint[3] * glassPictureOpacity();
  return [0, 1, 2].map((c) => under[c]! + ((tone[c] ?? 0) - under[c]!) * share).concat(1) as Rgba;
}

/**
 * The drop of one popup window. `begin` decides at each opening whether it drops (beside the bar,
 * in the look's "drop") and how far its window reaches past its margin to the bar's body; `go` moves
 * it open or closed from where it is; `pause` stops it where it is; `reset` puts it away.
 */
export function createDrop(host: DropHost) {
  const id = `drop-${++made}`;
  const surfaceOpacity = signal(1);
  const surfaceTransform = signal<Transform>(AT_REST);
  /** The surface's shadow as its view draws it (dropView), and whether it casts it now (place). */
  let shadowAtRest: SurfaceShadow = [];
  let casts = true;
  const surfaceShadow = signal<SurfaceShadow>([]);
  /** The surface's fill and border as its view draws them, and whether it wears them now: not while the silhouette is drawn, across whose neck they would show. */
  let paintAtRest: SurfacePaints = { fill: "", border: "" };
  let wears = true;
  const surfaceFill = signal<Gradient>(CLEAR);
  const surfaceBorder = signal<Gradient>(CLEAR);
  const wear = (on: boolean) => {
    if (wears === on) return;
    wears = on;
    surfaceFill.value = on ? gradientOf(paintAtRest.fill) : CLEAR;
    surfaceBorder.value = on ? gradientOf(paintAtRest.border) : CLEAR;
  };
  const layerOpacity = signal(0);
  const layerWidth = signal(1);
  const layerHeight = signal(1);
  const padding = signal({ top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN });
  const motion = dropMotion();
  let pace = dropPace({ motion: "smooth", bounce: 0.5, speed: 1, dropSpeed: 1 }, 260);
  /**
   * The bar it hangs from this opening: its edge and body line, where it starts along its edge, its
   * body along the edge (`span`, barBeside), its colour until it is read, and the pixels along it just
   * inside its edge (`rect` on screen, `from` along it) once read (`row`).
   */
  let bar: { edge: Edge; line: number; start: number; span: DropFrame["bar"]; colour: Rgba; row: { from: number; colours: Rgba[] } | null; rect: Rect | null; from: number } | null = null;
  let reads = 0;
  /** The bar `surface` hangs from (barBeside: `beside`), its colour as reckoned, and the row of its pixels to read along the surface and the room past it. */
  const barBy = (surface: Box, beside: NonNullable<ReturnType<typeof barBeside>>, scale: number): NonNullable<typeof bar> => {
    const { edge, line } = beside;
    const across = edge === "bottom" || edge === "top";
    const room = Math.round(MARGIN * scale);
    const from = Math.max(beside.from, (across ? surface.x : surface.y) - room);
    const to = Math.min(beside.to, (across ? surface.x + surface.width : surface.y + surface.height) + room);
    const depth = readDepth(scale);
    const at = edge === "bottom" || edge === "right" ? line + depth : line - depth - 1;
    const rect = to - from > 1 ? (across ? { left: from, top: at, right: to, bottom: at + 1 } : { left: at, top: from, right: at + 1, bottom: to }) : null;
    return { edge, line, start: beside.from, span: { from: beside.from, to: beside.to, radius: beside.radius, thick: beside.thick }, colour: barColour(), row: null, rect, from };
  };
  /** Reads what the screen shows of the bar along the drop, inside its edge: its wave goes on in those colours, and lies elsewhere by the time the picture comes. Drawn with it from the next frame on. */
  const readBar = () => {
    const read = bar;
    if (!read?.rect) return;
    const mine = ++reads;
    void dropScreen.read(read.rect).then(
      (picture) => {
        if (mine !== reads || bar !== read || !picture) return;
        const across = read.edge === "bottom" || read.edge === "top";
        const colours: Rgba[] = [];
        const length = across ? picture.width : picture.height;
        for (let k = 0; k < length; k++) {
          // Over a few px: its grain drawn out up the drop would show as stripes.
          const sum = [0, 0, 0];
          let n = 0;
          for (let j = Math.max(0, k - ROW_AROUND); j <= Math.min(length - 1, k + ROW_AROUND); j++, n++) for (let c = 0; c < 3; c++) sum[c] = sum[c]! + picture.data[j * 4 + c]!;
          colours.push([sum[0]! / n, sum[1]! / n, sum[2]! / n, 1]);
        }
        read.row = { from: read.from, colours };
        drawnKey = "";
      },
      () => {},
    );
  };
  let paints: { fill: Paint; border: Paint; radius: number; lift: number } | null = null;
  /** Physical px its window reaches past its margin this opening: towards the bar, and away from it as far as the body lifts. */
  let reach = { near: 0, far: 0 };
  /** The monitor it opens on: its body stays inside. */
  let screen: Rect | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  /** The window px the last drawing covers, and what it was drawn for. */
  let drawn: Box | null = null;
  let drawnKey = "";
  let loop = 0;
  let last: number | null = null;
  let ended: (() => void) | null = null;
  let crossing = false;

  /** Its window's padding: the margin, and the room it reaches past it on the bar's side (`near`) and the other (`far`), logical px. */
  const setPadding = (edge: Edge, near: number, far: number) => {
    const next = { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN };
    next[edge] += near;
    next[AWAY[edge]] += far;
    const now = padding.value;
    if (now.top !== next.top || now.right !== next.right || now.bottom !== next.bottom || now.left !== next.left) padding.value = next;
  };

  let fronts = new Float32Array(0);
  /**
   * The bar's wave under a silhouette of `f` as it lies now, where the silhouette may reach along the
   * bar: its front at x (physical px past the bar's body, smooth between the points it is read at, no
   * farther than the surface: a ripple may rise past the crest the surface keeps its gap from), and
   * the points' sum, which tells one front from another; null with a straight edge.
   */
  const waveUnder = (f: DropFrame) => {
    const [lo, hi] = dropSpan(f);
    const count = Math.ceil((hi - lo) / WAVE_STEP) + 1;
    if (fronts.length < count) fronts = new Float32Array(count);
    const heights = fronts;
    if (!waveFront((lo - bar!.start) / f.scale, (hi - lo) / f.scale, count, heights)) return null;
    let sum = 0;
    for (let i = 0; i < count; i++) sum += heights[i] = Math.min(f.near, heights[i]! * f.scale);
    const step = (hi - lo) / (count - 1);
    const at = (x: number) => {
      const u = Math.max(0, Math.min(count - 1, (x - lo) / step));
      const i = Math.min(count - 2, Math.floor(u));
      const t = u - i;
      const p0 = heights[Math.max(0, i - 1)]!;
      const p1 = heights[i]!;
      const p2 = heights[i + 1]!;
      const p3 = heights[Math.min(count - 1, i + 2)]!;
      return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
    };
    return { lo, hi, sum, at };
  };

  /** Local (x along the bar, y away from it) to window px. */
  const mapper = (win: Box) => {
    const { edge, line } = bar!;
    if (edge === "bottom") return (x: number, y: number) => [x - win.x, line - y - win.y] as const;
    if (edge === "top") return (x: number, y: number) => [x - win.x, line + y - win.y] as const;
    if (edge === "left") return (x: number, y: number) => [line + y - win.x, x - win.y] as const;
    return (x: number, y: number) => [line - y - win.x, x - win.y] as const;
  };

  const frameOf = (surface: Box, scale: number): DropFrame => {
    const { edge, line, span } = bar!;
    const across = edge === "bottom" || edge === "top";
    const left = across ? surface.x : surface.y;
    const right = left + (across ? surface.width : surface.height);
    const thick = across ? surface.height : surface.width;
    const near = edge === "bottom" ? line - surface.y - surface.height : edge === "top" ? surface.y - line : edge === "left" ? surface.x - line : line - surface.x - surface.width;
    const radius = Math.min(paints!.radius * scale, (right - left) / 2, thick / 2);
    const anchor = host.anchor() ?? (left + right) / 2;
    const beyond = !screen ? undefined : edge === "bottom" ? surface.y - screen.top : edge === "top" ? screen.bottom - surface.y - surface.height : edge === "left" ? screen.right - surface.x - surface.width : surface.x - screen.left;
    return {
      left,
      right,
      near,
      far: near + thick,
      anchor: Math.max(left + radius, Math.min(right - radius, anchor)),
      radius,
      scale,
      lift: paints!.lift,
      beyond,
      room: Math.max(0, Math.round(MARGIN * scale) - scale),
      bar: span,
      skirt: SKIRT * scale,
    };
  };

  /** Traces `path` mapped by `map`. */
  const trace = (c: CanvasRenderingContext2D, path: DropPath, map: (x: number, y: number) => readonly [number, number]) => {
    for (const seg of path) {
      if (seg[0] === "Z") c.closePath();
      else if (seg[0] === "M") c.moveTo(...map(seg[1], seg[2]));
      else if (seg[0] === "L") c.lineTo(...map(seg[1], seg[2]));
      else {
        const [x1, y1] = map(seg[1], seg[2]);
        const [x2, y2] = map(seg[3], seg[4]);
        const [x, y] = map(seg[5], seg[6]);
        c.bezierCurveTo(x1, y1, x2, y2, x, y);
      }
    }
  };

  const clear = () => {
    if (ctx && drawn) ctx.clearRect(drawn.x, drawn.y, drawn.width, drawn.height);
    drawn = null;
    drawnKey = "";
  };

  /** The window box (px) of a box in the drop's frame. */
  const boxIn = (map: ReturnType<typeof mapper>, x0: number, y0: number, x1: number, y1: number) => {
    const [ax, ay] = map(x0, y0);
    const [bx, by] = map(x1, y1);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  };

  /**
   * Draws the silhouette as it shows now in frame `f` (`wave`: the front it comes out of).
   */
  const draw = (shown: DropShown, f: DropFrame, win: Box, wave: ReturnType<typeof waveUnder>) => {
    const surface = host.surface();
    if (!ctx || !bar || !paints || !surface) return;
    const scale = f.scale;
    const key = `${shown.at},${shown.springs},${win.x},${win.y},${win.width},${win.height},${surface.x},${surface.y},${surface.width},${surface.height}${wave ? `,${wave.sum}` : ""}`;
    if (key === drawnKey) return;
    if (ctx.width !== win.width || ctx.height !== win.height) {
      ctx.resize(win.width, win.height);
      // A resize alone sends nothing: cleared whole, no earlier frame's pixels show with the next list.
      ctx.clearRect(0, 0, win.width, win.height);
      layerWidth.value = win.width / scale;
      layerHeight.value = win.height / scale;
      drawn = null;
    }
    const shape = dropShape(f, shown);
    const map = mapper(win);
    const pad = 2 * scale;
    const b = shape.bounds;
    const box = shape.fill.length ? boxIn(map, b.x0, b.y0, b.x1, b.y1) : null;
    const next = box && { x: Math.floor(box.x - pad), y: Math.floor(box.y - pad), width: Math.ceil(box.width + 2 * pad), height: Math.ceil(box.height + 2 * pad) };
    if (drawn) ctx.clearRect(drawn.x, drawn.y, drawn.width, drawn.height);
    drawn = next;
    drawnKey = key;
    if (!next) return;
    const c = ctx;
    const bodyBox = boxIn(map, shape.body.left, shape.body.near, shape.body.right, shape.body.far);
    // The body, and its foot from the bar's colour to its own, apart, split on a whole pixel, so that no
    // edge of one shows through the other. Fused to the bar it turns over a few px; lifting, up its neck.
    const foot = shown.at <= SNAP ? Math.max(shape.split, Math.min(FOOT_BLEND * scale, (shape.body.far - shape.body.near) * 0.4)) : shape.split;
    const [sx, sy] = map(shape.neck, foot);
    const edge = bar.edge;
    const across = edge === "bottom" || edge === "top";
    const cut = Math.round(across ? sy : sx);
    const W = win.width;
    const H = win.height;
    /** The window's part on the bar's side of `at` (window px across the edge), or on the other. */
    const side = (at: number, bars: boolean) => () => {
      const [x, y, w, h] = (edge === "bottom" || edge === "right") === bars ? (across ? [0, at, W, H - at] : [at, 0, W - at, H]) : across ? [0, 0, W, at] : [0, 0, at, H];
      c.rect(x!, y!, w!, h!);
    };
    /** Over the wave: the window's part past its front lifted by `y`, on the bar's side of it or on the other. */
    const beyond = (y: number, bars: boolean) => () => {
      const { lo, hi, at } = wave!;
      const out = bars ? -(W + H) : W + H;
      c.moveTo(...map(lo, out));
      for (let x = lo; x < hi; x += WAVE_STEP) c.lineTo(...map(x, at(x) + y));
      c.lineTo(...map(hi, at(hi) + y));
      c.lineTo(...map(hi, out));
      c.closePath();
    };
    // Its layers are drawn past the outline and cut to it once, last: each cut by itself, a px the outline
    // crosses would take a share of every one of them, more than lies inside, and the edge show steps.
    c.save();
    c.beginPath();
    c.rect(next.x, next.y, next.width, next.height);
    c.clip();
    const fillIn = (part: () => void, style: ReturnType<typeof fillStyle>, alpha: number) => {
      c.save();
      c.globalAlpha = alpha;
      c.beginPath();
      part();
      c.fillStyle = style;
      c.fill();
      c.restore();
    };
    fillIn(side(cut, false), fillStyle(c, paints.fill, bodyBox), 1);
    const [bx, by] = map(shape.neck, 0);
    // Over a wave the bar tells its colours, the very ones its crest is drawn in; else as read off the screen.
    const known = wave && bar.rect ? barAlong(bar.from - bar.start, Math.floor((across ? bar.rect.right - bar.rect.left - 1 : bar.rect.bottom - bar.rect.top - 1) / ROW_STEP) + 1, ROW_STEP) : null;
    const told = (list: Rgba[], x: number) => list[Math.max(0, Math.min(list.length - 1, Math.round((x - bar!.from) / ROW_STEP)))]!;
    const row = known ? { from: bar.from, colours: known.body, step: ROW_STEP } : bar.row && { ...bar.row, step: 1 };
    // What it is made of: the bar's colours along it, where each part of it comes out, in broad strokes. The lights on the bar go on in it apart, below, round as they are on the bar: in these colours they would stand in it as columns.
    const made = known ? known.bare : row?.colours;
    const own = (x: number): Rgba => {
      if (!row || !made?.length) return bar!.colour;
      const at = (px: number) => Math.max(0, Math.min(made.length - 1, Math.round((px - row.from) / row.step)));
      // Less the further off: of all alike, each one coming in or going out would show as a fold.
      const reach = Math.ceil((BODY_AROUND * scale) / row.step);
      const every = Math.max(1, Math.round((4 * scale) / row.step));
      const sum = [0, 0, 0];
      let all = 0;
      for (let d = -reach; d <= reach; d += every) {
        const weight = 1 - Math.abs(d) / (reach + 1);
        const colour = made[at(x + d * row.step)]!;
        for (let k = 0; k < 3; k++) sum[k] = sum[k]! + colour[k]! * weight;
        all += weight;
      }
      return [sum[0]! / all, sum[1]! / all, sum[2]! / all, 1];
    };
    const neck = c.createLinearGradient(bx, by, sx, sy);
    neck.addColorStop(0, css(own(shape.neck)));
    neck.addColorStop(1, css(paintAt(paints.fill, bodyBox, sx, sy)));
    fillIn(side(cut, true), neck, 1);
    /** The window's part on the bar's side of `y` past its front. */
    const under = (y: number) => {
      if (wave) return beyond(y, true);
      const [ux, uy] = map(0, y);
      return side(Math.round(across ? uy : ux), true);
    };
    // It is born in the bar's colour, and turns into the surface's as it grows. What the bar shows along
    // its edge goes on in it, whole where it reaches into the bar (its wave) and less and less up its foot.
    const born = barShare(shown.at);
    if (born > 0) {
      const [x0, x1] = [f.left, f.right];
      const body = c.createLinearGradient(...map(x0, 0), ...map(x1, 0));
      const steps = Math.max(1, Math.ceil((x1 - x0) / (BODY_STEP * scale)));
      for (let i = 0; i <= steps; i++) body.addColorStop(i / steps, css(own(x0 + ((x1 - x0) * i) / steps)));
      fillIn(under(W + H), body, born);
      for (const pool of wave ? barPools() : []) {
        const x = bar.start + pool.at;
        const front = wave!.at(x);
        const [r, g, b, a] = pool.colour;
        c.save();
        c.globalAlpha = born;
        c.beginPath();
        under(W + H)();
        c.clip();
        c.translate(...map(x, front));
        c.scale(pool.reach, Math.max(pool.deep, Math.min(pool.reach, (shape.body.far - front) * LIGHT_UP)));
        const light = c.createRadialGradient(0, 0, 0, 0, 0, 1);
        const base = own(x);
        for (let i = 0; i <= LIGHT_STEPS; i++) {
          const d = i / LIGHT_STEPS;
          const share = d < POOL_AT ? 1 - ((1 - POOL_MID) * d) / POOL_AT : (POOL_MID * (1 - d)) / (1 - POOL_AT);
          const seen = overBar(base, [r, g, b, a * share]);
          // The least of a colour that lays it over the body as that shows: what the body has along the bar goes on under it.
          const alpha = Math.max(...[0, 1, 2].map((c) => (seen[c]! > base[c]! ? (seen[c]! - base[c]!) / Math.max(1, 255 - base[c]!) : (base[c]! - seen[c]!) / Math.max(1, base[c]!))));
          light.addColorStop(d, css(alpha > 0.002 ? ([0, 1, 2].map((c) => base[c]! + (seen[c]! - base[c]!) / alpha).concat(alpha) as Rgba) : [r, g, b, 0]));
        }
        c.fillStyle = light;
        c.fillRect(-1, -1, 2, 2);
        c.restore();
      }
    }
    if (row && row.colours.length > 1) {
      const last = row.colours.length - 1;
      const [ax, ay] = map(row.from, 0);
      const [zx, zy] = map(row.from + last * row.step, 0);
      const along = c.createLinearGradient(ax, ay, zx, zy);
      const every = ROW_STEP / row.step;
      for (let i = 0; i <= last; i += Math.min(every, last - i || 1)) along.addColorStop(i / last, css(row.colours[i]!));
      const rise = Math.max(0, foot - (wave?.at(shape.neck) ?? 0));
      let over = 0;
      for (let n = FOOT_STEPS; n >= 0; n--) {
        const shows = 1 - n / (FOOT_STEPS + 1);
        fillIn(under((rise * n) / FOOT_STEPS), along, 1 - (1 - shows) / (1 - over));
        over = shows;
      }
    }
    // The border inside the silhouette, as a surface's lies inside its box. The line along a glass bar's
    // edge goes on in it from each foot up; another bar has none, and there it ends where it joins the bar.
    const hairs = shape.feet.map((x) => barHairline(x - bar!.start) && (known ? told(known.line, x) : barHairline(x - bar!.start)));
    const hair = hairs[0] && hairs[1] ? (hairs as [Rgba, Rgba]) : null;
    const [lx, ly] = map(0, 1.5 * scale);
    const off = hair ? null : wave ? beyond(1.5 * scale, false) : side(Math.round(across ? ly : lx), false);
    type As = (colour: Rgba) => Rgba;
    const { fill: surfaceFill, border: surfaceBorder } = paints;
    const border = (as: As) => fillStyle(c, { ...surfaceBorder, stops: surfaceBorder.stops.map((stop) => ({ ...stop, colour: as(stop.colour) })) }, bodyBox);
    // Its edges spread as the wave's are (wave-paint.ts SOFT), less as it comes to rest on whole px, where the surface draws them.
    const soft = SOFT * (1 - shown.content);
    const outline = (part: (() => void) | null, width: number, style: ReturnType<typeof fillStyle>) => {
      c.save();
      for (const inside of [off, part]) {
        if (!inside) continue;
        c.beginPath();
        inside();
        c.clip();
      }
      c.beginPath();
      trace(c, shape.edge, map);
      c.lineWidth = width;
      c.lineJoin = "round";
      c.strokeStyle = style;
      c.stroke();
      c.restore();
    };
    /** The line inside the outline, in the colours `style` makes; the px its inner edge is spread over in half of them. */
    const past: (() => void)[] = [];
    const stroke = (part: () => void, style: (as: As) => ReturnType<typeof fillStyle>, alpha: number) => {
      const whole = () => style(([r, g, b, a]) => [r, g, b, a * alpha]);
      if (!soft) return outline(part, 2 * scale, whole());
      outline(part, 2 * (scale + soft), style(([r, g, b, a]) => [r, g, b, (a * alpha) / 2]));
      outline(part, 2 * (scale - soft), style(([r, g, b, a]) => [r, g, b, (a * alpha) / (2 - a * alpha)]));
      past.push(() => outline(part, 2 * soft, whole()));
    };
    stroke(side(cut, false), border, 1);
    // As it shows over the drop there: from a solid line to a see-through one it would brighten on the way.
    const [ar, ag, ab, aa] = paintAt(surfaceBorder, bodyBox, sx, sy);
    const shows = mixed([...paintAt(surfaceFill, bodyBox, sx, sy).slice(0, 3), 1] as Rgba, [ar, ag, ab, 1], aa);
    if (hair) {
      const [nx, ny] = map(shape.neck, 0);
      for (const [i, colour] of hair.entries()) {
        const [hx, hy] = map(shape.neck, wave?.at(shape.feet[i]!) ?? 0);
        const line = (as: As) => {
          const up = c.createLinearGradient(hx, hy, sx, sy);
          up.addColorStop(0, css(as(colour)));
          up.addColorStop(1, css(as(mixed(shows, colour, born))));
          return up;
        };
        // Its half of the outline, on the bar's side of the cut.
        const half = () => {
          const middle = Math.round(across ? nx : ny);
          const [u0, u1] = i === 0 ? [0, middle] : [middle, across ? W : H];
          const [v0, v1] = edge === "bottom" || edge === "right" ? [cut, across ? H : W] : [0, cut];
          if (across) c.rect(u0, v0, u1 - u0, v1 - v0);
          else c.rect(v0, u0, v1 - v0, u1 - u0);
        };
        stroke(half, line, 1);
      }
      if (born > 0) {
        // The bar's line goes on along all of it with the lights on it (the pointer's, an app's), each where it lies along the bar, as on the wave.
        const ends = [f.left, f.right] as const;
        const steps = known ? Math.max(1, Math.ceil((ends[1] - ends[0]) / (LINE_STEP * scale))) : 1;
        const lit = (as: As) => {
          const along = c.createLinearGradient(...map(ends[0], 0), ...map(ends[1], 0));
          for (let i = 0; i <= steps; i++) along.addColorStop(i / steps, css(as(known ? told(known.line, ends[0] + ((ends[1] - ends[0]) * i) / steps) : mixed(hair[0], hair[1], 0.5))));
          return along;
        };
        stroke(side(0, edge === "bottom" || edge === "right"), lit, born);
      }
    } else stroke(side(cut, true), border, 1);
    c.globalCompositeOperation = "destination-in";
    c.beginPath();
    trace(c, shape.fill, map);
    c.fillStyle = "#000";
    c.fill();
    if (soft > 0) {
      // The outline spread over as much either side of it: past it goes what lies right inside it, then half of both goes.
      c.globalCompositeOperation = "destination-over";
      for (const line of past.reverse()) line();
      outline(side(cut, false), 2 * soft, fillStyle(c, surfaceFill, bodyBox));
      outline(side(cut, true), 2 * soft, neck);
      c.globalCompositeOperation = "destination-out";
      const [r, g, b] = hair ? mixed(shows, mixed(hair[0], hair[1], 0.5), born) : shows;
      outline(null, 2 * soft, `rgba(0,0,0,${1 - (screenLinear() ? alphaFor(0.5, 0.2126 * lightOf(r) + 0.7152 * lightOf(g) + 0.0722 * lightOf(b)) : 0.5)})`);
    }
    c.restore();
    for (const i of [0, 1] as const) {
      const [foot, end] = [shape.feet[i], shape.ends[i]];
      if (foot === end) continue;
      const fade = c.createLinearGradient(...map(foot, 0), ...map(end, 0));
      fade.addColorStop(0, "rgba(0,0,0,0)");
      fade.addColorStop(1, "#000");
      const past = boxIn(map, foot, -INTO_BAR * scale - pad, end + Math.sign(end - foot) * pad, shape.bounds.y1 + pad);
      c.save();
      c.beginPath();
      // What hangs over its skirt stays.
      under(2 * scale)();
      c.clip();
      c.globalCompositeOperation = "destination-out";
      c.fillStyle = fade;
      c.fillRect(past.x, past.y, past.width, past.height);
      c.restore();
    }
  };

  /**
   * The surface's transform. Scaled it casts no shadow: its blur, drawn anew at each size, cost a
   * tall panel a frame in three (measured: 59 frames in its opening instead of 73); at its size it
   * casts it again, with the surface's opacity.
   */
  const place = (want: Transform) => {
    const still = Math.abs(want.scaleX! - 1) < 1e-4 && Math.abs(want.scaleY! - 1) < 1e-4 && Math.abs(want.x!) < 0.01 && Math.abs(want.y!) < 0.01;
    const next = still ? AT_REST : want;
    const now = surfaceTransform.value;
    if (now.x !== next.x || now.y !== next.y || now.scaleX !== next.scaleX || now.scaleY !== next.scaleY) surfaceTransform.value = next;
    const scaled = next.scaleX !== 1 || next.scaleY !== 1;
    if (casts === scaled) {
      casts = !scaled;
      surfaceShadow.value = casts ? shadowAtRest : [];
    }
  };

  /**
   * The surface and the silhouette as `shown`: the silhouette drawn anew where its shape changed, while
   * the surface is not whole or anything of the drop shows past its body, the surface wearing its own
   * fill and border after that; the surface over the body, about its middle (logical px), while its content shows.
   */
  const show = (shown: DropShown) => {
    const drawing = shown.content < 1 || pastBody(shown);
    if (surfaceOpacity.value !== shown.content) surfaceOpacity.value = shown.content;
    const layer = drawing ? 1 : 0;
    if (layerOpacity.value !== layer) layerOpacity.value = layer;
    const win = host.window();
    const surface = host.surface();
    wear(!drawing || !ctx || !bar || !paints || !win || !surface);
    if (!bar || !paints || !win || !surface) {
      place(AT_REST);
      host.content?.(shown.content, null);
      return;
    }
    const placed = frameOf(surface, host.scale());
    // Over a wave, while it is out of it (or an end draws back into it): it comes out of the front as it lies now.
    const wave = pastBody(shown) ? waveUnder(placed) : null;
    const f = wave ? { ...placed, front: wave.at } : placed;
    if (drawing) draw(shown, f, win, wave);
    else if (drawn) clear();
    if (!(shown.content > 0)) {
      place(AT_REST);
      host.content?.(shown.content, null);
      return;
    }
    const body = dropBody(f, shown);
    const from = { x: surface.x - win.x, y: surface.y - win.y, width: surface.width, height: surface.height };
    const to = boxIn(mapper(win), body.left, body.near, body.right, body.far);
    place({
      x: (to.x + to.width / 2 - (from.x + from.width / 2)) / f.scale,
      y: (to.y + to.height / 2 - (from.y + from.height / 2)) / f.scale,
      scaleX: to.width / from.width,
      scaleY: to.height / from.height,
    });
    host.content?.(shown.content, surfaceTransform.value === AT_REST ? null : { from, to });
  };

  const setCrossing = (on: boolean) => {
    if (crossing === on) return;
    crossing = on;
    host.reaching();
  };

  const step = (mine: number) => (time: number) => {
    if (mine !== loop) return;
    const handle = host.handle();
    const ms = last === null ? 0 : Math.max(0, time - last);
    last = time;
    const moving = motion.step(ms);
    show(motion.shown());
    if (moving && handle) {
      handle.requestAnimationFrame(step(mine));
      return;
    }
    loop = 0;
    last = null;
    if (motion.open) {
      // At rest: the surface is all there is; nothing draws until the next opening.
      clear();
      setCrossing(false);
      return;
    }
    const end = ended;
    ended = null;
    end?.();
  };

  return {
    id,
    surfaceOpacity,
    surfaceTransform,
    surfaceShadow,
    surfaceFill,
    surfaceBorder,
    /** The surface's fill and border as its view draws them now. */
    paintIs(value: SurfacePaints) {
      if (value.fill === paintAtRest.fill && value.border === paintAtRest.border) return;
      paintAtRest = value;
      if (!wears) return;
      wears = false;
      wear(true);
    },
    /** The surface's shadow as its view draws it now. */
    shadowIs(value: SurfaceShadow) {
      if (JSON.stringify(value) === JSON.stringify(shadowAtRest)) return;
      shadowAtRest = value;
      if (casts) surfaceShadow.value = value;
    },
    layerOpacity,
    layerWidth,
    layerHeight,
    padding,
    /**
     * Whether its window's shape takes in the room it reaches past its margin towards the bar: from its
     * opening until it rests open, and from a close on. A shape set costs the window frames on screen
     * (measured: 8-10 ms in SetWindowRgn, then 17 ms of none at 240 Hz), so it changes only where
     * nothing of it moves: cloaked before it comes on screen, at rest, and before a close's first frame.
     */
    get crossing() {
      return crossing;
    },
    /** How far (physical px) its window reaches past its margin this opening, on each side: towards the bar's body, and away from it as far as the body lifts. */
    reachOf() {
      const sides = { left: 0, top: 0, right: 0, bottom: 0 };
      if (bar) {
        sides[bar.edge] = reach.near;
        sides[AWAY[bar.edge]] = reach.far;
      }
      return sides;
    },
    /**
     * An opening (`on`: in the look's drop): whether it drops (null: it opens as without the drop)
     * and, when it does, how far (physical px) its window reaches past its margin towards the bar's
     * body. Not shown yet: its surface is transparent and nothing is drawn until `go`.
     */
    begin(on: boolean): number | null {
      loop = 0;
      last = null;
      ended = null;
      bar = null;
      reach = { near: 0, far: 0 };
      crossing = false;
      reads++;
      place(AT_REST);
      const surface = on ? host.surface() : null;
      const scale = host.scale();
      const beside = surface && barBeside(surface, scale);
      if (!surface || !beside) {
        setPadding(dockEdge(), 0, 0);
        if (surfaceOpacity.value !== 1) surfaceOpacity.value = 1;
        if (layerOpacity.value !== 0) layerOpacity.value = 0;
        wear(true);
        host.content?.(1, null);
        return null;
      }
      const { near } = beside;
      bar = barBy(surface, beside, scale);
      const dock = DockWindow.handle();
      screen = dock ? monitorOf(dock).monitor : null;
      readBar();
      const look = surfaceLook();
      const own = surfacePaint(look);
      const across = bar.edge === "bottom" || bar.edge === "top";
      const lift = liftOf(across ? surface.height : surface.width, scale, look.dropAmount, near - Math.ceil(waveReach() * scale));
      paints = { fill: parsePaint(own.background), border: parsePaint(own.border), radius: look.radius, lift };
      pace = dropPace(look, Math.sqrt(surface.width * surface.height) / scale);
      // To the bar's body, and into it as far as the silhouette reaches into it; on the other side, as far as the body lifts.
      reach = {
        near: Math.max(0, Math.round(near - Math.round(MARGIN * scale))) + Math.ceil(INTO_BAR * scale),
        far: Math.ceil(lift),
      };
      crossing = true;
      setPadding(bar.edge, reach.near / scale, reach.far / scale);
      motion.set(0);
      try {
        ctx = host.handle()?.canvas(id).getContext("2d") ?? null;
      } catch {
        // Its layer is not mounted yet (the view has not drawn since the look turned to the drop): this once it only fades in.
        ctx = null;
      }
      drawn = null;
      drawnKey = "";
      surfaceOpacity.value = 0;
      layerOpacity.value = 1;
      host.content?.(0, null);
      return reach.near;
    },
    /** Heads open (`open`) or closed from where it is; `done` once it rests closed (not when it turned around first). */
    go(open: boolean, done?: () => void) {
      // A close from rest reads the bar again where the surface is now (it may have moved while open, the
      // app in front may have changed its colour): nothing of the drop is drawn over it then.
      if (!open && !loop && bar && motion.at >= 1) {
        const surface = host.surface();
        const scale = host.scale();
        const beside = surface && barBeside(surface, scale);
        if (surface && beside) {
          const next = barBy(surface, beside, scale);
          const same = next.rect && bar.rect && (Object.keys(next.rect) as (keyof Rect)[]).every((k) => next.rect![k] === bar!.rect![k]);
          bar = same ? { ...next, row: bar.row } : next;
        }
        readBar();
      }
      if (!open && (reach.near || reach.far)) setCrossing(true);
      motion.turn(open, pace);
      ended = open ? null : (done ?? null);
      if (loop) return;
      const handle = host.handle();
      if (!handle) return;
      const mine = ++turns;
      loop = mine;
      last = null;
      handle.requestAnimationFrame(step(mine));
    },
    /** About how long until it rests open (ms). */
    leftMs: () => motion.leftMs(pace),
    /** Stops where it is. */
    pause() {
      loop = 0;
      last = null;
      ended = null;
    },
    /** Put away (its window hides): nothing drawn, the canvas's pixels let go. */
    reset() {
      loop = 0;
      last = null;
      ended = null;
      crossing = false;
      motion.set(0);
      place(AT_REST);
      clear();
      if (ctx && (ctx.width > 1 || ctx.height > 1)) {
        ctx.resize(1, 1);
        // A resize alone sends nothing: the bitmap goes with the next list.
        ctx.clearRect(0, 0, 1, 1);
      }
    },
  };
}

export type Drop = ReturnType<typeof createDrop>;

/** The silhouette under a popup's surface: a canvas over its whole window, drawn without rendering. */
const DropLayer = memo((props: { drop: Drop }) => (
  <View style={{ position: "absolute", left: 0, top: 0, width: props.drop.layerWidth, height: props.drop.layerHeight, opacity: props.drop.layerOpacity, pointerEvents: "none" }}>
    <canvas id={props.drop.id} width={1} height={1} style={{ width: "100%", height: "100%" }} />
  </View>
));

/**
 * What a popup window's view adds for `drop` while openings drop (dropsNow), read as it renders:
 * its frame's padding (`frame`, over popupFrame), the silhouette under its surface (`layer`, first in
 * the window) and its surface's opacity, transform and paints (`surface`, spread into its style after
 * popupSurface's; for a node holding the surface, without its fill, border and shadow, which `dress`
 * gives the surface inside); with the drop off, the window as it was.
 */
export function dropView(drop: Drop) {
  const on = () => dropsNow(surfaceLook(), viewport().reducedMotion);
  const dress = (): Reactive<Style> => {
    if (!on()) return {};
    const own = surfacePaint(lookNow());
    drop.shadowIs(surfaceShadow());
    drop.paintIs({ fill: own.background, border: own.border });
    return { background: drop.surfaceFill, borderColor: drop.surfaceBorder, boxShadow: drop.surfaceShadow };
  };
  return {
    frame: (): Reactive<Style> => (on() ? { ...popupFrame, padding: drop.padding } : popupFrame),
    layer: () => (on() ? <DropLayer drop={drop} /> : null),
    surface: (dressed = true): Reactive<Style> => (on() ? { opacity: drop.surfaceOpacity, transform: drop.surfaceTransform, ...(dressed ? dress() : {}) } : {}),
    dress,
  };
}
