import { Scroll, View, closestProps, component, computed, createRef, signal, store, viewport, type AppHandle, type Child, type Ref, type Signal, type SizeEvent, type Transform } from "@tarve/core";
import { Window } from "../window";
import { dockUi, widgetDrag } from "../dock/state";
import { POPUP_RENDERER, surfaceChanged } from "../dock/surfaces";
import { lookMove, panelLook, panelLookOf, type PanelId, type PanelLook } from "../panels/options";
import { DockWindow } from "../native/dock-window";
import { wheelAtPointer } from "../native/pointer-return";
import { cursorPos, doubleClickBox, mouseButtonDown, windowRect } from "../native/win32";
import { releaseTrayIcon } from "../services/taskbar-host";
import { dockEdge } from "../services/taskbar-prefs";
import { createDockPopup, type Lean } from "./dock-popup";
import { hideTip, holdTip } from "./hover-tip";
import { mayOpenOnHover, registerSurface, surfaceOpened } from "./on-screen";
import { onMenuChoice, onUnblock } from "./hover-blocks";
import { panelLife, type LifeWindow } from "./panel-life";
import { areaTarget, currentKey, heightMoves, newStack, popPage, pushPage, relation, reservedHeight, settleAll, settlePage, type PageStack } from "./panel-stack";
import { pressGate, pressPlace } from "./panel-press";
import { popupTheme, popupSurface } from "./popup";
import { takePanelLook } from "./look";
import { holdPeek } from "./widget-peek";

/**
 * The dock's panels: a popup window above the tiles that hosts whichever panel is open (the
 * processor, the disks…), as the taskbar opens its flyouts; two that take turns, so that one panel
 * fades into another (Slot). A panel is a PanelSpec; its View draws
 * the page `panelPage()` names, and showPage/backPage move between pages, sliding and fading while
 * the panel's height follows. Every movement is a native transition (Tarve steps and retargets it:
 * turned around half-way it goes back from where it is), and the window itself only moves and fades
 * as it opens and closes (createPopup), so its content is not drawn again for that. The entrance,
 * the page area's height and the room the window keeps are bound styles (signals): they change
 * without running the panel's View again; only a change of pages renders.
 *
 * Another window can draw a panel on a surface of its own (panelPreview: the settings window's
 * preview): its panel, pages, room, look and the state its panel keeps (panelState) are its own.
 */

export interface PanelSpec {
  /** Identity: the same panel opened from the same tile closes it. */
  id: string;
  /** The surface's width, logical px. */
  width: number;
  /** Draws the page panelPage() names. */
  View: () => Child;
  /** Holds what the panel needs only while it is open (pollers); the function it returns lets them go. */
  acquire?: () => () => void;
  /** Called once per opening that stays open, when its entrance has run (window, surface and content still); never after a close. */
  onOpened?: () => void;
}

/** How openPanel/togglePanel open a panel. */
export interface PanelOpenOptions {
  /** The first page, instead of "main": Esc on it closes the panel. */
  page?: string;
}

const TITLE = "WindowsBar Panel";
const FRAME = "pn-frame";
const PREVIEW_FRAME = "pn-preview";
/** The surface's padding above and below its pages; across, each page pads itself, inside the clip a page change needs. */
const PAD_Y = 14;
export const PAGE_PAD = 16;
/** What the surface adds to its pages' height: the padding and its 1 px border. */
const CHROME = 2 * PAD_Y + 2;
/** How far a page slides as it comes in or goes. */
const SHIFT = 36;

/** The width a panel `width` wide leaves its content (a chart's). */
export const panelContentWidth = (width: number) => width - 2 - 2 * PAGE_PAD;

/** Where the frame lies in the popup's window: against its end above a bottom dock, else its start (beside a side dock, the frame's margin puts it on its tile). */
const pinEdge = () => (dockEdge() === "bottom" ? "end" : "start");

/** Where the entrance grows from: the bar's side of the surface, by the tile. */
function entrance(on: boolean): Transform {
  const edge = dockEdge();
  const origin = { originX: edge === "left" ? 0 : edge === "right" ? 1 : 0.5, originY: edge === "top" ? 0 : edge === "bottom" ? 1 : 0.5 };
  if (!on) return { scale: 1, x: 0, y: 0, ...origin };
  const away = 10;
  return {
    scale: 0.94,
    x: edge === "left" ? -away : edge === "right" ? away : 0,
    y: edge === "top" ? -away : edge === "bottom" ? away : 0,
    ...origin,
  };
}

/** One place a panel is drawn, with its own panel, pages, heights and room. */
interface Surface {
  /** Its outer node's id. */
  readonly frame: string;
  readonly state: {
    id: string;
    /** Bumped by each opening: the surface mounts again, ready for its entrance. */
    opened: number;
    /** The tallest surface that fits beside the dock, logical px. */
    room: number;
    stack: PageStack;
    /** Pages are changing (one fades, or the height moves after a change): they lie against the edge that stays still. */
    changing: boolean;
  };
  /** The panel it shows. */
  readonly spec: () => PanelSpec | null;
  /** Each drawn page's own height (onSize), by key. */
  readonly heights: Record<string, number>;
  /** The page area's height: the current page's, or the one it heads for while pages change (0 before a page is measured). */
  target: number;
  /** The area's height is moving to `target`, natively, until its transitionEnd (heightMoves). */
  heightMoving: boolean;
  /** The key of the page that came back (back or Esc) with the last page change: it comes in where it rests, fading in without sliding. */
  returned: string;
  /** The area height the frame keeps room for meanwhile (reservedHeight): a preview's window does not move under it, and the popup keeps it inside its room. */
  reserve: number;
  /** The page area's height as last laid out (its onSize, on every frame it moves): where a height move starts from. */
  areaShown: number;
  // Bound styles: set, they restyle their node without running the panel's View.
  readonly areaHeight: Signal<number | "auto">;
  readonly frameMin: Signal<number>;
  /** The frame's margins in the popup's room: they put it on its tile there (createDockPopup's `shifted`). */
  readonly frameMargin: Signal<{ left: number; top: number }>;
  /** The dock's popup's: the side of the frame the surface lies against while its height moves, and of the area its pages lie against, the one that stays still on screen (createDockPopup's `shifted`). */
  readonly lean: Signal<Lean>;
  /** The area clips its pages, but while they change only what it draws (Page: the current page takes the pointer where it rests). */
  readonly areaOpen: Signal<boolean>;
  readonly areaOverflow: Signal<"visible" | "hidden">;
  readonly areaMask: Signal<string>;
  readonly surfaceTransform: Signal<Transform>;
  /** The current page's presses and keys: what pageAct() lets through (pressGate). */
  readonly presses: ReturnType<typeof pressGate>;
  /** The key of the page the last press went down on while it was the current one; "" when it was not. */
  pressOn: string;
  /** The place of the last press on the surface, held until the pointer leaves it (pressPlace): what it did may have put another control there, a page or a row that opened. */
  readonly place: ReturnType<typeof pressPlace>;
  /** The last press went down on the place of the one before it: a destructive control takes no click of it. */
  pressRefused: boolean;
  /** While the place is held, no destructive control looks as if it would take the pointer. */
  readonly placeHeld: Signal<boolean>;
  /** The frame's node, measured to tell where in its window a pointer point is (pointerAt). */
  readonly frameNode: Ref;
  /** Set as its close begins, until a panel mounts in it again: no page of it takes input while it fades out. */
  closing: boolean;
  /** The dock's popup window it is drawn in (none for a preview's). */
  readonly slot?: Slot;
}

