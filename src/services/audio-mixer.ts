import { store } from "@tarve/core";
import { t } from "../i18n";
import { setDefaultOutput, setSessionsMuted, setSessionsVolume, watchMixer, type MixerSnapshot, type RawSession } from "../native/audio-mixer";
import { descriptions } from "./shell-worker";

/** A playback device, as the quick settings output list shows it. */
export interface MixerOutput {
  id: string;
  name: string;
  headphones: boolean;
  /** The default device. */
  active: boolean;
}

/** One program's audio sessions on the default device, as one mixer slider. */
export interface MixerSession {
  id: string;
  name: string;
  /** The program's path, for its icon; "" for system sounds or a process out of reach. */
  path: string;
  /** 0..100 */
  volume: number;
  muted: boolean;
  playing: boolean;
}

export const mixer = store({
  outputs: [] as MixerOutput[],
  sessions: [] as MixerSession[],
  ready: false,
});

/** EndpointFormFactor Headphones (3) and Headset (5): the ones Windows draws with a headphone glyph. */
export const isHeadphones = (formFactor: number) => formFactor === 3 || formFactor === 5;

/** Sessions of one program share a slider: by path, else by process; system sounds have their own. */
export function groupId(session: RawSession): string {
  if (session.system) return "system";
  return session.path ? session.path.toLowerCase() : `pid:${session.pid}`;
}

const exeName = (path: string) => path.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");

export interface SessionGroup extends MixerSession {
  /** The sessions it writes to. */
  keys: string[];
}

/**
 * The mixer's sliders: system sounds first, then programs in the order their first session appeared.
 * A name is the one the app gave its session, else its program's FileDescription (`describe`,
 * undefined while unknown), else the file name. The slider shows the loudest session, muted when all are.
 */
export function groupSessions(sessions: readonly RawSession[], describe: (path: string) => string | undefined): SessionGroup[] {
  const groups = new Map<string, RawSession[]>();
  for (const session of sessions) {
    if (session.state === 2 /* AudioSessionStateExpired */) continue;
    const id = groupId(session);
    const members = groups.get(id);
    if (members) members.push(session);
    else groups.set(id, [session]);
  }
  const rows = [...groups].map(([id, members]): SessionGroup => {
    const path = members.find((member) => member.path)?.path ?? "";
    const name = id === "system" ? t("services.mixer.systemSounds") : members.find((member) => member.name)?.name || (path && describe(path)) || exeName(path) || t("services.mixer.unknownApp");
    return {
      id,
      keys: members.map((member) => member.key),
      name,
      path,
      volume: Math.round(Math.max(...members.map((member) => member.level)) * 100),
      muted: members.every((member) => member.muted),
      playing: members.some((member) => member.state === 1 /* AudioSessionStateActive */),
    };
  });
  return rows.sort((a, b) => Number(b.id === "system") - Number(a.id === "system"));
}

/**
 * Writes per key, one at a time: values asked for while one is written merge into a single next
 * write of the last one, and their callers get its result. `pending` is the last value asked for
 * until the writes end; then `settled` runs.
 */
export function latestWins<T>(write: (key: string, value: T) => Promise<boolean>, settled: (key: string) => void) {
  const slots = new Map<string, { value: T; queued: boolean; waiters: ((ok: boolean) => void)[] }>();
  async function run(key: string, slot: { value: T; queued: boolean; waiters: ((ok: boolean) => void)[] }) {
    while (slot.queued) {
      const { value, waiters } = slot;
      slot.queued = false;
      slot.waiters = [];
      let ok = false;
      try {
        ok = await write(key, value);
      } catch (error) {
        console.error("[mixer]", error);
      }
      for (const resolve of waiters) resolve(ok);
    }
    slots.delete(key);
    settled(key);
  }
  return {
    pending: (key: string): T | undefined => slots.get(key)?.value,
    set(key: string, value: T): Promise<boolean> {
      return new Promise((resolve) => {
        const slot = slots.get(key);
        if (slot) {
          slot.value = value;
          slot.queued = true;
          slot.waiters.push(resolve);
          return;
        }
        const created = { value, queued: true, waiters: [resolve] };
        slots.set(key, created);
        void run(key, created);
      });
    },
  };
}

let users = 0;
let stop: (() => void) | undefined;
let last: MixerSnapshot = { outputs: [], defaultId: "", sessions: [] };
/** Each slider's session keys, from the last snapshot. */
let groups = new Map<string, string[]>();
/** FileDescriptions by lower-cased path; null while the shell worker reads one. */
const described = new Map<string, string | null>();

