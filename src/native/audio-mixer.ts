import {
  guidBytes,
  openPluginLibrary,
  releaseCom,
  threadsafeCallback,
  threadsafeComObject,
  type FfiType,
  type ThreadsafeCallback,
  type ThreadsafeComObject,
} from "@tarve/core";
import { dlopen, read, type Pointer } from "./ffi";
import { worker } from "./win32";

/**
 * Core Audio for the quick settings mixer: the playback devices and the default one
 * (IMMDeviceEnumerator; switched through IPolicyConfig, as audio switchers do, Windows having no
 * public setter) and the audio sessions of the default device (IAudioSessionManager2) with their
 * volume and mute (ISimpleAudioVolume).
 *
 * Every COM call runs on one native thread, the async queue of an ole32 library opened for this
 * module and joined to the multithreaded apartment: each call is an RPC into the audio service, a
 * full read makes about a hundred, switching the default takes ~45 ms, and session notifications
 * only reach a client in the MTA (IAudioSessionManager2::RegisterSessionNotification). The JS
 * thread queues calls and reads the strings they return.
 *
 * Lifetimes: the calls of one task (a read, a write, a teardown) run as one turn, never interleaved
 * with another's (inTurn), so no task releases an object another one still uses; calls on a device
 * that disappeared fail (AUDCLNT_E_DEVICE_INVALIDATED) and the reads skip them. Notifications arrive
 * on Core Audio's threads through threadsafe callbacks, one set per watch shared by every session's
 * sink (only 128 may be open process-wide), and only mark what to read again.
 */

const ole32 = dlopen("ole32.dll", {
  CoTaskMemFree: { args: ["ptr"], returns: "void" },
  PropVariantClear: { args: ["ptr"], returns: "i32" },
});
const kernel32 = dlopen("kernel32.dll", {
  OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
  QueryFullProcessImageNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
});
const comThread = worker(() =>
  openPluginLibrary(
    "ole32.dll",
    {
      CoInitializeEx: { args: ["ptr", "u32"], returns: "i32", async: true },
      CoCreateInstance: { args: ["buffer", "ptr", "u32", "buffer", "buffer"], returns: "i32", async: true },
    },
    "windows-bar",
  ),
);
/** Resource strings load their module from disk: on a thread of their own. */
const shlwapi = worker(
  () => openPluginLibrary("shlwapi.dll", { SHLoadIndirectString: { args: ["buffer", "buffer", "u32", "ptr"], returns: "i32", async: true } }, "windows-bar").symbols,
);

const CLSCTX_ALL = 0x17;
const E_RENDER = 0;
/** The default the mixer follows, as the taskbar's speaker does (native/status.ts): eMultimedia. */
const ROLE = 1;
const ROLES = [0, 1, 2] as const;
const DEVICE_STATE_ACTIVE = 1;
const SESSION_EXPIRED = 2;

const CLSID_MMDeviceEnumerator = guidBytes("{BCDE0395-E52F-467C-8E3D-C4579291692E}");
const IID_IMMDeviceEnumerator = guidBytes("{A95664D2-9614-4F35-A746-DE8DB63617E6}");
const IID_IMMEndpoint = guidBytes("{1BE09788-6894-4089-8586-9A2A6C265AC5}");
const IID_IAudioSessionManager2 = guidBytes("{77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F}");
const IID_IAudioSessionControl2 = guidBytes("{BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D}");
const IID_ISimpleAudioVolume = guidBytes("{87CE5498-68D6-44E5-9215-6DA47EF883D8}");
const CLSID_PolicyConfigClient = guidBytes("{870AF99C-171D-4F9E-AF0D-E63DF40C2BC9}");
const IID_IPolicyConfig = guidBytes("{F8679F50-850A-41CF-9C72-430F290290C8}");
const IID_IMMNotificationClient = "{7991EEC9-7E89-4D85-8390-6C703CEC60C0}";
const IID_IAudioSessionNotification = "{641DD20B-4D41-49CC-ABA3-174B9477BB08}";
const IID_IAudioSessionEvents = "{24918ACC-64B3-37C1-8CA9-74A66E9957A8}";

