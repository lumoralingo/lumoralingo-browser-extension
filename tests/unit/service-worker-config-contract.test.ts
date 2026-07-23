import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";

let source = "";

beforeAll(async () => {
  source = await readFile(
    new URL("../../apps/extension/src/service-worker.js", import.meta.url),
    "utf8"
  );
});

function section(start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex, `missing section start: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `missing section end: ${end}`).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("service worker v2 config and protocol contracts", () => {
  test("uses the shared mode defaults and applies migration phases before app defaults", () => {
    expect(source).toContain('from "./extension-config.js"');
    expect(source).toContain("extensionConfigDefaultsForMode(CONFIG_MODE)");

    const migration = section(
      "async function migrateThenFillConfigDefaults()",
      "chrome.runtime.onInstalled.addListener"
    );
    const rawRead = migration.indexOf("chrome.storage.local.get(null)");
    const plan = migration.indexOf("createConfigMigrationPlan(rawStored, CONFIG_MODE)");
    const phasedWrites = migration.indexOf('for (const phase of ["migration", "defaults"])');
    const missingDefaults = migration.indexOf("const missingDefaults = {}");
    expect(rawRead).toBeGreaterThanOrEqual(0);
    expect(plan).toBeGreaterThan(rawRead);
    expect(phasedWrites).toBeGreaterThan(plan);
    expect(missingDefaults).toBeGreaterThan(phasedWrites);
    expect(migration).toContain("await chrome.storage.local.set(step.values)");

    const getConfig = section("async function getConfig()", "function publicConfig(config)");
    expect(getConfig).toContain("await ensureConfigReady()");
    expect(getConfig).toContain("chrome.storage.local.get(CONFIG_STORAGE_KEYS)");

    const installed = section(
      "chrome.runtime.onInstalled.addListener",
      "chrome.runtime.onStartup?.addListener"
    );
    expect(installed).toContain("await ensureConfigReady()");
    for (const [start, end] of [
      ["async function getWordbook(site)", "async function getBackendWordbook"],
      ["async function updateContextMenuForSite(site)", "async function toggleHighlightingForSite"],
      ["async function toggleHighlightingForSite(site, tabId)", "async function disableHighlightingForSite"],
      ["async function disableHighlightingForSite(site, tabId)", "async function enableHighlightingForSite"],
      ["async function enableHighlightingForSite(site, tabId)", "function isSiteEnabled"]
    ]) {
      expect(section(start, end)).toContain("await ensureConfigReady()");
    }
  });

  test("exposes the v2 public flags without exposing credentials", () => {
    const publicConfig = section("function publicConfig(config)", "async function getWordbook(site)");
    for (const field of [
      "configSchemaVersion",
      "youtubeCaptionsEnabled",
      "globalAccessNeedsReconfirmation",
      "userConfirmedEnableAllSitesAt"
    ]) {
      expect(publicConfig).toContain(field);
    }
    for (const secret of [
      "authToken",
      "authRefreshToken",
      "customHttpProviderConfig",
      "googleTranslateApiKey",
      "llmApiKey",
      "llmProfiles"
    ]) {
      expect(publicConfig).not.toContain(secret);
    }
  });

  test("echoes one immutable stream envelope on every response type", () => {
    const stream = section("function handleLookupStreamPort(port)", "async function handleMessage(message, sender)");
    expect(stream).not.toMatch(/\brequestId\b/);
    expect(stream).toContain("transportRequestId");
    expect(stream).toContain("deepFreeze(message.lookupToken)");
    expect(stream).toContain("isValidLookupToken(message.lookupToken)");
    for (const type of [
      "OWH_LOOKUP_STREAM_START",
      "OWH_LOOKUP_PROVIDER_RESULT",
      "OWH_LOOKUP_STREAM_PROGRESS",
      "OWH_LOOKUP_CONTEXT_RESULT",
      "OWH_LOOKUP_STREAM_COMPLETE"
    ]) {
      const responseStart = stream.indexOf(`type: "${type}"`);
      expect(responseStart, `missing stream response: ${type}`).toBeGreaterThanOrEqual(0);
      expect(stream.slice(responseStart, responseStart + 140)).toContain("...envelope");
    }
  });

  test("validates add origins before the config storage barrier", () => {
    const origins = section("const ALLOWED_ADD_INTERACTION_ORIGINS", "const OPTIONS_ONLY_MESSAGE_TYPES");
    for (const origin of ["legacy-dom", "manual-page", "youtube-caption", "reserved-player-selection"]) {
      expect(origins).toContain(`"${origin}"`);
    }

    const messages = section("async function handleMessage(message, sender)", "async function getConfig()");
    expect(messages.indexOf("validateAddUnknownWordInteractionOrigin(message)")).toBeLessThan(
      messages.indexOf("await ensureConfigReady()")
    );

    const add = section("async function addUnknownWord(message, sender)", "async function addLumoraLearningWord(input)");
    expect(add.indexOf("validateAddUnknownWordInteractionOrigin(message)")).toBeLessThan(
      add.indexOf("await ensureConfigReady()")
    );
    expect(add.indexOf("await ensureConfigReady()")).toBeLessThan(add.indexOf("readLumoraSession()"));
  });

  test("derives page-scoped commands and learning provenance from trusted sender metadata", () => {
    const messages = section("async function handleMessage(message, sender)", "function httpPageUrlForSender(sender)");
    expect(messages).not.toContain("message.site");
    for (const type of [
      "OWH_GET_WORDBOOK",
      "OWH_DISABLE_HIGHLIGHTING_FOR_SITE",
      "OWH_ENABLE_HIGHLIGHTING_FOR_SITE",
      "OWH_TOGGLE_HIGHLIGHTING_FOR_SITE"
    ]) {
      const caseStart = messages.indexOf(`case "${type}":`);
      expect(caseStart, `missing sender-scoped command: ${type}`).toBeGreaterThanOrEqual(0);
      expect(messages.slice(caseStart, caseStart + 180)).toContain("httpPageUrlForSender(sender)");
    }

    const senderUrl = section("function httpPageUrlForSender(sender)", "function tabTitleForSender(sender)");
    expect(senderUrl).toContain("validHttpPageUrl(sender?.url) || validHttpPageUrl(sender?.tab?.url)");
    expect(senderUrl).toContain('url.protocol === "http:" || url.protocol === "https:"');

    const add = section("async function addUnknownWord(message, sender)", "async function addLumoraLearningWord(input)");
    expect(add).toContain("sourceId: httpPageUrlForSender(sender)");
    expect(add).toContain("sourceTitle: tabTitleForSender(sender)");
    expect(add).toContain("contextSentence: message.contextSentence ?? message.context ?? null");
    expect(add).not.toContain("captionScoped");
  });

  test("allows only the exact options page to invoke an options-only command", () => {
    const allowlist = section("const OPTIONS_ONLY_MESSAGE_TYPES", "const lumoraRefreshPromises");
    const optionsOnlyTypes = [
      "OWH_ENSURE_CONFIG_READY",
      "OWH_LIST_LUMORA_WORDBOOKS",
      "OWH_IMPORT_LUMORA_WORDBOOK",
      "OWH_SET_LUMORA_WORDBOOK_ACTIVE",
      "OWH_DELETE_LUMORA_WORDBOOK",
      "OWH_IMPORT_WORDLIST",
      "OWH_GET_WORDLIST_STATUS",
      "OWH_EXPORT_UNKNOWN_WORDS",
      "OWH_CLEAR_LOOKUP_CACHE",
      "OWH_CLEAR_UNKNOWN_WORDS",
      "OWH_TEST_LLM_PROVIDER",
      "OWH_GET_LUMORA_SESSION",
      "OWH_LUMORA_LOGIN",
      "OWH_LUMORA_LOGOUT",
      "OWH_GET_LUMORA_DICTIONARY_SOURCES",
      "OWH_GET_LUMORA_HIGHLIGHT_STATE",
      "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE"
    ];
    for (const type of optionsOnlyTypes) {
      expect(allowlist).toContain(`"${type}"`);
    }
    for (const contentType of [
      "OWH_GET_CONFIG",
      "OWH_GET_WORDBOOK",
      "OWH_LOOKUP",
      "OWH_ADD_UNKNOWN_WORD",
      "OWH_MARK_KNOWN",
      "OWH_MARK_LEARNING",
      "OWH_ENABLE_HIGHLIGHTING_FOR_SITE"
    ]) {
      expect(allowlist).not.toContain(`"${contentType}"`);
    }

    const messages = section("async function handleMessage(message, sender)", "async function getConfig()");
    const gate = messages.indexOf("OPTIONS_ONLY_MESSAGE_TYPES.has(message?.type) && !isOptionsPageSender(sender)");
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(messages.slice(gate, gate + 260)).toContain('status: "sender-not-allowed"');
    expect(gate).toBeLessThan(messages.indexOf("validateAddUnknownWordInteractionOrigin(message)"));
    expect(gate).toBeLessThan(messages.indexOf("await ensureConfigReady()"));

    const senderCheck = section("function isOptionsPageSender(sender)", "function httpPageUrlForSender(sender)");
    expect(senderCheck).toContain('chrome.runtime.getURL("options.html")');
    expect(senderCheck).toContain("sender?.url === optionsPageUrl");
    expect(senderCheck).toContain("!sender.tab || sender.tab.url === optionsPageUrl");
  });

  test("keeps highlight broadcasts on an explicit non-secret payload", () => {
    const broadcaster = section(
      "async function broadcastHighlightStateUpdate(update)",
      "async function ensureValidLumoraAccessToken(session)"
    );
    expect(broadcaster).toContain('type: "OWH_HIGHLIGHT_STATE_UPDATED"');
    expect(broadcaster).toContain("opaqueWordbookKey: update.opaqueWordbookKey");
    expect(broadcaster).not.toContain("...update");
    expect(broadcaster).not.toMatch(/authToken|refreshToken|apiKey|identity/);

    expect(source).toContain('broadcastEffectiveHighlightStateUpdate("local-import")');
    expect(source).toContain('broadcastEffectiveHighlightStateUpdate("local-clear")');
    expect(source).toContain('broadcastEffectiveHighlightStateUpdate("add-learning")');
  });
});
