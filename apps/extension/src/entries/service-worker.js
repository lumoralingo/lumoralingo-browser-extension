import "../build-config.js";
import { LumoraAuthClient } from "../lumoralingo-api.js";
import { createYoutubeActivityService } from "../background/activity/youtube-activity.js";
import { CONFIG_SCHEMA_VERSION, ensureConfigReady, getConfig, publicConfig } from "../background/config.js";
import { handleLookupStreamPort } from "../background/lookup/lookup-stream.js";
import {
  CONTEXT_MENU_DISABLE_SITE_ID,
  createSiteAccessService
} from "../background/site/site-access.js";
import { createLookupCacheService } from "../background/lookup/lookup-cache.js";
import { createProviderLookupService } from "../background/lookup/provider-lookup.js";
import { createLumoraSessionService } from "../background/session/lumora-session.js";
import { createLearningService } from "../background/wordbook/learning.js";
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
]);
const HISTORY_ONLY_MESSAGE_TYPES = new Set(["OWH_GET_LUMORA_HISTORY"]);

function logLearningEvent(event, details = {}) {
  console.info(`[LumoraLingo][learning-worker] ${event}`, details);
}

function warnLearningEvent(event, details = {}) {
  console.warn(`[LumoraLingo][learning-worker] ${event}`, details);
}

