import { store } from "@tarve/core";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  emptyRecycleBin,
  nextWallpaper,
  picturesFolder,
  readBrightness,
  readTheme,
  readWallpaper,
  recycleBinInfo,
  recycleBinInfoAsync,
  setBrightness,
  setLightTheme,
  setWallpaper,
  toggleTouchKeyboard,
  type BrightnessSource,
  type RecycleBinInfo,
} from "../native/actions-native";
import { openUri } from "../native/desktop";
import { setEndpointMuted, watchEndpoint, type EndpointState } from "../native/status";
import { onShellEvent, SPI_SETDESKWALLPAPER } from "../native/shell-events";
import { createPoller } from "./poller";

import { formatDecimal } from "../i18n";
/** Shared state of the "actions" widgets, polled only while one of them is placed. */
export const actions = store({
  hasMic: false,
  micMuted: false,
  micLevel: 0,
  micDevice: "",
  /** null until read; "none" when the display the bar is on has no brightness control or it does not answer. */
  brightnessSource: null as BrightnessSource | "none" | null,
  brightness: 0,
  /** Windows or the apps are light: dark mode is off (themeState). */
  lightTheme: false,
  /** Windows and the apps are in different modes (Settings' "Custom"). */
  mixedTheme: false,
  recycleItems: 0,
  recycleBytes: 0,
  /** The Recycle Bin has been read: until then its count and size are not known. */
  recycleRead: false,
  wallpaper: "",
  slideshow: false,
});

function assign(next: Partial<typeof actions>) {
  for (const [key, value] of Object.entries(next)) {
    if ((actions as Record<string, unknown>)[key] !== value) (actions as Record<string, unknown>)[key] = value;
  }
}

// ---------- Microphone ----------

function applyMic(mic: EndpointState | null) {
  assign({ hasMic: !!mic, micMuted: mic?.muted ?? false, micLevel: mic?.level ?? 0, micDevice: mic?.device ?? "" });
}

/** The default microphone's mute, volume and device, from Core Audio's notifications (native/status.ts watchEndpoint). */
export const micPoller = {
  acquire: (): (() => void) => watchEndpoint(1, applyMic),
};

export function toggleMicMute() {
  if (setEndpointMuted(1, !actions.micMuted)) assign({ micMuted: !actions.micMuted });
}

// ---------- Brightness ----------

/**
 * The brightness of the display the bar is on (actions-native.ts barDisplay), read again when the displays
 * change (WM_DISPLAYCHANGE: docking, the lid, another primary display). The built-in panel's follows
 * GUID_VIDEO_CURRENT_MONITOR_BRIGHTNESS (RegisterPowerSettingNotification in shell-events.ts), the setting
 * the quick settings slider follows: every change, keys and auto-brightness included. An external monitor
 * over DDC/CI has no change notification (its own buttons change it inside the monitor), and DDC answers in
 * tens of milliseconds over I2C: it is read again once a minute.
 */
let brightnessReads = 0;
let brightnessSets = 0;
let latestRead: Promise<void> = Promise.resolve();

/**
 * Reads the brightness into the store; a read overtaken by a newer read or by a set is dropped.
 * Resolves once the store has an answer: an overtaken read waits for the newer one.
 */
function refreshBrightness(): Promise<void> {
  latestRead = readIntoStore();
  return latestRead;
}

async function readIntoStore(): Promise<void> {
  const read = ++brightnessReads;
  const sets = brightnessSets;
  const b = await readBrightness();
  if (read !== brightnessReads) return latestRead;
  if (sets !== brightnessSets) return;
  assign(b ? { brightnessSource: b.source, brightness: b.level } : { brightnessSource: "none" });
  followDdc();
}

const ddcPoller = createPoller(60_000, refreshBrightness);
let brightnessUsers = 0;
let stopBrightnessEvents: (() => void) | null = null;
let releaseDdc: (() => void) | null = null;

/** The minute's check runs only while the source is an external monitor over DDC/CI. */
function followDdc() {
  if (brightnessUsers && actions.brightnessSource === "ddc") releaseDdc ??= ddcPoller.acquire();
  else {
    releaseDdc?.();
    releaseDdc = null;
  }
}

export const brightnessPoller = {
  acquire(): () => void {
    if (brightnessUsers++ === 0) {
      stopBrightnessEvents = onShellEvent((event) => {
        if (event.type === "display") void refreshBrightness();
        else if (event.type !== "brightness") return;
        else if (actions.brightnessSource === "panel") assign({ brightness: event.level });
        // A panel that answered nothing before (driver loaded late): read it now.
        else if (actions.brightnessSource !== "ddc") void refreshBrightness();
      });
    }
    void refreshBrightness();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--brightnessUsers) return;
      stopBrightnessEvents?.();
      stopBrightnessEvents = null;
      releaseDdc?.();
      releaseDdc = null;
    };
  },
};

/**
 * The level asked for is shown at once, so a drag or held keys build on it; when the device refuses the
 * last one asked, its own level, read again, replaces it.
 */
export function changeBrightness(level: number) {
  const source = actions.brightnessSource;
  if (source !== "panel" && source !== "ddc") return;
  const next = Math.round(Math.max(0, Math.min(100, level)));
  const set = ++brightnessSets;
  assign({ brightness: next });
  void setBrightness(source, next).then((ok) => {
    if (!ok && set === brightnessSets) void refreshBrightness();
  });
}

/** One step from the level last asked for. */
export function stepBrightness(delta: number) {
  changeBrightness(actions.brightness + delta);
}

