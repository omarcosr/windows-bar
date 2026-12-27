import { expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { zoneOffset } from "../src/native/clocks";

/**
 * A Windows zone's offset as Windows itself gives it, in the years where a zone's rules change: the
 * reference is the zone's full dynamic rules (EnumDynamicTimeZoneInformation) through
 * SystemTimeToTzSpecificLocalTimeEx, which picks each instant's year itself.
 */
const k32 = {
  ...dlopen("advapi32.dll", { EnumDynamicTimeZoneInformation: { args: ["u32", "ptr"], returns: "u32" } }).symbols,
  ...dlopen("kernel32.dll", { SystemTimeToTzSpecificLocalTimeEx: { args: ["ptr", "ptr", "ptr"], returns: "i32" } }).symbols,
};
/** sizeof(DYNAMIC_TIME_ZONE_INFORMATION); TimeZoneKeyName (WCHAR[128]) at 172. */
const DTZI_SIZE = 432;

function zones() {
  const all = new Map<string, Uint8Array>();
  for (let i = 0; ; i++) {
    const dtzi = new Uint8Array(DTZI_SIZE);
    if (k32.EnumDynamicTimeZoneInformation(i, dtzi) !== 0) return all;
    const name = Buffer.from(dtzi.subarray(172, 428)).toString("utf16le");
    all.set(name.slice(0, name.indexOf("\0")), dtzi);
  }
}

function reference(dtzi: Uint8Array, at: Date) {
  const utc = new Uint16Array([at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDay(), at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes(), 0, 0]);
  const local = new Uint16Array(8);
  if (!k32.SystemTimeToTzSpecificLocalTimeEx(dtzi, new Uint8Array(utc.buffer), new Uint8Array(local.buffer))) throw new Error("no local time");
  return (Date.UTC(local[0]!, local[1]! - 1, local[3]!, local[4]!, local[5]!) - Date.UTC(utc[0]!, utc[1]! - 1, utc[3]!, utc[4]!, utc[5]!)) / 60_000;
}

test("a zone whose rules change at New Year has the offset Windows gives it", () => {
  // Fiji kept daylight time into January 2021, then had none; Jordan left it for good in 2022.
  expect(zoneOffset("Fiji Standard Time", new Date("2020-12-31T12:18Z"))).toBe(13 * 60);
  expect(zoneOffset("Jordan Standard Time", new Date("2021-12-31T22:05Z"))).toBe(2 * 60);
  expect(zoneOffset("Nowhere Standard Time", new Date("2024-06-01T00:00Z"))).toBeNull();
});

test("every zone matches Windows' own conversion around each New Year", () => {
  const differ: string[] = [];
  let checked = 0;
  for (const [key, dtzi] of zones()) {
    for (let year = 2010; year <= 2027; year++) {
      for (let hour = -15; hour <= 15; hour++) {
        const at = new Date(Date.UTC(year, 0, 1, hour, 7));
        const want = reference(dtzi, at);
        const got = zoneOffset(key, at);
        checked++;
        if (got !== want) differ.push(`${key} ${at.toISOString()}: ${got} != ${want}`);
      }
    }
  }
  expect(checked).toBeGreaterThan(50_000);
  expect(differ.slice(0, 10)).toEqual([]);
}, 60_000);
