import {
  controlSystemMediaSession,
  guidBytes,
  openPluginLibrary,
  store,
  onSystemMediaSessionsChange,
  threadsafeCallback,
  threadsafeComObject,
  type ExternalMediaSession,
  type FfiType,
  type SystemMediaSessionAction,
} from "@tarve/core";
import { basename } from "node:path";
import { dlopen, read, toArrayBuffer, type Pointer } from "../native/ffi";
import { programOfAppId } from "../native/shell-item";
import { worker } from "../native/win32";
import { focusWindow, launch, runningApps } from "./windows";
import { iconFor } from "./icons";
import { prepareCover } from "./picture-color";
import { startNames } from "./shell-worker";
import { dockCovered, onDockCoveredChange } from "./poller";
import { onClock, type ClockSubscription } from "./clock";

/** One app's media session, as the Windows media flyout pages through them. */
export interface MediaSource {
  appId: string;
  title: string;
  artist: string;
  playing: boolean;
  /** The session Windows routes media keys to. */
  current: boolean;
}

export const media = store({
  active: false,
  title: "",
  artist: "",
  album: "",
  app: "",
  playing: false,
  position: 0,
  duration: 0,
  /** When position was sampled, to extrapolate progress between updates. */
  sampledAt: 0,
  /** Artwork as a data URL (the session's thumbnail), or "". */
  art: "",
  /** Every app with a media session, in the order Windows lists them. */
  sources: [] as MediaSource[],
});

let users = 0;
let lastArtwork: string | undefined;
let lastSources = "";
/** A session the user picked (flyout or menu); followed until it goes away. */
let chosen = "";

/** The session to show: the one picked, else the one media keys reach, else one playing, else the first. */
function pick(sessions: ExternalMediaSession[]) {
  return (
    (chosen ? sessions.find((s) => s.appId === chosen) : undefined) ??
    sessions.find((s) => s.current) ??
    sessions.find((s) => s.playing) ??
    sessions[0]
  );
}

function artUrl(base64: string | undefined) {
  if (!base64) return "";
  const type = base64.startsWith("/9j/") ? "image/jpeg" : "image/png";
  return `data:${type};base64,${base64}`;
}

/** The last list the watch delivered, re-applied when the user picks another session. */
let lastSessions: ExternalMediaSession[] = [];

function apply(sessions: ExternalMediaSession[]) {
  lastSessions = sessions;
  try {
    if (chosen && !sessions.some((s) => s.appId === chosen)) chosen = "";
    const sources = sessions.map((s) => ({ appId: s.appId, title: s.title ?? "", artist: s.artist ?? "", playing: s.playing, current: s.current }));
    const signature = JSON.stringify(sources);
    if (signature !== lastSources) {
      lastSources = signature;
      media.sources = sources;
      // Each player's name is read now, off the thread, for whatever shows it next.
      for (const s of sources) void startNames.wait(s.appId);
    }
    const session = pick(sessions);
    if (!session) {
      if (media.active || media.title || media.app)
        Object.assign(media, { active: false, title: "", artist: "", album: "", app: "", playing: false, position: 0, duration: 0, art: "" });
      lastArtwork = undefined;
      return;
    }
    const next = {
      active: true,
      title: session.title ?? "",
      artist: session.artist ?? "",
      album: session.album ?? "",
      app: session.appId,
      playing: session.playing,
      position: session.position ?? 0,
      duration: session.duration ?? 0,
      sampledAt: Date.now(),
    };
    // Only rebuild the data URL when the artwork changed, so the image is not re-decoded each event.
    if (session.artwork !== lastArtwork) {
      lastArtwork = session.artwork;
      const art = artUrl(session.artwork);
      Object.assign(next, { art });
      // Its colour and pictures are made now, a few ms at a time, not when a panel first shows it.
      prepareCover(art);
    }
    // The position is extrapolated between events (mediaPosition): keep the old sample while it
    // still predicts the session's position, so an event that changes nothing renders nothing.
    const same = next.app === media.app && next.title === media.title && next.playing === media.playing && next.duration === media.duration;
    if (same && Math.abs(next.position - mediaPosition()) < 1.5) {
      next.position = media.position;
      next.sampledAt = media.sampledAt;
    }
    for (const [key, value] of Object.entries(next)) {
      if ((media as Record<string, unknown>)[key] !== value) (media as Record<string, unknown>)[key] = value;
    }
  } catch (error) {
    console.error("[media]", error);
  } finally {
    syncClock();
  }
}

