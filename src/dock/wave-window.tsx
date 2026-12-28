import { ImageData, batch, signal, store, setWindowPeek, type AppHandle, type ElementHandle, type Gradient, type Signal, type Transform } from "@tarve/core";
import { config, followsAppColor, glassBar, onConfigSaved, pearlBar, reservesSpace, waveBar, waveHeight } from "../config";
import { blurred, raster, type Raster } from "../glass/crystal";
import { layoutAnswered } from "../glass/glass-window";
import { fadePearlRim, pearlLineAt } from "../glass/pearl";
import { GLASS_BAR, glassEdge, glassOverApps, glassUi, onGlassEdge, pearlOverApps, rimDepth, type EdgeColour, type EdgeRow } from "../glass/state";
import { barBlurs, barOpacity, glassPictureOpacity } from "../menu/popup";
import { motionMs, stillMotion } from "../motion";
import { wallpaperPixels } from "../native/desktop-picture";
import { refreshRateAt } from "../native/color-picker";
import { blendsLinearAt } from "../native/colour-mode";
import { DockWindow, cloak } from "../native/dock-window";
import { LayeredWindow } from "../native/layered-window";
import { onShellEvent, onWatchChange, SPI_SETDESKWALLPAPER, SPI_SETWORKAREA } from "../native/shell-events";
import { lastRefresh, monitorOf, screenPicture, windowRect, type Rect } from "../native/win32";
import { surfaceLook } from "../panels/options";
import { dockCovered, onDockCoveredChange } from "../services/poller";
import { dockEdge } from "../services/taskbar-prefs";
import { acrylicTint, barOverlapPx, channels, dockBackground, ui } from "../theme";
import { POINTER_REACH, POOL_AT, POOL_DEEP, POOL_MID, pointerLightColour, pointerLightShows } from "../widgets/lights";
import { appDrag } from "../widgets/builtin/apps/drag-state";
import { iconsGrown, waveCrest } from "../widgets/magnify";
import { autoHideMs } from "./auto-hide";
import { layOver, light as lightOf, shown as valueOf } from "./blend";
import { ENTRANCE_MS, dockUi } from "./state";
import { Wave, crestTop, type WaveSettings, type WaveSpan } from "./wave";
import { LEAVES_EDGE, outOfBar, paintCrest, type Detail, type Edge, type Under } from "./wave-paint";

/**
 * The crest the pointer raises on the bar's edge (config.barEdge "wave", dock/wave.ts), in a window of
 * its own right behind the dock's: a dock window reaching over the app would take the clicks meant for
 * it, and the pointer goes through this one. While a crest stands the window lies along all of the
 * dock's window (LayeredWindow), still; at each refresh it is drawn again only where the crest moved.
 * At rest there is none.
 *
 * The crest is the bar going on past its edge: each of its columns in the colours of the bar's own row
 * just inside its rim there (its background, the glass picture's row, the pearl's colours) with the grain of its glass, over what
 * the bar lets through (the app's colour it is painted in, the desktop's wallpaper with its space kept, as it lies inside the bar;
 * over apps what the screen shows through the bar, readThrough). What the dock draws along that
 * edge keeps clear of the crest (crestCut): the strip painted around a floating bar leaves this window
 * all of its side of the bar while a crest stands, which paints it there, so no frame of the one ever
 * waits for the other; the bar's rim goes into the crest as it rises.
 */
const TITLE = "WindowsBar Wave";

let dock: AppHandle | undefined;
let window: LayeredWindow | null = null;

/** The bar as the crest stands on it: logical px of the dock's window unless named otherwise. */
interface Place {
  edge: Edge;
  scale: number;
  /** The dock window's corner on the screen, device px. */
  origin: { x: number; y: number };
  /** The bar's box in the dock window. */
  bar: { x: number; y: number; w: number; h: number };
  /** The bar along its edge, and its rounded ends. */
  span: WaveSpan;
  /** Across the edge: where the crest stands, `over` px past the bar's body (the app's colour it paints there). */
  line: number;
  over: number;
  /** Device px of the crest's window past that line, and into the bar under it: the glass picture's rim, where it lies in the glass window below. */
  room: number;
  inside: number;
  /** Device px of the dock's window along the edge, all of which the crest's window lies along. */
  length: number;
  /** Device px of strip past the line the dock leaves out while a crest stands, which this window paints (Dock.tsx); 0 with none. */
  ground: number;
}
let place: Place | null = null;

const settingsNow = (): WaveSettings => ({
  height: waveHeight(),
  ...waveCrest(),
  // The look's "none" (Panels page) moves nothing either.
  still: stillMotion() || surfaceLook().motion === "none",
});
let made: Wave | undefined;
/** The bar's crest; made at its first use: its settings read modules a cycle of imports may not have run yet. */
const theWave = () => (made ??= new Wave(settingsNow()));

const vertical = (edge: Edge) => edge === "left" || edge === "right";
/** Which way out of the bar the crest rises, across: 1 towards larger coordinates. */
const outward = (edge: Edge) => (edge === "bottom" || edge === "right" ? -1 : 1);

/** Logical px past the bar's body the crest stands on: the full bar painted in the app's colour paints over the app above too. */
const waveOver = (painted = tinted()) => (painted && !glassBar() && dockEdge() === "bottom" ? barOverlapPx() : 0);

/** Logical px past the bar's body the crest reaches at its height, its overshoot and the app's colour the bar may come to paint there included; 0 with a straight edge. */
export const waveReach = () => (waveBar() ? waveOver(takesApp()) + crestTop(settingsNow()) : 0);

// ---------- what the dock keeps clear of the crest ----------

/**
 * A gradient along the edge, `stops` at 0–1 of it. An object, not text: Tarve 0.17.1 paints a gradient
 * given as text through a signal black (docs/tarve-gaps.md).
 */
const along = (stops: { color: string; offset: number }[], down = false): Gradient => ({ type: "linear", angle: down ? 180 : 90, stops });
const CLEAR_LINE = along([{ color: "rgba(0,0,0,0)", offset: 0 }, { color: "rgba(0,0,0,0)", offset: 1 }]);

/**
 * Where the crest stands, for what the dock draws along the bar's edge: `shown.up` while it does, and
 * `shown.hole`, logical px of the strip painted around a floating bar it leaves out from its inner side
 * then (this window paints them, Place.ground); `light`, the pointer's light along the bar's outer px,
 * which goes into the crest (follow).
 */
export const crestCut = {
  shown: store({ up: false, hole: 0 }),
  light: { colour: "", reach: 0, background: signal(CLEAR_LINE), cut: false } as EdgeLine,
  /** Where along the bar the crest is (bar px), and how strong the pointer's light is cast on it and beside it. */
  at: signal<Transform>({ x: 0 }),
  glow: signal(0),
  /** Over the bar's hairline where the crest has raised it out of its row: the row inside it, as a box RIM_REACH px either side of the crest. */
  rim: { background: signal(CLEAR_LINE), at: signal<Transform>({ x: 0 }) },
};
/** Logical px either side of its middle the crest takes of the bar's hairline at most: the widest crest (config.ts WAVE_WIDTH) leaning, on the tallest bar. */
export const RIM_REACH = 512;

/** The crest moves: the bar's edge stays straight with Windows' animations off and with the look's "none". */
export const waveLive = () => waveBar() && !settingsNow().still;

/** A pool of light along the bar's edge (widgets/lights.tsx Pool): its colour at its middle, how far it reaches, where its middle is across its box (0–1), and its opacity. */
interface PoolLight {
  colour: string;
  reach: number;
  centre: number;
  shown: number;
  /** The sliding plate it lies on. */
  plate?: string;
}

/** A node of the dock the crest takes something from: where it is in the window (logical px, measured again while the crest moves), and what for. */
interface EdgeNode {
  handle: ElementHandle | null;
  x: number;
  y: number;
  width: number;
  asking: boolean;
  line?: EdgeLine;
  pool?: PoolLight;
  /** How strong the pool shows now, on its way to `pool.shown`. */
  shown: number;
}
const edgeNodes = new Map<string, EdgeNode>();

/** The plates the lights of the app in front lie on (widgets/ui.tsx SlidingPlate), by id: how much of each shows, and until when it is on its way, ms. */
const plates = new Map<string, { shown: number; to: number; until: number }>();
/** How much of plate `id` shows; all of one that is no sliding plate. */
const plateShown = (id: string | undefined) => (id === undefined ? 1 : (plates.get(id)?.shown ?? 1));
const PLATE_FADE_MS = 120;
const POOL_FADE_MS = 300;

