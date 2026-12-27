import { guidBytes } from "@tarve/core";
import { expect, test } from "bun:test";
import { toArrayBuffer } from "../src/native/ffi";
import {
  deviceKind,
  followRadios,
  keyType,
  mergeDevices,
  mergeNetworks,
  parseFailure,
  attemptReason,
  awaitDevice,
  queryAborted,
  type DeviceFollow,
  CONNECT_FAILED_EVENT,
  SECURITY_FAILED_EVENT,
  PAIRED,
  parseNetworkList,
  PASSWORD_REASONS,
  joined,
  profileName,
  profileXml,
  radioSwitch,
  wifiSecurity,
  wifiStatus,
  withKey,
  type PairedEndpoint,
  type RadioOps,
  type RadioStates,
  type WifiEntry,
} from "../src/native/radios";
import { joinError } from "../src/services/radios";

const GUID_A = new Uint8Array(16).fill(0xaa);
const GUID_B = new Uint8Array(16).fill(0xbb);

/** A WLAN_AVAILABLE_NETWORK_LIST as WlanGetAvailableNetworkList returns it. */
function networkList(networks: { ssid: Uint8Array | string; profile?: string; signal: number; secured?: boolean; auth?: number; cipher?: number; flags?: number; bss?: number }[]) {
  const bytes = new Uint8Array(8 + networks.length * 628);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, networks.length, true);
  networks.forEach((network, i) => {
    const at = 8 + i * 628;
    const ssid = typeof network.ssid === "string" ? Buffer.from(network.ssid) : network.ssid;
    bytes.set(Buffer.from(network.profile ?? "", "utf16le"), at);
    view.setUint32(at + 512, ssid.length, true);
    bytes.set(ssid, at + 516);
    view.setUint32(at + 548, network.bss ?? 1, true);
    view.setUint32(at + 604, network.signal, true);
    view.setUint32(at + 608, network.secured ? 1 : 0, true);
    view.setUint32(at + 612, network.auth ?? 7, true);
    view.setUint32(at + 616, network.cipher ?? 4, true);
    view.setUint32(at + 620, network.flags ?? 0, true);
  });
  return bytes;
}

test("the network list is read from WLAN_AVAILABLE_NETWORK entries, leaving out hidden and ad hoc networks", () => {
  const entries = parseNetworkList(
    networkList([
      { ssid: "Casa", profile: "Casa", signal: 80, secured: true, flags: 1 | 2 },
      { ssid: "Casa", signal: 80, secured: true },
      { ssid: "", signal: 90, secured: true },
      { ssid: "Ad hoc", signal: 70, bss: 2 },
      { ssid: new Uint8Array([0xff, 0x41]), signal: 30, auth: 1, cipher: 0 },
    ]),
    GUID_A,
  );
  expect(entries.map(({ ssid, hex, signal, secured, profile, connected }) => ({ ssid, hex, signal, secured, profile, connected }))).toEqual([
    { ssid: "Casa", hex: "43617361", signal: 80, secured: true, profile: "Casa", connected: true },
    { ssid: "Casa", hex: "43617361", signal: 80, secured: true, profile: "", connected: false },
    { ssid: "\ufffdA", hex: "ff41", signal: 30, secured: false, profile: "", connected: false },
  ]);
  // A truncated buffer stops at its last whole entry.
  expect(parseNetworkList(networkList([{ ssid: "Casa", signal: 80 }]).subarray(0, 300), GUID_A)).toEqual([]);
});

test("one row per network: profiles, interfaces and sightings merge, connected first, then by signal", () => {
  const entry = (ssid: string, signal: number, extra: Partial<WifiEntry> = {}): WifiEntry => ({
    ssid,
    hex: Buffer.from(ssid).toString("hex"),
    signal,
    secured: true,
    auth: 7,
    cipher: 4,
    profile: "",
    connected: false,
    guid: GUID_A,
    ...extra,
  });
  expect(
    mergeNetworks([
      entry("Vizinho", 90),
      entry("Casa", 40, { profile: "Casa", connected: true }),
      entry("Casa", 55, { guid: GUID_B }),
      entry("Café", 70, { secured: false, auth: 1, cipher: 0 }),
      entry("Biblioteca", 70),
    ]),
  ).toEqual([
    { ssid: "Casa", signal: 55, secured: true, known: true, connected: true },
    { ssid: "Vizinho", signal: 90, secured: true, known: false, connected: false },
    { ssid: "Biblioteca", signal: 70, secured: true, known: false, connected: false },
    { ssid: "Café", signal: 70, secured: false, known: false, connected: false },
  ]);
});

