import "./build-config.js";
import {
  addUnknownWordToList,
  createEmptyLookupCacheStore,
  createEmptyUnknownWordList,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  isLookupCacheEntryFresh,
  LOOKUP_CACHE_MAX_ENTRIES,
  LOOKUP_CACHE_TTL_MS,
  mergeWordbooks,
  normalizeLookupCacheStore,
  normalizeWord,
  parseWordListText,
  putLookupCacheEntry
} from "./local-wordbook.js";
import {
  createAnthropicContextProvider,
  createDatamuseProvider,
  createDeepLProvider,
  createDeepLXProvider,
  createFreeDictionaryProvider,
  createGeminiContextProvider,
  createGoogleTranslateProvider,
  createMicrosoftTranslatorProvider,
  createMyMemoryTranslationProvider,
  createOpenAICompatibleContextProvider,
  ProviderHttpError,
  ProviderTimeoutError
} from "./provider-sdk.js";
import {
  isLlmProfileReady,
  parseLlmCustomHeaders,
  resolveActiveLlmProfile,
  validateLlmProfile
} from "./llm-provider-config.js";
import {
  LumoraApiError,
  LumoraAuthClient,
  buildHighlightSnapshotCache,
  buildSession,
  buildWordbookFromHighlightSnapshot,
  publicHighlightCache,
  normalizeBackendOrigin,
  sessionIdentity,
  shouldRefreshAccessToken,
  toPublicSession
} from "./lumoralingo-api.js";

const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};

const DEFAULT_CONFIG = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  lumoraBackendOrigin: "",
  authToken: BUILD_CONFIG.authTokenDefault ?? "",
  authRefreshToken: BUILD_CONFIG.authRefreshTokenDefault ?? "",
  lumoraSession: null,
  lumoraHighlightCache: null,
  providerId: "free-dictionary-api",
  enabledDictionaryProviderIds: ["free-dictionary-api", "datamuse"],
  enabledTranslationProviderIds: BUILD_CONFIG.mode === "test" ? [] : ["mymemory-translate"],
  customHttpProviderConfig: "",
  targetLanguage: "zh-Hans",
  myMemoryEmail: "",
  googleTranslateApiKey: "",
  microsoftTranslatorApiKey: "",
  microsoftTranslatorRegion: "",
  deepLApiKey: "",
  deepLApiBaseUrl: "https://api-free.deepl.com/v2/translate",
  deepLXBaseUrl: "http://127.0.0.1:1188",
  deepLXApiKey: "",
  llmEnabled: false,
  llmProviderType: "openai-compatible",
  llmBaseUrl: "https://api.openai.com/v1",
  llmApiKey: "",
  llmModel: "gpt-4.1-mini",
  llmPrompt: "",
  llmTimeoutMs: 15_000,
  llmProfiles: [],
  activeLlmProfileId: "",
  sendContext: true,
  diagnosticsEnabled: Boolean(BUILD_CONFIG.diagnosticsEnabledDefault),
  enableLocalhostByDefault: Boolean(BUILD_CONFIG.enableLocalhostByDefaultDefault),
  enableAllSites: false,
  siteAllowlist: [],
  siteBlocklist: [],
  lookupTimeoutMs: 5000
};

const lookupCache = new Map();
const LOCAL_WORDLIST_STORAGE_KEYS = ["importedWordList", "unknownWordList", "wordbookRevision"];
const CONTEXT_MENU_DISABLE_SITE_ID = "owh-disable-highlighting-site";
const LOOKUP_STREAM_PORT_NAME = "owh-lookup-stream";
const LUMORA_SESSION_STORAGE_KEY = "lumoraSession";
const LUMORA_ACCESS_TOKEN_SESSION_KEY = "lumoraAccessToken";
const LUMORA_BACKEND_ORIGIN_KEY = "lumoraBackendOrigin";
const LUMORA_HIGHLIGHT_CACHE_KEY = "lumoraHighlightCache";
const lumoraRefreshPromises = new Map();
const lumoraHighlightRefreshPromises = new Map();
let lumoraSessionGeneration = 0;
let lumoraLoginAttemptGeneration = 0;
let lumoraSessionCommitQueue = Promise.resolve();
let lumoraHighlightCacheCommitQueue = Promise.resolve();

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
const BUILTIN_DICTIONARY_PROVIDER_IDS = new Set(["free-dictionary-api", "datamuse"]);
const BUILTIN_TRANSLATION_PROVIDER_IDS = new Set([
  "mymemory-translate",
  "google-translate",
  "microsoft-translator",
  "deepl",
  "deeplx"
]);
let lookupCacheStorageQueue = Promise.resolve();
let lookupCacheGeneration = 0;

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  const nextConfig = {};
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    if (existing[key] === undefined) {
      nextConfig[key] = value;
    }
  }
  if (Object.keys(nextConfig).length > 0) {
    await chrome.storage.local.set(nextConfig);
  }
  registerContextMenus();
});

chrome.runtime.onStartup?.addListener(() => {
  registerContextMenus();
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
  void clearLookupCache().catch(() => {
    // A later lookup will retry cache maintenance if extension storage is temporarily unavailable.
  });
});

void maintainStoredLookupCache().catch(() => {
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
  handleLookupStreamPort(port);
});

function handleLookupStreamPort(port) {
  const requests = new Map();

  port.onMessage.addListener((message) => {
    const requestId = String(message?.requestId ?? "");
    if (!requestId) {
      return;
    }
    if (message?.type === "OWH_LOOKUP_STREAM_CANCEL") {
      requests.get(requestId)?.abort();
      requests.delete(requestId);
      return;
    }
    if (message?.type !== "OWH_LOOKUP_STREAM") {
      return;
    }

    requests.get(requestId)?.abort();
    const controller = new AbortController();
    const progressReporter = createPortProgressReporter(port, requestId, controller.signal);
    requests.set(requestId, controller);
    void lookupWord(message, {
      signal: controller.signal,
      onLookupStart(plan) {
        safePostPortMessage(port, {
          type: "OWH_LOOKUP_STREAM_START",
          requestId,
          plan
        });
      },
      onProviderResult(providerResult) {
        safePostPortMessage(port, {
          type: "OWH_LOOKUP_PROVIDER_RESULT",
          requestId,
          providerResult
        });
      },
      onContextProgress: progressReporter.push,
      onContextResult(response) {
        progressReporter.flush();
        safePostPortMessage(port, {
          type: "OWH_LOOKUP_CONTEXT_RESULT",
          requestId,
          response
        });
      }
    })
      .then((response) => {
        if (!controller.signal.aborted) {
          progressReporter.flush();
          safePostPortMessage(port, {
            type: "OWH_LOOKUP_STREAM_COMPLETE",
            requestId,
            response
          });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          progressReporter.cancel();
          safePostPortMessage(port, {
            type: "OWH_LOOKUP_STREAM_COMPLETE",
            requestId,
            response: {
              ok: false,
              status: error?.name === "AbortError" ? "timeout" : "runtime-error",
              error: error instanceof Error ? error.message : String(error)
            }
          });
        }
      })
      .finally(() => {
        progressReporter.cancel();
        if (requests.get(requestId) === controller) {
          requests.delete(requestId);
        }
      });
  });

  port.onDisconnect.addListener(() => {
    for (const controller of requests.values()) {
      controller.abort();
    }
    requests.clear();
  });
}

function safePostPortMessage(port, message) {
  try {
    port.postMessage(message);
  } catch {
    // The page closed or navigated while the provider was still finishing.
  }
}

function createPortProgressReporter(port, requestId, signal) {
  const intervalMs = 32;
  let lastSentAt = 0;
  let pending = null;
  let timer = null;

  const send = (contextExplanation) => {
    if (signal.aborted || !contextExplanation) {
      return;
    }
    lastSentAt = performance.now();
    safePostPortMessage(port, {
      type: "OWH_LOOKUP_STREAM_PROGRESS",
      requestId,
      contextExplanation
    });
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const contextExplanation = pending;
    pending = null;
    send(contextExplanation);
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
  };

  const push = (contextExplanation) => {
    if (signal.aborted) {
      return;
    }
    const elapsedMs = performance.now() - lastSentAt;
    if (lastSentAt === 0 || elapsedMs >= intervalMs) {
      pending = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      send(contextExplanation);
      return;
    }
    pending = contextExplanation;
    if (timer === null) {
      timer = setTimeout(flush, Math.max(0, intervalMs - elapsedMs));
    }
  };

  signal.addEventListener("abort", cancel, { once: true });
  return { push, flush, cancel };
}

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "OWH_GET_CONFIG":
      return { ok: true, config: publicConfig(await getConfig()) };
    case "OWH_GET_WORDBOOK":
      return getWordbook(message.site ?? sender.tab?.url ?? "");
    case "OWH_DISABLE_HIGHLIGHTING_FOR_SITE":
      return disableHighlightingForSite(message.site ?? sender.tab?.url ?? "", sender.tab?.id);
    case "OWH_ENABLE_HIGHLIGHTING_FOR_SITE":
      return enableHighlightingForSite(message.site ?? sender.tab?.url ?? "", sender.tab?.id);
    case "OWH_TOGGLE_HIGHLIGHTING_FOR_SITE":
      return toggleHighlightingForSite(message.site ?? sender.tab?.url ?? "", sender.tab?.id);
    case "OWH_LOOKUP":
      return lookupWord(message);
    case "OWH_ADD_UNKNOWN_WORD":
      return addUnknownWord(message);
    case "OWH_MARK_KNOWN":
      return markLumoraProficiency(message, "mastered");
    case "OWH_MARK_LEARNING":
      return markLumoraProficiency(message, "learning");
    case "OWH_LIST_LUMORA_WORDBOOKS":
      return listLumoraWordbooks();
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
    case "OWH_GET_LUMORA_HIGHLIGHT_STATE":
      return getLumoraHighlightStatePublic(message);
    case "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE":
      return refreshLumoraHighlightStatePublic(message);
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

async function getConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  return { ...DEFAULT_CONFIG, ...stored };
}

function publicConfig(config) {
  const activeLlmProfile = resolveActiveLlmProfile(config);
  return {
    backendBaseUrl: config.backendBaseUrl,
    lumoraBackendOrigin: config.lumoraBackendOrigin ?? "",
    lumoraSignedIn: Boolean(config.lumoraSession?.userId),
    providerId: config.providerId,
    enabledDictionaryProviderIds: arrayOfStrings(config.enabledDictionaryProviderIds),
    enabledTranslationProviderIds: arrayOfStrings(config.enabledTranslationProviderIds),
    targetLanguage: config.targetLanguage,
    llmEnabled: Boolean(config.llmEnabled),
    activeLlmProfileId: activeLlmProfile.id,
    activeLlmProfileName: activeLlmProfile.name,
    llmProviderType: activeLlmProfile.protocol,
    llmBaseUrl: activeLlmProfile.baseUrl,
    llmModel: activeLlmProfile.model,
    lookupTimeoutMs: Number(config.lookupTimeoutMs),
    sendContext: Boolean(config.sendContext),
    diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
    enableLocalhostByDefault: Boolean(config.enableLocalhostByDefault),
    enableAllSites: Boolean(config.enableAllSites),
    siteAllowlist: Array.isArray(config.siteAllowlist) ? config.siteAllowlist : [],
    siteBlocklist: Array.isArray(config.siteBlocklist) ? config.siteBlocklist : []
  };
}

