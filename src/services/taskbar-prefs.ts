import { store } from "@tarve/core";
import { config } from "../config";
import { readUserValue } from "../native/shell-item";
import { ABS_AUTOHIDE, explorerTray, taskbarStateAsync, windowRect, windowScale } from "../native/win32";
import { onShellEvent, onWatchChange, SPI_SETWORKAREA } from "../native/shell-events";
import { mainBar } from "../runtime/bar";
import { onMainMessage } from "../runtime/bar-channel";
import { tellBars } from "../runtime/bar-processes";

/** How the taskbar combines buttons: 0 always, 1 when the taskbar is full, 2 never. */
export type GlomLevel = 0 | 1 | 2;

/** TaskbarGlomLevel / MMTaskbarGlomLevel in Explorer\Advanced; missing means 0 (always combine). */
function readGlom(name: "TaskbarGlomLevel" | "MMTaskbarGlomLevel"): GlomLevel {
  const v = readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", name, "dword");
  return v === 1 || v === 2 ? v : 0;
}
const PERSONALIZE = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";
/** Personalization > Colors > "Choose your Windows mode": the taskbar's and Start's (SystemUsesLightTheme; missing is dark, as readTheme takes it). */
const readSystemLight = () => (readUserValue(PERSONALIZE, "SystemUsesLightTheme", "dword") ?? 0) !== 0;
/** Personalization > Colors > "Transparency effects" (EnableTransparency; missing is on): off, the taskbar is solid. */
const readTransparency = () => (readUserValue(PERSONALIZE, "EnableTransparency", "dword") ?? 1) !== 0;

/** Windows taskbar settings the dock mirrors (Settings > Personalization > Taskbar). */
export const taskbarPrefs = store({
  /** Taskbar behaviors > Taskbar alignment. */
  align: "center" as "center" | "left",
  /** Windows accent colour (Personalization > Colors), for the active-app indicator. */
  accent: "#0a84ff",
  /** Windows' mode is light. Read as the module loads, so the bar's first frame is already in it. */
  light: readSystemLight(),
  /** Windows' transparency effects are on: the bar's acrylic can blur. */
  transparency: readTransparency(),
  /** Height of Explorer's taskbar in logical px (48 on Windows 11), which the dock takes by default. */
  height: 48,
  /** Taskbar items > Search: 0 hidden, 1 icon, 2 box, 3 icon and label (SearchboxTaskbarMode). */
  search: 1 as 0 | 1 | 2 | 3,
  /** System > For developers > End task: "Encerrar tarefa" in the taskbar's right-click menu. */
  endTask: false,
  /** Taskbar behaviors > Taskbar location: the screen edge the bar sits on. */
  edge: "bottom" as TaskbarEdge,
  /**
   * Taskbar behaviors > "Show my taskbar apps on": all desktops (VirtualDesktopTaskbarFilter 0)
   * or only the desktop in use (1, or missing: the default).
   */
  allDesktops: false,
  /** Multiple displays > Show my taskbar on all displays (MMTaskbarEnabled). */
  mmEnabled: false,
  /**
   * Multiple displays > When using multiple displays, show my taskbar apps on (MMTaskbarMode):
   * 0 all taskbars, 1 the main taskbar and the one where the window is open, 2 only the taskbar
   * where the window is open.
   */
  mmMode: 0 as 0 | 1 | 2,
  /**
   * Taskbar behaviors > Combine taskbar buttons and hide labels (TaskbarGlomLevel): 0 always
   * (one icon per app, the default), 1 when the taskbar is full, 2 never (one labelled button per window).
   */
  glom: 0 as GlomLevel,
  /** The same, for the taskbars on the other displays (MMTaskbarGlomLevel). */
  mmGlom: 0 as GlomLevel,
  /** Taskbar behaviors > Show badges on taskbar apps (TaskbarBadges: 0 off, 1 or missing on, the default). */
  badges: true,
  /** Taskbar behaviors > Show flashing on taskbar apps (TaskbarFlashing: 0 off, 1 or missing on, the default). */
  flashing: true,
  /**
   * LastActiveClick (no Settings page; 1 on, 0 or missing off, the default): a click on a combined
   * button goes to the app's last active window, then to its next ones, as Ctrl+click does, instead of listing them.
   */
  lastActiveClick: false,
});

onWatchChange(["personalize"], () => {
  taskbarPrefs.transparency = readTransparency();
});

export type TaskbarEdge = "left" | "top" | "right" | "bottom";
const EDGES: readonly TaskbarEdge[] = ["left", "top", "right", "bottom"];

