import { appConfigDirectory, store, toRaw } from "@tarve/core";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { protect, unprotect } from "./native/dpapi";
import { writeFileAtomic } from "./runtime/atomic-file";
import { mainBar } from "./runtime/bar";
import { onMainMessage, tellMain } from "./runtime/bar-channel";
import { onExit } from "./services/exit";
import type { StoredPanels } from "./panels/options";
// registry.ts imports only types: no cycle with the widget definitions, which import this module and register later.
import { getWidget } from "./widgets/registry";

export interface WidgetInstance {
  /** Unique per placed widget; several clocks can live on the dock at once. */
  id: string;
  type: string;
  config: Record<string, unknown>;
}

export type HoverEffect = "zoom" | "macos" | "wave" | "lift" | "glow" | "highlight" | "none";

/**
 * What the bar is made of: "default" is the plain bar (or its acrylic), the others are cut glass
 * (src/glass); "light" is a near-black one lit in the colours of what is on it (widgets/lights.tsx),
 * "pearl" and "pearlDark" mother-of-pearl (glass/pearl.tsx).
 */
export type BarMaterial = "default" | "crystal" | "ice" | "smoke" | "light" | "pearl" | "pearlDark";

export type ColorMode = "system" | "light" | "dark";

type GlassOptions = Pick<DockConfig, "glassRefraction" | "glassDispersion" | "glassLight" | "glassFrost">;

/** The options each glass starts from. */
export const glassPresets: Record<Exclude<BarMaterial, "default" | "pearl" | "pearlDark">, GlassOptions> = {
  crystal: { glassRefraction: 20, glassDispersion: 60, glassLight: 100, glassFrost: 100 },
  ice: { glassRefraction: 12, glassDispersion: 35, glassLight: 105, glassFrost: 100 },
  light: { glassRefraction: 10, glassDispersion: 0, glassLight: 60, glassFrost: 100 },
  smoke: { glassRefraction: 15, glassDispersion: 45, glassLight: 85, glassFrost: 100 },
};

export type GlowColor = "accent" | "white" | "blue" | "purple" | "green" | "orange";

/** What a widget, a tray icon or a media button wears under the pointer. */
export type BlockHover = "soft" | "plate" | "outline" | "glow" | "none";

export type DockMode = "floating" | "full";

export type DockAlign = "system" | "center" | "left";

/** The bar's inner edge: a straight line, or one the pointer raises a liquid crest on (dock/wave-window.tsx). */
export type BarEdge = "straight" | "wave";

export type WaveLevel = "low" | "medium" | "high";

/** How the crest rises and sinks: as the bar moves (config.motion), or its own way. */
export type WaveMotion = "bar" | "smooth" | "elastic";

export type AutoHideAnimation = "slide" | "spring" | "fade" | "none";

export type AttentionStyle = "windows" | "orange" | "custom";

export type AttentionBorder = "none" | "thin" | "thick";

/** The custom attention plate: always pulsing, a few pulses then lit, lit without pulsing, or no plate (the pill alone). */
export type AttentionEffect = "pulse" | "pulseThenLit" | "steady" | "none";

export type AttentionMotion = "none" | "bounce" | "shake";

type AttentionCustom = Pick<
  DockConfig,
  | "attentionColor"
  | "attentionPlateIntensity"
  | "attentionBorder"
  | "attentionEffect"
  | "attentionSpeed"
  | "attentionPillLength"
  | "attentionMotion"
>;

/**
 * The custom options closest to each preset, where "Personalizado" starts from. One colour cannot
 * hold every shade of a preset: the Windows plate (#7f434a) becomes its pink at the opacity that
 * gives about that shade on the dock's background, and orange's glyph takes the orange of its pill.
 */
export const attentionPresets: Record<Exclude<AttentionStyle, "custom">, AttentionCustom> = {
  windows: {
    attentionColor: "#ff99a4",
    attentionPlateIntensity: 40,
    attentionBorder: "none",
    attentionEffect: "pulse",
    attentionSpeed: 840,
    attentionPillLength: "long",
    attentionMotion: "none",
  },
  orange: {
    attentionColor: "#f7630c",
    attentionPlateIntensity: 32,
    attentionBorder: "thin",
    attentionEffect: "pulseThenLit",
    attentionSpeed: 600,
    attentionPillLength: "standard",
    attentionMotion: "none",
  },
};

export type MultiMonitor = "primary" | "system" | "all";

