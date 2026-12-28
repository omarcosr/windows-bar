import { openPluginLibrary } from "@tarve/core";
import { onExit } from "../services/exit";
import { CFunction, dlopen, read } from "./ffi";
import { followForeground, onShellEvent } from "./shell-events";
import { exePathOf, explorerSecondaryTrays, explorerTray, windowClass as classOf, foregroundWindow, monitorOf, tapKey, tapKeys, VK, windowPid, type HWND } from "./win32";
import { barDisplay } from "../runtime/bar";

let commandWorker: ReturnType<typeof openCommandWorker> | undefined;
/** Its own worker: a command waits on Explorer's thread (up to its timeout) without holding other queues. */
function openCommandWorker() {
  return openPluginLibrary(
    "user32.dll",
    { SendMessageTimeoutW: { args: ["ptr", "u32", "u64", "i64", "u32", "u32", "buffer"], returns: "i64", async: true } },
    "windows-bar-commands",
  ).symbols;
}

/** WM_COMMAND to Explorer's taskbar window; true when delivered (the LRESULT is normally zero). */
async function trayCommand(id: number): Promise<boolean> {
  const tray = explorerTray();
  if (!tray) return false;
  commandWorker ??= openCommandWorker();
  return !!(await commandWorker.SendMessageTimeoutW(tray, 0x111 /* WM_COMMAND */, BigInt(id), 0n, 0x2 | 0x20 /* SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT */, 500, new Uint8Array(8)));
}

const user32 = dlopen("user32.dll", {
  PostMessageW: { args: ["ptr", "u32", "u64", "i64"], returns: "i32" },
  AllowSetForegroundWindow: { args: ["u32"], returns: "i32" },
  SetForegroundWindow: { args: ["ptr"], returns: "i32" },
  FindWindowW: { args: ["ptr", "ptr"], returns: "ptr" },
});
const shell32 = dlopen("shell32.dll", {
  SHParseDisplayName: { args: ["ptr", "ptr", "ptr", "u32", "ptr"], returns: "i32" },
  SHOpenFolderAndSelectItems: { args: ["ptr", "u32", "ptr", "u32"], returns: "i32" },
  ILFree: { args: ["ptr"], returns: "void" },
});
const powrprof = dlopen("powrprof.dll", {
  SetSuspendState: { args: ["i32", "i32", "i32"], returns: "i32" },
});
const user32Power = dlopen("user32.dll", {
  ExitWindowsEx: { args: ["u32", "u32"], returns: "i32" },
});
const ole32 = dlopen("ole32.dll", {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
  CoUninitialize: { args: [], returns: "void" },
  CLSIDFromString: { args: ["ptr", "ptr"], returns: "i32" },
  CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
});

const wide = (value: string) => Buffer.from(`${value}\0`, "utf16le");

function guid(value: string) {
  const result = new Uint8Array(16);
  if (ole32.symbols.CLSIDFromString(wide(value), result) < 0) throw new Error("Invalid shell GUID");
  return result;
}

/** Fallback through IShellDispatch4; CFunction uses Tarve's pointerFunction bridge. */
function toggleDesktopCom(): boolean {
  const initialized = ole32.symbols.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
  // An existing MTA is fine too (RPC_E_CHANGED_MODE); do not uninitialize its apartment.
  if (initialized < 0 && initialized !== -2147417850) return false;
  try {
    const out = new Uint8Array(8);
    if (ole32.symbols.CoCreateInstance(
      guid("{13709620-C279-11CE-A49E-444553540000}"), null, 5 /* CLSCTX_INPROC_SERVER | CLSCTX_LOCAL_SERVER */,
      guid("{EFD84B2D-4BCF-4298-BE25-EB542A59FBDA}"), out,
    ) < 0) return false;
    const object = Number(new DataView(out.buffer).getBigUint64(0, true));
    if (!object) return false;
    const table = read.ptr(object)!;
    const release = new CFunction({ ptr: read.ptr(table, 2 * 8)!, args: ["ptr"], returns: "u32" });
    try {
      // IDispatch (7), IShellDispatch (23), IShellDispatch2 (9), IShellDispatch3 (1), WindowsSecurity (1).
      const toggle = new CFunction({ ptr: read.ptr(table, 41 * 8)!, args: ["ptr"], returns: "i32" });
      try { return toggle(object) >= 0; } finally { toggle.close(); }
    } finally {
      release(object);
      release.close();
    }
  } finally {
    if (initialized >= 0) ole32.symbols.CoUninitialize();
  }
}

