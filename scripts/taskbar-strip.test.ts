import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";
import { buildWatchdog } from "./build-watchdog";

// The dock embeds the watchdog, which is faked below.
buildWatchdog(true);
const realWatchdog = { ...(await import("../src/native/watchdog")) };

// Explorer's taskbar at the bottom of the screen: it reserves its strip unless it auto-hides.
const explorer = { autoHide: false, visible: true };
/** ABM_SETSTATE messages Explorer drops: its thread too busy to answer them (the tray host's forward gives up). */
const busy = { drop: 0 };
/**
 * Explorer moving its taskbar back onto the screen `ms` after auto-hide goes off (`at`: when it
 * lands; off the bottom edge until then), or not running at all (`gone`).
 */
const landing = { ms: 0, at: 0, gone: false };
const realFfi = { ...ffi };
const realTarve = { ...tarve };
// No window has these handles: a call that got past the fakes would reach nothing.
const TRAY = 0x7fff0001;
const DOCK = 0x7fff0002;
/** The windows EnableWindow turned on or off, in order. */
const enabled: [hwnd: number, on: number][] = [];
const user32: Record<string, (...args: any[]) => unknown> = {
  FindWindowExW: () => (landing.gone ? 0 : TRAY),
  EnableWindow: (hwnd: number, on: number) => (enabled.push([Number(hwnd), on]), 0),
  GetWindowThreadProcessId: () => 1,
  IsWindowVisible: () => (explorer.visible ? 1 : 0),
  ShowWindowAsync: (_hwnd, cmd: number) => {
    // What a kill or crash right then would leave the watchdog and the next dock.
    if (cmd === 0) hides.push({ told: [...keeper.told], kept: kept() });
    explorer.visible = cmd !== 0;
    return 1;
  },
  ShowWindow: (_hwnd, cmd: number) => ((explorer.visible = cmd !== 0), 1),
  // On its monitor, the bottom of a 2560x1600 screen; the taskbar off its bottom edge until it lands.
  GetWindowRect: (hwnd, rect: Uint8Array) => (new Int32Array(rect.buffer, rect.byteOffset, 4).set(hwnd === TRAY && performance.now() < landing.at ? [0, 1598, 2560, 1646] : [0, 1552, 2560, 1600]), 1),
  MonitorFromWindow: () => 1,
  GetMonitorInfoW: (_monitor, info: Uint8Array) => {
    const rects = new Int32Array(info.buffer, info.byteOffset, 9);
    rects.set([0, 0, 2560, 1600, 0, 0, 2560, 1528], 1);
    return 1;
  },
  // shell32's, through the same fake: ABM_SETSTATE, the state in APPBARDATA's lParam; ABM_GETSTATE.
  SHAppBarMessage: (message: number, data: Uint8Array) => {
    if (message === 4) return explorer.autoHide ? 1 : 0;
    if (message === 10) {
      if (busy.drop > 0) busy.drop--;
      else {
        const autoHide = (new DataView(data.buffer, data.byteOffset).getUint32(40, true) & 1) !== 0;
        if (explorer.autoHide && !autoHide) landing.at = performance.now() + landing.ms;
        explorer.autoHide = autoHide;
      }
    }
    return 1;
  },
};
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(user32, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
}));
mock.module("@tarve/core", () => ({
  ...realTarve,
  setWindowPeek() {},
  // The user32 worker's ShowWindow (showWindowOffThread) and the shell32 worker's SHAppBarMessage, on the fake taskbar.
  openPluginLibrary: (path: string, symbols: any, owner: string) =>
    path === "user32.dll"
      ? { symbols: { ShowWindow: async (_hwnd: number, cmd: number) => ((explorer.visible = cmd !== 0), 1), SetWindowPos: async () => 0 } }
      : path === "shell32.dll"
        ? { symbols: { SHAppBarMessage: async (message: number, data: Uint8Array) => user32.SHAppBarMessage!(message, data) } }
        : realTarve.openPluginLibrary(path, symbols, owner),
}));
let pids = 0;
// Resolves with its pid once the watchdog is armed.
const armed = async () => ++pids;
let watchdog: () => Promise<number> = armed;
/** What the dock handed the watchdog (taskbarHidden), whether the watchdog took it, and how often it was told the taskbar was given back. */
const keeper = { told: [] as number[], takes: true, restored: 0 };
/** Ends the watchdog of each pid the dock watches (watchdogEnded), as Task Manager or a crash does. */
const endWatchdog = new Map<number, () => void>();
mock.module("../src/native/watchdog", () => ({
  ...realWatchdog,
  startWatchdog: () => watchdog(),
  watchdogEnded: (pid: number) => new Promise<void>((resolve) => endWatchdog.set(pid, resolve)),
  taskbarHidden: (bits: number) => (keeper.told.push(bits), keeper.takes),
  taskbarRestored: () => void keeper.restored++,
}));
/** A full disk: every write refused with ENOSPC. */
const disk = { full: false };
const realFs = { ...(await import("node:fs")) };
mock.module("node:fs", () => ({
  ...realFs,
  writeSync: (...args: Parameters<typeof realFs.writeSync>) => {
    if (disk.full) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    return realFs.writeSync(...args);
  },
}));
/** The exit handlers docks registered: what process.exit runs (an update's restart exits so), last one last. */
const exitHandlers: (() => void)[] = [];
const realExit = { ...(await import("../src/services/exit")) };
mock.module("../src/services/exit", () => ({ ...realExit, onExit: (fn: () => void) => (exitHandlers.push(fn), () => {}) }));
/** Who hears the shell's events (a session end among them). */
const shellListeners = new Set<(event: { type: string }) => void>();
const realShellEvents = { ...(await import("../src/native/shell-events")) };
mock.module("../src/native/shell-events", () => ({
  ...realShellEvents,
  onShellEvent: (listener: (event: { type: string }) => void) => (shellListeners.add(listener), () => void shellListeners.delete(listener)),
}));

