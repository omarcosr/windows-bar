/**
 * A machine that answers nothing, for a script that presses the bar's buttons (a widget's click, a
 * hover, a wheel) or mounts its widgets, the dock or a gallery page, without opening, muting,
 * launching, hosting, sending or writing anything for real, or reading the user's own files. Install
 * it before any module of the bar loads (`await installNoEffects()` first, then dynamic imports, or
 * `--preload ./scripts/no-effects-preload.ts`), call `assertInForce()`, and press only through `press()`.
 *
 * Two walls, both always up:
 * - What reaches the system: native calls (Tarve's plugin libraries, COM and callbacks, bun:ffi),
 *   Tarve's own system calls (openExternal, media sessions, toasts, windows, its clipboard and secure
 *   store), processes, workers, sockets and requests (fetch answers only what a test feeds it,
 *   `feedFetch`), file writes outside the sandbox and the temp folder, and reads of the user's profile outside them
 *   (credentials, his config). None of them ever runs: outside a press they answer with nothing (0, an
 *   empty value); inside one they throw (`refused`). Variables that point the bar at the user's own
 *   data (CLAUDE_CONFIG_DIR, CODEX_HOME…) are dropped; the profile's folders point into the sandbox.
 * - The bar's action exports (launch, ShellExecute, media, audio, brightness, theme, power, tray
 *   messages and the notification area's hosting, window activation, SendInput, sign-in pages,
 *   registry writes, its DPAPI secrets): the listed ones are recorded (`calls`) and do nothing; any
 *   other function of those modules throws inside a press.
 *
 * `renderer: true` keeps Tarve's headless test renderer, for a test that lays widgets out; the app it
 * gives goes to the widgets through `walledApp`. `windows: true` also lets a screenshot script open its
 * own windows on screen. Run in a process of its own (mock.module lasts for the whole process).
 */
import { mock } from "bun:test";
// Bound before the walls go up: the sandbox itself, and the canary's clean-up should a wall be down.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync } from "node:fs";
// mock.module patches bindings already made: the real one is kept now.
const removeCanary = unlinkSync;
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export class NoEffect extends Error {
  override name = "NoEffect";
}

/** One listed action a press asked for: `module.export` and its arguments. */
export interface Call {
  name: string;
  args: unknown[];
}

export interface Press {
  calls: Call[];
  /** What the press reached that is not listed: refused (it threw there). */
  refused: string[];
  /** The press's own error, when it threw. */
  error?: string;
}

const MARK = Symbol.for("windows-bar.no-effects");
let armed = false;
let verified = false;
const calls: Call[] = [];
const refused: string[] = [];
/** Errors of code running on the walls' empty answers, outside any press. */
export const background: string[] = [];
const requireHere = createRequire(import.meta.url);
/** Taken before the walls (under `bun test` a mocked bun:ffi reaches require too): only Tarve's renderer gets it. */
const realFfi = requireHere("bun:ffi");

/** The sandbox every file write must stay in; APPDATA, LOCALAPPDATA, TEMP and the user profile point into it. */
export let sandbox = "";
/** A test's own APPDATA, made in the temp folder before the walls went up (bunfig's preload, a child's env): kept as APPDATA and writable. */
let testAppData = "";
/** The user's profile as it was before the walls went up: nothing in it is read, outside the folders above. */
let profile: string[] = [];
/** The temp folder before the walls went up, where tests make their own folders: read freely. */
let temp = "";
let renderer = false;
/** A screenshot script's own windows on screen (createApp not headless): `windows: true`, with the renderer. */
let windows = false;

/** Whether `path` lies in `root` (or is it). */
const within = (path: string, root: string) => {
  const full = resolve(path).toLowerCase();
  const base = resolve(root).toLowerCase();
  return full === base || full.startsWith(base.endsWith(sep) ? base : base + sep);
};

function refuse(name: string): never {
  refused.push(name);
  throw new NoEffect(`no-effects: ${name} is not listed`);
}

const marked = <T extends object>(value: T): T => Object.assign(value, { [MARK]: true });
const isMarked = (value: unknown) => !!value && (typeof value === "object" || typeof value === "function") && (value as Record<symbol, unknown>)[MARK] === true;

/** Answers any use (a property, a call, a number) with nothing; never a promise. */
export const nothing: any = new Proxy(function () {}, {
  get: (_target, key) =>
    key === "then" ? undefined : key === Symbol.toPrimitive ? () => 0 : key === Symbol.iterator ? function* () {} : key === "length" ? 0 : nothing,
  apply: () => nothing,
  construct: () => nothing,
});

/** Never runs, inside a press or not (called or constructed). */
const deny = (name: string) =>
  marked(function (..._args: unknown[]) {
    refuse(name);
  });

