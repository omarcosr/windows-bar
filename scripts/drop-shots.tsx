/**
 * Frames of the look's "drop" (menu/drop.tsx) as the popups draw them, stepped at 60 fps, with contact
 * sheets of each. "motion" scenes open a tall panel, a menu and a tip from three tiles of one bar,
 * then a window preview and the media flyout from two more, close each group, and turn a panel's close
 * around; "bar" scenes open the panel, the menu and the tip over another bar, for the neck's foot on
 * it. The bars: the user's (full, bottom, light glass in dark, painted in the app's colour: a dark
 * one, a light one, none), crystal and pearl, plain floating ones dark and light, a plain full one in light mode at
 * 150 %, a floating one on the left with a see-through look; and the user's with its wavy edge
 * (dock/wave-window.tsx) at 12 and 20 px over a dark and a light app, and on the left at 150 %; a
 * floating one on the top and a full one on the right, a floating one with the panel's tile by its
 * rounded end, and the user's with the finance tiles' chart panel in place of the menu. A glass
 * or pearl bar is the picture the glass window makes of it (glass/crystal.ts buildScene, as
 * glass/glass-window.tsx asks for it), laid over the app's colour as the dock lays it (dock/Dock.tsx),
 * and the drops read the bar there as they read the screen (drop.tsx dropScreen). The wave is the bar's
 * own crest (dock/wave.ts), stepped with the popups and drawn here between the bar and them, each column
 * in the colour of the bar's row just inside its edge, as its window draws it (wave-window.tsx); the
 * drops meet its front as they would its window's (waveFront): the pointer's crest rises at a tile
 * before it opens and falls as the pointer leaves for the popup, and comes up at another tile as they
 * close.
 *
 * Each popup opens as the bar opens it (its own module: createPopup, createDockPopup), in a window that
 * is the harness's (fake, never shown): its view is drawn here, where it would be on the screen, and
 * its frames come when the harness steps them, so each capture is one frame of the motion.
 *
 *   bun scripts/drop-shots.tsx [--out <dir>] [--scene <name>] [--frames-only]     default %EMPRYO_TMP%\drop-shots
 *
 * It mounts no widget and opens, shows and presses nothing of the machine: the panel is the harness's
 * own rows, the menu and the tip text alone, the preview a card of a window it draws no picture of,
 * the flyout a track it is told of; their windows are fakes drawn in a headless renderer. The config
 * lives in a sandbox APPDATA under <out>, so the user's config is never read or written.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "bun:test";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "drop-shots");
const only = arg("--scene") ?? null;
/** The frames alone, no contact sheets. */
const framesOnly = argv.includes("--frames-only");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const win32 = await import("../src/native/win32");
mock.module("../src/native/win32", () => ({
  ...win32,
  mouseButtonDown: () => false,
  setWindowShape: () => {},
  setNoActivate: () => {},
  askPaint: () => {},
  setClickThrough: () => {},
  foregroundWindow: () => null,
  windowRect: () => ({ left: 0, top: 0, right: 400, bottom: 400 }),
  visibleFrame: () => ({ left: 0, top: 0, right: 1280, bottom: 800 }),
  clientRectInWindow: () => null,
}));
const dockWindow = await import("../src/native/dock-window");
mock.module("../src/native/dock-window", () => ({ ...dockWindow, cloak: () => {} }));
const onScreen = await import("../src/menu/on-screen");
mock.module("../src/menu/on-screen", () => ({ ...onScreen, surfaceOpened: () => {}, mayOpenOnHover: () => true }));
const core = await import("@tarve/core");
// The preview's live pictures are DWM's: none here.
mock.module("@tarve/core", () => ({ ...core, windowThumbnail: () => ({ update() {}, dispose() {} }), peekWindow: () => {}, setWindowPeek: () => {} }));

const { Column, Image, Row, Text, View, Window, createTestRenderer, store } = core;
type VNode = import("@tarve/core").VNode;
type AppHandle = import("@tarve/core").AppHandle;
const { config, followsAppColor, glassBar, pearlBar, reservesSpace, waveBar, waveHeight } = await import("../src/config");
const { barOverlapPx, modeShown, ui, windowOverlapPx } = await import("../src/theme");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { appColor } = await import("../src/services/app-color");
const { desktop } = await import("../src/services/windows");
const { media } = await import("../src/services/media");
const { statusPoller } = await import("../src/services/status");
const { DockWindow } = dockWindow;
const { GLASS_BAR, edgeRow, glassEdge, glassOf, glassOverApps, glassUi, rimDepth, setGlassEdge } = await import("../src/glass/state");
const { buildScene, raster } = await import("../src/glass/crystal");
const { nacreOver, pearlOf, setPearl } = await import("../src/glass/pearl");
/** The rim along a glass bar's inner edge, as glass/glass-window.tsx has it. */
const rimOf = (scale: number) => rimDepth(scale, !pearlBar());
/** Where the pearl would draw its colours: they are laid on the bar's picture here. */
const NOWHERE = { canvas: () => ({ getContext: () => ({ putImageData() {} }) }) } as unknown as import("@tarve/core").AppHandle;
const { Wave, crestTop } = await import("../src/dock/wave");
const { waveCrest } = await import("../src/widgets/magnify");
/** The bar's crest, the harness's: the scene's settings, along all of its bar (logical px from its start). */
let crest = new Wave({ height: 12, reach: 40, rise: 200, bounce: 0, still: false });
const span = () => {
  const { body } = barRect();
  return { start: 0, length: (across() ? body.width : body.height) / scene.scale, corner: scene.full ? 0 : ui.dock.radius };
};
const waveWindow = await import("../src/dock/wave-window");
mock.module("../src/dock/wave-window", () => ({
  ...waveWindow,
  waveFront: (from: number, length: number, count: number, heights: Float32Array) => {
    if (!waveBar()) return false;
    crest.heights(span(), from, length, count, heights);
    return true;
  },
  // As its window tells the bar's colours: here from the screen drawn below, past the glass's hairline.
  barAlong: (from: number, count: number, step: number) => {
    if (!waveBar()) return null;
    const { body } = barRect();
    const deep = glassEdge.rim ? rimOf(scene.scale) : 0;
    const read = (k: number, depth: number) => {
      const [x, y] = scene.edge === "bottom" ? [body.x + k, body.y + depth] : [body.x + body.width - 1 - depth, body.y + k];
      const p = (y * screen.width + x) * 4;
      return [screen.data[p]!, screen.data[p + 1]!, screen.data[p + 2]!, 1];
    };
    const last = (across() ? body.width : body.height) - 1;
    const smooth = (k: number, depth: number) => {
      const around = Array.from({ length: 9 }, (_, i) => read(Math.max(0, Math.min(last, k - 4 + i)), depth));
      return [0, 1, 2, 3].map((c) => around.reduce((sum, v) => sum + v[c]!, 0) / 9) as [number, number, number, number];
    };
    const at = Array.from({ length: count }, (_, n) => Math.round(from + n * step));
    return { body: at.map((k) => smooth(k, deep)), bare: at.map((k) => smooth(k, deep)), line: at.map((k) => smooth(k, 0)) };
  },
}));
const tip = await import("../src/menu/hover-tip");
const menu = await import("../src/menu/dock-menu");
const panel = await import("../src/menu/panel");
const preview = await import("../src/menu/window-preview");
const flyout = await import("../src/menu/media-flyout");
const chart = await import("../src/menu/chart-panel");
const { dropScreen } = await import("../src/menu/drop");
const { SNAP, colourOf, dropMotion, dropPace } = await import("../src/menu/drop-shape");
const { barOpacity, barTone, glassPictureOpacity, popupTheme } = await import("../src/menu/popup");
const { Window: BarWindow } = await import("../src/window");

