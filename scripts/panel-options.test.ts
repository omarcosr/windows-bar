import { expect, test } from "bun:test";
import enUS from "../src/locales/en-US/translation.json";
import ptBR from "../src/locales/pt-BR/translation.json";
import { config, defaultConfig } from "../src/config";
import { effectsCustomised, resetEffects } from "../src/effects";
import { bounceOf } from "../src/motion";
import { drivesShown, drivesSummary } from "../src/panels/disks-logic";
import type { DiskEntry } from "../src/services/hardware-perf";
import {
  DROP_KEYS,
  LOOK_KEY,
  PANEL_IDS,
  baseWidth,
  canHide,
  chooseLook,
  defaultLook,
  defaultOptions,
  holdShown,
  isCustomised,
  isDropCustomised,
  isLookCustomised,
  listSpecs,
  lookMove,
  lookSpecs,
  moveItem,
  moveItemBy,
  normalizeList,
  normalizeLook,
  normalizePanel,
  panelLook,
  panelOptions,
  panelValues,
  resetLook,
  resetPanel,
  resetPanels,
  resolveLook,
  setItemShown,
  setLook,
  setValue,
  sharedLook,
  surfaceLook,
  storedForm,
  updateLook,
  updatePanel,
  valueSpecs,
  visibleIds,
  type ListSpec,
} from "../src/panels/options";

const spec = (items: string[], o: Partial<ListSpec> = {}): ListSpec => ({ items, hidden: [], reorder: true, min: 0, ...o });

/** The bar's settings the look follows, as they are by default; `change` sets some, the rest go back. */
function bar(change: Partial<Pick<typeof config, "mode" | "cornerRadius" | "motion" | "elasticity">> = {}) {
  const base = defaultConfig();
  Object.assign(config, { mode: base.mode, cornerRadius: base.cornerRadius, motion: base.motion, elasticity: base.elasticity, ...change });
}

test("defaults are today's panels: every block and item in its place, the new ones off; the look as the bar", () => {
  const quick = defaultOptions("quick");
  expect(quick.lists.blocks).toEqual({ order: ["tiles", "sliders", "actions", "background", "footer"], hidden: [] });
  expect(quick.lists.actions).toEqual({ order: ["dnd", "darkMode", "micMute", "screenshot", "colorPicker", "cast"], hidden: [] });
  expect(quick.values).toEqual({ columns: 3, labels: true, sliderValues: true });
  const home = defaultOptions("home");
  expect(home.lists.blocks.hidden).toEqual(["calendar"]);
  expect(defaultOptions("processor").values).toEqual({ start: "tile", programs: 6, processCount: true, sort: "usage" });
  expect(defaultOptions("disks").values).toEqual({ summary: true, show: "used", warn: 80, danger: 90 });
  const onBar = { motion: "elastic", bounce: 0.5, radius: 22 } as const;
  for (const id of PANEL_IDS) {
    expect(storedForm(id, defaultOptions(id))).toBeUndefined();
    const look = resolveLook(defaultLook(), baseWidth(id), onBar);
    expect(look).toMatchObject({ width: { quick: 384, home: 432, processor: 368, disks: 352 }[id], radius: 22, solid: false, opacity: null, accent: null, motion: "elastic", bounce: 0.5, speed: 1, hover: false, maxHeight: null });
    expect(look.text(13)).toBe(13);
    expect(look.space(12)).toBe(12);
  }
});