export interface DockConfig {
  version: 3;
  /** The main bar's, in order. */
  widgets: WidgetInstance[];
  /** Those of the bars on the other displays, the same on each of them; null: never opened yet (runtime/bar.ts). */
  secondaryWidgets: WidgetInstance[] | null;
  /** The displays with a bar: the primary one, those Windows shows its taskbar on, or all. */
  multiMonitor: MultiMonitor;
  /** Exclude WS_EX_TOOLWINDOW windows from the bar even when WS_EX_APPWINDOW is also set. */
  hideToolWindows: boolean;
  /** Reserve a strip at the bottom of the screen so maximized windows stop above the dock. */
  reserveSpace: boolean;
  /** Floating dock with reserved space: paint the strip in the colour of the app in front. */
  stripFollowsApp: boolean;
  /** Full bar with reserved space: its background takes the colour of the app in front. */
  fullFollowsApp: boolean;
  /** Hide the Windows taskbar while the dock runs (restored on exit). */
  hideNativeTaskbar: boolean;
  /** "floating": a centred pill above the screen edge. "full": a bar across the whole screen, like the Windows taskbar. */
  mode: DockMode;
  /** How app icons react to the pointer. */
  hoverEffect: HoverEffect;
  /** Strength of the hover effect, in % of the default (25–200). */
  hoverIntensity: number;
  /** Duration of the hover animation, in ms. */
  hoverSpeed: number;
  /** Colour of the glow effect: Windows' accent colour or a fixed one. */
  glowColor: GlowColor;
  /** How the widgets and the tray icons answer the pointer. */
  blockHover: BlockHover;
  /** Its colour; "auto" is lighter than what is under it. */
  blockHoverColor: GlowColor | "auto";
  /** Its strength, in % of the default (25–200). */
  blockHoverIntensity: number;
  /** Duration of its fade, in ms. */
  blockHoverSpeed: number;
  /** Menus, flyouts and previews fade in as they come out of the bar (off: they appear at once). */
  fadePopups: boolean;
  /** "elastic": icons, the plate of the app in front, menus and previews move on springs. */
  motion: "smooth" | "elastic";
  /** How springy that is, in % (0–100). */
  elasticity: number;
  /** Icons sink a little while pressed. */
  pressEffect: boolean;
  /** App, Start and tray icon size in % of the size that fits the bar height (70–130). */
  iconScale: number;
  /** Height of the bar in logical px (40–80), or 0 for the Windows taskbar's height: tiles and icons scale with it. */
  barHeight: number;
  /** Opacity of the bar's background, 0–1; icons and widgets stay opaque. */
  opacity: number;
  /** The bar blurs what is behind it (acrylic, like the taskbar) while Windows' transparency effects are on. */
  acrylic: boolean;
  material: BarMaterial;
  /** Light or dark: "system" follows Windows' mode (SystemUsesLightTheme), as its taskbar does. Smoke and black pearl stay dark, pearl white. */
  colorMode: ColorMode;
  /** The "light" bar: the app in front lights its plate and the bar's top edge in its icon's colour. */
  appLight: boolean;
  /** The music lights the bar in its cover's colour. */
  songLight: boolean;
  /** The bar's top edge shines where the pointer is. */
  pointerLight: boolean;
  /** Strength of those lights, in % (0–200). */
  lightStrength: number;
  /** The glass bends the wallpaper behind the bar (where the bar reserves its strip); off, it only shines over the bar's background. */
  glassWallpaper: boolean;
  /** How far the glass bends what is behind it, in logical px (0–40). */
  glassRefraction: number;
  /** How far apart its edge splits the colours, in % (0–300). */
  glassDispersion: number;
  /** Strength of its reflections, in % (0–200). */
  glassLight: number;
  /** How frosted it is, in % (0–100). */
  glassFrost: number;
  /** Pearl: how much of what is behind it shows through, in % (0–100). */
  pearlClear: number;
  /** Pearl: strength of its colours, in % (0–100). */
  pearlColour: number;
  /** The bar's inner edge (the top of a bottom bar). */
  barEdge: BarEdge;
  /** How high the pointer's crest rises over that edge, in logical px: one of WAVE_HEIGHTS. */
  waveHeight: number;
  /** Its width, in % of the icons' wave (75–200). */
  waveWidth: number;
  /** How fast it rises and sinks, in % of the bar's own pace (25–300). */
  waveSpeed: number;
  /** How it moves: "bar" as the bar's own motion, "smooth", or "elastic" whatever the bar's (read through waveMotion()). */
  waveMotion: WaveMotion;
  /** The dock slides away when the pointer leaves and comes back at the screen edge; no space is reserved. */
  autoHide: boolean;
  /** How long the pointer stays at the screen edge before the hidden dock comes back, in ms. */
  autoHideShowDelay: number;
  /** How long the pointer stays off the dock before it hides, in ms. */
  autoHideHideDelay: number;
  /** How the dock leaves and comes back. */
  autoHideAnimation: AutoHideAnimation;
  /** Duration of that animation, in ms. */
  autoHideDuration: number;
  /** Live window previews when the pointer rests on an app icon. */
  hoverPreview: boolean;
  /** Narrow desktop toggle at the right edge of the dock. */
  showDesktop: boolean;
  /** Gap between the dock and the bottom of the screen, in logical px. */
  bottomMargin: number;
  /** Where Start and the apps sit: following Windows' own taskbar alignment, or fixed. */
  align: DockAlign;
  /** Corner radius of the floating dock, in logical px. */
  cornerRadius: number;
  /** Space between widgets, in logical px. */
  widgetGap: number;
  /** Widgets side by side form one continuous card, with thin dividers (off: separate cards, widgetGap apart). */
  joinWidgets: boolean;
  /** The strip's colour changes with the top-down gradient (off: at once). */
  colorTransition: boolean;
  /** The small pill under the icon of a running app. */
  runningIndicator: boolean;
  /** How an app asking for attention (FlashWindowEx) is marked: the Windows 11 taskbar's pink, orange, or the attention* options below. */
  attentionStyle: AttentionStyle;
  /** Custom attention: its colour, "#rrggbb" or "accent" (Windows' accent colour), for the plate, border, pill and overflow glyph. */
  attentionColor: string;
  /** Custom attention: opacity of the plate's colour, 0–100 %. */
  attentionPlateIntensity: number;
  /** Custom attention: the plate's border, in its colour. */
  attentionBorder: AttentionBorder;
  attentionEffect: AttentionEffect;
  /** Custom attention: one pulse of the plate, in ms. */
  attentionSpeed: number;
  /** Custom attention: the pill as long as the app in front's ("standard") or as the Windows taskbar's attention one ("long"). */
  attentionPillLength: "standard" | "long";
  /** Custom attention: the icon moves while its app asks. */
  attentionMotion: AttentionMotion;
  /** A faded copy behind the icon of an app with several windows. */
  stackedIcons: boolean;
  /** A click on an app with several windows: its window list, or straight to the last one used. */
  multiWindowClick: "list" | "recent";
  /** How long the pointer rests on an icon before its preview opens, in ms. */
  previewDelay: number;
  /** Start with Windows (HKCU Run key); mirrored from the registry at startup. */
  autostart: boolean;
  /** Download new versions on their own; they install when the user restarts the app. */
  autoUpdate: boolean;
  /** UI language; "system" follows the Windows display language. Applies on the next start. */
  language: "pt-BR" | "en-US" | "ja-JP" | "zh-CN" | "system";
  /** The panels' options, only what differs from their defaults; read through src/panels/options.ts, which validates it. */
  panels: StoredPanels;
}