const propertyKey = (fmtid: string, pid: number) => new Uint8Array([...guidBytes(fmtid), pid, 0, 0, 0]);
const PKEY_Device_FriendlyName = propertyKey("{A45C254E-DF1C-4EFD-8020-67D146A850E0}", 14);
const PKEY_AudioEndpoint_FormFactor = propertyKey("{1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E}", 0);
/** The property sets a device's name (renamed in Sound settings) and form factor live in. */
const NAME_SETS = [PKEY_Device_FriendlyName, PKEY_AudioEndpoint_FormFactor, propertyKey("{026E516E-B814-414B-83CD-856D6FEF4822}", 2)].map((key) => key.subarray(0, 16));
const UNKNOWN_FORM_FACTOR = 10;

/** The EventContext of this module's writes: their own volume notifications are known by it. */
const CONTEXT = crypto.getRandomValues(new Uint8Array(16));
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// ---------- COM ----------

let joined: Promise<number> | undefined;

async function create(clsid: Uint8Array, iid: Uint8Array): Promise<Pointer | null> {
  const com = comThread();
  await (joined ??= com.symbols.CoInitializeEx(null, 0 /* COINIT_MULTITHREADED */));
  const out = new BigUint64Array(1);
  return (await com.symbols.CoCreateInstance(clsid, null, CLSCTX_ALL, iid, out)) >= 0 && out[0] ? Number(out[0]) : null;
}

const methods = new Map<string, (...values: unknown[]) => Promise<number>>();

/** Calls slot `slot` of a COM object's vtable on the COM thread; `args` are the FFI types after `this`. */
function call(obj: Pointer, slot: number, args: readonly FfiType[], ...values: unknown[]): Promise<number> {
  const fn = read.ptr(read.ptr(obj, 0)!, slot * 8)!;
  const key = `${fn}:${args.join(",")}`;
  let method = methods.get(key);
  if (!method) methods.set(key, (method = comThread().pointerFunction(fn, { args: ["ptr", ...args], returns: "i32", async: true }) as never));
  return method(obj, ...values);
}

const release = (obj: Pointer) => call(obj, 2, []);

/** A method whose last parameter is an interface out-pointer: the object, or null when it failed. */
async function object(obj: Pointer, slot: number, args: readonly FfiType[], ...values: unknown[]): Promise<Pointer | null> {
  const out = new BigUint64Array(1);
  return (await call(obj, slot, [...args, "buffer"], ...values, out)) >= 0 && out[0] ? Number(out[0]) : null;
}

const query = (obj: Pointer, iid: Uint8Array) => object(obj, 0, ["buffer"], iid);

async function u32(obj: Pointer, slot: number): Promise<number | null> {
  const out = new Uint32Array(1);
  return (await call(obj, slot, ["buffer"], out)) >= 0 ? out[0]! : null;
}

function wideAt(address: Pointer, max = 4096): string {
  const codes: number[] = [];
  for (let code: number; codes.length < max && (code = read.u16(address, codes.length * 2)) !== 0; ) codes.push(code);
  return String.fromCharCode(...codes);
}

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

/** A method that returns a CoTaskMem string (LPWSTR*): read, then freed; "" when it failed. */
async function text(obj: Pointer, slot: number): Promise<string> {
  const out = new BigUint64Array(1);
  const hr = await call(obj, slot, ["buffer"], out);
  if (!out[0]) return "";
  const address = Number(out[0]);
  try {
    return hr >= 0 ? wideAt(address) : "";
  } finally {
    ole32.symbols.CoTaskMemFree(address);
  }
}

/** IPropertyStore::GetValue: a VT_LPWSTR as a string, a VT_UI4 as a number, else null. */
async function property(store: Pointer, key: Uint8Array): Promise<string | number | null> {
  const value = new Uint8Array(24);
  if ((await call(store, 5, ["buffer", "buffer"], key, value)) < 0) return null;
  const view = new DataView(value.buffer);
  try {
    const type = view.getUint16(0, true);
    if (type === 31 /* VT_LPWSTR */) return view.getBigUint64(8, true) ? wideAt(Number(view.getBigUint64(8, true))) : "";
    return type === 19 /* VT_UI4 */ ? view.getUint32(8, true) : null;
  } finally {
    ole32.symbols.PropVariantClear(value);
  }
}

