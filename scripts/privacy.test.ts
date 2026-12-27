import { expect, test } from "bun:test";
import { consentPath, inUse, isSystem, knownUses, matchUses, type ConsentEntry, type Match } from "../src/native/privacy";

const WIN = "C:\\Windows";
const T0 = 133_000_000_000_000_000n;

const desktop = (path: string, start: bigint, stop = 0n, device: ConsentEntry["device"] = "microphone"): ConsentEntry => ({
  device,
  key: path.replace(/\\/g, "#"),
  packaged: false,
  start,
  stop,
});
const packaged = (family: string, start: bigint, stop = 0n, device: ConsentEntry["device"] = "microphone"): ConsentEntry => ({ device, key: family, packaged: true, start, stop });

type Proc = { pid: number; created: bigint; path?: string; appId?: string };

/** Synthetic processes; `list` may change between reads. */
function system(list: Proc[]) {
  const s = {
    list,
    walks: 0,
    alive: (pid: number, created: bigint) => s.list.some((p) => p.pid === pid && p.created === created),
    walk: () => (s.walks++, s.list.map((p) => ({ pid: p.pid, created: p.created, path: p.path ?? "", appId: p.appId ?? "" }))),
  };
  return s;
}

/** A read as the service makes it: the uses known at once, then, after a walk of the processes, those it did not know. */
function read(entries: ConsentEntry[], s: ReturnType<typeof system>, known = new Map<string, Match>()) {
  const first = knownUses(entries, WIN, known, s.alive);
  if (!first.unknown.length) return first.uses;
  matchUses(first.unknown, s.walk(), known);
  return knownUses(entries, WIN, known, s.alive).uses;
}

test("NonPackaged keys decode '#' back to '\\'", () => {
  expect(consentPath("C:#Program Files#Google#Chrome#Application#chrome.exe")).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
});

test("a device is in use while LastUsedTimeStart is set and LastUsedTimeStop is 0", () => {
  expect(inUse(desktop("C:\\a.exe", T0))).toBe(true);
  expect(inUse(desktop("C:\\a.exe", T0, T0 + 10n))).toBe(false);
  expect(inUse(desktop("C:\\a.exe", 0n))).toBe(false);
});

test("Windows' own processes are left out: the Windows folder and the Windows publisher's packages", () => {
  expect(isSystem(desktop("C:\\Windows\\System32\\rundll32.exe", T0), WIN)).toBe(true);
  expect(isSystem(desktop("c:\\windows\\system32\\svchost.exe", T0), "C:\\WINDOWS\\")).toBe(true);
  expect(isSystem(desktop("C:\\WindowsApps\\tool.exe", T0), WIN)).toBe(false);
  expect(isSystem(desktop("C:\\Program Files\\Discord\\Discord.exe", T0), WIN)).toBe(false);
  expect(isSystem(packaged("windows.immersivecontrolpanel_cw5n1h2txyewy", T0), WIN)).toBe(true);
  expect(isSystem(packaged("Microsoft.WindowsCamera_8wekyb3d8bbwe", T0), WIN)).toBe(false);
});

test("a desktop program in use shows only while that very program runs", () => {
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const s = system([
    { pid: 10, created: T0 - 50n, path: chrome.toUpperCase() },
    { pid: 11, created: T0 - 50n, path: "C:\\Windows\\notepad.exe" },
  ]);
  expect(read([desktop(chrome, T0)], s)).toEqual([{ device: "microphone", path: chrome }]);
  // Same file name, another folder: not the program that recorded the use.
  expect(read([desktop(chrome, T0)], system([{ pid: 12, created: T0 - 50n, path: "D:\\Portable\\chrome.exe" }]))).toEqual([]);
  // Not running at all: a stale entry.
  expect(read([desktop(chrome, T0)], system([]))).toEqual([]);
});

test("an entry left at 0 by an earlier instance is stale while the program runs again", () => {
  const discord = "C:\\Users\\u\\AppData\\Local\\Discord\\app-1.0.9262\\Discord.exe";
  expect(read([desktop(discord, T0)], system([{ pid: 20, created: T0 + 1_000n, path: discord }]))).toEqual([]);
  // A process whose creation time could not be read does not count either.
  expect(read([desktop(discord, T0)], system([{ pid: 21, created: 0n, path: discord }]))).toEqual([]);
});