const realAppData = process.env.APPDATA;
const sandbox = mkdtempSync(join(tmpdir(), "windowsbar-strip-"));
process.env.APPDATA = sandbox;
const { configDir } = await import("../src/config");
const { DockWindow } = await import("../src/native/dock-window");
process.env.APPDATA = realAppData;
mock.module("../src/native/ffi", () => realFfi);
/**
 * How far the dock's clock (performance.now) runs ahead of the real one: a watchdog's long run
 * without the wait. Only ever moved on, while nothing the dock times is under way.
 */
const clock = { ahead: 0 };
const realNow = performance.now.bind(performance);
const clockSpy = spyOn(performance, "now").mockImplementation(() => realNow() + clock.ahead);
afterAll(() => {
  clockSpy.mockRestore();
  mock.module("@tarve/core", () => realTarve);
  mock.module("../src/native/watchdog", () => realWatchdog);
  mock.module("node:fs", () => realFs);
  mock.module("../src/services/exit", () => realExit);
  mock.module("../src/native/shell-events", () => realShellEvents);
  rmSync(sandbox, { recursive: true, force: true });
});

let workAreaChanged = () => {};
const screen = { primary: true, x: 0, y: 0, width: 2560, height: 1600, scale: 1.5, workArea: { x: 0, y: 0, width: 2560, height: 1528 } };
const app: any = {
  nativeHandle: () => DOCK,
  screens: async () => ({ screens: [screen] }),
  screen: async () => screen,
  onScreensChange: (fn: () => void) => ((workAreaChanged = fn), () => {}),
  onAppBarChange: () => () => {},
  appBar() {},
  setBounds() {},
  taskbarState: async () => ({ autoHide: explorer.autoHide, alwaysOnTop: false }),
  setTaskbarState: async (state: { autoHide: boolean }) => ((explorer.autoHide = state.autoHide), { ...state }),
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A dock that hides Explorer's taskbar, for `fn`; it quits after. */
type Dock = ReturnType<typeof DockWindow.attach>;

const FULL_BAR = { mode: "full", align: "center", reserveSpace: true, hideNativeTaskbar: true, bottomMargin: 8, stripOverlap: 0, barHeight: 48, edge: "bottom" } as const;

/** A full bar on `dockApp`, which hides Explorer's taskbar: shown and not auto-hidden until then, or as `found`. */
function attach(dockApp: any, found = { autoHide: false, visible: true }): Dock {
  expect(configDir.startsWith(sandbox)).toBe(true);
  mkdirSync(configDir, { recursive: true });
  Object.assign(explorer, found);
  return DockWindow.attach(dockApp, FULL_BAR);
}

async function withDock(fn: (dock: Dock) => Promise<void>) {
  const dock = attach(app);
  try {
    await fn(dock);
  } finally {
    dock.dispose();
    await dock.settleTaskbar();
  }
}

async function until(ok: () => boolean, ms = 5000) {
  for (const end = performance.now() + ms; !ok() && performance.now() < end; ) await Bun.sleep(10);
}

test("the dock takes the bottom of the screen back when auto-hide is turned off outside it", () =>
  withDock(async () => {
    await settle();
    expect(explorer).toEqual({ autoHide: true, visible: false });

    // Windows' settings, or another program: the taskbar stays hidden, and its strip is reserved again.
    explorer.autoHide = false;
    workAreaChanged();
    await settle();
    expect(explorer).toEqual({ autoHide: true, visible: false });
  }));

test("Explorer's taskbar is hidden only once the watchdog is armed", async () => {
  let arm: ((pid: number) => void) | undefined;
  watchdog = () => new Promise((resolve) => (arm = resolve));
  try {
    await withDock(async () => {
      await settle();
      expect(explorer).toEqual({ autoHide: false, visible: true });
      arm!(1);
      await settle();
      expect(explorer).toEqual({ autoHide: true, visible: false });
    });
  } finally {
    watchdog = armed;
  }
});

const failed = new Error("Watchdog launch failed: 1 Explorer's taskbar is not running");

const SHOWN = { autoHide: false, visible: true };

test("with no watchdog alive, Windows' taskbar is left shown, a disk with room all the same; another is tried every 10 s, and the taskbar hidden once one has stayed alive 10 s", async () => {
  clean();
  let launches = 0;
  watchdog = async () => (++launches === 1 ? Promise.reject(failed) : armed());
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await withDock(async () => {
      await settle();
      expect({ launches, explorer, hides }).toEqual({ launches: 1, explorer: SHOWN, hides: [] });
      expect(logged.mock.calls).toEqual([["[dock] watchdog", failed]]);
      await Bun.sleep(9000);
      expect({ launches, explorer }).toEqual({ launches: 1, explorer: SHOWN });
      await until(() => launches === 2, 3000);
      await Bun.sleep(8500);
      expect({ launches, explorer }).toEqual({ launches: 2, explorer: SHOWN });
      await until(() => !explorer.visible, 3000);
      expect({ launches, explorer }).toEqual({ launches: 2, explorer: { autoHide: true, visible: false } });
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
    clean();
  }
}, 40_000);

test("a watchdog that ends after a run (Task Manager, a crash) is started again at once, Windows' taskbar hidden meanwhile", async () => {
  clean();
  let launches = 0;
  watchdog = async () => (++launches, armed());
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await withDock(async () => {
      await settle();
      expect({ launches, explorer }).toEqual({ launches: 1, explorer: { autoHide: true, visible: false } });
      clock.ahead += 10_000;
      endWatchdog.get(pids)!();
      await settle();
      expect({ launches, explorer }).toEqual({ launches: 2, explorer: { autoHide: true, visible: false } });
      expect(logged.mock.calls).toEqual([["[dock] the watchdog ended: another is started"]]);
      // And the one started then, too.
      clock.ahead += 10_000;
      endWatchdog.get(pids)!();
      await settle();
      expect({ launches, explorer }).toEqual({ launches: 3, explorer: { autoHide: true, visible: false } });
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
    clean();
  }
});

test("a watchdog that ends after a run, none starting again: Windows' taskbar is given back at once", async () => {
  clean();
  let launches = 0;
  watchdog = async () => (++launches === 2 ? Promise.reject(failed) : armed());
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await withDock(async () => {
      await settle();
      expect(explorer).toEqual({ autoHide: true, visible: false });
      clock.ahead += 10_000;
      endWatchdog.get(pids)!();
      // Given back, and seen to hold: no watchdog is left to give the state back after an exit.
      await until(() => keeper.restored > 0);
      expect({ launches, explorer, kept: kept(), restored: keeper.restored }).toEqual({ launches: 2, explorer: SHOWN, kept: null, restored: 1 });
      expect(logged).toHaveBeenCalledWith("[dock] watchdog", failed);
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
    clean();
  }
});

test("a watchdog that ends right after it starts is not started again at once: Windows' taskbar is shown, one log line for the run of them, and hidden again only once a watchdog has stayed alive 10 s", async () => {
  clean();
  let launches = 0;
  watchdog = async () => (++launches, armed());
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    await withDock(async () => {
      await settle();
      expect(explorer).toEqual({ autoHide: true, visible: false });
      endWatchdog.get(pids)!();
      await until(() => explorer.visible);
      await Bun.sleep(1500);
      expect({ launches, explorer }).toEqual({ launches: 1, explorer: SHOWN });
      // Tried again 10 s later; that one ends as fast.
      await until(() => launches === 2, 10_000);
      endWatchdog.get(pids)!();
      // And 10 s later again; that one stays.
      await until(() => launches === 3, 11_000);
      await Bun.sleep(8500);
      expect({ launches, explorer, hides: hides.length }).toEqual({ launches: 3, explorer: SHOWN, hides: 1 });
      await until(() => !explorer.visible, 3000);
      expect({ launches, explorer, hides: hides.length }).toEqual({ launches: 3, explorer: { autoHide: true, visible: false }, hides: 2 });
      expect(logged.mock.calls.map(([first, error]) => [first, (error as Error | undefined)?.message])).toEqual([["[dock] watchdog", "The watchdog ended right after it started"]]);
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
    clean();
  }
}, 45_000);

test("a watchdog that could not start is started again when the taskbar is to be hidden next, and not again once armed", async () => {
  let launches = 0;
  watchdog = async () => (++launches === 1 ? Promise.reject(failed) : 1);
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const hideAgain = async (dock: Dock) => {
    dock.update({ mode: "floating", hideNativeTaskbar: false });
    await until(() => explorer.visible && !explorer.autoHide);
    dock.update({ mode: "full", hideNativeTaskbar: true });
    await until(() => !explorer.visible && explorer.autoHide);
  };
  try {
    await withDock(async (dock) => {
      await settle();
      expect(launches).toBe(1);
      await hideAgain(dock);
      expect(launches).toBe(2);
      expect(explorer).toEqual({ autoHide: true, visible: false });
      // Armed, it watches for the rest of the dock's life.
      await hideAgain(dock);
      expect(launches).toBe(2);
    });
  } finally {
    logged.mockRestore();
    watchdog = armed;
  }
});

const SNAPSHOT = join(configDir, "taskbar-state.json");

/** The snapshot's text; null when there is no file there. */
function kept(): string | null {
  try {
    return readFileSync(SNAPSHOT, "utf8");
  } catch {
    return null;
  }
}
/** What the watchdog and the snapshot held each time Explorer's taskbar was hidden. */
const hides: { told: number[]; kept: string | null }[] = [];

/** No snapshot, nothing written or told yet, a disk with room. */
function clean() {
  mkdirSync(configDir, { recursive: true });
  for (const path of [SNAPSHOT, `${SNAPSHOT}.tmp`]) {
    if (existsSync(path) && statSync(path).isFile()) chmodSync(path, 0o666);
    rmSync(path, { recursive: true, force: true });
  }
  Object.assign(keeper, { told: [], takes: true, restored: 0 });
  hides.length = 0;
  disk.full = false;
  Object.assign(landing, { ms: 0, at: 0, gone: false });
}

/**
 * The app of a docked window that closes as Tarve's does, asked to (close()) or lost (lose()): the
 * AppBar goes with the window, which moves the work area (a screens change), then the window is
 * closed, and every request it has not answered is turned away, as is any asked after. Explorer
 * answers 20 ms after a request; app.appBar(null) moves the work area too.
 */
function closingApp() {
  const screensListeners = new Set<() => void>();
  const unanswered = new Set<(error: Error) => void>();
  let docked = false;
  let ended = false;
  let closedNow = () => {};
  const closed = new Promise<void>((resolve) => (closedNow = resolve));
  const moveWorkArea = () => {
    for (const listener of [...screensListeners]) listener();
  };
  const request = <T>(answer: () => T) =>
    new Promise<T>((resolve, reject) => {
      if (ended) return reject(new Error("Native window is closed"));
      const turnAway = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => {
        unanswered.delete(turnAway);
        resolve(answer());
      }, 20);
      unanswered.add(turnAway);
    });
  const end = () => {
    if (docked) {
      docked = false;
      setTimeout(moveWorkArea, 1);
    }
    setTimeout(() => {
      ended = true;
      const error = new Error("Native window closed");
      for (const turnAway of [...unanswered]) turnAway(error);
      unanswered.clear();
      closedNow();
    }, 5);
  };
  return {
    ...app,
    closed,
    moveWorkArea,
    onScreensChange: (listener: () => void) => (screensListeners.add(listener), () => void screensListeners.delete(listener)),
    appBar(edge: string | null) {
      if (ended) return;
      const was = docked;
      docked = edge !== null;
      if (was && !docked) setTimeout(moveWorkArea, 1);
    },
    taskbarState: () => request(() => ({ autoHide: explorer.autoHide, alwaysOnTop: false })),
    setTaskbarState: (state: { autoHide: boolean }) => request(() => ((explorer.autoHide = state.autoHide), { ...state })),
    close: end,
    lose: end,
  };
}

/** A docked full bar on its own closing app, with Explorer's taskbar hidden. */
async function dockedBar() {
  clean();
  const dockApp = closingApp();
  const dock = attach(dockApp);
  dock.setContentSize(1200, 48);
  // Two requests to Explorer: its state, then auto-hide.
  await Bun.sleep(100);
  expect(explorer).toEqual({ autoHide: true, visible: false });
  return { dockApp, dock };
}

/** main.tsx once the app has closed: the dock lets go and gives the taskbar back before the exit. */
async function shutdown(dockApp: ReturnType<typeof closingApp>, dock: Dock) {
  await dockApp.closed;
  dock.dispose();
  await dock.settleTaskbar();
}

test("a quit gives Explorer's taskbar back, logs nothing though the closing window's AppBar moves the work area, and leaves the snapshot to the watchdog", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { dockApp, dock } = await dockedBar();
    // main.tsx's quit.
    dock.close();
    await shutdown(dockApp, dock);
    expect(logged.mock.calls).toEqual([]);
    expect(explorer).toEqual({ autoHide: false, visible: true });
    // Explorer may still hide its taskbar after the exit: the watchdog checks it once more then, and drops the snapshot.
    expect(readFileSync(SNAPSHOT, "utf8")).toBe("0");
  } finally {
    logged.mockRestore();
  }
});

test("a quit whose auto-hide change Explorer drops, too busy to answer, gives it again until the taskbar holds it", async () => {
  const { dockApp, dock } = await dockedBar();
  busy.drop = 1;
  dock.close();
  await shutdown(dockApp, dock);
  expect(explorer).toEqual({ autoHide: false, visible: true });
  expect(busy.drop).toBe(0);
});

test("a dock reads and writes the snapshot only once its watchdog is armed: an older dock's watchdog may drop it until then", async () => {
  // Left by the older dock, whose watchdog is giving the taskbar back.
  writeFileSync(SNAPSHOT, "0");
  let arm: ((pid: number) => void) | undefined;
  watchdog = () => new Promise((resolve) => (arm = resolve));
  try {
    await withDock(async () => {
      await settle();
      // That watchdog saw the taskbar hold and dropped the snapshot; then this dock's is armed.
      rmSync(SNAPSHOT);
      arm!(1);
      await settle();
      expect(explorer).toEqual({ autoHide: true, visible: false });
      expect(readFileSync(SNAPSHOT, "utf8")).toBe("0");
    });
  } finally {
    watchdog = armed;
  }
});

test("a quit while a re-hide waits on Explorer logs nothing it turned away, gives the taskbar back and leaves the snapshot to the watchdog", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { dockApp, dock } = await dockedBar();
    // Auto-hide turned off outside the dock: it asks Explorer for it again, and quits meanwhile.
    explorer.autoHide = false;
    dockApp.moveWorkArea();
    await Bun.sleep(2);
    dock.close();
    await shutdown(dockApp, dock);
    expect(logged.mock.calls).toEqual([]);
    expect(explorer).toEqual({ autoHide: false, visible: true });
    // The call turned away may still reach Explorer: the watchdog gives the taskbar back once more after the exit.
    expect(readFileSync(SNAPSHOT, "utf8")).toBe("0");
  } finally {
    logged.mockRestore();
  }
});

