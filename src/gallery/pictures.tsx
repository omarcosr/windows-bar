import { Image, View, store, type Child, type ImageRgbaSource } from "@tarve/core";
import { config, glassPresets, waveHeight, type BarMaterial } from "../config";
import { Wave, crestTop } from "../dock/wave";
import { outOfBar, paintCrest } from "../dock/wave-paint";
import { raster, toneOf, type Raster } from "../glass/crystal";
import { nacreOver, pearlOf } from "../glass/pearl";
import { sceneOf } from "../glass/scene-worker";
import { glassOf, rimDepth } from "../glass/state";
import { imageFilePixels, wallpaperFilePath, wallpaperPixels } from "../native/desktop-picture";
import { DockWindow } from "../native/dock-window";
import { systemScale } from "../native/shell-icon";
import { monitorOf } from "../native/win32";
import { channels, dockBackground, lightMaterial, ui } from "../theme";
import { waveCrest } from "../widgets/magnify";

/** The settings' pictures of the bar: the user's wallpaper, and over it the bar in its real material. */

/** The widest picture, in logical px: the pages' width. */
export const PICTURE_WIDTH = 800;

const desk = store({ n: 0, tone: [90, 110, 160] as [number, number, number] });
let wall: Raster | null = null;
/** The wallpaper at each picture width: a few pictures share one. */
const narrowed = new Map<number, Raster>();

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
      const at = (y * width + x) * 4;
      to.data[at] = r / n;
      to.data[at + 1] = g / n;
      to.data[at + 2] = b / n;
      to.data[at + 3] = 255;
    }
  }
  return to;
}

/** The wallpaper's own file, cut to the screen's shape: the desktop as painted has the user's icons on it. */
async function wallpaperFile(width: number, height: number): Promise<Raster | null> {
  const path = await wallpaperFilePath();
  return path ? imageFilePixels(path, width, height) : null;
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
  narrowed.clear();
  made.clear();
  desk.tone = toneOf(wall);
  desk.n++;
}

/** The window closed: its pictures and the wallpaper they are made of go until it opens again. */
export function forgetDesktop() {
  reads++;
  wall = null;
  narrowed.clear();
  made.clear();
  looks.clear();
}

/** The wallpaper's main colour, `share` of it over `base`. */
export const deskTone = (share: number, base: number) => `rgb(${desk.tone.map((v) => Math.min(255, Math.round(base + v * share))).join(",")})`;

/** The middle of the wallpaper at the picture's width, a little below its centre. */
function crop(width: number, height: number): Raster {
  let small = narrowed.get(width);
  if (!small) narrowed.set(width, (small = shrunk(wall!, width)));
  const picture = raster(width, height);
  const top = Math.max(0, Math.round((small.height - height) * 0.55));
  picture.data.set(small.data.subarray(top * width * 4, (top + height) * width * 4));
  return picture;
}

/** By key: a picture's layers, or null while the glass on it is made (off the JS thread, scene-worker.ts). */
const made = new Map<string, { back: ImageRgbaSource; bar: ImageRgbaSource | null } | null>();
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
  /** With the crest the pointer raises on its edge (config.barEdge "wave"). */
  wave?: boolean;
}

function pictures(width: number, height: number, material: BarMaterial, bar: Bar) {
  const pearl = material === "pearl" || material === "pearlDark" ? pearlOf(bar.full ? "top" : undefined, material === "pearlDark") : undefined;
  const glass = material === "default" ? null : pearl ? glassOf() : glassOf(material, material === config.material ? config : glassPresets[material as "crystal"]);
  const key = JSON.stringify([width, height, { ...bar, wave: undefined }, pearl ? [pearl, config.pearlColour] : glass]);
  if (made.has(key)) return made.get(key)!;
  if (made.size > 40) made.clear();
  const s = systemScale();
  const back = crop(Math.round(width * s), Math.round(height * s));
  if (!glass) {
    const known = { back: source(back), bar: null };
    made.set(key, known);
    return known;
  }
  const box = {
    x: bar.full ? 0 : (back.width - bar.width * s) / 2,
    y: (height - bar.bottom - bar.height) * s,
    w: bar.full ? back.width : bar.width * s,
    h: bar.height * s,
    r: bar.radius * s,
  };
  made.set(key, null);
  const from = wall;
  const current = () => wall === from && made.has(key);
  // Turns of their own: the worker's answers come in together, and a pearl's nacre and the render
  // that shows it each take ~10 ms.
  void sceneOf(back, { pearl, bodies: bar.full ? [] : [box], glass, scale: s, slab: bar.full ? box : undefined }).then((scene) =>
    setTimeout(() => {
      if (!current()) return;
      const shown = scene?.shown ?? null;
      if (shown && pearl) nacreOver(shown, box, pearl, s);
      setTimeout(() => {
        if (!current()) return;
        made.set(key, { back: source(back), bar: shown && source(shown) });
        desk.n++;
      }, 0);
    }, 0),
  );
  return null;
}

