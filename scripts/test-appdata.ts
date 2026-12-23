import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Preloaded by bunfig.toml before every test file: modules that read APPDATA when they load (the
// dock's config) then find a temporary folder, never the user's real %APPDATA%\windows-bar.
const appData = mkdtempSync(join(tmpdir(), "windowsbar-tests-"));
process.env.APPDATA = appData;
afterAll(() => rmSync(appData, { recursive: true, force: true }));
