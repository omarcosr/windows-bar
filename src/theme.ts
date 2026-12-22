import type { Style } from "@tarve/core";
import { config, glassBar, pearlDark, reservesSpace } from "./config";
import { systemScale } from "./native/shell-icon";
import { dockVertical, taskbarPrefs } from "./services/taskbar-prefs";
import { darkCards, onPaper } from "./widgets/form";

/** What is being drawn lies on white pearl or on a light colour: in ink instead of white. */
export const onWhite = () => (config.material === "pearl" || onPaper()) && !darkCards();
/** Whether ink reads better than white on `color` ("rgb(r,g,b)"). */
export function takesInk(color: string) {
  const [r, g, b] = color.match(/\d+/g)!.map((v) => (Number(v) / 255) ** 2.2);
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722 > 0.2;
}
/** White at `alpha`, or ink where the bar is white: a wash, a hairline, a secondary mark. */
export const veil = (alpha: number) => `rgba(${onWhite() ? "22,26,43" : "255,255,255"},${alpha})`;
/** The text of what brings its own dark or coloured background. */
export const LIGHT_TEXT = "#f5f5f7";

/**
 * Visual tokens for the dock. Spacing runs on a 2 px grid: the dock pads its 52 px tiles by 6,
 * widgets sit 6 apart, app icons sit in 44 px slots (12 px between 32 px icons).
 * Values follow lumabar's dark dock: near-black, graphite tiles.
 */
export const BAR_HEIGHT_MIN = 40;
export const BAR_HEIGHT_MAX = 80;

/**
 * config.barHeight, or (0, the default) the height of the Windows taskbar: the bar's own, a floating
 * dock's margins come on top of it. Off the bottom edge
 * the hidden taskbar keeps its strip reserved (Windows auto-hides it only at the bottom) and the
 * dock covers that strip, so there the bar is the taskbar's own thickness, less the strip margins.
 */
/** The height set in Settings (config.barHeight, or the taskbar's). */
export function configuredHeight() {
  return Math.max(BAR_HEIGHT_MIN, Math.min(BAR_HEIGHT_MAX, Math.round((Number(config.barHeight) || taskbarPrefs.height) / 2) * 2));
}

function barHeight() {
  const hidden = config.hideNativeTaskbar || config.mode === "full";
  if (taskbarPrefs.edge !== "bottom" && hidden) {
    const margins = config.mode === "floating" ? 2 * (Number(config.bottomMargin) || 0) : 0;
    return Math.max(32, Math.min(BAR_HEIGHT_MAX, Math.floor((taskbarPrefs.height - margins) / 2) * 2));
  }
  return configuredHeight();
}

/**
 * A logical length that lands on whole device pixels (even ones with `even`). Icons drawn at a
 * fractional size or position are resampled by the renderer and come out blurred; on scaled
 * screens (125 %, 150 %) most logical lengths do, so icon sizes and their offsets snap to this.
 */
export function devicePx(logical: number, even = false) {
  const scale = systemScale();
  const px = even ? Math.round((logical * scale) / 2) * 2 : Math.round(logical * scale);
  return px / scale;
}

/**
 * How far a strip that follows the app reaches up over it, hiding the app's bottom frame line: 2
 * logical px or a little more, so the window (strip + overlap) is whole logical px that are also whole
 * device px. The view lays out in whole logical px: at 125 % a 48 + 2 strip was a 63 px window
 * holding 62.5 px of content, and the screen's last row showed the wallpaper half through.
 */
export function stripOverlapPx() {
  // The full bar's strip is the bar alone; a floating dock's adds its margins.
  const thickness = barHeight() + (config.mode === "full" ? 0 : 2 * (Number(config.bottomMargin) || 0));
  const scale = systemScale();
  for (let total = Math.ceil(thickness + 2); total <= thickness + 10; total++) {
    if (Math.abs(total * scale - Math.round(total * scale)) < 0.01) return total - thickness;
  }
  return 2;
}

/**
 * How far the dock's window reaches over the app: the same in every material, as another thickness
 * docks the bar again, which moves it and the windows above.
 */
export function windowOverlapPx() {
  const follows = config.mode === "full" ? config.fullFollowsApp : config.stripFollowsApp;
  return follows && reservesSpace() && taskbarPrefs.edge === "bottom" ? stripOverlapPx() : 0;
}

/**
 * How much of that is painted: none for the full bar of glass, whose lit edge meets the app.
 * Rows in the app's colour over that edge came and went as a line, as the colour is read after the app.
 */
