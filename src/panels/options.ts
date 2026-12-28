import { toRaw, type MotionTransition } from "@tarve/core";
import { config, onConfigSaved, saveConfig } from "../config";
import { bounce } from "../motion";
import { ui } from "../theme";

/**
 * What the user chose for the dock's panels (Quick Settings, Home, Processor, Disks): for each panel
 * which blocks it shows and in what order, the items inside them and their order, and its own values;
 * and one look (density, corners, text, material, accent, motion) that everything the bar opens
 * draws with, its panels, menus, previews, flyouts and tips (menu/popup.ts, menu/look.ts), by
 * default as the bar's appearance, with the panels' own width, height and how they open. config.panels
 * holds only what differs from the defaults, which are today's panels; what is read back is always
 * whole and valid (normalizePanel, normalizeLook): unknown ids and values are dropped, ids a later
 * version adds come in at their default place, and no panel loses its last block. Panels read
 * through panelOptions / visibleIds / panelValues / panelLook, and every other surface through
 * surfaceLook, which follow the config store (and the bar's settings), so what is open and the
 * settings page's preview change as the user changes them.
 */

export type PanelId = "quick" | "home" | "processor" | "disks";
export const PANEL_IDS: readonly PanelId[] = ["quick", "home", "processor", "disks"];

// ---------- the definitions ----------

/** `block`: the block the value belongs to (the settings page shows it there); none: the panel's own. */
export interface ChoiceSpec<O extends string = string> {
  kind: "choice";
  options: readonly O[];
  default: O;
  block?: string;
}
/** A whole number from `min` to `max` in steps of `step`; `off` is also allowed (0: "automatic"). */
export interface IntSpec {
  kind: "int";
  min: number;
  max: number;
  step: number;
  default: number;
  off?: number;
  block?: string;
}
export interface BoolSpec {
  kind: "bool";
  default: boolean;
  block?: string;
}
export interface TextSpec {
  kind: "text";
  max: number;
  default: string;
  block?: string;
}
/** "#rrggbb". */
export interface ColorSpec {
  kind: "color";
  default: string;
  block?: string;
}
/** A set of names (app ids), each non-empty, at most `max` of them. */
export interface NamesSpec {
  kind: "names";
  max: number;
  default: readonly string[];
  block?: string;
}
export type ValueSpec = ChoiceSpec | IntSpec | BoolSpec | TextSpec | ColorSpec | NamesSpec;

/** Items a user switches on and off and, with `reorder`, puts in order; `min` of them always stay on. */
export interface ListSpec<I extends string = string> {
  /** The default order. */
  items: readonly I[];
  /** Off by default. */
  hidden: readonly I[];
  reorder: boolean;
  min: number;
  /** The block the items are inside ("blocks" itself has none). */
  block?: string;
}

const choice = <const O extends string>(options: readonly O[], value: NoInfer<O>, block?: string): ChoiceSpec<O> => ({ kind: "choice", options, default: value, block });
const int = (min: number, max: number, step: number, value: number, block?: string, off?: number): IntSpec => ({ kind: "int", min, max, step, default: value, off, block });
const bool = (value: boolean, block?: string): BoolSpec => ({ kind: "bool", default: value, block });
const text = (max: number, block?: string): TextSpec => ({ kind: "text", max, default: "", block });
const color = (value: string, block?: string): ColorSpec => ({ kind: "color", default: value, block });
const names = (max: number, block?: string): NamesSpec => ({ kind: "names", max, default: [], block });
const list = <const I extends string>(items: readonly I[], o: { hidden?: readonly NoInfer<I>[]; reorder?: boolean; min?: number; block?: string } = {}): ListSpec<I> => ({
  items,
  hidden: o.hidden ?? [],
  reorder: o.reorder ?? true,
  min: o.min ?? 0,
  block: o.block,
});

