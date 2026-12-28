import { appConfigDirectory } from "@tarve/core";
import { join } from "node:path";
import { inspect } from "node:util";
import { labelTask } from "../native/ffi";
import { barDisplay } from "../runtime/bar";
import { exitApp, onExit } from "./exit";
import { appendCapped, localStamp } from "./log-file";

/**
 * Keeps what the app reports with console.error (unhandled rejections and exceptions, the app's
 * onError, a worker that failed) in errors.log in the app's data folder: the shipped exe has no
 * console, so it was lost. Each entry has its local time and stack, credentials masked (mask), and
 * lands a second later, one write per batch, or at exit. An error identical to one already
 * written is only counted, the count written at most once a minute; past 30 new errors in a minute
 * the rest are only counted too. Imported first (main.tsx): the config's load errors come early.
 */
// Not config.ts's configDir: importing it loads the config, and its errors would come before this hook.
const LOG = join(appConfigDirectory("windows-bar"), "errors.log");
const MAX_BYTES = 512 * 1024;
const FLUSH_MS = 1000;
const MINUTE = 60_000;
const NEW_PER_MINUTE = 30;
const ENTRY_CHARS = 8000;
const KEY_CHARS = 4096;
const RECENT = 200;
const REDACTED = "[redacted]";
/** Each bar's process writes to the same log (runtime/bar.ts): the lines of another display's bar say which. */
const BAR = barDisplay ? ` [bar ${barDisplay.x},${barDisplay.y}]` : "";

const shown = console.error;
let queue: string[] = [];
/** The errors written lately, by their text, with how often each came again since its last line. */
const recent = new Map<string, { headline: string; count: number; since: number; last: number }>();
let repeatsWritten = 0;
let minuteStart = 0;
let newThisMinute = 0;
let dropped = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let due = Infinity;
let busy = false;
let exiting = false;
let failed = false;
let secrets: (() => Iterable<unknown>) | undefined;

/** Values that are credentials wherever they turn up (the widgets' secret settings): masked in errors.log even in a URL's path. */
export function maskSecrets(values: () => Iterable<unknown>) {
  secrets = values;
}

