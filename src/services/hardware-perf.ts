import { store } from "@tarve/core";
import { diskSpace, driveRoots, networkOctets, processSnapshot, readVolume, systemDriveRoot, type DriveKind, type ProcessSample } from "../native/hardware-perf";
import { exePathOf, terminateProcessIf, type EndVerdict } from "../native/win32";
import { createPoller } from "./poller";
import { onShellEvent } from "../native/shell-events";
import { panelValues } from "../panels/options";

import { formatNumber } from "../native/locale-format";
const HISTORY = 30;

// ---------- Network ----------

export const network = store({
  /** Bytes per second. */
  down: 0,
  up: 0,
  downHistory: [] as number[],
  upHistory: [] as number[],
  ready: false,
});

let lastNet: { received: number; sent: number; at: number } | null = null;

export const networkPoller = createPoller(1000, () => {
  const now = Date.now();
  const sample = networkOctets();
  if (!sample) return;
  const prev = lastNet;
  lastNet = { ...sample, at: now };
  if (!prev) return;
  const seconds = Math.max(0.25, (now - prev.at) / 1000);
  // An adapter going down or up changes the sum: never show a negative rate.
  const down = Math.max(0, (sample.received - prev.received) / seconds);
  const up = Math.max(0, (sample.sent - prev.sent) / seconds);
  network.down = down;
  network.up = up;
  network.downHistory = [...network.downHistory, down].slice(-HISTORY);
  network.upHistory = [...network.upHistory, up].slice(-HISTORY);
  network.ready = true;
});

// ---------- Storage ----------

export const storage = store({ root: "C:\\", free: 0, total: 0, ready: false });

function readStorage() {
  const root = systemDriveRoot();
  const space = diskSpace(root);
  storage.root = root;
  if (!space) return;
  storage.free = space.free;
  storage.total = space.total;
  storage.ready = true;
}

/**
 * Free space is read when the shell reports it changed (SHCNE_FREESPACE: emptying the Recycle Bin, shell
 * copies and deletes, a drive or medium coming or going; SHChangeNotifyRegister in shell-events.ts), as
 * Explorer's This PC follows it, instead of once a minute.
 */
