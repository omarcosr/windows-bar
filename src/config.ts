import { appConfigDirectory, store, toRaw } from "@tarve/core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onExit } from "./services/exit";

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

export interface DockConfig {
  version: 2;
  widgets: WidgetInstance[];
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
  /** How the widgets, the tray icons and the media buttons answer the pointer. */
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
  language: "pt-BR" | "en-US" | "system";
}

export const configDir = appConfigDirectory("windows-bar");
const configPath = join(configDir, "config.json");

export const defaultConfig = (): DockConfig => ({
  version: 2,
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
  appLight: true,
  songLight: true,
  pointerLight: true,
  lightStrength: 100,
  glassWallpaper: true,
  ...glassPresets.crystal,
  pearlClear: 55,
  pearlColour: 60,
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
  multiWindowClick: "list",
  previewDelay: 400,
  autostart: false,
  autoUpdate: true,
  language: "system",
  widgets: [
    { id: "clock-1", type: "clock-weather", config: {} },
    { id: "revenue-1", type: "revenue", config: {} },
    { id: "start-1", type: "start", config: {} },
    { id: "apps-1", type: "apps", config: {} },
    { id: "system-1", type: "system", config: {} },
    { id: "media-1", type: "now-playing", config: {} },
  ],
});

function load(): DockConfig {
  try {
    if (existsSync(configPath)) {
      const parsed = JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")) as Partial<Omit<DockConfig, "version">> & { version?: number };
      const loaded: DockConfig = { ...defaultConfig(), ...parsed, version: 2 };
      // Before version 2 the height of a floating dock held its margins: the dock keeps its size.
      // It was never under 32 px: less would turn into 0, the taskbar's height.
      if ((parsed.version ?? 1) < 2 && loaded.barHeight && loaded.mode === "floating" && loaded.reserveSpace && !loaded.autoHide) loaded.barHeight = Math.max(32, loaded.barHeight - 2 * loaded.bottomMargin);
      return loaded;
    }
  } catch (error) {
    console.error("[config] could not read", configPath, error);
  }
  return defaultConfig();
}

/** Live configuration: changing it re-renders the dock; call saveConfig() to persist. */
export const config = store(load());

let saveTimer: ReturnType<typeof setTimeout> | undefined;

const savedListeners = new Set<() => void>();

/** Runs `fn` each time the configuration is changed and saved; returns the unsubscribe function. */
export function onConfigSaved(fn: () => void): () => void {
  savedListeners.add(fn);
  return () => savedListeners.delete(fn);
}

export function saveConfig() {
  for (const fn of savedListeners) {
    try {
      fn();
    } catch (error) {
      console.error("[config]", error);
    }
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeConfig, 250);
}

function writeConfig() {
  saveTimer = undefined;
  try {
    mkdirSync(configDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify(toRaw(config), null, 2));
  } catch (error) {
    console.error("[config] could not save", error);
  }
}

// A change made just before quitting is still waiting for its timer.
onExit(() => {
  if (saveTimer) writeConfig();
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

export function newInstanceId(type: string) {
  return `${type}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}