test("a window lost without a quit still logs the taskbar request it turned away, and the taskbar is given back", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { dockApp, dock } = await dockedBar();
    explorer.autoHide = false;
    dockApp.moveWorkArea();
    await Bun.sleep(2);
    dockApp.lose();
    await shutdown(dockApp, dock);
    expect(logged).toHaveBeenCalledWith("[dock] taskbar", expect.objectContaining({ message: "Native window closed" }));
    expect(explorer).toEqual({ autoHide: false, visible: true });
    expect(readFileSync(SNAPSHOT, "utf8")).toBe("0");
  } finally {
    logged.mockRestore();
  }
});

/** What Windows' taskbar showed when the dock's app was closed: Explorer's state, and whether the taskbar had landed on screen. */
function watchClose(dockApp: ReturnType<typeof closingApp>) {
  const seen = { at: -1, taskbar: {} as { autoHide: boolean; visible: boolean; landed: boolean } };
  const close = dockApp.close;
  dockApp.close = () => {
    Object.assign(seen, { at: performance.now(), taskbar: { ...explorer, landed: performance.now() >= landing.at } });
    close();
  };
  return seen;
}

test("a quit keeps the dock's window until Windows' taskbar is on screen beneath it, then closes it; from the quit it takes no input", async () => {
  const { dockApp, dock } = await dockedBar();
  // Explorer brings its taskbar onto the screen 150 ms after auto-hide goes off.
  landing.ms = 150;
  const seen = watchClose(dockApp);
  enabled.length = 0;
  const quit = performance.now();
  dock.close();
  expect(enabled).toEqual([[DOCK, 0]]);
  await shutdown(dockApp, dock);
  expect(enabled).toEqual([[DOCK, 0]]);
  expect(seen.taskbar).toEqual({ autoHide: false, visible: true, landed: true });
  expect(seen.at - quit).toBeGreaterThanOrEqual(150);
  expect(seen.at - quit).toBeLessThan(1000);
  expect(explorer).toEqual({ autoHide: false, visible: true });
});

