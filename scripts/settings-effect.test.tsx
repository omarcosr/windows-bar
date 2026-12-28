import { expect, mock, test } from "bun:test";
import { toRaw } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * Settings vs effect, over every material, mode, straight or wavy edge, screen edge, reserved space,
 * Windows transparency, the glass's wallpaper and the panels' own springs and drop: each control the bar's
 * settings pages show either changes what the bar draws for its key (the probe below, from the functions the bar draws with), or
 * is disabled with a reason; and a key whose control is hidden draws nothing different either. Keys
 * whose effect is the window's place or behaviour (alignment, auto-hide, previews…) have no probe.
 * The look's values the Effects page sets (the drop) are keys `look.<name>`.
 * It draws the settings pages: behind scripts/no-effects.ts, in a process of its own.
 */
const own = ownProcess(import.meta.path, { walls: "walls", timeout: 900_000 });

/** Windows' animation effects as the bar reads them (motion.ts stillMotion): turned off by a test. */
const windows = { still: false };
if (own) {
  const real = { ...(await import("../src/motion")) };
  mock.module("../src/motion", () => ({ ...real, stillMotion: () => windows.still || real.stillMotion() }));
}

const { config, glassPresets, glassBar, lightBar, pearlBar, followsAppColor, reservesSpace, waveHeight } = own ? await import("../src/config") : ({} as never);
const Settings = own ? await import("../src/gallery/Settings") : ({} as never);
const Effects = own ? await import("../src/gallery/Effects") : ({} as never);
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
const dropShape = own ? await import("../src/menu/drop-shape") : ({} as never);
const bars = own ? await import("../src/gallery/bars") : ({} as never);
const Widgets = own ? await import("../src/gallery/Widgets") : ({} as never);
const { t } = own ? await import("../src/i18n") : ({} as never);
const { taskbarPrefs } = own ? await import("../src/services/taskbar-prefs") : ({} as never);
const { media } = own ? await import("../src/services/media") : ({} as never);

type Any = Record<string, any>;
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "function" ? (x.name || "fn") : x));
const opacityNow = () => (popup as Any).barOpacity?.() ?? config.opacity;
const refracts = () => ((glassWindow as Any).refractsWallpaper ? (glassWindow as Any).refractsWallpaper(null) : (config.glassWallpaper || pearlBar()) && reservesSpace());
/** What the bar opens drops out of it (menu/drop.tsx). */
const drops = () => dropShape.dropsNow(options.surfaceLook(), motion.stillMotion());
/** The crest the bar raises, while it does. */
const crest = () => (wave.waveLive() ? magnify.waveCrest() : null);

/** A key's value: a setting, or (`look.<name>`) the look's. */
const LOOK = "look.";
const valueOf = (key: string) => (key.startsWith(LOOK) ? (options.sharedLook() as Any)[key.slice(LOOK.length)] : (config as Any)[key]);
const setValueOf = (key: string, value: unknown) => (key.startsWith(LOOK) ? options.updateLook((l) => options.setLook(l, key.slice(LOOK.length) as never, value)) : ((config as Any)[key] = value));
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
  elasticity: () => [motion.move(100, 300), options.lookMove(options.surfaceLook(), 100, 300), crest()?.bounce ?? null],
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
  barEdge: () => wave.waveLive(),
  waveHeight: () => (wave.waveLive() ? waveHeight() : null),
  waveWidth: () => crest()?.reach ?? null,
  waveSpeed: () => crest()?.rise ?? null,
  waveMotion: () => (crest() ? [crest()!.rise, crest()!.bounce] : null),
  "look.opening": () => drops(),
  // Clear of the neck's least: the lift as the stretch sets it.
  "look.dropAmount": () => (drops() ? dropShape.liftOf(100, 1, options.surfaceLook().dropAmount, 1000) : null),
  "look.dropSpeed": () => (drops() ? dropShape.dropPace(options.surfaceLook(), 200) : null),
  // Which displays get a bar, connected or not. Not in ALT: hidden on one display while "primary", where no value gives another display a bar now.
  multiMonitor: () => bars.barsOnOtherDisplays(),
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
  barEdge: (v) => (v === "wave" ? "straight" : "wave"),
  waveHeight: (v) => (v > 12 ? 8 : 18),
  waveWidth: (v) => (v > 100 ? 80 : 180),
  waveSpeed: (v) => (v > 100 ? 50 : 200),
  waveMotion: (v) => (v === "elastic" ? "smooth" : "elastic"),
  "look.opening": (v) => (v === "drop" ? "rise" : "drop"),
  "look.dropAmount": (v) => (v > 100 ? 40 : 180),
  "look.dropSpeed": (v) => (v > 100 ? 50 : 200),
};

