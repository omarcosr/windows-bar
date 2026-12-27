import { openUri, restart, shutDown, signOut, sleep } from "../native/desktop";
import { dlopen } from "../native/ffi";

/** Start's power and account actions, and the shell surfaces quick settings opens, the way Windows opens them. */

export { restart, shutDown, signOut, sleep };

const user32 = dlopen("user32.dll", {
  LockWorkStation: { args: [], returns: "i32" },
  AllowSetForegroundWindow: { args: ["u32"], returns: "i32" },
});

/** "Bloquear" in Start's account menu (LockWorkStation); false when Windows refused. */
export function lock(): boolean {
  return user32.symbols.LockWorkStation() !== 0;
}

/** The snipping overlay, what Win+Shift+S opens. */
export function openScreenSnip(): Promise<boolean> {
  return openUri("ms-screenclip:");
}

/** Quick settings' Cast: the shell's devices flow with the wireless displays, what Win+K opens. */
export function openCast(): Promise<boolean> {
  // A shell flyout closes only once it was active, and the dock never takes activation: hand the click's foreground rights over first.
  user32.symbols.AllowSetForegroundWindow(0xffffffff /* ASFW_ANY */);
  return openUri("ms-settings-connectabledevices:devicediscovery");
}
