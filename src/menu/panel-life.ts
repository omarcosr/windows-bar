import { openings } from "./panel-stack";

/** The window panelLife opens and closes (createDockPopup). */
export interface LifeWindow {
  /** Opened and not let go: a close lets go at once, while the window still fades out. */
  readonly shown: boolean;
  locate(still: () => boolean, point?: { x: number; y: number }): Promise<boolean>;
  measure(still: () => boolean): Promise<boolean>;
  /** `visible` once its content is on screen, with how long it takes from then to its place; `activate: false` leaves the keyboard where it is. */
  show(how: { activate?: boolean } | undefined, visible: (settleMs: number) => void): void;
  /** Fades it out; `done` once it is hidden, unless it was opened again meanwhile. */
  close(done: () => void): void;
  /** Another panel is to take its place (another one, or from another tile): settles once it may go in, where it comes in as the one shown goes, unless `still()` turned false meanwhile. */
  swap(still: () => boolean): Promise<void>;
  /** Whether the pointer is on its way to it from its tile, where that way is longer than the grace was made for (the bar's wave); none: never. */
  onWay?(): boolean;
}

/** How long the pointer rests on a tile before its panel opens on hover, as the media flyout's. */
export const REST_MS = 450;
/** How long a panel opened on hover stays once the pointer left its tile and it: the way between them. */
export const LEAVE_MS = 300;

export interface LifePanel {
  id: string;
  acquire?: () => () => void;
  onOpened?: () => void;
}

/**
 * The panel window's openings and closes, in whatever order they come (a swap to another tile, a
 * reopen while it still fades out, a blur, a fade that ends late). Each opening and each close
 * takes the next ticket: what an earlier one still has coming (its locate and measure, its
 * onOpened, the end of its fade) acts only while nothing newer came. A close's promise settles
 * once: true when Windows has hidden the window, false when an opening came first.
 */
