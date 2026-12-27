import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

declare const self: Worker;

/**
 * For panel-switch.test.tsx, off the test's thread, again and again for `ms`: what Windows has of
 * each of the given windows (shown, cloaked, the opacity of a layered one, whether a click activates
 * it), what each draws in its panel's box (`boxes`, window px; PrintWindow of its own content, at
 * whole opacity): the pixels unlike its fill (its content's ink) and the share of them changed since
 * the first capture of it on screen; and whose window the pointer goes to at each point (its index in
 * `hwnds`, -1 for another). Times are performance.timeOrigin + now, as the test's.
 */
const user32 = dlopen("user32.dll", {
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  GetWindowLongPtrW: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i64 },
  GetLayeredWindowAttributes: { args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
  GetAncestor: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  GetDC: { args: [FFIType.u64], returns: FFIType.u64 },
  PrintWindow: { args: [FFIType.u64, FFIType.u64, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: [FFIType.u64], returns: FFIType.u64 },
  CreateDIBSection: { args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SelectObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  DeleteObject: { args: [FFIType.u64], returns: FFIType.i32 },
}).symbols;
const dwm = dlopen("dwmapi.dll", {
  DwmGetWindowAttribute: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
}).symbols;

const now = () => performance.timeOrigin + performance.now();

export type Box = { left: number; top: number; right: number; bottom: number };
export type WindowState = { shown: boolean; cloaked: boolean; alpha: number; noActivate: boolean; ink: number; changed: number; ms?: number };
export type Sample = { t: number; w: WindowState[]; at: number[] };

const dc = gdi32.CreateCompatibleDC(user32.GetDC(0n));
/** A bitmap for each window, made again when its size changes: each pixel 0xAARRGGBB. */
const canvases = new Map<bigint, { w: number; h: number; bitmap: bigint; px: Uint32Array }>();
function capture(hwnd: bigint) {
  const r = new Int32Array(4);
  user32.GetWindowRect(hwnd, ptr(r));
  const [w, h] = [r[2]! - r[0]!, r[3]! - r[1]!];
  if (w <= 0 || h <= 0) return null;
  let c = canvases.get(hwnd);
  if (!c || c.w !== w || c.h !== h) {
    if (c) gdi32.DeleteObject(c.bitmap);
    const info = new Int32Array(10);
    info[0] = 40;
    info[1] = w;
    info[2] = -h;
    new Uint16Array(info.buffer).set([1, 32], 6);
    const at = new BigUint64Array(1);
    const bitmap = gdi32.CreateDIBSection(dc, ptr(info), 0, ptr(at), 0n, 0);
    c = { w, h, bitmap, px: new Uint32Array(toArrayBuffer(Number(at[0]), 0, w * h * 4)) };
    canvases.set(hwnd, c);
  }
  gdi32.SelectObject(dc, c.bitmap);
  c.px.fill(0);
  user32.PrintWindow(hwnd, dc, 2 /* PW_RENDERFULLCONTENT */);
  return c;
}

/** Every other pixel each way of `box` in the capture. */
function pixels(c: { w: number; h: number; px: Uint32Array }, box: Box) {
  const [x0, x1] = [Math.max(0, Math.round(box.left)), Math.min(c.w, Math.round(box.right))];
  const [y0, y1] = [Math.max(0, Math.round(box.top)), Math.min(c.h, Math.round(box.bottom))];
  const out = new Uint32Array(Math.max(0, Math.ceil((x1 - x0) / 2)) * Math.max(0, Math.ceil((y1 - y0) / 2)));
  let k = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) out[k++] = c.px[y * c.w + x]!;
  return out;
}
const far = (a: number, b: number) => Math.abs(((a >> 16) & 255) - ((b >> 16) & 255)) > 48 || Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) > 48 || Math.abs((a & 255) - (b & 255)) > 48;
const bins = new Uint32Array(4096);
/** The pixels unlike the most common colour (the fill), in `px`. */
function ink(px: Uint32Array) {
  bins.fill(0);
  for (const p of px) bins[((p >> 12) & 0xf00) | ((p >> 8) & 0xf0) | ((p >> 4) & 0xf)]!++;
  let q = 0;
  for (let i = 1; i < 4096; i++) if (bins[i]! > bins[q]!) q = i;
  const fill = (((q >> 8) & 15) << 20) | (((q >> 4) & 15) << 12) | ((q & 15) << 4) | 0x080808;
  let n = 0;
  for (const p of px) if (far(p, fill)) n++;
  return n;
}

self.onmessage = (e: MessageEvent<{ hwnds: number[]; boxes: (Box | null)[]; points: { x: number; y: number }[]; ms: number }>) => {
  const hwnds = e.data.hwnds.map(BigInt);
  const points = e.data.points.map((p) => BigInt(Math.round(p.x) >>> 0) | (BigInt(Math.round(p.y) >>> 0) << 32n));
  const cloak = new Int32Array(1);
  const key = new Uint32Array(1);
  const alpha = new Uint8Array(1);
  const flags = new Uint32Array(1);
  const first: (Uint32Array | null)[] = hwnds.map(() => null);
  const out: Sample[] = [];
  const end = now() + e.data.ms;
  const states = () =>
    hwnds.map((hwnd): WindowState => {
      cloak[0] = 0;
      dwm.DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, ptr(cloak), 4);
      const ex = BigInt(user32.GetWindowLongPtrW(hwnd, -20 /* GWL_EXSTYLE */));
      const layered = (ex & 0x80000n) !== 0n;
      const a = layered && user32.GetLayeredWindowAttributes(hwnd, ptr(key), ptr(alpha), ptr(flags)) && flags[0]! & 2 ? alpha[0]! / 255 : 1;
      return { shown: !!user32.IsWindowVisible(hwnd), cloaked: cloak[0] !== 0, alpha: a, noActivate: (ex & 0x8000000n) !== 0n, ink: 0, changed: 0 };
    });
  while (now() < end) {
    const t = now();
    // Read again after the points and after the pictures: each sample says what held all along it.
    const before = states();
    const at = points.map((p) => {
      const hit = user32.WindowFromPoint(p);
      return hwnds.indexOf(hit ? user32.GetAncestor(hit, 2 /* GA_ROOT */) : 0n);
    });
    const between = states();
    const inks = hwnds.map((hwnd, i) => {
      const box = e.data.boxes[i];
      if (!box || !between[i]!.shown || between[i]!.cloaked) return { ink: 0, changed: 0 };
      const c = capture(hwnd);
      if (!c) return { ink: 0, changed: 0 };
      const px = pixels(c, box);
      const ref = (first[i] ??= px);
      let changed = 0;
      for (let k = 0; k < px.length; k++) if (far(px[k]!, ref[k] ?? 0)) changed++;
      return { ink: ink(px), changed: px.length ? changed / px.length : 0 };
    });
    const after = states();
    const w = before.map((b, i): WindowState => {
      const all = [b, between[i]!, after[i]!];
      return {
        shown: all.every((s) => s.shown),
        cloaked: all.some((s) => s.cloaked),
        alpha: Math.min(...all.map((s) => s.alpha)),
        noActivate: all.every((s) => s.noActivate),
        ...inks[i]!,
        ms: Math.round((now() - t) * 10) / 10,
      };
    });
    out.push({ t, w, at });
    Bun.sleepSync(0.3);
  }
  self.postMessage(out);
};
