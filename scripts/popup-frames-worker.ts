import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

declare const self: Worker;

/**
 * Off the test's thread: for `ms`, again and again, window `hwnd`'s rectangle, whether it is shown
 * and cloaked (DWM keeps it off screen), its opacity (a layered window's alpha, else 1), the box of
 * the part its shape keeps (`shape`, window px; null: all of it) and what Windows has of its content
 * (PrintWindow, PW_RENDERFULLCONTENT: what DWM composes, also a frame drawn before the window took
 * its size, also while cloaked, and also outside its shape): the box of what it shows, window px (top
 * -1: nothing). Answers the list, with each capture's time (ms since the epoch).
 */
const user32 = dlopen("user32.dll", {
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  GetWindowRgnBox: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  PrintWindow: { args: [FFIType.u64, FFIType.u64, FFIType.u32], returns: FFIType.i32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  GetWindowLongPtrW: { args: [FFIType.u64, FFIType.i32], returns: FFIType.i64 },
  GetLayeredWindowAttributes: { args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: [FFIType.u64], returns: FFIType.u64 },
  CreateDIBSection: { args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SelectObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  DeleteObject: { args: [FFIType.u64], returns: FFIType.i32 },
}).symbols;
const dwmapi = dlopen("dwmapi.dll", {
  DwmGetWindowAttribute: { args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const cloak = new Uint32Array(1);

const now = () => performance.timeOrigin + performance.now();
const dc = gdi32.CreateCompatibleDC(0n);
let bitmap = 0n;
let bits = 0;
let size = "";

self.onmessage = (e: MessageEvent<{ hwnd: number; ms: number }>) => {
  const hwnd = BigInt(e.data.hwnd);
  const r = new Int32Array(4);
  const out: { t: number; end: number; rect: number[]; shown: boolean; alpha: number; cloaked: boolean | null; shape: number[] | null; kind: number | null; top: number; bottom: number; left: number; right: number }[] = [];
  const kept = new Int32Array(4);
  const [key, alpha, flags] = [new Uint32Array(1), new Uint8Array(1), new Uint32Array(1)];
  const opacity = () => ((BigInt(user32.GetWindowLongPtrW(hwnd, -20 /* GWL_EXSTYLE */)) & 0x80000n) !== 0n && user32.GetLayeredWindowAttributes(hwnd, ptr(key), ptr(alpha), ptr(flags)) && flags[0]! & 2 ? alpha[0]! / 255 : 1);
  const end = now() + e.data.ms;
  while (now() < end) {
    const t = now();
    user32.GetWindowRect(hwnd, ptr(r));
    const [w, h] = [r[2]! - r[0]!, r[3]! - r[1]!];
    if (`${w}x${h}` !== size) {
      if (bitmap) gdi32.DeleteObject(bitmap);
      const info = new Int32Array(10);
      info[0] = 40;
      info[1] = w;
      info[2] = -h;
      new Uint16Array(info.buffer).set([1, 32], 6);
      const at = new BigUint64Array(1);
      bitmap = gdi32.CreateDIBSection(dc, ptr(info), 0, ptr(at), 0n, 0);
      bits = Number(at[0]);
      gdi32.SelectObject(dc, bitmap);
      size = `${w}x${h}`;
    }
    const px = new Uint8Array(toArrayBuffer(bits, 0, w * h * 4));
    px.fill(0);
    const cloaked = () => (cloak[0] = 0, dwmapi.DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, ptr(cloak), 4), cloak[0] !== 0);
    const region = () => `${user32.GetWindowRgnBox(hwnd, ptr(kept))}:${kept.join()}`;
    // Whether it was on screen as the picture was taken, and its shape then: unknown (null) when that changed meanwhile.
    const was = cloaked();
    const shaped = region();
    user32.PrintWindow(hwnd, dc, 2 /* PW_RENDERFULLCONTENT */);
    const end = now();
    const off = was === cloaked() ? was : null;
    const kind = shaped === region() ? Number(shaped.split(":")[0]) : null;
    const shape = kind !== null && kind > 1 /* SIMPLEREGION, COMPLEXREGION */ ? [...kept] : null;
    let [top, bottom, left, right] = [-1, -1, w, -1];
    for (let y = 0; y < h; y++) {
      for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
        if (Math.max(px[i]!, px[i + 1]!, px[i + 2]!) <= 18) continue;
        if (top < 0) top = y;
        bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
    out.push({ t, end, rect: [...r], shown: !!user32.IsWindowVisible(hwnd), alpha: opacity(), cloaked: off, shape, kind, top, bottom, left, right });
  }
  self.postMessage(out);
};