/** Plate `id` starts on its way, which takes `ms`, to where it is shown or not: a crest at rest takes its lights along. */
export function plateGoes(id: string, shown: boolean, ms: number) {
  const to = shown ? 1 : 0;
  plates.set(id, { shown: crestCut.shown.up ? (plates.get(id)?.shown ?? to) : to, to, until: performance.now() + ms });
  if (crestCut.shown.up) wake();
}

/** `v` on its way to `to` for `dt` s, about as an easeOut of `ms`: most of the way in a third of its time. */
function fade(v: number, to: number, ms: number, dt: number) {
  const next = to + (v - to) * Math.exp((-3 * dt * 1000) / ms);
  return Math.abs(to - next) < 0.004 ? to : next;
}

/** Moves the lights the crest goes on in on by `dt` s; true while they still change, or lie on a plate on its way. */
function stepLights(dt: number) {
  let changing = false;
  for (const plate of plates.values()) {
    plate.shown = fade(plate.shown, plate.to, PLATE_FADE_MS, dt);
    changing ||= plate.shown !== plate.to || performance.now() < plate.until;
  }
  for (const node of edgeNodes.values()) {
    if (!node.pool || node.shown === node.pool.shown) continue;
    node.shown = fade(node.shown, node.pool.shown, POOL_FADE_MS, dt);
    changing = true;
  }
  return changing;
}

function edgeNode(key: string, fill: (node: EdgeNode) => void) {
  let node = edgeNodes.get(key);
  if (!node) edgeNodes.set(key, (node = { handle: null, x: 0, y: 0, width: 0, asking: false, shown: 1 }));
  fill(node);
  const mine = node;
  return (handle: ElementHandle | null) => {
    mine.handle = handle;
    if (handle) return measure(mine);
    // Rendered again, it is given its handle back at once.
    queueMicrotask(() => {
      if (mine.handle || edgeNodes.get(key) !== mine) return;
      edgeNodes.delete(key);
      if (crestCut.shown.up) wake();
    });
  };
}

function measure(node: EdgeNode) {
  if (node.asking || !node.handle) return;
  node.asking = true;
  node.handle
    .measureAsync()
    .then((box) => {
      if (!box) return;
      const moved = Math.abs(box.x - node.x) + Math.abs(box.width - node.width) > 0.05;
      Object.assign(node, { x: box.x, y: box.y, width: box.width });
      // A plate still on its way to another icon under a crest that stands: its lights go with it.
      if (moved && crestCut.shown.up) wake();
    })
    .catch(() => {})
    .finally(() => (node.asking = false));
}

/** A light along the bar's outer px: `colour` at its middle, none `reach` logical px to either side; its background as the dock draws it, and whether a crest takes some of it there. */
interface EdgeLine {
  colour: string;
  reach: number;
  background: Signal<Gradient>;
  cut: boolean;
  /** The sliding plate it lies on. */
  plate?: string;
}

/** Such a light in the middle of the node `ref` is given, on the sliding plate `plate` if on one, which goes into the crest where that stands; `key` names the node. */
export function edgeLine(key: string, colour: string, reach: number, plate?: string) {
  let line!: EdgeLine;
  const ref = edgeNode(key, (node) => (line = node.line ??= { colour, reach, background: signal(lineBackground(colour, reach)), cut: false, plate }));
  if (line.colour !== colour || line.reach !== reach) {
    Object.assign(line, { colour, reach });
    // Not while the view renders; a crest that stands follows it from its next frame on.
    const changed = line;
    queueMicrotask(() => {
      changed.background.value = lineBackground(colour, reach);
      if (crestCut.shown.up) wake();
    });
  }
  return { ref, background: line.background };
}

/** Logical px between the points a light along the edge follows the crest's foot at. */
const LINE_STEP = 3;

/** A light along the edge as a gradient over its `2 * reach` px; under a crest, `kept` of it (0–1) at x px from its middle, between `from` and `to`. */
function lineBackground(colour: string, reach: number, crest?: { from: number; to: number; kept: (x: number) => number }) {
  const [r, g, b, a] = channels(colour) ?? [0, 0, 0, 0];
  let stops: [number, number][] = [[-reach, 1], [0, 1], [reach, 1]];
  const from = Math.max(-reach, crest?.from ?? reach);
  const to = Math.min(reach, crest?.to ?? -reach);
  if (crest && to > from) {
    const under: [number, number][] = [];
    const n = Math.ceil((to - from) / LINE_STEP);
    for (let i = 0; i <= n; i++) {
      const x = from + ((to - from) * i) / n;
      const kept = crest.kept(x);
      // Where all of it is gone, the first and the last point tell so.
      if (!kept && under.length > 1 && !under.at(-1)![1] && !under.at(-2)![1]) under.pop();
      under.push([x, kept]);
    }
    stops = [...stops.filter(([x]) => x < from), ...under, ...stops.filter(([x]) => x > to)];
  }
  return along(stops.map(([x, kept]) => ({ color: `rgba(${r},${g},${b},${(a * kept * (1 - Math.abs(x) / reach)).toFixed(4)})`, offset: (x + reach) / (2 * reach) })));
}

/** Names a pool of light along the bar's edge, which the crest goes on in. What it returns goes on its node, as its ref. */
export function edgePool(key: string, pool: PoolLight) {
  return edgeNode(key, (node) => {
    const was = node.pool;
    node.pool = pool;
    if (!was || !crestCut.shown.up) node.shown = pool.shown;
    else if (was.shown !== pool.shown) wake();
  });
}

/** Device px of a light's line along the edge. */
const lineDepth = (scale: number) => Math.max(1, Math.round(scale));

/** The dock's drawing follows the crest as it stands now over `[from, to]` (logical, along the dock window); the bar's picture is shown at `picture`. */
function follow(at: Place, from: number, to: number, picture: number) {
  const wave = theWave();
  const { bar, edge, span, scale } = at;
  const start = vertical(edge) ? bar.y : bar.x;
  crestCut.at.value = { x: Math.round((wave.crest.at - start) * 100) / 100 };
  // The lights along the bar's top px (widgets/lights.tsx): the dock draws what of each the crest has not raised out of that row, this window the rest (wave-paint.ts).
  if (edge === "bottom") {
    const thick = lineDepth(scale) / scale;
    const followed = (line: EdgeLine, centre: number) => {
      const over = from < centre + line.reach && to > centre - line.reach;
      if (!over && !line.cut) return;
      line.cut = over;
      line.background.value = lineBackground(line.colour, line.reach, { from: from - centre, to: to - centre, kept: (x) => Math.max(0, 1 - wave.heightAt(centre + x, span) / thick) });
    };
    const light = pointerLightColour();
    if (light) followed(Object.assign(crestCut.light, { colour: light, reach: POINTER_REACH }), wave.crest.at);
    for (const node of edgeNodes.values()) if (node.line && node.handle) followed(node.line, node.x + node.width / 2);
  } else {
    // Along the screen's edge, away from the crest: whole.
    const light = pointerLightColour();
    if (light && (crestCut.light.cut || crestCut.light.colour !== light)) {
      Object.assign(crestCut.light, { colour: light, reach: POINTER_REACH, cut: false });
      crestCut.light.background.value = lineBackground(light, POINTER_REACH);
    }
  }
  if (rimCovered(picture)) return coverRim(at, from, to);
  const [c0, c1] = takeRim(at, from, to);
  fadeRims(c0, c1);
  if (pearlBar()) fadePearlRim({ line: taken, band: bandTaken });
}

// ---------- the rim the dock draws, under the crest ----------

/** Logical px high the crest takes all of the pearl's coloured edge under it, inside its line. */
const FADE = 4;

/** Where in the rim's px (`rgba`) the hairline is `k` device px along the bar: its outermost row, or down a side edge its outermost column. */
function hairlineIn(rim: EdgeRow, edge: Edge) {
  const across = rim.width < rim.height;
  const outermost = edge === "bottom" || edge === "right" ? 0 : (across ? rim.width : rim.height) - 1;
  const [length, step, first] = across ? [rim.height, rim.width, outermost] : [rim.width, 1, outermost * rim.width];
  return (k: number) => (Math.max(0, Math.min(length - 1, k)) * step + first) * 4;
}

/**
 * The line the glass has along its edge (glass/crystal.ts), with the pearl's colours and its own line
 * over it, `k` device px along the bar, its picture shown at `picture`: premultiplied, into `out`. It
 * goes on along the crest's outline, and leaves the bar's edge as the crest rises out of it. Null where the bar has none.
 */
