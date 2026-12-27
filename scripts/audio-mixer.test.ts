import { afterAll, expect, mock, test } from "bun:test";
import { threadsafeComObject } from "@tarve/core";
import * as native from "../src/native/audio-mixer";
import type { MixerSnapshot, RawSession } from "../src/native/audio-mixer";
import { CFunction, read } from "../src/native/ffi";
import * as shellWorker from "../src/services/shell-worker";
import { t } from "../src/i18n";

// Core Audio as a fake: one watch whose snapshots the test sends, and writes that end when the test says so.
const real = { ...native };
const realShellWorker = { ...shellWorker };
let listener: ((snapshot: MixerSnapshot) => void) | null = null;
let watching = 0;
const writes: { keys: string[]; value: number | boolean; resolve: (ok: boolean) => void }[] = [];
let windowsAccepts = true;
mock.module("../src/native/audio-mixer", () => ({
  ...real,
  watchMixer: (fn: (snapshot: MixerSnapshot) => void) => {
    listener = fn;
    watching++;
    return () => {
      watching--;
      listener = null;
    };
  },
  setSessionsVolume: (keys: string[], value: number) => new Promise<boolean>((resolve) => writes.push({ keys: [...keys], value, resolve })),
  setSessionsMuted: (keys: string[], value: boolean) => new Promise<boolean>((resolve) => writes.push({ keys: [...keys], value, resolve })),
  setDefaultOutput: async () => windowsAccepts,
}));
mock.module("../src/services/shell-worker", () => ({
  ...realShellWorker,
  descriptions: { wait: async (path: string) => (path.endsWith("\\chrome.exe") ? "Google Chrome" : "") },
}));
const { groupSessions, latestWins, mixer, mixerPoller, selectOutput, setSessionMuted, setSessionVolume } = await import("../src/services/audio-mixer");
afterAll(() => {
  mock.module("../src/native/audio-mixer", () => real);
  mock.module("../src/services/shell-worker", () => realShellWorker);
});

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};
const session = (fields: Partial<RawSession>): RawSession => ({ key: "", pid: 1, system: false, name: "", path: "", state: 0, level: 1, muted: false, ...fields });
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CHROME_ID = CHROME.toLowerCase();
const snapshot = (level: number, muted = false): MixerSnapshot => ({
  outputs: [
    { id: "speakers", name: "Alto-falantes (Realtek(R) Audio)", formFactor: 1 },
    { id: "headset", name: "Headset (HS80)", formFactor: 5 },
  ],
  defaultId: "speakers",
  sessions: [session({ key: "c1", pid: 5, path: CHROME, level, muted }), session({ key: "c2", pid: 6, path: CHROME, level, muted })],
});
const chrome = () => mixer.sessions.find((row) => row.id === CHROME_ID)!;

test("a program's sessions share one slider; system sounds come first, named; expired sessions leave", () => {
  const rows = groupSessions(
    [
      session({ key: "a", pid: 10, path: CHROME, level: 0.3 }),
      session({ key: "sys", pid: 0, system: true, name: "@%SystemRoot%\\System32\\AudioSrv.Dll,-202" }),
      session({ key: "b", pid: 11, path: CHROME.toUpperCase(), level: 0.8, state: 1, muted: true }),
      session({ key: "c", pid: 12, path: "C:\\Apps\\player.exe", name: "My Player", muted: true }),
      session({ key: "d", pid: 13, path: "C:\\Apps\\gone.exe", state: 2 }),
      session({ key: "e", pid: 14 }),
    ],
    (path) => (path.toLowerCase() === CHROME_ID ? "Google Chrome" : undefined),
  );
  expect(rows).toEqual([
    { id: "system", keys: ["sys"], name: t("services.mixer.systemSounds"), path: "", volume: 100, muted: false, playing: false },
    { id: CHROME_ID, keys: ["a", "b"], name: "Google Chrome", path: CHROME, volume: 80, muted: false, playing: true },
    { id: "c:\\apps\\player.exe", keys: ["c"], name: "My Player", path: "C:\\Apps\\player.exe", volume: 100, muted: true, playing: false },
    { id: "pid:14", keys: ["e"], name: t("services.mixer.unknownApp"), path: "", volume: 100, muted: false, playing: false },
  ]);
});

test("a program without a session name or FileDescription is named by its file", () => {
  expect(groupSessions([session({ key: "z", path: "C:\\Zoom\\Zoom.exe" })], () => undefined)[0]!.name).toBe("Zoom");
  expect(groupSessions([session({ key: "z", path: "C:\\Zoom\\Zoom.exe" })], () => "")[0]!.name).toBe("Zoom");
});

test("writes asked for while one runs merge into one write of the last value", async () => {
  const written: number[] = [];
  const ends: ((ok: boolean) => void)[] = [];
  let settled = 0;
  const writer = latestWins<number>(
    (_key, value) =>
      new Promise((resolve) => {
        written.push(value);
        ends.push(resolve);
      }),
    () => settled++,
  );
  const results = [writer.set("x", 10), writer.set("x", 20), writer.set("x", 30)];
  expect(written).toEqual([10]);
  expect(writer.pending("x")).toBe(30);
  ends.shift()!(true);
  await flush();
  expect(written).toEqual([10, 30]);
  ends.shift()!(false);
  expect(await Promise.all(results)).toEqual([true, false, false]);
  expect(writer.pending("x")).toBeUndefined();
  expect(settled).toBe(1);
});

