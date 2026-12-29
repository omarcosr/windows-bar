import i18next from "i18next";
import { dlopen } from "./ffi";
import type { Language } from "../i18n";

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
  LCIDToLocaleName: { args: ["u32", "ptr", "i32", "u32"], returns: "i32" },
});

/**
 * The interface language for a Windows display language (Settings > Time & language > Language &
 * region), a BCP 47 name, by default Windows' own: Portuguese → pt-BR, Japanese → ja-JP, Chinese in
 * Simplified script or of mainland China or Singapore → zh-CN; Traditional Chinese and any other → en-US.
 */
export function windowsDisplayLanguage(name = windowsDisplayName()): Language {
  const [lang, ...rest] = name.toLowerCase().split(/[-_]/);
  if (lang === "pt") return "pt-BR";
  if (lang === "ja") return "ja-JP";
  if (lang !== "zh") return "en-US";
  const script = rest.find((part) => part.length === 4);
  const region = rest.find((part) => part.length === 2);
  if (script) return script === "hans" ? "zh-CN" : "en-US";
  return !region || region === "cn" || region === "sg" ? "zh-CN" : "en-US";
}

function windowsDisplayName(): string {
  return text(kernel32.symbols.LCIDToLocaleName(kernel32.symbols.GetUserDefaultUILanguage(), new Uint8Array(out.buffer), out.length, 0));
}
const advapi32 = dlopen("advapi32.dll", {
  RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
});

const TIME_NOSECONDS = 0x2;
const TIME_NOTIMEMARKER = 0x4;
const DATE_SHORTDATE = 0x1;
const DATE_LONGDATE = 0x2;
const LOCALE_NOUSEROVERRIDE = 0x80000000;
const LOCALE_SLONGDATE = 0x20;
const LOCALE_SMONTHDAY = 0x78;
const LOCALE_SYEARMONTH = 0x1006;

const out = new Uint16Array(128);
const system = new Uint16Array(8);

/** SYSTEMTIME of the date's wall clock; `utc` reads its UTC fields (a zone's time shifted into UTC). */
function systemTime(d: Date, utc = false) {
  if (utc) system.set([d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0]);
  else system.set([d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), 0]);
  return new Uint8Array(system.buffer);
}

const text = (length: number) => (length > 1 ? Buffer.from(out.buffer, 0, (length - 1) * 2).toString("utf16le") : "");

/** A BCP 47 name for the Win32 calls, or null for the user's own regional format (with their overrides). */
const localeName = (locale?: string) => (locale ? Buffer.from(`${locale}\0`, "utf16le") : null);
const override = (flags: number, locale?: string) => (locale ? flags | LOCALE_NOUSEROVERRIDE : flags) >>> 0;

/**
 * The user's short time ("23:24", "11:24 PM"), with seconds only when asked; `locale` asks another
 * region's default; `marker: false` leaves out the AM/PM mark and the space beside it ("11:24").
 */
export function formatTime(d: Date, options: { seconds?: boolean; utc?: boolean; locale?: string; marker?: boolean } = {}): string {
  const flags = (options.seconds ? 0 : TIME_NOSECONDS) | (options.marker === false ? TIME_NOTIMEMARKER : 0);
  return text(kernel32.symbols.GetTimeFormatEx(localeName(options.locale), override(flags, options.locale), systemTime(d, options.utc), null, new Uint8Array(out.buffer), out.length));
}

/** The user's short ("17/11/2026") or long ("terça-feira, 17 de novembro de 2026") date; `locale` asks another region's default. */
export function formatDate(d: Date, style: "short" | "long" = "short", locale?: string): string {
  const flags = style === "long" ? DATE_LONGDATE : DATE_SHORTDATE;
  return text(kernel32.symbols.GetDateFormatEx(localeName(locale), override(flags, locale), systemTime(d), null, new Uint8Array(out.buffer), out.length, null));
}


/**
 * The short date without its year ("19/11"), in Windows' own order and separator: what its
 * vertical taskbar's clock shows under the time.
 */
