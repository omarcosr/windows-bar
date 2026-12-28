import { Image, View, setWindowPeek, store, type AppHandle, type ImageRgbaSource } from "@tarve/core";
import { Window } from "../window";
import { config, followsAppColor, glassBar, onConfigSaved, pearlBar, reservesSpace, waveBar } from "../config";
import { acrossShift, dockUi } from "../dock/state";
import { POPUP_RENDERER } from "../dock/surfaces";
import { refreshWave, restackWave } from "../dock/wave-window";
import { wallpaperPixels } from "../native/desktop-picture";
import { DockWindow, cloak } from "../native/dock-window";
import { blendsLinearAt } from "../native/colour-mode";
import { onShellEvent, onWatchChange, SPI_SETDESKWALLPAPER, SPI_SETWORKAREA } from "../native/shell-events";
import { isCloaked, setWindowPosOffThread, stayOnStrip, windowRect, type HWND, type Rect } from "../native/win32";
import { appColor } from "../services/app-color";
import { dockEdge } from "../services/taskbar-prefs";
import { barOpacity } from "../menu/popup";
import { ui } from "../theme";
import { raster, toneOf, type Body, type Raster, type Side } from "./crystal";
import { PearlLayer, pearlOf, setPearl } from "./pearl";
import { sceneOf } from "./scene-worker";
import { GLASS_BAR, edgeDetail, edgeRow, glassEdge, glassOf, glassRims, glassUi, rimDepth, setGlassEdge, withoutEdge } from "./state";

/**
 * The bar's glass. It lies in a window of its own right behind the dock's, which then draws only its
 * content: its shadow reaches past the bar's inner edge, and a dock window tall enough for it would
 * take the clicks meant for the app there. This one lets the pointer through.
 *
 * The scene (the wallpaper behind the bar, made glass) is built in a Worker when the wallpaper, the layout or the glass changes; at rest nothing is drawn. A bar that
 * reserves no strip lies over apps, whose picture is not ours to bend: there the dock keeps its
 * blurred background and draws the reflections over it. Where the dock paints its strip in the colour
 * of the app in front, over this window, it draws the glass made for that colour itself.
 */
const TITLE = "WindowsBar Glass";
/** Room past the bar's inner edge for its shadow, in logical px. */
export const OVER = 28;

const picture = store({ shown: false, width: 0, height: 0, n: 0 });
/** What `picture` shows; its pixels stay out of the store, which would wrap them. */
let image: ImageRgbaSource | null = null;

let dock: AppHandle | undefined;
let handle: AppHandle | undefined;
let hwnd: HWND | null = null;

function GlassView() {
  return (
    <Window
      title={TITLE}
      width={640}
      height={76}
      frameless
      resizable={false}
      skipTaskbar
      clickThrough
      activation="never"
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      style={{ background: "rgba(0,0,0,0)" }}
    >
      <View style={{ position: "relative", flex: 1, opacity: dockUi.shown ? 1 : 0, transition: { opacity: { duration: 180, easing: "easeOut" } } }}>
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...(config.mode === "full" ? {} : acrossShift()) }}>
        {picture.shown && image ? (
          <Image key={picture.n} src={image} width={picture.width} height={picture.height} fit="fill" style={{ position: "absolute", left: 0, top: 0, radius: 0, opacity: barOpacity() }} />
        ) : null}
        {picture.shown ? <PearlLayer /> : null}
        </View>
      </View>
    </Window>
  );
}

// ---------- the scene ----------

/** The glass window's screen box, and the dock's inside it (physical px). */
let place: { rect: Rect; dx: number; dy: number; scale: number } | null = null;
let wall: Raster | null = null;
let wallStale = true;
/** The bar's box, in the scene's px. */
let bar: Body | null = null;
let built = "";
/** The picture last built, and what its row along the bar's inner edge was last taken for. */
let made: Raster | null = null;
let edgeFor = "";

/** Gives the wave (dock/wave-window.tsx) the rows of the picture along its rim on its `facing` side, the row just inside it with its grain, and the picture without that rim; with a straight edge that rim alone, which the drops go on in (menu/drop.tsx). */
function noteEdge(facing: Side, slab: boolean, scale: number) {
  const wave = waveBar();
  const key = made && bar ? JSON.stringify([built, bar, facing, slab, scale, wave]) : "";
  if (key === edgeFor) return;
  edgeFor = key;
  const depth = rimDepth(scale, slab);
  const [from, body] = [made!, bar!];
  glassRims.bare = key && wave ? withoutEdge(from, body, facing, depth) : null;
  glassEdge.detail = key && wave ? (rows) => edgeDetail(from, body, facing, depth, rows) : null;
  setGlassEdge("rim", key ? edgeRow(from, body, facing, 0, depth) : null);
  setGlassEdge("picture", key && wave ? edgeRow(from, body, facing, depth) : null);
}