/**
 * The sessions follow Windows' own media events (onSystemMediaSessionsChange: a session opened or
 * closed, the current one, the track, play/pause, a seek), as the Windows media flyout does: no
 * polling. Apps publish their position on seeks and every few seconds; it advances locally while
 * playing (mediaPosition, mediaClock).
 *
 * The watch starts and stops after the turn its users changed in: one let go in the turn it was
 * taken (a gallery preview's, released as its setup returns) heard nothing, and starting and
 * stopping Windows' watch for it held the thread ~50 ms.
 */
let offSessions: (() => void) | undefined;

function follow() {
  try {
    if (users && !offSessions) offSessions = onSystemMediaSessionsChange(apply);
    else if (!users && offSessions) {
      offSessions();
      offSessions = undefined;
      syncClock();
    }
  } catch (error) {
    console.error("[media]", error);
  }
}

export function useMedia(): () => void {
  if (users++ === 0) queueMicrotask(follow);
  return () => {
    if (--users === 0) queueMicrotask(follow);
  };
}

async function control(action: SystemMediaSessionAction) {
  if (!media.app) return;
  // The new state arrives with the session's own PlaybackInfoChanged event.
  await controlSystemMediaSession(media.app, action);
}

export const mediaControls = {
  // The button shows what the session reports (its PlaybackInfoChanged event), as the Windows flyout.
  playPause: () => control("toggle"),
  next: () => control("next"),
  previous: () => control("previous"),
};

// ---------- Seeking (Windows.Media.Control over WinRT vtables) ----------

/**
 * Tarve's media sessions play, pause and skip but do not seek: the timeline goes through the same
 * Global System Media Transport Controls the Windows media flyout uses, its session's
 * IsPlaybackPositionEnabled and TryChangePlaybackPositionAsync, called on a native worker thread in
 * the multithreaded apartment (as radios.ts calls WinRT).
 */
export const mediaSeek = store({
  /** The session `enabled` was read for. */
  app: "",
  title: "",
  /** The session lets the position be changed. */
  enabled: false,
});

const hstrings = (() => {
  let lib: ReturnType<typeof open> | undefined;
  const open = () =>
    dlopen("combase.dll", {
      WindowsCreateString: { args: ["ptr", "u32", "ptr"], returns: "i32" },
      WindowsDeleteString: { args: ["ptr"], returns: "i32" },
      WindowsGetStringRawBuffer: { args: ["ptr", "ptr"], returns: "ptr" },
    }).symbols;
  return () => (lib ??= open());
})();

const transport = worker(() =>
  openPluginLibrary(
    "combase.dll",
    {
      RoInitialize: { args: ["u32"], returns: "i32", async: true },
      RoGetActivationFactory: { args: ["ptr", "buffer", "buffer"], returns: "i32", async: true },
    },
    "windows-bar",
  ),
);

type Argument = number | bigint | ArrayBufferView | null;
const transportCalls = new Map<string, (obj: Pointer, ...values: Argument[]) => Promise<number>>();

/** Slot `index` of a WinRT object's vtable, on the transport thread; resolves to the HRESULT. */
function onTransport(obj: Pointer, index: number, args: FfiType[], ...values: Argument[]): Promise<number> {
  const fn = read.ptr(read.ptr(obj, 0) as Pointer, index * 8) as Pointer;
  const key = `${fn}:${args.join(",")}`;
  let call = transportCalls.get(key);
  if (!call) transportCalls.set(key, (call = transport().pointerFunction(fn, { args: ["ptr", ...args], returns: "i32", async: true }) as never));
  return call(obj, ...values);
}

const releaseTransport = (obj: Pointer) => void onTransport(obj, 2, []).catch((error) => console.error("[media]", error));

