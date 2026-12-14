import "../build-config.js";
import {
  LumoraAuthClient,
  buildWordbookFromHighlightSnapshot,
  sessionIdentity
} from "../lumoralingo-api.js";
import { DEFAULT_LEARNING_LANGUAGE, isLearningLanguage } from "@lumoralingo/language-core";
import { createYoutubeActivityService } from "../background/activity/youtube-activity.js";
import {
  createRuntimeDiagnosticJournal,
  diagnosticMessageCategory,
  diagnosticLearningContext,
  diagnosticResponseContext,
  isAllowedDiagnosticContentSender,
  runtimeDiagnosticSenderContext
} from "../background/diagnostics/runtime-diagnostics.js";
import { CONFIG_SCHEMA_VERSION, ensureConfigReady, getConfig, publicConfig } from "../background/config.js";
import { handleLookupStreamPort } from "../background/lookup/lookup-stream.js";
import {
  CONTEXT_MENU_DISABLE_SITE_ID,
  createSiteAccessService
} from "../background/site/site-access.js";
import {
  fetchDictionaryAudioPayload,
  resolveDictionaryAudioRequestUrl
} from "../background/lookup/dictionary-audio.js";
import { createInlineGlossCacheService } from "../background/lookup/inline-gloss-cache.js";
import { createLookupCacheService } from "../background/lookup/lookup-cache.js";
import { createProviderLookupService } from "../background/lookup/provider-lookup.js";
import { createLumoraSessionService } from "../background/session/lumora-session.js";
import {
  PENDING_WORDBOOK_IMPORT_ALARM,
  PENDING_WORDBOOK_SYNC_ALARM,
  createLearningService
} from "../background/wordbook/learning.js";
import { LOCAL_OPAQUE_WORDBOOK_KEY, createLocalWordbookService } from "../background/wordbook/local-wordbook.js";
import { safeJson, trimTrailingSlash } from "../background/values.js";

