import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const POWER = "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power|HiberbootEnabled";
const POLICY = "SOFTWARE\\Policies\\Microsoft\\Windows\\System|HiberbootEnabled";

/**
 * The command the Win+X menu's Shut down runs with each case's HKLM values and hibernation file
 * (GetPwrCapabilities' HiberFilePresent), in a process of its own with a sandbox APPDATA. Nothing is
 * shut down: the process runner only notes the command, and the PATH is an empty folder besides,
 * where no shutdown.exe can be found.
 */
function shutdownCommands(cases: { values: Record<string, number>; hiberFile: boolean }[]): string[][] {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-shutdown-"));
  const empty = mkdtempSync(join(tmpdir(), "windowsbar-no-path-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  try {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `
        import { mock } from "bun:test";
        import * as ffi from "./src/native/ffi.ts";
        import * as proc from "./src/runtime/proc.ts";
        const real = { ffi: { ...ffi }, proc: { ...proc } };
        const registry = {};
        const text = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("utf16le").split("\\0")[0];
        const advapi32 = new Proxy(
          {
            RegGetValueW: (root, sub, name, flags, type, data) => {
              const value = BigInt(root) === 0xffffffff80000002n ? registry[text(sub) + "|" + text(name)] : undefined;
              if (value === undefined) return 2;
              if (data) new DataView(data.buffer, data.byteOffset).setUint32(0, value, true);
              return 0;
            },
          },
          { get: (all, name) => all[name] ?? (() => 2) },
        );
        let hiberFile = false;
        const capabilities = (caps) => {
          caps.fill(0);
          caps[8] = hiberFile ? 1 : 0;
          return 1;
        };
        mock.module("./src/native/ffi.ts", () => ({
          ...real.ffi,
          dlopen: (path, symbols) => {
            if (path.toLowerCase() === "advapi32.dll") return { symbols: advapi32, close() {} };
            if (path.toLowerCase() !== "powrprof.dll" || !("GetPwrCapabilities" in symbols)) return real.ffi.dlopen(path, symbols);
            return { symbols: { GetPwrCapabilities: capabilities }, close() {} };
          },
        }));
        const ran = [];
        mock.module("./src/runtime/proc.ts", () => ({ ...real.proc, run: (args) => ran.push([...args]) }));
        const menu = { ...(await import("./src/menu/dock-menu.tsx")) };
        let shown;
        mock.module("./src/menu/dock-menu.tsx", () => ({ ...menu, showDockMenu: (spec) => (shown = spec) }));
        const { showStartMenu } = await import("./src/widgets/builtin/start.tsx");
        showStartMenu();
        const shutDown = shown.sections.flat().find((item) => item.danger);
        for (const { values, hiberFile: present } of ${JSON.stringify(cases)}) {
          for (const key of Object.keys(registry)) delete registry[key];
          Object.assign(registry, values);
          hiberFile = present;
          shutDown.onSelect();
        }
        console.log(JSON.stringify(ran));
        process.exit(0);`,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...env, APPDATA: appData, PATH: empty }, stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    const out = new TextDecoder().decode(result.stdout);
    if (!out) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out);
  } finally {
    rmSync(appData, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
  }
}

test("Shut down keeps Fast Startup only when Windows has it on, as Start's own does", () => {
  const plain = ["shutdown.exe", "/s", "/t", "0"];
  // shutdown /hybrid: "Performs a shutdown of the computer and prepares it for fast startup".
  const hybrid = ["shutdown.exe", "/s", "/hybrid", "/t", "0"];
  expect(
    shutdownCommands([
      { values: {}, hiberFile: true },
      { values: { [POWER]: 0 }, hiberFile: true },
      { values: { [POWER]: 1 }, hiberFile: true },
      // "Require use of fast startup" forces it on; set to 0 it leaves the local setting in charge.
      { values: { [POWER]: 0, [POLICY]: 1 }, hiberFile: true },
      { values: { [POWER]: 1, [POLICY]: 0 }, hiberFile: true },
      { values: { [POWER]: 0, [POLICY]: 0 }, hiberFile: true },
      // After powercfg /h off the values stay, but fast startup needs the hibernation file.
      { values: { [POWER]: 1 }, hiberFile: false },
      { values: { [POWER]: 1, [POLICY]: 1 }, hiberFile: false },
    ]),
  ).toEqual([plain, plain, hybrid, hybrid, hybrid, plain, plain, plain]);
}, 30_000);