/** The look of all the bar opens; width, maxHeight and openOn are the panels' alone. */
const LOOK = {
  width: choice(["compact", "normal", "wide", "custom"], "normal"),
  /**
   * "custom" width, % of each panel's own: up to 145 keeps the widest (432 px) within 640 px; under
   * 90 Quick Settings' tiles cut their names short.
   */
  widthScale: int(90, 145, 5, 100),
  density: choice(["compact", "normal", "spacious"], "normal"),
  /** "bar": the bar's corners; "custom": `radius`, in the bar's own range, so turning to it never changes the corners. */
  corners: choice(["bar", "custom"], "bar"),
  radius: int(0, 32, 1, 14),
  textScale: int(85, 130, 5, 100),
  /** "bar": the bar's own material; "solid": Windows' plain flyout colour. Either at the opacity `transparency` says. */
  material: choice(["bar", "solid"], "bar"),
  /** "bar": as the bar shows it (opaque where it is opaque or blurs, else its opacity); "custom": `opacity`, wherever. */
  transparency: choice(["bar", "custom"], "bar"),
  /** Steps of 1: the bar's opacity, which an own one starts from (chooseLook), is any whole percent. */
  opacity: int(30, 100, 1, 90),
  accent: choice(["windows", "custom"], "windows"),
  accentColor: color("#0078d4"),
  animation: choice(["bar", "smooth", "elastic", "none"], "bar"),
  speed: int(50, 200, 10, 100),
  /** "rise": out of the bar, sliding and fading; "drop": born out of the bar as a drop of it (menu/drop.tsx), its body lifting `dropAmount` % as far past its place as its neck stretches, at `dropSpeed` % of the look's speed. */
  opening: choice(["rise", "drop"], "rise"),
  dropAmount: int(0, 200, 10, 100),
  dropSpeed: int(25, 300, 5, 100),
  openOn: choice(["click", "hover"], "click"),
  /** 0: as tall as the screen leaves. */
  maxHeight: int(320, 1200, 20, 0, undefined, 0),
};

const LETTERS = ["A:", "B:", "C:", "D:", "E:", "F:", "G:", "H:", "I:", "J:", "K:", "L:", "M:", "N:", "O:", "P:", "Q:", "R:", "S:", "T:", "U:", "V:", "W:", "X:", "Y:", "Z:"] as const;

/** Each panel: its width today, its lists ("blocks" first) and its values. */
const DEFS = {
  quick: {
    width: 384,
    lists: {
      blocks: list(["tiles", "sliders", "actions", "background", "footer"], { min: 1 }),
      tiles: list(["network", "bluetooth", "sound", "power"], { block: "tiles" }),
      sliders: list(["brightness", "volume"], { block: "sliders" }),
      actions: list(["dnd", "darkMode", "micMute", "screenshot", "colorPicker", "cast"], { block: "actions" }),
      footer: list(["battery", "privacy", "lock", "settings", "power"], { block: "footer" }),
    },
    values: {
      columns: int(2, 4, 1, 3, "actions"),
      labels: bool(true, "actions"),
      sliderValues: bool(true, "sliders"),
    },
  },
  home: {
    width: 432,
    lists: {
      blocks: list(["greeting", "clock", "date", "music", "notifications", "calendar"], { hidden: ["calendar"], min: 1 }),
      music: list(["timeline", "player", "output", "openPlayer"], { reorder: false, block: "music" }),
    },
    values: {
      greetingName: choice(["account", "custom", "none"], "account", "greeting"),
      customName: text(40, "greeting"),
      seconds: choice(["windows", "on", "off"], "windows", "clock"),
      hours: choice(["windows", "h12", "h24"], "windows", "clock"),
      coverTint: bool(true, "music"),
      grouping: bool(true, "notifications"),
      lines: int(1, 4, 1, 2, "notifications"),
      pictures: bool(true, "notifications"),
      maxItems: int(2, 20, 1, 0, "notifications", 0),
      dndSwitch: bool(true, "notifications"),
      mutedApps: names(100, "notifications"),
      firstDay: choice(["windows", "monday", "sunday", "saturday"], "windows", "calendar"),
    },
  },
  processor: {
    width: 368,
    lists: {
      blocks: list(["switcher", "usage", "programs", "taskManager"], { min: 1 }),
      usage: list(["chart", "details"], { reorder: false, block: "usage" }),
    },
    values: {
      start: choice(["tile", "cpu", "memory"], "tile"),
      programs: int(3, 10, 1, 6, "programs"),
      processCount: bool(true, "programs"),
      sort: choice(["usage", "name"], "usage", "programs"),
    },
  },
  disks: {
    width: 352,
    lists: {
      blocks: list(["fixed", "removable", "network", "button"], { min: 1 }),
      drives: list(LETTERS),
    },
    values: {
      summary: bool(true),
      show: choice(["used", "free"], "used"),
      warn: int(50, 99, 1, 80),
      danger: int(51, 100, 1, 90),
    },
  },
} as const satisfies Record<PanelId, { width: number; lists: { blocks: ListSpec } & Record<string, ListSpec>; values: Record<string, ValueSpec> }>;

type Defs = typeof DEFS;
type LookDef = typeof LOOK;

type ValueOf<V> = V extends ChoiceSpec<infer O> ? O : V extends IntSpec ? number : V extends BoolSpec ? boolean : V extends NamesSpec ? readonly string[] : string;
type ItemOf<L> = L extends ListSpec<infer I> ? I : never;