export const storagePoller = {
  acquire(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    readStorage();
    const off = onShellEvent((event) => {
      if (event.type !== "freeSpace") return;
      clearTimeout(timer);
      timer = setTimeout(readStorage, 300);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  },
};

// ---------- Drives (the disks panel) ----------

/** What a drive answered: its label and space, null when it did not (no medium, locked, unreachable), undefined while it has not yet. */
export type VolumeReading = { label: string; free: number; total: number } | null | undefined;

export interface DiskEntry {
  root: string;
  /** "C:" */
  letter: string;
  kind: DriveKind;
  /** The volume's label, "" when it has none (the panel names it by its kind). */
  label: string;
  free: number;
  total: number;
  /** Windows is installed on it. */
  system: boolean;
  /** "stalled": asked more than STALL_MS ago and still silent (it shows when it answers). */
  state: "ready" | "reading" | "stalled" | "unavailable";
}

const KIND_ORDER: Record<DriveKind, number> = { fixed: 0, removable: 1, network: 2 };

/**
 * The drives the panel lists, fixed ones first, then removable, then network, each by letter. A
 * removable drive shows only once it answered with its space (a card reader without a card answers
 * nothing); a fixed or network drive that has not answered yet is "reading", "stalled" once it is
 * in `stalled`, and one that failed "unavailable".
 */
export function diskList(roots: readonly { root: string; kind: DriveKind }[], volumes: ReadonlyMap<string, VolumeReading>, systemRoot = "C:\\", stalled: ReadonlySet<string> = new Set()): DiskEntry[] {
  const out: DiskEntry[] = [];
  for (const { root, kind } of roots) {
    const v = volumes.get(root);
    if (kind === "removable" && !v) continue;
    const state = v === undefined ? (stalled.has(root) ? "stalled" : "reading") : v === null || v.total <= 0 ? "unavailable" : "ready";
    out.push({
      root,
      letter: root.replace(/\\$/, ""),
      kind,
      label: v?.label ?? "",
      free: state === "ready" ? v!.free : 0,
      total: state === "ready" ? v!.total : 0,
      system: root.toUpperCase() === systemRoot.toUpperCase(),
      state,
    });
  }
  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.root.localeCompare(b.root));
}

export const disks = store({ list: [] as DiskEntry[], ready: false });

const volumes = new Map<string, VolumeReading>();
/** Drives whose last read has not answered: not asked again until it does. */
const reading = new Set<string>();
/**
 * A read has no timeout of its own (a network share gone, a disk failing or spinning up can hold it
 * for minutes): past this, the panel says the drive is not responding until it answers.
 */
const STALL_MS = 4000;
/** Of those reading, the ones asked more than STALL_MS ago. */
const stalled = new Set<string>();
let roots: { root: string; kind: DriveKind }[] = [];

function publishDisks() {
  const list = diskList(roots, volumes, systemDriveRoot(), stalled);
  if (JSON.stringify(list) !== JSON.stringify(disks.list)) disks.list = list;
  if (!disks.ready) disks.ready = true;
}

/** Every drive read again, each on its own queue; each answer shows as it comes. */
function readDisks() {
  roots = driveRoots();
  for (const key of [...volumes.keys()]) if (!roots.some((r) => r.root === key)) volumes.delete(key);
  for (const { root } of roots) {
    if (reading.has(root)) continue;
    reading.add(root);
    const late = setTimeout(() => {
      stalled.add(root);
      publishDisks();
    }, STALL_MS);
    readVolume(root)
      .catch(() => null)
      .then((v) => {
        clearTimeout(late);
        reading.delete(root);
        stalled.delete(root);
        volumes.set(root, v);
        publishDisks();
      });
  }
  publishDisks();
}

/**
 * The shell reports only its own copies and deletes (SHCNE_FREESPACE), not what other programs write
 * (a download, a build), and Windows has no event for a volume's free space: while the panel is open
 * the drives are read again every 2 s.
 */
const diskPoller = createPoller(2000, readDisks);

/** The drives while the panel is open: at once, every 2 s, and when the shell reports free space or a drive changed (SHCNE_FREESPACE, SHCNE_DRIVE*). */
export const diskWatch = {
  acquire(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offPoller = diskPoller.acquire();
    const off = onShellEvent((event) => {
      if (event.type !== "freeSpace") return;
      clearTimeout(timer);
      timer = setTimeout(readDisks, 300);
    });
    return () => {
      clearTimeout(timer);
      off();
      offPoller();
    };
  },
};

// ---------- Processes ----------

export interface TopProcess {
  /** Image name without ".exe". */
  name: string;
  /** Full exe path of one of its processes (for the icon), "" when access is denied. */
  path: string;
  /** Number of processes grouped under it. */
  count: number;
  /** CPU share 0..100 (topCpu) or private working set in bytes (topRam). */
  value: number;
}

export const processes = store({
  topCpu: [] as TopProcess[],
  topRam: [] as TopProcess[],
  ready: false,
});

/** The processor panel's longer lists, kept only while it holds processDetailWatch. `rev` counts its samples. */
export const processDetail = store({
  topCpu: [] as TopProcess[],
  topRam: [] as TopProcess[],
  rev: 0,
});

export interface ProcessGroup {
  /** Image name as Windows reports it ("chrome.exe"). */
  name: string;
  pids: number[];
  /** Each process's creation time, as `pids`: a pid alone may belong to another process by now. */
  created: bigint[];
  value: number;
}

let lastTimes = new Map<string, bigint>();
/** The last sample's groups, by lower-case image name: every process (ram) and, once primed, their CPU shares. */
let lastGroups: { ram: Map<string, ProcessGroup>; cpu: Map<string, ProcessGroup> | null } = { ram: new Map(), cpu: null };

const displayName = (image: string) => image.replace(/\.exe$/i, "");

/**
 * One sample's processes grouped by image name, as Task Manager groups an app: private working set
 * (ram) and, against the previous sample's CPU times, each group's share of the elapsed CPU time
 * (cpu; null on the first sample or when no time passed). The idle process and Memory Compression are left out.
 */
export function groupProcesses(list: readonly ProcessSample[], previous: ReadonlyMap<string, bigint>) {
  const times = new Map<string, bigint>();
  let total = 0n;
  const ram = new Map<string, ProcessGroup>();
  const deltas: { pid: number; created: bigint; name: string; delta: bigint }[] = [];
  for (const p of list) {
    const key = `${p.pid}:${p.created}`;
    times.set(key, p.cpuTime);
    const prev = previous.get(key);
    const delta = prev !== undefined && p.cpuTime > prev ? p.cpuTime - prev : 0n;
    // The idle process (pid 0) takes the unused share: all deltas together are the elapsed CPU time.
    total += delta;
    // "Memory Compression" is the kernel's store of compressed pages, not an app: Task Manager's
    // Processes list leaves it out (its RAM is counted as "Compactada" in Desempenho), so do we.
    if (p.pid === 0 || !p.name || p.name === "Memory Compression") continue;
    deltas.push({ pid: p.pid, created: p.created, name: p.name, delta });
    const group = p.name.toLowerCase();
    const r = ram.get(group) ?? { name: p.name, pids: [], created: [], value: 0 };
    r.pids.push(p.pid);
    r.created.push(p.created);
    r.value += p.privateBytes;
    ram.set(group, r);
  }
  if (previous.size === 0 || total <= 0n) return { times, ram, cpu: null };
  const cpu = new Map<string, ProcessGroup>();
  for (const d of deltas) {
    const group = d.name.toLowerCase();
    const c = cpu.get(group) ?? { name: d.name, pids: [], created: [], value: 0 };
    c.pids.push(d.pid);
    c.created.push(d.created);
    c.value += Number((d.delta * 10000n) / total) / 100;
    cpu.set(group, c);
  }
  return { times, ram, cpu };
}

/** The `n` largest groups, largest first; `pathOf` finds the icon's exe from the group's first process. */
export function rankTop(groups: ReadonlyMap<string, ProcessGroup>, n: number, pathOf: (pid: number) => string = exePathOf): TopProcess[] {
  return [...groups.values()]
    .sort((a, b) => b.value - a.value)
    .slice(0, n)
    .map((g) => ({ name: displayName(g.name), path: pathOf(g.pids[0]!), count: g.pids.length, value: g.value }));
}

/**
 * Writes a top list only when what it shows changed (values compared at `unit`: 1 MB, 1 %), so
 * a sample that moves nothing visible renders nothing.
 */
function setIfChanged(target: { topCpu: TopProcess[]; topRam: TopProcess[] }, key: "topRam" | "topCpu", next: TopProcess[], unit: number) {
  const shape = (list: readonly TopProcess[]) => JSON.stringify(list.map((p) => [p.name, p.count, Math.round(p.value / unit)]));
  if (shape(target[key]) !== shape(next)) target[key] = next;
}

let detailUsers = 0;

function writeDetail() {
  // As many as the processor panel lists (panels/options.ts).
  const n = panelValues("processor").programs;
  setIfChanged(processDetail, "topRam", rankTop(lastGroups.ram, n), 2 ** 20);
  if (lastGroups.cpu) setIfChanged(processDetail, "topCpu", rankTop(lastGroups.cpu, n), 0.1);
  processDetail.rev++;
}

export const processPoller = createPoller(2000, () => {
  const list = processSnapshot();
  if (!list.length) return;
  const sample = groupProcesses(list, lastTimes);
  lastTimes = sample.times;
  lastGroups = { ram: sample.ram, cpu: sample.cpu ?? lastGroups.cpu };
  setIfChanged(processes, "topRam", rankTop(sample.ram, 3), 2 ** 20);
  if (detailUsers) writeDetail();
  if (!sample.cpu) return;
  setIfChanged(processes, "topCpu", rankTop(sample.cpu, 3), 1);
  if (!processes.ready) processes.ready = true;
});

/** The processor panel's lists (6 each) while it is open; filled at once from the last sample when there is one. */
export const processDetailWatch = {
  acquire(): () => void {
    detailUsers++;
    const off = processPoller.acquire();
    if (lastGroups.ram.size) writeDetail();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      detailUsers--;
      off();
    };
  },
};

