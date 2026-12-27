import { guidBytes, openPluginLibrary, type FfiType } from "@tarve/core";
import type { Raster } from "../glass/crystal";
import { dlopen, read, type Pointer } from "./ffi";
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

/**
 * The calls to Windows Imaging Component and Explorer's wallpaper object, on one COM thread: the
 * async queue of an ole32 library opened for it, in the multithreaded apartment.
 */
const comThread = worker(() =>
  openPluginLibrary(
    "ole32.dll",
    {
      CoInitializeEx: { args: ["ptr", "u32"], returns: "i32", async: true },
      CoCreateInstance: { args: ["buffer", "ptr", "u32", "buffer", "buffer"], returns: "i32", async: true },
    },
    "windows-bar",
  ),
);
const ole32 = dlopen("ole32.dll", { CoTaskMemFree: { args: ["ptr"], returns: "void" } });
const CLSID_WICImagingFactory = guidBytes("{CACAF262-9370-4615-A13B-9F5539DA4C0A}");
const IID_IWICImagingFactory = guidBytes("{EC5EC8A9-C395-4314-9C77-54D7A935FF70}");
const CLSID_DesktopWallpaper = guidBytes("{C2CF3110-460E-4FC1-B9D0-8A1C0C9CC4BD}");
const IID_IDesktopWallpaper = guidBytes("{B92B56A9-8B55-4E14-9A89-0199BBB6F93B}");
const PBGRA = guidBytes("{6FDDC324-4E03-4BFE-B185-3D77768DC910}");
const RGBA = guidBytes("{F5C7AD2D-6A8D-43DD-A7A8-A29935261AE9}");
const FANT = 3;

let joined: Promise<number> | undefined;
const methods = new Map<string, (...values: unknown[]) => Promise<number>>();

/** Slot `slot` of a COM object's vtable, called on the COM thread; `args` are the FFI types after `this`. */
function call(obj: Pointer, slot: number, args: readonly FfiType[], ...values: unknown[]): Promise<number> {
  const fn = read.ptr(read.ptr(obj, 0)!, slot * 8)!;
  const key = `${fn}:${args.join(",")}`;
  let method = methods.get(key);
  if (!method) methods.set(key, (method = comThread().pointerFunction(fn, { args: ["ptr", ...args], returns: "i32", async: true }) as never));
  return method(obj, ...values);
}

/** A method whose last parameter is an interface out-pointer: the object, or null when it failed. */
async function object(obj: Pointer, slot: number, args: readonly FfiType[], ...values: unknown[]): Promise<Pointer | null> {
  const out = new BigUint64Array(1);
  return (await call(obj, slot, [...args, "buffer"], ...values, out)) >= 0 && out[0] ? Number(out[0]) : null;
}

async function create(clsid: Uint8Array, iid: Uint8Array, context: number): Promise<Pointer | null> {
  const com = comThread();
  await (joined ??= com.symbols.CoInitializeEx(null, 0 /* COINIT_MULTITHREADED */));
  const out = new BigUint64Array(1);
  return (await com.symbols.CoCreateInstance(clsid, null, context, iid, out)) >= 0 && out[0] ? Number(out[0]) : null;
}

let factory: Promise<Pointer | null> | undefined;
const imagingFactory = () => (factory ??= create(CLSID_WICImagingFactory, IID_IWICImagingFactory, 1 /* CLSCTX_INPROC_SERVER */));

/** A CoTaskMem string out-parameter: read, then freed. */
function takeString(out: BigUint64Array): string {
  const address = out[0] ? Number(out[0]) : 0;
  out[0] = 0n;
  if (!address) return "";
  const codes: number[] = [];
  for (let code: number; codes.length < 1024 && (code = read.u16(address, codes.length * 2)) !== 0; ) codes.push(code);
  ole32.symbols.CoTaskMemFree(address);
  return String.fromCharCode(...codes);
}