type DockPopup = ReturnType<typeof createDockPopup>;

/**
 * One of the dock's two popup windows, which take turns: a panel that comes in from another tile
 * enters in the one off screen, placed and drawn there, while the one before fades out. Each is as
 * wide as its panel and never moves or resizes while it can be seen.
 */
interface Slot {
  readonly surface: Surface;
  readonly popup: DockPopup;
  handle?: AppHandle;
  /** The panel it shows, and the tile it came from. */
  spec: PanelSpec | null;
  anchor: string;
  /** The end of panelLife's close under way in it, until another panel shows in its place. */
  ending: (() => void) | null;
  /** The hides it is to report to panelLife: those of its closes that ended. */
  reports: number;
  /** What lets go the pollers of the panel it shows, let go meanwhile (a close, a switch): run once it shows it no more. */
  releases: (() => void)[];
}

function newSurface(frame: string, spec: () => PanelSpec | null, slot?: Slot): Surface {
  const state = store({ id: "", opened: 0, room: 640, stack: newStack() as PageStack, changing: false });
  const areaOpen = signal(false);
  return {
    frame,
    state,
    areaOpen,
    areaOverflow: computed(() => (areaOpen.value ? "visible" : "hidden")),
    areaMask: computed(() => (areaOpen.value ? "linear-gradient(#000, #000)" : "none")),
    spec,
    heights: {},
    target: 0,
    heightMoving: false,
    returned: "",
    reserve: 0,
    areaShown: 0,
    areaHeight: signal<number | "auto">("auto"),
    frameMin: signal(0),
    frameMargin: signal({ left: 0, top: 0 }),
    lean: signal<Lean>("end"),
    surfaceTransform: signal<Transform>(entrance(false)),
    presses: pressGate(),
    pressOn: "",
    place: pressPlace(doubleClickBox),
    pressRefused: false,
    placeHeld: signal(false),
    frameNode: createRef(),
    closing: false,
    slot,
  };
}

/** The look the user gave the panel `s` shows (panels/options.ts): its width, corners, fill, motion, height, density and text. */
/** The looks previews draw with: as the panel's, holding still (its live values would keep the settings window repainting). */
const stillLooks = new WeakMap<PanelLook, PanelLook>();
const lookOf = (s: Surface): PanelLook => {
  const spec = s.spec();
  const look = panelLookOf(spec?.id ?? "", spec?.width ?? 360);
  if (s.slot) return look;
  let still = stillLooks.get(look);
  if (!still) stillLooks.set(look, (still = { ...look, motion: "none" }));
  return still;
};

/** Opened, not yet on screen: drawn where its entrance starts; then off to rest, natively. */
/** Puts the surface where its entrance starts (`on`), or at its place. Its content comes with it, drawn from the first frame. */
function setEntering(s: Surface, on: boolean) {
  s.surfaceTransform.value = entrance(on);
}

/** The entrance's own transition: the surface, content and all, rising from the bar. */
const surfaceMotion = (s: Surface) => lookMove(lookOf(s), 230, 420, 0.5);
/** How long it runs from when the content shows. */
const entranceMs = (s: Surface) => surfaceMotion(s).duration ?? 0;

const animates = (s: Surface) => !viewport().reducedMotion && lookOf(s).motion !== "none";

/** Whether the surface rises from the bar as it opens (`entrance`): not where the dock's popup opens it as a drop of the bar (drop.tsx). */
const enters = (s: Surface) => animates(s) && !s.slot?.popup.drops();

/** The bar's side of a surface drawn without the popup, or its middle beside a side dock. */
const edgeLean = (): Lean => {
  const edge = dockEdge();
  return edge === "top" ? "start" : edge === "bottom" ? "end" : "center";
};

/**
 * The edge of surface `s` that stays still on screen while its height moves: the dock's surface's
 * as its popup's window says (the bar's side, or beside a side dock the one that keeps it on its
 * tile), or as previewPanel set it; another's, edgeLean.
 */
const leanOf = (s: Surface): Lean | Signal<Lean> => (s.slot ? s.lean : edgeLean());

/** The tallest surface `s` gets, logical px: its pages fit in it (their scroll's maxHeight). */
const reach = (s: Surface) => Math.max(120 + CHROME, Math.min(s.state.room, lookOf(s).maxHeight ?? Infinity));

function newSlot(): Slot {
  const slot = { spec: null, anchor: "", ending: null, reports: 0, releases: [] as (() => void)[] } as { -readonly [K in keyof Slot]: Slot[K] };
  // Its room: as wide as its surface, as far from the dock as the surface ever reaches.
  slot.popup = createDockPopup(FRAME, {
    fade: true,
    center: () => (slot.anchor ? DockWindow.nodeCenter(slot.anchor) : null),
    extent: () => reach(slot.surface),
    shifted: ({ x, y, lean }) => {
      slot.surface.frameMargin.value = { left: x, top: y };
      slot.surface.lean.value = lean;
    },
  });
  slot.surface = newSurface(FRAME, () => slot.spec, slot);
  return slot;
}

