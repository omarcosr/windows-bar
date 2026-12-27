import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, normalize } from "node:path";
import type * as ffi from "./ffi";
import type { openReadonly } from "../runtime/sqlite";

/*
 * Windows' notifications, read the way Action Center keeps them:
 *  - access, the toasts' ids and removing them through WinRT's UserNotificationListener (an
 *    unpackaged program may use it once RequestAccessAsync allows it). Only ids are read from it:
 *    UserNotification.Notification.Visual crashes the platform and its caller on some Windows 11
 *    builds, so their text is never read through it;
 *  - the toasts themselves (words, app, arrival time, pictures) from the notification platform's own
 *    database (wpndatabase.db, SQLite in WAL mode), opened read-only for one short read transaction
 *    at a time. Its Notification.Id is the listener's id.
 * Its format is undocumented: an unexpected schema, a lock or a payload that is not toast XML reads
 * as unavailable (or skips that toast), never as an exception. Notification text never reaches a log.
 * All of it is slow for the dock's thread (an activation ~50 ms, each listener call ~6 ms, a database
 * read 3–15 ms, the first name lookups ~100 ms): the service runs notificationsCore in a worker.
 */

// ---------- Toast XML ----------

export interface XmlElement {
  name: string;
  /** Attributes by lower-cased name. */
  attrs: Record<string, string>;
  children: (XmlElement | string)[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const isXmlChar = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);
const SPACE = /\s/;
const NAME = /[A-Za-z_:][\w.:-]*/y;

/** Text with its entity and character references replaced; null when one is malformed or unknown. */
function decode(text: string): string | null {
  let out = "";
  let at = 0;
  for (;;) {
    const amp = text.indexOf("&", at);
    if (amp < 0) return out + text.slice(at);
    const semi = text.indexOf(";", amp);
    if (semi < 0) return null;
    const ref = text.slice(amp + 1, semi);
    let char: string | undefined;
    if (ref[0] === "#") {
      const hex = ref[1] === "x" || ref[1] === "X";
      const digits = ref.slice(hex ? 2 : 1);
      const code = (hex ? /^[0-9a-f]{1,6}$/i : /^[0-9]{1,7}$/).test(digits) ? parseInt(digits, hex ? 16 : 10) : NaN;
      if (isXmlChar(code)) char = String.fromCodePoint(code);
    } else if (Object.hasOwn(ENTITIES, ref)) char = ENTITIES[ref];
    if (char === undefined) return null;
    out += text.slice(at, amp) + char;
    at = semi + 1;
  }
}

/**
 * A small, strict XML reader for toast payloads: elements, attributes, text, entity and character
 * references, CDATA, comments and the prolog. A document type declaration (which could define
 * entities) or anything malformed gives null.
 */
export function parseXml(source: string): XmlElement | null {
  const s = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const n = s.length;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let i = 0;
  while (i < n) {
    const lt = s.indexOf("<", i);
    const end = lt < 0 ? n : lt;
    if (end > i) {
      const raw = s.slice(i, end);
      const top = stack[stack.length - 1];
      if (!top) {
        if (raw.trim()) return null;
      } else {
        const text = decode(raw);
        if (text === null) return null;
        top.children.push(text);
      }
    }
    if (lt < 0) break;
    if (s.startsWith("<!--", lt)) {
      const close = s.indexOf("-->", lt + 4);
      if (close < 0) return null;
      i = close + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", lt)) {
      const top = stack[stack.length - 1];
      const close = s.indexOf("]]>", lt + 9);
      if (!top || close < 0) return null;
      top.children.push(s.slice(lt + 9, close));
      i = close + 3;
      continue;
    }
    if (s.startsWith("<?", lt)) {
      const close = s.indexOf("?>", lt + 2);
      if (close < 0) return null;
      i = close + 2;
      continue;
    }
    if (s[lt + 1] === "!") return null;
    if (s[lt + 1] === "/") {
      NAME.lastIndex = lt + 2;
      const name = NAME.exec(s)?.[0];
      let j = NAME.lastIndex;
      while (j < n && SPACE.test(s[j]!)) j++;
      if (!name || s[j] !== ">" || stack.pop()?.name !== name) return null;
      i = j + 1;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const name = NAME.exec(s)?.[0];
    if (!name) return null;
    const element: XmlElement = { name, attrs: Object.create(null), children: [] };
    let j = NAME.lastIndex;
    let empty = false;
    for (;;) {
      const before = j;
      while (j < n && SPACE.test(s[j]!)) j++;
      if (s[j] === ">") {
        j++;
        break;
      }
      if (s.startsWith("/>", j)) {
        j += 2;
        empty = true;
        break;
      }
      if (j === before || j >= n) return null;
      NAME.lastIndex = j;
      const attr = NAME.exec(s)?.[0]?.toLowerCase();
      if (!attr) return null;
      j = NAME.lastIndex;
      while (j < n && SPACE.test(s[j]!)) j++;
      if (s[j] !== "=") return null;
      j++;
      while (j < n && SPACE.test(s[j]!)) j++;
      const quote = s[j];
      if (quote !== '"' && quote !== "'") return null;
      const close = s.indexOf(quote, j + 1);
      if (close < 0) return null;
      const raw = s.slice(j + 1, close);
      const value = raw.includes("<") ? null : decode(raw);
      if (value === null || Object.hasOwn(element.attrs, attr)) return null;
      element.attrs[attr] = value.replace(/[\t\n\r]/g, " ");
      j = close + 1;
    }
    const top = stack[stack.length - 1];
    if (top) top.children.push(element);
    else if (root) return null;
    else root = element;
    if (!empty) stack.push(element);
    i = j;
  }
  return stack.length ? null : root;
}

const lower = (value: string | undefined) => (value ?? "").toLowerCase();
const elements = (parent: XmlElement, name: string) => parent.children.filter((c): c is XmlElement => typeof c !== "string" && lower(c.name) === name);
const textOf = (element: XmlElement): string => element.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const clean = (text: string) => text.replace(/\r\n?/g, "\n").trim();

export interface ToastContent {
  title: string;
  body: string;
  /** Picture sources as written (resolved against the binding's baseUri): content pictures (hero, inline) before the app logo override. */
  images: string[];
  /** The toast's launch attribute: arguments for the app, or a URI with protocol activation. */
  launch: string;
  /** "foreground" (the default), "background", "protocol" or "system", lower-cased. */
  activationType: string;
  /** displayTimestamp, epoch ms, when the toast carries a valid one. */
  shownAt?: number;
}

/** Windows shows the first three texts of a binding (title and two lines), besides attribution. */
const SHOWN_TEXTS = 3;

/**
 * Title, body and pictures of a toast payload, as Action Center lays them out: the ToastGeneric
 * binding (else the first), its first text the title and the others the body, then adaptive group
 * texts and progress bars, then the attribution text. Data-bound values ("{progressValue}") come from
 * `data` (the NotificationData table). Null when the payload is not toast XML.
 */
export function parseToast(xml: string, data: Record<string, string> = {}): ToastContent | null {
  const root = parseXml(xml);
  if (!root || lower(root.name) !== "toast") return null;
  const bound = (value: string | undefined) => {
    const key = /^\s*\{([^{}]+)\}\s*$/.exec(value ?? "")?.[1]?.trim();
    return key === undefined ? (value ?? "") : Object.hasOwn(data, key) ? data[key]! : "";
  };
  const visual = elements(root, "visual")[0];
  const bindings = visual ? elements(visual, "binding") : [];
  const binding = bindings.find((b) => lower(b.attrs.template) === "toastgeneric") ?? bindings[0];
  const texts: string[] = [];
  const more: string[] = [];
  const attribution: string[] = [];
  const pictures: { src: string; logo: boolean }[] = [];
  const picture = (image: XmlElement) => {
    const src = (image.attrs.src ?? "").trim();
    if (src) pictures.push({ src, logo: lower(image.attrs.placement) === "applogooverride" });
  };
  if (binding) {
    let top = elements(binding, "text");
    if (top.length && top.every((t) => /^\d+$/.test(t.attrs.id ?? ""))) top = [...top].sort((a, b) => Number(a.attrs.id) - Number(b.attrs.id));
    for (const element of top) {
      const value = clean(bound(textOf(element)));
      if (!value) continue;
      if (lower(element.attrs.placement) === "attribution") attribution.push(value);
      else if (texts.length < SHOWN_TEXTS) texts.push(value);
    }
    for (const child of binding.children) {
      if (typeof child === "string") continue;
      const kind = lower(child.name);
      if (kind === "image") picture(child);
      else if (kind === "group")
        for (const sub of elements(child, "subgroup"))
          for (const item of sub.children) {
            if (typeof item === "string") continue;
            if (lower(item.name) === "text") {
              const value = clean(bound(textOf(item)));
              if (value) more.push(value);
            } else if (lower(item.name) === "image") picture(item);
          }
      else if (kind === "progress") {
        const title = clean(bound(child.attrs.title));
        const status = clean(bound(child.attrs.status));
        const value = clean(bound(child.attrs.value));
        const fraction = value && lower(value) !== "indeterminate" ? Number(value) : NaN;
        const label = clean(bound(child.attrs.valuestringoverride)) || (Number.isFinite(fraction) ? `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%` : "");
        if (title) more.push(title);
        const line = [status, label].filter(Boolean).join(" ");
        if (line) more.push(line);
      }
    }
  }
  const lines = [...texts, ...more];
  const base = binding?.attrs.baseuri ?? visual?.attrs.baseuri ?? "";
  const resolve = (src: string) => {
    if (!base || /^[a-z][a-z0-9+.-]+:/i.test(src) || /^[a-z]:[\\/]/i.test(src) || /^[\\/]{2}/.test(src)) return src;
    try {
      return new URL(src, base).href;
    } catch {
      return src;
    }
  };
  const shownAt = Date.parse(root.attrs.displaytimestamp ?? "");
  return {
    title: lines[0] ?? "",
    body: [...lines.slice(1), ...attribution].join("\n"),
    images: [...pictures.filter((p) => !p.logo), ...pictures.filter((p) => p.logo)].map((p) => resolve(p.src)),
    launch: root.attrs.launch ?? "",
    activationType: lower(root.attrs.activationtype) || "foreground",
    ...(Number.isFinite(shownAt) ? { shownAt } : {}),
  };
}

// ---------- Launch URIs and pictures ----------

/**
 * Schemes a notification may not open even when registered: they hand the rest of the URI to the
 * file system, a script engine or a handler that runs content (ms-msdt, search-ms, Office's
 * ms-officecmd), as Windows' own Launcher refuses file: URIs.
 */
const UNSAFE_SCHEMES = new Set([
  "file", "shell", "javascript", "vbscript", "jscript", "data", "about", "res", "mk", "its", "ms-its", "mhtml", "hcp", "ldap",
  "ms-appx", "ms-appx-web", "ms-appdata", "ms-local-stream", "ms-msdt", "search", "search-ms", "ms-search", "ms-officecmd",
  "ms-cxh", "ms-cxh-full", "ms-word", "ms-excel", "ms-powerpoint", "ms-visio", "ms-access", "ms-project", "ms-publisher",
  "ms-spd", "ms-infopath",
]);
const OPEN_SCHEMES = new Set(["http", "https", "mailto"]);

/** The scheme of a URI, lower-cased ("" for none, or a drive letter). */
export function uriScheme(uri: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1] ?? "";
  return scheme.length > 1 ? scheme.toLowerCase() : "";
}

/**
 * Whether a notification's protocol URI may be opened: web and mail links, or another scheme
 * registered as a URL protocol (`registered`) that is not one of UNSAFE_SCHEMES. No whitespace or
 * control characters around or inside it.
 */
export function safeLaunchUri(uri: string, registered: (scheme: string) => boolean): boolean {
  if (!uri || /[\s\x00-\x1f\x7f]/.test(uri)) return false;
  const scheme = uriScheme(uri);
  if (!scheme || UNSAFE_SCHEMES.has(scheme)) return false;
  return OPEN_SCHEMES.has(scheme) || registered(scheme);
}

const IMAGE_TYPES = new Set([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".webp"]);
/** Windows shows toast pictures up to 3 MB. */
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const APPDATA_FOLDERS: Record<string, string> = { local: "LocalState", roaming: "RoamingState", temp: "TempState" };

/** `rel` under `root`, or null when it climbs out of it. */
function under(root: string, rel: string): string | null {
  if (!root) return null;
  const base = normalize(`${root}\\`);
  const path = normalize(join(base, rel.replace(/\//g, "\\")));
  return path.toLowerCase().startsWith(base.toLowerCase()) && path.length > base.length ? path : null;
}

/** A local absolute path with a drive letter; never a UNC (network) or device path. */
function drivePath(path: string): string | null {
  if (!/^[a-z]:[\\/]/i.test(path)) return null;
  const normal = normalize(path.replace(/\//g, "\\"));
  return /^[a-z]:\\/i.test(normal) ? normal : null;
}

/**
 * Where a toast picture's source would be on this PC, without touching the disk: a drive path or
 * file:/// URI, ms-appx:/// (the package's folder) or ms-appdata:///local|roaming|temp/ (its app
 * data), a relative path inside a packaged app's folder. A web URL, a UNC or file://host path
 * (network fetches) or a path climbing out of its folder gives null.
 */
export function imageCandidate(src: string, family: string, packageRoot: (family: string) => string, localAppData = process.env.LOCALAPPDATA ?? ""): string | null {
  const value = src.trim();
  const scheme = uriScheme(value);
  let decoded: string;
  if (scheme === "file") {
    const path = /^file:\/\/\/([a-z]:[\\/][^?#]*)$/i.exec(value)?.[1];
    if (!path) return null;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return null;
    }
    return drivePath(decoded);
  }
  if (scheme === "ms-appx" || scheme === "ms-appdata") {
    const match = /^ms-app(?:x|data):\/\/([^/]*)(\/[^?#]*)/i.exec(value);
    if (!match || !family) return null;
    if (match[1] && lower(match[1]) !== lower(family.split("_")[0])) return null;
    try {
      decoded = decodeURIComponent(match[2]!);
    } catch {
      return null;
    }
    if (scheme === "ms-appx") return under(packageRoot(family), decoded);
    const folder = /^\/(local|roaming|temp)\/(.+)$/i.exec(decoded);
    if (!folder || !localAppData) return null;
    return under(`${localAppData}\\Packages\\${family}\\${APPDATA_FOLDERS[lower(folder[1])]}`, folder[2]!);
  }
  if (scheme) return null;
  if (/^[a-z]:/i.test(value)) return drivePath(value);
  if (/^[\\/]{2}/.test(value) || !family) return null;
  return under(packageRoot(family), value.replace(/[?#].*$/, ""));
}

/**
 * A packaged app's picture named without its resource qualifiers ("Logo.png" kept as
 * "Logo.scale-200.png", "Logo.targetsize-48.png"): the variant with the largest scale or target
 * size, high-contrast ones last.
 */
function qualifiedVariant(path: string): string | null {
  const dir = dirname(path);
  const ext = extname(path).toLowerCase();
  const stem = basename(path, extname(path)).toLowerCase();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const score = (name: string) => {
    const qualifiers = name.slice(stem.length + 1, name.length - ext.length).toLowerCase();
    const size = Math.max(0, ...[...qualifiers.matchAll(/(?:scale|targetsize)-(\d+)/g)].map((m) => Number(m[1])));
    return (qualifiers.includes("contrast-") ? 0 : 100_000) + size;
  };
  const variants = names.filter((name) => {
    const l = name.toLowerCase();
    return l.startsWith(`${stem}.`) && l.endsWith(ext) && /^[a-z]+-[\w-]+(?:_[a-z]+-[\w-]+)*$/.test(l.slice(stem.length + 1, l.length - ext.length));
  });
  if (!variants.length) return null;
  return join(dir, variants.sort((a, b) => score(b) - score(a))[0]!);
}

// ---------- The listed toasts ----------

export const DATABASE = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Windows", "Notifications", "wpndatabase.db");

export interface StoredToast {
  id: number;
  /** The sender's AppUserModelID (NotificationHandler.PrimaryId). */
  aumid: string;
  /** The app a secondary sender belongs to (Phone Link's per-phone-app senders), else "". */
  parent: string;
  /** Arrival, epoch ms. */
  arrival: number;
  /** When Windows lets it go, epoch ms; 0 for never. */
  expiry: number;
  payload: string;
  /** Data-bound values (NotificationData). */
  data: Record<string, string>;
  /** The sender's own name and launch URI (HandlerAssets), for secondary senders. */
  name: string;
  launchArgs: string;
}

export type StoreRead = { ok: true; rows: StoredToast[] } | { ok: false; reason: "missing" | "locked" | "unexpected" };

export interface ToastItem {
  id: number;
  /** The sender's name, as Action Center heads its group. */
  app: string;
  /** The sender's AppUserModelID. */
  aumid: string;
  /** "" when the toast has no text. */
  title: string;
  /** The other lines (adaptive groups, progress, attribution), joined by "\n". */
  body: string;
  /** Epoch ms: the toast's displayTimestamp, else its arrival. */
  at: number;
  /** The toast's picture, a local file. */
  image?: string;
  /** The sending app, for iconFor(icon, size); "" for an unpackaged program ("…\\app.exe") the shell resolves. */
  icon: string;
}

/** What opening a listed toast starts. */
export interface ToastTarget {
  /** The app to bring forward or start: a secondary sender's parent, else the sender. */
  app: string;
  /** The toast's URI when it asks for protocol activation, else "". */
  protocol: string;
  /** A secondary sender's own launch URI (HandlerAssets). */
  launchArgs: string;
}

export interface ToastList {
  status: "ok" | "denied" | "unavailable";
  /** Newest first. */
  items: ToastItem[];
  targets: [number, ToastTarget][];
}

const current = (row: StoredToast, now: number) => !row.expiry || row.expiry > now;

/** The listed toasts of a database read, newest first: expired ones and payloads that are not toast XML left out. */
export function toastList(
  rows: readonly StoredToast[],
  now: number,
  sender: (row: StoredToast, app: string) => string,
  picture: (sources: readonly string[], family: string) => string | undefined,
): Pick<ToastList, "items" | "targets"> {
  const items: ToastItem[] = [];
  const targets: [number, ToastTarget][] = [];
  for (const row of rows) {
    if (!current(row, now)) continue;
    // One toast Windows lays out in a way not foreseen here is left out, never the whole list.
    try {
      const toast = parseToast(row.payload, row.data);
      if (!toast) continue;
      const app = row.parent || row.aumid;
      const image = picture(toast.images, row.aumid.includes("!") ? row.aumid.split("!")[0]! : "");
      items.push({
        id: row.id,
        app: sender(row, app),
        aumid: row.aumid,
        title: toast.title,
        body: toast.body,
        at: toast.shownAt ?? row.arrival,
        ...(image ? { image } : {}),
        icon: /\.exe$/i.test(app) ? "" : `shell:AppsFolder\\${app}`,
      });
      targets.push([row.id, { app, protocol: toast.activationType === "protocol" ? toast.launch : "", launchArgs: row.launchArgs }]);
    } catch {}
  }
  items.sort((a, b) => b.at - a.at || b.id - a.id);
  return { items, targets };
}

/**
 * Whether the database's ids are the listener's: the ids current in two database reads made around
 * the listener's own list must all be in it, and it may hold none the database lacks. Null when there
 * is nothing to compare.
 */
export function idsAgree(before: readonly StoredToast[], listed: readonly number[], after: readonly StoredToast[], now: number): boolean | null {
  const known = new Set([...before, ...after].map((row) => row.id));
  const later = new Set(after.filter((row) => current(row, now)).map((row) => row.id));
  const stable = before.filter((row) => current(row, now) && later.has(row.id)).map((row) => row.id);
  const ids = new Set(listed);
  if (!stable.length && !ids.size) return null;
  return stable.every((id) => ids.has(id)) && listed.every((id) => known.has(id));
}

// ---------- Native ----------

/**
 * The native calls the core makes: ./ffi and runtime/sqlite on the dock's thread, bun:ffi and
 * bun:sqlite in the worker (services/notifications.ts loads this file's source text there, so it
 * imports nothing of the app's but types).
 */
export interface NotificationsFfi {
  dlopen: typeof ffi.dlopen;
  CFunction: typeof ffi.CFunction;
  read: typeof ffi.read;
  toArrayBuffer: typeof ffi.toArrayBuffer;
  openReadonly: typeof openReadonly;
}

function guidBytes(s: string) {
  const h = s.replace(/[{}-]/g, "");
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setUint32(0, parseInt(h.slice(0, 8), 16), true);
  v.setUint16(4, parseInt(h.slice(8, 12), 16), true);
  v.setUint16(6, parseInt(h.slice(12, 16), 16), true);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");
const fromWide = (buffer: Uint16Array) => {
  const end = buffer.indexOf(0);
  return Buffer.from(buffer.buffer, buffer.byteOffset, (end < 0 ? buffer.length : end) * 2).toString("utf16le");
};
const hex = (hr: number) => `0x${(hr >>> 0).toString(16).padStart(8, "0")}`;

class WinRtError extends Error {
  constructor(step: string, readonly hr: number) {
    super(`${step}: ${hex(hr)}`);
  }
}

function check(hr: number, step: string) {
  if (hr < 0) throw new WinRtError(step, hr);
}

const ERROR_INSUFFICIENT_BUFFER = 122;
const HKEY_CLASSES_ROOT = -2147483648n;
const LISTENER_CLASS = "Windows.UI.Notifications.Management.UserNotificationListener";
const IID_IUserNotificationListenerStatics = guidBytes("{FF6123CF-4386-4AA3-B73D-B804E5B63B23}");
const IID_IAsyncInfo = guidBytes("{00000036-0000-0000-C000-000000000046}");
const IID_IShellItem = guidBytes("{43826D1E-E718-42EE-BC55-A1E261C37BFE}");
// IUserNotificationListener, after IInspectable's six slots.
const REQUEST_ACCESS = 6, GET_ACCESS_STATUS = 7, GET_NOTIFICATIONS = 10, CLEAR_NOTIFICATIONS = 12, REMOVE_NOTIFICATION = 13;
const ACCESS_ALLOWED = 1, ACCESS_DENIED = 2;
const ASYNC_STARTED = 0, ASYNC_COMPLETED = 1, ASYNC_ERROR = 3;
/**
 * The longest RequestAccessAsync may take: the service answers in milliseconds, and an operation
 * that never completes (the service restarting) would hold its callers for good.
 */
const ACCESS_MS = 10_000;
/** How often a pending operation's status is read: it has no Completed delegate (see completion). */
const POLL_MS = 10;
const EARLIEST = Date.UTC(2015, 0, 1);

export type ListenerAccess = "allowed" | "denied" | "unavailable";

interface ToastRow {
  id: unknown;
  arrival: unknown;
  arrivalType: unknown;
  expiry: unknown;
  expiryType: unknown;
  payloadType: unknown;
  payload: unknown;
  aumid: unknown;
  parent: unknown;
  handler: unknown;
}

/** Everything native, on the thread that makes it: the worker's, or the dock's where no worker runs. */
export function notificationsCore(f: NotificationsFfi) {
  const openNative = () => ({
    ole32: f.dlopen("ole32.dll", { CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" }, CoTaskMemFree: { args: ["ptr"], returns: "void" } }).symbols,
    combase: f.dlopen("combase.dll", {
      WindowsCreateString: { args: ["ptr", "u32", "ptr"], returns: "i32" },
      WindowsDeleteString: { args: ["ptr"], returns: "i32" },
      RoGetActivationFactory: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    }).symbols,
    kernel32: f.dlopen("kernel32.dll", {
      GetDriveTypeW: { args: ["ptr"], returns: "u32" },
      GetPackagesByPackageFamily: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
      GetPackagePathByFullName: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    }).symbols,
    advapi32: f.dlopen("advapi32.dll", { RegGetValueW: { args: ["i64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" } }).symbols,
    shlwapi: f.dlopen("shlwapi.dll", { SHLoadIndirectString: { args: ["ptr", "ptr", "u32", "ptr"], returns: "i32" } }).symbols,
    shell32: f.dlopen("shell32.dll", { SHCreateItemFromParsingName: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "i32" } }).symbols,
  });
  let native: ReturnType<typeof openNative> | undefined;
  const N = () => (native ??= openNative());
  let comReady = false;
  /** The thread joins a single-threaded apartment once: the listener and shell items belong to it. */
  const ensureCom = () => {
    if (comReady) return;
    N().ole32.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
    comReady = true;
  };

  const calls = new Map<string, (...args: unknown[]) => number>();
  /** Calls slot `index` of a COM object's vtable; `args` are the FFI types after `this`. */
  function vcall(obj: number, index: number, args: string[], ...values: unknown[]): number {
    const fn = f.read.ptr(f.read.ptr(obj, 0)!, index * 8)!;
    const key = `${fn}:${args.join(",")}`;
    let call = calls.get(key);
    if (!call) {
      call = new f.CFunction({ ptr: fn, args: ["ptr", ...args] as never, returns: "i32" }) as never;
      calls.set(key, call!);
    }
    return call!(obj, ...values.map((value) => (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value)));
  }
  const release = (obj: number) => vcall(obj, 2, []);
  /** Calls a method whose last parameter is an interface out-pointer; returns the object. */
  function take(obj: number, index: number, step: string, args: string[] = [], ...values: unknown[]): number {
    const out = new BigUint64Array(1);
    check(vcall(obj, index, [...args, "ptr"], ...values, out), step);
    if (!out[0]) throw new WinRtError(`${step} (null)`, 0x80004003 | 0);
    return Number(out[0]);
  }
  function wideAt(address: number, max: number): string {
    let length = 0;
    while (length < max && f.read.u16(address, length * 2) !== 0) length++;
    return length ? Buffer.from(f.toArrayBuffer(address, 0, length * 2)).toString("utf16le") : "";
  }

  const reported = new Set<string>();
  /** Logs each kind of failure once: HRESULTs and SQLite messages only, never notification data. */
  function report(message: string) {
    if (reported.has(message)) return;
    reported.add(message);
    console.error("[notifications]", message);
  }

  // ---------- Registry, packages, pictures, names ----------

  /** A string value under HKEY_CLASSES_ROOT (REG_EXPAND_SZ expanded), or "". */
  function classesString(subkey: string, value: string): string {
    const R = N().advapi32;
    const size = new Uint32Array(1);
    const key = wide(subkey);
    const name = wide(value);
    if (R.RegGetValueW(HKEY_CLASSES_ROOT, key, name, 0x2 /* RRF_RT_REG_SZ */, null, null, size) !== 0 || size[0]! < 2) return "";
    const data = new Uint16Array(Math.ceil(size[0]! / 2));
    if (R.RegGetValueW(HKEY_CLASSES_ROOT, key, name, 0x2, null, data, size) !== 0) return "";
    return fromWide(data);
  }

  /**
   * The name an unpackaged AppUserModelID registered for its notifications
   * (HKCR\AppUserModelId\<id>\DisplayName, an indirect "@dll,-id" string resolved), or "".
   */
  function registeredAppName(aumid: string): string {
    const value = classesString(`AppUserModelId\\${aumid}`, "DisplayName").trim();
    if (!value.startsWith("@")) return value;
    const out = new Uint16Array(512);
    return N().shlwapi.SHLoadIndirectString(wide(value), out, out.length, null) === 0 ? fromWide(out).trim() : "";
  }

  /** The name Start shows for an app (shell:AppsFolder\<id>, IShellItem::GetDisplayName), or "". */
  function appsFolderName(app: string): string {
    ensureCom();
    const out = new BigUint64Array(1);
    if (N().shell32.SHCreateItemFromParsingName(wide(`shell:AppsFolder\\${app}`), null, IID_IShellItem, out) !== 0 || !out[0]) return "";
    const item = Number(out[0]);
    try {
      out[0] = 0n;
      if (vcall(item, 5 /* GetDisplayName */, ["u32", "ptr"], 0 /* SIGDN_NORMALDISPLAY */, out) !== 0 || !out[0]) return "";
      try {
        return wideAt(Number(out[0]), 1024).trim();
      } finally {
        N().ole32.CoTaskMemFree(Number(out[0]));
      }
    } finally {
      release(item);
    }
  }

  const senders = new Map<string, string>();
  /**
   * Who sent a toast, by the name Action Center shows: a secondary sender's own (Phone Link's
   * "WhatsApp"), an unpackaged AppUserModelID's registered DisplayName, the name Start shows for the
   * app, else the ID's last part.
   */
  function sender(row: StoredToast, app: string): string {
    if (row.name) return row.name;
    let name = senders.get(row.aumid);
    if (name === undefined) {
      name = registeredAppName(row.aumid) || appsFolderName(app) || app.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").replace(/^.*!/, "");
      senders.set(row.aumid, name);
    }
    return name;
  }

  /** Whether `scheme` is registered as a URL protocol (HKCR\<scheme> holds "URL Protocol"). */
  function isUrlProtocol(scheme: string): boolean {
    if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme)) return false;
    return N().advapi32.RegGetValueW(HKEY_CLASSES_ROOT, wide(scheme), wide("URL Protocol"), 0xffff /* RRF_RT_ANY */, null, null, null) === 0;
  }

  const packageRoots = new Map<string, string>();
  /** The install folder of a package family's package, or "" (GetPackagesByPackageFamily, GetPackagePathByFullName). */
  function packageRoot(family: string): string {
    let root = packageRoots.get(family);
    if (root !== undefined) return root;
    root = "";
    const K = N().kernel32;
    const count = new Uint32Array(1);
    const length = new Uint32Array(1);
    const name = wide(family);
    if (K.GetPackagesByPackageFamily(name, count, null, length, null) === ERROR_INSUFFICIENT_BUFFER && count[0] && length[0]) {
      const names = new BigUint64Array(count[0]);
      const buffer = new Uint16Array(length[0]);
      if (K.GetPackagesByPackageFamily(name, count, names, length, buffer) === 0 && count[0]) {
        const fullName = wideAt(Number(names[0]!), length[0]);
        const pathLength = new Uint32Array(1);
        if (fullName && K.GetPackagePathByFullName(wide(fullName), pathLength, null) === ERROR_INSUFFICIENT_BUFFER && pathLength[0]) {
          const path = new Uint16Array(pathLength[0]);
          if (K.GetPackagePathByFullName(wide(fullName), pathLength, path) === 0) root = fromWide(path);
        }
      }
    }
    packageRoots.set(family, root);
    return root;
  }

  /** A picture file on a fixed drive, of an image type and at most IMAGE_MAX_BYTES. */
  function pictureFile(path: string): boolean {
    if (!IMAGE_TYPES.has(extname(path).toLowerCase())) return false;
    if (N().kernel32.GetDriveTypeW(wide(`${path.slice(0, 2)}\\`)) !== 3 /* DRIVE_FIXED */) return false;
    try {
      const stat = statSync(path);
      return stat.isFile() && stat.size > 0 && stat.size <= IMAGE_MAX_BYTES;
    } catch {
      return false;
    }
  }

  /** The first of a toast's pictures found on this PC (see imageCandidate), or undefined. `family`: the sending package's, "" for a desktop app. */
  function resolvePicture(sources: readonly string[], family: string): string | undefined {
    for (const src of sources) {
      const path = imageCandidate(src, family, packageRoot);
      if (!path) continue;
      if (pictureFile(path)) return path;
      const packaged = !/^(file:|[a-z]:)/i.test(src.trim());
      const variant = packaged && !existsSync(path) ? qualifiedVariant(path) : null;
      if (variant && pictureFile(variant)) return variant;
    }
    return undefined;
  }

  // ---------- WinRT: UserNotificationListener ----------

  let listenerObject = 0;

  /** The listener (UserNotificationListener.Current), kept while its calls succeed. */
  function listener(): number {
    if (listenerObject) return listenerObject;
    ensureCom();
    const C = N().combase;
    const out = new BigUint64Array(1);
    check(C.WindowsCreateString(wide(LISTENER_CLASS), LISTENER_CLASS.length, out), "WindowsCreateString");
    const name = Number(out[0]);
    try {
      out[0] = 0n;
      check(C.RoGetActivationFactory(name, IID_IUserNotificationListenerStatics, out), "RoGetActivationFactory");
      const statics = Number(out[0]);
      try {
        listenerObject = take(statics, 6, "IUserNotificationListenerStatics.get_Current");
      } finally {
        release(statics);
      }
    } finally {
      C.WindowsDeleteString(name);
    }
    return listenerObject;
  }

  /** A listener call failed: drop it (the service may have restarted) for the next call, and say so once. */
  function failed(error: unknown) {
    const object = listenerObject;
    listenerObject = 0;
    try {
      if (object) release(object);
    } catch {}
    report(error instanceof Error ? error.message : String(error));
  }

  /**
   * Waits for an IAsyncOperation, then reads it with `result`. Its status is read every POLL_MS
   * instead of a Completed delegate: this thread then hands no callback to the platform, and the
   * operation and its IAsyncInfo are released here once it ends, fails or is cancelled after `ms`.
   */
  async function completion<T>(op: number, ms: number, result: (op: number) => T): Promise<T> {
    try {
      const info = take(op, 0, "QueryInterface(IAsyncInfo)", ["ptr"], IID_IAsyncInfo);
      try {
        const status = new Int32Array(1);
        const end = Date.now() + ms;
        for (;;) {
          check(vcall(info, 7 /* get_Status */, ["ptr"], status), "IAsyncInfo.get_Status");
          if (status[0] !== ASYNC_STARTED) break;
          if (Date.now() >= end) {
            vcall(info, 9 /* Cancel */, []);
            throw new WinRtError("operation timed out", 0);
          }
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
        if (status[0] !== ASYNC_COMPLETED) {
          const code = new Int32Array(1);
          if (status[0] === ASYNC_ERROR) vcall(info, 8 /* get_ErrorCode */, ["ptr"], code);
          throw new WinRtError(`operation status ${status[0]}`, code[0]!);
        }
        return result(op);
      } finally {
        vcall(info, 10 /* Close */, []);
        release(info);
      }
    } finally {
      release(op);
    }
  }

  /** Whether the listener may read and remove notifications: GetAccessStatus, RequestAccessAsync while the user has not decided. */
  async function listenerAccess(): Promise<ListenerAccess> {
    try {
      const self = listener();
      const status = new Int32Array(1);
      check(vcall(self, GET_ACCESS_STATUS, ["ptr"], status), "GetAccessStatus");
      if (status[0] === ACCESS_ALLOWED) return "allowed";
      if (status[0] === ACCESS_DENIED) return "denied";
      const op = take(self, REQUEST_ACCESS, "RequestAccessAsync");
      const answer = await completion(op, ACCESS_MS, (done) => {
        const value = new Int32Array(1);
        check(vcall(done, 8 /* GetResults */, ["ptr"], value), "RequestAccessAsync.GetResults");
        return value[0];
      });
      return answer === ACCESS_ALLOWED ? "allowed" : "denied";
    } catch (error) {
      failed(error);
      return "unavailable";
    }
  }

  /**
   * The ids of the toasts Windows holds now (GetNotificationsAsync(Toast)), or null when it cannot say
   * within `ms`. Slow: the service builds each toast for it (about 90 ms apiece, measured).
   */
  async function toastIds(ms: number): Promise<number[] | null> {
    try {
      const op = take(listener(), GET_NOTIFICATIONS, "GetNotificationsAsync", ["u32"], 1 /* NotificationKinds.Toast */);
      return await completion(op, ms, (done) => {
        const list = take(done, 8 /* GetResults */, "GetNotificationsAsync.GetResults");
        try {
          const size = new Uint32Array(1);
          check(vcall(list, 7 /* get_Size */, ["ptr"], size), "IVectorView.get_Size");
          const ids: number[] = [];
          const id = new Uint32Array(1);
          for (let i = 0; i < size[0]!; i++) {
            const item = take(list, 6 /* GetAt */, "IVectorView.GetAt", ["u32"], i);
            try {
              check(vcall(item, 8 /* IUserNotification.get_Id */, ["ptr"], id), "IUserNotification.get_Id");
              ids.push(id[0]!);
            } finally {
              release(item);
            }
          }
          return ids;
        } finally {
          release(list);
        }
      });
    } catch (error) {
      failed(error);
      return null;
    }
  }

  /** Removes one toast from Action Center (RemoveNotification). */
  function removeToast(id: number): boolean {
    try {
      check(vcall(listener(), REMOVE_NOTIFICATION, ["u32"], id >>> 0), "RemoveNotification");
      return true;
    } catch (error) {
      failed(error);
      return false;
    }
  }

  /** Removes every toast from Action Center (ClearNotifications). */
  function clearToasts(): boolean {
    try {
      check(vcall(listener(), CLEAR_NOTIFICATIONS, []), "ClearNotifications");
      return true;
    } catch (error) {
      failed(error);
      return false;
    }
  }

  // ---------- The notification database ----------

  /**
   * The toasts in the notification database, in one read-only transaction opened and closed here. A
   * row that does not look as expected is left out; a missing table or column, a lock or any other
   * failure gives { ok: false } instead.
   */
  async function readToastStore(path = DATABASE): Promise<StoreRead> {
    if (!existsSync(path)) return { ok: false, reason: "missing" };
    let db: Awaited<ReturnType<typeof openReadonly>> | undefined;
    try {
      db = await f.openReadonly(path);
      db.all("begin");
      const rows = db.all<ToastRow>(
        "select n.Id as id, n.ArrivalTime / 10000 - 11644473600000 as arrival, typeof(n.ArrivalTime) as arrivalType, " +
          "n.ExpiryTime / 10000 - 11644473600000 as expiry, typeof(n.ExpiryTime) as expiryType, n.PayloadType as payloadType, " +
          "cast(n.Payload as text) as payload, h.PrimaryId as aumid, h.ParentId as parent, h.RecordId as handler " +
          "from Notification n join NotificationHandler h on h.RecordId = n.HandlerId where n.Type = 'toast'",
      );
      const bound = db.all<{ id: unknown; key: unknown; value: unknown }>("select NotificationId as id, Key as key, Value as value from NotificationData");
      const assets = db.all<{ handler: unknown; key: unknown; value: unknown }>(
        "select HandlerId as handler, AssetKey as key, AssetValue as value from HandlerAssets where AssetKey in ('DisplayName', 'LaunchArgs')",
      );
      db.all("commit");
      const data = new Map<unknown, Record<string, string>>();
      for (const row of bound) {
        if (typeof row.key !== "string" || typeof row.value !== "string") continue;
        let values = data.get(row.id);
        if (!values) data.set(row.id, (values = Object.create(null) as Record<string, string>));
        values[row.key] = row.value;
      }
      const handlerAssets = new Map<unknown, { name: string; launchArgs: string }>();
      for (const row of assets) {
        if (typeof row.value !== "string") continue;
        let entry = handlerAssets.get(row.handler);
        if (!entry) handlerAssets.set(row.handler, (entry = { name: "", launchArgs: "" }));
        if (row.key === "DisplayName") entry.name = row.value.trim();
        else entry.launchArgs = row.value.trim();
      }
      const latest = Date.now() + 86_400_000;
      const toasts: StoredToast[] = [];
      for (const row of rows) {
        const { id, arrival, aumid, payload } = row;
        if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || id > 0xffffffff) continue;
        if (row.arrivalType !== "integer" || typeof arrival !== "number" || arrival < EARLIEST || arrival > latest) continue;
        if (typeof aumid !== "string" || !aumid || typeof payload !== "string" || lower(String(row.payloadType)) !== "xml") continue;
        const assetsOf = handlerAssets.get(row.handler);
        toasts.push({
          id,
          aumid,
          parent: typeof row.parent === "string" ? row.parent : "",
          arrival,
          expiry: row.expiryType === "integer" && typeof row.expiry === "number" && row.expiry > EARLIEST ? row.expiry : 0,
          payload,
          data: data.get(id) ?? {},
          name: assetsOf?.name ?? "",
          launchArgs: assetsOf?.launchArgs ?? "",
        });
      }
      return { ok: true, rows: toasts };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const locked = /locked|busy/i.test(message);
      if (!locked) report(`database: ${message}`);
      return { ok: false, reason: locked ? "locked" : "unexpected" };
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }

  /** The toasts as the panel lists them, with access checked first. */
  async function list(): Promise<ToastList> {
    const access = await listenerAccess();
    if (access !== "allowed") return { status: access, items: [], targets: [] };
    const stored = await readToastStore();
    if (!stored.ok) return { status: "unavailable", items: [], targets: [] };
    return { status: "ok", ...toastList(stored.rows, Date.now(), sender, resolvePicture) };
  }

  /** idsAgree over a database read, the listener's list and another read; null when one failed or there was nothing to compare. */
  async function checkIds(): Promise<boolean | null> {
    const before = await readToastStore();
    if (!before.ok) return null;
    const listed = await toastIds(10_000 + 250 * before.rows.length);
    const after = await readToastStore();
    if (!listed || !after.ok) return null;
    return idsAgree(before.rows, listed, after.rows, Date.now());
  }

  return { list, checkIds, removeToast, clearToasts, readToastStore, isUrlProtocol, registeredAppName, resolvePicture, listenerAccess, toastIds };
}

// ---------- The worker ----------

export type Request = { seq: number; op: "list" | "checkIds" | "clear" } | { seq: number; op: "remove"; id: number };
export type Reply = { seq: number; value?: unknown; error?: string };

/** Answers one request on the core's thread. */
export function answer(core: ReturnType<typeof notificationsCore>, request: Request): Promise<unknown> {
  switch (request.op) {
    case "list":
      return core.list();
    case "checkIds":
      return core.checkIds();
    case "remove":
      return Promise.resolve(core.removeToast(request.id));
    case "clear":
      return Promise.resolve(core.clearToasts());
  }
}

/** The worker's loop: each request answered as it settles (a slow id check does not hold a list back). */
export function serve(f: NotificationsFfi) {
  const core = notificationsCore(f);
  const scope = globalThis as unknown as { onmessage: (event: MessageEvent<Request>) => void; postMessage: (reply: Reply) => void };
  scope.onmessage = (event) => {
    const { seq } = event.data;
    answer(core, event.data).then(
      (value) => scope.postMessage({ seq, value }),
      (error) => scope.postMessage({ seq, error: error instanceof Error ? error.message : String(error) }),
    );
  };
}
