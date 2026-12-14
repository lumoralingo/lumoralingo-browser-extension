import { access, readFile, readdir } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { ruleDigest } from "@lumoralingo/language-core";
import ts from "typescript";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  buildConfigForMode,
  buildExtension,
  compileTimeDefinesForMode,
  contentScriptFilesForMode,
  createDistManifest,
  readBuildMode,
  shouldCopyStaticExtensionSource
} from "../../tools/build-extension.js";
import {
  containsDedicatedToken,
  findProductionTestResidue,
  SYNTHETIC_ACTIVATION_MARKER,
  TEST_BRIDGE_GLOBAL,
  YOUTUBE_FIXTURE_MARKER
} from "../../tools/package-extension.js";
import { extensionDistDir, extensionSourceDir } from "../../packages/test-harness/src/paths.js";

const sourceManifestPath = fileURLToPath(new URL("../../apps/extension/src/manifest.json", import.meta.url));

async function verifyOfflineLanguageRuntime() {
  const withRules: string[] = [];
  for (const file of (await readdir(extensionDistDir)).filter((name) => name.endsWith(".js"))) {
    const script = await readFile(resolve(extensionDistDir, file), "utf8");
    if (script.includes(ruleDigest)) withRules.push(file);
    for (const { fileName: dependency } of ts.preProcessFile(script, true).importedFiles) {
      expect(dependency, file).toMatch(/^\.\//);
      await access(resolve(extensionDistDir, dependency));
    }
  }
  expect(withRules.sort()).toEqual(["core-highlighter.js", "language-core.js"]);
  const code = await readFile(resolve(extensionDistDir, "core-highlighter.js"), "utf8");
  const world: { __OWH_CORE_HIGHLIGHTER__?: typeof import("../../packages/core-highlighter/src/index.js") } = {};
  runInNewContext(code, world, { timeout: 1000 });
  const core = world.__OWH_CORE_HIGHLIGHTER__!;
  expect(core.languageCore.enabledLanguages).toEqual(["en"]);
  expect(core.languageCore.resolveLanguageContext({ contentLanguage: "es" }).learningLanguage).toBeNull();
  const matcher = core.buildHighlightMatcher({ words: [{ id: "one", surface: "CAFÉ" }] });
  expect(core.findTextMatches("cafe\u0301", matcher)).toMatchObject([{ start: 0, end: 5, canonical: "café" }]);
}

describe("extension build modes", () => {
  test("test build defaults support automation", () => {
    expect(buildConfigForMode("test")).toEqual({
      mode: "test",
      buildId: "test-source",
      diagnosticsEnabledDefault: true,
      enableLocalhostByDefaultDefault: false,
      authTokenDefault: "test-token",
      authRefreshTokenDefault: ""
    });
  });

  test("dev build keeps diagnostics opt-in without test-only fixtures", () => {
    expect(buildConfigForMode("dev")).toMatchObject({
      mode: "dev",
      diagnosticsEnabledDefault: false,
      authTokenDefault: ""
    });
  });

  test("prod build defaults protect diagnostics and site activation", () => {
    expect(buildConfigForMode("prod")).toEqual({
      mode: "prod",
      buildId: "prod-source",
      diagnosticsEnabledDefault: false,
      enableLocalhostByDefaultDefault: false,
      authTokenDefault: "",
      authRefreshTokenDefault: ""
    });
  });

  test("mode can be read from argv or environment", () => {
    expect(readBuildMode(["node", "build", "--mode=dev"], {})).toBe("dev");
    expect(readBuildMode(["node", "build"], { OWH_EXTENSION_BUILD_MODE: "prod" })).toBe("prod");
    expect(() => readBuildMode(["node", "build", "--mode=preview"], {})).toThrow(
      "Unsupported extension build mode: preview"
    );
  });

  test("compile-time test branches are enabled only for test builds", () => {
    expect(compileTimeDefinesForMode("test")).toEqual({ __OWH_TEST_BUILD__: "true" });
    expect(compileTimeDefinesForMode("dev")).toEqual({ __OWH_TEST_BUILD__: "false" });
    expect(compileTimeDefinesForMode("prod")).toEqual({ __OWH_TEST_BUILD__: "false" });
  });

  test("copies only packaged root assets directly", () => {
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "entries/content-script.js"))).toBe(false);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "entries/service-worker.js"))).toBe(false);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "content/state/runtime-diagnostics.js"))).toBe(false);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "background/config.js"))).toBe(false);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "pages/history/history.html"))).toBe(false);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "i18n.js"))).toBe(true);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "_locales/en/messages.json"))).toBe(true);
    expect(shouldCopyStaticExtensionSource(resolve(extensionSourceDir, "manifest.json"))).toBe(true);
  });

  test("content scripts load the runtime before the test bridge and legacy script", () => {
    expect(contentScriptFilesForMode("test")).toEqual([
      "build-config.js",
      "core-highlighter.js",
      "text-source-runtime.js",
      "text-source-test-bridge.js",
      "content-script.js"
    ]);
    expect(contentScriptFilesForMode("dev")).toEqual([
      "build-config.js",
      "core-highlighter.js",
      "text-source-runtime.js",
      "content-script.js"
    ]);
    expect(contentScriptFilesForMode("prod")).toEqual(contentScriptFilesForMode("dev"));
  });

  test("generates a mode-specific manifest without changing the source template", async () => {
    const sourceText = await readFile(sourceManifestPath, "utf8");
    const sourceManifest = JSON.parse(sourceText) as {
      version: string;
      default_locale: string;
      action: { default_title: string; default_popup?: string };
      content_scripts: Array<{ js: string[] }>;
    };
    const generated = createDistManifest(sourceManifest, "test") as {
      version: string;
      action: { default_title: string; default_popup?: string };
      content_scripts: Array<{ js: string[] }>;
    };

    expect(sourceManifest.default_locale).toBe("en");
    expect(generated.version).toBe(sourceManifest.version);
    expect(sourceManifest.action.default_title).toBe("__MSG_extensionActionTitle__");
    expect(sourceManifest.action.default_popup).toBeUndefined();
    expect(generated.action.default_popup).toBeUndefined();
    expect(generated.content_scripts[0]?.js).toEqual(contentScriptFilesForMode("test"));
    expect(sourceManifest.content_scripts[0]?.js).toEqual([
      "build-config.js",
      "core-highlighter.js",
      "content-script.js"
    ]);
    expect(await readFile(sourceManifestPath, "utf8")).toBe(sourceText);
  });

  test(
    "bundles a classic content-script IIFE with test bridge code only in test mode",
    async () => {
      const sourceContentScript = await readFile(resolve(extensionSourceDir, "entries/content-script.js"), "utf8");
      const sourceServiceWorker = await readFile(resolve(extensionSourceDir, "entries/service-worker.js"), "utf8");

      await buildExtension("test");
      await verifyOfflineLanguageRuntime();
      const testContentScript = await readFile(resolve(extensionDistDir, "content-script.js"), "utf8");
      const testServiceWorker = await readFile(resolve(extensionDistDir, "service-worker.js"), "utf8");
      const testProviderSdk = await readFile(resolve(extensionDistDir, "provider-sdk.js"), "utf8");
      const testBridgeScript = await readFile(
        resolve(extensionDistDir, "text-source-test-bridge.js"),
        "utf8"
      );
      const testManifest = JSON.parse(
        await readFile(resolve(extensionDistDir, "manifest.json"), "utf8")
      ) as { content_scripts: Array<{ js: string[] }> };
      const testBuildConfig = await readFile(resolve(extensionDistDir, "build-config.js"), "utf8");
      await expect(access(resolve(extensionDistDir, "text-source-test-bridge.js"))).resolves.toBeUndefined();
      await Promise.all(
        [
          "history.html",
          "history.css",
          "history.js",
          "history-model.js",
          "i18n.js",
          "_locales/en/messages.json",
          "_locales/zh_CN/messages.json",
          "options.html",
          "options.css",
          "options.js",
          "onboarding.html",
          "onboarding.css",
          "onboarding.js",
          "onboarding-practice.html",
          "onboarding-practice.css",
          "onboarding-practice.js"
        ].map(
          (fileName) => expect(access(resolve(extensionDistDir, fileName))).resolves.toBeUndefined()
        )
      );
      await Promise.all(
        ["popup.html", "popup.css", "popup.js"].map(
          (fileName) => expect(access(resolve(extensionDistDir, fileName))).rejects.toThrow()
        )
      );
      expect(testContentScript).not.toBe(sourceContentScript);
      expect(testServiceWorker).not.toBe(sourceServiceWorker);
      expect(testContentScript.trimStart()).toMatch(/^\(\(\) => \{/);
      expect(testServiceWorker).toContain('from "./extension-config.js"');
      expect(testServiceWorker).toContain('from "./local-wordbook.js"');
      expect(testProviderSdk).toContain("ai-sdk/anthropic/");
      expect(testProviderSdk).toContain("ai-sdk/deepseek/");
      expect(testProviderSdk).toContain("ai-sdk/google/");
      expect(testProviderSdk).not.toMatch(/^import\s/m);
      expect(containsDedicatedToken(testContentScript, TEST_BRIDGE_GLOBAL)).toBe(true);
      expect(containsDedicatedToken(testBridgeScript, TEST_BRIDGE_GLOBAL)).toBe(true);
      expect(containsDedicatedToken(testBridgeScript, YOUTUBE_FIXTURE_MARKER)).toBe(true);
      expect(containsDedicatedToken(testBridgeScript, SYNTHETIC_ACTIVATION_MARKER)).toBe(true);
      expect(testManifest.content_scripts[0]?.js).toEqual(contentScriptFilesForMode("test"));
      expect(testBuildConfig).toMatch(/"buildId": "test-[0-9a-f]{16}"/);

      await buildExtension("prod");
      await verifyOfflineLanguageRuntime();
      const prodContentScript = await readFile(resolve(extensionDistDir, "content-script.js"), "utf8");
      const prodManifest = JSON.parse(
        await readFile(resolve(extensionDistDir, "manifest.json"), "utf8")
      ) as { content_scripts: Array<{ js: string[] }> };
      const prodBuildConfig = await readFile(resolve(extensionDistDir, "build-config.js"), "utf8");
      const prodPaths = await readdir(extensionDistDir, { recursive: true });
      const prodJavaScriptPaths = prodPaths.filter((entry) => entry.endsWith(".js"));
      const prodJavaScriptFiles = await Promise.all(
        prodJavaScriptPaths.map(async (path) => ({
          path,
          text: await readFile(resolve(extensionDistDir, path), "utf8")
        }))
      );
      await expect(access(resolve(extensionDistDir, "text-source-test-bridge.js"))).rejects.toThrow();
      expect(prodContentScript.trimStart()).toMatch(/^\(\(\) => \{/);
      expect(containsDedicatedToken(prodContentScript, TEST_BRIDGE_GLOBAL)).toBe(false);
      expect(containsDedicatedToken(prodContentScript, YOUTUBE_FIXTURE_MARKER)).toBe(false);
      expect(containsDedicatedToken(prodContentScript, SYNTHETIC_ACTIVATION_MARKER)).toBe(false);
      expect(findProductionTestResidue(prodJavaScriptFiles)).toEqual({
        bridgeGlobalFiles: [],
        fixtureMarkerFiles: [],
        syntheticActivationFiles: []
      });
      expect(prodManifest.content_scripts[0]?.js).toEqual(contentScriptFilesForMode("prod"));
      const practiceHtml = await readFile(resolve(extensionDistDir, "onboarding-practice.html"), "utf8");
      expect(practiceHtml).toContain("connect-src 'none'");
      expect(practiceHtml).toContain("media-src 'none'");
      expect(practiceHtml).toContain('<svg class="practice-caption-scene"');
      const wordWiseTemplate = practiceHtml.match(/<template id="practice-wordwise">([\s\S]*?)<\/template>/u)?.[1];
      expect(wordWiseTemplate).toContain("The scenic route");
      expect(wordWiseTemplate).not.toContain("<button");
      const guideHtml = await readFile(resolve(extensionDistDir, "onboarding.html"), "utf8");
      expect(guideHtml).toContain('<kbd id="practice-wordwise-modifier" class="practice-key"');
      expect([...guideHtml.matchAll(/data-tour-step="([^"]+)"/gu)].map((match) => match[1]))
        .toEqual(["welcome", "lookup", "wordbook", "wordwise", "captions", "account"]);
      const accountStep = guideHtml.match(/<section[^>]+data-tour-step="account"[^>]*>([\s\S]*?)<\/section>/u)?.[1];
      expect(accountStep).toBeDefined();
      expect(accountStep).not.toContain("practice-frame");
      expect(accountStep).toContain('id="tour-login-form"');
      expect(accountStep).toContain('id="tour-backend-origin" type="url"');
      const accountActions = guideHtml.match(/<div[^>]+id="tour-account-actions" hidden>([\s\S]*?)<\/div>/u)?.[1];
      expect(accountActions).toContain('type="submit" form="tour-login-form"');
      expect(accountActions).toContain('id="tour-finish" href="options.html"');
      expect(guideHtml).not.toContain('data-practice-step="account"');
      const optionsHtml = await readFile(resolve(extensionDistDir, "options.html"), "utf8");
      expect(optionsHtml).toContain('<section class="panel" id="section-account"');
      const lookupSource = optionsHtml.match(/<select id="lookupExplanationSource"[^>]*>([\s\S]*?)<\/select>/u)?.[1];
      expect([...(lookupSource ?? "").matchAll(/<option value="([^"]+)"/gu)].map((match) => match[1]))
        .toEqual(["account", "custom", "off"]);
      expect(optionsHtml).not.toMatch(/id="(?:accountExplanationsEnabled|llmEnabled)"/u);
      expect(optionsHtml).toContain('id="inlineGlossSource"');
      expect(optionsHtml).toContain('id="inlineGlossEnabled"');
      expect(prodPaths.filter((path) => /^onboarding-.*\.(?:webm|mp4|ogv|ogg|mp3|wav|m4a)$/i.test(path))).toEqual([]);
      const practice = prodJavaScriptFiles.find(({ path }) => path === "onboarding-practice.js");
      expect(practice?.text).toContain('from "./i18n.js"');
      expect(practice?.text).toContain("createPracticeServices(scenario, uiLocale, stored.explanationLocale)");
      expect(practice?.text).toContain("startContentApplication(services, window.frameElement?.guideInputSignal)");
      expect(practice?.text).toContain("Look out the window.");
      expect(practice?.text).toContain("caption-visual-line");
      for (const marker of ["Le groupe quitte son trajet habituel", "find a way without a plan"]) {
        expect(prodJavaScriptFiles.filter(({ text }) => text.includes(marker)).map(({ path }) => path))
          .toEqual(["onboarding-practice.js"]);
      }
      expect(prodBuildConfig).toMatch(/"buildId": "prod-[0-9a-f]{16}"/);
    },
    30_000
  );
});