const slots = [newSlot(), newSlot()] as const;
/** The window the panel shows in now (or comes in, or went from last), its popup and surface (also a harness window's that draws PanelSurface). */
let current: Slot = slots[0];
let popup = current.popup;
let dock = current.surface;
let handle: AppHandle | undefined;
const setCurrent = (slot: Slot) => {
  current = slot;
  popup = slot.popup;
  dock = slot.surface;
  handle = slot.handle;
};
/** A switch under way: the window the panel showed in before, on screen until the next one is, as it fades out. */
let leaving: Slot | null = null;

/**
 * Tells the popup of `slot` what its surface takes of its room: its height at rest and now, and
 * while pages or the height move, from before they start, the span from its box now to the one it
 * heads for, with a spring's overshoot past that (beyond a taller one; short of a shorter one,
 * inside the span), which the frame keeps: only the strip its edge travels takes the pointer.
 */
const fitWindow = ({ surface: s, popup: room }: Slot) => {
  if (!s.target) return room.fit(null);
  const rest = s.target + CHROME;
  if (!(s.state.changing || s.heightMoving)) {
    if (room.shown) s.frameMin.value = 0;
    // A height that changes without a move (no motion) still shows the one before until the next frame.
    return room.fit({ rest, span: rest, now: (s.areaShown || s.target) + CHROME });
  }
  const now = Math.max(s.reserve, s.areaShown);
  const move = lookMove(lookOf(s), 220, 400, 0.2);
  const bounce = (typeof move.easing === "object" && move.easing.bounce) || 0;
  const span = Math.max(now, s.target + Math.ceil(Math.abs(s.target - now) * bounce)) + CHROME;
  // In the popup the frame keeps all of it (drawn elsewhere, the frame keeps the tallest it moves through: sync).
  if (room.shown) s.frameMin.value = span;
  room.fit({ rest, span, now: (s.areaShown || s.target) + CHROME });
};

/** The page being drawn, read while a component inside one renders: its surface, key, name and depth. */
const drawn = () => closestProps(Page);
/** The surface whose acquire, release or onOpened runs (panelPreview). */
let acting: Surface | null = null;
/** The surface a call is about: the drawn page's, the one whose acquire, release or onOpened runs, else the dock's popup's (a click: a preview takes none). */
const here = () => drawn()?.s ?? acting ?? dock;

/** The look the user gave the panel shown (panels/options.ts): its width, corners, fill, motion, height, density and text. */
export const panelLookNow = (): PanelLook => lookOf(here());

// What a panel draws takes its panel's look; a call outside one (no page drawn or acting, no panel in the dock's popup) the one every surface shares.
takePanelLook(() => {
  const s = drawn()?.s ?? acting ?? dock;
  return s.spec() ? lookOf(s) : null;
});

/** The id of the panel in the dock's popup's surface ("" when none); read in a view, the view follows it. */
export const panelShownId = () => dock.state.id;

/** The panels `slot` showed are on screen no more: what their pollers held goes. */
const letGoShown = (slot: Slot) => {
  for (const release of slot.releases.splice(0)) release();
};
const unmount = (slot: Slot) => {
  slot.spec = null;
  slot.surface.state.id = "";
  letGoShown(slot);
};

/** The window made at idle for switches (the second one): being made, or made (true); null again once it failed, so that the next switch tries anew. */
let spareMade: Promise<boolean> | null = null;
let panelApp: AppHandle | undefined;
const spare = () =>
  (spareMade ??= openSlot(slots[1], "panel-2").then(
    () => true,
    (error) => {
      console.error("[panel] the second window could not open:", error);
      spareMade = null;
      return false;
    },
  ));

/**
 * The windows as panelLife sees one: the panel is shown while either the window it shows in or,
 * during a switch, the one it showed in before is; a close takes both.
 */
const windows: LifeWindow = {
  get shown() {
    return current.popup.shown || !!leaving?.popup.visible;
  },
  locate: (still, point) => current.popup.locate(still, point),
  measure: (still) => current.popup.measure(still),
  show(how, visible) {
    // A close turned around, or another panel in its place: a close elsewhere ends for none of panelLife's.
    for (const slot of slots) if (slot !== current) slot.ending = null;
    const coming = current;
    current.popup.show(how, (settleMs) => {
      // The one it takes the place of fades out as it comes in.
      const before = leaving;
      if (before && coming === current) {
        leaving = null;
        fadeOut(before);
      }
      visible(settleMs);
    });
  },
  close(done) {
    const out = [current, leaving].filter((slot): slot is Slot => !!slot && slot.popup.visible);
    leaving = null;
    let left = out.length;
    for (const slot of out) {
      slot.surface.closing = true;
      slot.ending = () => {
        if (--left) return;
        slot.reports++;
        done();
      };
      slot.popup.close(() => {
        const ending = slot.ending;
        slot.ending = null;
        if (slot !== current) unmount(slot);
        ending?.();
      });
    }
  },
  async swap(still) {
    // The one coming in is not on screen yet (the one before still is): the next takes its place there.
    if (leaving) {
      if (current.popup.visible) current.popup.hide();
      return;
    }
    const before = current;
    const stays = () => still() && current === before && before.popup.visible;
    // Without the second window, the next one comes in in place of the one shown.
    if (!(await spare()) || !stays()) return;
    const next = before === slots[0] ? slots[1] : slots[0];
    // Still fading out after a switch before: it fades on from where it is to its end first, the one shown staying meanwhile.
    if (next.popup.visible) {
      await new Promise<void>((done) => next.popup.close(done));
      if (!stays()) return;
    }
    next.ending = null;
    // On screen as it is (a close stops fading) until the next one is. It takes no more input, but a
    // press on what it still shows stays with it: one there acts on no other window.
    before.popup.hold();
    before.ending = null;
    before.surface.closing = true;
    before.popup.absorb(true);
    leaving = before;
    setCurrent(next);
  },
  onWay: () => current.popup.onWay(),
};