test("a quit waits no longer than 1 s for a slow Explorer, and not at all with Explorer not running: the dock goes as it would without the wait", async () => {
  for (const explorerIs of ["slow", "gone"] as const) {
    const { dockApp, dock } = await dockedBar();
    if (explorerIs === "slow") landing.ms = 60_000;
    else landing.gone = true;
    const seen = watchClose(dockApp);
    const quit = performance.now();
    dock.close();
    await dockApp.closed;
    const waited = seen.at - quit;
    expect({ explorerIs, waited: explorerIs === "slow" ? waited >= 1000 && waited < 1300 : waited < 100 }).toEqual({ explorerIs, waited: true });
    await shutdown(dockApp, dock);
  }
}, 20_000);

test("an exit with Windows' taskbar hidden (an update's restart) gives it back and holds the dock's window until the taskbar is on screen; a session end does not wait for it", async () => {
  for (const end of ["exit", "session end"] as const) {
    const { dock } = await dockedBar();
    landing.ms = 150;
    const began = performance.now();
    if (end === "exit") exitHandlers.at(-1)!();
    else for (const listener of [...shellListeners]) listener({ type: "sessionEnd" });
    const took = performance.now() - began;
    expect({ end, explorer, landed: performance.now() >= landing.at }).toEqual({ end, explorer: { autoHide: false, visible: true }, landed: end === "exit" });
    expect({ end, took: end === "exit" ? took >= 140 && took < 1000 : took < 100 }).toEqual({ end, took: true });
    dock.dispose();
    await dock.settleTaskbar();
  }
});

