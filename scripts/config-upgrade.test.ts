import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The height setting and the dock's height with this config file, read in a process of its own with a sandbox APPDATA. */
function loadWith(config: Record<string, unknown>) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-upgrade-"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ widgets: [], ...config }));
    const code = `import { config } from "./src/config.ts"; import { ui } from "./src/theme.ts"; console.log(JSON.stringify({ barHeight: config.barHeight, height: ui.dock.height })); process.exit(0);`;
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    return JSON.parse(new TextDecoder().decode(result.stdout)) as { barHeight: number; height: number };
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("a 0.10.0 dock whose margins took its whole height keeps a height of its own, the smallest one", () => {
  const loaded = loadWith({ version: 1, mode: "floating", reserveSpace: true, barHeight: 48, bottomMargin: 24 });
  // 0 is "Windows taskbar height".
  expect(loaded.barHeight).not.toBe(0);
  expect(loaded.height).toBe(40);
}, 30_000);