/** `slot` gives way to the panel in the other window: it fades out on that one's frames (it comes in meanwhile), and then it is emptied. */
function fadeOut(slot: Slot) {
  slot.surface.closing = true;
  slot.popup.close(() => {
    if (slot !== current) unmount(slot);
  }, current.handle);
}

/** The panel's openings and closes. */
const life = panelLife<PanelSpec, PanelOpenOptions>({
  window: windows,
  schedule: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  afterInput: queueMicrotask,
  begin: (closing) => {
    hideTip();
    if (closing) dock.closing = true;
    // From nothing on screen: the first window, as ever.
    else if (current !== slots[0] && !slots.some((slot) => slot.popup.visible)) setCurrent(slots[0]);
  },
  point: (anchor) => {
    const tile = anchor ? DockWindow.nodeScreenRect(anchor) : null;
    return tile ? { x: tile.x + tile.width / 2, y: tile.y + tile.height / 2 } : undefined;
  },
  mount: (next, options) => {
    letGoShown(current);
    current.spec = next;
    current.popup.absorb(false);
    current.anchor = life.anchor;
    // Another panel in its place, of another width: where it goes is set before it is drawn.
    popup.expect(panelLookOf(next.id, next.width).width);
    reset(dock, next, options.page);
    dock.state.room = popup.room();
    // Before the surface mounts again: it mounts where its entrance starts.
    setEntering(dock, enters(dock));
    dock.state.opened++;
  },
  unmount: () => unmount(current),
  // A panel let go keeps what it shows (its pollers' data) while a window still shows it, fading out.
  letGo: (panel, release) => {
    const slot = [current, ...slots].find((slot) => slot.spec === panel && slot.popup.visible);
    if (slot) slot.releases.push(release);
    else release();
  },
  regain: (panel) => slots.find((slot) => slot.spec === panel && slot.releases.length)?.releases.pop(),
  entering: (settleMs) => {
    setEntering(dock, false);
    const ms = enters(dock) ? Math.max(settleMs, entranceMs(dock)) : settleMs;
    // The second window, for a switch to come, is made once this entrance is over: not during it.
    if (!spareMade) setTimeout(() => void spare(), ms);
    return ms;
  },
  changed: (open, focus) => {
    dock.presses.keysLost();
    surfaceChanged();
    holdTip(open ? life.anchor : "");
    holdPeek("panel", open);
    if (open) surfaceOpened("panel");
    if (open && focus) handle?.activate();
  },
  // None opens on hover beside what was opened by a click (on-screen.ts), over a drag or a held button.
  blocked: () => !mayOpenOnHover("panel") || dockUi.editing || !!widgetDrag.source || mouseButtonDown(),
});
registerSurface("panel", { shown: () => life.isOpen(), clicked: () => !life.isFloating(), close: () => life.giveWay() });

// ---------- pages ----------

/** The page being drawn (inside a panel's View), else the one shown. */
export function panelPage(): string {
  const page = drawn();
  if (page) return page.name;
  const pages = here().state.stack.pages;
  return pages[pages.length - 1]!;
}

/** How many pages deep the page being drawn is (1 on its first page), else the one shown. */
export const panelDepth = () => {
  const page = drawn();
  return page ? page.depth + 1 : here().state.stack.pages.length;
};

/** The key of the page being drawn: unique among the pages a surface draws together (its depth and name); undefined outside a page. */
export const panelPageKey = () => drawn()?.k;

/**
 * After any change of pages or heights: the area heads for the current page's height (one just
 * opened holds the height shown until it is measured), and the frame keeps room for the tallest
 * it passes through. The same for a page that grows or shrinks by itself (an item dismissed): the
 * area follows it natively. The popup's window keeps its room throughout (fitWindow).
 */
function sync(s: Surface) {
  const next = areaTarget(s.target || undefined, s.heights[currentKey(s.state.stack)]) ?? 0;
  if (next !== s.target) {
    // A native move from the height shown, ended by its transitionEnd (heightMoves: when one comes).
    s.heightMoving = animates(s) && heightMoves(s.target, next, s.areaShown);
    s.target = next;
    s.areaHeight.value = s.target || "auto";
  }
  const room = reservedHeight(s.reserve, s.heightMoving, [s.target, s.areaShown]);
  if (room !== s.reserve) {
    s.reserve = room;
    s.frameMin.value = s.reserve ? s.reserve + CHROME : 0;
  }
  // The page change is over once no page fades and the height rests: the current page goes back to the flow.
  if (s.state.changing && !s.heightMoving && s.state.stack.leaving.length === 0) setChanging(s, false);
  if (s.slot) fitWindow(s.slot);
}

/** Pages change, or no longer do: they lie against the edge that stays still, and the area clips only what it draws. */
function setChanging(s: Surface, on: boolean) {
  s.state.changing = on;
  s.areaOpen.value = on;
}

function setStack(s: Surface, next: PageStack) {
  if (next === s.state.stack) return;
  // A tip of a page going away gets no pointer leave (docs/tarve-gaps.md).
  if (s.slot) hideTip();
  const before = s.state.stack;
  const shown = currentKey(before);
  const back = next.pages.length < before.pages.length;
  let stack = animates(s) ? next : settleAll(next);
  // A page never laid out was never seen: nothing of it fades, and no transition would end.
  for (const key of stack.leaving) if (s.heights[key] === undefined) stack = settlePage(stack, key);
  // One still fading out as it is left comes back from where it is; one already hidden comes in where it rests.
  s.returned = back && !before.leaving.includes(currentKey(stack)) ? currentKey(stack) : "";
  setChanging(s, true);
  s.state.stack = stack;
  if (currentKey(stack) !== shown) s.presses.pageCame();
  sync(s);
}

/** Opens page `name` over the current one (Esc or backPage comes back). */
export function showPage(name: string) {
  const s = here();
  setStack(s, pushPage(s.state.stack, name));
}