type Box = { x: number; y: number; width: number; height: number };
type Raster = import("../src/glass/crystal").Raster;
type Edge = "bottom" | "left" | "top" | "right";
interface Scene {
  name: string;
  kind: "motion" | "bar";
  edge: Edge;
  full: boolean;
  scale: number;
  light: boolean;
  material: string;
  look: Record<string, unknown>;
  /** The full bar takes the colour of the app in front (`fullFollowsApp`), here this one (null: none in front). */
  app?: string | null;
  opacity?: number;
  /** The bar's edge is a wave this high (config.waveHeight); none: straight. */
  wave?: number;
  /** Tiles placed elsewhere along the bar (logical px). */
  tiles?: Partial<Record<Tile, number>>;
  /** The popups open as the pointer comes, before the wave has risen under them. */
  quick?: boolean;
  /** The finance tiles' chart panel opens from the menu's tile in place of the menu. */
  chart?: boolean;
}
/** The user's bar: full, bottom, light glass in dark, acrylic, reserving its strip, painted in the app's colour, the glass bending the wallpaper, opaque, elastic at 65. */
const USER = { kind: "bar", edge: "bottom", full: true, scale: 1, light: false, material: "light", look: { opening: "drop", animation: "elastic", transparency: "bar" }, opacity: 1 } as const;
const DARK_APP = "rgb(31,31,31)";
const LIGHT_APP = "rgb(243,243,243)";
const SCENES: Scene[] = [
  { ...USER, name: "user-bar-dark-app", kind: "motion", app: DARK_APP },
  { ...USER, name: "user-bar-light-app", app: LIGHT_APP },
  { ...USER, name: "user-bar-no-app", app: null },
  { ...USER, name: "crystal-dark-app", material: "crystal", app: DARK_APP },
  { ...USER, name: "crystal-light-app", material: "crystal", app: LIGHT_APP },
  { ...USER, name: "crystal-no-app", material: "crystal", app: null },
  { ...USER, name: "pearl-full", material: "pearl", light: true, app: null },
  { name: "bottom-floating-dark-smooth", kind: "motion", edge: "bottom", full: false, scale: 1, light: false, material: "default", look: { opening: "drop", animation: "smooth" } },
  { name: "bottom-floating-light-elastic", kind: "bar", edge: "bottom", full: false, scale: 1, light: true, material: "default", look: { opening: "drop", animation: "elastic" } },
  { name: "bottom-full-light-elastic-150", kind: "motion", edge: "bottom", full: true, scale: 1.5, light: true, material: "default", look: { opening: "drop", animation: "elastic" }, app: "rgb(43,87,151)" },
  { name: "left-floating-seethrough-pearl", kind: "motion", edge: "left", full: false, scale: 1, light: false, material: "pearlDark", look: { opening: "drop", animation: "smooth", transparency: "custom", opacity: 45 } },
  { ...USER, name: "wave-12-dark-app", kind: "motion", app: DARK_APP, wave: 12 },
  { ...USER, name: "wave-12-light-app", kind: "motion", app: LIGHT_APP, wave: 12 },
  { ...USER, name: "wave-20-dark-app", kind: "motion", app: DARK_APP, wave: 20 },
  { ...USER, name: "wave-20-light-app", kind: "motion", app: LIGHT_APP, wave: 20 },
  { ...USER, name: "wave-8-wallpaper", kind: "motion", app: null, wave: 8, quick: true },
  { ...USER, name: "wave-8-dark-app", kind: "motion", app: DARK_APP, wave: 8, quick: true },
  { ...USER, name: "wave-12-pearl", kind: "motion", material: "pearl", light: true, app: null, wave: 12 },
  { ...USER, name: "wave-12-pearl-dark", kind: "motion", material: "pearlDark", app: null, wave: 12 },
  { ...USER, name: "wave-12-left-150", kind: "motion", edge: "left", scale: 1.5, app: DARK_APP, wave: 12 },
  // The other edges, a tile by a floating bar's rounded end, and the finance tiles' chart panel.
  { name: "top-floating-dark-smooth", kind: "bar", edge: "top", full: false, scale: 1, light: false, material: "default", look: { opening: "drop", animation: "smooth" } },
  { name: "right-full-light-elastic", kind: "bar", edge: "right", full: true, scale: 1, light: true, material: "default", look: { opening: "drop", animation: "elastic" } },
  { name: "bottom-floating-end-smooth", kind: "bar", edge: "bottom", full: false, scale: 1, light: false, material: "default", look: { opening: "drop", animation: "smooth" }, tiles: { panel: 140 + 28 } },
  { ...USER, name: "chart-user-bar", app: LIGHT_APP, chart: true },
];