const LOOKUP_CACHE_INVALIDATION_KEYS = new Set([
  "backendBaseUrl",
  "authToken",
  "authRefreshToken",
  "lumoraBackendOrigin",
  "lumoraSession",
  "providerId",
  "enabledDictionaryProviderIds",
  "enabledTranslationProviderIds",
  "customHttpProviderConfig",
  "targetLanguage",
  "myMemoryEmail",
  "googleTranslateApiKey",
  "microsoftTranslatorApiKey",
  "microsoftTranslatorRegion",
  "deepLApiKey",
  "deepLApiBaseUrl",
  "deepLXBaseUrl",
  "deepLXApiKey",
  "llmEnabled",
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
const lookupCacheService = createLookupCacheService();
let lumoraSessionService;
const localWordbookService = createLocalWordbookService({
  broadcastEffectiveHighlightStateUpdate: (...args) =>
    lumoraSessionService.broadcastEffectiveHighlightStateUpdate(...args)
});
const {
  buildLocalWordbook,
  clearUnknownWords,
  exportUnknownWords,
  getLocalWordbookState,
  getWordListStatus,
  importWordList,
  localWordbookHasEntries,
  mockBackendOpaqueWordbookKey
} = localWordbookService;
let providerLookupService;
lumoraSessionService = createLumoraSessionService({
  getConfig,
  localWordbookService,
  logLearningEvent,
  shouldUseLocalWordbookOnly: (...args) => providerLookupService.shouldUseLocalWordbookOnly(...args)
});
const youtubeActivityService = createYoutubeActivityService({
  getConfig,
  lumoraSessionService,
  createClient: (backendOrigin) => new LumoraAuthClient({ backendOrigin }),
  isSyntheticSenderUrl: TEST_YOUTUBE_ACTIVITY_SENDER_URL
});
const {
  getLumoraDictionarySourcesPublic,
  getLumoraHighlightState,
  getLumoraHighlightStatePublic,
  getLumoraSessionPublic,
  loginLumoraAccount,
  logoutLumoraAccount,
  lookupLumoraDictionaryProvider,
  lumoraOpaqueWordbookKey,
  readLumoraSession,
  refreshLumoraHighlightStatePublic,
  resolveLumoraDictionarySelection
} = lumoraSessionService;
const clearLookupCache = () => lookupCacheService.clearAll();
const maintainStoredLookupCache = () => lookupCacheService.maintainStoredLookupCache();
providerLookupService = createProviderLookupService({
  getConfig,
  lookupCacheService,
  lookupLumoraDictionaryProvider,
  readLumoraSession,
  resolveLumoraDictionarySelection
});
const {
  authHeaders,
  fetchWithAuthRetry,
  lookupWord,
  shouldUseLocalWordbookOnly,
  testLlmProvider
} = providerLookupService;

const {
  addUnknownWord,
  deleteLumoraWordbook,
  importLumoraWordbook,
  listLumoraHistory,
  listLumoraWordbooks,
  markLumoraProficiency,
  setLumoraWordbookActive,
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

chrome.runtime.onInstalled.addListener(async () => {
  await ensureConfigReady();
  registerContextMenus();
});

chrome.runtime.onStartup?.addListener(() => {
  void ensureConfigReady().then(registerContextMenus).catch(() => {
    // A later config-backed operation will surface initialization failures.
  });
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
  if (areaName !== "local" || !Object.keys(changes).some((key) => LOOKUP_CACHE_INVALIDATION_KEYS.has(key))) {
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
  handleLookupStreamPort(port, lookupWord);
});

async function handleMessage(message, sender) {
  if (OPTIONS_ONLY_MESSAGE_TYPES.has(message?.type) && !isOptionsPageSender(sender)) {
    return {
      ok: false,
      status: "sender-not-allowed",
      error: `${message.type} is only accepted from an extension options context.`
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
    case "OWH_RECORD_YOUTUBE_ACTIVITY":
      return youtubeActivityService.recordYoutubeActivity(message, sender);
    case "OWH_GET_WORDBOOK":
      return getWordbook(httpPageUrlForSender(sender));
    case "OWH_DISABLE_HIGHLIGHTING_FOR_SITE":
      return disableHighlightingForSite(httpPageUrlForSender(sender), sender?.tab?.id);
    case "OWH_ENABLE_HIGHLIGHTING_FOR_SITE":
      return enableHighlightingForSite(httpPageUrlForSender(sender), sender?.tab?.id);
    case "OWH_TOGGLE_HIGHLIGHTING_FOR_SITE":
      return toggleHighlightingForSite(httpPageUrlForSender(sender), sender?.tab?.id);
    case "OWH_LOOKUP":
      return lookupWord(message);
    case "OWH_ADD_UNKNOWN_WORD":
      return addUnknownWord(message, sender);
    case "OWH_MARK_KNOWN":
      return markLumoraProficiency(message, "mastered");
    case "OWH_MARK_LEARNING":
      return markLumoraProficiency(message, "learning");
    case "OWH_LIST_LUMORA_WORDBOOKS":
      return listLumoraWordbooks();
    case "OWH_GET_LUMORA_HISTORY":
      return listLumoraHistory(message);
    case "OWH_IMPORT_LUMORA_WORDBOOK":
      return importLumoraWordbook(message);
    case "OWH_SET_LUMORA_WORDBOOK_ACTIVE":
      return setLumoraWordbookActive(message);
    case "OWH_DELETE_LUMORA_WORDBOOK":
      return deleteLumoraWordbook(message);
    case "OWH_IMPORT_WORDLIST":
      return importWordList(message);
    case "OWH_GET_WORDLIST_STATUS":
      return getWordListStatus();
    case "OWH_EXPORT_UNKNOWN_WORDS":
      return exportUnknownWords(message);
    case "OWH_CLEAR_LOOKUP_CACHE":
      return clearLookupCache();
    case "OWH_CLEAR_UNKNOWN_WORDS":
      return clearUnknownWords();
    case "OWH_TEST_LLM_PROVIDER":
      return testLlmProvider(message);
    case "OWH_GET_LUMORA_SESSION":
      return getLumoraSessionPublic();
    case "OWH_LUMORA_LOGIN":
      return loginLumoraAccount(message);
    case "OWH_LUMORA_LOGOUT":
      return logoutLumoraAccount();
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
function isOptionsPageSender(sender) {
  const optionsPageUrl = chrome.runtime.getURL("options.html");
  return sender?.url === optionsPageUrl && (!sender.tab || sender.tab.url === optionsPageUrl);
}

function isHistoryPageSender(sender) {
  const historyPageUrl = chrome.runtime.getURL("history.html");
  return sender?.url === historyPageUrl && (!sender.tab || sender.tab.url === historyPageUrl);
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

async function getWordbook(site) {
  await ensureConfigReady();
  const config = await getConfig();
  const startedAt = performance.now();
  const lumoraSession = await readLumoraSession();
  let localWordbook = null;
  let source = "lumoralingo";
  let opaqueWordbookKey = lumoraSession
    ? lumoraOpaqueWordbookKey(lumoraSession)
    : LOCAL_OPAQUE_WORDBOOK_KEY;
  if (!lumoraSession) {
    localWordbook = buildLocalWordbook(await getLocalWordbookState());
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
    const highlight = await getLumoraHighlightState();
    if (highlight.cache) {
      return {
        ok: true,
        diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
        wordbookFetchMs: performance.now() - startedAt,
        source: "lumoralingo",
        opaqueWordbookKey,
        stale: Boolean(highlight.stale),
        wordbook: buildWordbookFromHighlightSnapshot(highlight.cache)
      };
    }
    return {
      ok: false,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: performance.now() - startedAt,
      source: "lumoralingo",
      opaqueWordbookKey,
      category: highlight.category ?? "network",
      error: highlight.error ?? "Highlight state is unavailable."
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