test("the mixer is watched only while held, and shows devices and programs", async () => {
  const first = mixerPoller.acquire();
  const second = mixerPoller.acquire();
  expect(watching).toBe(1);
  expect(mixer.ready).toBe(false);
  listener!(snapshot(0.5));
  expect(mixer.ready).toBe(true);
  expect(mixer.outputs.map((output) => ({ ...output }))).toEqual([
    { id: "speakers", name: "Alto-falantes (Realtek(R) Audio)", headphones: false, active: true },
    { id: "headset", name: "Headset (HS80)", headphones: true, active: false },
  ]);
  expect(chrome().name).toBe("chrome");
  await flush();
  expect({ ...chrome() }).toEqual({ id: CHROME_ID, name: "Google Chrome", path: CHROME, volume: 50, muted: false, playing: false });
  second();
  expect(watching).toBe(1);
  first();
  expect(watching).toBe(0);
  expect(mixer.ready).toBe(false);
  expect(await setSessionVolume(CHROME_ID, 10)).toBe(false);
  expect(writes).toEqual([]);
});

test("a dragged slider never jumps back, and a refused write shows the real value again", async () => {
  const release = mixerPoller.acquire();
  listener!(snapshot(0.5));
  const drag = [setSessionVolume(CHROME_ID, 60), setSessionVolume(CHROME_ID, 70), setSessionVolume(CHROME_ID, 80.4)];
  expect(chrome().volume).toBe(80);
  expect(writes.map(({ keys, value }) => ({ keys, value }))).toEqual([{ keys: ["c1", "c2"], value: 0.6 }]);
  // The first write's own snapshot lands mid-drag.
  listener!(snapshot(0.6));
  expect(chrome().volume).toBe(80);
  writes.shift()!.resolve(true);
  await flush();
  expect(writes.map(({ value }) => value)).toEqual([0.8]);
  listener!(snapshot(0.8));
  writes.shift()!.resolve(true);
  expect(await Promise.all(drag)).toEqual([true, true, true]);
  expect(chrome().volume).toBe(80);

  const refused = setSessionVolume(CHROME_ID, 20);
  expect(chrome().volume).toBe(20);
  writes.shift()!.resolve(false);
  expect(await refused).toBe(false);
  expect(chrome().volume).toBe(80);

  const mute = setSessionMuted(CHROME_ID, true);
  expect(chrome().muted).toBe(true);
  expect(writes[0]!.value).toBe(true);
  listener!(snapshot(0.8, true));
  writes.shift()!.resolve(true);
  expect(await mute).toBe(true);
  expect(chrome().muted).toBe(true);

  expect(await setSessionVolume("c:\\not\\running.exe", 50)).toBe(false);
  expect(writes).toEqual([]);
  release();
});

test("an output Windows refuses leaves the list as it was", async () => {
  const release = mixerPoller.acquire();
  listener!(snapshot(0.5));
  windowsAccepts = false;
  expect(await selectOutput("headset")).toBe(false);
  expect(mixer.outputs.map((output) => output.active)).toEqual([true, false]);
  windowsAccepts = true;
  expect(await selectOutput("headset")).toBe(true);
  expect(mixer.outputs.map((output) => output.active)).toEqual([false, true]);
  release();
});

test("a dropped session's late event reaches no other session, not even one whose sink is new", async () => {
  const sinks = new Map<bigint, string>();
  const asked: bigint[] = [];
  const reached: string[] = [];
  let fenced!: () => void;
  const fence = new Promise<void>((resolve) => (fenced = resolve));
  const events = real.sessionEvents(
    (sink) => (asked.push(sink), sinks.get(sink)),
    (session, event) => {
      reached.push(`${session} ${event}`);
      if (session === "new") fenced();
    },
  );
  const sink = (name: string) => {
    const object = threadsafeComObject({ iids: ["{24918ACC-64B3-37C1-8CA9-74A66E9957A8}"], methods: events.methods });
    sinks.set(object.pointer, name);
    return object;
  };
  // IAudioSessionEvents::OnStateChanged (vtable slot 8), called as Core Audio calls it.
  const stateChanged = (object: { pointer: bigint }, state: number) =>
    new CFunction({ ptr: read.ptr(read.ptr(Number(object.pointer), 0)!, 8 * 8)!, args: ["ptr", "i32"], returns: "i32" })(Number(object.pointer), state);
  try {
    const old = sink("old");
    stateChanged(old, 1);
    stateChanged(old, 2);
    // Dropped (unregistered and released) before its calls reach JS.
    sinks.delete(old.pointer);
    old.release();
    const next = sink("new");
    expect(next.pointer).not.toBe(old.pointer);
    stateChanged(next, 1);
    await fence;
    expect(asked).toEqual([old.pointer, old.pointer, next.pointer]);
    expect(reached).toEqual(["new changed"]);
    next.release();
  } finally {
    for (const callback of events.callbacks) callback.close();
  }
});
