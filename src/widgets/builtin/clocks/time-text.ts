import { language } from "../../../i18n";
import { formatTime } from "../../../native/locale-format";

/** A clock's hour format: Windows' regional format, or always 24 h or 12 h. */
export type HourFormat = "system" | "24" | "12";

const pad = (n: number) => String(n).padStart(2, "0");

const meridiems = new Map<string, { text: string; before: boolean }>();
/** AM or PM as the interface language writes it, and whether before the time: "PM" after "6:00", "午後" before it. */
function meridiem(pm: boolean) {
  const key = `${language} ${pm}`;
  let found = meridiems.get(key);
  if (!found) {
    const parts = new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(2000, 0, 1, pm ? 18 : 6));
    const at = parts.findIndex((p) => p.type === "dayPeriod");
    meridiems.set(key, (found = { text: parts[at]?.value ?? (pm ? "PM" : "AM"), before: at >= 0 && at < parts.findIndex((p) => p.type === "hour") }));
  }
  return found;
}

/** The 24-hour Windows format? Read from the user's short time picture via a probe at 13:00. */
function systemIs24h() {
  const probe = new Date(2000, 0, 1, 13, 0, 0);
  return /13/.test(formatTime(probe));
}

/**
 * Hours, minutes, seconds and an AM/PM mark (in the interface language) for the clock faces that
 * draw digits themselves. "system" follows Windows' regional format (24 h or 12 h); `utc` reads the
 * UTC fields (zones).
 */
export function clockParts(d: Date, format: HourFormat, utc = false) {
  const h24 = utc ? d.getUTCHours() : d.getHours();
  const m = utc ? d.getUTCMinutes() : d.getMinutes();
  const s = utc ? d.getUTCSeconds() : d.getSeconds();
  const twelve = format === "12" || (format === "system" && !systemIs24h());
  const h = twelve ? h24 % 12 || 12 : h24;
  const mark = twelve ? meridiem(h24 >= 12) : { text: "", before: false };
  return { hh: twelve ? String(h) : pad(h), mm: pad(m), ss: pad(s), suffix: mark.text, suffixBefore: mark.before };
}

/**
 * Text time: Windows' own formatting for "system", else HH:MM(:SS) with AM/PM where the language puts
 * it ("6:00 PM", "午後6:00"); `marker: false` leaves AM/PM out.
 */
export function timeText(d: Date, format: HourFormat, options: { seconds?: boolean; utc?: boolean; marker?: boolean } = {}) {
  if (format === "system") return formatTime(d, options);
  const p = clockParts(d, format, options.utc);
  const time = `${p.hh}:${p.mm}${options.seconds ? `:${p.ss}` : ""}`;
  return !p.suffix || options.marker === false ? time : p.suffixBefore ? `${p.suffix}${time}` : `${time} ${p.suffix}`;
}
