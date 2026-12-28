import { dlopen } from "bun:ffi";
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The bars of the other displays (src/runtime/bar-processes.ts): the main bar starts one process per
 * other display that is to have one, follows the displays and the setting, starts again one that ends
 * unasked with growing waits and a limit, keeps the changes two bars make at once, and ends them all
 * when it ends. This file plays the main bar (BARS_ROLE=main, its displays told on its input) and each
 * other bar (run with `--bar x,y`); its data folder is a temporary one. Nothing is drawn.
 */
if (process.argv.includes("--bar")) await barRole();
else if (process.env.BARS_ROLE === "main") await mainRole();
else parent();

function tracer() {
  return (line: string) => appendFileSync(process.env.TRACE!, `${line}\n`);
}

async function mainRole() {
  const env = process.env;
  const trace = tracer();
  const { config, saveConfig } = await import("../src/config");
  const { endBars, onBarWindow, onDisplayBar, startBars, tellBars } = await import("../src/runtime/bar-processes");
  const { lines } = await import("../src/runtime/bar-channel");
  const { exitApp } = await import("../src/services/exit");
  let screens = JSON.parse(env.SCREENS!);
  const listeners = new Set<(screens: never[]) => void>();
  const host = {
    screens: async () => ({ screens }),
    onScreensChange: (fn: (screens: never[]) => void) => (listeners.add(fn), () => void listeners.delete(fn)),
  };
  onDisplayBar((display, on) => trace(`display ${display.x},${display.y} ${on ? "on" : "off"}`));
  onBarWindow((display, window) => trace(`window ${display.x},${display.y} ${window}`));
  // As taskbar-prefs.ts tells it before the bars start.
  tellBars({ type: "taskbarHeight", height: 40 });
  startBars(host, {
    systemBars: () => false,
    onSystemChange: () => {},
    command: [process.execPath, "./scripts/bar-processes.test.ts"],
    firstRetryMs: Number(env.FIRST_RETRY_MS ?? 1000),
  });
  if (env.MAIN_CHANGE) {
    config.iconScale = 120;
    saveConfig();
  }
  if (env.IDLE) {
    // The displays and the settings change: with the bars on the primary display alone, nothing is left running and the process ends by itself.
    for (const fn of listeners) fn(screens);
    config.barHeight = 55;
    saveConfig();
    return;
  }
  process.stdin.setEncoding("utf8");
  process.stdin.on(
    "data",
    lines((line) => {
      const command = JSON.parse(line);
      if (command.screens) {
        screens = command.screens;
        for (const fn of listeners) fn(screens);
      }
      if (command.multiMonitor) {
        config.multiMonitor = command.multiMonitor;
        saveConfig();
      }
      if (command.height) tellBars({ type: "taskbarHeight", height: command.height });
      if (command.end) {
        void endBars().then(() => {
          trace("ended");
          exitApp(0);
        });
      }
    }),
  );
}

async function barRole() {
  const env = process.env;
  const trace = tracer();
  const { barDisplay } = await import("../src/runtime/bar");
  const key = `${barDisplay!.x},${barDisplay!.y}`;
  const { config, configFromMain, onConfigSaved, saveConfig } = await import("../src/config");
  const { onMainMessage, onQuitFromMain, tellMain } = await import("../src/runtime/bar-channel");
  const { exitApp } = await import("../src/services/exit");
  onQuitFromMain(() => {
    trace(`quit ${key}`);
    exitApp(0);
  });
  onMainMessage((message) => {
    if (message.type === "taskbarHeight") trace(`height ${key} ${message.height}`);
  });
  await configFromMain();
  trace(`start ${key} ${process.pid} ${Date.now()} widgets=${config.secondaryWidgets?.length ?? "none"}`);
  if (env.LATE === key) {
    // What it writes last reaches the main bar only after its end: a process outliving it holds its output and writes them then.
    const { MARK } = await import("../src/runtime/bar-channel");
    const { spawn } = await import("node:child_process");
    const messages = [{ type: "config", changed: { barHeight: 61 }, seq: 1 }, { type: "window", hwnd: process.pid }, { type: "placed", on: true }];
    const text = messages.map((message) => `${MARK}${JSON.stringify(message)}\n`).join("");
    spawn(process.execPath, ["-e", `await Bun.sleep(500); process.stdout.write(${JSON.stringify(text)});`], { stdio: ["ignore", "inherit", "ignore"], detached: true }).unref();
    exitApp(7);
  }
  // Its window, before its AppBar docks; one that crashes does so before it lies in its place.
  tellMain({ type: "window", hwnd: process.pid });
  if (env.CRASH === key) return void setTimeout(() => exitApp(7), 50);
  tellMain({ type: "placed", on: true });
  const state = () => `barHeight=${config.barHeight} opacity=${config.opacity} iconScale=${config.iconScale}`;
  onConfigSaved(() => trace(`saved ${key} ${state()}`));
  const change = (JSON.parse(env.CHANGES ?? "{}") as Record<string, [string, unknown]>)[key];
  if (change) {
    (config as unknown as Record<string, unknown>)[change[0]] = change[1];
    saveConfig();
  }
}