function hairlineOf(picture: number, edge: Edge) {
  const rim = picture && glassBar() ? glassEdge.rim : null;
  if (!rim) return null;
  const at = hairlineIn(rim, edge);
  const length = Math.max(rim.width, rim.height);
  const pearl = pearlBar() ? barOpacity() : 0;
  const own = [0, 0, 0, 0];
  return (k: number, out: number[]) => {
    const p = at(k);
    for (let c = 0; c < 4; c++) out[c] = rim.rgba[p + c]! * picture;
    if (!pearl) return;
    const over = (r: number, g: number, b: number, a: number) => {
      for (let c = 0; c < 4; c++) out[c] = (c < 3 ? [r, g, b][c]! : 255) * a + out[c]! * (1 - a);
    };
    if (glassEdge.pearl.length) {
      const [r, g, b, a] = colourAlong(glassEdge.pearl, (k + 0.5) / length);
      over(r, g, b, a * pearl);
    }
    if (pearlLineAt(k, own)) over(own[0]!, own[1]!, own[2]!, (own[3]! / 255) * pearl);
  };
}

/** The hairline's colour `k` device px along the bar, as the bar shows it (alpha 0–1), which a drop's outline goes on in (menu/drop.tsx); null where it has none. */
export function barHairline(k: number): RGBA | null {
  const line = hairlineOf(glassUi.refracting ? barOpacity() : glassUi.rims ? glassPictureOpacity(barBlurs()) : 0, dockEdge());
  if (!line) return null;
  const out = [0, 0, 0, 0];
  line(Math.round(k), out);
  const alpha = out[3]! / 255;
  return alpha ? [out[0]! / alpha, out[1]! / alpha, out[2]! / alpha, alpha] : null;
}

/** Covers the hairline, as the dock draws it, with the picture's row inside it, by how much of it the crest has raised out of its row. The picture itself stays as it is: sent again at each frame, it cost its upload. */
function coverRim(at: Place, from: number, to: number) {
  const row = glassEdge.picture;
  if (!glassUi.rims || !row) return;
  const wave = theWave();
  const { scale, edge, bar, span } = at;
  const start = vertical(edge) ? bar.y : bar.x;
  const centre = wave.crest.at;
  const [a, b] = [Math.max(from, centre - RIM_REACH), Math.min(to, centre + RIM_REACH)];
  const n = Math.max(1, Math.ceil((b - a) / LINE_STEP));
  const thick = lineDepth(scale) / scale;
  const stops: { color: string; offset: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const x = a + ((b - a) * i) / n;
    const share = Math.min(1, wave.heightAt(x, span) / thick);
    // Where it covers all of it, the row's colours change slowly.
    if (share >= 1 && i % 4) continue;
    const p = Math.max(0, Math.min(row.rgba.length / 4 - 1, Math.floor((x - start) * scale))) * 4;
    stops.push({ color: `rgba(${row.rgba[p]},${row.rgba[p + 1]},${row.rgba[p + 2]},${share.toFixed(3)})`, offset: (x - centre + RIM_REACH) / (2 * RIM_REACH) });
  }
  const moved = Math.round((centre - start) * 100) / 100;
  crestCut.rim.at.value = vertical(edge) ? { y: moved } : { x: moved };
  crestCut.rim.background.value = along(stops, vertical(edge));
}

/** The full bar's hairline, one even row, is covered where it is raised (coverRim): the bar's picture shown whole hides what the cover lies over. Seen through, or a body's rim, it goes px by px (fadeRims). */
export const rimCovered = (picture: number) => config.mode === "full" && glassBar() && !pearlBar() && picture >= 0.999;
const rimFade = (scale: number) => lineDepth(scale) / scale;

/** How much of the rim under a crest `h` logical px high is taken, 0–1: smoothly from its foot, all of it at `fade`. */
const rimTaken = (h: number, fade: number) => {
  const s = Math.max(0, Math.min(1, h / fade));
  return s * s * (3 - 2 * s);
};

/** How much of the rim the crest has taken at each device px along the bar, as the dock draws it now, and the px that is more than none at. */
let taken = new Float32Array(0);
/** The same of the pearl's coloured edge inside its line. */
let bandTaken = new Float32Array(0);
let takenAt: [number, number] = [0, 0];

/** Sets `taken` from the crest over `[from, to]` (logical, along the dock window); the px along the bar it changed at. */
function takeRim(at: Place, from: number, to: number): [number, number] {
  const wave = theWave();
  const across = vertical(at.edge);
  const start = Math.round((across ? at.bar.y : at.bar.x) * at.scale);
  const length = Math.max(1, Math.round((across ? at.bar.h : at.bar.w) * at.scale));
  if (taken.length !== length) {
    taken = new Float32Array(length);
    bandTaken = new Float32Array(length);
    takenAt = [0, length];
  }
  const a = Math.max(0, Math.min(length, Math.floor(from * at.scale) - start));
  const b = Math.max(a, Math.min(length, Math.ceil(to * at.scale) - start));
  const changed: [number, number] = [Math.min(a, takenAt[0]), Math.max(b, takenAt[1])];
  const fade = rimFade(at.scale);
  for (let k = changed[0]; k < changed[1]; k++) {
    const h = k >= a && k < b ? wave.heightAt((start + k + 0.5) / at.scale, at.span) : 0;
    taken[k] = rimTaken(h, fade);
    bandTaken[k] = rimTaken(h, FADE);
  }
  takenAt = [a, b];
  return changed;
}

/**
 * The glass picture's rim along the bar's inner edge as the dock draws it while a crest stands, each px
 * of it going into the picture's row inside it as the crest takes it (Dock.tsx RimsAroundCrest), drawn
 * again at the dock's frames (`n`). Straight alpha, for a canvas.
 */
export const crestRims = store({ n: 0 });
let rimPicture: ImageData | null = null;
let rimFrom: EdgeRow | null = null;
export const crestRimPicture = () => rimPicture;

/** Draws the rim again at px `c0` to `c1` along the bar; at all of them for a new picture. */
function fadeRims(c0: number, c1: number) {
  const rim = glassEdge.rim;
  const row = glassEdge.picture;
  if (!glassBar() || !glassUi.rims || !rim || !row) {
    if (rimPicture) crestRims.n++;
    rimPicture = rimFrom = null;
    return;
  }
  const across = rim.width < rim.height;
  const length = across ? rim.height : rim.width;
  const depth = across ? rim.width : rim.height;
  if (!rimPicture || rimFrom !== rim) {
    rimPicture = new ImageData(rim.width, rim.height);
    rimFrom = rim;
    [c0, c1] = [0, length];
  }
  const data = rimPicture.data;
  for (let k = Math.max(0, c0); k < Math.min(length, c1, taken.length); k++) {
    const f = taken[k]!;
    const q = k * 4;
    for (let j = 0; j < depth; j++) {
      const p = (across ? k * depth + j : j * length + k) * 4;
      const a = rim.rgba[p + 3]! + (row.rgba[q + 3]! - rim.rgba[p + 3]!) * f;
      for (let c = 0; c < 3; c++) data[p + c] = a > 0 ? ((rim.rgba[p + c]! + (row.rgba[q + c]! - rim.rgba[p + c]!) * f) * 255) / a : 0;
      data[p + 3] = a;
    }
  }
  crestRims.n++;
}

/** The dock's strip as it lays it out (Dock.tsx): the box it is drawn in, the hole left out of it, and the window it fills. */
export const STRIP_BOX = "wave-strip";
export const STRIP_FULL = "wave-strip-full";

const frame = (d: AppHandle) => new Promise<void>((done) => d.requestAnimationFrame(() => done()));

/** Done once what the dock laid out is on the screen: drawn in the frame that starts next, which is shown by the start of the one after it. */
async function onScreen(d: AppHandle) {
  for (let i = 0; i < 3; i++) await frame(d);
}

/** Done once the screen shows the dock's strip leaving out `hole` logical px, or the strip gone; `still`: whether it is still waited for. */
async function stripShows(hole: number, still: () => boolean) {
  const d = dock!;
  while (still()) {
    const boxes = await layoutAnswered(d, [STRIP_BOX, STRIP_FULL], d);
    const [box, full] = [boxes?.[STRIP_BOX], boxes?.[STRIP_FULL]];
    if (!box || !full || Math.abs((vertical(dockEdge()) ? full.borderWidth - box.borderWidth : full.borderHeight - box.borderHeight) - hole) < 0.5) break;
    await frame(d);
  }
  await onScreen(d);
  return still();
}

