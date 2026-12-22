import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The dock's height with this config file, read in a process of its own with a sandbox APPDATA. */
function heightWith(config: Record<string, unknown>) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-height-"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ widgets: [], bottomMargin: 8, ...config }));
    const code = `import { ui } from "./src/theme.ts"; console.log(ui.dock.height); process.exit(0);`;
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    return Number(new TextDecoder().decode(result.stdout));
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("a floating dock is as tall as its height setting says, whether or not it reserves its space", () => {
  expect(heightWith({ version: 2, mode: "floating", barHeight: 48, reserveSpace: true })).toBe(48);
  expect(heightWith({ version: 2, mode: "floating", barHeight: 48, reserveSpace: false })).toBe(48);
}, 30_000);

test("a dock set up when the height held its margins keeps its size", () => {
  expect(heightWith({ version: 1, mode: "floating", barHeight: 64, reserveSpace: true })).toBe(48);
}, 30_000);
