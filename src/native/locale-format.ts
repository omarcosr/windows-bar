import { dlopen } from "./ffi";

/**
 * Dates and times in the user's Windows regional formats (Settings > Time & language > Language &
 * region > Regional format), formatted by Windows itself, as the taskbar clock does.
 */

const kernel32 = dlopen("kernel32.dll", {
  GetTimeFormatEx: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "i32"], returns: "i32" },
  GetDateFormatEx: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "i32", "ptr"], returns: "i32" },
  GetUserDefaultUILanguage: { args: [], returns: "u16" },
  GetUserDefaultLocaleName: { args: ["ptr", "i32"], returns: "i32" },
  GetLocaleInfoEx: { args: ["ptr", "u32", "ptr", "i32"], returns: "i32" },
});

/** Windows' display language (Settings > Time & language > Language & region) is Portuguese. */
export function windowsDisplayIsPortuguese(): boolean {
  return (kernel32.symbols.GetUserDefaultUILanguage() & 0x3ff) === 0x16 /* LANG_PORTUGUESE */;
}
const advapi32 = dlopen("advapi32.dll", {
  RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
});

const TIME_NOSECONDS = 0x2;
const DATE_SHORTDATE = 0x1;
const DATE_LONGDATE = 0x2;
const LOCALE_NOUSEROVERRIDE = 0x80000000;
const LOCALE_SLONGDATE = 0x20;
const LOCALE_SMONTHDAY = 0x78;

const out = new Uint16Array(128);
const system = new Uint16Array(8);

/** SYSTEMTIME of the date's wall clock; `utc` reads its UTC fields (a zone's time shifted into UTC). */
function systemTime(d: Date, utc = false) {
  if (utc) system.set([d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0]);
  else system.set([d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), 0]);
  return new Uint8Array(system.buffer);
}

const text = (length: number) => (length > 1 ? Buffer.from(out.buffer, 0, (length - 1) * 2).toString("utf16le") : "");

/** The user's short time ("23:24", "11:24 PM"), with seconds only when asked. */
export function formatTime(d: Date, options: { seconds?: boolean; utc?: boolean } = {}): string {
  const flags = options.seconds ? 0 : TIME_NOSECONDS;
  return text(kernel32.symbols.GetTimeFormatEx(null, flags, systemTime(d, options.utc), null, new Uint8Array(out.buffer), out.length));
}

/** The user's short ("17/11/2026") or long ("terça-feira, 17 de novembro de 2026") date. */
export function formatDate(d: Date, style: "short" | "long" = "short"): string {
  const flags = style === "long" ? DATE_LONGDATE : DATE_SHORTDATE;
  return text(kernel32.symbols.GetDateFormatEx(null, flags, systemTime(d), null, new Uint8Array(out.buffer), out.length, null));
}


/**
 * The short date without its year ("19/11"), in Windows' own order and separator: what its
 * vertical taskbar's clock shows under the time.
 */
export function formatDayMonth(d: Date): string {
  return formatDate(d, "short").replace(/^\d{4}[./-]|[./-]\d{2,4}$/, "");
}

/** A date picture, e.g. "ddd" for the abbreviated weekday, in `locale` (a BCP 47 name) or else the user's regional format. */
export function formatDatePicture(d: Date, picture: string, locale?: string): string {
  const name = locale ? Buffer.from(`${locale}\0`, "utf16le") : null;
  return text(kernel32.symbols.GetDateFormatEx(name, 0, systemTime(d), Buffer.from(`${picture}\0`, "utf16le"), new Uint8Array(out.buffer), out.length, null));
}

/** A LOCALE_S* date picture: Windows' default one for `locale`, or with no locale the user's own. */
function localePicture(type: number, locale?: string): string {
  const name = locale ? Buffer.from(`${locale}\0`, "utf16le") : null;
  return text(kernel32.symbols.GetLocaleInfoEx(name, (locale ? type | LOCALE_NOUSEROVERRIDE : type) >>> 0, new Uint8Array(out.buffer), out.length));
}

/** The user's regional format: its locale name ("pt-BR") and their own long date picture. */
export type Region = { locale: string; longDate: string };

export function userRegion(): Region {
  const locale = text(kernel32.symbols.GetUserDefaultLocaleName(new Uint8Array(out.buffer), out.length));
  return { locale, longDate: localePicture(LOCALE_SLONGDATE) };
}

const languageOf = (locale: string) => locale.split("-")[0]!.toLowerCase();

/**
 * A date with weekday or month names, in the interface language `ui` (a BCP 47 name). "long" uses
 * the user's own long date picture when their regional format shares the interface's language,
 * else the interface locale's default one; "monthDay" ("December 23", "23 de dezembro"),
 * "shortMonthDay" ("Dec 23", "23 dez") and "weekdayMonthDay" ("Wed, Dec 23", "Qua, 23 dez") follow
 * the interface locale. Dates made only of numbers, and times, stay in the regional format
 * (formatDate, formatTime).
 */
export function formatNamedDate(d: Date, style: "long" | "monthDay" | "shortMonthDay" | "weekdayMonthDay", ui: string, region?: Region): string {
  if (style === "long") {
    const own = region ?? userRegion();
    return formatDatePicture(d, languageOf(own.locale) === languageOf(ui) ? own.longDate : localePicture(LOCALE_SLONGDATE, ui), ui);
  }
  const monthDay = localePicture(LOCALE_SMONTHDAY, ui);
  if (style === "monthDay") return formatDatePicture(d, monthDay, ui);
  // Abbreviated, the quoted connecting words go: "d 'de' MMMM" → "d MMM".
  const short = monthDay.replace(/\s*'[^']*'\s*/g, " ").replace("MMMM", "MMM").trim();
  if (style === "shortMonthDay") return formatDatePicture(d, short, ui);
  const line = formatDatePicture(d, `ddd, ${short}`, ui);
  return line.charAt(0).toUpperCase() + line.slice(1);
}

const HKCU = 0xffffffff80000001n;
const dword = new Uint32Array(1);
const size = new Uint32Array(1);

/** Settings > Personalization > Taskbar > "Show seconds in system tray clock". */
export function clockShowsSeconds(): boolean {
  size[0] = 4;
  const status = advapi32.symbols.RegGetValueW(
    HKCU,
    Buffer.from("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\0", "utf16le"),
    Buffer.from("ShowSecondsInSystemClock\0", "utf16le"),
    0x10 /* RRF_RT_DWORD */,
    null,
    new Uint8Array(dword.buffer),
    new Uint8Array(size.buffer),
  );
  return status === 0 && dword[0] === 1;
}