test("anything stored reads back whole and valid, never a crash", () => {
  for (const raw of [undefined, null, 5, "x", [], { lists: 3, values: [], look: null }, { lists: { blocks: { order: "tiles", hidden: [1, null] } } }]) {
    for (const id of PANEL_IDS) expect(normalizePanel(id, raw)).toEqual(defaultOptions(id));
    expect(normalizeLook(raw)).toEqual(defaultLook());
  }
  const p = normalizePanel("processor", { values: { start: "gpu", programs: 42, processCount: "yes", sort: "name", extra: 1 } });
  expect(p.values).toEqual({ start: "tile", programs: 10, processCount: true, sort: "name" });
  const look = normalizeLook({ width: "huge", widthScale: 301, corners: "round", radius: -3, textScale: 112, accentColor: "#ABCDEF", maxHeight: 0, speed: Number.NaN, extra: 1 });
  expect(look).toMatchObject({ width: "normal", widthScale: 145, corners: "bar", radius: 0, textScale: 110, accentColor: "#abcdef", maxHeight: 0, speed: 100 });
  expect("extra" in look).toBe(false);
  // A height under the least is put at the least; 0 stays "automatic".
  expect(normalizeLook({ maxHeight: 5 }).maxHeight).toBe(320);
  // Names: strings only, trimmed, once each.
  expect(normalizePanel("home", { values: { mutedApps: [" a ", "a", 3, "", "b"] } }).values.mutedApps).toEqual(["a", "b"]);
  // Thresholds stay apart.
  expect(normalizePanel("disks", { values: { warn: 95, danger: 60 } }).values).toMatchObject({ warn: 95, danger: 96 });
  // Garbage where config.json keeps the look, or the panels: the defaults, and the next write replaces it.
  for (const garbage of [5, "x", null, [1], { width: 3, opacity: "60" }]) {
    config.panels = { [LOOK_KEY]: garbage } as unknown as typeof config.panels;
    expect(sharedLook()).toEqual(defaultLook());
  }
  (config as { panels: unknown }).panels = [{ look: { opacity: 60 } }];
  expect(sharedLook()).toEqual(defaultLook());
  updateLook((l) => setLook(l, "opacity", 50));
  // Its transparency kept with it: a look of this build (options.ts upgradeLook).
  expect(config.panels).toEqual({ [LOOK_KEY]: { opacity: 50, transparency: "bar" } });
  config.panels = {};
});

test("lists: unknown ids dropped, ids of a later version come in at their default place", () => {
  const s = spec(["a", "b", "c", "d"], { hidden: ["d"] });
  // The user moved c first and hid a; b and d came with a later version.
  expect(normalizeList(s, { order: ["c", "x", "a", "c"], hidden: ["a", "y"] })).toEqual({ order: ["c", "a", "b", "d"], hidden: ["a", "d"] });
  // A new first item goes first; one shown by default stays shown.
  expect(normalizeList(spec(["n", "a", "b"]), { order: ["b", "a"], hidden: [] })).toEqual({ order: ["n", "b", "a"], hidden: [] });
  // An item the user showed, off by default, stays shown.
  expect(normalizeList(s, { order: ["a", "b", "c", "d"], hidden: [] }).hidden).toEqual([]);
  // A fixed list keeps its order.
  expect(normalizeList(spec(["a", "b"], { reorder: false }), { order: ["b", "a"], hidden: ["b"] })).toEqual({ order: ["a", "b"], hidden: ["b"] });
  // No panel without a block: the first by default comes back.
  const blocks = normalizePanel("quick", { lists: { blocks: { order: ["footer", "tiles"], hidden: ["tiles", "sliders", "actions", "background", "footer"] } } }).lists.blocks;
  expect(blocks.order).toEqual(["footer", "tiles", "sliders", "actions", "background"]);
  expect(blocks.hidden).toEqual(["footer", "sliders", "actions", "background"]);
});

test("changes: show, hide (never the last block), move by drop and by keyboard", () => {
  let o = defaultOptions("processor");
  o = setItemShown("processor", o, "blocks", "switcher", false);
  o = setItemShown("processor", o, "blocks", "usage", false);
  o = setItemShown("processor", o, "blocks", "taskManager", false);
  expect(canHide("processor", o, "blocks", "programs")).toBe(false);
  expect(setItemShown("processor", o, "blocks", "programs", false)).toBe(o);
  o = setItemShown("processor", o, "blocks", "usage", true);
  expect(o.lists.blocks.hidden).toEqual(["switcher", "taskManager"]);
  // A drop puts the item where the target is.
  o = moveItem("processor", o, "blocks", "taskManager", "switcher");
  expect(o.lists.blocks.order).toEqual(["taskManager", "switcher", "usage", "programs"]);
  o = moveItem("processor", o, "blocks", "taskManager", "programs");
  expect(o.lists.blocks.order).toEqual(["switcher", "usage", "programs", "taskManager"]);
  expect(o.lists.blocks.hidden).toEqual(["switcher", "taskManager"]);
  // The keyboard moves among what the page lists (drives present), and stays at the ends.
  let d = defaultOptions("disks");
  d = moveItemBy("disks", d, "drives", "E:", -1, ["C:", "E:", "Z:"]);
  expect(d.lists.drives.order.indexOf("E:")).toBeLessThan(d.lists.drives.order.indexOf("C:"));
  expect(moveItemBy("disks", d, "drives", "E:", -1, ["C:", "E:", "Z:"])).toBe(d);
  // A fixed list does not move.
  const p = defaultOptions("processor");
  expect(moveItem("processor", p, "usage", "details", "chart")).toBe(p);
  // Values are made valid; thresholds push each other.
  const disks = setValue("disks", defaultOptions("disks"), "warn", 93);
  expect(disks.values).toMatchObject({ warn: 93, danger: 94 });
  expect(setValue("disks", disks, "danger", 60).values).toMatchObject({ warn: 59, danger: 60 });
  expect(setLook(defaultLook(), "textScale", 999).textScale).toBe(130);
  const look = defaultLook();
  expect(setLook(look, "radius", 14)).toBe(look);
  const same = defaultOptions("quick");
  expect(setValue("quick", same, "columns", 3)).toBe(same);
});