export type ListId<P extends PanelId> = keyof Defs[P]["lists"] & string;
export type ItemId<P extends PanelId, L extends ListId<P>> = ItemOf<Defs[P]["lists"][L]>;
export type BlockId<P extends PanelId> = ItemId<P, "blocks" & ListId<P>>;
export type ValueKey<P extends PanelId> = keyof Defs[P]["values"] & string;
export type PanelValues<P extends PanelId> = { readonly [K in ValueKey<P>]: ValueOf<Defs[P]["values"][K]> };
export type LookKey = keyof LookDef & string;
export type LookValues = { readonly [K in LookKey]: ValueOf<LookDef[K]> };

/** A list as stored and read: every item in order, and those switched off. */
export interface ListState<I extends string = string> {
  readonly order: readonly I[];
  readonly hidden: readonly I[];
}

export interface PanelOptions<P extends PanelId = PanelId> {
  readonly lists: { readonly [L in ListId<P>]: ListState<ItemId<P, L>> };
  readonly values: PanelValues<P>;
}

/** config.panels[id]: only what differs from the panel's defaults. */
export interface StoredPanel {
  lists?: Record<string, { order?: string[]; hidden?: string[] }>;
  values?: Record<string, unknown>;
}
/** Where config.panels keeps the shared look: no PanelId (a plain word) can be this key. */
export const LOOK_KEY = "@look";
export type StoredPanels = Partial<Record<PanelId, StoredPanel>> & { [LOOK_KEY]?: Record<string, unknown> };

/** The width a panel has by default, logical px. */
export const baseWidth = (id: PanelId) => DEFS[id].width;

/** A panel's lists ("blocks" first), for the settings page. */
export function listSpecs(id: PanelId): Readonly<Record<string, ListSpec>> {
  return DEFS[id].lists;
}

/** A panel's own values, for the settings page. */
export function valueSpecs(id: PanelId): Readonly<Record<string, ValueSpec>> {
  return DEFS[id].values;
}

/** The look's values, for the settings page. */
export const lookSpecs = (): Readonly<Record<string, ValueSpec>> => LOOK;

// ---------- validation ----------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The known ids of `raw`, each once, in its order. */
function knownIds(raw: unknown, known: ReadonlySet<string>): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const id of raw) if (typeof id === "string" && known.has(id) && !out.includes(id)) out.push(id);
  return out;
}

/**
 * A stored list made whole: unknown ids go; ids it does not hold (added by a later version) come in
 * right after the item that comes before them by default (last when they are last by default), off
 * when they are off by default; with
 * fewer than `min` on, the first ones off by default order come back on.
 */
export function normalizeList<I extends string>(spec: ListSpec<I>, raw: unknown): ListState<I> {
  const known = new Set<string>(spec.items);
  const stored = isObject(raw) ? raw : {};
  const order = spec.reorder ? (knownIds(stored.order, known) as I[]) : [];
  const hidden = knownIds(stored.hidden, known) as I[];
  const seen = new Set<string>([...order, ...hidden]);
  if (!spec.reorder) order.push(...spec.items);
  else {
    spec.items.forEach((id, i) => {
      if (order.includes(id)) return;
      // Nothing the list knew comes after it by default: it goes last.
      if (!spec.items.slice(i + 1).some((after) => seen.has(after))) return void order.push(id);
      let at = 0;
      for (let k = i - 1; k >= 0; k--) {
        const before = order.indexOf(spec.items[k]!);
        if (before >= 0) {
          at = before + 1;
          break;
        }
      }
      order.splice(at, 0, id);
    });
  }
  for (const id of spec.hidden) if (!seen.has(id) && !hidden.includes(id)) hidden.push(id);
  for (const id of spec.items) {
    if (order.length - hidden.length >= spec.min) break;
    const i = hidden.indexOf(id);
    if (i >= 0) hidden.splice(i, 1);
  }
  return { order, hidden: order.filter((id) => hidden.includes(id)) };
}

/** A stored value made valid: the default when it is not one of `spec`'s. */
export function normalizeValue(spec: ValueSpec, raw: unknown): unknown {
  switch (spec.kind) {
    case "choice":
      return typeof raw === "string" && spec.options.includes(raw) ? raw : spec.default;
    case "int": {
      if (typeof raw !== "number" || !Number.isFinite(raw)) return spec.default;
      if (spec.off !== undefined && raw === spec.off) return raw;
      const stepped = spec.min + Math.round((raw - spec.min) / spec.step) * spec.step;
      return Math.max(spec.min, Math.min(spec.max, stepped));
    }
    case "bool":
      return typeof raw === "boolean" ? raw : spec.default;
    case "text":
      // eslint-disable-next-line no-control-regex
      return typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, spec.max) : spec.default;
    case "color":
      return typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : spec.default;
    case "names": {
      if (!Array.isArray(raw)) return spec.default;
      const out: string[] = [];
      for (const name of raw) {
        if (typeof name !== "string") continue;
        const clean = name.trim().slice(0, 260);
        if (clean && !out.includes(clean)) out.push(clean);
      }
      return out.slice(0, spec.max);
    }
  }
}