/**
 * The current wallpaper file, the first monitor's when they differ (as readWallpaper in
 * actions-native.ts), asked of Explorer from the COM thread: on the JS thread the first ask (Explorer
 * making its object) held it ~10 ms, and longer while Explorer is busy. "" when there is none.
 */
export async function wallpaperFilePath(): Promise<string> {
  const w = await create(CLSID_DesktopWallpaper, IID_IDesktopWallpaper, 0x17 /* CLSCTX_ALL */);
  if (!w) return "";
  try {
    const out = new BigUint64Array(1);
    // GetWallpaper(NULL): S_FALSE and no path when the monitors differ; then GetMonitorDevicePathAt(0).
    if ((await call(w, 4, ["ptr", "buffer"], null, out)) < 0) return "";
    let path = takeString(out);
    if (!path && (await call(w, 5, ["u32", "buffer"], 0, out)) >= 0) {
      const monitor = takeString(out);
      if (monitor && (await call(w, 4, ["buffer", "buffer"], wide(monitor), out)) >= 0) path = takeString(out);
    }
    return path;
  } finally {
    void call(w, 2, []);
  }
}

/**
 * An image file decoded by Windows Imaging Component off the JS thread, scaled to cover `width` ×
 * `height` and cut to its middle, as a wallpaper set to "fill" shows: a wallpaper's decode alone held
 * the JS thread 70 ms and more. Null when the file does not decode.
 */
export async function imageFilePixels(path: string, width: number, height: number): Promise<Raster | null> {
  const wic = await imagingFactory();
  if (!wic) return null;
  const made: Pointer[] = [];
  const keep = (obj: Pointer | null) => (obj && made.push(obj), obj);
  try {
    // IWICImagingFactory::CreateDecoderFromFilename (GENERIC_READ, metadata on demand), IWICBitmapDecoder::GetFrame.
    const decoder = keep(await object(wic, 3, ["buffer", "ptr", "u32", "u32"], wide(path), null, 0x80000000, 0));
    const frame = decoder && keep(await object(decoder, 13, ["u32"], 0));
    if (!frame) return null;
    const [across, down] = [new Uint32Array(1), new Uint32Array(1)];
    if ((await call(frame, 3, ["buffer", "buffer"], across, down)) < 0 || !across[0] || !down[0]) return null;
    const size = [across[0], down[0]] as const;
    const scale = Math.max(width / size[0], height / size[1]);
    const [w, h] = [Math.max(width, Math.round(size[0] * scale)), Math.max(height, Math.round(size[1] * scale))];
    // Into the format WIC scales in, scaled (Fant: each pixel the average of those it covers), into RGBA.
    const premultiplied = keep(await object(wic, 10, []));
    if (!premultiplied || (await call(premultiplied, 8, ["ptr", "buffer", "u32", "ptr", "f64", "u32"], frame, PBGRA, 0, null, 0, 0)) < 0) return null;
    const scaler = keep(await object(wic, 11, []));
    if (!scaler || (await call(scaler, 8, ["ptr", "u32", "u32", "u32"], premultiplied, w, h, FANT)) < 0) return null;
    const rgba = keep(await object(wic, 10, []));
    if (!rgba || (await call(rgba, 8, ["ptr", "buffer", "u32", "ptr", "f64", "u32"], scaler, RGBA, 0, null, 0, 0)) < 0) return null;
    const rect = new Int32Array([Math.floor((w - width) / 2), Math.floor((h - height) / 2), width, height]);
    const data = new Uint8ClampedArray(width * height * 4);
    // IWICBitmapSource::CopyPixels: the decode and the scaling happen here, on the WIC thread.
    if ((await call(rgba, 7, ["buffer", "u32", "u32", "buffer"], rect, width * 4, data.byteLength, data)) < 0) return null;
    return { width, height, data };
  } finally {
    for (const obj of made.reverse()) void call(obj, 2, []);
  }
}