/** Toggle the Explorer desktop without synthetic keyboard input or our own tray host. */
export async function toggleDesktop(): Promise<boolean> {
  try {
    if (await trayCommand(407)) return true;
    return toggleDesktopCom();
  } catch (error) {
    console.error("[desktop] Não foi possível alternar a área de trabalho", error);
    return false;
  }
}


/*
 * Shell surfaces opened the way the taskbar opens them: through Explorer or a shell URI, never with
 * synthetic shortcuts. A faked Win+N / Win+A / ALT counts as keyboard use, so Windows and the XAML
 * flyouts draw focus rectangles on whatever they focus (the "outline" bug).
 */

/** ShellExecuteW on a native thread of its own, with COM initialised there as ShellExecute asks (STA, no OLE1 DDE). */
export interface ShellWorker {
  /** Inside a ShellExecute, or about to be. */
  busy: boolean;
  execute(verb: Buffer, file: Buffer, directory: Buffer | null): Promise<bigint>;
  /** Blocks until the ShellExecute under way has returned, `ms` at most. */
  wait(ms: number): void;
}

const procAddress = (module: string, name: string): number =>
  kernel32.symbols.GetProcAddress(kernel32.symbols.LoadLibraryW(wide(module)), Buffer.from(`${name}\0`, "latin1"));

function openShellWorker(): ShellWorker {
  const library = openPluginLibrary(
    "shell32.dll",
    { ShellExecuteW: { args: ["ptr", "buffer", "buffer", "ptr", "buffer", "i32"], returns: "i64", async: true } },
    "windows-bar-launch",
  );
  const coInitialize = library.pointerFunction(procAddress("ole32.dll", "CoInitializeEx"), { args: ["ptr", "u32"], returns: "i32", async: true });
  const setEvent = library.pointerFunction(procAddress("kernel32.dll", "SetEvent"), { args: ["ptr"], returns: "i32", async: true });
  // Queued first: every ShellExecute on this thread runs in its apartment.
  void coInitialize(null, 0x2 | 0x4 /* COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE */).then((hr) => {
    if (hr < 0) console.error("[desktop] CoInitializeEx falhou", hr);
  });
  // Manual-reset, signalled while no ShellExecute is under way on the thread.
  const idle = kernel32.symbols.CreateEventW(null, 1, 1, null);
  const worker: ShellWorker = {
    busy: false,
    async execute(verb, file, directory) {
      worker.busy = true;
      kernel32.symbols.ResetEvent(idle);
      const result = library.symbols.ShellExecuteW(null, verb, file, null, directory, 1 /* SW_SHOWNORMAL */);
      // Set by the thread itself as ShellExecute returns: an exit, which runs no more JS, still sees it.
      const signalled = setEvent(idle);
      try {
        return await result;
      } finally {
        await signalled.catch(() => 0);
        worker.busy = false;
      }
    },
    wait: (ms) => kernel32.symbols.WaitForSingleObject(idle, ms),
  };
  return worker;
}

/**
 * Hands each ShellExecute to a worker not inside one, opening another when all are: a slow start (a
 * packaged app's activation; Settings held the thread 1.9 s) holds up no later one, and they start
 * in the order asked.
 */
export function shellExecutePool(open: () => ShellWorker) {
  const workers: ShellWorker[] = [];
  return {
    workers,
    execute(verb: Buffer, file: Buffer, directory: Buffer | null): Promise<bigint> {
      let worker = workers.find((w) => !w.busy);
      if (!worker) workers.push((worker = open()));
      return worker.execute(verb, file, directory);
    },
  };
}
const launches = shellExecutePool(openShellWorker);

