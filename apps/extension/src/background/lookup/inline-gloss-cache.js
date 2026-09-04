export const INLINE_GLOSS_CACHE_STORAGE_KEY = "inlineGlossCacheV1";
export const INLINE_GLOSS_CACHE_MAX_ENTRIES = 500;
export const INLINE_GLOSS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const INLINE_GLOSS_CACHE_SCHEMA_VERSION = 1;

export function createInlineGlossCacheService() {
  const memory = new Map();
  let storageQueue = Promise.resolve();
  let generation = 0;

  async function getMany(cacheKeys) {
    const hits = new Map();
    const missing = [];
    for (const cacheKey of new Set(cacheKeys)) {
      const cached = memory.get(cacheKey);
      if (isInlineGlossCacheEntryFresh(cached)) {
        const result = normalizeInlineGlossCacheResult(cached.result);
        if (result) {
          hits.set(cacheKey, { cachedAt: cached.cachedAt, result });
          continue;
        }
      }
      memory.delete(cacheKey);
      missing.push(cacheKey);
    }
    if (missing.length === 0) {
      return hits;
    }

    const storedHits = await withStorageLock(async () => {
      const stored = await chrome.storage.local.get([INLINE_GLOSS_CACHE_STORAGE_KEY]);
      const normalized = normalizeInlineGlossCacheStore(stored[INLINE_GLOSS_CACHE_STORAGE_KEY]);
      let changed = normalized.changed;
      const found = new Map();
      for (const cacheKey of missing) {
        const entry = normalized.store.entries[cacheKey];
        if (!entry) {
          continue;
        }
        const result = normalizeInlineGlossCacheResult(entry.result);
        if (!result) {
          delete normalized.store.entries[cacheKey];
          changed = true;
          continue;
        }
        found.set(cacheKey, { cachedAt: entry.cachedAt, result });
      }
      if (changed) {
        await chrome.storage.local.set({ [INLINE_GLOSS_CACHE_STORAGE_KEY]: normalized.store });
      }
      return found;
    });

    for (const [cacheKey, entry] of storedHits) {
      setMemory(cacheKey, entry);
      hits.set(cacheKey, entry);
    }
    return hits;
  }

  async function writeMany(entries, expectedGeneration = generation) {
    const normalizedEntries = entries
      .map((entry) => ({
        cacheKey: String(entry?.cacheKey ?? ""),
        cachedAt: Number(entry?.cachedAt) || Date.now(),
        result: normalizeInlineGlossCacheResult(entry?.result)
      }))
      .filter((entry) => entry.cacheKey && entry.result);
    if (normalizedEntries.length === 0 || expectedGeneration !== generation) {
      return;
    }
    for (const entry of normalizedEntries) {
      setMemory(entry.cacheKey, { cachedAt: entry.cachedAt, result: entry.result });
    }

    await withStorageLock(async () => {
      if (expectedGeneration !== generation) {
        return;
      }
      const stored = await chrome.storage.local.get([INLINE_GLOSS_CACHE_STORAGE_KEY]);
      const normalized = normalizeInlineGlossCacheStore(stored[INLINE_GLOSS_CACHE_STORAGE_KEY]);
      const nextEntries = { ...normalized.store.entries };
      for (const entry of normalizedEntries) {
        nextEntries[entry.cacheKey] = {
          cachedAt: entry.cachedAt,
          result: entry.result
        };
      }
      const next = normalizeInlineGlossCacheStore({
        schemaVersion: INLINE_GLOSS_CACHE_SCHEMA_VERSION,
        entries: nextEntries
      });
      await chrome.storage.local.set({ [INLINE_GLOSS_CACHE_STORAGE_KEY]: next.store });
    });
  }

  async function clearAll() {
    generation += 1;
    memory.clear();
    await withStorageLock(() => chrome.storage.local.set({
      [INLINE_GLOSS_CACHE_STORAGE_KEY]: createEmptyInlineGlossCacheStore()
    }));
    return { ok: true };
  }

  function setMemory(cacheKey, entry) {
    memory.delete(cacheKey);
    memory.set(cacheKey, entry);
    while (memory.size > INLINE_GLOSS_CACHE_MAX_ENTRIES) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      memory.delete(oldest);
    }
  }

  function withStorageLock(operation) {
    const pending = storageQueue.then(operation, operation);
    storageQueue = pending.then(
      () => undefined,
      () => undefined
    );
    return pending;
  }

  return Object.freeze({
    get generation() {
      return generation;
    },
    clearAll,
    getMany,
    writeMany
  });
}

export function normalizeInlineGlossCacheResult(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const gloss = typeof value.gloss === "string" ? value.gloss.trim() : "";
  if (
    !gloss ||
    gloss.length > 80 ||
    !/^[A-Za-z]+(?:['’\-][A-Za-z]+)*(?: [A-Za-z]+(?:['’\-][A-Za-z]+)*)*$/u.test(gloss)
  ) {
    return null;
  }
  return {
    gloss,
    source: optionalString(value.source) ?? "llm",
    model: optionalString(value.model)
  };
}

function normalizeInlineGlossCacheStore(value, now = Date.now()) {
  const sourceEntries = value && typeof value === "object" &&
    value.schemaVersion === INLINE_GLOSS_CACHE_SCHEMA_VERSION &&
    value.entries && typeof value.entries === "object" && !Array.isArray(value.entries)
    ? value.entries
    : {};
  let changed = sourceEntries !== value?.entries;
  const entries = [];
  for (const [cacheKey, entry] of Object.entries(sourceEntries)) {
    if (!isInlineGlossCacheEntryFresh(entry, now)) {
      changed = true;
      continue;
    }
    entries.push([cacheKey, { cachedAt: entry.cachedAt, result: entry.result }]);
  }
  entries.sort(([leftKey, left], [rightKey, right]) =>
    right.cachedAt - left.cachedAt || leftKey.localeCompare(rightKey)
  );
  if (entries.length > INLINE_GLOSS_CACHE_MAX_ENTRIES) {
    entries.length = INLINE_GLOSS_CACHE_MAX_ENTRIES;
    changed = true;
  }
  return {
    store: {
      schemaVersion: INLINE_GLOSS_CACHE_SCHEMA_VERSION,
      entries: Object.fromEntries(entries)
    },
    changed
  };
}

function isInlineGlossCacheEntryFresh(value, now = Date.now()) {
  if (!value || typeof value !== "object" || typeof value.cachedAt !== "number" || !("result" in value)) {
    return false;
  }
  const age = now - value.cachedAt;
  return age >= -60_000 && age < INLINE_GLOSS_CACHE_TTL_MS;
}

function createEmptyInlineGlossCacheStore() {
  return { schemaVersion: INLINE_GLOSS_CACHE_SCHEMA_VERSION, entries: {} };
}

function optionalString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