/** The dock draws as with a straight edge again. */
function uncut() {
  if (!crestCut.shown.up) return;
  batch(() => {
    Object.assign(crestCut.shown, { up: false, hole: 0 });
    crestCut.glow.value = glow.v = 0;
    crestCut.rim.background.value = CLEAR_LINE;
    for (const { line } of edgeNodes.values()) if (line?.cut) Object.assign(line, { cut: false }).background.value = lineBackground(line.colour, line.reach);
    if (rimPicture) crestRims.n++;
  });
  rimPicture = rimFrom = null;
  taken = new Float32Array(0);
  fadePearlRim(null);
}

/** The crest's end under way (endCrest), which a crest standing again before it is done calls off. */
let ending = 0;
let endingNow = false;

/** The crest is down: the dock draws as with a straight edge, and once the screen shows that, the window, which paints the strip meanwhile, goes; `now`: at once. */
function endCrest(now = false) {
  if (now || !dock) {
    ending++;
    endingNow = false;
    uncut();
    window?.hide();
    groundHeld = 0;
    return;
  }
  if (endingNow || (!crestCut.shown.up && !window?.shown)) return;
  const mine = ++ending;
  endingNow = true;
  const cut = crestCut.shown.hole > 0;
  uncut();
  const still = () => mine === ending;
  void (cut ? stripShows(0, still) : onScreen(dock).then(still)).then((ends) => {
    if (!ends) return;
    endingNow = false;
    window?.hide();
    groundHeld = 0;
  });
}

/** A crest stands again: an end under way is called off. */
function keepCrest() {
  if (!endingNow) return;
  ending++;
  endingNow = false;
}

// ---------- the bar's colours ----------

type RGBA = [number, number, number, number];
const premultiplied = (color: string | null, alpha = 1): RGBA => {
  const c = color ? channels(color) : null;
  const a = c ? Math.max(0, Math.min(1, c[3] * alpha)) : 0;
  return c ? [c[0] * a, c[1] * a, c[2] * a, 255 * a] : [0, 0, 0, 0];
};

/** The full bar takes the colour of the app in front (Dock.tsx tintedBar), and is painted in one now; a floating bar's strip painted so (Dock.tsx strip). */
const takesApp = () => config.mode === "full" && reservesSpace() && followsAppColor();
const tinted = () => takesApp() && !!tint.base;
const strip = () => config.mode !== "full" && reservesSpace() && config.stripFollowsApp;
/** The strip is painted, and left out past the bar's edge while a crest stands (Place.ground). */
const holed = () => strip() && !!tint.base;

/**
 * The colour the dock paints the app's colour in, and its change wiping in (Dock.tsx Sweep): `base`
 * until `until`, `next` coming in from past the bar's edge in a band `total` px deep, solid but for its
 * soft front `feather` px deep.
 */
const tint = { base: null as string | null, next: null as string | null, from: 0, until: 0, total: 1, feather: 1 };

/** Told by the dock: its strip shows `base`, and `next` wipes in over it in `ms` (none: at once), the band `height` + `feather` px deep. */
export function waveColour(base: string | null, next: string | null, ms: number, feather: number, height: number) {
  const now = performance.now();
  const was = [holed(), tinted()].join();
  Object.assign(tint, { base, next, from: now, until: base && next && base !== next ? now + ms : 0, total: height + feather, feather });
  // The strip this window paints takes it too.
  afresh = true;
  wake();
  if ([holed(), tinted()].join() !== was) refreshWave();
}

/** The app's colour at `out` logical px past the crest's line at `time`, premultiplied; the band starts `start` px past that line. */
function tintAt(out: number, time: number, start: number): RGBA {
  const base = premultiplied(tint.base);
  if (!tint.until || !tint.next) return base;
  const t = Math.max(0, Math.min(1, (time - tint.from) / (tint.until - tint.from)));
  // Tarve's easeInOut, as the dock's band runs.
  const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  // Px into the band from its solid end; it slides in towards the bar from `total` past its start.
  const into = -out - start + tint.total * (1 - eased);
  const share = into < 0 || into > tint.total ? 0 : into <= tint.total - tint.feather ? 1 : (tint.total - into) / tint.feather;
  const next = premultiplied(tint.next);
  return base.map((v, c) => v + (next[c]! - v) * share) as RGBA;
}

/** The bar's own layers, as the dock draws them (Dock.tsx, the bar's style). */
function layersNow() {
  const glass = glassBar();
  const blur = barBlurs();
  const opacity = barOpacity(blur);
  // The glass picture is the bar, or the dock's picture made for the app's colour lies over that colour.
  const covered = glass && (glassUi.refracting || !!glassUi.strip);
  const painted = tinted() && !(glass && !glassUi.strip);
  const background = covered || painted ? null : glass ? (pearlBar() ? pearlOverApps(blur, opacity) : glassOverApps(opacity)) : blur ? acrylicTint(config.opacity) : dockBackground(config.opacity);
  const picture = glass && glassEdge.picture ? (glassUi.refracting ? barOpacity() : glassUi.rims ? glassPictureOpacity(blur) : 0) : 0;
  return { background, blur, picture, pearl: pearlBar() ? barOpacity() : 0, painted };
}

/** The bar's colours at each device px along it, and its glass's grain past its edge, made again when what they are made of changes. */
let tops = { key: "", colours: new Float32Array(0), detail: null as Omit<Detail, "from"> | null };

/** The grain of the glass `row` is of, kept apart from `tops`: the pearl's colours flow over the same glass at each of its frames. */
let grain = { of: null as EdgeRow | null, rows: 0, px: null as Int16Array | null };
function grainOf(row: EdgeRow, rows: number) {
  if (grain.of !== row || grain.rows !== rows) grain = { of: row, rows, px: glassEdge.detail?.(rows) ?? null };
  return grain.px;
}

function topColours(at: Place, layers: ReturnType<typeof layersNow>) {
  const length = Math.round((vertical(at.edge) ? at.bar.h : at.bar.w) * at.scale);
  const row = glassEdge.picture;
  const pearl = glassEdge.pearl;
  const rows = Math.ceil(crestTop(theWave().settings) * at.scale) + 2;
  const key = JSON.stringify([length, rows, layers.background, layers.picture, layers.pearl, row?.cacheKey ?? "", pearl.length && pearl]);
  if (key === tops.key) return tops;
  const colours = new Float32Array(length * 4);
  const px = row && layers.picture ? grainOf(row, rows) : null;
  const along = row ? row.rgba.length / 4 : 0;
  const detail = px && { px, length: along, rows: px.length / 4 / along, share: new Float32Array(along).fill(layers.picture) };
  const ground = premultiplied(layers.background);
  const over = (i: number, r: number, g: number, b: number, a: number) => {
    const keep = 1 - a / 255;
    colours[i] = r + colours[i]! * keep;
    colours[i + 1] = g + colours[i + 1]! * keep;
    colours[i + 2] = b + colours[i + 2]! * keep;
    colours[i + 3] = a + colours[i + 3]! * keep;
  };
  for (let k = 0; k < length; k++) {
    const i = k * 4;
    colours.set(ground, i);
    if (row && layers.picture) {
      const p = Math.min(k, row.rgba.length / 4 - 1) * 4;
      const s = layers.picture;
      over(i, row.rgba[p]! * s, row.rgba[p + 1]! * s, row.rgba[p + 2]! * s, row.rgba[p + 3]! * s);
    }
    if (pearl.length && layers.pearl) {
      const [r, g, b, a] = colourAlong(pearl, (k + 0.5) / length);
      const s = a * layers.pearl;
      over(i, r * s, g * s, b * s, 255 * s);
      if (detail && k < along) detail.share[k] = layers.picture * (1 - s);
    }
  }
  tops = { key, colours, detail };
  return tops;
}

/** The colour at `offset` (0–1) along `stops`. */
function colourAlong(stops: EdgeColour[], offset: number): RGBA {
  let i = 0;
  while (i < stops.length - 1 && stops[i + 1]![0] < offset) i++;
  const [a, ca] = stops[i]!;
  const [b, cb] = stops[Math.min(stops.length - 1, i + 1)]!;
  const t = b > a ? Math.max(0, Math.min(1, (offset - a) / (b - a))) : 0;
  return [0, 1, 2, 3].map((c) => ca[c]! + (cb[c]! - ca[c]!) * t) as RGBA;
}

// ---------- what lies under the crest ----------

/** About the radius of Windows' acrylic blur, in logical px. */
const ACRYLIC_BLUR = 24;

