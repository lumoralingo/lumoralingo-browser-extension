export type LocalWordSource = "imported" | "unknown";

export interface CachedLookupDefinition {
  pos?: string;
  meaning: string;
  translation?: string;
}

export interface CachedLookupResult {
  word: string;
  phonetic?: string;
  definitions: CachedLookupDefinition[];
  examples: string[];
  source: "free-dictionary-api" | "mock" | "custom-http" | string;
  fetchedAt: string;
}

export interface LookupCacheEntry<T = unknown> {
  cachedAt: number;
  result: T;
}

export interface LookupCacheStore<T = unknown> {
  schemaVersion: number;
  entries: Record<string, LookupCacheEntry<T>>;
}

export interface LookupCachePolicy {
  now?: number;
  ttlMs?: number;
  maxEntries?: number;
}

export interface NormalizedLookupCacheStore<T = unknown> {
  store: LookupCacheStore<T>;
  changed: boolean;
}

export interface LocalWordEntry {
  id: string;
  surface: string;
  canonical: string;
  variants: string[];
  status: "learning";
  highlight: true;
  source: LocalWordSource;
  addedAt: string;
  definition?: CachedLookupResult;
  kind?: "word" | "phrase";
}

export interface ImportedWordList {
  id: "imported-default";
  name: string;
  importedAt: string;
  revision: string;
  words: LocalWordEntry[];
  phrases?: LocalWordEntry[];
}

export interface UnknownWordList {
  id: "unknown-default";
  name: "Unknown Words";
  revision: string;
  words: LocalWordEntry[];
  phrases?: LocalWordEntry[];
}

export type PendingWordbookSyncPhase = "pending" | "uploaded";

export interface PendingWordbookSyncItem {
  id: string;
  ownerIdentity: string | null;
  surface: string;
  canonical: string;
  retainLocal: boolean;
  sourceId?: string;
  sourceTitle?: string;
  contextSentence?: string;
  createdAt: string;
  updatedAt: string;
  phase: PendingWordbookSyncPhase;
  remoteCanonical?: string;
  attemptCount: number;
  nextAttemptAt: number;
  lastErrorCategory?: string;
  lastErrorMessage?: string;
}

export interface PendingWordbookSyncQueue {
  schemaVersion: number;
  revision: string;
  items: PendingWordbookSyncItem[];
}

export interface NormalizedPendingWordbookSyncQueue {
  queue: PendingWordbookSyncQueue;
  changed: boolean;
}

export interface Wordbook {
  revision: string;
  lang: "en";
  words: LocalWordEntry[];
  phrases: LocalWordEntry[];
}

export interface ParseWordListResult {
  list: ImportedWordList;
  importedCount: number;
  ignoredCount: number;
  duplicateCount: number;
}

export type WordListFormat = "txt" | "csv";

export const LOCAL_WORDBOOK_ID = "local-wordbook";
export const LOOKUP_CACHE_SCHEMA_VERSION = 3;
export const LOOKUP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const LOOKUP_CACHE_MAX_ENTRIES = 500;
export const PENDING_WORDBOOK_SYNC_SCHEMA_VERSION = 1;
export const PENDING_WORDBOOK_SYNC_INITIAL_RETRY_MS = 30 * 1000;
export const PENDING_WORDBOOK_SYNC_MAX_RETRY_MS = 6 * 60 * 60 * 1000;