test("an exit lets go of the dock's strip before it holds for Windows' taskbar, though a taskbar call is still queued; a docking queued is not sent after", async () => {
  for (const queued of ["docking", "release"] as const) {
    const { dockApp, dock } = await dockedBar();
    // Past the pause between dockings.
    await Bun.sleep(450);
    landing.ms = 150;
    // Auto-hide turned off outside the dock: it asks Explorer for it again, 20 ms away.
    explorer.autoHide = false;
    dockApp.moveWorkArea();
    await Bun.sleep(2);
    const sent: (string | null)[] = [];
    const appBar = dockApp.appBar;
    dockApp.appBar = (edge: string | null) => (sent.push(edge), appBar(edge));
    // Queued behind that call: a docking (a new bar height), or the strip let go (space no longer reserved).
    dock.update(queued === "docking" ? { barHeight: 56 } : { reserveSpace: false });
    await Bun.sleep(1);
    expect({ queued, sent }).toEqual({ queued, sent: [] });
    exitHandlers.at(-1)!();
    const held = [...sent];
    await dock.settleTaskbar();
    await Bun.sleep(50);
    expect({ queued, held: held.at(-1), after: sent.slice(held.length).filter((edge) => edge !== null) }).toEqual({ queued, held: null, after: [] });
    dock.dispose();
  }
});