export const configDir = appConfigDirectory("windows-bar");
const configPath = join(configDir, "config.json");

export const defaultConfig = (): DockConfig => ({
  version: 3,
  multiMonitor: "primary",
  secondaryWidgets: null,
  reserveSpace: true,
  hideNativeTaskbar: false,
  stripFollowsApp: true,
  fullFollowsApp: false,
  mode: "floating",
  hoverPreview: true,
  showDesktop: true,
  opacity: 1,
  acrylic: true,
  material: "default",
  colorMode: "system",
  appLight: true,
  songLight: true,
  pointerLight: true,
  lightStrength: 100,
  glassWallpaper: true,
  ...glassPresets.crystal,
  pearlClear: 55,
  pearlColour: 60,
  barEdge: "straight",
  waveHeight: 12,
  waveWidth: 100,
  waveSpeed: 100,
  waveMotion: "bar",
  autoHide: false,
  autoHideShowDelay: 0,
  autoHideHideDelay: 400,
  autoHideAnimation: "slide",
  autoHideDuration: 180,
  barHeight: 0,
  iconScale: 100,
  hoverEffect: "zoom",
  hoverIntensity: 100,
  hoverSpeed: 170,
  glowColor: "accent",
  blockHover: "soft",
  blockHoverColor: "auto",
  blockHoverIntensity: 100,
  blockHoverSpeed: 140,
  motion: "smooth",
  elasticity: 60,
  pressEffect: true,
  fadePopups: false,
  bottomMargin: 8,
  align: "system",
  cornerRadius: 18,
  widgetGap: 6,
  joinWidgets: false,
  colorTransition: true,
  runningIndicator: true,
  attentionStyle: "windows",
  ...attentionPresets.windows,
  stackedIcons: true,
  hideToolWindows: false,
  multiWindowClick: "list",
  previewDelay: 400,
  autostart: false,
  autoUpdate: true,
  language: "system",
  panels: {},
  widgets: [
    { id: "clock-1", type: "clock-weather", config: {} },
    { id: "revenue-1", type: "revenue", config: {} },
    { id: "start-1", type: "start", config: {} },
    { id: "apps-1", type: "apps", config: {} },
    { id: "system-1", type: "system", config: {} },
    { id: "media-1", type: "now-playing", config: {} },
  ],
});

