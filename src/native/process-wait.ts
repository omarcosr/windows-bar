import { dlopen } from "./ffi";
import { encodeWide } from "./wide";

const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
  CreateMutexW: { args: ["ptr", "i32", "ptr"], returns: "ptr" },
});
const user32 = dlopen("user32.dll", {
  FindWindowW: { args: ["ptr", "ptr"], returns: "ptr" },
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
});

/** The process of the top-level window titled `title`, or 0 when there is none. */
export function windowProcess(title: string): number {
  const hwnd = user32.symbols.FindWindowW(null, encodeWide(title));
  if (!hwnd) return 0;
  const pid = new Uint32Array(1);
  user32.symbols.GetWindowThreadProcessId(hwnd, new Uint8Array(pid.buffer));
  return pid[0]!;
}

/**
 * Takes the named mutex `name` for the rest of this process, waiting up to `timeoutMs` while another
 * process holds it; returns whether it was taken. Windows lets it go when the process ends, however
 * it ends, so its holder is a process that still exists.
 */
export function holdProcessMutex(name: string, timeoutMs: number): boolean {
  const handle = kernel32.symbols.CreateMutexW(null, 0, encodeWide(name));
  if (!handle) return false;
  // WAIT_OBJECT_0, or WAIT_ABANDONED: the last holder ended without letting it go.
  const result = kernel32.symbols.WaitForSingleObject(handle, timeoutMs);
  if (result === 0 || result === 0x80) return true;
  kernel32.symbols.CloseHandle(handle);
  return false;
}

const SYNCHRONIZE = 0x100000;

/** Blocks until process `pid` has ended (or `timeoutMs` passes); returns at once when it is gone already. */
export function waitForProcessExit(pid: number, timeoutMs: number) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const handle = kernel32.symbols.OpenProcess(SYNCHRONIZE, 0, pid);
  if (!handle) return;
  try {
    kernel32.symbols.WaitForSingleObject(handle, timeoutMs);
  } finally {
    kernel32.symbols.CloseHandle(handle);
  }
}