test("stored: only what differs, read back the same; a panel's reset is its content only, the look has its own", () => {
  config.panels = {};
  updatePanel("disks", (o) => setValue("disks", setItemShown("disks", o, "blocks", "button", false), "show", "free"));
  updatePanel("quick", (o) => setValue("quick", o, "columns", 4));
  updateLook((l) => setLook(l, "width", "wide"));
  expect(config.panels).toEqual({
    disks: { lists: { blocks: { order: ["fixed", "removable", "network", "button"], hidden: ["button"] } }, values: { show: "free" } },
    quick: { values: { columns: 4 } },
    [LOOK_KEY]: { width: "wide", transparency: "bar" },
  });
  expect(normalizePanel("disks", JSON.parse(JSON.stringify(config.panels.disks)))).toEqual(panelOptions("disks"));
  expect(normalizeLook(JSON.parse(JSON.stringify(config.panels[LOOK_KEY])))).toEqual(sharedLook());
  expect(visibleIds("disks", "blocks")).toEqual(["fixed", "removable", "network"]);
  expect(panelValues("disks").show).toBe("free");
  expect(panelValues("quick").columns).toBe(4);
  expect(panelLook("quick").width).toBe(452);
  expect(isCustomised("quick")).toBe(true);
  resetPanel("quick");
  expect(config.panels.quick).toBeUndefined();
  expect(isCustomised("quick")).toBe(false);
  // The look stays.
  expect(isLookCustomised()).toBe(true);
  expect(panelLook("quick").width).toBe(452);
  resetLook();
  expect(config.panels).toEqual({ disks: { lists: { blocks: { order: ["fixed", "removable", "network", "button"], hidden: ["button"] } }, values: { show: "free" } } });
  expect(isLookCustomised()).toBe(false);
  expect(panelLook("quick").width).toBe(384);
  expect(panelValues("disks").show).toBe("free");
  updateLook((l) => setLook(l, "density", "compact"));
  resetPanels();
  expect(config.panels).toEqual({});
  expect(PANEL_IDS.some(isCustomised) || isLookCustomised()).toBe(false);
  // Garbage in config.json: defaults, and the next write replaces it.
  (config as { panels: unknown }).panels = 7;
  expect(panelOptions("home")).toEqual(defaultOptions("home"));
  updatePanel("home", (o) => setValue("home", o, "lines", 3));
  expect(config.panels).toEqual({ home: { values: { lines: 3 } } });
  config.panels = {};
});