/** False when config.json holds settings this session could not load nor keep aside: it is never written over then. */
let writable = true;

/** A widget's secret on disk: its DPAPI ciphertext (native/dpapi.ts). */
type Sealed = { dpapi: string };
const isSealed = (value: unknown): value is Sealed => typeof value === "object" && value !== null && typeof (value as Partial<Sealed>).dpapi === "string";

/** The lists of placed widgets, each widget's secrets encrypted on disk. */
const WIDGET_LISTS = ["widgets", "secondaryWidgets"] as const;
type WidgetList = (typeof WIDGET_LISTS)[number];
type Stored = Partial<Record<WidgetList, unknown>>;

/**
 * The ciphertext on disk of each widget secret, by "list\0instance id\0key", with the value it holds
 * ("" when it could not be decrypted, e.g. a config copied from another PC: it is written back as it was).
 */
let sealedSecrets = new Map<string, { plain: string; cipher: string }>();

/** Each placed widget's settings as config.json holds them, by "list\0instance id". */
let onDisk = new Map<string, { type: string; config: Record<string, unknown> }>();

/** The widgets a list of the config holds, as far as they are objects. */
function listed(stored: Stored, list: WidgetList): Partial<WidgetInstance>[] {
  const widgets = stored[list];
  return Array.isArray(widgets) ? widgets.filter((w): w is Partial<WidgetInstance> => typeof w === "object" && w !== null) : [];
}

function noteOnDisk(stored: Stored) {
  onDisk = new Map();
  for (const list of WIDGET_LISTS) {
    for (const widget of listed(stored, list)) {
      if (typeof widget.config === "object" && widget.config !== null) onDisk.set(`${list}\0${widget.id}`, { type: String(widget.type), config: { ...widget.config } });
    }
  }
}

/** The `secret` text settings of a widget type; none while its definition is not registered. */
function secretKeys(type: string): string[] {
  return (getWidget(type)?.settings ?? []).filter((s) => s.kind === "text" && s.secret).map((s) => s.key);
}

/** Decrypts the widgets' secrets in place; one that cannot be decrypted reads as empty. */
function unseal(stored: Stored) {
  noteOnDisk(stored);
  for (const list of WIDGET_LISTS) {
    for (const widget of listed(stored, list)) {
      const values = widget.config;
      if (typeof values !== "object" || values === null) continue;
      for (const [key, value] of Object.entries(values)) {
        if (!isSealed(value)) continue;
        let plain = "";
        try {
          plain = unprotect(value.dpapi);
        } catch (error) {
          console.error("[config] could not decrypt", widget.type, key, error);
        }
        values[key] = plain;
        sealedSecrets.set(`${list}\0${widget.id}\0${key}`, { plain, cipher: value.dpapi });
      }
    }
  }
}

/** The config as written to disk, each widget secret encrypted, with the ciphertexts it holds; the live one untouched. */
function sealed(raw: DockConfig): { raw: DockConfig; secrets: typeof sealedSecrets } {
  const next = new Map<string, { plain: string; cipher: string }>();
  const seal = (list: WidgetList, widgets: WidgetInstance[]) => widgets.map((widget) => sealWidget(list, widget, next));
  return { raw: { ...raw, widgets: seal("widgets", raw.widgets), secondaryWidgets: raw.secondaryWidgets && seal("secondaryWidgets", raw.secondaryWidgets) }, secrets: next };
}

/** One widget as written to disk, its secrets encrypted, noting their ciphertexts in `next`. */
function sealWidget(list: WidgetList, widget: WidgetInstance, next: typeof sealedSecrets): WidgetInstance {
  const keys = new Set(secretKeys(widget.type));
  for (const key of Object.keys(widget.config)) if (sealedSecrets.has(`${list}\0${widget.id}\0${key}`)) keys.add(key);
  if (!keys.size) return widget;
  const values = { ...widget.config };
  for (const key of keys) {
    const id = `${list}\0${widget.id}\0${key}`;
    const value = values[key];
    const known = sealedSecrets.get(id);
    if (known && known.plain === value) {
      next.set(id, known);
      values[key] = { dpapi: known.cipher };
      continue;
    }
    if (typeof value !== "string" || !value) continue;
    try {
      const cipher = protect(value);
      next.set(id, { plain: value, cipher });
      values[key] = { dpapi: cipher };
    } catch (error) {
      console.error("[config] could not encrypt", widget.type, key, error);
      // Not in plain text unless it already was: the file keeps what it held for the key, or nothing.
      const before = onDisk.get(`${list}\0${widget.id}`)?.config[key];
      if (before === undefined) delete values[key];
      else values[key] = before;
      if (known) next.set(id, known);
    }
  }
  return { ...widget, config: values };
}