/** The desktop's wallpaper behind the bar along its edge, taken along past it (outOfBar), and that of it blurred as acrylic blurs it (in light where Windows blends in it): there the bar shows it, its space kept. */
let wall: { rect: Rect; sharp: Raster; blurred: Raster | null } | null = null;
let wallFor = "";

/** `r` cut to `deep` px from its `edge` in. */
function stripOf(r: Raster, edge: Edge, deep: number): Raster {
  if (vertical(edge)) {
    if (r.width <= deep) return r;
    const out = raster(deep, r.height);
    const x = edge === "left" ? r.width - deep : 0;
    for (let y = 0; y < r.height; y++) out.data.set(r.data.subarray((y * r.width + x) * 4, (y * r.width + x + deep) * 4), y * deep * 4);
    return out;
  }
  if (r.height <= deep) return r;
  const y = edge === "top" ? r.height - deep : 0;
  return { width: r.width, height: deep, data: r.data.slice(y * r.width * 4, (y + deep) * r.width * 4) };
}

/** Reads it in `inner`, on the screen: along the bar's `edge` inside it, as deep as the crest goes out; blurred, with the rest of the bar's `thick` px, which the blur brings up to its edge. */
async function readWall(inner: Rect, edge: Edge, scale: number, thick: number) {
  const blur = barBlurs();
  const linear = screenLinear();
  const key = JSON.stringify([inner, edge, blur, blur && [thick, linear]]);
  if (key === wallFor) return;
  wallFor = key;
  const deep = vertical(edge) ? inner.right - inner.left : inner.bottom - inner.top;
  const all = { ...inner };
  const more = blur ? Math.max(0, thick - deep) : 0;
  if (edge === "bottom") all.bottom += more;
  else if (edge === "top") all.top -= more;
  else if (edge === "right") all.right += more;
  else all.left -= more;
  const read = await wallpaperPixels(all).catch(() => null);
  if (wallFor !== key) return;
  const rect = { ...inner };
  if (edge === "bottom") rect.top -= inner.bottom - inner.top;
  else if (edge === "right") rect.left -= inner.right - inner.left;
  wall = read && { rect, sharp: outOfBar(stripOf(read, edge, deep), edge), blurred: null };
  if (wall && blur) wall.blurred = outOfBar(stripOf(blurred(read!, Math.max(1, Math.round(ACRYLIC_BLUR * scale)), linear ? { into: lightOf, back: valueOf } : undefined), edge, deep), edge);
}

/** What a see-through bar that keeps no space lies over, by the dock window's px along it (4 a px), as the screen shows it through the bar; read as the pointer comes (readThrough). */
let through: Float32Array | null = null;
let throughRead = -Infinity;
let throughAsked = false;
/** While the pointer moves on, what lies behind the bar is read again this often, ms: each read has DWM copy the screen back. */
const THROUGH_MS = 300;
/** Px inside the bar's rim it is read over, clear of what the bar holds, and px either side it is taken over along it: its colour, not its text. */
const THROUGH_ROWS = 3;
const THROUGH_AROUND = 12;

/** Reads what shows through the bar at its edge: what the screen has there less the bar's own colours and lights. */
async function readThrough() {
  const at = place;
  if (!at || reservesSpace() || throughAsked || performance.now() - throughRead < THROUGH_MS) return;
  const { scale, edge, length } = at;
  const start = Math.round((vertical(edge) ? at.bar.y : at.bar.x) * scale);
  const end = start + Math.round((vertical(edge) ? at.bar.h : at.bar.w) * scale);
  const own = topColours(at, layersNow()).colours;
  if (own.length < 4 || own[(own.length >> 3) * 4 + 3]! >= 254.5) return;
  throughAsked = true;
  const depth = rimDepth(scale, config.mode === "full" && !pearlBar());
  const line = Math.round(at.line * scale) + (outward(edge) < 0 ? depth : -depth - THROUGH_ROWS);
  const [x, y] = [at.origin.x, at.origin.y];
  const rect = vertical(edge) ? { left: x + line, right: x + line + THROUGH_ROWS, top: y + start, bottom: y + end } : { top: y + line, bottom: y + line + THROUGH_ROWS, left: x + start, right: x + end };
  const seen = await screenPicture(rect).catch(() => null);
  throughAsked = false;
  throughRead = performance.now();
  if (!seen || at !== place) return;
  coloursAlong(at, own, start, end, start);
  const n = end - start;
  const sums = new Float64Array((n + 1) * 3);
  for (let i = 0; i < n; i++) {
    const keep = Math.max(0.02, 1 - colours[(start + i) * 4 + 3]! / 255);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < THROUGH_ROWS; k++) sum += seen.data[(vertical(edge) ? i * THROUGH_ROWS + k : k * n + i) * 4 + c]!;
      sums[(i + 1) * 3 + c] = sums[i * 3 + c]! + Math.max(0, Math.min(255, (sum / THROUGH_ROWS - colours[(start + i) * 4 + c]!) / keep));
    }
  }
  const got = new Float32Array(length * 4);
  const around = Math.round(THROUGH_AROUND * scale);
  for (let i = 0; i < n; i++) {
    const [a, b] = [Math.max(0, i - around), Math.min(n, i + around + 1)];
    for (let c = 0; c < 3; c++) got[(start + i) * 4 + c] = (sums[b * 3 + c]! - sums[a * 3 + c]!) / (b - a);
    got[(start + i) * 4 + 3] = 255;
  }
  through = got;
  wake();
}

function underNow(at: Place, layers: ReturnType<typeof layersNow>, time: number, across: number): Under {
  if (layers.painted || (strip() && tint.base)) {
    // The band of the wipe starts at the bar's edge, or at the strip's past a floating bar.
    const start = layers.painted ? 0 : -(config.bottomMargin + (at.edge === "bottom" ? barOverlapPx() : 0));
    if (!tint.until) return { kind: "flat", colour: tintAt(0, time, start) };
    const colours = new Float32Array(across * 4);
    for (let k = 0; k < across; k++) colours.set(tintAt((k - at.inside + 0.5) / at.scale, time, start), k * 4);
    return { kind: "across", colours };
  }
  const picture = wall && reservesSpace() ? (layers.blur ? wall.blurred : wall.sharp) : null;
  if (through && !reservesSpace() && through.length === at.length * 4) return { kind: "along", colours: through };
  if (!picture || !wall) return { kind: "none" };
  return { kind: "picture", rgba: picture.data, width: picture.width, height: picture.height, x: wall.rect.left, y: wall.rect.top };
}

// ---------- drawing ----------

let timer: ReturnType<typeof setTimeout> | undefined;
let last = 0;
/** By the window's px along it: the crest's heights, the light along its outline, and the bar's colours with and without the pools over them. */
let heights = new Float32Array(0);
let light = new Float32Array(0);
let colours = new Float32Array(0);
let bareColours = new Float32Array(0);
/** The pools by themselves where the dock draws them in its window over the bar's own (poolsApart); `colours` is without them then. */
let poolColours = new Float32Array(0);

/** The glass lies in a window of its own right behind the dock's, whose lights Windows lays over it. */
const poolsApart = () => glassBar() && glassUi.refracting;
/** Windows lays see-through windows over each other in linear light on the bar's display (native/colour-mode.ts), read anew as the display changes. */
let linearDisplay: { at: string; linear: boolean } | null = null;
/** Whether Windows lays the see-through px of a window on the bar's display in linear light, as told by the wave. */
export const screenLinear = () => !!linearDisplay?.linear;
/** So does it lay the bar over `under`: not over a colour the dock paints itself, in the same window. */
const laidLinear = (under: Under) => !!linearDisplay?.linear && (under.kind === "picture" || under.kind === "along");

/** How strong the pointer's light is cast (widgets/lights.tsx PointerLight), fading as the dock's fades it. */
const glow = { v: 0, to: 0 };
const GLOW_IN_MS = 220;
const GLOW_OUT_MS = 120;

/**
 * Draws the crest again where the pointer's light on it is to fade in or out with the pointer at rest
 * (a click puts the app under it in front, whose own light is there then). Read in the dock's view
 * (lights.tsx PointerLight, while a crest stands), which renders again as what it reads changes: an
 * effect follows no store.
 */
export function lightFollows() {
  if ((pointerLightColour() && pointerLightShows() ? 1 : 0) !== glow.to) wake();
}

/** Moves the light's strength on by `dt` s; true while it still changes. */
function stepGlow(dt: number) {
  glow.to = pointerLightColour() && pointerLightShows() ? 1 : 0;
  glow.v = fade(glow.v, glow.to, glow.to > glow.v ? GLOW_IN_MS : GLOW_OUT_MS, dt);
  return glow.v !== glow.to;
}