/** The keys the Effects page sets. */
const EFFECT_KEYS = ["barEdge", "waveHeight", "waveWidth", "waveSpeed", "waveMotion", "look.opening", "look.dropAmount", "look.dropSpeed"];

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
    out.push({ label: setting.label, page, description: setting.description, disabled: props.disabled, tries: all, change: props.onChange });
  }
  controls(page, props.children, setting, out);
  return out;
}

const PAGES = own ? ({ appearance: Settings.AppearancePage, effects: Effects.EffectsPage, position: Settings.PositionPage, icons: Settings.IconsPage, alerts: Settings.AlertsPage } as const) : ({} as never);

const snapshot = () => structuredClone(toRaw(config)) as Any;
const restore = (saved: Any) => {
  for (const key of Object.keys(saved)) if (json((config as Any)[key]) !== json(saved[key])) (config as Any)[key] = structuredClone(saved[key]);
};
/** Every probe's drawing now. */
const drawing = () => Object.fromEntries(Object.entries(PROBES).map(([k, p]) => [k, json(p())]));
/** The keys whose value differs from `was` (a snapshot) and `wasLook`. */
const changedSince = (was: Any, wasLook: Any) => [
  ...Object.keys(was).filter((k) => json(was[k]) !== json((config as Any)[k])),
  ...options.DROP_KEYS.filter((k) => json(wasLook[k]) !== json((options.sharedLook() as Any)[k])).map((k) => LOOK + k),
];

const MATERIALS = ["default", "pearl", "pearlDark", "light", "crystal", "ice", "smoke"] as const;

/**
 * The scene as set now, on `pages`: each control shown changes what is drawn or is disabled with a reason; each key of
 * `hidden` whose control is not shown draws nothing different at another value. Into `failures`.
 */
function audit(scene: string, pages: Record<string, () => unknown>, hidden: string[], failures: string[]) {
  const start = snapshot();
  const seenKeys = new Set<string>();
  const shown = () => json(Object.values(pages).map((P) => controls("", P()).map((c) => c.label)));
  for (const [page, Page] of Object.entries(pages)) {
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
        const shownBefore = shown();
        const was = snapshot();
        const wasLook = { ...options.sharedLook() };
        control.change(value);
        const changed = changedSince(was, wasLook);
        const after = drawing();
        // A switch that brings out its own options (its slider) does something too.
        const reveals = shown() !== shownBefore;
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
  for (const key of hidden) {
    if (seenKeys.has(key)) continue;
    const before = drawing()[key];
    setValueOf(key, ALT[key]!(valueOf(key)));
    const after = drawing()[key];
    restore(start);
    if (before !== after) failures.push(`${scene}: "${key}" is hidden but draws differently`);
  }
}

/** One line per control and problem, with the first setup it shows in. */
function kindsOf(failures: string[]) {
  const kinds = new Map<string, string>();
  for (const f of failures) {
    const kind = f.replace(/^\S+ /, "");
    if (!kinds.has(kind)) kinds.set(kind, f);
  }
  return [...kinds.values()];
}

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
                const scene = `${material}/${mode}${barEdge === "wave" ? "/wave" : ""}/${edge}/${reserveSpace ? "reserve" : "overApps"}/${transparency ? "transp" : "opaque"}/${glassWallpaper ? "wall" : "nowall"}${panelsElastic ? "/panelsElastic+drop" : ""}`;
                const base = { ...(material in glassPresets ? glassPresets[material as keyof typeof glassPresets] : {}), material, mode, barEdge, reserveSpace, glassWallpaper, autoHide: false, hideNativeTaskbar: true, attentionStyle: "custom", motion: "smooth", panels: panelsElastic ? { [options.LOOK_KEY]: { animation: "elastic", opening: "drop" } } : {} };
                Object.assign(config, base);
                Object.assign(taskbarPrefs, { edge, transparency, height: 48 });
                audit(scene, PAGES, Object.keys(ALT), failures);
              }
  expect(kindsOf(failures)).toEqual([]);
}, 600_000);