export function panelLife<P extends LifePanel, O>(fx: {
  window: LifeWindow;
  schedule: (run: () => void, ms: number) => () => void;
  /** Runs `run` once the input being handled is all dispatched: a release's click comes after it. */
  afterInput: (run: () => void) => void;
  /** Before each opening and close (`closing`): the tip goes, and from a close's start its surface takes no input. */
  begin: (closing: boolean) => void;
  /** Where an opening from dock node `anchor` goes (physical px); undefined: under the pointer. */
  point: (anchor: string) => { x: number; y: number } | undefined;
  /** Puts `next` in the surface, where its entrance starts. */
  mount: (next: P, options: O) => void;
  /** Empties the surface once a close is over. */
  unmount: () => void;
  /** Panel `panel` was let go (a close, another panel in its place): `release` lets its pollers go, once nothing shows it any more. */
  letGo: (panel: P, release: () => void) => void;
  /** Panel `panel` opens again while it is still shown, let go: the release `letGo` holds for it, taken back (what it holds stays held), if any. */
  regain: (panel: P) => (() => void) | undefined;
  /** The content is on screen and its entrance runs: how long, from now, until it is still. */
  entering: (settleMs: number) => number;
  /** Shown (`focus`: it takes the keyboard, as a clicked panel), or let go. */
  changed: (open: boolean, focus: boolean) => void;
  /** Something else has the pointer's attention (a menu, a window preview, the media flyout, a drag, a held button): no panel opens on hover. */
  blocked: () => boolean;
}) {
  const tickets = openings(fx.schedule);
  let spec: P | null = null;
  let anchor = "";
  let release: (() => void) | undefined;
  /** The latest opening's ticket: still current while it comes in or stays open. */
  let opening = 0;
  /** A close's fade runs: its hide is still to come. */
  let fading = false;
  /** Hides given to the window (each close's end), and the "hide" changes Windows reported for them. */
  let issued = 0;
  let seen = 0;
  /** Closes still waiting: each for the `need`-th hide. */
  let waiting: { need: number; done: (closed: boolean) => void }[] = [];
  /** A press on a button of the dock took the focus: its click toggles the panel (on its tile) or opens another in its place, else it closes at the release. */
  let pressed = false;
  /** Opened on hover and not pinned since: without the keyboard, it goes once the pointer has left its tile and it. */
  let floating = false;
  /** The tile opening on hover that the pointer is on ("" when none), what opens its panel, and its rest and the leave's grace under way. */
  let hovered = "";
  let hoverOpens: (() => void) | undefined;
  let rest: (() => void) | undefined;
  let leave: (() => void) | undefined;
  /** A rest that ended while something else held the pointer (fx.blocked): it starts again once that lets go, the pointer still on its tile. */
  let held: { at: string; opens: () => void } | null = null;
  /**
   * The pointer is on the panel's surface, as the surface's own pointer events say: not the box its
   * window is placed in, which its entrance (scaled, moved) and a height move leave it short of.
   */
  let over = false;

  const letGo = () => {
    if (release && spec) fx.letGo(spec, release);
    else release?.();
    release = undefined;
  };
  const stopLeave = () => {
    leave?.();
    leave = undefined;
  };
  const stopRest = () => {
    rest?.();
    rest = undefined;
  };
  /** An opening is coming in or open (not closed since). */
  const up = () => opening > 0 && tickets.still(opening);
  /** `opens` once the pointer rested on tile `at` REST_MS, at once while another opened on hover is up; a clicked one stays. */
  const restOn = (at: string, opens: () => void) => {
    rest = fx.schedule(
      () => {
        rest = undefined;
        if (hovered !== at || (up() && !floating)) return;
        if (fx.blocked()) held = { at, opens };
        else opens();
      },
      up() ? 0 : REST_MS,
    );
  };

  async function open(next: P, at: string, options: O, hover = false) {
    const ticket = (opening = tickets.next());
    pressed = false;
    floating = hover;
    held = null;
    // A surface of its own: the pointer is on it once it says so.
    over = false;
    stopLeave();
    // A click's opening: a rest still under way does not replace it with one on hover.
    if (!hover) stopRest();
    fx.begin(false);
    for (const w of waiting.splice(0)) w.done(false);
    const still = () => tickets.still(ticket);
    // Another panel, or one from another tile, where one is up or fades out: it comes in as that one goes.
    const ready = spec && (spec.id !== next.id || anchor !== at) && (fx.window.shown || fading) ? fx.window.swap(still) : null;
    if (spec && spec.id !== next.id) letGo();
    spec = next;
    anchor = at;
    release ??= fx.regain(next);
    const point = fx.point(at);
    if (ready) {
      await ready;
      if (!still()) return;
    }
    // Once the window it comes in place of has given way: an acquire can take a while.
    release ??= next.acquire?.();
    if (!(await fx.window.locate(still, point))) return;
    fx.mount(next, options);
    if (!(await fx.window.measure(still))) return;
    // A close fading out turns around: its end never comes.
    fading = false;
    fx.window.show(hover ? { activate: false } : undefined, (settleMs) => {
      if (still()) tickets.visible(ticket, fx.entering(settleMs), () => next.onOpened?.());
    });
    fx.changed(true, !hover);
    // The pointer may have left while it came: no later leave would close it.
    if (hover) left();
  }

  function close(): Promise<boolean> {
    tickets.next();
    pressed = false;
    floating = false;
    stopLeave();
    fx.begin(true);
    letGo();
    const shown = fx.window.shown;
    const need = shown || fading ? issued + 1 : issued;
    if (seen >= need) return Promise.resolve(true);
    const off = new Promise<boolean>((done) => waiting.push({ need, done }));
    if (shown) {
      fading = true;
      fx.window.close(() => {
        fading = false;
        issued++;
        // An opening that came since keeps what it mounted.
        if (!tickets.still(opening)) fx.unmount();
      });
      fx.changed(false, false);
    }
    return off;
  }

  /** A panel opened on hover takes the keyboard and stays, as a clicked one. */
  function pin() {
    if (!fx.window.shown || !floating) return;
    floating = false;
    stopLeave();
    fx.changed(true, true);
  }

  /** The pointer left a tile or the panel: one opened on hover goes a moment later unless it comes back to either; still on its way from the tile, it gets that moment once more. */
  function left() {
    stopLeave();
    if (!floating || !fx.window.shown || hovered || over) return;
    let again = true;
    const ends = () => {
      leave = undefined;
      if (!floating || hovered || over) return;
      if (again && fx.window.onWay?.()) {
        again = false;
        leave = fx.schedule(ends, LEAVE_MS);
        return;
      }
      void close();
    };
    leave = fx.schedule(ends, LEAVE_MS);
  }

  return {
    get spec() {
      return spec;
    },
    get anchor() {
      return anchor;
    },
    open,
    close,
    /** Opens `next`, or closes it when it is open from tile `at` (a second click on the tile); one opened there on hover is pinned. */
    toggle(next: P, at: string, options: O) {
      // A click on the tile: a rest held before it (by its own press too) opens nothing after it.
      held = null;
      if (fx.window.shown && spec?.id === next.id && anchor === at) {
        if (floating) pin();
        else void close();
      } else void open(next, at, options);
    },
    /**
     * Something else takes the pointer or the screen (a press of another button, a menu, a flyout
     * opened by a click): the panel goes. One opened on hover, the pointer still on its tile, opens
     * again after a fresh rest once that lets go (unblocked), unless an entry was chosen (chose).
     */
    giveWay() {
      if (floating && up() && hovered && hovered === anchor && hoverOpens) held = { at: hovered, opens: hoverOpens };
      void close();
    },
    /** An entry of the menu that put the panel away or held its rest was chosen: that rest opens nothing. */
    chose() {
      held = null;
    },
    /** Whether a panel (that one, with `id`) is open. */
    isOpen: (id?: string) => fx.window.shown && (!id || spec?.id === id),
    /** Whether the open panel came on hover and is not pinned. */
    isFloating: () => fx.window.shown && floating,
    /** The tile opening on hover that the pointer is on ("" when none). */
    get hovered() {
      return hovered;
    },
    /**
     * The pointer came onto (`on`) or left tile `at`, which opens its panel on hover: `opens` opens
     * it (with open's `hover`) once the pointer rested there REST_MS, at once while another opened
     * on hover is up, or after a fresh rest once something else holding the pointer lets go
     * (unblocked). A panel opened by a click stays as it is.
     */
    hover(at: string, on: boolean, opens: () => void) {
      if (!on) {
        if (hovered !== at) return;
        hovered = "";
        held = null;
        stopRest();
        left();
        return;
      }
      stopLeave();
      if (hovered === at) return;
      hovered = at;
      hoverOpens = opens;
      held = null;
      stopRest();
      if (up() && (!floating || anchor === at)) return;
      restOn(at, opens);
    },
    /**
     * What held the pointer (fx.blocked) may have let go: a rest it held starts again. Once the input
     * being handled is dispatched: a release's click, which may close the panel, comes first.
     */
    unblocked() {
      fx.afterInput(() => {
        if (!held || fx.blocked()) return;
        const { at, opens } = held;
        held = null;
        restOn(at, opens);
      });
    },
    /** The pointer moved on the panel's surface (`on`), or left it. */
    pointer(on: boolean) {
      if (over === on) return;
      over = on;
      if (!on) left();
    },
    /** A press on the panel's surface (it takes the keyboard): one opened on hover is pinned. */
    focused: pin,
    /**
     * The window lost the focus: to a press on a button of the dock (`onDock`), whose click toggles it
     * or opens another panel in its place as a switch on hover does (it stays as it is until then), or
     * elsewhere.
     */
    blurred(onDock: boolean) {
      if (!fx.window.shown) return;
      if (onDock) pressed = true;
      else void close();
    },
    /** A mouse button came up on the dock: a press there that clicked no panel open or shut (another button, a drag, a button without one) closes it. */
    released() {
      if (!pressed) return;
      fx.afterInput(() => {
        if (pressed) void close();
      });
    },
    /** Windows reported the window hidden. */
    hidden() {
      // A hide it was not given (none to pair with) counts for no close.
      if (seen < issued) seen++;
      waiting = waiting.filter((w) => {
        if (seen < w.need) return true;
        w.done(true);
        return false;
      });
    },
    /** For a harness drawing the surface in its own window: `next` is the panel, without opening. */
    preview(next: P) {
      letGo();
      spec = next;
      release = next.acquire?.();
    },
  };
}
