import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

declare const self: Worker;

/**
 * For panel-twin.test.tsx, off the test's thread: what Windows has of each of the given windows
 * again and again for `ms` (shown, cloaked, the opacity of a layered one) and whose window the
 * pointer would go to at each point (its index in `hwnds`, -1 for another); each time any of it
 * changed, with the time (performance.timeOrigin + now, as the test's). Or (`region`) what the screen
 * shows there again and again, as DWM composes it (BitBlt with CAPTUREBLT: layered windows at their
 * opacity), over a magenta backdrop: in each capture the pixels outside every box of `keep` that are
 * not the backdrop, and the first of them.
 */
const user32 = dlopen("user32.dll", {
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  GetWindowLongPtrW: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i64 },
  GetLayeredWindowAttributes: { args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
  GetAncestor: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  GetDC: { args: [FFIType.u64], returns: FFIType.u64 },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: [FFIType.u64], returns: FFIType.u64 },
  CreateDIBSection: { args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SelectObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  BitBlt: { args: [FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const dwm = dlopen("dwmapi.dll", {
  DwmGetWindowAttribute: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
}).symbols;

const now = () => performance.timeOrigin + performance.now();

export type WindowState = { shown: boolean; cloaked: boolean; alpha: number };
export type Sample = { t: number; w: WindowState[]; at: number[] };
export type Box = { left: number; top: number; right: number; bottom: number };
export type Shot = { t: number; stray: number; first?: { x: number; y: number; rgb: number[] }; box?: Box };

function screen(region: Box, keep: Box[], ms: number): Shot[] {
  const [w, h] = [region.right - region.left, region.bottom - region.top];
  const desktop = user32.GetDC(0n);
  const dc = gdi32.CreateCompatibleDC(desktop);
  const info = new Int32Array(10);
  info[0] = 40;
  info[1] = w;
  info[2] = -h;
  new Uint16Array(info.buffer).set([1, 32], 6);
  const at = new BigUint64Array(1);
  gdi32.SelectObject(dc, gdi32.CreateDIBSection(dc, ptr(info), 0, ptr(at), 0n, 0));
  const px = new Uint8Array(toArrayBuffer(Number(at[0]), 0, w * h * 4));
  const kept = new Uint8Array(w * h);
  for (const k of keep)
    for (let y = Math.max(0, Math.floor(k.top - region.top)); y < Math.min(h, Math.ceil(k.bottom - region.top)); y++)
      kept.fill(1, y * w + Math.max(0, Math.floor(k.left - region.left)), y * w + Math.max(0, Math.min(w, Math.ceil(k.right - region.left))));
  const free = Int32Array.from({ length: w * h }, (_, i) => i).filter((i) => !kept[i]);
  const out: Shot[] = [];
  const end = now() + ms;
  while (now() < end) {
    const t = now();
    gdi32.BitBlt(dc, 0, 0, w, h, desktop, region.left, region.top, 0x00cc0020 /* SRCCOPY */ | 0x40000000 /* CAPTUREBLT */);
    const shot: Shot = { t, stray: 0 };
    for (const i of free) {
      // Pixels are b, g, r.
      const [b, g, r] = [px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!];
      if (r > 235 && g < 20 && b > 235) continue;
      shot.stray++;
      const [x, y] = [region.left + (i % w), region.top + Math.floor(i / w)];
      shot.first ??= { x, y, rgb: [r, g, b] };
      shot.box = shot.box ? { left: Math.min(shot.box.left, x), top: Math.min(shot.box.top, y), right: Math.max(shot.box.right, x + 1), bottom: Math.max(shot.box.bottom, y + 1) } : { left: x, top: y, right: x + 1, bottom: y + 1 };
    }
    out.push(shot);
  }
  return out;
}

self.onmessage = (e: MessageEvent<{ hwnds: number[]; points: { x: number; y: number }[]; ms: number; region?: Box; keep?: Box[] }>) => {
  if (e.data.region) return self.postMessage(screen(e.data.region, e.data.keep ?? [], e.data.ms));
  const hwnds = e.data.hwnds.map(BigInt);
  const points = e.data.points.map((p) => BigInt(Math.round(p.x) >>> 0) | (BigInt(Math.round(p.y) >>> 0) << 32n));
  const cloak = new Int32Array(1);
  const key = new Uint32Array(1);
  const alpha = new Uint8Array(1);
  const flags = new Uint32Array(1);
  const out: Sample[] = [];
  let last = "";
  const end = now() + e.data.ms;
  while (now() < end) {
    const t = now();
    const w = hwnds.map((hwnd) => {
      cloak[0] = 0;
      dwm.DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, ptr(cloak), 4);
      const layered = (BigInt(user32.GetWindowLongPtrW(hwnd, -20 /* GWL_EXSTYLE */)) & 0x80000n) !== 0n;
      // A window that is not layered shows whole; a layered one at its LWA_ALPHA.
      const a = layered && user32.GetLayeredWindowAttributes(hwnd, ptr(key), ptr(alpha), ptr(flags)) && flags[0]! & 2 ? alpha[0]! / 255 : 1;
      return { shown: !!user32.IsWindowVisible(hwnd), cloaked: cloak[0] !== 0, alpha: a };
    });
    const at = points.map((p) => {
      const hit = user32.WindowFromPoint(p);
      return hwnds.indexOf(hit ? user32.GetAncestor(hit, 2 /* GA_ROOT */) : 0n);
    });
    const seen = JSON.stringify([w, at]);
    if (seen !== last) {
      out.push({ t, w, at });
      last = seen;
    }
    Bun.sleepSync(0.3);
  }
  self.postMessage(out);
};