/** Back `levels` pages (one by default), never past the first. */
export function backPage(levels = 1) {
  const s = here();
  setStack(s, popPage(s.state.stack, levels));
}

function pageSized(s: Surface, key: string, { borderBox }: SizeEvent) {
  if (s.heights[key] === borderBox.height) return;
  s.heights[key] = borderBox.height;
  sync(s);
}

function pageMoved(s: Surface, key: string) {
  const next = settlePage(s.state.stack, key);
  if (next === s.state.stack) return;
  s.state.stack = next;
  sync(s);
}

function heightMoved(s: Surface) {
  if (!s.heightMoving) return;
  s.heightMoving = false;
  sync(s);
}

// ---------- presses on a page that has just come in ----------

/** The keys that activate a focused control. */
const ACTIVATION_KEYS = new Set(["Enter", "NumpadEnter", "Space"]);

/**
 * A control's click handler: `act` runs on a click (`event`; none from assistive technology) unless
 * it is the repeat of the double click that brought its page in, a press begun before the page came,
 * or the auto-repeat of a key held since before.
 */
export function pageAct<E extends { clickCount?: number }>(act: (event?: E) => void): (event?: E) => void {
  return (event) => {
    if (here().presses.takes(event?.clickCount ?? 0)) act(event);
  };
}

/** Whether a press that acts as it goes down (a slider's) acts: a new run of clicks, or one begun on this page. */
export const pagePressTakes = (event: { clickCount: number }) => here().presses.pressTakes(event.clickCount);

// ---------- input reaching a page no longer shown ----------

/** What the user does to a control begins with one of these: each runs only while its page is the current one. */
const BEGINS = ["onPointerDown", "onKeyDown", "onEscape", "onAccessibleAction", "onChange", "onSubmit", "onWheel", "onContextMenu", "onLongPress", "onPinch", "onPaste", "onTextInput", "onTextKey", "onTextCommand", "onTypeAhead"];
/** What ends a press: each runs only for a press that went down while its page was the current one. */
const ENDS = ["onDoubleClick", "onDragStart", "onDrop"];
const HANDLERS = [...BEGINS, ...ENDS, "onClick", "onDragMove", "onDragEnd"];

type Handler = (...args: unknown[]) => unknown;
type Point = { x: number; y: number };

/**
 * The props of a control drawn on a page (page-controls.tsx), its input handlers held to that page:
 * a press, key, touch or assistive action that reaches it once the page was covered or closed (on
 * its way before the page was drawn inert), or once its panel began to close, runs none. A press that
 * went down while the page was the current one ends as it would (its click) unless the close began
 * since, but a drag of it stops moving once the page is left and ends cancelled. Hover, focus, size
 * and motion handlers run as ever. A `destructive` control takes no click of a press that went down
 * on the place of the press before it, until the pointer has left that place (pressPlace).
 */
export function pageInput<P extends object>(props: P): P {
  const { destructive, ...own } = props as Record<string, unknown>;
  const page = HANDLERS.some((name) => typeof own[name] === "function") ? drawn() : undefined;
  if (!page) return own as P;
  const shown = () => takesInput(page.s, page.k);
  const pressedHere = () => page.s.pressOn === page.k;
  const gated: Record<string, unknown> = { ...own };
  const hold = (name: string, wrap: (handler: Handler) => Handler) => {
    if (typeof own[name] === "function") gated[name] = wrap(own[name] as Handler);
  };
  for (const name of BEGINS) hold(name, (handler) => (...args) => (shown() ? handler(...args) : undefined));
  for (const name of ENDS) hold(name, (handler) => (...args) => (pressedHere() && !page.s.closing ? handler(...args) : undefined));
  const clicked = (args: unknown[]) => ((args[0] as { clickCount?: number } | undefined)?.clickCount ?? 0) > 0;
  // From the pointer a click ends its press; from the keyboard or assistive technology (no clickCount) it begins and ends at once.
  hold("onClick", (handler) => (...args) => (clicked(args) ? pressedHere() && !page.s.closing && !(destructive && page.s.pressRefused) : shown()) ? handler(...args) : undefined);
  hold("onDragMove", (handler) => (...args) => (pressedHere() && shown() ? handler(...args) : undefined));
  hold("onDragEnd", (handler) => (event) => (pressedHere() ? handler(shown() ? event : { ...(event as object), cancelled: true }) : undefined));
  if (destructive) {
    // While the place is held it shows no hover, press or pointer cursor; the press itself decides by where it went down.
    const style = (own.style ?? {}) as Record<string, unknown>;
    const held = page.s.placeHeld;
    gated.style = {
      ...style,
      cursor: computed(() => (held.value ? "default" : (style.cursor ?? "pointer"))),
      hover: computed(() => (held.value ? {} : (style.hover ?? {}))),
      active: computed(() => (held.value ? {} : (style.active ?? {}))),
    };
  }
  return gated as P;
}

/** Whether page `k` of surface `s` takes input: the current one, its panel not closing. */
const takesInput = (s: Surface, k: string) => !s.closing && currentKey(s.state.stack) === k;

/**
 * Where pointer point `p` (the frame's own logical px) is, as places are told, in logical px of what
 * stays still under a still pointer when pages change: on the popup the screen (the cursor over the
 * popup's scale), as its window moves and grows; elsewhere the window, in which the frame may move
 * (kept at its bottom or middle).
 */
function pointerAt(s: Surface, p: Point): Point {
  if (s.slot?.popup.shown) return cursorAt(s.slot.popup);
  const frame = s.frameNode.current?.measure();
  return frame ? { x: frame.x + p.x, y: frame.y + p.y } : p;
}

function cursorAt(room: DockPopup): Point {
  const c = cursorPos();
  return { x: c.x / room.scale, y: c.y / room.scale };
}

/** The pointer moved to `p` on surface `s` (null: it left it): a place it left lets destructive controls go. */
function pointerMoved(s: Surface, p: Point | null) {
  if (s.place.moved(p)) s.placeHeld.value = false;
}

