import { openPluginLibrary } from "@tarve/core";
import { dlopen, JSCallback, type Pointer, CFunction, read } from "./ffi";
import { WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, shouldListWindowStyle } from "./window-filter";
import { refreshRateAt } from "./color-picker";
import { barDisplay } from "../runtime/bar";

/**
 * Win32 bindings used by the dock. The synchronous ones are cheap enough to poll; calls that wait
 * on another thread (Explorer's, DWM's screen copy) run on Tarve's async FFI workers instead.
 */

const user32 = dlopen("user32.dll", {
  FindWindowExW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
  GetShellWindow: { args: [], returns: "ptr" },
  EnumWindows: { args: ["function", "ptr"], returns: "i32" },
  IsWindowVisible: { args: ["ptr"], returns: "i32" },
  IsWindow: { args: ["ptr"], returns: "i32" },
  EnableWindow: { args: ["ptr", "i32"], returns: "i32" },
  IsIconic: { args: ["ptr"], returns: "i32" },
  IsZoomed: { args: ["ptr"], returns: "i32" },
  GetWindowTextLengthW: { args: ["ptr"], returns: "i32" },
  GetWindowTextW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
  InternalGetWindowText: { args: ["ptr", "ptr", "i32"], returns: "i32" },
  GetSystemMetrics: { args: ["i32"], returns: "i32" },
  GetSystemMetricsForDpi: { args: ["i32", "u32"], returns: "i32" },
  GetWindow: { args: ["ptr", "u32"], returns: "ptr" },
  GetWindowLongPtrW: { args: ["ptr", "i32"], returns: "i64" },
  SetWindowLongPtrW: { args: ["ptr", "i32", "i64"], returns: "i64" },
  GetWindowRect: { args: ["ptr", "ptr"], returns: "i32" },
  GetCursorPos: { args: ["ptr"], returns: "i32" },
  GetDC: { args: ["ptr"], returns: "ptr" },
  ReleaseDC: { args: ["ptr", "ptr"], returns: "i32" },
  GetClassNameW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
  WindowFromPoint: { args: ["u64"], returns: "ptr" },
  GetAncestor: { args: ["ptr", "u32"], returns: "ptr" },
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
  GetForegroundWindow: { args: [], returns: "ptr" },
  SetForegroundWindow: { args: ["ptr"], returns: "i32" },
  ShowWindow: { args: ["ptr", "i32"], returns: "i32" },
  ShowWindowAsync: { args: ["ptr", "i32"], returns: "i32" },
  PostMessageW: { args: ["ptr", "u32", "u64", "i64"], returns: "i32" },
  MonitorFromWindow: { args: ["ptr", "u32"], returns: "ptr" },
  MonitorFromRect: { args: ["ptr", "u32"], returns: "ptr" },
  GetMonitorInfoW: { args: ["ptr", "ptr"], returns: "i32" },
  keybd_event: { args: ["u8", "u8", "u32", "u64"], returns: "void" },
  SwitchToThisWindow: { args: ["ptr", "i32"], returns: "void" },
  SystemParametersInfoW: { args: ["u32", "u32", "ptr", "u32"], returns: "i32" },
  GetAsyncKeyState: { args: ["i32"], returns: "i16" },
  GetDpiForWindow: { args: ["ptr"], returns: "u32" },
  ScreenToClient: { args: ["ptr", "ptr"], returns: "i32" },
  SetWindowRgn: { args: ["ptr", "ptr", "i32"], returns: "i32" },
});

const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
  QueryFullProcessImageNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  GetProcessTimes: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
  GlobalMemoryStatusEx: { args: ["ptr"], returns: "i32" },
  GetSystemTimes: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  GetSystemPowerStatus: { args: ["ptr"], returns: "i32" },
  GetApplicationUserModelId: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  TerminateProcess: { args: ["ptr", "u32"], returns: "i32" },
  GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
  QueryPerformanceCounter: { args: ["ptr"], returns: "i32" },
  QueryPerformanceFrequency: { args: ["ptr"], returns: "i32" },
});

const dwmapi = dlopen("dwmapi.dll", {
  DwmGetWindowAttribute: { args: ["ptr", "u32", "ptr", "u32"], returns: "i32" },
  DwmGetCompositionTimingInfo: { args: ["ptr", "ptr"], returns: "i32" },
});

const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: ["ptr"], returns: "ptr" },
  CreateCompatibleBitmap: { args: ["ptr", "i32", "i32"], returns: "ptr" },
  SelectObject: { args: ["ptr", "ptr"], returns: "ptr" },
  BitBlt: { args: ["ptr", "i32", "i32", "i32", "i32", "ptr", "i32", "i32", "u32"], returns: "i32" },
  GetDIBits: { args: ["ptr", "ptr", "u32", "u32", "ptr", "ptr", "u32"], returns: "i32" },
  DeleteObject: { args: ["ptr"], returns: "i32" },
  DeleteDC: { args: ["ptr"], returns: "i32" },
  GetDeviceCaps: { args: ["ptr", "i32"], returns: "i32" },
  CreateRectRgn: { args: ["i32", "i32", "i32", "i32"], returns: "ptr" },
});

const shell32 = dlopen("shell32.dll", {
  SHAppBarMessage: { args: ["u32", "ptr"], returns: "u64" },
});

/**
 * Tarve's async FFI: each library gets a native worker that runs its calls one at a time, in
 * order, while the JS thread goes on. Opened on first use.
 */
export function worker<T>(open: () => T): () => T {
  let symbols: T | undefined;
  return () => (symbols ??= open());
}
const shellWorker = worker(
  () => openPluginLibrary("shell32.dll", { SHAppBarMessage: { args: ["u32", "buffer"], returns: "u64", async: true } }, "windows-bar").symbols,
);
const userWorker = worker(
  () =>
    openPluginLibrary(
      "user32.dll",
      {
        ShowWindow: { args: ["ptr", "i32"], returns: "i32", async: true },
        SetWindowPos: { args: ["ptr", "i64", "i32", "i32", "i32", "i32", "u32"], returns: "i32", async: true },
      },
      "windows-bar",
    ).symbols,
);
const gdiWorker = worker(
  () =>
    openPluginLibrary(
      "gdi32.dll",
      { BitBlt: { args: ["ptr", "i32", "i32", "i32", "i32", "ptr", "i32", "i32", "u32"], returns: "i32", async: true } },
      "windows-bar",
    ).symbols,
);

const U = user32.symbols;
const K = kernel32.symbols;

export type HWND = Pointer;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
const trayClass = wide("Shell_TrayWnd");
const secondaryTrayClass = wide("Shell_SecondaryTrayWnd");

/**
 * Explorer's taskbar window. FindWindow("Shell_TrayWnd") is not enough: the dock's own tray
 * host registers a window of that class on top, so it would be found first.
 */