/** Win32 functions that only read (the registry, locale formats, the pointer, a monitor): answered with nothing inside a press too. */
const NATIVE_READS = new Set(
  "RegGetValueW RegQueryValueExW RegOpenKeyExW RegCloseKey GetTimeFormatEx GetDateFormatEx GetUserDefaultLocaleName GetLocaleInfoEx GetCursorPos MonitorFromPoint MonitorFromWindow GetMonitorInfoW GetForegroundWindow GetAsyncKeyState GetKeyState GetSystemMetrics GetDpiForWindow IsWindow IsWindowVisible GetWindowRect GetTickCount64".split(" "),
);

/** This process's own memory, where a stand-in reads the arguments the bar passed by address and writes its answer. */
const memory = {
  /** The NUL-terminated UTF-16 string at `at`. */
  text: (at: unknown) => {
    let out = "";
    for (let i = 0, c: number; (c = realFfi.read.u16(at as never, i)) !== 0; i += 2) out += String.fromCharCode(c);
    return out;
  },
  /** `length` bytes at `at`, as a view a stand-in may write. */
  bytes: (at: unknown, length: number) => new Uint8Array(realFfi.toArrayBuffer(at as never, 0, length)),
};
export type StandIn = (args: unknown[], mem: typeof memory) => unknown;
const standIns = new Map<string, StandIn>();

/**
 * A test's own answer for the native function `name` ("advapi32.dll!RegGetValueW"), in place of the
 * wall's nothing, also in modules the walls loaded before the test ran; null takes it back. It is the
 * test's code: Windows' function still never runs.
 */
export function standIn(name: string, answer: StandIn | null) {
  if (answer) standIns.set(name.toLowerCase(), answer);
  else standIns.delete(name.toLowerCase());
}

/** A native function: nothing outside a press, refused inside one unless it only reads. */
function native(name: string, returns?: string, async?: boolean) {
  return marked((...args: unknown[]) => {
    if (armed && !NATIVE_READS.has(name.replace(/^.*!/, ""))) refuse(name);
    const answer = standIns.get(name.toLowerCase());
    const value = answer ? answer(args, memory) : returns === "i64" || returns === "u64" ? 0n : returns === "void" ? undefined : 0;
    return async ? Promise.resolve(value) : value;
  });
}

/** Tarve's system calls that only read or subscribe: answered with nothing inside a press too. */
const TARVE_READS = new Set(["onSystemMediaSessionsChange", "systemMediaSessions", "onSystemAppearanceChange", "fileIcon", "standardDirectories"]);

/** A system call of Tarve's: nothing outside a press, refused inside one unless it only reads. */
const quiet = (name: string) =>
  marked((..._args: unknown[]) => {
    if (armed && !TARVE_READS.has(name.replace(/^@tarve\/core /, ""))) refuse(name);
    return nothing;
  });

const base = (path: string) => String(path).replace(/^.*[\\/]/, "");

/**
 * Windows formatting dates, times and numbers in the regional format (kernel32, as the taskbar's clock
 * does): they read no file and change nothing, and a clock or a date drawn empty would hide what a
 * layout test looks for. They run for real; every other native function never does.
 */
const FORMATS = new Set(["GetTimeFormatEx", "GetDateFormatEx", "GetUserDefaultLocaleName", "GetLocaleInfoEx", "GetUserDefaultUILanguage", "LCIDToLocaleName"]);

function library(path: string, symbols: Record<string, { returns?: string; async?: boolean }>) {
  const real = (name: string, sig: unknown) => marked((realFfi.dlopen(path, { [name]: sig }) as { symbols: Record<string, (...args: unknown[]) => unknown> }).symbols[name]!);
  const fns = Object.fromEntries(
    Object.entries(symbols ?? {}).map(([name, sig]) => [name, FORMATS.has(name) && base(path).toLowerCase() === "kernel32.dll" ? real(name, sig) : native(`${base(path)}!${name}`, sig?.returns, sig?.async)]),
  );
  return marked(new Proxy({ symbols: fns, close() {} }, { get: (target, key) => (key in target ? target[key as keyof typeof target] : nothing) }));
}

// ---------- What reaches the system ----------