/** taskbar-state.json as each case leaves it, and whether the dock can write it. */
const SNAPSHOTS: Record<string, { leave: () => void; writable: boolean }> = {
  garbage: { leave: () => writeFileSync(SNAPSHOT, "hidden"), writable: true },
  empty: { leave: () => writeFileSync(SNAPSHOT, ""), writable: true },
  // Made, then the power went before anything was written: an exclusive write left the snapshot so, the new one only its temporary file.
  "cut between create and write": { leave: () => (writeFileSync(SNAPSHOT, ""), writeFileSync(`${SNAPSHOT}.tmp`, "")), writable: true },
  "a directory": { leave: () => mkdirSync(SNAPSHOT), writable: false },
  unwritable: { leave: () => (writeFileSync(SNAPSHOT, "x"), chmodSync(SNAPSHOT, 0o444)), writable: false },
  "a full disk": { leave: () => (writeFileSync(SNAPSHOT, "hidden"), (disk.full = true)), writable: false },
};

/**
 * A dock started on Explorer's taskbar as `found`, with the snapshot as `leave` left it, then quit:
 * what Explorer's taskbar, the watchdog and the snapshot held while it ran, at each hide, and after.
 */
async function startAndQuit(leave: () => void, found: { autoHide: boolean; visible: boolean }) {
  clean();
  const before = (leave(), kept());
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const dockApp = closingApp();
    const dock = attach(dockApp, found);
    dock.setContentSize(1200, 48);
    await dock.settleTaskbar();
    const running = { explorer: { ...explorer }, told: [...keeper.told], kept: kept(), hides: [...hides] };
    // Explorer showing its taskbar again, or auto-hide turned off: the dock hides it again if it hid it.
    dockApp.moveWorkArea();
    await dock.settleTaskbar();
    const later = { ...explorer };
    dock.close();
    await shutdown(dockApp, dock);
    return { before, running, later, quit: { ...explorer }, logged: logged.mock.calls.map((call) => String(call[0])) };
  } finally {
    logged.mockRestore();
    clean();
  }
}

