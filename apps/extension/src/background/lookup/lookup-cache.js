import {
  createEmptyLookupCacheStore,
  LOOKUP_CACHE_MAX_ENTRIES,
  normalizeLookupCacheStore,
  putLookupCacheEntry
} from "../../local-wordbook.js";

const MAX_CACHED_DICTIONARY_SOURCES = 12;
const MAX_CACHED_DICTIONARY_ENTRIES_PER_SOURCE = 4;
const MAX_CACHED_DICTIONARY_ARRAY_ITEMS = 100;
const MAX_CACHED_DICTIONARY_OBJECT_FIELDS = 100;
const MAX_CACHED_DICTIONARY_VALUE_DEPTH = 10;
const MAX_CACHED_DICTIONARY_TEXT_LENGTH = 20_000;

export function createLookupCacheService() {
  const lookupCache = new Map();
  let lookupCacheStorageQueue = Promise.resolve();
  let lookupCacheGeneration = 0;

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
    return (
      (Array.isArray(result?.errors) && result.errors.length > 0) ||
      hasLegacySparseLumoraResult(result)
    );
  }

  function hasLegacySparseLumoraResult(result) {
    if (!result || typeof result !== "object") {
      return false;
    }
    const hasDictionaryContent =
      (Array.isArray(result.definitions) && result.definitions.length > 0) ||
      (Array.isArray(result.examples) && result.examples.length > 0) ||
      (Array.isArray(result.translations) && result.translations.length > 0);
    if (
      optionalString(result.source)?.startsWith("lumoralingo") &&
      hasDictionaryContent &&
      (!Array.isArray(result.dictionarySources) || result.dictionarySources.length === 0)
    ) {
      return true;
    }
    return (
      Array.isArray(result.providerResults) &&
      result.providerResults.some(hasLegacySparseLumoraResult)
    );
  }

  function cachedLookupResult(value, fallbackWord) {
    const body = value && typeof value === "object" ? value : {};
    const definitions = Array.isArray(body.definitions)
      ? body.definitions.map(normalizeCachedDefinition).filter(Boolean)
      : [];
    return {
      word: optionalString(body.word) ?? fallbackWord,
      providerId: optionalString(body.providerId),
      phonetic: optionalString(body.phonetic),
      resourceBaseUrl: optionalString(body.resourceBaseUrl),
      definitions,
      examples: stringArray(body.examples),
      translations: normalizeCachedTranslations(body.translations),
      dictionarySources: normalizeCachedDictionarySources(body.dictionarySources),
      contextExplanation: normalizeCachedContextExplanation(body.contextExplanation),
      providerResults: Array.isArray(body.providerResults)
        ? body.providerResults.map((result) => cachedLookupResult(result, fallbackWord))
        : undefined,
      errors: normalizeCachedErrors(body.errors),
      source: optionalString(body.source) ?? "free-dictionary-api",
      fetchedAt: optionalString(body.fetchedAt) ?? new Date().toISOString()
    };
  }

  function normalizeCachedDictionarySources(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .slice(0, MAX_CACHED_DICTIONARY_SOURCES)
      .map((source) => {
        if (!source || typeof source !== "object") {
          return null;
        }
        const sourceId = optionalString(source.sourceId);
        if (!sourceId) {
          return null;
        }
        const entries = Array.isArray(source.entries)
          ? source.entries
              .slice(0, MAX_CACHED_DICTIONARY_ENTRIES_PER_SOURCE)
              .map((entry) => cloneCachedDictionaryValue(entry))
              .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
          : [];
        if (entries.length === 0) {
          return null;
        }
        return {
          sourceId,
          displayName: optionalString(source.displayName) ?? sourceId,
          entries
        };
      })
      .filter(Boolean);
  }

  function cloneCachedDictionaryValue(value, depth = 0) {
    if (depth > MAX_CACHED_DICTIONARY_VALUE_DEPTH || value == null) {
      return value == null ? value : undefined;
    }
    if (typeof value === "string") {
      return value.slice(0, MAX_CACHED_DICTIONARY_TEXT_LENGTH);
    }
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value === "boolean") {
      return value;
    }
    if (Array.isArray(value)) {
      return value
        .slice(0, MAX_CACHED_DICTIONARY_ARRAY_ITEMS)
        .map((item) => cloneCachedDictionaryValue(item, depth + 1))
        .filter((item) => item !== undefined);
    }
    if (typeof value !== "object") {
      return undefined;
    }

    const result = {};
    for (const [key, item] of Object.entries(value).slice(0, MAX_CACHED_DICTIONARY_OBJECT_FIELDS)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) {
        continue;
      }
      const normalized = cloneCachedDictionaryValue(item, depth + 1);
      if (normalized !== undefined) {
        result[key] = normalized;
      }
    }
    return result;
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
    const localized = optionalString(value.localized) ?? stages.find((stage) => stage.id === "localized")?.text;
    const text = optionalString(value.text) ?? stages.map((stage) => `${stage.label}: ${stage.text}`).join("\n\n");
    if (!text) {
      return undefined;
    }
    return {
      text,
      english,
      simpleEnglish,
      localized,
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

  async function clearAll() {
    lookupCacheGeneration += 1;
    lookupCache.clear();
    await replaceStoredLookupCache(createEmptyLookupCacheStore());
    return { ok: true };
  }

  function clearMemory() {
    lookupCache.clear();
  }

  function getMemory(cacheKey) {
    return lookupCache.get(cacheKey);
  }

  function deleteMemory(cacheKey) {
    lookupCache.delete(cacheKey);
  }

  return Object.freeze({
    get generation() {
      return lookupCacheGeneration;
    },
    cachedLookupResult,
    clearAll,
    clearMemory,
    deleteMemory,
    getMemory,
    getStoredLookupCacheHit,
    hasProviderIssues,
    maintainStoredLookupCache,
    setMemoryLookupCacheEntry,
    writeLookupCache
  });
}

function stringArray(value) {
  return Array.isArray(value) ? value.map((item) => optionalString(item)).filter(Boolean) : [];
}

function optionalString(value) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
