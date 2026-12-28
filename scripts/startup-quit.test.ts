import { expect, mock, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A quit, or the window lost, at each step of the dock's start (src/main.tsx): the start stops there
 * and the taskbar is given back, with nothing in errors.log; the process exits 0 for a close that was
 * asked for (a quit, the session ending), 1 for any other (a failed start: an update on trial is rolled
 * back); a step that fails while the app is open is still reported. Each start runs src/main.tsx in a
 * process of its own (this file, run again with WINDOWSBAR_STARTUP_CHILD) on a stand-in for Tarve's
 * app that closes as Tarve's does, and stand-ins for whatever reaches the machine: the dock window
 * (Explorer's taskbar), the single instance, the shell's hooks, autostart and the updater. Its data
 * folder is a temporary one.
 */
const CHILD = process.env.WINDOWSBAR_STARTUP_CHILD;

if (CHILD) await child();
else parent();

/** A start of src/main.tsx on the stand-ins, with what it did written to TRACE (see parent). */
async function child() {
  const env = process.env;
  // The parent reads errors.log there; the walls loaded the error log with it already (APPDATA from the spawn).
  env.APPDATA = env.DATA;
  const trace = (line: string) => appendFileSync(env.TRACE!, `${line}\n`);
  process.on("exit", (code) => trace(`exit ${code}`));
  /** Where the quit (or loss) comes: right after the start's `at`th call into the app. */
  const at = Number(env.AT ?? 0);
  let points = 0;
  let secondInstance: ((launch: { args: string[] }) => void) | undefined;
  /** Who listens to the shell's events (onShellEvent, faked below): the session's end reaches them. */
  const shellListeners = new Set<(event: unknown) => void>();
  const quit = () => {
    trace("inject quit");
    secondInstance?.({ args: ["--quit"] });
  };
  /** A call of the start into the app; the quit or loss comes as the next task, as a launch's message does. */
  const point = (name: string) => {
    trace(`point ${++points} ${name}`);
    if (env.FAIL === name) {
      setTimeout(quit, 300);
      throw new Error("start-up broke");
    }
    if (points !== at) return;
    setTimeout(() => {
      if (env.MODE === "quit") return quit();
      trace(`inject ${env.MODE}`);
      // Windows tells the session ends (WM_ENDSESSION), and the window goes with it.
      if (env.MODE === "session end") for (const listener of [...shellListeners]) listener({ type: "sessionEnd" });
      app.lose();
    });
  };

  // Tarve's app as it closes: a close (asked for, or the window lost) is done a moment later; then
  // every request not answered is turned away, as is any asked after, the windows' readiness too,
  // and app.closed settles. Closing, it opens no window. Closed before it was ready, it reports
  // its window as lost. Requests are answered 5 ms after they are asked.
  let onError: ((report: { error: Error; source: string }) => void) | undefined;
  let ended = false;
  let closing = false;
  let readySettled = false;
  const unanswered = new Set<(error: Error) => void>();
  const request = <T>(name: string, answer: () => T) => {
    point(name);
    if (ended) return Promise.reject(new Error("Native window is closed"));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        unanswered.delete(turnAway);
        resolve(answer());
      }, 5);
      const turnAway = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      unanswered.add(turnAway);
    });
  };
  const closed = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const finish = () => {
    if (ended) return;
    ended = closing = true;
    // Only from here does the start know of a loss: until then its window answers.
    trace("app closed");
    const error = new Error("Native window closed");
    if (!readySettled) {
      readySettled = true;
      onError?.({ error, source: "native" });
      ready.reject(error);
    }
    for (const turnAway of [...unanswered]) turnAway(error);
    unanswered.clear();
    closed.resolve();
  };
  const screen = { primary: true, x: 0, y: 0, width: 2560, height: 1440, scale: 1, workArea: { x: 0, y: 0, width: 2560, height: 1392 } };
  /** Whatever else the start calls: an event subscription (its disposer), or nothing. */
  const rest = (known: Record<string, unknown>) =>
    new Proxy(known, { get: (all, name) => (name in all ? all[name as string] : typeof name === "string" && name !== "then" ? () => () => {} : undefined) });
  const window = (id: string) => {
    point(`openWindow ${id}`);
    if (ended || closing) throw new Error("The app has closed");
    const shut = Promise.withResolvers<void>();
    void closed.promise.then(shut.resolve);
    return rest({
      ready: request(`ready ${id}`, () => undefined),
      closed: shut.promise,
      nativeHandle: () => 0,
      screens: () => request(`screens ${id}`, () => ({ screens: [screen] })),
      layoutAsync: () => request(`layout ${id}`, () => ({})),
      layout: () => ({}),
    });
  };
  const app: any = rest({
    ready: ready.promise,
    closed: closed.promise,
    close() {
      if (ended || closing) return;
      trace("app close");
      closing = true;
      setTimeout(finish, 5);
    },
    lose: () => setTimeout(finish),
    openWindow: (_view: unknown, options: { id?: string }) => window(options.id ?? "window"),
    screens: () => request("screens", () => ({ screens: [screen] })),
    screen: () => request("screen", () => screen),
    layoutAsync: () => request("layout", () => ({})),
    layout: () => ({}),
    nativeHandle: () => 0,
    tray: () => point("tray"),
  });

  const realTarve = await import("@tarve/core");
  mock.module("@tarve/core", () => ({
    ...realTarve,
    createApp: (_view: unknown, options: { onError?: typeof onError }) => {
      onError = options.onError;
      setTimeout(() => {
        point("ready");
        if (ended) return;
        readySettled = true;
        ready.resolve();
      }, 5);
      return app;
    },
    requestSingleInstance: async () => ({ primary: true, release() {}, onSecondInstance: (fn: typeof secondInstance) => (secondInstance = fn) }),
    setWindowPeek() {},
    // The tray host and the shell's hooks would take this session's messages.
    messageWindow() {
      throw new Error("no message window in this test");
    },
  }));
  // Explorer's taskbar: hidden by attach, given back by dispose and settleTaskbar.
  class Dock {
    hwnd = 0;
    close() {
      trace("dock close");
      this.dispose();
      app.close();
    }
    dispose() {
      trace("dock dispose");
    }
    async settleTaskbar() {
      trace("dock settle");
    }
    checkFullscreen() {
      return false;
    }
    update() {}
    setContentSize() {}
    setAutoHidden() {}
  }
  mock.module("../src/native/dock-window", () => ({
    DockWindow: rest({
      attach: () => {
        const dock = new Dock();
        point("attach");
        return dock;
      },
      handle: () => null,
      scale: () => 1,
      along: () => 0,
      placePopup: () => ({ x: 0, y: 0 }),
      nodeCenter: () => null,
      nodeCenterAsync: async () => null,
      nodeScreenRect: () => null,
      pointerOn: () => false,
      pressedOn: () => false,
      nodeAt: () => null,
      placed: async () => {},
    }),
    cloak() {},
    shellSurfaceInFront: () => false,
  }));
  const shellEvents = await import("../src/native/shell-events");
  mock.module("../src/native/shell-events", () => ({
    ...shellEvents,
    startShellEvents() {},
    onShellEvent: (listener: (event: unknown) => void) => (shellListeners.add(listener), () => void shellListeners.delete(listener)),
  }));
  // Explorer's taskbar, which the start waits for (30 s at most): there, as on a desktop with Explorer's shell; the walls answer every call on it with nothing.
  const win32 = await import("../src/native/win32");
  mock.module("../src/native/win32", () => ({ ...win32, explorerTray: () => 0x10010 }));
  const prefs = await import("../src/services/taskbar-prefs");
  mock.module("../src/services/taskbar-prefs", () => ({ ...prefs, watchTaskbarPrefs: () => request("taskbar prefs", () => undefined) }));
  // Home's tile reads the toasts through the notification listener, whose COM objects the walls answer with null.
  const toasts = await import("../src/services/notifications");
  mock.module("../src/services/notifications", () => ({ ...toasts, notificationsPoller: { acquire: () => () => {}, prime: () => () => {} } }));
  mock.module("../src/services/autostart", () => ({ migrateAutostart: async () => {}, readAutostart: async () => false, setAutostart: async () => {} }));
  mock.module("../src/services/updater", () => ({
    checkNow: async () => {},
    restartToUpdate() {},
    // The start's last call: with no quit or failure asked for, it quits once started.
    startUpdater: () => void (!at && !env.FAIL && setTimeout(quit, 50)),
    updateNow: async () => {},
    updateStarted: () => trace("update started"),
    updater: { status: "idle" },
  }));
  // What the start throws goes to the process's handlers (services/error-log.ts) as an uncaught
  // exception, as from the entry module of the exe, instead of failing this file's load. The dock
  // ends the process itself.
  import(env.MAIN ?? "../src/main").catch((error: Error) => process.emit("uncaughtException", error));
  await new Promise(() => {});
}