/** Tarve's exports that only compute or draw: they stay. Every other lowercase export is a system call. */
const TARVE_PURE = new Set(
  "activeToasts appConfigDirectory batch closestProps colorScheme compareVersions component computed createImageBitmap createRef createTextSearchController createTheme definePlugin effect expose extendTailwind findRanges glassChrome glassControl glassInk glassLens glassPopup glassSurface glassWash guidBytes hoverLens isSignal isTarvePlugin isValidVersion layoutText rerender loadImageSource clearImageSourceCache logicalArrow markPure memo normalizeHotkey onCleanup onMount over overflowVisibleCount parseCanvasFont parseOpenArgs parseSubtitles readPngRgba renderDirection resolveGlass runtimeAppMetadata shallowEqual signal store systemAppearance template textField themeColorScheme toRaw tw typeAheadMatch untrack viewport waitFor".split(" "),
);
/** Bun's own ways out; the ones Bun keeps fixed are checked by reading instead: no source of the bar uses them. */
const BUN_SYSTEM = ["spawn", "spawnSync", "connect", "listen", "serve", "udpSocket", "openInEditor", "$"];
const fixedBun: string[] = [];

/** Tarve's exports that start a native app: never, here. */
const TARVE_NEVER = new Set(["createApp", "createTestRenderer", "launchTestProcess", "render"]);

/** A test renderer's own: Tarve's headless renderer, the bridge it draws through and the app it starts (createApp, headless only). */
const RENDERER = new Set(["createTestRenderer", "BunFfiBridge"]);

function wallSystem() {
  const real = requireHere("@tarve/core") as Record<string, unknown>;
  const tarve: Record<string, unknown> = { ...real };
  for (const [key, value] of Object.entries(real)) {
    if (renderer && RENDERER.has(key)) continue;
    if (key === "BunFfiBridge") tarve[key] = deny(`@tarve/core ${key}`);
    // An object of system calls (the clipboard, the secure store): each of its functions is one.
    if (value && typeof value === "object" && !/^[A-Z]/.test(key) && Object.values(value).some((v) => typeof v === "function")) {
      const object: Record<string, unknown> = { ...(value as Record<string, unknown>) };
      for (const [method, fn] of Object.entries(object)) if (typeof fn === "function") object[method] = quiet(`@tarve/core ${key}.${method}`);
      tarve[key] = object;
      continue;
    }
    if (typeof value !== "function" || /^[A-Z]/.test(key) || TARVE_PURE.has(key)) continue;
    tarve[key] = TARVE_NEVER.has(key) ? deny(`@tarve/core ${key}`) : quiet(`@tarve/core ${key}`);
  }
  if (renderer) {
    type App = { openWindow?: (...args: unknown[]) => unknown };
    const createApp = real.createApp as (view: unknown, options?: { headless?: boolean }) => App;
    // A window that an app the wall let start opens (openWindow, which calls createApp on that app's bridge) is drawn where that app is.
    let opening = 0;
    const started = (view: unknown, options?: { headless?: boolean }) => {
      const app = createApp(view, options);
      const open = app.openWindow;
      if (typeof open === "function")
        app.openWindow = (...args: unknown[]) => {
          opening++;
          try {
            return open.apply(app, args);
          } finally {
            opening--;
          }
        };
      return app;
    };
    tarve.createApp = marked((view: unknown, options?: { headless?: boolean }) => (options?.headless || windows || opening ? started(view, options) : refuse("@tarve/core createApp (a window on screen)")));
  }
  tarve.openPluginLibrary = marked((path: string, symbols: Record<string, { returns?: string; async?: boolean }>) => library(path, symbols));
  tarve.pointerFunction = marked((_pointer: unknown, sig: { returns?: string }) => native("function pointer", sig?.returns));
  mock.module("@tarve/core", () => tarve);

  const ffi = {
    dlopen: marked((path: string, symbols: Record<string, { returns?: string }>) => library(path, symbols)),
    JSCallback: marked(
      class {
        ptr = 0;
        close() {}
      },
    ),
    // A buffer's own address (it only computes): the walled functions never touch it, the formatting ones above write their text there.
    ptr: marked((value: unknown, offset?: number) => (realFfi.ptr as (v: unknown, o?: number) => number)(value, offset)),
    toArrayBuffer: marked((_pointer: unknown, _offset: number, length: number) => new ArrayBuffer(length || 0)),
    read: new Proxy({}, { get: () => native("bun:ffi read") }),
    CString: class {
      toString() {
        return "";
      }
    },
    CFunction: deny("bun:ffi CFunction"),
    linkSymbols: deny("bun:ffi linkSymbols"),
    FFIType: {},
  };
  mock.module("bun:ffi", () => ({ ...ffi, default: ffi }));
  // ffi.ts and sqlite.ts take bun:ffi and bun:sqlite through require, which mock.module does not reach.
  const sqlite = { Database: deny("bun:sqlite Database") };
  const realModule = requireHere("node:module") as Record<string, unknown> & { createRequire: (from: string | URL) => (id: string) => unknown };
  const tarveDir = join(root, "node_modules", "@tarve");
  const createRequire = marked((from: string | URL) => {
    const real = realModule.createRequire(from);
    // A test renderer draws through Tarve's own native library, which it opens so: only Tarve's.
    if (renderer && within(String(from).startsWith("file:") ? fileURLToPath(from) : String(from), tarveDir)) return Object.assign((id: string) => (id === "bun:ffi" ? realFfi : real(id)), real);
    return Object.assign((id: string) => (id === "bun:ffi" ? ffi : id === "bun:sqlite" ? sqlite : real(id)), real);
  });
  for (const id of ["node:module", "module"]) mock.module(id, () => ({ ...realModule, createRequire, default: { ...realModule, createRequire } }));

  const processes = Object.fromEntries(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"].map((name) => [name, deny(`child_process ${name}`)]));
  for (const id of ["node:child_process", "child_process"]) mock.module(id, () => ({ ...processes, default: processes }));
  const threads = { Worker: deny("worker_threads Worker"), isMainThread: true, parentPort: null, workerData: null };
  for (const id of ["node:worker_threads", "worker_threads"]) mock.module(id, () => ({ ...threads, default: threads }));
  for (const name of ["net", "http", "https", "http2", "tls", "dgram"]) {
    const sockets = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : deny(`${name} ${String(key)}`)) });
    for (const id of [`node:${name}`, name]) mock.module(id, () => ({ default: sockets }));
  }

  const g = globalThis as Record<string, unknown>;
  g.fetch = marked((url: unknown, init?: RequestInit) => {
    if (!fed || armed) refuse(`fetch ${String(url)}`);
    fetched.push(String(url));
    return fed(String(url), init);
  });
  g.Worker = deny("Worker");
  g.WebSocket = deny("WebSocket");
  g.EventSource = deny("EventSource");
  g.XMLHttpRequest = deny("XMLHttpRequest");
  const bun = Bun as unknown as Record<string, unknown>;
  const write = bun.write as (dest: unknown, ...rest: unknown[]) => unknown;
  const replace = (name: string, value: unknown) => {
    try {
      bun[name] = value;
    } catch {}
    if (bun[name] !== value) fixedBun.push(name);
  };
  for (const name of BUN_SYSTEM) replace(name, deny(`Bun.${name}`));
  replace(
    "write",
    marked((dest: unknown, ...rest: unknown[]) => {
      const path = typeof dest === "string" ? dest : (dest as { name?: string })?.name;
      if (!inside(path)) refuse(`Bun.write ${path}`);
      return write(dest, ...rest);
    }),
  );
  process.kill = deny("process.kill") as typeof process.kill;
  process.dlopen = deny("process.dlopen") as typeof process.dlopen;
}