/**
 * Processes Windows itself needs, which the panel never offers to end (Task Manager warns that
 * ending them shuts Windows down or loses the session), and the shell.
 */
const PROTECTED = new Set([
  "system",
  "secure system",
  "registry",
  "smss.exe",
  "csrss.exe",
  "wininit.exe",
  "winlogon.exe",
  "services.exe",
  "lsass.exe",
  "lsaiso.exe",
  "svchost.exe",
  "fontdrvhost.exe",
  "dwm.exe",
  "sihost.exe",
  "explorer.exe",
  "ctfmon.exe",
  "audiodg.exe",
]);

/** The last sample's group of image `name` ("chrome" or "chrome.exe"): its memory one, else its CPU one. */
function groupOf(name: string) {
  const key = `${name}.exe`.toLowerCase();
  return {
    ram: lastGroups.ram.get(key) ?? lastGroups.ram.get(name.toLowerCase()),
    cpu: lastGroups.cpu?.get(key) ?? lastGroups.cpu?.get(name.toLowerCase()),
  };
}

/** What the panel shows of one group (a row it opened): its processes, CPU share and memory now. */
export function processInfo(name: string) {
  const { ram, cpu } = groupOf(name);
  const pids = ram?.pids ?? cpu?.pids ?? [];
  return {
    name,
    pids,
    path: pids.length ? exePathOf(pids[0]!) : "",
    count: pids.length,
    cpu: cpu?.value ?? 0,
    ram: ram?.value ?? 0,
    /** A process Windows needs, or the dock's own: never ended from the panel. */
    protected: !ram || PROTECTED.has(ram.name.toLowerCase()) || pids.includes(process.pid),
    /** The dock's own. */
    own: pids.includes(process.pid),
  };
}