test("the drop is the Effects page's: the look's and the panels' resets leave it alone, and the effects' reset leaves all else alone", () => {
  const drop: Record<string, unknown> = { opening: "drop", dropAmount: 150, dropSpeed: 60 };
  const set = (look: Record<string, unknown>) => updateLook((l) => Object.entries(look).reduce((n, [k, v]) => setLook(n, k as never, v), l));
  const dropOf = (): Record<string, unknown> => Object.fromEntries(DROP_KEYS.map((k) => [k, sharedLook()[k]]));
  config.panels = {};
  const wave = { barEdge: "wave", waveHeight: 18, waveWidth: 150, waveSpeed: 200, waveMotion: "elastic" } as const;
  Object.assign(config, wave, { motion: "elastic", hoverIntensity: 140 });
  set(drop);
  // Only the drop: the look is as the bar.
  expect(isLookCustomised()).toBe(false);
  expect(isDropCustomised()).toBe(true);
  expect(effectsCustomised()).toBe(true);
  set({ width: "wide", radius: 6, corners: "custom" });
  updatePanel("quick", (o) => setValue("quick", o, "columns", 4));
  expect(isLookCustomised()).toBe(true);
  resetLook();
  expect(isLookCustomised()).toBe(false);
  expect(dropOf()).toEqual(drop);
  expect(panelValues("quick").columns).toBe(4);
  set({ density: "compact" });
  resetPanels();
  expect(PANEL_IDS.some(isCustomised) || isLookCustomised()).toBe(false);
  expect(dropOf()).toEqual(drop);
  expect(config.panels).toEqual({ [LOOK_KEY]: { ...drop, transparency: "bar" } });
  // The effects' reset: the wave's settings and the drop, nothing else.
  set({ width: "wide", accent: "custom" });
  updatePanel("disks", (o) => setValue("disks", o, "show", "free"));
  resetEffects();
  const base = defaultConfig();
  for (const key of Object.keys(wave) as (keyof typeof wave)[]) expect(config[key]).toBe(base[key]);
  expect(isDropCustomised()).toBe(false);
  expect(effectsCustomised()).toBe(false);
  expect(dropOf()).toEqual(Object.fromEntries(DROP_KEYS.map((k) => [k, defaultLook()[k]])));
  expect(config).toMatchObject({ motion: "elastic", hoverIntensity: 140 });
  expect(sharedLook()).toMatchObject({ width: "wide", accent: "custom" });
  expect(panelValues("disks").show).toBe("free");
  // A stored config of an earlier build keeps its drop where it was.
  config.panels = { [LOOK_KEY]: { opening: "drop", dropSpeed: 200 } } as unknown as typeof config.panels;
  expect(surfaceLook()).toMatchObject({ opening: "drop", dropSpeed: 2 });
  config.panels = {};
  Object.assign(config, { motion: base.motion, hoverIntensity: base.hoverIntensity });
});

test("one look for all four panels: each its own width scaled, the rest the same", () => {
  config.panels = {};
  bar();
  updateLook((l) => [["corners", "custom"], ["radius", 6], ["textScale", 130], ["density", "spacious"], ["accent", "custom"], ["accentColor", "#e3008c"], ["transparency", "custom"], ["opacity", 60], ["openOn", "hover"], ["maxHeight", 640]].reduce((n, [k, v]) => setLook(n, k as never, v), l));
  const looks = PANEL_IDS.map((id) => panelLook(id));
  for (const look of looks) {
    expect(look).toMatchObject({ radius: 6, accent: "#e3008c", solid: false, opacity: 0.6, hover: true, maxHeight: 640, density: "spacious" });
    expect(look.text(13)).toBe(17);
    expect(look.space(12)).toBe(15);
  }
  expect(looks.map((l) => l.width)).toEqual([384, 432, 368, 352]);
  // Compact and wide stay factors; a width of its own is a share of each panel's, every panel within 280–640 px.
  updateLook((l) => setLook(l, "width", "compact"));
  expect(PANEL_IDS.map((id) => panelLook(id).width)).toEqual([336, 380, 324, 308]);
  updateLook((l) => setLook(setLook(l, "width", "custom"), "widthScale", 0));
  expect(PANEL_IDS.map((id) => panelLook(id).width)).toEqual([344, 388, 332, 316]);
  updateLook((l) => setLook(l, "widthScale", 999));
  expect(PANEL_IDS.map((id) => panelLook(id).width)).toEqual([556, 628, 532, 512]);
  // Stored once, not per panel.
  expect(Object.keys(config.panels)).toEqual([LOOK_KEY]);
  config.panels = {};
});