/** What a test feeds fetch: its answers, never the network's. */
type Feed = (url: string, init?: RequestInit) => Promise<Response>;
let fed: Feed | null = null;
/** The URLs fetch was asked for (and answered from the feed). */
export const fetched: string[] = [];

/** From now on fetch answers with `feed` (a test's sample, empty, pending or failing answers); null: it refuses again. Never inside a press. */
export function feedFetch(feed: Feed | null) {
  fed = feed;
}

const pathOf = (path: unknown): string | null => {
  if (path instanceof URL) return path.pathname.replace(/^\/([a-z]:)/i, "$1");
  return typeof path === "string" || path instanceof Buffer ? String(path) : null;
};

/** Where a file may be written: the sandbox, the test's APPDATA, and the temp folder the test makes its own folders in. */
function inside(path: unknown): boolean {
  if (typeof path === "number") return true;
  const p = pathOf(path);
  if (p === null) return false;
  return within(p, sandbox) || (!!testAppData && within(p, testAppData)) || (!!temp && within(p, temp));
}

/** A read the walls stop: a path in the user's profile, outside the folders above. */
function private_(path: unknown): boolean {
  if (typeof path === "number") return false;
  const p = pathOf(path);
  return p !== null && !inside(p) && profile.some((root) => within(p, root));
}

const WRITES = "writeFile appendFile mkdir rm rmdir unlink truncate utimes chmod chown lchown link symlink mkdtemp createWriteStream".split(" ");
const MOVES = "rename copyFile cp".split(" ");
const READS = "readFile readdir stat lstat access opendir createReadStream realpath readlink watch watchFile statfs".split(" ");
const writes = (flags: unknown) => (typeof flags === "string" ? /[wa+]/.test(flags) : typeof flags === "number" ? (flags & 0b11) !== 0 || (flags & 0x700) !== 0 : false);

