import { darkTheme, lightTheme, viewport, type AppHandle, type Style } from "@tarve/core";
import { config, glassBar, glassOwnPicture, pearlBar, reservesSpace } from "../config";
import { toned } from "../glass/crystal";
import { glassOf, glassUi } from "../glass/state";
import { DockWindow, cloak } from "../native/dock-window";
import { forgetPointerOnLeave } from "../native/pointer-return";
import { watchPresses } from "./hover-blocks";
import { lookNow } from "./look";
import { activateWindow, askPaint, cursorPos, foregroundWindow, isMinimized, isWindowVisible, setClickThrough, setNoActivate, setWindowShape, stayOnStrip, windowRect, type HWND, type Rect } from "../native/win32";
import { springLeft } from "../motion";
import { surfaceLook, type SurfaceLook } from "../panels/options";
import { createDrop, dropView, type DropHost } from "./drop";
import { dropsNow } from "./drop-shape";
import { dockEdge, taskbarPrefs } from "../services/taskbar-prefs";
import { acrylicTop, barRgb, legibleFloor, lightMaterial, onWhite, setSeeThrough } from "../theme";
import { setDarkCards, setPaper, type PaperTone } from "../widgets/form";

/**
 * What the dock's popups (panels, menus, flyouts, previews, tips) share: their surface, in the look
 * (panels/options.ts), and how they open, in its motion. The window is transparent and the surface
 * is drawn in it, `MARGIN` in from its edges, which its shadow takes: Windows' acrylic would fill the
 * whole window, with square or 8 px corners.
 */
const TINTS: Record<string, { base: number; tone: number }> = {
  default: { base: 30, tone: 0 },
  crystal: { base: 15, tone: 0.1 },
  ice: { base: 44, tone: 0.14 },
  light: { base: 14, tone: 0.07 },
  smoke: { base: 17, tone: 0.02 },
};
/** In light mode: light grey, as Windows 11's light flyouts, which white plates stand out on; `tone` takes off what the wallpaper's colour lacks. */
const LIGHT_TINTS: Record<string, { base: number; tone: number }> = {
  default: { base: 238, tone: 0 },
  crystal: { base: 240, tone: 0.06 },
  ice: { base: 236, tone: 0.1 },
  light: { base: 239, tone: 0.04 },
};

/** Logical px around the surface; no wider than a popup's gap to the bar, which it would cover. */
export const MARGIN = 8;

/** The wallpaper's main colour, `share` of it over `base` (taken off it from white when `light`), as channels. */
const toneRgb = (share: number, base: number, light = false) => glassUi.tone.map((v) => Math.max(0, Math.min(255, Math.round(light ? base - (255 - v) * share : base + v * share))));
/** Channels as #rrggbb, or rgba() at `alpha` under 1. */
const colour = (c: readonly number[], alpha: number) => (alpha < 1 ? `rgba(${c.join(",")},${alpha})` : "#" + c.map((v) => v.toString(16).padStart(2, "0")).join(""));
const toneHex = (share: number, base: number, light = false, alpha = 1) => colour(toneRgb(share, base, light), alpha);
const channelsOf = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

/** The style of a popup's <Window>. */
export const popupFrame: Style = { background: "rgba(0,0,0,0)", padding: MARGIN };

export const POPUP_FONT = "Segoe UI Variable Text, Segoe UI";

/** The same run of tones as the bar's (glass/pearl.tsx), across the popup: its angle and stops (#rrggbb, where). */
const PEARL = {
  white: { angle: 118, stops: [["#f8f6fa", ""], ["#f6e4ec", " 18%"], ["#ece0f6", " 36%"], ["#f2f3fb", " 52%"], ["#dfeaf8", " 68%"], ["#e0f0f2", " 82%"], ["#f7f3ec", ""]] },
  dark: { angle: 180, stops: [["#26272d", ""], ["#1a1b1f", " 38%"], ["#141519", " 66%"], ["#191a1c", ""]] },
} as const;
const pearlAt = (pearl: (typeof PEARL)[keyof typeof PEARL], alpha: number) =>
  `linear-gradient(${pearl.angle}deg, ${pearl.stops.map(([c, at]) => (alpha < 1 ? colour(channelsOf(c), alpha) : c) + at).join(", ")})`;
