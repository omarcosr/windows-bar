import { messageWindow, type MessageWindow } from "@tarve/core";
import { dlopen } from "./ffi";
import { cursorPos, type Rect } from "./win32";
import { barDisplay } from "../runtime/bar";

const user32 = dlopen("user32.dll", {
  SetWindowPos: { args: ["ptr", "i64", "i32", "i32", "i32", "i32", "u32"], returns: "i32" },
  SetLayeredWindowAttributes: { args: ["ptr", "u32", "u8", "u32"], returns: "i32" },
  MonitorFromPoint: { args: ["u64", "u32"], returns: "ptr" },
  GetMonitorInfoW: { args: ["ptr", "ptr"], returns: "i32" },
  GetMouseMovePointsEx: { args: ["u32", "ptr", "ptr", "i32", "u32"], returns: "i32" },
});
const U = user32.symbols;

const WM_MOUSEMOVE = 0x200;
const WS_POPUP = 0x80000000;
const WS_EX_TOPMOST = 0x8, WS_EX_TOOLWINDOW = 0x80, WS_EX_LAYERED = 0x80000, WS_EX_NOACTIVATE = 0x8000000;
const LWA_ALPHA = 0x2;
const HWND_TOPMOST = -1;
const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40, SWP_HIDEWINDOW = 0x80;
/** Posted to the window's own thread: the JS thread does not wait for it. */
const SWP_ASYNCWINDOWPOS = 0x4000;

/** Physical bounds of this bar's display (runtime/bar.ts), the one the dock lays itself on (DockWindow.layout): the primary one for the main bar. */
export function barMonitor(): Rect {
  // POINT by value: x in the low 32 bits, y in the high ones.
  const at = barDisplay ? (BigInt(barDisplay.y >>> 0) << 32n) | BigInt(barDisplay.x >>> 0) : 0n;
  const mon = U.MonitorFromPoint(at, barDisplay ? 2 /* MONITOR_DEFAULTTONEAREST */ : 1 /* MONITOR_DEFAULTTOPRIMARY */);
  const info = new DataView(new ArrayBuffer(40));
  info.setUint32(0, 40, true);
  U.GetMonitorInfoW(mon, new Uint8Array(info.buffer));
  return { left: info.getInt32(4, true), top: info.getInt32(8, true), right: info.getInt32(12, true), bottom: info.getInt32(16, true) };
}

const sameRect = (a: Rect, b: Rect) => a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

const GMMP_USE_DISPLAY_POINTS = 1;
/** MOUSEMOVEPOINT: x, y, time, dwExtraInfo (pointer-sized). */
const MOVE_POINT_SIZE = 24;
const movePoint = new DataView(new ArrayBuffer(MOVE_POINT_SIZE));
const movePointOut = new DataView(new ArrayBuffer(MOVE_POINT_SIZE));
/**
 * When the mouse (or pen) last moved the pointer to (x, y) physical px: that point's time in
 * Windows' history of the last 64 mouse moves, null when it is not there. Keyboard, wheel and
 * button input add no point, nor do the moves Windows makes up for a resting pointer; absolute
 * devices' points are kept at 0..65535, not display coordinates, so they are not found.
 */
function moveTime(x: number, y: number): number | null {
  // The history keeps coordinates as 16 bits: negative ones are found masked.
  movePoint.setInt32(0, x & 0xffff, true);
  movePoint.setInt32(4, y & 0xffff, true);
  const n = U.GetMouseMovePointsEx(MOVE_POINT_SIZE, new Uint8Array(movePoint.buffer), new Uint8Array(movePointOut.buffer), 1, GMMP_USE_DISPLAY_POINTS);
  return n > 0 ? movePointOut.getUint32(8, true) : null;
}

/**
 * The thin strip Windows' auto-hide taskbar leaves at its screen edge, which brings it back when
 * the pointer moves onto it: a top-level window on a native thread of its own (messageWindow),
 * layered at alpha 1 so it is not seen yet takes the pointer, topmost and never activated.
 * `onTouch` runs when the pointer moves on it while it is shown.
 */
export class EdgeSensor {
  #window: MessageWindow;
  #hwnd: number;
  /** Where it is shown (physical px), null while hidden. */
  #at: Rect | null = null;
  /** The pointer at the last move it got (or when it was shown), and the mouse's move there (moveTime). */
  #last: { x: number; y: number; time: number | null } = { x: 0, y: 0, time: null };

  constructor(onTouch: () => void) {
    this.#window = messageWindow({
      windowName: "WindowsBar auto-hide edge",
      style: WS_POPUP,
      exStyle: WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
      messages: [WM_MOUSEMOVE],
      onMessage: (event) => {
        const at = this.#at;
        if (event.type !== "message" || !at) return;
        const x = at.left + ((Number(event.lParam & 0xffffn) << 16) >> 16);
        const y = at.top + ((Number((event.lParam >> 16n) & 0xffffn) << 16) >> 16);
        // Windows also sends WM_MOUSEMOVE when a window appears or goes away under a resting
        // pointer (this one too), always at the pointer's own position: a new position is a real
        // move, the same one only with a newer move in the mouse's history. Absolute devices
        // (pen, tablet, remote desktop) leave no point at display coordinates, so for them only a
        // new position counts.
        const time = moveTime(x, y);
        const last = this.#last;
        this.#last = { x, y, time };
        if (x === last.x && y === last.y && (time === null || time === last.time)) return;
        onTouch();
      },
    });
    this.#hwnd = Number(this.#window.hwnd);
    U.SetLayeredWindowAttributes(this.#hwnd, 0, 1, LWA_ALPHA);
  }

  get hwnd() {
    return this.#hwnd;
  }

  /** Shows it over `rect` (physical px), above the other topmost windows. */
  show(rect: Rect) {
    if (this.#at && sameRect(this.#at, rect)) return;
    this.#at = rect;
    const p = cursorPos();
    this.#last = { ...p, time: moveTime(p.x, p.y) };
    U.SetWindowPos(this.#hwnd, HWND_TOPMOST, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
  }

  /** Whether `p` (physical px) is on it while it is shown. */
  contains(p: { x: number; y: number }) {
    const at = this.#at;
    return !!at && p.x >= at.left && p.x < at.right && p.y >= at.top && p.y < at.bottom;
  }

  hide() {
    if (!this.#at) return;
    this.#at = null;
    U.SetWindowPos(this.#hwnd, 0, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_ASYNCWINDOWPOS);
  }

  dispose() {
    this.#at = null;
    this.#window.dispose();
  }
}
