import { expect, test } from "bun:test";
import { toRaw } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * Settings vs effect, over every material, mode, straight or wavy edge, screen edge, reserved space,
 * Windows transparency, the glass's wallpaper and the panels' own springs: each control the bar's
 * settings pages show either changes what the bar draws for its key (the probe below, from the functions the bar draws with), or
 * is disabled with a reason; and a key whose control is hidden draws nothing different either. Keys
 * whose effect is the window's place or behaviour (alignment, auto-hide, previews…) have no probe.
 * It draws the settings pages: behind scripts/no-effects.ts, in a process of its own.
 */
const own = ownProcess(import.meta.path, { walls: "walls", timeout: 900_000 });

const { config, glassPresets, glassBar, lightBar, pearlBar, followsAppColor, reservesSpace, waveHeight } = own ? await import("../src/config") : ({} as never);
const Settings = own ? await import("../src/gallery/Settings") : ({} as never);
const popup = own ? await import("../src/menu/popup") : ({} as never);
const theme = own ? await import("../src/theme") : ({} as never);
const state = own ? await import("../src/glass/state") : ({} as never);
const glassWindow = own ? await import("../src/glass/glass-window") : ({} as never);
const pearl = own ? await import("../src/glass/pearl") : ({} as never);
const ui = own ? await import("../src/widgets/ui") : ({} as never);
const magnify = own ? await import("../src/widgets/magnify") : ({} as never);
const lights = own ? await import("../src/widgets/lights") : ({} as never);
const attention = own ? await import("../src/widgets/builtin/apps/attention") : ({} as never);
const motion = own ? await import("../src/motion") : ({} as never);
const options = own ? await import("../src/panels/options") : ({} as never);
const wave = own ? await import("../src/dock/wave-window") : ({} as never);
const { taskbarPrefs } = own ? await import("../src/services/taskbar-prefs") : ({} as never);
const { media } = own ? await import("../src/services/media") : ({} as never);

type Any = Record<string, any>;
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "function" ? (x.name || "fn") : x));
const opacityNow = () => (popup as Any).barOpacity?.() ?? config.opacity;
const refracts = () => ((glassWindow as Any).refractsWallpaper ? (glassWindow as Any).refractsWallpaper(null) : (config.glassWallpaper || pearlBar()) && reservesSpace());

/** What the bar draws for each key, from the functions it draws with. */
const PROBES: Record<string, () => unknown> = {
  opacity: () => [opacityNow(), theme.acrylicTint(config.opacity), theme.dockBackground(config.opacity), glassBar() ? (pearlBar() ? state.pearlOverApps(false, opacityNow()) : state.glassOverApps(opacityNow())) : null],
  acrylic: () => popup.barBlurs(),
  colorMode: () => theme.lightMaterial(config.material, theme.wantsLight()),
  glassWallpaper: () => glassBar() && refracts(),
  // The pearl draws its own picture: the glass's options are for the other glass.
  glassFrost: () => (glassBar() && !pearlBar() && refracts() ? state.glassOf() : null),
  glassRefraction: () => (glassBar() && !pearlBar() && refracts() ? state.glassOf() : null),
  glassDispersion: () => (glassBar() && !pearlBar() && refracts() ? state.glassOf() : null),
  glassLight: () => (glassBar() && !pearlBar() ? state.glassOf().light : null),
  pearlClear: () => (pearlBar() ? pearl.pearlOf() : null),
  pearlColour: () => (pearlBar() ? config.pearlColour : null),
  barHeight: () => theme.ui.dock.height,
  cornerRadius: () => (config.mode === "full" ? 0 : theme.ui.dock.radius),
  iconScale: () => theme.ui.app.icon,
  widgetGap: () => theme.ui.dock.gap,
  songLight: () => lights.SongLight({ center: 0 }) !== null,
  pointerLight: () => [Object.keys(lights.pointerLightProps()).length, lights.PointerLight() !== null],
  lightStrength: () => (lightBar() ? lights.litAppPlate([200, 100, 50]) : null),
  stripFollowsApp: () => followsAppColor(),
  fullFollowsApp: () => followsAppColor(),
  reserveSpace: () => reservesSpace(),
  motion: () => [motion.move(100, 300), options.surfaceLook().motion],
  elasticity: () => [motion.move(100, 300), options.lookMove(options.surfaceLook(), 100, 300)],
  hoverEffect: () => [ui.iconHover({ magnified: true, plate: true }), ui.iconHover(), ui.windowsHighlight(), magnify.spreading(), magnify.waving()],
  hoverIntensity: () => [ui.iconHover({ magnified: true, plate: true }), ui.iconHover(), ui.windowsHoverPlate()],
  hoverSpeed: () => [ui.iconHover({ magnified: true, plate: true }), ui.iconHover(), ui.windowsHoverPlate()],
  glowColor: () => ui.iconHover(),
  pressEffect: () => [ui.iconHover().active, ui.pressLook()],
  blockHover: () => [ui.HoverLight({ radius: 4 }), ui.HoverGlow({ radius: 4 })],
  blockHoverColor: () => [ui.HoverLight({ radius: 4 }), ui.HoverGlow({ radius: 4 })],
  blockHoverIntensity: () => [ui.HoverLight({ radius: 4 }), ui.HoverGlow({ radius: 4 })],
  blockHoverSpeed: () => [ui.HoverLight({ radius: 4 }), ui.HoverGlow({ radius: 4 })],
  fadePopups: () => popup.popupMotion(),
  attentionStyle: () => [attention.attentionLook(), attention.attentionMotion(true)],
  attentionColor: () => attention.attentionLook(),
  attentionEffect: () => attention.attentionLook(),
  attentionPlateIntensity: () => attention.attentionLook(),
  attentionSpeed: () => attention.attentionLook(),
  attentionBorder: () => attention.attentionLook(),
  attentionPillLength: () => attention.attentionLook(),
  attentionMotion: () => attention.attentionMotion(true),
  waveHeight: () => (wave.waveLive() ? waveHeight() : null),
};

