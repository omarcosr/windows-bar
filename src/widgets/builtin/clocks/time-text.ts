import { formatTime } from "../../../native/locale-format";

/** A clock's hour format: Windows' regional format, or always 24 h or 12 h. */
export type HourFormat = "system" | "24" | "12";

const pad = (n: number) => String(n).padStart(2, "0");

/** The 24-hour Windows format? Read from the user's short time picture via a probe at 13:00. */
function systemIs24h() {
  const probe = new Date(2000, 0, 1, 13, 0, 0);
  return /13/.test(formatTime(probe));
}

/**
 * Hours, minutes, seconds and an AM/PM suffix for the clock faces that draw digits themselves.
 * "system" follows Windows' regional format (24 h or 12 h); `utc` reads the UTC fields (zones).
 */
export function clockParts(d: Date, format: HourFormat, utc = false) {
  const h24 = utc ? d.getUTCHours() : d.getHours();
  const m = utc ? d.getUTCMinutes() : d.getMinutes();
  const s = utc ? d.getUTCSeconds() : d.getSeconds();
  const twelve = format === "12" || (format === "system" && !systemIs24h());
  const h = twelve ? h24 % 12 || 12 : h24;
  return { hh: twelve ? String(h) : pad(h), mm: pad(m), ss: pad(s), suffix: twelve ? (h24 < 12 ? "AM" : "PM") : "" };
}

/** Text time: Windows' own formatting for "system", else HH:MM(:SS) [AM/PM]. */
export function timeText(d: Date, format: HourFormat, options: { seconds?: boolean; utc?: boolean } = {}) {
  if (format === "system") return formatTime(d, options);
  const p = clockParts(d, format, options.utc);
  return `${p.hh}:${p.mm}${options.seconds ? `:${p.ss}` : ""}${p.suffix ? ` ${p.suffix}` : ""}`;
}