async function getWordbook(site) {
  const config = await getConfig();
  if (!isSiteEnabled(site, config)) {
    return {
      ok: false,
      disabled: true,
      diagnosticsEnabled: false,
      error: "Site is not enabled."
    };
  }

  const startedAt = performance.now();
  const lumoraSession = await readLumoraSession();
  if (lumoraSession) {
    const highlight = await getLumoraHighlightState();
    if (highlight.cache) {
      return {
        ok: true,
        diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
        wordbookFetchMs: performance.now() - startedAt,
        source: "lumoralingo",
        stale: Boolean(highlight.stale),
        wordbook: buildWordbookFromHighlightSnapshot(highlight.cache)
      };
    }
    return {
      ok: false,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: performance.now() - startedAt,
      source: "lumoralingo",
      category: highlight.category ?? "network",
      error: highlight.error ?? "Highlight state is unavailable."
    };
  }

  const localState = await getLocalWordbookState();
  const localWordbook = mergeWordbooks({
    importedWordList: localState.importedWordList,
    unknownWordList: localState.unknownWordList,
    revision: localState.wordbookRevision
  });

  if (localWordbook.words.length > 0 || shouldUseLocalWordbookOnly(config)) {
    return {
      ok: true,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: performance.now() - startedAt,
      source: "local",
      wordbook: localWordbook
    };
  }

  return getBackendWordbook(site, config, startedAt);
}

async function getBackendWordbook(site, config, startedAt) {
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
      error: body?.message ?? body?.error ?? response.statusText
    };
  }

  return {
    ok: true,
    diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
    wordbookFetchMs: elapsedMs,
    source: "mock-backend",
    wordbook: body
  };
}