/** "@%SystemRoot%\\…dll,-202" / "@{Package?ms-resource://…}" resolved as the shell shows it; "" when it does not resolve. */
async function indirect(name: string): Promise<string> {
  if (!name.startsWith("@")) return name;
  const out = new Uint16Array(512);
  if ((await shlwapi().SHLoadIndirectString(wide(name), out, out.length, null)) !== 0) return "";
  const end = out.indexOf(0);
  return String.fromCharCode(...out.subarray(0, end < 0 ? out.length : end));
}

/** The program's path (QueryFullProcessImageNameW with PROCESS_QUERY_LIMITED_INFORMATION); "" when the process is out of reach. */
function processPath(pid: number): string {
  const handle = kernel32.symbols.OpenProcess(0x1000, 0, pid);
  if (!handle) return "";
  try {
    const path = new Uint16Array(1024);
    const size = new Uint32Array([path.length]);
    return kernel32.symbols.QueryFullProcessImageNameW(handle, 0, path, size) ? String.fromCharCode(...path.subarray(0, size[0])) : "";
  } finally {
    kernel32.symbols.CloseHandle(handle);
  }
}

let turn: Promise<unknown> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  const next = turn.then(work).catch((error) => {
    console.error("[mixer]", error);
    return fallback;
  });
  turn = next;
  return next;
}

// ---------- Devices ----------

export interface RawOutput {
  id: string;
  /** "Alto-falantes (Realtek(R) Audio)", as Sound settings lists it. */
  name: string;
  /** EndpointFormFactor: Speakers 1, Headphones 3, Headset 5, … */
  formFactor: number;
}

async function describe(device: Pointer): Promise<RawOutput | null> {
  const id = await text(device, 5); // GetId
  if (!id) return null;
  const props = await object(device, 4, ["u32"], 0 /* STGM_READ */); // OpenPropertyStore
  if (!props) return { id, name: "", formFactor: UNKNOWN_FORM_FACTOR };
  try {
    const name = await property(props, PKEY_Device_FriendlyName);
    const formFactor = await property(props, PKEY_AudioEndpoint_FormFactor);
    return { id, name: typeof name === "string" ? name : "", formFactor: typeof formFactor === "number" ? formFactor : UNKNOWN_FORM_FACTOR };
  } finally {
    await release(props);
  }
}

async function readOutputs(enumerator: Pointer): Promise<RawOutput[]> {
  const outputs: RawOutput[] = [];
  const collection = await object(enumerator, 3, ["i32", "u32"], E_RENDER, DEVICE_STATE_ACTIVE); // EnumAudioEndpoints
  if (!collection) return outputs;
  try {
    const count = (await u32(collection, 3)) ?? 0;
    for (let i = 0; i < count; i++) {
      const device = await object(collection, 4, ["u32"], i);
      if (!device) continue;
      try {
        const output = await describe(device);
        if (output) outputs.push(output);
      } finally {
        await release(device);
      }
    }
  } finally {
    await release(collection);
  }
  return outputs;
}

/** The id of the default playback device for `role`; "" when there is none. */
async function defaultFor(enumerator: Pointer, role: number): Promise<string> {
  const device = await object(enumerator, 4, ["i32", "i32"], E_RENDER, role); // GetDefaultAudioEndpoint
  if (!device) return "";
  try {
    return await text(device, 5);
  } finally {
    await release(device);
  }
}

/** An active playback device: what may become the default. */
async function isActiveOutput(enumerator: Pointer, id: string): Promise<boolean> {
  const device = await object(enumerator, 5, ["buffer"], wide(id)); // GetDevice
  if (!device) return false;
  try {
    if ((await u32(device, 6)) !== DEVICE_STATE_ACTIVE) return false; // GetState
    const endpoint = await query(device, IID_IMMEndpoint);
    if (!endpoint) return false;
    try {
      return (await u32(endpoint, 3)) === E_RENDER; // GetDataFlow
    } finally {
      await release(endpoint);
    }
  } finally {
    await release(device);
  }
}

// ---------- Sessions ----------

export interface RawSession {
  /** The session instance identifier, unique per session. */
  key: string;
  pid: number;
  /** The system sounds session. */
  system: boolean;
  /** The name the app gave its session (resolved when indirect); often "". */
  name: string;
  /** The program's path; "" for system sounds or a process out of reach. */
  path: string;
  /** AudioSessionState: inactive 0, active 1. */
  state: number;
  /** 0..1 */
  level: number;
  muted: boolean;
}

