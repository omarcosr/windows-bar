import { dlopen } from "./ffi";

/**
 * Who uses the microphone or the camera, as Windows records it for its privacy indicator: the
 * CapabilityAccessManager consent store, one subkey per packaged app (its family name) and, under
 * NonPackaged, one per desktop program (its path with '#' for '\'). An app is using the device while
 * LastUsedTimeStart is set and LastUsedTimeStop is 0.
 */

export type Device = "microphone" | "camera";

export const CONSENT_STORE = "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore";
const DEVICE_KEYS: Record<Device, string> = { microphone: "microphone", camera: "webcam" };

export interface ConsentEntry {
  device: Device;
  /** The subkey: a package family name, or a NonPackaged program's encoded path. */
  key: string;
  packaged: boolean;
  /** LastUsedTimeStart / LastUsedTimeStop as FILETIMEs, 0n when missing. */
  start: bigint;
  stop: bigint;
}

/** A running process as walkProcesses() reads it. */
export interface ProcessInfo {
  pid: number;
  /** Its creation time as a FILETIME. */
  created: bigint;
  /** Its program's path, "" when out of reach. */
  path: string;
  /** Its AppUserModelID, when asked for and packaged; else "". */
  appId: string;
}

export interface DeviceUse {
  device: Device;
  /** The program's path, for a desktop program. */
  path?: string;
  /** The package family name and the running app's AppUserModelID, for a packaged app. */
  family?: string;
  appId?: string;
}

