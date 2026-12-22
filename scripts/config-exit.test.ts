import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("a setting changed just before the dock quits is saved", () => {
  // A process of its own, with its config in a sandbox APPDATA.
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-config-"));
  try {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `
        import { config, saveConfig } from "./src/config.ts";
        import { exitApp } from "./src/services/exit.ts";
        config.barHeight = 61;
        saveConfig();
        exitApp(0);
        `,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(JSON.parse(readFileSync(join(appData, "windows-bar", "config.json"), "utf8")).barHeight).toBe(61);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 20_000);
