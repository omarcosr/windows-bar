import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The configuration in a bar that is not the main one (src/config.ts with `--bar`), this file standing
 * in for the main one at the other end of its channel (src/runtime/bar-channel.ts): it never writes
 * config.json, sends what it changed by top-level key, takes what the main one sends without its own
 * change flickering back, and keeps the objects a widget holds. Each bar runs this file again with
 * BAR_CHILD, its data folder a temporary one.
 */
if (process.env.BAR_CHILD === "prefs") await prefsChild();
else if (process.env.BAR_CHILD) await child();
else parent();

/** A bar reading Windows' taskbar settings: the taskbar's thickness is the main one's measure. */
async function prefsChild() {
  const { onTaskbarPrefsChange, taskbarPrefs, watchTaskbarPrefs } = await import("../src/services/taskbar-prefs");
  const { onQuitFromMain } = await import("../src/runtime/bar-channel");
  const { exitApp } = await import("../src/services/exit");
  const trace = (line: string) => appendFileSync(process.env.TRACE!, `${line}\n`);
  onQuitFromMain(() => exitApp(0));
  trace("watching");
  await watchTaskbarPrefs();
  trace(`ready height=${taskbarPrefs.height}`);
  onTaskbarPrefsChange(() => trace(`changed height=${taskbarPrefs.height}`));
}

async function child() {
  const { toRaw } = await import("@tarve/core");
  const { config, configFromMain, onConfigSaved, saveConfig } = await import("../src/config");
  const { onMainMessage, onQuitFromMain } = await import("../src/runtime/bar-channel");
  const { exitApp } = await import("../src/services/exit");
  const trace = (line: string) => appendFileSync(process.env.TRACE!, `${line}\n`);
  const state = () => `barHeight=${config.barHeight} iconScale=${config.iconScale} label=${config.secondaryWidgets?.[0]?.config.label}`;
  onQuitFromMain(() => {
    trace("quit");
    exitApp(0);
  });
  await configFromMain();
  const widget = toRaw(config.secondaryWidgets?.[0]);
  const widgetConfig = toRaw(config.secondaryWidgets?.[0]?.config);
  trace(`first ${state()}`);
  onConfigSaved(() => trace(`saved ${state()}`));
  onMainMessage((message) => {
    if (message.type !== "config") return;
    const same = toRaw(config.secondaryWidgets?.[0]) === widget && toRaw(config.secondaryWidgets?.[0]?.config) === widgetConfig;
    trace(`got ack=${message.ack} ${state()} same=${same}`);
  });
  config.barHeight = 61;
  saveConfig();
  // Several saves in one turn go as one message.
  config.barHeight = 61;
  saveConfig();
}

/** A bar's process on its own channel: what it sends, what it traced, and how to end it. */
function startBar(appData: string, trace: string, role = "1") {
  const bar = Bun.spawn([process.execPath, "./scripts/bar-config.test.ts", "--bar", "1920,0"], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, BAR_CHILD: role, APPDATA: appData, TRACE: trace },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const sent: unknown[] = [];
  void (async () => {
    let rest = "";
    for await (const chunk of bar.stdout.pipeThrough(new TextDecoderStream())) {
      rest += chunk;
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line.startsWith("\u001ewb:")) sent.push(JSON.parse(line.slice(4)));
    }
  })();
  const tell = (message: unknown) => {
    bar.stdin.write(`${JSON.stringify(message)}\n`);
    bar.stdin.flush();
  };
  const traced = () => (existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean) : []);
  return { bar, sent, tell, traced };
}