const LOOKUP_STREAM_PORT_NAME = "owh-lookup-stream";
const TEST_YOUTUBE_ACTIVITY_SENDER_URL =
  typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__
    ? (url) =>
        url.protocol === "http:" &&
        (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
        url.pathname === "/cases/youtube-captions.html"
    : undefined;
const OPTIONS_ONLY_MESSAGE_TYPES = new Set([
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
  "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE",
  "OWH_EXPORT_RUNTIME_DIAGNOSTICS",
  "OWH_CLEAR_RUNTIME_DIAGNOSTICS"
]);
const HISTORY_ONLY_MESSAGE_TYPES = new Set(["OWH_GET_LUMORA_HISTORY"]);
const ACCOUNT_SIGN_IN_MESSAGE_TYPES = new Set(["OWH_GET_LUMORA_SESSION", "OWH_LUMORA_LOGIN"]);
const DIAGNOSTIC_CONTROL_MESSAGE_TYPES = new Set([
  "OWH_RECORD_RUNTIME_DIAGNOSTIC_EVENTS",
  "OWH_GET_RUNTIME_DIAGNOSTIC_STATUS",
  "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED",
  "OWH_MARK_RUNTIME_DIAGNOSTIC_INCIDENT",
  "OWH_OPEN_RUNTIME_DIAGNOSTICS",
  "OWH_EXPORT_RUNTIME_DIAGNOSTICS",
  "OWH_CLEAR_RUNTIME_DIAGNOSTICS"
]);
const LATENCY_SENSITIVE_MESSAGE_TYPES = new Set([
  "OWH_ADD_UNKNOWN_WORD",
  "OWH_GET_CONFIG",
  "OWH_ENABLE_HIGHLIGHTING_FOR_SITE"
]);
const DIAGNOSTIC_CONFIG_CHANGE_KEYS = new Map([
  ["enableAllSites", "enable-all-sites"],
  ["enableLocalhostByDefault", "enable-localhost"],
  ["siteAllowlist", "site-allowlist"],
  ["siteBlocklist", "site-blocklist"],
  ["youtubeCaptionsEnabled", "youtube-captions"],
  ["youtubePlaybackTrackingEnabled", "youtube-playback-tracking"],
  ["sendContext", "send-context"],
  ["lookupPopupTheme", "lookup-theme"],
  ["diagnosticsEnabled", "page-diagnostics"],
  ["runtimeDiagnosticsEnabled", "runtime-diagnostics"],
  ["lumoraSession", "account-session"],
  ["lumoraBackendOrigin", "account-backend"],
  ["enabledDictionaryProviderIds", "dictionary-providers"],
  ["enabledTranslationProviderIds", "translation-providers"],
  ["customHttpProviderConfig", "custom-provider"],
  ["targetLanguage", "target-language"],
  ["uiLocale", "ui-locale"],
  ["explanationLocale", "explanation-locale"],
  ["accountExplanationsEnabled", "account-explanations-enabled"],
  ["llmEnabled", "llm-enabled"],
  ["inlineGlossEnabled", "inline-gloss-enabled"],
  ["inlineGlossSource", "inline-gloss-source"],
  ["llmProfiles", "llm-profiles"],
  ["activeLlmProfileId", "active-llm-profile"],
  ["lookupTimeoutMs", "lookup-timeout"],
  ["importedWordList", "offline-wordlist"],
  ["unknownWordList", "unknown-wordlist"],
  ["pendingWordbookSyncQueueV1", "pending-wordbook-sync"],
  ["wordbookRevision", "wordbook-revision"]
]);
const runtimeDiagnosticJournal = createRuntimeDiagnosticJournal({
  buildConfig: globalThis.__OWH_BUILD_CONFIG__,
  extensionVersion: chrome.runtime.getManifest?.().version
});
void runtimeDiagnosticJournal.record({
  source: "service-worker",
  category: "runtime",
  event: "worker-start",
  context: {
    buildMode: globalThis.__OWH_BUILD_CONFIG__?.mode
  }
});
globalThis.addEventListener?.("error", (event) => {
  void runtimeDiagnosticJournal.record({
    source: "service-worker",
    category: "runtime",
    event: "worker-error",
    level: "error",
    context: {
      phase: "service-worker",
      reasonCode: event?.error instanceof Error ? event.error.name : "unknown-error"
    }
  });
});
globalThis.addEventListener?.("unhandledrejection", (event) => {
  void runtimeDiagnosticJournal.record({
    source: "service-worker",
    category: "runtime",
    event: "worker-unhandled-rejection",
    level: "error",
    context: {
      phase: "service-worker",
      reasonCode: event?.reason instanceof Error ? event.reason.name : "unknown-error"
    }
  });
});
let runtimeDiagnosticRecordingState = false;
let runtimeDiagnosticStateMutation = Promise.resolve();
const runtimeDiagnosticStateReady = ensureConfigReady()
  .then(getConfig)
  .then((config) => syncRuntimeDiagnosticRecording(config.runtimeDiagnosticsEnabled, {
    resetOnEnable: false,
    source: "worker-startup"
  }))
  .catch(() => runtimeDiagnosticJournal.getStatus());

function logLearningEvent(event, details = {}) {
  console.info(`[LumoraLingo][learning-worker] ${event}`, details);
  recordLearningDiagnostic(event, details, "info");
}

function warnLearningEvent(event, details = {}) {
  console.warn(`[LumoraLingo][learning-worker] ${event}`, details);
  recordLearningDiagnostic(event, details, "warning");
}

function recordLearningDiagnostic(event, details, level) {
  void runtimeDiagnosticJournal.record({
    source: "service-worker",
    category: "learning",
    event,
    level,
    context: diagnosticLearningContext(details)
  }).catch(() => {
    // Diagnostic storage must never block or fail a learning mutation.
  });
}

function logSessionEvent(event, context = {}, level = "info") {
  void runtimeDiagnosticJournal.record({
    source: "service-worker",
    category: "session",
    event,
    level,
    context
  });
}

const LOOKUP_CACHE_INVALIDATION_KEYS = new Set([
  "backendBaseUrl",
  "authToken",
  "authRefreshToken",
  "lumoraBackendOrigin",
  "lumoraSession",
  "enabledDictionaryProviderIds",
  "enabledTranslationProviderIds",
  "customHttpProviderConfig",
  "targetLanguage",
  "explanationLocale",
  "myMemoryEmail",
  "googleTranslateApiKey",
  "microsoftTranslatorApiKey",
  "microsoftTranslatorRegion",
  "deepLApiKey",
  "deepLApiBaseUrl",
  "deepLXBaseUrl",
  "deepLXApiKey",
  "llmEnabled",
  "inlineGlossEnabled",
  "inlineGlossSource",
  "llmProviderType",
  "llmBaseUrl",
  "llmApiKey",
  "llmModel",
  "llmPrompt",
  "llmTimeoutMs",
  "llmProfiles",
  "activeLlmProfileId",
  "sendContext"
]);
const BUILTIN_TRANSLATION_PROVIDER_IDS = new Set([
  "mymemory-translate",
  "google-translate",
  "microsoft-translator",
  "deepl",
  "deeplx"
]);
const inlineGlossCacheService = createInlineGlossCacheService();
const lookupCacheService = createLookupCacheService();
let lumoraSessionService;
const localWordbookService = createLocalWordbookService({
  broadcastEffectiveHighlightStateUpdate: (...args) =>
    lumoraSessionService.broadcastEffectiveHighlightStateUpdate(...args)
});
const {
  buildLocalWordbook,
  exportUnknownWords,
  getLocalWordbookState,
  getWordListStatus,
  importWordList,
  localWordbookHasEntries,
  mergePendingLocalWordbook,
  mockBackendOpaqueWordbookKey
} = localWordbookService;
let providerLookupService;
lumoraSessionService = createLumoraSessionService({
  getConfig,
  localWordbookService,
  logLearningEvent,
  logSessionEvent,
  shouldUseLocalWordbookOnly: (...args) => providerLookupService.shouldUseLocalWordbookOnly(...args)
});
const youtubeActivityService = createYoutubeActivityService({
  getConfig,
  lumoraSessionService,
  createClient: (backendOrigin) => new LumoraAuthClient({ backendOrigin }),
  isSyntheticSenderUrl: TEST_YOUTUBE_ACTIVITY_SENDER_URL
});
const {
  generateLumoraInlineGlosses,
  getLumoraDictionarySourcesPublic,
  getLumoraHighlightState,
  getLumoraHighlightStatePublic,
  getLumoraSessionPublic,
  loginLumoraAccount,
  logoutLumoraAccount,
  lookupLumoraDictionaryProvider,
  lookupLumoraExplanation,
  lumoraOpaqueWordbookKey,
  readLumoraSession,
  refreshLumoraHighlightStatePublic,
  resolveLumoraDictionarySelection,
  storedLumoraSessionMatches
} = lumoraSessionService;
const clearLookupCache = async () => {
  await Promise.all([lookupCacheService.clearAll(), inlineGlossCacheService.clearAll()]);
  return { ok: true };
};
const maintainStoredLookupCache = () => lookupCacheService.maintainStoredLookupCache();
providerLookupService = createProviderLookupService({
  getConfig,
  generateLumoraInlineGlosses,
  inlineGlossCacheService,
  lookupCacheService,
  lookupLumoraDictionaryProvider,
  lookupLumoraExplanation,
  readLumoraSession,
  resolveLumoraDictionarySelection,
  storedLumoraSessionMatches
});
const {
  authHeaders,
  fetchWithAuthRetry,
  generateInlineGlosses,
  lookupWord,
  shouldUseLocalWordbookOnly,
  testLlmProvider
} = providerLookupService;

const {
  addUnknownWord,
  clearUnknownWords,
  deleteLumoraWordbook,
  getRemovableLocalWords,
  importLumoraWordbook,
  listLumoraHistory,
  listLumoraWordbooks,
  removeLocallySavedWord,
  schedulePendingLearningSyncAlarm,
  setLumoraLexicalMastery,
  setLumoraWordbookActive,
  syncImportedWordbook,
  syncPendingLearningWords,
  validateAddUnknownWordInteractionOrigin
} = createLearningService({
  ensureConfigReady,
  httpPageUrlForSender,
  localWordbookService,
  logLearningEvent,
  lookupCacheService,
  lumoraSessionService,
  tabTitleForSender,
  warnLearningEvent
});

const {
  disableHighlightingForSite,
  enableHighlightingForSite,
  isSiteEnabled,
  registerContextMenus,
  toggleHighlightingForSite,
  updateContextMenuForSite
} = createSiteAccessService({
  ensureConfigReady,
  getConfig,
  clearMemoryLookupCache: () => lookupCacheService.clearMemory()
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === "install") {
    void chrome.tabs.create({ url: chrome.runtime.getURL("onboarding.html") }).catch(() => {
      // The tour is still available from Learning history and Settings.
    });
  }
  await ensureConfigReady();
  registerContextMenus();
  void syncPendingLearningWords({ trigger: "extension-installed" }).catch(reportSyncFailure);
});