/** A NonPackaged subkey's program path. */
export const consentPath = (key: string) => key.replace(/#/g, "\\");

export const inUse = (entry: ConsentEntry) => entry.start !== 0n && entry.stop === 0n;

/**
 * Windows' own processes: programs in the Windows folder, and packages of the Windows publisher
 * (cw5n1h2txyewy: Settings, the shell's hosts), unlike Microsoft's Store apps (8wekyb3d8bbwe).
 */
export function isSystem(entry: ConsentEntry, windowsDir: string): boolean {
  if (entry.packaged) return /_cw5n1h2txyewy$/i.test(entry.key);
  const dir = windowsDir.replace(/\\+$/, "").toLowerCase();
  return !!dir && consentPath(entry.key).toLowerCase().startsWith(`${dir}\\`);
}

/** The process found running an entry's program, or null when none was: kept per use (entry and start) across reads. */
export type Match = { pid: number; created: bigint; use: DeviceUse } | null;

const useKey = (entry: ConsentEntry) => `${entry.device}|${entry.key.toLowerCase()}|${entry.start}`;

/**
 * The entries in use whose program runs now as far as `known` tells, by device and without
 * duplicates, and those it cannot tell (`unknown`: never looked up, or their process ended), which
 * need the process list (matchUses). A process counts only when it was started before the use
 * began: an entry left at 0 by an instance that ended (a crash, a shutdown) is stale even while the
 * program runs again. So a use found stale stays stale (no process started later can count), and one
 * found running is checked again only through its process (`alive`). Uses gone from the store are forgotten.
 */
export function knownUses(
  entries: readonly ConsentEntry[],
  windowsDir: string,
  known: Map<string, Match>,
  alive: (pid: number, created: bigint) => boolean,
): { uses: DeviceUse[]; unknown: ConsentEntry[] } {
  const uses: DeviceUse[] = [];
  const unknown: ConsentEntry[] = [];
  const shown = new Set<string>();
  const current = new Set<string>();
  for (const entry of entries) {
    if (!inUse(entry) || isSystem(entry, windowsDir)) continue;
    const use = useKey(entry);
    const id = use.slice(0, use.lastIndexOf("|"));
    // The user's and the machine's store may both record it.
    if (current.has(use)) continue;
    current.add(use);
    if (shown.has(id)) continue;
    let found = known.get(use);
    if (found && !alive(found.pid, found.created)) {
      known.delete(use);
      found = undefined;
    }
    if (found === undefined) unknown.push(entry);
    else if (found) {
      shown.add(id);
      uses.push(found.use);
    }
  }
  for (const use of known.keys()) if (!current.has(use)) known.delete(use);
  return { uses, unknown };
}

/** Looks `unknown` (knownUses) up in `processes` and keeps in `known` the earliest process started before each use began that runs its program, or null. */
export function matchUses(unknown: readonly ConsentEntry[], processes: readonly ProcessInfo[], known: Map<string, Match>) {
  const byAge = processes.filter((p) => p.created !== 0n).sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
  for (const entry of unknown) {
    let found: Match = null;
    if (entry.packaged) {
      const family = entry.key.toLowerCase();
      const p = byAge.find((p) => p.created <= entry.start && !!p.appId && p.appId.split("!")[0]!.toLowerCase() === family);
      if (p) found = { pid: p.pid, created: p.created, use: { device: entry.device, family: entry.key, appId: p.appId } };
    } else {
      const path = consentPath(entry.key);
      const lower = path.toLowerCase();
      const p = byAge.find((p) => p.created <= entry.start && p.path.toLowerCase() === lower);
      if (p) found = { pid: p.pid, created: p.created, use: { device: entry.device, path } };
    }
    known.set(useKey(entry), found);
  }
}

// ---------- Processes ----------

let kernel: ReturnType<typeof openKernel> | undefined;
const openKernel = () =>
  dlopen("kernel32.dll", {
    K32EnumProcesses: { args: ["ptr", "u32", "ptr"], returns: "i32" },
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    GetProcessTimes: { args: ["u64", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    GetExitCodeProcess: { args: ["u64", "ptr"], returns: "i32" },
    QueryFullProcessImageNameW: { args: ["u64", "u32", "ptr", "ptr"], returns: "i32" },
    GetApplicationUserModelId: { args: ["u64", "ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  }).symbols;
const times = new BigUint64Array(4);
const timeBytes = [0, 1, 2, 3].map((i) => new Uint8Array(times.buffer, i * 8, 8));
const exitCode = new Uint32Array(1);
const exitBytes = new Uint8Array(exitCode.buffer);
const text = new Uint16Array(1024);
const textBytes = new Uint8Array(text.buffer);
const textLength = new Uint32Array(1);
const textLengthBytes = new Uint8Array(textLength.buffer);
const STILL_ACTIVE = 259;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/** An open process's creation time, 0n when it has exited (a process object outlives its process while handles to it remain). */
function createdIfRunning(handle: bigint | number): bigint {
  const K = kernel!;
  if (!K.GetExitCodeProcess(handle, exitBytes) || exitCode[0] !== STILL_ACTIVE) return 0n;
  return K.GetProcessTimes(handle, timeBytes[0]!, timeBytes[1]!, timeBytes[2]!, timeBytes[3]!) ? times[0]! : 0n;
}

/** Process `pid` still runs and is the one created at `created` (a pid is soon reused). */
export function processAlive(pid: number, created: bigint): boolean {
  kernel ??= openKernel();
  const handle = kernel.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return false;
  try {
    return createdIfRunning(handle) === created;
  } finally {
    kernel.CloseHandle(handle);
  }
}

let pids = new Uint32Array(1024);
/** The ids of the processes now (EnumProcesses: under 1 ms for 480). */
function processIds(): Uint32Array {
  const needed = new Uint32Array(1);
  for (;;) {
    if (!kernel!.K32EnumProcesses(pids, pids.byteLength, new Uint8Array(needed.buffer))) return new Uint32Array(0);
    // A full buffer may have left some out.
    if (needed[0]! < pids.byteLength) return pids.slice(0, needed[0]! / 4);
    pids = new Uint32Array(pids.length * 2);
  }
}

function processInfo(pid: number, withAppId: boolean): ProcessInfo | null {
  const K = kernel!;
  const handle = K.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return null;
  try {
    const created = createdIfRunning(handle);
    if (!created) return null;
    textLength[0] = text.length;
    const path = K.QueryFullProcessImageNameW(handle, 0, textBytes, textLengthBytes) ? Buffer.from(text.buffer, 0, textLength[0]! * 2).toString("utf16le") : "";
    let appId = "";
    textLength[0] = text.length;
    if (withAppId && K.GetApplicationUserModelId(handle, textLengthBytes, textBytes) === 0) appId = Buffer.from(text.buffer, 0, Math.max(0, textLength[0]! - 1) * 2).toString("utf16le");
    return { pid, created, path, appId };
  } finally {
    K.CloseHandle(handle);
  }
}

/** The JS thread's longest stretch on the process list before it lets frames and input through. */
const SLICE_MS = 2;

/**
 * Every running process, with its AppUserModelID when `withAppId`: one OpenProcess each, ~25 µs, so
 * ~12 ms for 480, read SLICE_MS at a time with the event loop turning between. Null once `stale()`.
 */
export async function walkProcesses(withAppId: boolean, stale: () => boolean): Promise<ProcessInfo[] | null> {
  let until = performance.now() + SLICE_MS;
  kernel ??= openKernel();
  const ids = processIds();
  const out: ProcessInfo[] = [];
  for (const pid of ids) {
    if (performance.now() >= until) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (stale()) return null;
      until = performance.now() + SLICE_MS;
    }
    const info = processInfo(pid, withAppId);
    if (info) out.push(info);
  }
  return out;
}

// ---------- Reading the store ----------

const HKCU = 0xffffffff80000001n;
const HKLM = 0xffffffff80000002n;
const KEY_READ = 0x20019;
const RRF_RT_REG_QWORD = 0x40;

let advapi: ReturnType<typeof openAdvapi> | undefined;
const openAdvapi = () =>
  dlopen("advapi32.dll", {
    RegOpenKeyExW: { args: ["u64", "ptr", "u32", "u32", "ptr"], returns: "i32" },
    RegEnumKeyExW: { args: ["u64", "u32", "ptr", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
    RegCloseKey: { args: ["u64"], returns: "i32" },
  }).symbols;

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");
const START = wide("LastUsedTimeStart");
const STOP = wide("LastUsedTimeStop");
const qword = new BigUint64Array(1);
const qwordBytes = new Uint8Array(qword.buffer);
const size = new Uint32Array(1);
const sizeBytes = new Uint8Array(size.buffer);
const nameBuf = new Uint16Array(1024);
const nameBytes = new Uint8Array(nameBuf.buffer);
const length = new Uint32Array(1);
const lengthBytes = new Uint8Array(length.buffer);

function openKey(root: bigint, path: string): bigint | null {
  const key = new BigUint64Array(1);
  advapi ??= openAdvapi();
  return advapi.RegOpenKeyExW(root, wide(path), 0, KEY_READ, new Uint8Array(key.buffer)) === 0 ? key[0]! : null;
}

function subkeys(key: bigint): string[] {
  const names: string[] = [];
  for (let index = 0; ; index++) {
    length[0] = nameBuf.length;
    if (advapi!.RegEnumKeyExW(key, index, nameBytes, lengthBytes, null, null, null, null) !== 0) break;
    names.push(Buffer.from(nameBuf.buffer, 0, length[0]! * 2).toString("utf16le"));
  }
  return names;
}

function readQword(key: bigint, sub: string, value: Buffer): bigint {
  qword[0] = 0n;
  size[0] = 8;
  return advapi!.RegGetValueW(key, wide(sub), value, RRF_RT_REG_QWORD, null, qwordBytes, sizeBytes) === 0 ? qword[0]! : 0n;
}

function readUnder(root: bigint, path: string, device: Device, packaged: boolean, out: ConsentEntry[]) {
  const key = openKey(root, path);
  if (key === null) return;
  try {
    for (const sub of subkeys(key)) {
      if (packaged && sub === "NonPackaged") continue;
      const start = readQword(key, sub, START);
      if (start !== 0n) out.push({ device, key: sub, packaged, start, stop: readQword(key, sub, STOP) });
    }
  } finally {
    advapi!.RegCloseKey(key);
  }
}

/**
 * The leave for apps to read notifications, as the consent store holds it (Settings, Privacy,
 * Notifications): the user's and the machine's "Value" ("Allow", "Deny", "" when unset).
 */
export function notificationConsent(): string {
  advapi ??= openAdvapi();
  const read = (root: bigint) => {
    size[0] = nameBytes.byteLength;
    if (advapi!.RegGetValueW(root, wide(`${CONSENT_STORE}\\userNotificationListener`), wide("Value"), 0x2 /* RRF_RT_REG_SZ */, null, nameBytes, sizeBytes) !== 0) return "";
    return Buffer.from(nameBuf.buffer, 0, Math.max(0, size[0]! - 2)).toString("utf16le");
  };
  return `${read(HKCU)}|${read(HKLM)}`;
}

/** The consent store's entries with a recorded use, the user's (HKCU) then the machine's (HKLM). */
export function readConsentStore(): ConsentEntry[] {
  const out: ConsentEntry[] = [];
  for (const root of [HKCU, HKLM]) {
    for (const device of ["microphone", "camera"] as const) {
      const path = `${CONSENT_STORE}\\${DEVICE_KEYS[device]}`;
      readUnder(root, path, device, true, out);
      readUnder(root, `${path}\\NonPackaged`, device, false, out);
    }
  }
  return out;
}