// ---------- Theme ----------

/** Dark mode is on with Windows and the apps both dark, as Settings' "Dark"; one of them light ("Custom") is not dark mode. */
export function themeState({ appsLight, systemLight }: { appsLight: boolean; systemLight: boolean }) {
  return { lightTheme: appsLight || systemLight, mixedTheme: appsLight !== systemLight };
}

/** Light/dark follows WM_SETTINGCHANGE "ImmersiveColorSet", the broadcast Windows sends when it flips. */
export const themePoller = {
  acquire(): () => void {
    const read = () => assign(themeState(readTheme()));
    read();
    return onShellEvent((event) => {
      if (event.type === "setting" && event.area === "ImmersiveColorSet") read();
    });
  },
};

/** Both modes to the other one, as Settings' "Light" or "Dark": from "Custom" to dark. */
export function toggleTheme() {
  const light = !actions.lightTheme;
  assign(themeState({ appsLight: light, systemLight: light }));
  setLightTheme(light);
}

// ---------- Touch keyboard ----------

const tabTip = () =>
  join(process.env.CommonProgramW6432 ?? process.env.CommonProgramFiles ?? "C:\\Program Files\\Common Files", "microsoft shared", "ink", "TabTip.exe");

/** The taskbar's touch keyboard button; starts TabTip.exe first when its server is not running. */
export function toggleKeyboard() {
  if (toggleTouchKeyboard()) return;
  void openUri(tabTip()).then((started) => {
    if (!started) return;
    // TabTip registers its COM server a moment after it starts.
    let tries = 0;
    const retry = () => {
      if (toggleTouchKeyboard() || ++tries >= 6) return;
      setTimeout(retry, 250);
    };
    setTimeout(retry, 300);
  });
}

// ---------- Recycle Bin ----------

let recycleReads = 0;

function applyRecycleBin(info: RecycleBinInfo) {
  assign({ recycleItems: info?.items ?? 0, recycleBytes: info?.bytes ?? 0, recycleRead: true });
}

/** Reads the bin off the JS thread; a read overtaken by a newer one is dropped. */
async function readRecycleBin() {
  const read = ++recycleReads;
  try {
    const info = await recycleBinInfoAsync();
    if (read === recycleReads) applyRecycleBin(info);
  } catch (error) {
    // The call failed on its worker.
    console.error("[actions] recycle bin", error);
  }
}

/**
 * The Recycle Bin is read when the shell reports a change in it (SHChangeNotifyRegister on each drive's
 * $Recycle.Bin and on CSIDL_BITBUCKET, see shell-events.ts) or a drive comes or goes, as Explorer's
 * Recycle Bin icon follows it. SHQueryRecycleBinW walks every item (66 ms with ~1000 items), so it runs
 * off the JS thread, and a burst (recycling a folder of files) is read once, after it settles. `now`
 * reads at once a bin never read: the bar's tile at start shows the bin as it is from its first frame.
 */
export const recyclePoller = {
  acquire(now = false): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (now && !actions.recycleRead) {
      ++recycleReads;
      applyRecycleBin(recycleBinInfo());
    } else void readRecycleBin();
    const off = onShellEvent((event) => {
      if (event.type !== "recycleBin" && event.type !== "freeSpace") return;
      clearTimeout(timer);
      timer = setTimeout(() => void readRecycleBin(), 300);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  },
};

export function emptyRecycle() {
  // After the menu closes: the confirmation dialog is modal.
  setTimeout(() => {
    emptyRecycleBin();
    void readRecycleBin();
  }, 50);
}

export function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : formatDecimal(value, 1)} ${units[unit]}`;
}

// ---------- Wallpaper ----------

/** The wallpaper follows WM_SETTINGCHANGE SPI_SETDESKWALLPAPER, sent on every change (slideshows too). */
export const wallpaperPoller = {
  acquire(): () => void {
    const read = () => {
      const w = readWallpaper();
      assign({ wallpaper: w?.path ?? "", slideshow: w?.slideshow ?? false });
    };
    read();
    return onShellEvent((event) => {
      if (event.type === "setting" && event.action === SPI_SETDESKWALLPAPER) read();
    });
  },
};

export function applyWallpaper(path: string) {
  if (setWallpaper(path)) assign({ wallpaper: path, slideshow: false });
}

export function advanceWallpaper() {
  if (!nextWallpaper()) return;
  setTimeout(() => {
    const w = readWallpaper();
    if (w) assign({ wallpaper: w.path, slideshow: w.slideshow });
  }, 1500);
}

const IMAGE = /\.(jpe?g|png|bmp)$/i;

function images(dir: string, depth: number, limit: number): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of entries) {
    if (found.length >= limit) break;
    const path = join(dir, name);
    if (IMAGE.test(name)) found.push(path);
    else if (depth > 0 && !name.includes(".")) found.push(...images(path, depth - 1, limit - found.length));
  }
  return found;
}

let gallery = { system: [] as string[], user: [] as string[], at: 0 };

/** Windows' own wallpapers (%WINDIR%\Web\Wallpaper\<tema>) and the pictures at the top of Pictures. */
export function wallpaperChoices() {
  if (Date.now() - gallery.at > 60_000) {
    const windir = process.env.WINDIR ?? process.env.SystemRoot ?? "C:\\Windows";
    const pictures = picturesFolder();
    gallery = {
      system: images(join(windir, "Web", "Wallpaper"), 1, 16),
      user: pictures ? images(pictures, 0, 12) : [],
      at: Date.now(),
    };
  }
  return gallery;
}
