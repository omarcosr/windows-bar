/**
 * What of the dock's popups is on screen, and what may share the screen with what: the one answer
 * every opener asks. As the taskbar's flyouts: one opened by a click (a menu, the hidden-icons
 * flyout, a clicked panel, the chart panel, an app's window list) keeps the screen until it is
 * dismissed: nothing opens on hover beside it, and opening it puts away whatever else was up. What
 * opens on hover (a panel, the widget peek, the media flyout, the window preview) hands over to the
 * next one the pointer rests on: one at a time. A tip (over another node than theirs: holdTip, the
 * openers' own hideTip) shares the screen with the panels, the peek and the media flyout, not with a
 * menu or a window preview, which cover the dock's buttons as the taskbar's do; one drawn inside a
 * surface (a panel, the hidden-icons flyout) shares it with anything.
 */
export const SURFACES = ["panel", "chart", "peek", "flyout", "preview", "menu", "hidden", "tip"] as const;
export type Surface = (typeof SURFACES)[number];
const TIP_BESIDE: readonly Surface[] = ["panel", "chart", "peek", "flyout"];

export interface SurfaceState {
  /** On screen now. */
  shown(): boolean;
  /** Opened by a click (else on hover). */
  clicked(): boolean;
  /** Puts it away. */
  close(): void;
}

const states = new Map<Surface, SurfaceState>();

export function registerSurface(name: Surface, state: SurfaceState) {
  states.set(name, state);
}

/** The surfaces on screen now. */
export function onScreen(): { name: Surface; clicked: boolean }[] {
  const up: { name: Surface; clicked: boolean }[] = [];
  for (const name of SURFACES) {
    const state = states.get(name);
    if (state?.shown()) up.push({ name, clicked: state.clicked() });
  }
  return up;
}

/** Whether `next` may come on screen beside `shown`; `inside`: `next` is a tip drawn inside a surface (a panel, the hidden-icons flyout). */
export function shares(shown: Surface, next: Surface, inside = false): boolean {
  if (next === "tip") return inside || TIP_BESIDE.includes(shown);
  if (shown === "tip") return TIP_BESIDE.includes(next);
  return false;
}

/** Whether `name` may open on hover now: a tip beside nothing it does not share the screen with, the others beside nothing opened by a click. */
export function mayOpenOnHover(name: Surface, inside = false): boolean {
  return onScreen().every((s) => s.name === name || shares(s.name, name, inside) || (!s.clicked && name !== "tip"));
}

/**
 * `name` came on screen: what may not share the screen with it goes. One that opened on hover
 * while one opened by a click came (they crossed) goes itself, as a tip beside anything it does
 * not share the screen with.
 */
export function surfaceOpened(name: Surface, inside = false) {
  const self = states.get(name);
  if (!self) return;
  const others = onScreen().filter((s) => s.name !== name && !shares(s.name, name, inside));
  if (!others.length) return;
  if (name === "tip" || (!self.clicked() && others.some((s) => s.clicked))) return self.close();
  for (const s of others) states.get(s.name)!.close();
}
