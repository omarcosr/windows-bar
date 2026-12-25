import type { AppHandle } from "@tarve/core";
import { hidePreview } from "../../../menu/window-preview";
import { cycleApp, launch, launchAsAdmin } from "../../../services/windows";
import { DockWindow } from "../../../native/dock-window";
import type { Item } from "./item";

/** The last mouse press on the dock: its button and the Shift/Ctrl state Tarve reports with it (pointerEvents). */
export let lastPress: { button: number; shift: boolean; ctrl: boolean; at: number } | null = null;
/** Each Apps instance's buttons, for the middle click (released over one of them). */
export const middleTargets = new Map<string, { id: string; launch: string }[]>();
let pressWatchers = 0;
let stopPresses: (() => void) | null = null;

/** The press that led to this click or context menu, if it was made with `button`. */
export function pressWith(button: number) {
  const p = lastPress;
  return p && p.button === button && Date.now() - p.at < 5000 ? p : null;
}

/** Follows the dock's mouse presses while an Apps widget is shown (one listener for all of them). */
export function watchPresses(app: AppHandle): () => void {
  if (pressWatchers++ === 0) {
    stopPresses = app.onEvent((event) => {
      if (event.type !== "pointer" || event.phase === "wheel") return;
      if (event.phase === "down") {
        lastPress = { button: event.button ?? 0, shift: event.shiftKey, ctrl: event.ctrlKey, at: Date.now() };
        return;
      }
      // Middle button released over an app's button: a new instance, as on the taskbar.
      if (event.button !== 1 || !pressWith(1)) return;
      for (const items of middleTargets.values()) {
        const target = items.find((t) => DockWindow.pointerOn(t.id));
        if (!target) continue;
        hidePreview(true);
        launch(target.launch);
        return;
      }
    });
  }
  return () => {
    if (--pressWatchers === 0) {
      stopPresses?.();
      stopPresses = null;
    }
  };
}

/**
 * A left click with Shift/Ctrl, as on the taskbar: Shift = new instance, Ctrl+Shift = as administrator
 * (the "runas" verb), Ctrl = the app's next window. False for a plain click.
 */
export function modifiedClick(item: Item): boolean {
  const press = pressWith(0);
  if (!press || !(press.shift || press.ctrl)) return false;
  hidePreview(true);
  if (press.shift && press.ctrl) launchAsAdmin(item.launch);
  else if (press.shift) launch(item.launch);
  else cycleApp(item.key, item.launch);
  return true;
}