test("a packaged app in use shows while a process of its package runs, with the app's id", () => {
  const s = system([
    { pid: 30, created: T0 - 5n, appId: "Microsoft.WindowsCamera_8wekyb3d8bbwe!App" },
    { pid: 31, created: T0 - 5n, appId: "Contoso.Other_abc!App" },
  ]);
  expect(read([packaged("microsoft.windowscamera_8wekyb3d8bbwe", T0, 0n, "camera")], s)).toEqual([
    { device: "camera", family: "microsoft.windowscamera_8wekyb3d8bbwe", appId: "Microsoft.WindowsCamera_8wekyb3d8bbwe!App" },
  ]);
  expect(read([packaged("Microsoft.WindowsCamera_8wekyb3d8bbwe", T0)], system([{ pid: 31, created: T0 - 5n, appId: "Contoso.Other_abc!App" }]))).toEqual([]);
});

test("a key the user's and the machine's store both record shows once per device; stopped and system ones not at all", () => {
  const zoom = "C:\\Program Files\\Zoom\\Zoom.exe";
  const s = system([
    { pid: 40, created: T0 - 1n, path: zoom },
    { pid: 41, created: T0 - 1n, path: "C:\\Windows\\System32\\rundll32.exe" },
    { pid: 42, created: T0 - 1n, appId: "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel" },
  ]);
  const entries = [
    desktop(zoom, T0),
    desktop(zoom.toLowerCase(), T0),
    desktop(zoom, T0, 0n, "camera"),
    desktop("C:\\Program Files\\Old\\Old.exe", T0 - 100n, T0 - 50n),
    desktop("C:\\Windows\\System32\\rundll32.exe", T0),
    packaged("windows.immersivecontrolpanel_cw5n1h2txyewy", T0),
  ];
  expect(read(entries, s)).toEqual([
    { device: "microphone", path: zoom },
    { device: "camera", path: zoom },
  ]);
  // One walk for both devices; the system and stopped entries never needed one.
  expect(s.walks).toBe(1);
});

test("uses already known show at once; only new ones, or ones whose process ended, wait for a walk", () => {
  const app = "C:\\Apps\\Talk.exe";
  const stale = "C:\\Apps\\Crashed.exe";
  const cam = "C:\\Apps\\Cam.exe";
  const s = system([
    { pid: 50, created: T0 - 10n, path: app },
    { pid: 51, created: T0 - 5n, path: app },
    { pid: 52, created: T0 + 99n, path: stale },
    { pid: 54, created: T0 - 1n, path: cam },
  ]);
  const known = new Map<string, Match>();
  const entries = [desktop(app, T0), desktop(stale, T0)];
  expect(read(entries, s, known)).toEqual([{ device: "microphone", path: app }]);
  expect(s.walks).toBe(1);
  // Nothing new: the found process is checked, the stale use stays stale, no walk.
  expect(read(entries, s, known)).toEqual([{ device: "microphone", path: app }]);
  expect(s.walks).toBe(1);
  // A new use waits for the walk while the known one shows at once.
  const more = [...entries, desktop(cam, T0, 0n, "camera")];
  const first = knownUses(more, WIN, known, s.alive);
  expect(first.uses).toEqual([{ device: "microphone", path: app }]);
  expect(first.unknown.map((e) => consentPath(e.key))).toEqual([cam]);
  expect(read(more, s, known)).toEqual([
    { device: "microphone", path: app },
    { device: "camera", path: cam },
  ]);
  // The earliest process (the one kept) ended while another of the program, started before the use, runs on.
  s.list = s.list.filter((p) => p.pid !== 50);
  expect(read(entries, s, known)).toEqual([{ device: "microphone", path: app }]);
  // All of them ended without Windows writing the stop (a crash): the entry no longer shows.
  s.list = s.list.filter((p) => p.pid !== 51);
  expect(read(entries, s, known)).toEqual([]);
  // A use that began again (new start) is looked up afresh; ended ones are forgotten.
  s.list.push({ pid: 53, created: T0 + 200n, path: app });
  expect(read([desktop(app, T0 + 300n)], s, known)).toEqual([{ device: "microphone", path: app }]);
  expect([...known.keys()]).toEqual([`microphone|${app.replace(/\\/g, "#").toLowerCase()}|${T0 + 300n}`]);
});