export const barOverlapPx = () => (config.mode === "full" && glassBar() ? 0 : stripOverlapPx());

/** A Text's laid-out height: its size × lineHeight, rounded up to a whole logical px as Tarve lays it out. */
export const lineBox = (size: number, lineHeight: number) => Math.ceil(size * lineHeight - 0.001);

/** A side-edge column's padding across it, in logical px: its compact tiles get the room. */
export const COMPACT_PAD = 3;

export const ui = {
  dock: {
    // Opaque: a translucent fill gets a darker 1 px fringe where the renderer antialiases its edge.
    background: "#0c0c0e",
    /** 18 by default: tile radius + padding, so the corners run parallel. */
    get radius() {
      return Math.max(0, Math.min(32, Number(config.cornerRadius ?? 18)));
    },
    padding: 6,
    get gap() {
      return Math.max(0, Math.min(16, Number(config.widgetGap ?? 6)));
    },
    /** The user's bar height (config.barHeight); reading it re-renders on change. */
    get height() {
      return barHeight();
    },
  },
  tile: {
    get background() {
      return onPaper() ? veil(0.06) : onWhite() ? "rgba(255,255,255,0.45)" : "#1c1c1f";
    },
    /** The card joined widgets share: a veil over the bar, whose own colour shows through. */
    get joined() {
      return veil(0.055);
    },
    get hover() {
      return onPaper() ? veil(0.1) : onWhite() ? "rgba(255,255,255,0.75)" : "#252529";
    },
    /** Side padding of a tile's content; `round` where it starts with a round icon or ring. */
    inset: { side: 10, round: 8 },
    get border() {
      return veil(onWhite() ? 0.08 : 0.05);
    },
    radius: 12,
    /**
     * Square controls inside a tile (album art, media buttons): the tile minus 5 px above and
     * below, at most 30, on even device pixels so they centre on whole pixels.
     */
    get control() {
      return devicePx(Math.min(30, this.height - 10), true);
    },
    /**
     * Two lines of text in a tile (clock, media, language), sized so both fit inside the tile's
     * 1 px border: the 48 px Windows-height bar gets the taskbar clock's 12 px lines. 12 + 11 px
     * lines take 29 px (lineBox), so the 40–42 px bars' 28–30 px tiles get 11 + 10 px lines (25 px).
     */
    get lines() {
      if (this.height >= 44) return { primary: 13, secondary: 12, gap: 2, lineHeight: 1.25 };
      if (this.height - 2 >= lineBox(12, 1.2) + lineBox(11, 1.2)) return { primary: 12, secondary: 11, gap: 0, lineHeight: 1.2 };
      return { primary: 11, secondary: 10, gap: 0, lineHeight: 1.15 };
    },
    /** The bar minus its padding. */
    get height() {
      // Even device pixels, so an icon centred in the tile sits on whole pixels.
      return devicePx(barHeight() - 12, true);
    },
  },
  /** One slot per app icon (and the Start button): the icon sits centred, the indicator below it. */
  app: {
    /** 32 px in the default 64 px bar, scaled with the bar, on even pixels. */
    get icon() {
      const scale = Math.max(0.7, Math.min(1.3, Number(config.iconScale ?? 100) / 100));
      // Half the bar, as Windows draws 24 px icons on its 48 px taskbar.
      const base = barHeight() / 2;
      // Never taller than the tile minus room for the running indicator; even device pixels: the shell renders the icon at exactly that size and the GPU draws it 1:1.
      // The plate reaches past the tile (plateOut) and leaves more; in a column the indicator lies beside the icon, inside the tile.
      return devicePx(Math.max(16, Math.min(barHeight() - (dockVertical() ? 22 : 18), base * scale)), true);
    },
    get slot(): number {
      // Even device pixels too, so the centred icon starts on a whole pixel.
      return this.plate + devicePx(4, true);
    },
    /**
     * The square behind an app (in front, asking for attention, hovered): centred on the icon like
     * the Windows 11 taskbar button, as large as the slot allows. Even device pixels, so its edges
     * and the icon inside it land on whole pixels.
     */
    get plate(): number {
      // 4 px narrower than the slot, as Windows 11 draws its 40 px plate in a 44 px button:
      // neighbouring plates (in front + asking for attention) keep a gap instead of touching.
      return devicePx(Math.min(ui.dock.height - 6, this.icon + 16), true);
    },
    /** How far that square reaches past the tile, above and below: it leaves the app's mark room under the centred icon. */
    get plateOut() {
      return (this.plate - ui.tile.height) / 2;
    },
  },
  get text() {
    return onWhite() ? "#161a2b" : LIGHT_TEXT;
  },
  /** Lighter on glass, which can be brighter than the dark tiles. */
  get muted() {
    if (onWhite()) return veil(0.88);
    return glassBar() ? `rgba(255,255,255,${pearlDark() ? 0.8 : 0.72})` : "#8e8e93";
  },
  get faint() {
    return onWhite() ? veil(0.62) : "#5a5a60";
  },
  get green() {
    return onWhite() ? "#0f6b2f" : "#30d158";
  },
  get red() {
    return onWhite() ? "#c42b12" : "#ff3b1f";
  },
  get blue() {
    return onWhite() ? "#0b57c4" : "#0a84ff";
  },
  get orange() {
    return onWhite() ? "#9a4420" : "#d97757";
  },
  get amber() {
    return onWhite() ? "#8a4b00" : "#ff9f0a";
  },
  get track() {
    if (onWhite()) return veil(0.16);
    return glassBar() ? "#ffffff2b" : "#2c2c30";
  },
  get danger() {
    return onWhite() ? "#c01f18" : "#ff453a";
  },
} as const;

