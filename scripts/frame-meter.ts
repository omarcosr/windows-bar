/**
 * A frame meter outside the app being measured (docs/performance.md, "Fluidez"): DXGI Desktop
 * Duplication on the monitor holding a rectangle, printing the time (QueryPerformanceCounter, ms) of
 * each desktop frame whose dirty rectangles touch it: the frames the screen actually showed there,
 * whatever the app's own threads did. With `pixels`, only the frames whose pixels in the rectangle
 * changed: a window still fully transparent, or redrawn the same, makes dirty rectangles too.
 *
 *   bun scripts/frame-meter.ts <left> <top> <right> <bottom> [pixels]     physical screen px
 *
 * Prints "ready" once duplicating, then "f <ms>" per frame; ends when stdin closes.
 */
import { CFunction, dlopen, FFIType, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";

const [left, top, right, bottom] = process.argv.slice(2, 6).map(Number) as [number, number, number, number];
const pixels = process.argv[6] === "pixels";

const dxgi = dlopen("dxgi.dll", { CreateDXGIFactory1: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } });
const d3d = dlopen("d3d11.dll", {
  D3D11CreateDevice: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
});
const kernel = dlopen("kernel32.dll", {
  QueryPerformanceFrequency: { args: [FFIType.ptr], returns: FFIType.i32 },
});

const guid = (s: string) => {
  const h = s.replace(/-/g, "");
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setUint32(0, parseInt(h.slice(0, 8), 16), true);
  v.setUint16(4, parseInt(h.slice(8, 12), 16), true);
  v.setUint16(6, parseInt(h.slice(12, 16), 16), true);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
};
const IID_FACTORY1 = guid("770aae78-f26f-4dba-a829-253c83d1b387");
const IID_OUTPUT1 = guid("00cddea8-939b-4b83-a340-a685226666cc");

const fns = new Map<string, ReturnType<typeof CFunction>>();
/** Calls method `index` of COM object `self`. */
function call(self: number, index: number, args: FFIType[], ...values: unknown[]): number {
  const table = read.ptr(self as unknown as Pointer, 0);
  const at = read.ptr(table as unknown as Pointer, index * 8);
  const key = `${at}:${args.join(",")}`;
  let fn = fns.get(key);
  if (!fn) fns.set(key, (fn = CFunction({ ptr: at as unknown as Pointer, args: [FFIType.ptr, ...args], returns: FFIType.i32 })));
  return fn(self, ...values) as number;
}
const out = () => new BigUint64Array(1);
const P = FFIType.ptr;

const freq = new BigInt64Array(1);
kernel.symbols.QueryPerformanceFrequency(ptr(freq));
const toMs = (qpc: bigint) => Number((qpc * 1_000_000n) / freq[0]!) / 1000;

const factoryOut = out();
if (dxgi.symbols.CreateDXGIFactory1(ptr(IID_FACTORY1), ptr(factoryOut)) < 0) throw new Error("CreateDXGIFactory1");
const factory = Number(factoryOut[0]);

/** The adapter and output whose desktop holds the rectangle's top left. */
function findOutput() {
  for (let a = 0; ; a++) {
    const adapterOut = out();
    if (call(factory, 12, [FFIType.u32, P], a, ptr(adapterOut)) < 0) return null;
    const adapter = Number(adapterOut[0]);
    for (let o = 0; ; o++) {
      const outputOut = out();
      if (call(adapter, 7, [FFIType.u32, P], o, ptr(outputOut)) < 0) break;
      const output = Number(outputOut[0]);
      const desc = new Uint8Array(96);
      call(output, 7, [P], ptr(desc));
      const v = new DataView(desc.buffer);
      const [l, t, r, b] = [v.getInt32(64, true), v.getInt32(68, true), v.getInt32(72, true), v.getInt32(76, true)];
      if (left >= l && left < r && top >= t && top < b) return { adapter, output, origin: { x: l, y: t } };
    }
  }
}

const found = findOutput();
if (!found) throw new Error("no output holds the rectangle");
const deviceOut = out();
const contextOut = out();
if (d3d.symbols.D3D11CreateDevice(found.adapter, 0, null, 0, null, 0, 7, ptr(deviceOut), null, ptr(contextOut)) < 0) throw new Error("D3D11CreateDevice");
const device = Number(deviceOut[0]);
const context = Number(contextOut[0]);
const IID_TEXTURE2D = guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
const output1Out = out();
if (call(found.output, 0, [P, P], ptr(IID_OUTPUT1), ptr(output1Out)) < 0) throw new Error("IDXGIOutput1");
const output1 = Number(output1Out[0]);