/**
 * A start asked for just before the dock quits still happens: the exit waits for the ShellExecutes
 * under way, within the ~10 s a new launch waits for a closing dock (main.tsx claimInstance) with
 * the taskbar's settle before it. A UAC prompt left open would hold it longer.
 */
const LAUNCH_EXIT_MS = 5000;
onExit(() => {
  const until = Date.now() + LAUNCH_EXIT_MS;
  for (const worker of launches.workers) if (worker.busy) worker.wait(Math.max(0, until - Date.now()));
});

/**
 * Opens a URI, program, document or shortcut through the shell, in-process (no cmd.exe, no quoting),
 * as Explorer does, off the JS thread; true once ShellExecute has started it.
 */
export async function openUri(uri: string, directory?: string, verb = "open"): Promise<boolean> {
  try {
    return Number(await launches.execute(wide(verb), wide(uri), directory ? wide(directory) : null)) > 32;
  } catch (error) {
    console.error("[desktop] ShellExecuteW falhou", uri, error);
    return false;
  }
}

/** The processes that draw the Start menu (and its search) on Windows 11. */
const START_HOSTS = /\\(SearchHost|StartMenuExperienceHost|SearchApp)\.exe$/i;

/** Whether the Start menu is the window in front (open). */
export function startMenuInFront(): boolean {
  const fg = foregroundWindow();
  return !!fg && START_HOSTS.test(exePathOf(windowPid(fg)));
}

/** A press of Start's button on this bar's display's taskbar, under way (pressStartButton): a press meanwhile adds none. */
let pressing: Promise<void> | null = null;

/**
 * The Start button: opens the Start menu, or closes it when open. On the main bar, and to close it,
 * SC_TASKLIST to Explorer's taskbar (Start opens on the primary display). Another bar presses the
 * Start button of Explorer's taskbar on its own display (taskbar-buttons.ts), off the JS thread, so
 * Start opens there; with no such taskbar (Windows' setting off), no button or a press refused, it
 * opens as on the main bar.
 */
export function openStartMenu() {
  const tray = barDisplay && !startMenuInFront() ? barTaskbar() : null;
  if (!tray) return taskList();
  if (pressing) return;
  pressing = import("./taskbar-buttons")
    .then(({ pressStartButton }) => pressStartButton(tray))
    .then(
      (pressed) => void (pressed || taskList()),
      (error: unknown) => {
        console.error("[desktop] Start's button", error);
        taskList();
      },
    )
    .finally(() => (pressing = null));
}

/** SC_TASKLIST to Explorer's main taskbar, or the Win key without one. */
function taskList() {
  const tray = explorerTray();
  if (!tray || !user32.symbols.PostMessageW(tray, 0x112 /* WM_SYSCOMMAND */, 0xf130n /* SC_TASKLIST */, 0n)) tapKey(VK.LWIN);
}

/** Explorer's taskbar on the display of this bar, not the main one (Shell_SecondaryTrayWnd); null where Windows shows none. */
function barTaskbar(): HWND | null {
  if (!barDisplay) return null;
  const { x, y } = barDisplay;
  return explorerSecondaryTrays().find((tray) => {
    const { monitor } = monitorOf(tray);
    return monitor.left === x && monitor.top === y;
  }) ?? null;
}

/** The Run dialog (Explorer's own File > Run command). */
export async function openRunDialog() {
  if (!(await trayCommand(401).catch(() => false))) tapKeys(VK.LWIN, 0x52 /* R */);
}

/*
 * The taskbar's flyouts (Quick Settings, notification center) are shell windows that close when
 * they lose activation (a click anywhere else), and the taskbar button toggles them. Both depend on
 * the flyout being the active window, which needs foreground rights: the dock does not take
 * activation when clicked, so it hands its rights (it received the click) to the shell first.
 */

