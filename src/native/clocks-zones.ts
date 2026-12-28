import { dlopen } from "./ffi";
import { additionalClocks, zoneOffset } from "./clocks";

import { t } from "../i18n";
/**
 * Time zones for the clock widgets, resolved like Windows' own "Additional clocks": the zone is a
 * Windows time zone key ("Tokyo Standard Time") from the system's database, whose rules for the year
 * give the wall clock (clocks.ts zoneOffset), so daylight saving matches what the taskbar clock flyout
 * shows. The widgets pick zones by IANA id; each maps to the Windows key CLDR assigns it
 * (windowsZones.xml).
 */

const kernel32 = dlopen("kernel32.dll", {
  GetLocaleInfoEx: { args: ["ptr", "u32", "ptr", "i32"], returns: "i32" },
});

export interface ZoneOption {
  /** IANA id, or "windows:N" for Windows' additional clock N (0 or 1). */
  value: string;
  label: string;
  /** Windows time zone key. */
  windows?: string;
}

/** IANA zones offered by the widgets, with their CLDR Windows key and a city label in the UI language. */
export const zoneOptions: readonly ZoneOption[] = [
  { value: "windows:0", label: t("native.clocksZones.windowsAdditionalClock1") },
  { value: "windows:1", label: t("native.clocksZones.windowsAdditionalClock2") },
  { value: "UTC", label: "UTC", windows: "UTC" },
  { value: "America/Sao_Paulo", label: t("native.clocksZones.saoPaulo"), windows: "E. South America Standard Time" },
  { value: "America/Manaus", label: t("native.clocksZones.manaus"), windows: "SA Western Standard Time" },
  { value: "America/Argentina/Buenos_Aires", label: t("native.clocksZones.buenosAires"), windows: "Argentina Standard Time" },
  { value: "America/Santiago", label: t("native.clocksZones.santiago"), windows: "Pacific SA Standard Time" },
  { value: "America/Bogota", label: t("native.clocksZones.bogota"), windows: "SA Pacific Standard Time" },
  { value: "America/Mexico_City", label: t("native.clocksZones.mexicoCity"), windows: "Central Standard Time (Mexico)" },
  { value: "America/New_York", label: t("native.clocksZones.newYork"), windows: "Eastern Standard Time" },
  { value: "America/Chicago", label: t("native.clocksZones.chicago"), windows: "Central Standard Time" },
  { value: "America/Denver", label: t("native.clocksZones.denver"), windows: "Mountain Standard Time" },
  { value: "America/Los_Angeles", label: t("native.clocksZones.losAngeles"), windows: "Pacific Standard Time" },
  { value: "Europe/London", label: t("native.clocksZones.london"), windows: "GMT Standard Time" },
  { value: "Europe/Lisbon", label: t("native.clocksZones.lisbon"), windows: "GMT Standard Time" },
  { value: "Europe/Paris", label: t("native.clocksZones.paris"), windows: "Romance Standard Time" },
  { value: "Europe/Madrid", label: t("native.clocksZones.madrid"), windows: "Romance Standard Time" },
  { value: "Europe/Berlin", label: t("native.clocksZones.berlin"), windows: "W. Europe Standard Time" },
  { value: "Europe/Moscow", label: t("native.clocksZones.moscow"), windows: "Russian Standard Time" },
  { value: "Africa/Johannesburg", label: t("native.clocksZones.johannesburg"), windows: "South Africa Standard Time" },
  { value: "Asia/Dubai", label: t("native.clocksZones.dubai"), windows: "Arabian Standard Time" },
  { value: "Asia/Kolkata", label: t("native.clocksZones.mumbai"), windows: "India Standard Time" },
  { value: "Asia/Shanghai", label: t("native.clocksZones.shanghai"), windows: "China Standard Time" },
  { value: "Asia/Singapore", label: t("native.clocksZones.singapore"), windows: "Singapore Standard Time" },
  { value: "Asia/Tokyo", label: t("native.clocksZones.tokyo"), windows: "Tokyo Standard Time" },
  { value: "Australia/Sydney", label: t("native.clocksZones.sydney"), windows: "AUS Eastern Standard Time" },
  { value: "Pacific/Auckland", label: t("native.clocksZones.auckland"), windows: "New Zealand Standard Time" },
];

export interface ZoneTime {
  label: string;
  /** Minutes ahead of UTC right now. */
  offset: number;
  /** The zone's wall clock in the UTC fields (getUTCHours() etc.); format with `{ utc: true }`. */
  wall: Date;
}

/** The current wall clock of a zone option, or null when the zone or the additional clock is missing. */
export function zoneTime(value: string, now = new Date()): ZoneTime | null {
  let label: string;
  let offset: number | null;
  if (value.startsWith("windows:")) {
    const clock = additionalClocks(now)[Number(value.slice(8))];
    if (!clock) return null;
    label = clock.name;
    offset = clock.offset;
  } else {
    const option = zoneOptions.find((z) => z.value === value);
    if (!option?.windows) return null;
    label = option.label;
    offset = zoneOffset(option.windows, now);
  }
  if (offset === null) return null;
  return { label, offset, wall: new Date(now.getTime() + offset * 60_000) };
}

/** "UTC−3", "UTC+5:30". */
export function utcLabel(offset: number) {
  if (offset === 0) return "UTC";
  const sign = offset < 0 ? "−" : "+";
  const abs = Math.abs(offset);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

const LOCALE_IFIRSTDAYOFWEEK = 0x100c;
const localeOut = new Uint16Array(8);

/**
 * The user's first day of the week (Settings > Time & language > Language & region > Regional
 * format), as a JS weekday (0 = Sunday). Windows stores 0 = Monday … 6 = Sunday.
 */
export function firstDayOfWeek(): number {
  const n = kernel32.symbols.GetLocaleInfoEx(null, LOCALE_IFIRSTDAYOFWEEK, new Uint8Array(localeOut.buffer), localeOut.length);
  const win = n > 1 ? Number(Buffer.from(localeOut.buffer, 0, (n - 1) * 2).toString("utf16le")) : 6;
  return Number.isFinite(win) ? (win + 1) % 7 : 0;
}