/** The pools of light on the bar's edge now: where their middles are along the dock window, how far they reach either side (device px), and their colour at the middle. They fall from the bar's top: the edge of a bottom bar alone. */
function poolsNow(at: Place) {
  const pools: { centre: number; reach: number; colour: RGBA }[] = [];
  if (at.edge !== "bottom") return pools;
  for (const node of edgeNodes.values()) {
    const pool = node.pool;
    if (!pool) continue;
    measure(node);
    const c = node.handle ? channels(pool.colour) : null;
    // Not before it is known where it is.
    if (c && node.width) pools.push({ centre: (node.x + node.width * pool.centre) * at.scale, reach: pool.reach * at.scale, colour: [c[0], c[1], c[2], c[3] * node.shown * plateShown(pool.plate)] });
  }
  return pools;
}

/** Those pools for a drop that comes out of the bar (menu/drop.tsx), which carries them on: `at` from the bar's start, `deep` as far as they fall into the bar, device px. */
export function barPools() {
  const at = place;
  if (!at || !window) return [];
  const start = Math.round(at.bar.x * at.scale);
  return poolsNow(at).map(({ centre, reach, colour }) => ({ at: centre - start, reach, deep: at.bar.h * POOL_DEEP * at.scale, colour }));
}

/** A colour (0-255, its alpha 0-1) of the dock's lights over what the bar shows, as the screen lays it. */
export function overBar(on: RGBA, light: RGBA): RGBA {
  const to = [on[0], on[1], on[2], 255];
  const a = 255 * light[3];
  layOver(to, light[0] * light[3], light[1] * light[3], light[2] * light[3], a, !!linearDisplay?.linear && poolsApart());
  return [to[0]!, to[1]!, to[2]!, 1];
}

/** The bar's colours at the window's px along it from `from` to `to` (device px of the dock window), with the pools of light falling from its edge over them (`colours`) and without (`bareColours`); the pools by themselves where they lie apart (poolsApart). */
function coloursAlong(at: Place, top: Float32Array, from: number, to: number, barStart: number) {
  if (colours.length < at.length * 4) {
    colours = new Float32Array(at.length * 4);
    bareColours = new Float32Array(at.length * 4);
    poolColours = new Float32Array(at.length * 4);
  }
  const into = poolsApart() ? poolColours : colours;
  poolColours.fill(0, from * 4, to * 4);
  const bar = top.subarray((from - barStart) * 4, (to - barStart) * 4);
  colours.set(bar, from * 4);
  bareColours.set(bar, from * 4);
  for (const { centre, reach, colour: c } of poolsNow(at)) {
    for (let i = Math.max(from, Math.floor(centre - reach)); i < Math.min(to, Math.ceil(centre + reach)); i++) {
      // At the pool's top row (Pool: its stops).
      const d = Math.abs(i + 0.5 - centre) / reach;
      const share = d < POOL_AT ? 1 - ((1 - POOL_MID) * d) / POOL_AT : d < 1 ? (POOL_MID * (1 - d)) / (1 - POOL_AT) : 0;
      const a = c[3] * share;
      const keep = 1 - a;
      const k = i * 4;
      into[k] = c[0] * a + into[k]! * keep;
      into[k + 1] = c[1] * a + into[k + 1]! * keep;
      into[k + 2] = c[2] * a + into[k + 2]! * keep;
      into[k + 3] = 255 * a + into[k + 3]! * keep;
    }
  }
}

/**
 * What runs along the crest's outline at the window's px from `from` to `to`, into `light`: the bar's
 * hairline (its picture shown at `picture`), over it the lights along that edge, and the pointer's at
 * `strength`. Whether anything does.
 */
function lightAlong(at: Place, picture: number, strength: number, from: number, to: number, barStart: number) {
  const { scale, edge } = at;
  const rim = hairlineOf(picture, edge);
  const lines: { colour: RGBA; centre: number; reach: number }[] = [];
  const add = (line: Pick<EdgeLine, "colour" | "reach">, centre: number, shown: number) => lines.push({ colour: premultiplied(line.colour, shown), centre: centre * scale, reach: line.reach * scale });
  if (edge === "bottom") for (const node of edgeNodes.values()) if (node.line && node.handle && node.width) add(node.line, node.x + node.width / 2, plateShown(node.line.plate));
  const pointer = strength ? pointerLightColour() : null;
  if (pointer) add({ colour: pointer, reach: POINTER_REACH }, theWave().crest.at, strength);
  if (!rim && !lines.length) return false;
  if (light.length < at.length * 4) light = new Float32Array(at.length * 4);
  light.fill(0, from * 4, to * 4);
  if (rim) {
    const own = [0, 0, 0, 0];
    for (let i = from; i < to; i++) {
      rim(i - barStart, own);
      light.set(own, i * 4);
    }
  }
  for (const { colour, centre, reach } of lines)
    for (let i = Math.max(from, Math.floor(centre - reach)); i < Math.min(to, Math.ceil(centre + reach)); i++) {
      const share = Math.max(0, 1 - Math.abs(i + 0.5 - centre) / reach);
      const keep = 1 - (colour[3] * share) / 255;
      for (let c = 0; c < 4; c++) light[i * 4 + c] = colour[c]! * share + light[i * 4 + c]! * keep;
    }
  return true;
}

/** Device px either side the bar's colour is taken over for barAlong: its grain is the crest's to show, not a drop's to draw out. */
const AROUND = 16;

/**
 * What the bar shows now at every `step`th of `count` px along it from `from` (device px from its
 * start), opaque, 0-255: its glass with the lights on it (`body`) and without them (`bare`), and the
 * line along its edge (`line`), as the crest goes on in them. A drop comes out of the bar in these (menu/drop.tsx). Null
 * where the wave lies nowhere, or what shows through the bar there is not known.
 */
export function barAlong(from: number, count: number, step: number): { body: RGBA[]; bare: RGBA[]; line: RGBA[] } | null {
  const at = place;
  if (!at || !window) return null;
  const { scale, edge, inside, room } = at;
  const start = Math.round((vertical(edge) ? at.bar.y : at.bar.x) * scale);
  const end = start + Math.round((vertical(edge) ? at.bar.h : at.bar.w) * scale);
  const a = Math.max(start, start + Math.floor(from) - AROUND);
  const b = Math.min(end, start + Math.ceil(from + (count - 1) * step) + AROUND + 1);
  if (b <= a) return null;
  const layers = layersNow();
  coloursAlong(at, topColours(at, layers).colours, a, b, start);
  const strength = pointerLightColour() ? Math.min(1, theWave().crest.risen) * glow.v : 0;
  const lit = lightAlong(at, layers.picture, strength, a, b, start);
  const under = underNow(at, layers, performance.now(), room + inside);
  // Where the crest has come to the colours of the strip along the bar's edge (outOfBar): the edge's own px may lie in a stripe the bar right under them is not in.
  const line = Math.round(at.line * scale) - (outward(edge) < 0 ? 1 : 0) + outward(edge) * Math.ceil(Math.max(room, inside) * LEAVES_EDGE);
  const beneath = (i: number): ArrayLike<number> | null => {
    if (under.kind === "flat") return under.colour;
    if (under.kind === "across") return under.colours.subarray(inside * 4, inside * 4 + 4);
    if (under.kind === "none") return null;
    if (under.kind === "along") return under.colours.subarray(i * 4, i * 4 + 4);
    const x = Math.max(0, Math.min(under.width - 1, at.origin.x + (vertical(edge) ? line : i) - under.x));
    const y = Math.max(0, Math.min(under.height - 1, at.origin.y + (vertical(edge) ? i : line) - under.y));
    return under.rgba.subarray((y * under.width + x) * 4, (y * under.width + x) * 4 + 4);
  };
  const out = { body: [] as RGBA[], bare: [] as RGBA[], line: [] as RGBA[] };
  const [apart, linear] = [poolsApart(), laidLinear(under)];
  for (let n = 0; n < count; n++) {
    const i = Math.max(a, Math.min(b - 1, start + Math.round(from + n * step)));
    const [lo, hi] = [Math.max(a, i - AROUND), Math.min(b, i + AROUND + 1)];
    const mean = (of: Float32Array) => {
      const sum: RGBA = [0, 0, 0, 0];
      for (let k = lo; k < hi; k++) for (let c = 0; c < 4; c++) sum[c] = sum[c]! + of[k * 4 + c]! / (hi - lo);
      return sum;
    };
    const below = beneath(i);
    const own = mean(bareColours);
    if (own[3] < 254.5 && !below) return null;
    const ground = below ? Array.from(below).slice(0, 4) : [0, 0, 0, 0];
    const laid = (over: RGBA, on: number[]) => {
      const to = [...on];
      layOver(to, ...over, linear);
      return to;
    };
    const bare = laid(own, ground);
    // The dock's own window: the lights, and the bar's colours too where it draws them.
    const lights = mean(apart ? poolColours : colours);
    const beside = apart ? bare : ground;
    const body = laid(lights, beside);
    const keep = lit ? 1 - light[i * 4 + 3]! / 255 : 1;
    const line = lit ? laid([0, 1, 2, 3].map((c) => light[i * 4 + c]! + lights[c]! * keep) as RGBA, beside) : body;
    out.body.push([body[0]!, body[1]!, body[2]!, 1]);
    out.bare.push([bare[0]!, bare[1]!, bare[2]!, 1]);
    out.line.push([line[0]!, line[1]!, line[2]!, 1]);
  }
  return out;
}