const WORD_RE = /^[A-Za-z]+(?:['’\-][A-Za-z]+)*$/;
const LOOKUP_CACHE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function createEmptyLookupCacheStore<T = unknown>(): LookupCacheStore<T> {
  return {
    schemaVersion: LOOKUP_CACHE_SCHEMA_VERSION,
    entries: {}
  };
}

export function createEmptyPendingWordbookSyncQueue(
  now = new Date().toISOString()
): PendingWordbookSyncQueue {
  return {
    schemaVersion: PENDING_WORDBOOK_SYNC_SCHEMA_VERSION,
    revision: revisionFor("pending-sync", now),
    items: []
  };
}

export function normalizePendingWordbookSyncQueue(
  value: unknown,
  now = Date.now()
): NormalizedPendingWordbookSyncQueue {
  if (
    !isRecord(value) ||
    value.schemaVersion !== PENDING_WORDBOOK_SYNC_SCHEMA_VERSION ||
    !Array.isArray(value.items)
  ) {
    return {
      queue: createEmptyPendingWordbookSyncQueue(new Date(now).toISOString()),
      changed: true
    };
  }

  let changed = false;
  const byOwnerAndCanonical = new Map<string, PendingWordbookSyncItem>();
  for (const rawItem of value.items) {
    const item = normalizePendingWordbookSyncItem(rawItem, now);
    if (!item) {
      changed = true;
      continue;
    }
    const key = pendingWordbookSyncItemKey(item.ownerIdentity, item.canonical);
    const existing = byOwnerAndCanonical.get(key);
    if (!existing || Date.parse(item.updatedAt) >= Date.parse(existing.updatedAt)) {
      if (existing) {
        changed = true;
      }
      byOwnerAndCanonical.set(key, item);
    } else {
      changed = true;
    }
    if (JSON.stringify(rawItem) !== JSON.stringify(item)) {
      changed = true;
    }
  }

  const items = Array.from(byOwnerAndCanonical.values()).sort(comparePendingWordbookSyncItems);
  const revision = typeof value.revision === "string" && value.revision
    ? value.revision
    : revisionFor("pending-sync", new Date(now).toISOString());
  if (revision !== value.revision || items.length !== value.items.length) {
    changed = true;
  }
  return {
    queue: {
      schemaVersion: PENDING_WORDBOOK_SYNC_SCHEMA_VERSION,
      revision,
      items
    },
    changed
  };
}

export function enqueuePendingWordbookSync(
  value: unknown,
  input: {
    id: string;
    ownerIdentity?: string | null;
    surface: string;
    canonical?: string;
    retainLocal?: boolean;
    sourceId?: string | null;
    sourceTitle?: string | null;
    contextSentence?: string | null;
    now?: number;
  }
): { queue: PendingWordbookSyncQueue; item: PendingWordbookSyncItem; added: boolean } {
  const now = finiteNonNegativeNumber(input.now, Date.now());
  const nowIso = new Date(now).toISOString();
  const surface = String(input.surface ?? "").trim();
  const canonical = normalizeWord(input.canonical ?? surface);
  if (!isValidWordSurface(canonical) && !isValidPhraseSurface(canonical)) {
    throw new Error(`Invalid word: ${input.surface}`);
  }
  const ownerIdentity = optionalOwnerIdentity(input.ownerIdentity);
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  const matching = normalized.items.filter((item) =>
    item.canonical === canonical &&
    (item.ownerIdentity === ownerIdentity || (ownerIdentity !== null && item.ownerIdentity === null))
  );
  const existing = matching.find((item) => item.ownerIdentity === ownerIdentity) ?? matching[0];
  const retained = normalized.items.filter((item) => !matching.includes(item));
  const item: PendingWordbookSyncItem = {
    id: existing?.id ?? String(input.id || "").trim(),
    ownerIdentity,
    surface: surface || existing?.surface || canonical,
    canonical,
    retainLocal: existing?.retainLocal ?? Boolean(input.retainLocal),
    ...optionalPendingSourceFields(input, existing),
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    phase: "pending",
    attemptCount: 0,
    nextAttemptAt: now
  };
  if (!item.id) {
    throw new Error("Pending wordbook sync item id is required.");
  }
  return {
    queue: pendingWordbookSyncQueueWithItems([...retained, item], now),
    item,
    added: !existing
  };
}

export function claimAnonymousPendingWordbookSyncItems(
  value: unknown,
  ownerIdentityValue: string,
  now = Date.now()
): { queue: PendingWordbookSyncQueue; claimedCount: number } {
  const ownerIdentity = optionalOwnerIdentity(ownerIdentityValue);
  if (!ownerIdentity) {
    throw new Error("Pending wordbook sync owner identity is required.");
  }
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  const anonymous = normalized.items.filter((item) => item.ownerIdentity === null);
  if (anonymous.length === 0) {
    return { queue: normalized, claimedCount: 0 };
  }

  const byKey = new Map<string, PendingWordbookSyncItem>();
  for (const item of normalized.items.filter((candidate) => candidate.ownerIdentity !== null)) {
    byKey.set(pendingWordbookSyncItemKey(item.ownerIdentity, item.canonical), item);
  }
  const nowIso = new Date(now).toISOString();
  for (const item of anonymous) {
    const key = pendingWordbookSyncItemKey(ownerIdentity, item.canonical);
    const existing = byKey.get(key);
    const claimed: PendingWordbookSyncItem = {
      ...(existing ?? item),
      ...item,
      id: existing?.id ?? item.id,
      ownerIdentity,
      createdAt: earliestIsoTimestamp(existing?.createdAt, item.createdAt),
      updatedAt: nowIso,
      phase: item.phase === "pending" ? "pending" : existing?.phase ?? item.phase,
      attemptCount: item.phase === "pending" ? item.attemptCount : existing?.attemptCount ?? item.attemptCount,
      nextAttemptAt: Math.min(existing?.nextAttemptAt ?? item.nextAttemptAt, item.nextAttemptAt)
    };
    byKey.set(key, claimed);
  }
  return {
    queue: pendingWordbookSyncQueueWithItems(Array.from(byKey.values()), now),
    claimedCount: anonymous.length
  };
}

export function pendingWordbookSyncItemsForOwner(
  value: unknown,
  ownerIdentityValue: string,
  options: { now?: number; dueOnly?: boolean } = {}
): PendingWordbookSyncItem[] {
  const now = finiteNonNegativeNumber(options.now, Date.now());
  const ownerIdentity = optionalOwnerIdentity(ownerIdentityValue);
  if (!ownerIdentity) {
    return [];
  }
  return normalizePendingWordbookSyncQueue(value, now).queue.items.filter((item) =>
    (item.ownerIdentity === null || item.ownerIdentity === ownerIdentity) &&
    (!options.dueOnly || item.nextAttemptAt <= now)
  );
}

export function markPendingWordbookSyncUploaded(
  value: unknown,
  input: { id: string; expectedUpdatedAt: string; remoteCanonical?: string; now?: number }
): { queue: PendingWordbookSyncQueue; item: PendingWordbookSyncItem | null } {
  const now = finiteNonNegativeNumber(input.now, Date.now());
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  let updated: PendingWordbookSyncItem | null = null;
  const items = normalized.items.map((item) => {
    if (item.id !== input.id || item.updatedAt !== input.expectedUpdatedAt || item.phase !== "pending") {
      return item;
    }
    updated = {
      ...withoutPendingWordbookSyncError(item),
      phase: "uploaded",
      remoteCanonical: normalizeWord(input.remoteCanonical ?? item.canonical),
      updatedAt: new Date(now).toISOString(),
      nextAttemptAt: now
    };
    return updated;
  });
  return {
    queue: updated ? pendingWordbookSyncQueueWithItems(items, now) : normalized,
    item: updated
  };
}

export function markPendingWordbookSyncFailed(
  value: unknown,
  input: {
    id: string;
    expectedUpdatedAt?: string;
    category?: string;
    message?: string;
    now?: number;
  }
): { queue: PendingWordbookSyncQueue; item: PendingWordbookSyncItem | null } {
  const now = finiteNonNegativeNumber(input.now, Date.now());
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  let updated: PendingWordbookSyncItem | null = null;
  const items = normalized.items.map((item) => {
    if (
      item.id !== input.id ||
      (input.expectedUpdatedAt !== undefined && item.updatedAt !== input.expectedUpdatedAt)
    ) {
      return item;
    }
    const attemptCount = item.attemptCount + 1;
    updated = {
      ...item,
      updatedAt: new Date(now).toISOString(),
      attemptCount,
      nextAttemptAt: now + pendingWordbookSyncRetryDelayMs(attemptCount),
      lastErrorCategory: boundedOptionalString(input.category, 64) ?? "network",
      lastErrorMessage: boundedOptionalString(input.message, 512) ?? "Remote wordbook sync failed."
    };
    return updated;
  });
  return {
    queue: updated ? pendingWordbookSyncQueueWithItems(items, now) : normalized,
    item: updated
  };
}

export function removeConfirmedPendingWordbookSyncItems(
  value: unknown,
  itemIds: Iterable<string>,
  now = Date.now()
): { queue: PendingWordbookSyncQueue; removedCount: number } {
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  const ids = new Set(itemIds);
  const items = normalized.items.filter((item) => !(item.phase === "uploaded" && ids.has(item.id)));
  const removedCount = normalized.items.length - items.length;
  return {
    queue: removedCount > 0 ? pendingWordbookSyncQueueWithItems(items, now) : normalized,
    removedCount
  };
}

export function pendingWordbookSyncRetryDelayMs(attemptCount: number): number {
  const exponent = Math.max(0, Math.min(16, Math.trunc(attemptCount) - 1));
  return Math.min(
    PENDING_WORDBOOK_SYNC_MAX_RETRY_MS,
    PENDING_WORDBOOK_SYNC_INITIAL_RETRY_MS * (2 ** exponent)
  );
}

export function isLookupCacheEntryFresh<T = unknown>(
  value: unknown,
  policy: Pick<LookupCachePolicy, "now" | "ttlMs"> = {}
): value is LookupCacheEntry<T> {
  if (!isRecord(value) || typeof value.cachedAt !== "number" || !Number.isFinite(value.cachedAt) || !("result" in value)) {
    return false;
  }
  const now = finitePositiveNumber(policy.now, Date.now());
  const ttlMs = finitePositiveNumber(policy.ttlMs, LOOKUP_CACHE_TTL_MS);
  const age = now - value.cachedAt;
  return age < ttlMs && age >= -LOOKUP_CACHE_CLOCK_SKEW_MS;
}

export function normalizeLookupCacheStore<T = unknown>(
  value: unknown,
  policy: LookupCachePolicy = {}
): NormalizedLookupCacheStore<T> {
  const now = finitePositiveNumber(policy.now, Date.now());
  const ttlMs = finitePositiveNumber(policy.ttlMs, LOOKUP_CACHE_TTL_MS);
  const maxEntries = finiteNonNegativeInteger(policy.maxEntries, LOOKUP_CACHE_MAX_ENTRIES);
  let sourceEntries: Record<string, unknown> = {};
  let changed = true;
  if (isRecord(value) && value.schemaVersion === LOOKUP_CACHE_SCHEMA_VERSION && isRecord(value.entries)) {
    sourceEntries = value.entries;
    changed = false;
  }
  const freshEntries: Array<[string, LookupCacheEntry<T>]> = [];

  for (const [key, entry] of Object.entries(sourceEntries)) {
    if (!isLookupCacheEntryFresh<T>(entry, { now, ttlMs })) {
      changed = true;
      continue;
    }
    freshEntries.push([key, { cachedAt: entry.cachedAt, result: entry.result }]);
  }

  freshEntries.sort(([leftKey, left], [rightKey, right]) => right.cachedAt - left.cachedAt || leftKey.localeCompare(rightKey));
  if (freshEntries.length > maxEntries) {
    freshEntries.length = maxEntries;
    changed = true;
  }

  return {
    store: {
      schemaVersion: LOOKUP_CACHE_SCHEMA_VERSION,
      entries: Object.fromEntries(freshEntries)
    },
    changed
  };
}

export function putLookupCacheEntry<T = unknown>(
  value: unknown,
  key: string,
  result: T,
  policy: LookupCachePolicy = {}
): LookupCacheStore<T> {
  const now = finitePositiveNumber(policy.now, Date.now());
  const normalized = normalizeLookupCacheStore<T>(value, { ...policy, now });
  return normalizeLookupCacheStore<T>(
    {
      schemaVersion: LOOKUP_CACHE_SCHEMA_VERSION,
      entries: {
        ...normalized.store.entries,
        [key]: { cachedAt: now, result }
      }
    },
    { ...policy, now }
  ).store;
}

export function parseWordListText(input: {
  text: string;
  format: WordListFormat;
  name?: string;
  now?: string;
}): ParseWordListResult {
  const now = input.now ?? new Date().toISOString();
  const seen = new Set<string>();
  const words: LocalWordEntry[] = [];
  const phrases: LocalWordEntry[] = [];
  let ignoredCount = 0;
  let duplicateCount = 0;

  const text = String(input.text).replace(/^\uFEFF/u, "");
  const values = input.format === "csv" ? csvWordListValues(text) : text.split(/\r\n?|\n/u);
  for (const value of values) {
    const surface = value.trim().replace(/\s+/gu, " ");
    if (!surface) {
      continue;
    }
    const canonical = normalizeImportedWordbookEntry(surface);
    const phrase = canonical.includes(" ");
    if (
      surface.length < 2 || surface.length > 200 ||
      !(phrase ? isValidPhraseSurface(canonical) : isValidWordSurface(canonical))
    ) {
      ignoredCount += 1;
      continue;
    }
    if (seen.has(canonical)) {
      duplicateCount += 1;
      continue;
    }

    seen.add(canonical);
    const entries = phrase ? phrases : words;
    entries.push(createLocalWordEntry({
      surface, canonical, source: "imported", now, kind: phrase ? "phrase" : "word"
    }));
  }

  const revision = revisionFor("imported", now);
  const list: ImportedWordList = {
    id: "imported-default",
    name: input.name?.trim() || "Imported Word List",
    importedAt: now,
    revision,
    words,
    phrases
  };

  return {
    list,
    importedCount: words.length + phrases.length,
    ignoredCount,
    duplicateCount
  };
}

export function createEmptyUnknownWordList(now = new Date().toISOString()): UnknownWordList {
  return {
    id: "unknown-default",
    name: "Unknown Words",
    revision: revisionFor("unknown", now),
    words: [],
    phrases: []
  };
}

export function addUnknownWordToList(input: {
  list?: UnknownWordList | null;
  surface: string;
  definition?: CachedLookupResult;
  now?: string;
}): { list: UnknownWordList; entry: LocalWordEntry; added: boolean } {
  const now = input.now ?? new Date().toISOString();
  const surface = input.surface.trim();
  const kind = surface.split(/\s+/u).length > 1 ? "phrase" : "word";
  if (kind === "word" ? !isValidWordSurface(surface) : !isValidPhraseSurface(surface)) {
    throw new Error(`Invalid word: ${input.surface}`);
  }

  const canonical = normalizeWord(surface);
  const list = cloneUnknownWordList(input.list) ?? createEmptyUnknownWordList(now);
  const entries = kind === "phrase" ? list.phrases! : list.words;
  const existingIndex = entries.findIndex((word) => word.canonical === canonical);
  const entry = createLocalWordEntry({
    surface,
    canonical,
    source: "unknown",
    now,
    kind,
    definition: input.definition
  });

  if (existingIndex >= 0) {
    const existing = entries[existingIndex];
    const updated = {
      ...existing,
      surface: existing.surface || surface,
      definition: input.definition ?? existing.definition
    };
    entries[existingIndex] = updated;
    list.revision = revisionFor("unknown", now);
    return { list, entry: updated, added: false };
  }

  entries.push(entry);
  list.revision = revisionFor("unknown", now);
  return { list, entry, added: true };
}

export function removableLocalWordCanonicals(
  list: UnknownWordList | null,
  queue: PendingWordbookSyncQueue
): Set<string> {
  const queued = new Set<string>();
  const removable = new Set<string>();
  for (const item of queue.items) {
    const canonical = normalizeImportedWordbookEntry(item.surface);
    queued.add(canonical);
    queued.add(normalizeImportedWordbookEntry(item.canonical));
    if (isAnonymousPendingSave(item)) {
      removable.add(canonical);
    }
  }
  for (const entry of [...(list?.words ?? []), ...(list?.phrases ?? [])]) {
    if (entry?.source === "unknown" && typeof entry.canonical === "string") {
      const canonical = normalizeImportedWordbookEntry(entry.canonical);
      if (canonical && !queued.has(canonical)) {
        removable.add(canonical);
      }
    }
  }
  return removable;
}

export function removeLocallySavedWord(
  list: UnknownWordList | null,
  queue: PendingWordbookSyncQueue,
  value: string,
  now = Date.now()
): { list: UnknownWordList | null; queue: PendingWordbookSyncQueue } {
  const canonical = normalizeImportedWordbookEntry(value);
  if (!canonical || !removableLocalWordCanonicals(list, queue).has(canonical)) {
    return { list, queue };
  }

  // Match the saved surface so older queue items with a different lookup headword can be cancelled.
  const matchesTerm = (item: PendingWordbookSyncItem) =>
    normalizeImportedWordbookEntry(item.surface) === canonical;
  const items = queue.items.filter((item) => !matchesTerm(item) || !isAnonymousPendingSave(item));
  // Account-owned queue items may still need their copy in the local list.
  const keepLocalCopy = items.some((item) =>
    matchesTerm(item) || normalizeImportedWordbookEntry(item.canonical) === canonical
  );
  let nextList = list;
  if (list && !keepLocalCopy) {
    const keepEntry = (entry: LocalWordEntry) => entry?.source !== "unknown" ||
      typeof entry.canonical !== "string" || normalizeImportedWordbookEntry(entry.canonical) !== canonical;
    const words = list.words.filter(keepEntry);
    const phrases = (list.phrases ?? []).filter(keepEntry);
    if (words.length !== list.words.length || phrases.length !== (list.phrases?.length ?? 0)) {
      nextList = { ...list, words, phrases, revision: revisionFor("unknown", new Date(now).toISOString()) };
    }
  }
  return {
    list: nextList,
    queue: items.length !== queue.items.length ? pendingWordbookSyncQueueWithItems(items, now) : queue
  };
}

function isAnonymousPendingSave(item: PendingWordbookSyncItem): boolean {
  return item.ownerIdentity === null && item.phase === "pending";
}

export function mergeWordbooks(input: {
  importedWordList?: ImportedWordList | null;
  unknownWordList?: UnknownWordList | null;
  revision?: string;
}): Wordbook {
  const words = new Map<string, LocalWordEntry>();
  const phrases = new Map<string, LocalWordEntry>();

  for (const word of input.importedWordList?.words ?? []) {
    if (word.highlight !== true || word.status !== "learning") {
      continue;
    }
    words.set(word.canonical, word);
  }
  for (const phrase of input.importedWordList?.phrases ?? []) {
    if (phrase.highlight === true && phrase.status === "learning") {
      phrases.set(phrase.canonical, phrase);
    }
  }

  for (const word of input.unknownWordList?.words ?? []) {
    if (word.highlight !== true || word.status !== "learning") {
      continue;
    }
    words.set(word.canonical, word);
  }
  for (const phrase of input.unknownWordList?.phrases ?? []) {
    if (phrase.highlight !== true || phrase.status !== "learning") {
      continue;
    }
    phrases.set(phrase.canonical, { ...phrase, kind: "phrase" });
  }

  const revision =
    input.revision ??
    input.unknownWordList?.revision ??
    input.importedWordList?.revision ??
    revisionFor("local", new Date().toISOString());

  return {
    revision,
    lang: "en",
    words: Array.from(words.values()),
    phrases: Array.from(phrases.values())
  };
}

export function exportUnknownWordsTxt(list?: UnknownWordList | null): string {
  return [...(list?.words ?? []), ...(list?.phrases ?? [])]
    .map((word) => word.canonical)
    .join("\n");
}

export function exportUnknownWordsJson(list?: UnknownWordList | null): string {
  const safeList = list ?? createEmptyUnknownWordList("1970-01-01T00:00:00.000Z");
  return JSON.stringify(
    {
      id: safeList.id,
      name: safeList.name,
      revision: safeList.revision,
      exportedAt: new Date().toISOString(),
      words: safeList.words.map((word) => ({
        surface: word.surface,
        canonical: word.canonical,
        definition: word.definition,
        source: word.source,
        addedAt: word.addedAt
      })),
      phrases: (safeList.phrases ?? []).map((phrase) => ({
        surface: phrase.surface,
        canonical: phrase.canonical,
        definition: phrase.definition,
        source: phrase.source,
        addedAt: phrase.addedAt
      }))
    },
    null,
    2
  );
}

export function normalizeWord(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

export function normalizeImportedWordbookEntry(value: string): string {
  return normalizeWord(value.normalize("NFKC").replace(/[‘’]/gu, "'"));
}

export function isValidWordSurface(value: string): boolean {
  return WORD_RE.test(value.trim());
}

export function isValidPhraseSurface(value: string): boolean {
  const words = value.trim().split(/\s+/u);
  return words.length > 1 && words.every((word) => isValidWordSurface(word));
}

export function revisionFor(prefix: string, now: string): string {
  return `${prefix}-${now}`;
}

function createLocalWordEntry(input: {
  surface: string;
  canonical: string;
  source: LocalWordSource;
  now: string;
  kind?: "word" | "phrase";
  definition?: CachedLookupResult;
}): LocalWordEntry {
  return {
    id: `${input.source}:${input.canonical}`,
    surface: input.surface,
    canonical: input.canonical,
    variants: [],
    status: "learning",
    highlight: true,
    source: input.source,
    kind: input.kind ?? "word",
    addedAt: input.now,
    definition: input.definition
  };
}

function cloneUnknownWordList(list?: UnknownWordList | null): UnknownWordList | null {
  if (!list) {
    return null;
  }
  return {
    id: "unknown-default",
    name: "Unknown Words",
    revision: list.revision,
    words: Array.isArray(list.words) ? list.words.map((word) => ({ ...word })) : [],
    phrases: Array.isArray(list.phrases) ? list.phrases.map((phrase) => ({ ...phrase })) : []
  };
}

function csvWordListValues(text: string): string[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && (quoted || !cell)) {
      if (quoted && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (char === "," || char === "\n" || char === "\r")) {
      row.push(cell);
      cell = "";
      if (char !== ",") {
        rows.push(row);
        row = [];
        if (char === "\r" && text[index + 1] === "\n") {
          index += 1;
        }
      }
    } else {
      cell += char;
    }
  }
  if (row.length || cell) {
    rows.push([...row, cell]);
  }
  const entryHeaders = new Set(["word", "term", "phrase"]);
  const header = rows[0]?.findIndex((value) => entryHeaders.has(normalizeWord(value))) ?? -1;
  return header >= 0
    ? rows.slice(1).map((values) => values[header] ?? "")
    : rows.map((values) => values[0]);
}

function normalizePendingWordbookSyncItem(
  value: unknown,
  now: number
): PendingWordbookSyncItem | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const surface = typeof value.surface === "string" ? value.surface.trim() : "";
  const canonical = normalizeWord(typeof value.canonical === "string" ? value.canonical : surface);
  if (
    !id ||
    !surface ||
    (!isValidWordSurface(canonical) && !isValidPhraseSurface(canonical))
  ) {
    return null;
  }
  const createdAt = validIsoTimestamp(value.createdAt) ?? new Date(now).toISOString();
  const updatedAt = validIsoTimestamp(value.updatedAt) ?? createdAt;
  const phase: PendingWordbookSyncPhase = value.phase === "uploaded" ? "uploaded" : "pending";
  const remoteCanonical = boundedOptionalString(value.remoteCanonical, 512);
  return {
    id,
    ownerIdentity: optionalOwnerIdentity(value.ownerIdentity),
    surface,
    canonical,
    retainLocal: value.retainLocal === true,
    ...optionalPendingSourceFields(value),
    createdAt,
    updatedAt,
    phase,
    ...(phase === "uploaded" && remoteCanonical
      ? { remoteCanonical: normalizeWord(remoteCanonical) }
      : {}),
    attemptCount: finiteNonNegativeInteger(value.attemptCount, 0),
    nextAttemptAt: finiteNonNegativeNumber(value.nextAttemptAt, now),
    ...(boundedOptionalString(value.lastErrorCategory, 64)
      ? { lastErrorCategory: boundedOptionalString(value.lastErrorCategory, 64) }
      : {}),
    ...(boundedOptionalString(value.lastErrorMessage, 512)
      ? { lastErrorMessage: boundedOptionalString(value.lastErrorMessage, 512) }
      : {})
  };
}

function optionalPendingSourceFields(
  value: {
    sourceId?: unknown;
    sourceTitle?: unknown;
    contextSentence?: unknown;
  },
  fallback?: PendingWordbookSyncItem
): Pick<PendingWordbookSyncItem, "sourceId" | "sourceTitle" | "contextSentence"> {
  const sourceId = boundedOptionalString(value.sourceId, 4096) ?? fallback?.sourceId;
  const sourceTitle = boundedOptionalString(value.sourceTitle, 512) ?? fallback?.sourceTitle;
  const contextSentence = boundedOptionalString(value.contextSentence, 4000) ?? fallback?.contextSentence;
  return {
    ...(sourceId ? { sourceId } : {}),
    ...(sourceTitle ? { sourceTitle } : {}),
    ...(contextSentence ? { contextSentence } : {})
  };
}

function pendingWordbookSyncQueueWithItems(
  items: PendingWordbookSyncItem[],
  now: number
): PendingWordbookSyncQueue {
  return {
    schemaVersion: PENDING_WORDBOOK_SYNC_SCHEMA_VERSION,
    revision: revisionFor("pending-sync", new Date(now).toISOString()),
    items: [...items].sort(comparePendingWordbookSyncItems)
  };
}

function pendingWordbookSyncItemKey(ownerIdentity: string | null, canonical: string): string {
  return `${ownerIdentity ?? "anonymous"}\u0000${canonical}`;
}

function comparePendingWordbookSyncItems(
  left: PendingWordbookSyncItem,
  right: PendingWordbookSyncItem
): number {
  return Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id.localeCompare(right.id);
}

function withoutPendingWordbookSyncError(
  item: PendingWordbookSyncItem
): PendingWordbookSyncItem {
  const next = { ...item };
  delete next.lastErrorCategory;
  delete next.lastErrorMessage;
  return next;
}

function optionalOwnerIdentity(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function boundedOptionalString(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, maxLength)
    : undefined;
}

function validIsoTimestamp(value: unknown): string | undefined {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function earliestIsoTimestamp(left: string | undefined, right: string): string {
  if (!left) {
    return right;
  }
  return Date.parse(left) <= Date.parse(right) ? left : right;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function finitePositiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function finiteNonNegativeNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function finiteNonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