/** The screen the scene is on, logical px of the harness (physical: times the scene's scale). */
const SCREEN = { width: 1500, height: 960 };
const BAR = 48;
const MARGIN = 8;
/** The tiles along the bar (logical px): the panel's, the menu's and the tip's, then the preview's and the flyout's. */
const TILES = { panel: 300, menu: 820, tip: 1180, preview: 520, flyout: 1050 };
const SIDE_TILES = { panel: 200, menu: 520, tip: 800, preview: 300, flyout: 650 };
type Tile = keyof typeof TILES;

let scene = SCENES[0]!;
const px = (logical: number) => Math.round(logical * scene.scale);
/** The bar's body and the dock window's box on the screen, physical px: a full bar's window reaches over the app above it (theme.ts windowOverlapPx). */
function barRect(): { body: Box; window: Box } {
  const { width, height } = { width: px(SCREEN.width), height: px(SCREEN.height) };
  if (scene.edge === "bottom" || scene.edge === "top") {
    const y = scene.edge === "bottom" ? height - px(BAR + (scene.full ? 0 : MARGIN)) : scene.full ? 0 : px(MARGIN);
    const body = scene.full ? { x: 0, y, width, height: px(BAR) } : { x: px(140), y, width: px(SCREEN.width - 280), height: px(BAR) };
    const overlap = scene.full && scene.edge === "bottom" ? px(windowOverlapPx()) : 0;
    return { body, window: { ...body, y: body.y - overlap, height: body.height + overlap } };
  }
  const x = scene.edge === "left" ? (scene.full ? 0 : px(MARGIN)) : width - px(BAR + (scene.full ? 0 : MARGIN));
  const body = scene.full ? { x, y: 0, width: px(BAR), height } : { x, y: px(60), width: px(BAR), height: px(SCREEN.height - 120) };
  return { body, window: body };
}
const across = () => scene.edge === "bottom" || scene.edge === "top";
const tileAt = (id: Tile) => px(scene.tiles?.[id] ?? (across() ? TILES : SIDE_TILES)[id]);
const tileOf = (node: string) => (Object.keys(TILES) as Tile[]).find((id) => node === `drop-tile-${id}`) ?? null;

DockWindow.nodeScreenRect = (id: string) => (id === GLASS_BAR ? barRect().body : null);
DockWindow.nodeCenter = (id: string) => (id === "app:drop-app" ? tileAt("preview") : tileOf(id) ? tileAt(tileOf(id)!) : null);
DockWindow.nodeCenterAsync = async (id: string) => DockWindow.nodeCenter(id);
DockWindow.along = (p) => (across() ? (p?.x ?? 0) : (p?.y ?? 0));
DockWindow.scale = () => scene.scale;
// As the dock places them, beside its window, `past` further where its wave reaches past it.
DockWindow.placePopup = (width, height, gap, area, center, _fallback, past = 0) => {
  const r = barRect().window;
  const at = center ?? (across() ? area.x + area.width / 2 : area.y + area.height / 2);
  const y = Math.max(area.y + gap, Math.min(Math.round(at - height / 2), area.y + area.height - height - gap));
  const x = Math.max(area.x + gap, Math.min(Math.round(at - width / 2), area.x + area.width - width - gap));
  if (scene.edge === "left") return { x: r.x + r.width + gap + past, y };
  if (scene.edge === "right") return { x: r.x - gap - past - width, y };
  if (scene.edge === "top") return { x, y: r.y + r.height + gap + past };
  return { x, y: r.y - gap - past - height };
};

// ---------- the screen behind: the wallpaper and the bar, as the dock and its glass draw them ----------

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const WALL = [
  [0, [15, 32, 39]],
  [0.3, [44, 83, 100]],
  [0.55, [201, 162, 39]],
  [0.78, [176, 48, 106]],
  [1, [233, 236, 245]],
] as const;
/** The wallpaper, a 135° gradient, physical px (opaque). */
function wallpaper(width: number, height: number): Raster {
  const r = raster(width, height);
  const d = Math.SQRT1_2;
  const half = (width * d + height * d) / 2;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const t = ((x - width / 2) * d + (y - height / 2) * d) / (2 * half) + 0.5;
      let i = 1;
      while (i < WALL.length - 1 && t > WALL[i]![0]) i++;
      const [a, ca] = WALL[i - 1]!;
      const [b, cb] = WALL[i]!;
      const k = Math.max(0, Math.min(1, (t - a) / (b - a)));
      const at = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) r.data[at + c] = clamp255(ca[c]! + (cb[c]! - ca[c]!) * k);
      r.data[at + 3] = 255;
    }
  return r;
}
/** `colour` at `alpha` over `box` of `to` (opaque). */
function paint(to: Raster, box: Box, colour: readonly number[], alpha: number) {
  for (let y = Math.max(0, box.y); y < Math.min(to.height, box.y + box.height); y++)
    for (let x = Math.max(0, box.x); x < Math.min(to.width, box.x + box.width); x++) {
      const at = (y * to.width + x) * 4;
      for (let c = 0; c < 3; c++) to.data[at + c] = clamp255(to.data[at + c]! * (1 - alpha) + colour[c]! * alpha);
    }
}
/** A premultiplied picture at `opacity` over `to` (opaque) at `x`, `y`. */
function lay(to: Raster, picture: Raster, x0: number, y0: number, opacity: number) {
  for (let y = 0; y < picture.height; y++)
    for (let x = 0; x < picture.width; x++) {
      const tx = x0 + x;
      const ty = y0 + y;
      if (tx < 0 || ty < 0 || tx >= to.width || ty >= to.height) continue;
      const from = (y * picture.width + x) * 4;
      const a = (picture.data[from + 3]! / 255) * opacity;
      if (!a) continue;
      const at = (ty * to.width + tx) * 4;
      for (let c = 0; c < 3; c++) to.data[at + c] = clamp255(picture.data[from + c]! * opacity + to.data[at + c]! * (1 - a));
    }
}
function cropped(from: Raster, box: Box): Raster {
  const r = raster(box.width, box.height);
  for (let y = 0; y < box.height; y++) r.data.set(from.data.subarray(((box.y + y) * from.width + box.x) * 4, ((box.y + y) * from.width + box.x + box.width) * 4), y * box.width * 4);
  return r;
}