/** Another value for each probed key, to try on a key whose control is hidden. */
const ALT: Record<string, (v: any) => unknown> = {
  opacity: (v) => (v > 0.5 ? 0.4 : 0.9),
  acrylic: (v) => !v,
  glassFrost: (v) => (v > 50 ? 20 : 80),
  glassRefraction: (v) => (v > 20 ? 5 : 30),
  glassDispersion: (v) => (v > 100 ? 20 : 200),
  glassLight: (v) => (v > 100 ? 40 : 160),
  glassWallpaper: (v) => !v,
  pearlClear: (v) => (v > 50 ? 10 : 90),
  pearlColour: (v) => (v > 50 ? 10 : 90),
  barHeight: (v) => (v === 64 ? 52 : 64),
  cornerRadius: (v) => (v > 10 ? 4 : 24),
  iconScale: (v) => (v > 100 ? 80 : 120),
  widgetGap: (v) => (v > 8 ? 2 : 12),
  songLight: (v) => !v,
  pointerLight: (v) => !v,
  lightStrength: (v) => (v > 100 ? 50 : 180),
  stripFollowsApp: (v) => !v,
  fullFollowsApp: (v) => !v,
  elasticity: (v) => (v > 50 ? 10 : 90),
  hoverIntensity: (v) => (v > 100 ? 50 : 180),
  hoverSpeed: (v) => (v > 200 ? 60 : 400),
  glowColor: (v) => (v === "green" ? "orange" : "green"),
  blockHoverColor: (v) => (v === "green" ? "orange" : "green"),
  blockHoverIntensity: (v) => (v > 100 ? 50 : 180),
  blockHoverSpeed: (v) => (v > 200 ? 60 : 400),
  fadePopups: (v) => !v,
  attentionPlateIntensity: (v) => (v > 50 ? 10 : 90),
  attentionSpeed: (v) => (v > 1000 ? 400 : 1600),
  attentionBorder: (v) => (v === "thick" ? "none" : "thick"),
  attentionMotion: (v) => (v === "bounce" ? "none" : "bounce"),
  waveHeight: (v) => (v > 12 ? 8 : 18),
};

interface Control {
  label: string;
  page: string;
  description?: string;
  disabled?: boolean;
  /** The values to try: each must draw differently from the current one. */
  tries: unknown[];
  change: (v: any) => void;
}

/** The controls a page shows: toggles, sliders, choices and swatches (the material and mode pictures turn the bar through its cover, set directly below). */
function controls(page: string, node: unknown, setting?: { label: string; description?: string }, out: Control[] = []): Control[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const n of node) controls(page, n, setting, out);
    return out;
  }
  const { type, props } = node as { type: any; props: Any };
  if (!props) return out;
  if (props.when === false) return out;
  if (type?.name === "Setting") setting = { label: props.label, description: props.description };
  if (props.onChange && "checked" in props) out.push({ label: props.label, page, description: props.description, disabled: props.disabled, tries: [!props.checked], change: props.onChange });
  else if (props.onChange && "min" in props) {
    const value = Number(props.value);
    out.push({ label: props.label, page, description: props.description, disabled: props.disabled, tries: [value !== props.max ? props.max : props.min], change: props.onChange });
  } else if (props.onChange && (props.options || props.colors) && setting) {
    const all = (props.options ?? props.colors).map((o: Any) => o.value).filter((v: unknown) => v !== props.value);
    out.push({ label: setting.label, page, description: setting.description, tries: all, change: props.onChange });
  }
  controls(page, props.children, setting, out);
  return out;
}

const PAGES = own ? ({ appearance: Settings.AppearancePage, position: Settings.PositionPage, icons: Settings.IconsPage, alerts: Settings.AlertsPage } as const) : ({} as never);