let drawnBy = "";
/** The wave covers the glass's rim where this window shows it, and not where the dock draws the glass: it takes its place anew when that changes. */
function waveFollows() {
  const by = JSON.stringify([glassUi.refracting, !!glassUi.rims, !!glassUi.strip]);
  if (by === drawnBy) return;
  drawnBy = by;
  refreshWave();
}

type Box = { x: number; y: number; borderWidth: number; borderHeight: number };

function toScene(box: Box): Body {
  const { dx, dy, scale } = place!;
  return { x: box.x * scale + dx, y: box.y * scale + dy, w: box.borderWidth * scale, h: box.borderHeight * scale, r: 0 };
}

/** The dock's window, with OVER more on its inner side. */
function placeOf(dockRect: Rect, scale: number, over: number): NonNullable<typeof place> {
  const room = Math.round(over * scale);
  const edge = dockEdge();
  const rect = {
    left: dockRect.left - (edge === "right" ? room : 0),
    top: dockRect.top - (edge === "bottom" ? room : 0),
    right: dockRect.right + (edge === "left" ? room : 0),
    bottom: dockRect.bottom + (edge === "top" ? room : 0),
  };
  return { rect, dx: dockRect.left - rect.left, dy: dockRect.top - rect.top, scale };
}

const sameRect = (a: Rect | undefined, b: Rect) => !!a && a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

/** The wallpaper along the screen's edge, as deep as a floating bar's strip: another mode needs no new reading, which waits for Explorer. */
let band: { rect: Rect; picture: Raster } | null = null;
/** Counts the wallpaper's changes. */
let wallpapers = 0;

function cropped(from: Raster, x: number, y: number, width: number, height: number): Raster {
  if (width === from.width && height === from.height) return from;
  const to = raster(width, height);
  for (let row = 0; row < height; row++) {
    const at = ((y + row) * from.width + x) * 4;
    to.data.set(from.data.subarray(at, at + width * 4), row * width * 4);
  }
  return to;
}

/**
 * The wallpaper over the glass window's box. The room past the bar holds a mirror image of the bar's
 * strip: the desktop there can have icons on it, which the glass's edge would bend into view.
 */
async function readWall(at: NonNullable<typeof place>, dockRect: Rect): Promise<Raster | null> {
  let from = band;
  if (!from || dockRect.left < from.rect.left || dockRect.top < from.rect.top || dockRect.right > from.rect.right || dockRect.bottom > from.rect.bottom) {
    const more = config.mode === "full" ? Math.round(2 * (Number(config.bottomMargin) || 0) * at.scale) : 0;
    const rect = placeOf(dockRect, 1, more).rect;
    const asked = wallpapers;
    const picture = await wallpaperPixels(rect);
    if (!picture) return null;
    from = { rect, picture };
    // The wallpaper may have changed while it was read.
    if (asked === wallpapers) band = from;
  }
  const seen = cropped(from.picture, dockRect.left - from.rect.left, dockRect.top - from.rect.top, dockRect.right - dockRect.left, dockRect.bottom - dockRect.top);
  const full = raster(at.rect.right - at.rect.left, at.rect.bottom - at.rect.top);
  const mirrored = (k: number, size: number) => Math.max(0, Math.min(size - 1, k < 0 ? -1 - k : k >= size ? 2 * size - 1 - k : k));
  const source = new Uint32Array(seen.data.buffer);
  const to = new Uint32Array(full.data.buffer);
  for (let y = 0; y < full.height; y++) {
    const row = mirrored(y - at.dy, seen.height) * seen.width;
    for (let x = 0; x < full.width; x++) to[y * full.width + x] = source[row + mirrored(x - at.dx, seen.width)]!;
  }
  return full;
}

/** What is behind the bar where the dock paints it in one colour ("rgb(r,g,b)"). */
let flat: { color: string; picture: Raster } | null = null;
function flatWall(color: string, width: number, height: number): Raster {
  if (flat?.color === color && flat.picture.width === width && flat.picture.height === height) return flat.picture;
  const picture = raster(width, height);
  const [r, g, b] = color.match(/\d+/g)!.map(Number);
  for (let i = 0; i < picture.data.length; i += 4) picture.data.set([r!, g!, b!, 255], i);
  flat = { color, picture };
  return picture;
}

/** Runs `fn` once what was just set is on `window`'s screen: a frame is announced as it starts. */
const onceDrawn = (window: AppHandle, fn: () => void) => window.requestAnimationFrame(() => window.requestAnimationFrame(fn));

let updating = false;
let again = false;
const waiting: (() => void)[] = [];
const drawn = (window: AppHandle) => new Promise<void>((done) => onceDrawn(window, done));

