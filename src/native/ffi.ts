import { createRequire } from "node:module";
import { bunBackend } from "./ffi-bun.ts";
import { pointerFunction, PluginFfiUnsupportedError } from "@tarve/core";
import { normalizePointer, pointerNumber, type Backend, type FfiType, type NativeFunction, type Pointer, type Signature } from "./ffi-common.ts";
export { normalizePointer, pointerNumber, type Backend, type FfiType, type NativeFunction, type Pointer, type PointerArgument, type Signature } from "./ffi-common.ts";

export class FfiUnsupported extends Error {
  constructor(message = "Raw function pointers are not supported by this FFI backend") { super(message); this.name = "FfiUnsupported"; }
}
const require = createRequire(import.meta.url);
// No top-level await here: in an app-pack host build every module is a lazy initializer, and an
// awaiting ffi.ts inside an import cycle never settled, so the executable ended at start-up.
const backend: Backend = bunBackend(require("bun:ffi"));

/**
 * What held the JS thread, for the stall log (services/stall-log.ts): the time each native function
 * and labelled task took, gathered between two takeHeld() calls. Timed on the interrupt time
 * QueryInterruptTime reads (100 ns units), off the page Windows maps read-only into every process
 * (KUSER_SHARED_DATA): a memory load, where a clock call costs as much as the FFI call it times.
 * It moves in steps of the system timer (0.5–15.6 ms): a short call reads 0 or one step, which
 * over many calls averages out to the time they took.
 */
const interruptTime = new Uint32Array(backend.buffer(backend.pointer(0x7ffe0000), 0, 0x10));
const NOW = 2;
// One call this long, past the longest timer step, keeps its JS caller.
const LOCATE_MS = 20;
export interface HeldTime {
  kind: "native" | "task";
  name: string;
  /** The time it held the thread in all. */
  ms: number;
  /** Its longest single call. */
  longest: number;
  /** The JS caller of that call, when it took LOCATE_MS or more. */
  site: string;
}
class Holder implements HeldTime {
  epoch = -1;
  ms = 0;
  longest = 0;
  site = "";
  constructor(readonly kind: HeldTime["kind"], readonly name: string) {}
}
let epoch = 0;
let touched: Holder[] = [];
const callerOf = () =>
  (new Error().stack ?? "")
    .split("\n")
    // The Error line, callerOf, held and the wrapper that timed the call.
    .slice(4, 7)
    .map((frame) => frame.trim().replace(/^at /, "").replace(/[^\s()]*[\\/]/g, ""))
    .join(" < ");
function held(holder: Holder, start: number) {
  const ms = ((interruptTime[NOW]! - start) >>> 0) / 10_000;
  if (holder.epoch !== epoch) {
    holder.epoch = epoch;
    holder.ms = holder.longest = 0;
    holder.site = "";
    touched.push(holder);
  }
  holder.ms += ms;
  if (ms <= holder.longest) return;
  holder.longest = ms;
  if (ms >= LOCATE_MS) holder.site = callerOf();
}
/** What held the JS thread since the last call: each native function or labelled task that took a measurable time. */
export function takeHeld(): HeldTime[] {
  epoch++;
  if (!touched.length) return [];
  const taken = touched.map(({ kind, name, ms, longest, site }) => ({ kind, name, ms, longest, site }));
  touched = [];
  return taken;
}
const tasks = new Map<string, Holder>();
/** Runs fn, and the time it holds the JS thread shows in the stall log under `label`: a fixed name, never per-call data. */
export function labelTask<T>(label: string, fn: () => T): T {
  let holder = tasks.get(label);
  if (!holder) tasks.set(label, (holder = new Holder("task", label)));
  const start = interruptTime[NOW]!;
  try {
    return fn();
  } finally {
    if (interruptTime[NOW] !== start) held(holder, start);
  }
}

