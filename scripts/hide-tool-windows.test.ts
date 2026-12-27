import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, shouldListWindowStyle } from "../src/native/window-filter";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function runWithConfig(saved: Record<string, unknown> | null, code: string) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-htw-"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    if (saved) writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify(saved));
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: repoRoot,
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    if (result.exitCode !== 0) {
      throw new Error(new TextDecoder().decode(result.stderr) || `exit ${result.exitCode}`);
    }
    return JSON.parse(new TextDecoder().decode(result.stdout));
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("shouldListWindowStyle applies hideToolWindows only to WS_EX_TOOLWINDOW", () => {
  // Normal top-level window
  expect(shouldListWindowStyle(0, false, false)).toBe(true);
  expect(shouldListWindowStyle(0, false, true)).toBe(true);
  // Pure tool window
  expect(shouldListWindowStyle(WS_EX_TOOLWINDOW, false, false)).toBe(false);
  expect(shouldListWindowStyle(WS_EX_TOOLWINDOW, false, true)).toBe(false);
  // Raycast-like helper: TOOLWINDOW + NOACTIVATE + APPWINDOW
  const raycast = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_APPWINDOW;
  expect(shouldListWindowStyle(raycast, false, false)).toBe(true);
  expect(shouldListWindowStyle(raycast, false, true)).toBe(false);
  // TOOLWINDOW + APPWINDOW
  expect(shouldListWindowStyle(WS_EX_TOOLWINDOW | WS_EX_APPWINDOW, false, false)).toBe(true);
  expect(shouldListWindowStyle(WS_EX_TOOLWINDOW | WS_EX_APPWINDOW, false, true)).toBe(false);
  // NOACTIVATE + APPWINDOW (not a tool window)
  expect(shouldListWindowStyle(WS_EX_NOACTIVATE | WS_EX_APPWINDOW, false, true)).toBe(true);
  // Owned windows
  expect(shouldListWindowStyle(0, true, false)).toBe(false);
  expect(shouldListWindowStyle(WS_EX_APPWINDOW, true, true)).toBe(true);
  expect(shouldListWindowStyle(WS_EX_TOOLWINDOW | WS_EX_APPWINDOW, true, true)).toBe(false);
});

test("defaultConfig keeps hideToolWindows false and sanitizes non-boolean saved values", () => {
  const defaults = runWithConfig(
    null,
    `import { defaultConfig } from "./src/config.ts";
     console.log(JSON.stringify({ hideToolWindows: defaultConfig().hideToolWindows }));
     process.exit(0);`,
  );
  expect(defaults.hideToolWindows).toBe(false);

  const sanitized = runWithConfig(
    { version: 2, hideToolWindows: "false" },
    `import { config } from "./src/config.ts";
     console.log(JSON.stringify({ hideToolWindows: config.hideToolWindows }));
     process.exit(0);`,
  );
  expect(sanitized.hideToolWindows).toBe(false);

  const enabled = runWithConfig(
    { version: 2, hideToolWindows: true },
    `import { config } from "./src/config.ts";
     console.log(JSON.stringify({ hideToolWindows: config.hideToolWindows }));
     process.exit(0);`,
  );
  expect(enabled.hideToolWindows).toBe(true);
}, 30_000);

test("windowsPoller relists on hideToolWindows toggle and keeps normal empty-title windows", () => {
  const data = runWithConfig(
    { version: 2, hideToolWindows: false, widgets: [] },
    `import { mock } from "bun:test";
     const actual = await import("./src/native/win32.ts");
     let listCalls = 0;
     let emitEmptyTitles = false;
     mock.module("./src/native/win32.ts", () => ({
       ...actual,
       listTaskbarWindows: () => {
         listCalls++;
         if (emitEmptyTitles) return [];
         return [
           { hwnd: 1, title: "Normal App", pid: 100, exe: "C:\\\\normal.exe", minimized: false },
           { hwnd: 2, title: "Tool Helper", pid: 200, exe: "C:\\\\tool.exe", minimized: false },
         ];
       },
       isWindowVisible: (h) => h === 1 || h === 2,
       cloakedOff: () => false,
       isMinimized: () => false,
       isToolWindow: (h) => h === 2,
     }));
     const { config, saveConfig } = await import("./src/config.ts");
     const { desktop, refreshWindows, windowsPoller } = await import("./src/services/windows.ts");
     const release = windowsPoller.acquire();
     // Let initial async shell-worker lookups (descriptions/windowIds) settle before testing config saves.
     await new Promise((r) => setTimeout(r, 150));
     const beforeUnrelated = listCalls;
     config.opacity = 0.5;
     saveConfig();
     await new Promise((r) => setTimeout(r, 60));
     const afterUnrelated = listCalls;
     // Both windows transiently lose their titles when hideToolWindows flips false -> true.
     emitEmptyTitles = true;
     config.hideToolWindows = true;
     saveConfig();
     await new Promise((r) => setTimeout(r, 60));
     const afterToggle = listCalls;
     const keysAfterToggle = desktop.apps.map((a) => a.key);
     release();
     console.log(JSON.stringify({ beforeUnrelated, afterUnrelated, afterToggle, keysAfterToggle }));
     process.exit(0);`,
  );
  expect(data.beforeUnrelated).toBeGreaterThanOrEqual(1);
  expect(data.afterUnrelated).toBe(data.beforeUnrelated);
  expect(data.afterToggle).toBe(data.beforeUnrelated + 1);
  expect(data.keysAfterToggle).toEqual(["c:\\normal.exe"]);
}, 30_000);