function describe(path: string): string | undefined {
  const key = path.toLowerCase();
  const known = described.get(key);
  if (known !== undefined) return known ?? undefined;
  described.set(key, null);
  descriptions.wait(key).then(
    (name) => {
      described.set(key, name);
      if (users) apply(last);
    },
    (error) => console.error("[mixer]", error),
  );
  return undefined;
}

const reapply = () => {
  if (users) apply(last);
};
const volumes = latestWins<number>((id, volume) => {
  const keys = groups.get(id);
  return keys ? setSessionsVolume(keys, volume / 100) : Promise.resolve(false);
}, reapply);
const mutes = latestWins<boolean>((id, muted) => {
  const keys = groups.get(id);
  return keys ? setSessionsMuted(keys, muted) : Promise.resolve(false);
}, reapply);

/** Changes only what differs: rows in place while the list keeps its ids, else the new list. */
function update<K extends "outputs" | "sessions">(key: K, next: (typeof mixer)[K]) {
  const list = mixer[key] as { id: string }[];
  if (list.length !== next.length || list.some((row, i) => row.id !== next[i]!.id)) {
    mixer[key] = next;
    return;
  }
  list.forEach((row, i) => {
    for (const [field, value] of Object.entries(next[i]!)) {
      if ((row as Record<string, unknown>)[field] !== value) (row as Record<string, unknown>)[field] = value;
    }
  });
}

/** Shows a snapshot; a slider being written keeps the value asked for, so it never jumps back mid-drag. */
function apply(snapshot: MixerSnapshot) {
  last = snapshot;
  const built = groupSessions(snapshot.sessions, describe);
  groups = new Map(built.map((group) => [group.id, group.keys]));
  update(
    "outputs",
    snapshot.outputs.map((output) => ({ id: output.id, name: output.name, headphones: isHeadphones(output.formFactor), active: output.id === snapshot.defaultId })),
  );
  update(
    "sessions",
    built.map(({ keys, ...row }) => ({ ...row, volume: volumes.pending(row.id) ?? row.volume, muted: mutes.pending(row.id) ?? row.muted })),
  );
  if (!mixer.ready) mixer.ready = true;
  for (const release of readOnce.splice(0)) release();
}

/**
 * The mixer follows Core Audio's own notifications while held (native/audio-mixer.ts): devices,
 * the default and names (IMMNotificationClient), new sessions (IAudioSessionNotification) and each
 * session's volume, mute, state and end (IAudioSessionEvents). Nothing is polled: everything shown
 * announces its changes, but a program's FileDescription, which does not change.
 */
export const mixerPoller = {
  acquire(): () => void {
    if (users++ === 0) stop = watchMixer(apply);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--users) return;
      stop?.();
      stop = undefined;
      mixer.ready = false;
    };
  },
};

/** The holds of readMixerOnce, let go by the next snapshot. */
const readOnce: (() => void)[] = [];

/** Reads the outputs and the apps playing once, then lets the watch go: the lists stay for whatever shows them next. */
export function readMixerOnce() {
  if (!readOnce.length) readOnce.push(mixerPoller.acquire());
}

/**
 * Makes `id` the default playback device for every role (IPolicyConfig, as audio switchers do:
 * Windows has no public API for it). False, with nothing changed, when Windows refuses.
 */
export async function selectOutput(id: string): Promise<boolean> {
  if (!(await setDefaultOutput(id))) return false;
  last = { ...last, defaultId: id };
  for (const output of mixer.outputs) {
    if (output.active !== (output.id === id)) output.active = output.id === id;
  }
  return true;
}

/** A slider's volume (0..100): shown at once, written to all of the program's sessions; drags coalesce. */
export function setSessionVolume(id: string, volume: number): Promise<boolean> {
  const row = mixer.sessions.find((session) => session.id === id);
  if (!users || !row || !Number.isFinite(volume)) return Promise.resolve(false);
  const value = Math.round(Math.max(0, Math.min(100, volume)));
  if (row.volume !== value) row.volume = value;
  return volumes.set(id, value);
}

/** Mutes or unmutes all of a program's sessions; shown at once. */
export function setSessionMuted(id: string, muted: boolean): Promise<boolean> {
  const row = mixer.sessions.find((session) => session.id === id);
  if (!users || !row) return Promise.resolve(false);
  if (row.muted !== muted) row.muted = muted;
  return mutes.set(id, muted);
}