export function explorerTray(): HWND | null {
  let h: HWND | null = null;
  while ((h = U.FindWindowExW(null, h, trayClass, null) as HWND | null)) {
    U.GetWindowThreadProcessId(h, pidBytes);
    if (pidBuf[0] !== process.pid) return h;
  }
  return null;
}

/**
 * The top-level windows of `cls` (and `title`, if given) of other processes. A window met twice
 * ends the walk: one destroyed or restacked meanwhile can send FindWindowEx back to the first.
 */
function othersWindows(cls: Buffer, title: Buffer | null): HWND[] {
  const found: HWND[] = [];
  const seen = new Set<number>();
  for (let h = U.FindWindowExW(null, null, cls, title) as HWND | null; h && !seen.has(Number(h)); h = U.FindWindowExW(null, h, cls, title) as HWND | null) {
    seen.add(Number(h));
    pidBuf[0] = 0;
    if (U.GetWindowThreadProcessId(h, pidBytes) && pidBuf[0] !== process.pid) found.push(h);
  }
  return found;
}

/** Explorer's taskbars on the displays other than the main one (Shell_SecondaryTrayWnd), one per display. */
export function explorerSecondaryTrays(): HWND[] {
  return othersWindows(secondaryTrayClass, null);
}

/** The windows of other processes with the class and title of `own`, a window of this process: that window of another process of this app. */
export function windowsLike(own: HWND): HWND[] {
  const cls = windowClass(own);
  return cls ? othersWindows(wide(cls), wide(windowTitle(own, true))) : [];
}

/** Whether `hwnd` names a window still. */
export function isWindow(hwnd: HWND): boolean {
  return !!U.IsWindow(hwnd);
}

function readRect(view: DataView, offset: number): Rect {
  return {
    left: view.getInt32(offset, true),
    top: view.getInt32(offset + 4, true),
    right: view.getInt32(offset + 8, true),
    bottom: view.getInt32(offset + 12, true),
  };
}

/** Physical bounds and work area of the monitor the window is on. */
export function monitorOf(hwnd: HWND): { monitor: Rect; work: Rect } {
  const mon = U.MonitorFromWindow(hwnd, 2 /* MONITOR_DEFAULTTONEAREST */);
  const buf = new Uint8Array(40);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 40, true);
  U.GetMonitorInfoW(mon, buf);
  return { monitor: readRect(view, 4), work: readRect(view, 20) };
}

/** Physical px per logical px of a window: its monitor's DPI for a per-monitor aware window such as Explorer's taskbar. */
export function windowScale(hwnd: HWND): number {
  return (U.GetDpiForWindow(hwnd) || 96) / 96;
}

export function windowRect(hwnd: HWND): Rect {
  const r = new Int32Array(4);
  U.GetWindowRect(hwnd, new Uint8Array(r.buffer));
  return { left: r[0]!, top: r[1]!, right: r[2]!, bottom: r[3]! };
}

export function cursorPos(): { x: number; y: number } {
  const p = new Int32Array(2);
  U.GetCursorPos(new Uint8Array(p.buffer));
  return { x: p[0]!, y: p[1]! };
}

/** The rectangle a second click must fall in to make a double click (SM_CXDOUBLECLK × SM_CYDOUBLECLK), logical px: its size at 96 DPI, the same at every scale. */
export function doubleClickBox(): { width: number; height: number } {
  return { width: U.GetSystemMetricsForDpi(36 /* SM_CXDOUBLECLK */, 96), height: U.GetSystemMetricsForDpi(37 /* SM_CYDOUBLECLK */, 96) };
}

/** The top-level window under a physical screen point. */
export function topWindowAt(x: number, y: number): HWND | null {
  // POINT passed by value: x in the low 32 bits, y in the high ones.
  const packed = (BigInt(Math.round(y) >>> 0) << 32n) | BigInt(Math.round(x) >>> 0);
  const h = U.WindowFromPoint(packed) as HWND | null;
  return h ? (U.GetAncestor(h, 2 /* GA_ROOT */) as HWND | null) : null;
}

/** Posts a move with no button held to a client point (physical px, negative off its left or top). */
export function postMouseMove(hwnd: HWND, x: number, y: number) {
  U.PostMessageW(hwnd, 0x0200 /* WM_MOUSEMOVE */, 0, (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0);
}

/** A physical screen point in `hwnd`'s client px. */
export function clientPoint(hwnd: HWND, x: number, y: number): { x: number; y: number } {
  const p = new Int32Array([x, y]);
  U.ScreenToClient(hwnd, new Uint8Array(p.buffer));
  return { x: p[0]!, y: p[1]! };
}

/** Posts a wheel turn of `delta` (120 a notch, positive away from the user or to the right) at a physical screen point. */
export function postWheel(hwnd: HWND, x: number, y: number, delta: number, horizontal = false) {
  const message = horizontal ? 0x020e /* WM_MOUSEHWHEEL */ : 0x020a; /* WM_MOUSEWHEEL */
  U.PostMessageW(hwnd, message, ((delta & 0xffff) << 16) >>> 0, (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0);
}

const wheelLinesBuf = new Uint32Array(1);
/** Lines a wheel notch scrolls (Settings > Mouse), as Tarve reads it: 1–30, 3 when unset or a page. */
export function wheelScrollLines(): number {
  const ok = U.SystemParametersInfoW(0x68 /* SPI_GETWHEELSCROLLLINES */, 0, wheelLinesBuf, 0);
  return ok && wheelLinesBuf[0]! > 0 ? Math.min(30, wheelLinesBuf[0]!) : 3;
}

export function windowClass(hwnd: HWND): string {
  const len = U.GetClassNameW(hwnd, textBytes, textBuf.length);
  return len > 0 ? Buffer.from(textBuf.buffer, 0, len * 2).toString("utf16le") : "";
}

const pixelInfo = new Uint8Array(40);
{
  const v = new DataView(pixelInfo.buffer);
  v.setUint32(0, 40, true); // BITMAPINFOHEADER: 32 bpp, top-down; width set per row
  v.setInt32(8, -1, true);
  v.setUint16(12, 1, true);
  v.setUint16(14, 32, true);
}

/**
 * Colours on screen at the given physical points, as [r, g, b]; null where unreadable (off every
 * monitor). GetPixel on the screen asks DWM for one pixel per call (~4 ms each, measured: 16 points
 * 66.7 ms); each row of points is copied once instead (BitBlt + GetDIBits, 16 points ~4 ms), same colours.
 * The copy from the screen waits for DWM (2-11 ms a row): it runs on the gdi32 worker.
 */
export async function screenPixels(points: { x: number; y: number }[]): Promise<([number, number, number] | null)[]> {
  const out: ([number, number, number] | null)[] = points.map(() => null);
  // The virtual screen (every monitor): GetPixel answered CLR_INVALID outside it.
  const vx = U.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */);
  const vy = U.GetSystemMetrics(77);
  const vw = U.GetSystemMetrics(78);
  const vh = U.GetSystemMetrics(79);
  const rows = new Map<number, number[]>();
  points.forEach(({ x, y }, i) => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < vx || py < vy || px >= vx + vw || py >= vy + vh) return;
    let row = rows.get(py);
    if (!row) rows.set(py, (row = []));
    row.push(i);
  });
  if (!rows.size) return out;
  const screen = U.GetDC(null);
  if (!screen) return out;
  const G = gdi32.symbols;
  const mem = G.CreateCompatibleDC(screen);
  try {
    for (const [y, indexes] of rows) {
      const xs = indexes.map((i) => Math.round(points[i]!.x));
      const left = Math.min(...xs);
      const width = Math.max(...xs) - left + 1;
      const bitmap = G.CreateCompatibleBitmap(screen, width, 1);
      if (!bitmap) continue;
      const previous = G.SelectObject(mem, bitmap);
      try {
        if (!(await gdiWorker().BitBlt(mem, 0, 0, width, 1, screen, left, y, 0x00cc0020 /* SRCCOPY */))) continue;
        G.SelectObject(mem, previous);
        new DataView(pixelInfo.buffer).setInt32(4, width, true);
        const bgra = new Uint8Array(width * 4);
        if (!G.GetDIBits(mem, bitmap, 0, 1, bgra, pixelInfo, 0 /* DIB_RGB_COLORS */)) continue;
        indexes.forEach((i, n) => {
          const o = (xs[n]! - left) * 4;
          out[i] = [bgra[o + 2]!, bgra[o + 1]!, bgra[o]!];
        });
      } finally {
        G.SelectObject(mem, previous);
        G.DeleteObject(bitmap);
      }
    }
  } finally {
    G.DeleteDC(mem);
    U.ReleaseDC(null, screen);
  }
  return out;
}

