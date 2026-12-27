import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

const k32 = dlopen("kernel32.dll", {
  CreateToolhelp32Snapshot: { args: [FFIType.u32, FFIType.u32], returns: FFIType.ptr },
  Thread32First: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  Thread32Next: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  OpenThread: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
  GetThreadTimes: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  GetThreadDescription: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  LocalFree: { args: [FFIType.ptr], returns: FFIType.ptr },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
}).symbols;
const TH32CS_SNAPTHREAD = 4;
const THREAD_QUERY_LIMITED_INFORMATION = 0x800;

/** Calls `visit` with each of this process's threads Tarve names `tarve-window` (a handle that may query) and its id. */
function eachWindowThread(visit: (thread: NonNullable<ReturnType<typeof k32.OpenThread>>, id: number) => void) {
  const snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)!;
  // THREADENTRY32: dwSize, cntUsage, th32ThreadID, th32OwnerProcessID, tpBasePri, tpDeltaPri, dwFlags.
  const entry = new Uint32Array(7);
  entry[0] = entry.byteLength;
  for (let ok = k32.Thread32First(snap, ptr(entry)); ok; ok = k32.Thread32Next(snap, ptr(entry))) {
    if (entry[3] !== process.pid) continue;
    const thread = k32.OpenThread(THREAD_QUERY_LIMITED_INFORMATION, 0, entry[2]!);
    if (!thread) continue;
    const name = new BigUint64Array(1);
    if (k32.GetThreadDescription(thread, ptr(name)) >= 0 && name[0]) {
      const text = new Uint16Array(toArrayBuffer(Number(name[0]) as never, 0, 64));
      if (String.fromCharCode(...text.subarray(0, text.indexOf(0))) === "tarve-window") visit(thread, entry[2]!);
      k32.LocalFree(Number(name[0]) as never);
    }
    k32.CloseHandle(thread);
  }
  k32.CloseHandle(snap);
}

/** CPU ms so far of this process's threads Tarve names `tarve-window`: its native UI thread, which draws every window of the process. */
export function windowThreadMs() {
  let ms = 0;
  eachWindowThread((thread) => {
    // creation, exit, kernel, user: 100 ns units.
    const times = new BigUint64Array(4);
    k32.GetThreadTimes(thread, ptr(times, 0), ptr(times, 8), ptr(times, 16), ptr(times, 24));
    ms += Number(times[2]! + times[3]!) / 10_000;
  });
  return ms;
}

/** The id of this process's `tarve-window` thread (0 before the app starts). */
export function windowThreadId() {
  let id = 0;
  eachWindowThread((_, thread) => (id = thread));
  return id;
}
