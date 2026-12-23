import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** `hold(file)`: opens the file shared for reading and writing but not for renaming over it, as an antivirus or a backup may. */
const holding = `
  import { dlopen } from "bun:ffi";
  const kernel32 = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr" },
    CloseHandle: { args: ["ptr"], returns: "i32" },
  }).symbols;
  const hold = (file) => kernel32.CreateFileW(Buffer.from(file + "\\0", "utf16le"), 0x80000000, 3, null, 3, 0, null);
`;

/** Runs `code` as a dock's process of its own, its config.json (barHeight 48) in a sandbox APPDATA. */
function withConfig(code: (file: string) => string, check: (result: { stdout: string; stderr: string }, file: string) => void) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-held-"));
  const file = join(appData, "windows-bar", "config.json");
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(file, JSON.stringify({ barHeight: 48, widgets: [] }));
    const result = Bun.spawnSync([process.execPath, "-e", code(file)], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    const decoded = { stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
    expect(result.exitCode, decoded.stderr).toBe(0);
    check(decoded, file);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("a setting saved while another process holds config.json is saved once the file is free", () => {
  withConfig(
    (file) => `
      ${holding}
      import { readFileSync } from "node:fs";
      import { config, saveConfig } from "./src/config.ts";
      import { exitApp } from "./src/services/exit.ts";
      const file = ${JSON.stringify(file)};
      const handle = hold(file);
      config.barHeight = 61;
      saveConfig();
      await Bun.sleep(700);
      const whileHeld = JSON.parse(readFileSync(file, "utf8")).barHeight;
      kernel32.CloseHandle(handle);
      await Bun.sleep(1500);
      console.log(JSON.stringify({ whileHeld, afterwards: JSON.parse(readFileSync(file, "utf8")).barHeight }));
      exitApp(0);
    `,
    ({ stdout }) => expect(JSON.parse(stdout)).toEqual({ whileHeld: 48, afterwards: 61 }),
  );
}, 30_000);

test("a setting changed just before the dock quits is saved even while config.json is held for a moment", () => {
  withConfig(
    (file) => `
      import { config, saveConfig } from "./src/config.ts";
      import { exitApp } from "./src/services/exit.ts";
      const holder = Bun.spawn([process.execPath, "-e", ${JSON.stringify(`
        ${holding}
        import { writeSync } from "node:fs";
        const handle = hold(${JSON.stringify(file)});
        writeSync(1, "held\\n");
        Bun.sleepSync(500);
        kernel32.CloseHandle(handle);
      `)}], { stdout: "pipe" });
      for await (const _ of holder.stdout) break;
      config.barHeight = 61;
      saveConfig();
      exitApp(0);
    `,
    ({ stderr }, file) => {
      // The save at exit met the held file first.
      expect(stderr).toContain("could not save");
      expect(JSON.parse(readFileSync(file, "utf8")).barHeight).toBe(61);
    },
  );
}, 30_000);