export function formatDayMonth(d: Date, locale?: string): string {
  return formatDate(d, "short", locale).replace(/^\d{4}[./-]|[./-]\d{2,4}$/, "");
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
 * "shortMonthDay" ("Dec 23", "23 dez", "12月23日"), "weekdayMonthDay" ("Wed, Dec 23", "Qua, 23 dez",
 * "12月23日(水)", "12月23日 周三"), "monthYear" ("December 2026", "2026年12月") and "shortMonthYear"
 * ("Dec 2026", "dez 2026", "2026年12月") follow the interface locale. Dates made only of numbers, and
 * times, stay in the regional format (formatDate, formatTime).
 */
export function formatNamedDate(d: Date, style: "long" | "monthDay" | "shortMonthDay" | "weekdayMonthDay" | "monthYear" | "shortMonthYear", ui: string, region?: Region): string {
  if (style === "long") {
    const own = region ?? userRegion();
    return formatDatePicture(d, languageOf(own.locale) === languageOf(ui) ? own.longDate : localePicture(LOCALE_SLONGDATE, ui), ui);
  }
  if (style === "monthYear") return formatDatePicture(d, localePicture(LOCALE_SYEARMONTH, ui), ui);
  if (style === "shortMonthYear") return formatDatePicture(d, abbreviated(localePicture(LOCALE_SYEARMONTH, ui)), ui);
  const monthDay = localePicture(LOCALE_SMONTHDAY, ui);
  if (style === "monthDay") return formatDatePicture(d, monthDay, ui);
  const short = formatDatePicture(d, abbreviated(monthDay), ui);
  return style === "shortMonthDay" ? short : formatWeekdayDate(d, short, ui);
}

/**
 * A picture with the month's name abbreviated, its quoted connecting words gone: "d 'de' MMMM" →
 * "d MMM". One with the month in digits ("yyyy'年'M'月'") has nothing to abbreviate.
 */
const abbreviated = (picture: string) => (picture.includes("MMMM") ? picture.replace(/\s*'[^']*'\s*/g, " ").replace("MMMM", "MMM").trim() : picture);

/** The weekday as Windows names it in the interface language `ui`, capitalized, no final dot: "Qua" / "Wed", long "Quarta-feira". */
export function formatWeekday(d: Date, ui: string, long = false): string {
  const day = formatDatePicture(d, long ? "dddd" : "ddd", ui).replace(/\.$/, "");
  return day.charAt(0).toUpperCase() + day.slice(1);
}

const LOCALE_SSHORTESTDAYNAME1 = 0x60;
/** The weekday in one letter, for a calendar's column heads: "Q" / "W" / "水" / "三" (Windows' shortest name's first character). */
export function formatNarrowWeekday(d: Date, ui: string): string {
  return localePicture(LOCALE_SSHORTESTDAYNAME1 + ((d.getDay() + 6) % 7), ui).charAt(0).toUpperCase();
}

/**
 * The weekday beside a date already written (`date`: "23/12/2026", "23 dez", "12月23日"), in the
 * order and with the marks of the interface language: "Qua, 23/12/2026", "2026/12/23(水)", "2026/12/23 周三".
 */
export function formatWeekdayDate(d: Date, date: string, ui: string): string {
  const weekday = formatWeekday(d, ui);
  const lang = languageOf(ui);
  return lang === "ja" ? `${date}(${weekday})` : lang === "zh" ? `${date} ${weekday}` : `${weekday}, ${date}`;
}

/** The weekday and the day of the month: "Qua 23", "Wed 23", "23日(水)", "23日 周三". */
export function formatWeekdayDay(d: Date, ui: string): string {
  const lang = languageOf(ui);
  const day = formatNumber(d.getDate());
  // Japanese and Chinese write the day of the month with 日.
  return lang === "ja" || lang === "zh" ? formatWeekdayDate(d, `${day}日`, ui) : `${formatWeekday(d, ui)} ${day}`;
}

/** The month as Windows names it in the interface language `ui`, no final dot: "dez" / "Dec" / "12月", long "dezembro" / "十二月". */
export function formatMonth(d: Date, ui: string, long = false): string {
  const name = formatDatePicture(d, long ? "MMMM" : "MMM", ui).replace(/\.$/, "");
  // Japanese abbreviates the month to its bare number ("12"): its full name ("12月") is as short.
  return /^\d+$/.test(name) ? formatDatePicture(d, "MMMM", ui) : name;
}

let region: string | undefined;
/** The regional format's name for Intl ("pt-BR"); a Windows sort suffix ("es-ES_tradnl") is not one Intl knows. */
export function regionLocale(): string {
  if (region === undefined) {
    const name = userRegion().locale.split("_")[0]!;
    region = name && Intl.NumberFormat.supportedLocalesOf(name).length ? name : "en-US";
  }
  return region;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
/** A number in the regional format ("1.234,5" / "1,234.5") whatever the interface language; `locale` asks another region. */
export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}, locale = regionLocale()): string {
  const key = `${locale} ${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (!format) numberFormats.set(key, (format = new Intl.NumberFormat(locale, options)));
  return format.format(value);
}

/** An amount of `currency` (an ISO code) in the regional format: "US$ 3,50" / "$3.50". */
export function formatMoney(value: number, currency: string, options: Intl.NumberFormatOptions = {}, locale?: string): string {
  return formatNumber(value, { style: "currency", currency: currency.toUpperCase(), ...options }, locale);
}

/** The decimals `currency` (an ISO code) is written with, from Intl's own data: 2 for BRL, 0 for JPY. Throws for a code that is not a currency. */
export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits ?? 2;
}

/**
 * Minutes as the panels write a span, in the interface language (`ui`, by default the running one):
 * "<1 min", "45 min", "2 h 5 min", "2 h", "3 d 4 h". Through i18next itself, which src/i18n sets up
 * as it loads: that module imports this one.
 */
export function formatDuration(minutes: number, locale?: string, ui?: string): string {
  const m = Math.floor(minutes);
  const n = (v: number) => formatNumber(v, {}, locale);
  if (m < 1) return i18next.t("native.duration.lessThanMinute", { lng: ui });
  if (m < 60) return i18next.t("native.duration.minutes", { lng: ui, m: n(m) });
  if (m < 1440) return m % 60 ? i18next.t("native.duration.hoursMinutes", { lng: ui, h: n(Math.floor(m / 60)), m: n(m % 60) }) : i18next.t("native.duration.hours", { lng: ui, h: n(m / 60) });
  const [d, h] = [n(Math.floor(m / 1440)), Math.floor((m % 1440) / 60)];
  return h ? i18next.t("native.duration.daysHours", { lng: ui, d, h: n(h) }) : i18next.t("native.duration.days", { lng: ui, d });
}

/** A Celsius reading as Windows writes a unit, number then space: "45 °C". */
export function formatTemperature(celsius: number, locale?: string): string {
  return `${formatNumber(Math.round(celsius), {}, locale)} °C`;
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
