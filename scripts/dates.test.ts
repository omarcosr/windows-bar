import { expect, test } from "bun:test";
// Sets up i18next, which writes the spans (formatDuration).
import "../src/i18n";
import {
  formatDate,
  formatDayMonth,
  formatDuration,
  formatMoney,
  formatMonth,
  formatNamedDate,
  formatNarrowWeekday,
  formatNumber,
  formatTemperature,
  formatTime,
  formatWeekday,
  formatWeekdayDate,
  formatWeekdayDay,
  windowsDisplayLanguage,
  type Region,
} from "../src/native/locale-format";

// Wednesday, 23 December 2026, 18:00.
const day = new Date(2026, 11, 23, 18, 0);
// Regional formats as a user may have set them, each with its own long date picture.
const brazil: Region = { locale: "pt-BR", longDate: "d' de 'MMMM' de 'yyyy" };
const us: Region = { locale: "en-US", longDate: "dddd d MMMM yyyy" };

test("an English interface writes weekday and month names in English, whatever the region", () => {
  for (const region of [brazil, us]) {
    expect(formatNamedDate(day, "monthDay", "en-US", region)).toBe("December 23");
    expect(formatNamedDate(day, "shortMonthDay", "en-US", region)).toBe("Dec 23");
    expect(formatNamedDate(day, "weekdayMonthDay", "en-US", region)).toBe("Wed, Dec 23");
  }
});

test("a Portuguese interface writes weekday and month names in Portuguese, whatever the region", () => {
  for (const region of [brazil, us]) {
    expect(formatNamedDate(day, "monthDay", "pt-BR", region)).toBe("23 de dezembro");
    expect(formatNamedDate(day, "shortMonthDay", "pt-BR", region)).toBe("23 dez");
    expect(formatNamedDate(day, "weekdayMonthDay", "pt-BR", region)).toBe("Qua, 23 dez");
  }
});

test("the long date keeps the user's own picture only when the region shares the interface's language", () => {
  expect(formatNamedDate(day, "long", "en-US", us)).toBe("Wednesday 23 December 2026");
  expect(formatNamedDate(day, "long", "en-US", brazil)).toBe("Wednesday, December 23, 2026");
  expect(formatNamedDate(day, "long", "pt-BR", brazil)).toBe("23 de dezembro de 2026");
  expect(formatNamedDate(day, "long", "pt-BR", us)).toBe("quarta-feira, 23 de dezembro de 2026");
});

// Intl puts a no-break space between currency and amount; the eye reads a space.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

/** What a tile or tip shows for `day` with the interface in `ui` and the regional format `region`. */
const shown = (ui: string, region: string) => ({
  weekday: formatWeekday(day, ui),
  time: formatTime(day, { locale: region }),
  date: formatDate(day, "short", region),
  dayMonth: formatDayMonth(day, region),
  number: formatNumber(1234.5, {}, region),
  money: plain(formatMoney(3.5, "USD", {}, region)),
  duration: formatDuration(125, region, ui),
  temperature: formatTemperature(45.4, region),
});

test("an English interface on a Brazilian region: names in English, numbers, dates and hours as the region writes them", () => {
  expect(shown("en-US", "pt-BR")).toEqual({ weekday: "Wed", time: "18:00", date: "23/12/2026", dayMonth: "23/12", number: "1.234,5", money: "US$ 3,50", duration: "2 h 5 min", temperature: "45 °C" });
});

test("a Portuguese interface on a US region: names in Portuguese, numbers, dates and hours as the region writes them", () => {
  expect(shown("pt-BR", "en-US")).toEqual({ weekday: "Qua", time: "6:00 PM", date: "12/23/2026", dayMonth: "12/23", number: "1,234.5", money: "$3.50", duration: "2 h 5 min", temperature: "45 °C" });
});

test("spans read as the panels write them, and the month heading in the interface language", () => {
  for (const ui of ["pt-BR", "en-US"]) expect([0.5, 45, 60, 125, 1440, 1500].map((m) => formatDuration(m, "pt-BR", ui))).toEqual(["<1 min", "45 min", "1 h", "2 h 5 min", "1 d", "1 d 1 h"]);
  expect(formatNamedDate(day, "monthYear", "pt-BR", brazil)).toBe("dezembro de 2026");
  expect(formatNamedDate(day, "monthYear", "en-US", brazil)).toBe("December 2026");
});

const japan: Region = { locale: "ja-JP", longDate: "yyyy'年'M'月'd'日'" };
const china: Region = { locale: "zh-CN", longDate: "yyyy'年'M'月'd'日'" };
/** The week of `day`, Sunday first. */
const week = Array.from({ length: 7 }, (_, i) => new Date(2026, 11, 20 + i));

