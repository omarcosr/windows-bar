import { ImageData, View, batch, signal, store, setWindowPeek, type AppHandle, type Child, type ElementHandle, type Signal, type Transform } from "@tarve/core";
import { config, followsAppColor, glassBar, onConfigSaved, pearlBar, reservesSpace, waveBar, waveHeight } from "../config";
import { blurred, type Raster } from "../glass/crystal";
import { layoutAnswered } from "../glass/glass-window";
import { fadePearlRim } from "../glass/pearl";
import { GLASS_BAR, glassEdge, glassOverApps, glassUi, onGlassEdge, pearlOverApps, rimDepth, type EdgeColour, type EdgeRow } from "../glass/state";
import { barBlurs, barOpacity, glassPictureOpacity } from "../menu/popup";
import { motionMs, stillMotion } from "../motion";
import { wallpaperPixels } from "../native/desktop-picture";
import { refreshRateAt } from "../native/color-picker";
import { DockWindow, cloak } from "../native/dock-window";
import { LayeredWindow } from "../native/layered-window";
import { onShellEvent, onWatchChange, SPI_SETDESKWALLPAPER, SPI_SETWORKAREA } from "../native/shell-events";
import { lastRefresh, windowRect, type Rect } from "../native/win32";
import { surfaceLook } from "../panels/options";
import { dockCovered, onDockCoveredChange } from "../services/poller";
import { dockEdge } from "../services/taskbar-prefs";
import { acrylicTint, barOverlapPx, channels, dockBackground, ui } from "../theme";
import { POINTER_REACH, POOL_AT, POOL_MID, pointerLightColour, pointerLightShows } from "../widgets/lights";
import { waveCrest } from "../widgets/magnify";
import { autoHideMs } from "./auto-hide";
import { ENTRANCE_MS, dockUi } from "./state";
import { Wave, crestTop, type WaveSettings, type WaveSpan } from "./wave";
import { paintCrest, type Edge, type Under } from "./wave-paint";

/**
 * The crest the pointer raises on the bar's edge (config.barEdge "wave", dock/wave.ts), in a window of
 * its own right behind the dock's: a dock window reaching over the app would take the clicks meant for
 * it, and the pointer goes through this one. While a crest stands the window lies along all of the
 * dock's window (LayeredWindow), still; at each refresh it is drawn again only where the crest moved.
 * At rest there is none.
 *
 * The crest is the bar going on past its edge: each of its columns in the colours of the bar's own row
 * just inside its rim there (its background, the glass picture's row, the pearl's colours), over what
 * the bar lets through (the app's colour it is painted in, the desktop's wallpaper with its space kept;
 * nothing over apps, which show through as they do through the bar). What the dock draws along that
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
const waveOver = () => (tinted() && !glassBar() && dockEdge() === "bottom" ? barOverlapPx() : 0);

/** Logical px past the bar's body the crest reaches at its height, its overshoot included; 0 with a straight edge. */
export const waveReach = () => (waveBar() ? waveOver() + crestTop(settingsNow()) : 0);

// ---------- what the dock keeps clear of the crest ----------

/**
 * Where the crest stands, for what the dock draws along the bar's edge: `shown.up` while it does, and
 * `shown.hole`, logical px of the strip painted around a floating bar it leaves out from its inner side
 * then (this window paints them, Place.ground); `gap`, where a line along the bar's outer px goes on
 * either side of it (AroundCrest).
 */
export const crestCut = {
  shown: store({ up: false, hole: 0 }),
  gap: gapSignals(),
  /** Where along the bar the crest is (bar px), and how strong the pointer's light is cast on it and beside it. */
  at: signal<Transform>({ x: 0 }),
  glow: signal(0),
};

/** The crest moves: the bar's edge stays straight with Windows' animations off and with the look's "none". */
export const waveLive = () => waveBar() && !settingsNow().still;