chrome.runtime.onStartup?.addListener(() => {
  void ensureConfigReady().then(() => {
    registerContextMenus();
    return syncPendingLearningWords({ trigger: "browser-startup" });
  }).catch(() => {
    // A later config-backed operation will surface initialization failures.
  });
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === PENDING_WORDBOOK_IMPORT_ALARM) {
    resumeImportedWordbookSync();
  } else if (alarm.name === PENDING_WORDBOOK_SYNC_ALARM) {
    void syncPendingLearningWords({ trigger: "retry-alarm" }).catch(reportSyncFailure);
  }
});

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL("history.html") }).catch(() => {
    // Toolbar actions have no surface for reporting a tab creation failure.
  });
});

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_DISABLE_SITE_ID) {
    return;
  }
  void toggleHighlightingForSite(info.pageUrl ?? tab?.url ?? "", tab?.id);
});

chrome.contextMenus?.onShown?.addListener((info, tab) => {
  void updateContextMenuForSite(info.pageUrl ?? tab?.url ?? "");
});

registerContextMenus();

chrome.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  const changedKeys = Array.from(new Set(
    Object.keys(changes)
      .map((key) => DIAGNOSTIC_CONFIG_CHANGE_KEYS.get(key))
      .filter(Boolean)
  )).sort();
  const recordingChange = changes.runtimeDiagnosticsEnabled;
  const recordingSync = recordingChange
    ? syncRuntimeDiagnosticRecording(recordingChange.newValue === true, {
        resetOnEnable: true,
        source: "storage-change"
      })
    : Promise.resolve();
  if (changedKeys.length > 0) {
    void recordingSync.then(() => runtimeDiagnosticJournal.record({
      source: "service-worker",
      category: "configuration",
      event: "storage-changed",
      context: { changedKeys }
    }));
  }
  if (changes.lumoraSession?.newValue) {
    void syncPendingLearningWords({ trigger: "session-storage-change", force: true }).catch(reportSyncFailure);
    resumeImportedWordbookSync();
  } else if (changes.lumoraSession && !changes.lumoraSession.newValue) {
    void schedulePendingLearningSyncAlarm().catch(reportSyncFailure);
  }
  if (!Object.keys(changes).some((key) => LOOKUP_CACHE_INVALIDATION_KEYS.has(key))) {
    return;
  }
  void ensureConfigReady()
    .then(clearLookupCache)
    .catch(() => {
      // A later lookup will retry cache maintenance if extension storage is temporarily unavailable.
    });
});