/** How Tarve words a request its window thread did not answer within 10 s, which it reports itself. */
const UNANSWERED = "Native request timed out";

/**
 * `window`'s boxes of `ids`. A window thread held up past Tarve's 10 s (docs/tarve-gaps.md) is asked
 * again once the dock draws, which shows the thread (every window's) is back.
 */
export async function layoutAnswered(window: AppHandle, ids: string[], drawsBy = dock!) {
  for (;;) {
    try {
      return await window.layoutAsync(ids);
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith(UNANSWERED))) throw error;
      await drawn(drawsBy);
    }
  }
}

/** Done once what was just set is on the bar and on its glass. */
export async function glassDrawn() {
  // With the dock painting its strip the glass window goes, as it may meanwhile: a hidden window draws no frame.
  await Promise.all([drawn(dock!), picture.shown && !glassUi.strip ? Promise.race([drawn(handle!), hidden]) : null]);
}

/** Done once the bar shows all of what was just set: laid out, in its place on the screen and with its glass. */
export async function glassReady() {
  if (!handle || !dock) return;
  await drawn(dock);
  await DockWindow.placed();
  await new Promise<void>((done) => {
    waiting.push(done);
    refreshGlass();
  });
  await glassDrawn();
}

/** Brings the glass up to date with the dock; `wallpaper` when what is behind the bar changed. */
export function refreshGlass(wallpaper = false) {
  wallStale ||= wallpaper;
  if (wallpaper) {
    wallpapers++;
    band = null;
  }
  again = true;
  if (updating || !handle) return;
  updating = true;
  void (async () => {
    while (again) {
      again = false;
      try {
        await update();
      } catch (error) {
        console.error("[glass]", error);
      }
    }
    waveFollows();
    updating = false;
    for (const done of waiting.splice(0)) done();
  })();
}

const imageOf = (r: Raster, key: string): ImageRgbaSource => ({
  rgba: new Uint8Array(r.data.buffer),
  width: r.width,
  height: r.height,
  premultiplied: true,
  cacheKey: key,
});

/** The glass bends the wallpaper behind it: not where the dock paints the app's colour `strip` (flat, nothing to bend), nor over apps. */
export const refractsWallpaper = (strip: string | null) => !strip && (config.glassWallpaper || pearlBar()) && reservesSpace();

async function update() {
  const window = DockWindow.handle();
  if (!glassBar() || !window) return retire();
  const barBox = (await layoutAnswered(dock!, [GLASS_BAR]))?.[GLASS_BAR];
  if (!barBox) return;
  const dockRect = windowRect(window);
  const strip = followsAppColor() ? appColor.color : null;
  const refracts = refractsWallpaper(strip);
  const next = placeOf(dockRect, DockWindow.scale(), refracts ? OVER : 0);
  if (!sameRect(place?.rect, next.rect) || place?.scale !== next.scale) wallStale = true;
  place = next;
  if (!strip && wallStale) {
    wallStale = false;
    glassUi.linear = blendsLinearAt((dockRect.left + dockRect.right) / 2, (dockRect.top + dockRect.bottom) / 2);
    wall = await readWall(next, dockRect);
    // Explorer had no desktop to read yet.
    if (!wall) wallStale = true;
    if (wall && !refracts) glassUi.tone = toneOf(wall);
  }
  const width = next.rect.right - next.rect.left;
  const height = next.rect.bottom - next.rect.top;
  const behind = refracts ? wall : strip ? flatWall(strip, width, height) : null;
  bar = toScene(barBox);
  const full = config.mode === "full";
  // A full bar over apps is its blurred background alone.
  // Where the dock draws the picture, the shadow ends with the dock's window: at the strip's margins, or at the bar itself.
  const shadow = refracts ? undefined : reservesSpace() ? config.bottomMargin : 0;
  // The bar's inner edge faces away from the screen edge it lies on.
  const facing = ({ bottom: "top", top: "bottom", left: "right", right: "left" } as const)[dockEdge()];
  const inner = full ? facing : undefined;
  const pearl = pearlBar() ? pearlOf(inner) : undefined;
  const job = { pearl, inner, shadow, bodies: full ? [] : [{ ...bar, r: ui.dock.radius * next.scale }], glass: glassOf(), scale: next.scale, slab: (behind || pearl) && full ? bar : undefined };
  const key = JSON.stringify([job, pearl && config.pearlColour, width, height, behind ? wallId(behind) : ""]);
  if (key === built) {
    noteEdge(facing, full && !pearl, next.scale);
    if (refracts && behind) await showWindow(next.rect);
    return;
  }
  const result = await sceneOf(behind ?? raster(width, height), job);
  if (!result || again) return;
  built = key;
  made = result.shown;
  noteEdge(facing, full && !pearl, next.scale);
  const colours = { w: barBox.borderWidth, h: barBox.borderHeight, r: full ? 0 : ui.dock.radius, scale: next.scale, inner };
  if (!refracts || !behind) {
    if (behind) glassUi.tone = result.tone;
    glassRims.image = imageOf(result.shown, `glass-rims:${++picture.n}`);
    glassUi.rims = { x: -barBox.x, y: -barBox.y, width: width / next.scale, height: height / next.scale };
    glassUi.strip = strip;
    setPearl(pearl ? dock! : null, { ...colours, x: 0, y: 0 });
    const alone = () => {
      hideWindow();
      waveFollows();
    };
    if (strip) onceDrawn(dock!, () => built === key && alone());
    else alone();
    return;
  }
  await showWindow(next.rect);
  picture.width = width / next.scale;
  picture.height = height / next.scale;
  image = imageOf(result.shown, `glass-scene:${picture.n + 1}`);
  picture.n++;
  picture.shown = true;
  setPearl(pearl ? handle! : null, { ...colours, x: bar.x / next.scale, y: bar.y / next.scale });
  glassUi.tone = result.tone;
  glassUi.refracting = true;
  const uncover = () => {
    glassUi.rims = null;
    glassUi.strip = null;
    waveFollows();
  };
  if (glassUi.strip) onceDrawn(handle!, () => built === key && uncover());
  else uncover();
}

