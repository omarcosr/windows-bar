export const WS_EX_TOOLWINDOW = 0x80;
export const WS_EX_APPWINDOW = 0x40000;
/** Like a tool window, off the taskbar unless it also has WS_EX_APPWINDOW (Microsoft's taskbar rules). */
export const WS_EX_NOACTIVATE = 0x8000000;

/**
 * Whether a top-level window's extended style and owner status allow it on the bar.
 * When `hideToolWindows` is true, WS_EX_TOOLWINDOW is excluded even if WS_EX_APPWINDOW is also set.
 */
export function shouldListWindowStyle(exStyle: number, owned: boolean, hideToolWindows: boolean): boolean {
  if (hideToolWindows && (exStyle & WS_EX_TOOLWINDOW)) return false;
  if ((exStyle & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) && !(exStyle & WS_EX_APPWINDOW)) return false;
  if (owned && !(exStyle & WS_EX_APPWINDOW)) return false;
  return true;
}
