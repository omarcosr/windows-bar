import type { AppHandle, ScreenInfo, SizeEvent } from "@tarve/core";
import { waveBar } from "../config";
import { waveReach } from "../dock/wave-window";
import { DockWindow } from "../native/dock-window";
import { barScreen } from "../runtime/bar";
import { windowRect } from "../native/win32";
import { dockEdge } from "../services/taskbar-prefs";
import { windowOverlapPx } from "../theme";
import { barBeside } from "./drop";
import { createPopup, popupMotion } from "./popup";

/** Logical px between the dock and a popup beside it; with a wave's crest, between the bar's straight edge and the popup, at least as far as the crest rises and a little more. */
const GAP = 8;
const OVER_CREST = 4;

/** Physical px further from the dock's window a popup keeps for the bar's crest (dock/wave-window.tsx waveReach: its overshoot, and the app's colour it stands on, included): the gap is kept from the window, which reaches over the app past the bar's edge already (windowOverlapPx). */
export const wavePast = () => {
  if (!waveBar()) return 0;
  const scale = DockWindow.scale();
  return Math.max(0, Math.ceil(Math.max(GAP, waveReach() + OVER_CREST) * scale) - Math.round(GAP * scale) - Math.round(windowOverlapPx() * scale));
};

/**
 * Runs `ends` a hover popup's moment (`ms`) after the pointer left its tile and it, unless `stays()`
 * by then; still on its way from the tile (`onWay`), after the moment once more. `keep` holds the
 * timer under way, which a clearTimeout of it stops.
 */