/** Processes that draw the taskbar's flyouts. */
const FLYOUT_HOSTS = /\\(ShellHost|ShellExperienceHost)\.exe$/i;
const hostCache = new Map<number, boolean>();
function isFlyout(hwnd: HWND | null) {
  if (!hwnd) return false;
  const pid = windowPid(hwnd);
  let host = hostCache.get(pid);
  if (host === undefined) {
    host = FLYOUT_HOSTS.test(exePathOf(pid));
    if (hostCache.size > 64) hostCache.clear();
    hostCache.set(pid, host);
  }
  return host;
}

/** Whether a flyout is, or just was, the active window: clicking the dock closes it before the click lands. */
const flyout = followForeground((hwnd) => isFlyout(hwnd as unknown as HWND), foregroundWindow() as number | null);

const QUICK_SETTINGS = "ControlCenterWindow";

/** The window class of the flyout last in front: Quick Settings is ControlCenterWindow, the notification center another. */
let lastFlyoutClass = "";
onShellEvent((event) => {
  if (event.type === "foreground" && event.hwnd && isFlyout(event.hwnd as unknown as HWND)) lastFlyoutClass = classOf(event.hwnd as unknown as HWND);
});

function toggleFlyout(uri: string, windowClass: string | null, keys: number[]) {
  // This flyout was open a moment ago: the click on the dock took the activation from it and closed
  // it, as the taskbar button's second press. Another flyout closed by the click is no reason not
  // to open this one (clock, then network: the taskbar swaps them).
  const front = foregroundWindow();
  const open = isFlyout(front) || flyout.recently(400);
  const flyoutClass = isFlyout(front) ? classOf(front!) : lastFlyoutClass;
  const same = windowClass ? flyoutClass === windowClass : flyoutClass !== QUICK_SETTINGS;
  if (open && same) {
    flyout.reset();
    return;
  }
  user32.symbols.AllowSetForegroundWindow(0xffffffff /* ASFW_ANY */);
  void openUri(uri).then((opened) => {
    if (!opened) {
      tapKeys(...keys);
      return;
    }
    // Activate it if the shell left it inactive; an inactive flyout never closes on an outside click.
    if (!windowClass) return;
    setTimeout(() => {
      if (isFlyout(foregroundWindow())) return;
      const flyout = user32.symbols.FindWindowW(wide(windowClass), null);
      if (flyout) user32.symbols.SetForegroundWindow(flyout);
    }, 250);
  });
}

/** Notification center with the calendar, as clicking the taskbar clock opens and closes it. */
export function openNotificationCenter() {
  toggleFlyout("ms-actioncenter:", null, [VK.LWIN, 0x4e /* N */]);
}

/** Quick settings (network, volume, battery), as clicking those taskbar icons opens and closes it. */
export function openQuickSettings() {
  toggleFlyout("ms-actioncenter:controlcenter/&showFooter=true", QUICK_SETTINGS, [VK.LWIN, 0x41 /* A */]);
}


/** "Abrir local do arquivo": Explorer opens the folder with the item selected (SHOpenFolderAndSelectItems). */
export function showInFolder(path: string): boolean {
  const out = new Uint8Array(8);
  if (shell32.symbols.SHParseDisplayName(wide(path), null, out, 0, null) < 0) return false;
  const pidl = Number(new DataView(out.buffer).getBigUint64(0, true));
  if (!pidl) return false;
  try {
    return shell32.symbols.SHOpenFolderAndSelectItems(pidl, 0, null, 0) >= 0;
  } finally {
    shell32.symbols.ILFree(pidl);
  }
}

/** "Sair" in Start's power menu: ends the session (ExitWindowsEx, EWX_LOGOFF). */
export function signOut() {
  user32Power.symbols.ExitWindowsEx(0 /* EWX_LOGOFF */, 0);
}

/** "Suspender": sleep, never hibernate (SetSuspendState(FALSE, …)), as Start does. */
export function sleep() {
  powrprof.symbols.SetSuspendState(0, 0, 0);
}

