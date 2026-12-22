import { store, type ImageRgbaSource } from "@tarve/core";
import { config, lightBar, pearlDark, type DockConfig } from "../config";
import { READABLE, toned, type Glass } from "./crystal";

const COLOURS: Record<string, Pick<Glass, "tint" | "tone">> = {
  crystal: { tint: [5, 5, 7, 0.8], tone: 0.07 },
  ice: { tint: [165, 172, 188, 0.5], tone: 0 },
  light: { tint: [10, 11, 15, 0.975], tone: 0.045 },
  smoke: { tint: [12, 12, 14, 0.86], tone: 0.02 },
};

const within = (value: unknown, min: number, max: number) => Math.max(min, Math.min(max, Number(value) || 0));

/** The glass of a material, with the user's options or the given ones. */
export function glassOf(
  material: string = config.material,
  options: Pick<DockConfig, "glassRefraction" | "glassDispersion" | "glassLight" | "glassFrost"> = config,
): Glass {
  return {
    bevel: 10,
    depth: within(options.glassRefraction, 0, 40),
    dispersion: within(options.glassDispersion, 0, 300) / 100,
    light: within(options.glassLight, 0, 200) / 100,
    frost: within(options.glassFrost, 0, 100) / 100,
    ...(COLOURS[material] ?? COLOURS.crystal!),
  };
}

/** The glass where Windows' blur lies behind it: its own colour, dark enough for white text over any app. */
export function glassOverApps(opacity: number) {
  const [r, g, b] = toned(glassOf(), glassUi.tone).tint;
  const alpha = within(opacity, lightBar() ? 0.94 : 0.7, 1);
  const light = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
  // What the glass leaves open of a white app adds to its own light.
  const most = (READABLE - (1 - alpha)) / alpha;
  const keep = light > most ? most / light : 1;
  return `rgba(${[r, g, b].map((v) => Math.round(v * keep)).join(",")},${alpha})`;
}

/** Behind the pearl's own picture, which lets Windows' blur through: nothing, or where there is no blur its colour. */
export const pearlOverApps = (blur: boolean) => (blur ? "rgba(0,0,0,0)" : pearlDark() ? "#121317" : "#dfe5f0");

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