/** What the screen shows in `rect` (physical px), as RGBA; null where it cannot be read. */
export async function screenPicture(rect: Rect): Promise<{ width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } | null> {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  const screen = width > 0 && height > 0 ? U.GetDC(null) : null;
  if (!screen) return null;
  const G = gdi32.symbols;
  const mem = G.CreateCompatibleDC(screen);
  const bitmap = G.CreateCompatibleBitmap(screen, width, height);
  try {
    const previous = G.SelectObject(mem, bitmap);
    const copied = await gdiWorker().BitBlt(mem, 0, 0, width, height, screen, rect.left, rect.top, 0x00cc0020 /* SRCCOPY */);
    G.SelectObject(mem, previous);
    if (!copied) return null;
    const info = pixelInfo.slice();
    const v = new DataView(info.buffer);
    v.setInt32(4, width, true);
    v.setInt32(8, -height, true);
    const data = new Uint8ClampedArray(width * height * 4);
    if (!G.GetDIBits(mem, bitmap, 0, height, new Uint8Array(data.buffer), info, 0 /* DIB_RGB_COLORS */)) return null;
    const px = new Uint32Array(data.buffer);
    for (let i = 0; i < px.length; i++) {
      const bgr = px[i]!;
      px[i] = (0xff000000 | (bgr & 0xff00) | ((bgr & 0xff) << 16) | ((bgr >>> 16) & 0xff)) >>> 0;
    }
    return { width, height, data };
  } finally {
    G.DeleteObject(bitmap);
    G.DeleteDC(mem);
    U.ReleaseDC(null, screen);
  }
}

/** The refresh rate of this bar's display (runtime/bar.ts: the primary one for the main bar), in Hz; 0 when it tells none. */
export function refreshRate(): number {
  if (barDisplay) return refreshRateAt(barDisplay.x, barDisplay.y);
  const screen = U.GetDC(null);
  if (!screen) return 0;
  const hz = gdi32.symbols.GetDeviceCaps(screen, 116 /* VREFRESH */);
  U.ReleaseDC(null, screen);
  return hz > 1 ? hz : 0;
}

// DWM_TIMING_INFO, packed: qpcRefreshPeriod at 12, qpcVBlank at 28.
const timing = new Uint8Array(292);
const timingView = new DataView(timing.buffer);
const qpc = new BigInt64Array(1);
const qpcBytes = new Uint8Array(qpc.buffer);

/** A moment the screen refreshes at (DWM's last or next) and how often it does, in performance.now() ms; null when DWM tells none. */
export function lastRefresh(): { at: number; period: number } | null {
  timing.fill(0);
  timingView.setUint32(0, timing.length, true);
  if (dwmapi.symbols.DwmGetCompositionTimingInfo(null, timing) !== 0) return null;
  const period = Number(timingView.getBigUint64(12, true));
  const vblank = timingView.getBigUint64(28, true);
  if (!K.QueryPerformanceFrequency(qpcBytes)) return null;
  const frequency = Number(qpc[0]);
  K.QueryPerformanceCounter(qpcBytes);
  const now = performance.now();
  if (!period || !frequency) return null;
  return { at: now - (Number(qpc[0]! - BigInt.asIntN(64, vblank)) * 1000) / frequency, period: (period * 1000) / frequency };
}

export function isWindowVisible(hwnd: HWND) {
  return !!U.IsWindowVisible(hwnd);
}

/** Off, the window takes no pointer, keys, drops or hover, and passes nothing to what is beneath; it is drawn as before. */
export function enableWindow(hwnd: HWND, on: boolean) {
  U.EnableWindow(hwnd, on ? 1 : 0);
}

// ---------- Taskbar state (ABM_GETSTATE/ABM_SETSTATE; the dock window uses app.taskbarState/setTaskbarState) ----------

const ABM_REMOVE = 1;
const ABM_GETSTATE = 4;
const ABM_SETSTATE = 10;
export const ABS_AUTOHIDE = 1;
export const ABS_ALWAYSONTOP = 2;

/** APPBARDATA of `hwnd` (none: the taskbar's own state), `lParam` the state to set. */
function appBarData(lParam = 0, hwnd = 0) {
  const buf = new Uint8Array(48);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 48, true);
  view.setBigUint64(8, BigInt(hwnd), true);
  view.setBigInt64(40, BigInt(lParam), true);
  return buf;
}

/** Has Explorer let go of the strip of AppBar `hwnd`, a window that is gone: Explorer keeps it reserved after a kill or crash. On the shell32 worker. */
export async function removeAppBarAsync(hwnd: HWND) {
  await shellWorker().SHAppBarMessage(ABM_REMOVE, appBarData(0, Number(hwnd)));
}

/**
 * Blocks on Explorer's thread: only while the dock quits, when app.setTaskbarState no longer
 * answers (its window has closed) or the process ends before it would. The dock's own tray host,
 * which SHAppBarMessage finds first, forwards the call to Explorer.
 */
export function setTaskbarState(state: number) {
  shell32.symbols.SHAppBarMessage(ABM_SETSTATE, appBarData(state));
}