const HIDDEN = { autoHide: true, visible: false };

test("shown at start, whatever the snapshot holds (garbage, empty, cut short, a directory, unwritable, a full disk), Windows' taskbar has its own state handed over before it is hidden, given back by a quit, and the snapshot repaired where it can be", async () => {
  for (const [name, { leave, writable }] of Object.entries(SNAPSHOTS)) {
    for (const autoHide of [false, true]) {
      const run = await startAndQuit(leave, { autoHide, visible: true });
      const own = autoHide ? 1 : 0;
      const snapshot = writable ? String(own) : run.before;
      expect({ name, autoHide, running: run.running, later: run.later, quit: run.quit }).toEqual({
        name,
        autoHide,
        running: { explorer: HIDDEN, told: [own], kept: snapshot, hides: [{ told: [own], kept: snapshot }] },
        later: HIDDEN,
        quit: { autoHide, visible: true },
      });
    }
  }
}, 60_000);

test("hidden at start by a dock before, with no state known (garbage, empty, cut short, a directory, unwritable, a full disk), Windows' taskbar is given back shown without auto-hide, and the snapshot repaired where it can be", async () => {
  for (const [name, { leave, writable }] of Object.entries(SNAPSHOTS)) {
    const run = await startAndQuit(leave, HIDDEN);
    const snapshot = writable ? "0" : run.before;
    expect({ name, running: run.running, quit: run.quit }).toEqual({
      name,
      running: { explorer: HIDDEN, told: [0], kept: snapshot, hides: [{ told: [0], kept: snapshot }] },
      quit: { autoHide: false, visible: true },
    });
  }
}, 60_000);

