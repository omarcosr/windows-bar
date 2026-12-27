/**
 * The pages of a panel (menu/panel.tsx), without the view: which pages are on the stack, which are
 * drawn (every page on the stack, and those still fading out after being closed), which are fading
 * out, from which side each came in, and the height the window keeps while the panel's height moves
 * from one page's to another's.
 */

export interface PageStack {
  /** Page names, the first one at the bottom; the last is shown. */
  pages: readonly string[];
  /**
   * Keys (pageKey) of the pages drawn: every page on the stack (those under the current one wait
   * hidden, so going back draws nothing anew) and closed ones still fading out.
   */
  mounted: readonly string[];
  /** Keys of the drawn pages fading out (covered or closed) whose fade has not ended. */
  leaving: readonly string[];
  /** Pages opened (they come in from the right) not yet past their first drawing's entrance. */
  from: Readonly<Record<string, 1>>;
}

/** A page's identity: its depth and name, so the same page opened again at another depth is another. */
export const pageKey = (depth: number, name: string) => `${depth}:${name}`;

export function newStack(first = "main"): PageStack {
  return { pages: [first], mounted: [pageKey(0, first)], leaving: [], from: {} };
}

export const currentKey = (s: PageStack) => pageKey(s.pages.length - 1, s.pages[s.pages.length - 1]!);

const depthOf = (key: string) => Number(key.slice(0, key.indexOf(":")));

const onStack = (s: PageStack, key: string) => {
  const depth = depthOf(key);
  return depth < s.pages.length && pageKey(depth, s.pages[depth]!) === key;
};

/** `name` opened on top: it comes in from the right, over the one shown. Opening the page already shown does nothing. */
export function pushPage(s: PageStack, name: string): PageStack {
  if (s.pages[s.pages.length - 1] === name) return s;
  const pages = [...s.pages, name];
  const key = pageKey(pages.length - 1, name);
  const covered = currentKey(s);
  const drawn = s.mounted.includes(key);
  return {
    pages,
    mounted: drawn ? s.mounted : [...s.mounted, key],
    leaving: [...s.leaving.filter((k) => k !== key && k !== covered), covered],
    from: drawn ? s.from : { ...s.from, [key]: 1 },
  };
}

/** `levels` pages back (never past the first): the page it lands on, drawn all along, comes back from where it is. */
export function popPage(s: PageStack, levels = 1): PageStack {
  const length = Math.max(1, s.pages.length - Math.max(0, levels));
  if (length === s.pages.length) return s;
  const pages = s.pages.slice(0, length);
  const key = pageKey(length - 1, pages[length - 1]!);
  const top = currentKey(s);
  // Closed under the shown one and already faded out: nothing of them fades, so they go at once.
  const gone = s.pages.slice(length, -1).flatMap((name, i) => {
    const k = pageKey(length + i, name);
    return s.leaving.includes(k) ? [] : [k];
  });
  const from = { ...s.from };
  for (const k of gone) delete from[k];
  const mounted = s.mounted.filter((k) => !gone.includes(k));
  return { pages, mounted, leaving: [...s.leaving.filter((k) => k !== key && k !== top), top], from };
}

/**
 * Where a drawn page rests relative to the current one: 0 the current, 1 to the right (closed: it
 * leaves the way it came), -1 to the left (covered by one opened after it).
 */
export function relation(s: PageStack, key: string): -1 | 0 | 1 {
  const current = currentKey(s);
  if (key === current) return 0;
  return depthOf(key) > depthOf(current) ? 1 : -1;
}

/** A page finished fading out: one no longer on the stack is no longer drawn. */
export function settlePage(s: PageStack, key: string): PageStack {
  if (!s.leaving.includes(key)) return s;
  const leaving = s.leaving.filter((k) => k !== key);
  if (onStack(s, key)) return { ...s, leaving };
  const from = { ...s.from };
  delete from[key];
  return { ...s, mounted: s.mounted.filter((k) => k !== key), leaving, from };
}

/** No page moves (reduced motion): the pages on the stack are drawn, none fading. */
export function settleAll(s: PageStack): PageStack {
  return { ...s, mounted: s.mounted.filter((k) => onStack(s, k)), leaving: [], from: {} };
}

/**
 * The height the panel's page area heads for: the current page's once it is measured, else the
 * one it was heading for (a page just opened is measured a frame after it is drawn).
 */
export function areaTarget(previous: number | undefined, measured: number | undefined): number | undefined {
  return measured ?? previous;
}

/**
 * Whether the page area's height moves when its target goes from `from` to `target` while it shows
 * `shown` (its last layout), so that a transitionEnd will end it: not from nothing (no height to move
 * from), and not to the height it shows already (within the half pixel layout rounds to), to which
 * Tarve starts no track: a page opened and closed again before a frame showed its height.
 */
export function heightMoves(from: number, target: number, shown: number): boolean {
  return from > 0 && target !== from && Math.abs(target - shown) > 0.5;
}

/**
 * The panel's openings and when each one's onOpened is due: each opening (and each close) takes a
 * new ticket, which cancels what the one before still had coming. Once an opening's content is on
 * screen (`visible`), its entrance ends `ms` later, by the clock Tarve's transitions and the window's
 * fade both run on; `opened` then runs once, unless another opening or a close came meanwhile. No
 * transition end or frame is waited for: one that never comes (no transition started, a frame
 * callback held while the window was hidden) cannot lose it.
 */
export function openings(schedule: (run: () => void, ms: number) => () => void) {
  let current = 0;
  let cancel: (() => void) | undefined;
  return {
    /** A new opening, or a close: the ticket an opening checks with `still`. */
    next(): number {
      cancel?.();
      cancel = undefined;
      return ++current;
    },
    still: (ticket: number) => ticket === current,
    /** Opening `ticket`'s content is on screen: `opened` once its entrance has run `ms`. */
    visible(ticket: number, ms: number, opened: () => void) {
      if (ticket !== current) return;
      cancel?.();
      cancel = schedule(() => {
        cancel = undefined;
        if (ticket === current) opened();
      }, ms);
    },
  };
}

/**
 * The page area's height the window keeps room for while it moves: the tallest it heads for or
 * comes from in this run, interrupted or not (a reversal half-way starts from between two), so the
 * window never cuts it off; 0 once nothing moves, when the window takes the content's size again.
 */
export function reservedHeight(previous: number, moving: boolean, heights: readonly (number | undefined)[]): number {
  if (!moving) return 0;
  return Math.max(previous, ...heights.map((h) => h ?? 0));
}