/**
 * Copies a config.json that could not be understood beside it, under a name no other copy has;
 * once: a copy holding the same bytes is enough.
 */
function keepAside(bytes: Buffer): boolean {
  const same = (name: string) => {
    try {
      return readFileSync(join(configDir, name)).equals(bytes);
    } catch {
      return false;
    }
  };
  try {
    if (readdirSync(configDir).some((name) => name.startsWith("config.damaged-") && same(name))) return true;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (let n = 0; ; n++) {
      const copy = join(configDir, `config.damaged-${stamp}${n ? `-${n}` : ""}.json`);
      try {
        writeFileSync(copy, bytes, { flag: "wx" });
        console.error("[config] could not understand", configPath, "- kept as", copy);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  } catch (error) {
    console.error("[config] could not keep aside", configPath, error);
    return false;
  }
}

/** The config read was written by a version before 3 (or says none): its bar's opacity is kept as it drew it (keepDrawnOpacity). */
let earlier = false;

function load(): DockConfig {
  let bytes: Buffer;
  try {
    bytes = readFileSync(configPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultConfig();
    // Locked or access denied: the settings are still in it.
    console.error("[config] could not read", configPath, error);
    writable = false;
    return defaultConfig();
  }
  let parsed: (Partial<Omit<DockConfig, "version">> & { version?: number }) | undefined;
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) parsed = value;
  } catch {}
  if (!parsed) {
    // Kept aside by the main bar alone: another one only reads the file.
    writable = mainBar && keepAside(bytes);
    return defaultConfig();
  }
  unseal(parsed);
  const loaded: DockConfig = { ...defaultConfig(), ...parsed, version: 3 };
  loaded.hideToolWindows = typeof parsed.hideToolWindows === "boolean" ? parsed.hideToolWindows : false;
  // A hand-edited version that is no number counts as an earlier one.
  earlier = !(Number(parsed.version) >= 3);
  // Before version 2 the height of a floating dock held its margins: the dock keeps its size.
  // It was never under 32 px: less would turn into 0, the taskbar's height.
  if ((parsed.version ?? 1) < 2 && loaded.barHeight && loaded.mode === "floating" && loaded.reserveSpace && !loaded.autoHide) loaded.barHeight = Math.max(32, loaded.barHeight - 2 * loaded.bottomMargin);
  return loaded;
}

/** Live configuration: changing it re-renders the dock; call saveConfig() to persist. */
export const config = store(load());

/**
 * The widgets of this process's bar, live: what the bar draws, moves and removes. The other displays'
 * list is filled by the main bar before the first of their bars starts (bar-processes.ts).
 */
export function barWidgets(): WidgetInstance[] {
  return mainBar ? config.widgets : (config.secondaryWidgets ?? []);
}

/** What the other displays' bars start with, as Windows' own there: Start, the apps and the clock, each set up as the main bar's. */
export function secondaryDefaults(): WidgetInstance[] {
  return ["start", "apps", "tray-clock"].map((type) => {
    const own = config.widgets.find((w) => w.type === type);
    return { id: newInstanceId(type), type, config: structuredClone(toRaw(own?.config ?? getWidget(type)?.defaultConfig ?? {})) as Record<string, unknown> };
  });
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

const savedListeners = new Set<() => void>();

/** Runs `fn` each time the configuration is changed and saved, in any bar; returns the unsubscribe function. */
export function onConfigSaved(fn: () => void): () => void {
  savedListeners.add(fn);
  return () => savedListeners.delete(fn);
}

function notifySaved() {
  for (const fn of savedListeners) {
    try {
      fn();
    } catch (error) {
      console.error("[config]", error);
    }
  }
}

/**
 * Saves the configuration. Only the main bar writes config.json; another one sends the main one the
 * top-level keys it changed since the last configuration it got (sendChanges), and the main one
 * merges them (mergeBarConfig), saves them and tells every bar.
 */
export function saveConfig() {
  notifySaved();
  if (!mainBar) return sendChanges();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeConfig, 250);
}

const plainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const withId = (value: unknown): value is { id: string } => plainObject(value) && typeof value.id === "string";

/** JSON with each object's keys in order: two values holding the same read the same, whatever order their keys came in. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) => (plainObject(inner) ? Object.fromEntries(Object.keys(inner).sort().map((k) => [k, inner[k]])) : inner));

const keyed = (values: object) => new Map(Object.entries(values).map(([key, value]) => [key, canonical(value)]));

/** In a bar that is not the main one: each top-level key of the last configuration it got, as canonical JSON. */
let given = mainBar ? new Map<string, string>() : keyed(toRaw(config));
/** Keys this bar sent and the main one has not sent back yet: what it sent, and in which message (seq). */
const sent = new Map<string, { json: string; seq: number }>();
let sentSeq = 0;
let sending = false;

/** The keys that differ from what the main one holds or is about to, sent once per turn however many saves it took. */
function sendChanges() {
  if (sending) return;
  sending = true;
  queueMicrotask(() => {
    sending = false;
    const changed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(toRaw(config))) {
      if (canonical(value) !== (sent.get(key)?.json ?? given.get(key))) changed[key] = value;
    }
    const keys = Object.keys(changed);
    if (!keys.length) return;
    sentSeq++;
    for (const key of keys) sent.set(key, { json: canonical(changed[key]), seq: sentSeq });
    tellMain({ type: "config", changed, seq: sentSeq });
  });
}