/** A press (by `pointerType`) went down at `p` on surface `s`: refused to destructive controls on the place of the last one, it holds its own place. */
function surfacePressed(s: Surface, p: Point, pointerType: string) {
  s.pressRefused = s.place.refuses(p);
  s.place.pressedAt(p, pointerType);
  s.placeHeld.value = true;
}

// ---------- what a panel keeps per surface ----------

/** What a panel's state is kept for on the dock: one for both popup windows, whichever it shows in. */
const docked = {};

/**
 * State a panel keeps for each surface it is drawn on (the dock's popup, a preview), made by
 * `create` the first time one asks: the drawn page's surface while a page draws, the one whose
 * acquire, release or onOpened runs, else the popup's (a click: a preview takes none). A handler
 * that also runs in a preview's window (a size, a transition's end, a mount) keeps what it read
 * while drawing. The dock's two popup windows keep the same.
 */
export function panelState<T>(create: () => T): () => T {
  const of = new WeakMap<object, T>();
  return () => {
    const s = here();
    const key = s.slot ? docked : s;
    let value = of.get(key);
    if (value === undefined) of.set(key, (value = create()));
    return value;
  };
}

/** A store of panelState's as one object: each property read or written is that surface's. */
export function panelStore<T extends object>(initial: () => T): T {
  return panelProxy(panelState(() => store(initial())));
}

/** An object of panelState's (`now`) as one: each property read or written is that surface's. */
export function panelProxy<T extends object>(now: () => T): T {
  return new Proxy({} as T, {
    get: (_, key) => Reflect.get(now(), key),
    set: (_, key, value) => Reflect.set(now(), key, value),
    has: (_, key) => Reflect.has(now(), key),
    deleteProperty: (_, key) => Reflect.deleteProperty(now(), key),
    ownKeys: () => Reflect.ownKeys(now()),
    getOwnPropertyDescriptor: (_, key) => {
      const d = Reflect.getOwnPropertyDescriptor(now(), key);
      return d && { ...d, configurable: true };
    },
  });
}

/** Whether a call is about the dock's popup, not a preview: what only the popup does (its tips, the tray's popups). */
export const panelOnDock = () => !!here().slot;

// ---------- view ----------

/** A page eases in and out on the user's motion; a spring for elastic movement. */
const pageMotion = (s: Surface) => {
  const look = lookOf(s);
  // Reduced motion: a page changes at once, nothing fading in from empty.
  if (!animates(s)) return { transform: { duration: 0 }, opacity: { duration: 0 } };
  return { transform: lookMove(look, 200, 380, 0.3), opacity: { duration: Math.round(170 / look.speed), easing: "easeOut" as const } };
};

/**
 * The id of node `name` of surface `s` in its current opening. The surface mounts again with each
 * opening, and Tarve sends a node's first size only under an id it has not reported yet
 * (docs/tarve-gaps.md): under the last opening's ids, the area and the pages would never tell the
 * sizes reset forgot.
 */
const openedId = (s: { frame: string; state: { opened: number } }, name: string) => `${s.frame}-${s.state.opened}-${name}`;

/** The node id of page `k`'s scroll area on surface `s` (app.scrollTo). */
export const pageScrollId = (s: { frame: string; state: { opened: number } }, k: string) => openedId(s, `scroll-${k}`);

/** The scroll area's id of the page shown in the dock's popup's surface (and a harness window's). */
export const panelScrollId = () => pageScrollId(dock, currentKey(dock.state.stack));

/** The page area's id in the dock's popup's surface (and a harness window's). */
export const panelAreaId = () => openedId(dock, "area");

/** A page of surface `s`: while it draws, its panel's View and all inside read their page, depth, surface and look. */
const Page = component<{ s: Surface; k: string; name: string; depth: number }>(() => (props) => {
  const s = props.s;
  const stack = s.state.stack;
  const rel = relation(stack, props.k);
  const from = stack.from[props.k];
  const look = lookOf(s);
  // While pages change (not when one grows or shrinks by itself, which follows the moving edge).
  const lying = rel !== 0 || stack.leaving.length > 0 || s.state.changing;
  const content = s.spec()!.View();
  return (
    <View
      motionFrom={from ? { transform: { x: from * SHIFT }, opacity: 0 } : undefined}
      inert={rel !== 0}
      onPointerDown={(e) => {
        // Every press on the page reaches it, after the control's own: whether its page took input as it went down.
        const shown = takesInput(s, props.k);
        s.pressOn = shown ? props.k : "";
        if (shown) s.presses.pressed(e.clickCount);
      }}
      onTransitionEnd={(e) => {
        if (e.property === "opacity") pageMoved(s, props.k);
      }}
      style={{
        // While pages change they lie over each other in the area, which holds the height it
        // moves through; those under the current one wait there hidden. Each fills the area and
        // keeps its content against the edge that stays still on screen (leanOf), where it rests
        // once the area has its height: the moving edge reveals or clips it, and nothing in it moves.
        position: lying ? "absolute" : "relative",
        left: 0,
        top: 0,
        ...(lying ? { bottom: 0, justify: leanOf(s) } : {}),
        width: "100%",
        // Its own height, also while the area is still shorter: that is what the area heads for.
        shrink: 0,
        opacity: rel ? 0 : 1,
        transform: { x: rel * SHIFT },
        // A page that came back is in place from its first frame (it only fades in): where its controls rest is where they were.
        transition: s.returned === props.k ? { ...pageMotion(s), transform: { duration: 0 } } : pageMotion(s),
      }}
    >
      <Scroll id={pageScrollId(s, props.k)} onSize={(e) => pageSized(s, props.k, e)} style={{ shrink: 0, maxHeight: Math.max(120, Math.min(s.state.room, look.maxHeight ?? Infinity) - CHROME) }}>
        <View style={{ padding: { left: PAGE_PAD, right: PAGE_PAD }, gap: look.space(12) }}>{content}</View>
      </Scroll>
    </View>
  );
});