/** Windows' plain flyout colour, the solid material's, on a light and a dark bar. */
const PLAIN = { light: [249, 249, 249], dark: [44, 44, 44] } as const;

/** The theme of a window of the bar; read at the start of its view, as what follows takes the bar's colours. `paper`: the window is painted in a colour of that tone. */
export function barTheme(paper: PaperTone = null) {
  setDarkCards(false);
  setPaper(paper);
  setSeeThrough(null);
  return onWhite() ? lightTheme : darkTheme;
}

/** The theme of a popup's window, read at the start of its view: the bar's, with its text kept readable where the desktop shows through its surface (seeThrough). */
export function popupTheme() {
  const theme = barTheme();
  seeThrough(lookNow(), onWhite());
  return theme;
}

/** The least of the bar's colour a surface "as the bar" keeps. */
const LEAST_ALPHA = 0.3;

/** What a surface's own style may not say: the look and the bar's material decide it. */
export type SurfaceStyle = Omit<Style, "radius" | "background" | "borderWidth" | "borderColor" | "boxShadow" | "textShadow">;

/**
 * The opacity of a surface as the bar shows it: whole where the bar is opaque or blurs (the popups
 * draw on the CPU, where nothing blurs behind a surface; a DWM backdrop blurs the whole window, its
 * empty room too), the bar's opacity where it is see-through, never under LEAST_ALPHA.
 */
export const barSurfaceAlpha = () => (barBlurs() ? 1 : Math.max(LEAST_ALPHA, barOpacity(false)));

/**
 * A surface's fill in `look` (`white`: on a light bar): the bar's material lit from above, or Windows'
 * plain flyout colour, at the look's opacity (else as the bar shows it); and the tone of it the text
 * must read on, its lightest under light text, its darkest under ink.
 */
function surfaceFill(look: SurfaceLook, white: boolean) {
  const alpha = look.opacity ?? barSurfaceAlpha();
  if (look.solid) {
    const c = PLAIN[white ? "light" : "dark"];
    return { alpha, tone: c, background: alpha >= 1 ? `rgb(${c})` : `rgba(${c},${alpha})` };
  }
  if (pearlBar()) {
    const pearl = white ? PEARL.white : PEARL.dark;
    return { alpha, tone: pearlTone(white), background: pearlAt(pearl, alpha) };
  }
  const material = glassBar() ? config.material : "default";
  if (lightMaterial()) {
    const { base, tone } = LIGHT_TINTS[material]!;
    return { alpha, tone: toneRgb(tone, base, true), background: `linear-gradient(180deg, ${toneHex(tone * 0.6, base + 7, true, alpha)}, ${toneHex(tone, base, true, alpha)} 70%)` };
  }
  const { base, tone } = TINTS[material]!;
  return { alpha, tone: toneRgb(tone * 1.5, base + 9), background: `linear-gradient(180deg, ${toneHex(tone * 1.5, base + 9, false, alpha)}, ${toneHex(tone, base, false, alpha)} 70%)` };
}

/**
 * Tells the inks drawn next (theme.ts legible) how much of the desktop shows through the surface in
 * `look`, and over what tone: wherever it does, and at any opacity of the user's own; nothing on an
 * opaque surface as the bar, which keeps its colours as they are. Returns the fill (surfaceFill).
 */
function seeThrough(look: SurfaceLook, white: boolean) {
  const fill = surfaceFill(look, white);
  setSeeThrough(look.opacity !== null || fill.alpha < 1 ? { fill: fill.tone, opacity: fill.alpha } : null);
  return fill;
}

/** The least opacity (whole %) at which the primary text on a surface in `look` (`white`: on a light bar) reads at 4.5:1 over any desktop (theme.ts legibleFloor). */
export const readableOpacity = (look: SurfaceLook, white: boolean) => Math.round(legibleFloor(surfaceFill(look, white).tone, white) * 100);

/**
 * The box that is a popup's surface, in the look (`look`, else lookNow): its corners (at most
 * `maxRadius`: a tip's at half its height), its fill (surfaceFill), and the bar's edge and shadow.
 * Every surface the bar opens is drawn with it, so none can miss a change of the look; the text drawn
 * in it after it takes its inks from it (seeThrough).
 */