/** What the screen shows behind the popups, physical px: the wallpaper and the bar. */
let screen: Raster = raster(1, 1);
function drawScreen() {
  screen = wallpaper(px(SCREEN.width), px(SCREEN.height));
  const { body, window: win } = barRect();
  const strip = followsAppColor() ? appColor.color : null;
  // The app whose colour the bar takes fills the screen beside it (maximized), under the popups.
  if (strip && scene.full) {
    const beside = {
      bottom: { x: 0, y: 0, width: screen.width, height: win.y },
      top: { x: 0, y: win.y + win.height, width: screen.width, height: screen.height - win.y - win.height },
      left: { x: win.x + win.width, y: 0, width: screen.width - win.x - win.width, height: screen.height },
      right: { x: 0, y: 0, width: win.x, height: screen.height },
    };
    paint(screen, beside[scene.edge], colourOf(strip), 1);
  }
  // The bar's inner edge.
  const inner = ({ bottom: "top", top: "bottom", left: "right", right: "left" } as const)[scene.edge];
  if (glassBar() && scene.full) {
    // As glass/glass-window.tsx asks for its picture: the bar's slab over the wallpaper it bends, or over the app's colour flat.
    const refracts = !strip && (config.glassWallpaper || pearlBar()) && reservesSpace();
    const wall = refracts ? cropped(screen, win) : strip ? (() => {
      const flat = raster(win.width, win.height);
      paint(flat, { x: 0, y: 0, width: win.width, height: win.height }, colourOf(strip), 1);
      for (let i = 3; i < flat.data.length; i += 4) flat.data[i] = 255;
      return flat;
    })() : null;
    const pearl = pearlBar() ? pearlOf(inner) : undefined;
    const slab = wall || pearl ? { x: body.x - win.x, y: body.y - win.y, w: body.width, h: body.height, r: 0 } : undefined;
    const result = buildScene(wall ?? raster(win.width, win.height), { pearl, inner, shadow: config.bottomMargin, bodies: [], glass: glassOf(), scale: scene.scale, slab });
    if (wall) glassUi.tone = result.tone;
    glassUi.strip = refracts ? null : strip;
    glassUi.refracting = refracts;
    glassUi.rims = refracts ? null : { x: 0, y: 0, width: win.width / scene.scale, height: win.height / scene.scale };
    setGlassEdge("rim", slab ? edgeRow(result.shown, slab, inner, 0, rimOf(scene.scale)) : null);
    if (pearl && slab) {
      nacreOver(result.shown, slab, pearl, scene.scale);
      setPearl(NOWHERE, { x: 0, y: 0, w: slab.w / scene.scale, h: slab.h / scene.scale, r: 0, scale: scene.scale, inner });
    } else setPearl(null);
    // As dock/Dock.tsx lays it: the app's colour under the glass where it paints it, the picture over it at the bar's opacity.
    if (strip) paint(screen, win, colourOf(strip), 1);
    if (!slab) paint(screen, body, colourOf(glassOverApps(barOpacity())), colourOf(glassOverApps(barOpacity()))[3]);
    lay(screen, result.shown, win.x, win.y, refracts ? 1 : glassPictureOpacity());
  } else {
    setGlassEdge("rim", null);
    setPearl(null);
    const fill = strip && scene.full ? colourOf(strip) : [...barTone(), barOpacity()];
    paint(screen, scene.full ? win : body, fill, fill[3] ?? 1);
  }
}

/** The crest's canvas over the bar's edge (logical px of the screen), as wave-window.tsx update() lays its window: past the line it stands on, as far as it rises; null with a straight edge. */
function wavePlace() {
  if (!waveBar()) return null;
  const s = scene.scale;
  const { body } = barRect();
  const room = Math.ceil(crestTop(crest.settings) * s + 2) / s;
  const over = scene.edge === "bottom" && followsAppColor() && !glassBar() ? barOverlapPx() : 0;
  const box = scene.edge === "bottom" ? { x: body.x / s, y: body.y / s - over - room, width: body.width / s, height: room } : { x: (body.x + body.width) / s, y: body.y / s, width: room, height: body.height / s };
  return { box, pixels: { width: Math.round(box.width * s), height: Math.round(box.height * s) } };
}
// The drops read the bar from what is drawn here, as from the screen: the screen behind, and the wave over it as its canvas shows it now.
dropScreen.read = async (rect) => {
  const width = Math.max(0, rect.right - rect.left);
  const height = Math.max(0, rect.bottom - rect.top);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(screen.width - 1, rect.left + x));
      const sy = Math.max(0, Math.min(screen.height - 1, rect.top + y));
      data.set(screen.data.subarray((sy * screen.width + sx) * 4, (sy * screen.width + sx) * 4 + 4), (y * width + x) * 4);
    }
  const wave = wavePlace();
  if (wave) {
    const s = scene.scale;
    const [ox, oy] = [Math.round(wave.box.x * s), Math.round(wave.box.y * s)];
    const picture = r.app.canvas(WAVE).getContext("2d").getImageData(0, 0, wave.pixels.width, wave.pixels.height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const [wx, wy] = [rect.left + x - ox, rect.top + y - oy];
        if (wx < 0 || wy < 0 || wx >= picture.width || wy >= picture.height) continue;
        const from = (wy * picture.width + wx) * 4;
        const a = picture.data[from + 3]! / 255;
        const at = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) data[at + c] = picture.data[from + c]! * a + data[at + c]! * (1 - a);
      }
  }
  return { width, height, data };
};

// ---------- the popups' windows, drawn here ----------

