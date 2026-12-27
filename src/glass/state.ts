import { store, type ImageRgbaSource } from "@tarve/core";
import { config, lightBar, pearlDark, type BarMaterial, type DockConfig } from "../config";
import { lightMaterial } from "../theme";
import { LIGHTEST, READABLE, toned, type Glass } from "./crystal";

const COLOURS: Record<string, Pick<Glass, "tint" | "tone">> = {
  crystal: { tint: [5, 5, 7, 0.8], tone: 0.07 },
  ice: { tint: [165, 172, 188, 0.5], tone: 0 },
  light: { tint: [10, 11, 15, 0.975], tone: 0.045 },
  smoke: { tint: [12, 12, 14, 0.86], tone: 0.02 },
};
/** The same glass in light mode (smoke has none: it is dark by name). */
const LIGHT_COLOURS: Record<string, Pick<Glass, "tint" | "tone">> = {
  crystal: { tint: [250, 251, 253, 0.8], tone: 0.07 },
  ice: { tint: [214, 226, 242, 0.5], tone: 0 },
  light: { tint: [244, 245, 248, 0.975], tone: 0.045 },
};

const within = (value: unknown, min: number, max: number) => Math.max(min, Math.min(max, Number(value) || 0));

/** The glass of a material, with the user's options or the given ones, in the mode it is drawn in. */
export function glassOf(
  material: BarMaterial = config.material,
  options: Pick<DockConfig, "glassRefraction" | "glassDispersion" | "glassLight" | "glassFrost"> = config,
  light = lightMaterial(material),
): Glass {
  const colours = light ? LIGHT_COLOURS[material] : undefined;
  return {
    bevel: 10,
    depth: within(options.glassRefraction, 0, 40),
    dispersion: within(options.glassDispersion, 0, 300) / 100,
    light: within(options.glassLight, 0, 200) / 100,
    frost: within(options.glassFrost, 0, 100) / 100,
    ...(colours ? { ...colours, bright: true } : (COLOURS[material] ?? COLOURS.crystal!)),
  };
}

/** The glass where Windows' blur lies behind it, at the bar's `opacity`: its own colour, dark enough for white text over any app, or light enough for ink. */
export function glassOverApps(opacity: number) {
  const glass = glassOf();
  const [r, g, b] = toned(glass, glassUi.tone).tint;
  const light = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
  const alpha = within(opacity, 0, 1);
  if (glass.bright) {
    // A black app under what the glass leaves open takes from its light.
    const least = Math.min(1, LIGHTEST / Math.max(alpha, 0.01));
    const lift = light < least ? (1 - least) / Math.max(0.01, 1 - light) : 1;
    return `rgba(${[r, g, b].map((v) => Math.round(255 - (255 - v) * lift)).join(",")},${alpha})`;
  }
  // What the glass leaves open of a white app adds to its own light.
  const most = (READABLE - (1 - alpha)) / Math.max(alpha, 0.01);
  const keep = light > most ? Math.max(0, most / light) : 1;
  return `rgba(${[r, g, b].map((v) => Math.round(v * keep)).join(",")},${alpha})`;
}

/** Behind the pearl's own picture, which lets Windows' blur through: nothing, or where there is no blur its colour at the bar's `opacity`. */
export const pearlOverApps = (blur: boolean, opacity: number) => (blur ? "rgba(0,0,0,0)" : `rgba(${pearlDark() ? "18,19,23" : "223,229,240"},${within(opacity, 0, 1)})`);

export const glassUi = store({
  /** The glass window behind the dock shows the scene: the dock draws no background of its own. */
  refracting: false,
  /** The wallpaper's main colour, which the popups take too. */
  tone: [90, 110, 160] as [number, number, number],
  /** The colour of the app in front the dock paints around the glass (followsAppColor), which the picture in `rims` is made for. */
  strip: null as string | null,
  /** Elsewhere: the glass, or its reflections alone, drawn by the dock over its background (px of the dock window). */
  rims: null as { x: number; y: number; width: number; height: number } | null,
});

/** The picture of `glassUi.rims`; its pixels stay out of the store, which would wrap them. */
export const glassRims = { image: null as ImageRgbaSource | null };

/** The dock's node the glass follows: the bar. */
export const GLASS_BAR = "glass-bar";
