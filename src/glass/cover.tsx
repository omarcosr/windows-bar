import { Image, View, Window, setWindowPeek, store, viewport, type AppHandle, type ImageRgbaSource } from "@tarve/core";
import { config, reservesSpace } from "../config";
import { DOCK_GROUP, barShift, dockUi } from "../dock/state";
import { POPUP_RENDERER } from "../dock/surfaces";
import { DockWindow, cloak } from "../native/dock-window";
import { isCloaked, monitorOf, raiseTopmost, screenPicture, stayOnStrip, windowRect, type HWND, type Rect } from "../native/win32";
import { sleep } from "../runtime/proc";
import { dockEdge } from "../services/taskbar-prefs";
import { OVER, glassDrawn, glassReady } from "./glass-window";

/**
 * The bar turns from one material or mode into another as a whole. A picture of how it looked, in a
 * window of its own, covers the screen's edge while the dock is laid out, docked and given its glass
 * again; then it fades away over the finished bar. The apps' icons are where both meet: the old bar
 * moves to where they went as it fades, and the new one comes from where they were.
 */
const FADE_MS = 340;
/** The cover goes by then whatever became of the bar: Explorer docks it within 0.7 s (DockWindow). */
const LONGEST_MS = 1500;

/** `x` and `y`: how far the picture goes as it fades, in logical px. */
const cover = store({ n: 0, width: 0, height: 0, x: 0, y: 0 });
let picture: ImageRgbaSource | null = null;
let handle: AppHandle | undefined;
let hwnd: HWND | null = null;
/** The cover going up, and then up. */
let covering: Promise<void> | null = null;
/** Where the icons were in the picture. */
let before: { x: number; y: number } | null = null;
let state: "away" | "up" | "leaving" = "away";
/** The fade under way. */
let leaving = Promise.resolve();
let turn = 0;
/** Changes asked for and not made yet. */
const asked: (() => void)[] = [];

function CoverView() {
  return (
    <Window
      title="WindowsBar Cover"
      width={640}
      height={96}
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
      <View style={{ position: "relative", flex: 1 }}>
        {cover.n && picture ? <Image key={cover.n} src={picture} width={cover.width} height={cover.height} fit="fill" style={{ position: "absolute", left: 0, top: 0, radius: 0, transform: `translate(${cover.x}px, ${cover.y}px)`, transition: { transform: { duration: FADE_MS, easing: "easeInOut" } } }} /> : null}
      </View>
    </Window>
  );
}

const drawn = (window: AppHandle) => new Promise<void>((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => done())));

/** The screen's edge as deep as the bar gets in either mode, with its shadow. */
function edgeOf(dock: HWND): Rect {
  const { monitor } = monitorOf(dock);
  const bar = windowRect(dock);
  const more = Math.round((OVER + (config.mode === "full" ? 2 * (Number(config.bottomMargin) || 0) : 0)) * DockWindow.scale());
  const edge = dockEdge();
  return {
    left: edge === "right" ? bar.left - more : monitor.left,
    top: edge === "bottom" ? bar.top - more : monitor.top,
    right: edge === "left" ? bar.right + more : monitor.right,
    bottom: edge === "top" ? bar.bottom + more : monitor.bottom,
  };
}

/** Covers the bar with a picture of it, unless nothing shows it. */
async function coverBar() {
  const dock = DockWindow.handle();
  if (!handle || !hwnd || !dock || !dockUi.shown || dockUi.autoHidden || isCloaked(dock)) return;
  const rect = edgeOf(dock);
  const seen = await screenPicture(rect);
  if (!seen) return;
  before = DockWindow.nodeScreenRect(DOCK_GROUP);
  const scale = DockWindow.scale();
  picture = { rgba: new Uint8Array(seen.data.buffer), width: seen.width, height: seen.height, premultiplied: true, cacheKey: `bar-cover:${turn}` };
  Object.assign(cover, { n: turn, width: seen.width / scale, height: seen.height / scale, x: 0, y: 0 });
  state = "up";
  handle.setOpacity(1);
  handle.setBounds({ x: rect.left, y: rect.top, width: seen.width, height: seen.height, physical: true });
  cloak(hwnd, true);
  handle.show({ activate: false });
  // Answered once the window's thread has shown it, which sets its style anew.
  await handle.layoutAsync([]);
  stayOnStrip(hwnd);
  await raiseTopmost(hwnd);
  await drawn(handle);
  cloak(hwnd, false);
}

function away() {
  state = "away";
  covering = null;
  handle?.hide();
  picture = null;
  cover.n = 0;
}

/** Fades the cover away while both bars move from the old place of the icons to the new one. */
async function uncover(mine: number) {
  const to = DockWindow.nodeScreenRect(DOCK_GROUP);
  const moves = !!before && !!to && !viewport().reducedMotion;
  const scale = DockWindow.scale();
  const x = moves ? (to.x - before!.x) / scale : 0;
  // A window as large as the bar has no room for it to come from the side.
  const y = moves && reservesSpace() ? (to.y - before!.y) / scale : 0;
  if (x || y) {
    Object.assign(barShift, { x: -x, y: -y, ms: 0 });
    await Promise.race([glassDrawn(), sleep(LONGEST_MS)]);
  }
  Object.assign(barShift, { x: 0, y: 0, ms: mine === turn ? FADE_MS : 0 });
  if (mine !== turn) return;
  if (viewport().reducedMotion) return away();
  state = "leaving";
  Object.assign(cover, { x, y });
  const start = performance.now();
  leaving = new Promise((done) => {
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / FADE_MS);
      if (t === 1) {
        away();
        return done();
      }
      handle!.setOpacity(1 - t * t * (3 - 2 * t));
      handle!.requestAnimationFrame(step);
    };
    step();
  });
}

/** Makes a change to the look of the whole bar. One asked for while another is under way joins it. */
export async function turnInto(apply: () => void) {
  const mine = ++turn;
  asked.push(apply);
  if (state === "leaving") {
    // A picture taken now would show both bars.
    await leaving;
    if (mine !== turn) return;
  }
  covering ??= coverBar().catch((error) => console.error("[cover]", error));
  await covering;
  if (mine !== turn) return;
  for (const change of asked.splice(0)) change();
  if (state !== "up") {
    covering = null;
    return;
  }
  await Promise.race([glassReady().catch((error) => console.error("[cover]", error)), sleep(LONGEST_MS)]);
  if (mine === turn) await uncover(mine);
}

export async function initCover(app: AppHandle) {
  handle = app.openWindow(CoverView, { id: "bar-cover", renderer: POPUP_RENDERER, closeBehavior: "hide" });
  await handle.ready;
  hwnd = Number(handle.nativeHandle()) as HWND;
  setWindowPeek(hwnd, { excluded: true });
}