/**
 * Where Windows puts its taskbar: Explorer\Advanced\TaskbarLocation (0 left, 1 top, 2 right,
 * 3 bottom, the ABE_* numbers), else byte 12 of StuckRects3\Settings, where older builds keep it.
 */
function readEdge(): TaskbarEdge {
  const v = readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "TaskbarLocation", "dword");
  if (typeof v === "number" && EDGES[v]) return EDGES[v]!;
  const stuck = readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StuckRects3", "Settings", "binary");
  if (stuck instanceof Uint8Array && stuck.length > 12 && EDGES[stuck[12]!]) return EDGES[stuck[12]!]!;
  return "bottom";
}

/** The edge the dock sits on: the one Windows' taskbar is set to. */
export function dockEdge(): TaskbarEdge {
  return taskbarPrefs.edge;
}

/** A dock on the left or right edge: a column instead of a row. */
export function dockVertical() {
  const edge = taskbarPrefs.edge;
  return edge === "left" || edge === "right";
}

function readEndTask(): boolean {
  return readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\\TaskbarDeveloperSettings", "TaskbarEndTask", "dword") === 1;
}

function readSearchMode(): 0 | 1 | 2 | 3 {
  const v = readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Search", "SearchboxTaskbarMode", "dword");
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : 1;
}

/**
 * The thickness Windows gives its taskbar (height, or width on a side edge), measured on Explorer's
 * own taskbar window (it keeps its size while the dock hides it). An auto-hidden taskbar is a
 * sliver: then the last thickness stands. Measured by the main bar alone: the others, which may start
 * once it auto-hid the taskbar, take its measure (shareHeight).
 */
async function readTaskbarHeight(edge: TaskbarEdge): Promise<number | null> {
  if (!mainBar) return null;
  // Hidden by the dock at the bottom, the taskbar is only measurable mid-relayout (a theme change
  // shows it for a moment at a passing size): each new value would move the reserved strip, and
  // every work-area change stalls the window manager. The size measured before it was hidden (at
  // start, before the dock hides it) stands.
  if (heightMeasured && edge === "bottom" && (config.hideNativeTaskbar || config.mode === "full")) return null;
  const tray = explorerTray();
  if (!tray) return null;
  // Measured now, the state read after: the dock hides the taskbar only once the first read is done (main.tsx).
  const rect = windowRect(tray);
  const scale = windowScale(tray);
  if ((await taskbarStateAsync()) & ABS_AUTOHIDE) return null;
  const side = edge === "left" || edge === "right";
  // The taskbar display's own scale: the system DPI keeps its sign-in value after a scale change.
  const height = Math.round((side ? rect.right - rect.left : rect.bottom - rect.top) / scale);
  if (height < 32 || height > 120) return null;
  heightMeasured = true;
  return height;
}
let heightMeasured = false;

let heightShared = 0;
/** The main bar's measure, told to the other bars: first of all, then as it changes. */
function shareHeight() {
  if (!mainBar || taskbarPrefs.height === heightShared) return;
  heightShared = taskbarPrefs.height;
  tellBars({ type: "taskbarHeight", height: heightShared });
}

let heightGiven: () => void = () => {};
/** Another bar: settled once it holds the main bar's measure. */
const heightFromMain = mainBar ? Promise.resolve() : new Promise<void>((resolve) => (heightGiven = resolve));
if (!mainBar) {
  onMainMessage((message) => {
    if (message.type !== "taskbarHeight") return;
    heightGiven();
    if (message.height === taskbarPrefs.height) return;
    taskbarPrefs.height = message.height;
    notifyPrefs();
  });
}