function wallFiles() {
  const fs = requireHere("node:fs") as Record<string, unknown> & { promises: Record<string, unknown> };
  const guard = (api: Record<string, unknown>, label: string) => {
    const out: Record<string, unknown> = { ...api };
    for (const [key, value] of Object.entries(api)) {
      if (typeof value !== "function") continue;
      const stem = key.replace(/Sync$/, "");
      const fn = value as (...args: unknown[]) => unknown;
      if (WRITES.includes(stem))
        out[key] = marked((...args: unknown[]) => {
          if (!inside(args[0])) refuse(`${label} ${key} ${String(args[0])}`);
          return fn(...args);
        });
      else if (MOVES.includes(stem))
        out[key] = marked((...args: unknown[]) => {
          if (!inside(args[1]) || (stem === "rename" && !inside(args[0]))) refuse(`${label} ${key} ${String(args[1])}`);
          return fn(...args);
        });
      else if (stem === "open")
        out[key] = marked((...args: unknown[]) => {
          if ((writes(args[1]) && !inside(args[0])) || private_(args[0])) refuse(`${label} ${key} ${String(args[0])}`);
          return fn(...args);
        });
      else if (stem === "exists")
        out[key] = marked((...args: unknown[]) => {
          if (!private_(args[0])) return fn(...args);
          // existsSync never throws: the user's file is simply not there.
          if (key === "exists") (args.at(-1) as (found: boolean) => void)?.(false);
          return false;
        });
      else if (READS.includes(stem))
        out[key] = marked((...args: unknown[]) => {
          if (private_(args[0])) refuse(`${label} ${key} ${String(args[0])}`);
          return fn(...args);
        });
    }
    return out;
  };
  const promises = guard(fs.promises, "fs.promises");
  const files = { ...guard(fs, "fs"), promises };
  for (const id of ["node:fs", "fs"]) mock.module(id, () => ({ ...files, default: files }));
  for (const id of ["node:fs/promises", "fs/promises"]) mock.module(id, () => ({ ...promises, default: promises }));
}

// ---------- The bar's actions ----------

type Answer = (...args: unknown[]) => unknown;
interface Listed {
  /** Recorded, and answered so. */
  actions: Record<string, Answer>;
  /** Read-only: answered so, unrecorded. */
  reads?: Record<string, Answer>;
  /** Left as they are, inside a press too: they only compute from what they are given. */
  keep?: string[];
}

const none: Answer = () => undefined;
const no: Answer = () => false;
const later: Answer = () => Promise.resolve(false);
const all = (names: string, answer: Answer = none) => Object.fromEntries(names.split(" ").map((n) => [n, answer]));

