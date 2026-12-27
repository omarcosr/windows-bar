import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

declare const self: Worker;

type Box = { left: number; top: number; right: number; bottom: number };
type Ask = { region: Box; core: Box; row: number; back: number[]; panel?: number[]; ms: number };

/**
 * Off the test's thread: what the screen shows in `region` (physical screen px), as DWM composes it
 * (BitBlt with CAPTUREBLT: layered windows at their opacity), over a backdrop of colour `back` (r, g, b).
 * Without `panel`: the median colour of `core` in one capture. With it: for `ms`, again and again, how
 * opaque what shows in `core` is (the median of its pixels, 1: `panel`'s colour, 0: the backdrop), and
 * along screen row `row` the first and last pixel at least half as opaque (-1: none); each capture
 * with its time (ms since the epoch).
 */
const user32 = dlopen("user32.dll", {
  GetDC: { args: [FFIType.u64], returns: FFIType.u64 },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: [FFIType.u64], returns: FFIType.u64 },
  CreateDIBSection: { args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SelectObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  DeleteObject: { args: [FFIType.u64], returns: FFIType.i32 },
  BitBlt: { args: [FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
}).symbols;

const now = () => performance.timeOrigin + performance.now();
const screen = user32.GetDC(0n);
const dc = gdi32.CreateCompatibleDC(screen);
let bitmap = 0n;

self.onmessage = (e: MessageEvent<Ask>) => {
  const { region, core, row, back, panel, ms } = e.data;
  const [w, h] = [region.right - region.left, region.bottom - region.top];
  const info = new Int32Array(10);
  info[0] = 40;
  info[1] = w;
  info[2] = -h;
  new Uint16Array(info.buffer).set([1, 32], 6);
  const at = new BigUint64Array(1);
  const made = gdi32.CreateDIBSection(dc, ptr(info), 0, ptr(at), 0n, 0);
  gdi32.SelectObject(dc, made);
  if (bitmap) gdi32.DeleteObject(bitmap);
  bitmap = made;
  const px = new Uint8Array(toArrayBuffer(Number(at[0]), 0, w * h * 4));
  const grab = () => gdi32.BitBlt(dc, 0, 0, w, h, screen, region.left, region.top, 0x00cc0020 /* SRCCOPY */ | 0x40000000 /* CAPTUREBLT */);
  const cx = [Math.max(0, core.left - region.left), Math.min(w, core.right - region.left)];
  const cy = [Math.max(0, core.top - region.top), Math.min(h, core.bottom - region.top)];
  if (!panel) {
    grab();
    // Pixels are b, g, r.
    const median = [2, 1, 0].map((c) => {
      const values: number[] = [];
      for (let y = cy[0]!; y < cy[1]!; y += 2) for (let x = cx[0]!; x < cx[1]!; x += 2) values.push(px[(y * w + x) * 4 + c]!);
      values.sort((a, b) => a - b);
      return values[values.length >> 1] ?? 0;
    });
    self.postMessage(median);
    return;
  }
  // The channel the panel and the backdrop differ most in.
  const ch = [0, 1, 2].reduce((best, c) => (Math.abs(back[c]! - panel[c]!) > Math.abs(back[best]! - panel[best]!) ? c : best), 0);
  const offset = 2 - ch;
  const alpha = (i: number) => Math.max(0, Math.min(1.5, (back[ch]! - px[i + offset]!) / (back[ch]! - panel[ch]!)));
  const out: { t: number; alpha: number; left: number; right: number }[] = [];
  const end = now() + ms;
  const bins = new Uint32Array(151);
  while (now() < end) {
    const t = now();
    grab();
    bins.fill(0);
    let n = 0;
    for (let y = cy[0]!; y < cy[1]!; y += 3) {
      for (let x = cx[0]!; x < cx[1]!; x += 3, n++) bins[Math.round(alpha((y * w + x) * 4) * 100)]!++;
    }
    let median = 0;
    for (let seen = 0; median < 150 && (seen += bins[median]!) < n / 2; median++);
    const a = median / 100;
    let [left, right] = [-1, -1];
    const y = row - region.top;
    if (a > 0.05 && y >= 0 && y < h) {
      for (let x = 0; x < w; x++) {
        if (alpha((y * w + x) * 4) < a / 2) continue;
        if (left < 0) left = region.left + x;
        right = region.left + x;
      }
    }
    out.push({ t, alpha: a, left, right });
  }
  self.postMessage(out);
};
