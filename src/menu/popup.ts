import { darkTheme, lightTheme, viewport, type AppHandle, type Style } from "@tarve/core";
import { config, glassBar, pearlBar } from "../config";
import { glassUi } from "../glass/state";
import { cloak } from "../native/dock-window";
import { cursorPos, type HWND } from "../native/win32";
import { elastic, springLeft } from "../motion";
import { dockEdge } from "../services/taskbar-prefs";
import { onWhite, veil } from "../theme";
import { setDarkCards, setPaper } from "../widgets/form";

/**
 * What the dock's popups (menus, flyouts, previews, tips) share: their surface and how they open.
 * The window is transparent and the surface is drawn in it, `MARGIN` in from its edges, which its
 * shadow takes: Windows' acrylic would fill the whole window, with square or 8 px corners.
 */
const TINTS: Record<string, { base: number; tone: number }> = {
  default: { base: 30, tone: 0 },
  crystal: { base: 15, tone: 0.1 },
  ice: { base: 44, tone: 0.14 },
  light: { base: 14, tone: 0.07 },
  smoke: { base: 17, tone: 0.02 },
};

/** Logical px around the surface; no wider than a popup's gap to the bar, which it would cover. */
export const MARGIN = 8;

/** The wallpaper's main colour, `share` of it over `base`, as #rrggbb. */
const toneHex = (share: number, base: number) =>
  "#" + glassUi.tone.map((v) => Math.min(255, Math.round(base + v * share)).toString(16).padStart(2, "0")).join("");

/** The style of a popup's <Window>. */
export const popupFrame: Style = { background: "rgba(0,0,0,0)", padding: MARGIN };

export const POPUP_FONT = "Segoe UI Variable Text, Segoe UI";

/** The same run of tones as the bar's (glass/pearl.tsx), across the popup. */
const PEARL = {
  white: "linear-gradient(118deg, #f8f6fa, #f6e4ec 18%, #ece0f6 36%, #f2f3fb 52%, #dfeaf8 68%, #e0f0f2 82%, #f7f3ec)",
  dark: "linear-gradient(180deg, #26272d, #1a1b1f 38%, #141519 66%, #191a1c)",
};

/** The theme of a window of the bar; read at the start of its view, as what follows takes the bar's colours. `paper`: the window is painted in a light colour. */
export function barTheme(paper = false) {
  setDarkCards(false);
  setPaper(paper);
  return onWhite() ? lightTheme : darkTheme;
}

/** The box that is the popup's surface: lit from above, in the colour of the bar's material. */
export function popupSurface(style: Style): Style {
  if (pearlBar()) {
    const white = onWhite();
    return {
      radius: 14,
      fontFamily: POPUP_FONT,
      ...style,
      background: white ? PEARL.white : PEARL.dark,
      borderWidth: 1,
      borderColor: white ? "linear-gradient(180deg, #ffffff, rgba(120,134,180,0.45))" : "rgba(222,226,240,0.17)",
      boxShadow: white ? "0 2px 7px rgba(24,32,66,0.34)" : "0 2px 6px rgba(0,0,0,0.45)",
    };
  }
  const { base, tone } = TINTS[glassBar() ? config.material : "default"]!;
  return {
    radius: 14,
    fontFamily: POPUP_FONT,
    ...style,
    background: `linear-gradient(180deg, ${toneHex(tone * 1.5, base + 9)}, ${toneHex(tone, base)} 70%)`,
    borderWidth: 1,
    borderColor: "linear-gradient(180deg, rgba(255,255,255,0.2), rgba(255,255,255,0.07))",
    boxShadow: "0 2px 6px rgba(0,0,0,0.4)",
  };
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

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * One popup window. `place` and `show` stand in for the handle's setBounds and show: with
 * config.fadePopups or elastic movement it fades in, coming out of the bar. It has its whole size from the first frame:
 * drawing it again at each step held back every other animation of the dock.
 */
export function createPopup() {
  let handle: AppHandle | undefined;
  let hwnd: HWND | null = null;
  let box: Box | null = null;
  let scale = 1;
  let shown = false;
  /** How far from its place it is, in logical px towards the bar (away from it while a spring overshoots). */
  let off = 0;

  /** Moves the window alone: DWM takes its content and thumbnails along. */
  const put = () => {
    if (!box) return;
    const away = Math.round(off * scale);
    const edge = dockEdge();
    const dx = edge === "left" ? -away : edge === "right" ? away : 0;
    const dy = edge === "top" ? -away : edge === "bottom" ? away : 0;
    const m = Math.round(MARGIN * scale);
    handle?.setBounds({ x: box.x + dx - m, y: box.y + dy - m, width: box.width + 2 * m, height: box.height + 2 * m, physical: true });
  };

  /** Bumped by each opening and by hide: a frame asked for before does nothing. */
  let run = 0;
  const fade = (mine: number) => {
    const start = performance.now();
    const springs = elastic();
    let at = Math.round(off * scale);
    let shownAs = 0;
    const step = () => {
      if (mine !== run || !handle) return;
      const t = performance.now() - start;
      const left = (1 - Math.min(1, t / FADE_MS)) ** 2;
      if (shownAs !== 1 - left) handle.setOpacity((shownAs = 1 - left));
      const done = t >= (springs ? SETTLE_MS : FADE_MS);
      off = done ? 0 : springs ? SPRING_SLIDE * springLeft(t, SPRING_MS, SPRING_PUSH) : SLIDE * left;
      const away = Math.round(off * scale);
      if (away !== at) {
        at = away;
        put();
      }
      if (!done) handle.requestAnimationFrame(step);
    };
    step();
  };

  return {
    attach(app: AppHandle) {
      handle = app;
      const native = app.nativeHandle();
      hwnd = native ? (Number(native) as unknown as HWND) : null;
    },
    /** Where its surface goes (physical px). */
    place(bounds: Box, perLogical: number) {
      box = bounds;
      scale = perLogical;
      put();
    },
    /** Whether the pointer is on its surface; the window's margin around it is not the popup. */
    pointerOver() {
      if (!box) return false;
      const p = cursorPos();
      return p.x >= box.x && p.x < box.x + box.width && p.y >= box.y && p.y < box.y + box.height;
    },
    show(how?: { activate?: boolean }) {
      if (!handle) return;
      if (shown || !hwnd) return handle.show(how);
      shown = true;
      const mine = ++run;
      const fades = (config.fadePopups || elastic()) && !viewport().reducedMotion;
      off = !fades ? 0 : elastic() ? SPRING_SLIDE : SLIDE;
      handle.setOpacity(fades ? 0 : 1);
      put();
      // DWM shows the window a frame or two before its new content: hidden until that is drawn.
      cloak(hwnd, true);
      handle.show(how);
      handle.requestAnimationFrame(() =>
        handle!.requestAnimationFrame(() => {
          if (mine !== run) return;
          cloak(hwnd!, false);
          if (fades) fade(mine);
        }),
      );
    },
    hide() {
      run++;
      off = 0;
      shown = false;
      handle?.hide();
    },
  };
}