function normalizeValues(specs: Record<string, ValueSpec>, raw: unknown): Record<string, unknown> {
  const stored = isObject(raw) ? raw : {};
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(specs)) out[key] = normalizeValue(spec, Object.hasOwn(stored, key) ? stored[key] : undefined);
  return out;
}

/** Values that depend on each other, after `changed` was set (stored ones: as if the first changed). */
function settle(id: PanelId, values: Record<string, unknown>, changed?: string) {
  if (id !== "disks") return;
  const warn = values.warn as number;
  const danger = values.danger as number;
  if (warn < danger) return;
  if (changed === "danger") values.warn = Math.max(50, danger - 1);
  else values.danger = Math.min(100, warn + 1);
  if ((values.warn as number) >= (values.danger as number)) values.warn = (values.danger as number) - 1;
}

/** A panel's options from what config.json holds for it (anything at all): whole and valid. */
export function normalizePanel<P extends PanelId>(id: P, raw: unknown): PanelOptions<P> {
  const stored = isObject(raw) ? raw : {};
  const lists: Record<string, ListState> = {};
  const storedLists = isObject(stored.lists) ? stored.lists : {};
  for (const [key, spec] of Object.entries(DEFS[id].lists as Record<string, ListSpec>)) lists[key] = normalizeList(spec, storedLists[key]);
  const values = normalizeValues(DEFS[id].values, stored.values);
  settle(id, values);
  return { lists, values } as unknown as PanelOptions<P>;
}

/** A panel as it is by default: today's. */
export const defaultOptions = <P extends PanelId>(id: P) => normalizePanel(id, undefined);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What of `now` differs from `was`, each value copied; undefined when nothing does. */
function differences(now: Record<string, unknown>, was: Record<string, unknown>) {
  let out: Record<string, unknown> | undefined;
  for (const key of Object.keys(now)) if (!same(now[key], was[key])) (out ??= {})[key] = structuredClone(now[key]);
  return out;
}

/** What config.json keeps of `options`: what differs from the defaults; undefined when nothing does. */
export function storedForm<P extends PanelId>(id: P, options: PanelOptions<P>): StoredPanel | undefined {
  const base = defaultOptions(id);
  const out: StoredPanel = {};
  const lists = options.lists as Record<string, ListState>;
  const baseLists = base.lists as Record<string, ListState>;
  for (const key of Object.keys(lists)) {
    const l = lists[key]!;
    if (!same(l, baseLists[key])) (out.lists ??= {})[key] = { order: [...l.order], hidden: [...l.hidden] };
  }
  const values = differences(options.values, base.values);
  if (values) out.values = values;
  return out.lists || out.values ? out : undefined;
}

/**
 * A look stored before opacity was a setting of its own (it has no `transparency`, which every look
 * stored since keeps: lookStoredForm): its translucent material is the plain fill at its opacity, a
 * solid one stays opaque, an opacity kept with the bar's material is now drawn.
 */
function upgradeLook(raw: unknown) {
  if (!isObject(raw) || Object.hasOwn(raw, "transparency")) return raw;
  const out: Record<string, unknown> = { ...raw };
  if (out.material === "custom") out.material = "solid";
  else if (out.material === "solid") out.opacity = 100;
  if (typeof out.opacity === "number") out.transparency = "custom";
  return out;
}

/** The look from what config.json holds for it (anything at all): whole and valid. */
export const normalizeLook = (raw: unknown) => normalizeValues(LOOK, upgradeLook(raw)) as unknown as LookValues;

/** The look by default: as the bar. */
export const defaultLook = () => normalizeLook(undefined);

/** What config.json keeps of `look`: what differs from the defaults, with its `transparency` (see upgradeLook); undefined when nothing does. */
export function lookStoredForm(look: LookValues) {
  const out = differences(look, defaultLook());
  return out && { ...out, transparency: look.transparency };
}

/**
 * The look an earlier build kept in each panel (config.panels[id].look) made one: each value from
 * the first panel that has it; a width in px becomes a share of that panel's own width.
 */