const wallIds = new WeakMap<Raster, number>();
let walls = 0;
function wallId(r: Raster) {
  let id = wallIds.get(r);
  if (!id) wallIds.set(r, (id = ++walls));
  return id;
}

let shown = false;
let wentAway = () => {};
/** Done once the window hides. */
let hidden = new Promise<void>((done) => (wentAway = done));

/**
 * Shows the window at `rect`, right behind the dock's: a window shown comes up over it. Its place is
 * read back each time, as Windows moves it off the dock's strip whenever the work area changes.
 */
async function showWindow(rect: Rect) {
  const above = DockWindow.handle();
  if (!handle || !hwnd || !above) return;
  const placed = shown && sameRect(windowRect(hwnd), rect);
  if (placed) return;
  const comes = !shown;
  if (comes) {
    shown = true;
    // Not seen until it is behind the dock.
    cloak(hwnd, true);
    handle.show({ activate: false });
    // Answered once the window's thread has shown it, which sets its style anew.
    await layoutAnswered(handle, []);
    stayOnStrip(hwnd);
  }
  await setWindowPosOffThread(hwnd, Number(above), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, 0x10 /* SWP_NOACTIVATE */);
  // The wave's crest covers this picture's rim: it goes back between the two.
  restackWave();
  if (comes) cloak(hwnd, isCloaked(above));
}

function hideWindow() {
  glassUi.refracting = false;
  picture.shown = false;
  if (!shown) return;
  shown = false;
  handle?.hide();
  wentAway();
  hidden = new Promise((done) => (wentAway = done));
}

/** No glass now. */
function retire() {
  hideWindow();
  setPearl(null);
  made = null;
  edgeFor = "";
  glassRims.bare = null;
  glassEdge.detail = null;
  setGlassEdge("rim", null);
  setGlassEdge("picture", null);
  glassUi.rims = null;
  glassUi.strip = null;
  wall = null;
  band = null;
  wallStale = true;
  built = "";
}

// ---------- start ----------

export async function initGlass(app: AppHandle) {
  dock = app;
  const window = app.openWindow(GlassView, {
    id: "glass",
    renderer: POPUP_RENDERER,
    closeBehavior: "hide",
  });
  await window.ready;
  handle = window;
  hwnd = Number(window.nativeHandle()) as HWND;
  setWindowPeek(hwnd, { excluded: true });
  DockWindow.onCloak((on) => {
    if (hwnd) cloak(hwnd, on);
  });
  app.onWindowChange(() => refreshGlass());
  window.onWindowChange(() => refreshGlass());
  onShellEvent((event) => {
    if (event.type === "display" || event.type === "explorerRestarted" || (event.type === "setting" && (event.action === SPI_SETDESKWALLPAPER || event.action === SPI_SETWORKAREA))) repaintSoon();
  });
  onWatchChange(["desktop"], repaintSoon);
  onConfigSaved(() => refreshGlass());
  refreshGlass(true);
}

let repaint: ReturnType<typeof setTimeout> | undefined;
/**
 * Explorer fades to a new wallpaper for about a second after announcing it, and takes up to 0.6 s to
 * move the desktop's icons and its Windows version text out of the strip the bar reserves.
 */
function repaintSoon() {
  clearTimeout(repaint);
  repaint = setTimeout(() => refreshGlass(true), 1200);
}
