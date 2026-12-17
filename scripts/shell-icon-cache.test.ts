import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The shell's icon for `path` at 32 px as a digest, read in a process of its own (the shell keeps
 * the icons it read for the process's lifetime, as across two dock runs): through the worker as
 * services/shell-worker.ts starts it, with its icon cache in `cacheDir`, or on the thread itself.
 */
function iconDigest(path: string, cacheDir: string | null): string {
  const result = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `
      import * as bunFfi from "bun:ffi";
      import { createHash } from "node:crypto";
      import * as core from "./src/native/shell-core.ts";
      import * as coreSource from "./src/native/shell-core.ts" with { type: "text" };
      import * as wide from "./src/native/wide.ts";
      import * as wideSource from "./src/native/wide.ts" with { type: "text" };
      const path = ${JSON.stringify(path)};
      const cacheDir = ${JSON.stringify(cacheDir)};
      const digest = (px) => px ? createHash("sha256").update(px.width + "x" + px.height).update(px.rgba).digest("hex") : "none";
      if (!cacheDir) {
        const ffi = { ...bunFfi, FfiUnsupported: class extends Error {}, encodeWide: wide.encodeWide, decodeWide: wide.decodeWide };
        console.log(digest(core.shellIcons(ffi, core.comHelpers(ffi)).shellIconPixels(path, 32)));
        process.exit(0);
      }
      const url = (text, type) => URL.createObjectURL(new Blob([text], { type }));
      const worker = new Worker(url([
        'import * as bunFfi from "bun:ffi";',
        'import * as fs from "node:fs";',
        "import * as core from " + JSON.stringify(url(coreSource.default, "application/typescript")) + ";",
        "import * as wide from " + JSON.stringify(url(wideSource.default, "application/typescript")) + ";",
        "const ffi = { ...bunFfi, FfiUnsupported: class FfiUnsupported extends Error {}, encodeWide: wide.encodeWide, decodeWide: wide.decodeWide };",
        "const com = core.comHelpers(ffi);",
        "core.serve({ ...core.shellIcons(ffi, com), ...core.shellIdentity(ffi, com) }, fs, " + JSON.stringify(cacheDir) + ");",
      ].join("\\n"), "text/javascript"));
      worker.onmessage = (event) => {
        console.log(digest(event.data[0].value));
        process.exit(0);
      };
      worker.postMessage({ seq: 1, job: { op: "icon", path, px: 32 } });
      `,
    ],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "pipe", stderr: "pipe", timeout: 15_000 },
  );
  expect(new TextDecoder().decode(result.stderr)).toBe("");
  return new TextDecoder().decode(result.stdout).trim();
}

test("a shortcut's stored icon is read again once the icon file it names changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-icon-cache-"));
  const cacheDir = join(dir, "cache");
  try {
    const link = join(dir, "app.lnk");
    const icon = join(dir, "app.ico");
    const made = Bun.spawnSync([
      "powershell.exe",
      "-NoProfile",
      "-Command",
      `Add-Type -AssemblyName System.Drawing
      foreach ($pair in @(@('${join(dir, "a.ico")}', "$env:SystemRoot\\System32\\cmd.exe"), @('${join(dir, "b.ico")}', "$env:SystemRoot\\explorer.exe"))) {
        $file = [IO.File]::Create($pair[0]); [System.Drawing.Icon]::ExtractAssociatedIcon($pair[1]).Save($file); $file.Close()
      }
      Copy-Item '${join(dir, "a.ico")}' '${icon}'
      $link = (New-Object -ComObject WScript.Shell).CreateShortcut('${link}')
      $link.TargetPath = "$env:SystemRoot\\System32\\cmd.exe"; $link.IconLocation = '${icon},0'; $link.Save()`,
    ]);
    expect(new TextDecoder().decode(made.stderr)).toBe("");

    const before = iconDigest(link, null);
    expect(iconDigest(link, cacheDir)).toBe(before);

    writeFileSync(icon, readFileSync(join(dir, "b.ico")));
    const after = iconDigest(link, null);
    expect(after).not.toBe(before);
    expect(iconDigest(link, cacheDir)).toBe(after);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