/** SHAppBarMessage waits for Explorer's thread (90-500 ms while it is busy): this one runs on the shell32 worker. */
export async function taskbarStateAsync(): Promise<number> {
  return Number(await shellWorker().SHAppBarMessage(ABM_GETSTATE, appBarData()));
}

/** setTaskbarState on the shell32 worker. */
export async function setTaskbarStateAsync(state: number) {
  await shellWorker().SHAppBarMessage(ABM_SETSTATE, appBarData(state));
}

const frameBuf = new Int32Array(4);

/**
 * True while a full-screen app, game, video or presentation owns the screen `dock` is on: the
 * window in front is on that screen, is not a maximized window with its frame, and its visible
 * frame covers the whole monitor. Only that window decides, as for the taskbar of each monitor.
 * The shell's global answers (SHQueryUserNotificationState, ABN_FULLSCREENAPP) name no monitor
 * and stay set while a full-screen app runs anywhere (another screen, behind other windows).
 */
export function fullscreenAppActive(dock?: HWND | null): boolean {
  const fg = U.GetForegroundWindow() as HWND | null;
  if (!fg) return false;
  U.GetWindowThreadProcessId(fg, pidBytes);
  if (pidBuf[0] === process.pid) return false;
  const cls = windowClass(fg);
  if (cls === "Progman" || cls === "WorkerW" || cls === "Shell_TrayWnd") return false;
  // A game closing can stay in front for a moment, or for good, after its window is gone from the screen.
  if (!isWindowVisible(fg) || isMinimized(fg) || isCloaked(fg)) return false;
  // The shell's answer names no screen: a full-screen app on another display leaves this one alone.
  const { monitor } = monitorOf(dock ?? fg);
  const { monitor: own } = monitorOf(fg);
  if (own.left !== monitor.left || own.top !== monitor.top) return false; // another screen
  // A maximized window that keeps its frame fills the work area, not the screen (without a reserved
  // strip they are the same); one that draws its own title bar has no WS_CAPTION, only the resizing
  // frame. Full screen takes the frame off, also of a browser that stays maximized behind its video.
  const FRAME = 0xc00000 /* WS_CAPTION */;
  const style = Number(U.GetWindowLongPtrW(fg, -16 /* GWL_STYLE */));
  if (U.IsZoomed(fg) && ((style & FRAME) === FRAME || style & 0x40000 /* WS_THICKFRAME */)) return false;
  if (dwmapi.symbols.DwmGetWindowAttribute(fg, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, new Uint8Array(frameBuf.buffer), 16) !== 0) {
    U.GetWindowRect(fg, new Uint8Array(frameBuf.buffer));
  }
  return frameBuf[0]! <= monitor.left && frameBuf[1]! <= monitor.top && frameBuf[2]! >= monitor.right && frameBuf[3]! >= monitor.bottom;
}

export const SW_HIDE = 0;
export const SW_SHOWNA = 8;
export const SW_MINIMIZE = 6;

export function showWindow(hwnd: HWND, cmd: number) {
  U.ShowWindow(hwnd, cmd);
}

/** Whether a mouse button (left, right or middle) is held down now. */
export function mouseButtonDown() {
  return [0x01, 0x02, 0x04].some((vk) => (U.GetAsyncKeyState(vk) & 0x8000) !== 0);
}

/** Whether the secondary mouse button is held. GetAsyncKeyState reads physical buttons: with the buttons swapped, the left one is the secondary. */
export function secondaryButtonDown() {
  return (U.GetAsyncKeyState(U.GetSystemMetrics(23 /* SM_SWAPBUTTON */) ? 0x01 : 0x02) & 0x8000) !== 0;
}

/**
 * Puts a topmost window above the other topmost ones, without activating, moving or sizing it. On
 * the user32 worker: SetWindowPos waits for the window's thread.
 */
export function raiseTopmost(hwnd: HWND): Promise<number> {
  return setWindowPosOffThread(hwnd, -1 /* HWND_TOPMOST */, 0, 0, 0, 0, 0x1 | 0x2 | 0x10 /* SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE */);
}

/** ShowWindow for another process's window without waiting for its thread (it may be busy). */
export function showWindowAsync(hwnd: HWND, cmd: number) {
  U.ShowWindowAsync(hwnd, cmd);
}

/** ShowWindow on the user32 worker: it still waits for the window's thread, without holding this one. */
export async function showWindowOffThread(hwnd: HWND, cmd: number) {
  await userWorker().ShowWindow(hwnd, cmd);
}

/** SetWindowPos on the user32 worker: for another thread's window it waits for that thread. */
export function setWindowPosOffThread(hwnd: HWND, after: number, x: number, y: number, cx: number, cy: number, flags: number): Promise<number> {
  return userWorker().SetWindowPos(hwnd, after, x, y, cx, cy, flags);
}

/** WS_CAPTION, WS_SYSMENU, WS_THICKFRAME, WS_MINIMIZEBOX, WS_MAXIMIZEBOX. */
const FRAME_STYLES = 0x00cf0000n;

/**
 * The part of frameless window `hwnd` (window px; null: all of it) that shows and takes the pointer,
 * which goes through the rest to what is below (SetWindowRgn). For another thread's window it waits
 * for that thread.
 */
export function setWindowShape(hwnd: HWND, shape: { left: number; top: number; right: number; bottom: number } | null) {
  // DWM draws no frame for a window with a region: Windows painted the classic caption of the frame
  // styles winit keeps over the content (measured on screen). A style change puts them back (winit
  // on show and hide): the region goes first (createPopup's hide).
  const style = BigInt(U.GetWindowLongPtrW(hwnd, -16 /* GWL_STYLE */));
  if (shape && style & FRAME_STYLES) U.SetWindowLongPtrW(hwnd, -16, style & ~FRAME_STYLES);
  U.SetWindowRgn(hwnd, shape ? gdi32.symbols.CreateRectRgn(shape.left, shape.top, shape.right, shape.bottom) : null, 0);
}

/**
 * A click on window `hwnd` does not activate it (WS_EX_NOACTIVATE, `on`), or does again. Only its
 * extended styles change: Tarve's own setters set every style again (winit), which brings back the
 * frame styles setWindowShape took off.
 */
export function setNoActivate(hwnd: HWND, on: boolean) {
  const ex = BigInt(U.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
  const next = on ? ex | BigInt(WS_EX_NOACTIVATE) : ex & ~BigInt(WS_EX_NOACTIVATE);
  if (next !== ex) U.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
}

/** The styles setClickThrough added to each window, to take off again. */
const throughAdded = new Map<HWND, bigint>();

/**
 * The pointer goes through window `hwnd` to what is below, while it still shows (`on`:
 * WS_EX_TRANSPARENT, which only a layered window honours), or no longer does. `keepLayered`: the
 * window shows meanwhile, and it stays layered until it is hidden (a style change redraws it).
 */
export function setClickThrough(hwnd: HWND, on: boolean, keepLayered = false) {
  const added = throughAdded.get(hwnd);
  if (!on && added === undefined) return;
  const ex = BigInt(U.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
  if (on) {
    const add = (added ?? 0n) | ((0x20n /* WS_EX_TRANSPARENT */ | 0x80000n) /* WS_EX_LAYERED */ & ~ex);
    throughAdded.set(hwnd, add);
    if ((ex | add) !== ex) U.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | add);
    return;
  }
  const had = added ?? 0n;
  const off = keepLayered ? had & 0x20n : had;
  const left = had & ~off;
  if (left) throughAdded.set(hwnd, left);
  else throughAdded.delete(hwnd);
  if ((ex & ~off) !== ex) U.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex & ~off);
}