export interface MixerSnapshot {
  outputs: RawOutput[];
  /** The default playback device's id; "" without one. */
  defaultId: string;
  /** The sessions of the default device, in the order they appeared. */
  sessions: RawSession[];
}

interface Session {
  info: RawSession;
  /** IAudioSessionControl2 */
  control: Pointer;
  /** ISimpleAudioVolume */
  volume: Pointer;
  sink: ThreadsafeComObject | null;
}

/** The default device and its session manager, with the sessions adopted from it. */
interface Binding {
  deviceId: string;
  device: Pointer;
  manager: Pointer;
  sink: ThreadsafeComObject | null;
  sessions: Map<string, Session>;
  bySink: Map<bigint, Session>;
}

/** What the notifications asked to read again; sessions as their events named them. */
interface Dirty {
  outputs: boolean;
  rebind: boolean;
  sessions: boolean;
  reread: Set<Session>;
  renamed: Set<Session>;
  gone: Set<Session>;
}
const clean = (): Dirty => ({ outputs: false, rebind: false, sessions: false, reread: new Set(), renamed: new Set(), gone: new Set() });

interface Watch {
  listeners: Set<{ fn: (snapshot: MixerSnapshot) => void }>;
  started: boolean;
  stopped: boolean;
  enumerator: Pointer | null;
  client: ThreadsafeComObject | null;
  callbacks: ThreadsafeCallback[];
  clientMethods: ThreadsafeCallback[];
  sessionCreated: ThreadsafeCallback | null;
  sessionMethods: ThreadsafeCallback[];
  binding: Binding | null;
  outputs: RawOutput[];
  defaultId: string;
  dirty: Dirty;
  queued: boolean;
}

let active: Watch | null = null;

function emit(watch: Watch) {
  if (watch.stopped) return;
  const snapshot: MixerSnapshot = {
    outputs: watch.outputs.map((output) => ({ ...output })),
    defaultId: watch.defaultId,
    sessions: [...(watch.binding?.sessions.values() ?? [])].map((session) => ({ ...session.info })),
  };
  for (const listener of [...watch.listeners]) {
    try {
      listener.fn(snapshot);
    } catch (error) {
      console.error("[mixer]", error);
    }
  }
}

function schedule(watch: Watch) {
  if (watch.queued || watch.stopped) return;
  watch.queued = true;
  void inTurn(() => sync(watch), undefined);
}

export type SessionEvent = "renamed" | "changed" | "gone";

/**
 * IAudioSessionEvents' methods, shared by every session's sink: its name, volume, mute and state
 * changed, or it ended. Volume changes carrying this module's EventContext are its own writes,
 * already known. OnSimpleVolumeChanged's level is a float, which a threadsafe callback does not
 * capture: the session is read again. Each call keeps its sink alive until `route` named the session
 * the sink belongs to, so the late call of a dropped sink finds none rather than the session whose
 * sink took over the freed address.
 */
export function sessionEvents<T>(route: (sink: bigint) => T | undefined, mark: (session: T, event: SessionEvent) => void) {
  const deliver = (sink: bigint | null, event: SessionEvent | null) => {
    try {
      const session = sink && event ? route(sink) : undefined;
      if (session !== undefined) mark(session, event!);
    } finally {
      releaseCom(sink);
    }
  };
  const self = { type: "ptr", keep: "com" } as const;
  const renamed = threadsafeCallback((sink: bigint | null) => deliver(sink, "renamed"), { args: [self] });
  const volume = threadsafeCallback(
    (sink: bigint | null, _level: bigint, _muted: number, context: Uint8Array | null) => deliver(sink, context && sameBytes(context, CONTEXT) ? null : "changed"),
    { args: [self, "u64", "i32", { type: "ptr", copy: 16 }] },
  );
  const state = threadsafeCallback((sink: bigint | null, next: number) => deliver(sink, next === SESSION_EXPIRED ? "gone" : "changed"), { args: [self, "i32"] });
  const disconnected = threadsafeCallback((sink: bigint | null) => deliver(sink, "gone"), { args: [self] });
  const ignored = threadsafeCallback(() => {}, { args: [] });
  return {
    callbacks: [renamed, volume, state, disconnected, ignored],
    // OnDisplayNameChanged, OnIconPathChanged, OnSimpleVolumeChanged, OnChannelVolumeChanged,
    // OnGroupingParamChanged, OnStateChanged, OnSessionDisconnected
    methods: [renamed, ignored, volume, ignored, ignored, state, disconnected],
  };
}