test("corners as the bar: its radius while it floats, 14 px on the full bar; an own radius whatever the bar", () => {
  config.panels = {};
  bar({ mode: "floating", cornerRadius: 22 });
  for (const id of PANEL_IDS) expect(panelLook(id).radius).toBe(22);
  bar({ mode: "floating", cornerRadius: 0 });
  expect(panelLook("home").radius).toBe(0);
  // As the bar draws it: within 0–32.
  bar({ mode: "floating", cornerRadius: 50 });
  expect(panelLook("home").radius).toBe(32);
  bar({ mode: "full", cornerRadius: 22 });
  for (const id of PANEL_IDS) expect(panelLook(id).radius).toBe(14);
  updateLook((l) => setLook(setLook(l, "corners", "custom"), "radius", 32));
  for (const mode of ["full", "floating"] as const) {
    bar({ mode, cornerRadius: 4 });
    expect(panelLook("quick").radius).toBe(32);
  }
  bar();
  config.panels = {};
});

test("motion as the bar, with its elasticity; an own elastic springs at the bar's elasticity too", () => {
  config.panels = {};
  bar({ motion: "elastic", elasticity: 0 });
  expect(panelLook("disks")).toMatchObject({ motion: "elastic", bounce: bounceOf(0) });
  bar({ motion: "elastic", elasticity: 100 });
  const springy = panelLook("disks");
  expect(springy.bounce).toBe(bounceOf(100));
  expect(lookMove(springy, 200, 400, 0.5)).toEqual({ duration: 400, easing: { type: "spring", duration: 400, bounce: bounceOf(100) * 0.5 } });
  bar({ motion: "smooth", elasticity: 100 });
  expect(lookMove(panelLook("disks"), 200, 400)).toEqual({ duration: 200, easing: "easeOut" });
  // Elastic of its own on a bar that moves smoothly: the bar's elasticity all the same, as it changes.
  updateLook((l) => setLook(setLook(l, "animation", "elastic"), "speed", 200));
  expect(panelLook("home")).toMatchObject({ motion: "elastic", bounce: bounceOf(100), speed: 2 });
  expect(lookMove(panelLook("home"), 200, 400)).toEqual({ duration: 200, easing: { type: "spring", duration: 200, bounce: bounceOf(100) } });
  bar({ motion: "smooth", elasticity: 20 });
  expect(panelLook("home").bounce).toBe(bounceOf(20));
  bar({ motion: "elastic", elasticity: 0 });
  updateLook((l) => setLook(l, "animation", "smooth"));
  expect(panelLook("home").motion).toBe("smooth");
  updateLook((l) => setLook(l, "animation", "none"));
  expect(lookMove(panelLook("home"), 200, 400)).toEqual({ duration: 0 });
  bar();
  config.panels = {};
});

test("a choice that brings a value of its own starts from what shows now", () => {
  const shown = { radius: 22, opacity: 80 };
  const own = chooseLook(defaultLook(), "corners", "custom", shown);
  expect(own).toMatchObject({ corners: "custom", radius: 22 });
  // The bar's roundest corners are within the own range: the same.
  expect(chooseLook(defaultLook(), "corners", "custom", { ...shown, radius: 32 }).radius).toBe(32);
  // Back to the bar's and again: the radius shown then.
  expect(chooseLook(chooseLook(own, "corners", "bar", shown), "corners", "custom", { ...shown, radius: 6 }).radius).toBe(6);
  expect(chooseLook(defaultLook(), "transparency", "custom", shown)).toMatchObject({ transparency: "custom", opacity: 80 });
  // Any whole percent the bar shows, as it is.
  for (const opacity of [88, 86, 31]) expect(chooseLook(defaultLook(), "transparency", "custom", { ...shown, opacity }).opacity).toBe(opacity);
  expect(chooseLook(defaultLook(), "transparency", "custom", { ...shown, opacity: 12 }).opacity).toBe(30);
  // Nothing else moves; the same choice changes nothing.
  expect(chooseLook(defaultLook(), "material", "solid", shown)).toEqual({ ...defaultLook(), material: "solid" });
  expect(chooseLook(own, "corners", "custom", { ...shown, radius: 3 })).toBe(own);
});