export function popupSurface(style: SurfaceStyle, options: { look?: SurfaceLook; maxRadius?: number } = {}): Style {
  const look = options.look ?? lookNow();
  const white = onWhite();
  const { background } = seeThrough(look, white);
  return { fontFamily: POPUP_FONT, ...style, radius: Math.min(look.radius, options.maxRadius ?? Infinity), borderWidth: 1, background, ...surfaceEdge(white) };
}

/** The bar's edge and shadow on a surface (`white`: on a light bar). */
function surfaceEdge(white: boolean): { borderColor: string; boxShadow: string } {
  if (pearlBar())
    return {
      borderColor: white ? "linear-gradient(180deg, #ffffff, rgba(120,134,180,0.45))" : "rgba(222,226,240,0.17)",
      boxShadow: white ? "0 2px 7px rgba(24,32,66,0.34)" : "0 2px 6px rgba(0,0,0,0.45)",
    };
  if (lightMaterial()) return { borderColor: "linear-gradient(180deg, rgba(255,255,255,0.95), rgba(22,26,43,0.16))", boxShadow: "0 2px 6px rgba(16,20,36,0.26)" };
  return { borderColor: "linear-gradient(180deg, rgba(255,255,255,0.2), rgba(255,255,255,0.07))", boxShadow: "0 2px 6px rgba(0,0,0,0.4)" };
}

/** A surface's shadow, as popupSurface draws it, in the form a style bound to a signal takes (its CSS text is read only as the view renders). */
export function surfaceShadow() {
  const [x, y, blur, color] = surfaceEdge(onWhite()).boxShadow.split(" ");
  return [{ x: parseFloat(x!), y: parseFloat(y!), blur: parseFloat(blur!), color: color! }];
}

/** A surface's fill and its edge in `look`, as popupSurface draws them, without touching the inks: what a drop's silhouette is painted with (drop.tsx). */
export function surfacePaint(look: SurfaceLook) {
  const white = onWhite();
  const fill = surfaceFill(look, white);
  return { background: fill.background, border: surfaceEdge(white).borderColor };
}

/**
 * Whether the bar blurs what is behind it (its acrylic, with Windows' transparency effects on): not
 * where glass has a picture of its own, nor over the strip painted in the app's colour
 * (stripFollowsApp), where the blur would show the windows behind the dock instead.
 */
export function barBlurs() {
  if (!config.acrylic || !taskbarPrefs.transparency) return false;
  if (glassBar()) return !glassOwnPicture();
  return !(reservesSpace() && config.mode !== "full" && config.stripFollowsApp);
}

/** The most of its colour the bar keeps: what the plain bar's acrylic keeps where it blurs (theme.ts acrylicTop), elsewhere all of it. */
export const barOpacityTop = (blur = barBlurs()) => (blur && !glassBar() ? acrylicTop() : 1);

/** The bar's opacity as drawn, in every material: the user's, up to barOpacityTop (a higher one stored reads as that). */
export function barOpacity(blur = barBlurs()) {
  return Math.min(Math.max(0, Math.min(1, Number(config.opacity ?? 1))), barOpacityTop(blur));
}

/**
 * The opacity of the bar's glass picture: the bar's where the picture is the glass (its own picture,
 * the pearl); over apps the glass's colour is the dock's background, which takes it, and these are its reflections, whole.
 */
export const glassPictureOpacity = (blur = barBlurs()) => (glassOwnPicture() || pearlBar() ? barOpacity(blur) : 1);

/** Of the pearl's tones across a surface, the one its text must read on: the darkest under ink, the lightest under white. */
function pearlTone(white: boolean) {
  const tones = (white ? PEARL.white : PEARL.dark).stops.map(([c]) => channelsOf(c));
  const lum = (c: number[]) => c[0]! * 0.2126 + c[1]! * 0.7152 + c[2]! * 0.0722;
  return tones.reduce((a, b) => ((white ? lum(b) < lum(a) : lum(b) > lum(a)) ? b : a));
}