/** Module (from the project root) → its listed exports. A method of an exported object is `object.method`. */
const LISTED: Record<string, Listed> = {
  "src/services/windows.ts": {
    actions: all("launch launchAsAdmin activateApp cycleApp activateWindowButton focusWindow openFileLocation endTask closeApp restoreApp minimizeApp showWindowSystemMenu"),
    // Which bars there are and what the last refresh found: reads of the settings and the list.
    keep: ["otherBars", "barGlom", "frontApp", "runningApps"],
  },
  "src/native/desktop.ts": {
    actions: { ...all("toggleDesktop openUri", later), ...all("openStartMenu openRunDialog openNotificationCenter openQuickSettings showInFolder signOut sleep endSession restart shutDown withPrivilege") },
  },
  "src/services/media.ts": { actions: all("mediaControls.playPause mediaControls.next mediaControls.previous selectSource cycleSource openPlayer seekMedia") },
  "src/services/status.ts": { actions: all("changeVolume toggleMute") },
  "src/native/status.ts": { actions: { ...all("setVolume setEndpointMuted setMuted", no), ...all("stepVolume nextKeyboardLayout") }, reads: { wheelNotchDelta: () => 100 } },
  "src/services/actions-state.ts": {
    actions: all("toggleMicMute changeBrightness stepBrightness toggleTheme toggleKeyboard emptyRecycle applyWallpaper advanceWallpaper"),
    // One made-up picture, so the wallpaper grid opens instead of Settings.
    reads: { wallpaperChoices: () => ({ system: ["C:\\made-up\\wallpaper.jpg"], user: [] }) },
  },
  "src/native/actions-native.ts": { actions: { ...all("setBrightness", later), ...all("setLightTheme toggleTouchKeyboard emptyRecycleBin setWallpaper nextWallpaper", no) } },
  "src/native/input-switcher.ts": { actions: all("showInputSwitcher") },
  "src/native/win32.ts": {
    actions: all(
      "postMouseMove postWheel enableWindow setTaskbarState setTaskbarStateAsync showWindow raiseTopmost showWindowAsync showWindowOffThread setWindowPosOffThread setWindowShape setNoActivate stayOnStrip showOwnWindowOnTaskbar cloakedOff activateWindow activateDesktop minimizeWindow closeWindow terminateProcess terminateProcessIf tapKeys tapKey",
    ),
    reads: {
      foregroundWindow: () => null,
      explorerTray: () => null,
      cursorPos: () => ({ x: 0, y: 0 }),
      mouseButtonDown: no,
      secondaryButtonDown: no,
      isMinimized: no,
      isCloaked: no,
      popupMenuVisible: no,
      doubleClickBox: () => ({ width: 4, height: 4, ms: 500 }),
    },
  },
  "src/services/taskbar-host.ts": {
    actions: all("setTrayIconPromoted clickTrayIcon releaseTrayIcon hoverTrayIcon endTrayPopup refreshTray"),
    // Hosting the notification area takes it from Explorer: never, here.
    reads: { acquireTaskbarHost: () => () => {} },
  },
  "src/native/tray-host.ts": {
    actions: all("clickThumbButton placeTrayHost broadcastTaskbarCreated broadcastTaskbarButtonCreated startTrayHost stopTrayHost clickIcon pressIcon releaseIcon pointIcon popupIcon"),
    reads: { windowAlive: () => true },
  },
  "src/native/system-menu.ts": { actions: { ...all("popupSystemMenu", no), ...all("sysCommand") } },
  "src/native/shell-item.ts": { actions: all("invokeVerb", no), reads: { knownFolderPath: () => "", listFiles: () => [], readUserValue: () => undefined } },
  "src/services/power-mode.ts": { actions: all("setPowerMode setPowerPlan") },
  "src/services/quiet.ts": { actions: all("setDnd") },
  "src/services/radios.ts": { actions: all("setWifi setBluetooth joinNetwork leaveNetwork forgetNetwork connectDevice disconnectDevice") },
  "src/services/notifications.ts": { actions: all("dismissNotification clearNotifications openNotification") },
  "src/native/productivity-sound.ts": { actions: all("systemSound") },
  "src/services/audio-mixer.ts": { actions: all("selectOutput setSessionVolume setSessionMuted") },
  "src/services/taskbar-pins.ts": { actions: all("unpinFromTaskbar", later) },
  // The bar's own surfaces: nothing outside, recorded so a press shows which one it opens.
  "src/panels/processor.tsx": { actions: all("toggleProcessor") },
  // Putting it away and asking whether it is out reach no further than its own window, a test's when there is one.
  "src/menu/media-flyout.tsx": { actions: all("toggleMediaFlyout"), keep: ["hideMediaFlyout", "mediaFlyoutOpen"] },
  // The widgets' secrets (API keys) are DPAPI-sealed with the user's own key: none is opened or made here.
  "src/native/dpapi.ts": { actions: {}, reads: { protect: () => "", unprotect: () => "" } },
  // Its one file read (an icon file's pixels, through fs/promises, which mock.module does not reach) never runs.
  "src/services/picture-color.ts": { actions: {}, reads: { inkedIcon: none }, keep: ["iconColour", "prepareCover", "coverColour", "coverPicture", "wantCoverSize"] },
};

const root = resolve(import.meta.dir, "..");

function wrap(label: string, name: string, value: (...args: unknown[]) => unknown, listed: Listed) {
  const action = listed.actions[name];
  if (action)
    return marked((...args: unknown[]) => {
      calls.push({ name: `${label}.${name}`, args });
      return action(...args);
    });
  const read = listed.reads?.[name];
  if (read) return marked((...args: unknown[]) => read(...args));
  if (listed.keep?.includes(name)) return marked((...args: unknown[]) => value(...args));
  return marked((...args: unknown[]) => (armed ? refuse(`${label}.${name}`) : value(...args)));
}

async function wallActions() {
  for (const [file, listed] of Object.entries(LISTED)) {
    const path = join(root, file);
    const real = (await import(path)) as Record<string, unknown>;
    const label = file.replace(/^src\//, "").replace(/\.tsx?$/, "");
    const out: Record<string, unknown> = { ...real };
    for (const [key, value] of Object.entries(real)) {
      if (typeof value === "function" && !/^[A-Z]/.test(key)) out[key] = wrap(label, key, value as never, listed);
      // An object of functions (mediaControls, a poller); a store of data stays itself, shared with its module.
      else if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).some((v) => typeof v === "function")) {
        const object: Record<string, unknown> = { ...(value as Record<string, unknown>) };
        for (const [method, fn] of Object.entries(object)) if (typeof fn === "function") object[method] = wrap(label, `${key}.${method}`, fn as never, listed);
        out[key] = object;
      }
    }
    mock.module(path, () => out);
  }
}

// ---------- Use ----------

