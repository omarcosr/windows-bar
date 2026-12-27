import { expect, test } from "bun:test";
import i18next from "i18next";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const locales = readdirSync(`${src}locales`);

/** A locale's keys as "a.b.c", plural forms included ("items_one"). */
function keys(locale: string): Set<string> {
  const out = new Set<string>();
  const walk = (node: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object") walk(value as Record<string, unknown>, path);
      else out.add(path);
    }
  };
  walk(JSON.parse(readFileSync(`${src}locales/${locale}/translation.json`, "utf8")), "");
  return out;
}

test("every locale has the same keys, so no text falls back to another language", () => {
  const all = Object.fromEntries(locales.map((locale) => [locale, keys(locale)]));
  const union = new Set(Object.values(all).flatMap((set) => [...set]));
  const missing = Object.fromEntries(locales.map((locale) => [locale, [...union].filter((key) => !all[locale]!.has(key)).sort()]));
  expect(locales.length).toBeGreaterThan(1);
  expect(missing).toEqual(Object.fromEntries(locales.map((locale) => [locale, []])));
});

test("every key the code passes to t() is in every locale", () => {
  const all = locales.map((locale) => ({ locale, keys: keys(locale) }));
  const missing: string[] = [];
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"));
  for (const file of files) {
    const text = readFileSync(`${src}${file}`, "utf8");
    for (const [, key] of text.matchAll(/\b(?:t|tr)\(\s*["'`]([^"'`$]+)["'`]/g)) {
      for (const { locale, keys } of all) {
        // A plural key is looked up by its count's form.
        if (!keys.has(key!) && !(keys.has(`${key}_one`) && keys.has(`${key}_other`))) missing.push(`${locale}: ${key} (${file})`);
      }
    }
  }
  expect(files.length).toBeGreaterThan(50);
  expect(missing).toEqual([]);
});

test("every plural key has both forms, and a count of one reads in the singular", () => {
  for (const locale of locales) {
    const all = keys(locale);
    const lonely = [...all].filter((key) => /_(one|other)$/.test(key) && !all.has(key.replace(/_(one|other)$/, (_, form) => (form === "one" ? "_other" : "_one"))));
    expect({ locale, lonely }).toEqual({ locale, lonely: [] });
  }
  const i18n = i18next.createInstance();
  void i18n.init({ initAsync: false, lng: "pt-BR", resources: Object.fromEntries(locales.map((locale) => [locale, { translation: JSON.parse(readFileSync(`${src}locales/${locale}/translation.json`, "utf8")) }])) });
  const say = (lng: string, key: "widgets.online.leetcode.longestStreakThisYear" | "widgets.productivity.progress.dayLeft", count: number) => i18n.t(key, { lng, count });
  expect(say("pt-BR", "widgets.online.leetcode.longestStreakThisYear", 1)).toBe("Maior sequência no ano: 1 dia");
  expect(say("en-US", "widgets.online.leetcode.longestStreakThisYear", 1)).toBe("Longest streak this year: 1 day");
  expect(say("pt-BR", "widgets.productivity.progress.dayLeft", 1)).toBe("Falta 1 dia");
  expect(say("en-US", "widgets.productivity.progress.dayLeft", 2)).toBe("2 days left");
});

/** Plural keys whose words read the same for one and for many in that language: only the number changes. */
const SAME_FOR_ONE_AND_MANY = new Set([
  "pt-BR widgets.online.services.failing", "en-US widgets.online.services.failing",
  "pt-BR widgets.revenue.vsPrevD", "en-US widgets.revenue.vsPrevD",
  "pt-BR panels.home.showMore", "en-US panels.home.showMore",
  "en-US widgets.online.services.deliveredLastEventDelivered", "en-US widgets.productivity.progress.dLeft",
  "en-US widgets.finance.markets.failedCount", "en-US widgets.finance.total.failedCount",
]);

/** A locale's values by key ("a.b.c" → text). */
function values(locale: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (node: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === "object") walk(value as Record<string, unknown>, path);
      else out.set(path, String(value));
    }
  };
  walk(JSON.parse(readFileSync(`${src}locales/${locale}/translation.json`, "utf8")), "");
  return out;
}

test("every plural key renders for 0, 1 and 2, and one reads differently from many", () => {
  const i18n = i18next.createInstance();
  void i18n.init({ initAsync: false, lng: "pt-BR", resources: Object.fromEntries(locales.map((locale) => [locale, { translation: JSON.parse(readFileSync(`${src}locales/${locale}/translation.json`, "utf8")) }])) });
  const render = i18n.t as unknown as (key: string, options: Record<string, unknown>) => string;
  const wrong: string[] = [];
  for (const locale of locales) {
    const texts = values(locale);
    const bases = new Set([...texts.keys()].filter((key) => key.endsWith("_one")).map((key) => key.slice(0, -4)));
    for (const base of bases) {
      const names = [...`${texts.get(`${base}_one`)} ${texts.get(`${base}_other`)}`.matchAll(/\{\{\s*(\w+)/g)].map((m) => m[1]!);
      const shown = (count: number) => render(base, { lng: locale, ...Object.fromEntries(names.map((name) => [name, String(count)])), count });
      const [zero, one, two] = [shown(0), shown(1), shown(2)];
      if ([zero, one, two].some((text) => text.includes("{{") || text === base)) wrong.push(`${locale} ${base}: did not render`);
      const words = (text: string) => text.replace(/\d+/g, "#");
      if (words(one!) === words(two!) && !SAME_FOR_ONE_AND_MANY.has(`${locale} ${base}`)) wrong.push(`${locale} ${base}: "${one}" / "${two}"`);
    }
  }
  expect(wrong).toEqual([]);
});

test("no key that is not plural puts a number before a countable noun", () => {
  const noun = /\{\{\s*\w+\s*\}\}\s+(?:\p{L}+\s+)?(dias?|days?|semanas?|weeks?|notificaç(?:ão|ões)|notifications?|estrelas?|stars?|contribuiç(?:ão|ões)|contributions?|problemas?|problems?|mensage(?:m|ns)|messages?|requisiç(?:ão|ões)|requests?|e-mails?|emails?|visitantes?|visitors?|cliques?|clicks?|itens|items?|processos?|process(?:es)?|dispositivos?|devices?|janelas?|windows?|voltas?|laps?|rodadas?|rounds?|tarefas?|tasks?|tokens?|pull requests?)\b/iu;
  const wrong: string[] = [];
  for (const locale of locales) {
    for (const [key, text] of values(locale)) if (!/_(one|other)$/.test(key) && noun.test(text) && key !== "widgets.finance.markets.sinceStartOfWindow2" /* {{p0}} names the window */) wrong.push(`${locale} ${key}: ${text}`);
  }
  expect(wrong).toEqual([]);
});

/** Names, units and samples that read the same in every language: brands, chips, sample data. */
const SAME_IN_EVERY_LANGUAGE = new Set([
  "WindowsBar", "WindowsBar Cover", "Português", "English", "Windows", "Windows 11", "macOS", "CPU", "RAM", "GPU", "MCP", "PRs", "UTC", "GLM",
  "Claude", "ChatGPT (Codex)", "Opus", "Sonnet", "DeepSeek", "DataFast", "Linear", "Resend", "Z.ai (api.z.ai)", "Zhipu (open.bigmodel.cn)",
  "Stripe", "Polar", "Lemon Squeezy", "Paddle", "Gumroad", "Shopify", "Dodo", "Celsius (°C, km/h)", "Fahrenheit (°F, mph)", "Blinding Lights",
]);
/** Proper names kept as they are: the brands' marks and the time zones' cities. */
const NAME_FILES = new Set(["widgets/brand-icons.tsx", "native/clocks-zones.ts"]);

test("no text a user reads is written in the code outside t()", () => {
  const prop = /\b(label|title|text|tip|hint|description|caption|tooltip|subtitle|detail|aria-label)\s*[:=]\s*\{?\s*(["'`])((?:(?!\2)[^\\\n]|\\.)*)\2/g;
  const jsxText = />([^<>{}\n]*[A-Za-zÀ-ú]{2,}[^<>{}\n]*)<\//g;
  const found: string[] = [];
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts"));
  for (const file of files) {
    const path = file.replaceAll("\\", "/");
    if (NAME_FILES.has(path)) continue;
    readFileSync(`${src}${file}`, "utf8").split("\n").forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      const hits = [...line.matchAll(prop)].map((m) => m[3]!);
      if (path.endsWith(".tsx")) hits.push(...[...line.matchAll(jsxText)].map((m) => m[1]!));
      for (const hit of hits) {
        let rest = hit;
        while (/\{[^{}]*\}/.test(rest)) rest = rest.replace(/\{[^{}]*\}/g, "");
        rest = rest.replace(/\$\{.*$/, "").replaceAll("$", "").trim();
        // Words, not keys ("gallery.panels.motion"), identifiers ("remove"), log tags ("[widget]"), colours or units alone.
        if (!/[A-Za-zÀ-ú]{2,}/.test(rest) || /^[a-z]+(\.[A-Za-z0-9]+)+$/.test(rest) || /^[a-z][A-Za-z]*$/.test(rest) || rest.startsWith("[") || /^#[0-9a-f]{3,8}$/i.test(rest)) continue;
        if (/^[\s\d+/.,:–-]*(min|h|GB)?$/.test(rest) || SAME_IN_EVERY_LANGUAGE.has(rest) || rest.startsWith("poller ")) continue;
        found.push(`${path}:${i + 1}: ${rest}`);
      }
    });
  }
  expect(found).toEqual([]);
});
