import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// @ts-expect-error The extension runtime is intentionally shipped as a browser-native JS module.
const i18n = await import("../../apps/extension/src/i18n.js");
const {
  DEFAULT_UI_LOCALE,
  MESSAGE_CATALOGS,
  SUPPORTED_UI_LOCALES,
  createI18nRuntime,
  extensionLocaleDefaults,
  localeDirection,
  resolveSupportedLocale,
  resolveSystemLocale,
  translate
} = i18n;

const extensionSourceRoot = fileURLToPath(new URL("../../apps/extension/src/", import.meta.url));
const localeNameKeys = [
  "localization.english",
  "localization.chineseSimplified",
  "localization.chineseTraditional",
  "localization.japanese",
  "localization.korean",
  "localization.spanishLatinAmerica",
  "localization.portugueseBrazil",
  "localization.french",
  "localization.german",
  "localization.russian",
  "localization.arabic",
  "localization.hindi",
  "localization.indonesian",
  "localization.vietnamese",
  "localization.thai"
];
const commonSourceEqualKeys = [
  ...localeNameKeys,
  "options.llm.bearer",
  "options.status.wordbookMeta",
  "options.status.eventsRetained",
  "history.source.youtube"
];
const sourceEqualityAllowlist: Record<string, string[]> = {
  "zh-CN": [...commonSourceEqualKeys, "options.providers.deepLUrl", "options.providers.deepLXUrl"],
  "zh-TW": [
    ...commonSourceEqualKeys,
    "options.providers.deepLUrl",
    "options.providers.deepLXUrl",
    "history.source.podcast"
  ],
  "ja-JP": [...commonSourceEqualKeys, "options.providers.deepLUrl", "options.providers.deepLXUrl"],
  "ko-KR": [...commonSourceEqualKeys, "options.providers.deepLUrl", "options.providers.deepLXUrl"],
  "es-419": [
    ...commonSourceEqualKeys,
    "common.backend",
    "history.source.podcast",
    "lookup.dictionary.audio",
    "lookup.dictionary.audioNumber"
  ],
  "pt-BR": [
    ...commonSourceEqualKeys,
    "common.backend",
    "options.account.status",
    "options.diagnostics.build",
    "options.status.items.one",
    "options.status.highlightCount.one",
    "history.source.podcast"
  ],
  "fr-FR": [
    ...commonSourceEqualKeys,
    "common.backend",
    "options.sections.label",
    "options.llm.minimal",
    "history.source.podcast",
    "history.source.article",
    "lookup.dictionary.audio",
    "lookup.dictionary.audioNumber",
    "lookup.dictionary.collocations"
  ],
  "de-DE": [
    ...commonSourceEqualKeys,
    "common.backend",
    "common.optional",
    "options.account.status",
    "options.llm.minimal",
    "options.diagnostics.build",
    "history.source.podcast",
    "lookup.dictionary.phrasalVerbs",
    "lookup.dictionary.audio",
    "lookup.dictionary.audioNumber",
    "lookup.dictionary.thesaurus",
    "diagnostic.toggle",
    "diagnostic.eyebrow"
  ],
  "ru-RU": [...commonSourceEqualKeys],
  "ar-SA": [...commonSourceEqualKeys],
  "hi-IN": [...commonSourceEqualKeys, "options.providers.deepLUrl", "options.providers.deepLXUrl"],
  "id-ID": [
    ...commonSourceEqualKeys,
    "common.backend",
    "common.email",
    "options.account.status",
    "options.llm.minimal",
    "options.diagnostics.build",
    "options.status.items.one",
    "options.status.highlightCount.one",
    "history.source.podcast",
    "lookup.dictionary.audio",
    "lookup.dictionary.audioNumber"
  ],
  "vi-VN": [...commonSourceEqualKeys, "common.email", "history.source.podcast"],
  "th-TH": [...commonSourceEqualKeys]
};

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(entryPath));
    } else if ([".html", ".js"].includes(extname(entry.name))) {
      files.push(entryPath);
    }
  }
  return files;
}

