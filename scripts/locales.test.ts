import { expect, test } from "bun:test";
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
