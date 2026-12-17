import { store } from "@tarve/core";
import { dlopen } from "./ffi";
import type { Pixels } from "./shell-core";
import { iconsHere } from "./shell-here";

const user32 = dlopen("user32.dll", {
  GetDpiForSystem: { args: [], returns: "u32" },
});

const display = store({ scale: 0 });

/**
 * Physical pixels per logical pixel in the dock's window (setDockScale); a render that reads it
 * renders again when it changes. Until that is known, the system DPI: the primary display's at
 * sign-in, which a later scale change leaves behind.
 */
export function systemScale() {
  if (display.scale) return display.scale;
  try {
    return (user32.symbols.GetDpiForSystem() || 96) / 96;
  } catch {
    return 1;
  }
}

/** Sets the dock window's scale; returns whether it changed. */
export function setDockScale(scale: number) {
  if (!(scale > 0) || scale === display.scale) return false;
  display.scale = scale;
  return true;
}

/**
 * The file's shell icon as RGBA at `size` physical pixels, or null when the shell has none (see
 * shell-core.ts), read on the calling thread. App icons go through services/icons.ts instead,
 * which reads them off the dock's thread.
 */
export function shellIconPixels(path: string, size: number): Pixels | null {
  return iconsHere().shellIconPixels(path, size);
}