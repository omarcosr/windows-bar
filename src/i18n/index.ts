import i18next from "i18next";
import { config } from "../config";
import { formatNumber, windowsDisplayLanguage } from "../native/locale-format";
import enUS from "../locales/en-US/translation.json" with { type: "json" };
import jaJP from "../locales/ja-JP/translation.json" with { type: "json" };
import ptBR from "../locales/pt-BR/translation.json" with { type: "json" };
import zhCN from "../locales/zh-CN/translation.json" with { type: "json" };

/**
 * UI strings through i18next: one JSON resource per language under src/locales, keys namespaced by
 * module (`settings.appearance`), `{{name}}` interpolation and `count` plurals (`key_one` / `key_other`;
 * Japanese and Chinese have only `key_other`). By default the language follows Windows' display
 * language (native/locale-format.ts windowsDisplayLanguage); pt-BR is the fallback for any key
 * missing in another language.
 *
 * The language is fixed for the whole run (widget names, menus and option lists are built once at
 * load): a change in Settings applies on the next start.
 */
export type Language = Exclude<typeof config.language, "system">;
const LANGUAGES: readonly Language[] = ["pt-BR", "en-US", "ja-JP", "zh-CN"];

function resolve(setting: typeof config.language): Language {
  if (LANGUAGES.includes(setting as Language)) return setting as Language;
  try {
    return windowsDisplayLanguage();
  } catch {
    return "en-US";
  }
}

/** The language of this run; also the BCP 47 tag for Intl formatters and toLocaleString. */
export const language: Language = resolve(config.language);

/**
 * The family every text of the bar's windows is drawn in. Han characters Japanese and Chinese share
 * take the forms of the font that draws them, and the renderer's own fallback for them follows
 * Windows' display language: a Japanese or Chinese interface names its own Han font after Segoe UI,
 * which keeps Latin letters and digits.
 */
export function uiFont(lang: Language = language): string {
  const han = lang === "ja-JP" ? ", Yu Gothic UI" : lang === "zh-CN" ? ", Microsoft YaHei UI" : "";
  return `Segoe UI Variable Text, Segoe UI${han}`;
}
export const UI_FONT = uiFont();

/** A text's length in Latin characters, for layouts that guess its width: a Japanese or Chinese character is as wide as nearly two. */
export const latinLength = (text: string) => [...text].reduce((sum, c) => sum + (/[\u3000-\u9fff\uf900-\ufaff\uff00-\uff60]/.test(c) ? 1.82 : 1), 0);

// Synchronous init: widget definitions call t() while their modules load.
void i18next.init({
  lng: language,
  fallbackLng: "pt-BR",
  supportedLngs: [...LANGUAGES],
  resources: { "pt-BR": { translation: ptBR }, "en-US": { translation: enUS }, "ja-JP": { translation: jaJP }, "zh-CN": { translation: zhCN } },
  initAsync: false,
  // Text is drawn by the renderer, not inserted as HTML.
  interpolation: { escapeValue: false },
});

export const t = i18next.t;

// `{{count, number}}` in the regional format, as every other number.
i18next.services.formatter?.add("number", (value, _lng, options) => formatNumber(Number(value), options as Intl.NumberFormatOptions));

/** A number with exactly `digits` decimals in the regional format ("12,5" / "12.5"). */
export function formatDecimal(value: number, digits: number): string {
  return formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
}

/** The language the saved setting asks for differs from the running one: a restart applies it. */
export const languagePending = () => resolve(config.language) !== language;

let restarter: (() => void) | undefined;
/** main.tsx provides the restart (close this dock, then start a new one as it closes). */
export function setRestarter(fn: () => void) {
  restarter = fn;
}
export function restartApp() {
  restarter?.();
}