const SECRET_NAME = /api[-_]?key|secret|token|passw(?:or)?d|pwd|authori[sz]ation|credential|cookie|signature|private[-_]?key|access[-_]?key|session[-_]?id|^auth$/i;
// Also a keyboard key, a setting or an app (key: 'Delete'): a credential only when the value has a key's shape.
const KEY_NAME = /^(?:key|appid)$/i;
const KEY_SHAPE = /^(?=.*\d)(?=.*[A-Za-z])[\w.~+/=-]{16,}$/;
// A credential is a string: a number beside a secret's name is a count or an id (input_tokens: 1234, sessionId: 5), but a password may be digits.
const NUMBER = /^-?\d+(?:\.\d+)?$/;
const PASSWORD_NAME = /passw(?:or)?d|pwd/i;
// Look random but a diagnosis needs them: a GUID or CLSID, an app package's family name (Microsoft.WindowsTerminal_8wekyb3d8bbwe).
const WINDOWS_ID = /^(?:[\dA-Fa-f]{8}(?:-[\dA-Fa-f]{4}){3}-[\dA-Fa-f]{12}|[\w.-]*_[0-9a-hjkmnp-tv-z]{13})$/;
// In a URL, `code` is an OAuth grant and `sig` a signed link's signature.
const SECRET_QUERY_NAME = /^(?:key|auth|appid|code|sig)$/i;
const USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const QUERY = /([?&#;])([\w.%-]+)=([^&#\s"'`<>]*)/g;
const SCHEME = /\b(Bearer|Basic|Digest)\s+[\w.~+/=-]{8,}/gi;
// A name starts only where no name character comes before it: a long run of them is tried once, not at each of its characters.
const PAIR = /(?<![\w.-])(["']?)([\w.-]{1,64})\1(\s*(?:=>|[:=])\s*)("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`\n]*`|(?:(?:Bearer|Basic|Digest)\s+)?[^\s"'`,;&(){}[\]]+)/g;
// An API key, a token or a secret link's id with no name beside it: a long run of letters and digits.
const TOKEN = /(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{24,}(?![\w-])/g;

function knownSecrets(): string[] {
  const found = new Set<string>();
  for (const value of secrets?.() ?? []) {
    if (typeof value !== "string") continue;
    for (const part of [value, ...value.split(/[\s,;]+/)]) {
      if (part.length < 6) continue;
      found.add(part);
      found.add(encodeURIComponent(part));
      found.add(JSON.stringify(part).slice(1, -1));
    }
  }
  return [...found].sort((a, b) => b.length - a.length);
}

/** The text with every credential it may hold replaced by [redacted]. */
function mask(text: string, known: readonly string[]) {
  for (const secret of known) text = text.split(secret).join(REDACTED);
  return text
    .replace(USERINFO, `$1${REDACTED}@`)
    .replace(QUERY, (all, lead: string, name: string) => (SECRET_NAME.test(name) || SECRET_QUERY_NAME.test(name) ? `${lead}${name}=${REDACTED}` : all))
    .replace(SCHEME, `$1 ${REDACTED}`)
    .replace(PAIR, (all, quote: string, name: string, between: string, value: string) => {
      const around = /^["'`]/.test(value) ? value[0] : "";
      const bare = around ? value.slice(1, -1) : value;
      const secret = KEY_NAME.test(name)
        ? KEY_SHAPE.test(bare) && !WINDOWS_ID.test(bare)
        : SECRET_NAME.test(name) && (!NUMBER.test(value) || PASSWORD_NAME.test(name));
      return secret ? `${quote}${name}${quote}${between}${around}${REDACTED}${around}` : all;
    })
    .replace(TOKEN, (run) => (WINDOWS_ID.test(run) ? run : REDACTED));
}

const clip = (text: string) => (text.length > ENTRY_CHARS ? `${text.slice(0, ENTRY_CHARS)}… (${text.length - ENTRY_CHARS} more characters)\n` : text);

function schedule(at: number) {
  if (exiting || at >= due) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(flush, Math.max(0, at - Date.now()));
  timer.unref?.();
}

function flush(final = false) {
  clearTimeout(timer);
  timer = undefined;
  due = Infinity;
  try {
    const now = Date.now();
    const known = knownSecrets();
    const lines = queue.map((entry) => clip(mask(entry, known)));
    queue = [];
    const repeated = [...recent.values()].filter((seen) => seen.count);
    if (repeated.length && (final || now - repeatsWritten >= MINUTE)) {
      repeatsWritten = now;
      for (const seen of repeated) {
        lines.push(`${localStamp(now)}${BAR} came ${seen.count} more time(s), ${localStamp(seen.since)} to ${localStamp(seen.last)}: ${mask(seen.headline, known)}\n`);
        seen.count = 0;
      }
    } else if (repeated.length) schedule(repeatsWritten + MINUTE);
    if (dropped && (final || now - minuteStart >= MINUTE)) {
      lines.push(`${localStamp(now)}${BAR} ${dropped} more error(s) not written: over ${NEW_PER_MINUTE} new ones in a minute\n`);
      dropped = 0;
    } else if (dropped) schedule(minuteStart + MINUTE);
    if (lines.length) write(lines.join(""));
  } catch (error) {
    report(error);
  }
}

function write(text: string) {
  try {
    labelTask("errors.log write", () => appendCapped(LOG, text, MAX_BYTES));
  } catch (error) {
    report(error);
  }
}

// To the console as it was: an error here never comes back into this log.
function report(error: unknown) {
  if (failed) return;
  failed = true;
  shown.call(console, "[errors.log]", error);
}

const describe = (value: unknown) => (typeof value === "string" ? value : inspect(value, { depth: 4 }));

function note(args: unknown[]) {
  const now = Date.now();
  // Past what an entry keeps once masked, with room for what masking takes out.
  const text = args.map(describe).join(" ").slice(0, 4 * ENTRY_CHARS);
  const key = text.slice(0, KEY_CHARS);
  const seen = recent.get(key);
  if (seen) {
    recent.delete(key);
    recent.set(key, seen);
    if (!seen.count) seen.since = now;
    seen.count++;
    seen.last = now;
    schedule(Math.max(now + FLUSH_MS, repeatsWritten + MINUTE));
  } else {
    if (now - minuteStart >= MINUTE) {
      minuteStart = now;
      newThisMinute = 0;
    }
    if (newThisMinute >= NEW_PER_MINUTE) {
      dropped++;
      schedule(minuteStart + MINUTE);
    } else {
      newThisMinute++;
      recent.set(key, { headline: text.split("\n", 1)[0]!.slice(0, 300), count: 0, since: now, last: now });
      if (recent.size > RECENT) recent.delete(recent.keys().next().value!);
      queue.push(`${localStamp(now)}${BAR} ${text}\n`);
      schedule(now + FLUSH_MS);
    }
  }
  if (exiting) flush(true);
}

console.error = (...args: unknown[]) => {
  shown.apply(console, args);
  if (busy) return;
  busy = true;
  try {
    note(args);
  } catch (error) {
    report(error);
  } finally {
    busy = false;
  }
};

// Here, at the app's first import: an error while the other modules load comes before main.tsx's
// code runs. Until then it is a start that failed and the process ends (exit 1, as with no handler)
// rather than leave a half-started bar alive.
let loading = true;

/** main.tsx's imports have all run: an error from here on is written and the dock keeps running. */
export function appLoaded() {
  loading = false;
}

const uncaught = (kind: string) => (error: unknown) => {
  try {
    console.error(`[${kind}]`, error);
  } catch {
    // Printing it failed (an inspect of its own that throws). Thrown out of this handler, that ends
    // the process: with 7 for an exception, but with 1 for a rejection, the code of Task Manager's
    // End task. 7 for both: the taskbar watchdog starts the dock again after a crash, never after
    // an end the user chose (watchdog/src/main.rs).
    exitApp(7);
  }
  if (loading) exitApp(1);
};
process.on("uncaughtException", uncaught("uncaughtException"));
process.on("unhandledRejection", uncaught("unhandledRejection"));

onExit(() => {
  exiting = true;
  flush(true);
});
