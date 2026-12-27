/**
 * The harnesses' side of frame-meter.ts: starts it over a screen rectangle and collects the times
 * of the frames the screen showed there, on the QueryPerformanceCounter clock `qpcNow` reads.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { join } from "node:path";

const kernel = dlopen("kernel32.dll", {
  QueryPerformanceCounter: { args: [FFIType.ptr], returns: FFIType.i32 },
  QueryPerformanceFrequency: { args: [FFIType.ptr], returns: FFIType.i32 },
});
const freq = new BigInt64Array(1);
kernel.symbols.QueryPerformanceFrequency(ptr(freq));
const now = new BigInt64Array(1);

/** Now on the meter's clock (QueryPerformanceCounter, ms). */
export function qpcNow() {
  kernel.symbols.QueryPerformanceCounter(ptr(now));
  return Number((now[0]! * 1_000_000n) / freq[0]!) / 1000;
}

export type ScreenRect = { left: number; top: number; right: number; bottom: number };

/**
 * frame-meter.ts over `rect` (physical px): `times` fills with the frames shown there (`pixels`:
 * those whose pixels there changed); ready once it duplicates (or after 5 s).
 */
export async function startMeter(rect: ScreenRect, options: { pixels?: boolean } = {}) {
  const args = [`${rect.left}`, `${rect.top}`, `${rect.right}`, `${rect.bottom}`, ...(options.pixels ? ["pixels"] : [])];
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "frame-meter.ts"), ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const times: number[] = [];
  let ready = () => {};
  const started = new Promise<void>((resolve) => (ready = resolve));
  void (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      rest += decoder.decode(chunk);
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith("ready")) ready();
        else if (line.startsWith("f ")) times.push(Number(line.slice(2)));
      }
    }
  })();
  await Promise.race([started, new Promise((r) => setTimeout(r, 5000))]);
  return { times, stop: () => proc.kill() };
}
export type Meter = Awaited<ReturnType<typeof startMeter>>;