/**
 * What to do with the process a handle opened (`actual`: its creation time and image path, read on
 * that handle), sampled as `pid` of image `name` created at `created`: "end" when it is still that
 * one and the panel may end it (not a process Windows needs, not the dock itself); "gone" when the
 * pid went to another process since (a pid is soon reused, and the sample may be 2 s old); else "keep".
 */
export function mayEnd(sampled: { pid: number; name: string; created: bigint }, actual: { created: bigint; image: string }, self = process.pid): EndVerdict {
  if (actual.created === 0n) return "keep";
  if (actual.created !== sampled.created) return "gone";
  const image = actual.image.slice(actual.image.lastIndexOf("\\") + 1).toLowerCase();
  return sampled.pid !== self && image === sampled.name.toLowerCase() && !PROTECTED.has(image) ? "end" : "keep";
}

/** Ends every process of `group` still as sampled (mayEnd, judged on the handle that ends it): how many ended, had exited by themselves, and could not be ended. */
export function endGroup(group: ProcessGroup, end = terminateProcessIf): { ended: number; gone: number; failed: number } {
  const count = { ended: 0, gone: 0, failed: 0 };
  group.pids.forEach((pid, i) => {
    const result = end(pid, (actual) => mayEnd({ pid, name: group.name, created: group.created[i]! }, actual));
    count[result === "refused" ? "failed" : result]++;
  });
  return count;
}

/** Ends every process of the group at once (TerminateProcess, as Task Manager's End task on an app); how many ended. */
export function endProcessGroup(name: string): { ended: number; gone: number; failed: number } {
  const { ram } = groupOf(name);
  if (processInfo(name).protected || !ram) return { ended: 0, gone: 0, failed: 0 };
  return endGroup(ram);
}

// ---------- Formatting ----------

/** "12,3 MB" style sizes, binary units like Explorer. */
const fixed = (value: number, d: number) => formatNumber(value, { minimumFractionDigits: d, maximumFractionDigits: d });

export function formatBytes(bytes: number, digits = 1): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const d = unit === 0 ? 0 : value >= 100 ? 0 : digits;
  return `${fixed(value, d)} ${units[unit]}`;
}

/** Network rate in bits per second like Task Manager ("2,4 Mbps"). */
export function formatRate(bytesPerSecond: number): string {
  const bits = bytesPerSecond * 8;
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let value = bits;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const d = unit === 0 || value >= 100 ? 0 : 1;
  return `${fixed(value, d)} ${units[unit]}`;
}
