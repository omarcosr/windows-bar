import { dlopen } from "bun:ffi";
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, hkdfSync } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * The bars of the other displays with the app running from an installed pack (src/runtime/bar-processes.ts):
 * every bar runs the main bar's pack version, and nothing a bar does as it starts, crashes, fails, is
 * killed or starts again rejects, deletes or marks the main bar's pack or another bar's; what a bar starts
 * does not get the folder of its copy. Each process boots as the built exe does, through Tarve's own
 * bootPack (node_modules/@tarve/core pack-host.js), from a pack made here with a throwaway key; the key,
 * the pack and the data folders are temporary ones. Nothing is drawn.
 */
const ROOT = resolve(import.meta.dir, "..");
const TARVE = join(ROOT, "node_modules/@tarve/core/dist/npm");
const VERSION = "9.0.0";
const PRINT_FOLDER = `process.stdout.write(process.env.TARVE_PACK_DIRECTORY ?? "-")`;

type Line = Record<string, string | number>;
const readTrace = (path: string): Line[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const listing = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const packHost = () => (globalThis as Record<symbol, { directory: string; active?: string } | undefined>)[Symbol.for("tarve.packHost")];

/** The built exe's entry (Tarve's writeHostEntry): the newest good pack, else its own code. */
async function exe() {
  const script = process.argv[1]!;
  // In the exe the arguments Tarve starts it again with (pack-host.js restart()) follow its own code.
  process.argv.splice(2, 0, script);
  const key = process.argv.includes("--bar") ? process.argv[process.argv.indexOf("--bar") + 1]! : null;
  const trace = (line: Line) => appendFileSync(process.env.TRACE!, `${JSON.stringify(line)}\n`);
  (globalThis as Record<string, unknown>).__packTest = () => (key === null ? main(trace) : barInPack(key, trace));
  const { bootPack } = await import(join(TARVE, "pack-host.js"));
  const runtime = await import(join(TARVE, "runtime.js"));
  const getBuiltin = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule;
  if (await bootPack(JSON.parse(process.env.PACK_CONFIG!), { runtime, require: (id: string) => getBuiltin(id), dirname: import.meta.dir, url: import.meta.url })) return;
  trace({ kind: "own", key: key ?? "main", pid: process.pid, folder: process.env.TARVE_PACK_DIRECTORY ?? "-" });
  // Its own code: a bar with no main bar on its input ends (bar-channel.ts).
  if (key === null) await main(trace);
  else await import("../src/runtime/bar-channel");
}

/** The main bar: starts the bars of the other displays; ends them when told on its input. */
async function main(trace: (line: Line) => void) {
  const env = process.env;
  const host = packHost();
  trace({ kind: "main", active: host?.active ?? "-", directory: host?.directory ?? "-" });
  const { endBars, startBars } = await import("../src/runtime/bar-processes");
  const screens = JSON.parse(env.SCREENS!);
  startBars(
    { screens: async () => ({ screens }), onScreensChange: () => () => {} },
    { systemBars: () => false, onSystemChange: () => {}, command: [process.execPath, process.argv[1]!], firstRetryMs: Number(env.FIRST_RETRY_MS ?? 1000) },
  );
  process.stdin.once("data", () => {
    void endBars().then(() => {
      trace({ kind: "ended", copies: host ? listing(join(dirname(host.directory), "bars")).join(",") : "-" });
      process.exit(0);
    });
  });
  await new Promise(() => {});
}

const kernel32 = dlopen("kernel32.dll", { GetEnvironmentVariableW: { args: ["ptr", "ptr", "u32"], returns: "u32" } }).symbols;
/** The folder in this process's native environment, which ShellExecute and CreateProcess hand on. */
function nativeFolder() {
  const value = Buffer.alloc(2048);
  const length = kernel32.GetEnvironmentVariableW(Buffer.from("TARVE_PACK_DIRECTORY\0", "utf16le"), value, 1024);
  return length ? value.subarray(0, length * 2).toString("utf16le") : "-";
}

/** A bar, running from a pack: what it boots from, what it hands on; PLAN says how each of its starts goes. */
async function barInPack(key: string, trace: (line: Line) => void) {
  const host = packHost()!;
  const attempt = readTrace(process.env.TRACE!).filter((line) => line.kind === "pack" && line.key === key).length;
  const { output } = await import("../src/runtime/proc");
  const launched = (await output([process.execPath, "-e", PRINT_FOLDER])).stdout;
  trace({ kind: "pack", key, attempt, pid: process.pid, active: host.active ?? "-", directory: host.directory, native: nativeFolder(), launched });
  const plan = (JSON.parse(process.env.PLAN ?? "{}") as Record<string, string[]>)[key]?.[attempt];
  if (plan === "crash") process.exit(7);
  if (plan === "kill") process.kill(process.pid, "SIGKILL");
  if (plan === "fail") throw new Error("a bar that fails as it starts");
  // Once Tarve has confirmed its pack.
  await Bun.sleep(3500);
  const later = spawnSync(process.execPath, ["-e", PRINT_FOLDER], { encoding: "utf8" }).stdout;
  trace({ kind: "later", key, attempt, env: process.env.TARVE_PACK_DIRECTORY ?? "-", native: nativeFolder(), launched: later });
  // Until the main bar ends it (bar-channel.ts, in the pack).
  await new Promise(() => {});
}

interface Made {
  dir: string;
  pack: string;
  config: { name: string; version: string; runtime: string; platform: string; publicKey: string; contentKey: string; compat: string; features: string[] };
}
let made: Made | undefined;

/** A key of its own and a pack of a later version than the exe's (1.0.0), signed with it: the exe's settings (tarve build --packs) follow. */
function makePack(): Made {
  if (made) return made;
  const dir = mkdtempSync(join(tmpdir(), "windows-bar-packs-"));
  const tarve = (...args: string[]) => {
    const result = spawnSync(process.execPath, [join(TARVE, "cli.js"), ...args], { cwd: ROOT, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`tarve ${args[0]}: ${result.stderr}`);
  };
  tarve("keygen", "--out", dir);
  const keyFile = join(dir, "tarve-update.key");
  const entry = join(dir, "app.ts");
  writeFileSync(entry, `if (process.argv.includes("--bar")) await import(${JSON.stringify(join(ROOT, "src/runtime/bar-channel.ts"))});\nawait (globalThis as any).__packTest();\n`);
  const pack = join(dir, "app.tarve");
  tarve("pack", entry, "--runtime", "bun", "--version", VERSION, "--name", "WindowsBarPackTest", "--key", keyFile, "--outfile", pack);
  const bytes = readFileSync(pack);
  const header = JSON.parse(bytes.subarray(16, 16 + bytes.readUInt32LE(12)).toString("utf8"));
  const privateKey = createPrivateKey({ key: Buffer.from(readFileSync(keyFile, "utf8").trim(), "base64"), format: "der", type: "pkcs8" });
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d!, "base64url");
  made = {
    dir,
    pack,
    config: {
      name: header.name,
      version: "1.0.0",
      runtime: header.runtime,
      platform: header.platform,
      publicKey: spki.subarray(spki.length - 32).toString("base64"),
      contentKey: Buffer.from(hkdfSync("sha256", seed, "tarve-pack-v1", `content-key:${header.name}`, 32)).toString("base64"),
      compat: header.requires.compat,
      features: header.requires.features,
    },
  };
  return made;
}

/** Starts the exe as the main bar, its pack installed (unless `installed` is false), its settings on multiMonitor "all". */
function startExe(env: Record<string, string>, installed = true) {
  const { dir: root, pack, config } = makePack();
  const dir = mkdtempSync(join(root, "run-"));
  const local = join(dir, "local");
  const appData = join(dir, "roaming");
  // Where Tarve's packDirectory puts them for this app under LOCALAPPDATA.
  const packs = join(local, config.name, "packs", config.publicKey.replace(/[^A-Za-z0-9]/g, "").slice(0, 16));
  mkdirSync(packs, { recursive: true });
  if (installed) copyFileSync(pack, join(packs, `${VERSION}.tarve`));
  mkdirSync(join(appData, "windows-bar"), { recursive: true });
  writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, multiMonitor: "all" }));
  const trace = join(dir, "trace.txt");
  const { TARVE_PACK_DIRECTORY: _, ...base } = process.env;
  const main = Bun.spawn([process.execPath, "./scripts/bar-packs.test.ts"], {
    cwd: ROOT,
    env: { ...base, PACK_ROLE: "exe", PACK_CONFIG: JSON.stringify(config), LOCALAPPDATA: local, APPDATA: appData, TRACE: trace, ...env },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "pipe",
  });
  let errors = "";
  void (async () => {
    for await (const chunk of main.stderr.pipeThrough(new TextDecoderStream())) errors += chunk;
  })();
  return {
    main,
    errors: () => errors,
    packs,
    copies: join(dirname(packs), "bars"),
    traced: () => readTrace(trace),
    end() {
      main.stdin.write("end\n");
      main.stdin.flush();
    },
    cleanup() {
      main.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function until(what: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

const STILL_ACTIVE = 259;
const processes = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
}).symbols;
const alive = (pid: number) => {
  const handle = processes.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
  if (!handle) return false;
  try {
    const code = new Uint32Array(1);
    return processes.GetExitCodeProcess(handle, code) !== 0 && code[0] === STILL_ACTIVE;
  } finally {
    processes.CloseHandle(handle);
  }
};

const primary = { x: 0, y: 0, primary: true };
const other = (x: number) => ({ x, y: 0, primary: false });

function parent() {
  test("three other displays at once: each bar runs the main bar's pack from a copy of its own, hands that on to nothing it starts, and the main bar's pack stays", async () => {
    const keys = ["1920,0", "3840,0", "-1280,0"];
    const run = startExe({ SCREENS: JSON.stringify([primary, ...[1920, 3840, -1280].map(other)]) });
    try {
      await until(() => keys.every((key) => run.traced().some((line) => line.key === key && (line.kind === "later" || line.kind === "own"))));
      const lines = run.traced();
      expect(lines.find((line) => line.kind === "main")).toEqual({ kind: "main", active: VERSION, directory: run.packs });
      expect(lines.filter((line) => line.kind === "own")).toEqual([]);
      const packs = keys.map((key) => lines.find((line) => line.kind === "pack" && line.key === key)!);
      for (const pack of packs) expect(pack).toMatchObject({ active: VERSION, native: "-", launched: "-" });
      const folders = packs.map((pack) => String(pack.directory));
      expect(new Set(folders).size).toBe(3);
      for (const folder of folders) expect(dirname(folder)).toBe(run.copies);
      for (const key of keys) expect(lines.find((line) => line.kind === "later" && line.key === key)).toMatchObject({ env: "-", native: "-", launched: "-" });
      // Confirmed by now: the main bar's pack alone, unmarked.
      expect(listing(run.packs)).toEqual([`${VERSION}.tarve`]);
      run.end();
      expect(await run.main.exited).toBe(0);
      expect(run.traced().at(-1)).toEqual({ kind: "ended", copies: "" });
      expect(listing(run.packs)).toEqual([`${VERSION}.tarve`]);
    } finally {
      run.cleanup();
    }
  }, 60_000);

  test("a bar that crashes, fails as it starts (Tarve starts it again) or is killed in its first seconds starts again on the main bar's pack from a new copy, and leaves the main bar's alone", async () => {
    const key = "1920,0";
    const run = startExe({ SCREENS: JSON.stringify([primary, other(1920)]), FIRST_RETRY_MS: "50", PLAN: JSON.stringify({ [key]: ["crash", "fail", "kill"] }) });
    try {
      // The fourth start runs; or one booted without a copy, from the exe's own code.
      await until(() => run.traced().some((line) => (line.kind === "later" && line.attempt === 3) || (line.kind === "own" && line.folder === "-")));
      const lines = run.traced();
      const packs = lines.filter((line) => line.kind === "pack");
      expect(packs.map((pack) => [pack.key, pack.attempt, pack.active])).toEqual([0, 1, 2, 3].map((attempt) => [key, attempt, VERSION]));
      expect(new Set(packs.map((pack) => pack.directory)).size).toBe(4);
      for (const pack of packs) expect(dirname(String(pack.directory))).toBe(run.copies);
      // Started again by Tarve as the second start failed: with that start's copy, which it rejected, so the exe's own code, which ends with no main bar.
      const own = lines.filter((line) => line.kind === "own");
      expect(own).toEqual([{ kind: "own", key, pid: own[0]?.pid ?? 0, folder: packs[1]!.directory! }]);
      await until(() => !alive(Number(own[0]!.pid)), 15_000);
      expect(listing(run.packs)).toEqual([`${VERSION}.tarve`]);
      run.end();
      expect(await run.main.exited).toBe(0);
      expect(run.traced().at(-1)).toEqual({ kind: "ended", copies: "" });
      expect(listing(run.packs)).toEqual([`${VERSION}.tarve`]);
    } finally {
      run.cleanup();
    }
  }, 60_000);

  test("without a pack the bars start as before: no folder of a copy, none made", async () => {
    const run = startExe({ SCREENS: JSON.stringify([primary, other(1920)]) }, false);
    try {
      await until(() => run.traced().some((line) => line.kind === "own" && line.key === "1920,0"));
      expect(run.traced().filter((line) => line.kind === "own")).toEqual([
        { kind: "own", key: "main", pid: expect.any(Number), folder: "-" },
        { kind: "own", key: "1920,0", pid: expect.any(Number), folder: "-" },
      ]);
      expect(existsSync(run.copies)).toBe(false);
      run.end();
      expect(await run.main.exited).toBe(0);
    } finally {
      run.cleanup();
    }
  }, 60_000);

  afterAll(() => {
    if (made) rmSync(made.dir, { recursive: true, force: true });
  });
}

if (process.env.PACK_ROLE === "exe") await exe();
else parent();