function legacyLook(all: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const id of PANEL_IDS) {
    const panel = all[id];
    if (!isObject(panel) || !isObject(panel.look)) continue;
    for (const [key, value] of Object.entries(panel.look)) {
      if (key === "customWidth") {
        if (!Object.hasOwn(out, "widthScale")) out.widthScale = typeof value === "number" ? (value / DEFS[id].width) * 100 : value;
      } else if (Object.hasOwn(LOOK, key) && !Object.hasOwn(out, key)) out[key] = value;
    }
  }
  // Its radius was the panel's own: there was no other kind.
  if (Object.hasOwn(out, "radius")) out.corners = "custom";
  return out;
}

// ---------- changes (each returns new options, or the same when nothing changes) ----------

type AnyOptions = PanelOptions<PanelId>;

function withList<O extends AnyOptions>(options: O, key: string, next: ListState): O {
  return { ...options, lists: { ...options.lists, [key]: next } };
}

/**
 * Switches item `item` of list `key` on or off. Switching off one of the last `min` on does nothing
 * (a panel keeps a block).
 */
export function setItemShown<P extends PanelId>(id: P, options: PanelOptions<P>, key: ListId<P>, item: string, on: boolean): PanelOptions<P> {
  const spec = (DEFS[id].lists as Record<string, ListSpec>)[key];
  const l = (options.lists as Record<string, ListState>)[key];
  if (!spec || !l || !l.order.includes(item)) return options;
  const off = l.hidden.includes(item);
  if (off !== on) return options;
  if (!on && l.order.length - l.hidden.length <= spec.min) return options;
  const hidden = on ? l.hidden.filter((h) => h !== item) : l.order.filter((h) => h === item || l.hidden.includes(h));
  return withList(options, key, { order: l.order, hidden });
}

/** Whether `item` may be switched off (it is not one of the last `min` on). */
export function canHide<P extends PanelId>(id: P, options: PanelOptions<P>, key: ListId<P>, item: string) {
  const spec = (DEFS[id].lists as Record<string, ListSpec>)[key];
  const l = (options.lists as Record<string, ListState>)[key];
  if (!spec || !l || l.hidden.includes(item)) return false;
  return l.order.length - l.hidden.length > spec.min;
}

/** Puts `item` where `target` is (a drop on it): before it when it came from below, else after it. */
export function moveItem<P extends PanelId>(id: P, options: PanelOptions<P>, key: ListId<P>, item: string, target: string): PanelOptions<P> {
  const spec = (DEFS[id].lists as Record<string, ListSpec>)[key];
  const l = (options.lists as Record<string, ListState>)[key];
  if (!spec?.reorder || !l || item === target) return options;
  const from = l.order.indexOf(item);
  const to = l.order.indexOf(target);
  if (from < 0 || to < 0) return options;
  const order = [...l.order];
  order.splice(from, 1);
  order.splice(to, 0, item);
  return withList(options, key, { order, hidden: order.filter((h) => l.hidden.includes(h)) });
}

/**
 * Moves `item` `by` places (-1 up, 1 down) among `among` (the items the page lists, e.g. the drives
 * present); at an end it stays.
 */
export function moveItemBy<P extends PanelId>(id: P, options: PanelOptions<P>, key: ListId<P>, item: string, by: number, among?: readonly string[]): PanelOptions<P> {
  const l = (options.lists as Record<string, ListState>)[key];
  if (!l) return options;
  const shown = among ? l.order.filter((i) => among.includes(i)) : l.order;
  const at = shown.indexOf(item);
  const target = shown[at + by];
  if (at < 0 || target === undefined) return options;
  return moveItem(id, options, key, item, target);
}

/** Sets value `key` (made valid; values tied to it follow). */
export function setValue<P extends PanelId>(id: P, options: PanelOptions<P>, key: ValueKey<P>, value: unknown): PanelOptions<P> {
  const spec = (DEFS[id].values as Record<string, ValueSpec>)[key];
  if (!spec) return options;
  const values = { ...(options.values as Record<string, unknown>), [key]: normalizeValue(spec, value) };
  settle(id, values, key);
  if (same(values, options.values)) return options;
  return { ...options, values: values as PanelValues<P> };
}

/** Sets look value `key` (made valid). */
export function setLook(look: LookValues, key: LookKey, value: unknown): LookValues {
  const spec = (LOOK as Record<string, ValueSpec>)[key];
  if (!spec) return look;
  const next = normalizeValue(spec, value);
  if (same(next, look[key])) return look;
  return { ...look, [key]: next } as LookValues;
}

/** What the panels show now where a choice brings a value of its own: their corners' radius, their surface's opacity in %. */
export interface ShownLook {
  radius: number;
  opacity: number;
}

