import { expect, test } from "bun:test";
import { formatNamedDate, type Region } from "../src/native/locale-format";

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
