import { messageWindow, type MessageWindow } from "@tarve/core";
import { dlopen } from "./ffi";
import { activateWindow, type HWND, type Rect } from "./win32";

const user32 = dlopen("user32.dll", {
  SetWindowPos: { args: ["ptr", "i64", "i32", "i32", "i32", "i32", "u32"], returns: "i32" },
  SetLayeredWindowAttributes: { args: ["ptr", "u32", "u8", "u32"], returns: "i32" },
  SetClassLongPtrW: { args: ["ptr", "i32", "i64"], returns: "u64" },
  LoadCursorW: { args: ["ptr", "u64"], returns: "ptr" },
  SetCursorPos: { args: ["i32", "i32"], returns: "i32" },
  MonitorFromPoint: { args: ["u64", "u32"], returns: "ptr" },
  GetMonitorInfoW: { args: ["ptr", "ptr"], returns: "i32" },
  EnumDisplaySettingsW: { args: ["ptr", "u32", "ptr"], returns: "i32" },
});
const U = user32.symbols;

const WM_ACTIVATEAPP = 0x1c, WM_DISPLAYCHANGE = 0x7e, WM_KEYDOWN = 0x100, WM_MOUSEMOVE = 0x200, WM_MOUSEWHEEL = 0x20a;
const WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202, WM_RBUTTONDOWN = 0x204, WM_RBUTTONUP = 0x205;
const WS_POPUP = 0x80000000;
const WS_EX_TOPMOST = 0x8, WS_EX_TOOLWINDOW = 0x80, WS_EX_LAYERED = 0x80000;
const LWA_ALPHA = 0x2;
const HWND_TOPMOST = -1;
const SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40;
const GCLP_HCURSOR = -12;
const IDC_CROSS = 32515;

/** The window's title, by which a test finds it. */
export const OVERLAY_TITLE = "WindowsBar colour picker";

export type OverlayInput =
  /** The pointer moved (or a window appeared or went away under it). */
  | { type: "move" }
  /** A button went down or up at (x, y), physical screen px. */
  | { type: "down" | "up"; button: "left" | "right"; x: number; y: number }
  | { type: "key"; vk: number }
  /** The wheel turned, in WHEEL_DELTA units (120 a notch, positive away from the user). */
  | { type: "wheel"; delta: number }
  /** Another app's window took the foreground (Alt+Tab, Win, the lock screen). */
  | { type: "inactive" }
  /** A monitor was added, removed or changed resolution. */
  | { type: "display" };

const signed16 = (v: bigint) => (Number(v & 0xffffn) << 16) >> 16;

/**
 * What takes the pointer and the keyboard while a colour is picked: a top-level window over every
 * monitor, on a native thread of its own (messageWindow), layered at alpha 1 so it is not seen yet
 * takes every click, with the crosshair as its cursor. A click on it reaches no window below.
 * Made for one pick and disposed after it: nothing of it runs between picks.
 */
export class PickerOverlay {
  #window: MessageWindow;
  #hwnd: number;
  #at: Rect = { left: 0, top: 0, right: 0, bottom: 0 };

  constructor(onInput: (input: OverlayInput) => void) {
    this.#window = messageWindow({
      windowName: OVERLAY_TITLE,
      style: WS_POPUP,
      // Not WS_EX_NOACTIVATE: the keys (Esc, arrows) come to the foreground window.
      exStyle: WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
      messages: [WM_ACTIVATEAPP, WM_DISPLAYCHANGE, WM_KEYDOWN, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_RBUTTONDOWN, WM_RBUTTONUP],
      onMessage: (event) => {
        if (event.type !== "message") return;
        const { message, wParam, lParam } = event;
        if (message === WM_MOUSEMOVE) onInput({ type: "move" });
        else if (message === WM_ACTIVATEAPP) {
          if (!wParam) onInput({ type: "inactive" });
        } else if (message === WM_DISPLAYCHANGE) onInput({ type: "display" });
        else if (message === WM_KEYDOWN) onInput({ type: "key", vk: Number(wParam) });
        else if (message === WM_MOUSEWHEEL) onInput({ type: "wheel", delta: signed16(wParam >> 16n) });
        else {
          const at = this.#at;
          onInput({
            type: message === WM_LBUTTONDOWN || message === WM_RBUTTONDOWN ? "down" : "up",
            button: message === WM_LBUTTONDOWN || message === WM_LBUTTONUP ? "left" : "right",
            x: at.left + signed16(lParam),
            y: at.top + signed16(lParam >> 16n),
          });
        }
      },
    });
    this.#hwnd = Number(this.#window.hwnd);
    U.SetLayeredWindowAttributes(this.#hwnd, 0, 1, LWA_ALPHA);
    // DefWindowProc's WM_SETCURSOR shows the class cursor over the client area.
    U.SetClassLongPtrW(this.#hwnd, GCLP_HCURSOR, U.LoadCursorW(null, IDC_CROSS));
  }

  get hwnd(): HWND {
    return this.#hwnd;
  }

  /** Covers `rect` (physical px, every monitor) above the other topmost windows and takes the foreground. */
  show(rect: Rect) {
    this.#at = rect;
    U.SetWindowPos(this.#hwnd, HWND_TOPMOST, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    activateWindow(this.#hwnd);
  }

  dispose() {
    this.#window.dispose();
  }
}

/** Moves the pointer to (x, y), physical screen px. */
export function setCursorPos(x: number, y: number) {
  U.SetCursorPos(Math.round(x), Math.round(y));
}

/** MONITORINFOEXW: cbSize, rcMonitor, rcWork, dwFlags, then the device name (32 WCHARs). */
const monitorInfo = new Uint8Array(104);
new DataView(monitorInfo.buffer).setUint32(0, monitorInfo.length, true);
/** DEVMODEW: dmSize at 68, dmDisplayFrequency at 184. */
const devMode = new Uint8Array(220);
new DataView(devMode.buffer).setUint16(68, devMode.length, true);

/** The refresh rate (Hz) of the monitor at (x, y), physical px, or the nearest one; 0 when it tells none. */
export function refreshRateAt(x: number, y: number): number {
  // POINT by value: x in the low 32 bits, y in the high ones.
  const point = (BigInt(Math.round(y) >>> 0) << 32n) | BigInt(Math.round(x) >>> 0);
  const monitor = U.MonitorFromPoint(point, 2 /* MONITOR_DEFAULTTONEAREST */);
  if (!monitor || !U.GetMonitorInfoW(monitor, monitorInfo)) return 0;
  if (!U.EnumDisplaySettingsW(monitorInfo.slice(40), 0xffffffff /* ENUM_CURRENT_SETTINGS */, devMode)) return 0;
  const hz = new DataView(devMode.buffer).getUint32(184, true);
  return hz > 1 ? hz : 0;
}