test("open, WPA2-Personal and WPA3-Personal are joined here; enterprise and legacy security go to Windows' settings", () => {
  expect(wifiSecurity(1, 0)).toBe("open");
  expect(wifiSecurity(1, 1)).toBe("unsupported"); // WEP
  expect(wifiSecurity(7, 4)).toBe("wpa2");
  expect(wifiSecurity(9, 4)).toBe("wpa3");
  for (const auth of [3, 6, 8, 11]) expect(wifiSecurity(auth, 4)).toBe("enterprise");
  for (const auth of [2, 4, 10, 0x80000000]) expect(wifiSecurity(auth, 4)).toBe("unsupported");
  expect(keyType("wpa2", "12345678")).toBe("passPhrase");
  expect(keyType("wpa2", "a".repeat(63))).toBe("passPhrase");
  expect(keyType("wpa2", "0123456789abcdef".repeat(4))).toBe("networkKey");
  expect(keyType("wpa3", "0123456789abcdef".repeat(4))).toBeNull();
  expect(keyType("wpa2", "1234567")).toBeNull();
  expect(keyType("wpa2", "senha-com-ção")).toBeNull();
});

test("the profile escapes the SSID and password and names the network in hex", () => {
  const ssid = Buffer.from(`Tom & "Jerry" <5G>`);
  const xml = profileXml(ssid, "wpa2", `p<&>'"$&x`);
  expect(xml).toContain("<name>Tom &amp; &quot;Jerry&quot; &lt;5G&gt;</name>");
  expect(xml).toContain(`<hex>${ssid.toString("hex").toUpperCase()}</hex>`);
  expect(xml).toContain("<authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX>");
  expect(xml).toContain("<keyType>passPhrase</keyType><protected>false</protected><keyMaterial>p&lt;&amp;&gt;&apos;&quot;$&amp;x</keyMaterial>");
  expect(xml).not.toContain("transitionMode");
  expect(xml.startsWith('<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">')).toBe(true);

  const wpa3 = profileXml(Buffer.from("Casa"), "wpa3", "12345678");
  expect(wpa3).toContain("<authentication>WPA3SAE</authentication><encryption>AES</encryption><useOneX>false</useOneX>");
  expect(wpa3).toContain('<transitionMode xmlns="http://www.microsoft.com/networking/WLAN/profile/v4">true</transitionMode>');

  const open = profileXml(Buffer.from("Café"), "open");
  expect(open).toContain("<authentication>open</authentication><encryption>none</encryption>");
  expect(open).not.toContain("sharedKey");
  expect(open).toContain("<name>Café</name>");

  expect(profileXml(Buffer.from("Velho"), "wpa2", "12345678", 2)).toContain("<encryption>TKIP</encryption>");
  // Control characters have no place in XML: the name drops them, the hex keeps the bytes.
  expect(profileName(new Uint8Array([0x41, 0x01, 0x42]))).toBe("AB");
  expect(profileName(new Uint8Array([0x01, 0x02]))).toBe("0102");
  expect(profileXml(new Uint8Array([0x01, 0x02]), "open")).toContain("<name>0102</name><SSIDConfig><SSID><hex>0102</hex>");
});

test("a saved profile gets only its key replaced, and only when it has exactly one", () => {
  const saved =
    '<?xml version="1.0"?><WLANProfile><name>Casa</name><MSM><security><authEncryption><authentication>WPA2PSK</authentication></authEncryption>' +
    "<sharedKey><keyType>passPhrase</keyType><protected>true</protected><keyMaterial>01000000D08C9DDF</keyMaterial></sharedKey></security></MSM>" +
    '<MacRandomization xmlns="http://www.microsoft.com/networking/WLAN/profile/v3"><enableRandomization>true</enableRandomization></MacRandomization></WLANProfile>';
  const changed = withKey(saved, "wpa2", "nova$&senha");
  expect(changed).toContain("<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>nova$&amp;senha</keyMaterial></sharedKey>");
  expect(changed).toContain("<enableRandomization>true</enableRandomization>");
  expect(changed).not.toContain("01000000D08C9DDF");
  expect(withKey(saved, "wpa2", "curta")).toBeNull();
  expect(withKey(saved.replace(/<sharedKey>.*<\/sharedKey>/, ""), "wpa2", "12345678")).toBeNull();
});

