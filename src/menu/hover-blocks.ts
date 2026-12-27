import type { AppHandle } from "@tarve/core";
import { onSurfaceChange } from "../dock/surfaces";

/**
 * What keeps things from opening on hover over the dock (a menu, a window preview, the media flyout,
 * a drag, the editing, a held button) letting go, and the dock's presses: what the panels, the media
 * flyout, the widget peek and the tips hear of them.
 */

/** A press on the dock ("down", any button), or a click ("click": the primary button released with no drag since its press). */
export type DockPress = "down" | "click";

const pressListeners = new Set<(press: DockPress) => void>();
const anyPressListeners = new Set<() => void>();
const unblockListeners = new Set<() => void>();
const choiceListeners = new Set<() => void>();
const inputListeners = new Set<() => void>();

/** `fn` hears an entry chosen in one of the dock's menus: what that menu held opens nothing once it closes. */
export function onMenuChoice(fn: () => void): () => void {
  choiceListeners.add(fn);
  return () => choiceListeners.delete(fn);
}

/** An entry of one of the dock's menus was chosen (before the menu closes). */
export function menuChose() {
  for (const fn of choiceListeners) fn();
}

export function onDockPress(fn: (press: DockPress) => void): () => void {
  pressListeners.add(fn);
  return () => pressListeners.delete(fn);
}

/** `fn` hears each press (any button) in any of the dock's windows: the dock and its popups. */
export function onPress(fn: () => void): () => void {
  anyPressListeners.add(fn);
  return () => anyPressListeners.delete(fn);
}

/** `fn` hears whatever reaches the dock's windows: each event of the dock or a popup, and the dock's focus changes. */
export function onInput(fn: () => void): () => void {
  inputListeners.add(fn);
  return () => inputListeners.delete(fn);
}

/** Hears the presses and the rest of the input of popup `handle` (its pointerEvents; createPopup's attach). */
export function watchPresses(handle: AppHandle) {
  handle.onEvent((event) => {
    if (event.type === "pointer" && event.phase === "down") pressedAnywhere();
    heard();
  });
}

function pressedAnywhere() {
  for (const fn of anyPressListeners) fn();
}

function heard() {
  for (const fn of inputListeners) fn();
}

/**
 * Runs `fn` each time what holds the pointer may have let go: a button came up on the dock, a drag
 * on it ended, one of its windows closed (the editing ends with the widgets window). After the input
 * being handled: a release's click (which may close a panel or spend a rest) and the drag's end
 * come first.
 */
export function onUnblock(fn: () => void): () => void {
  unblockListeners.add(fn);
  return () => unblockListeners.delete(fn);
}

/** Hears them on the dock's app (its pointerEvents, main.tsx). */
export function watchHoverBlocks(app: AppHandle) {
  let pressing = false;
  const pressed = (press: DockPress) => {
    for (const fn of pressListeners) fn(press);
  };
  const unblocked = () =>
    queueMicrotask(() => {
      for (const fn of unblockListeners) fn();
    });
  app.onEvent((event) => {
    // A press that starts a drag clicks nothing.
    if (event.type === "dragStart") pressing = false;
    else if (event.type === "drop" || event.type === "dragCancel") unblocked();
    else if (event.type === "pointer" && event.phase === "down") {
      pressing = event.button === 0;
      pressed("down");
      pressedAnywhere();
    } else if (event.type === "pointer" && event.phase === "up") {
      if (pressing && event.button === 0) pressed("click");
      pressing = false;
      unblocked();
    }
    heard();
  });
  app.onFocusChange(heard);
  onSurfaceChange(unblocked);
}

/**
 * For what opens on a tile after the pointer rests there (the media flyout, the widget peek): a rest
 * that ended while something held the pointer (`hold`) rests again (`rest`) once that lets go, the
 * pointer still on its tile (`hovered`), unless an entry of the menu that held it was chosen. A click
 * on the tile spends its rests until the pointer leaves it (`moved`): the one held, the one under way
 * (`stop`), and any the opener would start.
 */
export function heldRests(o: { blocked: () => boolean; hovered: () => string; rest: (at: string) => void; stop: () => void }) {
  let held = "";
  let downOn = "";
  let spent = "";
  onDockPress((press) => {
    const at = o.hovered();
    if (press === "down") downOn = at;
    else if (at && at === downOn) {
      spent = at;
      held = "";
      o.stop();
    }
  });
  onMenuChoice(() => (held = ""));
  onUnblock(() => {
    if (!held || held !== o.hovered() || o.blocked()) return;
    const at = held;
    held = "";
    o.rest(at);
  });
  return {
    /** The rest on tile `at` ended while something held the pointer. */
    hold(at: string) {
      if (at !== spent) held = at;
    },
    /** Whether a click on tile `at` spent its rests. */
    spent: (at: string) => !!at && at === spent,
    /** The pointer left its tile or came onto another. */
    moved() {
      held = "";
      spent = "";
      downOn = "";
    },
  };
}