const shot = store({ rev: 0, screen: 0, sheet: [] as { label: string; files: string[]; crop: Box; zoom: number }[] });
/** The harness window: the screen at the largest scene scale, and the contact sheets. */
const CANVAS = { width: 2400, height: 1800 };
interface Fake {
  view: () => VNode;
  bounds: Box | null;
  shown: boolean;
  opacity: number;
}
const windows = new Map<string, Fake>();
/** The frames asked for and not yet run: the harness runs them as it steps its clock. */
let frames: ((time: number) => void)[] = [];
let clock = 0;
let r: Awaited<ReturnType<typeof createTestRenderer>>;
let handles = 0x7f000000;
/** The drops' canvases: a headless renderer has no frames, at which their drawing would be sent, so the harness sends it (a read sends what was drawn first). */
const contexts = new Set<import("@tarve/core").CanvasRenderingContext2D>();
const bump = () => void (shot.rev = shot.rev + 1);
const fake = (id: string, view: () => VNode) => {
  const w: Fake = { view, bounds: null, shown: false, opacity: 1 };
  windows.set(id, w);
  const hwnd = ++handles;
  return {
    id,
    ready: Promise.resolve(),
    closed: new Promise(() => {}),
    nativeHandle: () => hwnd,
    onEvent: () => () => {},
    onFocusChange: () => () => {},
    onWindowChange: () => () => {},
    onScreensChange: () => () => {},
    screens: async () => ({ screens: [{ x: 0, y: 0, width: px(SCREEN.width), height: px(SCREEN.height), scale: scene.scale, primary: true, workArea: { x: 0, y: 0, width: px(SCREEN.width), height: px(SCREEN.height) } }], cursor: { x: 0, y: 0 } }),
    update() {},
    flush() {},
    activate() {},
    setBounds(b: Box) {
      w.bounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      bump();
    },
    setMaxFps() {},
    layout: (ids: string[]) => r.app.layout(ids),
    layoutAsync: (ids: string[]) => r.app.layoutAsync(ids),
    canvas: (canvasId: string) => {
      const real = r.app.canvas(canvasId);
      return { ...real, getContext: (type: "2d") => contexts.add(real.getContext(type)) && real.getContext(type) };
    },
    show() {
      w.shown = true;
      bump();
    },
    hide() {
      w.shown = false;
      bump();
    },
    setOpacity(v: number) {
      w.opacity = v;
      bump();
    },
    requestAnimationFrame: (run: (time: number) => void) => frames.push(run),
    cancelAnimationFrame: () => {},
    clipboard: { writeText: async () => {} },
  };
};
const app = { openWindow: (view: () => VNode, options: { id: string }) => fake(options.id, view), onEvent: () => () => {} } as unknown as AppHandle;
statusPoller.acquire = () => () => {};
await Promise.all([tip.initHoverTip(app), menu.initDockMenu(app), panel.initPanels(app), preview.initWindowPreview(app), flyout.initMediaFlyout(app), chart.initChartPanel(app)]);

/** A window's view down to its <Window>: its style and content. */
function windowOf(w: Fake): { style: Record<string, unknown>; children: VNode } {
  let node: VNode = w.view();
  while (typeof node.type === "function" && node.type !== BarWindow) node = (node.type as (props: unknown) => VNode)(node.props);
  return { style: (node.props.style ?? {}) as Record<string, unknown>, children: node.props.children as VNode };
}

function Screen() {
  void shot.rev;
  const s = scene.scale;
  const placed: VNode[] = [];
  for (const [id, w] of windows) {
    // The second panel window draws the same ids as the first: only one of them at a time.
    if (id === "panel-2" && !w.shown) continue;
    if (id === "panel" && windows.get("panel-2")?.shown && !w.shown) continue;
    const b = w.bounds ?? { x: -px(3000), y: 0, width: px(600), height: px(1200) };
    const { style, children } = windowOf(w);
    placed.push(
      <View key={id} style={{ ...style, position: "absolute", left: w.shown ? b.x / s : -3000, top: b.y / s, width: b.width / s, height: b.height / s, opacity: w.opacity }}>
        {children}
      </View>,
    );
  }
  const wave = wavePlace();
  return (
    <View style={{ position: "absolute", left: 0, top: 0, width: SCREEN.width, height: SCREEN.height, transform: { scale: s, originX: 0, originY: 0 }, overflow: "hidden" }}>
      <Image src={{ rgba: new Uint8Array(screen.data.buffer), width: screen.width, height: screen.height, cacheKey: `drop-screen:${shot.screen}` }} width={SCREEN.width} height={SCREEN.height} fit="fill" style={{ position: "absolute", left: 0, top: 0, radius: 0 }} />
      {wave ? <canvas id={WAVE} width={wave.pixels.width} height={wave.pixels.height} style={{ position: "absolute", left: wave.box.x, top: wave.box.y, width: wave.box.width, height: wave.box.height }} /> : null}
      {placed}
    </View>
  );
}

/** The wave's canvas: behind the popups', over the bar's edge, drawn as its window draws it (wave-window.tsx draw), without rendering the screen. */
const WAVE = "drop-wave";
function drawWave() {
  const at = wavePlace();
  if (!at) return;
  const s = scene.scale;
  const { width, height } = at.pixels;
  const ctx = r.app.canvas(WAVE).getContext("2d");
  ctx.clearRect(0, 0, width, height);
  const bottom = scene.edge === "bottom";
  // The bar's row just inside the line the crest stands on, device px of the screen.
  const rim = glassEdge.rim;
  const deep = rim ? rimOf(s) : 0;
  const inside = bottom ? Math.round((at.box.y + at.box.height) * s) + deep : Math.round(at.box.x * s) - 1 - deep;
  const start = Math.round((bottom ? at.box.x : at.box.y) * s);
  for (let i = 0; i < (bottom ? width : height); i++) {
    const h = crest.heightAt((i + 0.5) / s, span()) * s;
    if (h <= 0) continue;
    const [sx, sy] = bottom ? [start + i, inside] : [inside, start + i];
    const k = (Math.max(0, Math.min(screen.height - 1, sy)) * screen.width + Math.max(0, Math.min(screen.width - 1, sx))) * 4;
    const colour = `${screen.data[k]},${screen.data[k + 1]},${screen.data[k + 2]}`;
    const whole = Math.floor(h);
    const paintRun = (from: number, run: number, alpha: number, of = colour) => {
      ctx.fillStyle = `rgba(${of},${alpha})`;
      if (bottom) ctx.fillRect(i, height - from - run, 1, run);
      else ctx.fillRect(from, i, run, 1);
    };
    if (whole > 0) paintRun(0, whole, 1);
    if (h > whole) paintRun(whole, 1, h - whole);
    // The glass's hairline along its outline.
    if (rim) {
      const p = Math.min((bottom ? rim.width : rim.height) - 1, i) * (bottom ? 1 : rim.width) * 4;
      for (let low = Math.max(0, Math.floor(h - 1)); low < h; low++) paintRun(low, 1, Math.min(low + 1, h) - Math.max(low, h - 1), `${rim.rgba[p]},${rim.rgba[p + 1]},${rim.rgba[p + 2]}`);
    }
  }
  ctx.getImageData(0, 0, 1, 1);
}