/**
 * Sets `target[key]` to `next`, changing only what differs and keeping the objects that stay (a placed
 * widget and its settings, matched by id): what holds them, as a mounted widget its ctx.config, still
 * holds the live ones.
 */
function reconcile(target: Record<string | number, unknown>, key: string | number, next: unknown) {
  const current = target[key];
  if (canonical(current) === canonical(next)) return;
  if (plainObject(current) && plainObject(next)) return reconcileObject(current, next);
  if (Array.isArray(current) && Array.isArray(next) && current.every(withId) && next.every(withId)) {
    const kept = new Map(current.map((item) => [item.id, item]));
    const list = next.map((item) => {
      const own = kept.get(item.id);
      if (!own) return item;
      reconcileObject(own, item);
      return toRaw(own);
    });
    if (list.length !== current.length || list.some((item, i) => item !== toRaw(current[i]))) target[key] = list;
    return;
  }
  target[key] = next;
}

function reconcileObject(current: Record<string, unknown>, next: Record<string, unknown>) {
  for (const key of Object.keys(current)) if (!Object.hasOwn(next, key)) delete current[key];
  for (const [key, value] of Object.entries(next)) reconcile(current, key, value);
}

let firstConfig: () => void = () => {};
const gotConfig = mainBar ? Promise.resolve() : new Promise<void>((resolve) => (firstConfig = resolve));

/** Settled once this bar holds the main one's configuration: at once in the main one. */
export function configFromMain(): Promise<void> {
  return gotConfig;
}

/** In a bar that is not the main one: the configuration the main one sent, but the keys this bar changed that it does not hold yet. */
function receiveConfig(incoming: Record<string, unknown>, ack: number) {
  for (const [key, { seq }] of sent) if (seq <= ack) sent.delete(key);
  given = keyed(incoming);
  let changed = false;
  const live = config as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "version" || sent.has(key) || canonical(live[key]) === given.get(key)) continue;
    reconcile(live, key, value);
    changed = true;
  }
  firstConfig();
  if (changed) notifySaved();
}

if (!mainBar) {
  onMainMessage((message) => {
    if (message.type === "config") receiveConfig(message.config, message.ack);
  });
}

/** A placed widget of the other displays' list as the main bar holds it: `rev` is the list's revision it was last saved in. */
type Revised = Record<string, unknown> & { id: string; rev?: unknown };

const REVISIONS_KEPT = 64;
/** In the main bar: the other displays' list as each of its last REVISIONS_KEPT revisions held it, what a bar's change was made on. */
const revisions = new Map<number, Revised[]>();
let revision = 0;
/** The latest revision's list without its stamps, canonical: a save that leaves it as it was is no new one. */
let revised = "";
let listedIds = new Set<string>();
/** Widgets taken off the other displays' list: a bar's change made before does not bring one back. */
const removedIds = new Set<string>();

const unstamped = (list: Revised[]) => canonical(list.map(({ rev: _rev, ...widget }) => widget));

/** Each save that changes the other displays' list makes a new revision of it, stamped on every widget it holds, before the bars are told. */
function stampRevision() {
  const list = config.secondaryWidgets as Revised[] | null;
  if (!list) return;
  const raw = toRaw(list);
  const text = unstamped(raw);
  if (text === revised && raw.every((widget) => widget.rev === revision)) return;
  revised = text;
  revision++;
  for (const widget of list) widget.rev = revision;
  revisions.set(revision, structuredClone(toRaw(list)));
  revisions.delete(revision - REVISIONS_KEPT);
  const ids = new Set(raw.map((widget) => widget.id));
  for (const id of listedIds) if (!ids.has(id)) removedIds.add(id);
  for (const id of ids) removedIds.delete(id);
  listedIds = ids;
}