export function leaveAfter(ms: number, stays: () => boolean, onWay: () => boolean, ends: () => void, keep: (timer: ReturnType<typeof setTimeout>) => void) {
  let again = true;
  const end = () => {
    if (stays()) return;
    if (again && onWay()) {
      again = false;
      keep(setTimeout(end, ms));
      return;
    }
    ends();
  };
  keep(setTimeout(end, ms));
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The side of a box its content lies against (flex `justify`): its start, middle or end. */
export type Lean = "start" | "center" | "end";
const LEANS: readonly [Lean, number][] = [
  ["start", 0],
  ["center", 0.5],
  ["end", 1],
];

/**
 * The monitor point `p` is on (this bar's when it is on none or unknown): its scale and the area a
 * popup there stays inside, the whole screen or its work area (without the taskbar and AppBars).
 */
export function monitorAt(screens: ScreenInfo[], p: { x: number; y: number } | null, workArea = false) {
  const hit = p && screens.find((s) => p.x >= s.x && p.x < s.x + s.width && p.y >= s.y && p.y < s.y + s.height);
  const screen = hit || barScreen(screens) || screens.find((s) => s.primary) || screens[0];
  if (!screen) return null;
  const { x, y, width, height } = workArea ? screen.workArea : screen;
  return { scale: screen.scale || 1, area: { x, y, width, height } };
}

/**
 * A popup window the size of its surface (node `surface`), on the monitor under the pointer (or the
 * point it was opened at), beside the dock: centred on `center` (along the dock, physical px), or
 * on that point, unless `at` places it elsewhere. It follows its surface's size while shown, unless
 * it keeps a room (`extent`).
 */
export function createDockPopup(
  surface: string,
  options: {
    workArea?: boolean;
    /** placePopup's dock thickness when there is no dock window. */
    fallback?: number;
    center?: (area: Rect) => number | null;
    at?: (width: number, height: number, gap: number, area: Rect) => { x: number; y: number } | null;
    /** Fades in and out whatever config.fadePopups says, unless the look moves nothing (createPopup). */
    fade?: boolean;
    /**
     * How far its surface ever reaches from the dock (logical px), across a bottom or top one, or
     * along a side one: its window then keeps that room as wide as the surface, from the opening on,
     * and never moves or resizes while the surface grows or shrinks in it (Windows would show the
     * frame drawn before at the window's new place for a frame). `fit` tells it what the surface takes
     * of it; the rest lets the pointer through.
     */
    extent?: () => number;
    /**
     * With an `extent`: where the surface's frame goes in the room (logical px): from its start across
     * the dock (`x`), and from the room's top beside a side dock (`y`, else 0); and the side of the
     * frame the surface lies against while its height moves (`lean`), the one that stays still on screen.
     */
    shifted?: (offset: { x: number; y: number; lean: Lean }) => void;
  } = {},
) {
  const popup = createPopup({ fade: options.fade });
  let handle: AppHandle | undefined;
  /** The surface's border box, logical px. */
  let size = { width: 0, height: 0 };
  let scale = 1;
  let area: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
  let pointer = 0;
  /** Where along the dock it was last centred (physical px). */
  let along = 0;
  /** Counts the surface's size events: one during a measure is at least as new as its answer. */
  let sizes = 0;
  let shown = false;
  let bounds: Rect | null = null;
  /** The last placement sent, so a re-render that changes nothing does not move the window again. */
  let placed = "";
  /** What the surface takes of the room (`fit`, logical px): its height at rest, the span its frame keeps until then, and its height now; null: not told yet. */
  let taken: { rest: number; span: number; now: number } | null = null;
  let offset: { x: number; y: number; lean: Lean } = { x: 0, y: 0, lean: "end" };
  /**
   * Beside a side dock, how the surface lies in the room since it was told its height: the share of
   * its height above the point of it that stays still while its height moves (`lean`), where that
   * point is (`at`, physical px from the room's top), and its height at rest then (physical px).
   */
  let lie: { lean: number; at: number; rest: number } | null = null;

  const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

  /**
   * Beside a side dock: the top of a frame `span` high in the room (physical px) and the side of it
   * the surface lies against. Told its height, the surface lies centred on its tile as far as the
   * room allows. As its height at rest changes, of its top, middle and bottom the one that stays
   * still is the one that brings it nearest that place with the frame inside the room: it is never
   * cut or shifted on its way, and rests there or near. On whole pixels: content laid out half a
   * pixel off takes a pixel more or less, and its height would change on the way.
   */
  const beside = (span: number): { top: number; lean: Lean } => {
    const room = bounds!.height;
    const tile = along - bounds!.y;
    const ideal = (height: number) => clamp(tile - height / 2, 0, Math.max(0, room - height));
    const whole = (top: number) => clamp(Math.round(top), 0, Math.max(0, Math.floor(room - span)));
    if (!taken) return { top: whole(ideal(span)), lean: "center" };
    const rest = taken.rest * scale;
    if (!lie) lie = { lean: 0.5, at: ideal(rest) + rest / 2, rest };
    else if (lie.rest !== rest) {
      const now = taken.now * scale;
      const top = lie.at - now * lie.lean;
      const inside = (k: number) => top + (now - span) * k >= -0.5 && top + now * k + span * (1 - k) <= room + 0.5;
      const off = (k: number) => Math.abs(top + (now - rest) * k - ideal(rest)) + (inside(k) ? 0 : room);
      const lean = LEANS.reduce((best, [, k]) => (off(k) < off(best) ? k : best), lie.lean);
      lie = { lean, at: top + now * lean, rest };
    }
    const { lean, at } = lie;
    return { top: whole(at - span * lean), lean: LEANS.find(([, k]) => k === lean)![0] };
  };

  /**
   * The surface where `taken` puts it in the room: centred on its tile across a bottom or top dock,
   * against the bar's side of the room (its end above a bottom dock, its start below a top one);
   * beside a side dock against the bar, where `beside` puts it. Only that part of the room shows and
   * takes the pointer.
   */
  const fitted = () => {
    if (!bounds || !options.extent) return;
    const edge = dockEdge();
    // Another panel mounts before it shows: its tile's, already.
    along = options.center?.(area) ?? pointer;
    const width = size.width * scale;
    // Before it tells, the surface's size as measured for the opening.
    const span = (taken?.span ?? size.height) * scale;
    if (!span || !width) return popup.shape(null);
    const across = edge === "bottom" || edge === "top";
    let left: number;
    let top: number;
    let lean: Lean;
    if (across) {
      left = clamp(along - bounds.x - width / 2, 0, Math.max(0, bounds.width - width));
      top = edge === "top" ? 0 : bounds.height - span;
      lean = edge === "top" ? "start" : "end";
    } else {
      left = edge === "left" ? 0 : Math.max(0, bounds.width - width);
      ({ top, lean } = beside(span));
    }
    const shift = { x: left / scale, y: across ? 0 : top / scale, lean };
    if (shift.x !== offset.x || shift.y !== offset.y || shift.lean !== offset.lean) options.shifted?.((offset = shift));
    // Until it tells, the whole depth: nothing of a content not yet measured is cut.
    popup.shape(taken ? { left, top, right: left + width, bottom: top + span } : { left, top: 0, right: left + width, bottom: bounds.height });
  };

  /** Where `place` puts the window now (physical px), and where along the dock it is centred. */
  const where = () => {
    const gap = Math.round(GAP * scale);
    const width = Math.ceil(size.width * scale);
    let height = Math.ceil(size.height * scale);
    if (options.extent) {
      const edge = dockEdge();
      const reach = Math.ceil(options.extent() * scale);
      height = edge === "bottom" || edge === "top" ? reach : Math.min(reach, area.height - 2 * gap);
    }
    const centre = options.center?.(area) ?? pointer;
    const { x, y } = options.at?.(width, height, gap, area) ?? DockWindow.placePopup(width, height, gap, area, centre, options.fallback, wavePast());
    return { x, y, width, height, centre };
  };

  const place = () => {
    if (!handle || !size.width) return;
    const { x, y, width, height, centre } = where();
    along = centre;
    popup.anchor(along);
    const key = `${x},${y},${width},${height},${scale}`;
    if (key === placed) return fitted();
    placed = key;
    // Another room (another tile, monitor or edge): the surface lies on its tile there anew.
    if (bounds?.x !== x || bounds.y !== y || bounds.width !== width || bounds.height !== height) lie = null;
    bounds = { x, y, width, height };
    // The room changes as it opens (hidden), and while shown only with its surface's width: hidden then until drawn at its new size.
    popup.place(bounds, scale, !!options.extent);
    fitted();
  };

  return {
    attach(app: AppHandle) {
      handle = app;
      popup.attach(app);
    },
    get shown() {
      return shown;
    },
    /** On screen: shown, or fading out after a close. */
    get visible() {
      return popup.visible;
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
    /**
     * The longest surface (logical px) that fits beside the dock on the monitor `locate` found, with
     * the gap to the dock (its wave) and to the screen's far edge: above a bottom dock, below a top
     * one, the whole height beside a side one.
     */
    room() {
      const gap = 2 * GAP * scale;
      const hwnd = DockWindow.handle();
      const dock = hwnd ? windowRect(hwnd) : null;
      const edge = dockEdge();
      let px = area.height - gap;
      if (edge === "bottom") px = (dock ? dock.top : area.y + area.height - (options.fallback ?? 56) * scale) - area.y - gap - wavePast();
      else if (edge === "top") px = area.y + area.height - (dock ? dock.bottom : area.y + (options.fallback ?? 56) * scale) - gap - wavePast();
      return Math.max(0, Math.floor(px / scale));
    },
    /** The surface's onSize. */
    resized({ borderBox }: SizeEvent) {
      sizes++;
      size = { width: borderBox.width, height: borderBox.height };
      if (shown) place();
    },
    place,
    /**
     * With an `extent`: what the surface takes of the room (logical px; null: not known yet): its
     * height at `rest`, the `span` its frame keeps until then, which covers it now and wherever it
     * moves to (only that part takes the pointer, from before the move starts), and its height `now`.
     * Null: another content (an opening, another panel), which lies on its tile anew.
     */
    fit(take: { rest: number; span: number; now: number } | null) {
      if (!take) lie = null;
      taken = take;
      fitted();
    },
    /** `visible`: called once its content is on screen, with how long the window takes from then to its place (createPopup). */
    show(how?: { activate?: boolean }, visible?: (settleMs: number) => void) {
      shown = true;
      place();
      popup.show(how, visible);
    },
    /**
     * With an `extent`: another content of `width` (logical px) is about to take the surface: where it
     * goes is set before it is drawn (its tile's), and the room's whole depth there shows until it
     * tells the span it takes (`fit`).
     */
    expect(width: number) {
      size = { width, height: size.height };
      taken = null;
      lie = null;
      fitted();
    },
    hide() {
      shown = false;
      placed = "";
      popup.hide();
    },
    /** Lets it go at once and hides it, but one that dropped goes back into the bar first (createPopup.leave). */
    leave(done?: () => void) {
      shown = false;
      placed = "";
      popup.leave(done);
    },
    /**
     * Whether it opens as a drop of the bar (drop.tsx): on screen, whether this opening does; else
     * whether one would where it would be placed now (its size and monitor as last told).
     */
    drops() {
      if (popup.visible) return popup.dropped;
      if (!handle || !size.width || !popupMotion(options.fade).drops) return false;
      return !!barBeside(where(), scale);
    },
    /** A close fading out stops where it is (createPopup.hold). */
    hold: () => popup.hold(),
    /** It takes the presses on its surface, without activating, and lets the rest through (`on`), or is as before (createPopup.absorb). */
    absorb: (on: boolean) => popup.absorb(on),
    /** Lets it go at once and fades it out (createPopup.close, its frames from `clock`); `done` once it is hidden. */
    close(done?: () => void, clock?: AppHandle) {
      shown = false;
      placed = "";
      popup.close(done, clock);
    },
    /** Whether the pointer is on its surface while shown. */
    pointerOver: () => shown && popup.pointerOver(),
    /** Whether the pointer is on its way to the surface from the dock while shown, where the bar's wave makes that way longer than the gap (wavePast): between them, across the surface. */
    onWay: () => shown && wavePast() > 0 && popup.pointerBetween(),
    /** What its window's view adds in the look's drop (createPopup, drop.tsx dropView). */
    frame: popup.frame,
    layer: popup.layer,
    surface: popup.surface,
    dress: popup.dress,
  };
}