/**
 * The notifications: IMMNotificationClient (a device added, removed, enabled or disabled, a new
 * default, a renamed device), IAudioSessionNotification (a new session) and each session's
 * IAudioSessionEvents (sessionEvents).
 */
function listen(watch: Watch) {
  const mark = (change: (dirty: Dirty) => void) => {
    if (watch.stopped) return;
    change(watch.dirty);
    schedule(watch);
  };
  const devices = threadsafeCallback(() => mark((d) => (d.outputs = true)), { args: [] });
  const defaults = threadsafeCallback(
    (_self: bigint, flow: number, role: number) => {
      if (flow === E_RENDER && role === ROLE) mark((d) => (d.outputs = d.rebind = true));
    },
    { args: ["ptr", "i32", "i32"] },
  );
  const properties = threadsafeCallback(
    (_self: bigint, _id: bigint, key: Uint8Array | null) => {
      if (key && NAME_SETS.some((set) => sameBytes(set, key.subarray(0, 16)))) mark((d) => (d.outputs = true));
    },
    // The PROPERTYKEY is passed by value, which x64 passes as a pointer to the caller's copy.
    { args: ["ptr", "ptr", { type: "ptr", copy: 20 }] },
  );
  const created = threadsafeCallback(() => mark((d) => (d.sessions = true)), { args: [] });
  const sessions = sessionEvents(
    (sink) => watch.binding?.bySink.get(sink),
    (session, event) => mark((d) => (event === "renamed" ? d.renamed : event === "gone" ? d.gone : d.reread).add(session)),
  );
  watch.callbacks = [devices, defaults, properties, created, ...sessions.callbacks];
  // OnDeviceStateChanged, OnDeviceAdded, OnDeviceRemoved, OnDefaultDeviceChanged, OnPropertyValueChanged
  watch.clientMethods = [devices, devices, devices, defaults, properties];
  watch.sessionCreated = created;
  watch.sessionMethods = sessions.methods;
}

async function readSession(binding: Binding, session: Session, named: boolean) {
  const state = await u32(session.control, 3); // GetState
  if (state === null || state === SESSION_EXPIRED) return drop(binding, session);
  session.info.state = state;
  const level = new Float32Array(1);
  const muted = new Int32Array(1);
  if ((await call(session.volume, 4, ["buffer"], level)) >= 0) session.info.level = level[0]!; // GetMasterVolume
  if ((await call(session.volume, 6, ["buffer"], muted)) >= 0) session.info.muted = muted[0] !== 0; // GetMute
  if (named && !session.info.system) session.info.name = await indirect(await text(session.control, 4)); // GetDisplayName
}

/** Takes over `control` (an IAudioSessionControl): adopted with a sink of its own, or released. */
async function adopt(watch: Watch, binding: Binding, control: Pointer) {
  const control2 = await query(control, IID_IAudioSessionControl2);
  await release(control);
  if (!control2) return;
  const key = await text(control2, 13); // GetSessionInstanceIdentifier
  const volume = key && !binding.sessions.has(key) ? await query(control2, IID_ISimpleAudioVolume) : null;
  if (!volume) return void (await release(control2));
  const sink = threadsafeComObject({ iids: [IID_IAudioSessionEvents], methods: watch.sessionMethods });
  const session: Session = { info: { key, pid: 0, system: false, name: "", path: "", state: 0, level: 0, muted: false }, control: control2, volume, sink };
  binding.sessions.set(key, session);
  binding.bySink.set(sink.pointer, session);
  if ((await call(control2, 10, ["ptr"], sink.pointer)) < 0) {
    // RegisterAudioSessionNotification
    binding.bySink.delete(sink.pointer);
    sink.release();
    session.sink = null;
  }
  // GetProcessId answers AUDCLNT_S_NO_SINGLE_PROCESS, a success, for a session shared by processes.
  session.info.pid = (await u32(control2, 14)) ?? 0;
  session.info.system = (await call(control2, 15, [])) === 0; // IsSystemSoundsSession: S_OK
  if (session.info.pid && !session.info.system) session.info.path = processPath(session.info.pid);
  await readSession(binding, session, true);
}