const MANAGER_CLASS = "Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager";
const IID_MANAGER_STATICS = guidBytes("{2050C4EE-11A0-57DE-AED7-C97C70338245}");
// AsyncOperationCompletedHandler<GlobalSystemMediaTransportControlsSessionManager>, <Boolean>.
const IID_MANAGER_COMPLETED = "{10F0074E-923D-5510-8F4A-DDE37754CA0E}";
const IID_BOOL_COMPLETED = "{C1D3D1A2-AE17-5A5F-B5A2-BDCC8844889A}";
const ASYNC_COMPLETED = 1;
const ASYNC_ERROR = 3;
/** TimeSpan ticks per second. */
const TICKS = 10_000_000;

/** Waits for an IAsyncOperation through its Completed delegate, then GetResults into `result`; the operation is released. */
function settleOperation(operation: Pointer, handlerIid: string, result: ArrayBufferView): Promise<boolean> {
  const status = new Promise<number>((resolve) => {
    let done = false;
    const finish = (value: number) => {
      if (done) return;
      done = true;
      invoke.close();
      sink.release();
      resolve(value);
    };
    const invoke = threadsafeCallback((_self: bigint, _info: bigint, value: number) => finish(value), { args: ["ptr", "ptr", "i32"] });
    const sink = threadsafeComObject({ iids: [handlerIid], methods: [invoke] });
    onTransport(operation, 6 /* put_Completed */, ["ptr"], sink.pointer).then(
      (hr) => hr < 0 && finish(ASYNC_ERROR),
      () => finish(ASYNC_ERROR),
    );
  });
  return status
    .then(async (value) => value === ASYNC_COMPLETED && (await onTransport(operation, 8 /* GetResults */, ["buffer"], result)) >= 0)
    .finally(() => releaseTransport(operation));
}

let manager: Promise<Pointer | null> | undefined;

/** The session manager (RequestAsync), once; null where Windows has none. */
function transportManager(): Promise<Pointer | null> {
  manager ??= (async () => {
    await transport().symbols.RoInitialize(1 /* RO_INIT_MULTITHREADED */);
    const out = new BigUint64Array(1);
    const S = hstrings();
    if (S.WindowsCreateString(Buffer.from(MANAGER_CLASS, "utf16le"), MANAGER_CLASS.length, new Uint8Array(out.buffer)) < 0) return null;
    const name = Number(out[0]);
    let statics = 0;
    try {
      out[0] = 0n;
      if ((await transport().symbols.RoGetActivationFactory(name, IID_MANAGER_STATICS, out)) < 0 || !out[0]) return null;
      statics = Number(out[0]);
    } finally {
      S.WindowsDeleteString(name);
    }
    try {
      const op = new BigUint64Array(1);
      if ((await onTransport(statics, 6 /* RequestAsync */, ["buffer"], op)) < 0 || !op[0]) return null;
      const result = new BigUint64Array(1);
      return (await settleOperation(Number(op[0]), IID_MANAGER_COMPLETED, result)) && result[0] ? Number(result[0]) : null;
    } finally {
      releaseTransport(statics);
    }
  })().catch((error) => {
    console.error("[media] transport controls", error);
    manager = undefined;
    return null;
  });
  return manager;
}

function takeHstring(handle: bigint): string {
  if (!handle) return "";
  const S = hstrings();
  try {
    const length = new Uint32Array(1);
    const chars = S.WindowsGetStringRawBuffer(Number(handle), new Uint8Array(length.buffer)) as Pointer | null;
    return chars && length[0] ? Buffer.from(toArrayBuffer(chars, 0, length[0] * 2)).toString("utf16le") : "";
  } finally {
    S.WindowsDeleteString(Number(handle));
  }
}