void ensureConfigReady()
  .then(maintainStoredLookupCache)
  .catch(() => {
    // Lookup reads also perform migration and pruning, so startup maintenance is best-effort.
  });

void ensureConfigReady()
  .then(() => syncPendingLearningWords({ trigger: "worker-start" }))
  .catch(() => {
    // A later wordbook read or retry alarm will resume pending synchronization.
  });
resumeImportedWordbookSync();

function reportSyncFailure(error) {
  warnLearningEvent("sync:blocked", { category: "storage", error: error instanceof Error ? error.message : String(error) });
}

function resumeImportedWordbookSync() {
  void ensureConfigReady().then(() => syncImportedWordbook()).catch(() => {
    // The pending import stays on disk if the service worker cannot finish the attempt.
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((response) => sendResponse(response))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    });
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== LOOKUP_STREAM_PORT_NAME) {
    return;
  }
  const senderContext = runtimeDiagnosticSenderContext(port.sender, chrome.runtime.id);
  handleLookupStreamPort(port, lookupWord, {
    onEvent(event, context = {}, level = "info") {
      void runtimeDiagnosticJournal.record({
        source: "service-worker",
        category: event.startsWith("provider-") ? "provider" : "lookup",
        event,
        level,
        context: { ...senderContext, ...context }
      });
    }
  });
});

async function handleMessage(message, sender) {
  const bestEffortDiagnostics = LATENCY_SENSITIVE_MESSAGE_TYPES.has(message?.type);
  if (bestEffortDiagnostics) {
    void runtimeDiagnosticStateReady;
  } else {
    await runtimeDiagnosticStateReady;
  }
  if (DIAGNOSTIC_CONTROL_MESSAGE_TYPES.has(message?.type)) {
    return dispatchMessage(message, sender);
  }
  const startedAt = performance.now();
  const category = diagnosticMessageCategory(message?.type);
  const context = diagnosticMessageContext(message, sender);
  await recordMessageDiagnostic({
    source: "service-worker",
    category,
    event: "message-start",
    context
  }, bestEffortDiagnostics);
  try {
    const response = await dispatchMessage(message, sender);
    await recordMessageDiagnostic({
      source: "service-worker",
      category,
      event: "message-complete",
      level: response?.ok === false ? "warning" : "info",
      context: {
        ...context,
        ...diagnosticResponseContext(response),
        durationMs: performance.now() - startedAt
      }
    }, bestEffortDiagnostics);
    return response;
  } catch (error) {
    await recordMessageDiagnostic({
      source: "service-worker",
      category,
      event: "message-error",
      level: "error",
      context: {
        ...context,
        durationMs: performance.now() - startedAt,
        reasonCode: error instanceof Error ? error.name : "unknown-error"
      }
    }, bestEffortDiagnostics);
    throw error;
  }
}

function recordMessageDiagnostic(event, bestEffort) {
  const task = runtimeDiagnosticJournal.record(event);
  if (!bestEffort) {
    return task;
  }
  void task.catch(() => {
    // Diagnostics must not delay or fail a local-first wordbook commit.
  });
  return Promise.resolve();
}