const snapshot = () => structuredClone(toRaw(config)) as Any;
const restore = (saved: Any) => {
  for (const key of Object.keys(saved)) if (json((config as Any)[key]) !== json(saved[key])) (config as Any)[key] = structuredClone(saved[key]);
};
/** Every probe's drawing now. */
const drawing = () => Object.fromEntries(Object.entries(PROBES).map(([k, p]) => [k, json(p())]));

const MATERIALS = ["default", "pearl", "pearlDark", "light", "crystal", "ice", "smoke"] as const;

test.if(own)("every control shown changes what the bar draws, or is disabled with a reason; a hidden one draws nothing", () => {
  const failures: string[] = [];
  media.active = true;
  for (const material of MATERIALS)
    for (const [mode, barEdge] of [["floating", "straight"], ["floating", "wave"], ["full", "straight"], ["full", "wave"]] as const)
      for (const edge of ["bottom", "left"] as const)
        for (const reserveSpace of [true, false])
          for (const transparency of [true, false])
            for (const glassWallpaper of [true, false])
              for (const panelsElastic of [false, true]) {
                const scene = `${material}/${mode}${barEdge === "wave" ? "/wave" : ""}/${edge}/${reserveSpace ? "reserve" : "overApps"}/${transparency ? "transp" : "opaque"}/${glassWallpaper ? "wall" : "nowall"}${panelsElastic ? "/panelsElastic" : ""}`;
                const base = { ...(material in glassPresets ? glassPresets[material as keyof typeof glassPresets] : {}), material, mode, barEdge, reserveSpace, glassWallpaper, autoHide: false, hideNativeTaskbar: true, attentionStyle: "custom", motion: "smooth", panels: panelsElastic ? { [options.LOOK_KEY]: { animation: "elastic" } } : {} };
                Object.assign(config, base);
                Object.assign(taskbarPrefs, { edge, transparency, height: 48 });
                const start = snapshot();
                const seenKeys = new Set<string>();
                for (const [page, Page] of Object.entries(PAGES)) {
                  for (const control of controls(page, Page())) {
                    const where = `${scene} ${page} "${control.label}"`;
                    if (control.disabled) {
                      if (!control.description) failures.push(`${where}: disabled without a reason`);
                      continue;
                    }
                    // A choice works when its other options draw something else (one of them may be what the current resolves to, as "Follow Windows").
                    const inert: unknown[] = [];
                    let probedAny = false;
                    for (const value of control.tries) {
                      const before = drawing();
                      const shownBefore = json(Object.values(PAGES).map((P) => controls("", P()).map((c) => c.label)));
                      const was = snapshot();
                      control.change(value);
                      const changed = Object.keys(was).filter((k) => json(was[k]) !== json((config as Any)[k]));
                      const after = drawing();
                      // A switch that brings out its own options (its slider) does something too.
                      const reveals = json(Object.values(PAGES).map((P) => controls("", P()).map((c) => c.label))) !== shownBefore;
                      restore(start);
                      const probed = changed.filter((k) => k in PROBES);
                      for (const k of changed) seenKeys.add(k);
                      if (!probed.length) continue;
                      probedAny = true;
                      if (!reveals && !probed.some((k) => before[k] !== after[k])) inert.push(value);
                    }
                    if (probedAny && inert.length === control.tries.length) failures.push(`${where} = ${json(inert)}: draws nothing different`);
                  }
                }
                // Keys whose control is hidden here: another value draws nothing different.
                for (const [key, alt] of Object.entries(ALT)) {
                  if (seenKeys.has(key)) continue;
                  const before = drawing()[key];
                  (config as Any)[key] = alt((config as Any)[key]);
                  const after = drawing()[key];
                  restore(start);
                  if (before !== after) failures.push(`${scene}: "${key}" is hidden but draws differently`);
                }
              }
  // One line per control and problem, with the first setup it shows in.
  const kinds = new Map<string, string>();
  for (const f of failures) {
    const kind = f.replace(/^\S+ /, "");
    if (!kinds.has(kind)) kinds.set(kind, f);
  }
  expect([...kinds.values()]).toEqual([]);
}, 600_000);

test.if(own)("the opacity is offered in every material and mode, its top what the acrylic keeps", () => {
  const missing: string[] = [];
  for (const material of MATERIALS)
    for (const mode of ["floating", "full"] as const) {
      Object.assign(config, { material, mode, reserveSpace: false, acrylic: true, opacity: 1 });
      Object.assign(taskbarPrefs, { edge: "bottom", transparency: true });
      const shown = controls("appearance", Settings.AppearancePage()).some((c) => /opaci/i.test(c.label) && !c.disabled);
      if (!shown) missing.push(`${material}/${mode}`);
    }
  expect(missing).toEqual([]);
  Object.assign(config, { material: "default", mode: "floating", reserveSpace: false, acrylic: true, opacity: 1 });
  Object.assign(taskbarPrefs, { transparency: true });
  // A stored 100 % over the acrylic reads as what the acrylic keeps, as it is drawn.
  expect(opacityNow()).toBe(theme.acrylicTint(1) === theme.dockBackground(0.8) ? 0.8 : 0.88);
});