function Sheet() {
  const sheet = shot.sheet;
  return (
    <Column style={{ background: "#1b1b1f", padding: 10, gap: 10 }}>
      {sheet.map((row) => (
        <Column key={row.label} style={{ gap: 4 }}>
          <Text size={13} weight={700} color="#ffffff">
            {row.label}
          </Text>
          <Row style={{ wrap: true, gap: 6, rowGap: 6 }}>
            {row.files.map((file, i) => (
              <Column key={file} style={{ gap: 2 }}>
                <View style={{ position: "relative", width: row.crop.width * row.zoom, height: row.crop.height * row.zoom, overflow: "hidden" }}>
                  <Image src={file} width={CANVAS.width * row.zoom} height={CANVAS.height * row.zoom} style={{ position: "absolute", left: -row.crop.x * row.zoom, top: -row.crop.y * row.zoom }} />
                </View>
                <Text size={10} color="#cfd2dc">
                  {file.match(/-(\d+)\.png$/)?.[1] ?? `${i}`}
                </Text>
              </Column>
            ))}
          </Row>
        </Column>
      ))}
    </Column>
  );
}

const mode = store({ sheet: false });
r = await createTestRenderer(
  () => (
    <Window title="drop" width={CANVAS.width} height={CANVAS.height} theme={popupTheme()}>
      {mode.sheet ? <Sheet /> : <Screen />}
    </Window>
  ),
  { headless: true, renderer: "cpu", renderAfterHandlers: false, onError: ({ error, source }) => console.error(`[${source}]`, error) },
);

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Runs what the popups asked of their next frame, at `ms` on, and lets the harness draw it: the wave steps first, as its window's frame comes, and the drops meet it as it is then. */
async function step(ms: number) {
  clock += ms;
  if (waveBar()) {
    crest.step(ms / 1000);
    drawWave();
  }
  const now = frames;
  frames = [];
  for (const run of now) run(clock);
  for (const ctx of contexts) ctx.getImageData(0, 0, 1, 1);
  await sleep(4);
  await r.waitForIdle({ timeout: 2000 });
}
/** Lets what the popups await (their screens, their measures) answer, stepping no clock. */
async function settle() {
  for (let i = 0; i < 6; i++) {
    await sleep(15);
    await r.waitForIdle({ timeout: 2000 });
  }
}

const TALL = {
  id: "drop-tall",
  width: 380,
  View: () => (
    <Column style={{ gap: 10 }}>
      {Array.from({ length: 16 }, (_, i) => (
        <Row key={i} style={{ gap: 10, align: "center", height: 30 }}>
          <View style={{ width: 22, height: 22, radius: 6, background: ["#4f8ef7", "#f7b84f", "#4fd18b", "#e2577a"][i % 4] }} />
          <Text size={13}>{`Linha ${i + 1} do painel alto`}</Text>
        </Row>
      ))}
    </Column>
  ),
};
/** A finance tile's series, a month of made-up days: nothing is fetched. */
const CHART: import("../src/menu/chart-panel").ChartSource = {
  key: "drop-chart",
  anchor: "drop-tile-menu",
  title: "PETR4",
  brand: { color: "#0a7d3c", letter: "P" },
  mode: "price",
  ranges: [{ value: "1m", label: "1M" }],
  range: "1m",
  compares: [{ value: "none", label: "—" }],
  compare: "none",
  load: async () => ({ currency: "BRL", asOf: Date.UTC(2026, 0, 31), points: Array.from({ length: 31 }, (_, i) => ({ at: Date.UTC(2026, 0, i + 1), v: 36 + 2 * Math.sin(i / 4) + i / 10 })) }),
  format: (v) => v.toFixed(2),
  source: "—",
};
const MENU = {
  title: "Visual Studio Code",
  subtitle: "2 janelas",
  sections: [
    [
      { label: "Fixar na barra de tarefas", icon: { fluent: 0xe718 }, onSelect() {} },
      { label: "Nova janela", icon: { fluent: 0xe8a7 }, onSelect() {} },
    ],
    [{ label: "Fechar todas as janelas", icon: { fluent: 0xe711 }, danger: true, onSelect() {} }],
  ],
};
// The preview's one window: one the machine has (its picture is never drawn), under a title of the harness's.
const shown = win32.explorerTray() ?? win32.topWindowAt(1, 1);
desktop.apps = [{ key: "drop-app", exe: "C:\\Windows\\explorer.exe", windows: shown ? [{ hwnd: shown, title: "Documentos — Explorador de Arquivos" }] : [] } as never];
Object.assign(media, { active: true, title: "Nome da faixa", artist: "Artista", album: "", app: "", duration: 0, playing: true });
config.hoverPreview = true;
config.previewDelay = 0;