if (mainBar) {
  // The list config.json holds is the revision every bar starts on when it was saved as one.
  const loaded = (toRaw(config).secondaryWidgets ?? []) as unknown as Revised[];
  revision = Math.max(0, ...loaded.map((widget) => (typeof widget.rev === "number" ? widget.rev : 0)));
  if (loaded.length && loaded.every((widget) => widget.rev === revision)) {
    revisions.set(revision, structuredClone(loaded));
    revised = unstamped(loaded);
  }
  listedIds = new Set(loaded.map((widget) => widget.id));
  onConfigSaved(stampRevision);
}

/** Sets in `target` what `theirs` changed from `was`, key by key, but `skip`: as `join` makes it of what `target` holds, else as it came. */
function takeChanged(target: Record<string, unknown>, was: Record<string, unknown>, theirs: Record<string, unknown>, skip: string[] = [], join?: (key: string, held: unknown) => unknown) {
  for (const key of new Set([...Object.keys(was), ...Object.keys(theirs)])) {
    if (skip.includes(key) || canonical(theirs[key]) === canonical(was[key])) continue;
    if (Object.hasOwn(theirs, key)) target[key] = join ? join(key, target[key]) : theirs[key];
    else delete target[key];
  }
}

/**
 * The other displays' list with what a bar changed in it, `next`, from the revision it changed (its
 * widgets' stamp): each widget's settings one by one over what another bar or the main one changed
 * meanwhile. A widget moved, added or removed in it makes its list of widgets the one kept, but for those
 * removed since; else the list stays as it is. Unknown to the main bar (no stamp, or too old), it is kept as it came.
 */
function mergeSecondary(next: Revised[]): Revised[] {
  const current = (toRaw(config).secondaryWidgets ?? []) as unknown as Revised[];
  const stamps = next.map((widget) => widget.rev).filter((rev): rev is number => typeof rev === "number");
  const base = stamps.length ? revisions.get(Math.max(...stamps)) : undefined;
  const ids = (list: Revised[]) => list.map((widget) => widget.id).join("\n");
  const order = base && ids(next) === ids(base) ? current : next.filter((widget) => !removedIds.has(widget.id));
  const was = new Map(base?.map((widget) => [widget.id, widget]));
  const held = new Map(current.map((widget) => [widget.id, widget]));
  const theirs = new Map(next.map((widget) => [widget.id, widget]));
  return order.map(({ id }) => {
    const own = held.get(id), before = was.get(id), changed = theirs.get(id);
    if (!changed) return own!;
    if (!own || !before) return changed;
    const merged = structuredClone(own);
    takeChanged(merged, before, changed, ["id", "rev", "config"]);
    if (plainObject(merged.config) && plainObject(before.config) && plainObject(changed.config)) {
      const was = before.config, theirs = changed.config;
      const merges = getWidget(String(changed.type))?.merge;
      takeChanged(merged.config, was, theirs, [], (key, held) => merges?.[key]?.(was[key], theirs[key], held) ?? theirs[key]);
    }
    else if (canonical(changed.config) !== canonical(before.config)) merged.config = changed.config;
    return merged;
  });
}

/**
 * In the main bar: settings another bar changed, by top-level key, merged into the live configuration and
 * saved (which tells every bar); the other displays' list widget by widget and setting by setting (mergeSecondary).
 */
export function mergeBarConfig(changed: Record<string, unknown>) {
  const known = defaultConfig();
  const live = config as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(changed)) {
    if (key === "version" || !Object.hasOwn(known, key)) continue;
    reconcile(live, key, key === "secondaryWidgets" && Array.isArray(value) && value.every(withId) ? mergeSecondary(value as Revised[]) : value);
  }
  saveConfig();
}

/** True while a save that failed waits to be tried again. */
let retrying = false;

/** Writes the configuration; false when config.json could not be replaced: the save is then tried again in a moment. */
function writeConfig(): boolean {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!writable) {
    console.error("[config] not saved: the settings in", configPath, "could not be read");
    return true;
  }
  const { raw, secrets } = sealed(toRaw(config));
  try {
    mkdirSync(configDir, { recursive: true });
    writeFileAtomic(configPath, JSON.stringify(raw, null, 2));
  } catch (error) {
    if (!retrying) console.error("[config] could not save, trying again until it can:", error);
    retrying = true;
    // An antivirus or a backup holding the file lets it go without telling.
    saveTimer = setTimeout(writeConfig, 1000);
    return false;
  }
  retrying = false;
  sealedSecrets = secrets;
  noteOnDisk(raw);
  return true;
}

/**
 * Saves at once when config.json still holds a widget secret in plain text, from before secrets
 * were encrypted. Called once the widgets are registered: only they tell which settings are secrets.
 */
