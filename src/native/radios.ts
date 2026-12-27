import { guidBytes, openPluginLibrary, threadsafeCallback, threadsafeComObject, type FfiType } from "@tarve/core";
import { dlopen, ptr, read, toArrayBuffer, type Pointer } from "./ffi";
import { watchWlanNotifications, wlanConnection, wlanHandle, wlanInterfaces, wlanQueries } from "./status";
import { worker } from "./win32";

/**
 * Quick settings' Wi-Fi and Bluetooth: the radios' switches (Windows.Devices.Radios over WinRT
 * vtables), Wi-Fi networks and profiles (the WLAN service, through status.ts's handle and
 * notifications) and paired Bluetooth devices (DevQuery's association endpoints, the store Settings
 * lists them from). Every call that waits on a service runs on a native worker thread.
 */

const utf16z = (text: string) => Buffer.from(`${text}\0`, "utf16le");

/** A NUL-terminated UTF-16 string at `pointer`, at most `max` characters. */
function wide(pointer: Pointer, max: number): string {
  let length = 0;
  while (length < max && read.u16(pointer, length * 2) !== 0) length++;
  return length ? Buffer.from(toArrayBuffer(pointer, 0, length * 2)).toString("utf16le") : "";
}

export const hexOf = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");

/** The 16 bytes of a GUID struct as "{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}". */
function guidText(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, 16);
  const hex = (value: number, digits: number) => value.toString(16).padStart(digits, "0");
  const tail = hexOf(bytes.subarray(8, 16));
  return `{${hex(view.getUint32(0, true), 8)}-${hex(view.getUint16(4, true), 4)}-${hex(view.getUint16(6, true), 4)}-${tail.slice(0, 4)}-${tail.slice(4)}}`.toUpperCase();
}

// ---------- Radios (Windows.Devices.Radios) ----------

export type RadioKind = "wifi" | "bluetooth";
export interface RadioStates {
  wifi: boolean | null;
  bluetooth: boolean | null;
}

const combase = dlopen("combase.dll", {
  WindowsCreateString: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  WindowsDeleteString: { args: ["ptr"], returns: "i32" },
});

/**
 * The WinRT thread: a worker in the multithreaded apartment. Radio's calls reach the radio
 * management service, and its async operations complete on pool threads, which call the
 * Completed delegates (agile threadsafe COM objects) that deliver them to the JS thread.
 */
const winrt = worker(() =>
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
const winrtCalls = new Map<string, (obj: Pointer, ...values: Argument[]) => Promise<number>>();

/** Calls slot `index` of a WinRT object's vtable on the WinRT thread; resolves to the HRESULT. */
function onWinrt(obj: Pointer, index: number, args: FfiType[], ...values: Argument[]): Promise<number> {
  const fn = read.ptr(read.ptr(obj, 0) as Pointer, index * 8) as Pointer;
  const key = `${fn}:${args.join(",")}`;
  let call = winrtCalls.get(key);
  if (!call) winrtCalls.set(key, (call = winrt().pointerFunction(fn, { args: ["ptr", ...args], returns: "i32", async: true }) as never));
  return call(obj, ...values);
}

const releaseWinrt = (obj: Pointer) => void onWinrt(obj, 2, []).catch((error) => console.error("[radios]", error));

const IID_IRadioStatics = guidBytes("{5FB6A12E-67CB-46AE-AAE9-65919F86EFF4}");
// AsyncOperationCompletedHandler<IVectorView<Radio>>, <RadioAccessStatus>; TypedEventHandler<Radio, Object>.
const IID_RADIOS_COMPLETED = "{D30691E6-60A0-59C9-8965-5BBE282E8208}";
const IID_ACCESS_COMPLETED = "{BD248E73-F05F-574C-AE3D-9B95C4BF282A}";
const IID_STATE_CHANGED = "{FC6AA329-B586-5EBB-9E85-3F6B84EBDF18}";
const ASYNC_COMPLETED = 1;
const ASYNC_ERROR = 3;
const RADIO_ON = 1;
const RADIO_OFF = 2;
const ACCESS_ALLOWED = 1;
const RADIO_KINDS: Record<number, RadioKind> = { 1: "wifi", 3: "bluetooth" };

let statics: Promise<Pointer | null> | undefined;

/** IRadioStatics, activated once on the WinRT thread; null where Windows has no Radio class. */
function radioStatics(): Promise<Pointer | null> {
  statics ??= (async () => {
    const W = winrt().symbols;
    await W.RoInitialize(1 /* RO_INIT_MULTITHREADED */);
    const out = new BigUint64Array(1);
    if (combase.symbols.WindowsCreateString(utf16z("Windows.Devices.Radios.Radio"), 28, new Uint8Array(out.buffer)) < 0) return null;
    const name = Number(out[0]);
    try {
      out[0] = 0n;
      return (await W.RoGetActivationFactory(name, IID_IRadioStatics, out)) >= 0 && out[0] ? Number(out[0]) : null;
    } finally {
      combase.symbols.WindowsDeleteString(name);
    }
  })().catch((error) => {
    console.error("[radios]", error);
    return null;
  });
  return statics;
}

/**
 * Waits for a WinRT IAsyncOperation through its Completed delegate, then reads GetResults into
 * `result`; the operation is released. False unless it completed.
 */
function settle(operation: Pointer, handlerIid: string, result: ArrayBufferView): Promise<boolean> {
  const status = new Promise<number>((resolve) => {
    let done = false;
    const finish = (value: number) => {
      if (done) return;
      done = true;
      invoke.close();
      sink.release();
      resolve(value);
    };
    // Invoke(asyncInfo, status)
    const invoke = threadsafeCallback((_self: bigint, _info: bigint, value: number) => finish(value), { args: ["ptr", "ptr", "i32"] });
    const sink = threadsafeComObject({ iids: [handlerIid], methods: [invoke] });
    onWinrt(operation, 6 /* put_Completed */, ["ptr"], sink.pointer).then(
      (hr) => hr < 0 && finish(ASYNC_ERROR),
      () => finish(ASYNC_ERROR),
    );
  });
  return status
    .then(async (value) => value === ASYNC_COMPLETED && (await onWinrt(operation, 8 /* GetResults */, ["buffer"], result)) >= 0)
    .finally(() => releaseWinrt(operation));
}

interface Radio {
  pointer: Pointer;
  kind: RadioKind;
}

/** The Wi-Fi and Bluetooth radios present now (Radio.GetRadiosAsync); each must be released. */
async function getRadios(): Promise<Radio[]> {
  const factory = await radioStatics();
  if (!factory) return [];
  const out = new BigUint64Array(1);
  if ((await onWinrt(factory, 6 /* GetRadiosAsync */, ["buffer"], out)) < 0 || !out[0]) return [];
  const result = new BigUint64Array(1);
  if (!(await settle(Number(out[0]), IID_RADIOS_COMPLETED, result)) || !result[0]) return [];
  const vector = Number(result[0]);
  const radios: Radio[] = [];
  try {
    const size = new Uint32Array(1);
    if ((await onWinrt(vector, 7 /* get_Size */, ["buffer"], size)) < 0) return radios;
    for (let i = 0; i < size[0]!; i++) {
      const item = new BigUint64Array(1);
      if ((await onWinrt(vector, 6 /* GetAt */, ["u32", "buffer"], i, item)) < 0 || !item[0]) continue;
      const pointer = Number(item[0]);
      const kind = new Int32Array(1);
      const known = (await onWinrt(pointer, 11 /* get_Kind */, ["buffer"], kind)) >= 0 ? RADIO_KINDS[kind[0]!] : undefined;
      if (known) radios.push({ pointer, kind: known });
      else releaseWinrt(pointer);
    }
    return radios;
  } finally {
    releaseWinrt(vector);
  }
}

/**
 * The switch quick settings shows for the RadioStates of one kind: on while any is On; Off,
 * Disabled (by its driver or a hardware switch) and Unknown are off; null without such a radio.
 */
export function radioSwitch(states: number[]): boolean | null {
  return states.length ? states.includes(RADIO_ON) : null;
}

async function readStates(radios: Radio[]): Promise<RadioStates> {
  const states: Record<RadioKind, number[]> = { wifi: [], bluetooth: [] };
  for (const radio of radios) {
    const state = new Int32Array(1);
    // A radio unplugged meanwhile answers with an error: it no longer counts.
    if ((await onWinrt(radio.pointer, 9 /* get_State */, ["buffer"], state)) >= 0) states[radio.kind].push(state[0]!);
  }
  return { wifi: radioSwitch(states.wifi), bluetooth: radioSwitch(states.bluetooth) };
}

/**
 * Keeps a native object until it is dropped and no call in flight still uses it: hold() returns that
 * call's done(), or null once dropped; `release` runs once, after drop() and the last done().
 */
export function lease(release: () => void): { hold: () => (() => void) | null; drop: () => void } {
  let users = 0;
  let dropped = false;
  let released = false;
  const settle = () => {
    if (!dropped || users || released) return;
    released = true;
    release();
  };
  return {
    hold() {
      if (dropped) return null;
      users++;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        users--;
        settle();
      };
    },
    drop() {
      dropped = true;
      settle();
    },
  };
}

