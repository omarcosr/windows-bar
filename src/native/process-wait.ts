import { dlopen } from "./ffi";

const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
});
const user32 = dlopen("user32.dll", {
  FindWindowExW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
});

/** The processes of the top-level windows titled `title` (every bar's, runtime/bar.ts); none when there is none. */
export function windowProcesses(title: string): number[] {
  const text = Buffer.from(`${title}\0`, "utf16le");
  const pids = new Set<number>();
  const seen = new Set<number>();
  const pid = new Uint32Array(1);
  // A window destroyed or restacked meanwhile can send FindWindowEx back to the first: a window seen twice ends the walk.
  for (let hwnd = user32.symbols.FindWindowExW(null, null, null, text); hwnd && !seen.has(Number(hwnd)); hwnd = user32.symbols.FindWindowExW(null, hwnd, null, text)) {
    seen.add(Number(hwnd));
    user32.symbols.GetWindowThreadProcessId(hwnd, new Uint8Array(pid.buffer));
    if (pid[0]) pids.add(pid[0]);
  }
  return [...pids];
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