async function dispatchMessage(message, sender) {
  if (message?.type === "OWH_OPEN_ACCOUNT_SETTINGS") {
    if (!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)) {
      return { ok: false, status: "sender-not-allowed" };
    }
    await chrome.runtime.openOptionsPage();
    return { ok: true };
  }
  if (message?.type === "OWH_RECORD_RUNTIME_DIAGNOSTIC_EVENTS") {
    if (!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)) {
      return { ok: false, status: "sender-not-allowed" };
    }
    const result = await runtimeDiagnosticJournal.recordBatch(message.events);
    return { ok: true, ...result };
  }
  if (message?.type === "OWH_GET_RUNTIME_DIAGNOSTIC_STATUS") {
    if (!isRuntimeDiagnosticUiSender(sender)) {
      return { ok: false, status: "sender-not-allowed" };
    }
    return { ok: true, status: await runtimeDiagnosticJournal.getStatus() };
  }
  if (message?.type === "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED") {
    if (!isRuntimeDiagnosticUiSender(sender)) {
      return { ok: false, status: "sender-not-allowed" };
    }
    const enabled = runtimeDiagnosticJournal.available && message.enabled === true;
    await chrome.storage.local.set({ runtimeDiagnosticsEnabled: enabled });
    const status = await syncRuntimeDiagnosticRecording(enabled, {
      resetOnEnable: true,
      source: isOptionsPageSender(sender) ? "options" : "page-panel"
    });
    return { ok: true, status };
  }
  if (message?.type === "OWH_MARK_RUNTIME_DIAGNOSTIC_INCIDENT") {
    if (!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)) {
      return { ok: false, status: "sender-not-allowed" };
    }
    if (!runtimeDiagnosticJournal.enabled) {
      return { ok: false, status: "diagnostics-not-recording" };
    }
    await runtimeDiagnosticJournal.record({
      source: "content-script",
      category: "diagnostics",
      event: "user-incident-marker",
      level: "warning",
      context: {
        ...runtimeDiagnosticSenderContext(sender, chrome.runtime.id),
        reasonCode: "user-reported-incident"
      }
    });
    return { ok: true, status: await runtimeDiagnosticJournal.getStatus() };
  }
  if (message?.type === "OWH_OPEN_RUNTIME_DIAGNOSTICS") {
    if (!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)) {
      return { ok: false, status: "sender-not-allowed" };
    }
    await chrome.tabs.create({
      url: chrome.runtime.getURL("options.html#section-diagnostics")
    });
    return { ok: true };
  }
  if (
    message?.type === "OWH_FETCH_DICTIONARY_AUDIO" &&
    !isAllowedDiagnosticContentSender(sender, chrome.runtime.id)
  ) {
    return { ok: false, status: "sender-not-allowed", error: "Dictionary audio sender is not allowed." };
  }
  if (OPTIONS_ONLY_MESSAGE_TYPES.has(message?.type) && !isOptionsPageSender(sender)) {
    return {
      ok: false,
      status: "sender-not-allowed",
      error: `${message.type} is only accepted from an extension options context.`
    };
  }
  if (
    ACCOUNT_SIGN_IN_MESSAGE_TYPES.has(message?.type) &&
    !isOptionsPageSender(sender) &&
    !isOnboardingPageSender(sender)
  ) {
    return {
      ok: false,
      status: "sender-not-allowed",
      error: `${message.type} is only accepted from Settings or the Quick guide.`
    };
  }
  if (HISTORY_ONLY_MESSAGE_TYPES.has(message?.type) && !isHistoryPageSender(sender)) {
    return {
      ok: false,
      status: "sender-not-allowed",
      error: `${message.type} is only accepted from the extension history page.`
    };
  }
  if (message?.type === "OWH_ADD_UNKNOWN_WORD") {
    const rejection = validateAddUnknownWordInteractionOrigin(message);
    if (rejection) {
      return rejection;
    }
  }
  if (
    message?.type === "OWH_RECORD_YOUTUBE_ACTIVITY" &&
    !youtubeActivityService.isAllowedSender(sender)
  ) {
    return { ok: false, reason: "sender_not_allowed" };
  }
  await ensureConfigReady();

  switch (message?.type) {
    case "OWH_ENSURE_CONFIG_READY":
      return { ok: true, configSchemaVersion: CONFIG_SCHEMA_VERSION };
    case "OWH_GET_CONFIG":
      return { ok: true, config: publicConfig(await getConfig()) };
    case "OWH_CLEAR_RUNTIME_DIAGNOSTICS":
      return { ok: true, status: await runtimeDiagnosticJournal.clear() };
    case "OWH_EXPORT_RUNTIME_DIAGNOSTICS": {
      const config = await getConfig();
      const liveSnapshots = await collectLiveRuntimeDiagnosticSnapshots();
      return runtimeDiagnosticJournal.exportBundle({
        configuration: runtimeDiagnosticConfigurationSummary(config),
        liveSnapshots
      });
    }
    case "OWH_RECORD_YOUTUBE_ACTIVITY":
      return youtubeActivityService.recordYoutubeActivity(message, sender);
    case "OWH_GET_WORDBOOK":
      return getWordbook(httpPageUrlForSender(sender), message.learningLanguage);
    case "OWH_DISABLE_HIGHLIGHTING_FOR_SITE":
      return disableHighlightingForSite(httpPageUrlForSender(sender), sender?.tab?.id);
    case "OWH_ENABLE_HIGHLIGHTING_FOR_SITE":
      return enableHighlightingForSite(httpPageUrlForSender(sender), sender?.tab?.id);
    case "OWH_TOGGLE_HIGHLIGHTING_FOR_SITE":
      return toggleHighlightingForSite(httpPageUrlForSender(sender), sender?.tab?.id);
    case "OWH_LOOKUP":
      return lookupWord(message);
    case "OWH_GENERATE_INLINE_GLOSSES": {
      if (!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)) {
        return { ok: false, status: "sender-not-allowed" };
      }
      const site = httpPageUrlForSender(sender);
      return generateInlineGlosses(message, { siteAllowed: (config) => isSiteEnabled(site, config) });
    }
    case "OWH_FETCH_DICTIONARY_AUDIO":
      return fetchDictionaryAudio(message);
    case "OWH_ADD_UNKNOWN_WORD":
      return addUnknownWord(message, sender);
    case "OWH_GET_REMOVABLE_LOCAL_WORDS":
    case "OWH_REMOVE_LOCALLY_SAVED_WORD":
      if (!isAllowedDiagnosticContentSender(sender, chrome.runtime.id)) {
        return { ok: false, status: "sender-not-allowed" };
      }
      return message.type === "OWH_GET_REMOVABLE_LOCAL_WORDS"
        ? getRemovableLocalWords(message)
        : removeLocallySavedWord(message);
    case "OWH_MARK_KNOWN":
      return setLumoraLexicalMastery(message, true);
    case "OWH_MARK_LEARNING":
      return setLumoraLexicalMastery(message, false);
    case "OWH_LIST_LUMORA_WORDBOOKS":
      return listLumoraWordbooks(message);
    case "OWH_GET_LUMORA_HISTORY":
      return listLumoraHistory(message);
    case "OWH_IMPORT_LUMORA_WORDBOOK":
      return importLumoraWordbook(message);
    case "OWH_SET_LUMORA_WORDBOOK_ACTIVE":
      return setLumoraWordbookActive(message);
    case "OWH_DELETE_LUMORA_WORDBOOK":
      return deleteLumoraWordbook(message);
    case "OWH_IMPORT_WORDLIST": {
      if (await readLumoraSession()) {
        return { ok: false, error: "The LumoraLingo account changed. Try importing again." };
      }
      const result = await importWordList(message);
      if (result.ok) {
        resumeImportedWordbookSync();
      }
      return result;
    }
    case "OWH_SYNC_IMPORTED_WORDBOOK":
      return syncImportedWordbook({ force: true, opaqueWordbookKey: message.opaqueWordbookKey });
    case "OWH_GET_WORDLIST_STATUS": {
      const session = await readLumoraSession();
      const ownerIdentity = session ? sessionIdentity(session.backendOrigin, session.userId) : null;
      const status = await getWordListStatus(ownerIdentity);
      return {
        ...status,
        opaqueWordbookKey: session ? lumoraOpaqueWordbookKey(session) : LOCAL_OPAQUE_WORDBOOK_KEY,
        sync: {
          ...status.sync,
          signedIn: Boolean(session)
        }
      };
    }
    case "OWH_EXPORT_UNKNOWN_WORDS": {
      const session = await readLumoraSession();
      return exportUnknownWords(message, session ? sessionIdentity(session.backendOrigin, session.userId) : null);
    }
    case "OWH_CLEAR_LOOKUP_CACHE":
      return clearLookupCache();
    case "OWH_CLEAR_UNKNOWN_WORDS": {
      const response = await clearUnknownWords();
      await schedulePendingLearningSyncAlarm();
      return response;
    }
    case "OWH_SYNC_PENDING_WORDS":
      return syncPendingLearningWords({ trigger: "manual", force: true });
    case "OWH_TEST_LLM_PROVIDER":
      return testLlmProvider(message);
    case "OWH_GET_LUMORA_SESSION":
      return getLumoraSessionPublic();
    case "OWH_LUMORA_LOGIN": {
      const response = await loginLumoraAccount(message);
      if (response.ok) {
        void syncPendingLearningWords({ trigger: "login", force: true }).catch(reportSyncFailure);
        resumeImportedWordbookSync();
      }
      return response;
    }
    case "OWH_LUMORA_LOGOUT": {
      const response = await logoutLumoraAccount();
      await schedulePendingLearningSyncAlarm();
      return response;
    }
    case "OWH_GET_LUMORA_DICTIONARY_SOURCES":
      return getLumoraDictionarySourcesPublic(message);
    case "OWH_GET_LUMORA_HIGHLIGHT_STATE":
      return getLumoraHighlightStatePublic(message);
    case "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE":
      return refreshLumoraHighlightStatePublic(message);
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

