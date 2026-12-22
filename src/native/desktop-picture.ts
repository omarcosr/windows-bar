import { openPluginLibrary } from "@tarve/core";
import type { Raster } from "../glass/crystal";
import { dlopen } from "./ffi";
import { windowRect, worker, type HWND, type Rect } from "./win32";

const user32 = dlopen("user32.dll", {
  FindWindowExW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  GetDC: { args: ["ptr"], returns: "ptr" },
  ReleaseDC: { args: ["ptr", "ptr"], returns: "i32" },
});
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: ["ptr"], returns: "ptr" },
  CreateCompatibleBitmap: { args: ["ptr", "i32", "i32"], returns: "ptr" },
  SelectObject: { args: ["ptr", "ptr"], returns: "ptr" },
  GetDIBits: { args: ["ptr", "ptr", "u32", "u32", "ptr", "ptr", "u32"], returns: "i32" },
  DeleteObject: { args: ["ptr"], returns: "i32" },
  DeleteDC: { args: ["ptr"], returns: "i32" },
});
const printer = worker(
  () => openPluginLibrary("user32.dll", { PrintWindow: { args: ["ptr", "ptr", "u32"], returns: "i32", async: true } }, "windows-bar").symbols,
);

const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
const PROGMAN = wide("Progman");
const WORKER_W = wide("WorkerW");

/**
 * The desktop's wallpaper in the given screen rectangle (physical px), as Explorer painted it: its
 * fit, background colour, slideshow and every monitor included. Read from the window Explorer paints
 * it in, so windows over it do not show; null where there is no desktop. PrintWindow waits for
 * Explorer (38 ms measured at 2560 × 1440): it runs on the user32 worker.
 */
export async function wallpaperPixels(rect: Rect): Promise<Raster | null> {
  const U = user32.symbols;
  const G = gdi32.symbols;
  const progman = U.FindWindowExW(null, null, PROGMAN, null) as HWND | null;
  if (!progman) return null;
  // Windows 11 24H2 paints it in a child under the icons; before, Progman itself does.
  const window = (U.FindWindowExW(progman, null, WORKER_W, null) as HWND | null) ?? progman;
  const area = windowRect(window);
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  const w = rect.right - rect.left;
  const h = rect.bottom - rect.top;
  const x = rect.left - area.left;
  const y = rect.top - area.top;
  if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) return null;
  const screen = U.GetDC(null);
  if (!screen) return null;
  const mem = G.CreateCompatibleDC(screen);
  const bitmap = G.CreateCompatibleBitmap(screen, width, height);
  try {
    const previous = G.SelectObject(mem, bitmap);
    const printed = await printer().PrintWindow(window, mem, 2 /* PW_RENDERFULLCONTENT */);
    G.SelectObject(mem, previous);
    if (!printed) return null;
    const info = new Uint8Array(40);
    const v = new DataView(info.buffer);
    v.setUint32(0, 40, true); // BITMAPINFOHEADER: 32 bpp, bottom-up as GetDIBits counts its rows
    v.setInt32(4, width, true);
    v.setInt32(8, height, true);
    v.setUint16(12, 1, true);
    v.setUint16(14, 32, true);
    const bgra = new Uint8Array(width * h * 4);
    if (!G.GetDIBits(mem, bitmap, height - y - h, h, bgra, info, 0 /* DIB_RGB_COLORS */)) return null;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
      let from = ((h - 1 - row) * width + x) * 4;
      let to = row * w * 4;
      for (let i = 0; i < w; i++, from += 4, to += 4) {
        data[to] = bgra[from + 2]!;
        data[to + 1] = bgra[from + 1]!;
        data[to + 2] = bgra[from]!;
        data[to + 3] = 255;
      }
    }
    return { width: w, height: h, data };
  } finally {
    G.DeleteObject(bitmap);
    G.DeleteDC(mem);
    U.ReleaseDC(null, screen);
  }
}
