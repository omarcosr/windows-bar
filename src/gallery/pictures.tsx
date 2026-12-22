import { Image, OffscreenCanvas, View, createImageBitmap, store, type Child, type ImageRgbaSource } from "@tarve/core";
import { readFile } from "node:fs/promises";
import { config, glassPresets, type BarMaterial } from "../config";
import { buildScene, raster, toneOf, type Raster } from "../glass/crystal";
import { nacreOver, pearlOf } from "../glass/pearl";
import { glassOf } from "../glass/state";
import { readWallpaper } from "../native/actions-native";
import { wallpaperPixels } from "../native/desktop-picture";
import { DockWindow } from "../native/dock-window";
import { systemScale } from "../native/shell-icon";
import { monitorOf } from "../native/win32";
import { dockBackground } from "../theme";

/** The settings' pictures of the bar: the user's wallpaper, and over it the bar in its real material. */

/** The widest picture, in logical px: the pages' width. */
export const PICTURE_WIDTH = 800;

const desk = store({ n: 0, tone: [90, 110, 160] as [number, number, number] });
let wall: Raster | null = null;

/** `from` at `width` px, each pixel the average of those it covers. */
function shrunk(from: Raster, width: number): Raster {
  if (width >= from.width) return from;
  const k = from.width / width;
  const to = raster(width, Math.floor(from.height / k));
  for (let y = 0; y < to.height; y++) {
    const y0 = Math.floor(y * k);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * k));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * k);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * k));
      let r = 0, g = 0, b = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let i = (sy * from.width + x0) * 4, end = (sy * from.width + x1) * 4; i < end; i += 4) {
          r += from.data[i]!;
          g += from.data[i + 1]!;
          b += from.data[i + 2]!;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      to.data.set([r / n, g / n, b / n, 255], (y * width + x) * 4);
    }
  }
  return to;
}

/** The wallpaper's own file, cut to the screen's shape: the desktop as painted has the user's icons on it. */
async function wallpaperFile(width: number, height: number): Promise<Raster | null> {
  const path = readWallpaper()?.path;
  if (!path) return null;
  const file = await readFile(path);
  const picture = await createImageBitmap(new Blob([new Uint8Array(file)]));
  const scale = Math.max(width / picture.width, height / picture.height);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  const [w, h] = [picture.width * scale, picture.height * scale];
  context.drawImage(picture, (width - w) / 2, (height - h) / 2, w, h);
  picture.close();
  return { width, height, data: new Uint8ClampedArray(context.getImageData(0, 0, width, height).data) };
}

let reads = 0;

/** Reads the wallpaper the pictures and the window's colour come from. */
export async function readDesktop() {
  const dock = DockWindow.handle();
  if (!dock) return;
  const read = ++reads;
  const { monitor } = monitorOf(dock);
  const width = Math.round(PICTURE_WIDTH * systemScale());
  const height = Math.round((width * (monitor.bottom - monitor.top)) / (monitor.right - monitor.left));
  // No file it can read: a plain colour, or a picture gone from its place.
  const file = await wallpaperFile(width, height).catch((error) => void console.error("[gallery] wallpaper", error));
  const seen = file ?? (await wallpaperPixels(monitor));
  if (!seen || read !== reads) return;
  wall = shrunk(seen, width);
  made.clear();
  desk.tone = toneOf(wall);
  desk.n++;
}

/** The window closed: its pictures and the wallpaper they are made of go until it opens again. */
export function forgetDesktop() {
  reads++;
  wall = null;
  made.clear();
  looks.clear();
}

/** The wallpaper's main colour, `share` of it over `base`. */
export const deskTone = (share: number, base: number) => `rgb(${desk.tone.map((v) => Math.min(255, Math.round(base + v * share))).join(",")})`;

/** The middle of the wallpaper at the picture's width, a little below its centre. */
function crop(width: number, height: number): Raster {
  const small = shrunk(wall!, width);
  const picture = raster(width, height);
  const top = Math.max(0, Math.round((small.height - height) * 0.55));
  picture.data.set(small.data.subarray(top * width * 4, (top + height) * width * 4));
  return picture;
}

const made = new Map<string, { back: ImageRgbaSource; bar: ImageRgbaSource | null }>();
let count = 0;
const source = (r: Raster): ImageRgbaSource => ({
  rgba: new Uint8Array(r.data.buffer),
  width: r.width,
  height: r.height,
  premultiplied: true,
  cacheKey: `gallery-picture:${++count}`,
});