const signatureOf = (signature: Signature): Signature => ({ args: (signature.args ?? []).map(type => type === "bool" ? "i32" : type), returns: signature.returns === "bool" ? "i32" : signature.returns ?? "void" });
function input(type: FfiType, value: any): any {
  if (type === "function") {
    const address = value instanceof JSCallback ? value.ptr : value;
    if (address !== null && typeof address !== "number" && typeof address !== "bigint") throw new TypeError("FFI function pointer expects a number, bigint, null or JSCallback");
    return backend.pointer(address);
  }
  if (type === "ptr") return backend.pointer(value);
  if (type === "i64" || type === "u64") return BigInt(value);
  return type === "bool" ? Number(value) : value;
}
function output(type: FfiType, value: any): any {
  if (type === "ptr" || type === "function") return backend.address(value);
  if (type === "i64" || type === "u64") return BigInt(value);
  return value;
}
function wrap(fn: (...args: any[]) => any, signature: Signature, holder: Holder) {
  return (...values: any[]) => {
    const converted = (signature.args ?? []).map((type, index) => input(type, values[index]));
    const start = interruptTime[NOW]!;
    const result = fn(...converted);
    if (interruptTime[NOW] !== start) held(holder, start);
    return output(signature.returns ?? "void", result);
  };
}
export function dlopen<const S extends Record<string, Signature>>(path: string, symbols: S) {
  const lib = backend.open(path, Object.fromEntries(Object.entries(symbols).map(([name, signature]) => [name, signatureOf(signature)])));
  const library = path.replace(/^.*[\\/]/, "").replace(/\.dll$/i, "");
  return { symbols: Object.fromEntries(Object.entries(symbols).map(([name, signature]) => [name, wrap(lib.symbols[name]!, signature, new Holder("native", `${library}!${name}`))])) as { [K in keyof S]: (...args: any[]) => any }, close: () => lib.close() };
}
export class JSCallback {
  readonly ptr: Pointer | null;
  private readonly handle: ReturnType<Backend["callback"]>;
  private closed = false;
  constructor(fn: (...args: any[]) => any, signature: Signature) {
    this.handle = backend.callback((...values: any[]) => input(signature.returns ?? "void", fn(...(signature.args ?? []).map((type, index) => output(type, values[index])))), signatureOf(signature));
    this.ptr = backend.address(this.handle.ptr);
  }
  close() { if (!this.closed) { this.handle.close(); this.closed = true; } }
}
export interface CFunction extends NativeFunction {}
export const CFunction = class {
  constructor(options: Signature & { ptr: Pointer | bigint }) {
    const typeOf = (type: FfiType) => type === "function" ? "ptr" : type === "bool" ? "i32" : type;
    const args = options.args ?? [];
    const returns = options.returns ?? "void";
    let fn: (...values: any[]) => any;
    try {
      fn = pointerFunction(options.ptr, { args: args.map(typeOf), returns: typeOf(returns) });
    } catch (error) {
      if (error instanceof PluginFfiUnsupportedError) throw new FfiUnsupported(error.message);
      throw error;
    }
    const holder = new Holder("native", `function pointer 0x${BigInt(options.ptr).toString(16)}`);
    const call = (...values: any[]) => {
      const converted = args.map((type, index) => {
        let value = values[index];
        if (type === "function" && value instanceof JSCallback) value = value.ptr;
        if (type === "ptr") {
          const normalized = normalizePointer(value);
          return normalized instanceof Uint8Array ? ptr(normalized) : normalized;
        }
        if (type === "function") {
          if (value !== null && typeof value !== "number" && typeof value !== "bigint") throw new TypeError("FFI function pointer expects a number, bigint, null or JSCallback");
          return value;
          }
        if (type === "i64" || type === "u64") return BigInt(value);
        return type === "bool" ? Number(value) : value;
      });
      const start = interruptTime[NOW]!;
      const result = fn(...converted);
      if (interruptTime[NOW] !== start) held(holder, start);
      return returns === "ptr" || returns === "function" ? pointerNumber(result as bigint) : output(returns, result);
    };
    // Tarve owns the call bridge; binding an address allocates no closeable native handle.
    return Object.assign(call, { close() {} });
  }
} as unknown as { new(options: Signature & { ptr: Pointer | bigint }): CFunction };
export function ptr(buffer: ArrayBufferView | ArrayBuffer): Pointer { return backend.address(backend.pointer(buffer))!; }
export function toArrayBuffer(pointer: Pointer | bigint, offset: number, length: number): ArrayBuffer { return backend.buffer(backend.pointer(pointer), offset, length); }
const reader = <T>(type: string) => (pointer: Pointer | bigint, offset = 0): T => output(type as FfiType, backend.read(type, backend.pointer(pointer), offset));
export const read = { i8: reader<number>("i8"), u8: reader<number>("u8"), i16: reader<number>("i16"), u16: reader<number>("u16"), i32: reader<number>("i32"), u32: reader<number>("u32"), i64: reader<bigint>("i64"), u64: reader<bigint>("u64"), f32: reader<number>("f32"), f64: reader<number>("f64"), ptr: reader<Pointer | null>("ptr") };