function duplicate() {
  const dupOut = out();
  const hr = call(output1, 22, [P, P], device, ptr(dupOut));
  if (hr < 0) throw new Error(`DuplicateOutput 0x${(hr >>> 0).toString(16)}`);
  return Number(dupOut[0]);
}

let dup = duplicate();
const info = new Uint8Array(48);
const infoView = new DataView(info.buffer);
const resourceOut = out();
const rects = new Int32Array(4 * 512);
const needed = new Uint32Array(1);
const WAIT_TIMEOUT = 0x887a0027 | 0;
const ACCESS_LOST = 0x887a0026 | 0;
// The rectangle in the output's own coordinates, as dirty rectangles come.
const box = { l: left - found.origin.x, t: top - found.origin.y, r: right - found.origin.x, b: bottom - found.origin.y };

/** `pixels`: a CPU-readable copy of the rectangle, made on the first frame in the desktop's own format. */
let staging = 0;
const srcBox = new Uint32Array([Math.max(0, box.l), Math.max(0, box.t), 0, box.r, box.b, 1]);
const mapped = new BigUint64Array(2);
const mappedView = new DataView(mapped.buffer);
let lastHash = -1n;

/** Whether the rectangle's pixels in desktop frame `resource` differ from the last ones read. */
function changed(resource: number): boolean {
  const textureOut = out();
  if (call(resource, 0, [P, P], ptr(IID_TEXTURE2D), ptr(textureOut)) < 0) return true;
  const texture = Number(textureOut[0]);
  try {
    if (!staging) {
      // D3D11_TEXTURE2D_DESC: the desktop's, cut to the rectangle, for the CPU to read.
      const desc = new Uint32Array(11);
      call(texture, 10, [P], ptr(desc));
      srcBox[3] = Math.min(srcBox[3]!, desc[0]!);
      srcBox[4] = Math.min(srcBox[4]!, desc[1]!);
      desc.set([srcBox[3]! - srcBox[0]!, srcBox[4]! - srcBox[1]!, 1, 1], 0);
      desc.set([1, 0, 3, 0, 0x20000, 0], 5);
      const stagingOut = out();
      if (call(device, 5, [P, P, P], ptr(desc), null, ptr(stagingOut)) < 0) throw new Error("CreateTexture2D");
      staging = Number(stagingOut[0]);
    }
    call(context, 46, [P, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, P, FFIType.u32, P], staging, 0, 0, 0, 0, texture, 0, ptr(srcBox));
    if (call(context, 14, [P, FFIType.u32, FFIType.u32, FFIType.u32, P], staging, 0, 1, 0, ptr(mapped)) < 0) return true;
    const pitch = mappedView.getUint32(8, true);
    const bytes = toArrayBuffer(Number(mapped[0]) as unknown as Pointer, 0, pitch * (srcBox[4]! - srcBox[1]!));
    const hash = BigInt(Bun.hash(bytes));
    call(context, 15, [P, FFIType.u32], staging, 0);
    const differs = hash !== lastHash;
    lastHash = hash;
    return differs;
  } finally {
    call(texture, 2, []);
  }
}

let open = true;
process.stdin.on("end", () => (open = false));
process.stdin.on("close", () => (open = false));
process.stdin.resume();
console.log("ready");

const loop = () => {
  for (let i = 0; i < 64 && open; i++) {
    const hr = call(dup, 8, [FFIType.u32, P, P], 2, ptr(info), ptr(resourceOut));
    if (hr === WAIT_TIMEOUT) continue;
    if (hr === ACCESS_LOST) {
      dup = duplicate();
      continue;
    }
    if (hr < 0) throw new Error(`AcquireNextFrame 0x${(hr >>> 0).toString(16)}`);
    const presented = infoView.getBigInt64(0, true);
    const frames = infoView.getUint32(16, true);
    const resource = Number(resourceOut[0]);
    let touches = false;
    if (frames > 0 && presented !== 0n) {
      if (call(dup, 9, [FFIType.u32, P, P], rects.byteLength, ptr(rects), ptr(needed)) >= 0) {
        for (let k = 0; k < needed[0]! / 16; k++) {
          const [l, t, r, b] = [rects[k * 4]!, rects[k * 4 + 1]!, rects[k * 4 + 2]!, rects[k * 4 + 3]!];
          if (l < box.r && r > box.l && t < box.b && b > box.t) {
            touches = true;
            break;
          }
        }
      }
      if (touches && pixels) touches = changed(resource);
    }
    call(resource, 2, []);
    call(dup, 14, []);
    if (touches) console.log(`f ${toMs(presented).toFixed(3)}`);
  }
  if (open) setImmediate(loop);
  else process.exit(0);
};
loop();
