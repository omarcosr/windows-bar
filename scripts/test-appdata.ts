import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Preloaded by bunfig.toml before every test file: modules that read APPDATA when they load (the
// dock's config) then find a temporary folder, never the user's real %APPDATA%\windows-bar.
const appData = mkdtempSync(join(tmpdir(), "windowsbar-tests-"));
process.env.APPDATA = appData;
// A test in an interface language of its own (own-process.ts `language`) finds it chosen there.
const language = process.env.WINDOWSBAR_TEST_LANGUAGE;
if (language) {
  mkdirSync(join(appData, "windows-bar"));
  writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, language }));
}
afterAll(() => rmSync(appData, { recursive: true, force: true }));
