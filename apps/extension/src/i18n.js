import AR_SA from "./locales/ar-SA.js";
import DE_DE from "./locales/de-DE.js";
import EN_US from "./locales/en-US.js";
import ES_419 from "./locales/es-419.js";
import FR_FR from "./locales/fr-FR.js";
import HI_IN from "./locales/hi-IN.js";
import ID_ID from "./locales/id-ID.js";
import JA_JP from "./locales/ja-JP.js";
import KO_KR from "./locales/ko-KR.js";
import PT_BR from "./locales/pt-BR.js";
import RU_RU from "./locales/ru-RU.js";
import TH_TH from "./locales/th-TH.js";
import VI_VN from "./locales/vi-VN.js";
import ZH_CN from "./locales/zh-CN.js";
import ZH_TW from "./locales/zh-TW.js";

export const SUPPORTED_UI_LOCALES = Object.freeze([
  "en-US",
  "zh-CN",
  "zh-TW",
  "ja-JP",
  "ko-KR",
  "es-419",
  "pt-BR",
  "fr-FR",
  "de-DE",
  "ru-RU",
  "ar-SA",
  "hi-IN",
  "id-ID",
  "vi-VN",
  "th-TH"
]);
export const DEFAULT_UI_LOCALE = "en-US";

const SUPPORTED_LOCALE_SET = new Set(SUPPORTED_UI_LOCALES);
const LOCALE_BY_LANGUAGE = Object.freeze({
  en: "en-US",
  ja: "ja-JP",
  ko: "ko-KR",
  es: "es-419",
  pt: "pt-BR",
  fr: "fr-FR",
  de: "de-DE",
  ru: "ru-RU",
  ar: "ar-SA",
  hi: "hi-IN",
  id: "id-ID",
  vi: "vi-VN",
  th: "th-TH"
});

export const MESSAGE_CATALOGS = Object.freeze({
  "en-US": EN_US,
  "zh-CN": ZH_CN,
  "zh-TW": ZH_TW,
  "ja-JP": JA_JP,
  "ko-KR": KO_KR,
  "es-419": ES_419,
  "pt-BR": PT_BR,
  "fr-FR": FR_FR,
  "de-DE": DE_DE,
  "ru-RU": RU_RU,
  "ar-SA": AR_SA,
  "hi-IN": HI_IN,
  "id-ID": ID_ID,
  "vi-VN": VI_VN,
  "th-TH": TH_TH
});

export function resolveSupportedLocale(value, fallback = DEFAULT_UI_LOCALE) {
  return matchSupportedLocale(value) ?? matchSupportedLocale(fallback) ?? DEFAULT_UI_LOCALE;
}

function matchSupportedLocale(value) {
  const canonical = canonicalizeLanguageTag(value);
  if (!canonical) {
    return null;
  }
  if (SUPPORTED_LOCALE_SET.has(canonical)) {
    return canonical;
  }

  const normalized = canonical.toLowerCase();
  const subtags = normalized.split("-");
  const language = subtags[0];
  if (language === "zh") {
    const subtagSet = new Set(subtags.slice(1));
    if (subtagSet.has("hant") || subtagSet.has("tw") || subtagSet.has("hk") || subtagSet.has("mo")) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  return LOCALE_BY_LANGUAGE[language] ?? null;
}

function canonicalizeLanguageTag(value) {
  const candidate = String(value ?? "")
    .trim()
    .replaceAll("_", "-");
  if (!candidate) {
    return null;
  }
  try {
    return Intl.getCanonicalLocales(candidate)[0] ?? null;
  } catch {
    return null;
  }
}

export function resolveSystemLocale(chromeApi = globalThis.chrome) {
  let browserLanguage = "";
  try {
    browserLanguage = chromeApi?.i18n?.getUILanguage?.() ?? globalThis.navigator?.language ?? "";
  } catch {
    browserLanguage = globalThis.navigator?.language ?? "";
  }
  return resolveSupportedLocale(browserLanguage);
}

export function extensionLocaleDefaults(chromeApi = globalThis.chrome) {
  const resolved = resolveSystemLocale(chromeApi);
  return Object.freeze({ uiLocale: resolved, explanationLocale: resolved });
}

export function createI18nRuntime(initialLocale = resolveSystemLocale()) {
  let locale = resolveSupportedLocale(initialLocale);

  const runtime = {
    get locale() {
      return locale;
    },
    get direction() {
      return localeDirection(locale);
    },
    setLocale(nextLocale) {
      locale = resolveSupportedLocale(nextLocale, locale);
      return locale;
    },
    t(key, values) {
      return translate(locale, key, values);
    },
    number(value, options) {
      try {
        return new Intl.NumberFormat(locale, options).format(value);
      } catch {
        return String(value);
      }
    },
    date(value, options) {
      const date = value instanceof Date ? value : new Date(value);
      if (Number.isNaN(date.getTime())) {
        return "—";
      }
      try {
        return new Intl.DateTimeFormat(locale, options).format(date);
      } catch {
        return date.toISOString();
      }
    },
    list(values, options) {
      const items = Array.isArray(values) ? values.map(String) : [];
      try {
        return new Intl.ListFormat(locale, options).format(items);
      } catch {
        return items.join(", ");
      }
    }
  };
  return Object.freeze(runtime);
}

export const extensionI18n = createI18nRuntime();

export function translate(locale, key, values = {}) {
  const normalizedLocale = resolveSupportedLocale(locale);
  const template = MESSAGE_CATALOGS[normalizedLocale]?.[key] ?? EN_US[key];
  if (typeof template !== "string") {
    return key;
  }
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/gu, (match, name) =>
    Object.hasOwn(values, name) ? String(values[name] ?? "") : match
  );
}

export function pluralKey(baseKey, count) {
  return `${baseKey}.${Number(count) === 1 ? "one" : "other"}`;
}

export function localizeDocument(root = globalThis.document, runtime = extensionI18n) {
  if (!root?.querySelectorAll) {
    return;
  }
  const scope = root.documentElement ?? root;
  if (root.documentElement) {
    root.documentElement.lang = runtime.locale;
    root.documentElement.dir = runtime.direction;
  }
  for (const node of scope.querySelectorAll("[data-i18n]")) {
    node.textContent = runtime.t(node.dataset.i18n);
  }
  for (const [datasetName, attributeName] of [
    ["i18nAriaLabel", "aria-label"],
    ["i18nPlaceholder", "placeholder"],
    ["i18nTitle", "title"]
  ]) {
    for (const node of scope.querySelectorAll(`[data-${camelToKebab(datasetName)}]`)) {
      node.setAttribute(attributeName, runtime.t(node.dataset[datasetName]));
    }
  }
  root.documentElement?.removeAttribute("data-i18n-pending");
}

export function localeDirection(locale) {
  return resolveSupportedLocale(locale) === "ar-SA" ? "rtl" : "ltr";
}

function camelToKebab(value) {
  return value.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}
