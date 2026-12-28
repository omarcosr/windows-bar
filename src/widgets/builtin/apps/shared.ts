import { toRaw } from "@tarve/core";
import { config, onConfigSaved, saveConfig, type WidgetInstance } from "../../../config";
import { mainBar } from "../../../runtime/bar";
import type { TaskbarPin } from "../../../services/taskbar-pins";
import type { DockPin } from "./item";

/** The most buttons the dock's own order keeps. */
export const MAX_ORDER = 200;

/**
 * The settings every apps widget holds the same, on every bar, as Windows' pins are: the dock's own pins,
 * the order its buttons were dragged to, and whether open apps that are not pinned show. The main bar's
 * process sets one changed in one of them (by its bar, or in the settings window) in all the others; the
 * main bar's own keeps them where versions before the other displays' bars read and write them.
 */
const SHARED = ["dockPins", "order", "showUnpinned"];
const appsWidgets = () => [...config.widgets, ...(config.secondaryWidgets ?? [])].filter((w) => w.type === "apps");
/** Each shared setting as JSON. */
const shared = new Map<string, string>();
/** The apps widgets holding the shared settings: one placed since takes them. */
let holding = new Set<string>();

function share(): boolean {
  const apps = appsWidgets();
  let changed = false;
  for (const key of SHARED) {
    const valueOf = (w: WidgetInstance) => {
      const value = toRaw(w.config)[key];
      return value === undefined ? undefined : JSON.stringify(value);
    };
    const set = apps.find((w) => holding.has(w.id) && valueOf(w) !== undefined && valueOf(w) !== shared.get(key)) ?? (shared.has(key) ? undefined : apps.find((w) => valueOf(w) !== undefined));
    if (set) shared.set(key, valueOf(set)!);
    const value = shared.get(key);
    if (value === undefined) continue;
    for (const w of apps)
      if (valueOf(w) !== value) {
        w.config[key] = JSON.parse(value);
        changed = true;
      }
  }
  holding = new Set(apps.map((w) => w.id));
  return changed;
}

if (mainBar) {
  // At start the main bar's own sets them: an earlier version run meanwhile changed only that one.
  if (share()) saveConfig();
  onConfigSaved(() => {
    if (share()) saveConfig();
  });
}

/**
 * Puts `keys` (the buttons one bar shows, by orderKey, in their new order) into `order` in that
 * order, in the places those keys hold there: the buttons only the other bars show keep theirs.
 * Keys `order` lacks take places at its end.
 */
export function placeInOrder(order: readonly string[], keys: readonly string[]): string[] {
  const mine = new Set(keys);
  const next = [...order];
  const slots = next.flatMap((key, i) => (mine.has(key) ? [i] : []));
  for (const key of keys) if (!order.includes(key)) slots.push(next.push(key) - 1);
  keys.forEach((key, i) => (next[slots[i]!] = key));
  return next;
}

const list = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);

/**
 * A dock pin kept under its program's path is that program's, whatever ID its windows carry: the same app
 * as Windows' own pin of the program alone. Running, they already share its button; with no window to tell
 * (closed, or open on another display), this does.
 */
export function pinnedInWindows(pin: DockPin, taskbar: readonly TaskbarPin[]): boolean {
  return pin.key === pin.program && taskbar.some((p) => p.program === pin.program && !p.args);
}

/** The pins another bar made or took off since `was`, made or taken off in `held` (what the main bar's process holds now). */
export function mergePins(was: DockPin[] | undefined, theirs: DockPin[], held: DockPin[] | undefined): DockPin[] {
  const before = new Set(list(was).map((p) => p.key));
  const kept = new Set(list(theirs).map((p) => p.key));
  const next = list(held).filter((p) => !before.has(p.key) || kept.has(p.key));
  for (const pin of list(theirs)) if (!before.has(pin.key) && !next.some((p) => p.key === pin.key)) next.push(pin);
  return next;
}

/** The buttons another bar dragged since `was` (those whose place in the order changed, or new to it), put in their order into the places they hold in `held`. */
export function mergeOrder(was: string[] | undefined, theirs: string[], held: string[] | undefined): string[] {
  const before = list(was);
  return placeInOrder(list(held), list(theirs).filter((key, i) => before[i] !== key)).slice(0, MAX_ORDER);
}