/** A pool of light along the bar's edge (widgets/lights.tsx Pool): its colour at its middle, how far it reaches, where its middle is across its box (0–1), and its opacity. */
interface PoolLight {
  colour: string;
  reach: number;
  centre: number;
  shown: number;
}

/** A node of the dock the crest takes something from: where it is in the window (logical px, measured again while the crest moves), and what for. */
interface EdgeNode {
  handle: ElementHandle | null;
  x: number;
  y: number;
  width: number;
  asking: boolean;
  gap?: Gap;
  pool?: PoolLight;
}
const edgeNodes = new Map<string, EdgeNode>();

function edgeNode(key: string, fill: (node: EdgeNode) => void) {
  let node = edgeNodes.get(key);
  if (!node) edgeNodes.set(key, (node = { handle: null, x: 0, y: 0, width: 0, asking: false }));
  fill(node);
  const mine = node;
  return (handle: ElementHandle | null) => {
    mine.handle = handle;
    if (handle) return measure(mine);
    // Rendered again, it is given its handle back at once.
    queueMicrotask(() => {
      if (!mine.handle && edgeNodes.get(key) === mine) edgeNodes.delete(key);
    });
  };
}

function measure(node: EdgeNode) {
  if (node.asking || !node.handle) return;
  node.asking = true;
  node.handle
    .measureAsync()
    .then((box) => {
      if (box) Object.assign(node, { x: box.x, y: box.y, width: box.width });
    })
    .catch(() => {})
    .finally(() => (node.asking = false));
}

/** Where a line along the bar's outer px, drawn in the node `ref` is given, goes on either side of the crest (AroundCrest); `key` names the node. */
export function cutNode(key: string): { ref: (handle: ElementHandle | null) => void; gap: Gap } {
  let gap!: Gap;
  const ref = edgeNode(key, (node) => (gap = node.gap ??= gapSignals()));
  return { ref, gap };
}

/** Where the two sides of a line along the bar's edge go (AroundCrest), and the box moves they were last given. */
interface Gap {
  from: Signal<Transform>;
  fromBack: Signal<Transform>;
  to: Signal<Transform>;
  toBack: Signal<Transform>;
  left: number;
  right: number;
}
function gapSignals(): Gap {
  return { from: signal({ x: 0 }), fromBack: signal({ x: 0 }), to: signal({ x: 0 }), toBack: signal({ x: 0 }), left: 0, right: 0 };
}

/** Logical px past its node a line along the edge may reach: along it (POINTER_REACH past the bar's end, the app's line past its plate), and across. */
const REACH = 256;
const ACROSS = 16;

/** The line in `gap` ends at `a` and goes on from `b` (px of its node, `width` wide); none taken when `b <= a`. */
function setGap(gap: Gap, a: number, b: number, width: number) {
  const near = (v: number) => Math.max(-REACH, Math.min(width + REACH, v));
  [a, b] = b > a ? [near(a), near(b)] : [0, 0];
  // Each side's box spans its node and REACH past both ends, moved to end at `a` or start at `b`.
  const left = Math.round((a - width - REACH) * 100) / 100;
  const right = Math.round((b + REACH) * 100) / 100;
  if (left !== gap.left) {
    gap.from.value = { x: left };
    gap.fromBack.value = { x: -left };
  }
  if (right !== gap.right) {
    gap.to.value = { x: right };
    gap.toBack.value = { x: -right };
  }
  Object.assign(gap, { left, right });
}

/**
 * `line`, drawn in its node's box along the bar's outer px, on either side of the crest (`gap`): each
 * side in a box of its own that clips it. Not a clipPath: Tarve clips what the dock draws after a
 * clipped gradient or picture by that path too.
 */