/**
 * Asks window `hwnd` to draw a frame now. Windows holds back the paint of a click-through window
 * (setClickThrough) until the windows of its thread below it have painted: over an animated one it
 * went without a frame for 130-210 ms (measured). A paint message sent to it is not held back.
 */
export function askPaint(hwnd: HWND) {
  U.PostMessageW(hwnd, 0x000f /* WM_PAINT */, 0n, 0n);
}

// ---------- Top-level windows ----------

export interface TopWindow {
  hwnd: HWND;
  title: string;
  pid: number;
  exe: string;
  minimized: boolean;
}

const GW_OWNER = 4;
const GWL_EXSTYLE = -20;

/** Windows moves every window off a strip that is reserved anew, except tool windows (measured). */
export function stayOnStrip(hwnd: HWND) {
  U.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, BigInt(U.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) | BigInt(WS_EX_TOOLWINDOW));
}

/** Whether the window carries WS_EX_TOOLWINDOW. */
export function isToolWindow(hwnd: HWND): boolean {
  return (Number(U.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) & WS_EX_TOOLWINDOW) !== 0;
}
const DWMWA_CLOAKED = 14;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

const textBuf = new Uint16Array(512);
const pidBuf = new Uint32Array(1);
const cloakBuf = new Uint32Array(1);
// Byte views made once: the list callback runs for every top-level window (300+), and a view per
// call is an allocation each time.
const textBytes = new Uint8Array(textBuf.buffer);
const pidBytes = new Uint8Array(pidBuf.buffer);
const cloakBytes = new Uint8Array(cloakBuf.buffer);
/**
 * Program paths by process id, each with the process's creation time: Windows reuses a process id
 * soon after its process exits (a RustDesk helper's id went to another app, whose window was then
 * grouped under RustDesk), so a cached path counts only for the same process.
 */
const exeCache = new Map<number, { path: string; created: bigint }>();
const timeBufs = [new BigUint64Array(1), new BigUint64Array(1), new BigUint64Array(1), new BigUint64Array(1)];
const timeBytes = timeBufs.map((b) => new Uint8Array(b.buffer));

export function exePathOf(pid: number): string {
  const handle = K.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return "";
  try {
    const created = K.GetProcessTimes(handle, timeBytes[0], timeBytes[1], timeBytes[2], timeBytes[3]) ? timeBufs[0]![0]! : 0n;
    const cached = exeCache.get(pid);
    if (cached && cached.created === created) return cached.path;
    let path = "";
    const size = new Uint32Array([textBuf.length]);
    if (K.QueryFullProcessImageNameW(handle, 0, textBytes, new Uint8Array(size.buffer))) path = Buffer.from(textBuf.buffer, 0, size[0]! * 2).toString("utf16le");
    exeCache.set(pid, { path, created });
    return path;
  } finally {
    K.CloseHandle(handle);
  }
}

/**
 * A window's title. For another process's window GetWindowText reads the text Windows keeps and
 * sends nothing (a hung window answered in 0.04 ms, measured). For this process's windows it sends
 * WM_GETTEXT to their thread, Tarve's UI thread, which waited 31-44 ms while the UI was busy:
 * InternalGetWindowText reads the kept text for those (it costs ~10 µs a call, so only there).
 */
function windowTitle(hwnd: HWND, own: boolean): string {
  const len = own ? U.InternalGetWindowText(hwnd, textBytes, textBuf.length) : U.GetWindowTextW(hwnd, textBytes, textBuf.length);
  return len > 0 ? Buffer.from(textBuf.buffer, 0, len * 2).toString("utf16le") : "";
}

/** Windows that belong on a taskbar: visible, unowned, not tool or no-activate windows, not cloaked. */
let collected: TopWindow[] = [];
const ownTaskbarTitles = new Set<string>();

/** Titles of this app's windows that appear on the taskbar like any app's. */

const popupMenuClass = wide("#32768");

/** Whether a standard Win32 popup menu (class #32768, e.g. a tray icon's context menu) is on screen. */
export function popupMenuVisible(): boolean {
  let h: HWND | null = null;
  while ((h = U.FindWindowExW(null, h, popupMenuClass, null) as HWND | null)) {
    if (U.IsWindowVisible(h)) return true;
  }
  return false;
}

export function showOwnWindowOnTaskbar(title: string) {
  ownTaskbarTitles.add(title);
}
let enumCallback: JSCallback | null = null;

/** Read by the cached EnumWindows callback: list windows of every virtual desktop. */
let listAllDesktops = false;
/** Read by the cached EnumWindows callback: exclude WS_EX_TOOLWINDOW even if WS_EX_APPWINDOW is set. */
let listHideToolWindows = false;

export function listTaskbarWindows(allDesktops = false, hideToolWindows = false): TopWindow[] {
  collected = [];
  listAllDesktops = allDesktops;
  listHideToolWindows = hideToolWindows;
  enumCallback ??= new JSCallback(
    (hwnd: HWND) => {
      if (!U.IsWindowVisible(hwnd)) return 1;
      U.GetWindowThreadProcessId(hwnd, pidBytes);
      const pid = pidBuf[0]!;
      const own = pid === process.pid;
      // GetWindowTextLength would message the dock's own windows (see windowTitle).
      if (!own && U.GetWindowTextLengthW(hwnd) === 0) return 1;
      const ex = Number(U.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
      const owned = U.GetWindow(hwnd, GW_OWNER) !== null;
      if (!shouldListWindowStyle(ex, owned, listHideToolWindows)) return 1;
      cloakBuf[0] = 0;
      dwmapi.symbols.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, cloakBytes, 4);
      const cloaked = !!cloakBuf[0];
      if (cloaked && !listAllDesktops) return 1;
      const title = windowTitle(hwnd, own);
      if (!title) return 1;
      // Virtual desktops, as the taskbar filters them (VirtualDesktopTaskbarFilter): only the
      // current desktop's windows, or every desktop's. The shell cloaks every window of the other
      // desktops, so only a cloaked one needs the desktop service's answer (~50 µs a window).
      if (cloaked && !onOtherDesktop(hwnd)) return 1;
      // Of this app's own windows only the ones registered (the settings/widgets window) belong on
      // the taskbar: the menu and preview windows look like app windows to Windows too.
      if (own && !ownTaskbarTitles.has(title)) return 1;
      collected.push({ hwnd, title, pid, exe: exePathOf(pid), minimized: !!U.IsIconic(hwnd) });
      return 1;
    },
    { args: ["ptr", "ptr"], returns: "i32" },
  );
  U.EnumWindows(enumCallback, null);
  if (exeCache.size > 512) exeCache.clear();
  return collected;
}