/** Nothing of the bar can be seen, or it is on its way: put away, coming in, behind a full-screen app, the session locked. */
const away = () => performance.now() < arriving || dockCovered() || DockWindow.cloaked();
/** Until when the bar is away or still coming in (dock/auto-hide.ts, its entrance), ms. */
let arriving = Infinity;

/**
 * The crest stands on the bar where it is, not where it slides in from: it rises once the bar is in.
 * Called as the dock's view renders (Dock.tsx), which it does each time the bar goes or comes.
 */
export function barComesOrGoes() {
  if (dockUi.autoHidden || !dockUi.shown) arriving = Infinity;
  else if (arriving === Infinity) arriving = performance.now() + (config.autoHide ? autoHideMs() : motionMs(ENTRANCE_MS));
  else return;
  wake();
}

/** The window as last shown, device px: its place and size, and the px along it the crest stood over. */
const shownAt = { x: 0, y: 0, w: 0, h: 0, from: 0, to: 0 };
/** All of the window is drawn at its next frame: what lies under the crest changed. */
let afresh = true;
/** Device px of strip past the line the window paints for a hole the dock may still show, larger than the one it is told of; and while the dock takes a new one. */
let groundHeld = 0;
let resizing = false;

/** Draws the crest as it stands now; with `dockToo`, what the dock keeps clear of it follows. */
function draw(time: number, dockToo: boolean) {
  const at = place;
  const wave = theWave();
  const behind = DockWindow.handle();
  if (!at || !window || !behind) return endCrest(true);
  const extent = away() ? null : wave.extent(at.span);
  if (!extent && !window.shown) return endCrest();
  const { scale, edge, inside, room, length } = at;
  const across = room + inside;
  const barStart = Math.round((vertical(edge) ? at.bar.y : at.bar.x) * scale);
  const barEnd = barStart + Math.round((vertical(edge) ? at.bar.h : at.bar.w) * scale);
  const from = extent ? Math.max(barStart, Math.floor(extent[0] * scale) - 1) : 0;
  const to = extent ? Math.max(from, Math.min(barEnd, Math.ceil(extent[1] * scale) + 1)) : 0;
  const line = Math.round(at.line * scale);
  const [x, y, width, height] = vertical(edge)
    ? [at.origin.x + line - (outward(edge) < 0 ? room : inside), at.origin.y, across, length]
    : [at.origin.x, at.origin.y + line - (outward(edge) < 0 ? room : inside), length, across];
  // The dock is told of a hole of another size while one is shown: until it shows the new one, the window paints both.
  const hole = at.ground / scale;
  if (crestCut.shown.up && crestCut.shown.hole !== hole && !resizing) {
    resizing = true;
    groundHeld = Math.max(groundHeld, Math.round(crestCut.shown.hole * scale));
    crestCut.shown.hole = hole;
    afresh = true;
    void stripShows(hole, () => crestCut.shown.up).then(() => {
      resizing = false;
      groundHeld = 0;
      afresh = true;
      wake();
    });
  }
  // All of it where the window shows anew, or the strip's colour changes under it.
  const whole = !window.shown || x !== shownAt.x || y !== shownAt.y || width !== shownAt.w || height !== shownAt.h || afresh || (at.ground > 0 && !!tint.until);
  const [a, b] = whole ? [0, length] : [Math.min(from, shownAt.from), Math.max(to, shownAt.to)];
  const [was, wasTo] = [shownAt.from, shownAt.to];
  afresh = false;
  Object.assign(shownAt, { x, y, w: width, h: height, from, to });
  if (heights.length < length) heights = new Float32Array(length);
  for (let i = a; i < b; i++) heights[i] = i >= from && i < to ? wave.heightAt((i + 0.5) / scale, at.span) * scale : 0;
  const layers = layersNow();
  const { colours: top, detail } = topColours(at, layers);
  coloursAlong(at, top, from, to, barStart);
  const strength = extent && pointerLightColour() ? Math.min(1, wave.crest.risen) * glow.v : 0;
  const lit = lightAlong(at, layers.picture, strength, from, to, barStart);
  if (b > a && (whole || to > from || wasTo > was)) {
    const picture = window.picture(width, height);
    // Windows gives no picture to draw it into: the crest goes, until the pointer raises it again.
    if (!picture) {
      wave.settle();
      return endCrest(true);
    }
    const under = underNow(at, layers, time, across);
    paintCrest(picture.pixels, picture.stride, {
      edge,
      width,
      height,
      room,
      inside,
      from: a,
      to: b,
      heights,
      top: colours,
      // Inside the bar, the dock draws its pools over the crest.
      bare: bareColours,
      detail: detail && { ...detail, from: barStart },
      under,
      pools: poolsApart() ? poolColours : null,
      linear: laidLinear(under),
      linearScreen: screenLinear(),
      left: x,
      topEdge: y,
      light: lit ? light : null,
      line: lineDepth(scale),
      ground: Math.min(room, Math.max(at.ground, groundHeld)),
      fade: rimFade(scale) * scale,
    });
    window.show(x, y, width, height, behind, whole ? undefined : vertical(edge) ? { left: 0, top: a, right: width, bottom: b } : { left: a, top: 0, right: b, bottom: height });
  }
  if (!extent) return endCrest();
  keepCrest();
  if (!crestCut.shown.up) {
    // Shown first, with the strip it paints: the dock leaves it out after.
    Object.assign(crestCut.shown, { up: true, hole });
    dockToo = true;
  }
  if (!dockToo) return;
  crestCut.glow.value = strength;
  for (const node of edgeNodes.values()) if (node.line) measure(node);
  follow(at, from / scale, to / scale, layers.picture);
}

/** The screen's refresh the next frame is drawn after, counted from one DWM told; null where it tells none. */
let refresh: { at: number; period: number } | null = null;
let refreshRead = -Infinity;
/** Part of a refresh period a frame is drawn into it: near the refresh, DWM's composition takes some frames and leaves others to the next, which shows two at once (a quarter of them at 240 Hz, 0.5 ms in). */
const SETTLE = 0.5;

/** The refresh rate of the display the bar is on (Hz), read with its place; 0 where it tells none. */
let barHz = 0;

/** DWM's refresh, the primary display's; for a bar on a display of another rate, that one's period, at a phase DWM does not tell. */
function barRefresh(now: number) {
  const timing = lastRefresh();
  // The display mode tells whole Hz, cut down (59 for 59.94): within a Hz and a half it is DWM's rate.
  if (!barHz || (timing && Math.abs(barHz - 1000 / timing.period) < 1.5)) return timing;
  return { at: refresh?.at ?? now, period: 1000 / barHz };
}

function nextFrame(now: number) {
  // The refresh rate drifts from its nominal value: read again now and then.
  if (now - refreshRead > 1000) {
    refresh = barRefresh(now);
    refreshRead = now;
  }
  if (!refresh) return now + 1000 / 60;
  const settle = refresh.period * SETTLE;
  const n = Math.floor((now - refresh.at - settle) / refresh.period) + 1;
  return refresh.at + n * refresh.period + settle;
}

/** The refresh the next frame is for, and the frames drawn since the crest moved. */
let due = 0;
let drawn = 0;

function schedule() {
  // A timer may fire a little before its refresh: the next frame is for the one after that.
  due = nextFrame(Math.max(performance.now(), due + 1));
  timer = setTimeout(tick, Math.max(0, due - performance.now()));
}