/** The bar's own colour in its material, as channels: what its text is read on. */
export function barTone(white = onWhite()): readonly number[] {
  if (pearlBar()) return pearlTone(white);
  if (glassBar()) return toned(glassOf(), glassUi.tone).tint.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(v))));
  return barRgb();
}

/** The least opacity (whole %) at which the bar's primary text reads at 4.5:1 over any desktop (theme.ts legibleFloor). */
export const readableBarOpacity = () => Math.round(legibleFloor(barTone(), onWhite()) * 100);

/** The theme of the bar's own window: barTheme, its text kept readable where its opacity lets the desktop through (seeThrough). */
export function dockTheme(paper: PaperTone = null) {
  const theme = barTheme(paper);
  const opacity = barOpacity();
  if (!paper && opacity < 1) setSeeThrough({ fill: barTone(), opacity });
  return theme;
}

/** What a row or button of a popup wears under the pointer and while pressed. */
export const popupHover = () => ({
  hover: { background: onWhite() ? "rgba(255,255,255,0.72)" : "linear-gradient(180deg, rgba(255,255,255,0.13), rgba(255,255,255,0.07))" },
  active: { background: onWhite() ? "rgba(255,255,255,0.5)" : "linear-gradient(180deg, rgba(255,255,255,0.07), rgba(255,255,255,0.05))" },
});
const FADE_MS = 140;
/** How far it comes out of the bar meanwhile, in logical px. */
const SLIDE = 6;
/** With elastic movement: from the bar's edge (any lower it would take the pointer from the icons), pushed past its place by a spring that settles within SETTLE_MS. */
const SPRING_SLIDE = 8;
const SPRING_PUSH = 1.6;
const SPRING_MS = 320;
const SETTLE_MS = 800;
/** An animated close: short, sinking towards the bar as it fades. */
const CLOSE_MS = 120;
const CLOSE_SLIDE = 6;
/** Between the frames a drop asks for as it goes back into the bar, click-through (win32.ts askPaint): a refresh at 240 Hz. */
const PAINT_MS = 4;

/**
 * How a popup's window opens and closes now, in the look's motion and speed (panels/options.ts):
 * "none" at once; "elastic" springing out of the bar; "smooth" fading and sliding where the popup asks
 * for it (`fade`: a panel's) or the bar's own "Fade in" is on (config.fadePopups), else at once. The
 * durations are the look's speed's (ms). `drops`: the look opens them as drops of the bar instead (drop.tsx).
 */