/** Hidden by DWM (another virtual desktop, a Store app suspended): not on the taskbar then. */
export function isCloaked(hwnd: HWND): boolean {
  cloakBuf[0] = 0;
  dwmapi.symbols.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, cloakBytes, 4);
  return !!cloakBuf[0];
}


const ole32 = dlopen("ole32.dll", {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
});

function guidBytes(s: string) {
  const h = s.replace(/[{}-]/g, "");
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setUint32(0, parseInt(h.slice(0, 8), 16), true);
  v.setUint16(4, parseInt(h.slice(8, 12), 16), true);
  v.setUint16(6, parseInt(h.slice(12, 16), 16), true);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

/**
 * IVirtualDesktopManager, the documented part of the virtual desktop API (shobjidl_core.h):
 * vtable 3 IsWindowOnCurrentVirtualDesktop(HWND, BOOL*), 4 GetWindowDesktopId(HWND, GUID*).
 * 0 = not created yet, null = unavailable (no COM, an old build).
 */
let vdm: Pointer | null | 0 = 0;
let vdmCurrent: ((obj: Pointer, hwnd: HWND, out: Uint8Array) => number) | null = null;
let vdmDesktopId: ((obj: Pointer, hwnd: HWND, out: Uint8Array) => number) | null = null;
const vdmBool = new Uint32Array(1);
const vdmGuid = new Uint8Array(16);

function desktopManager(): Pointer | null {
  if (vdm !== 0) return vdm;
  vdm = null;
  ole32.symbols.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
  const out = new BigUint64Array(1);
  const hr = ole32.symbols.CoCreateInstance(
    guidBytes("aa509086-5ca9-4c25-8f95-589d3c07b48a"), // CLSID_VirtualDesktopManager
    null,
    0x17 /* CLSCTX_ALL */,
    guidBytes("a5cd92ff-29be-454c-8d04-d82879fb3f1b"), // IID_IVirtualDesktopManager
    new Uint8Array(out.buffer),
  );
  if (hr !== 0 || !out[0]) return null;
  const obj = Number(out[0]) as Pointer;
  const vtbl = read.ptr(obj, 0) as Pointer;
  const slot = (i: number) => new CFunction({ ptr: read.ptr(vtbl, i * 8) as Pointer, args: ["ptr", "ptr", "ptr"], returns: "i32" }) as never;
  vdmCurrent = slot(3);
  vdmDesktopId = slot(4);
  vdm = obj;
  return vdm;
}

/**
 * Whether the window sits on a virtual desktop other than the one shown, the way the taskbar
 * tells (IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop). A window no desktop tracks
 * (GetWindowDesktopId fails or gives GUID_NULL: a suspended Store frame, a shell surface) is not
 * on another desktop.
 */
export function onOtherDesktop(hwnd: HWND): boolean {
  const m = desktopManager();
  if (!m) return false;
  vdmBool[0] = 1;
  if (vdmCurrent!(m, hwnd, new Uint8Array(vdmBool.buffer)) !== 0 || vdmBool[0]) return false;
  vdmGuid.fill(0);
  if (vdmDesktopId!(m, hwnd, vdmGuid) !== 0) return false;
  return vdmGuid.some((b) => b !== 0);
}

/**
 * Whether the window is left off the taskbar for being cloaked. Windows on another virtual
 * desktop are cloaked by the shell; with "show windows on all desktops" (allDesktops) the
 * taskbar lists them anyway, while windows cloaked for any other reason stay off.
 */
export function cloakedOff(hwnd: HWND, allDesktops: boolean): boolean {
  if (!isCloaked(hwnd)) return false;
  return !(allDesktops && onOtherDesktop(hwnd));
}

export function isMinimized(hwnd: HWND): boolean {
  return !!U.IsIconic(hwnd);
}

type Box = [left: number, top: number, right: number, bottom: number];

/** What of `boxes` `cut` leaves. */
function minus(boxes: Box[], cut: Box): Box[] {
  const left: Box[] = [];
  for (const [l, t, r, b] of boxes) {
    if (cut[0] >= r || cut[2] <= l || cut[1] >= b || cut[3] <= t) {
      left.push([l, t, r, b]);
      continue;
    }
    const [top, bottom] = [Math.max(t, cut[1]), Math.min(b, cut[3])];
    if (cut[1] > t) left.push([l, t, r, cut[1]]);
    if (cut[3] < b) left.push([l, cut[3], r, b]);
    if (cut[0] > l) left.push([l, top, cut[0], bottom]);
    if (cut[2] < r) left.push([cut[2], top, r, bottom]);
  }
  return left;
}

/** The frame a window draws (DWM's bounds, without the invisible resize borders), physical px. */
function frameBox(hwnd: HWND): Box {
  const r = new Int32Array(4);
  if (dwmapi.symbols.DwmGetWindowAttribute(hwnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, new Uint8Array(r.buffer), 16) !== 0) U.GetWindowRect(hwnd, new Uint8Array(r.buffer));
  return [r[0]!, r[1]!, r[2]!, r[3]!];
}

/** The monitors under `frame`: none for the parts of it in gaps between them or off them. */
function screensUnder(frame: Box): Box[] {
  const screens: Box[] = [];
  const rect = new Int32Array(4);
  const info = new Uint8Array(40);
  const view = new DataView(info.buffer);
  view.setUint32(0, 40, true);
  for (const pieces = [frame]; pieces.length; ) {
    rect.set(pieces.pop()!);
    // The monitor with the most of the piece; null once it lies on none.
    const monitor = U.MonitorFromRect(new Uint8Array(rect.buffer), 0 /* MONITOR_DEFAULTTONULL */);
    if (!monitor || !U.GetMonitorInfoW(monitor, info)) continue;
    const { left, top, right, bottom } = readRect(view, 4);
    screens.push([left, top, right, bottom]);
    pieces.push(...minus([[rect[0]!, rect[1]!, rect[2]!, rect[3]!]], [left, top, right, bottom]));
  }
  return screens;
}

/**
 * Whether nobody can see `hwnd`: hidden, minimized, cloaked, off every screen, or under opaque
 * windows above it (Tarve's own test for animated images, `window_occlusion::unseen`, which it does
 * not report). Windows that may let it show through count as none: click-through, layered, and tool
 * windows other than the taskbar.
 */
export function windowUnseen(hwnd: HWND): boolean {
  if (!U.IsWindowVisible(hwnd) || U.IsIconic(hwnd) || isCloaked(hwnd)) return true;
  const covers: Box[] = [];
  for (let above = U.GetWindow(hwnd, 3 /* GW_HWNDPREV */) as HWND | null; above; above = U.GetWindow(above, 3) as HWND | null) {
    if (!U.IsWindowVisible(above) || U.IsIconic(above) || isCloaked(above)) continue;
    const ex = Number(U.GetWindowLongPtrW(above, GWL_EXSTYLE));
    if (ex & (0x20 /* WS_EX_TRANSPARENT */ | 0x80000 /* WS_EX_LAYERED */)) continue;
    if (ex & WS_EX_TOOLWINDOW && windowClass(above) !== "Shell_TrayWnd") continue;
    covers.push(frameBox(above));
  }
  const frame = frameBox(hwnd);
  return unseenIn(frame, screensUnder(frame), covers);
}

/** Whether nothing of `frame` on `screens` is left once `covers` are over it. */
export function unseenIn(frame: Box, screens: Box[], covers: Box[]): boolean {
  const [l, t, r, b] = frame;
  let shown: Box[] = [];
  for (const [x0, y0, x1, y1] of screens) {
    const part: Box = [Math.max(l, x0), Math.max(t, y0), Math.min(r, x1), Math.min(b, y1)];
    if (part[0] < part[2] && part[1] < part[3]) shown.push(part);
  }
  for (const cover of covers) if (shown.length) shown = minus(shown, cover);
  return !shown.length;
}

export function foregroundWindow(): HWND | null {
  return U.GetForegroundWindow() as HWND | null;
}

export function activateWindow(hwnd: HWND) {
  // As the taskbar does it: no synthetic keys. The click on the dock makes this process the one
  // that received the last input, so Windows lets it hand the foreground over. (An ALT tap here
  // would make the app show focus rectangles and keyboard cues on its controls.)
  // SwitchToThisWindow restores a minimized window through the shell and returns at once, elevated
  // apps included; ShowWindow on another process's window waits for its thread, forever if it hangs.
  if (U.IsIconic(hwnd) || !U.SetForegroundWindow(hwnd)) U.SwitchToThisWindow(hwnd, 1);
}


const hoverTimeBuf = new Uint32Array(1);

/**
 * How long the pointer must rest for a hover to count (SPI_GETMOUSEHOVERTIME, 400 ms by default):
 * the wait of the taskbar before a button that files are dragged over brings its window forward.
 * Read each time, so a change in the system setting applies at once.
 */
export function mouseHoverTime(): number {
  return U.SystemParametersInfoW(0x66 /* SPI_GETMOUSEHOVERTIME */, 0, hoverTimeBuf, 0) ? hoverTimeBuf[0]! : 400;
}

/** The desktop takes the foreground (nothing left to activate), as after the last window minimizes. */
export function activateDesktop() {
  const desktop = U.GetShellWindow() as HWND | null;
  if (desktop) U.SetForegroundWindow(desktop);
}

export function windowPid(hwnd: HWND): number {
  U.GetWindowThreadProcessId(hwnd, pidBytes);
  return pidBuf[0]!;
}


/** The window that owns `hwnd` (a dialog's main window), or null. */
export function ownerOf(hwnd: HWND): HWND | null {
  return U.GetWindow(hwnd, GW_OWNER) as HWND | null;
}

export function minimizeWindow(hwnd: HWND) {
  // The system menu's Minimize, as the taskbar sends it: the app minimizes itself (with its own
  // animation and state handling) and Windows activates the next window. Also works for elevated apps.
  // The post fails when a hung app's queue is full; ShowWindowAsync does not wait for the app.
  if (!U.PostMessageW(hwnd, 0x0112 /* WM_SYSCOMMAND */, 0xf020 /* SC_MINIMIZE */, 0)) U.ShowWindowAsync(hwnd, SW_MINIMIZE);
}

export function closeWindow(hwnd: HWND) {
  // "Fechar janela" on the taskbar is the system menu's Close (SC_CLOSE): the app handles it as if
  // its own close button was used (apps that close to the tray keep doing so); elevated apps take it too.
  if (!U.PostMessageW(hwnd, 0x0112 /* WM_SYSCOMMAND */, 0xf060 /* SC_CLOSE */, 0)) U.PostMessageW(hwnd, 0x0010 /* WM_CLOSE */, 0, 0);
}

// ---------- App identity (Store apps share one host exe) ----------

/**
 * The AppUserModelID of a Store app window. Such apps all show up as ApplicationFrameHost.exe;
 * the app itself owns the CoreWindow inside the frame, and its process knows its ID. The ID
 * opens the app again and finds its icon through shell:AppsFolder\\<id>.
 */
export function storeAppId(frame: HWND): string {
  const core = U.FindWindowExW(frame, null, wide("Windows.UI.Core.CoreWindow"), null) as HWND | null;
  if (!core) return "";
  U.GetWindowThreadProcessId(core, new Uint8Array(pidBuf.buffer));
  const handle = K.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pidBuf[0]!);
  if (!handle) return "";
  try {
    const len = new Uint32Array([textBuf.length]);
    if (K.GetApplicationUserModelId(handle, new Uint8Array(len.buffer), new Uint8Array(textBuf.buffer)) !== 0) return "";
    return Buffer.from(textBuf.buffer, 0, Math.max(0, len[0]! - 1) * 2).toString("utf16le");
  } finally {
    K.CloseHandle(handle);
  }
}


