import { store, type ImageRgbaSource } from "@tarve/core";
import { config, lightBar, pearlDark, type BarMaterial, type DockConfig } from "../config";
import { lightMaterial } from "../theme";
import { LIGHTEST, READABLE, toned, type Body, type Glass, type Raster, type Side } from "./crystal";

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
  /** Windows lays the dock over that window in linear light there (native/colour-mode.ts). */
  linear: false,
  /** The wallpaper's main colour, which the popups take too. */
  tone: [90, 110, 160] as [number, number, number],
  /** The colour of the app in front the dock paints around the glass (followsAppColor), which the picture in `rims` is made for. */
  strip: null as string | null,
  /** Elsewhere: the glass, or its reflections alone, drawn by the dock over its background (px of the dock window). */
  rims: null as { x: number; y: number; width: number; height: number } | null,
});

/**
 * The picture of `glassUi.rims`, and while the bar's edge is a wave that picture without its rim along
 * the inner edge (`bare`): the dock draws that rim itself while the crest stands (Dock.tsx
 * RimsAroundCrest). Their pixels stay out of the store, which would wrap them.
 */
export const glassRims = { image: null as ImageRgbaSource | null, bare: null as ImageRgbaSource | null };

/** The dock's node the glass follows: the bar. */
export const GLASS_BAR = "glass-bar";

/** A colour along the bar: its offset 0–1 from the bar's start, and its straight-alpha [r, g, b, a] (channels 0–255, alpha 0–1). */
export type EdgeColour = [number, readonly [number, number, number, number]];

/** Device px of the rim along the bar's inner edge in its glass picture: the slab's hairline (crystal.ts drawSlab), a body's or the pearl's lit edge. */
export const rimDepth = (scale: number, slab: boolean) => Math.max(1, Math.round((slab ? 1 : 2) * scale));

/** Px of a picture all along the bar (premultiplied RGBA): rows, or columns down a side edge. */
export type EdgeRow = ImageRgbaSource & { rgba: Uint8Array };

/**
 * What the bar shows along its inner edge, which the wave's crest goes on in (dock/wave-window.tsx):
 * its glass picture's rim there (`rim`) and the row just inside it (`picture`), what that picture has
 * from px to px as many rows out of the bar as asked for (`detail`, edgeDetail), and over them the
 * pearl's flowing colours; none where there are none.
 */
export const glassEdge = { picture: null as EdgeRow | null, rim: null as EdgeRow | null, detail: null as ((rows: number) => Int16Array) | null, pearl: [] as EdgeColour[] };
const edgeListeners = new Set<() => void>();

export function setGlassEdge<K extends keyof typeof glassEdge>(layer: K, value: (typeof glassEdge)[K]) {
  const was = glassEdge[layer];
  if (was === value || (Array.isArray(was) && !was.length && Array.isArray(value) && !value.length)) return;
  glassEdge[layer] = value;
  for (const fn of edgeListeners) fn();
}

export function onGlassEdge(fn: () => void): () => void {
  edgeListeners.add(fn);
  return () => edgeListeners.delete(fn);
}

let rows = 0;

/** Calls `px` for the `count` lines of px of `body` in `r` from `depth` px inside its `inner` side, all along it: each px's index in `r`, and in those lines in their order on the screen, `length` a line. */
function edgePx(r: Raster, body: Body, inner: Side, depth: number, count: number, px: (p: number, o: number) => void) {
  const across = inner === "left" || inner === "right";
  const start = Math.round(across ? body.y : body.x);
  const length = Math.max(1, Math.round(across ? body.h : body.w));
  const near = inner === "top" ? body.y : inner === "bottom" ? body.y + body.h - 1 : inner === "left" ? body.x : body.x + body.w - 1;
  const inward = inner === "top" || inner === "left" ? 1 : -1;
  for (let j = 0; j < count; j++) {
    const line = Math.round(near + inward * (inward > 0 ? depth + j : depth + count - 1 - j));
    const fixed = Math.max(0, Math.min((across ? r.width : r.height) - 1, line));
    for (let k = 0; k < length; k++) {
      const along = Math.max(0, Math.min((across ? r.height : r.width) - 1, start + k));
      px(((across ? along : fixed) * r.width + (across ? fixed : along)) * 4, (across ? k * count + j : j * length + k) * 4);
    }
  }
  return { across, length };
}

/** The `count` lines of px of `body` in `r` from `depth` px inside its `inner` side, all along it, as the dock shows them; in their order on the screen. */
export function edgeRow(r: Raster, body: Body, inner: Side, depth: number, count = 1): EdgeRow {
  const rgba = new Uint8Array(Math.max(1, Math.round(inner === "left" || inner === "right" ? body.h : body.w)) * count * 4);
  const { across, length } = edgePx(r, body, inner, depth, count, (p, o) => {
    // The glass's light is brighter than its alpha where it adds to what lies behind; an image px never shows brighter than its alpha.
    const a = r.data[p + 3]!;
    for (let c = 0; c < 3; c++) rgba[o + c] = Math.min(r.data[p + c]!, a);
    rgba[o + 3] = a;
  });
  return { rgba, width: across ? count : length, height: across ? length : count, premultiplied: true, cacheKey: `glass-edge:${++rows}` };
}

/** Px either side a px of the glass is told from its surroundings over. */
const AROUND = 12;

/**
 * The glass's grain and what else it has from px to px, for `count` rows going on out of `body` past its
 * `inner` side: those inside it from `depth` px on, mirrored, each px as it differs from its
 * surroundings along the row, less what the first row differs by. Added to the first row's colours,
 * they go on as glass and not as that row drawn out into stripes. 4 a px, row by row.
 */
export function edgeDetail(r: Raster, body: Body, inner: Side, depth: number, count: number): Int16Array {
  const across = inner === "left" || inner === "right";
  const n = Math.max(1, Math.min(count, Math.round(across ? body.w : body.h) - 2 * depth));
  const { rgba } = edgeRow(r, body, inner, depth, n);
  const length = rgba.length / 4 / n;
  const detail = new Int16Array(length * n * 4);
  const inward = inner === "top" || inner === "left";
  const at = (j: number, k: number) => {
    const line = inward ? j : n - 1 - j;
    return (across ? k * n + line : line * length + k) * 4;
  };
  for (let j = 0; j < n; j++)
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      let from = 0;
      let to = 0;
      for (let k = 0; k < length; k++) {
        for (; to < Math.min(length, k + AROUND + 1); to++) sum += rgba[at(j, to) + c]!;
        for (; from < k - AROUND; from++) sum -= rgba[at(j, from) + c]!;
        detail[(j * length + k) * 4 + c] = Math.round(rgba[at(j, k) + c]! - sum / (to - from));
      }
    }
  for (let i = detail.length - 1; i >= 0; i--) detail[i] = detail[i]! - detail[i % (length * 4)]!;
  return detail;
}

/** `r` as an image, without the `count` lines of px of `body` along its `inner` side. */
export function withoutEdge(r: Raster, body: Body, inner: Side, count: number): ImageRgbaSource {
  const rgba = new Uint8Array(r.data);
  edgePx(r, body, inner, 0, count, (p) => rgba.fill(0, p, p + 4));
  return { rgba, width: r.width, height: r.height, premultiplied: true, cacheKey: `glass-bare:${++rows}` };
}
