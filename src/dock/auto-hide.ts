import type { AppHandle } from "@tarve/core";
import { config, onConfigSaved } from "../config";
import { motionMs } from "../motion";
import { cursorPos, monitorOf, mouseButtonDown, windowRect, type Rect } from "../native/win32";
import { shellSurfaceInFront, type DockWindow } from "../native/dock-window";
import { EdgeSensor, primaryMonitor } from "../native/edge-sensor";
import { onShellEvent, watchCapturedMoves, watchPointerLeave, watchPointerMoves, type ShellEvent } from "../native/shell-events";
import { dockCovered, onDockCoveredChange } from "../services/poller";
import { dockEdge, onTaskbarPrefsChange } from "../services/taskbar-prefs";
import { dockUi } from "./state";
import { onSurfaceChange } from "./surfaces";

/** Physical px from the screen edge that count as touching it. */
const EDGE_PX = 2;

const delayOf = (ms: unknown) => Math.max(0, Number(ms) || 0);

let cloakTimer: ReturnType<typeof setTimeout> | undefined;

/** How long the bar takes to go or come back (Dock.tsx, its root's transition). */
export const autoHideMs = () => (config.autoHideAnimation === "none" ? 0 : motionMs(delayOf(config.autoHideDuration)));

function hide(dock: DockWindow) {
  dockUi.autoHidden = true;
  clearTimeout(cloakTimer);
  // Once the animation has run the window is cloaked: not drawn and the pointer goes through it.
  cloakTimer = setTimeout(() => dockUi.autoHidden && dock.setAutoHidden(true), autoHideMs());
}

function show(dock: DockWindow) {
  clearTimeout(cloakTimer);
  dock.setAutoHidden(false);
  dockUi.autoHidden = false;
}

let app: AppHandle;
let dockOf: () => DockWindow | undefined = () => undefined;
let busy: () => boolean = () => false;
let enabled = false;
/** What auto-hide listens to while it is on. */
let offs: (() => void)[] = [];
let sensor: EdgeSensor | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
/** The hide delay ran out: the next check hides the dock unless something keeps it. */
let hideDue = false;
let revealTimer: ReturnType<typeof setTimeout> | undefined;
let stopRevealWatch: (() => void) | undefined;
let following: (() => void) | null = null;
let stopFollowing: (() => void) | undefined;
/** The dock's window while its pointerLeft is awaited, 0 otherwise. */
let leaveOwner = 0;
let stopLeaveWatch: (() => void) | undefined;
let stopDragWatch: (() => void) | undefined;
/** A press that began on the dock is held (a drag). */
let held = false;

/** Its own menus and the widgets window keep the dock out, and so do Start, Search or a taskbar flyout in front. */
function blocked() {
  return dockUi.editing || busy() || shellSurfaceInFront(false);
}

function isHeld() {
  // A window that comes to the front mid-press ends the dock's mouse capture, and the release then
  // never reaches it: the button itself tells.
  if (held && !mouseButtonDown()) held = false;
  return held;
}

/**
 * Where the pointer is: on the dock's window, in the gap between it and the screen edge it sits on
 * (under a floating dock: that still counts as on the dock), or off the dock.
 */
function zoneOf(dock: DockWindow): "window" | "gap" | "off" {
  const p = cursorPos();
  const r = windowRect(dock.hwnd);
  const inX = p.x >= r.left && p.x < r.right;
  const inY = p.y >= r.top && p.y < r.bottom;
  if (inX && inY) return "window";
  const m = monitorOf(dock.hwnd).monitor;
  const edge = dockEdge();
  const gap =
    edge === "bottom" ? inX && p.y >= r.bottom && p.y <= m.bottom
    : edge === "top" ? inX && p.y < r.top && p.y >= m.top - 1
    : edge === "left" ? inY && p.x < r.left && p.x >= m.left - 1
    : inY && p.x >= r.right && p.x <= m.right;
  return gap ? "gap" : "off";
}

/** The last EDGE_PX physical px of the dock's monitor (the primary display) on the edge it sits on, along that whole edge. */
function edgeStrip(): Rect {
  const m = primaryMonitor();
  const edge = dockEdge();
  if (edge === "top") return { ...m, bottom: m.top + EDGE_PX };
  if (edge === "left") return { ...m, right: m.left + EDGE_PX };
  if (edge === "right") return { ...m, left: m.right - EDGE_PX };
  return { ...m, top: m.bottom - EDGE_PX };
}

function cancelHide() {
  clearTimeout(hideTimer);
  hideTimer = undefined;
  hideDue = false;
}

function cancelReveal() {
  clearTimeout(revealTimer);
  revealTimer = undefined;
  stopRevealWatch?.();
  stopRevealWatch = undefined;
}

/** Runs `listener` at every pointer move (null: none), only while nothing else would tell. */
function follow(listener: (() => void) | null) {
  if (listener === following) return;
  stopFollowing?.();
  following = listener;
  stopFollowing = listener ? watchPointerMoves(listener) : undefined;
}

/** Awaits the pointer leaving `owner` (0: nothing), which the hover-out misses on a fast exit. */
function watchLeave(owner: number) {
  if (owner === leaveOwner) return;
  stopLeaveWatch?.();
  leaveOwner = owner;
  stopLeaveWatch = owner ? watchPointerLeave(owner) : undefined;
}

/** Another window holding the capture (an OLE file drag) gets the moves the strip would have got. */
function watchDrags(on: boolean) {
  if (on === !!stopDragWatch) return;
  if (on) stopDragWatch = watchCapturedMoves(dragged);
  else {
    stopDragWatch?.();
    stopDragWatch = undefined;
  }
}