function readAccent(): string | null {
  const v = readUserValue("Software\\Microsoft\\Windows\\DWM", "AccentColor", "dword");
  if (typeof v !== "number") return null;
  // Stored as 0xAABBGGRR.
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${hex(v & 0xff)}${hex((v >> 8) & 0xff)}${hex((v >> 16) & 0xff)}`;
}

function readAlignment(): "center" | "left" {
  // TaskbarAl: 0 = left, 1 or missing = centre (the Windows 11 default).
  return readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "TaskbarAl", "dword") === 0 ? "left" : "center";
}

/** One entry per subscription: windowsPoller subscribes the same function for each of its users. */
const prefsListeners = new Set<{ fn: () => void }>();

/** Runs `fn` after a taskbar setting the dock mirrors changed; returns the unsubscribe function. */
export function onTaskbarPrefsChange(fn: () => void): () => void {
  const entry = { fn };
  prefsListeners.add(entry);
  return () => prefsListeners.delete(entry);
}

function notifyPrefs() {
  for (const { fn } of prefsListeners) fn();
}

let watching = false;

/**
 * Reads the settings now and again whenever Windows says they changed: the registry keys they
 * live in (Explorer\Advanced, Search, DWM), WM_SETTINGCHANGE ("TraySettings",
 * "ImmersiveColorSet") and display/DPI changes for the taskbar's height. Nothing is polled.
 * Resolves once the first height read (on the shell32 worker) is applied; in another bar, once it
 * holds the main bar's.
 */
export function watchTaskbarPrefs(): Promise<void> {
  if (watching) return Promise.resolve();
  watching = true;
  const notify = notifyPrefs;
  const tick = (): Promise<void> => {
    let heightRead = Promise.resolve();
    let changed = false;
    const set = <K extends keyof typeof taskbarPrefs>(key: K, value: (typeof taskbarPrefs)[K] | null) => {
      if (value === null || value === taskbarPrefs[key]) return;
      taskbarPrefs[key] = value;
      changed = true;
    };
    try {
      set("align", readAlignment());
      set("edge", readEdge());
      heightRead = readTaskbarHeight(taskbarPrefs.edge)
        .then((height) => {
          if (height === null || height === taskbarPrefs.height) return;
          taskbarPrefs.height = height;
          shareHeight();
          notify();
        })
        .catch((error) => console.error("[taskbar-prefs]", error));
      set("accent", readAccent());
      set("search", readSearchMode());
      set("endTask", readEndTask());
      set("allDesktops", readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "VirtualDesktopTaskbarFilter", "dword") === 0);
      set("mmEnabled", readMultiMonEnabled());
      set("mmMode", readMultiMonMode());
      set("glom", readGlom("TaskbarGlomLevel"));
      set("mmGlom", readGlom("MMTaskbarGlomLevel"));
      set("badges", readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "TaskbarBadges", "dword") !== 0);
      set("flashing", readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "TaskbarFlashing", "dword") !== 0);
      set("lastActiveClick", readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "LastActiveClick", "dword") === 1);
    } catch (error) {
      console.error("[taskbar-prefs]", error);
    }
    if (changed) notify();
    return heightRead;
  };
  const first = Promise.all([tick().then(shareHeight), heightFromMain]).then(() => {});
  onWatchChange(["advanced", "search", "dwm"], tick);
  let settle: ReturnType<typeof setTimeout> | undefined;
  onShellEvent((event) => {
    if (event.type === "setting" && event.area === "ImmersiveColorSet" && readSystemLight() !== taskbarPrefs.light) {
      // The mode is written before the broadcast: the bar turns with the taskbar, not after the settle.
      taskbarPrefs.light = !taskbarPrefs.light;
      notify();
    }
    const relevant =
      event.type === "display" ||
      event.type === "explorerRestarted" ||
      (event.type === "setting" && (event.area === "TraySettings" || event.area === "ImmersiveColorSet" || event.action === SPI_SETWORKAREA));
    if (!relevant) return;
    clearTimeout(settle);
    // Explorer resizes its taskbar a moment after announcing the change.
    settle = setTimeout(tick, 300);
  });
  return first;
}

/** The dock's alignment: the user's choice, or Windows' own when set to follow it. */
export function dockAlign(): "center" | "left" {
  return config.align === "center" || config.align === "left" ? config.align : taskbarPrefs.align;
}
/** Explorer\Advanced\MMTaskbarEnabled: 1 shows Explorer's taskbar on every display (Windows 11 default on). */
function readMultiMonEnabled(): boolean {
  return readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "MMTaskbarEnabled", "dword") === 1;
}
/** Explorer\Advanced\MMTaskbarMode (0 missing = all taskbars). */
function readMultiMonMode(): 0 | 1 | 2 {
  const v = readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "MMTaskbarMode", "dword");
  return v === 1 || v === 2 ? v : 0;
}
/**
 * The dock stands in for the main taskbar, which Explorer keeps on the primary display; the other
 * displays keep Explorer's secondary taskbars. With "only the taskbar where the window is open"
 * (MMTaskbarEnabled=1, MMTaskbarMode=2) the main taskbar lists only the windows on its display,
 * so the dock does the same. Modes 0 and 1 list every window on the main taskbar.
 */
export function buttonsOnOwnDisplayOnly(): boolean {
  return taskbarPrefs.mmEnabled && taskbarPrefs.mmMode === 2;
}