export function sealPlainSecrets() {
  if (!mainBar) return;
  for (const { type, config: values } of onDisk.values()) {
    if (secretKeys(type).some((key) => typeof values[key] === "string" && values[key] !== "")) {
      writeConfig();
      return;
    }
  }
}

// A change made just before quitting is still waiting for its timer. A file held by an antivirus
// or a backup is let go within moments: the last save waits for it that long.
onExit(() => {
  if (!saveTimer) return;
  const end = Date.now() + 2000;
  while (!writeConfig()) {
    if (Date.now() >= end) return console.error("[config] the last changes could not be saved to", configPath);
    Bun.sleepSync(50);
  }
});

/** A dock that hides itself reserves nothing: the space would stay empty while it is away. */
export function reservesSpace() {
  return config.reserveSpace && !config.autoHide;
}

/** The bar is made of glass. */
export function glassBar() {
  return config.material === "crystal" || config.material === "ice" || config.material === "smoke" || lightBar() || pearlBar();
}

/** The bar that carries lights. */
export const lightBar = () => config.material === "light";

export const pearlDark = () => config.material === "pearlDark";
/** The bar of mother-of-pearl. */
export const pearlBar = () => config.material === "pearl" || pearlDark();

/** The dock paints the colour of the app in front: the floating dock's strip, or the full bar itself. */
export function followsAppColor() {
  if (!reservesSpace()) return false;
  // Pearl has colours of its own.
  return config.mode === "full" ? config.fullFollowsApp && !pearlBar() : config.stripFollowsApp;
}

/** The heights the crest rises to, in logical px. */
export const WAVE_HEIGHTS: Record<WaveLevel, number> = { low: 8, medium: 12, high: 18 };

/** The bar's inner edge is a wave: the pointer raises a crest on it (dock/wave-window.tsx). */
export const waveBar = () => config.barEdge === "wave";

/** The height set, as the nearest of WAVE_HEIGHTS: a config may hold any px. */
export function waveLevel(): WaveLevel {
  const px = Number(config.waveHeight) || WAVE_HEIGHTS.medium;
  return (Object.keys(WAVE_HEIGHTS) as WaveLevel[]).reduce((best, level) => (Math.abs(WAVE_HEIGHTS[level] - px) < Math.abs(WAVE_HEIGHTS[best] - px) ? level : best));
}

/** How high that crest rises, in logical px. */
export const waveHeight = () => WAVE_HEIGHTS[waveLevel()];

/** Narrower, a high crest's sides are too steep to be drawn smooth. */
export const WAVE_WIDTH = { min: 75, max: 200 };
export const WAVE_SPEED = { min: 25, max: 300 };
const percentIn = (value: unknown, { min, max }: { min: number; max: number }) => Math.max(min, Math.min(max, Math.round(Number(value) || 100)));

/** The crest's width and speed as set, in %. */
export const waveWidth = () => percentIn(config.waveWidth, WAVE_WIDTH);
export const waveSpeed = () => percentIn(config.waveSpeed, WAVE_SPEED);

/** How the crest moves as set: anything else a config holds (an earlier build's "always") is "bar". */
export const waveMotion = (): WaveMotion => (config.waveMotion === "smooth" || config.waveMotion === "elastic" ? config.waveMotion : "bar");

/** The settings of the bar's wave (the settings' Effects page). */
export const WAVE_KEYS = ["barEdge", "waveHeight", "waveWidth", "waveSpeed", "waveMotion"] as const satisfies readonly (keyof DockConfig)[];

export function newInstanceId(type: string) {
  return `${type}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/**
 * The bar of glass lies over a picture of its own (glass/glass-window.tsx): the wallpaper made glass, or
 * glass made for the strip in the app's colour. The dock draws no background of its own there.
 */
export const glassOwnPicture = () => glassBar() && reservesSpace() && (pearlBar() || config.glassWallpaper || followsAppColor());

/**
 * Up to version 2 the bar's opacity was drawn only by the plain bar and by glass lying over apps, no
 * fainter than a floor (0.94 for the light bar, else 0.7); pearl and glass with a picture of its own
 * were drawn whole. Every material draws it now: an earlier config's opacity becomes what its bar drew.
 */
export function keepDrawnOpacity() {
  if (!glassBar()) return;
  const stored = Math.max(0, Math.min(1, Number(config.opacity) || 0));
  config.opacity = pearlBar() || glassOwnPicture() ? 1 : Math.max(lightBar() ? 0.94 : 0.7, stored);
}

if (earlier && mainBar) {
  keepDrawnOpacity();
  // Written back with version 3: the next start reads it as its own.
  saveConfig();
}