/** Variables that point the bar at the user's own data or services: dropped. */
const DROPPED = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CODE_ASSIST_ENDPOINT", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT_ID", "WINDOWSBAR_UPDATE_URL"];

/**
 * Puts both walls up. First thing in the process: before any module of the bar is imported. `first`, a
 * test's module, loads as soon as they are up, before the walls load the modules they wrap: what
 * watches the bar's modules as they load (a menu registering its surface) has to be in place first.
 */
export async function installNoEffects(options: { renderer?: boolean; windows?: boolean; first?: string } = {}): Promise<void> {
  if (sandbox) return;
  windows = !!options.windows;
  renderer = !!options.renderer || windows;
  // Code running on what the walls answer (zeros, empty values) stumbles in the background: noted, not fatal.
  const stumbled = (error: unknown) => {
    if (error instanceof NoEffect) return;
    background.push(String((error as Error)?.message ?? error));
    console.error("[no-effects] in the background:", error);
  };
  process.on("unhandledRejection", stumbled);
  process.on("uncaughtException", stumbled);
  const env = process.env;
  temp = tmpdir();
  profile = [...new Set([env.USERPROFILE, env.HOME, env.APPDATA, env.LOCALAPPDATA, homedir()].filter((p): p is string => !!p && !within(p, temp)).map((p) => resolve(p)))];
  if (env.APPDATA && within(env.APPDATA, temp)) testAppData = resolve(env.APPDATA);
  sandbox = resolve(mkdtempSync(join(temp, "windowsbar-no-effects-")));
  for (const [key, sub] of [["APPDATA", "Roaming"], ["LOCALAPPDATA", "Local"], ["TEMP", "Temp"], ["TMP", "Temp"], ["USERPROFILE", ""], ["HOME", ""], ["XDG_DATA_HOME", join("Local", "share")]] as const) {
    env[key] = key === "APPDATA" && testAppData ? testAppData : join(sandbox, sub);
    mkdirSync(env[key]!, { recursive: true });
  }
  for (const key of DROPPED) delete env[key];
  wallFiles();
  wallSystem();
  // The bar's error log ends a start that fails while modules load; here they load on the walls' empty answers.
  (await import(join(root, "src/services/error-log.ts"))).appLoaded();
  if (options.first) await import(options.first);
  await wallActions();
}