async function fetchDictionaryAudio(message) {
  const url = resolveDictionaryAudioRequestUrl(message?.url);
  if (!url) {
    return { ok: false, status: "invalid-url", error: "Dictionary audio URL is invalid." };
  }
  if (chrome.permissions?.contains) {
    const granted = await chrome.permissions.contains({
      origins: [`${url.origin}/*`]
    }).catch(() => false);
    if (!granted) {
      return {
        ok: false,
        status: "permission-denied",
        error: "Host permission is required to load dictionary audio."
      };
    }
  }
  return fetchDictionaryAudioPayload(url.href);
}

function syncRuntimeDiagnosticRecording(value, options = {}) {
  const operation = runtimeDiagnosticStateMutation.then(async () => {
    const next = runtimeDiagnosticJournal.available && value === true;
    if (next === runtimeDiagnosticRecordingState) {
      runtimeDiagnosticJournal.setRecordingEnabled(next);
      return runtimeDiagnosticJournal.getStatus();
    }
    if (next) {
      runtimeDiagnosticJournal.setRecordingEnabled(true);
      runtimeDiagnosticRecordingState = true;
      if (options.resetOnEnable) {
        await runtimeDiagnosticJournal.clear();
      }
      await runtimeDiagnosticJournal.record({
        source: "service-worker",
        category: "diagnostics",
        event: options.resetOnEnable ? "capture-start" : "capture-resumed",
        context: {
          changeSource: options.source ?? "configuration"
        }
      });
    } else {
      if (runtimeDiagnosticRecordingState) {
        await runtimeDiagnosticJournal.record({
          source: "service-worker",
          category: "diagnostics",
          event: "capture-stop",
          context: {
            changeSource: options.source ?? "configuration"
          }
        });
      }
      runtimeDiagnosticRecordingState = false;
      runtimeDiagnosticJournal.setRecordingEnabled(false);
    }
    return runtimeDiagnosticJournal.getStatus();
  });
  runtimeDiagnosticStateMutation = operation.catch(() => undefined);
  return operation;
}