/** The native calls watchRadios makes, in their own object so its ordering can be followed without radios. */
export interface RadioOps<R> {
  find(): Promise<R[]>;
  /** Registers the StateChanged sink: the registration's token, null when refused. */
  subscribe(radio: R): Promise<bigint | null>;
  read(radios: R[]): Promise<RadioStates>;
  /** Unregisters (with a token) and releases a radio. */
  release(radio: R, token: bigint | null): void;
  /** Drops the sink, once no registration can still pass it. */
  releaseSink(): void;
}

/**
 * watchRadios' bookkeeping: each set of radios found is released only after the last read of it
 * settled, the sink only after the last registration returned; once closed nothing is registered.
 * `failed`: a search or a read failed (its error logged), so no switches come of it.
 */
export function followRadios<R>(ops: RadioOps<R>, onChange: (states: RadioStates) => void, failed?: () => void): { changed: () => void; refresh: () => void; close: () => void } {
  type Watched = { radio: R; token: bigint | null };
  let closed = false;
  let generation = 0;
  let reads = 0;
  const sink = lease(() => ops.releaseSink());
  const watching = (radios: Watched[]) => ({ radios, lease: lease(() => radios.forEach(({ radio, token }) => ops.release(radio, token))) });
  let current = watching([]);
  const changed = () => {
    const mine = ++reads;
    const { radios, lease: held } = current;
    const done = held.hold();
    if (!done) return;
    ops
      .read(radios.map(({ radio }) => radio))
      .then(
        (states) => !closed && mine === reads && onChange(states),
        (error) => {
          console.error("[radios]", error);
          if (!closed) failed?.();
        },
      )
      .finally(done);
  };
  const refresh = () => {
    if (closed) return;
    const mine = ++generation;
    const stale = () => closed || mine !== generation;
    ops
      .find()
      .then(async (found) => {
        const next = watching(found.map((radio) => ({ radio, token: null })));
        const done = sink.hold();
        let adopted = false;
        try {
          for (const watched of next.radios) {
            if (!done || stale()) break;
            watched.token = await ops.subscribe(watched.radio);
          }
          if (!stale()) {
            current.lease.drop();
            current = next;
            adopted = true;
          }
        } finally {
          done?.();
          if (!adopted) next.lease.drop();
        }
        if (adopted) changed();
      })
      .catch((error) => {
        console.error("[radios]", error);
        if (!closed) failed?.();
      });
  };
  refresh();
  return {
    changed,
    refresh,
    close() {
      if (closed) return;
      closed = true;
      current.lease.drop();
      sink.drop();
    },
  };
}

/**
 * Follows the Wi-Fi and Bluetooth radios: `onChange` gets their switches once found and after each
 * Radio.StateChanged, `failed` hears of a search or read that failed. refresh() finds the radios
 * again (an adapter came or went); close() drops them.
 */
export function watchRadios(onChange: (states: RadioStates) => void, failed?: () => void): { refresh: () => void; close: () => void } {
  // Invoke(sender, args)
  const changed = threadsafeCallback(() => watch.changed(), { args: [] });
  const sink = threadsafeComObject({ iids: [IID_STATE_CHANGED], methods: [changed] });
  const watch = followRadios<Radio>(
    {
      find: getRadios,
      async subscribe(radio) {
        const token = new BigInt64Array(1);
        return (await onWinrt(radio.pointer, 7 /* add_StateChanged */, ["ptr", "buffer"], sink.pointer, token)) >= 0 ? token[0]! : null;
      },
      read: readStates,
      release(radio, token) {
        if (token !== null) onWinrt(radio.pointer, 8 /* remove_StateChanged */, ["i64"], token).catch((error) => console.error("[radios]", error));
        releaseWinrt(radio.pointer);
      },
      releaseSink: () => sink.release(),
    },
    onChange,
    failed,
  );
  return {
    refresh: watch.refresh,
    close: () => {
      changed.close();
      watch.close();
    },
  };
}

let access: Promise<number> | undefined;

/** Radio.RequestAccessAsync (RadioAccessStatus): kept once allowed, asked again otherwise, as the user may change it. */
function radioAccess(factory: Pointer): Promise<number> {
  access ??= (async () => {
    const out = new BigUint64Array(1);
    const status = new Int32Array(1);
    if ((await onWinrt(factory, 9 /* RequestAccessAsync */, ["buffer"], out)) < 0 || !out[0]) return 0;
    return (await settle(Number(out[0]), IID_ACCESS_COMPLETED, status)) ? status[0]! : 0;
  })();
  const asked = access;
  asked.then((status) => status !== ACCESS_ALLOWED && access === asked && (access = undefined), () => (access = undefined));
  return asked;
}

export type RadioResult = "ok" | "denied" | "missing" | "failed";

/** Turns every radio of `kind` on or off (Radio.SetStateAsync), as quick settings' Wi-Fi and Bluetooth buttons do. */
export async function setRadio(kind: RadioKind, on: boolean): Promise<RadioResult> {
  const factory = await radioStatics();
  if (!factory) return "failed";
  const allowed = await radioAccess(factory);
  if (allowed !== ACCESS_ALLOWED) return allowed ? "denied" : "failed";
  const radios = await getRadios();
  try {
    const mine = radios.filter((radio) => radio.kind === kind);
    if (!mine.length) return "missing";
    let result: RadioResult = "ok";
    for (const radio of mine) {
      const out = new BigUint64Array(1);
      const status = new Int32Array(1);
      if ((await onWinrt(radio.pointer, 6 /* SetStateAsync */, ["i32", "buffer"], on ? RADIO_ON : RADIO_OFF, out)) < 0 || !out[0]) result = "failed";
      else if (!(await settle(Number(out[0]), IID_ACCESS_COMPLETED, status))) result = "failed";
      else if (status[0] !== ACCESS_ALLOWED && result === "ok") result = "denied";
    }
    return result;
  } finally {
    for (const radio of radios) releaseWinrt(radio.pointer);
  }
}

// ---------- Wi-Fi networks (WLAN service) ----------

/** One WLAN_AVAILABLE_NETWORK entry: a network as seen on one interface, for one of its profiles or none. */
export interface WifiEntry {
  ssid: string;
  /** The SSID's bytes in hex: the network's identity, as SSIDs need not be UTF-8. */
  hex: string;
  /** 0..100. */
  signal: number;
  secured: boolean;
  /** DOT11_AUTH_ALGORITHM and DOT11_CIPHER_ALGORITHM. */
  auth: number;
  cipher: number;
  /** The saved profile this entry is for, "" for the entry without one. */
  profile: string;
  connected: boolean;
  /** The interface it was seen on. */
  guid: Uint8Array;
}