function literalMessageKeys(): Set<string> {
  const keys = new Set<string>();
  const patterns = [
    /(?:\bt|extensionI18n\.t)\(\s*["']([^"']+)["']/gu,
    /data-i18n(?:-aria-label|-placeholder|-title|-keycap)?=["']([^"']+)["']/gu
  ];
  for (const file of sourceFiles(extensionSourceRoot)) {
    const source = readFileSync(file, "utf8");
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        keys.add(match[1]);
      }
    }
  }
  return keys;
}

describe("extension i18n runtime", () => {
  test("matches supported product locales from browser BCP 47 tags", () => {
    expect(DEFAULT_UI_LOCALE).toBe("en-US");
    expect(SUPPORTED_UI_LOCALES).toHaveLength(15);
    expect(resolveSupportedLocale("en-GB")).toBe("en-US");
    expect(resolveSupportedLocale("zh")).toBe("zh-CN");
    expect(resolveSupportedLocale("zh_Hans_SG")).toBe("zh-CN");
    expect(resolveSupportedLocale("zh-Hant")).toBe("zh-TW");
    expect(resolveSupportedLocale("zh-HK")).toBe("zh-TW");
    expect(resolveSupportedLocale("es-MX")).toBe("es-419");
    expect(resolveSupportedLocale("pt-PT")).toBe("pt-BR");
    expect(resolveSupportedLocale("ar-EG")).toBe("ar-SA");
    expect(resolveSystemLocale({ i18n: { getUILanguage: () => "th-TH" } })).toBe("th-TH");
  });

  test("resolves new-install UI and explanation defaults once from the browser locale", () => {
    const defaults = extensionLocaleDefaults({
      i18n: { getUILanguage: () => "ja-JP" }
    });
    expect(defaults).toEqual({ uiLocale: "ja-JP", explanationLocale: "ja-JP" });
    expect(Object.isFrozen(defaults)).toBe(true);
  });

  test("switches catalogs, interpolates values, and uses stable fallback behavior", () => {
    const runtime = createI18nRuntime("en-US");
    expect(runtime.t("common.settings")).toBe("Settings");
    expect(runtime.setLocale("zh-CN")).toBe("zh-CN");
    expect(runtime.t("common.settings")).toBe("设置");
    expect(runtime.t("history.count.other", { count: 12 })).toContain("12");
    expect(translate("zh-CN", "missing.key")).toBe("missing.key");
    expect(runtime.setLocale("unsupported-locale")).toBe("zh-CN");
  });

  test("uses RTL only for the supported Arabic locale", () => {
    expect(localeDirection("en-US")).toBe("ltr");
    expect(localeDirection("zh-CN")).toBe("ltr");
    expect(localeDirection("ar-SA")).toBe("rtl");
    expect(localeDirection("ar-EG")).toBe("rtl");
    expect(localeDirection("he_IL")).toBe("ltr");
  });

  test("keeps owned extension surfaces direction-aware", () => {
    const optionsCss = readFileSync(join(extensionSourceRoot, "pages", "options", "options.css"), "utf8");
    const historyCss = readFileSync(join(extensionSourceRoot, "pages", "history", "history.css"), "utf8");
    const lookupResult = readFileSync(join(extensionSourceRoot, "content", "lookup", "lookup-result-view.js"), "utf8");
    const lookupMarkdown = readFileSync(join(extensionSourceRoot, "content", "lookup", "lookup-markdown.js"), "utf8");
    const lookupStyles = readFileSync(join(extensionSourceRoot, "content", "lookup", "lookup-view-styles.js"), "utf8");
    const diagnosticPanel = readFileSync(
      join(extensionSourceRoot, "content", "state", "runtime-diagnostic-panel.js"),
      "utf8"
    );

    expect(optionsCss).toContain('html[dir="rtl"] .switch-track');
    expect(optionsCss).toContain("inset-inline-end: 24px");
    expect(optionsCss).not.toMatch(/(?:margin|padding)-(?:left|right)\s*:/u);
    expect(optionsCss).not.toContain("border-left");
    expect(optionsCss).not.toContain("text-align: left");
    expect(historyCss).toMatch(/padding-inline:\s*\d+px\s+\d+px/);
    expect(historyCss).not.toContain("text-align: left");
    expect(lookupResult).toContain("margin-inline-start");
    expect(lookupResult).not.toContain("margin-left");
    expect(lookupResult).not.toContain("border-left");
    expect(lookupMarkdown).toContain("border-inline-start");
    expect(lookupMarkdown).not.toContain("border-left");
    expect(lookupStyles).toContain('style.setProperty("inset-inline-end", "14px"');
    expect(lookupStyles).not.toMatch(/style\.setProperty\("(?:left|right|padding-left)"/u);
    expect(diagnosticPanel).toContain('insetInlineEnd: "0"');
    expect(diagnosticPanel).toContain(':host([dir="rtl"]) .drawer');
  });

  test("defines and directly translates every extension message in every catalog", () => {
    const englishCatalog = MESSAGE_CATALOGS["en-US"];
    const englishKeys = Object.keys(englishCatalog).sort();
    expect(Object.keys(MESSAGE_CATALOGS).sort()).toEqual([...SUPPORTED_UI_LOCALES].sort());
    for (const locale of SUPPORTED_UI_LOCALES) {
      const catalog = MESSAGE_CATALOGS[locale];
      expect(Object.keys(catalog).sort(), locale).toEqual(englishKeys);
      for (const key of ["onboarding.saveShortcut", "onboarding.wordWiseTip"]) {
        expect(catalog[key].split("{modifier}"), `${locale}: ${key}`).toHaveLength(2);
      }
      const catalogSource = readFileSync(join(extensionSourceRoot, "locales", `${locale}.js`), "utf8");
      const declaredKeys = [...catalogSource.matchAll(/^\s*"([^"]+)":/gmu)].map((match) => match[1]).sort();
      expect(declaredKeys, `${locale} must declare every message directly`).toEqual(englishKeys);
      if (locale !== "en-US") {
        const sourceEqualKeys = englishKeys.filter((key) => catalog[key] === englishCatalog[key]);
        expect(sourceEqualKeys, `${locale} source-equality allowlist`).toEqual(
          [...sourceEqualityAllowlist[locale]].sort()
        );
      }
    }

    const missingKeys = [...literalMessageKeys()].filter((key) => !Object.hasOwn(MESSAGE_CATALOGS["en-US"], key));
    expect(missingKeys).toEqual([]);
  });

  test("uses a locale-neutral final explanation contract without legacy Chinese stage names", () => {
    const contractFiles = [
      join(extensionSourceRoot, "background", "lookup", "lookup-cache.js"),
      join(extensionSourceRoot, "background", "lookup", "provider-lookup.js"),
      join(extensionSourceRoot, "content", "lookup", "lookup-result-view.js"),
      fileURLToPath(new URL("../../packages/provider-sdk/src/index.ts", import.meta.url))
    ];
    const contractSource = contractFiles.map((file) => readFileSync(file, "utf8")).join("\n");
    expect(contractSource).toContain("## LOCAL");
    expect(contractSource).not.toMatch(/## ZH|data-owh-context-chinese|\bchinese\s*[:?.]/iu);
  });

  test("keeps manifest localization references complete in every Chrome locale", () => {
    const manifest = JSON.parse(readFileSync(join(extensionSourceRoot, "manifest.json"), "utf8"));
    expect(manifest.default_locale).toBe("en");

    const manifestKeys = [...JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_]+)__/gu)].map((match) => match[1]);
    expect(manifestKeys.length).toBeGreaterThan(0);

    for (const localeDirectory of [
      "en",
      "zh_CN",
      "zh_TW",
      "ja",
      "ko",
      "es_419",
      "pt_BR",
      "fr",
      "de",
      "ru",
      "ar",
      "hi",
      "id",
      "vi",
      "th"
    ]) {
      const messages = JSON.parse(
        readFileSync(join(extensionSourceRoot, "_locales", localeDirectory, "messages.json"), "utf8")
      );
      for (const key of manifestKeys) {
        expect(messages[key]?.message, `${localeDirectory}:${key}`).toEqual(expect.any(String));
      }
    }
  });
});