/** The bar background at the user's opacity (the theme's #0c0c0e). */
export function dockBackground(opacity: number) {
  const a = Math.max(0, Math.min(1, opacity));
  return a >= 1 ? ui.dock.background : `rgba(12,12,14,${a.toFixed(2)})`;
}

/** The tint over the bar's acrylic blur: the user's opacity, capped so the blur still shows through. */
export function acrylicTint(opacity: number) {
  return dockBackground(Math.min(opacity, 0.8));
}

/** Windows' accent colour for marks on the bar (indicator, progress): paler on glass, which can be of that same colour. */
export function accentMark() {
  const accent = taskbarPrefs.accent;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(accent);
  if (!hex || !(glassBar() || onWhite())) return accent;
  const channels = hex.slice(1).map((h) => parseInt(h, 16));
  if (onWhite()) {
    // Dark enough to tell from the white under it, whatever the accent.
    const light = (channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722) / 255;
    return darken(accent, 1 - Math.min(1, 0.36 / light));
  }
  const [r, g, b] = channels.map((v) => Math.round(v * 0.5 + 255 * 0.5));
  return `rgb(${r},${g},${b})`;
}

/** A plate of glass lit from above, for what is hovered or selected on a bar of glass; `strength` 1 is the selected one. */
export function litPlate(strength: number, color?: string): Style {
  if (onWhite()) {
    // On white pearl a plate is whiter still, lifted by a soft shadow; one of a colour is that colour, thin.
    const on = Math.min(1, strength / 0.85);
    const c = (v: number) => `rgba(${color ?? "255,255,255"},${(v * on).toFixed(3)})`;
    return {
      background: color ? `linear-gradient(180deg, ${c(0.34)}, ${c(0.24)})` : `linear-gradient(180deg, ${c(0.96)}, ${c(0.62)})`,
      borderWidth: 1,
      borderColor: color ? c(0.55) : `rgba(96,112,164,${(0.34 * on).toFixed(3)})`,
      boxShadow: { y: 2, blur: 6, color: `rgba(48,60,104,${(0.28 * on).toFixed(3)})` },
    };
  }
  color ??= "255,255,255";
  const a = (v: number) => `rgba(${color},${(v * strength).toFixed(3)})`;
  return { background: `linear-gradient(180deg, ${a(0.12)}, ${a(0.05)})`, borderWidth: 1, borderColor: `linear-gradient(180deg, ${a(0.18)}, ${a(0.05)})` };
}

/** `color` (rgb()/rgba()/#rrggbb) with its channels scaled by 1 - amount: 0.15 is 15% darker. */
export function darken(color: string, amount = 0.15) {
  const k = 1 - amount;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color);
  const parts = hex ? hex.slice(1).map((h) => parseInt(h, 16)) : rgb ? rgb[1]!.split(",").map((v) => parseFloat(v)) : null;
  if (!parts) return color;
  const [r, g, b, a] = parts as [number, number, number, number?];
  const c = (v: number) => Math.round(v * k);
  return a === undefined ? `rgb(${c(r)},${c(g)},${c(b)})` : `rgba(${c(r)},${c(g)},${c(b)},${a})`;
}

/** Segoe UI Variable's lines sit low in their boxes: two of them look centred a pixel higher. */
export const risen = () => ({ position: "relative", top: -devicePx(1) }) as const;

export const numeric = { fontVariantNumeric: "tabular-nums" } as const;
