import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Starts a dock's config in a process of its own with a sandbox APPDATA, changes one setting and quits. */
function changeAndQuit(appData: string) {
  const code = `
    import { config, saveConfig } from "./src/config.ts";
    import { exitApp } from "./src/services/exit.ts";
    config.barHeight = 61;
    saveConfig();
    exitApp(0);
  `;
  const result = Bun.spawnSync([process.execPath, "-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, APPDATA: appData },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  expect(result.exitCode).toBe(0);
}

test("a config.json that cannot be understood is kept aside before a save replaces it, each time under a name of its own", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-damaged-"));
  const dir = join(appData, "windows-bar");
  const kept = () => readdirSync(dir).filter((name) => name !== "config.json" && !name.endsWith(".tmp"));
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, "config.json"), '{ "barHeight": 48, "wid');
    changeAndQuit(appData);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).barHeight).toBe(61);
    expect(kept().map((name) => readFileSync(join(dir, name), "utf8"))).toEqual(['{ "barHeight": 48, "wid']);

    writeFileSync(join(dir, "config.json"), "");
    changeAndQuit(appData);
    expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).barHeight).toBe(61);
    expect(kept().map((name) => readFileSync(join(dir, name), "utf8")).sort()).toEqual(["", '{ "barHeight": 48, "wid']);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 40_000);

test("a config.json that cannot be understood is kept aside once, however often the dock starts without a change", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-damaged-"));
  const dir = join(appData, "windows-bar");
  const damaged = '{ "barHeight": 48, "wid';
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, "config.json"), damaged);
    for (let start = 0; start < 2; start++) {
      const result = Bun.spawnSync([process.execPath, "-e", `import "./src/config.ts"; process.exit(0);`], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { ...process.env, APPDATA: appData },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 15_000,
      });
      expect(result.exitCode).toBe(0);
    }
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(damaged);
    expect(readdirSync(dir).filter((name) => name !== "config.json").map((name) => readFileSync(join(dir, name), "utf8"))).toEqual([damaged]);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 40_000);

test("a config.json the dock is not allowed to read is not replaced by the defaults", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-denied-"));
  const file = join(appData, "windows-bar", "config.json");
  const saved = JSON.stringify({ widgets: [], barHeight: 48 });
  const icacls = (...args: string[]) => expect(Bun.spawnSync(["icacls", file, ...args], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(file, saved);
    // Reading its data is denied to this user; deleting or replacing it is not.
    icacls("/deny", `${process.env.USERNAME}:(RD)`);
    changeAndQuit(appData);
    icacls("/reset");
    expect(readFileSync(file, "utf8")).toBe(saved);
  } finally {
    Bun.spawnSync(["icacls", file, "/reset"], { stdout: "ignore", stderr: "ignore" });
    rmSync(appData, { recursive: true, force: true });
  }
}, 30_000);