export function AroundCrest(props: { gap: Gap; line: () => Child }) {
  lightFollows();
  const side = { position: "absolute", left: -REACH, right: -REACH, top: -ACROSS, bottom: -ACROSS, overflow: "hidden", pointerEvents: "none" } as const;
  const inner = { position: "absolute", left: REACH, right: REACH, top: ACROSS, bottom: ACROSS, pointerEvents: "none" } as const;
  return (
    <>
      <View style={{ ...side, transform: props.gap.from }}>
        <View style={{ ...inner, transform: props.gap.fromBack }}>{props.line()}</View>
      </View>
      <View style={{ ...side, transform: props.gap.to }}>
        <View style={{ ...inner, transform: props.gap.toBack }}>{props.line()}</View>
      </View>
    </>
  );
}

/** Names a pool of light along the bar's edge, which the crest goes on in; `ref` goes on its node. */
export function edgePool(key: string, pool: PoolLight) {
  return edgeNode(key, (node) => (node.pool = pool));
}

/** The crest's height along it, at points 2 px apart. */
let outline = new Float32Array(0);

/** The dock's drawing follows the crest as it stands now over `[from, to]` (logical, along the dock window). */
function follow(at: Place, from: number, to: number) {
  const wave = theWave();
  const { bar, edge, span, scale } = at;
  const across = vertical(edge);
  const start = across ? bar.y : bar.x;
  const count = Math.max(2, Math.ceil((to - from) / 2) + 1);
  if (outline.length < count) outline = new Float32Array(count);
  for (let i = 0; i < count; i++) outline[i] = wave.heightAt(from + ((to - from) * i) / (count - 1), span);
  const rim = rimDepth(scale, config.mode === "full" && !pearlBar());
  crestCut.at.value = { x: Math.round((wave.crest.at - start) * 100) / 100 };
  // The lines along the bar's top px (widgets/lights.tsx) end where the crest has taken that px of the rim.
  let [a, b] = [0, 0];
  if (edge === "bottom") {
    const low = 0.25 / (rim * scale);
    const along = (i: number) => from + ((to - from) * i) / (count - 1);
    const cross = (below: number, above: number) => along(below) + ((along(above) - along(below)) * (low - outline[below]!)) / (outline[above]! - outline[below]!);
    let [first, last] = [-1, -1];
    for (let i = 0; i < count; i++) if (outline[i]! >= low) [first, last] = [first < 0 ? i : first, i];
    if (first >= 0) [a, b] = [first ? cross(first - 1, first) : along(0), last < count - 1 ? cross(last + 1, last) : along(count - 1)];
  }
  setGap(crestCut.gap, a - start, b - start, bar.w);
  for (const node of edgeNodes.values()) if (node.gap && node.handle) setGap(node.gap, a - node.x, b - node.x, node.width);
  const [c0, c1] = takeRim(at, from, to);
  fadeRims(c0, c1);
  if (pearlBar()) fadePearlRim(taken);
}

// ---------- the rim the dock draws, under the crest ----------

/** Logical px high the crest takes all of the bar's rim under it, and its coloured edge. */
const FADE = 4;

/** How much of the rim under a crest `h` logical px high is taken, 0–1: smoothly from its foot. */
const rimTaken = (h: number) => {
  const s = Math.max(0, Math.min(1, h / FADE));
  return s * s * (3 - 2 * s);
};

/** How much of the rim the crest has taken at each device px along the bar, as the dock draws it now, and the px that is more than none at. */
let taken = new Float32Array(0);
let takenAt: [number, number] = [0, 0];