const advapi32 = dlopen("advapi32.dll", {
  OpenProcessToken: { args: ["u64", "u32", "ptr"], returns: "i32" },
  LookupPrivilegeValueW: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  GetTokenInformation: { args: ["ptr", "u32", "ptr", "u32", "ptr"], returns: "i32" },
  AdjustTokenPrivileges: { args: ["ptr", "i32", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
  RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
  InitiateShutdownW: { args: ["ptr", "ptr", "u32", "u32", "u32"], returns: "u32" },
});
const kernel32 = dlopen("kernel32.dll", {
  GetCurrentProcess: { args: [], returns: "u64" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
  LoadLibraryW: { args: ["ptr"], returns: "ptr" },
  GetProcAddress: { args: ["ptr", "ptr"], returns: "ptr" },
  CreateEventW: { args: ["ptr", "i32", "i32", "ptr"], returns: "ptr" },
  ResetEvent: { args: ["ptr"], returns: "i32" },
  WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
});
const powerCaps = dlopen("powrprof.dll", {
  GetPwrCapabilities: { args: ["ptr"], returns: "u8" },
});

const SE_PRIVILEGE_ENABLED = 0x2;

/** This process's token, opened to read and adjust its privileges; null when it cannot be. */
function openToken(): number | null {
  const token = new BigUint64Array(1);
  if (!advapi32.symbols.OpenProcessToken(kernel32.symbols.GetCurrentProcess(), 0x28 /* TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY */, token) || !token[0]) return null;
  return Number(token[0]);
}

/** Enabled or not on `token`; null when the token does not hold the privilege at all. */
function privilegeState(token: number, luid: DataView): boolean | null {
  const size = new Uint32Array(1);
  advapi32.symbols.GetTokenInformation(token, 3 /* TokenPrivileges */, null, 0, size);
  if (!size[0]) return null;
  const info = new Uint8Array(size[0]);
  if (!advapi32.symbols.GetTokenInformation(token, 3, info, info.length, size)) return null;
  // TOKEN_PRIVILEGES: PrivilegeCount, then LUID_AND_ATTRIBUTES { LowPart, HighPart, Attributes } each.
  const view = new DataView(info.buffer);
  for (let i = 0, count = view.getUint32(0, true); i < count; i++) {
    const at = 4 + i * 12;
    if (view.getUint32(at, true) === luid.getUint32(0, true) && view.getInt32(at + 4, true) === luid.getInt32(4, true)) {
      return (view.getUint32(at + 8, true) & SE_PRIVILEGE_ENABLED) !== 0;
    }
  }
  return null;
}

function setPrivilege(token: number, luid: DataView, enabled: boolean) {
  const privileges = new DataView(new ArrayBuffer(16));
  privileges.setUint32(0, 1, true);
  privileges.setUint32(4, luid.getUint32(0, true), true);
  privileges.setInt32(8, luid.getInt32(4, true), true);
  privileges.setUint32(12, enabled ? SE_PRIVILEGE_ENABLED : 0, true);
  advapi32.symbols.AdjustTokenPrivileges(token, 0, new Uint8Array(privileges.buffer), 0, null, null);
}

function lookupPrivilege(name: string): DataView | null {
  const luid = new Uint8Array(8);
  return advapi32.symbols.LookupPrivilegeValueW(null, wide(name), luid) ? new DataView(luid.buffer) : null;
}

/** Whether this process has privilege `name` enabled; null when its token does not hold it. */
export function privilegeEnabled(name: string): boolean | null {
  const token = openToken();
  if (!token) return null;
  try {
    const luid = lookupPrivilege(name);
    return luid ? privilegeState(token, luid) : null;
  } finally {
    kernel32.symbols.CloseHandle(token);
  }
}

/** Runs `call` with privilege `name` enabled, then leaves it as it was; false, without running it, when the token cannot have it. */
export function withPrivilege(name: string, call: () => boolean): boolean {
  const token = openToken();
  if (!token) return false;
  try {
    const luid = lookupPrivilege(name);
    const was = luid && privilegeState(token, luid);
    if (!luid || was === null) return false;
    if (!was) {
      setPrivilege(token, luid, true);
      if (privilegeState(token, luid) !== true) return false;
    }
    try {
      return call();
    } finally {
      if (!was) setPrivilege(token, luid, false);
    }
  } finally {
    kernel32.symbols.CloseHandle(token);
  }
}

function machineDword(sub: string, name: string): number | null {
  const value = new Uint32Array(1);
  const size = new Uint32Array([4]);
  const status = advapi32.symbols.RegGetValueW(0xffffffff80000002n /* HKEY_LOCAL_MACHINE */, wide(sub), wide(name), 0x10 /* RRF_RT_REG_DWORD */, null, new Uint8Array(value.buffer), new Uint8Array(size.buffer));
  return status === 0 ? value[0]! : null;
}

/**
 * Fast Startup, which Start's Shut down keeps (a hybrid shutdown): Power Options' "Turn on fast
 * startup" or the policy requiring it, and only while a hibernation file exists
 * (SYSTEM_POWER_CAPABILITIES.HiberFilePresent), as Power Options offers it.
 */
export function fastStartup(): boolean {
  const caps = new Uint8Array(76); // sizeof(SYSTEM_POWER_CAPABILITIES)
  return (
    (machineDword("SOFTWARE\\Policies\\Microsoft\\Windows\\System", "HiberbootEnabled") === 1 ||
      machineDword("SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power", "HiberbootEnabled") === 1) &&
    powerCaps.symbols.GetPwrCapabilities(caps) !== 0 &&
    caps[8] !== 0
  );
}

const SHUTDOWN_FORCE_OTHERS = 0x1;
const SHUTDOWN_RESTART = 0x4;
const SHUTDOWN_POWEROFF = 0x8;
const SHUTDOWN_HYBRID = 0x200;
/** "Other (Planned)": SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_MINOR_OTHER | SHTDN_REASON_FLAG_PLANNED. */
const REASON_OTHER_PLANNED = 0x80000000;
/** InitiateShutdownW without SHUTDOWN_FORCE_OTHERS while another account is signed in (fast user switching). */
const ERROR_SHUTDOWN_USERS_LOGGED_ON = 1191;

/** InitiateShutdownW: its error code, 0 when Windows started it. */
export type InitiateShutdown = (flags: number, reason: number) => number;
const initiateShutdown: InitiateShutdown = (flags, reason) => advapi32.symbols.InitiateShutdownW(null, null, 0, flags, reason) as number;

/** Started; refused because another account is signed in (only `othersToo` gets past it); or not started. */
export type EndSession = "started" | "othersSignedIn" | "failed";

/**
 * Restarts or shuts down as Start does: at once, with SeShutdownPrivilege enabled for the call
 * only, and without forcing this account's apps, so they are asked to close and can refuse. With
 * `othersToo` (after the user confirmed it, as Start asks) it goes on while other accounts are
 * signed in (SHUTDOWN_FORCE_OTHERS). `initiate` is the InitiateShutdownW call (tests pass their own).
 */
export function endSession(kind: "restart" | "shutDown", othersToo = false, initiate: InitiateShutdown = initiateShutdown): EndSession {
  const flags = (kind === "restart" ? SHUTDOWN_RESTART : SHUTDOWN_POWEROFF | (fastStartup() ? SHUTDOWN_HYBRID : 0)) | (othersToo ? SHUTDOWN_FORCE_OTHERS : 0);
  let error = -1;
  withPrivilege("SeShutdownPrivilege", () => (error = initiate(flags, REASON_OTHER_PLANNED)) === 0);
  return error === 0 ? "started" : error === ERROR_SHUTDOWN_USERS_LOGGED_ON ? "othersSignedIn" : "failed";
}

/** "Reiniciar" in Start's power menu; `othersToo` once the user confirmed other accounts may lose work. */
export function restart(othersToo = false): EndSession {
  return endSession("restart", othersToo);
}

/** "Desligar" in Start's power menu (hybrid while Fast Startup is on); `othersToo` as for restart. */
export function shutDown(othersToo = false): EndSession {
  return endSession("shutDown", othersToo);
}