export interface WifiNetwork {
  ssid: string;
  signal: number;
  secured: boolean;
  /** Windows has a profile for it. */
  known: boolean;
  connected: boolean;
}

const ENTRY = 628;

/**
 * WLAN_AVAILABLE_NETWORK_LIST: two DWORDs, then 628-byte entries: profile name (WCHAR[256]), SSID
 * (length at 512, bytes at 516), BSS type at 548, signal quality at 604, security at 608, auth and
 * cipher at 612 and 616, flags at 620 (1 connected, 2 has profile). Ad hoc and hidden networks are left out.
 */
export function parseNetworkList(bytes: Uint8Array, guid: Uint8Array): WifiEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: WifiEntry[] = [];
  const count = view.getUint32(0, true);
  for (let i = 0; i < count && 8 + (i + 1) * ENTRY <= bytes.length; i++) {
    const at = 8 + i * ENTRY;
    const length = Math.min(32, view.getUint32(at + 512, true));
    if (view.getUint32(at + 548, true) !== 1 /* dot11_BSS_type_infrastructure */ || !length) continue;
    const ssid = bytes.subarray(at + 516, at + 516 + length);
    const name = Buffer.from(bytes.buffer, bytes.byteOffset + at, 512).toString("utf16le");
    const end = name.indexOf("\0");
    const flags = view.getUint32(at + 620, true);
    entries.push({
      ssid: new TextDecoder().decode(ssid),
      hex: hexOf(ssid),
      signal: Math.min(100, view.getUint32(at + 604, true)),
      secured: view.getUint32(at + 608, true) !== 0,
      auth: view.getUint32(at + 612, true),
      cipher: view.getUint32(at + 616, true),
      profile: flags & 2 ? (end < 0 ? name : name.slice(0, end)) : "",
      connected: (flags & 1) !== 0,
      guid,
    });
  }
  return entries;
}

/**
 * One row per network, as quick settings lists them: the WLAN service reports a network once per
 * profile and once without, on every interface. Connected first, then by signal.
 */
export function mergeNetworks(entries: WifiEntry[]): WifiNetwork[] {
  const networks = new Map<string, WifiNetwork>();
  for (const entry of entries) {
    const seen = networks.get(entry.hex);
    if (!seen) {
      networks.set(entry.hex, { ssid: entry.ssid, signal: entry.signal, secured: entry.secured, known: !!entry.profile, connected: entry.connected });
      continue;
    }
    seen.signal = Math.max(seen.signal, entry.signal);
    seen.secured ||= entry.secured;
    seen.known ||= !!entry.profile;
    seen.connected ||= entry.connected;
  }
  return [...networks.values()].sort((a, b) => Number(b.connected) - Number(a.connected) || b.signal - a.signal || a.ssid.localeCompare(b.ssid));
}

export type WifiSecurity = "open" | "wpa2" | "wpa3";

/** What a profile written here can be for, by the network's default auth and cipher algorithms. */
export function wifiSecurity(auth: number, cipher: number): WifiSecurity | "enterprise" | "unsupported" {
  if (auth === 1 /* 80211_OPEN */) return cipher === 0 ? "open" : "unsupported"; // WEP
  if (auth === 7 /* RSNA_PSK */) return "wpa2";
  if (auth === 9 /* WPA3_SAE */) return "wpa3";
  if (auth === 3 /* WPA */ || auth === 6 /* RSNA */ || auth === 8 /* WPA3_ENT_192 */ || auth === 11 /* WPA3_ENT */) return "enterprise";
  return "unsupported"; // shared key (WEP), WPA-PSK, OWE, an IHV's own
}

/** A passphrase is 8 to 63 printable ASCII characters; WPA2 also takes the 64-hex-digit key itself. */
export function keyType(security: "wpa2" | "wpa3", password: string): "passPhrase" | "networkKey" | null {
  if (security === "wpa2" && /^[0-9a-fA-F]{64}$/.test(password)) return "networkKey";
  return /^[\x20-\x7e]{8,63}$/.test(password) ? "passPhrase" : null;
}