test("live: each change of the bar's appearance or the look is read at once, the same object while nothing changes", () => {
  config.panels = {};
  bar({ cornerRadius: 18 });
  const now = () => {
    const look = panelLook("processor");
    return [look.radius, look.motion, look.bounce, look.width];
  };
  const first = panelLook("processor");
  expect(now()).toEqual([18, "smooth", bounceOf(60), 368]);
  // What the panels memoise on.
  expect(panelLook("processor")).toBe(first);
  bar({ cornerRadius: 10 });
  expect(now()).toEqual([10, "smooth", bounceOf(60), 368]);
  bar({ cornerRadius: 10, motion: "elastic", elasticity: 0 });
  expect(now()).toEqual([10, "elastic", bounceOf(0), 368]);
  bar({ cornerRadius: 10, motion: "elastic", elasticity: 100 });
  expect(now()).toEqual([10, "elastic", bounceOf(100), 368]);
  bar({ cornerRadius: 10, mode: "full", motion: "elastic", elasticity: 100 });
  expect(now()).toEqual([14, "elastic", bounceOf(100), 368]);
  updateLook((l) => setLook(l, "width", "wide"));
  expect(now()).toEqual([14, "elastic", bounceOf(100), 436]);
  bar();
  config.panels = {};
});

test("an earlier build's look in each panel is read once into the one look; the next write leaves nothing of it", () => {
  // This user's config.json.
  config.panels = { quick: { look: { opacity: 60 } } } as unknown as typeof config.panels;
  // An opacity of its own now, with the bar's material.
  for (const id of PANEL_IDS) expect(panelLook(id)).toMatchObject({ solid: false, opacity: 0.6 });
  expect(sharedLook().opacity).toBe(60);
  expect(panelOptions("quick")).toEqual(defaultOptions("quick"));
  updatePanel("home", (o) => setValue("home", o, "lines", 3));
  expect(config.panels).toEqual({ [LOOK_KEY]: { opacity: 60, transparency: "custom" }, home: { values: { lines: 3 } } });
  updateLook((l) => setLook(l, "material", "solid"));
  for (const id of PANEL_IDS) expect(panelLook(id)).toMatchObject({ solid: true, opacity: 0.6 });
  // Each value from the first panel (in PANEL_IDS order) that has it; a width in px a share of that panel's.
  config.panels = {
    disks: { look: { radius: 2, accent: "custom" } },
    processor: { look: { width: "custom", customWidth: 400, radius: 6 }, values: { programs: 4 } },
    home: { look: { radius: 20, textScale: 115, junk: 1 } },
  } as unknown as typeof config.panels;
  expect(sharedLook()).toEqual({ ...defaultLook(), width: "custom", widthScale: 110, corners: "custom", radius: 20, textScale: 115, accent: "custom" });
  expect(panelValues("processor").programs).toBe(4);
  resetPanel("disks");
  expect(config.panels).toEqual({ [LOOK_KEY]: { width: "custom", widthScale: 110, corners: "custom", radius: 20, textScale: 115, accent: "custom", transparency: "bar" }, processor: { values: { programs: 4 } } });
  // A look of its own stored: the panels' old ones are not read.
  config.panels = { [LOOK_KEY]: { textScale: 90 }, quick: { look: { opacity: 60 } } } as unknown as typeof config.panels;
  expect(sharedLook()).toEqual({ ...defaultLook(), textScale: 90 });
  config.panels = {};
});

test("a look stored before opacity was its own: the opacity kept is drawn, a translucent material is the plain fill at it, a solid one stays opaque", () => {
  // His config.json.
  config.panels = { [LOOK_KEY]: { corners: "custom", radius: 10, opacity: 30, animation: "elastic" } } as unknown as typeof config.panels;
  expect(surfaceLook()).toMatchObject({ solid: false, opacity: 0.3, radius: 10, motion: "elastic" });
  config.panels = { [LOOK_KEY]: { material: "custom", opacity: 45 } } as unknown as typeof config.panels;
  expect(surfaceLook()).toMatchObject({ solid: true, opacity: 0.45 });
  config.panels = { [LOOK_KEY]: { material: "solid", opacity: 45 } } as unknown as typeof config.panels;
  expect(surfaceLook()).toMatchObject({ solid: true, opacity: 1 });
  config.panels = { [LOOK_KEY]: { material: "bar" } } as unknown as typeof config.panels;
  expect(surfaceLook()).toMatchObject({ solid: false, opacity: null });
  // Once written, read as it is: back to the bar's, the own value kept for the next time.
  config.panels = { [LOOK_KEY]: { opacity: 45, transparency: "bar" } } as unknown as typeof config.panels;
  expect(surfaceLook().opacity).toBeNull();
  expect(sharedLook().opacity).toBe(45);
  config.panels = {};
});