/**
 * Sets look value `key` as setLook does; a choice that brings a value of its own (own corners, an
 * own opacity) starts from what shows now, `shown`, so the panels do not change.
 */
export function chooseLook(look: LookValues, key: LookKey, value: unknown, shown: ShownLook): LookValues {
  const next = setLook(look, key, value);
  if (next === look) return look;
  if (key === "corners" && next.corners === "custom") return setLook(next, "radius", shown.radius);
  if (key === "transparency" && next.transparency === "custom") return setLook(next, "opacity", shown.opacity);
  return next;
}

// ---------- the look, resolved ----------

export type Density = LookValues["density"];
const DENSITY: Record<Density, number> = { compact: 0.75, normal: 1, spacious: 1.25 };
const WIDTHS = { compact: 0.88, normal: 1, wide: 1.18 } as const;

/** The look as every surface the bar opens draws with it. */
export interface SurfaceLook {
  density: Density;
  /** A gap, padding or row height (`px` at normal density) at this density. */
  space(px: number): number;
  /** The surface's corner radius, logical px. */
  radius: number;
  /** A text size (`size` at 100%) at this text scale. */
  text(size: number): number;
  /** Windows' plain flyout colour instead of the bar's material. */
  solid: boolean;
  /** The surface's own opacity (0.3-1), whatever its material; null: as the bar shows it (menu/popup.ts). */
  opacity: number | null;
  /** The accent colour, "#rrggbb"; null: Windows'. */
  accent: string | null;
  /** How it moves ("bar" resolved to the bar's own motion). */
  motion: "smooth" | "elastic" | "none";
  /** How far its springs overshoot (motion.ts bounce). */
  bounce: number;
  /** Durations are divided by it (1: as the bar). */
  speed: number;
  /** How it opens out of the bar: sliding and fading, or as a drop of it (menu/drop.tsx). */
  opening: "rise" | "drop";
  /** How far the drop's body lifts past its place as its neck stretches, 1 as designed (0: barely). */
  dropAmount: number;
  /** The drop's durations are divided by it too (1: as designed). */
  dropSpeed: number;
}

/** A panel's look: the surfaces' and its own size and opening. */
export interface PanelLook extends SurfaceLook {
  /** The surface's width, logical px. */
  width: number;
  /** It also opens while the pointer rests on its tile. */
  hover: boolean;
  /** Its tallest, logical px; null: as tall as the screen leaves. */
  maxHeight: number | null;
}

/** What "as the bar" takes from the bar: how it moves, how far its springs overshoot, its corner radius. */
export interface BarLook {
  motion: "smooth" | "elastic";
  bounce: number;
  radius: number;
}

/** The full bar has no corners: what opens from it keeps the popups' own. */
const FULL_BAR_RADIUS = 14;

/** The bar's appearance as the look takes it; read in a view, the view follows it. Its elasticity is kept also while it moves smoothly: an own "elastic" springs at it. */
export const barLook = (): BarLook => ({
  motion: config.motion === "elastic" ? "elastic" : "smooth",
  bounce: bounce(),
  radius: config.mode === "full" ? FULL_BAR_RADIUS : ui.dock.radius,
});

/** `look` resolved for a panel `base` px wide by default, on the bar `bar`. */
export function resolveLook(look: LookValues, base: number, bar: BarLook): PanelLook {
  const factor = look.width === "custom" ? look.widthScale / 100 : WIDTHS[look.width];
  const space = DENSITY[look.density];
  const scale = look.textScale / 100;
  return {
    width: Math.round((base * factor) / 4) * 4,
    density: look.density,
    space: (px) => (space === 1 ? px : Math.round(px * space)),
    radius: look.corners === "bar" ? bar.radius : look.radius,
    text: (size) => (scale === 1 ? size : Math.round(size * scale * 2) / 2),
    solid: look.material === "solid",
    opacity: look.transparency === "custom" ? look.opacity / 100 : null,
    accent: look.accent === "custom" ? look.accentColor : null,
    motion: look.animation === "bar" ? bar.motion : look.animation,
    bounce: bar.bounce,
    speed: look.speed / 100,
    opening: look.opening,
    dropAmount: look.dropAmount / 100,
    dropSpeed: look.dropSpeed / 100,
    hover: look.openOn === "hover",
    maxHeight: look.maxHeight || null,
  };
}

/** A transition of `ms` easing out, or a spring of `springMs` with `share` of the look's bounce, at the look's speed; none: at once. */
export function lookMove(look: SurfaceLook, ms: number, springMs: number, share = 1): MotionTransition {
  if (look.motion === "none") return { duration: 0 };
  if (look.motion === "smooth") return { duration: Math.round(ms / look.speed), easing: "easeOut" };
  const duration = Math.round(springMs / look.speed);
  return { duration, easing: { type: "spring", duration, bounce: look.bounce * share } };
}