export function popupMotion(fade = false) {
  const look = surfaceLook();
  const springs = look.motion === "elastic";
  const moves = look.motion !== "none" && (springs || fade || config.fadePopups) && !viewport().reducedMotion;
  const ms = (n: number) => n / look.speed;
  // The drop: every popup beside the bar, whatever it asks, wherever things move.
  const drops = dropsNow(look, viewport().reducedMotion);
  return { moves, springs, drops, fade: ms(FADE_MS), spring: ms(SPRING_MS), settle: ms(springs ? SETTLE_MS : FADE_MS), close: ms(CLOSE_MS) };
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A part of the surface's box, physical px from its top left. */
export interface Band {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The popups shown and not hidden since, by window, with where each shows on the screen: what the bar's cover takes a picture of too (glass/cover.tsx). */
const onScreen = new Map<HWND, { handle: AppHandle; rect: () => Rect }>();
export const popupsOnScreen = () => [...onScreen.values()];
/**
 * One popup window. `place` and `show` stand in for the handle's setBounds and show: it opens and
 * closes in the look's motion (popupMotion; `fade`: it fades also without config.fadePopups), coming
 * out of the bar. It has its whole size from the first frame: drawing it again at each step held back
 * every other animation of the dock. Only the window moves and fades (DWM composes it): its content
 * is not drawn again for that. In the look's drop, beside the bar, it opens and closes as a drop of
 * the bar instead (drop.tsx), drawn in its own window; `content` hears how far its content has faded
 * in then and where it shows (what DWM draws over it, live thumbnails, fades and moves with it).
 */
export function createPopup(options: { fade?: boolean; cloak?: typeof cloak; content?: DropHost["content"] } = {}) {
  const setCloak = options.cloak ?? cloak;
  let handle: AppHandle | undefined;
  let hwnd: HWND | null = null;
  let box: Box | null = null;
  let scale = 1;
  let shown = false;
  /** Fading out (close): still on screen, already let go. */
  let closing = false;
  /** Cloaked: shown to Windows, kept off screen until its content is drawn. */
  let cloaked = false;
  /** Kept cloaked meanwhile: an opening whose content is not drawn yet, and resizes whose frame is not. */
  let opening = false;
  let resizes = 0;
  /** How far from its place it is, in logical px towards the bar (away from it while a spring overshoots). */
  let off = 0;
  let opacity = 1;
  /** Where along the dock the tile it opens from is (physical px; null: unknown), and whether this opening drops. */
  let anchor: number | null = null;
  let dropped = false;
  /** The window in front as it last opened: the keyboard goes back to it as a drop goes back into the bar. */
  let before: HWND | null = null;

  const fades = () => popupMotion(options.fade).moves;
  const conceal = (on: boolean) => {
    if (!hwnd || cloaked === on) return;
    setCloak(hwnd, on);
    cloaked = on;
  };
  /** On screen again once nothing it waits for is left. */
  const reveal = () => {
    if (shown && !opening && !resizes) conceal(false);
  };
  /** A resize sent: answered once the window's thread has taken the new size, and two frames later one of it is on screen. */
  const showWhenDrawn = () => {
    const mine = run;
    void handle!.layoutAsync([]).then(() =>
      handle!.requestAnimationFrame(() =>
        handle!.requestAnimationFrame(() => {
          if (mine !== run) return;
          resizes--;
          reveal();
        }),
      ),
    );
  };
  /** What waits for the close fade under way: its end. */
  let closed: (() => void)[] = [];
  /** Its window on screen (physical px): the surface's box, its margin around, the room a drop reaches past it towards the bar, and how far it slid. */
  const frame = () => {
    if (!box) return null;
    const away = Math.round(off * scale);
    const edge = dockEdge();
    const dx = edge === "left" ? -away : edge === "right" ? away : 0;
    const dy = edge === "top" ? -away : edge === "bottom" ? away : 0;
    const m = Math.round(MARGIN * scale);
    const r = drop.reachOf();
    return { x: box.x + dx - m - r.left, y: box.y + dy - m - r.top, width: box.width + 2 * m + r.left + r.right, height: box.height + 2 * m + r.top + r.bottom };
  };
  /** Moves the window alone: DWM takes its content and thumbnails along. */
  const put = () => {
    const bounds = frame();
    if (bounds) handle?.setBounds({ ...bounds, physical: true });
  };
  /** The surface on screen (physical px): the part of the box last asked for (`shape`), else all of it. */
  const surfaceBox = () => {
    if (!box) return null;
    return wanted ? { x: box.x + wanted.left, y: box.y + wanted.top, width: wanted.right - wanted.left, height: wanted.bottom - wanted.top } : box;
  };
  const drop = createDrop({
    handle: () => handle,
    surface: surfaceBox,
    window: frame,
    scale: () => scale,
    anchor: () => anchor,
    reaching: () => {
      if (shapes) reshape(band);
    },
    content: options.content,
  });

  const setOpacity = (value: number) => {
    if (value === opacity) return;
    opacity = value;
    handle?.setOpacity(value);
  };

  /** Bumped by each opening, close and hide: a frame asked for before does nothing. */
  let run = 0;
  /** How long `fade` takes to bring it to its place, fully shown. */
  const fadeMs = () => popupMotion(options.fade).settle;
  /** From where it is (opacity, offset) to its place, fully shown: a close turned around goes on from there. */
  const fade = (mine: number) => {
    const start = performance.now();
    const pace = popupMotion(options.fade);
    const from = { opacity, off };
    let at = Math.round(off * scale);
    const step = () => {
      if (mine !== run || !handle) return;
      const t = performance.now() - start;
      const left = (1 - Math.min(1, t / pace.fade)) ** 2;
      setOpacity(1 - (1 - from.opacity) * left);
      const done = t >= pace.settle;
      off = done ? 0 : pace.springs ? from.off * springLeft(t, pace.spring, SPRING_PUSH) : from.off * left;
      const away = Math.round(off * scale);
      if (away !== at) {
        at = away;
        put();
      }
      if (!done) handle.requestAnimationFrame(step);
    };
    step();
  };

  /**
   * The part of the surface's box the window shows and takes the pointer on (null: all of it), the
   * one asked for last, and whether the window takes one now: not while hidden, nor until a frame
   * after it showed (its styles are set again as it shows or hides: setWindowShape).
   */
  let band: Band | null = null;
  let wanted: Band | null = null;
  let banding = 0;
  let shapes = false;
  let region = "";
  /** It takes the presses on its surface alone, and is not activated by them (`absorb`). */
  let absorbs = false;
  /**
   * The window's shape for `next`: that part of the box and the margin around it, which its shadow
   * takes; the part alone while it absorbs. A drop's window reaches past its margin to the bar's body
   * (drop.tsx reachOf): that room is left out, but while the silhouette reaches into it.
   */
  const reshape = (next: Band | null) => {
    band = next;
    if (!hwnd || !box) return;
    const m = Math.round(MARGIN * scale);
    const around = absorbs ? 0 : m;
    let shape = next && {
      left: Math.max(0, Math.floor(next.left) + m - around),
      top: Math.max(0, Math.floor(next.top) + m - around),
      right: Math.min(box.width + 2 * m, Math.ceil(next.right) + m + around),
      bottom: Math.min(box.height + 2 * m, Math.ceil(next.bottom) + m + around),
    };
    const r = drop.reachOf();
    if (r.left || r.top || r.right || r.bottom) {
      const own = shape ?? { left: 0, top: 0, right: box.width + 2 * m, bottom: box.height + 2 * m };
      shape = { left: own.left + r.left, top: own.top + r.top, right: own.right + r.left, bottom: own.bottom + r.top };
      if (drop.crossing) {
        if (r.left) shape.left = 0;
        if (r.top) shape.top = 0;
        if (r.right) shape.right += r.right;
        if (r.bottom) shape.bottom += r.bottom;
      }
    }
    const key = shape ? `${shape.left},${shape.top},${shape.right},${shape.bottom}` : "";
    if (key === region) return;
    region = key;
    setWindowShape(hwnd, shape);
  };
  /** Where it shows on the screen: its window (but the room a drop reaches past its margin), or the part of it its shape keeps. */
  const showing = (): Rect => {
    const w = windowRect(hwnd!);
    const r = drop.reachOf();
    const own = { left: w.left + r.left, top: w.top + r.top, right: w.right - r.right, bottom: w.bottom - r.bottom };
    if (!band) return own;
    const m = Math.round(MARGIN * scale);
    return {
      left: own.left + Math.max(0, Math.floor(band.left)),
      top: own.top + Math.max(0, Math.floor(band.top)),
      right: Math.min(own.right, own.left + Math.ceil(band.right) + 2 * m),
      bottom: Math.min(own.bottom, own.top + Math.ceil(band.bottom) + 2 * m),
    };
  };

  /** A drop's window reaches into the bar: Windows would move it off the strip the bar reserves. Told a frame after each show, which sets its style anew. */
  const stay = () => {
    stayOnStrip(hwnd!);
    put();
  };

  const hide = () => {
    run++;
    off = 0;
    shown = false;
    closing = false;
    opening = false;
    resizes = 0;
    shapes = false;
    closed = [];
    dropped = false;
    drop.reset();
    reshape(null);
    if (hwnd) onScreen.delete(hwnd);
    handle?.hide();
  };

  /**
   * A drop going back into the bar is let go as a hidden window is: the pointer goes through it, and
   * the keyboard back to the window in front before it opened, if it still has it.
   */
  const letGo = () => {
    if (!hwnd) return;
    setClickThrough(hwnd, true);
    if (before && foregroundWindow() === hwnd && isWindowVisible(before) && !isMinimized(before)) activateWindow(before);
  };

  /** A drop going back into the bar whose window goes elsewhere now (another tile, another content): gone at once, and the next opening is born where it goes. */
  const elsewhere = () => {
    if (closing && dropped) hide();
  };

  /**
   * Fades out sinking towards the bar, then hides (at once without fades); `done` after that, unless
   * it opened again meanwhile. `clock`: the window whose frames step the fade, when another one
   * moves meanwhile (Tarve gives a window that draws nothing no frames while another one moves).
   * One that dropped goes back into the bar the way it came, but beside another coming in (`clock`),
   * where it fades.
   */
  const close = (done?: () => void, clock?: AppHandle) => {
    if (!handle || !shown) return;
    if (done) closed.push(done);
    if (closing) return;
    const end = () => {
      const ends = closed;
      hide();
      for (const run of ends) run();
    };
    // Still cloaked, it never came on screen: nothing to fade.
    if (cloaked) return end();
    if (dropped && !clock) {
      closing = true;
      letGo();
      const mine = ++run;
      drop.go(false, () => mine === run && end());
      const asking = setInterval(() => (mine === run ? askPaint(hwnd!) : clearInterval(asking)), PAINT_MS);
      return;
    }
    if (!fades()) return end();
    drop.pause();
    closing = true;
    const mine = ++run;
    const start = performance.now();
    const length = popupMotion(options.fade).close;
    const from = { opacity, off };
    let at = Math.round(off * scale);
    const step = () => {
      if (mine !== run || !handle) return;
      const t = performance.now() - start;
      const p = Math.min(1, t / length);
      if (p >= 1) return end();
      setOpacity(from.opacity * (1 - p));
      off = from.off + (CLOSE_SLIDE - from.off) * p * p;
      const away = Math.round(off * scale);
      if (away !== at) {
        at = away;
        put();
      }
      (clock ?? handle).requestAnimationFrame(step);
    };
    step();
  };

  /** Lets it go and hides it at once (`hide`), but one that dropped goes back into the bar first (`close`); `done` once it is hidden, unless it opened again meanwhile. */
  const leave = (done?: () => void) => {
    if (dropped && shown && !cloaked) return close(done);
    hide();
    done?.();
  };

  return {
    attach(app: AppHandle) {
      handle = app;
      const native = app.nativeHandle();
      hwnd = native ? (Number(native) as unknown as HWND) : null;
      forgetPointerOnLeave(app);
      watchPresses(app);
    },
    /**
     * Where its surface goes (physical px). `hidden`: while shown, a change of size keeps it off
     * screen until a frame of the new size is drawn: Windows moves the window, then sizes it, and
     * shows the frame drawn before at its new place meanwhile.
     */
    place(bounds: Box, perLogical: number, hidden = false) {
      if (box && (box.x !== bounds.x || box.y !== bounds.y || box.width !== bounds.width || box.height !== bounds.height || scale !== perLogical)) elsewhere();
      const resized = !!box && (box.width !== bounds.width || box.height !== bounds.height || scale !== perLogical);
      box = bounds;
      scale = perLogical;
      const hold = hidden && resized && shown && !closing && !!handle;
      if (hold) {
        resizes++;
        conceal(true);
      }
      put();
      reshape(band);
      if (hold) showWhenDrawn();
    },
    /**
     * Shows part `next` of the surface's box (null: all of it) and lets the pointer through the rest
     * of the window to what is below. What it gains it takes at once; what it gives up goes once a
     * frame drawn without it is on screen, so nothing drawn is cut.
     */
    shape(next: Band | null) {
      wanted = next;
      const mine = ++banding;
      if (!shapes || !handle) return;
      reshape(
        next &&
          band && { left: Math.min(band.left, next.left), top: Math.min(band.top, next.top), right: Math.max(band.right, next.right), bottom: Math.max(band.bottom, next.bottom) },
      );
      handle.requestAnimationFrame(() => handle?.requestAnimationFrame(() => mine === banding && shapes && reshape(wanted)));
    },
    /** Whether the pointer is on its surface: on the part it shows of it; the window's margin around it is not the popup. */
    pointerOver() {
      if (!box) return false;
      const p = cursorPos();
      const { left, top, right, bottom } = band ?? { left: 0, top: 0, right: box.width, bottom: box.height };
      return p.x >= box.x + left && p.x < box.x + right && p.y >= box.y + top && p.y < box.y + bottom;
    },
    /** Whether the pointer is between the dock's window and the part of its surface it shows, across that part: on its way to it from a tile. */
    pointerBetween() {
      const dock = DockWindow.handle();
      if (!box || !shown || !dock) return false;
      const d = windowRect(dock);
      const p = cursorPos();
      const { left, top, right, bottom } = band ?? { left: 0, top: 0, right: box.width, bottom: box.height };
      const [x0, y0, x1, y1] = [box.x + left, box.y + top, box.x + right, box.y + bottom];
      const edge = dockEdge();
      if (edge === "bottom" || edge === "top") return p.x >= x0 && p.x < x1 && (edge === "bottom" ? p.y >= y1 && p.y < d.top : p.y < y0 && p.y >= d.bottom);
      return p.y >= y0 && p.y < y1 && (edge === "left" ? p.x < x0 && p.x >= d.right : p.x >= x1 && p.x < d.left);
    },
    /** On screen: shown, or fading out after a close. */
    get visible() {
      return shown;
    },
    /** A close fading out stops where it is (its `done`s with it): on screen so, until it closes again (fading on from there) or shows. */
    hold() {
      if (!closing) return;
      closing = false;
      closed = [];
      run++;
      drop.pause();
      if (hwnd) setClickThrough(hwnd, false, true);
    },
    /**
     * A press on its surface stays with it, without activating it, and the pointer goes through the
     * rest of the window, its margin too, to what is below (`on`); or the window is as before.
     */
    absorb(on: boolean) {
      if (absorbs === on || !hwnd) return;
      absorbs = on;
      setNoActivate(hwnd, on);
      if (shapes) reshape(band);
    },
    /** Where along the dock (physical px) the tile it opens from is: where a drop is born. */
    anchor(at: number | null) {
      if (at !== anchor) elsewhere();
      anchor = at;
    },
    /**
     * `visible`: called once its content is on screen (the frame it starts fading in), with how
     * long the window takes from then to its place, fully shown (0 when it does not fade).
     */
    show(how?: { activate?: boolean }, visible?: (settleMs: number) => void) {
      if (!handle) return;
      if (closing) {
        // Turned around mid-close: back in from where it is.
        closing = false;
        closed = [];
        const mine = ++run;
        if (hwnd) setClickThrough(hwnd, false, true);
        handle.show(how);
        if (!dropped) {
          visible?.(fadeMs());
          fade(mine);
          return;
        }
        visible?.(drop.leftMs());
        handle.requestAnimationFrame(() => mine === run && stay());
        drop.go(true);
        // Beside another coming in it faded: it comes back from there too.
        if (opacity < 1 || off) fade(mine);
        return;
      }
      if (shown || !hwnd) {
        handle.show(how);
        if (visible) handle.requestAnimationFrame(() => visible(0));
        return;
      }
      shown = true;
      setClickThrough(hwnd, false);
      onScreen.set(hwnd, { handle, rect: showing });
      const mine = ++run;
      const pace = popupMotion(options.fade);
      dropped = drop.begin(pace.drops) !== null;
      if (dropped) {
        const front = foregroundWindow();
        before = front !== hwnd ? front : null;
      }
      const fading = pace.moves && !dropped;
      off = !fading ? 0 : pace.springs ? SPRING_SLIDE : SLIDE;
      handle.setOpacity((opacity = fading ? 0 : 1));
      put();
      // DWM shows the window a frame or two before its new content: hidden until that is drawn.
      opening = true;
      conceal(true);
      handle.show(how);
      handle.requestAnimationFrame(() => {
        if (mine !== run) return;
        shapes = true;
        if (dropped) stay();
        reshape(wanted);
        handle!.requestAnimationFrame(() => {
          if (mine !== run) return;
          opening = false;
          reveal();
          visible?.(dropped ? drop.leftMs() : fading ? fadeMs() : 0);
          if (dropped) drop.go(true);
          else if (fading) fade(mine);
        });
      });
    },
    hide,
    close,
    leave,
    /** Whether this opening drops (drop.tsx), the close of it under way included. */
    get dropped() {
      return dropped;
    },
    /** How far (physical px) its window reaches past its margin towards the bar on each side, as set by its last opening (drop.tsx reachOf): the surface lies that much further into it. */
    reach: () => drop.reachOf(),
    ...dropView(drop),
  };
}