interface Bar {
  width: number;
  height: number;
  /** From the picture's bottom. */
  bottom: number;
  radius: number;
  full?: boolean;
}

function pictures(width: number, height: number, material: BarMaterial, bar: Bar) {
  const pearl = material === "pearl" || material === "pearlDark" ? pearlOf(bar.full ? "top" : undefined, material === "pearlDark") : undefined;
  const glass = material === "default" ? null : pearl ? glassOf() : glassOf(material, material === config.material ? config : glassPresets[material as "crystal"]);
  const key = JSON.stringify([width, height, bar, pearl ? [pearl, config.pearlColour] : glass]);
  let known = made.get(key);
  if (!known) {
    if (made.size > 40) made.clear();
    const s = systemScale();
    const back = crop(Math.round(width * s), Math.round(height * s));
    const box = {
      x: bar.full ? 0 : (back.width - bar.width * s) / 2,
      y: (height - bar.bottom - bar.height) * s,
      w: bar.full ? back.width : bar.width * s,
      h: bar.height * s,
      r: bar.radius * s,
    };
    const shown = glass && buildScene(back, { pearl, bodies: bar.full ? [] : [box], glass, scale: s, slab: bar.full ? box : undefined }).shown;
    if (shown && pearl) nacreOver(shown, box, pearl, s);
    known = { back: source(back), bar: shown && source(shown) };
    made.set(key, known);
  }
  return known;
}

interface Look {
  seen: { back: ImageRgbaSource; bar: ImageRgbaSource | null } | null;
  background?: string;
}
const COME_MS = 300;
/** By BarPicture's `id`: its looks from the last one wholly there on; a new material comes up over them. */
const looks = new Map<string, { material: BarMaterial; look: Look; n: number; from: number }[]>();

function layersOf(id: string, material: BarMaterial, look: Look) {
  const now = performance.now();
  const known = looks.get(id) ?? [];
  const last = known.at(-1);
  if (last?.material === material) last.look = look;
  else known.push({ material, look, n: (last?.n ?? 0) + 1, from: last ? now : -Infinity });
  const whole = known.findLastIndex((layer) => now - layer.from > COME_MS + 50);
  if (whole > 0) known.splice(0, whole);
  looks.set(id, known);
  return known.map((layer) => ({ ...layer, coming: now - layer.from < COME_MS }));
}

const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

/** The wallpaper with the bar on it, as wide as it is given room (up to `width`); `children` lie in the bar. */
export function BarPicture(props: { id: string; width: number; height: number; material: BarMaterial; bar: Bar; children: Child }) {
  const { width, height, material, bar } = props;
  const seen = desk.n > 0 && wall ? pictures(width, height, material, bar) : null;
  const layer = (image: ImageRgbaSource) => (
    <View style={{ ...FILL, align: "center", pointerEvents: "none" }}>
      <Image src={image} width={width} height={height} style={{ radius: 0, shrink: 0 }} />
    </View>
  );
  const layers = layersOf(props.id, material, { seen, background: material === "default" ? dockBackground(config.opacity) : undefined });
  const drawn = ({ look: { seen, background }, n, coming }: (typeof layers)[number]) => (
    <View key={n} motionFrom={coming ? { opacity: 0 } : undefined} style={{ ...FILL, opacity: 1, transition: { opacity: { duration: COME_MS, easing: "easeInOut" } } }}>
      {seen ? layer(seen.back) : null}
      {seen?.bar ? layer(seen.bar) : null}
      <View style={{ position: "absolute", left: 0, right: 0, bottom: bar.bottom, height: bar.height, align: "center" }}>
        <View style={{ height: bar.height, width: bar.full ? "100%" : bar.width, radius: bar.full ? 0 : bar.radius, background }} />
      </View>
    </View>
  );
  return (
    <View style={{ position: "relative", height, radius: 12, overflow: "hidden", background: "rgba(255,255,255,0.05)" }}>
      {layers.map(drawn)}
      <View style={{ position: "absolute", left: 0, right: 0, bottom: bar.bottom, height: bar.height, align: "center" }}>
        <View
          style={{
            direction: "row",
            align: "center",
            justify: "center",
            height: bar.height,
            width: bar.full ? "100%" : bar.width,
            radius: bar.full ? 0 : bar.radius,
          }}
        >
          {props.children}
        </View>
      </View>
    </View>
  );
}