async function lookupWord(message, options = {}) {
  const config = await getConfig();
  const cacheGeneration = lookupCacheGeneration;
  const canonical = normalizeWord(String(message.canonical ?? message.word ?? ""));
  const provider = String(message.provider ?? config.providerId ?? "free-dictionary-api");
  const context = config.sendContext === false ? "" : String(message.context ?? "");
  const isSelectionLookup = message.lookupKind === "selection";
  const dictionaryProviderIds = isSelectionLookup ? [] : resolveEnabledDictionaryProviderIds(config, provider);
  const translationProviderIds = resolveEnabledTranslationProviderIds(config);
  const includeContextExplanation = shouldIncludeContextExplanation(config, context);
  options.onLookupStart?.({
    dictionaryProviderIds,
    translationProviderIds,
    includeContextExplanation
  });
  const cacheKey = lookupCacheKey({
    canonical,
    context,
    config,
    dictionaryProviderIds,
    translationProviderIds
  });

  const memoryCacheHit = lookupCache.get(cacheKey);
  if (isLookupCacheEntryFresh(memoryCacheHit, { ttlMs: LOOKUP_CACHE_TTL_MS }) && !hasProviderIssues(memoryCacheHit.result)) {
    return {
      ok: true,
      cacheHit: true,
      result: memoryCacheHit.result
    };
  }
  lookupCache.delete(cacheKey);

  const storedCacheHit = await getStoredLookupCacheHit(canonical, cacheKey, {
    allowUnknownFallback: !isSelectionLookup && !shouldIncludeContextExplanation(config, context)
  });
  if (storedCacheHit) {
    setMemoryLookupCacheEntry(cacheKey, storedCacheHit);
    return {
      ok: true,
      cacheHit: true,
      result: storedCacheHit.result
    };
  }

  const startedAt = performance.now();

  try {
    const input = {
      word: canonical,
      lang: "en",
      context,
      provider,
      signal: options.signal
    };
    const lookupResponse = await lookupConfiguredProviders(
      config,
      input,
      dictionaryProviderIds,
      translationProviderIds,
      options
    );
    const elapsedMs = performance.now() - startedAt;

    if (!lookupResponse.ok) {
      return {
        ok: false,
        cacheHit: false,
        status: lookupResponse.status,
        elapsedMs,
        error: lookupResponse.error,
        errors: lookupResponse.errors
      };
    }

    const result = cachedLookupResult(lookupResponse.result, canonical);
    if (cacheGeneration === lookupCacheGeneration && result.errors.length === 0) {
      const cachedAt = Date.now();
      setMemoryLookupCacheEntry(cacheKey, { cachedAt, result });
      await writeLookupCache(cacheKey, result, cachedAt);
    }
    return {
      ok: true,
      cacheHit: false,
      elapsedMs,
      result
    };
  } catch (error) {
    return {
      ok: false,
      cacheHit: false,
      status: error?.name === "AbortError" ? "timeout" : "network-error",
      elapsedMs: performance.now() - startedAt,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function lookupConfiguredProviders(config, input, dictionaryProviderIds, translationProviderIds, options = {}) {
  const providerResults = [];
  const errors = [];
  let contextExplanation = null;
  const activeLlmProfile = resolveActiveLlmProfile(config);

  const shouldExplainContext = shouldIncludeContextExplanation(config, input.context);
  const providerRequests = [
    ...dictionaryProviderIds.map((providerId) => ({
      category: "dictionary",
      providerId,
      promise: lookupDictionaryProviderById(config, providerId, input).catch(providerErrorResponse)
    })),
    ...translationProviderIds.map((providerId) => ({
      category: "translation",
      providerId,
      promise: lookupTranslationProviderById(config, providerId, input).catch(providerErrorResponse)
    }))
  ];
  const explanationPromise = shouldExplainContext
    ? explainContext(config, input, activeLlmProfile, options).then((response) => {
        options.onContextResult?.(response);
        return response;
      })
    : Promise.resolve(null);
  const providerPromises = providerRequests.map((request) =>
    request.promise.then((response) => {
      options.onProviderResult?.({
        category: request.category,
        providerId: request.providerId,
        response
      });
      return response;
    })
  );
  const [explanationResponse, ...responses] = await Promise.all([
    explanationPromise,
    ...providerPromises
  ]);

  if (explanationResponse) {
    if (explanationResponse.ok) {
      contextExplanation = explanationResponse.result;
    } else {
      if (explanationResponse.partialResult) {
        contextExplanation = {
          ...explanationResponse.partialResult,
          incomplete: true,
          errorStatus: explanationResponse.status,
          errorMessage: explanationResponse.error
        };
      }
      errors.push({
        source: `llm:${activeLlmProfile.name || activeLlmProfile.protocol}`,
        status: explanationResponse.status,
        message: explanationResponse.error
      });
    }
  }

  for (let index = 0; index < responses.length; index += 1) {
    const providerId = providerRequests[index].providerId;
    const response = responses[index];
    if (response.ok) {
      providerResults.push(response.result);
    } else {
      errors.push({
        source: providerId,
        status: response.status,
        message: response.error
      });
    }
  }

  if (providerResults.length === 0 && !contextExplanation) {
    const primaryError = primaryProviderError(errors);
    return {
      ok: false,
      status: primaryError?.status ?? "provider-error",
      error: summarizeProviderErrors(errors),
      errors
    };
  }

  return {
    ok: true,
    result: aggregateLookupResults(input.word, providerResults, {
      contextExplanation,
      errors
    })
  };
}

async function explainContext(config, input, profile = resolveActiveLlmProfile(config), options = {}) {
  const provider = createContextExplanationProvider(config, profile);
  if (!provider) {
    return {
      ok: false,
      status: "unsupported-provider",
      error: `Unsupported LLM provider protocol: ${profile.protocol}`
    };
  }
  let partialResult = null;
  try {
    const explanationInput = {
      word: input.word,
      lang: input.lang,
      context: input.context,
      targetLang: config.targetLanguage,
      signal: options.signal
    };
    let result;
    if (typeof options.onContextProgress === "function" && typeof provider.explainStream === "function") {
      try {
        result = await provider.explainStream(explanationInput, (progress) => {
          partialResult = progress;
          options.onContextProgress(progress);
        });
      } catch (error) {
        if (options.signal?.aborted || !shouldFallbackFromStreaming(error)) {
          throw error;
        }
        result = await provider.explain(explanationInput);
      }
    } else {
      result = await provider.explain(explanationInput);
    }
    return {
      ok: true,
      result
    };
  } catch (error) {
    return {
      ...providerErrorResponse(error),
      ...(partialResult ? { partialResult } : {})
    };
  }
}

async function lookupDictionaryProviderById(config, providerId, input) {
  if (providerId === "free-dictionary-api") {
    return lookupSdkProvider(
      createFreeDictionaryProvider(fetch, {
        timeoutMs: Number(config.lookupTimeoutMs)
      }),
      input,
      {
        context: ""
      }
    );
  }
  if (providerId === "datamuse") {
    return lookupSdkProvider(
      createDatamuseProvider(fetch, {
        timeoutMs: Number(config.lookupTimeoutMs)
      }),
      input,
      {
        context: ""
      }
    );
  }
  if (providerId === "custom-http" && config.customHttpProviderConfig) {
    return lookupCustomHttpProvider(config, input, timeoutSignal(config.lookupTimeoutMs, input.signal));
  }
  if (providerId === "backend") {
    return lookupBackendProvider(
      config,
      {
        ...input,
        provider: providerId
      },
      timeoutSignal(config.lookupTimeoutMs, input.signal)
    );
  }
  return {
    ok: false,
    status: "unsupported-provider",
    error: `Unsupported dictionary provider: ${providerId}`
  };
}

async function lookupTranslationProviderById(config, providerId, input) {
  const common = {
    timeoutMs: Number(config.lookupTimeoutMs),
    sourceLang: input.lang,
    targetLang: config.targetLanguage
  };
  if (providerId === "mymemory-translate") {
    return lookupSdkProvider(
      createMyMemoryTranslationProvider(fetch, {
        ...common,
        email: config.myMemoryEmail
      }),
      input,
      { context: "" }
    );
  }
  if (providerId === "google-translate") {
    return lookupSdkProvider(
      createGoogleTranslateProvider(fetch, {
        ...common,
        apiKey: config.googleTranslateApiKey
      }),
      input,
      { context: "" }
    );
  }
  if (providerId === "microsoft-translator") {
    return lookupSdkProvider(
      createMicrosoftTranslatorProvider(fetch, {
        ...common,
        apiKey: config.microsoftTranslatorApiKey,
        region: config.microsoftTranslatorRegion
      }),
      input,
      { context: "" }
    );
  }
  if (providerId === "deepl") {
    return lookupSdkProvider(
      createDeepLProvider(fetch, {
        ...common,
        apiKey: config.deepLApiKey,
        baseUrl: config.deepLApiBaseUrl,
        useFreeApi: String(config.deepLApiBaseUrl ?? "").includes("api-free.deepl.com")
      }),
      input
    );
  }
  if (providerId === "deeplx") {
    return lookupSdkProvider(
      createDeepLXProvider(fetch, {
        ...common,
        apiKey: config.deepLXApiKey,
        baseUrl: config.deepLXBaseUrl
      }),
      input,
      { context: "" }
    );
  }
  return {
    ok: false,
    status: "unsupported-provider",
    error: `Unsupported translation provider: ${providerId}`
  };
}

async function lookupSdkProvider(provider, input, overrides = {}) {
  try {
    return {
      ok: true,
      result: await provider.lookup({
        word: input.word,
        lang: input.lang,
        context: overrides.context ?? input.context,
        signal: overrides.signal ?? input.signal
      })
    };
  } catch (error) {
    return providerErrorResponse(error);
  }
}

function createContextExplanationProvider(config, profile = resolveActiveLlmProfile(config)) {
  const parsedHeaders = parseLlmCustomHeaders(profile.customHeaders);
  const authOptions = llmAuthOptions(profile);
  const options = {
    apiKey: profile.apiKey,
    baseUrl: profile.baseUrl,
    endpointPath: profile.endpointPath,
    model: profile.model,
    prompt: profile.prompt,
    targetLang: config.targetLanguage,
    timeoutMs: Number(profile.timeoutMs || 15_000),
    temperature: Number(profile.temperature),
    maxTokens: Number(profile.maxTokens),
    maxTokensField: profile.maxTokensField,
    anthropicVersion: profile.anthropicVersion,
    apiKeyRequired: Boolean(profile.apiKeyRequired),
    headers: parsedHeaders.headers,
    ...authOptions
  };
  if (profile.protocol === "anthropic") {
    return createAnthropicContextProvider(fetch, options);
  }
  if (profile.protocol === "gemini") {
    return createGeminiContextProvider(fetch, options);
  }
  if (profile.protocol === "openai-compatible") {
    return createOpenAICompatibleContextProvider(fetch, options);
  }
  return null;
}

function llmAuthOptions(profile) {
  if (profile.apiKeyPlacement === "none") {
    return {
      apiKey: "",
      apiKeyHeader: "",
      apiKeyQueryParam: ""
    };
  }
  if (profile.apiKeyPlacement === "query") {
    return {
      apiKeyQueryParam: profile.apiKeyQueryParam || "key"
    };
  }
  if (profile.apiKeyPlacement === "header") {
    return {
      apiKeyHeader: profile.apiKeyHeader || "x-api-key",
      apiKeyPrefix: profile.apiKeyPrefix ?? "",
      apiKeyQueryParam: undefined
    };
  }
  return {
    apiKeyHeader: "authorization",
    apiKeyPrefix: "Bearer ",
    apiKeyQueryParam: undefined
  };
}

function providerErrorResponse(error) {
  if (error instanceof ProviderHttpError) {
    return {
      ok: false,
      status: error.status,
      error: error.message
    };
  }
  if (error instanceof ProviderTimeoutError) {
    return {
      ok: false,
      status: "timeout",
      error: error.message
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message === "Failed to fetch") {
    return {
      ok: false,
      status: "network-error",
      error: "Network request failed before the provider responded. Check the provider URL, host permission, CORS, or local network."
    };
  }
  return {
    ok: false,
    status: error?.name === "AbortError" ? "timeout" : "provider-error",
    error: message
  };
}

function shouldFallbackFromStreaming(error) {
  if (!(error instanceof ProviderHttpError)) {
    return false;
  }
  if ([404, 405, 415, 501].includes(error.status)) {
    return true;
  }
  return [400, 422].includes(error.status) && /\b(?:stream|streaming|sse|event stream)\b/i.test(error.message);
}

function primaryProviderError(errors) {
  if (!Array.isArray(errors) || errors.length === 0) {
    return null;
  }
  return (
    errors.find((error) => error.status !== "network-error" && error.status !== "timeout") ??
    errors.find((error) => error.status === "timeout") ??
    errors[0]
  );
}

function summarizeProviderErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) {
    return "No lookup providers are enabled.";
  }
  return `All lookup providers failed. ${errors
    .slice(0, 5)
    .map((error) => `${error.source}: ${error.message}`)
    .join(" | ")}`;
}

function aggregateLookupResults(word, providerResults, options = {}) {
  const definitions = [];
  const examples = [];
  const translations = [];
  const sources = [];
  let phonetic;

  for (const result of providerResults) {
    if (!phonetic && result.phonetic) {
      phonetic = result.phonetic;
    }
    definitions.push(...(Array.isArray(result.definitions) ? result.definitions : []));
    examples.push(...(Array.isArray(result.examples) ? result.examples : []));
    translations.push(...(Array.isArray(result.translations) ? result.translations : []));
    if (result.source) {
      sources.push(result.source);
    }
  }

  return {
    word,
    phonetic,
    definitions,
    examples,
    translations,
    contextExplanation: options.contextExplanation ?? undefined,
    providerResults,
    errors: options.errors ?? [],
    source: sources.length > 0 ? Array.from(new Set(sources)).join(", ") : options.contextExplanation?.source ?? "unknown"
  };
}

async function lookupFreeDictionaryProvider(config, input, signal) {
  const provider = createFreeDictionaryProvider(fetch, {
    timeoutMs: Number(config.lookupTimeoutMs)
  });

  try {
    return {
      ok: true,
      result: await provider.lookup({
        word: input.word,
        lang: input.lang,
        context: input.context,
        signal
      })
    };
  } catch (error) {
    if (error instanceof ProviderHttpError) {
      return {
        ok: false,
        status: error.status,
        error: error.message
      };
    }
    throw error;
  }
}

async function importWordList(message) {
  const format = readWordListFormat(message);
  const parsed = parseWordListText({
    text: String(message.text ?? ""),
    format,
    name: String(message.fileName ?? message.name ?? "Imported Word List")
  });
  await chrome.storage.local.set({
    importedWordList: parsed.list,
    wordbookRevision: parsed.list.revision
  });
  return {
    ok: true,
    importedCount: parsed.importedCount,
    ignoredCount: parsed.ignoredCount,
    duplicateCount: parsed.duplicateCount,
    revision: parsed.list.revision
  };
}

async function addUnknownWord(message) {
  const surface = String(message.surface ?? message.word ?? message.canonical ?? "").trim();
  const canonical = normalizeWord(String(message.canonical ?? surface));
  const operationId = String(message.operationId ?? "") || null;
  const definition = cachedLookupResult(message.definition ?? message.result, canonical);
  const session = await readLumoraSession();
  logLearningEvent("add:route", {
    operationId,
    mode: session ? "lumoralingo" : "local",
    canonical,
    termLength: canonical.length
  });
  if (session) {
    return addLumoraLearningWord({
      surface: surface || canonical,
      canonical,
      definition,
      sourceId: message.sourceId ?? message.pageUrl ?? null,
      sourceTitle: message.sourceTitle ?? message.pageTitle ?? null,
      contextSentence: message.contextSentence ?? message.context ?? null,
      operationId
    });
  }

  const localState = await getLocalWordbookState();
  const { list, entry, added } = addUnknownWordToList({
    list: localState.unknownWordList,
    surface: surface || canonical,
    definition
  });
  const cacheKey = `${entry.canonical}|${definition.source}|${hashString("")}`;
  await chrome.storage.local.set({
    unknownWordList: list,
    wordbookRevision: list.revision
  });
  await writeLookupCache(cacheKey, definition);
  return {
    ok: true,
    mode: "local",
    added,
    entry,
    revision: list.revision
  };
}

async function addLumoraLearningWord(input) {
  logLearningEvent("add:mutation-start", {
    operationId: input.operationId ?? null,
    canonical: input.canonical,
    termLength: input.canonical.length
  });
  const validSession = await ensureValidLumoraAccessToken(await readLumoraSession());
  if (!validSession?.accessToken) {
    return {
      ok: false,
      category: "signed_out",
      error: "Not signed in to LumoraLingo."
    };
  }

  try {
    const request = await runLumoraAuthenticated(validSession, (session) =>
      new LumoraAuthClient({ backendOrigin: session.backendOrigin }).logVocabulary(session.accessToken, {
        word: input.surface || input.canonical,
        sourceType: "browser_extension",
        sourceId: input.sourceId,
        sourceTitle: input.sourceTitle,
        contextSentence: input.contextSentence
      })
    );
    const logged = request.value;
    const canonical = logged.canonical || input.canonical;
    const sync = await afterWordbookMutation(request.session, {
      operationId: input.operationId,
      action: "add-learning",
      canonical,
      state: "learning"
    });
    if (input.definition) {
      const cacheKey = `${canonical}|${input.definition.source}|${hashString("")}`;
      await writeLookupCache(cacheKey, input.definition);
    }
    const response = {
      ok: true,
      operationId: input.operationId ?? null,
      mode: "lumoralingo",
      added: logged.status !== "duplicate_skipped",
      status: logged.status,
      entry: {
        id: `unfamiliar:word:${canonical}`,
        surface: input.surface || canonical,
        canonical,
        variants: [canonical],
        status: "learning",
        highlight: true,
        source: "unfamiliar"
      },
      ...sync
    };
    logLearningEvent("add:mutation-complete", {
      operationId: input.operationId ?? null,
      status: response.status,
      added: response.added,
      revision: response.revision,
      stale: response.stale,
      refreshError: response.refreshError
    });
    return response;
  } catch (error) {
    warnLearningEvent("add:mutation-failed", {
      operationId: input.operationId ?? null,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    });
    return {
      ok: false,
      operationId: input.operationId ?? null,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function withValidLumoraClient() {
  const validSession = await ensureValidLumoraAccessToken(await readLumoraSession());
  if (!validSession?.accessToken) {
    return {
      ok: false,
      category: "signed_out",
      error: "Not signed in to LumoraLingo.",
      session: null,
      client: null
    };
  }
  return {
    ok: true,
    session: validSession,
    client: new LumoraAuthClient({ backendOrigin: validSession.backendOrigin })
  };
}

async function runLumoraAuthenticated(session, operation) {
  try {
    return {
      value: await operation(session),
      session
    };
  } catch (error) {
    if (!(error instanceof LumoraApiError) || error.status !== 401) {
      throw error;
    }
    let authError = error;
    let recoverySession = session;
    const currentSession = await readLumoraSession();
    try {
      if (
        !currentSession ||
        sessionIdentity(currentSession.backendOrigin, currentSession.userId) !==
          sessionIdentity(session.backendOrigin, session.userId)
      ) {
        throw error;
      }
      recoverySession = currentSession;
    } catch (identityError) {
      throw identityError instanceof LumoraApiError ? identityError : error;
    }

    if (currentSession.accessToken && currentSession.accessToken !== session.accessToken) {
      try {
        return {
          value: await operation(currentSession),
          session: currentSession
        };
      } catch (retryError) {
        if (!(retryError instanceof LumoraApiError) || retryError.status !== 401) {
          throw retryError;
        }
        authError = retryError;
      }
    }

    const refreshed = await refreshLumoraSession(recoverySession);
    if (!refreshed?.accessToken) {
      throw authError;
    }
    return {
      value: await operation(refreshed),
      session: refreshed
    };
  }
}

async function afterWordbookMutation(session, options = {}) {
  const startedAt = performance.now();
  logLearningEvent("snapshot:refresh-start", {
    operationId: options.operationId ?? null,
    action: options.action ?? "wordbook-mutation",
    bypassEtag: true
  });
  const highlight = await refreshLumoraHighlightState({
    force: true,
    bypassEtag: true,
    session
  });
  const result = {
    revision: highlight.cache?.revision ?? null,
    highlight: publicHighlightCache(highlight.cache),
    wordbook: highlight.cache ? buildWordbookFromHighlightSnapshot(highlight.cache) : null,
    stale: Boolean(highlight.stale),
    refreshError: highlight.ok && !highlight.stale ? null : highlight.error ?? "Highlight state refresh failed."
  };
  if (
    options.canonical &&
    options.state &&
    !wordbookConfirmsLearningState(result.wordbook, options.canonical, options.state)
  ) {
    const optimisticCache = await writeOptimisticLearningCache(
      session,
      options.canonical,
      options.state
    );
    if (optimisticCache) {
      result.revision = optimisticCache.revision;
      result.highlight = publicHighlightCache(optimisticCache);
      result.wordbook = buildWordbookFromHighlightSnapshot(optimisticCache);
      result.stale = true;
      result.optimistic = true;
      result.refreshError = result.refreshError ?? "Highlight snapshot has not confirmed the learning change yet.";
    }
  }
  logLearningEvent("snapshot:refresh-complete", {
    operationId: options.operationId ?? null,
    action: options.action ?? "wordbook-mutation",
    ok: highlight.ok,
    stale: result.stale,
    revision: result.revision,
    refreshError: result.refreshError,
    optimistic: Boolean(result.optimistic),
    counts: result.highlight?.counts ?? null,
    durationMs: Math.round((performance.now() - startedAt) * 10) / 10
  });
  return result;
}

function wordbookConfirmsLearningState(wordbook, canonicalValue, state) {
  const canonical = normalizeWord(canonicalValue);
  const key = canonical.includes(" ") ? "phrases" : "words";
  const highlighted = Array.isArray(wordbook?.[key]) && wordbook[key].some(
    (entry) => normalizeWord(entry?.surface ?? entry?.canonical ?? "") === canonical
  );
  const mastered = Array.isArray(wordbook?.mastered?.[key]) && wordbook.mastered[key].some(
    (entry) => normalizeWord(entry) === canonical
  );
  return state === "learning" ? highlighted && !mastered : !highlighted && mastered;
}

async function writeOptimisticLearningCache(session, canonicalValue, state) {
  let identity;
  try {
    identity = sessionIdentity(session.backendOrigin, session.userId);
  } catch {
    return null;
  }
  const canonical = normalizeWord(canonicalValue);
  const key = canonical.includes(" ") ? "phrases" : "words";
  const existing = await readLumoraHighlightCache(identity);
  const cache = {
    identity,
    etag: null,
    revision: `optimistic:${Date.now().toString(36)}:${hashString(`${state}:${canonical}`)}`,
    fetchedAt: new Date().toISOString(),
    stale: true,
    schemaVersion: existing?.schemaVersion ?? 1,
    wordbook: cloneHighlightEntries(existing?.wordbook),
    unfamiliar: cloneHighlightEntries(existing?.unfamiliar),
    mastered: cloneHighlightEntries(existing?.mastered)
  };
  if (state === "learning") {
    cache.unfamiliar[key] = uniqueStrings([...cache.unfamiliar[key], canonical]).sort();
    cache.mastered[key] = cache.mastered[key].filter((entry) => entry !== canonical);
  } else {
    cache.unfamiliar[key] = cache.unfamiliar[key].filter((entry) => entry !== canonical);
    cache.mastered[key] = uniqueStrings([...cache.mastered[key], canonical]).sort();
  }
  const written = await writeLumoraHighlightCache(cache, { generation: lumoraSessionGeneration });
  return written ? cache : null;
}

function cloneHighlightEntries(entries) {
  return {
    words: arrayOfStrings(entries?.words),
    phrases: arrayOfStrings(entries?.phrases)
  };
}

async function listLumoraWordbooks() {
  const auth = await withValidLumoraClient();
  if (!auth.ok) {
    return auth;
  }
  try {
    const { value: items } = await runLumoraAuthenticated(auth.session, (session) =>
      auth.client.listWordbooks(session.accessToken)
    );
    return { ok: true, items };
  } catch (error) {
    return {
      ok: false,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function importLumoraWordbook(message) {
  const auth = await withValidLumoraClient();
  if (!auth.ok) {
    return auth;
  }
  try {
    const fileName = String(message.fileName ?? message.name ?? "wordbook.txt");
    const content =
      message.bytes instanceof ArrayBuffer
        ? message.bytes
        : Array.isArray(message.bytes) && message.bytes.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)
          ? Uint8Array.from(message.bytes)
        : typeof message.text === "string"
          ? new TextEncoder().encode(message.text)
          : null;
    if (!content) {
      return { ok: false, error: "Wordbook file content is required." };
    }
    const request = await runLumoraAuthenticated(auth.session, (session) =>
      auth.client.importWordbook(session.accessToken, {
        fileName,
        content
      })
    );
    const result = request.value;
    const sync = await afterWordbookMutation(request.session);
    return {
      ok: true,
      ...result,
      ...sync
    };
  } catch (error) {
    return {
      ok: false,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function setLumoraWordbookActive(message) {
  const auth = await withValidLumoraClient();
  if (!auth.ok) {
    return auth;
  }
  try {
    const request = await runLumoraAuthenticated(auth.session, (session) =>
      auth.client.setWordbookActive(
        session.accessToken,
        message.bookId,
        Boolean(message.isActive)
      )
    );
    const item = request.value;
    const sync = await afterWordbookMutation(request.session);
    return {
      ok: true,
      item,
      ...sync
    };
  } catch (error) {
    return {
      ok: false,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function deleteLumoraWordbook(message) {
  const auth = await withValidLumoraClient();
  if (!auth.ok) {
    return auth;
  }
  try {
    const request = await runLumoraAuthenticated(auth.session, (session) =>
      auth.client.deleteWordbook(session.accessToken, message.bookId)
    );
    const sync = await afterWordbookMutation(request.session);
    return {
      ok: true,
      bookId: message.bookId,
      ...sync
    };
  } catch (error) {
    return {
      ok: false,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function markLumoraProficiency(message, status) {
  const surface = String(message.surface ?? message.word ?? message.canonical ?? "").trim();
  const canonical = normalizeWord(String(message.canonical ?? surface));
  const operationId = String(message.operationId ?? "") || null;
  logLearningEvent("proficiency:mutation-start", {
    operationId,
    action: status,
    canonical,
    termLength: canonical.length
  });
  const validSession = await ensureValidLumoraAccessToken(await readLumoraSession());
  if (!validSession?.accessToken) {
    return {
      ok: false,
      operationId,
      category: "signed_out",
      error: "Not signed in to LumoraLingo."
    };
  }

  try {
    const request = await runLumoraAuthenticated(validSession, (session) =>
      new LumoraAuthClient({ backendOrigin: session.backendOrigin }).updateProficiency(session.accessToken, {
        word: surface || canonical,
        status
      })
    );
    const result = request.value;
    const sync = await afterWordbookMutation(request.session, {
      operationId,
      action: status === "mastered" ? "mark-known" : "mark-learning",
      canonical: result.word || canonical,
      state: status
    });
    const response = {
      ok: true,
      operationId,
      mode: "lumoralingo",
      word: result.word || canonical,
      newStatus: result.newStatus,
      entry: {
        id: `unfamiliar:word:${result.word || canonical}`,
        surface: surface || result.word || canonical,
        canonical: result.word || canonical,
        variants: [result.word || canonical],
        status: "learning",
        highlight: true,
        source: "unfamiliar"
      },
      ...sync
    };
    logLearningEvent("proficiency:mutation-complete", {
      operationId,
      action: status,
      revision: response.revision,
      stale: response.stale,
      refreshError: response.refreshError
    });
    return response;
  } catch (error) {
    warnLearningEvent("proficiency:mutation-failed", {
      operationId,
      action: status,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    });
    return {
      ok: false,
      operationId,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function getWordListStatus() {
  const localState = await getLocalWordbookState();
  const imported = localState.importedWordList;
  const unknown = localState.unknownWordList ?? createEmptyUnknownWordList();
  return {
    ok: true,
    imported: imported
      ? {
          name: imported.name,
          importedAt: imported.importedAt,
          revision: imported.revision,
          wordCount: imported.words.length
        }
      : null,
    unknown: {
      name: unknown.name,
      revision: unknown.revision,
      wordCount: unknown.words.length,
      updatedAt: latestWordAddedAt(unknown)
    },
    wordbookRevision: localState.wordbookRevision ?? unknown.revision ?? imported?.revision ?? null
  };
}

async function exportUnknownWords(message) {
  const format = String(message.format ?? "txt").toLocaleLowerCase("en-US");
  const { unknownWordList } = await getLocalWordbookState();
  if (format === "txt") {
    return {
      ok: true,
      fileName: "unknown-words.txt",
      mimeType: "text/plain;charset=utf-8",
      content: exportUnknownWordsTxt(unknownWordList)
    };
  }
  if (format === "json") {
    return {
      ok: true,
      fileName: "unknown-words.json",
      mimeType: "application/json;charset=utf-8",
      content: exportUnknownWordsJson(unknownWordList)
    };
  }
  return {
    ok: false,
    error: `Unsupported export format: ${format}`
  };
}

async function clearLookupCache() {
  lookupCacheGeneration += 1;
  lookupCache.clear();
  await replaceStoredLookupCache(createEmptyLookupCacheStore());
  return { ok: true };
}

async function clearUnknownWords() {
  const list = createEmptyUnknownWordList();
  await chrome.storage.local.set({
    unknownWordList: list,
    wordbookRevision: list.revision
  });
  return {
    ok: true,
    revision: list.revision
  };
}

async function getLocalWordbookState() {
  const stored = await chrome.storage.local.get(LOCAL_WORDLIST_STORAGE_KEYS);
  return {
    importedWordList: isLocalWordList(stored.importedWordList) ? stored.importedWordList : null,
    unknownWordList: isLocalWordList(stored.unknownWordList) ? stored.unknownWordList : null,
    wordbookRevision: typeof stored.wordbookRevision === "string" ? stored.wordbookRevision : undefined
  };
}

async function getStoredLookupCacheHit(canonical, cacheKey, options = {}) {
  return withLookupCacheStorageLock(async () => {
    const stored = await chrome.storage.local.get(["lookupCacheByWord", "unknownWordList"]);
    const normalized = normalizeLookupCacheStore(stored.lookupCacheByWord);
    const cached = normalized.store.entries[cacheKey];
    const hasStaleProviderIssues = Boolean(cached && hasProviderIssues(cached.result));
    if (hasStaleProviderIssues) {
      delete normalized.store.entries[cacheKey];
    }
    if (normalized.changed || hasStaleProviderIssues) {
      await chrome.storage.local.set({ lookupCacheByWord: normalized.store });
    }

    if (cached && !hasStaleProviderIssues) {
      return cached;
    }

    if (options.allowUnknownFallback === false) {
      return null;
    }

    const words = Array.isArray(stored.unknownWordList?.words) ? stored.unknownWordList.words : [];
    const unknownEntry = words.find((word) => word.canonical === canonical && word.definition);
    return unknownEntry?.definition ? { cachedAt: Date.now(), result: unknownEntry.definition } : null;
  });
}

async function writeLookupCache(cacheKey, result, cachedAt = Date.now()) {
  await withLookupCacheStorageLock(async () => {
    const stored = await chrome.storage.local.get(["lookupCacheByWord"]);
    const cache = putLookupCacheEntry(stored.lookupCacheByWord, cacheKey, result, { now: cachedAt });
    await chrome.storage.local.set({ lookupCacheByWord: cache });
  });
}

async function maintainStoredLookupCache() {
  await withLookupCacheStorageLock(async () => {
    const stored = await chrome.storage.local.get(["lookupCacheByWord"]);
    const normalized = normalizeLookupCacheStore(stored.lookupCacheByWord);
    if (normalized.changed) {
      await chrome.storage.local.set({ lookupCacheByWord: normalized.store });
    }
  });
}

async function replaceStoredLookupCache(store) {
  await withLookupCacheStorageLock(() => chrome.storage.local.set({ lookupCacheByWord: store }));
}

function withLookupCacheStorageLock(operation) {
  const pending = lookupCacheStorageQueue.then(operation, operation);
  lookupCacheStorageQueue = pending.then(
    () => undefined,
    () => undefined
  );
  return pending;
}

function setMemoryLookupCacheEntry(cacheKey, entry) {
  lookupCache.delete(cacheKey);
  lookupCache.set(cacheKey, entry);
  while (lookupCache.size > LOOKUP_CACHE_MAX_ENTRIES) {
    const oldestKey = lookupCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    lookupCache.delete(oldestKey);
  }
}

function hasProviderIssues(result) {
  return Array.isArray(result?.errors) && result.errors.length > 0;
}

function cachedLookupResult(value, fallbackWord) {
  const body = value && typeof value === "object" ? value : {};
  const definitions = Array.isArray(body.definitions)
    ? body.definitions.map(normalizeCachedDefinition).filter(Boolean)
    : [];
  return {
    word: optionalString(body.word) ?? fallbackWord,
    phonetic: optionalString(body.phonetic),
    definitions,
    examples: stringArray(body.examples),
    translations: normalizeCachedTranslations(body.translations),
    contextExplanation: normalizeCachedContextExplanation(body.contextExplanation),
    providerResults: Array.isArray(body.providerResults)
      ? body.providerResults.map((result) => cachedLookupResult(result, fallbackWord))
      : undefined,
    errors: normalizeCachedErrors(body.errors),
    source: optionalString(body.source) ?? "free-dictionary-api",
    fetchedAt: optionalString(body.fetchedAt) ?? new Date().toISOString()
  };
}

function normalizeCachedDefinition(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const meaning = optionalString(value.meaning);
  if (!meaning) {
    return null;
  }
  return {
    pos: optionalString(value.pos),
    meaning,
    translation: optionalString(value.translation)
  };
}

function normalizeCachedTranslations(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }
      const text = optionalString(item.text);
      if (!text) {
        return null;
      }
      return {
        text,
        provider: optionalString(item.provider) ?? "translation",
        sourceLang: optionalString(item.sourceLang),
        targetLang: optionalString(item.targetLang)
      };
    })
    .filter(Boolean);
}

function normalizeCachedContextExplanation(value) {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const stages = normalizeCachedContextStages(value.stages);
  const english = optionalString(value.english) ?? stages.find((stage) => stage.id === "english")?.text;
  const simpleEnglish = optionalString(value.simpleEnglish) ?? stages.find((stage) => stage.id === "simple-english")?.text;
  const chinese = optionalString(value.chinese) ?? stages.find((stage) => stage.id === "chinese")?.text;
  const text = optionalString(value.text) ?? stages.map((stage) => `${stage.label}: ${stage.text}`).join("\n\n");
  if (!text) {
    return undefined;
  }
  return {
    text,
    english,
    simpleEnglish,
    chinese,
    stages,
    source: optionalString(value.source) ?? "llm",
    model: optionalString(value.model),
    incomplete: Boolean(value.incomplete),
    errorStatus:
      typeof value.errorStatus === "number" || typeof value.errorStatus === "string"
        ? value.errorStatus
        : undefined,
    errorMessage: optionalString(value.errorMessage)
  };
}

function normalizeCachedContextStages(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }
      const text = optionalString(item.text);
      if (!text) {
        return null;
      }
      return {
        id: optionalString(item.id) ?? "context",
        label: optionalString(item.label) ?? "Context",
        text,
        lang: optionalString(item.lang)
      };
    })
    .filter(Boolean);
}

function normalizeCachedErrors(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }
      const message = optionalString(item.message);
      if (!message) {
        return null;
      }
      return {
        source: optionalString(item.source) ?? "provider",
        status: typeof item.status === "number" || typeof item.status === "string" ? item.status : undefined,
        message
      };
    })
    .filter(Boolean);
}

function readWordListFormat(message) {
  const explicitFormat = String(message.format ?? "").toLocaleLowerCase("en-US");
  if (explicitFormat === "txt" || explicitFormat === "csv") {
    return explicitFormat;
  }
  const fileName = String(message.fileName ?? "").toLocaleLowerCase("en-US");
  if (fileName.endsWith(".csv")) {
    return "csv";
  }
  if (fileName.endsWith(".txt")) {
    return "txt";
  }
  throw new Error("Word list import requires a .txt or .csv file.");
}

function latestWordAddedAt(list) {
  return (list.words ?? []).reduce((latest, word) => {
    if (!word.addedAt) {
      return latest;
    }
    return !latest || word.addedAt > latest ? word.addedAt : latest;
  }, null);
}

function shouldUseLocalWordbookOnly(config) {
  const dictionaryProviderIds = resolveEnabledDictionaryProviderIds(config, config.providerId);
  return dictionaryProviderIds.length > 0 && dictionaryProviderIds.every((providerId) => BUILTIN_DICTIONARY_PROVIDER_IDS.has(providerId));
}

function resolveEnabledDictionaryProviderIds(config, fallbackProviderId) {
  if (Array.isArray(config.enabledDictionaryProviderIds)) {
    return uniqueStrings(arrayOfStrings(config.enabledDictionaryProviderIds));
  }
  const fallback = String(fallbackProviderId ?? config.providerId ?? "").trim();
  return fallback ? [fallback] : [];
}

function resolveEnabledTranslationProviderIds(config) {
  return uniqueStrings(arrayOfStrings(config.enabledTranslationProviderIds)).filter((providerId) =>
    BUILTIN_TRANSLATION_PROVIDER_IDS.has(providerId)
  );
}

function shouldIncludeContextExplanation(config, context) {
  const profile = resolveActiveLlmProfile(config);
  return Boolean(config.llmEnabled && isLlmProfileReady(profile) && String(context ?? "").trim());
}

function lookupCacheKey(input) {
  const activeLlmProfile = resolveActiveLlmProfile(input.config);
  return [
    input.canonical,
    input.dictionaryProviderIds.join(","),
    input.translationProviderIds.join(","),
    input.config.targetLanguage ?? "",
    hashString(input.config.customHttpProviderConfig ?? ""),
    hashString(
      JSON.stringify({
        myMemoryEmail: input.config.myMemoryEmail ?? "",
        googleTranslateApiKey: input.config.googleTranslateApiKey ?? "",
        microsoftTranslatorApiKey: input.config.microsoftTranslatorApiKey ?? "",
        microsoftTranslatorRegion: input.config.microsoftTranslatorRegion ?? "",
        deepLApiKey: input.config.deepLApiKey ?? "",
        deepLApiBaseUrl: input.config.deepLApiBaseUrl ?? "",
        deepLXBaseUrl: input.config.deepLXBaseUrl ?? "",
        deepLXApiKey: input.config.deepLXApiKey ?? "",
        backendBaseUrl: input.config.backendBaseUrl ?? "",
        backendCredentials: hashString(`${input.config.authToken ?? ""}\u0000${input.config.authRefreshToken ?? ""}`),
        sendContext: input.config.sendContext !== false,
        llmEnabled: Boolean(input.config.llmEnabled),
        activeLlmProfile
      })
    ),
    shouldPartitionLookupCacheByContext(input) ? hashString(input.context) : ""
  ].join("|");
}

function shouldPartitionLookupCacheByContext(input) {
  if (!input.context) {
    return false;
  }
  return (
    input.translationProviderIds.length > 0 ||
    input.dictionaryProviderIds.some((providerId) => providerId === "backend" || providerId === "custom-http") ||
    shouldIncludeContextExplanation(input.config, input.context)
  );
}

function timeoutSignal(timeoutMs, parentSignal) {
  const timeout = Number(timeoutMs);
  if (!timeout) {
    return parentSignal;
  }
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) {
    abortFromParent();
  } else {
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  }
  setTimeout(() => controller.abort(), timeout);
  return controller.signal;
}

function arrayOfStrings(value) {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

function uniqueStrings(value) {
  return Array.from(new Set(value));
}

function isLocalWordList(value) {
  return Boolean(value && typeof value === "object" && Array.isArray(value.words));
}

function isPlainRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

async function lookupBackendProvider(config, input, signal) {
  const response = await fetchWithAuthRetry(config, `${trimTrailingSlash(config.backendBaseUrl)}/lookup`, {
    method: "POST",
    headers: {
      ...authHeaders(config),
      "content-type": "application/json"
    },
    body: JSON.stringify({
      word: input.word,
      lang: input.lang,
      sentence: input.context,
      provider: input.provider
    }),
    signal
  });
  const body = await safeJson(response);

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: body?.message ?? body?.error ?? response.statusText
    };
  }

  return {
    ok: true,
    result: body
  };
}

async function lookupCustomHttpProvider(config, input, signal) {
  const providerConfig = parseCustomHttpProviderConfig(config.customHttpProviderConfig);
  const lookupConfig = providerConfig.lookup ?? {};
  const method = String(lookupConfig.method ?? "POST").toUpperCase();
  const url = new URL(lookupConfig.path ?? "/lookup", ensureTrailingSlash(providerConfig.baseUrl));
  const headers = {};

  if (providerConfig.auth?.type === "bearer" && providerConfig.auth.token) {
    headers.authorization = `Bearer ${providerConfig.auth.token}`;
  }

  let body;
  if (method === "GET") {
    url.searchParams.set("word", input.word);
    url.searchParams.set("lang", input.lang);
    if (input.context) {
      url.searchParams.set("context", input.context);
    }
  } else {
    headers["content-type"] = "application/json";
    body = JSON.stringify(renderTemplate(lookupConfig.body ?? defaultLookupTemplate(), input));
  }

  const response = await fetch(url, {
    method,
    headers,
    body,
    signal
  });
  const responseBody = await safeJson(response);

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: responseBody?.message ?? responseBody?.error ?? response.statusText
    };
  }

  return {
    ok: true,
    result: normalizeCustomLookupResult(responseBody, providerConfig, input.word)
  };
}

function parseCustomHttpProviderConfig(value) {
  let parsed;
  try {
    parsed = JSON.parse(String(value));
  } catch {
    throw new Error("Custom HTTP provider config must be valid JSON.");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Custom HTTP provider config must be an object.");
  }
  if (typeof parsed.baseUrl !== "string" || !parsed.baseUrl) {
    throw new Error("Custom HTTP provider config requires baseUrl.");
  }
  if (!parsed.lookup || typeof parsed.lookup !== "object" || typeof parsed.lookup.path !== "string") {
    throw new Error("Custom HTTP provider config requires lookup.path.");
  }
  return parsed;
}

function normalizeCustomLookupResult(body, providerConfig, fallbackWord) {
  const mapping = providerConfig.lookup?.responseMapping ?? {};
  const definitions = readMappedValue(body, mapping.definitions, "definitions");
  return {
    word: String(readMappedValue(body, mapping.word, "word") ?? fallbackWord),
    phonetic: optionalString(readMappedValue(body, mapping.phonetic, "phonetic")),
    definitions: Array.isArray(definitions) ? definitions.map(normalizeDefinition).filter(Boolean) : [],
    examples: stringArray(readMappedValue(body, mapping.examples, "examples")),
    source: String(readMappedValue(body, mapping.source, "source") ?? providerConfig.id ?? "custom-http")
  };
}

function normalizeDefinition(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const meaning = optionalString(value.meaning);
  if (!meaning) {
    return null;
  }
  return {
    pos: optionalString(value.pos),
    meaning,
    translation: optionalString(value.translation)
  };
}

function renderTemplate(template, input) {
  if (typeof template === "string") {
    return template
      .replaceAll("$word", input.word)
      .replaceAll("$lang", input.lang)
      .replaceAll("$context", input.context ?? "");
  }
  if (Array.isArray(template)) {
    return template.map((item) => renderTemplate(item, input));
  }
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, renderTemplate(value, input)]));
  }
  return template;
}

function readMappedValue(body, mappingPath, fallbackKey) {
  if (mappingPath) {
    return readJsonPath(body, mappingPath);
  }
  return body && typeof body === "object" ? body[fallbackKey] : undefined;
}

function readJsonPath(value, path) {
  if (!String(path).startsWith("$.")) {
    throw new Error(`Only simple $.field.path mappings are supported: ${path}`);
  }

  return String(path)
    .slice(2)
    .split(".")
    .filter(Boolean)
    .reduce((current, key) => {
      if (!current || typeof current !== "object") {
        return undefined;
      }
      return current[key];
    }, value);
}

function defaultLookupTemplate() {
  return {
    word: "$word",
    lang: "$lang",
    context: "$context"
  };
}

function stringArray(value) {
  return Array.isArray(value) ? value.map((item) => optionalString(item)).filter(Boolean) : [];
}

function optionalString(value) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function ensureTrailingSlash(value) {
  return String(value).endsWith("/") ? String(value) : `${value}/`;
}

function hashString(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16);
}

async function testLlmProvider(message) {
  const config = await getConfig();
  const profile = resolveActiveLlmProfile(config, message?.profileId);
  const validation = validateLlmProfile(profile);
  if (validation.errors.length > 0) {
    return {
      ok: false,
      status: "invalid-config",
      providerId: profile.id,
      providerName: profile.name,
      error: validation.errors.join(" ")
    };
  }
  const startedAt = performance.now();
  const response = await explainContext(
    config,
    {
      word: "resilient",
      lang: "en",
      context: "A resilient learner keeps going after a difficult lesson."
    },
    profile
  );
  const elapsedMs = Math.round(performance.now() - startedAt);
  if (!response.ok) {
    return {
      ...response,
      providerId: profile.id,
      providerName: profile.name,
      model: profile.model,
      elapsedMs
    };
  }
  return {
    ok: true,
    providerId: profile.id,
    providerName: profile.name,
    model: profile.model,
    elapsedMs,
    preview: String(response.result?.text ?? "").slice(0, 240)
  };
}

function registerContextMenus() {
  if (!chrome.contextMenus?.removeAll || !chrome.contextMenus?.create) {
    return;
  }
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_DISABLE_SITE_ID,
        title: "Disable highlighting on this site",
        enabled: true,
        contexts: ["page"]
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
}

async function updateContextMenuForSite(site) {
  if (!chrome.contextMenus?.update) {
    return;
  }
  const hostname = hostnameForSite(site);
  if (!hostname) {
    chrome.contextMenus.update(
      CONTEXT_MENU_DISABLE_SITE_ID,
      {
        title: "Disable highlighting on this site",
        enabled: false
      },
      () => {
        void chrome.runtime.lastError;
        chrome.contextMenus?.refresh?.();
      }
    );
    return;
  }

  const config = await getConfig();
  const isBlocked = arrayOfStrings(config.siteBlocklist).includes(hostname);
  chrome.contextMenus.update(
    CONTEXT_MENU_DISABLE_SITE_ID,
    {
      title: isBlocked ? "Enable highlighting on this site" : "Disable highlighting on this site",
      enabled: true
    },
    () => {
      void chrome.runtime.lastError;
      chrome.contextMenus?.refresh?.();
    }
  );
}

async function toggleHighlightingForSite(site, tabId) {
  const hostname = hostnameForSite(site);
  if (!hostname) {
    return {
      ok: false,
      error: "Unable to identify the current site."
    };
  }
  const config = await getConfig();
  return arrayOfStrings(config.siteBlocklist).includes(hostname)
    ? enableHighlightingForSite(site, tabId)
    : disableHighlightingForSite(site, tabId);
}

async function disableHighlightingForSite(site, tabId) {
  const hostname = hostnameForSite(site);
  if (!hostname) {
    return {
      ok: false,
      error: "Unable to identify the current site."
    };
  }

  const config = await getConfig();
  const siteBlocklist = uniqueStrings([...arrayOfStrings(config.siteBlocklist), hostname]).sort();
  await chrome.storage.local.set({ siteBlocklist });
  lookupCache.clear();
  await updateContextMenuForSite(site);

  if (typeof tabId === "number") {
    chrome.tabs?.sendMessage?.(tabId, { type: "OWH_SITE_HIGHLIGHTING_DISABLED", host: hostname }, () => {
      void chrome.runtime.lastError;
    });
  }

  return {
    ok: true,
    action: "disabled",
    host: hostname,
    siteBlocklist
  };
}

async function enableHighlightingForSite(site, tabId) {
  const hostname = hostnameForSite(site);
  if (!hostname) {
    return {
      ok: false,
      error: "Unable to identify the current site."
    };
  }

  const config = await getConfig();
  const siteBlocklist = arrayOfStrings(config.siteBlocklist).filter((host) => host !== hostname).sort();
  const localhostEnabled =
    config.enableLocalhostByDefault && (hostname === "127.0.0.1" || hostname === "localhost");
  const siteAllowlist = config.enableAllSites || localhostEnabled
    ? arrayOfStrings(config.siteAllowlist)
    : uniqueStrings([...arrayOfStrings(config.siteAllowlist), hostname]).sort();
  await chrome.storage.local.set({ siteAllowlist, siteBlocklist });
  lookupCache.clear();
  await updateContextMenuForSite(site);

  if (typeof tabId === "number") {
    chrome.tabs?.sendMessage?.(tabId, { type: "OWH_SITE_HIGHLIGHTING_ENABLED", host: hostname }, () => {
      void chrome.runtime.lastError;
    });
  }

  return {
    ok: true,
    action: "enabled",
    host: hostname,
    siteAllowlist,
    siteBlocklist
  };
}

function isSiteEnabled(site, config) {
  try {
    const url = new URL(site);
    const blocklist = arrayOfStrings(config.siteBlocklist);
    if (blocklist.includes(url.hostname)) {
      return false;
    }
    if (config.enableAllSites) {
      return true;
    }
    if (config.enableLocalhostByDefault && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) {
      return true;
    }
    const allowlist = arrayOfStrings(config.siteAllowlist);
    return allowlist.includes(url.hostname);
  } catch {
    return false;
  }
}

function hostnameForSite(site) {
  try {
    const url = new URL(site);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : "";
  } catch {
    return "";
  }
}

function authHeaders(config) {
  return config.authToken
    ? {
        authorization: `Bearer ${config.authToken}`
      }
    : {};
}

async function fetchWithAuthRetry(config, input, init) {
  const response = await fetch(input, init);
  if (response.status !== 401 || !config.authRefreshToken) {
    return response;
  }

  const refreshedToken = await refreshAccessToken(config);
  if (!refreshedToken) {
    return response;
  }

  return fetch(input, {
    ...init,
    headers: {
      ...Object.fromEntries(new Headers(init?.headers ?? {}).entries()),
      authorization: `Bearer ${refreshedToken}`
    }
  });
}

async function refreshAccessToken(config) {
  const response = await fetch(`${trimTrailingSlash(config.backendBaseUrl)}/auth/refresh`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({
      refreshToken: config.authRefreshToken
    })
  });
  const body = await safeJson(response);
  if (!response.ok || !body?.accessToken) {
    return null;
  }

  config.authToken = String(body.accessToken);
  await chrome.storage.local.set({ authToken: config.authToken });
  return config.authToken;
}

