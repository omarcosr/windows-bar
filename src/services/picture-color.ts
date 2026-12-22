import { readFile } from "node:fs/promises";
import { OffscreenCanvas, createImageBitmap, store, type ImageBitmap, type ImageRgbaSource } from "@tarve/core";
import { systemScale } from "../native/shell-icon";
import { iconFor } from "./icons";
import { allWhite, mainColour, type RGB } from "./main-colour";
import { taskbarPrefs } from "./taskbar-prefs";

const icons = new Map<string, RGB | null>();

/** The colour of the shell's icon of `path`; Windows' accent colour for a grey one, and until the icon is read. */
export function iconColour(path: string, size: number): RGB {
  let colour = icons.get(path);
  if (colour === undefined) {
    const icon = iconFor(path, size);
    if (icon && typeof icon === "object") icons.set(path, (colour = mainColour(icon.rgba, icon.premultiplied)));
  }
  return colour ?? accent();
}

function accent(): RGB {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(taskbarPrefs.accent);
  return hex ? (hex.slice(1).map((h) => parseInt(h, 16)) as RGB) : [96, 170, 255];
}

/** Bumped once the cover asked for last is read: a render that asked renders again. */
const landed = store({ n: 0 });
/** That cover: null while it is read, and where it cannot be. */
let cover = unread("");

function unread(url: string) {
  return { url, picture: null as ImageBitmap | null, colour: null as RGB | null, sizes: new Map<number, ImageRgbaSource>() };
}

function ask(url: string) {
  void landed.n;
  if (url === cover.url) return;
  cover.picture?.close();
  const mine = (cover = unread(url));
  void (async () => {
    const picture = await createImageBitmap(new Blob([new Uint8Array(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"))], { type: url.slice(5, url.indexOf(";")) }));
    if (cover !== mine) return picture.close();
    mine.picture = picture;
    mine.colour = mainColour(square(picture, 32));
    landed.n++;
  })().catch((error) => console.error("[picture-color] cover", error));
}

const inked = new Map<string, ImageRgbaSource | null>();

/**
 * The icon in the file `path`, redrawn in ink where it is all white (made for a dark taskbar), for a
 * white bar: undefined for one with colours of its own, and until it is read.
 */
export function inkedIcon(path: string): ImageRgbaSource | undefined {
  void landed.n;
  const known = inked.get(path);
  if (known !== undefined || !path) return known ?? undefined;
  inked.set(path, null);
  void (async () => {
    const picture = await createImageBitmap(new Blob([new Uint8Array(await readFile(path))]));
    const { width, height } = picture;
    const context = new OffscreenCanvas(width, height).getContext("2d")!;
    context.drawImage(picture, 0, 0);
    picture.close();
    const { data } = context.getImageData(0, 0, width, height);
    if (!allWhite(data)) return;
    const rgba = new Uint8Array(data);
    for (let i = 0; i < rgba.length; i += 4) rgba.set([22, 26, 43], i);
    inked.set(path, { rgba, width, height, cacheKey: `inked:${path}` });
    landed.n++;
  })().catch((error) => console.error("[picture-color] icon", error));
  return undefined;
}

/** The middle square of a picture at `side` px. */
function square(picture: ImageBitmap, side: number) {
  const context = new OffscreenCanvas(side, side).getContext("2d")!;
  const whole = Math.min(picture.width, picture.height);
  context.drawImage(picture, (picture.width - whole) / 2, (picture.height - whole) / 2, whole, whole, 0, 0, side, side);
  return context.getImageData(0, 0, side, side).data;
}

/** The colour of a cover (a data URL), once read; null for a grey one. */
export function coverColour(url: string): RGB | null {
  ask(url);
  return cover.colour;
}

/** The cover at exactly `size` logical px, once read: each pixel the average of those it covers, where the GPU would skip most of them. */
export function coverPicture(url: string, size: number): ImageRgbaSource | undefined {
  ask(url);
  const { picture, sizes } = cover;
  if (!picture) return undefined;
  const px = Math.round(size * systemScale());
  let made = sizes.get(px);
  if (!made) {
    const k = Math.max(1, Math.floor(Math.min(picture.width, picture.height) / px));
    const from = square(picture, px * k);
    const rgba = new Uint8Array(px * px * 4);
    for (let y = 0; y < px; y++)
      for (let x = 0; x < px; x++)
        for (let c = 0; c < 4; c++) {
          let sum = 0;
          for (let sy = 0; sy < k; sy++) for (let sx = 0; sx < k; sx++) sum += from[((y * k + sy) * px * k + x * k + sx) * 4 + c]!;
          rgba[(y * px + x) * 4 + c] = Math.round(sum / (k * k));
        }
    made = { rgba, width: px, height: px, cacheKey: `cover:${++covers}` };
    sizes.set(px, made);
  }
  return made;
}
let covers = 0;
