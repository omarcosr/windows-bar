/**
 * Real input for the live harnesses: the pointer, clicks, the wheel and keys through SendInput, as a
 * hand gives them, and whether the user has left the mouse and keyboard alone (GetLastInputInfo).
 */
import { dlopen, FFIType, ptr } from "bun:ffi";

const user32 = dlopen("user32.dll", {
  SetCursorPos: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
  SendInput: { args: [FFIType.u32, FFIType.ptr, FFIType.i32], returns: FFIType.u32 },
  GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 },
}).symbols;
const kernel32 = dlopen("kernel32.dll", { GetTickCount: { args: [], returns: FFIType.u32 } }).symbols;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => kernel32.GetTickCount() as number;

/** GetTickCount at this process's last injected input. */
let injectedAt = 0;
/** GetTickCount of the user's last input seen. */
let userAt = 0;

/** When the session's last input came (GetLastInputInfo): the user's, or what this process injected. */
function lastInput() {
  const info = new Uint32Array([8, 0]);
  user32.GetLastInputInfo(ptr(info));
  return info[1]!;
}

/** Resolves once nobody but this process has touched the mouse or keyboard for `ms` (60 s by default). */
export async function userIdle(ms = 60_000) {
  let told = false;
  for (;;) {
    const last = lastInput();
    // Input more than 50 ms after this process's own last one is the user's.
    if (last - injectedAt > 50 && last !== userAt) userAt = last;
    const quiet = tick() - userAt;
    if (quiet >= ms) return;
    if (!told) console.log(`waiting for the user to leave the mouse and keyboard alone (${Math.round(quiet / 1000)} s so far)`);
    told = true;
    await sleep(1000);
  }
}

export function cursor() {
  const p = new Int32Array(2);
  user32.GetCursorPos(ptr(p));
  return { x: p[0]!, y: p[1]! };
}

export function moveTo(x: number, y: number) {
  user32.SetCursorPos(Math.round(x), Math.round(y));
  injectedAt = tick();
}

/** One INPUT record (x64: 40 bytes): a mouse event (`data`: the wheel's delta) or a key. */
function send(kind: "mouse" | "key", flags: number, data = 0) {
  const buf = new Uint8Array(40);
  const v = new DataView(buf.buffer);
  if (kind === "mouse") {
    v.setInt32(8 + 8, data, true);
    v.setUint32(8 + 12, flags, true);
  } else {
    v.setUint32(0, 1, true);
    v.setUint16(8, data, true);
    v.setUint32(8 + 4, flags, true);
  }
  if (user32.SendInput(1, ptr(buf), 40) !== 1) throw new Error("SendInput refused the input");
  injectedAt = tick();
}

/** The pointer comes over (x, y), rests, and the button goes down and, `hold` ms later, up. */
export async function click(x: number, y: number, how: { right?: boolean; hold?: number } = {}) {
  moveTo(x - 6, y - 4);
  await sleep(40);
  moveTo(x, y);
  await sleep(80);
  send("mouse", how.right ? 0x0008 : 0x0002);
  await sleep(how.hold ?? 60);
  send("mouse", how.right ? 0x0010 : 0x0004);
}

/** The wheel turned by `delta` (120 a notch, positive away from the user) where the pointer is. */
export function wheel(delta: number) {
  send("mouse", 0x0800, delta);
}

/** Key `vk` pressed and released, to the foreground window. */
export async function tap(vk: number) {
  send("key", 0, vk);
  await sleep(40);
  send("key", 0x0002 /* KEYEVENTF_KEYUP */, vk);
}
