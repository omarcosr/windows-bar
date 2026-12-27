import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-light-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("on glass an icon at the top of the wave stays inside its plate, clear of the mark", () => {
  const cases = run<{ at: (string | number)[]; icon: number; plate: number }[]>(`
    import { config } from "./src/config.ts";
    import { ui } from "./src/theme.ts";
    import { dockMetrics, peakSize } from "./src/widgets/magnify.ts";
    Object.assign(config, { hoverEffect: "wave", mode: "floating", reserveSpace: true });
    const cases = [];
    for (const material of ["light", "crystal"]) for (let height = 40; height <= 80; height += 2) for (const scale of [70, 100, 115, 130]) for (const intensity of [25, 100, 200]) {
      Object.assign(config, { material, barHeight: height, iconScale: scale, hoverIntensity: intensity });
      cases.push({ at: [material, height, scale, intensity], icon: peakSize(dockMetrics()), plate: ui.tile.height + 2 * ui.app.plateOut });
    }
    console.log(JSON.stringify(cases));
    process.exit(0);`);
  expect(cases.length).toBe(504);
  // The mark is 3 px high, on the plate's 1 px border; the icon is centred, so as much is left above.
  expect(cases.filter((c) => (c.plate - c.icon) / 2 <= 4)).toEqual([]);
}, 30_000);

test("on glass only Lift moves the icon off the middle of its plate, as it lifts it everywhere", () => {
  const moves = run<Record<string, string>>(`
    import { config } from "./src/config.ts";
    import { hoverEffects, iconHover } from "./src/widgets/ui.tsx";
    config.material = "crystal";
    const moves = {};
    for (const { value } of hoverEffects) {
      config.hoverEffect = value;
      moves[value] = String(iconHover({ magnified: true, plate: true }).hover?.transform ?? "");
    }
    console.log(JSON.stringify(moves));
    process.exit(0);`);
  expect(moves.zoom).toContain("scale");
  expect(moves.lift).toContain("translate");
  expect(Object.entries(moves).filter(([effect, m]) => effect !== "lift" && /translate/.test(m))).toEqual([]);
}, 30_000);

test("plates side by side on glass keep a gap, and stay inside the bar", () => {
  const cases = run<{ at: number[]; gap: number; plate: number }[]>(`
    import { config } from "./src/config.ts";
    import { ui } from "./src/theme.ts";
    Object.assign(config, { material: "crystal", mode: "floating" });
    const cases = [];
    for (let height = 40; height <= 80; height += 2) for (const scale of [70, 100, 115, 130]) {
      Object.assign(config, { barHeight: height, iconScale: scale });
      cases.push({ at: [height, scale], gap: ui.app.slot - ui.app.plate, plate: ui.app.plate });
    }
    console.log(JSON.stringify(cases));
    process.exit(0);`);
  expect(cases.length).toBe(84);
  expect(cases.filter((c) => c.gap < 2 || c.plate > c.at[0]! - 4)).toEqual([]);
}, 30_000);

test("in a wave each icon is drawn at exactly its bitmap's size wherever the pointer rests, so it stays sharp", () => {
  const cases = run<{ at: number[]; drawn: number; bitmap: number }[]>(`
    import { config } from "./src/config.ts";
    import { dockMetrics, magnifyBitmap, magnifyRowProps, magnifyStyles } from "./src/widgets/magnify.ts";
    Object.assign(config, { material: "crystal", hoverEffect: "wave", motion: "elastic", hoverIntensity: 100 });
    const cases = [];
    for (const [height, scale] of [[48, 100], [48, 115], [64, 100]]) {
      Object.assign(config, { barHeight: height, iconScale: scale });
      const m = dockMetrics();
      const row = magnifyRowProps("dock", () => ({ count: 5, slot: m.slot, inset: 0, anchor: 0 }));
      for (let x = 0; x < 5 * m.slot; x += 7) {
        row.onPointerMove({ x, y: 0 });
        for (let i = 0; i < 5; i++) {
          const { size, scale: k } = magnifyStyles("dock", i, m);
          cases.push({ at: [height, scale, x, i], drawn: size * k, bitmap: magnifyBitmap("dock", i, m) });
        }
      }
    }
    console.log(JSON.stringify(cases));
    process.exit(0);`);
  expect(cases.some((c) => c.drawn > 30)).toBe(true);
  expect(cases.filter((c) => Math.abs(c.drawn - c.bitmap) > 0.001)).toEqual([]);
}, 30_000);