/** Surface `s` and its pages; the dock's (`popup`) follows its size and the pointer, and the panel's life while it is the one shown. */
function SurfaceView(props: { s: Surface; popup?: boolean }) {
  const s = props.s;
  void s.state.id;
  const spec = s.spec();
  const resized = props.popup ? s.slot?.popup.resized : undefined;
  if (!spec || !s.state.id) return <View id={s.frame} onSize={resized} style={{ width: 1, height: 1 }} />;
  const look = lookOf(s);
  const drop = props.popup ? s.slot?.popup.surface() : undefined;
  // Where it drops, the drop moves it over its silhouette frame by frame: its own entrance does not run.
  const follows = !!drop?.transform && !enters(s);
  return (
    <View
      id={s.frame}
      ref={s.frameNode}
      onSize={resized}
      onPointerDown={(e) => surfacePressed(s, pointerAt(s, { x: e.x, y: e.y }), e.pointerType)}
      onPointerMove={(p) => s.place.held && pointerMoved(s, pointerAt(s, p))}
      onPointerLeave={() => s.place.held && pointerMoved(s, s.slot?.popup.shown ? cursorAt(s.slot.popup) : null)}
      style={{
        alignSelf: "start",
        shrink: 0,
        width: look.width,
        // The frame keeps room for the tallest the area passes through; the surface lies on the side of it that stays still.
        minHeight: s.frameMin,
        justify: leanOf(s),
        margin: s.frameMargin,
      }}
    >
      <View
        key={`s${s.state.opened}`}
        // A panel opened on hover goes shortly after the pointer left it, unless it went to its tile;
        // a press on it pins it (not one on the room the window keeps around it, which also takes
        // the focus while the surface moves).
        onPointerDown={props.popup ? () => s === dock && life.focused() : undefined}
        onPointerMove={props.popup ? () => s === dock && life.pointer(true) : undefined}
        onPointerLeave={props.popup ? () => s === dock && life.pointer(false) : undefined}
        style={{
          ...popupSurface({ shrink: 0, width: look.width, padding: { top: PAD_Y, bottom: PAD_Y }, transition: { transform: follows ? { duration: 0 } : surfaceMotion(s) } }, { look }),
          ...drop,
          transform: follows ? drop!.transform : s.surfaceTransform,
        }}
      >
        <View
          id={openedId(s, "area")}
          onSize={(e) => (s.areaShown = e.borderBox.height)}
          onTransitionEnd={(e) => {
            if (e.property === "height") heightMoved(s);
          }}
          style={{
            position: "relative",
            // The current page's height, or the one it moves to: content that changes is clipped
            // until the area has followed it. While pages change, the current page takes the pointer
            // where it rests from their first frame, also where the moving edge has not yet uncovered
            // it: the mask clips only what is drawn.
            height: s.areaHeight,
            overflow: s.areaOverflow,
            maskImage: s.areaMask,
            transition: { height: animates(s) ? lookMove(look, 220, 400, 0.2) : { duration: 0 } },
          }}
        >
          {s.state.stack.mounted.map((k) => {
            const at = k.indexOf(":");
            return <Page key={k} s={s} k={k} name={k.slice(at + 1)} depth={Number(k.slice(0, at))} />;
          })}
        </View>
      </View>
    </View>
  );
}

/** The dock's popup's surface and pages, drawn in a harness window of its own (its first popup window's). */
export function PanelSurface() {
  return <SurfaceView s={slots[0].surface} popup />;
}

function PanelWindow(props: { slot: Slot }) {
  return (
    <Window
      title={TITLE}
      width={420}
      height={600}
      frameless
      resizable={false}
      skipTaskbar
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      theme={popupTheme()}
      // The frame against the window's side by the bar, on its tile (the frame's margins), in the room the window keeps.
      style={{ ...props.slot.popup.frame(), justify: pinEdge() }}
    >
      {props.slot.popup.layer()}
      <SurfaceView s={props.slot.surface} popup />
    </Window>
  );
}

/**
 * A surface of its own for another window (the settings window's preview of a panel): the panel it
 * shows, its pages, room and look, the state its panel keeps (panelState) and what its acquire
 * holds are its own; it and the dock's popup never touch each other's. `View` draws it.
 */
export function panelPreview() {
  let shown: PanelSpec | null = null;
  let release: (() => void) | undefined;
  const s = newSurface(PREVIEW_FRAME, () => shown);
  const own = (run: () => void) => {
    const was = acting;
    acting = s;
    try {
      run();
    } finally {
      acting = was;
    }
  };
  return {
    View: () => <SurfaceView s={s} />,
    /** Shows `next` (null: none) on page `options.page`, else "main", with `room` logical px to grow into, its entrance over; what the last one held is let go. */
    show(next: PanelSpec | null, room = 900, options: PanelOpenOptions = {}) {
      own(() => {
        release?.();
        release = undefined;
        shown = next;
        if (!next) {
          s.state.id = "";
          return;
        }
        release = next.acquire?.();
        reset(s, next, options.page);
        s.state.room = room;
        setEntering(s, false);
        s.state.opened++;
        next.onOpened?.();
      });
    },
    /** The room its pages grow into, changed without showing it again. */
    setRoom(room: number) {
      if (s.state.room !== room) s.state.room = room;
    },
    /** The id of the panel it shows ("" when none); read in a view, the view follows it. */
    shownId: () => s.state.id,
  };
}

// ---------- opening and closing ----------

function reset(s: Surface, next: PanelSpec, first = "main") {
  s.state.id = next.id;
  s.state.stack = newStack(first);
  s.closing = false;
  s.presses.pageCame(true);
  s.place.clear();
  s.pressRefused = false;
  s.placeHeld.value = false;
  for (const key of Object.keys(s.heights)) delete s.heights[key];
  s.target = 0;
  s.heightMoving = false;
  s.returned = "";
  setChanging(s, false);
  s.reserve = 0;
  s.areaShown = 0;
  s.areaHeight.value = "auto";
  s.frameMin.value = 0;
  if (s.slot) fitWindow(s.slot);
}

/**
 * Opens `next` above dock node `anchorId` (a tile's id), on its first page (`options.page`, else
 * "main"); another panel open gives way to it.
 */
export async function openPanel(next: PanelSpec, anchorId: string, options: PanelOpenOptions = {}) {
  if (handle) await life.open(next, anchorId, options);
}