test.if(own)("with animations off, in Windows or as the panels' None, each effect's control is disabled with a reason and shows what is stored; an effect off hides the rest of its controls", () => {
  const failures: string[] = [];
  for (const cause of ["windows", "panels"] as const)
    for (const barEdge of ["straight", "wave"] as const)
      for (const opening of ["rise", "drop"] as const)
        for (const material of ["default", "crystal"] as const) {
          const scene = `${cause}/${barEdge}/${opening}/${material}`;
          windows.still = cause === "windows";
          Object.assign(config, { ...(material === "crystal" ? glassPresets.crystal : {}), material, mode: "floating", barEdge, motion: "smooth", panels: { [options.LOOK_KEY]: { opening, ...(cause === "panels" ? { animation: "none" } : {}) } } });
          Object.assign(taskbarPrefs, { edge: "bottom", transparency: true, height: 48 });
          const shown = controls("effects", Effects.EffectsPage());
          for (const c of shown) if (!c.disabled) failures.push(`${scene} "${c.label}": not disabled`);
          const toggle = (label: string) => shown.find((c) => c.label === label)?.tries[0];
          if (toggle(t("effects.wave")) !== (barEdge !== "wave")) failures.push(`${scene}: the wave's switch does not show it ${barEdge === "wave" ? "on" : "off"}`);
          if (toggle(t("effects.drop")) !== (opening !== "drop")) failures.push(`${scene}: the drop's switch does not show it ${opening === "drop" ? "on" : "off"}`);
          const count = 2 + (barEdge === "wave" ? 4 : 0) + (opening === "drop" ? 2 : 0);
          if (shown.length !== count) failures.push(`${scene}: ${shown.length} controls shown, not ${count}`);
          audit(scene, { effects: Effects.EffectsPage }, EFFECT_KEYS, failures);
        }
  windows.still = false;
  config.panels = {};
  expect(kindsOf(failures)).toEqual([]);
});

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

test.if(own)("the displays the bar shows on: offered with a second display or once chosen, each option changes which displays get a bar, and with one display only the primary has one", () => {
  const failures: string[] = [];
  const label = t("settings.barOnDisplays");
  for (const count of [1, 2])
    for (const multiMonitor of ["primary", "system", "all"] as const)
      for (const mmEnabled of [false, true]) {
        const scene = `${count}displays/${multiMonitor}/${mmEnabled ? "windowsOnAll" : "windowsOnMain"}`;
        bars.displays.count = count;
        Object.assign(config, { material: "default", mode: "floating", barEdge: "straight", reserveSpace: true, autoHide: false, hideNativeTaskbar: true, panels: {}, multiMonitor });
        Object.assign(taskbarPrefs, { edge: "bottom", transparency: true, height: 48, mmEnabled });
        const choice = controls("position", Settings.PositionPage()).find((c) => c.label === label);
        if (!!choice !== (count > 1 || multiMonitor !== "primary")) failures.push(`${scene}: ${choice ? "shown" : "hidden"}`);
        if (choice && (choice.description === t("settings.barOnDisplaysAsWindows")) !== (multiMonitor === "system")) failures.push(`${scene}: says it follows Windows' setting: ${json(choice.description)}`);
        const others = multiMonitor === "all" || (multiMonitor === "system" && mmEnabled);
        if (bars.otherBars() !== (count > 1 && others)) failures.push(`${scene}: other displays ${bars.otherBars() ? "have" : "lack"} a bar`);
        audit(scene, { position: Settings.PositionPage }, [], failures);
      }
  bars.displays.count = 1;
  Object.assign(config, { multiMonitor: "primary" });
  Object.assign(taskbarPrefs, { mmEnabled: false });
  expect(kindsOf(failures)).toEqual([]);
});

test.if(own)("the widgets' pages switch between the bars only while other displays have one, and each option shows that bar's widgets", () => {
  /** The widgets "Na barra" lists, by id. */
  const rows = () => {
    const out: string[] = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const { type, props } = node as { type: any; props: Any };
      if (type?.name === "PlacedRow") out.push(props.instance.id);
      if (props) walk(props.children);
    };
    walk(Widgets.PlacedPage());
    return json(out);
  };
  const main = json(config.widgets.map((w) => w.id));
  config.secondaryWidgets = [
    { id: "start-other", type: "start", config: {} },
    { id: "tray-clock-other", type: "tray-clock", config: {} },
  ];
  const second = json(config.secondaryWidgets.map((w) => w.id));
  const failures: string[] = [];
  taskbarPrefs.mmEnabled = true;
  for (const count of [1, 2])
    for (const multiMonitor of ["primary", "system", "all"] as const) {
      const scene = `${count}displays/${multiMonitor}`;
      bars.displays.count = count;
      config.multiMonitor = multiMonitor;
      const choice = Widgets.ListSwitch() as { props: Any } | null;
      if (!!choice !== (count > 1 && multiMonitor !== "primary")) failures.push(`${scene}: the switch is ${choice ? "shown" : "hidden"}`);
      if (!choice) {
        if (rows() !== main) failures.push(`${scene}: lists ${rows()}, not the main bar's`);
        continue;
      }
      for (const option of [...choice.props.options].reverse()) {
        choice.props.onChange(option.value);
        const shown = (Widgets.ListSwitch() as { props: Any }).props.value;
        if (shown !== option.value || rows() !== (option.value === "main" ? main : second)) failures.push(`${scene} ${option.value}: the switch shows ${shown}, the list ${rows()}`);
      }
    }
  bars.displays.count = 1;
  Object.assign(config, { multiMonitor: "primary", secondaryWidgets: null });
  taskbarPrefs.mmEnabled = false;
  expect(failures).toEqual([]);
});