interface Start {
  code: number | null;
  trace: string[];
  errors: string;
}

function parent() {
  const root = join(import.meta.dir, "..");
  /** Starts src/main.tsx with `env` in a process of its own: its exit code, what it did and its errors.log. */
  async function start(env: Record<string, string>): Promise<Start> {
    const dir = mkdtempSync(join(tmpdir(), "windowsbar-startup-"));
    // The data folder the dock has made by then: errors.log is written into it.
    mkdirSync(join(dir, "windows-bar"));
    try {
      // The dock's start mounts its widgets: behind scripts/no-effects.ts (no tray host, request, secret or profile read), its stand-ins over that.
      // Run as a script: under `bun test` the test preload (scripts/test-appdata.ts) would give the walls another APPDATA first.
      const child = Bun.spawn([process.execPath, "--preload", "./scripts/no-effects-preload.ts", "./scripts/startup-quit.test.ts"], {
        cwd: root,
        // APPDATA before the walls load the error log and the config: they keep it (a test's own, in the temp folder).
        env: { ...process.env, WINDOWSBAR_STARTUP_CHILD: "1", DATA: dir, APPDATA: dir, TRACE: join(dir, "trace.txt"), DO_NOT_TRACK: "1", ...env },
        stdout: "ignore",
        stderr: "ignore",
      });
      const timer = setTimeout(() => child.kill(), 30_000);
      const code = await child.exited;
      clearTimeout(timer);
      const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
      // Less the entries of what the walls refused (the shell's worker, which the bar reports as it would a real failure): theirs, not the start's.
      const errors = read(join(dir, "windows-bar", "errors.log"))
        .split(/^(?=\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} )/m)
        .filter((entry) => !entry.includes("NoEffect: no-effects:"))
        .join("");
      return { code, trace: read(join(dir, "trace.txt")).split("\n").filter(Boolean), errors };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** At most `n` at a time. */
  async function all<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: n }, async () => {
        while (next < items.length) {
          const i = next++;
          results[i] = await fn(items[i]!);
        }
      }),
    );
    return results;
  }

  /**
   * What is wrong with a start stopped by `mode` at a step: an empty list when it stopped cleanly. A
   * quit stops it at once; a loss only once the app has closed (until then the window answers).
   */
  function faults({ code, trace, errors }: Start, mode: Mode): string[] {
    const found: string[] = [];
    const stopped = trace.findIndex(mode === "quit" ? (line) => line === "inject quit" : (line) => line === "app closed");
    if (stopped < 0) found.push("never stopped");
    // Once the start has ended (updateStarted, right after its last step), a close is no failed start.
    const started = trace.indexOf("update started");
    if (code !== (MODES[mode].failed && !(started >= 0 && started < stopped) ? 1 : 0)) found.push(`exit ${code}`);
    if (errors) found.push(`errors.log: ${errors.trim().split("\n")[0]}`);
    const after = trace.slice(stopped + 1);
    const opened = after.filter((line) => / (openWindow|attach|tray)\b/.test(line));
    if (opened.length) found.push(`went on: ${opened.join(", ")}`);
    if (trace.slice(0, stopped).some((line) => line.endsWith(" attach")) && !(after.includes("dock dispose") && after.includes("dock settle"))) found.push("taskbar not given back");
    return found;
  }

  let steps: string[] = [];

  test("the start runs to its end and logs nothing", async () => {
    const run = await start({});
    expect({ code: run.code, errors: run.errors }).toEqual({ code: 0, errors: "" });
    steps = run.trace.filter((line) => line.startsWith("point ")).map((line) => line.replace(/^point \d+ /, ""));
    expect(steps).toContain("attach");
    expect(steps.at(-1)).toBe("tray");
  }, 60_000);

  /** How the start is stopped; a close nobody asked for is a failed start, which exits 1 (an update on trial is rolled back). */
  const MODES = {
    quit: { title: "a quit", failed: false },
    "session end": { title: "the session ending", failed: false },
    lose: { title: "a lost window", failed: true },
  };
  type Mode = keyof typeof MODES;

  for (const [mode, { title, failed }] of Object.entries(MODES) as [Mode, (typeof MODES)[Mode]][]) {
    test(`${title} at each step of the start stops it there, gives the taskbar back and exits ${failed ? "1 until the start has ended" : "0"}, logging nothing`, async () => {
      expect(steps.length).toBeGreaterThan(10);
      const runs = await all(
        steps.map((_, i) => i + 1),
        6,
        async (at) => [`${at} ${steps[at - 1]}`, faults(await start({ AT: String(at), MODE: mode }), mode)] as const,
      );
      expect(Object.fromEntries(runs.filter(([, found]) => found.length))).toEqual({});
    }, 300_000);
  }

  test("a step that fails while the app is open is still reported", async () => {
    const run = await start({ FAIL: "openWindow menu" });
    expect(run.errors).toContain("[uncaughtException] Error: start-up broke");
    expect(run.trace.some((line) => line.endsWith("openWindow preview"))).toBe(false);
  }, 60_000);
}
