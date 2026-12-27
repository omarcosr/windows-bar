/**
 * Which presses and clicks a panel's current page takes (menu/panel.tsx): none whose press went
 * down before the page came in, none repeating a run of clicks begun before it when a click brought
 * it in (the second click of the double click whose first did: the page slides in under the pointer),
 * and no keyboard activation while an activation key held since before it came is still down (its
 * auto-repeat). A deliberate click (a new run, by the system's double-click time and distance), any
 * click on a page no press brought in (Esc came back to it), or a key pressed anew acts at once.
 */
export function pressGate() {
  /** Since the page came in: a press went down on it, and one of those began its own run of clicks. */
  let pressedHere = false;
  let runHere = false;
  /** The page may have come in by a click (a press went down on the one before it since that came, or it opened): repeats of that click's run act on nothing here. */
  let byClick = true;
  const keysDown = new Set<string>();
  const heldFromBefore = new Set<string>();
  return {
    /** The current page changed (`opened`: the panel opened, else a page opened or closed). */
    pageCame(opened = false) {
      byClick = opened || pressedHere;
      pressedHere = runHere = false;
      heldFromBefore.clear();
      for (const key of keysDown) heldFromBefore.add(key);
    },
    /**
     * The window lost the keyboard (another window took it, or the panel closed or opened): a key
     * down now goes up elsewhere, so none counts as held. One still held repeats in as from before.
     */
    keysLost() {
      keysDown.clear();
      heldFromBefore.clear();
    },
    /** A press went down on the current page, `clickCount` its place in its run of clicks. */
    pressed(clickCount: number) {
      pressedHere = true;
      if (clickCount <= 1 || !byClick) runHere = true;
    },
    /** An activation key (Enter, Space) went down (`repeat`: by auto-repeat) or up. */
    key(code: string, down: boolean, repeat: boolean) {
      if (!down) {
        keysDown.delete(code);
        heldFromBefore.delete(code);
        return;
      }
      // Repeating, yet never seen going down: it went down before the window had the keyboard.
      if (repeat && !keysDown.has(code)) heldFromBefore.add(code);
      keysDown.add(code);
    },
    /** Whether a click acts (`clickCount` 0 from the keyboard or assistive technology). */
    takes(clickCount: number) {
      return clickCount > 0 ? pressedHere && runHere : heldFromBefore.size === 0;
    },
    /** Whether a press that acts as it goes down (a slider's) acts; asked before pressed() hears of it. */
    pressTakes(clickCount: number) {
      return clickCount <= 1 || runHere || !byClick;
    },
  };
}

type Point = { x: number; y: number };

/** How far past its rectangle the pointer goes before it has left a place (logical px). */
const BEYOND = 4;

/**
 * Where a finger's or a pen's second tap lands (logical px): a touch target as Windows sizes one
 * (40–48), far looser than the mouse's double-click rectangle.
 */
const TAP = { width: 48, height: 48 };

/**
 * The place of the last press, where a destructive or session-ending control takes no press until
 * the pointer has left it (moved past the rectangle around it, and BEYOND): whatever that press put
 * there (a page, a row that opened), and wherever a scroll slides another under the still pointer.
 * The rectangle is the mouse's double-click one (`mouseBox()`), a touch target's for a finger or a
 * pen. Points and sizes are logical px, so a place is as large at every display scale. No timer:
 * moving away lets them at once, even back to the same place; a tap that lands outside it lets go
 * too, so a control lying wholly inside a finger's place takes the tap after one elsewhere.
 */
export function pressPlace(mouseBox: () => { width: number; height: number }) {
  let at: (Point & { dx: number; dy: number }) | null = null;
  const near = (p: Point) => !!at && Math.abs(p.x - at.x) <= at.dx && Math.abs(p.y - at.y) <= at.dy;
  return {
    /** A press went down at `p` with a `pointerType` (Tarve's: mouse, touch or pen). */
    pressedAt(p: Point, pointerType = "mouse") {
      const b = pointerType === "touch" || pointerType === "pen" ? TAP : mouseBox();
      at = { ...p, dx: b.width / 2 + BEYOND, dy: b.height / 2 + BEYOND };
    },
    /** The pointer is at `p` (`null`: it left the surface): whether that let go of the place. */
    moved(p: Point | null) {
      if (!at || (p && near(p))) return false;
      at = null;
      return true;
    },
    /** Whether a press at `p` is refused to a destructive control. */
    refuses: (p: Point) => near(p),
    get held() {
      return at !== null;
    },
    clear() {
      at = null;
    },
  };
}