function isRuntimeDiagnosticUiSender(sender) {
  return isOptionsPageSender(sender) ||
    isAllowedDiagnosticContentSender(sender, chrome.runtime.id);
}

function diagnosticMessageContext(message, sender) {
  const senderContext = runtimeDiagnosticSenderContext(sender, chrome.runtime.id);
  const operationId = typeof message?.operationId === "string" ? message.operationId : null;
  const requestId = typeof message?.transportRequestId === "string"
    ? message.transportRequestId
    : typeof message?.requestId === "string"
      ? message.requestId
      : null;
  const targetSource = message?.lookupToken?.target?.source ?? message?.interactionOrigin ?? null;
  return {
    ...senderContext,
    messageType: String(message?.type ?? "unknown"),
    operationId,
    requestId,
    targetSource,
    activeSecondsDelta: message?.type === "OWH_RECORD_YOUTUBE_ACTIVITY"
      ? Number(message?.activeSecondsDelta ?? 0)
      : undefined
  };
}

function runtimeDiagnosticConfigurationSummary(config) {
  return {
    diagnosticsEnabled: Boolean(config?.diagnosticsEnabled),
    runtimeDiagnosticsEnabled: Boolean(config?.runtimeDiagnosticsEnabled),
    signedIn: Boolean(config?.lumoraSession?.userId),
    enableAllSites: Boolean(config?.enableAllSites),
    enableLocalhostByDefault: Boolean(config?.enableLocalhostByDefault),
    allowlistCount: Array.isArray(config?.siteAllowlist) ? config.siteAllowlist.length : 0,
    blocklistCount: Array.isArray(config?.siteBlocklist) ? config.siteBlocklist.length : 0,
    youtubeCaptionsEnabled: Boolean(config?.youtubeCaptionsEnabled),
    youtubePlaybackTrackingEnabled: Boolean(config?.youtubePlaybackTrackingEnabled),
    sendContext: Boolean(config?.sendContext),
    dictionaryProviderCount: Array.isArray(config?.enabledDictionaryProviderIds)
      ? config.enabledDictionaryProviderIds.length
      : 0,
    translationProviderCount: Array.isArray(config?.enabledTranslationProviderIds)
      ? config.enabledTranslationProviderIds.length
      : 0,
    llmEnabled: Boolean(config?.llmEnabled),
    inlineGlossEnabled: Boolean(config?.inlineGlossEnabled)
  };
}

async function collectLiveRuntimeDiagnosticSnapshots() {
  if (!runtimeDiagnosticJournal.available || !chrome.tabs?.query || !chrome.tabs?.sendMessage) {
    return [];
  }
  let tabs;
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return [];
  }
  const snapshots = await Promise.all((tabs ?? []).slice(0, 16).map(async (tab) => {
    if (!Number.isSafeInteger(tab?.id)) {
      return null;
    }
    try {
      const response = await withTimeout(
        // Untargeted messages race every frame; a fast empty iframe can hide
        // the busy main document we are trying to diagnose.
        chrome.tabs.sendMessage(tab.id, { type: "OWH_GET_REDACTED_RUNTIME_DIAGNOSTICS" }, { frameId: 0 }),
        1200
      );
      return response?.ok === true ? response.snapshot ?? null : null;
    } catch {
      return null;
    }
  }));
  return snapshots.filter(Boolean);
}

function withTimeout(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("diagnostic-snapshot-timeout")), timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function isOptionsPageSender(sender) {
  const optionsPageUrl = chrome.runtime.getURL("options.html");
  return extensionPageSenderMatches(sender, optionsPageUrl);
}

