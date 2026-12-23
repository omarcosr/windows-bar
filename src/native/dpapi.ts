import { dlopen, ptr, toArrayBuffer } from "./ffi";

/**
 * Windows DPAPI for the current user, as Windows' own credential stores use it: only this user on
 * this PC can read the bytes back. Opened on first use, so a config without secrets never loads it.
 */
let api: { CryptProtectData: (...args: unknown[]) => number; CryptUnprotectData: (...args: unknown[]) => number; LocalFree: (...args: unknown[]) => unknown } | undefined;

function lib() {
  if (!api) {
    const blobCall = { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "u32", "ptr"], returns: "i32" } as const;
    const crypt32 = dlopen("crypt32.dll", { CryptProtectData: blobCall, CryptUnprotectData: blobCall }).symbols;
    const kernel32 = dlopen("kernel32.dll", { LocalFree: { args: ["ptr"], returns: "ptr" } }).symbols;
    api = { ...crypt32, LocalFree: kernel32.LocalFree };
  }
  return api;
}

const CRYPTPROTECT_UI_FORBIDDEN = 0x1;

/** A DATA_BLOB (DWORD cbData; BYTE* pbData) over `bytes`. */
function blob(bytes: Uint8Array) {
  const struct = new Uint8Array(16);
  const view = new DataView(struct.buffer);
  view.setUint32(0, bytes.byteLength, true);
  view.setBigUint64(8, BigInt(ptr(bytes)), true);
  return struct;
}

function transform(fn: "CryptProtectData" | "CryptUnprotectData", input: Uint8Array): Uint8Array {
  if (!input.byteLength) throw new Error(`${fn}: nothing to transform`);
  const native = lib();
  const out = new Uint8Array(16);
  if (!native[fn](blob(input), null, null, null, null, CRYPTPROTECT_UI_FORBIDDEN, out)) throw new Error(`${fn} failed`);
  const view = new DataView(out.buffer);
  const size = view.getUint32(0, true);
  const address = Number(view.getBigUint64(8, true));
  try {
    // A copy: the blob's memory is freed below.
    return size ? new Uint8Array(toArrayBuffer(address, 0, size)).slice() : new Uint8Array(0);
  } finally {
    native.LocalFree(address);
  }
}

/** `text` encrypted for the current user, in base64; throws when Windows refuses. */
export function protect(text: string): string {
  return Buffer.from(transform("CryptProtectData", new Uint8Array(Buffer.from(text, "utf8")))).toString("base64");
}

/** The text `protect` encrypted; throws when this user cannot decrypt it (another user or PC). */
export function unprotect(base64: string): string {
  return Buffer.from(transform("CryptUnprotectData", new Uint8Array(Buffer.from(base64, "base64")))).toString("utf8");
}