/** Sets `taken` from the crest over `[from, to]` (logical, along the dock window); the px along the bar it changed at. */
function takeRim(at: Place, from: number, to: number): [number, number] {
  const wave = theWave();
  const across = vertical(at.edge);
  const start = Math.round((across ? at.bar.y : at.bar.x) * at.scale);
  const length = Math.max(1, Math.round((across ? at.bar.h : at.bar.w) * at.scale));
  if (taken.length !== length) {
    taken = new Float32Array(length);
    takenAt = [0, length];
  }
  const a = Math.max(0, Math.min(length, Math.floor(from * at.scale) - start));
  const b = Math.max(a, Math.min(length, Math.ceil(to * at.scale) - start));
  const changed: [number, number] = [Math.min(a, takenAt[0]), Math.max(b, takenAt[1])];
  for (let k = changed[0]; k < changed[1]; k++) taken[k] = k >= a && k < b ? rimTaken(wave.heightAt((start + k + 0.5) / at.scale, at.span)) : 0;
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

/** The full bar painted in the colour of the app in front (Dock.tsx tintedBar); a floating bar's strip painted so (Dock.tsx strip). */
const tinted = () => config.mode === "full" && reservesSpace() && followsAppColor();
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
  const was = holed();
  Object.assign(tint, { base, next, from: now, until: base && next && base !== next ? now + ms : 0, total: height + feather, feather });
  // The strip this window paints takes it too.
  afresh = true;
  wake();
  if (holed() !== was) refreshWave();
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

/** The bar's colours at each device px along it, made again when what they are made of changes. */
let tops = { key: "", colours: new Float32Array(0) };

function topColours(at: Place, layers: ReturnType<typeof layersNow>) {
  const length = Math.round((vertical(at.edge) ? at.bar.h : at.bar.w) * at.scale);
  const row = glassEdge.picture;
  const pearl = glassEdge.pearl;
  const key = JSON.stringify([length, layers.background, layers.picture, layers.pearl, row?.cacheKey ?? "", pearl.length && pearl]);
  if (key === tops.key) return tops.colours;
  const colours = new Float32Array(length * 4);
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
    }
  }
  tops = { key, colours };
  return colours;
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

/** The desktop's wallpaper along the bar's edge, as far out as the crest goes, and blurred as acrylic blurs it: there the bar shows it, its space kept. */
let wall: { rect: Rect; sharp: Raster; blurred: Raster | null } | null = null;
let wallFor = "";