const primary = { x: 0, y: 0, primary: true };
const other = (x: number, y = 0) => ({ x, y, primary: false });

/** The main bar's process, with `multiMonitor` in its config.json: what it and its bars traced, its errors, and how to tell it things. */
function startMain(multiMonitor: string, env: Record<string, string>) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-bars-"));
  mkdirSync(join(appData, "windows-bar"));
  writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, multiMonitor }));
  const trace = join(appData, "trace.txt");
  const main = Bun.spawn([process.execPath, "./scripts/bar-processes.test.ts"], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, BARS_ROLE: "main", APPDATA: appData, TRACE: trace, ...env },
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
    appData,
    errors: () => errors,
    traced: () => (existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean) : []),
    saved: () => JSON.parse(readFileSync(join(appData, "windows-bar", "config.json"), "utf8")),
    tell(command: unknown) {
      main.stdin.write(`${JSON.stringify(command)}\n`);
      main.stdin.flush();
    },
    cleanup() {
      main.kill();
      rmSync(appData, { recursive: true, force: true });
    },
  };
}

async function until(what: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
}).symbols;
const STILL_ACTIVE = 259;

const alive = (pid: number) => {
  const handle = kernel32.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
  if (!handle) return false;
  try {
    const code = new Uint32Array(1);
    return kernel32.GetExitCodeProcess(handle, code) !== 0 && code[0] === STILL_ACTIVE;
  } finally {
    kernel32.CloseHandle(handle);
  }
};

/** The pids of the bars that started, from their trace lines. */
const startedPids = (traced: string[]) => traced.filter((line) => line.startsWith("start ")).map((line) => Number(line.split(" ")[2]));