/**
 * Closes the panel: short, fading towards the bar. Settles once its window is off screen (at once
 * when it is) with true, or with false when it opened again first: what waits for the close then
 * has no close to follow.
 */
export function closePanel(): Promise<boolean> {
  return life.close();
}

/** Set while a tile's rest opens its panel (panelHover): togglePanel opens it without the keyboard, and never closes it. */
let byHover = false;

/** Opens `next`, or closes it when it is open from the same tile (a second click on the tile). */
export function togglePanel(next: PanelSpec, anchorId: string, options: PanelOpenOptions = {}): void {
  if (!handle) return;
  if (!byHover) life.toggle(next, anchorId, options);
  else if (!(life.isOpen(next.id) && life.anchor === anchorId)) void life.open(next, anchorId, options, true);
}

/**
 * A tile's hover for panel `id`'s "Open on: also on hover" (its look's `hover`): what the tile calls
 * as the pointer comes onto it (`true`) and leaves it; undefined with the option off, so nothing
 * changes. After a short rest the panel opens beside tile `anchor` without taking the keyboard, stays
 * while the pointer is on the tile or the panel or on its way between them, and goes a moment after
 * it left both; a click on the tile or in the panel pins it, a clicked one then (panelLife.hover).
 * `opens` is the tile's own click: run for a hover, its togglePanel opens without the keyboard.
 */
export function panelHover(id: PanelId, anchor: string, opens: () => void): ((on: boolean) => void) | undefined {
  if (!panelLook(id).hover) return undefined;
  return (on) => {
    life.hover(anchor, on, () => {
      byHover = true;
      try {
        opens();
      } finally {
        byHover = false;
      }
    });
    // On a side dock only the panel shows for such a tile, no widget peek beside it.
    holdPeek("tile", !!life.hovered);
  };
}

/** Whether a panel (that one, with `id`) is open. */
export function panelOpen(id?: string) {
  return life.isOpen(id);
}

/** A node of the open panel on screen, physical px (what a tip goes above); null while no panel shows it. */
export function panelNodeRect(id: string): { x: number; y: number; width: number; height: number } | null {
  const hwnd = handle?.nativeHandle();
  if (!handle || !hwnd || !popup.shown) return null;
  const box = handle.layout([id])?.[id];
  if (!box) return null;
  const r = windowRect(Number(hwnd) as unknown as Parameters<typeof windowRect>[0]);
  const s = popup.scale;
  return { x: Math.round(r.left + box.x * s), y: Math.round(r.top + box.y * s), width: Math.round(box.borderWidth * s), height: Math.round(box.borderHeight * s) };
}

/** For a harness that draws PanelSurface in a window of its own: shows `next` there, without the popup, with `room` logical px to grow into. */
export function previewPanel(next: PanelSpec, room = 900, options: PanelOpenOptions = {}) {
  life.preview(next);
  current.spec = next;
  reset(dock, next, options.page);
  dock.lean.value = edgeLean();
  dock.state.room = room;
  setEntering(dock, false);
  dock.state.opened++;
}

/** For such a harness: the room the panel previewed grows into, changed without showing it again. */
export function setPreviewRoom(room: number) {
  if (dock.state.room !== room) dock.state.room = room;
}

/** The panel's popup windows made so far (a harness measures them). */
export const panelWindows = () => slots.flatMap((slot) => (slot.handle ? [slot.handle] : []));

/** Makes the popup window of `slot` (hidden), with what each of the panel's windows does while it is the one the panel shows in. */
async function openSlot(slot: Slot, id: string) {
  if (!panelApp) throw new Error("initPanels first");
  // Size events come on every frame the page area's height moves: each would render the panel again.
  const window = panelApp.openWindow(() => <PanelWindow slot={slot} />, { id, renderer: POPUP_RENDERER, closeBehavior: "hide", keyboardEvents: true, pointerEvents: true, renderAfterHandlers: false });
  await window.ready;
  slot.handle = window;
  if (slot === current) handle = window;
  slot.popup.attach(window);
  wheelAtPointer(window);
  // Off screen once Windows hid it, not when its fade ended: what closePanel's promise waits for.
  window.onWindowChange(({ change }) => {
    if (change !== "hide" || !slot.reports) return;
    slot.reports--;
    life.hidden();
  });
  window.onEvent((event) => {
    // A right click on a background icon ends when the button comes up, as on the dock and its menu.
    if (event.type === "pointer" && event.phase === "up" && event.button === 2) releaseTrayIcon();
    if (event.type !== "keyboard") return;
    // A key's press counts in the window the panel shows in; Esc acts on the panel from either (in a
    // switch's first frames the keyboard may still be on the one it leaves).
    if (slot === current && ACTIVATION_KEYS.has(event.code)) dock.presses.key(event.code, event.phase === "down", event.repeat);
    if (event.phase !== "down" || event.key !== "Escape" || !life.isOpen()) return;
    if (popup.shown && dock.state.stack.pages.length > 1) setStack(dock, popPage(dock.state.stack));
    else void closePanel();
  });
  // Light dismiss, as the dock menu: the panel is activated when it opens, so a click anywhere else
  // takes the focus from it. A press on a button of the dock leaves it to that click, which toggles
  // it or opens another in its place (a switch), else its release closes it (life.released).
  // One opened on hover is pinned by a press on its surface (SurfaceView), not by the focus.
  window.onFocusChange((focused, change) => {
    if (slot !== current) return;
    if (!focused) dock.presses.keysLost();
    if (!popup.shown || focused) return;
    life.blurred(change.to === "main" && change.pointerTarget !== undefined);
  });
}

export async function initPanels(app: AppHandle) {
  panelApp = app;
  await openSlot(slots[0], "panel");
  // A press on the panel's tile that ends without its click (another button, a drag) closes it; a
  // press of another button on the dock (a menu) puts one opened on hover away (life.giveWay).
  app.onEvent((event) => {
    if (event.type !== "pointer") return;
    if (event.phase === "up") life.released();
    else if (event.phase === "down" && event.button !== 0 && life.isFloating()) life.giveWay();
  });
  onUnblock(() => life.unblocked());
  onMenuChoice(() => life.chose());
  return slots[0].handle!;
}