function isHistoryPageSender(sender) {
  const historyPageUrl = chrome.runtime.getURL("history.html");
  return extensionPageSenderMatches(sender, historyPageUrl);
}

function isOnboardingPageSender(sender) {
  return sender?.id === chrome.runtime.id &&
    sender.frameId === 0 &&
    extensionPageSenderMatches(sender, chrome.runtime.getURL("onboarding.html"));
}

function extensionPageSenderMatches(sender, expectedUrl) {
  return extensionPageUrlMatches(sender?.url, expectedUrl) &&
    (!sender?.tab || extensionPageUrlMatches(sender.tab.url, expectedUrl));
}

function extensionPageUrlMatches(value, expectedUrl) {
  if (typeof value !== "string") {
    return false;
  }
  try {
    const actual = new URL(value);
    const expected = new URL(expectedUrl);
    actual.hash = "";
    return actual.href === expected.href;
  } catch {
    return false;
  }
}

function httpPageUrlForSender(sender) {
  return validHttpPageUrl(sender?.url) || validHttpPageUrl(sender?.tab?.url);
}

function validHttpPageUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    return "";
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function tabTitleForSender(sender) {
  return typeof sender?.tab?.title === "string" && sender.tab.title.trim()
    ? sender.tab.title.trim()
    : "";
}

async function getWordbook(site, learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
  if (!isLearningLanguage(learningLanguage)) return { ok: false, status: "unsupported_language" };
  await ensureConfigReady();
  const config = await getConfig();
  const startedAt = performance.now();
  const lumoraSession = await readLumoraSession();
  if (lumoraSession) {
    void syncPendingLearningWords({ trigger: "wordbook-read" }).catch(reportSyncFailure);
  }
  let localWordbook = null;
  let source = "lumoralingo";
  let opaqueWordbookKey = lumoraSession
    ? lumoraOpaqueWordbookKey(lumoraSession)
    : LOCAL_OPAQUE_WORDBOOK_KEY;
  if (!lumoraSession) {
    localWordbook = buildLocalWordbook(await getLocalWordbookState(), learningLanguage);
    const useLocal = localWordbookHasEntries(localWordbook) || shouldUseLocalWordbookOnly(config);
    source = useLocal ? "local" : "mock-backend";
    opaqueWordbookKey = useLocal ? LOCAL_OPAQUE_WORDBOOK_KEY : mockBackendOpaqueWordbookKey(config);
  }
  if (!isSiteEnabled(site, config)) {
    return {
      ok: false,
      disabled: true,
      source,
      opaqueWordbookKey,
      diagnosticsEnabled: false,
      error: "Site is not enabled."
    };
  }

  if (lumoraSession) {
    const highlight = await getLumoraHighlightState(learningLanguage);
    const current = await readLumoraSession();
    if (!current || lumoraOpaqueWordbookKey(current) !== opaqueWordbookKey) return { ok: false, status: "account-changed" };
    const ownerIdentity = sessionIdentity(lumoraSession.backendOrigin, lumoraSession.userId);
    const remoteWordbook = highlight.cache?.identity === ownerIdentity
      ? buildWordbookFromHighlightSnapshot(highlight.cache)
      : null;
    return {
      ok: true,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: performance.now() - startedAt,
      source: "lumoralingo",
      opaqueWordbookKey,
      stale: !remoteWordbook || Boolean(highlight.stale),
      wordbook: mergePendingLocalWordbook(remoteWordbook, await getLocalWordbookState(), ownerIdentity, learningLanguage)
    };
  }

  if (localWordbookHasEntries(localWordbook) || shouldUseLocalWordbookOnly(config)) {
    return {
      ok: true,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: performance.now() - startedAt,
      source: "local",
      opaqueWordbookKey: LOCAL_OPAQUE_WORDBOOK_KEY,
      wordbook: localWordbook
    };
  }

  return getBackendWordbook(site, config, startedAt);
}

async function getBackendWordbook(site, config, startedAt) {
  const opaqueWordbookKey = mockBackendOpaqueWordbookKey(config);
  try {
    const url = new URL(`${trimTrailingSlash(config.backendBaseUrl)}/wordbook`);
    url.searchParams.set("lang", "en");
    url.searchParams.set("site", site);

    const response = await fetchWithAuthRetry(config, url, {
      method: "GET",
      headers: authHeaders(config)
    });
    const elapsedMs = performance.now() - startedAt;
    const body = await safeJson(response);

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
        wordbookFetchMs: elapsedMs,
        source: "mock-backend",
        opaqueWordbookKey,
        error: body?.message ?? body?.error ?? response.statusText
      };
    }

    return {
      ok: true,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: elapsedMs,
      source: "mock-backend",
      opaqueWordbookKey,
      wordbook: body
    };
  } catch (error) {
    return {
      ok: false,
      status: "network-error",
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: performance.now() - startedAt,
      source: "mock-backend",
      opaqueWordbookKey,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