function parent() {
  test("with the bars on the primary display alone, nothing starts nor keeps running", async () => {
    const run = startMain("primary", { SCREENS: JSON.stringify([primary, other(1920), other(-1280)]), IDLE: "1" });
    try {
      const timer = setTimeout(() => run.main.kill(), 10_000);
      expect(await run.main.exited).toBe(0);
      clearTimeout(timer);
      expect(run.traced()).toEqual([]);
      expect(run.saved().barHeight).toBe(55);
      expect(run.saved().secondaryWidgets).toBeNull();
    } finally {
      run.cleanup();
    }
  }, 20_000);

  test("each other display gets a bar that follows the displays and the setting, and two bars' changes at once are both kept", async () => {
    const changes = { "1920,0": ["barHeight", 61], "-1280,0": ["opacity", 0.5] };
    const run = startMain("all", { SCREENS: JSON.stringify([primary, other(1920), other(-1280)]), CHANGES: JSON.stringify(changes), MAIN_CHANGE: "1" });
    const has = (line: string) => run.traced().includes(line);
    const last = (key: string) => run.traced().findLast((line) => line.startsWith(`saved ${key} `));
    try {
      await until(() => run.traced().filter((line) => line.startsWith("start ")).length === 2);
      // Filled by the main bar before the first bar started.
      expect(run.traced().filter((line) => line.startsWith("start ")).every((line) => line.endsWith(" widgets=3"))).toBe(true);
      const all = "barHeight=61 opacity=0.5 iconScale=120";
      await until(() => last("1920,0")?.endsWith(all) === true && last("-1280,0")?.endsWith(all) === true);
      await until(() => {
        const saved = run.saved();
        return saved.barHeight === 61 && saved.opacity === 0.5 && saved.iconScale === 120;
      });
      expect(run.saved().secondaryWidgets).toHaveLength(3);
      // A bar's own change never went back once made.
      const own = (key: string, value: string) => run.traced().filter((line) => line.startsWith(`saved ${key} `)).map((line) => line.includes(value));
      expect(own("1920,0", "barHeight=61").slice(own("1920,0", "barHeight=61").indexOf(true))).not.toContain(false);
      expect(own("-1280,0", "opacity=0.5").slice(own("-1280,0", "opacity=0.5").indexOf(true))).not.toContain(false);
      await until(() => has("display 1920,0 on") && has("display -1280,0 on"));
      // The taskbar's thickness told before the bars started reached them; a new one reaches them too.
      await until(() => has("height 1920,0 40") && has("height -1280,0 40"));
      run.tell({ height: 56 });
      await until(() => has("height 1920,0 56") && has("height -1280,0 56"));
      const pidOf = (key: string) => run.traced().find((line) => line.startsWith(`start ${key} `))!.split(" ")[2];
      expect(has(`window 1920,0 ${pidOf("1920,0")}`)).toBe(true);

      // A display moved: its bar ends, one starts where it is now.
      run.tell({ screens: [primary, other(2560), other(-1280)] });
      await until(() => has("quit 1920,0") && has("window 1920,0 0") && run.traced().some((line) => line.startsWith("start 2560,0 ")));
      expect(run.traced().indexOf("display 1920,0 off")).toBeLessThan(run.traced().indexOf("window 1920,0 0"));
      expect(has("quit -1280,0")).toBe(false);
      await until(() => run.traced().some((line) => line.startsWith("height 2560,0 ")));
      expect(run.traced().filter((line) => line.startsWith("height 2560,0 "))[0]).toBe("height 2560,0 56");

      // The left display became the primary one: every origin moved, the old primary display gets a bar.
      run.tell({ screens: [primary, other(1280)] });
      await until(() => has("quit 2560,0") && has("quit -1280,0") && run.traced().some((line) => line.startsWith("start 1280,0 ")));

      // The setting back to the primary display: its bar ends, and displays changing start none.
      run.tell({ multiMonitor: "primary" });
      await until(() => has("quit 1280,0"));
      run.tell({ screens: [primary, other(1920)] });
      await Bun.sleep(1500);
      expect(run.traced().filter((line) => line.startsWith("start ")).length).toBe(4);

      run.tell({ end: true });
      expect(await run.main.exited).toBe(0);
      expect(startedPids(run.traced()).filter(alive)).toEqual([]);
      expect(run.errors()).not.toContain("[bars]");
    } finally {
      run.cleanup();
    }
  }, 60_000);

  test("a bar that ends unasked starts again after growing waits, a few times, logged once", async () => {
    const run = startMain("all", { SCREENS: JSON.stringify([primary, other(1920), other(-1280)]), CRASH: "1920,0", FIRST_RETRY_MS: "150" });
    const starts = () => run.traced().filter((line) => line.startsWith("start 1920,0 ")).map((line) => Number(line.split(" ")[3]));
    try {
      await until(() => run.errors().includes("[bars]"), 30_000);
      expect(starts()).toHaveLength(6);
      const gaps = starts()
        .slice(1)
        .map((at, i) => at - starts()[i]!);
      gaps.forEach((gap, i) => expect(gap).toBeGreaterThanOrEqual(150 * 2 ** i));
      await Bun.sleep(1500);
      expect(starts()).toHaveLength(6);
      expect(run.errors().match(/\[bars\]/g)).toHaveLength(1);
      expect(run.errors()).toContain("the bar of the display at 1920,0 ended 6 times (7, 7, 7, 7, 7, 7)");
      // Each start told its window and ended before it lay in its place: its window is let go all the same.
      const crashed = run.traced().filter((line) => line.startsWith("window 1920,0 "));
      expect(crashed).toEqual(starts().flatMap((_, i) => [`window 1920,0 ${run.traced().filter((line) => line.startsWith("start 1920,0 "))[i]!.split(" ")[2]}`, "window 1920,0 0"]));
      expect(run.traced().some((line) => line.startsWith("display 1920,0 "))).toBe(false);
      // The other display's bar runs on.
      expect(run.traced().some((line) => line.startsWith("start -1280,0 "))).toBe(true);
      expect(run.traced().includes("quit -1280,0")).toBe(false);
      run.tell({ end: true });
      expect(await run.main.exited).toBe(0);
      // Ended by its quit before the main bar's process ended, not with it.
      expect(run.traced().indexOf("quit -1280,0")).toBeGreaterThan(-1);
      expect(run.traced().indexOf("quit -1280,0")).toBeLessThan(run.traced().indexOf("ended"));
    } finally {
      run.cleanup();
    }
  }, 60_000);

  test("the bars end when the main bar's process is ended", async () => {
    const run = startMain("all", { SCREENS: JSON.stringify([primary, other(1920), other(-1280)]) });
    try {
      await until(() => startedPids(run.traced()).length === 2);
      const pids = startedPids(run.traced());
      expect(pids.filter(alive)).toEqual(pids);
      run.main.kill();
      await run.main.exited;
      await until(() => pids.every((pid) => !alive(pid)), 15_000);
    } finally {
      run.cleanup();
    }
  }, 40_000);

  test("what a bar wrote just before it ended, read after its end, keeps its change but hides no taskbar nor takes a window", async () => {
    const run = startMain("all", { SCREENS: JSON.stringify([primary, other(1920)]), LATE: "1920,0", FIRST_RETRY_MS: "60000" });
    try {
      await until(() => run.traced().some((line) => line.startsWith("start 1920,0 ")));
      await until(() => run.saved().barHeight === 61);
      // The window and placed lines came after the change, in the same write.
      await Bun.sleep(300);
      expect(run.traced().filter((line) => line.startsWith("window ") || line.startsWith("display "))).toEqual([]);
      run.tell({ end: true });
      expect(await run.main.exited).toBe(0);
    } finally {
      run.cleanup();
    }
  }, 30_000);
}
