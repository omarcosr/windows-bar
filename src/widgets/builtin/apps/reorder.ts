import { store } from "@tarve/core";
import { hidePreview } from "../../../menu/window-preview";
import { ui } from "../../../theme";
import { widgetDragProps } from "../../../dock/state";
import { DockWindow } from "../../../native/dock-window";
import { cursorPos, windowRect } from "../../../native/win32";
import { dragTimer } from "./file-drop";
import type { Item } from "./item";

/**
 * Reordering by dragging a button sideways, as on the taskbar. Windows keeps the order of its pins
 * in Explorer's memory and writes Taskband\Favorites itself; IPinnedList3 (CLSID_TaskbarPin) has no
 * move, and its Modify silently ignores pins from other processes on Windows 11, so the order cannot
 * be written to the Windows taskbar from here. The dock keeps its own order instead, in the widget's
 * `order` (pins, dock pins and open apps alike); buttons it does not know keep Windows' place.
 */
export const appDrag = store({ instance: "", source: "", over: "" });

export function appDragProps(instance: string, item: Item, onMove: (source: string, target: string) => void) {
  const key = item.orderKey;
  // The buttons cover this widget's slot and the innermost drop target takes a drop, so a widget
  // dragged along the dock lands here as on the slot (dock/state.ts).
  const widget = widgetDragProps(instance);
  return {
    draggable: true,
    dropTarget: true,
    onDragStart: () => {
      hidePreview(true);
      clearTimeout(dragTimer);
      appDrag.instance = instance;
      appDrag.source = key;
    },
    onDragEnter: (source: string) => {
      if (appDrag.source && appDrag.instance === instance) appDrag.over = key;
      else widget.onDragEnter(source);
    },
    // Leaving a button keeps it as the target: past the last (or first) one the dragged button
    // stays at that end, as on the taskbar; entering another button retargets it. A dragged
    // widget is let go, and the button entered next (Tarve sends the leave first) takes it again.
    onDragLeave: widget.onDragLeave,
    onDrop: (event: { source: string }) => {
      const source = appDrag.instance === instance ? appDrag.source : "";
      // Cleared first: the new order renders with no slide left to ease back.
      appDrag.instance = "";
      appDrag.source = "";
      appDrag.over = "";
      if (source) onMove(source, key);
      else widget.onDrop(event);
    },
    onDragEnd: () => {
      // Not dropped on a button (released past the end of the group): it lands where it was
      // shown, if still on the bar; released off the bar, it goes back, as on the taskbar.
      const source = appDrag.instance === instance ? appDrag.source : "";
      const over = appDrag.over;
      appDrag.instance = "";
      appDrag.source = "";
      appDrag.over = "";
      if (source && over && source !== over && pointerOnDock()) onMove(source, over);
    },
  };
}

/**
 * How far each visible button's look slides while one is dragged, in px along the bar: the dragged
 * one moves to where it will land and the ones it passes make room, as the taskbar's icons do.
 * The slots themselves stay put, so the button under the pointer is the place it lands on.
 */
export function appShifts(instance: string, keys: readonly string[], slots: readonly number[]): number[] {
  const shifts = keys.map(() => 0);
  if (appDrag.instance !== instance || !appDrag.source || !appDrag.over || appDrag.source === appDrag.over) return shifts;
  const source = keys.flatMap((k, i) => (k === appDrag.source ? [i] : []));
  const target = keys.flatMap((k, i) => (k === appDrag.over ? [i] : []));
  if (!source.length || !target.length) return shifts;
  const px = (i: number) => slots[i]! * ui.app.slot;
  const width = source.reduce((a, i) => a + px(i), 0);
  let passed = 0;
  if (source[0]! < target[0]!) {
    // Moving forward: it lands after the target; the buttons in between step back.
    for (let i = source[source.length - 1]! + 1; i <= target[target.length - 1]!; i++) {
      shifts[i] = -width;
      passed += px(i);
    }
    for (const i of source) shifts[i] = passed;
  } else {
    for (let i = target[0]!; i < source[0]!; i++) {
      shifts[i] = width;
      passed += px(i);
    }
    for (const i of source) shifts[i] = -passed;
  }
  return shifts;
}

/** `items` in the saved order: known buttons take the saved sequence, unknown ones keep their place. */
export function applyOrder(items: Item[], order: readonly string[] | undefined): Item[] {
  if (!order?.length) return items;
  const rank = new Map(order.map((k, i) => [k, i]));
  const known = items.filter((i) => rank.has(i.orderKey)).sort((a, b) => rank.get(a.orderKey)! - rank.get(b.orderKey)!);
  let next = 0;
  return items.map((i) => (rank.has(i.orderKey) ? known[next++]! : i));
}

/** The pointer is on the dock's window (the bar), in physical screen px. */
function pointerOnDock(): boolean {
  const hwnd = DockWindow.handle();
  if (!hwnd) return false;
  const r = windowRect(hwnd);
  const p = cursorPos();
  return p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;
}
