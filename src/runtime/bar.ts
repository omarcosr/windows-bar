/**
 * Which bar this process draws. Each display's bar is a process of its own, with the whole app in it:
 * the main one, on the primary display, and one per other display (`--bar <x>,<y>`: that display's
 * origin on the virtual screen, physical px), which the main one starts and ends (bar-processes.ts).
 * Only the main one writes config.json, hides Windows' taskbars and holds the tray, the settings
 * window and the updater; the others ask it (bar-channel.ts).
 */

export interface BarDisplay {
  x: number;
  y: number;
}

const argument = process.argv[process.argv.indexOf("--bar") + 1];
const origin = process.argv.includes("--bar") ? /^(-?\d+),(-?\d+)$/.exec(argument ?? "") : null;
if (process.argv.includes("--bar") && !origin) throw new Error(`--bar takes a display's origin, "x,y": ${argument}`);

/** The display of a bar that is not the main one; null in the main one, which follows the primary display. */
export const barDisplay: BarDisplay | null = origin ? { x: Number(origin[1]), y: Number(origin[2]) } : null;

export const mainBar = barDisplay === null;

/**
 * Where Tarve boots a bar's pack from: the main bar, running from a pack, starts each bar from a copy of
 * it of that bar's own (bar-processes.ts). Only that bar's Tarve is to read it (bar-channel.ts).
 */
export const PACK_FOLDER = "TARVE_PACK_DIRECTORY";

/** The environment of a program this process starts: a bar's PACK_FOLDER stays with it. */
export function launchEnv(): NodeJS.ProcessEnv {
  if (mainBar || process.env[PACK_FOLDER] === undefined) return process.env;
  const { [PACK_FOLDER]: _, ...env } = process.env;
  return env;
}

/** This bar's display among `screens`: undefined while it is unplugged. */
export function barScreen<S extends BarDisplay & { primary: boolean }>(screens: readonly S[]): S | undefined {
  return barDisplay ? screens.find((s) => s.x === barDisplay.x && s.y === barDisplay.y) : screens.find((s) => s.primary);
}

/** What a bar tells the main one. */
export type ToMain =
  /** Settings it changed, by top-level key: the main one writes them and tells every bar. `seq` counts these messages of the bar. */
  | { type: "config"; changed: Record<string, unknown>; seq: number }
  /** Its window lies in its place on its display (true), or no longer: Windows' taskbar there may be hidden, or comes back. */
  | { type: "placed"; on: boolean }
  /** Its window, once it is the dock's (before it docks its AppBar): the strip of a bar that ends unplaced is let go by it. */
  | { type: "window"; hwnd: number }
  /** Opens the settings window on a page, at a placed widget's options or at a panel's (gallery/Gallery.tsx openGalleryAt). */
  | { type: "settings"; page?: string; widget?: string; panel?: string };

/** What the main one tells a bar. */
export type FromMain =
  /**
   * The whole configuration, secrets in plain text: first of all, then after each change. `ack`: the
   * last of this bar's config messages it holds.
   */
  | { type: "config"; config: Record<string, unknown>; ack: number }
  /** The settings window opened or closed (dockUi.editing). */
  | { type: "editing"; on: boolean }
  /** The thickness of Windows' taskbar in logical px, as the main one measured it (a bar cannot once it auto-hides): first of all, then after each change. */
  | { type: "taskbarHeight"; height: number }
  | { type: "quit" };