// Characters XML 1.0 has no place for, even escaped.
const XML_INVALID = /[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
const XML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export function xmlText(text: string): string {
  return text.replace(XML_INVALID, "").replace(/[&<>"']/g, (char) => XML_ESCAPES[char]!);
}

/** The profile name Windows would give the network: its SSID as text, or in hex when none of it is. */
export function profileName(ssid: Uint8Array): string {
  return new TextDecoder().decode(ssid).replace(XML_INVALID, "") || hexOf(ssid).toUpperCase();
}

function sharedKey(security: "wpa2" | "wpa3", password: string): string {
  return `<sharedKey><keyType>${keyType(security, password)}</keyType><protected>false</protected><keyMaterial>${xmlText(password)}</keyMaterial></sharedKey>`;
}

/**
 * A WLAN profile for an open, WPA2-Personal or WPA3-Personal network. The SSID goes in hex (which
 * Windows matches) and as text; WPA3 allows WPA2 transition mode, as Windows' own profiles do.
 */
export function profileXml(ssid: Uint8Array, security: WifiSecurity, password = "", cipher = 4): string {
  const name = xmlText(profileName(ssid));
  const authentication = { open: "open", wpa2: "WPA2PSK", wpa3: "WPA3SAE" }[security];
  const encryption = security === "open" ? "none" : cipher === 2 /* TKIP */ ? "TKIP" : "AES";
  const transition = security === "wpa3" ? '<transitionMode xmlns="http://www.microsoft.com/networking/WLAN/profile/v4">true</transitionMode>' : "";
  return (
    '<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">' +
    `<name>${name}</name><SSIDConfig><SSID><hex>${hexOf(ssid).toUpperCase()}</hex><name>${name}</name></SSID></SSIDConfig>` +
    "<connectionType>ESS</connectionType><connectionMode>auto</connectionMode><MSM><security>" +
    `<authEncryption><authentication>${authentication}</authentication><encryption>${encryption}</encryption><useOneX>false</useOneX>${transition}</authEncryption>` +
    `${security === "open" ? "" : sharedKey(security, password)}</security></MSM></WLANProfile>`
  );
}

/** A saved profile with only its key replaced; null unless it holds exactly one sharedKey and the password fits. */
export function withKey(xml: string, security: "wpa2" | "wpa3", password: string): string | null {
  if (!keyType(security, password) || xml.match(/<sharedKey>/g)?.length !== 1) return null;
  // A replacer function: a "$&" in the password stays as typed.
  return xml.replace(/<sharedKey>[\s\S]*?<\/sharedKey>/, () => sharedKey(security, password));
}

const ERROR_ACCESS_DENIED = 5;
const ERROR_NDIS_DOT11_POWER_STATE_INVALID = 0x80342002;
export type WifiStatus = "ok" | "off" | "location" | "noAdapter" | "failed";

/**
 * What the interfaces' answers (Win32 errors) add up to: one that answered is enough; since Windows 11
 * 24H2 the list and scans are "access denied" to apps the user has not let use location; a radio
 * turned off answers ERROR_NDIS_DOT11_POWER_STATE_INVALID.
 */
export function wifiStatus(errors: number[]): WifiStatus {
  if (!errors.length) return "noAdapter";
  if (errors.includes(0)) return "ok";
  if (errors.includes(ERROR_ACCESS_DENIED)) return "location";
  return errors.every((error) => error >>> 0 === ERROR_NDIS_DOT11_POWER_STATE_INVALID) ? "off" : "failed";
}

/** What every interface sees (WlanGetAvailableNetworkList, the WLAN service's latest scan). */
export async function readWifiNetworks(): Promise<{ status: WifiStatus; entries: WifiEntry[] }> {
  const found = await wlanInterfaces();
  if (!found?.interfaces.length) return { status: "noAdapter", entries: [] };
  const W = wlanQueries();
  const entries: WifiEntry[] = [];
  const errors: number[] = [];
  for (const { guid } of found.interfaces) {
    const out = new BigUint64Array(1);
    const error = await W.WlanGetAvailableNetworkList(found.handle, guid, 0, null, out);
    errors.push(error);
    if (error !== 0 || !out[0]) continue;
    const list = Number(out[0]);
    try {
      entries.push(...parseNetworkList(new Uint8Array(toArrayBuffer(list, 0, 8 + read.u32(list, 0) * ENTRY)), guid));
    } finally {
      await W.WlanFreeMemory(list);
    }
  }
  return { status: wifiStatus(errors), entries };
}

/** Asks every interface for a scan (WlanScan); each ends with ACM scan_complete or scan_fail. Returns the interfaces (hex GUIDs) scanning. */
export async function scanWifi(): Promise<{ status: WifiStatus; scanning: string[] }> {
  const found = await wlanInterfaces();
  if (!found?.interfaces.length) return { status: "noAdapter", scanning: [] };
  const scanning: string[] = [];
  const errors: number[] = [];
  for (const { guid } of found.interfaces) {
    const error = await wlanQueries().WlanScan(found.handle, guid, null, null, null);
    errors.push(error);
    if (error === 0) scanning.push(hexOf(guid));
  }
  return { status: wifiStatus(errors), scanning };
}

const ACM = 0x8;
export const ACM_SCAN_COMPLETE = 7;
export const ACM_SCAN_FAIL = 8;
const ACM_CONNECTION_START = 9;
const ACM_CONNECTION_COMPLETE = 10;
export const ACM_INTERFACE_ARRIVAL = 13;
export const ACM_INTERFACE_REMOVAL = 14;
const WLAN_PROFILE_GROUP_POLICY = 1;
const WLAN_PROFILE_USER = 2;
/** A connection attempt ends with ACM connection_complete; a WLAN service stopped meanwhile sends nothing, so the wait ends here. */
const CONNECT_MS = 60_000;
/** The failure's event reaches the log through ETW's buffers, flushed about once a second. */
const REASON_MS = 3000;

/** WLAN reason codes that mean the key is missing or wrong (wlanapi.h). */
export const PASSWORD_REASONS = new Set([
  0x2800d, // KEY_MISMATCH
  0x38004, // PRE_SECURITY_FAILURE (WPA3's SAE exchange)
  0x38006, // SECURITY_FAILURE
  0x38007, // SECURITY_TIMEOUT
  0x40003, // MSMSEC_PROFILE_KEY_LENGTH
  0x40004, // MSMSEC_PROFILE_PSK_LENGTH
  0x40016, // MSMSEC_PROFILE_PASSPHRASE_CHAR
  0x40017, // MSMSEC_PROFILE_KEYMATERIAL_CHAR
  0x4001d, // MSMSEC_PROFILE_KEY_UNMAPPED_CHAR
  0x48001, // MSMSEC_UI_REQUEST_FAILURE (a key was needed)
  0x48005, // MSMSEC_KEY_SUCCESS_TIMEOUT (the 4-way handshake never finished)
  0x48012, // MSMSEC_KEY_FORMAT
  0x48014, // MSMSEC_PSK_MISMATCH_SUSPECTED
]);

const kernel32 = dlopen("kernel32.dll", {
  CreateEventW: { args: ["ptr", "i32", "i32", "ptr"], returns: "ptr" },
  CloseHandle: { args: ["ptr"], returns: "i32" },
});
const waits = worker(() => openPluginLibrary("kernel32.dll", { WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32", async: true } }, "windows-bar").symbols);
const eventLog = worker(
  () =>
    openPluginLibrary(
      "wevtapi.dll",
      {
        EvtSubscribe: { args: ["ptr", "ptr", "buffer", "buffer", "ptr", "ptr", "ptr", "u32"], returns: "ptr", async: true },
        EvtNext: { args: ["ptr", "u32", "buffer", "u32", "u32", "buffer"], returns: "i32", async: true },
        EvtRender: { args: ["ptr", "ptr", "u32", "u32", "buffer", "buffer", "buffer"], returns: "i32", async: true },
        EvtClose: { args: ["ptr"], returns: "i32", async: true },
      },
      "windows-bar",
    ).symbols,
);

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * The event ID, SSID and ReasonCode of a WLAN AutoConfig event as EvtRender writes its XML: 8002
 * ("failed to connect", decimal) or 11006 ("security failed", hex).
 */
export function parseFailure(xml: string): { event: number; ssid: string; reason: number } | null {
  const data = (name: string) => xml.match(new RegExp(`<Data Name=['"]${name}['"]>([^<]*)</Data>`))?.[1];
  const event = Number(xml.match(/<EventID[^>]*>(\d+)<\/EventID>/)?.[1]);
  const ssid = data("SSID");
  const reason = Number(data("ReasonCode"));
  if (ssid === undefined || !Number.isInteger(reason) || !Number.isInteger(event)) return null;
  return { event, ssid: ssid.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => XML_ENTITIES[entity]!), reason };
}

export const CONNECT_FAILED_EVENT = 8002;
export const SECURITY_FAILED_EVENT = 11006;

/**
 * A failed attempt's reason: a wrong key shows only in its security failures (a WPA2 handshake
 * that timed out is 0x48005 there, while the attempt itself ends as "network not available"), so
 * one of those that means a wrong key wins over the attempt's own; null when neither came.
 */
export function attemptReason(security: number[], attempt: number | null): number | null {
  return security.find((reason) => PASSWORD_REASONS.has(reason)) ?? attempt;
}

/**
 * WLAN AutoConfig's failed connections and security failures (events 8002 and 11006 of its
 * Operational log, which interactive users may read), from now on (EvtSubscribeToFutureEvents; 2
 * starts at the oldest). The notification that ends an attempt carries its reason code behind a
 * pointer freed before a threadsafe callback runs; the log keeps it. next() waits up to `ms` for
 * the next failed attempt on `ssid` and returns its reason code (attemptReason).
 */
export async function wlanFailures(flags = 1): Promise<{ next: (ssid: string, ms: number) => Promise<number | null>; close: () => void }> {
  const signal = kernel32.symbols.CreateEventW(null, 0, 0, null) as Pointer | null;
  const E = eventLog();
  const query = `*[System[(EventID=${CONNECT_FAILED_EVENT} or EventID=${SECURITY_FAILED_EVENT})]]`;
  const subscription = signal ? await E.EvtSubscribe(null, signal, utf16z("Microsoft-Windows-WLAN-AutoConfig/Operational"), utf16z(query), null, null, null, flags) : 0n;
  const event = new BigUint64Array(1);
  const returned = new Uint32Array(1);
  const xml = new Uint8Array(1 << 16);
  const used = new Uint32Array(1);
  const properties = new Uint32Array(1);
  return {
    async next(ssid, ms) {
      if (!subscription) return null;
      const end = Date.now() + ms;
      const security: number[] = [];
      for (;;) {
        while (await E.EvtNext(subscription, 1, event, 0, 0, returned)) {
          const rendered = await E.EvtRender(null, event[0]!, 1 /* EvtRenderEventXml */, xml.length, xml, used, properties);
          await E.EvtClose(event[0]!);
          const failure = rendered ? parseFailure(Buffer.from(xml.buffer, 0, used[0]!).toString("utf16le")) : null;
          if (failure?.ssid !== ssid) continue;
          if (failure.event === CONNECT_FAILED_EVENT) return attemptReason(security, failure.reason);
          security.push(failure.reason);
        }
        const left = end - Date.now();
        if (left <= 0 || (await waits().WaitForSingleObject(signal, left)) !== 0 /* WAIT_OBJECT_0 */) return attemptReason(security, null);
      }
    },
    close() {
      const closing = subscription ? E.EvtClose(subscription) : Promise.resolve(0);
      closing.finally(() => signal && kernel32.symbols.CloseHandle(signal)).catch((error) => console.error("[radios]", error));
    },
  };
}

export type JoinResult = "ok" | "password" | "wrongPassword" | "badPassword" | "failed" | "enterprise" | "unsupported" | "location" | "notFound" | "noAdapter";

// WLAN_INTERFACE_STATE associating, discovering, authenticating: an attempt under way.
const ATTEMPTING = new Set([5, 6, 7]);

/**
 * Whether a join succeeded by the interface's connection (wlanConnection): connected to that SSID,
 * and when a typed key is to be proven (`own`), by the attempt that carried it: its connection mode
 * and profile. Windows connecting a saved profile on its own meanwhile (mode auto) proves no key;
 * without one, being connected to the network is the success whoever started it.
 */
export function joined(connection: { state: number; mode: number; profile: string; ssid: Uint8Array } | null, hex: string, own: { mode: number; profile: string } | null): boolean {
  if (connection?.state !== 1 || hexOf(connection.ssid) !== hex) return false;
  return !own || (connection.mode === own.mode && connection.profile === own.profile);
}

/**
 * WlanConnect with a profile's name (`mode` 0) or a temporary profile's XML (1), then waits for the
 * attempt's ACM connection_complete: "ok" when joined (a `keyed` attempt's own connection), else the
 * failure's reason code decides between a wrong key and any other failure. An attempt of Windows'
 * own that ends while the interface is already on the next one (ours) is not ours to report: the
 * wait goes on.
 */
async function connect(handle: number, entry: WifiEntry, mode: 0 | 1, profile: string, keyed: boolean): Promise<JoinResult> {
  const failures = await wlanFailures();
  const iface = hexOf(entry.guid);
  let started = false;
  let ends = 0;
  let removed = false;
  let timedOut = false;
  let wake = () => {};
  const notifications = watchWlanNotifications(({ source, code, guid }) => {
    if (source !== ACM || hexOf(guid) !== iface) return;
    if (code === ACM_CONNECTION_START) started = true;
    else if (code === ACM_CONNECTION_COMPLETE && started) ends++;
    else if (code === ACM_INTERFACE_REMOVAL) removed = true;
    else return;
    wake();
  });
  const timer = setTimeout(() => {
    timedOut = true;
    wake();
  }, CONNECT_MS);
  const text = utf16z(profile);
  try {
    if (!(await notifications.ready)) return "failed";
    const parameters = new Uint8Array(40);
    const view = new DataView(parameters.buffer);
    // WLAN_CONNECTION_PARAMETERS: mode, profile (name or XML), SSID, BSSIDs, BSS type, flags.
    view.setUint32(0, mode, true);
    view.setBigUint64(8, BigInt(ptr(text)), true);
    view.setUint32(32, 1 /* dot11_BSS_type_infrastructure */, true);
    if ((await wlanQueries().WlanConnect(handle, entry.guid, parameters, null)) !== 0) return "failed";
    for (let seen = 0; !removed && !timedOut; ) {
      if (ends === seen) {
        await new Promise<void>((resolve) => (wake = resolve));
        continue;
      }
      seen = ends;
      const state = (await wlanInterfaces())?.interfaces.find((item) => hexOf(item.guid) === iface)?.state;
      if (state === undefined || !ATTEMPTING.has(state)) break;
    }
    const connection = await wlanConnection(handle, entry.guid);
    if (joined(connection, entry.hex, keyed ? { mode, profile: profileName(Buffer.from(entry.hex, "hex")) } : null)) return "ok";
    const reason = await failures.next(entry.ssid, REASON_MS);
    return reason !== null && PASSWORD_REASONS.has(reason) ? "wrongPassword" : "failed";
  } finally {
    clearTimeout(timer);
    text.fill(0);
    notifications.close();
    failures.close();
  }
}

/** Writes the new key into a saved profile once it connected, leaving the rest of it as it was. */
async function updateKey(handle: number, guid: Uint8Array, profile: string, security: "wpa2" | "wpa3", password: string) {
  const W = wlanQueries();
  const out = new BigUint64Array(1);
  const flags = new Uint32Array(1);
  if ((await W.WlanGetProfile(handle, guid, utf16z(profile), null, out, flags, null)) !== 0 || !out[0]) return;
  let saved: string;
  try {
    saved = wide(Number(out[0]), 1 << 16);
  } finally {
    await W.WlanFreeMemory(Number(out[0]));
  }
  const changed = flags[0]! & WLAN_PROFILE_GROUP_POLICY ? null : withKey(saved, security, password);
  if (!changed) return;
  const text = utf16z(changed);
  try {
    await W.WlanSetProfile(handle, guid, flags[0]! & WLAN_PROFILE_USER, text, null, 1, null, new Uint32Array(1));
  } finally {
    text.fill(0);
  }
}

/**
 * Connects to the network named `ssid`, as quick settings does. A saved network connects with its
 * profile. A password (or a new open network) is tried in a temporary profile, so nothing is saved
 * until it connected: then a new network's profile is added, or the new key written into the saved
 * one. The password is never kept: the buffers that carried it are zeroed.
 */
export async function joinWifi(ssid: string, password?: string): Promise<JoinResult> {
  const { status, entries } = await readWifiNetworks();
  if (status === "location" || status === "noAdapter") return status;
  const handle = await wlanHandle();
  const sightings = entries.filter((entry) => entry.ssid === ssid).sort((a, b) => Number(!!b.profile) - Number(!!a.profile) || b.signal - a.signal);
  const entry = sightings[0];
  if (!entry || !handle) return "notFound";
  if (entry.connected && !password) return "ok";
  if (entry.profile && !password) return connect(handle, entry, 0, entry.profile, false);
  const security = wifiSecurity(entry.auth, entry.cipher);
  if (security === "enterprise" || security === "unsupported") return security;
  if (security !== "open" && !password) return "password";
  if (security !== "open" && !keyType(security, password!)) return "badPassword";
  const xml = profileXml(Buffer.from(entry.hex, "hex"), security, password, entry.cipher);
  const result = await connect(handle, entry, 1, xml, security !== "open");
  if (result !== "ok") return result;
  if (entry.profile) {
    if (security !== "open") await updateKey(handle, entry.guid, entry.profile, security, password!);
    return result;
  }
  const text = utf16z(xml);
  try {
    // Never over a profile of that name (ERROR_ALREADY_EXISTS): it is left as it is.
    await wlanQueries().WlanSetProfile(handle, entry.guid, 0, text, null, 0, null, new Uint32Array(1));
  } finally {
    text.fill(0);
  }
  return result;
}

/** Disconnects every connected interface (WlanDisconnect); Windows then leaves that network until asked again. */
export async function disconnectWifi(): Promise<boolean> {
  const found = await wlanInterfaces();
  const connected = found?.interfaces.filter((item) => item.state === 1) ?? [];
  let ok = connected.length > 0;
  for (const { guid } of connected) ok = (await wlanQueries().WlanDisconnect(found!.handle, guid, null)) === 0 && ok;
  return ok;
}

/** Deletes the saved profiles of `ssid` (WlanDeleteProfile): those the list names, else the one named after it. */
export async function forgetWifi(ssid: string): Promise<boolean> {
  const found = await wlanInterfaces();
  if (!found) return false;
  const { entries } = await readWifiNetworks();
  const profiles = new Map<string, { guid: Uint8Array; profile: string }>();
  for (const entry of entries) if (entry.ssid === ssid && entry.profile) profiles.set(`${hexOf(entry.guid)}:${entry.profile}`, entry);
  if (!profiles.size) for (const { guid } of found.interfaces) profiles.set(hexOf(guid), { guid, profile: ssid });
  let forgotten = false;
  for (const { guid, profile } of profiles.values()) if ((await wlanQueries().WlanDeleteProfile(found.handle, guid, utf16z(profile), null)) === 0) forgotten = true;
  return forgotten;
}

// ---------- Bluetooth devices (DevQuery) ----------

export type DeviceKind = "audio" | "keyboard" | "mouse" | "gamepad" | "phone" | "computer" | "other";

export interface BluetoothDevice {
  /** The device's container ID: one physical device, whether paired over Bluetooth, LE or both. */
  id: string;
  name: string;
  connected: boolean;
  kind: DeviceKind;
  /** 0..100, while connected, when the device reports it. */
  battery?: number;
}

/** A paired association endpoint (System.Devices.Aep.*): one per protocol a device was paired over. */
export interface PairedEndpoint {
  name: string;
  connected: boolean;
  container: string;
  le: boolean;
  /** Bluetooth Class of Device, major and minor classes. */
  major?: number;
  minor?: number;
  /** Bluetooth LE GAP appearance. */
  appearance?: number;
}

/** The icon quick settings would pick: the Class of Device first, then the LE appearance (category << 6 | subcategory). */
export function deviceKind(major?: number, minor?: number, appearance?: number): DeviceKind {
  if (major === 4) return "audio";
  if (major === 2) return "phone";
  if (major === 1) return "computer";
  if (major === 5 && minor !== undefined) {
    if (minor & 0x10) return "keyboard";
    if (minor & 0x20) return "mouse";
    if ((minor & 0x0f) === 1 || (minor & 0x0f) === 2) return "gamepad";
  }
  if (appearance !== undefined) {
    const category = appearance >> 6;
    const sub = appearance & 0x3f;
    if (category === 0x001) return "phone";
    if (category === 0x002) return "computer";
    if (category === 0x00f) return sub === 1 ? "keyboard" : sub === 2 ? "mouse" : sub === 3 || sub === 4 ? "gamepad" : "other";
    // Audio sink, audio source, wearable audio device, hearing aid.
    if (category === 0x021 || category === 0x022 || category === 0x025 || category === 0x029) return "audio";
  }
  return "other";
}

/** One row per physical device (its container): a dual-mode device pairs over Bluetooth and LE. Connected first, then by name. */
export function mergeDevices(endpoints: PairedEndpoint[], batteries: Map<string, number>): BluetoothDevice[] {
  const groups = new Map<string, PairedEndpoint[]>();
  for (const endpoint of endpoints) groups.set(endpoint.container, [...(groups.get(endpoint.container) ?? []), endpoint]);
  const devices = [...groups].map(([id, group]): BluetoothDevice => {
    const classic = group.find((endpoint) => !endpoint.le);
    const le = group.find((endpoint) => endpoint.le);
    const connected = group.some((endpoint) => endpoint.connected);
    const device: BluetoothDevice = {
      id,
      name: (classic?.name || le?.name || "").trim(),
      connected,
      kind: deviceKind(classic?.major, classic?.minor, le?.appearance),
    };
    const battery = batteries.get(id);
    if (connected && battery !== undefined) device.battery = battery;
    return device;
  });
  return devices.sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
}

const devQuery = worker(
  () =>
    openPluginLibrary(
      "cfgmgr32.dll",
      {
        DevGetObjects: { args: ["u32", "u32", "u32", "buffer", "u32", "buffer", "buffer", "buffer"], returns: "i32", async: true },
        DevFreeObjects: { args: ["u32", "ptr"], returns: "void", async: true },
        DevCreateObjectQuery: { args: ["u32", "u32", "u32", "buffer", "u32", "buffer", "ptr", "ptr", "buffer"], returns: "i32", async: true },
        DevCloseObjectQuery: { args: ["ptr"], returns: "void", async: true },
      },
      "windows-bar",
    ).symbols,
);

interface PropertyKey {
  fmtid: string;
  pid: number;
}
const key = (fmtid: string, pid: number): PropertyKey => ({ fmtid, pid });
const ITEM_NAME = key("{B725F130-47EF-101A-A5F1-02608C9EEBAC}", 10);
const AEP_CONNECTED = key("{A35996AB-11CF-4935-8B61-A6761081ECDF}", 7);
const AEP_PAIRED = key("{A35996AB-11CF-4935-8B61-A6761081ECDF}", 16);
const AEP_CONTAINER = key("{E7C3FB29-CAA7-4F47-8C8B-BE59B330D4C5}", 2);
const AEP_PROTOCOL = key("{3B2CE006-5E61-4FDE-BAB8-9B8AAC9B26DF}", 5);
const COD_MAJOR = key("{5FBD34CD-561A-412E-BA98-478A6B0FEF1D}", 2);
const COD_MINOR = key("{5FBD34CD-561A-412E-BA98-478A6B0FEF1D}", 3);
const LE_APPEARANCE = key("{995EF0B0-7EB3-4A8B-B9CE-068BB3F4AF69}", 1);
const DEVICE_CONTAINER = key("{8C7ED206-3F8A-4827-B3AB-AE9E1FAEFC6C}", 2);
const DEVICE_PRESENT = key("{540B947E-8B40-45BC-A8A2-6A0B894CBDA2}", 5);
// The battery level Settings shows (a byte), set by the Bluetooth stack on the device's nodes; undocumented.
const BLUETOOTH_BATTERY = key("{104EA319-6EE2-4701-BD47-8DDBF425BBE5}", 2);
const ISSUE_INQUIRY = key("{9744311E-7951-4B2E-B6F0-ECB293CAC119}", 1);
const INTERFACE_CLASS = key("{026E516E-B814-414B-83CD-856D6FEF4822}", 4);
const INTERFACE_ENABLED = key("{026E516E-B814-414B-83CD-856D6FEF4822}", 3);
const BLUETOOTH_PROTOCOL = "{E0CBF06C-CD8B-4647-BB8A-263B43F0F974}";
const BLUETOOTH_LE_PROTOCOL = "{BB7BB05E-5972-42B5-94FC-76EAA7084D49}";
const KSCATEGORY_AUDIO = "{6994AD04-93EF-11D0-A3CC-00A0C9223196}";
const DEV_OBJECT_INTERFACE = 1;
const DEV_OBJECT_DEVICE = 3;
const DEV_OBJECT_AEP = 5;
const OPERATOR_EXISTS = 0x1;
const OPERATOR_EQUALS = 0x2;
const OPERATOR_AND_OPEN = 0x100000;
const OPERATOR_AND_CLOSE = 0x200000;
const OPERATOR_OR_OPEN = 0x300000;
const OPERATOR_OR_CLOSE = 0x400000;
const TYPE_GUID = 0x0d;
const TYPE_BOOLEAN = 0x11;
const TRUE = new Uint8Array([0xff]);
const FALSE = new Uint8Array([0]);

const keyName = ({ fmtid, pid }: PropertyKey) => `${fmtid}/${pid}`;

/** DEVPROPCOMPKEY[]: the key (GUID, pid), the system store (0), no locale; 32 bytes each. */
function compKeys(keys: PropertyKey[]): Uint8Array {
  const bytes = new Uint8Array(keys.length * 32);
  const view = new DataView(bytes.buffer);
  keys.forEach(({ fmtid, pid }, i) => {
    bytes.set(guidBytes(fmtid), i * 32);
    view.setUint32(i * 32 + 16, pid, true);
  });
  return bytes;
}

interface Filter {
  bytes: Uint8Array;
  count: number;
  /** The values the expressions point at, kept alive with them. */
  values: Uint8Array[];
}

/** DEVPROP_FILTER_EXPRESSION[]: the operator, then a DEVPROPERTY (compound key, type, size, value pointer); 56 bytes each. */
function filter(expressions: { op: number; key?: PropertyKey; type?: number; value?: Uint8Array }[]): Filter {
  const bytes = new Uint8Array(expressions.length * 56);
  const view = new DataView(bytes.buffer);
  const values: Uint8Array[] = [];
  expressions.forEach(({ op, key, type, value }, i) => {
    const at = i * 56;
    view.setUint32(at, op, true);
    if (key) {
      bytes.set(guidBytes(key.fmtid), at + 8);
      view.setUint32(at + 24, key.pid, true);
    }
    view.setUint32(at + 40, type ?? 0, true);
    if (value) {
      values.push(value);
      view.setUint32(at + 44, value.length, true);
      view.setBigUint64(at + 48, BigInt(ptr(value)), true);
    }
  });
  return { bytes, count: expressions.length, values };
}

type Value = string | number | boolean | undefined;

/** A DEVPROPERTY's value by its DEVPROPTYPE: strings, GUIDs, booleans and integers. */
function propertyValue(type: number, buffer: Pointer | null, size: number): Value {
  if (!buffer || !size) return undefined;
  const bytes = new Uint8Array(toArrayBuffer(buffer, 0, size));
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  switch (type) {
    case 0x12 /* STRING */:
      return Buffer.from(bytes).toString("utf16le").replace(/\0+$/, "");
    case TYPE_GUID:
      return size >= 16 ? guidText(bytes) : undefined;
    case TYPE_BOOLEAN:
      return bytes[0] !== 0;
    case 0x02 /* SBYTE */:
      return view.getInt8(0);
    case 0x03 /* BYTE */:
      return bytes[0];
    case 0x04 /* INT16 */:
      return view.getInt16(0, true);
    case 0x05 /* UINT16 */:
      return view.getUint16(0, true);
    case 0x06 /* INT32 */:
      return view.getInt32(0, true);
    case 0x07 /* UINT32 */:
      return view.getUint32(0, true);
  }
  return undefined;
}

/**
 * DevGetObjects: the objects of `type` the filter matches, with the properties asked for. DEV_OBJECT
 * (32 bytes): its ID at 8, property count at 16, DEVPROPERTY array (48 bytes each: key, type at 32,
 * size at 36, buffer at 40) at 24. Null when the query failed.
 */
async function devObjects(type: number, keys: Uint8Array, count: number, where: Filter): Promise<{ id: string; values: Map<string, Value> }[] | null> {
  const D = devQuery();
  const found = new Uint32Array(1);
  const out = new BigUint64Array(1);
  if ((await D.DevGetObjects(type, 0, count, keys, where.count, where.bytes, found, out)) < 0) return null;
  if (!out[0]) return [];
  const objects = Number(out[0]);
  try {
    const result: { id: string; values: Map<string, Value> }[] = [];
    for (let i = 0; i < found[0]!; i++) {
      const object = objects + i * 32;
      const values = new Map<string, Value>();
      const properties = read.ptr(object, 24) as Pointer | null;
      for (let j = 0; properties && j < read.u32(object, 16); j++) {
        const property = properties + j * 48;
        const id = keyName({ fmtid: guidText(new Uint8Array(toArrayBuffer(property, 0, 16))), pid: read.u32(property, 16) });
        values.set(id, propertyValue(read.u32(property, 32), read.ptr(property, 40) as Pointer | null, read.u32(property, 36)));
      }
      result.push({ id: wide(read.ptr(object, 8) as Pointer, 1024), values });
    }
    return result;
  } finally {
    await D.DevFreeObjects(found[0]!, objects);
  }
}

const ENDPOINT_KEYS = [ITEM_NAME, AEP_CONNECTED, AEP_CONTAINER, AEP_PROTOCOL, COD_MAJOR, COD_MINOR, LE_APPEARANCE];
const ENDPOINT_KEY_BYTES = compKeys(ENDPOINT_KEYS);
/**
 * Paired, over Bluetooth or Bluetooth LE: what Settings' Bluetooth page lists. DevQuery takes an OR
 * group only inside an explicit AND group (E_INVALIDARG otherwise). With the radio on, a Bluetooth
 * AEP query also inquires for unpaired devices, about 30 s, unless it holds the term
 * System.Devices.Aep.Bluetooth.IssueInquiry false, as BluetoothDevice.GetDeviceSelectorFromPairingState(true)'s
 * selector does (no object has that property: only IsPaired matches).
 */
export const PAIRED = filter([
  { op: OPERATOR_AND_OPEN },
  { op: OPERATOR_OR_OPEN },
  { op: OPERATOR_EQUALS, key: AEP_PAIRED, type: TYPE_BOOLEAN, value: TRUE },
  { op: OPERATOR_EQUALS, key: ISSUE_INQUIRY, type: TYPE_BOOLEAN, value: FALSE },
  { op: OPERATOR_OR_CLOSE },
  { op: OPERATOR_OR_OPEN },
  { op: OPERATOR_EQUALS, key: AEP_PROTOCOL, type: TYPE_GUID, value: guidBytes(BLUETOOTH_PROTOCOL) },
  { op: OPERATOR_EQUALS, key: AEP_PROTOCOL, type: TYPE_GUID, value: guidBytes(BLUETOOTH_LE_PROTOCOL) },
  { op: OPERATOR_OR_CLOSE },
  { op: OPERATOR_AND_CLOSE },
]);
const BATTERY_KEYS = [DEVICE_CONTAINER, DEVICE_PRESENT, BLUETOOTH_BATTERY];
const BATTERY_KEY_BYTES = compKeys(BATTERY_KEYS);
const HAS_BATTERY = filter([{ op: OPERATOR_EXISTS, key: BLUETOOTH_BATTERY }]);

const numberOr = (value: Value) => (typeof value === "number" ? value : undefined);

/** The paired Bluetooth devices, with the battery level of those connected; null when DevQuery failed. */
export async function readDevices(): Promise<BluetoothDevice[] | null> {
  const endpoints = await devObjects(DEV_OBJECT_AEP, ENDPOINT_KEY_BYTES, ENDPOINT_KEYS.length, PAIRED);
  if (!endpoints) return null;
  const nodes = (await devObjects(DEV_OBJECT_DEVICE, BATTERY_KEY_BYTES, BATTERY_KEYS.length, HAS_BATTERY)) ?? [];
  const batteries = new Map<string, number>();
  // A node of a device that is not there keeps its last level: a present node's wins.
  for (const present of [false, true])
    for (const { values } of nodes) {
      const container = values.get(keyName(DEVICE_CONTAINER));
      const level = numberOr(values.get(keyName(BLUETOOTH_BATTERY)));
      if (typeof container === "string" && level !== undefined && level <= 100 && !!values.get(keyName(DEVICE_PRESENT)) === present) batteries.set(container, level);
    }
  const paired = endpoints.map(({ id, values }): PairedEndpoint => {
    const container = values.get(keyName(AEP_CONTAINER));
    return {
      name: String(values.get(keyName(ITEM_NAME)) ?? ""),
      connected: values.get(keyName(AEP_CONNECTED)) === true,
      container: typeof container === "string" ? container : id,
      le: values.get(keyName(AEP_PROTOCOL)) === BLUETOOTH_LE_PROTOCOL,
      major: numberOr(values.get(keyName(COD_MAJOR))),
      minor: numberOr(values.get(keyName(COD_MINOR))),
      appearance: numberOr(values.get(keyName(LE_APPEARANCE))),
    };
  });
  return mergeDevices(paired, batteries);
}

/**
 * Whether a DevQuery callback's DEV_QUERY_RESULT_ACTION_DATA (its first 16 bytes: the action, then
 * the union, 8-aligned) says the query stopped by itself: a state change to Aborted.
 */
export function queryAborted(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getUint32(0, true) === 0 /* DevQueryResultStateChange */ && view.getUint32(8, true) === 2 /* DevQueryStateAborted */;
}

/**
 * Calls `onChange` (a burst per change) when a paired device connects, disconnects, is renamed,
 * paired or removed, or its battery level changes: two DevCreateObjectQuery queries kept updated
 * (DevQueryFlagUpdateResults), whose callbacks run on pool threads; `onEnd` once Windows aborted
 * one of them. Returns the release function.
 */
export function watchDevices(onChange: () => void, onEnd?: () => void): () => void {
  const D = devQuery();
  // (hDevQuery, pContext, pActionData)
  const changed = threadsafeCallback((_query: bigint, _context: bigint, data: Uint8Array | null) => (data && queryAborted(data) ? onEnd?.() : onChange()), {
    args: ["ptr", "ptr", "ptr"],
    copy: { arg: 2, bytes: 16 },
  });
  const handles: bigint[] = [];
  let closed = false;
  const open = async (type: number, keys: Uint8Array, count: number, where: Filter) => {
    const out = new BigUint64Array(1);
    if ((await D.DevCreateObjectQuery(type, 1 /* DevQueryFlagUpdateResults */, count, keys, where.count, where.bytes, changed.pointer, null, out)) < 0 || !out[0]) return;
    if (closed) await D.DevCloseObjectQuery(out[0]);
    else handles.push(out[0]);
  };
  const opened = Promise.all([open(DEV_OBJECT_AEP, ENDPOINT_KEY_BYTES, ENDPOINT_KEYS.length, PAIRED), open(DEV_OBJECT_DEVICE, BATTERY_KEY_BYTES, BATTERY_KEYS.length, HAS_BATTERY)]).catch((error) =>
    console.error("[bluetooth]", error),
  );
  return () => {
    if (closed) return;
    closed = true;
    changed.close();
    opened.then(() => Promise.all(handles.splice(0).map((handle) => D.DevCloseObjectQuery(handle)))).catch((error) => console.error("[bluetooth]", error));
  };
}

const ks = worker(
  () =>
    openPluginLibrary(
      "kernel32.dll",
      {
        CreateFileW: { args: ["buffer", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr", async: true },
        DeviceIoControl: { args: ["ptr", "u32", "buffer", "u32", "ptr", "u32", "buffer", "ptr"], returns: "i32", async: true },
        GetLastError: { args: [], returns: "u32", async: true },
        CloseHandle: { args: ["ptr"], returns: "i32", async: true },
      },
      "windows-bar",
    ).symbols,
);

const KSPROPSETID_BtAudio = guidBytes("{7FA06C40-B8F6-4C7E-8556-E8C33A12E54D}");
const IOCTL_KS_PROPERTY = 0x2f0003;
const INVALID_HANDLE = 0xffffffffffffffffn;
// ERROR_INVALID_FUNCTION, ERROR_NOT_FOUND, ERROR_SET_NOT_FOUND: the filter has no such property.
const NOT_SUPPORTED = new Set([1, 1168, 1170]);

const AUDIO_FILTER_KEYS = compKeys([INTERFACE_ENABLED]);

/**
 * The device's audio filters (KSCATEGORY_AUDIO interfaces in its container: Bluetooth audio's A2DP
 * and hands-free ones), and whether each is enabled: none is while the Bluetooth radio is off.
 */
async function audioFilters(container: string): Promise<{ path: string; enabled: boolean }[]> {
  const where = filter([
    { op: OPERATOR_EQUALS, key: INTERFACE_CLASS, type: TYPE_GUID, value: guidBytes(KSCATEGORY_AUDIO) },
    { op: OPERATOR_EQUALS, key: DEVICE_CONTAINER, type: TYPE_GUID, value: guidBytes(container) },
  ]);
  return ((await devObjects(DEV_OBJECT_INTERFACE, AUDIO_FILTER_KEYS, 1, where)) ?? []).map(({ id, values }) => ({ path: id, enabled: values.get(keyName(INTERFACE_ENABLED)) === true }));
}

/** KSPROPERTY_ONESHOT_RECONNECT (0) or _DISCONNECT (1) of KSPROPSETID_BtAudio on one filter: 0, or the Win32 error. */
async function oneShot(path: string, id: 0 | 1): Promise<number> {
  const K = ks();
  const handle = await K.CreateFileW(utf16z(path), 0xc0000000 /* GENERIC_READ | GENERIC_WRITE */, 3 /* FILE_SHARE_READ | WRITE */, null, 3 /* OPEN_EXISTING */, 0, null);
  if (!handle || handle === INVALID_HANDLE) return K.GetLastError();
  try {
    // KSPROPERTY: the set's GUID, the property, KSPROPERTY_TYPE_GET.
    const property = new Uint8Array(24);
    property.set(KSPROPSETID_BtAudio);
    new DataView(property.buffer).setUint32(16, id, true);
    new DataView(property.buffer).setUint32(20, 1, true);
    const done = K.DeviceIoControl(handle, IOCTL_KS_PROPERTY, property, 24, null, 0, new Uint32Array(1), null);
    // Queued right behind it on the same thread, so nothing else runs between them.
    const error = K.GetLastError();
    return (await done) ? 0 : await error;
  } finally {
    await K.CloseHandle(handle);
  }
}

const GUID = /^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/i;

/**
 * How long a request may take to show in the device's own state. For a connect request Windows
 * pages the device once: out of range, that page ended 5.2 s after the request (measured on two
 * absent devices; no second page followed), and a device that answers it is connected before then.
 * The rest leaves the change notification time to arrive.
 */
const DEVICE_ANSWER_MS = 6000;

export interface DeviceFollow {
  /** Follows the device and the Bluetooth radio: `changed` after each change, `ended` once the watch stops by itself. Returns its close. */
  watch(changed: () => void, ended: () => void): () => void;
  /** The device's connected state (undefined once it is no longer paired) and the Bluetooth switch (undefined until known); null when it could not be read. */
  read(): Promise<{ connected: boolean | undefined; radio: boolean | null | undefined } | null>;
}

export type DeviceAnswer = "ok" | "noAnswer" | "failed";

/**
 * Waits for a device to show the connected state `on` that was asked for: "ok" once it does,
 * "failed" when the radio went off (or away), the device was removed or the watch ended first,
 * "noAnswer" when `limit` passed first. The watch is closed once the answer is known.
 */
export function awaitDevice(follow: DeviceFollow, on: boolean, limit: number): Promise<DeviceAnswer> {
  return new Promise((resolve) => {
    let done = false;
    let close: (() => void) | null = null;
    const finish = (answer: DeviceAnswer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      close?.();
      resolve(answer);
    };
    const check = () => {
      if (done) return;
      follow.read().then(
        (state) => {
          if (!state || done) return;
          if (state.connected === on) finish("ok");
          else if (state.connected === undefined || state.radio === false || state.radio === null) finish("failed");
        },
        (error) => console.error("[bluetooth]", error),
      );
    };
    const timer = setTimeout(() => finish("noAnswer"), limit);
    const stop = follow.watch(check, () => finish("failed"));
    if (done) stop();
    else close = stop;
    check();
  });
}

/** A paired device and the Bluetooth radio, through DevQuery and Radio.StateChanged. */
function followDevice(id: string): DeviceFollow {
  let radio: boolean | null | undefined;
  return {
    watch(changed, ended) {
      const devices = watchDevices(changed, ended);
      const radios = watchRadios((states) => {
        radio = states.bluetooth;
        changed();
      });
      return () => {
        devices();
        radios.close();
      };
    },
    async read() {
      const devices = await readDevices();
      return devices && { connected: devices.find((device) => device.id === id)?.connected, radio };
    },
  };
}

/**
 * Connects or disconnects a paired device the way Settings does for audio devices: the one-shot
 * reconnect and disconnect of KSPROPSETID_BtAudio on its audio filters, then the device's own state
 * answers (awaitDevice): Windows accepting the request says nothing of whether the device is there.
 * Other devices (a mouse, a phone) Windows connects only from its own settings: "unsupported".
 */
export async function setDeviceConnected(id: string, on: boolean): Promise<"ok" | "noAnswer" | "failed" | "unsupported"> {
  if (!GUID.test(id)) return "unsupported";
  const filters = await audioFilters(id);
  if (!filters.length) return "unsupported";
  const errors: number[] = [];
  for (const { path } of filters.filter((item) => item.enabled)) errors.push(await oneShot(path, on ? 0 : 1));
  if (errors.includes(0)) return awaitDevice(followDevice(id), on, DEVICE_ANSWER_MS);
  return errors.length && errors.every((error) => NOT_SUPPORTED.has(error)) ? "unsupported" : "failed";
}
