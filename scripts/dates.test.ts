import { expect, test } from "bun:test";
import { formatDate, formatDayMonth, formatDuration, formatMoney, formatNamedDate, formatNumber, formatTemperature, formatTime, formatWeekday, type Region } from "../src/native/locale-format";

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
  duration: formatDuration(125, region),
  temperature: formatTemperature(45.4, region),
});

test("an English interface on a Brazilian region: names in English, numbers, dates and hours as the region writes them", () => {
  expect(shown("en-US", "pt-BR")).toEqual({ weekday: "Wed", time: "18:00", date: "23/12/2026", dayMonth: "23/12", number: "1.234,5", money: "US$ 3,50", duration: "2 h 5 min", temperature: "45 °C" });
});

test("a Portuguese interface on a US region: names in Portuguese, numbers, dates and hours as the region writes them", () => {
  expect(shown("pt-BR", "en-US")).toEqual({ weekday: "Qua", time: "6:00 PM", date: "12/23/2026", dayMonth: "12/23", number: "1,234.5", money: "$3.50", duration: "2 h 5 min", temperature: "45 °C" });
});

test("spans read as the panels write them, and the month heading in the interface language", () => {
  expect([0.5, 45, 60, 125, 1440, 1500].map((m) => formatDuration(m, "pt-BR"))).toEqual(["<1 min", "45 min", "1 h", "2 h 5 min", "1 d", "1 d 1 h"]);
  expect(formatNamedDate(day, "monthYear", "pt-BR", brazil)).toBe("dezembro de 2026");
  expect(formatNamedDate(day, "monthYear", "en-US", brazil)).toBe("December 2026");
});