async function readWall(rect: Rect, scale: number) {
  const key = JSON.stringify(rect);
  if (key === wallFor) return;
  wallFor = key;
  const read = await wallpaperPixels(rect).catch(() => null);
  if (wallFor !== key) return;
  wall = read && { rect, sharp: read, blurred: null };
  if (wall && barBlurs()) wall.blurred = blurred(read!, Math.max(1, Math.round(ACRYLIC_BLUR * scale)));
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

/** How strong the pointer's light is cast (widgets/lights.tsx PointerLight), fading as the dock's fades it. */
const glow = { v: 0, to: 0 };
const GLOW_IN_MS = 220;
const GLOW_OUT_MS = 120;

/**
 * Draws the crest again where the pointer's light on it is to fade in or out with the pointer at rest
 * (a click puts the app under it in front, whose own light is there then). Read in the dock's view
 * (AroundCrest, drawn while a crest stands), which renders again as what it reads changes: an effect
 * follows no store.
 */
function lightFollows() {
  if ((pointerLightColour() && pointerLightShows() ? 1 : 0) !== glow.to) wake();
}

/** Moves the light's strength on by `dt` s; true while it still changes. */
function stepGlow(dt: number) {
  glow.to = pointerLightColour() && pointerLightShows() ? 1 : 0;
  // About the easeOut the dock's light fades in over: most of the way in a third of its time.
  const ms = glow.to > glow.v ? GLOW_IN_MS : GLOW_OUT_MS;
  glow.v += (glow.to - glow.v) * (1 - Math.exp((-3 * dt * 1000) / ms));
  if (Math.abs(glow.to - glow.v) < 0.004) glow.v = glow.to;
  return glow.v !== glow.to;
}

/** The bar's colours at the window's px along it from `from` to `to` (device px of the dock window), with the pools of light falling from its edge over them (`colours`) and without (`bareColours`). */
function coloursAlong(at: Place, top: Float32Array, from: number, to: number, barStart: number) {
  if (colours.length < at.length * 4) {
    colours = new Float32Array(at.length * 4);
    bareColours = new Float32Array(at.length * 4);
  }
  const bar = top.subarray((from - barStart) * 4, (to - barStart) * 4);
  colours.set(bar, from * 4);
  bareColours.set(bar, from * 4);
  for (const node of edgeNodes.values()) {
    const pool = node.pool;
    const c = pool && node.handle ? channels(pool.colour) : null;
    if (!pool || !c) continue;
    measure(node);
    const centre = (node.x + node.width * pool.centre) * at.scale;
    const reach = pool.reach * at.scale;
    for (let i = Math.max(from, Math.floor(centre - reach)); i < Math.min(to, Math.ceil(centre + reach)); i++) {
      // At the pool's top row (Pool: its stops).
      const d = Math.abs(i + 0.5 - centre) / reach;
      const share = d < POOL_AT ? 1 - ((1 - POOL_MID) * d) / POOL_AT : d < 1 ? (POOL_MID * (1 - d)) / (1 - POOL_AT) : 0;
      const a = c[3] * share * pool.shown;
      const keep = 1 - a;
      const k = i * 4;
      colours[k] = c[0] * a + colours[k]! * keep;
      colours[k + 1] = c[1] * a + colours[k + 1]! * keep;
      colours[k + 2] = c[2] * a + colours[k + 2]! * keep;
      colours[k + 3] = 255 * a + colours[k + 3]! * keep;
    }
  }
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
  const lit = pointerLightColour();
  const c = lit ? channels(lit) : null;
  const strength = c && extent ? Math.min(1, wave.crest.risen) * glow.v : 0;
  if (strength && c) {
    if (light.length < length * 4) light = new Float32Array(length * 4);
    const centre = wave.crest.at * scale;
    for (let i = from; i < to; i++) {
      const a = c[3] * strength * Math.max(0, 1 - Math.abs(i + 0.5 - centre) / (POINTER_REACH * scale));
      const k = i * 4;
      light[k] = c[0] * a;
      light[k + 1] = c[1] * a;
      light[k + 2] = c[2] * a;
      light[k + 3] = 255 * a;
    }
  }
  const layers = layersNow();
  coloursAlong(at, topColours(at, layers), from, to, barStart);
  if (b > a && (whole || to > from || wasTo > was)) {
    const picture = window.picture(width, height);
    // Windows gives no picture to draw it into: the crest goes, until the pointer raises it again.
    if (!picture) {
      wave.settle();
      return endCrest(true);
    }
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
      under: underNow(at, layers, time, across),
      left: x,
      topEdge: y,
      light: strength ? light : null,
      line: Math.max(1, Math.round(scale)),
      ground: Math.min(room, Math.max(at.ground, groundHeld)),
      fade: FADE * scale,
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
  for (const node of edgeNodes.values()) if (node.gap) measure(node);
  follow(at, from / scale, to / scale);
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
  const fading = stepGlow(dt) && !wave.flat;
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
  place = { edge, scale, origin: { x: dockRect.left, y: dockRect.top }, bar, span, line, over, room, inside, length, ground };
  if (reservesSpace() && wallNeeded()) {
    const r = Math.round(line * scale);
    const out = outward(edge);
    const [lo, hi] = out < 0 ? [r - room, r + inside] : [r - inside, r + room];
    void readWall(
      vertical(edge)
        ? { left: dockRect.left + lo, top: dockRect.top + Math.round(bar.y * scale), right: dockRect.left + hi, bottom: dockRect.top + Math.round((bar.y + bar.h) * scale) }
        : { left: dockRect.left + Math.round(bar.x * scale), top: dockRect.top + lo, right: dockRect.left + Math.round((bar.x + bar.w) * scale), bottom: dockRect.top + hi },
      scale,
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
  wall = null;
  wallFor = "";
  tops = { key: "", colours: new Float32Array(0) };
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