/** Adopts the sessions of the binding's device it does not have yet. */
async function adoptAll(watch: Watch, binding: Binding) {
  const list = await object(binding.manager, 5, []); // GetSessionEnumerator
  if (!list) return;
  try {
    const count = new Int32Array(1);
    if ((await call(list, 3, ["buffer"], count)) < 0) return;
    for (let i = 0; i < count[0]!; i++) {
      const control = await object(list, 4, ["i32"], i);
      if (control) await adopt(watch, binding, control);
    }
  } finally {
    await release(list);
  }
}

async function drop(binding: Binding, session: Session) {
  if (!binding.sessions.delete(session.info.key)) return;
  if (session.sink) {
    binding.bySink.delete(session.sink.pointer);
    await call(session.control, 11, ["ptr"], session.sink.pointer); // UnregisterAudioSessionNotification
    session.sink.release();
  }
  await release(session.volume);
  await release(session.control);
}

async function unbind(binding: Binding) {
  if (binding.sink) {
    await call(binding.manager, 7, ["ptr"], binding.sink.pointer); // UnregisterSessionNotification
    binding.sink.release();
  }
  for (const session of [...binding.sessions.values()]) await drop(binding, session);
  await release(binding.manager);
  await release(binding.device);
}

/** Binds the default device anew: its session manager, notifications and sessions. */
async function bindDefault(watch: Watch) {
  if (watch.binding) await unbind(watch.binding);
  watch.binding = null;
  const id = watch.defaultId;
  if (!id || !watch.enumerator) return;
  const device = await object(watch.enumerator, 5, ["buffer"], wide(id)); // GetDevice
  if (!device) return;
  const manager = await object(device, 3, ["buffer", "u32", "ptr"], IID_IAudioSessionManager2, CLSCTX_ALL, null); // Activate
  if (!manager) return void (await release(device));
  const binding: Binding = { deviceId: id, device, manager, sink: null, sessions: new Map(), bySink: new Map() };
  watch.binding = binding;
  // The manager announces new sessions only once it has handed out an enumerator; the one read is
  // taken after registering, so no session starts unseen in between.
  const armed = await object(manager, 5, []);
  if (armed) await release(armed);
  const sink = threadsafeComObject({ iids: [IID_IAudioSessionNotification], methods: [watch.sessionCreated!] });
  if ((await call(manager, 6, ["ptr"], sink.pointer)) >= 0) binding.sink = sink; // RegisterSessionNotification
  else sink.release();
  await adoptAll(watch, binding);
}

async function refreshOutputs(watch: Watch) {
  watch.outputs = await readOutputs(watch.enumerator!);
  watch.defaultId = await defaultFor(watch.enumerator!, ROLE);
}

async function start(watch: Watch) {
  if (watch.stopped) return;
  try {
    const enumerator = await create(CLSID_MMDeviceEnumerator, IID_IMMDeviceEnumerator);
    if (!enumerator) return;
    watch.enumerator = enumerator;
    listen(watch);
    const client = threadsafeComObject({ iids: [IID_IMMNotificationClient], methods: watch.clientMethods });
    if ((await call(enumerator, 6, ["ptr"], client.pointer)) >= 0) watch.client = client; // RegisterEndpointNotificationCallback
    else client.release();
    await refreshOutputs(watch);
    await bindDefault(watch);
  } finally {
    watch.started = true;
    emit(watch);
  }
}

async function sync(watch: Watch) {
  watch.queued = false;
  if (watch.stopped || !watch.enumerator) return;
  const { outputs, rebind, sessions, reread, renamed, gone } = watch.dirty;
  watch.dirty = clean();
  if (outputs) await refreshOutputs(watch);
  const binding = watch.binding;
  if (rebind || (binding?.deviceId ?? "") !== watch.defaultId) await bindDefault(watch);
  else if (binding) {
    const live = (session: Session) => binding.sessions.get(session.info.key) === session;
    for (const session of gone) if (live(session)) await drop(binding, session);
    for (const session of new Set([...reread, ...renamed])) if (live(session)) await readSession(binding, session, renamed.has(session));
    if (sessions) await adoptAll(watch, binding);
  }
  emit(watch);
}

