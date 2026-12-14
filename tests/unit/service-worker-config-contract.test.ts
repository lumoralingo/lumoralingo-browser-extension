import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";

let serviceWorkerSource = "";
let configSource = "";
let learningSource = "";
let localWordbookSource = "";
let lookupStreamSource = "";
let lumoraSessionSource = "";
let siteAccessSource = "";

beforeAll(async () => {
  [
    serviceWorkerSource,
    configSource,
    learningSource,
    localWordbookSource,
    lookupStreamSource,
    lumoraSessionSource,
    siteAccessSource
  ] = await Promise.all([
    "../../apps/extension/src/entries/service-worker.js",
    "../../apps/extension/src/background/config.js",
    "../../apps/extension/src/background/wordbook/learning.js",
    "../../apps/extension/src/background/wordbook/local-wordbook.js",
    "../../apps/extension/src/background/lookup/lookup-stream.js",
    "../../apps/extension/src/background/session/lumora-session.js",
    "../../apps/extension/src/background/site/site-access.js"
  ].map((path) => readFile(new URL(path, import.meta.url), "utf8")));
});

function section(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex, `missing section start: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `missing section end: ${end}`).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("service worker v5 config and protocol contracts", () => {
  test("uses the shared mode defaults and applies migration phases before app defaults", () => {
    expect(configSource).toContain('from "../extension-config.js"');
    expect(configSource).toContain("extensionConfigDefaultsForMode(CONFIG_MODE, LOCALE_DEFAULTS)");
    expect(configSource).toContain('lookupPopupTheme: "light"');

    const migration = section(
      configSource,
      "async function migrateThenFillConfigDefaults()",
      "export async function getConfig()"
    );
    const rawRead = migration.indexOf("chrome.storage.local.get(null)");
    const plan = migration.indexOf("createConfigMigrationPlan(rawStored, CONFIG_MODE, LOCALE_DEFAULTS)");
    const phasedWrites = migration.indexOf('for (const phase of ["migration", "defaults"])');
    const missingDefaults = migration.indexOf("const missingDefaults = {}");
    expect(rawRead).toBeGreaterThanOrEqual(0);
    expect(plan).toBeGreaterThan(rawRead);
    expect(phasedWrites).toBeGreaterThan(plan);
    expect(missingDefaults).toBeGreaterThan(phasedWrites);
    expect(migration).toContain("await chrome.storage.local.set(step.values)");

    const getConfig = section(configSource, "export async function getConfig()", "export function publicConfig(config)");
    expect(getConfig).toContain("await ensureConfigReady()");
    expect(getConfig).toContain("chrome.storage.local.get(CONFIG_STORAGE_KEYS)");
    expect(getConfig).toContain('diagnosticsEnabled: CONFIG_MODE === "prod" ? false');
    expect(getConfig).toContain('runtimeDiagnosticsEnabled: CONFIG_MODE === "prod"');

    const installed = section(
      serviceWorkerSource,
      "chrome.runtime.onInstalled.addListener",
      "chrome.runtime.onStartup?.addListener"
    );
    expect(installed).toContain("await ensureConfigReady()");
    for (const [source, start, end] of [
      [serviceWorkerSource, "async function getWordbook(site,", "async function getBackendWordbook"],
      [siteAccessSource, "async function updateContextMenuForSite(site)", "async function toggleHighlightingForSite"],
      [siteAccessSource, "async function toggleHighlightingForSite(site, tabId)", "async function disableHighlightingForSite"],
      [siteAccessSource, "async function disableHighlightingForSite(site, tabId)", "async function enableHighlightingForSite"],
      [siteAccessSource, "async function enableHighlightingForSite(site, tabId)", "function isSiteEnabled"]
    ]) {
      expect(section(source, start, end)).toContain("await ensureConfigReady()");
    }
  });

  test("imports the signed-in wordbook snapshot builder", () => {
    const imports = serviceWorkerSource.slice(0, serviceWorkerSource.indexOf("const LOOKUP_STREAM_PORT_NAME"));
    expect(imports).toMatch(
      /import\s*{[^}]*\bbuildWordbookFromHighlightSnapshot\b[^}]*}\s*from\s*"\.\.\/lumoralingo-api\.js";/s
    );
    expect(
      section(serviceWorkerSource, "async function getWordbook(site,", "async function getBackendWordbook")
    ).toContain("buildWordbookFromHighlightSnapshot(highlight.cache)");
  });

  test("automatically opens the onboarding tour only for a new install", () => {
    const installed = section(
      serviceWorkerSource,
      "chrome.runtime.onInstalled.addListener",
      "chrome.runtime.onStartup?.addListener"
    );
    expect(installed).toMatch(/if \(reason === "install"\) \{\s+void chrome\.tabs\.create\(\{ url: chrome\.runtime\.getURL\("onboarding\.html"\)/u);
    expect(serviceWorkerSource.match(/chrome\.tabs\.create\(\{\s*url:\s*chrome\.runtime\.getURL\("onboarding\.html"\)/gu)).toHaveLength(1);
  });

  test("opens History directly from the toolbar action", () => {
    const toolbarAction = section(
      serviceWorkerSource,
      "chrome.action.onClicked.addListener",
      "chrome.contextMenus?.onClicked.addListener"
    );
    expect(toolbarAction).toContain('chrome.runtime.getURL("history.html")');
    expect(toolbarAction).toContain("chrome.tabs.create");
  });

  test("exposes the v5 public flags without exposing credentials", () => {
    const publicConfig = section(configSource, "export function publicConfig(config)", "function arrayOfStrings(value)");
    for (const field of [
      "configSchemaVersion",
      "uiLocale",
      "explanationLocale",
      "inlineGlossEnabled",
      "activeLlmProfileRevision",
      "youtubeCaptionsEnabled",
      "youtubeCaptionHistoryCount",
      "youtubePlaybackTrackingEnabled",
      "runtimeDiagnosticsEnabled",
      "lumoraSessionVersion",
      "lookupPopupTheme",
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
    expect(lookupStreamSource).not.toMatch(/\brequestId\b/);
    expect(lookupStreamSource).toContain("transportRequestId");
    expect(lookupStreamSource).toContain("deepFreeze(message.lookupToken)");
    expect(lookupStreamSource).toContain("isValidLookupToken(message.lookupToken)");
    for (const type of [
      "OWH_LOOKUP_STREAM_START",
      "OWH_LOOKUP_PROVIDER_RESULT",
      "OWH_LOOKUP_STREAM_PROGRESS",
      "OWH_LOOKUP_CONTEXT_RESULT",
      "OWH_LOOKUP_STREAM_COMPLETE"
    ]) {
      const responseStart = lookupStreamSource.indexOf(`type: "${type}"`);
      expect(responseStart, `missing stream response: ${type}`).toBeGreaterThanOrEqual(0);
      expect(lookupStreamSource.slice(responseStart, responseStart + 140)).toContain("...envelope");
    }
  });

  test("validates add origins before the config storage barrier", () => {
    const origins = section(
      learningSource,
      "const ALLOWED_LEARNING_INTERACTION_ORIGINS",
      "export function createLearningService"
    );
    for (const origin of ["legacy-dom", "manual-page", "youtube-caption", "reserved-player-selection"]) {
      expect(origins).toContain(`"${origin}"`);
    }

    const messages = section(serviceWorkerSource, "async function handleMessage(message, sender)", "function isOptionsPageSender");
    expect(messages.indexOf("validateAddUnknownWordInteractionOrigin(message)")).toBeLessThan(
      messages.indexOf("await ensureConfigReady()")
    );

    const add = section(learningSource, "async function addUnknownWord(message, sender)", "async function syncPendingLearningWords(options = {})");
    expect(add.indexOf("validateAddUnknownWordInteractionOrigin(message)")).toBeLessThan(
      add.indexOf("await ensureConfigReady()")
    );
    expect(add.indexOf("await ensureConfigReady()")).toBeLessThan(add.indexOf("readLumoraSession()"));
  });

  test("limits local save removal and membership reads to page content scripts", () => {
    const commands = section(serviceWorkerSource, 'case "OWH_GET_REMOVABLE_LOCAL_WORDS":', 'case "OWH_MARK_KNOWN":');
    expect(commands).toContain('case "OWH_REMOVE_LOCALLY_SAVED_WORD":');
    expect(commands).toContain("!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)");
    expect(commands.indexOf('status: "sender-not-allowed"')).toBeLessThan(commands.indexOf("removeLocallySavedWord(message)"));
  });

  test("validates YouTube activity senders before the config storage barrier", () => {
    const messages = section(serviceWorkerSource, "async function handleMessage(message, sender)", "function isOptionsPageSender");
    const senderGate = messages.indexOf("!youtubeActivityService.isAllowedSender(sender)");
    expect(senderGate).toBeGreaterThanOrEqual(0);
    expect(messages.slice(senderGate, senderGate + 180)).toContain('reason: "sender_not_allowed"');
    expect(senderGate).toBeLessThan(messages.indexOf("await ensureConfigReady()"));
    expect(messages).toContain('case "OWH_RECORD_YOUTUBE_ACTIVITY":');
    expect(messages).toContain("youtubeActivityService.recordYoutubeActivity(message, sender)");
  });

  test("derives page-scoped commands and learning provenance from trusted sender metadata", () => {
    const messages = section(serviceWorkerSource, "async function handleMessage(message, sender)", "function isOptionsPageSender");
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

    const senderUrl = section(serviceWorkerSource, "function httpPageUrlForSender(sender)", "function tabTitleForSender(sender)");
    expect(senderUrl).toContain("validHttpPageUrl(sender?.url) || validHttpPageUrl(sender?.tab?.url)");
    expect(senderUrl).toContain('url.protocol === "http:" || url.protocol === "https:"');

    const add = section(learningSource, "async function addUnknownWord(message, sender)", "async function syncPendingLearningWords(options = {})");
    expect(add).toContain("const sourceId = httpPageUrlForSender(sender)");
    expect(add).toContain("const sourceTitle = tabTitleForSender(sender)");
    expect(add).toContain("const contextSentence = message.contextSentence ?? message.context ?? null");
    expect(add).not.toContain("captionScoped");
  });

  test("allows only the exact options page to invoke an options-only command", () => {
    const allowlist = section(
      serviceWorkerSource,
      "const OPTIONS_ONLY_MESSAGE_TYPES",
      "const HISTORY_ONLY_MESSAGE_TYPES"
    );
    const optionsOnlyTypes = [
      "OWH_ENSURE_CONFIG_READY",
      "OWH_LIST_LUMORA_WORDBOOKS",
      "OWH_IMPORT_LUMORA_WORDBOOK",
      "OWH_SET_LUMORA_WORDBOOK_ACTIVE",
      "OWH_DELETE_LUMORA_WORDBOOK",
      "OWH_IMPORT_WORDLIST",
      "OWH_SYNC_IMPORTED_WORDBOOK",
      "OWH_GET_WORDLIST_STATUS",
      "OWH_EXPORT_UNKNOWN_WORDS",
      "OWH_CLEAR_LOOKUP_CACHE",
      "OWH_CLEAR_UNKNOWN_WORDS",
      "OWH_SYNC_PENDING_WORDS",
      "OWH_TEST_LLM_PROVIDER",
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
      "OWH_ENABLE_HIGHLIGHTING_FOR_SITE",
      "OWH_RECORD_YOUTUBE_ACTIVITY"
    ]) {
      expect(allowlist).not.toContain(`"${contentType}"`);
    }

    const messages = section(serviceWorkerSource, "async function handleMessage(message, sender)", "function isOptionsPageSender");
    const gate = messages.indexOf("OPTIONS_ONLY_MESSAGE_TYPES.has(message?.type) && !isOptionsPageSender(sender)");
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(messages.slice(gate, gate + 260)).toContain('status: "sender-not-allowed"');
    expect(gate).toBeLessThan(messages.indexOf("validateAddUnknownWordInteractionOrigin(message)"));
    expect(gate).toBeLessThan(messages.indexOf("await ensureConfigReady()"));

    const senderCheck = section(serviceWorkerSource, "function isOptionsPageSender(sender)", "function httpPageUrlForSender(sender)");
    expect(senderCheck).toContain('chrome.runtime.getURL("options.html")');
    expect(senderCheck).toContain("extensionPageSenderMatches(sender, optionsPageUrl)");
    expect(senderCheck).toContain('actual.hash = ""');
    expect(senderCheck).toContain("actual.href === expected.href");
  });

  test("allows only Settings and the top-level Quick guide to start sign-in or read its status", () => {
    const allowlist = section(serviceWorkerSource, "const ACCOUNT_SIGN_IN_MESSAGE_TYPES", "const DIAGNOSTIC_CONTROL_MESSAGE_TYPES");
    expect(allowlist).toContain('new Set(["OWH_GET_LUMORA_SESSION", "OWH_LUMORA_LOGIN"])');

    const gate = section(serviceWorkerSource, "ACCOUNT_SIGN_IN_MESSAGE_TYPES.has(message?.type)", "if (HISTORY_ONLY_MESSAGE_TYPES.has");
    expect(gate).toContain("!isOptionsPageSender(sender) &&");
    expect(gate).toContain("!isOnboardingPageSender(sender)");
    expect(gate).toContain('status: "sender-not-allowed"');

    const senderCheck = section(serviceWorkerSource, "function isOnboardingPageSender(sender)", "function extensionPageSenderMatches");
    expect(senderCheck).toContain("sender?.id === chrome.runtime.id");
    expect(senderCheck).toContain("sender.frameId === 0");
    expect(senderCheck).toContain('extensionPageSenderMatches(sender, chrome.runtime.getURL("onboarding.html"))');
  });

  test("allows history reads only from the exact extension history page", () => {
    const allowlist = section(
      serviceWorkerSource,
      "const HISTORY_ONLY_MESSAGE_TYPES",
      "function logLearningEvent"
    );
    expect(allowlist).toContain('"OWH_GET_LUMORA_HISTORY"');

    const messages = section(serviceWorkerSource, "async function handleMessage(message, sender)", "function isOptionsPageSender");
    const gate = messages.indexOf("HISTORY_ONLY_MESSAGE_TYPES.has(message?.type) && !isHistoryPageSender(sender)");
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(messages.slice(gate, gate + 260)).toContain('status: "sender-not-allowed"');
    expect(gate).toBeLessThan(messages.indexOf("await ensureConfigReady()"));
    expect(messages).toContain('case "OWH_GET_LUMORA_HISTORY":');
    expect(messages).toContain("return listLumoraHistory(message)");

    const senderCheck = section(serviceWorkerSource, "function isHistoryPageSender(sender)", "function httpPageUrlForSender(sender)");
    expect(senderCheck).toContain('chrome.runtime.getURL("history.html")');
    expect(senderCheck).toContain("extensionPageSenderMatches(sender, historyPageUrl)");
    expect(senderCheck).toContain('actual.hash = ""');
    expect(senderCheck).toContain("actual.href === expected.href");
  });

  test("gates diagnostic controls and permits only an exact options page with an optional hash", () => {
    const allowlist = section(
      serviceWorkerSource,
      "const OPTIONS_ONLY_MESSAGE_TYPES",
      "const HISTORY_ONLY_MESSAGE_TYPES"
    );
    expect(allowlist).toContain('"OWH_EXPORT_RUNTIME_DIAGNOSTICS"');
    expect(allowlist).toContain('"OWH_CLEAR_RUNTIME_DIAGNOSTICS"');
    expect(allowlist).not.toContain('"OWH_MARK_RUNTIME_DIAGNOSTIC_INCIDENT"');

    const messages = section(serviceWorkerSource, "async function handleMessage(message, sender)", "function isOptionsPageSender(sender)");
    expect(messages).toContain('message?.type === "OWH_RECORD_RUNTIME_DIAGNOSTIC_EVENTS"');
    expect(messages).toContain("isAllowedDiagnosticContentSender(sender, chrome.runtime.id)");
    expect(messages).toContain('message?.type === "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED"');
    expect(messages).toContain('message?.type === "OWH_MARK_RUNTIME_DIAGNOSTIC_INCIDENT"');
    expect(messages).toContain('event: "user-incident-marker"');
    expect(messages).toContain('chrome.runtime.getURL("options.html#section-diagnostics")');

    const senderCheck = section(serviceWorkerSource, "function isOptionsPageSender(sender)", "function httpPageUrlForSender(sender)");
    expect(senderCheck).toContain('actual.hash = ""');
    expect(senderCheck).toContain("actual.href === expected.href");
  });

  test("keeps highlight broadcasts on an explicit non-secret payload", () => {
    const broadcaster = section(
      lumoraSessionSource,
      "async function broadcastHighlightStateUpdate(update)",
      "async function ensureValidLumoraAccessToken(session)"
    );
    expect(broadcaster).toContain('type: "OWH_HIGHLIGHT_STATE_UPDATED"');
    expect(broadcaster).toContain("opaqueWordbookKey: update.opaqueWordbookKey");
    expect(broadcaster).not.toContain("...update");
    expect(broadcaster).not.toMatch(/authToken|refreshToken|apiKey|identity/);

    expect(localWordbookSource).toContain('broadcastEffectiveHighlightStateUpdate("local-import",');
    expect(learningSource).toContain('broadcastEffectiveHighlightStateUpdate("local-clear")');
    expect(learningSource).toContain('broadcastEffectiveHighlightStateUpdate("add-learning-local-commit",');
    expect(learningSource).toContain('broadcastEffectiveHighlightStateUpdate("remove-learning-local-commit",');
  });
});