test("hidden at start by a dock before, Windows' taskbar gets back the state that dock's snapshot holds", async () => {
  const run = await startAndQuit(() => writeFileSync(SNAPSHOT, "1\r\n"), HIDDEN);
  expect({ running: run.running, quit: run.quit }).toEqual({
    running: { explorer: HIDDEN, told: [1], kept: "1", hides: [{ told: [1], kept: "1" }] },
    quit: { autoHide: true, visible: true },
  });
});

test("shown at start as a dock keeps it (auto-hide on), with a snapshot not given back yet (a power cut, a kill then the Start key, Explorer back while the watchdog waits), Windows' taskbar gets back the snapshot's state", async () => {
  for (const left of ["0", "2"]) {
    const run = await startAndQuit(() => writeFileSync(SNAPSHOT, left), { autoHide: true, visible: true });
    expect({ left, told: run.running.told, kept: run.running.kept, quit: run.quit }).toEqual({ left, told: [Number(left)], kept: left, quit: { autoHide: false, visible: true } });
  }
}, 30_000);

test("shown at start as no dock keeps it (auto-hide off at the bottom), Windows' taskbar keeps the auto-hide the user chose since a snapshot was left, and the snapshot follows it", async () => {
  const run = await startAndQuit(() => writeFileSync(SNAPSHOT, "1"), { autoHide: false, visible: true });
  expect({ told: run.running.told, kept: run.running.kept, quit: run.quit }).toEqual({ told: [0], kept: "0", quit: { autoHide: false, visible: true } });
});

test("with its state taken neither by the disk nor by the watchdog, Windows' taskbar is never hidden, by the start or a re-hide, and a quit leaves it as it was", async () => {
  // A watchdog without the state, a directory in the snapshot's place.
  const run = await startAndQuit(() => {
    keeper.takes = false;
    mkdirSync(SNAPSHOT);
  }, { autoHide: false, visible: true });
  const shown = { autoHide: false, visible: true };
  expect({ explorer: run.running.explorer, hides: run.running.hides, later: run.later, quit: run.quit }).toEqual({ explorer: shown, hides: [], later: shown, quit: shown });
  expect(run.logged).toContain("[dock] Windows' taskbar is left shown: neither the disk nor the watchdog took its state");
});