// ---------- through the config store ----------

const cache = new WeakMap<object, AnyOptions>();
const defaults = new Map<PanelId, AnyOptions>();

/** What config.panels holds for `id` (raw), if anything. */
function storedOf(id: PanelId): unknown {
  const all = config.panels as unknown;
  if (!isObject(all)) return undefined;
  return all[id];
}

/** A panel's options, whole and valid; read in a view, the view follows them. */
export function panelOptions<P extends PanelId>(id: P): PanelOptions<P> {
  const stored = storedOf(id);
  if (!isObject(stored)) {
    let base = defaults.get(id);
    if (!base) defaults.set(id, (base = defaultOptions(id)));
    return base as unknown as PanelOptions<P>;
  }
  const raw = toRaw(stored);
  let options = cache.get(raw);
  if (!options) cache.set(raw, (options = normalizePanel(id, raw)));
  return options as unknown as PanelOptions<P>;
}

/** The items of list `key` the panel shows, in the user's order. */
export function visibleIds<P extends PanelId, L extends ListId<P>>(id: P, key: L): ItemId<P, L>[] {
  const l = (panelOptions(id).lists as Record<string, ListState>)[key]!;
  return l.order.filter((item) => !l.hidden.includes(item)) as ItemId<P, L>[];
}

/** Whether the panel shows item `item` of list `key`. */
export const isShown = <P extends PanelId, L extends ListId<P>>(id: P, key: L, item: ItemId<P, L>) => visibleIds(id, key).includes(item);

/**
 * Holds `holds[item]` (what a poller's acquire returns) while item `item` of list `key` is shown,
 * taking and letting go of each as the user's changes are saved; returns the release of them all.
 */
export function holdShown<P extends PanelId, L extends ListId<P>>(id: P, key: L, holds: Partial<Record<ItemId<P, L>, () => () => void>>): () => void {
  const held = new Map<string, () => void>();
  const sync = () => {
    const shown: readonly string[] = visibleIds(id, key);
    for (const [item, acquire] of Object.entries(holds) as [string, () => () => void][]) {
      const release = held.get(item);
      if (shown.includes(item) && !release) held.set(item, acquire());
      else if (!shown.includes(item) && release) {
        held.delete(item);
        release();
      }
    }
  };
  sync();
  const off = onConfigSaved(sync);
  return () => {
    off();
    for (const release of held.values()) release();
    held.clear();
  };
}

/** A panel's own values. */
export const panelValues = <P extends PanelId>(id: P): PanelValues<P> => panelOptions(id).values;

const looks = new WeakMap<object, LookValues>();
let baseLook: LookValues | undefined;

/**
 * The panels' look, whole and valid; read in a view, the view follows it. Without one of its own
 * stored, the look an earlier build kept in each panel (legacyLook), until the next write replaces it.
 */
export function sharedLook(): LookValues {
  const all = config.panels as unknown;
  if (!isObject(all)) return (baseLook ??= defaultLook());
  const own = all[LOOK_KEY];
  // Writes replace config.panels whole: its object stands for what it holds.
  const key = toRaw(isObject(own) ? own : all);
  let look = looks.get(key);
  if (!look) looks.set(key, (look = normalizeLook(isObject(own) ? key : own !== undefined ? own : legacyLook(key as Record<string, unknown>))));
  return look;
}

let resolved: { look: LookValues; bar: string; byId: Partial<Record<PanelId, PanelLook>>; surface?: SurfaceLook } | null = null;
/** The look resolved on the bar as it is now; a new one only once what it follows changes. */
function resolvedNow() {
  const look = sharedLook();
  const bar = barLook();
  const key = `${bar.motion}|${bar.bounce}|${bar.radius}`;
  if (resolved?.look !== look || resolved.bar !== key) resolved = { look, bar: key, byId: {} };
  return { cache: resolved, look, bar };
}

/** A panel's look, resolved (width in px, density, text scale, corners, fill, accent, motion, height); the same object while nothing it follows changes. */
export function panelLook(id: PanelId): PanelLook {
  const { cache, look, bar } = resolvedNow();
  return (cache.byId[id] ??= resolveLook(look, DEFS[id].width, bar));
}

/** The look every surface the bar opens draws with, resolved; read in a view, the view follows it. */
export function surfaceLook(): SurfaceLook {
  const { cache, look, bar } = resolvedNow();
  return (cache.surface ??= resolveLook(look, 0, bar));
}