test("interface answers map to the list's state; location denial is its own", () => {
  expect(wifiStatus([])).toBe("noAdapter");
  expect(wifiStatus([0])).toBe("ok");
  expect(wifiStatus([0x80342002, 0])).toBe("ok");
  expect(wifiStatus([5])).toBe("location");
  expect(wifiStatus([0x80342002])).toBe("off");
  expect(wifiStatus([0x80342002 | 0])).toBe("off");
  expect(wifiStatus([1167])).toBe("failed");
});

test("a radio's switch is on while any radio of its kind is On, null without one", () => {
  expect(radioSwitch([])).toBeNull();
  expect(radioSwitch([1])).toBe(true);
  expect(radioSwitch([2, 1])).toBe(true);
  expect(radioSwitch([2])).toBe(false);
  expect(radioSwitch([3])).toBe(false);
  expect(radioSwitch([0])).toBe(false);
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** RadioOps over radio names that log each native call; every answer waits for the test. */
function fakeRadios() {
  const log: string[] = [];
  const finds: Deferred<string[]>[] = [];
  const subscriptions: Deferred<bigint | null>[] = [];
  const reads: Deferred<RadioStates>[] = [];
  const answer = <T>(list: Deferred<T>[]) => {
    const next = deferred<T>();
    list.push(next);
    return next.promise;
  };
  const ops: RadioOps<string> = {
    find: () => (log.push("find"), answer(finds)),
    subscribe: (radio) => (log.push(`subscribe ${radio}`), answer(subscriptions)),
    read: (radios) => (log.push(`read ${radios.join(",")}`), answer(reads)),
    release: (radio, token) => void log.push(`release ${radio} ${token}`),
    releaseSink: () => void log.push("release sink"),
  };
  return { log, finds, subscriptions, reads, ops };
}

test("a radio watch closed while it looks for radios registers nothing and releases what it found", async () => {
  const radios = fakeRadios();
  const watch = followRadios(radios.ops, () => {});
  watch.close();
  radios.finds[0]!.resolve(["wifi", "bluetooth"]);
  await settled();
  expect(radios.log).toEqual(["find", "release sink", "release wifi null", "release bluetooth null"]);
});

test("a radio watch closed while add_StateChanged runs keeps the sink until it returned, then registers no more", async () => {
  const radios = fakeRadios();
  const watch = followRadios(radios.ops, () => {});
  radios.finds[0]!.resolve(["wifi", "bluetooth"]);
  await settled();
  watch.close();
  expect(radios.log).toEqual(["find", "subscribe wifi"]);
  radios.subscriptions[0]!.resolve(7n);
  await settled();
  expect(radios.log).toEqual(["find", "subscribe wifi", "release sink", "release wifi 7", "release bluetooth null"]);
});

/** A DeviceFollow the test drives: the device's and the radio's state, the watch's events, its closing. */
function fakeDevice(connected: boolean | undefined) {
  const state = { connected, radio: true as boolean | null | undefined };
  const watch = { changed: () => {}, ended: () => {}, closes: 0, reads: 0 };
  const follow: DeviceFollow = {
    watch(changed, ended) {
      watch.changed = changed;
      watch.ended = ended;
      return () => void watch.closes++;
    },
    read: async () => (watch.reads++, { ...state }),
  };
  return { state, watch, follow };
}

// Long enough that a test waiting for it would time out: only the limit test reaches its limit.
const NEVER = 60_000;

test("a device request is ok once the device's own state changes to it", async () => {
  const device = fakeDevice(false);
  const answer = awaitDevice(device.follow, true, NEVER);
  await settled();
  // Windows accepted the request; a change that is not the device's connection is no answer yet.
  device.watch.changed();
  await settled();
  device.state.connected = true;
  device.watch.changed();
  expect(await answer).toBe("ok");
  expect(device.watch.closes).toBe(1);
  // Disconnecting a device already disconnected answers at once.
  expect(await awaitDevice(fakeDevice(false).follow, false, NEVER)).toBe("ok");
});

test("a device that never answers (off or out of range) is 'noAnswer' at the limit", async () => {
  const device = fakeDevice(false);
  const answer = awaitDevice(device.follow, true, 30);
  device.watch.changed();
  expect(await answer).toBe("noAnswer");
  expect(device.watch.closes).toBe(1);
  const reads = device.watch.reads;
  device.state.connected = true;
  device.watch.changed();
  await settled();
  expect(device.watch.reads).toBe(reads);
});

test("the Bluetooth radio turned off (or removed) while waiting fails the request at once", async () => {
  for (const radio of [false, null]) {
    const device = fakeDevice(false);
    const answer = awaitDevice(device.follow, true, NEVER);
    await settled();
    device.state.radio = radio;
    device.watch.changed();
    expect(await answer).toBe("failed");
    expect(device.watch.closes).toBe(1);
  }
  // Unpaired meanwhile: failed too.
  const removed = fakeDevice(false);
  const answer = awaitDevice(removed.follow, true, NEVER);
  removed.state.connected = undefined;
  removed.watch.changed();
  expect(await answer).toBe("failed");
});

test("a watch that ended while waiting fails the request at once, and nothing is read after", async () => {
  const device = fakeDevice(false);
  const answer = awaitDevice(device.follow, true, NEVER);
  await settled();
  device.watch.ended();
  expect(await answer).toBe("failed");
  expect(device.watch.closes).toBe(1);
  const reads = device.watch.reads;
  device.state.connected = true;
  device.watch.changed();
  device.watch.ended();
  await settled();
  expect(device.watch.reads).toBe(reads);
  expect(device.watch.closes).toBe(1);
  // DevQuery's own end: a state change (action 0) to Aborted (2), the state 8 bytes in.
  const data = (action: number, state: number) => new Uint8Array(new Uint32Array([action, 0, state, 0]).buffer);
  expect(queryAborted(data(0, 2))).toBe(true);
  expect(queryAborted(data(0, 1))).toBe(false); // enumeration completed
  expect(queryAborted(data(2, 2))).toBe(false); // an update
});

test("radios are released only after the reads in flight that use them, across a refresh and close", async () => {
  const radios = fakeRadios();
  const seen: RadioStates[] = [];
  const watch = followRadios(radios.ops, (states) => seen.push(states));
  radios.finds[0]!.resolve(["wifi"]);
  await settled();
  radios.subscriptions[0]!.resolve(1n);
  await settled();
  watch.refresh();
  radios.finds[1]!.resolve(["wifi2"]);
  await settled();
  radios.subscriptions[1]!.resolve(2n);
  await settled();
  // The first read still runs on the first radios: they stay.
  expect(radios.log).toEqual(["find", "subscribe wifi", "read wifi", "find", "subscribe wifi2", "read wifi2"]);
  radios.reads[0]!.resolve({ wifi: false, bluetooth: null });
  await settled();
  expect(radios.log.at(-1)).toBe("release wifi 1");
  expect(seen).toEqual([]);
  radios.reads[1]!.resolve({ wifi: true, bluetooth: null });
  await settled();
  expect(seen).toEqual([{ wifi: true, bluetooth: null }]);
  watch.changed();
  watch.close();
  expect(radios.log.slice(-2)).toEqual(["read wifi2", "release sink"]);
  radios.reads[2]!.resolve({ wifi: false, bluetooth: null });
  await settled();
  watch.refresh();
  watch.changed();
  expect(radios.log.slice(-3)).toEqual(["read wifi2", "release sink", "release wifi2 2"]);
  expect(seen).toHaveLength(1);
});

test("a failed connection's reason comes from WLAN AutoConfig's event 8002; key errors ask for the password again", () => {
  const xml =
    "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>8002</EventID></System><EventData>" +
    "<Data Name='InterfaceGuid'>{56f34463-ff97-4583-bb51-2647d8fb6a63}</Data><Data Name='ProfileName'>Tom &amp; Jerry</Data>" +
    "<Data Name='SSID'>Tom &amp; Jerry</Data><Data Name='FailureReason'>A chave de segurança de rede não está correta.</Data>" +
    "<Data Name='ReasonCode'>294932</Data><Data Name='RSSI'>-60</Data></EventData></Event>";
  expect(parseFailure(xml)).toEqual({ event: 8002, ssid: "Tom & Jerry", reason: 0x48014 });
  expect(parseFailure("<Event><EventData><Data Name='SSID'>Casa</Data></EventData></Event>")).toBeNull();
  expect(PASSWORD_REASONS.has(0x48014)).toBe(true); // PSK mismatch
  expect(PASSWORD_REASONS.has(0x38004)).toBe(true); // SAE failed
  expect(PASSWORD_REASONS.has(0x38014)).toBe(false); // no access point visible
  expect(PASSWORD_REASONS.has(0x38002)).toBe(false); // association failed
});

test("a wrong WPA2 key seen live: the handshake's security failure (11006) wins over the attempt's 'not available' (8002)", () => {
  // As this PC logged a wrong password: 11006 with 0x48005 in hex, then 8002 with 0x2800B in decimal.
  const security =
    "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='Microsoft-Windows-WLAN-AutoConfig'/><EventID>11006</EventID></System><EventData>" +
    "<Data Name='Adapter'>Wi-Fi</Data><Data Name='SSID'>Casa</Data><Data Name='BSSType'>Infrastructure</Data>" +
    "<Data Name='ReasonText'>A troca de chave dinâmica não obteve êxito no tempo configurado</Data><Data Name='ReasonCode'>0x48005</Data><Data Name='ErrorCode'>0x0</Data></EventData></Event>";
  const attempt = "<Event><System><EventID Qualifiers=''>8002</EventID></System><EventData><Data Name='SSID'>Casa</Data><Data Name='ReasonCode'>163851</Data></EventData></Event>";
  expect([parseFailure(security), parseFailure(attempt)]).toEqual([
    { event: SECURITY_FAILED_EVENT, ssid: "Casa", reason: 0x48005 },
    { event: CONNECT_FAILED_EVENT, ssid: "Casa", reason: 0x2800b },
  ]);
  expect(attemptReason([0x48005], 0x2800b)).toBe(0x48005);
  expect(PASSWORD_REASONS.has(0x48005)).toBe(true);
  // No security failure that means a key: the attempt's own reason; nothing at all: null.
  expect(attemptReason([], 0x2800b)).toBe(0x2800b);
  expect(attemptReason([0x38002], 0x2800b)).toBe(0x2800b);
  expect(attemptReason([0x48005], null)).toBe(0x48005);
  expect(attemptReason([], null)).toBeNull();
});

test("the paired-device query asks for no inquiry: (IsPaired true OR IssueInquiry false) AND (Bluetooth OR LE)", () => {
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const view = new DataView(PAIRED.bytes.buffer);
  const terms = Array.from({ length: PAIRED.count }, (_, i) => {
    const at = i * 56;
    const size = view.getUint32(at + 44, true);
    if (!size) return view.getUint32(at, true).toString(16);
    const value = new Uint8Array(toArrayBuffer(Number(view.getBigUint64(at + 48, true)), 0, size));
    return `${hex(PAIRED.bytes.subarray(at + 8, at + 24))}/${view.getUint32(at + 24, true)} type ${view.getUint32(at + 40, true).toString(16)} = ${hex(value)}`;
  });
  const aep = (fmtid: string, pid: number, type: number, value: Uint8Array) => `${hex(guidBytes(fmtid))}/${pid} type ${type.toString(16)} = ${hex(value)}`;
  const protocol = (id: string) => aep("{3B2CE006-5E61-4FDE-BAB8-9B8AAC9B26DF}", 5, 0x0d, guidBytes(id));
  expect(terms).toEqual([
    "100000",
    "300000",
    aep("{A35996AB-11CF-4935-8B61-A6761081ECDF}", 16, 0x11, new Uint8Array([0xff])),
    aep("{9744311E-7951-4B2E-B6F0-ECB293CAC119}", 1, 0x11, new Uint8Array([0])),
    "400000",
    "300000",
    protocol("{E0CBF06C-CD8B-4647-BB8A-263B43F0F974}"),
    protocol("{BB7BB05E-5972-42B5-94FC-76EAA7084D49}"),
    "400000",
    "200000",
  ]);
});

test("a typed key joins only on its own connection; without one, being connected to the network is the success", () => {
  const ssid = new TextEncoder().encode("Casa");
  const hex = Buffer.from(ssid).toString("hex");
  const connection = (mode: number, profile: string, state = 1) => ({ state, mode, profile, ssid });
  const keyed = { mode: 1, profile: profileName(ssid) };
  // The temporary profile carrying the password connected.
  expect(joined(connection(1, "Casa"), hex, keyed)).toBe(true);
  // While it failed, Windows connected the saved profile (auto, or by its name).
  expect(joined(connection(4, "Casa"), hex, keyed)).toBe(false);
  expect(joined(connection(0, "Casa"), hex, keyed)).toBe(false);
  // Another temporary profile, another network, still authenticating, no connection.
  expect(joined(connection(1, "Other"), hex, keyed)).toBe(false);
  expect(joined({ ...connection(1, "Casa"), ssid: new TextEncoder().encode("Casa 5G") }, hex, keyed)).toBe(false);
  expect(joined(connection(1, "Casa", 7), hex, keyed)).toBe(false);
  expect(joined(null, hex, keyed)).toBe(false);
  // A saved or open network joined without a password: Windows auto-connecting it meanwhile is success too.
  expect(joined(connection(0, "Casa 2"), hex, null)).toBe(true);
  expect(joined(connection(4, "Casa 2"), hex, null)).toBe(true);
  expect(joined(connection(1, "Casa"), hex, null)).toBe(true);
  expect(joined({ ...connection(4, "Casa 5G"), ssid: new TextEncoder().encode("Casa 5G") }, hex, null)).toBe(false);
  expect(joined(connection(4, "Casa", 7), hex, null)).toBe(false);
});

test("joins leave an error only when one is to be shown; enterprise networks point to Windows' settings", () => {
  expect(joinError("ok", "Casa")).toBe("");
  expect(joinError("password", "Casa")).toBe("");
  for (const result of ["wrongPassword", "badPassword", "enterprise", "unsupported", "location", "notFound", "noAdapter", "failed"] as const) expect(joinError(result, "Casa")).not.toBe("");
  expect(joinError("failed", "Casa")).toContain("Casa");
  expect(joinError("enterprise", "Casa")).not.toBe(joinError("unsupported", "Casa"));
});

test("a device's kind comes from its Class of Device, then its LE appearance", () => {
  expect(deviceKind(4, 1)).toBe("audio");
  expect(deviceKind(2, 3)).toBe("phone");
  expect(deviceKind(1, 3)).toBe("computer");
  expect(deviceKind(5, 0x10)).toBe("keyboard");
  expect(deviceKind(5, 0x30)).toBe("keyboard");
  expect(deviceKind(5, 0x20)).toBe("mouse");
  expect(deviceKind(5, 0x02)).toBe("gamepad");
  expect(deviceKind(undefined, undefined, 0x03c1)).toBe("keyboard");
  expect(deviceKind(undefined, undefined, 0x03c2)).toBe("mouse");
  expect(deviceKind(undefined, undefined, 0x03c4)).toBe("gamepad");
  expect(deviceKind(undefined, undefined, 0x0941)).toBe("audio"); // earbud
  expect(deviceKind(undefined, undefined, 0x0040)).toBe("phone");
  expect(deviceKind(undefined, undefined, 0x00c0)).toBe("other"); // watch
  expect(deviceKind()).toBe("other");
});

test("paired endpoints merge per device container; battery shows only while connected", () => {
  const endpoint = (container: string, name: string, extra: Partial<PairedEndpoint> = {}): PairedEndpoint => ({ name, connected: false, container, le: false, ...extra });
  const batteries = new Map([
    ["{P}", 80],
    ["{B}", 100],
  ]);
  expect(
    mergeDevices(
      [
        endpoint("{P}", "Galaxy (LE)", { le: true, appearance: 0x0040 }),
        endpoint("{P}", "Galaxy", { major: 2, minor: 3, connected: true }),
        endpoint("{B}", "Buds", { le: true, appearance: 0x0941 }),
        endpoint("{A}", "Alto-falante", { major: 4, minor: 5 }),
      ],
      batteries,
    ),
  ).toEqual([
    { id: "{P}", name: "Galaxy", connected: true, kind: "phone", battery: 80 },
    { id: "{A}", name: "Alto-falante", connected: false, kind: "audio" },
    { id: "{B}", name: "Buds", connected: false, kind: "audio" },
  ]);
});