function dragged() {
  if (sensor?.contains(cursorPos())) touched();
}

/** A move made while a press of the dock's is held off it: a release it never got (lost capture) shows here. */
function released() {
  if (!mouseButtonDown()) evaluate();
}

/** Decides from the current state, on each event that can change it. */
function evaluate() {
  const dock = dockOf();
  if (!enabled || !dock) return;
  if (blocked()) {
    cancelHide();
    cancelReveal();
    follow(null);
    watchLeave(0);
    watchDrags(false);
    if (dockUi.autoHidden) show(dock);
    sensor?.hide();
    return;
  }
  if (dockUi.autoHidden) {
    cancelHide();
    follow(null);
    watchLeave(0);
    // Over a full-screen app the dock is cloaked and the edge brings nothing back, as with the taskbar.
    const covered = dockCovered();
    watchDrags(!covered);
    if (covered) {
      cancelReveal();
      sensor?.hide();
    } else sensor?.show(edgeStrip());
    return;
  }
  cancelReveal();
  watchDrags(false);
  sensor?.hide();
  // Cloaked over a full-screen app, the dock has no pointer on it.
  const zone = dockCovered() ? "off" : zoneOf(dock);
  const holding = isHeld();
  watchLeave(zone === "window" ? dock.hwnd : 0);
  // No window of the dock's is in the gap to tell where the pointer goes.
  follow(zone === "gap" ? evaluate : zone === "off" && holding ? released : null);
  if (zone !== "off" || holding) return cancelHide();
  if (hideDue) {
    hideDue = false;
    // Made before the dock leaves: it is what brings the dock back.
    sensor ??= new EdgeSensor(touched);
    hide(dock);
    return evaluate();
  }
  hideTimer ??= setTimeout(() => {
    hideTimer = undefined;
    hideDue = true;
    evaluate();
  }, delayOf(config.autoHideHideDelay));
}

/** The pointer moved onto the strip at the screen edge. */
function touched() {
  if (!enabled || !dockUi.autoHidden || revealTimer) return;
  const ms = delayOf(config.autoHideShowDelay);
  if (!ms) return reveal();
  revealTimer = setTimeout(() => {
    revealTimer = undefined;
    stopRevealWatch?.();
    stopRevealWatch = undefined;
    reveal();
  }, ms);
  // Leaving the strip before the delay ran out calls the reveal off.
  if (sensor) stopRevealWatch = watchPointerLeave(sensor.hwnd);
}

function reveal() {
  const dock = dockOf();
  if (!enabled || !dock || !dockUi.autoHidden || dockCovered()) return;
  show(dock);
  evaluate();
}

function onShell(event: ShellEvent) {
  if (event.type === "foreground") return evaluate();
  if (event.type !== "pointerLeft") return;
  // This report ends the watch.
  if (event.owner === leaveOwner) {
    stopLeaveWatch = undefined;
    leaveOwner = 0;
    evaluate();
  } else if (event.owner === sensor?.hwnd) {
    stopRevealWatch = undefined;
    cancelReveal();
  }
}

function enable() {
  enabled = true;
  offs = [
    onShellEvent(onShell),
    onSurfaceChange(evaluate),
    onDockCoveredChange(evaluate),
    onTaskbarPrefsChange(evaluate),
    app.onScreensChange(() => evaluate()),
    // pointerEvents (main.tsx): the dock's presses and releases.
    app.onEvent((event) => {
      if (event.type !== "pointer" || event.phase === "wheel") return;
      held = event.phase === "down" && !dockUi.autoHidden;
      evaluate();
    }),
  ];
  evaluate();
}

function disable() {
  enabled = false;
  for (const off of offs.splice(0)) off();
  cancelHide();
  cancelReveal();
  follow(null);
  watchLeave(0);
  watchDrags(false);
  held = false;
  sensor?.dispose();
  sensor = undefined;
  const dock = dockOf();
  if (dock && dockUi.autoHidden) show(dock);
}

function sync() {
  if (config.autoHide === enabled) return evaluate();
  if (config.autoHide) enable();
  else disable();
}

/**
 * Auto-hide driven by the dock itself, not Windows' auto-hide AppBar slot (Explorer's hidden taskbar
 * holds the bottom edge's only one, docs/taskbar-gaps.md §6), and like the taskbar on events only.
 * Hidden, the dock leaves an invisible strip at the screen edge it sits on (EdgeSensor) and comes
 * back when the pointer moves onto it, during a drag held by another window too. Shown, it leaves
 * once the pointer has been off it (its window stretched to that edge) for the hide delay: told by
 * the hover on its window and the pointer leaving it (watchPointerLeave), by the pointer hook while
 * the pointer is in the gap under it, and checked again when the delay runs out. It stays while a
 * press that began on it is held (a drag), and stays or comes back while a menu, preview or
 * flyout of the dock or the widgets window is open, and while Start, Search or a taskbar flyout is
 * in front, as the taskbar does. Turned off, nothing is hooked or timed.
 */
export function startAutoHide(handle: AppHandle, dock: () => DockWindow | undefined, isBusy: () => boolean) {
  app = handle;
  dockOf = dock;
  busy = isBusy;
  onConfigSaved(sync);
  sync();
}

/** Hover on the dock's root (Dock.tsx, only while auto-hide is on): the pointer came onto its window or left it. */
export function dockHovered() {
  evaluate();
}
