import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// @ts-expect-error The extension runtime is intentionally shipped as a browser-native JS module.
const i18n = await import("../../apps/extension/src/i18n.js");
const {
  DEFAULT_UI_LOCALE,
  MESSAGE_CATALOGS,
  createI18nRuntime,
  extensionLocaleDefaults,
  localeDirection,
  resolveSupportedLocale,
  resolveSystemLocale,
  translate
} = i18n;

const extensionSourceRoot = fileURLToPath(new URL("../../apps/extension/src/", import.meta.url));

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
    /data-i18n(?:-aria-label|-placeholder|-title)?=["']([^"']+)["']/gu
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
  test("supports only the product locales without silently folding Traditional Chinese", () => {
    expect(DEFAULT_UI_LOCALE).toBe("en-US");
    expect(resolveSupportedLocale("en-GB")).toBe("en-US");
    expect(resolveSupportedLocale("zh")).toBe("zh-CN");
    expect(resolveSupportedLocale("zh_Hans_SG")).toBe("zh-CN");
    expect(resolveSupportedLocale("zh-TW")).toBe("en-US");
    expect(resolveSupportedLocale("zh-Hant")).toBe("en-US");
    expect(resolveSystemLocale({ i18n: { getUILanguage: () => "zh-TW" } })).toBe("en-US");
  });

  test("resolves new-install UI and explanation defaults once from the browser locale", () => {
    const defaults = extensionLocaleDefaults({ i18n: { getUILanguage: () => "zh-Hans" } });
    expect(defaults).toEqual({ uiLocale: "zh-CN", explanationLocale: "zh-CN" });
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

  test("keeps direction detection ready for future RTL locales", () => {
    expect(localeDirection("en-US")).toBe("ltr");
    expect(localeDirection("zh-CN")).toBe("ltr");
    expect(localeDirection("ar-EG")).toBe("rtl");
    expect(localeDirection("he_IL")).toBe("rtl");
  });

  test("defines and explicitly translates every statically referenced extension message", () => {
    const englishKeys = Object.keys(MESSAGE_CATALOGS["en-US"]).sort();
    const chineseKeys = Object.keys(MESSAGE_CATALOGS["zh-CN"]).sort();
    expect(chineseKeys).toEqual(englishKeys);

    const catalogSource = readFileSync(join(extensionSourceRoot, "i18n.js"), "utf8");
    const [englishSource, afterChineseDeclaration] = catalogSource.split("const ZH_CN");
    const chineseSource = afterChineseDeclaration.split("export const MESSAGE_CATALOGS")[0];
    const declaredKeys = (source: string) => [...source.matchAll(/^\s*"([^"]+)":/gmu)]
      .map((match) => match[1])
      .sort();
    expect(declaredKeys(chineseSource)).toEqual(declaredKeys(englishSource));

    const missingKeys = [...literalMessageKeys()].filter(
      (key) => !Object.hasOwn(MESSAGE_CATALOGS["en-US"], key)
    );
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

    const manifestKeys = [...JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_]+)__/gu)]
      .map((match) => match[1]);
    expect(manifestKeys.length).toBeGreaterThan(0);

    for (const localeDirectory of ["en", "zh_CN"]) {
      const messages = JSON.parse(readFileSync(
        join(extensionSourceRoot, "_locales", localeDirectory, "messages.json"),
        "utf8"
      ));
      for (const key of manifestKeys) {
        expect(messages[key]?.message, `${localeDirectory}:${key}`).toEqual(expect.any(String));
      }
    }
  });
});
