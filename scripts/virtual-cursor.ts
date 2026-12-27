import { CString, dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";

const kernel32 = dlopen("kernel32.dll", {
  GetModuleHandleW: { args: [FFIType.ptr], returns: FFIType.ptr },
  VirtualProtect: { args: [FFIType.ptr, FFIType.u64, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  VirtualAlloc: { args: [FFIType.u64, FFIType.u64, FFIType.u32, FFIType.u32], returns: FFIType.ptr },
}).symbols;

/**
 * For a test that drives a real window with posted input: Tarve hit-tests a press where the system's
 * cursor is (GetCursorPos), not where the message says, so posted input would land wherever the
 * real mouse is. This points GetCursorPos, as Tarve's native library imports it, at a cursor of the
 * test's own (physical screen px): posted input and the window agree, the real mouse untouched.
 * Call it once that library is loaded (after createApp); the process's other callers keep the real one.
 */
export function virtualCursor() {
  const module = Number(kernel32.GetModuleHandleW(ptr(Buffer.from("tarve_native.dll\0", "utf16le"))));
  if (!module) throw new Error("virtualCursor: Tarve's native library is not loaded yet");
  const base = module as Pointer;
  const at = (rva: number) => (module + rva) as Pointer;
  // mov rax, <point>; mov rax, [rax]; mov [rcx], rax; mov eax, 1; ret
  const stub = kernel32.VirtualAlloc(0n, 4096n, 0x3000 /* MEM_COMMIT | MEM_RESERVE */, 0x40 /* PAGE_EXECUTE_READWRITE */)!;
  const memory = new Uint8Array(toArrayBuffer(stub, 0, 4096));
  const point = new Int32Array(memory.buffer, 64, 2);
  memory.set([0x48, 0xb8, ...new Uint8Array(new BigUint64Array([BigInt(stub) + 64n]).buffer), 0x48, 0x8b, 0x00, 0x48, 0x89, 0x01, 0xb8, 1, 0, 0, 0, 0xc3]);
  const view = (offset: number, length: number) => new DataView(toArrayBuffer(base, offset, length));
  const optional = view(0x3c, 4).getUint32(0, true) + 24;
  const directory = (index: number) => view(optional + 112 + index * 8, 4).getUint32(0, true);
  const name = (rva: number) => new CString(at(rva)).toString();
  let patched = 0;
  const patch = (addresses: number, names: number) => {
    for (let i = 0; ; i++) {
      const entry = view(names + i * 8, 8).getBigUint64(0, true);
      if (!entry) return;
      if (entry >> 63n || name(Number(entry) + 2) !== "GetCursorPos") continue;
      const old = new Uint32Array(1);
      kernel32.VirtualProtect(at(addresses + i * 8), 8n, 0x04 /* PAGE_READWRITE */, ptr(old));
      view(addresses + i * 8, 8).setBigUint64(0, BigInt(stub), true);
      kernel32.VirtualProtect(at(addresses + i * 8), 8n, old[0]!, ptr(old));
      patched++;
    }
  };
  for (let at = directory(1); ; at += 20) {
    const d = view(at, 20);
    if (!d.getUint32(12, true)) break;
    if (name(d.getUint32(12, true)).toLowerCase() === "user32.dll") patch(d.getUint32(16, true), d.getUint32(0, true) || d.getUint32(16, true));
  }
  for (let at = directory(13); at; at += 32) {
    const d = view(at, 32);
    if (!d.getUint32(4, true)) break;
    if (name(d.getUint32(4, true)).toLowerCase() === "user32.dll") patch(d.getUint32(12, true), d.getUint32(16, true));
  }
  if (!patched) throw new Error("virtualCursor: Tarve's library imports no GetCursorPos");
  return {
    /** The cursor at (x, y), physical screen px, as Tarve reads it from now on. */
    set(x: number, y: number) {
      point[0] = Math.round(x);
      point[1] = Math.round(y);
    },
  };
}
