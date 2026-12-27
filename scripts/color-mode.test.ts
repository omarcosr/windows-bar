import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA holding `config` (none when undefined). */
function run<T>(code: string, config?: Record<string, unknown>): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-mode-"));
  try {
    if (config) {
      mkdirSync(join(appData, "windows-bar"));
      writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ widgets: [], ...config }));
    }
    const result = Bun.spawnSync([process.execPath, "-e", `${code}\nprocess.exit(0);`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    const text = new TextDecoder().decode(result.stdout);
    if (!text.trim()) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(text) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

/** WCAG contrast of `fg` over `bg` (each "#rrggbb", "rgb()" or "rgba()"), translucent colours laid over what is under them first. */
const CONTRAST = `
const parse = (c) => {
  if (c.startsWith("#")) return [...c.slice(1, 7).match(/../g).map((h) => parseInt(h, 16)), c.length > 7 ? parseInt(c.slice(7, 9), 16) / 255 : 1];
  const v = c.match(/[\\d.]+/g).map(Number);
  return [v[0], v[1], v[2], v[3] ?? 1];
};
const over = (top, under) => { const [r, g, b, a] = parse(top); const [R, G, B] = parse(under); return \`rgb(\${[r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)].map(Math.round).join(",")})\`; };
const lum = (c) => { const [r, g, b] = parse(c).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (fg, bg) => { const s = over(fg, bg); const [a, b] = [lum(s), lum(bg)].sort((x, y) => y - x); return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100; };
/** The colour at a gradient's stop, "linear-gradient(..., #rrggbb ...)": its first or last colour. */
const stop = (g, last) => { const all = g.match(/#[0-9a-f]{6}/gi); return last ? all.at(-1) : all[0]; };
`;

test("an old config without a mode follows Windows; the first frame is in the mode asked for", () => {
  const code = `
    import { config } from "./src/config.ts";
    import { modeShown, wantsLight } from "./src/theme.ts";
    console.log(JSON.stringify({ mode: config.colorMode, shown: modeShown.light, wanted: wantsLight() }));`;
  const old = run<{ mode: string; shown: boolean; wanted: boolean }>(code, { material: "ice" });
  expect(old.mode).toBe("system");
  expect(old.shown).toBe(old.wanted);
  expect(run<{ shown: boolean }>(code, { colorMode: "light" }).shown).toBe(true);
  expect(run<{ shown: boolean }>(code, { colorMode: "dark" }).shown).toBe(false);
}, 30_000);

test("the mode: Settings' choice, else Windows'; smoke and black pearl stay dark, pearl white", () => {
  const r = run<{ wants: boolean[]; materials: Record<string, boolean[]> }>(`
    import { lightMaterial, wantsLight } from "./src/theme.ts";
    const wants = [["system", false], ["system", true], ["light", false], ["dark", true]].map(([m, s]) => wantsLight(m, s));
    const materials = Object.fromEntries(["default", "crystal", "ice", "light", "smoke", "pearl", "pearlDark"].map((m) => [m, [lightMaterial(m, false), lightMaterial(m, true)]]));
    console.log(JSON.stringify({ wants, materials }));`);
  expect(r.wants).toEqual([false, true, true, false]);
  expect(r.materials).toEqual({
    default: [false, true],
    crystal: [false, true],
    ice: [false, true],
    light: [false, true],
    smoke: [false, false],
    pearl: [true, true],
    pearlDark: [false, false],
  });
}, 30_000);

test("a bar painted in the app's colour is written on in what reads on that colour, in either mode", () => {
  const r = run<Record<string, boolean>>(`
    import { barTheme } from "./src/menu/popup.ts";
    import { modeShown, onWhite } from "./src/theme.ts";
    import { setDarkCards } from "./src/widgets/form.ts";
    const out = {};
    for (const light of [false, true]) {
      modeShown.light = light;
      for (const paper of [null, "light", "dark"]) { barTheme(paper); out[(light ? "light" : "dark") + ":" + paper] = onWhite(); }
      setDarkCards(true);
      out[(light ? "light" : "dark") + ":cards"] = onWhite();
    }
    console.log(JSON.stringify(out));`);
  expect(r).toEqual({
    "dark:null": false,
    "dark:light": true,
    "dark:dark": false,
    "dark:cards": false,
    "light:null": true,
    "light:light": true,
    "light:dark": false,
    "light:cards": false,
  });
}, 30_000);

test("on the light bar and its popups text reads at 4.5:1 and marks at 3:1, in every material that takes the mode", () => {
  const r = run<Record<string, Record<string, number | string>>>(`
    ${CONTRAST}
    import { config } from "./src/config.ts";
    import { barTheme, popupSurface } from "./src/menu/popup.ts";
    import { accentMark, dockBackground, modeShown, ui } from "./src/theme.ts";
    import { taskbarPrefs } from "./src/services/taskbar-prefs.ts";
    taskbarPrefs.accent = "#4cc2ff";
    const out = {};
    for (const material of ["default", "crystal", "ice", "light"]) {
      config.material = material;
      modeShown.light = true;
      barTheme();
      const bar = dockBackground(1);
      const tile = over(ui.tile.background, bar);
      const popup = popupSurface({}).background;
      out[material] = {
        bar,
        textOnBar: contrast(ui.text, bar),
        textOnTile: contrast(ui.text, tile),
        mutedOnTile: contrast(over(ui.muted, tile), tile),
        hoverOnTile: contrast(over(ui.tile.hover, bar), tile),
        mark: contrast(accentMark(), tile),
        green: contrast(ui.green, tile),
        red: contrast(ui.red, tile),
        popupTop: contrast(ui.text, stop(popup, false)),
        popupBottom: contrast(ui.text, stop(popup, true)),
        popupMuted: contrast(over(ui.muted, stop(popup, true)), stop(popup, true)),
      };
    }
    config.material = "default";
    modeShown.light = false;
    barTheme();
    out.dark = { bar: dockBackground(1), text: ui.text };
    config.material = "smoke";
    modeShown.light = true;
    barTheme();
    out.smoke = { text: ui.text, popup: popupSurface({}).background };
    console.log(JSON.stringify(out));`);
  for (const material of ["default", "crystal", "ice", "light"]) {
    const m = r[material]!;
    for (const key of ["textOnBar", "textOnTile", "mutedOnTile", "green", "red", "popupTop", "popupBottom", "popupMuted"]) expect([material, key, (m[key] as number) >= 4.5]).toEqual([material, key, true]);
    expect([material, "mark", (m.mark as number) >= 3]).toEqual([material, "mark", true]);
    // A hover shows on a tile.
    expect(m.hoverOnTile as number).toBeGreaterThan(1.03);
  }
  // Dark mode keeps lumabar's bar; smoke stays dark in light mode.
  expect(r.dark).toEqual({ bar: "rgb(12,12,14)", text: "#f5f5f7" });
  expect(r.smoke!.text).toBe("#f5f5f7");
  expect(r.smoke!.popup).not.toMatch(/#(e|f)/i);
}, 30_000);

test("light glass stays light enough for ink over any wallpaper, and over a black app", () => {
  const r = run<Record<string, number>>(`
    ${CONTRAST}
    import { glassPresets } from "./src/config.ts";
    import { buildScene, raster } from "./src/glass/crystal.ts";
    import { glassOf, glassOverApps, glassUi } from "./src/glass/state.ts";
    import { config } from "./src/config.ts";
    import { modeShown } from "./src/theme.ts";
    const walls = { black: [0, 0, 0], white: [255, 255, 255], red: [200, 20, 30], navy: [10, 20, 90] };
    const body = { x: 40, y: 20, w: 120, h: 40, r: 14 };
    const out = {};
    for (const material of ["crystal", "ice", "light"]) {
      for (const [name, rgb] of Object.entries(walls)) {
        const wall = raster(200, 80);
        for (let i = 0; i < wall.data.length; i += 4) wall.data.set([...rgb, 255], i);
        const glass = glassOf(material, glassPresets[material], true);
        const { shown } = buildScene(wall, { bodies: [body], glass, scale: 1 });
        const i = (45 * 200 + 100) * 4;
        out[material + ":" + name] = contrast("#161a2b", \`rgb(\${shown.data[i]},\${shown.data[i + 1]},\${shown.data[i + 2]})\`);
      }
      config.material = material;
      modeShown.light = true;
      glassUi.tone = [10, 20, 90];
      out[material + ":overBlackApp"] = contrast("#161a2b", over(glassOverApps(config.opacity), "#000000"));
    }
    console.log(JSON.stringify(out));`);
  for (const [at, value] of Object.entries(r)) expect([at, value >= 4.5]).toEqual([at, true]);
}, 30_000);

test("the dark mode tile: on with Windows and the apps both dark, off otherwise; Custom is told apart", () => {
  const r = run<unknown[]>(`
    import { themeState } from "./src/services/actions-state.ts";
    console.log(JSON.stringify([[false, false], [true, true], [true, false], [false, true]].map(([appsLight, systemLight]) => themeState({ appsLight, systemLight }))));`);
  expect(r).toEqual([
    { lightTheme: false, mixedTheme: false },
    { lightTheme: true, mixedTheme: false },
    { lightTheme: true, mixedTheme: true },
    { lightTheme: true, mixedTheme: true },
  ]);
}, 30_000);