async function teardown(watch: Watch) {
  try {
    if (watch.binding) await unbind(watch.binding);
    watch.binding = null;
    if (watch.enumerator) {
      if (watch.client) await call(watch.enumerator, 7, ["ptr"], watch.client.pointer); // UnregisterEndpointNotificationCallback
      await release(watch.enumerator);
    }
  } finally {
    watch.client?.release();
    for (const callback of watch.callbacks) callback.close();
  }
}

/**
 * Follows the playback devices, the default one and its sessions: `listener` gets a snapshot once
 * they are read and after every change Core Audio announces (no polling: everything the mixer shows
 * has a notification). Returns the release function; the last release unregisters and releases all.
 */
export function watchMixer(listener: (snapshot: MixerSnapshot) => void): () => void {
  const entry = { fn: listener };
  let watch = active;
  if (!watch) {
    const created: Watch = (watch = active = {
      listeners: new Set(),
      started: false,
      stopped: false,
      enumerator: null,
      client: null,
      callbacks: [],
      clientMethods: [],
      sessionCreated: null,
      sessionMethods: [],
      binding: null,
      outputs: [],
      defaultId: "",
      dirty: clean(),
      queued: false,
    });
    void inTurn(() => start(created), undefined);
  } else if (watch.started) schedule(watch);
  watch.listeners.add(entry);
  return () => {
    if (!watch.listeners.delete(entry) || watch.listeners.size) return;
    watch.stopped = true;
    if (active === watch) active = null;
    void inTurn(() => teardown(watch), undefined);
  };
}

/** Writes one ISimpleAudioVolume setter to the watched sessions `keys`, with this module's EventContext. */
function writeSessions(keys: readonly string[], slot: number, type: FfiType, value: number, written: (info: RawSession) => void): Promise<boolean> {
  return inTurn(async () => {
    const watch = active;
    const binding = watch?.binding;
    if (!watch || !binding) return false;
    let ok = keys.length > 0;
    for (const key of keys) {
      const session = binding.sessions.get(key);
      if (session && (await call(session.volume, slot, [type, "buffer"], value, CONTEXT)) >= 0) written(session.info);
      else ok = false;
    }
    emit(watch);
    return ok;
  }, false);
}

/** Sets the volume (0..1) of the watched sessions `keys`; true when every one took it. */
export const setSessionsVolume = (keys: readonly string[], level: number) => writeSessions(keys, 3, "f32", level, (info) => (info.level = level));

/** Mutes or unmutes the watched sessions `keys`; true when every one took it. */
export const setSessionsMuted = (keys: readonly string[], muted: boolean) => writeSessions(keys, 5, "i32", muted ? 1 : 0, (info) => (info.muted = muted));

/**
 * Makes the active playback device `id` the default for every role (console, multimedia,
 * communications) through IPolicyConfig::SetDefaultEndpoint. When a role refuses, the roles already
 * set get their previous device back, and it answers false.
 */
export function setDefaultOutput(id: string): Promise<boolean> {
  return inTurn(async () => {
    const watch = active?.enumerator ? active : null;
    const enumerator = watch?.enumerator ?? (await create(CLSID_MMDeviceEnumerator, IID_IMMDeviceEnumerator));
    if (!enumerator) return false;
    try {
      if (!(await isActiveOutput(enumerator, id))) return false;
      const previous: string[] = [];
      for (const role of ROLES) previous.push(await defaultFor(enumerator, role));
      const policy = await create(CLSID_PolicyConfigClient, IID_IPolicyConfig);
      if (!policy) return false;
      try {
        for (const role of ROLES) {
          if ((await call(policy, 13, ["buffer", "i32"], wide(id), role)) >= 0) continue;
          for (const undo of ROLES.slice(0, role)) if (previous[undo] && previous[undo] !== id) await call(policy, 13, ["buffer", "i32"], wide(previous[undo]!), undo);
          return false;
        }
      } finally {
        await release(policy);
      }
      // The new default's notification binds it; snapshots sent before then already show it.
      if (watch) watch.defaultId = id;
      return true;
    } finally {
      if (!watch) await release(enumerator);
    }
  }, false);
}