async function until(what: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

function parent() {
  test("a bar that is not the main one sends what it changed, never writes config.json, and its change does not flicker back", async () => {
    const appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-config-"));
    const file = join(appData, "windows-bar", "config.json");
    const onDisk = JSON.stringify({ version: 3, barHeight: 48 });
    try {
      mkdirSync(join(appData, "windows-bar"));
      writeFileSync(file, onDisk);
      const { bar, sent, tell, traced } = startBar(appData, join(appData, "trace.txt"));
      const widgets = (label: string) => [{ id: "clock-a", type: "clock", config: { label } }];
      const { defaultConfig } = await import("../src/config");
      const base = { ...defaultConfig(), barHeight: 50, iconScale: 100, secondaryWidgets: widgets("a") };
      tell({ type: "config", ack: 0, config: base });
      await until(() => sent.length > 0);
      await Bun.sleep(100);
      expect(sent).toEqual([{ type: "config", changed: { barHeight: 61 }, seq: 1 }]);
      expect(traced()[0]).toBe("first barHeight=50 iconScale=100 label=a");

      // Sent before the main one had its change: another key is taken, its own is kept.
      tell({ type: "config", ack: 0, config: { ...base, iconScale: 120 } });
      await until(() => traced().some((line) => line.startsWith("got ack=0")));
      // The one that holds its change: nothing changes.
      tell({ type: "config", ack: 1, config: { ...base, barHeight: 61, iconScale: 120 } });
      await until(() => traced().some((line) => line.startsWith("got ack=1")));
      // Another bar changed the same key since, and a widget's setting: taken, the widget's objects kept.
      tell({ type: "config", ack: 1, config: { ...base, barHeight: 70, iconScale: 120, secondaryWidgets: widgets("b") } });
      await until(() => traced().filter((line) => line.startsWith("got ack=1")).length === 2);
      tell({ type: "quit" });
      expect(await bar.exited).toBe(0);

      expect(traced()).toEqual([
        "first barHeight=50 iconScale=100 label=a",
        "saved barHeight=61 iconScale=100 label=a",
        "saved barHeight=61 iconScale=100 label=a",
        "saved barHeight=61 iconScale=120 label=a",
        "got ack=0 barHeight=61 iconScale=120 label=a same=true",
        "got ack=1 barHeight=61 iconScale=120 label=a same=true",
        "saved barHeight=70 iconScale=120 label=b",
        "got ack=1 barHeight=70 iconScale=120 label=b same=true",
        "quit",
      ]);
      expect(sent).toHaveLength(1);
      expect(readFileSync(file, "utf8")).toBe(onDisk);
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  }, 30_000);

  test("a bar whose main one is gone ends", async () => {
    const appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-config-"));
    try {
      const { bar, tell, traced } = startBar(appData, join(appData, "trace.txt"));
      const { defaultConfig } = await import("../src/config");
      tell({ type: "config", ack: 0, config: defaultConfig() });
      await until(() => traced().length > 0);
      bar.stdin.end();
      const timer = setTimeout(() => bar.kill(), 15_000);
      expect(await bar.exited).toBe(0);
      clearTimeout(timer);
      expect(traced().at(-1)).toBe("quit");
      expect(existsSync(join(appData, "windows-bar", "config.json"))).toBe(false);
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  }, 30_000);

  test("a bar takes the taskbar's thickness the main one measured, not its own, and follows it", async () => {
    const appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-config-"));
    try {
      const { bar, tell, traced } = startBar(appData, join(appData, "trace.txt"), "prefs");
      const { defaultConfig } = await import("../src/config");
      tell({ type: "config", ack: 0, config: defaultConfig() });
      await until(() => traced().includes("watching"));
      // Its own reading of the settings is done long before this: it waits for the main one's measure.
      await Bun.sleep(1000);
      expect(traced()).toEqual(["watching"]);
      tell({ type: "taskbarHeight", height: 40 });
      await until(() => traced().some((line) => line.startsWith("ready ")));
      tell({ type: "taskbarHeight", height: 56 });
      await until(() => traced().some((line) => line.startsWith("changed ")));
      tell({ type: "quit" });
      expect(await bar.exited).toBe(0);
      expect(traced()).toEqual(["watching", "ready height=40", "changed height=56"]);
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  }, 30_000);
}