interface Look {
  seen: { back: ImageRgbaSource; bar: ImageRgbaSource | null } | null;
  background?: string;
}

/** By what it is drawn from: the crest the pointer raises on the bar, in a layer of the picture's size. */
const crests = new Map<string, ImageRgbaSource>();
const PICTURE_RISE_MS = 300;

/**
 * The crest under the bar's second icon, as dock/wave-window.tsx draws it on the bar: the bar's row
 * just inside its rim (its `background`, or the glass picture `bar` at `opacity`), going on over the
 * wallpaper `back`; under it the rim goes. The picture's bar is smaller than the bar, and so is the crest.
 */
function crestOf(width: number, height: number, bar: Bar, back: ImageRgbaSource, glass: ImageRgbaSource | null, background: string | undefined, opacity: number) {
  const k = bar.height / ui.dock.height;
  // Risen and at rest: its pace does not show; at this one it settles within the steps below.
  const settings = { height: waveHeight() * k, reach: waveCrest().reach * k, rise: PICTURE_RISE_MS, bounce: 0, still: false };
  const key = JSON.stringify([back.cacheKey, glass?.cacheKey ?? background, glass ? opacity : 1, bar, settings.height, settings.reach]);
  const known = crests.get(key);
  if (known) return known;
  if (crests.size > 40) crests.clear();
  const s = systemScale();
  const { width: w, height: h } = back;
  const left = bar.full ? 0 : (width - bar.width) / 2;
  const span = { start: left, length: bar.full ? width : bar.width, corner: bar.full ? 0 : bar.radius };
  const wave = new Wave(settings);
  // Icons 16 px wide, 6 apart, in the middle of the bar (Settings.tsx pictureIcons).
  wave.pointer(span.start + span.length / 2 - 11);
  for (let i = 0; i < 400 && wave.step(0.005); i++);
  const room = Math.ceil(crestTop(settings) * s) + 2;
  const inside = glass ? rimDepth(s, !!bar.full) : 0;
  const line = Math.round((height - bar.bottom - bar.height) * s);
  const heights = new Float32Array(w);
  for (let x = 0; x < w; x++) heights[x] = wave.heightAt((x + 0.5) / s, span) * s;
  const top = new Float32Array(w * 4);
  const flat = background ? channels(background) : null;
  for (let x = 0; x < w; x++) {
    if (glass) {
      const p = ((line + inside) * w + x) * 4;
      for (let c = 0; c < 4; c++) top[x * 4 + c] = glass.rgba[p + c]! * opacity;
    } else if (flat) top.set([flat[0] * flat[3], flat[1] * flat[3], flat[2] * flat[3], 255 * flat[3]], x * 4);
  }
  const strip = raster(w, room);
  strip.data.set(back.rgba.subarray(line * w * 4, (line + room) * w * 4));
  const behind = outOfBar(strip, "bottom");
  const pixels = new Uint32Array(w * h);
  const from = line - room;
  paintCrest(pixels.subarray(from * w), w, {
    edge: "bottom",
    width: w,
    height: room + inside,
    room,
    inside,
    heights,
    top,
    under: { kind: "picture", rgba: behind.data, width: w, height: behind.height, x: 0, y: line - room },
    left: 0,
    topEdge: from,
    light: null,
    line: 1,
  });
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = pixels[i]!;
    rgba.set([(v >>> 16) & 255, (v >>> 8) & 255, v & 255, v >>> 24], i * 4);
  }
  const made: ImageRgbaSource = { rgba, width: w, height: h, premultiplied: true, cacheKey: `gallery-crest:${++count}` };
  crests.set(key, made);
  return made;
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
  const layer = (image: ImageRgbaSource, opacity = 1) => (
    <View style={{ ...FILL, align: "center", pointerEvents: "none", opacity }}>
      <Image src={image} width={width} height={height} style={{ radius: 0, shrink: 0 }} />
    </View>
  );
  const layers = layersOf(props.id, material, { seen, background: material === "default" ? dockBackground(config.opacity, lightMaterial(material)) : undefined });
  const opacity = Math.max(0, Math.min(1, Number(config.opacity ?? 1)));
  const drawn = ({ look: { seen, background }, n, coming }: (typeof layers)[number]) => (
    <View key={n} motionFrom={coming ? { opacity: 0 } : undefined} style={{ ...FILL, opacity: 1, transition: { opacity: { duration: COME_MS, easing: "easeInOut" } } }}>
      {seen ? layer(seen.back) : null}
      {seen?.bar ? layer(seen.bar, opacity) : null}
      <View style={{ position: "absolute", left: 0, right: 0, bottom: bar.bottom, height: bar.height, align: "center" }}>
        <View style={{ height: bar.height, width: bar.full ? "100%" : bar.width, radius: bar.full ? 0 : bar.radius, background }} />
      </View>
      {bar.wave && seen ? layer(crestOf(width, height, bar, seen.back, seen.bar, background, opacity)) : null}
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