test("Japanese and Chinese interfaces write dates in their own order, whatever the region", () => {
  for (const region of [brazil, us, japan]) {
    expect(formatNamedDate(day, "monthDay", "ja-JP", region)).toBe("12月23日");
    expect(formatNamedDate(day, "shortMonthDay", "ja-JP", region)).toBe("12月23日");
    expect(formatNamedDate(day, "weekdayMonthDay", "ja-JP", region)).toBe("12月23日(水)");
    expect(formatNamedDate(day, "monthYear", "ja-JP", region)).toBe("2026年12月");
    expect(formatNamedDate(day, "shortMonthYear", "ja-JP", region)).toBe("2026年12月");
  }
  for (const region of [brazil, us, china]) {
    expect(formatNamedDate(day, "shortMonthDay", "zh-CN", region)).toBe("12月23日");
    expect(formatNamedDate(day, "weekdayMonthDay", "zh-CN", region)).toBe("12月23日 周三");
    expect(formatNamedDate(day, "monthYear", "zh-CN", region)).toBe("2026年12月");
    expect(formatNamedDate(day, "shortMonthYear", "zh-CN", region)).toBe("2026年12月");
  }
  expect(formatNamedDate(day, "long", "ja-JP", japan)).toBe("2026年12月23日");
  expect(formatNamedDate(day, "long", "zh-CN", brazil)).toBe("2026年12月23日");
});

test("the weekday beside a date, in each language's order and marks", () => {
  const beside = (ui: string, region: string) => formatWeekdayDate(day, formatDate(day, "short", region), ui);
  expect(beside("pt-BR", "pt-BR")).toBe("Qua, 23/12/2026");
  expect(beside("en-US", "en-US")).toBe("Wed, 12/23/2026");
  expect(beside("ja-JP", "ja-JP")).toBe("2026/12/23(水)");
  expect(beside("zh-CN", "zh-CN")).toBe("2026/12/23 周三");
  expect(formatWeekdayDate(day, formatDayMonth(day, "ja-JP"), "ja-JP")).toBe("12/23(水)");
  expect(["pt-BR", "en-US", "ja-JP", "zh-CN"].map((ui) => formatWeekdayDay(day, ui))).toEqual(["Qua 23", "Wed 23", "23日(水)", "23日 周三"]);
});

test("month names, narrow and truncated weekdays read in every language", () => {
  expect(["pt-BR", "en-US", "ja-JP", "zh-CN"].map((ui) => formatMonth(day, ui))).toEqual(["dez", "Dec", "12月", "12月"]);
  expect(["pt-BR", "en-US", "ja-JP", "zh-CN"].map((ui) => formatMonth(day, ui, true))).toEqual(["dezembro", "December", "12月", "十二月"]);
  expect(["pt-BR", "en-US", "ja-JP", "zh-CN"].map((ui) => week.map((d) => formatNarrowWeekday(d, ui)).join(" "))).toEqual(["D S T Q Q S S", "S M T W T F S", "日 月 火 水 木 金 土", "日 一 二 三 四 五 六"]);
  // The week strip's heads: the abbreviated weekday cut to three characters.
  expect(["pt-BR", "en-US", "ja-JP", "zh-CN"].map((ui) => formatWeekday(day, ui).slice(0, 3))).toEqual(["Qua", "Wed", "水", "周三"]);
  expect(["ja-JP", "zh-CN"].map((ui) => formatWeekday(day, ui, true))).toEqual(["水曜日", "星期三"]);
});

test("the interface follows Windows' display language: Portuguese, Japanese, Simplified Chinese, else English", () => {
  const cases: Record<string, string> = {
    "pt-BR": "pt-BR", "pt-PT": "pt-BR",
    "ja-JP": "ja-JP", ja: "ja-JP",
    "zh-CN": "zh-CN", "zh-SG": "zh-CN", "zh-Hans": "zh-CN", "zh-Hans-HK": "zh-CN", zh: "zh-CN",
    "zh-TW": "en-US", "zh-HK": "en-US", "zh-MO": "en-US", "zh-Hant": "en-US", "zh-Hant-TW": "en-US",
    "en-US": "en-US", "en-GB": "en-US", "ko-KR": "en-US", "fr-FR": "en-US", "": "en-US",
  };
  expect(Object.fromEntries(Object.keys(cases).map((name): [string, string] => [name, windowsDisplayLanguage(name)]))).toEqual(cases);
  expect(["pt-BR", "en-US", "ja-JP", "zh-CN"]).toContain(windowsDisplayLanguage());
});