const saved: string[] = [];
const FRAME_MS = 1000 / 60;
/** Frames an opening and a close are recorded for: a tall panel's opening (some 700 ms, its window cloaked for two frames first) and close (some 410 ms) whole. */
const OPENING = 50;
const CLOSING = 30;
for (const s of SCENES) {
  if (only && s.name !== only) continue;
  scene = s;
  taskbarPrefs.edge = s.edge;
  config.mode = s.full ? "full" : "floating";
  config.material = s.material as typeof config.material;
  config.colorMode = s.light ? "light" : "dark";
  config.reserveSpace = s.app !== undefined;
  config.fullFollowsApp = s.app !== undefined;
  config.glassWallpaper = true;
  config.acrylic = true;
  config.opacity = s.opacity ?? 1;
  config.motion = s.look.animation === "elastic" ? "elastic" : "smooth";
  config.elasticity = 65;
  config.autoHide = false;
  config.barEdge = s.wave ? "wave" : "straight";
  config.waveHeight = s.wave ?? 12;
  appColor.color = s.app ?? null;
  crest = new Wave({ height: waveHeight(), ...waveCrest(), still: false });
  modeShown.light = s.light;
  config.panels = { "@look": s.look };
  mode.sheet = false;
  drawScreen();
  shot.screen++;
  bump();
  await settle();
  const files: string[] = [];
  const capture = async (tag: string) => {
    const file = join(out, `${s.name}-${tag}-${String(files.length).padStart(3, "0")}.png`);
    await r.capture(file);
    files.push(file);
    return file;
  };
  const record = async (tag: string, count: number, during?: (i: number) => void) => {
    const list: string[] = [];
    for (let i = 0; i < count; i++) {
      during?.(i);
      await step(FRAME_MS);
      list.push(await capture(tag));
    }
    return list;
  };
  const along = (id: Tile) => {
    const b = barRect().body;
    return { bottom: { x: tileAt(id), y: b.y }, top: { x: tileAt(id), y: b.y + b.height }, left: { x: b.x + b.width, y: tileAt(id) }, right: { x: b.x, y: tileAt(id) } }[s.edge];
  };
  /** The pointer on tile `id` of the bar, or off it (null): the wave's crest follows it (lights.tsx wavePointer). */
  const pointAt = (id: Tile | null) => {
    if (!waveBar()) return;
    const start = s.edge === "bottom" ? barRect().body.x : barRect().body.y;
    crest.pointer(id === null ? null : (tileAt(id) - start) / s.scale);
  };
  /** Frames with nothing of the popups under way, for the wave to come where the pointer has it. */
  const idle = async (count: number) => {
    for (let i = 0; i < count; i++) await step(FRAME_MS);
  };
  // The pointer rests on the panel's tile as the three open; it leaves for the panel half way into the drop.
  pointAt("panel");
  if (!s.quick) await idle(40);
  // The panel, the menu (or the chart panel) and the tip open on the same frame, and close on the same frame.
  void panel.openPanel(TALL, "drop-tile-panel");
  if (s.chart) void chart.openChartPanel(CHART);
  else menu.showDockMenu(MENU, { at: along("menu") });
  tip.hoverTip("drop-tile-tip", () => ["12:00", "segunda-feira, 1 de janeiro"], true);
  await sleep(600);
  await settle();
  // Their windows show (cloaked for two frames), then the drops run.
  const opening = await record("open", OPENING, (i) => i === 10 && pointAt(null));
  await idle(60);
  const rest = [await capture("rest")];
  // The pointer comes back to the bar at the menu's tile, which closes them.
  pointAt("menu");
  // Its promise waits for Windows to report the window hidden, which a fake never does.
  void panel.closePanel();
  if (s.chart) chart.closeChartPanel();
  else menu.closeDockMenu();
  tip.hideTip();
  const closing = await record("close", CLOSING);
  let second: { opening: string[]; rest: string[]; closing: string[] } | null = null;
  let turned: string[] = [];
  if (s.kind === "motion") {
    // The window preview and the media flyout, likewise: the pointer on the preview's tile, then off it to the preview.
    pointAt(null);
    if (s.quick) await idle(60);
    pointAt("preview");
    if (!s.quick) await idle(40);
    preview.hoverApp("drop-app", true);
    void flyout.toggleMediaFlyout("drop-tile-flyout");
    await sleep(600);
    await settle();
    const opened = await record("open2", OPENING, (i) => i === 10 && pointAt(null));
    await idle(60);
    const still = [await capture("rest2")];
    // Along the bar to the flyout's tile as they close.
    pointAt("flyout");
    preview.hoverApp("drop-app", false);
    preview.hidePreview(true);
    flyout.hideMediaFlyout();
    second = { opening: opened, rest: still, closing: await record("close2", CLOSING) };
    // Turned around: opened, closed 10 frames in, opened again 5 frames into the close.
    pointAt("panel");
    void panel.openPanel(TALL, "drop-tile-panel");
    await sleep(300);
    await settle();
    turned = await record("turn", 36, (i) => {
      if (i === 10) void panel.closePanel();
      if (i === 15) void panel.openPanel(TALL, "drop-tile-panel");
    });
    void panel.closePanel();
    pointAt(null);
    for (let i = 0; i < 20; i++) await step(FRAME_MS);
  }
  saved.push(...files);

  // The contact sheets: each popup by the bar, frame by frame (capture px: physical px of the scene).
  const bar = barRect().body;
  /** A `w` x `h` crop (across a bottom bar) by tile `id`, from the bar's middle outwards. */
  const cropOf = (id: Tile, w: number, h: number) => {
    const t = Math.max(0, tileAt(id) - w / 2);
    return {
      bottom: { x: t, y: bar.y + bar.height / 2 - h, width: w, height: h },
      top: { x: t, y: bar.y + bar.height / 2, width: w, height: h },
      left: { x: bar.x + bar.width / 2, y: t, width: h, height: w },
      right: { x: bar.x + bar.width / 2 - h, y: t, width: h, height: w },
    }[s.edge];
  };
  const whole = { x: 0, y: 0, width: px(SCREEN.width), height: px(SCREEN.height) };
  type Row = { label: string; files: string[]; crop: Box; zoom: number };
  const row = (label: string, list: string[], crop: Box, zoom = 1, from = 0, to = list.length): Row => ({ label: `${s.name}: ${label}`, files: list.slice(from, to), crop, zoom });
  /** Every `n`th of `list`, from its `from`th on. */
  const every = (list: string[], n: number, from = 0) => list.filter((_, i) => i >= from && (i - from) % n === 0);
  /** Close by the bar, where the neck's foot is: `zoom` times as large; over a wave, as far again as its crest rises. */
  const near = (id: Tile, zoom: number) => [cropOf(id, px(200), px(90 + (s.wave ? Math.ceil(crestTop(crest.settings)) : 0))), zoom / s.scale] as const;
  // The tall panel, the menu and the tip large, by the bar: the opening at every third frame, the close at every second.
  const each: [string, string, Box, number][] = [
    ["panel", "tall panel", cropOf("panel", px(460), px(300)), 1.25],
    ["menu", "menu", cropOf("menu", px(360), px(320)), 1.25],
    ["tip", "tip", cropOf("tip", px(240), px(140)), 2],
  ];
  const popups: [string, Row[]][] = each.flatMap(([id, label, crop, zoom]): [string, Row[]][] => [
    [`${id}-open`, [row(`${label}, opening (every 3rd frame at 60 fps)`, every(opening, 3, 2), crop, zoom / s.scale)]],
    [`${id}-close`, [row(`${label}, closing (every 2nd frame at 60 fps)`, every(closing, 2), crop, zoom / s.scale)]],
  ]);
  const sheets: [string, Row[]][] = [];
  if (s.kind === "motion" && second) {
    sheets.push(
      ["overview", [row("panel, menu, tip opening (every 3rd frame at 60 fps)", every(opening, 3, 2), whole, 0.2 / s.scale), row("closing (every 2nd)", every(closing, 2), whole, 0.2 / s.scale)]],
      ["overview-2", [row("preview, flyout opening (every 3rd frame)", every(second.opening, 3, 2), whole, 0.2 / s.scale), row("closing (every 2nd)", every(second.closing, 2), whole, 0.2 / s.scale)]],
      ...popups,
      ["preview", [row("window preview, opening (every 2nd frame)", every(second.opening, 2, 2), cropOf("preview", px(380), px(300)), 1), row("closing", every(second.closing, 2), cropOf("preview", px(380), px(300)), 1)]],
      ["flyout", [row("media flyout, opening (every 2nd frame)", every(second.opening, 2, 2), cropOf("flyout", px(420), px(300)), 1), row("closing", every(second.closing, 2), cropOf("flyout", px(420), px(300)), 1)]],
      ["panel-turned", [row("opened, closed at frame 10, opened again at 15", turned, cropOf("panel", px(460), px(260)), 1, 0, 36)]],
      ["necks", [row("panel by its tile, x2", every(opening, 2, 6), ...near("panel", 2)), row("menu by its tile, x2", every(opening, 2, 6), ...near("menu", 2))]],
    );
    if (s.wave)
      sheets.push(
        [
          "rest",
          [
            row("at rest, the pointer gone: panel", rest, cropOf("panel", px(460), px(200)), 1),
            row("menu", rest, cropOf("menu", px(360), px(200)), 1),
            row("tip, x1.5", rest, cropOf("tip", px(240), px(140)), 1.5),
            row("preview", second.rest, cropOf("preview", px(380), px(200)), 1),
            row("flyout", second.rest, cropOf("flyout", px(420), px(200)), 1),
          ],
        ],
        ["necks-close", [row("panel closing by its tile, x2", closing, ...near("panel", 2), 0, 16), row("menu closing under the pointer, x2", closing, ...near("menu", 2), 0, 16)]],
        ["necks-2", [row("preview by its tile, x2", every(second.opening, 2, 6), ...near("preview", 2)), row("tip by its tile, x2", every(opening, 2, 6), ...near("tip", 2))]],
      );
  } else {
    // Six frames in a row at 60 fps where the neck parts (or joins, closing) and where the foot narrows
    // off the bar (or widens back onto it), large: for the panel and the menu (or the chart panel).
    const motion = s.look.animation === "elastic" ? "elastic" : "smooth";
    /** The frame of a recording at which the drop of a surface `size` big (√ of its area, logical px) first reaches `p` of its way: an opening's from its third frame (two cloaked first), a close's from its first. */
    const frameAt = (size: number, open: boolean, p: number) => {
      const m = dropMotion();
      m.set(open ? 0 : 1);
      m.turn(open, dropPace({ motion, bounce: 0.59, speed: 1, dropSpeed: 1 }, size));
      let t = 0;
      while ((open ? m.at < p : m.at > p) && m.step(1)) t++;
      return Math.round(t / FRAME_MS) + (open ? 2 : 0) - 1;
    };
    const six = (list: string[], at: number) => list.slice(Math.max(0, at), Math.max(0, at) + 6);
    // The surfaces' sizes as the harness lays them out: the panel's rows, the menu's items, the chart's plot.
    const sizes: [Tile, string, number][] = [
      ["panel", "tall panel", Math.sqrt(408 * 654)],
      ["menu", s.chart ? "chart panel" : "menu", s.chart ? Math.sqrt(360 * 300) : Math.sqrt(260 * 170)],
    ];
    const crop = (id: Tile) => [cropOf(id, px(300), px(110)), 3.6 / s.scale] as const;
    sheets.push(
      ...sizes.flatMap(([id, label, size]): [string, Row[]][] => [
        [`${id}-break-open`, [row(`${label}, opening: where its neck parts, frame by frame at 60 fps`, six(opening, frameAt(size, true, SNAP) + 1), ...crop(id))]],
        [`${id}-break-close`, [row(`${label}, closing: where its neck joins, frame by frame at 60 fps`, six(closing, frameAt(size, false, SNAP) - 3), ...crop(id))]],
        [`${id}-foot-open`, [row(`${label}, opening: its foot leaving the bar, frame by frame at 60 fps`, six(opening, frameAt(size, true, 0.24)), ...crop(id))]],
        [`${id}-foot-close`, [row(`${label}, closing: its foot coming back onto the bar, frame by frame at 60 fps`, six(closing, frameAt(size, false, 0.5)), ...crop(id))]],
      ]),
      ["look", [row(`${s.chart ? "chart panel" : "tall panel"}, opening (every 4th frame at 60 fps)`, every(opening, 4, 4).slice(0, 6), cropOf(s.chart ? "menu" : "panel", px(460), px(420)), 1.3 / s.scale)]],
    );
  }
  // One look at each scene's opening, for what only the shape's tests covered.
  if (s.kind === "motion") sheets.push(["look", [row("tall panel, opening (every 4th frame at 60 fps)", every(opening, 4, 4).slice(0, 6), cropOf("panel", px(460), px(420)), 1.3 / s.scale)]]);
  // Pages of at most PAGE frames, large: Tarve keeps 256 MB of decoded pictures, 14 of these screens.
  const PAGE = 6;
  for (const [name, list] of framesOnly ? [] : sheets) {
    const pages: Row[][] = [[]];
    let count = 0;
    for (const whole of list)
      for (let from = 0; from < whole.files.length; ) {
        if (count === PAGE) pages.push([]), (count = 0);
        const take = Math.min(PAGE - count, whole.files.length - from);
        pages.at(-1)!.push({ ...whole, files: whole.files.slice(from, from + take) });
        from += take;
        count += take;
      }
    for (const [i, page] of pages.entries()) {
      shot.sheet = [];
      await settle();
      shot.sheet = page;
      mode.sheet = true;
      // Its pictures decode as they load: until all are in.
      for (let i = 0; i < 6; i++) {
        await sleep(400);
        await r.waitForIdle({ timeout: 4000 });
      }
      const file = join(out, `sheet-${s.name}-${name}-${i + 1}.png`);
      await r.capture(file);
      saved.push(file);
    }
  }
}
console.log(saved.filter((f) => f.includes("sheet-")).join("\n"));
r.close();
process.exit(0);
