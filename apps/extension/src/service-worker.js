import "./build-config.js";
import {
  addUnknownWordToList,
  createEmptyUnknownWordList,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  mergeWordbooks,
  normalizeWord,
  parseWordListText
} from "./local-wordbook.js";
import { createFreeDictionaryProvider, ProviderHttpError } from "./provider-sdk.js";

const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};

const DEFAULT_CONFIG = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  authToken: BUILD_CONFIG.authTokenDefault ?? "",
  authRefreshToken: BUILD_CONFIG.authRefreshTokenDefault ?? "",
  providerId: BUILD_CONFIG.mode === "test" ? "mock" : "free-dictionary-api",
  customHttpProviderConfig: "",
  sendContext: true,
  diagnosticsEnabled: Boolean(BUILD_CONFIG.diagnosticsEnabledDefault),
  enableLocalhostByDefault: Boolean(BUILD_CONFIG.enableLocalhostByDefaultDefault),
  enableAllSites: false,
  siteAllowlist: [],
  lookupTimeoutMs: 900
};

const lookupCache = new Map();
const LOCAL_WORDLIST_STORAGE_KEYS = ["importedWordList", "unknownWordList", "lookupCacheByWord", "wordbookRevision"];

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

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "OWH_GET_CONFIG":
      return { ok: true, config: publicConfig(await getConfig()) };
    case "OWH_GET_WORDBOOK":
      return getWordbook(message.site ?? sender.tab?.url ?? "");
    case "OWH_LOOKUP":
      return lookupWord(message);
    case "OWH_ADD_UNKNOWN_WORD":
      return addUnknownWord(message);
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
    case "OWH_TEST_CONNECTION":
      return testConnection();
    case "OWH_CLEAR_CACHE":
      return clearLookupCache();
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

async function getConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  return { ...DEFAULT_CONFIG, ...stored };
}

function publicConfig(config) {
  return {
    backendBaseUrl: config.backendBaseUrl,
    providerId: config.providerId,
    sendContext: Boolean(config.sendContext),
    diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
    enableLocalhostByDefault: Boolean(config.enableLocalhostByDefault),
    enableAllSites: Boolean(config.enableAllSites),
    siteAllowlist: Array.isArray(config.siteAllowlist) ? config.siteAllowlist : []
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
    wordbook: body
  };
}

async function lookupWord(message) {
  const config = await getConfig();
  const canonical = normalizeWord(String(message.canonical ?? message.word ?? ""));
  const provider = String(message.provider ?? config.providerId ?? "mock");
  const cacheKey = `${canonical}|${provider}|${hashString(config.customHttpProviderConfig ?? "")}`;

  if (lookupCache.has(cacheKey)) {
    return {
      ok: true,
      cacheHit: true,
      result: lookupCache.get(cacheKey)
    };
  }

  const storedCacheHit = await getStoredLookupCacheHit(canonical, cacheKey);
  if (storedCacheHit) {
    lookupCache.set(cacheKey, storedCacheHit);
    return {
      ok: true,
      cacheHit: true,
      result: storedCacheHit
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(config.lookupTimeoutMs));
  const startedAt = performance.now();

  try {
    const input = {
      word: canonical,
      lang: "en",
      context: config.sendContext === false ? "" : message.context ?? "",
      provider
    };
    const lookupResponse =
      provider === "free-dictionary-api"
        ? await lookupFreeDictionaryProvider(config, input, controller.signal)
        : provider === "custom-http" && config.customHttpProviderConfig
        ? await lookupCustomHttpProvider(config, input, controller.signal)
        : await lookupBackendProvider(config, input, controller.signal);
    const elapsedMs = performance.now() - startedAt;

    if (!lookupResponse.ok) {
      return {
        ok: false,
        cacheHit: false,
        status: lookupResponse.status,
        elapsedMs,
        error: lookupResponse.error
      };
    }

    const result = cachedLookupResult(lookupResponse.result, canonical);
    lookupCache.set(cacheKey, result);
    await writeLookupCache(cacheKey, result);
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
  } finally {
    clearTimeout(timeout);
  }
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
  const definition = cachedLookupResult(message.definition ?? message.result, canonical);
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
    added,
    entry,
    revision: list.revision
  };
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
  lookupCache.clear();
  await chrome.storage.local.set({ lookupCacheByWord: {} });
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
    lookupCacheByWord: isPlainRecord(stored.lookupCacheByWord) ? stored.lookupCacheByWord : {},
    wordbookRevision: typeof stored.wordbookRevision === "string" ? stored.wordbookRevision : undefined
  };
}

async function getStoredLookupCacheHit(canonical, cacheKey) {
  const stored = await chrome.storage.local.get(["lookupCacheByWord", "unknownWordList"]);
  const cache = isPlainRecord(stored.lookupCacheByWord) ? stored.lookupCacheByWord : {};
  const cached = cache[cacheKey];
  if (cached && typeof cached === "object") {
    return cached;
  }

  const words = Array.isArray(stored.unknownWordList?.words) ? stored.unknownWordList.words : [];
  const unknownEntry = words.find((word) => word.canonical === canonical && word.definition);
  return unknownEntry?.definition ?? null;
}

async function writeLookupCache(cacheKey, result) {
  const stored = await chrome.storage.local.get(["lookupCacheByWord"]);
  const cache = isPlainRecord(stored.lookupCacheByWord) ? stored.lookupCacheByWord : {};
  cache[cacheKey] = result;
  await chrome.storage.local.set({ lookupCacheByWord: cache });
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
  return config.providerId === "free-dictionary-api";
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

async function testConnection() {
  const config = await getConfig();
  const response = await fetch(`${trimTrailingSlash(config.backendBaseUrl.replace(/\/v1$/, ""))}/__health`);
  return {
    ok: response.ok,
    status: response.status
  };
}

function isSiteEnabled(site, config) {
  if (config.enableAllSites) {
    return true;
  }

  try {
    const url = new URL(site);
    if (config.enableLocalhostByDefault && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) {
      return true;
    }
    const allowlist = Array.isArray(config.siteAllowlist) ? config.siteAllowlist : [];
    return allowlist.includes(url.hostname);
  } catch {
    return false;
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