test("holdShown: each hold only while its block shows, following saved changes", () => {
  config.panels = {};
  const held: Record<string, number> = { usage: 0, programs: 0 };
  const hold = (name: string) => () => {
    held[name]!++;
    return () => held[name]!--;
  };
  const release = holdShown("processor", "blocks", { usage: hold("usage"), programs: hold("programs") });
  expect(held).toEqual({ usage: 1, programs: 1 });
  updatePanel("processor", (o) => setItemShown("processor", o, "blocks", "programs", false));
  expect(held).toEqual({ usage: 1, programs: 0 });
  updatePanel("processor", (o) => setItemShown("processor", o, "blocks", "usage", false));
  expect(held).toEqual({ usage: 0, programs: 0 });
  resetPanel("processor");
  expect(held).toEqual({ usage: 1, programs: 1 });
  release();
  expect(held).toEqual({ usage: 0, programs: 0 });
  // Let go: later changes take nothing.
  updatePanel("processor", (o) => setItemShown("processor", o, "blocks", "programs", false));
  expect(held).toEqual({ usage: 0, programs: 0 });
  config.panels = {};
});

test("disks: the drives shown and the summary over them only", () => {
  const GB = 1024 ** 3;
  const drive = (letter: string, kind: DiskEntry["kind"], free: number, total: number, state: DiskEntry["state"] = "ready"): DiskEntry => ({ root: `${letter}\\`, letter, kind, label: "", free: free * GB, total: total * GB, system: false, state });
  const list = [drive("C:", "fixed", 100, 500), drive("D:", "fixed", 50, 1000), drive("F:", "fixed", 0, 0, "reading"), drive("E:", "removable", 20, 60)];
  let o = defaultOptions("disks");
  expect(drivesShown(list, o).map((d) => d.letter)).toEqual(["C:", "D:", "E:", "F:"]);
  expect(drivesSummary(drivesShown(list, o))).toEqual({ free: 150 * GB, total: 1500 * GB });
  o = moveItem("disks", setItemShown("disks", o, "drives", "C:", false), "drives", "E:", "D:");
  expect(drivesShown(list, o).map((d) => d.letter)).toEqual(["E:", "D:", "F:"]);
  expect(drivesSummary(drivesShown(list, o))).toEqual({ free: 50 * GB, total: 1000 * GB });
  // The internal drives' block off: none of them shown, no summary of them.
  o = setItemShown("disks", o, "blocks", "fixed", false);
  expect(drivesShown(list, o).map((d) => d.letter)).toEqual(["E:"]);
  expect(drivesSummary(drivesShown(list, o))).toBeNull();
});

test("every option has its name in both languages", () => {
  const has = (root: unknown, key: string) => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], root) !== undefined;
  const keys: string[] = [];
  for (const id of PANEL_IDS) {
    keys.push(`panels.options.panel.${id}`);
    for (const [list, s] of Object.entries(listSpecs(id))) {
      if (id === "disks" && list === "drives") {
        keys.push(`panels.options.list.${id}.${list}`);
        continue;
      }
      keys.push(`panels.options.list.${id}.${list}`);
      for (const item of s.items) keys.push(`panels.options.item.${id}.${list}.${item}`);
    }
    for (const [key, s] of Object.entries(valueSpecs(id))) {
      keys.push(`panels.options.value.${id}.${key}`);
      if (s.kind === "choice") for (const o of s.options) keys.push(`panels.options.choice.${id}.${key}.${o}`);
    }
  }
  // The drop's are named on the settings' Effects page.
  for (const [key, s] of Object.entries(lookSpecs()).filter(([key]) => !(DROP_KEYS as readonly string[]).includes(key))) {
    keys.push(`panels.options.look.${key}`);
    if (s.kind === "choice") for (const o of s.options) keys.push(`panels.options.lookChoice.${key}.${o}`);
  }
  expect(keys.filter((k) => !has(ptBR, k))).toEqual([]);
  expect(keys.filter((k) => !has(enUS, k))).toEqual([]);
});
