import type { ImageRgbaSource } from "@tarve/core";
import { systemScale } from "../native/shell-icon";
import { iconPixels } from "./shell-worker";

/**
 * App icons, read once per pixel size (macOS magnification: the size at rest and the peak) and
 * drawn 1:1. Not <Image src="x.exe">: Tarve takes the shell's frame for the nearest size step (32 px
 * for a 30 px icon at 125 %) and the GPU rescales it, which leaves stair-stepped edges; shell-core's
 * shellIconPixels has the shell render the icon at the exact size instead. They are read off the
 * dock's thread (shell-worker.ts) and a render never waits for one: until a size arrives, another
 * size of the same icon stands in, else nothing (the caller draws its placeholder), and the render
 * that asked renders again when it lands.
 */
/** null: the shell had no icon for it. */
const cache = new Map<string, ImageRgbaSource | string | null>();
/** The sizes read so far of each path. */
const sizes = new Map<string, number[]>();
/** The icons still being read that the build in progress under withIcons asked for. */
let asked: Promise<unknown>[] | null = null;

/**
 * Runs `build`, and `landed` once when one of the icons it asked for that were still being read
 * arrives: for what reads its icons once, as a menu's items, which no render asks for again.
 */
export function withIcons<T>(build: () => T, landed: () => void): T {
  const outer = asked;
  const waits: Promise<unknown>[] = [];
  asked = waits;
  try {
    return build();
  } finally {
    asked = outer;
    if (waits.length) void Promise.race(waits).then(landed);
  }
}

export function iconFor(exe: string, size = 32, animated = false): ImageRgbaSource | string | undefined {
  if (!exe) return undefined;
  const px = Math.round(size * systemScale());
  const path = exe.toLowerCase();
  const key = `${path}|${px}`;
  let icon = cache.get(key);
  if (icon === undefined) {
    const pixels = iconPixels.get(`${px}|${exe}`);
    if (pixels === undefined) {
      asked?.push(iconPixels.wait(`${px}|${exe}`));
      return standIn(path, px);
    }
    // <Image> cannot load a shell: path (Store apps): no icon then, the caller draws its placeholder.
    // Nor a bare file name ("mygo music.exe", a process whose path could not be read): the runtime
    // resolves it next to the dock's exe, fails, and logs the error again on every render.
    icon = pixels ? { ...pixels, cacheKey: `icon:${key}` } : /^shell:/i.test(exe) || !/^([a-z]:)?[\\/]/i.test(exe) ? null : exe;
    cache.set(key, icon);
    if (icon) sizes.set(path, [...(sizes.get(path) ?? []), px]);
  }
  return icon ?? undefined;
}

/** Another size of the icon while `px` is being read: the nearest larger one (the renderer then only scales it down), else the largest. */
function standIn(path: string, px: number) {
  const ready = sizes.get(path);
  if (!ready) return undefined;
  const larger = ready.filter((s) => s >= px);
  return cache.get(`${path}|${larger.length ? Math.min(...larger) : Math.max(...ready)}`) ?? undefined;
}