/** What is not in force, checked by looking and by canaries; [] when all is. */
export async function inForce(): Promise<string[]> {
  const missing: string[] = [];
  const need = (what: string, ok: unknown) => void (!ok && missing.push(what));
  const tarve = (await import("@tarve/core")) as Record<string, unknown>;
  for (const name of ["openPluginLibrary", "pointerFunction", "threadsafeComObject", "threadsafeCallback", "controlSystemMediaSession", "openExternal", "showInFolder", "moveToTrash", "toast", "messageWindow", "setWindowPeek", "createApp"])
    need(`@tarve/core ${name}`, isMarked(tarve[name]));
  for (const [key, method] of [["clipboard", "readText"], ["clipboard", "writeText"], ["secureStore", "seal"], ["secureStore", "open"]] as const)
    need(`@tarve/core ${key}.${method}`, isMarked((tarve[key] as Record<string, unknown> | undefined)?.[method]));
  for (const key of DROPPED) need(`${key} dropped`, !(key in process.env));
  need("a profile to keep out of", profile.length);
  // As ffi.ts and sqlite.ts take them: through the createRequire the bar imports.
  const { createRequire: barRequire } = (await import("node:module")) as unknown as { createRequire: (from: string) => (id: string) => Record<string, unknown> };
  const required = barRequire(join(root, "src/native/ffi.ts"));
  need("bun:ffi dlopen (require)", isMarked(required("bun:ffi").dlopen));
  need("bun:sqlite Database (require)", isMarked(required("bun:sqlite").Database));
  need("child_process spawn", isMarked(((await import("node:child_process")) as Record<string, unknown>).spawn));
  need("fs writeFileSync", isMarked(((await import("node:fs")) as Record<string, unknown>).writeFileSync));
  const g = globalThis as Record<string, unknown>;
  for (const name of ["fetch", "Worker", "WebSocket"]) need(name, isMarked(g[name]));
  // What mock.module cannot replace in this Bun is checked by reading the bar's sources instead.
  const sources = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync({ cwd: root })].map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
  const bun = Bun as unknown as Record<string, unknown>;
  for (const name of [...BUN_SYSTEM, "write"]) {
    if (!fixedBun.includes(name)) need(`Bun.${name}`, isMarked(bun[name]));
    else for (const { file, text } of sources) need(`Bun.${name} unused (${file})`, !new RegExp(`\\bBun\\.${name.replace("$", "\\$")}(?![\\w$])`).test(text));
  }
  // bun:ffi by import (only through createRequire, walled above; a worker's own source runs in a Worker, which never starts).
  for (const { file, text } of sources) need(`bun:ffi not imported (${file})`, !/^\s*import\b[^;]*from\s+["']bun:ffi["']/m.test(text) && !/(?<!typeof\s+)\bimport\(\s*["']bun:ffi["']\s*\)/.test(text));
  // node:fs/promises by import: reads only.
  for (const { file, text } of sources)
    for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?fs\/promises["']/g))
      for (const name of match[1]!.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]!).filter(Boolean))
        need(`fs/promises ${name} only reads (${file})`, ["readFile", "readdir", "stat", "lstat", "access", "realpath", "opendir"].includes(name));
  for (const { file, text } of sources) need(`fs/promises not imported whole (${file})`, !/import\s+(?:\*\s+as\s+\w+|\w+)\s+from\s*["'](?:node:)?fs\/promises["']/.test(text));
  // ...and what reads through it, which the file wall does not see, is walled by its module's exports.
  for (const { file, text } of sources) if (/from\s*["'](?:node:)?fs\/promises["']/.test(text)) need(`fs/promises reader walled (${file})`, file.replace(/\\/g, "/") in LISTED);
  need("process.kill", isMarked(process.kill));
  for (const [file, listed] of Object.entries(LISTED)) {
    const module = (await import(join(root, file))) as Record<string, unknown>;
    for (const name of [...Object.keys(listed.actions), ...Object.keys(listed.reads ?? {})]) {
      const [key, method] = name.split(".");
      const value = method ? (module[key!] as Record<string, unknown> | undefined)?.[method] : module[key!];
      need(`${file} ${name}`, isMarked(value));
    }
  }
  // Canaries: each is harmless even if the wall were down.
  armed = true;
  const throws = (what: string, run: () => unknown) => {
    try {
      run();
      missing.push(`${what} ran`);
    } catch (error) {
      if (!(error instanceof NoEffect)) missing.push(`${what}: ${String(error)}`);
    }
  };
  try {
    const lib = (tarve.openPluginLibrary as (p: string, s: object) => { symbols: Record<string, () => unknown> })("kernel32.dll", { GetTickCount: { args: [], returns: "u32" } });
    throws("a native call", () => lib.symbols.GetTickCount!());
    const processes = (await import("node:child_process")) as unknown as { spawnSync: (c: string, a: string[]) => unknown };
    throws("a process", () => processes.spawnSync(process.execPath, ["--version"]));
    throws("a request", () => (g.fetch as (u: string) => unknown)("http://127.0.0.1:9/"));
    const files = (await import("node:fs")) as unknown as { writeFileSync: (p: string, d: string) => void; readFileSync: (p: string) => unknown };
    const canary = join(root, "no-effects-canary.tmp");
    throws("a file written outside", () => files.writeFileSync(canary, ""));
    if (existsSync(canary)) removeCanary(canary);
    if (profile[0]) throws("a read of the user's profile", () => files.readFileSync(join(profile[0]!, "no-effects-canary-read")));
  } finally {
    armed = false;
    refused.length = 0;
  }
  return missing;
}

/** Throws unless both walls are up; required before the first press. */
export async function assertInForce(): Promise<void> {
  const missing = await inForce();
  if (missing.length) throw new Error(`no-effects not in force: ${missing.join(", ")}`);
  verified = true;
  (globalThis as Record<symbol, unknown>)[MARK] = true;
}

/** The app of a test's renderer, as widgets get it (setWidgetApp): its events only, nothing it opens or holds (windows, the clipboard). */
export function walledApp<T extends object>(app: T): T {
  return new Proxy(app, {
    get(target, key) {
      if (typeof key === "string" && /^on[A-Z]/.test(key)) {
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return key === "then" || typeof key === "symbol" ? undefined : deny(`app ${key}`);
    },
  });
}

const tick = () => new Promise((done) => setTimeout(done, 0));

/** Runs `input` (a click, a hover, a wheel) as a press: what it asks for is recorded, anything unlisted refused. */
export async function press(input: () => unknown): Promise<Press> {
  if (!verified) throw new Error("no-effects: assertInForce() first");
  const fromCalls = calls.length;
  const fromRefused = refused.length;
  let error: string | undefined;
  armed = true;
  try {
    await input();
    // What the press started a moment later is still the press's.
    await tick();
    await tick();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  } finally {
    armed = false;
  }
  return { calls: calls.slice(fromCalls), refused: refused.slice(fromRefused), ...(error ? { error } : {}) };
}
