import { openPluginLibrary } from "@tarve/core";
import { CFunction, dlopen, read, toArrayBuffer, FfiUnsupported, type Pointer } from "./ffi";
import { worker } from "./win32";

/*
 * Native side of the "actions" widgets, each through the API the Windows shell itself uses:
 * the display brightness IOCTL (laptop panels) or DDC/CI (external monitors), the Personalize
 * registry values plus the "ImmersiveColorSet" broadcast (Settings > Colors), ITipInvocation (the taskbar's touch keyboard
 * button), SHQueryRecycleBin / SHEmptyRecycleBin (Explorer) and IDesktopWallpaper (Settings >
 * Background).
 */

const ole32 = dlopen("ole32.dll", {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
  CoTaskMemFree: { args: ["ptr"], returns: "void" },
});
const user32 = dlopen("user32.dll", {
  GetDesktopWindow: { args: [], returns: "ptr" },
  MonitorFromPoint: { args: ["i64", "u32"], returns: "ptr" },
  GetMonitorInfoW: { args: ["ptr", "ptr"], returns: "i32" },
});
const kernel32 = dlopen("kernel32.dll", {
  GetSystemPowerStatus: { args: ["ptr"], returns: "i32" },
  GetLogicalDrives: { args: [], returns: "u32" },
  GetDriveTypeW: { args: ["ptr"], returns: "u32" },
});
const advapi32 = dlopen("advapi32.dll", {
  RegGetValueW: { args: ["i64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
  RegSetKeyValueW: { args: ["i64", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
});
const shell32 = dlopen("shell32.dll", {
  SHQueryRecycleBinW: { args: ["ptr", "ptr"], returns: "i32" },
  SHEmptyRecycleBinW: { args: ["ptr", "ptr", "u32"], returns: "i32" },
  SHGetKnownFolderPath: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
});


// ---------- COM ----------

function guid(s: string) {
  const h = s.replace(/[{}-]/g, "");
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setUint32(0, parseInt(h.slice(0, 8), 16), true);
  v.setUint16(4, parseInt(h.slice(8, 12), 16), true);
  v.setUint16(6, parseInt(h.slice(12, 16), 16), true);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

const calls = new Map<string, (...args: unknown[]) => number>();

/** Calls slot `index` of a COM object's vtable; `args` are the FFI types after `this`. */
function com(obj: Pointer, index: number, args: string[], ...values: unknown[]): number {
  const vtbl = read.ptr(obj, 0) as Pointer;
  const fn = read.ptr(vtbl, index * 8) as Pointer;
  const key = `${fn}:${args.join(",")}`;
  let call = calls.get(key);
  if (!call) {
    call = new CFunction({ ptr: fn, args: ["ptr", ...args] as never, returns: "i32" }) as never;
    calls.set(key, call!);
  }
  return call!(obj, ...values.map((value) => (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value)));
}

const release = (obj: Pointer) => com(obj, 2, []);
let comReady = false;

function create(clsid: Uint8Array, iid: Uint8Array, context = 0x17 /* CLSCTX_ALL */): Pointer | null {
  if (!comReady) {
    ole32.symbols.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
    comReady = true;
  }
  const out = new BigUint64Array(1);
  if (ole32.symbols.CoCreateInstance(clsid, null, context, iid, new Uint8Array(out.buffer)) !== 0 || !out[0]) return null;
  return Number(out[0]) as Pointer;
}

/** A NUL-terminated UTF-16 string at `address`. */
function wideAt(address: Pointer, max = 1024): string {
  let length = 0;
  while (length < max && read.u16(address, length * 2) !== 0) length++;
  return length ? Buffer.from(toArrayBuffer(address, 0, length * 2)).toString("utf16le") : "";
}

/** A CoTaskMem string out-parameter: read, then freed. */
function takeString(out: BigUint64Array): string {
  if (!out[0]) return "";
  const address = Number(out[0]) as Pointer;
  try {
    return wideAt(address);
  } finally {
    ole32.symbols.CoTaskMemFree(address);
  }
}

// ---------- Brightness ----------

export type BrightnessSource = "panel" | "ddc";
export type Brightness = { source: BrightnessSource; level: number };

/** The panel's IOCTLs go through its driver and DDC/CI over I2C (tens of ms a call): both on async FFI workers. */
const panelWorker = worker(
  () =>
    openPluginLibrary(
      "kernel32.dll",
      {
        CreateFileW: { args: ["buffer", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "i64", async: true },
        DeviceIoControl: { args: ["i64", "u32", "buffer", "u32", "buffer", "u32", "buffer", "ptr"], returns: "i32", async: true },
        CloseHandle: { args: ["i64"], returns: "i32", async: true },
      },
      "windows-bar",
    ).symbols,
);
const ddcWorker = worker(
  () =>
    openPluginLibrary(
      "dxva2.dll",
      {
        GetNumberOfPhysicalMonitorsFromHMONITOR: { args: ["ptr", "buffer"], returns: "i32", async: true },
        GetPhysicalMonitorsFromHMONITOR: { args: ["ptr", "u32", "buffer"], returns: "i32", async: true },
        DestroyPhysicalMonitors: { args: ["u32", "buffer"], returns: "i32", async: true },
        GetMonitorBrightness: { args: ["i64", "buffer", "buffer", "buffer"], returns: "i32", async: true },
        SetMonitorBrightness: { args: ["i64", "u32"], returns: "i32", async: true },
      },
      "windows-bar",
    ).symbols,
);
/** The display configuration: it waits for the display driver, as a mode change in progress holds it. */
const displayWorker = worker(
  () =>
    openPluginLibrary(
      "user32.dll",
      {
        GetDisplayConfigBufferSizes: { args: ["u32", "buffer", "buffer"], returns: "i32", async: true },
        QueryDisplayConfig: { args: ["u32", "buffer", "buffer", "buffer", "buffer", "ptr"], returns: "i32", async: true },
        DisplayConfigGetDeviceInfo: { args: ["buffer"], returns: "i32", async: true },
      },
      "windows-bar",
    ).symbols,
);

/** AC power: the panel IOCTL keeps one level for AC and one for battery. */
function onAc() {
  const status = new Uint8Array(12);
  return !kernel32.symbols.GetSystemPowerStatus(status) || status[0] !== 0;
}

const IOCTL_VIDEO_QUERY_SUPPORTED_BRIGHTNESS = 0x230494;
const IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS = 0x230498;
const IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS = 0x23049c;

/** The built-in panel's brightness device (\\.\LCD), opened per call. */
async function withPanel<T>(fn: (handle: bigint) => Promise<T>): Promise<T | null> {
  const K = panelWorker();
  const handle = await K.CreateFileW(Buffer.from("\\\\.\\LCD\0", "utf16le"), 0xc0000000, 3, null, 3 /* OPEN_EXISTING */, 0, null);
  if (handle === -1n || handle === 0n) return null;
  try {
    return await fn(handle);
  } finally {
    await K.CloseHandle(handle);
  }
}

async function panelLevels(handle: bigint): Promise<number[]> {
  const levels = new Uint8Array(256);
  const size = new Uint32Array(1);
  if (!(await panelWorker().DeviceIoControl(handle, IOCTL_VIDEO_QUERY_SUPPORTED_BRIGHTNESS, null, 0, levels, 256, size, null))) return [];
  return [...levels.slice(0, size[0])].sort((a, b) => a - b);
}

function readPanel(): Promise<number | null> {
  return withPanel(async (handle) => {
    const value = new Uint8Array(3);
    const size = new Uint32Array(1);
    if (!(await panelWorker().DeviceIoControl(handle, IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS, null, 0, value, 3, size, null))) return null;
    return onAc() ? value[1]! : value[2]!;
  });
}

async function setPanel(level: number): Promise<boolean> {
  return (
    (await withPanel(async (handle) => {
      const levels = await panelLevels(handle);
      // Snap to a level the panel supports.
      const target = levels.length ? levels.reduce((best, l) => (Math.abs(l - level) < Math.abs(best - level) ? l : best), levels[0]!) : level;
      const ac = onAc();
      const value = new Uint8Array([ac ? 1 /* DISPLAYPOLICY_AC */ : 2 /* DISPLAYPOLICY_DC */, ac ? target : 0, ac ? 0 : target]);
      const size = new Uint32Array(1);
      return !!(await panelWorker().DeviceIoControl(handle, IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS, value, 3, null, 0, size, null));
    })) ?? false
  );
}

/** A NUL-terminated UTF-16 string of at most `chars` characters at `offset` in `bytes`. */
function wideIn(bytes: Uint8Array, offset: number, chars: number): string {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset + offset, chars * 2).toString("utf16le");
  const end = text.indexOf("\0");
  return end < 0 ? text : text.slice(0, end);
}

/** DISPLAYCONFIG_OUTPUT_TECHNOLOGY of a built-in panel: LVDS, embedded DisplayPort, embedded UDI, internal. */
const BUILT_IN_OUTPUTS = new Set([6, 11, 13, 0x80000000]);

/**
 * The display the bar is on (the primary one: the dock stands in for the main taskbar, DockWindow.layout)
 * and how its brightness is set: the panel IOCTL when the display shows on the built-in panel, else
 * DDC/CI. Only active display paths count: a closed lid's panel still answers the IOCTL (with 0).
 */
async function barDisplay(): Promise<{ source: BrightnessSource; monitor: Pointer } | null> {
  const monitor = user32.symbols.MonitorFromPoint(0, 1 /* MONITOR_DEFAULTTOPRIMARY */) as Pointer | null;
  if (!monitor) return null;
  const info = new Uint8Array(104); // MONITORINFOEXW
  new DataView(info.buffer).setUint32(0, info.length, true);
  if (!user32.symbols.GetMonitorInfoW(monitor, info)) return null;
  const device = wideIn(info, 40, 32);
  const W = displayWorker();
  const pathCount = new Uint32Array(1);
  const modeCount = new Uint32Array(1);
  let paths: Uint8Array;
  let status: number;
  do {
    if (await W.GetDisplayConfigBufferSizes(2 /* QDC_ONLY_ACTIVE_PATHS */, pathCount, modeCount)) return null;
    paths = new Uint8Array(pathCount[0]! * 72); // DISPLAYCONFIG_PATH_INFO
    status = await W.QueryDisplayConfig(2, pathCount, paths, modeCount, new Uint8Array(modeCount[0]! * 64), null);
  } while (status === 122 /* ERROR_INSUFFICIENT_BUFFER: the paths changed in between */);
  if (status) return null;
  const view = new DataView(paths.buffer);
  let shown = false;
  let builtIn = false;
  for (let i = 0; i < pathCount[0]!; i++) {
    // DISPLAYCONFIG_SOURCE_DEVICE_NAME: header (type, size, source adapter LUID + id), GDI device name.
    const name = new Uint8Array(84);
    const header = new DataView(name.buffer);
    header.setUint32(0, 1 /* DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME */, true);
    header.setUint32(4, name.length, true);
    name.set(paths.subarray(i * 72, i * 72 + 12), 8);
    if ((await W.DisplayConfigGetDeviceInfo(name)) || wideIn(name, 20, 32) !== device) continue;
    shown = true;
    if (BUILT_IN_OUTPUTS.has(view.getUint32(i * 72 + 36, true))) builtIn = true;
  }
  return shown ? { source: builtIn ? "panel" : "ddc", monitor } : null;
}

/** The DDC/CI monitors showing `monitor` (PHYSICAL_MONITOR: HANDLE + WCHAR[128], packed). */
async function withDdc<T>(monitor: Pointer, fn: (handles: bigint[]) => Promise<T>): Promise<T | null> {
  const D = ddcWorker();
  const count = new Uint32Array(1);
  if (!(await D.GetNumberOfPhysicalMonitorsFromHMONITOR(monitor, count)) || !count[0]) return null;
  const list = new Uint8Array(count[0] * 264);
  if (!(await D.GetPhysicalMonitorsFromHMONITOR(monitor, count[0], list))) return null;
  try {
    const view = new DataView(list.buffer);
    return await fn(Array.from({ length: count[0] }, (_, i) => view.getBigUint64(i * 264, true)));
  } finally {
    await D.DestroyPhysicalMonitors(count[0], list);
  }
}

/** DDC/CI (VESA): the monitor takes no command for 50 ms after a set; one sent sooner fails (measured: a read or set right after a set). */
const DDC_SET_PAUSE_MS = 50;
let ddcSetAt = -Infinity;

async function ddcRange(handle: bigint) {
  const wait = ddcSetAt + DDC_SET_PAUSE_MS - performance.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  const v = new Uint32Array(3);
  const at = (i: number) => new Uint8Array(v.buffer, i * 4, 4);
  if (!(await ddcWorker().GetMonitorBrightness(handle, at(0), at(1), at(2))) || v[2]! <= v[0]!) return null;
  return { min: v[0]!, current: v[1]!, max: v[2]! };
}

function readDdc(monitor: Pointer): Promise<number | null> {
  return withDdc(monitor, async (handles) => {
    for (const handle of handles) {
      const range = await ddcRange(handle);
      if (range) return Math.round(((range.current - range.min) / (range.max - range.min)) * 100);
    }
    return null;
  });
}

async function setDdc(monitor: Pointer, level: number): Promise<boolean> {
  return (
    (await withDdc(monitor, async (handles) => {
      let ok = false;
      for (const handle of handles) {
        const range = await ddcRange(handle);
        if (!range) continue;
        if (await ddcWorker().SetMonitorBrightness(handle, Math.round(range.min + (level / 100) * (range.max - range.min)))) ok = true;
        ddcSetAt = performance.now();
      }
      return ok;
    })) ?? false
  );
}

let brightnessTurn: Promise<unknown> = Promise.resolve();

/** Brightness work runs one call sequence at a time, so a read never interleaves with a set. */
function inTurn<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  const next = brightnessTurn.then(work).catch((error) => {
    console.error("[actions] brilho", error);
    return fallback;
  });
  brightnessTurn = next;
  return next;
}

/** Brightness (0..100) of the display the bar is on; null when it has no brightness control or does not answer. */
export function readBrightness(): Promise<Brightness | null> {
  return inTurn(async (): Promise<Brightness | null> => {
    const display = await barDisplay();
    if (!display) return null;
    const level = display.source === "panel" ? await readPanel() : await readDdc(display.monitor);
    return level === null ? null : { source: display.source, level };
  }, null);
}

type SetRequest = { source: BrightnessSource; level: number; done: Promise<boolean> };
let waitingSet: SetRequest | null = null;

/**
 * Sets run one at a time: requests made while one runs merge into a single next set at the last
 * level asked for, and all of them resolve with its result.
 */
export function setBrightness(source: BrightnessSource, level: number): Promise<boolean> {
  const value = Math.round(Math.max(0, Math.min(100, level)));
  if (waitingSet) {
    waitingSet.source = source;
    waitingSet.level = value;
    return waitingSet.done;
  }
  const request: SetRequest = {
    source,
    level: value,
    done: inTurn(async () => {
      waitingSet = null;
      // The bar moved to a display with another control since `source` was read: never set the wrong screen.
      const display = await barDisplay();
      if (display?.source !== request.source) return false;
      return display.source === "panel" ? setPanel(request.level) : setDdc(display.monitor, request.level);
    }, false),
  };
  waitingSet = request;
  return request.done;
}

// ---------- Light / dark theme ----------

const HKCU = -2147483647; // HKEY_CURRENT_USER (0x80000001, sign-extended)
const PERSONALIZE = Buffer.from("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\0", "utf16le");

function regDword(name: string): number | null {
  const data = new Uint32Array(1);
  const size = new Uint32Array([4]);
  return advapi32.symbols.RegGetValueW(HKCU, PERSONALIZE, Buffer.from(`${name}\0`, "utf16le"), 0x10 /* RRF_RT_REG_DWORD */, null, new Uint8Array(data.buffer), new Uint8Array(size.buffer)) === 0 ? data[0]! : null;
}


/** Whether apps and Windows (taskbar, Start) use the light theme. */
export function readTheme(): { appsLight: boolean; systemLight: boolean } {
  return { appsLight: (regDword("AppsUseLightTheme") ?? 1) !== 0, systemLight: (regDword("SystemUsesLightTheme") ?? 0) !== 0 };
}

/**
 * Settings > Personalization > Colors "Escolha seu modo": both Personalize values, then the
 * WM_SETTINGCHANGE "ImmersiveColorSet" broadcast that makes the shell and apps repaint.
 */
export function setLightTheme(light: boolean): boolean {
  const value = new Uint32Array([light ? 1 : 0]);
  let ok = true;
  for (const name of ["AppsUseLightTheme", "SystemUsesLightTheme"]) {
    if (advapi32.symbols.RegSetKeyValueW(HKCU, PERSONALIZE, Buffer.from(`${name}\0`, "utf16le"), 4 /* REG_DWORD */, new Uint8Array(value.buffer), 4) !== 0) ok = false;
  }
  broadcastColorSet().catch((error) => console.error("[actions] tema", error));
  return ok;
}

/** The broadcast waits on every top-level window (200 ms each at most): on an async FFI worker. */
const broadcastWorker = worker(
  () =>
    openPluginLibrary(
      "user32.dll",
      { SendMessageTimeoutW: { args: ["ptr", "u32", "u64", "buffer", "u32", "u32", "buffer"], returns: "i64", async: true } },
      "windows-bar",
    ).symbols,
);

async function broadcastColorSet() {
  await broadcastWorker().SendMessageTimeoutW(0xffff /* HWND_BROADCAST */, 0x1a /* WM_SETTINGCHANGE */, 0n, Buffer.from("ImmersiveColorSet\0", "utf16le"), 0x2 /* SMTO_ABORTIFHUNG */, 200, new Uint8Array(8));
}

// ---------- Touch keyboard ----------

const CLSID_UIHostNoLaunch = guid("4CE576FA-83DC-4F88-951C-9D0782B4E376");
const IID_ITipInvocation = guid("37C994E7-432B-4834-A2F7-DCE1F13B834B");

/**
 * The taskbar's touch keyboard button: ITipInvocation::Toggle(desktop window) on the running
 * TabTip server. False when the server is not running (the caller starts TabTip.exe and retries).
 */
export function toggleTouchKeyboard(): boolean {
  try {
    const tip = create(CLSID_UIHostNoLaunch, IID_ITipInvocation, 4 /* CLSCTX_LOCAL_SERVER */);
    if (!tip) return false;
    try {
      return com(tip, 3, ["ptr"], user32.symbols.GetDesktopWindow()) >= 0;
    } finally {
      release(tip);
    }
  } catch (error) {
    if (error instanceof FfiUnsupported) return false;
    throw error;
  }
}

// ---------- Recycle Bin ----------

export type RecycleBinInfo = { items: number; bytes: number } | null;

/** SHQUERYRBINFO: cbSize, then two 8-aligned __int64. */
function recycleQuery() {
  const info = new Uint8Array(24);
  new DataView(info.buffer).setUint32(0, 24, true);
  return info;
}
function recycleAnswer(hr: number, info: Uint8Array): RecycleBinInfo {
  if (hr !== 0) return null;
  const view = new DataView(info.buffer);
  return { bytes: Number(view.getBigInt64(8, true)), items: Number(view.getBigInt64(16, true)) };
}

/** Items and bytes in the Recycle Bin of every drive (SHQueryRecycleBinW, as Explorer). */
export function recycleBinInfo(): RecycleBinInfo {
  const info = recycleQuery();
  return recycleAnswer(shell32.symbols.SHQueryRecycleBinW(null, info), info);
}

/** SHQueryRecycleBinW walks every item in the bin (25-140 ms seen): on an async FFI worker. */
const recycleWorker = worker(() => openPluginLibrary("shell32.dll", { SHQueryRecycleBinW: { args: ["ptr", "buffer"], returns: "i32", async: true } }, "windows-bar").symbols);

/** recycleBinInfo without holding the JS thread. */
export async function recycleBinInfoAsync(): Promise<RecycleBinInfo> {
  const info = recycleQuery();
  return recycleAnswer(Number(await recycleWorker().SHQueryRecycleBinW(null, info)), info);
}

/** Roots of the fixed drives ("C:\\"), the ones that keep a Recycle Bin folder. */
export function fixedDrives(): string[] {
  const mask = kernel32.symbols.GetLogicalDrives();
  const roots: string[] = [];
  for (let i = 0; i < 26; i++) {
    if (!(mask & (1 << i))) continue;
    const root = `${String.fromCharCode(65 + i)}:\\`;
    if (kernel32.symbols.GetDriveTypeW(Buffer.from(`${root}\0`, "utf16le")) === 3 /* DRIVE_FIXED */) roots.push(root);
  }
  return roots;
}

/** "Esvaziar Lixeira": with Explorer's confirmation, progress and sound (flags 0). */
export function emptyRecycleBin(): boolean {
  return shell32.symbols.SHEmptyRecycleBinW(null, null, 0) >= 0;
}

// ---------- Wallpaper ----------

const CLSID_DesktopWallpaper = guid("C2CF3110-460E-4FC1-B9D0-8A1C0C9CC4BD");
const IID_IDesktopWallpaper = guid("B92B56A9-8B55-4E14-9A89-0199BBB6F93B");
let wallpaper: Pointer | null = null;

/** Runs `fn` on IDesktopWallpaper; a failed call drops the object (Explorer restarted) for the next try. */
function withWallpaper<T>(fn: (w: Pointer) => T | null): T | null {
  try {
    wallpaper ??= create(CLSID_DesktopWallpaper, IID_IDesktopWallpaper);
    if (!wallpaper) return null;
    const result = fn(wallpaper);
    if (result === null && wallpaper) {
      release(wallpaper);
      wallpaper = null;
    }
    return result;
  } catch (error) {
    if (error instanceof FfiUnsupported) return null;
    throw error;
  }
}

/** The current wallpaper file (the first monitor's when they differ) and whether a slideshow runs. */
export function readWallpaper(): { path: string; slideshow: boolean } | null {
  return withWallpaper((w) => {
    const out = new BigUint64Array(1);
    const hr = com(w, 4, ["ptr", "ptr"], null, out); // GetWallpaper(NULL): S_FALSE when monitors differ
    if (hr < 0) return null;
    let path = takeString(out);
    if (!path) {
      out[0] = 0n;
      if (com(w, 5, ["u32", "ptr"], 0, out) >= 0) {
        const monitor = takeString(out);
        out[0] = 0n;
        if (monitor && com(w, 4, ["ptr", "ptr"], Buffer.from(`${monitor}\0`, "utf16le"), out) >= 0) path = takeString(out);
      }
    }
    const state = new Uint32Array(1);
    com(w, 17, ["ptr"], state); // GetStatus: DSS_ENABLED 1, DSS_SLIDESHOW 2
    return { path, slideshow: (state[0]! & 2) !== 0 };
  });
}

/** Sets `path` on every monitor, as Settings > Background "Procurar fotos". */
export function setWallpaper(path: string): boolean {
  return withWallpaper((w) => (com(w, 3, ["ptr", "ptr"], null, Buffer.from(`${path}\0`, "utf16le")) >= 0 ? true : null)) ?? false;
}

/** "Próxima tela de fundo" of the desktop menu while a slideshow runs. */
export function nextWallpaper(): boolean {
  return withWallpaper((w) => (com(w, 16, ["ptr", "i32"], null, 0 /* DSD_FORWARD */) >= 0 ? true : null)) ?? false;
}

/** The user's Pictures folder (FOLDERID_Pictures), wherever it is redirected (OneDrive). */
export function picturesFolder(): string {
  const out = new BigUint64Array(1);
  if (shell32.symbols.SHGetKnownFolderPath(guid("33E28130-4E1E-4676-835A-98395C3BC3BB"), 0, null, new Uint8Array(out.buffer)) !== 0) {
    if (out[0]) ole32.symbols.CoTaskMemFree(Number(out[0]));
    return "";
  }
  return takeString(out);
}
