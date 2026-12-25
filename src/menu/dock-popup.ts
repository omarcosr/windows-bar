import type { AppHandle, ScreenInfo, SizeEvent } from "@tarve/core";
import { DockWindow } from "../native/dock-window";
import { createPopup } from "./popup";

/** Logical px between the dock and a popup beside it. */
const GAP = 8;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The monitor point `p` is on (the primary one when it is on none or unknown): its scale and the
 * area a popup there stays inside, the whole screen or its work area (without the taskbar and AppBars).
 */
export function monitorAt(screens: ScreenInfo[], p: { x: number; y: number } | null, workArea = false) {
  const hit = p && screens.find((s) => p.x >= s.x && p.x < s.x + s.width && p.y >= s.y && p.y < s.y + s.height);
  const screen = hit || screens.find((s) => s.primary) || screens[0];
  if (!screen) return null;
  const { x, y, width, height } = workArea ? screen.workArea : screen;
  return { scale: screen.scale || 1, area: { x, y, width, height } };
}

/**
 * A popup window the size of its surface (node `surface`), on the monitor under the pointer (or the
 * point it was opened at), beside the dock: centred on `center` (along the dock, physical px), or
 * on that point, unless `at` places it elsewhere. It follows its surface's size while shown.
 */
export function createDockPopup(
  surface: string,
  options: {
    workArea?: boolean;
    /** placePopup's dock thickness when there is no dock window. */
    fallback?: number;
    center?: (area: Rect) => number | null;
    at?: (width: number, height: number, gap: number, area: Rect) => { x: number; y: number } | null;
  } = {},
) {
  const popup = createPopup();
  let handle: AppHandle | undefined;
  /** The surface's border box, logical px. */
  let size = { width: 0, height: 0 };
  let scale = 1;
  let area: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
  let pointer = 0;
  /** Counts the surface's size events: one during a measure is at least as new as its answer. */
  let sizes = 0;
  let shown = false;
  let bounds: Rect | null = null;
  /** The last placement sent, so a re-render that changes nothing does not move the window again. */
  let placed = "";

  const place = () => {
    if (!handle || !size.width) return;
    const width = Math.ceil(size.width * scale);
    const height = Math.ceil(size.height * scale);
    const gap = Math.round(GAP * scale);
    const { x, y } =
      options.at?.(width, height, gap, area) ?? DockWindow.placePopup(width, height, gap, area, options.center?.(area) ?? pointer, options.fallback);
    const key = `${x},${y},${width},${height},${scale}`;
    if (key === placed) return;
    placed = key;
    bounds = { x, y, width, height };
    popup.place(bounds, scale);
  };

  return {
    attach(app: AppHandle) {
      handle = app;
      popup.attach(app);
    },
    get shown() {
      return shown;
    },
    get scale() {
      return scale;
    },
    /** Where it was last placed, physical px. */
    get bounds() {
      return bounds;
    },
    /**
     * Reads the monitor under `point` (physical screen px), or under the pointer when none is given;
     * false when `still()` turned false meanwhile.
     */
    async locate(still: () => boolean, point?: { x: number; y: number }) {
      if (!handle) return false;
      const { screens, cursor } = await handle.screens();
      if (!still()) return false;
      const p = point ?? cursor;
      const at = monitorAt(screens, p, options.workArea);
      if (at) ({ scale, area } = at);
      pointer = DockWindow.along(p, area);
      return true;
    },
    /**
     * Takes the size of the content as it is now, also when it was just written. A hidden window
     * is not laid out until it shows (docs/tarve-gaps.md): placed at the previous content's size,
     * it moved once shown. False when `still()` turned false meanwhile.
     */
    async measure(still: () => boolean) {
      const seen = sizes;
      // A store write is drawn two microtasks later, after this request would have gone out, so
      // Tarve answered with the previous content: drawn first, the answer is the content written.
      handle?.update();
      const box = (await handle?.layoutAsync([surface]))?.[surface];
      if (!still()) return false;
      if (box && sizes === seen) size = { width: box.borderWidth, height: box.borderHeight };
      return true;
    },
    /** The surface's onSize. */
    resized({ borderBox }: SizeEvent) {
      sizes++;
      size = { width: borderBox.width, height: borderBox.height };
      if (shown) place();
    },
    place,
    show(how?: { activate?: boolean }) {
      shown = true;
      place();
      popup.show(how);
    },
    hide() {
      shown = false;
      placed = "";
      popup.hide();
    },
    /** Whether the pointer is on its surface while shown. */
    pointerOver: () => shown && popup.pointerOver(),
  };
}
