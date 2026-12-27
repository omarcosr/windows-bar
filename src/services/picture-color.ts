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

/** Bumped as the cover's colour and pictures are made, and an icon is inked: a render that asked renders again. */
const landed = store({ n: 0 });
/** The sizes (physical px) asked for so far: each new cover is made at all of them. */
const wanted = new Set<number>();
/** The cover asked for last: its colour (null while it is made, and for a grey one) and its pictures by size. */
let cover = unread("");

function unread(url: string) {
  return {
    url,
    colour: null as RGB | null,
    sizes: new Map<number, ImageRgbaSource>(),
    /** Its middle square, then each half of the last while larger than a size wanted needs. */
    halves: [] as ImageBitmap[],
    asked: new Set<number>(),
    /** The steps still to run, in order. */
    queue: Promise.resolve(),
  };
}
type Cover = ReturnType<typeof unread>;

/** Lets frames and input in between two steps of a cover: each holds the thread a few ms (createImageBitmap and a readback run on it). */
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Thrown by a step of a cover no longer asked for: it stops there. */
const STALE = Symbol("stale");

async function turnFor(mine: Cover) {
  await turn();
  if (cover !== mine) throw STALE;
}

/** A bitmap made for `mine`, let go at once if another cover was asked for meanwhile. */
async function bitmapFor(mine: Cover, made: Promise<ImageBitmap>) {
  const bitmap = await made;
  if (cover !== mine) {
    bitmap.close();
    throw STALE;
  }
  return bitmap;
}

function later(mine: Cover, step: () => Promise<void>) {
  mine.queue = mine.queue
    .then(async () => {
      await turn();
      if (cover === mine) await step();
    })
    .catch((error) => {
      if (error !== STALE) console.error("[picture-color] cover", error);
    });
}

/**
 * The cover asked for: decoded and made at the sizes wanted, one step per turn of the event loop,
 * so none holds the thread more than a few ms; what is made shows once it lands (landed).
 */
function ask(url: string) {
  void landed.n;
  if (url === cover.url) return;
  for (const half of cover.halves) half.close();
  const mine = (cover = unread(url));
  if (!url) return;
  later(mine, async () => {
    const bytes = new Uint8Array(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
    const picture = await bitmapFor(mine, createImageBitmap(new Blob([bytes], { type: url.slice(5, url.indexOf(";")) })));
    const side = Math.min(picture.width, picture.height);
    if (picture.width === picture.height) return void mine.halves.push(picture);
    try {
      await turnFor(mine);
      mine.halves.push(await bitmapFor(mine, createImageBitmap(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side)));
    } finally {
      picture.close();
    }
  });
  later(mine, async () => {
    mine.colour = mainColour(await pixels(mine, 32));
    landed.n++;
  });
  for (const px of wanted) make(mine, px);
}

/** The middle square at `px` px: halved down, so each pixel averages those it covers (where the GPU would skip most of them), then scaled the rest of the way. */
async function pixels(mine: Cover, px: number) {
  // Not decoded (its error is logged once): nothing to make.
  let from = mine.halves.at(-1);
  if (!from) throw STALE;
  while (from.width / 2 >= px) {
    await turnFor(mine);
    const side = Math.floor(from.width / 2);
    from = await bitmapFor(mine, createImageBitmap(from, { resizeWidth: side, resizeHeight: side, resizeQuality: "medium" }));
    mine.halves.push(from);
  }
  // The smallest made that is still at least px.
  from = mine.halves.findLast((half) => half.width >= px) ?? from;
  await turnFor(mine);
  const sized = from.width === px ? from : await bitmapFor(mine, createImageBitmap(from, { resizeWidth: px, resizeHeight: px, resizeQuality: "medium" }));
  const context = new OffscreenCanvas(px, px).getContext("2d")!;
  context.drawImage(sized, 0, 0);
  if (sized !== from) sized.close();
  const { data } = context.getImageData(0, 0, px, px);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function make(mine: Cover, px: number) {
  if (mine.asked.has(px)) return;
  mine.asked.add(px);
  later(mine, async () => {
    mine.sizes.set(px, { rgba: await pixels(mine, px), width: px, height: px, cacheKey: `cover:${++covers}` });
    landed.n++;
  });
}

/** Starts on a cover before anything shows it (a new track): its colour and the sizes asked for so far. */
export function prepareCover(url: string) {
  ask(url);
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

/** The colour of a cover (a data URL), once made; null for a grey one, and until then. */
export function coverColour(url: string): RGB | null {
  ask(url);
  return cover.colour;
}

/** The cover at exactly `size` logical px, once made (ask): each pixel the average of those it covers; undefined until then. */
export function coverPicture(url: string, size: number): ImageRgbaSource | undefined {
  ask(url);
  return cover.sizes.get(wantCoverSize(size));
}

/** A size covers show at (logical px): from now on each cover is made at it too, before it is asked for. Its physical px. */
export function wantCoverSize(size: number) {
  const px = Math.round(size * systemScale());
  wanted.add(px);
  if (cover.url) make(cover, px);
  return px;
}
let covers = 0;