function tick() {
  timer = undefined;
  const now = performance.now();
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 240;
  last = now;
  const wave = theWave();
  if (away()) wave.settle();
  const moving = wave.step(dt);
  const glowing = stepGlow(dt);
  const fading = (stepLights(dt) || glowing) && !wave.flat;
  // A change of the app's colour has wiped in: all of the window takes the colour it came to, whatever it paints now.
  if (tint.until && now >= tint.until) {
    Object.assign(tint, { base: tint.next, until: 0 });
    afresh = true;
  }
  // The dock goes at every other refresh past 120 Hz (main.tsx): what it draws along the edge follows at its pace, and with the last frame.
  const dockEvery = refresh && refresh.period < 1000 / 121 ? 2 : 1;
  batch(() => draw(now, !(moving || fading) || drawn++ % dockEvery === 0));
  // The strip's colour wiping in under a crest shown goes on in the window too.
  if (moving || fading || (window?.shown && tint.until)) schedule();
  else last = drawn = 0;
}

/** Draws the crest at the screen's next refresh, and on while it moves. */
function wake() {
  if (timer || !window) return;
  schedule();
}

/** The pointer is at `along` logical px of the bar (from its start), or left it. */
export function wavePointer(along: number | null) {
  const at = place;
  if (!at || away()) return;
  const wave = theWave();
  const standing = !wave.flat;
  if (!standing) throughRead = -Infinity;
  // Icons grown or dragged up to the bar's edge would be read as what lies behind it: as the pointer comes they are at rest yet.
  if (along !== null && !appDrag.source && !iconsGrown(!standing)) void readThrough();
  wave.set(settingsNow());
  // Settled at once (Windows' animations or the look's motion turned off), its last frame goes too.
  if (wave.pointer(along === null ? null : at.span.start + along) || (standing && wave.flat)) wake();
}

/** The crest stands that high over the bar's body (logical px) at `count` points from `from` to `from + length` along the bar (logical px from its start), into `out`; false while none is placed. At rest it is 0. */
export function waveFront(from: number, length: number, count: number, out: Float32Array) {
  const at = place;
  if (!at) return false;
  theWave().heights(at.span, at.span.start + from, length, count, out);
  return true;
}

/** How far the crest reaches over the dock's window now at screen `x` of a bottom bar, physical px; 0 where it stands none (services/app-color.ts reads the app past it). */
export function waveRise(x: number) {
  const at = place;
  if (!at || at.edge !== "bottom" || !window?.shown) return 0;
  const h = theWave().heightAt((x - at.origin.x) / at.scale, at.span);
  return h > 0 ? Math.max(0, Math.ceil((h - at.line) * at.scale)) : 0;
}

// ---------- the window ----------

let updating = false;
let again = false;

/** Brings the crest up to date with the dock: on, off, its place and size. */
export function refreshWave() {
  again = true;
  if (updating || !dock) return;
  updating = true;
  void (async () => {
    while (again) {
      again = false;
      try {
        await update();
      } catch (error) {
        console.error("[wave]", error);
      }
    }
    updating = false;
  })();
}

async function update() {
  const above = DockWindow.handle();
  if (!waveBar() || !above || !dock) return retire();
  theWave().set(settingsNow());
  const box = (await layoutAnswered(dock, [GLASS_BAR], dock))?.[GLASS_BAR];
  if (!box || !waveBar()) return;
  window ??= open();
  const scale = DockWindow.scale();
  const edge = dockEdge();
  const dockRect = windowRect(above);
  const hz = refreshRateAt((dockRect.left + dockRect.right) / 2, (dockRect.top + dockRect.bottom) / 2);
  if (hz !== barHz) [barHz, refreshRead] = [hz, -Infinity];
  const display = JSON.stringify([monitorOf(above).monitor, hz]);
  if (linearDisplay?.at !== display) {
    linearDisplay = { at: display, linear: blendsLinearAt((dockRect.left + dockRect.right) / 2, (dockRect.top + dockRect.bottom) / 2) };
    afresh = true;
  }
  const bar = { x: box.x, y: box.y, w: box.borderWidth, h: box.borderHeight };
  const over = waveOver();
  const line = edge === "bottom" ? bar.y - over : edge === "top" ? bar.y + bar.h + over : edge === "left" ? bar.x + bar.w + over : bar.x - over;
  const [length, thick] = vertical(edge) ? [dockRect.bottom - dockRect.top, dockRect.right - dockRect.left] : [dockRect.right - dockRect.left, dockRect.bottom - dockRect.top];
  // The strip from the bar's edge to the dock window's inner side.
  const ground = holed() ? (outward(edge) < 0 ? Math.round(line * scale) : thick - Math.round(line * scale)) : 0;
  const room = Math.max(Math.ceil(crestTop(theWave().settings) * scale) + 2, ground);
  // The glass picture's rim lies in the glass window below the crest's: the crest covers it there.
  const inside = glassUi.refracting ? rimDepth(scale, config.mode === "full" && !pearlBar()) : 0;
  const span: WaveSpan = vertical(edge) ? { start: bar.y, length: bar.h, corner: config.mode === "full" ? 0 : ui.dock.radius } : { start: bar.x, length: bar.w, corner: config.mode === "full" ? 0 : ui.dock.radius };
  if (place?.edge !== edge) through = null;
  place = { edge, scale, origin: { x: dockRect.left, y: dockRect.top }, bar, span, line, over, room, inside, length, ground };
  if (reservesSpace() && wallNeeded()) {
    const r = Math.round(line * scale);
    const deep = Math.max(room, inside);
    const [lo, hi] = outward(edge) < 0 ? [r, r + deep] : [r - deep, r];
    void readWall(
      vertical(edge)
        ? { left: dockRect.left + lo, top: dockRect.top + Math.round(bar.y * scale), right: dockRect.left + hi, bottom: dockRect.top + Math.round((bar.y + bar.h) * scale) }
        : { left: dockRect.left + Math.round(bar.x * scale), top: dockRect.top + lo, right: dockRect.left + Math.round((bar.x + bar.w) * scale), bottom: dockRect.top + hi },
      edge,
      scale,
      Math.round((vertical(edge) ? bar.w : bar.h) * scale),
    );
  }
  wake();
}

/** The bar lets the desktop through where the crest goes on: the wallpaper stands in for it there. */
function wallNeeded() {
  const layers = layersNow();
  if (layers.painted || strip()) return false;
  const solid = premultiplied(layers.background)[3] >= 254.5 || (layers.picture >= 0.999 && !!glassEdge.picture);
  return !solid;
}

function open() {
  const made = new LayeredWindow(TITLE);
  setWindowPeek(made.hwnd as never, { excluded: true });
  cloak(made.hwnd, DockWindow.cloaked());
  return made;
}

/** Puts the crest right behind the dock again, over the glass window shown there since (glass/glass-window.tsx). */
export function restackWave() {
  const above = DockWindow.handle();
  if (window && above) window.restack(above);
}

/** A straight edge again: the window goes, and with it all it held; once the dock shows no hole for it. */
function retire() {
  clearTimeout(timer);
  timer = undefined;
  theWave().settle();
  place = null;
  through = null;
  wall = null;
  wallFor = "";
  tops = { key: "", colours: new Float32Array(0), detail: null };
  grain = { of: null, rows: 0, px: null };
  const old = window;
  const cut = crestCut.shown.hole > 0;
  window = null;
  endCrest();
  if (old && cut && dock) void stripShows(0, () => true).then(() => old.dispose());
  else old?.dispose();
}

let repaint: ReturnType<typeof setTimeout> | undefined;
/** Explorer moves the desktop and its wallpaper a moment after announcing it (glass-window.tsx repaintSoon). */
function rereadSoon() {
  clearTimeout(repaint);
  repaint = setTimeout(() => {
    wallFor = "";
    linearDisplay = null;
    refreshWave();
  }, 1200);
}

export function initWave(app: AppHandle) {
  dock = app;
  app.onWindowChange(() => refreshWave());
  DockWindow.onCloak((on) => {
    if (window) cloak(window.hwnd, on);
    if (on) wake();
  });
  onDockCoveredChange(() => wake());
  // The pearl's colours flow at its frames: the crest standing takes them at its next.
  onGlassEdge(() => wake());
  onConfigSaved(() => refreshWave());
  onShellEvent((event) => {
    if (event.type === "display" || event.type === "explorerRestarted" || (event.type === "setting" && (event.action === SPI_SETDESKWALLPAPER || event.action === SPI_SETWORKAREA))) rereadSoon();
  });
  onWatchChange(["desktop"], rereadSoon);
  barComesOrGoes();
  refreshWave();
}
