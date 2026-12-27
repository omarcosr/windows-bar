import type { MotionTransition } from "@tarve/core";
import { lookMove, surfaceLook, type SurfaceLook } from "../panels/options";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { accentMark, onWhite } from "../theme";

/**
 * What is drawn inside the surfaces the bar opens takes from the look (panels/options.ts): its text
 * size, spacing, inner corners, accent and motion. A panel's page draws with its panel's look
 * (menu/panel.tsx hands it over: a preview's holds still), everything else with the one all
 * surfaces share. Read in a view, the view follows it.
 */

let panelNow: () => SurfaceLook | null = () => null;

/** menu/panel.tsx: the look of the panel being drawn or acting now, null outside one. */
export function takePanelLook(source: () => SurfaceLook | null) {
  panelNow = source;
}

/** The look of what is being drawn now. */
export const lookNow = (): SurfaceLook => panelNow() ?? surfaceLook();

function channels(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (hex) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16)];
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** `color` (#rrggbb or rgb()) at `alpha`. */
export function withAlpha(color: string, alpha: number) {
  const c = channels(color);
  return c ? `rgba(${c[0]},${c[1]},${c[2]},${alpha})` : color;
}

const luminance = ([r, g, b]: [number, number, number]) => r * 0.2126 + g * 0.7152 + b * 0.0722;

/**
 * The look's accent (else Windows') as a fill, and the ink on it: on dark materials the lighter
 * shade Windows puts under dark text (its Quick Settings tiles), on white pearl a shade dark enough
 * for white text.
 */
export function accent(): { fill: string; ink: string } {
  const own = lookNow().accent;
  if (onWhite()) {
    const fill = own ?? accentMark();
    const c = channels(fill);
    return { fill, ink: c && luminance(c) > 150 ? "#161a2b" : "#ffffff" };
  }
  const c = channels(own ?? taskbarPrefs.accent) ?? [0, 120, 212];
  const light = c.map((v) => Math.round(v + (255 - v) * 0.42)) as [number, number, number];
  return { fill: `rgb(${light.join(",")})`, ink: luminance(light) > 120 ? "#0d1017" : "#ffffff" };
}

/** A text size (`size` at 100%) at the look's text scale, and a gap or height at its density. */
export const textSize = (size: number) => lookNow().text(size);
export const space = (px: number) => lookNow().space(px);
/** A width that holds text (`px` at 100%), at the look's text scale: what fit still fits. */
export const textWidth = (px: number) => Math.round(textSize(px));

/**
 * A corner of `px` (drawn for a surface of 14 px corners) at the look's corners, at most `max` (half
 * the box: a pill). Round things (a knob, an icon button, a pill) keep their shape.
 */
export function corner(px: number, max = Infinity) {
  const r = lookNow().radius;
  return Math.min(max, r === 14 ? px : Math.round((px * r) / 14));
}

/** A movement of `ms` easing out, or a spring of `springMs` with `share` of its bounce, in the look's motion and speed. */
export const motion = (ms: number, springMs: number, share = 1) => lookMove(lookNow(), ms, springMs, share);

/** A colour's fade of `ms` at the look's speed; at once when it does not move. */
export function fade(ms: number): MotionTransition {
  const look = lookNow();
  return look.motion === "none" ? { duration: 0 } : { duration: Math.round(ms / look.speed), easing: "easeOut" };
}