test("apps take the same room whatever the bar is made of", () => {
  const sizes = run<Record<string, number[]>>(`
    import { config } from "./src/config.ts";
    import { ui } from "./src/theme.ts";
    const sizes = {};
    for (const material of ["default", "pearl", "pearlDark", "light", "crystal", "ice", "smoke"]) {
      Object.assign(config, { material, barHeight: 48, iconScale: 115 });
      sizes[material] = [ui.dock.height, ui.app.icon, ui.app.slot, ui.app.plate];
    }
    console.log(JSON.stringify(sizes));
    process.exit(0);`);
  for (const size of Object.values(sizes)) expect(size).toEqual(sizes.crystal!);
}, 30_000);

test("text and marks read on the full bar in any app's colour", () => {
  const cases = run<{ at: string; text: number }[]>(`
    import { barTheme } from "./src/menu/popup.ts";
    import { takesInk, ui } from "./src/theme.ts";
    const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const light = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const cases = [];
    for (const back of [[255, 255, 255], [240, 240, 240], [204, 204, 204], [255, 214, 10], [128, 128, 128], [0, 120, 212], [30, 30, 30], [0, 0, 0]]) {
      barTheme(takesInk(\`rgb(\${back})\`) ? "light" : "dark");
      const text = ui.text.match(/[0-9a-f]{2}/gi).map((v) => parseInt(v, 16));
      cases.push({ at: String(back), text: contrast(light(text), light(back)) });
    }
    console.log(JSON.stringify(cases));
    process.exit(0);`);
  expect(cases.filter((c) => c.text < 3.9)).toEqual([]);
}, 30_000);

test("the pointer adds no light of its own to the app in front, which has one", () => {
  const lit = run<Record<string, number>>(`
    import { config } from "./src/config.ts";
    import { desktop } from "./src/services/windows.ts";
    import { PointerLight, pointerLightProps, pointerOnApp } from "./src/widgets/lights.tsx";
    Object.assign(config, { material: "light", hoverEffect: "wave", appLight: true, pointerLight: true });
    const light = () => PointerLight().props.style.opacity;
    pointerLightProps().onPointerMove({ x: 100, y: 10 });
    pointerOnApp("a", true);
    desktop.apps = ["a", "b"].map((key) => ({ key, windows: [] }));
    desktop.activeKey = "";
    const lit = { noneInFront: light() };
    desktop.activeKey = "a";
    lit.onTheAppInFront = light();
    desktop.activeKey = "b";
    lit.onAnotherApp = light();
    console.log(JSON.stringify(lit));
    process.exit(0);`);
  expect(lit).toEqual({ noneInFront: 1, onTheAppInFront: 0, onAnotherApp: 1 });
}, 30_000);

test("with Windows' flashing off, an app in front asking for attention keeps its light and the pointer gives way", () => {
  const lit = run<Record<string, number>>(`
    import { config } from "./src/config.ts";
    import { desktop } from "./src/services/windows.ts";
    import { taskbarPrefs } from "./src/services/taskbar-prefs.ts";
    import { PointerLight, pointerLightProps, pointerOnApp } from "./src/widgets/lights.tsx";
    Object.assign(config, { material: "light", hoverEffect: "wave", appLight: true, pointerLight: true });
    const light = () => PointerLight().props.style.opacity;
    pointerLightProps().onPointerMove({ x: 100, y: 10 });
    pointerOnApp("a", true);
    desktop.apps = [{ key: "a", windows: [{ hwnd: 7 }] }];
    desktop.activeKey = "a";
    desktop.flashing = [7];
    taskbarPrefs.flashing = true;
    const lit = { flashingShown: light() };
    taskbarPrefs.flashing = false;
    lit.flashingOff = light();
    console.log(JSON.stringify(lit));
    process.exit(0);`);
  // Shown, the attention plate replaces the app's light, so the pointer keeps its own.
  expect(lit).toEqual({ flashingShown: 1, flashingOff: 0 });
}, 30_000);
