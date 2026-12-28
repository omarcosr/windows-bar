import { afterAll, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The bar's opacity applies to every material now. A config of an earlier version keeps the bar it
 * drew: compared with the rules before that (RELEASED's theme.ts, glass/state.ts and the dock's choice
 * of background, run from a copy of it) in every material, mode, acrylic and reserved space.
 */

const repo = fileURLToPath(new URL("..", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "windowsbar-opacity-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The last commit whose bar drew its opacity only in some materials. */
const RELEASED = "55e6fd4";
/** Its sources beside this repo's node_modules. */
const released = join(scratch, "released");
mkdirSync(released);
execSync(`git archive ${RELEASED} -o "${join(scratch, "head.tar")}" src package.json tsconfig.json`, { cwd: repo });
execSync(`tar -xf "${join(scratch, "head.tar")}" -C "${released}"`);
symlinkSync(join(repo, "node_modules"), join(released, "node_modules"), "junction");

/** What `code` logs as JSON, run in `cwd` with its own APPDATA holding `config` (none when undefined). */
function run<T>(cwd: string, code: string, config?: Record<string, unknown>, appData = mkdtempSync(join(scratch, "appdata-"))): T {
  if (config) {
    mkdirSync(join(appData, "windows-bar"), { recursive: true });
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ widgets: [], ...config }));
  }
  const result = Bun.spawnSync([process.execPath, "-e", `${code}\nprocess.exit(0);`], { cwd, env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  const text = new TextDecoder().decode(result.stdout);
  if (!text.trim()) throw new Error(new TextDecoder().decode(result.stderr));
  return JSON.parse(text) as T;
}

/** Every material, mode, acrylic and reserved space; the full bar in the app's colour too (an app in front, whose colour the strip and the full bar take); stored opacities. Code, run where it is read. */
const SETUPS = `["default", "pearl", "pearlDark", "light", "crystal", "ice", "smoke"].flatMap((material) =>
  ["floating", "full"].flatMap((mode) => [true, false].flatMap((acrylic) => [true, false].flatMap((reserveSpace) =>
    [false, true].flatMap((fullFollowsApp) => [0, 0.3, 0.85, 1].map((opacity) => ({ material, mode, acrylic, reserveSpace, fullFollowsApp, opacity, colorMode: "dark" })))))))`;

/**
 * The bar's background and the opacity of its glass picture, by the dock's choice: the plain full bar
 * in the app's colour is that colour; glass with a picture of its own (the wallpaper made glass, or
 * the strip's colour) draws no background; glass over apps its colour, pearl its own; the plain bar
 * its colour, over its acrylic or not. Colours as "r,g,b,a".
 */
const FILLS = (newer: boolean) => `
  const rgba = (c) => { if (c.startsWith("#")) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)).concat(1).join(","); const v = c.match(/[\\d.]+/g).map(Number); return [v[0], v[1], v[2], Math.round((v[3] ?? 1) * 1000) / 1000].join(","); };
  const glass = glassBar(), pearl = pearlBar(), reserve = reservesSpace(), follows = followsAppColor();
  const dockStrip = reserve && config.mode !== "full" && config.stripFollowsApp;
  const own = glass && reserve && (follows || config.glassWallpaper || pearl);
  const blur = ${newer ? "barBlurs()" : "config.acrylic && (!dockStrip || (glass && !follows))"};
  const tinted = config.mode === "full" && reserve && follows && !glass;
  const opacity = ${newer ? "barOpacity(blur)" : "config.opacity"};
  const background = tinted ? "painted" : own ? "none" : rgba(glass ? (pearl ? pearlOverApps(blur${newer ? ", opacity" : ""}) : glassOverApps(opacity)) : blur ? acrylicTint(config.opacity) : dockBackground(config.opacity));
  const picture = glass ? ${newer ? "glassPictureOpacity(blur)" : "1"} : null;
`;

test("an earlier config draws the same bar after the update, in every material, mode, acrylic and reserved space", () => {
  const was = run<string[]>(
    released,
    `
    import { config, glassBar, pearlBar, reservesSpace, followsAppColor } from "./src/config.ts";
    import { acrylicTint, dockBackground } from "./src/theme.ts";
    import { glassOverApps, pearlOverApps } from "./src/glass/state.ts";
    const out = [];
    for (const setup of ${SETUPS}) {
      Object.assign(config, setup);
      ${FILLS(false)}
      out.push(JSON.stringify({ setup, background, picture }));
    }
    console.log(JSON.stringify(out));`,
  );
  const now = run<string[]>(
    repo,
    `
    const { config, glassBar, pearlBar, reservesSpace, followsAppColor, ...upgrade } = await import("./src/config.ts");
    const { acrylicTint, dockBackground, modeShown } = await import("./src/theme.ts");
    const { glassOverApps, pearlOverApps } = await import("./src/glass/state.ts");
    const popup = await import("./src/menu/popup.ts");
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { barBlurs, barOpacity } = popup;
    const glassPictureOpacity = popup.glassPictureOpacity ?? barOpacity;
    // An earlier config's opacity, as it is read (none before this was fixed).
    const keep = upgrade.keepDrawnOpacity ?? (() => {});
    taskbarPrefs.transparency = true;
    modeShown.light = false;
    const out = [];
    for (const setup of ${SETUPS}) {
      Object.assign(config, setup);
      keep();
      ${FILLS(true)}
      out.push(JSON.stringify({ setup, background, picture }));
    }
    console.log(JSON.stringify(out));`,
  );
  expect(was.length).toBe(448);
  const differ = was.map((w, i) => ({ was: w, now: now[i] })).filter((c) => c.was !== c.now);
  expect(differ).toEqual([]);
}, 120_000);

test("read once: the version is written back, a second start changes nothing, and the slider is honoured after", async () => {
  const appData = mkdtempSync(join(scratch, "appdata-"));
  const read = `
    const { config } = await import("./src/config.ts");
    await new Promise((r) => setTimeout(r, 600));
    console.log(JSON.stringify({ opacity: config.opacity }));`;
  // The user's bar: light, full, its opacity stored but drawn opaque.
  const first = run<{ opacity: number }>(repo, read, { version: 2, material: "light", mode: "full", acrylic: true, opacity: 0.85 }, appData);
  expect(first.opacity).toBe(1);
  const file = () => JSON.parse(readFileSync(join(appData, "windows-bar", "config.json"), "utf8"));
  expect(file().version).toBe(3);
  expect(run<{ opacity: number }>(repo, read, undefined, appData).opacity).toBe(1);
  // Set after the update, it holds.
  writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ ...file(), opacity: 0.4 }));
  expect(run<{ opacity: number }>(repo, read, undefined, appData).opacity).toBe(0.4);
  // Glass over apps keeps what its floor drew; a missing or hand-edited version counts as an earlier one.
  expect(run<{ opacity: number }>(repo, read, { version: 2, material: "crystal", reserveSpace: false, opacity: 0.3 }).opacity).toBe(0.7);
  expect(run<{ opacity: number }>(repo, read, { material: "pearl", opacity: 0 }).opacity).toBe(1);
  expect(run<{ opacity: number }>(repo, read, { version: "x", material: "smoke", opacity: 0.2 }).opacity).toBe(1);
  // The plain bar drew it already.
  expect(run<{ opacity: number }>(repo, read, { version: 2, material: "default", opacity: 0.3 }).opacity).toBe(0.3);
}, 120_000);

test("a config written now still opens in the released version", () => {
  const opened = run<{ material: string; opacity: number }>(
    released,
    `
    const { config } = await import("./src/config.ts");
    console.log(JSON.stringify({ material: config.material, opacity: config.opacity }));`,
    { version: 3, material: "light", opacity: 0.5 },
  );
  expect(opened).toEqual({ material: "light", opacity: 0.5 });
}, 60_000);
