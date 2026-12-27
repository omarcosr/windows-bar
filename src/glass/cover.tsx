import { Image, View, setWindowPeek, store, viewport, type AppHandle, type ImageRgbaSource } from "@tarve/core";
import { Window } from "../window";
import { config, onConfigSaved, reservesSpace } from "../config";
import { DOCK_GROUP, barShift, dockUi } from "../dock/state";
import { POPUP_RENDERER } from "../dock/surfaces";
import { popupsOnScreen } from "../menu/popup";
import { DockWindow, cloak } from "../native/dock-window";
import { isCloaked, monitorOf, raiseTopmost, screenPicture, stayOnStrip, windowRect, type HWND, type Rect } from "../native/win32";
import { sleep } from "../runtime/proc";
import { dockEdge, onTaskbarPrefsChange } from "../services/taskbar-prefs";
import { modeShown, wantsLight } from "../theme";
import { OVER, glassDrawn, glassReady } from "./glass-window";

/**
 * The bar turns from one material, mode or colour mode into another as a whole. A picture of how it
 * looked, and of the menus and panels open over it, in a window of its own, covers them while they are
 * laid out, docked, given their glass and drawn again; then it fades away over the finished ones. The
 * apps' icons are where both bars meet: the old bar moves to where they went as it fades, and the new
 * one comes from where they were.
 */
const FADE_MS = 340;
/** The cover goes by then whatever became of the bar: Explorer docks it within 0.7 s (DockWindow). */
const LONGEST_MS = 1500;

/** `x` and `y`: how far the bar's picture goes as it fades, in logical px. */
const cover = store({ n: 0, x: 0, y: 0 });
/** The pictures, in logical px of the cover window: the bar's first, then the popups'. */
let pictures: { image: ImageRgbaSource; x: number; y: number; width: number; height: number }[] = [];
let handle: AppHandle | undefined;
let hwnd: HWND | null = null;
/** The cover going up, and then up. */
let covering: Promise<void> | null = null;
/** Where the icons were in the picture. */
let before: { x: number; y: number } | null = null;
/** The popups under the cover, which are drawn again before it goes. */
let covered: AppHandle[] = [];
let state: "away" | "up" | "leaving" = "away";
/** The fade under way. */
let leaving = Promise.resolve();
let turn = 0;
/** Changes asked for and not made yet. */
const asked: (() => void)[] = [];
/** The last change asked for fades the cover away; without, it goes at once. */
let fades = true;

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
        {cover.n
          ? pictures.map((p, i) => (
              <Image
                key={`${cover.n}:${i}`}
                src={p.image}
                width={p.width}
                height={p.height}
                fit="fill"
                style={{
                  position: "absolute",
                  left: p.x,
                  top: p.y,
                  radius: 0,
                  ...(i === 0 ? { transform: `translate(${cover.x}px, ${cover.y}px)`, transition: { transform: { duration: FADE_MS, easing: "easeInOut" } } } : {}),
                }}
              />
            ))
          : null}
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

const meets = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Covers the bar, and the popups open on its screen, with a picture of them, unless nothing shows the bar. */
async function coverBar() {
  const dock = DockWindow.handle();
  if (!handle || !hwnd || !dock || !dockUi.shown || dockUi.autoHidden || isCloaked(dock)) return;
  const { monitor } = monitorOf(dock);
  const popups = popupsOnScreen()
    .map(({ handle: popup, rect }) => ({ popup, rect: rect() }))
    .filter(({ rect }) => meets(rect, monitor));
  const rects = [edgeOf(dock), ...popups.map((p) => p.rect)];
  const seen = await Promise.all(rects.map(screenPicture));
  if (!seen[0]) return;
  const all = {
    left: Math.min(...rects.map((r) => r.left)),
    top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.max(...rects.map((r) => r.bottom)),
  };
  before = DockWindow.nodeScreenRect(DOCK_GROUP);
  covered = popups.filter((_, i) => seen[i + 1]).map((p) => p.popup);
  const scale = DockWindow.scale();
  pictures = seen.flatMap((picture, i) =>
    picture
      ? [
          {
            image: { rgba: new Uint8Array(picture.data.buffer), width: picture.width, height: picture.height, premultiplied: true, cacheKey: `bar-cover:${turn}:${i}` },
            x: (rects[i]!.left - all.left) / scale,
            y: (rects[i]!.top - all.top) / scale,
            width: picture.width / scale,
            height: picture.height / scale,
          },
        ]
      : [],
  );
  Object.assign(cover, { n: turn, x: 0, y: 0 });
  state = "up";
  handle.setOpacity(1);
  handle.setBounds({ x: all.left, y: all.top, width: all.right - all.left, height: all.bottom - all.top, physical: true });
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
  pictures = [];
  covered = [];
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
  if (viewport().reducedMotion || !fades) return away();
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

/**
 * Makes a change to the look of the whole bar. One asked for while another is under way joins it.
 * `fade`: the cover fades away (else it goes at once, once all is drawn again).
 */
export async function turnInto(apply: () => void, options: { fade?: boolean } = {}) {
  const mine = ++turn;
  asked.push(apply);
  fades = options.fade ?? true;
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
  const ready = Promise.all([glassReady(), ...covered.map(drawn)]).catch((error) => console.error("[cover]", error));
  await Promise.race([ready, sleep(LONGEST_MS)]);
  if (mine === turn) await uncover(mine);
}

/** The mode the bar is turning into, until it has. */
let modeAsked: boolean | undefined;

/** Into the mode Settings and Windows ask for, unless the bar is in it or on its way; its colours cross-fade as the strip's do (colorTransition). */
function followMode() {
  const light = wantsLight();
  if (light === (modeAsked ?? modeShown.light)) return;
  modeAsked = light;
  void turnInto(
    () => {
      modeAsked = undefined;
      if (modeShown.light !== wantsLight()) modeShown.light = wantsLight();
    },
    { fade: config.colorTransition },
  );
}

export async function initCover(app: AppHandle) {
  handle = app.openWindow(CoverView, { id: "bar-cover", renderer: POPUP_RENDERER, closeBehavior: "hide" });
  await handle.ready;
  hwnd = Number(handle.nativeHandle()) as HWND;
  setWindowPeek(hwnd, { excluded: true });
  onTaskbarPrefsChange(followMode);
  onConfigSaved(followMode);
  // Windows may have changed its mode while the bar started.
  followMode();
}