/**
 * The process that owns what a window shows: for a Store app frame (ApplicationFrameHost), the app
 * in its CoreWindow, not the frame host shared by every Store app; otherwise the window's own.
 */
export function appProcessOf(hwnd: HWND): number {
  const core = U.FindWindowExW(hwnd, null, wide("Windows.UI.Core.CoreWindow"), null) as HWND | null;
  return windowPid(core ?? hwnd);
}

/**
 * Ends a process at once, as the taskbar's "End task" (Settings > System > For developers) does:
 * TerminateProcess, no close request, so a hung app goes too. False when Windows refuses (an
 * elevated app from a normal dock).
 */
export function terminateProcess(pid: number): boolean {
  const handle = K.OpenProcess(0x1 /* PROCESS_TERMINATE */, 0, pid);
  if (!handle) return false;
  try {
    return !!K.TerminateProcess(handle, 1);
  } finally {
    K.CloseHandle(handle);
  }
}

export type EndVerdict = "end" | "gone" | "keep";

const exitCode = new Uint32Array(1);
const STILL_ACTIVE = 259;

/** What `handle` reads of its process (creation time, image path), judged; "gone" once it has exited (its object outlives it while handles remain). */
function judged(handle: Parameters<typeof K.CloseHandle>[0], verdict: (actual: { created: bigint; image: string }) => EndVerdict): EndVerdict {
  if (!K.GetExitCodeProcess(handle, new Uint8Array(exitCode.buffer)) || exitCode[0] !== STILL_ACTIVE) return "gone";
  const created = K.GetProcessTimes(handle, timeBytes[0], timeBytes[1], timeBytes[2], timeBytes[3]) ? timeBufs[0]![0]! : 0n;
  const size = new Uint32Array([textBuf.length]);
  const image = K.QueryFullProcessImageNameW(handle, 0, textBytes, new Uint8Array(size.buffer)) ? Buffer.from(textBuf.buffer, 0, size[0]! * 2).toString("utf16le") : "";
  return verdict({ created, image });
}

