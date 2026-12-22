import { resolveLocale } from "@t3tools/client-runtime/locales";
import * as Effect from "effect/Effect";
import { initializeGT, isMsg, m as gtM, setLocale, type M } from "gt-i18n";

import { brandText } from "@t3tools/shared/productName";
import * as ElectronApp from "../electron/ElectronApp.ts";

export { onLocaleChange } from "gt-i18n";

/** Stands in for the string value at `index` while the product name is swapped. */
const placeholder = (index: number) => `\uE000${index}\uE001`;

/**
 * Resolves a `msg()` message in the active UI language and names a fork build in its text, never in
 * a string value (upstream's name in the fork notice, a path). Pass numbers as strings. Import this
 * and `onLocaleChange` from here, not gt-i18n: this module sets GT up so English renders first.
 */
export const m: M = ((message, values) => {
  // Only plain string values are shielded: GT 12 passes a plural, select or number value as an
  // object it formats itself, and one of those must reach GT as passed.
  const shielded = Object.entries({ ...(isMsg(message) ? message.values : {}), ...values }).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  const resolved = gtM(message, {
    ...values,
    ...Object.fromEntries(shielded.map(([name], index) => [name, placeholder(index)])),
  });
  return typeof resolved === "string"
    ? shielded.reduce(
        (text, [, value], index) => text.replaceAll(placeholder(index), () => value),
        brandText(resolved),
      )
    : resolved;
}) as M;

const DEFAULT_LOCALE = "en";

// English is the source text and loads nothing. Keep the keys in step with gt.config.json.
const CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  de: () => import("./translations/de.json", { with: { type: "json" } }),
  es: () => import("./translations/es.json", { with: { type: "json" } }),
  fr: () => import("./translations/fr.json", { with: { type: "json" } }),
  ja: () => import("./translations/ja.json", { with: { type: "json" } }),
  ko: () => import("./translations/ko.json", { with: { type: "json" } }),
  pl: () => import("./translations/pl.json", { with: { type: "json" } }),
  "pt-BR": () => import("./translations/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("./translations/ru.json", { with: { type: "json" } }),
  sv: () => import("./translations/sv.json", { with: { type: "json" } }),
  zh: () => import("./translations/zh.json", { with: { type: "json" } }),
};
const SUPPORTED_LOCALES = [DEFAULT_LOCALE, ...Object.keys(CATALOGS)];

// Sets GT up before it returns its promise, which only waits for the starting locale's catalog.
void initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: SUPPORTED_LOCALES,
  loadTranslations: async (locale) => (await CATALOGS[locale]!()).default,
});

/** Activates the saved `language` client setting; "system" follows the OS language order. */
export const applyLanguage = Effect.fn("desktop.i18n.applyLanguage")(function* (language: string) {
  const electronApp = yield* ElectronApp.ElectronApp;
  const locale = resolveLocale(
    language,
    yield* electronApp.preferredSystemLanguages,
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
  // GT keeps the latest of two overlapping switches and only notifies listeners of a change.
  yield* Effect.promise(() => setLocale(locale));
});