async function getLumoraSessionPublic() {
  const session = await readLumoraSession();
  return {
    ok: true,
    session: toPublicSession(session)
  };
}

async function loginLumoraAccount(message) {
  const loginAttempt = ++lumoraLoginAttemptGeneration;
  const email = String(message?.email ?? "").trim();
  const password = String(message?.password ?? "");
  if (!email || !password) {
    return {
      ok: false,
      category: "auth_failed",
      error: "Email and password are required."
    };
  }

  let backendOrigin;
  try {
    backendOrigin = normalizeBackendOrigin(message?.backendOrigin ?? message?.backendBaseUrl ?? "");
  } catch (error) {
    return {
      ok: false,
      category: error instanceof LumoraApiError ? error.category : "invalid_origin",
      error: error instanceof Error ? error.message : String(error)
    };
  }

  const permission = await ensureLumoraHostPermission(backendOrigin);
  if (!permission.granted) {
    return {
      ok: false,
      category: "permission_denied",
      error: "Host permission was not granted for this backend origin."
    };
  }

  try {
    const client = new LumoraAuthClient({ backendOrigin });
    const { tokens, user } = await client.login(email, password);
    if (loginAttempt !== lumoraLoginAttemptGeneration) {
      return {
        ok: false,
        category: "signed_out",
        error: "Sign-in attempt was superseded."
      };
    }
    const session = {
      ...buildSession({ backendOrigin, user, tokens }),
      sessionVersion: globalThis.crypto.randomUUID()
    };
    const committedGeneration = await serializeLumoraSessionCommit(async () => {
      if (loginAttempt !== lumoraLoginAttemptGeneration) {
        return null;
      }
      const commitGeneration = ++lumoraSessionGeneration;
      const previous = await readLumoraSession();
      if (commitGeneration !== lumoraSessionGeneration) {
        return null;
      }
      if (previous && sessionIdentity(previous.backendOrigin, previous.userId) !== sessionIdentity(session.backendOrigin, session.userId)) {
        await clearLumoraSessionStorage();
      }
      if (commitGeneration !== lumoraSessionGeneration) {
        return null;
      }
      lumoraRefreshPromises.clear();
      lumoraHighlightRefreshPromises.clear();
      await writeLumoraSession(session);
      if (commitGeneration !== lumoraSessionGeneration) {
        await clearLumoraSessionStorage();
        return null;
      }
      return commitGeneration;
    });
    if (committedGeneration === null) {
      return {
        ok: false,
        category: "signed_out",
        error: "Sign-in attempt was superseded."
      };
    }
    const highlight = await refreshLumoraHighlightState({ force: true, session });
    if (
      committedGeneration !== lumoraSessionGeneration ||
      !(await storedLumoraSessionMatches(session, { matchSessionVersion: true }))
    ) {
      return {
        ok: false,
        category: "signed_out",
        error: "Sign-in attempt was superseded."
      };
    }
    return {
      ok: true,
      session: toPublicSession(session),
      highlight: publicHighlightCache(highlight.cache)
    };
  } catch (error) {
    return {
      ok: false,
      category: error instanceof LumoraApiError ? error.category : "network",
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function logoutLumoraAccount() {
  const logoutGeneration = ++lumoraSessionGeneration;
  const completed = await serializeLumoraSessionCommit(async () => {
    if (logoutGeneration !== lumoraSessionGeneration) {
      return false;
    }
    const session = await readLumoraSession();
    if (logoutGeneration !== lumoraSessionGeneration) {
      return false;
    }
    await clearLumoraSessionStorage();
    if (session?.backendOrigin) {
      const client = new LumoraAuthClient({ backendOrigin: session.backendOrigin });
      await client.logout(session.accessToken);
    }
    return logoutGeneration === lumoraSessionGeneration;
  });
  if (!completed) {
    return {
      ok: false,
      category: "signed_out",
      error: "Sign-out attempt was superseded."
    };
  }
  return { ok: true, session: null, highlight: publicHighlightCache(null) };
}

async function readLumoraSession() {
  const stored = await chrome.storage.local.get([LUMORA_SESSION_STORAGE_KEY, LUMORA_BACKEND_ORIGIN_KEY]);
  const session = stored[LUMORA_SESSION_STORAGE_KEY];
  if (!session || typeof session !== "object") {
    return null;
  }

  if (!session.backendOrigin || !session.userId || !session.refreshToken) {
    return null;
  }

  let identity;
  try {
    identity = sessionIdentity(session.backendOrigin, session.userId);
  } catch {
    return null;
  }
  let accessToken = String(session.accessToken ?? "");
  if (chrome.storage.session?.get) {
    const sessionStore = await chrome.storage.session.get(LUMORA_ACCESS_TOKEN_SESSION_KEY);
    const accessState = sessionStore[LUMORA_ACCESS_TOKEN_SESSION_KEY];
    if (typeof accessState === "string") {
      accessToken = accessState;
    } else if (
      accessState &&
      typeof accessState === "object" &&
      accessState.identity === identity &&
      ((!accessState.sessionVersion && !session.sessionVersion) ||
        String(accessState.sessionVersion) === String(session.sessionVersion))
    ) {
      accessToken = String(accessState.accessToken ?? "");
    }
  }

  return {
    backendOrigin: String(session.backendOrigin),
    userId: String(session.userId),
    email: String(session.email ?? ""),
    accessToken,
    refreshToken: String(session.refreshToken),
    accessTokenExpiresAt: Number(session.accessTokenExpiresAt) || 0,
    sessionVersion: String(session.sessionVersion ?? "")
  };
}

async function writeLumoraSession(session) {
  const localSession = {
    backendOrigin: session.backendOrigin,
    userId: String(session.userId),
    email: session.email,
    refreshToken: session.refreshToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt,
    sessionVersion: String(session.sessionVersion ?? "")
  };
  if (chrome.storage.session?.set) {
    await chrome.storage.session.set({
      [LUMORA_ACCESS_TOKEN_SESSION_KEY]: {
        identity: sessionIdentity(session.backendOrigin, session.userId),
        sessionVersion: String(session.sessionVersion ?? ""),
        accessToken: session.accessToken
      }
    });
    await chrome.storage.local.set({
      [LUMORA_BACKEND_ORIGIN_KEY]: session.backendOrigin,
      [LUMORA_SESSION_STORAGE_KEY]: localSession
    });
  } else {
    await chrome.storage.local.set({
      [LUMORA_BACKEND_ORIGIN_KEY]: session.backendOrigin,
      [LUMORA_SESSION_STORAGE_KEY]: {
        ...localSession,
        accessToken: session.accessToken
      }
    });
  }
}

async function clearLumoraSessionState() {
  return serializeLumoraSessionCommit(clearLumoraSessionStorage);
}

async function clearLumoraSessionStorage() {
  await chrome.storage.local.remove(LUMORA_SESSION_STORAGE_KEY);
  if (chrome.storage.session?.remove) {
    await chrome.storage.session.remove(LUMORA_ACCESS_TOKEN_SESSION_KEY);
  }
  lumoraRefreshPromises.clear();
  lumoraHighlightRefreshPromises.clear();
  await serializeLumoraHighlightCacheCommit(async () => {
    await chrome.storage.local.remove(LUMORA_HIGHLIGHT_CACHE_KEY);
    await broadcastHighlightStateUpdate(null);
  });
}

function serializeLumoraSessionCommit(operation) {
  const task = lumoraSessionCommitQueue.then(operation, operation);
  lumoraSessionCommitQueue = task.then(() => undefined, () => undefined);
  return task;
}

function serializeLumoraHighlightCacheCommit(operation) {
  const task = lumoraHighlightCacheCommitQueue.then(operation, operation);
  lumoraHighlightCacheCommitQueue = task.then(() => undefined, () => undefined);
  return task;
}

async function storedLumoraSessionMatches(session, options = {}) {
  if (!session?.backendOrigin || !session?.userId) {
    return false;
  }
  const stored = await chrome.storage.local.get(LUMORA_SESSION_STORAGE_KEY);
  const current = stored[LUMORA_SESSION_STORAGE_KEY];
  if (!current?.backendOrigin || !current?.userId) {
    return false;
  }
  try {
    if (
      sessionIdentity(current.backendOrigin, current.userId) !==
      sessionIdentity(session.backendOrigin, session.userId)
    ) {
      return false;
    }
  } catch {
    return false;
  }
  if (
    options.matchSessionVersion &&
    String(current.sessionVersion ?? "") !== String(session.sessionVersion ?? "")
  ) {
    return false;
  }
  if (options.matchAccessToken) {
    const currentSession = await readLumoraSession();
    if (String(currentSession?.accessToken ?? "") !== String(session.accessToken ?? "")) {
      return false;
    }
  }
  return !options.matchRefreshToken || String(current.refreshToken ?? "") === String(session.refreshToken ?? "");
}

async function clearLumoraSessionStateIfCurrent(session) {
  return serializeLumoraSessionCommit(async () => {
    if (!(await storedLumoraSessionMatches(session, {
      matchRefreshToken: true,
      matchSessionVersion: true,
      matchAccessToken: true
    }))) {
      return false;
    }
    await clearLumoraSessionStorage();
    return true;
  });
}

async function getLumoraHighlightStatePublic(message = {}) {
  const force = Boolean(message?.force);
  const result = force
    ? await refreshLumoraHighlightState({ force: true })
    : await getLumoraHighlightState();
  return {
    ok: result.ok,
    stale: result.stale,
    category: result.category ?? null,
    error: result.error ?? null,
    highlight: publicHighlightCache(result.cache)
  };
}

async function refreshLumoraHighlightStatePublic(message = {}) {
  return getLumoraHighlightStatePublic({ ...message, force: true });
}

async function getLumoraHighlightState() {
  const session = await readLumoraSession();
  if (!session) {
    return {
      ok: false,
      stale: false,
      category: "signed_out",
      error: "Not signed in to LumoraLingo.",
      cache: null
    };
  }

  const identity = sessionIdentity(session.backendOrigin, session.userId);
  const cached = await readLumoraHighlightCache(identity);
  if (cached) {
    void refreshLumoraHighlightState({ session, identity, etag: cached.etag }).catch(() => {
      // Background revalidation is best-effort; callers already have a cache.
    });
    return {
      ok: true,
      stale: Boolean(cached.stale),
      cache: cached
    };
  }

  return refreshLumoraHighlightState({ session, identity, force: true });
}

async function refreshLumoraHighlightState(options = {}) {
  const rawSession = options.session ?? (await readLumoraSession());
  if (!rawSession) {
    return {
      ok: false,
      stale: false,
      category: "signed_out",
      error: "Not signed in to LumoraLingo.",
      cache: null
    };
  }

  let identity;
  try {
    identity = sessionIdentity(rawSession.backendOrigin, rawSession.userId);
  } catch {
    return {
      ok: false,
      stale: false,
      category: "signed_out",
      error: "LumoraLingo session is invalid.",
      cache: null
    };
  }
  const activeTask = lumoraHighlightRefreshPromises.get(identity);
  if (activeTask) {
    if (!options.force) {
      return activeTask;
    }
    await activeTask.catch(() => undefined);
    const currentSession = await readLumoraSession();
    let currentIdentity = null;
    try {
      currentIdentity = currentSession
        ? sessionIdentity(currentSession.backendOrigin, currentSession.userId)
        : null;
    } catch {
      currentIdentity = null;
    }
    if (
      currentIdentity !== identity ||
      String(currentSession?.sessionVersion ?? "") !== String(rawSession.sessionVersion ?? "")
    ) {
      return {
        ok: false,
        stale: false,
        category: "signed_out",
        error: "LumoraLingo session changed during highlight refresh.",
        cache: null
      };
    }
    return refreshLumoraHighlightState({
      ...options,
      session: currentSession
    });
  }

  const requestGeneration = lumoraSessionGeneration;
  const task = (async () => {
    const validSession = rawSession ? await ensureValidLumoraAccessToken(rawSession) : null;
    if (!validSession?.accessToken) {
      await clearLumoraSessionStateIfCurrent(rawSession);
      return {
        ok: false,
        stale: false,
        category: "signed_out",
        error: rawSession ? "LumoraLingo session expired." : "Not signed in to LumoraLingo.",
        cache: null
      };
    }

    if (
      requestGeneration !== lumoraSessionGeneration ||
      sessionIdentity(validSession.backendOrigin, validSession.userId) !== identity ||
      !(await storedLumoraSessionMatches(validSession, { matchSessionVersion: true }))
    ) {
      return {
        ok: false,
        stale: false,
        category: "signed_out",
        error: "LumoraLingo session changed during highlight refresh.",
        cache: null
      };
    }

    const existing = await readLumoraHighlightCache(identity);
    const etag = options.bypassEtag ? null : options.etag ?? existing?.etag ?? null;

    try {
      const request = await runLumoraAuthenticated(validSession, (session) =>
        new LumoraAuthClient({ backendOrigin: session.backendOrigin }).getHighlightState(
          session.accessToken,
          etag,
          { bypassCache: Boolean(options.bypassEtag) }
        )
      );
      const result = request.value;
      if (result.notModified && existing) {
        const refreshed = {
          ...existing,
          etag: result.etag ?? existing.etag,
          stale: false,
          fetchedAt: new Date().toISOString()
        };
        if (!(await writeLumoraHighlightCache(refreshed, { generation: requestGeneration }))) {
          return {
            ok: false,
            stale: false,
            category: "signed_out",
            error: "LumoraLingo session changed during highlight refresh.",
            cache: null
          };
        }
        return {
          ok: true,
          stale: false,
          cache: refreshed
        };
      }
      if (!result.snapshot) {
        throw new LumoraApiError("protocol", "Highlight state response was empty.");
      }
      const cache = buildHighlightSnapshotCache({
        identity,
        etag: result.etag,
        snapshot: result.snapshot,
        fetchedAt: new Date().toISOString(),
        stale: false
      });
      if (!(await writeLumoraHighlightCache(cache, { generation: requestGeneration }))) {
        return {
          ok: false,
          stale: false,
          category: "signed_out",
          error: "LumoraLingo session changed during highlight refresh.",
          cache: null
        };
      }
      return {
        ok: true,
        stale: false,
        cache
      };
    } catch (error) {
      if (existing) {
        const staleCache = {
          ...existing,
          stale: true
        };
        if (!(await writeLumoraHighlightCache(staleCache, { generation: requestGeneration }))) {
          return {
            ok: false,
            stale: false,
            category: "signed_out",
            error: "LumoraLingo session changed during highlight refresh.",
            cache: null
          };
        }
        return {
          ok: true,
          stale: true,
          category: error instanceof LumoraApiError ? error.category : "network",
          error: error instanceof Error ? error.message : String(error),
          cache: staleCache
        };
      }
      return {
        ok: false,
        stale: false,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error),
        cache: null
      };
    }
  })();

  let trackedTask;
  trackedTask = task.finally(() => {
    if (lumoraHighlightRefreshPromises.get(identity) === trackedTask) {
      lumoraHighlightRefreshPromises.delete(identity);
    }
  });
  lumoraHighlightRefreshPromises.set(identity, trackedTask);
  return trackedTask;
}

async function readLumoraHighlightCache(identity) {
  const stored = await chrome.storage.local.get(LUMORA_HIGHLIGHT_CACHE_KEY);
  const cache = stored[LUMORA_HIGHLIGHT_CACHE_KEY];
  if (!cache || typeof cache !== "object") {
    return null;
  }
  if (identity && cache.identity !== identity) {
    return null;
  }
  if (!cache.revision || !cache.wordbook || !cache.unfamiliar || !cache.mastered) {
    return null;
  }
  return cache;
}

async function writeLumoraHighlightCache(cache, options = {}) {
  return serializeLumoraHighlightCacheCommit(async () => {
    if (
      (options.generation !== undefined && options.generation !== lumoraSessionGeneration) ||
      !(await storedLumoraIdentityMatches(cache?.identity))
    ) {
      return false;
    }
    await chrome.storage.local.set({
      [LUMORA_HIGHLIGHT_CACHE_KEY]: cache
    });
    if (
      (options.generation !== undefined && options.generation !== lumoraSessionGeneration) ||
      !(await storedLumoraIdentityMatches(cache.identity))
    ) {
      const stored = await chrome.storage.local.get(LUMORA_HIGHLIGHT_CACHE_KEY);
      const currentCache = stored[LUMORA_HIGHLIGHT_CACHE_KEY];
      if (
        currentCache?.identity === cache.identity &&
        currentCache?.revision === cache.revision &&
        currentCache?.etag === cache.etag &&
        currentCache?.fetchedAt === cache.fetchedAt
      ) {
        await chrome.storage.local.remove(LUMORA_HIGHLIGHT_CACHE_KEY);
      }
      return false;
    }
    await broadcastHighlightStateUpdate(cache);
    return true;
  });
}

async function storedLumoraIdentityMatches(identity) {
  if (!identity) {
    return false;
  }
  const stored = await chrome.storage.local.get(LUMORA_SESSION_STORAGE_KEY);
  const session = stored[LUMORA_SESSION_STORAGE_KEY];
  if (!session?.backendOrigin || !session?.userId) {
    return false;
  }
  try {
    return sessionIdentity(session.backendOrigin, session.userId) === identity;
  } catch {
    return false;
  }
}

async function broadcastHighlightStateUpdate(cache) {
  if (!chrome.tabs?.query) {
    return;
  }
  const message = cache?.revision
    ? {
        type: "OWH_HIGHLIGHT_STATE_UPDATED",
        source: "lumoralingo",
        revision: cache.revision,
        stale: Boolean(cache.stale),
        wordbook: buildWordbookFromHighlightSnapshot(cache)
      }
    : {
        type: "OWH_HIGHLIGHT_STATE_UPDATED",
        reset: true
      };
  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.all(
    (tabs ?? []).map(
      (tab) =>
        new Promise((resolve) => {
          if (!tab?.id) {
            resolve();
            return;
          }
          chrome.tabs.sendMessage(tab.id, message, () => {
            void chrome.runtime.lastError;
            resolve();
          });
        })
    )
  );
}

async function ensureValidLumoraAccessToken(session) {
  if (!session) {
    return null;
  }
  if (!shouldRefreshAccessToken(session) && session.accessToken) {
    return session;
  }
  return refreshLumoraSession(session);
}

async function refreshLumoraSession(session) {
  if (!session?.refreshToken || !session.backendOrigin) {
    await clearLumoraSessionStateIfCurrent(session);
    return null;
  }
  let identity;
  try {
    identity = sessionIdentity(session.backendOrigin, session.userId);
  } catch {
    await clearLumoraSessionStateIfCurrent(session);
    return null;
  }
  const activeTask = lumoraRefreshPromises.get(identity);
  if (activeTask) {
    return activeTask;
  }

  const refreshGeneration = lumoraSessionGeneration;
  const task = (async () => {
    try {
      const client = new LumoraAuthClient({ backendOrigin: session.backendOrigin });
      const tokens = await client.refresh(session.refreshToken);
      if (
        refreshGeneration !== lumoraSessionGeneration ||
        !(await storedLumoraSessionMatches(session, {
          matchRefreshToken: true,
          matchSessionVersion: true,
          matchAccessToken: true
        }))
      ) {
        return null;
      }
      const next = {
        ...session,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresAt: Date.now() + tokens.expiresIn * 1000
      };
      const committed = await serializeLumoraSessionCommit(async () => {
        if (
          refreshGeneration !== lumoraSessionGeneration ||
          !(await storedLumoraSessionMatches(session, {
            matchRefreshToken: true,
            matchSessionVersion: true,
            matchAccessToken: true
          }))
        ) {
          return false;
        }
        await writeLumoraSession(next);
        if (refreshGeneration !== lumoraSessionGeneration) {
          await clearLumoraSessionStorage();
          return false;
        }
        return true;
      });
      return committed ? next : null;
    } catch {
      if (refreshGeneration === lumoraSessionGeneration) {
        await clearLumoraSessionStateIfCurrent(session);
      }
      return null;
    }
  })();

  let trackedTask;
  trackedTask = task.finally(() => {
    if (lumoraRefreshPromises.get(identity) === trackedTask) {
      lumoraRefreshPromises.delete(identity);
    }
  });
  lumoraRefreshPromises.set(identity, trackedTask);
  return trackedTask;
}

async function ensureLumoraHostPermission(backendOrigin) {
  const originPattern = `${backendOrigin}/*`;
  if (!chrome.permissions?.contains) {
    return { granted: true };
  }
  try {
    const url = new URL(backendOrigin);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return { granted: true };
    }
  } catch {
    return { granted: false };
  }
  const already = await chrome.permissions.contains({ origins: [originPattern] }).catch(() => false);
  return { granted: Boolean(already) };
}

function trimTrailingSlash(value) {
  return String(value).replace(/\/$/, "");
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