/**
 * terminateProcess for a pid known from earlier (a process sample): `verdict` judges what this one
 * handle reads of the process under the pid now, and the end goes through that same handle. The
 * pid may belong to another process by now, and read through another handle it could change
 * before the end. "gone": the process judged is no more; "refused": kept, or Windows refuses (an
 * elevated app from a normal dock).
 */
export function terminateProcessIf(pid: number, verdict: (actual: { created: bigint; image: string }) => EndVerdict): "ended" | "gone" | "refused" {
  const handle = K.OpenProcess(0x1 /* PROCESS_TERMINATE */ | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) {
    // No right to end it, or no process: reading it tells which.
    const query = K.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!query) return "gone";
    try {
      return judged(query, verdict) === "gone" ? "gone" : "refused";
    } finally {
      K.CloseHandle(query);
    }
  }
  try {
    const v = judged(handle, verdict);
    if (v !== "end") return v === "gone" ? "gone" : "refused";
    return K.TerminateProcess(handle, 1) ? "ended" : "refused";
  } finally {
    K.CloseHandle(handle);
  }
}

/**
 * The AppUserModelID of a packaged process (MSIX desktop apps such as ChatGPT), or "" for a plain
 * Win32 one. The taskbar shows such apps as their package entry: its name and its logo assets
 * (sized for the taskbar, unplated) instead of the exe's embedded icon.
 */
export function packagedAppId(pid: number): string {
  const handle = K.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return "";
  try {
    const len = new Uint32Array([textBuf.length]);
    if (K.GetApplicationUserModelId(handle, new Uint8Array(len.buffer), new Uint8Array(textBuf.buffer)) !== 0) return "";
    return Buffer.from(textBuf.buffer, 0, Math.max(0, len[0]! - 1) * 2).toString("utf16le");
  } finally {
    K.CloseHandle(handle);
  }
}

/**
 * The visible part of a window inside its window rect: Windows 10/11 frames carry invisible resize
 * borders that a thumbnail would show as empty margins. Null for a minimized window.
 */
export function visibleFrame(hwnd: HWND): Rect | null {
  if (U.IsIconic(hwnd)) return null;
  const outer = windowRect(hwnd);
  const r = new Int32Array(4);
  if (dwmapi.symbols.DwmGetWindowAttribute(hwnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, new Uint8Array(r.buffer), 16) !== 0) return null;
  const frame = { left: r[0]! - outer.left, top: r[1]! - outer.top, right: r[2]! - outer.left, bottom: r[3]! - outer.top };
  return frame.right > frame.left && frame.bottom > frame.top ? frame : null;
}


const clientToScreen = dlopen("user32.dll", { ClientToScreen: { args: ["ptr", "ptr"], returns: "i32" } }).symbols.ClientToScreen;

/**
 * A rectangle of the window's client area (ITaskbarList3::SetThumbnailClip's coordinates) inside
 * its window rect, as a DWM thumbnail's source takes it. Null for a minimized window.
 */
export function clientRectInWindow(hwnd: HWND, rect: Rect): Rect | null {
  if (U.IsIconic(hwnd)) return null;
  const outer = windowRect(hwnd);
  const p = new Int32Array(2);
  if (!clientToScreen(hwnd, new Uint8Array(p.buffer))) return null;
  const dx = p[0]! - outer.left;
  const dy = p[1]! - outer.top;
  return { left: rect.left + dx, top: rect.top + dy, right: rect.right + dx, bottom: rect.bottom + dy };
}

// ---------- Keyboard ----------

export const VK = {
  LWIN: 0x5b,
  MEDIA_NEXT: 0xb0,
  MEDIA_PREV: 0xb1,
  MEDIA_PLAY_PAUSE: 0xb3,
  VOLUME_MUTE: 0xad,
} as const;

/** Presses keys together, like a shortcut (Win+N): down in order, up in reverse. */
export function tapKeys(...vks: number[]) {
  for (const vk of vks) U.keybd_event(vk, 0, 0, 0);
  for (const vk of vks.toReversed()) U.keybd_event(vk, 0, 2 /* KEYEVENTF_KEYUP */, 0);
}

export function tapKey(vk: number) {
  U.keybd_event(vk, 0, 0, 0);
  U.keybd_event(vk, 0, 2 /* KEYEVENTF_KEYUP */, 0);
}

// ---------- System metrics ----------

const memBuf = new Uint8Array(64);
const memView = new DataView(memBuf.buffer);

export function memoryStatus() {
  memView.setUint32(0, 64, true);
  K.GlobalMemoryStatusEx(memBuf);
  const total = Number(memView.getBigUint64(8, true));
  const avail = Number(memView.getBigUint64(16, true));
  return { load: memView.getUint32(4, true), total, used: total - avail };
}

const times = new BigUint64Array(3);
const timeArgs = [0, 8, 16].map((offset) => new Uint8Array(times.buffer, offset, 8));
let lastTimes: [bigint, bigint, bigint] | null = null;

/** CPU usage 0..100 since the previous call. */
export function cpuUsage(): number {
  K.GetSystemTimes(timeArgs[0], timeArgs[1], timeArgs[2]);
  const now: [bigint, bigint, bigint] = [times[0]!, times[1]!, times[2]!];
  const prev = lastTimes;
  lastTimes = now;
  if (!prev) return 0;
  const idle = Number(now[0] - prev[0]);
  const total = Number(now[1] - prev[1] + (now[2] - prev[2]));
  return total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0;
}

const powerBuf = new Uint8Array(12);

/**
 * SYSTEM_POWER_STATUS: `plugged` is ACLineStatus 1 (on mains), `charging` BatteryFlag's bit 8, clear
 * on mains once the battery is full or held at a charge limit. BatteryFlag 255 is "unknown", 128 "no battery".
 */
export function powerStatus(): { hasBattery: boolean; percent: number; plugged: boolean; charging: boolean; secondsLeft: number | null } {
  K.GetSystemPowerStatus(powerBuf);
  const flag = powerBuf[1]!;
  const percent = powerBuf[2]!;
  const hasBattery = flag !== 128 && flag !== 255 && percent !== 255;
  // BatteryLifeTime: -1 while Windows does not know it (on mains, or still estimating).
  const life = new DataView(powerBuf.buffer).getUint32(4, true);
  return { hasBattery, percent, plugged: powerBuf[0] === 1, charging: hasBattery && (flag & 8) !== 0, secondsLeft: hasBattery && life !== 0xffffffff ? life : null };
}
