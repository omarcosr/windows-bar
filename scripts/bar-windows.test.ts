import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";

/**
 * The buttons a bar lists, in a process of its own with a sandbox APPDATA: `bar` is "main" or the
 * display origin of another bar ("1920,0"), `multiMonitor` the setting, `prefs` Windows' taskbar
 * settings, `placed` the other displays whose bar the main one was told lies in its place before it
 * lists (both by default). Windows A (editor) and B (terminal) are on the primary display, C (browser)
 * on 1920,0 and D (player) on 3840,0. `steps` runs after the first refresh; each `refresh()` notes the
 * apps listed. Its input stays open, as the main bar holds another bar's (runtime/bar-channel.ts): closed, it ends.
 */
async function listed(options: { bar: string; multiMonitor: string; prefs?: Record<string, unknown>; placed?: { x: number; y: number }[]; steps?: string }): Promise<{ apps: string[]; active: string }[]> {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-windows-"));
  const placed = options.placed ?? [{ x: 1920, y: 0 }, { x: 3840, y: 0 }];
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, multiMonitor: options.multiMonitor, widgets: [] }));
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
        import { mock } from "bun:test";
        ${options.bar === "main" ? "" : `process.argv.push("--bar", ${JSON.stringify(options.bar)});`}
        const win32 = await import("./src/native/win32.ts");
        const worker = await import("./src/services/shell-worker.ts");
        const events = await import("./src/native/shell-events.ts");
        // No window has these handles.
        const A = 0x7fff0011, B = 0x7fff0012, C = 0x7fff0013, D = 0x7fff0014;
        const names = { [A]: "editor.exe", [B]: "terminal.exe", [C]: "browser.exe", [D]: "player.exe" };
        const at = { front: A, display: { [A]: [0, 0], [B]: [0, 0], [C]: [1920, 0], [D]: [3840, 0] } };
        const window = (hwnd) => ({ hwnd, title: names[hwnd], exe: names[hwnd], pid: hwnd, minimized: false });
        const known = { get: () => "", wait: async () => "", forget() {}, retain() {} };
        const shell = new Set();
        mock.module("./src/native/win32.ts", () => ({
          ...win32,
          foregroundWindow: () => at.front,
          listTaskbarWindows: () => [A, B, C, D].map(window),
          windowPid: (hwnd) => hwnd,
          exePathOf: (pid) => names[pid] ?? "",
          ownerOf: () => null,
          isWindowVisible: () => true,
          isMinimized: () => false,
          packagedAppId: () => "",
          monitorOf: (hwnd) => {
            const [left, top] = at.display[hwnd];
            const monitor = { left, top, right: left + 1920, bottom: top + 1080 };
            return { monitor, work: monitor };
          },
        }));
        mock.module("./src/services/shell-worker.ts", () => ({ ...worker, Answers: class { constructor() { return known; } }, descriptions: known, programs: known }));
        mock.module("./src/native/shell-events.ts", () => ({ ...events, onShellEvent: (fn) => (shell.add(fn), () => shell.delete(fn)) }));
        const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
        Object.assign(taskbarPrefs, ${JSON.stringify(options.prefs ?? {})});
        const { desktop, refreshWindows, setBarDisplays, windowsPoller } = await import("./src/services/windows.ts");
        const emit = (event) => { for (const fn of shell) fn(event); };
        const notes = [];
        const note = () => notes.push({ apps: desktop.apps.map((a) => a.key), active: desktop.activeKey });
        const refresh = () => (refreshWindows(), note());
        ${placed.length ? `setBarDisplays(${JSON.stringify(placed)});` : ""}
        windowsPoller.acquire();
        note();
        ${options.steps ?? ""}
        console.log(JSON.stringify(notes));
        process.exit(0);`,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    child.stdin.end();
    if (!out) throw new Error(err);
    return JSON.parse(out);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

const every = ["editor.exe", "terminal.exe", "browser.exe", "player.exe"];
const primary = ["editor.exe", "terminal.exe"];

test("with bars on the primary display only, the main bar lists as before: every window, or with Windows' own taskbars there only the primary display's", async () => {
  expect((await listed({ bar: "main", multiMonitor: "primary" }))[0]!.apps).toEqual(every);
  expect((await listed({ bar: "main", multiMonitor: "primary", prefs: { mmEnabled: true, mmMode: 2 } }))[0]!.apps).toEqual(primary);
  expect((await listed({ bar: "main", multiMonitor: "system", prefs: { mmEnabled: false, mmMode: 2 } }))[0]!.apps).toEqual(every);
}, 60_000);

test("on all taskbars (MMTaskbarMode 0) every bar lists every window", async () => {
  const prefs = { mmEnabled: true, mmMode: 0 };
  expect((await listed({ bar: "main", multiMonitor: "system", prefs }))[0]!.apps).toEqual(every);
  expect((await listed({ bar: "1920,0", multiMonitor: "system", prefs }))[0]!.apps).toEqual(every);
}, 60_000);

test("on the main taskbar and where the window is open (MMTaskbarMode 1) the others list their own display's", async () => {
  const prefs = { mmEnabled: true, mmMode: 1 };
  expect((await listed({ bar: "main", multiMonitor: "all", prefs }))[0]!.apps).toEqual(every);
  expect((await listed({ bar: "1920,0", multiMonitor: "all", prefs }))[0]!.apps).toEqual(["browser.exe"]);
}, 60_000);

test("only where the window is open (MMTaskbarMode 2), or bars on every display while Windows' are on one: each bar its own display's", async () => {
  for (const [multiMonitor, prefs] of [["system", { mmEnabled: true, mmMode: 2 }], ["all", { mmEnabled: false, mmMode: 0 }]] as const) {
    expect((await listed({ bar: "main", multiMonitor, prefs }))[0]!.apps).toEqual(primary);
    expect((await listed({ bar: "1920,0", multiMonitor, prefs }))[0]!.apps).toEqual(["browser.exe"]);
    expect((await listed({ bar: "3840,0", multiMonitor, prefs }))[0]!.apps).toEqual(["player.exe"]);
  }
}, 60_000);

/** Past the 30 ms a burst of shell events is coalesced in (scheduleRefresh). */
const settle = `await new Promise((r) => setTimeout(r, 50));`;

test("a window on a display without a placed bar of ours has its button on the main bar, from the start, until that bar lies in its place", async () => {
  const place = (displays: string) => `setBarDisplays(${displays}); note();`;
  const notes = await listed({ bar: "main", multiMonitor: "all", placed: [], steps: place("[{ x: 1920, y: 0 }]") + place("[{ x: 1920, y: 0 }, { x: 3840, y: 0 }]") + place("[{ x: 3840, y: 0 }]") + place("[]") });
  expect(notes.map((n) => n.apps)).toEqual([every, [...primary, "player.exe"], primary, [...primary, "browser.exe"], every]);
  const system = await listed({ bar: "main", multiMonitor: "system", prefs: { mmEnabled: true, mmMode: 2 }, placed: [] });
  expect(system[0]!.apps).toEqual(every);
}, 60_000);

test("a window moved to another display changes bar at once", async () => {
  const steps = `at.display[C] = [0, 0]; emit({ type: "moved", hwnd: C }); note(); ${settle} at.display[A] = [1920, 0]; emit({ type: "moved", hwnd: A }); note();`;
  expect((await listed({ bar: "main", multiMonitor: "all", steps })).map((n) => n.apps)).toEqual([primary, every.slice(0, 3), ["terminal.exe", "browser.exe"]]);
  expect((await listed({ bar: "1920,0", multiMonitor: "all", steps })).map((n) => n.apps)).toEqual([["browser.exe"], [], ["editor.exe"]]);
}, 60_000);

test("the app in front is marked on the bar that lists its window, and only there", async () => {
  const steps = `at.front = C; refresh();`;
  expect((await listed({ bar: "main", multiMonitor: "all", steps })).map((n) => n.active)).toEqual(["editor.exe", ""]);
  expect((await listed({ bar: "1920,0", multiMonitor: "all", steps })).map((n) => n.active)).toEqual(["", "browser.exe"]);
}, 60_000);

test("the other displays' bars combine buttons as Windows' other taskbars (MMTaskbarGlomLevel)", async () => {
  const glom = async (bar: string) => (await listed({ bar, multiMonitor: "all", prefs: { glom: 2, mmGlom: 1 }, steps: `const { barGlom } = await import("./src/services/windows.ts"); notes.push(barGlom());` }))[1];
  expect(await glom("main")).toBe(2 as never);
  expect(await glom("1920,0")).toBe(1 as never);
}, 60_000);