export const isPanelId = (id: string): id is PanelId => (PANEL_IDS as readonly string[]).includes(id);

/** The look of the panel with `id` (one of no PanelId, a harness's: the shared look at `width`). */
export function panelLookOf(id: string, width: number): PanelLook {
  if (isPanelId(id)) return panelLook(id);
  return { ...resolveLook(sharedLook(), width, barLook()), width };
}

/**
 * Writes the look and every panel's options (`options` for `id`), only what differs from the
 * defaults: what config.panels held besides, an earlier build's look in each panel too, goes. Saves.
 */
function writeAll(look: LookValues, id?: PanelId, options?: AnyOptions) {
  const next: StoredPanels = {};
  const stored = lookStoredForm(look);
  if (stored) next[LOOK_KEY] = stored;
  for (const p of PANEL_IDS) {
    const form = storedForm(p, p === id && options ? options : panelOptions(p));
    if (form) next[p] = form;
  }
  config.panels = next;
  saveConfig();
}

/** Writes `options` for `id` (only what differs from the defaults) and saves. */
export function writePanel<P extends PanelId>(id: P, options: PanelOptions<P>) {
  writeAll(sharedLook(), id, options as unknown as AnyOptions);
}

/** Changes a panel's options: `change` gets them and returns the new ones (the same: nothing is written). */
export function updatePanel<P extends PanelId>(id: P, change: (options: PanelOptions<P>) => PanelOptions<P>) {
  const now = panelOptions(id);
  const next = change(now);
  if (next !== now) writePanel(id, next);
}

/** Puts one panel's content back as it is by default; the others and the look keep theirs. */
export function resetPanel(id: PanelId) {
  writePanel(id, defaultOptions(id));
}

/** Whether a panel's content differs from its defaults. */
export const isCustomised = (id: PanelId) => storedForm(id, panelOptions(id)) !== undefined;

/** Writes the look (only what differs from the defaults) and saves. */
export const writeLook = (look: LookValues) => writeAll(look);

/** Changes the look: `change` gets it and returns the new one (the same: nothing is written). */
export function updateLook(change: (look: LookValues) => LookValues) {
  const now = sharedLook();
  const next = change(now);
  if (next !== now) writeLook(next);
}

/** The look's values the settings' Effects page sets, not the Panels page: the drop. Its resets and the panels' leave each other's alone. */
export const DROP_KEYS = ["opening", "dropAmount", "dropSpeed"] as const satisfies readonly LookKey[];

/** `look` with the drop's values of `from`. */
const withDrop = (look: LookValues, from: LookValues): LookValues => ({ ...look, opening: from.opening, dropAmount: from.dropAmount, dropSpeed: from.dropSpeed });

/** Puts the look back as it is by default (as the bar); the panels keep their content, the drop its values. */
export const resetLook = () => writeLook(withDrop(defaultLook(), sharedLook()));

/** Whether the look, the drop aside, differs from its defaults. */
export const isLookCustomised = () => lookStoredForm(withDrop(sharedLook(), defaultLook())) !== undefined;

/** Puts every panel's content and the look back as they are by default; the drop keeps its values. */
export function resetPanels() {
  const kept = lookStoredForm(withDrop(defaultLook(), sharedLook()));
  config.panels = kept ? { [LOOK_KEY]: kept } : {};
  saveConfig();
}

/** Puts the drop's values back as they are by default, the rest as it is; saves. */
export const resetDrop = () => writeLook(withDrop(sharedLook(), defaultLook()));

/** Whether the drop's values differ from their defaults. */
export const isDropCustomised = () => DROP_KEYS.some((key) => sharedLook()[key] !== LOOK[key].default);

// ---------- opening the settings ----------

let opener: (id: PanelId) => void = () => {};

/** The settings window hands over how it opens its Panels page at a panel. */
export function setPanelSettingsOpener(open: (id: PanelId) => void) {
  opener = open;
}

/** Opens the settings window's Panels page at panel `id` (the panels' Customise button). */
export function openPanelSettings(id: PanelId) {
  opener(id);
}

/** The panel a widget opens, by widget type; undefined when it opens none. */
export function panelOfWidget(type: string): PanelId | undefined {
  if (type === "system" || type === "hardware-top-cpu" || type === "hardware-top-ram") return "processor";
  if (type === "hardware-storage") return "disks";
  if (type === "tray-status" || type === "hardware-network" || type === "actions-audio-output" || type.startsWith("hardware-battery")) return "quick";
  if (type === "clock-weather" || type === "tray-clock" || type === "actions-notifications" || type.startsWith("clocks-")) return "home";
  return undefined;
}