/** The transport session of `appId` (its SourceAppUserModelId), to be released; null when it has none. */
async function transportSession(appId: string): Promise<Pointer | null> {
  const owner = await transportManager();
  if (!owner || !appId) return null;
  const out = new BigUint64Array(1);
  if ((await onTransport(owner, 7 /* GetSessions */, ["buffer"], out)) < 0 || !out[0]) return null;
  const vector = Number(out[0]);
  try {
    const size = new Uint32Array(1);
    if ((await onTransport(vector, 7 /* get_Size */, ["buffer"], size)) < 0) return null;
    for (let i = 0; i < size[0]!; i++) {
      const item = new BigUint64Array(1);
      if ((await onTransport(vector, 6 /* GetAt */, ["u32", "buffer"], i, item)) < 0 || !item[0]) continue;
      const session = Number(item[0]);
      const id = new BigUint64Array(1);
      if ((await onTransport(session, 6 /* get_SourceAppUserModelId */, ["buffer"], id)) >= 0 && takeHstring(id[0]!) === appId) return session;
      releaseTransport(session);
    }
    return null;
  } finally {
    releaseTransport(vector);
  }
}

/** Reads a child object at `slot` of `obj`, runs `use` on it and releases it. */
async function withChild<T>(obj: Pointer, slot: number, use: (child: Pointer) => Promise<T>, fallback: T): Promise<T> {
  const out = new BigUint64Array(1);
  if ((await onTransport(obj, slot, ["buffer"], out)) < 0 || !out[0]) return fallback;
  const child = Number(out[0]);
  try {
    return await use(child);
  } finally {
    releaseTransport(child);
  }
}

/** Whether `appId`'s session takes a new position: PlaybackInfo.Controls.IsPlaybackPositionEnabled. */
async function readSeekable(appId: string): Promise<boolean> {
  const session = await transportSession(appId);
  if (!session) return false;
  try {
    return await withChild(
      session,
      9 /* GetPlaybackInfo */,
      (info) =>
        withChild(
          info,
          6 /* get_Controls */,
          async (controls) => {
            const flag = new Uint8Array(1);
            return (await onTransport(controls, 20 /* get_IsPlaybackPositionEnabled */, ["buffer"], flag)) >= 0 && flag[0] !== 0;
          },
          false,
        ),
      false,
    );
  } finally {
    releaseTransport(session);
  }
}

let seekableAsk = 0;

/** Reads again whether the session shown can seek (a new player or track); mediaSeek follows. */
export function refreshSeekable() {
  const app = media.app;
  const title = media.title;
  if (mediaSeek.app === app && mediaSeek.title === title) return;
  const mine = ++seekableAsk;
  Object.assign(mediaSeek, { app, title, enabled: false });
  if (!app) return;
  void readSeekable(app)
    .catch((error) => {
      console.error("[media] seekable", error);
      return false;
    })
    .then((enabled) => {
      if (mine === seekableAsk && mediaSeek.enabled !== enabled) mediaSeek.enabled = enabled;
    });
}

/** Moves the session shown to `seconds` (TryChangePlaybackPositionAsync, from its timeline's StartTime); true once it accepted. */
export async function seekMedia(seconds: number): Promise<boolean> {
  const app = media.app;
  if (!app || !mediaSeek.enabled || !Number.isFinite(seconds)) return false;
  const target = Math.max(0, media.duration ? Math.min(media.duration, seconds) : seconds);
  const session = await transportSession(app);
  if (!session) return false;
  try {
    const start = await withChild(
      session,
      8 /* GetTimelineProperties */,
      async (timeline) => {
        const ticks = new BigInt64Array(1);
        return (await onTransport(timeline, 6 /* get_StartTime */, ["buffer"], ticks)) >= 0 ? ticks[0]! : 0n;
      },
      0n,
    );
    const op = new BigUint64Array(1);
    const ticks = start + BigInt(Math.round(target * TICKS));
    if ((await onTransport(session, 24 /* TryChangePlaybackPositionAsync */, ["i64", "buffer"], ticks, op)) < 0 || !op[0]) return false;
    const accepted = new Uint8Array(1);
    if (!(await settleOperation(Number(op[0]), IID_BOOL_COMPLETED, accepted)) || !accepted[0]) return false;
  } finally {
    releaseTransport(session);
  }
  // Shown at once; the session's own timeline event follows.
  if (media.app === app) {
    Object.assign(media, { position: target, sampledAt: Date.now() });
    syncClock();
  }
  return true;
}

/**
 * Ticks when the position played reaches its next whole second, only while something plays and the
 * dock is seen, so progress bars and times move between the session's timeline events. One wake of
 * the shared clock (services/clock.ts), re-planned from each new sample (a seek or a new track moves
 * the next second).
 */
export const mediaClock = store({ tick: 0 });
let clockSub: ClockSubscription | undefined;

/** The epoch ms at which the extrapolated position reaches its next whole second. */
function nextSecond(now: number): number | null {
  if (!media.playing) return null;
  const position = media.position + (now - media.sampledAt) / 1000;
  const next = Math.floor(position) + 1;
  if (media.duration && next > media.duration) return null;
  return media.sampledAt + (next - media.position) * 1000;
}

function syncClock() {
  if (media.playing && users && !dockCovered()) {
    if (clockSub) clockSub.update();
    else clockSub = onClock((now, covered) => (covered ? null : nextSecond(now)), () => mediaClock.tick++);
  } else {
    clockSub?.cancel();
    clockSub = undefined;
  }
}

onDockCoveredChange(() => {
  syncClock();
  // Shows the latest state at once when the dock comes back into view.
  if (!dockCovered() && users) apply(lastSessions);
});

/** Seconds played now, extrapolated from the last sample while playing. */
export function mediaPosition() {
  void mediaClock.tick; // a render that shows the position follows the clock
  if (!media.duration) return 0;
  const elapsed = media.playing ? (Date.now() - media.sampledAt) / 1000 : 0;
  return Math.min(media.duration, media.position + elapsed);
}

/** Shows another app's session (the flyout's arrows, the menu's player list). */
export function selectSource(appId: string) {
  chosen = appId;
  apply(lastSessions);
}

/** Steps through the sessions, as the arrows of the Windows media flyout. */
export function cycleSource(step: 1 | -1) {
  const list = media.sources;
  if (list.length < 2) return;
  const index = list.findIndex((s) => s.appId === media.app);
  selectSource(list[(index + step + list.length) % list.length]!.appId);
}

const names = new Map<string, string>();

/**
 * The player's name as Start lists it ("Spotify", "Google Chrome"), else its running app or exe
 * name; "" while Start's is read off the thread (startNames, asked when the session appears): a
 * render that got "" renders again once it is in.
 */
export function sourceName(appId: string): string {
  const cached = names.get(appId);
  if (cached !== undefined) return cached;
  let name = startNames.get(appId);
  if (name === undefined) return "";
  if (!name) name = runningApp(appId)?.name ?? "";
  if (!name) name = basename(appId.replace(/\\/g, "/")).replace(/\.exe$/i, "").replace(/^.*!/, "");
  names.set(appId, name);
  return name;
}

/** The program behind a session's AppUserModelID, lower-cased; "" when the shell knows none. */
function programOf(appId: string) {
  return /\.exe$/i.test(appId) ? programOfAppId(appId.replace(/^.*\\/, "")) || appId.toLowerCase() : programOfAppId(appId);
}

/** The player's app, its window on whichever display. */
function runningApp(appId: string) {
  const key = `shell:appsfolder\\${appId}`.toLowerCase();
  const apps = runningApps();
  const byKey = apps.find((a) => a.key === key);
  if (byKey) return byKey;
  const exe = basename((programOf(appId) || appId).replace(/\\/g, "/")).toLowerCase();
  return apps.find((a) => basename(a.program.replace(/\\/g, "/")) === exe);
}

/** Brings the player forward (the Windows flyout's title click), or starts it if no window is open. */
export function openPlayer(appId = media.app) {
  if (!appId) return;
  const app = runningApp(appId);
  const target = app?.recent[0];
  if (target) return focusWindow(target);
  const program = programOf(appId);
  launch(/\.exe$/i.test(appId) && program ? program : `shell:AppsFolder\\${appId}`);
}

/** The player's own icon, as the Windows media flyout shows beside its name and when a track has no artwork. */
export const playerIcon = (appId: string, size: number) => iconFor(playerPath(appId), size);

/** What iconFor and iconColour read that icon from. */
export function playerPath(appId: string) {
  if (!appId) return "";
  return /\.exe$/i.test(appId) ? programOf(appId) || appId : `shell:AppsFolder\\${appId}`;
}
