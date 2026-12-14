import {
  canonicalizeText, DEFAULT_LEARNING_LANGUAGE, isLearningLanguage,
  resolveContentLanguage, resolveLanguageContext, type ItemType, type LearningLanguage
} from "@lumoralingo/language-core";
import { isVocabularyLogRequest, type VocabularyLogRequest } from "@lumoralingo/language-core/contracts";
import { lexicalSelection } from "./lexical.js";

export { DEFAULT_LEARNING_LANGUAGE, lexicalSelection };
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
  learningLanguage: LearningLanguage;
  ownerIdentity: string | null;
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
  learningLanguage: LearningLanguage;
  contentLanguage: string;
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
  learningLanguage: LearningLanguage;
  contentLanguage: string;
  itemType: ItemType;
  submission: Readonly<VocabularyLogRequest>;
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
  lang: LearningLanguage;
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
export const PENDING_WORDBOOK_SYNC_SCHEMA_VERSION = 2;
export const PENDING_WORDBOOK_SYNC_INITIAL_RETRY_MS = 30 * 1000;
export const PENDING_WORDBOOK_SYNC_MAX_RETRY_MS = 6 * 60 * 60 * 1000;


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
  // Absence is the only new-store case. Never repair by filtering or inferring ownership.
  if (value === undefined) {
    return { queue: createEmptyPendingWordbookSyncQueue(new Date(now).toISOString()), changed: true };
  }
  if (!isRecord(value) || value.schemaVersion !== PENDING_WORDBOOK_SYNC_SCHEMA_VERSION ||
      !Array.isArray(value.items) || typeof value.revision !== "string" || !value.revision) {
    throw new Error("Unsupported or damaged wordbook sync queue. Original data retained.");
  }
  const ids = new Set<string>();
  const items = value.items.map((item: unknown) => {
    if (!validPendingItem(item) || ids.has(item.id)) {
      throw new Error("Damaged or ambiguous wordbook operation. Original data retained.");
    }
    ids.add(item.id);
    return item;
  });
  return { queue: { schemaVersion: value.schemaVersion, revision: value.revision, items }, changed: false };
}

export function enqueuePendingWordbookSync(
  value: unknown,
  input: {
    id: string;
    ownerIdentity?: string | null;
    surface: string;
    learningLanguage: LearningLanguage;
    contentLanguage: string;
    contentRevision?: string;
    retainLocal?: boolean;
    sourceId?: string | null;
    sourceTitle?: string | null;
    contextSentence?: string | null;
    now?: number;
  }
): { queue: PendingWordbookSyncQueue; item: PendingWordbookSyncItem; added: boolean } {
  const now = finiteNonNegativeNumber(input.now, Date.now());
  const nowIso = new Date(now).toISOString();
  const { id, surface, learningLanguage, contentLanguage } = input;
  const identity = lexicalSelection(surface, learningLanguage);
  if (!identity) throw new Error("Invalid lexical selection.");
  const ownerIdentity = input.ownerIdentity ?? null;
  const { canonicalText: canonical, itemType } = identity;
  const source = optionalPendingSourceFields(input);
  const submission: VocabularyLogRequest = {
    operation_id: id, word: surface, learning_language: learningLanguage, item_type: itemType,
    content_language: contentLanguage, source_type: "browser_extension",
    source_id: source.sourceId ?? null, source_title: source.sourceTitle ?? null,
    context_sentence: source.contextSentence ?? null, content_revision: input.contentRevision ?? null
  };
  const queue = normalizePendingWordbookSyncQueue(value, now).queue;
  const item: PendingWordbookSyncItem = {
    id, ownerIdentity, surface, canonical, learningLanguage, contentLanguage, itemType,
    submission, retainLocal: Boolean(input.retainLocal), ...source, createdAt: nowIso,
    updatedAt: nowIso, phase: "pending", attemptCount: 0, nextAttemptAt: now
  };
  if (!validPendingItem(item)) throw new Error("Invalid wordbook sync operation.");
  const prior = queue.items.find((entry) => entry.id === id);
  if (prior && (ownerIdentity !== prior.ownerIdentity || !sameSubmission(prior.submission, submission))) {
    throw new Error("Conflicting wordbook operation id.");
  }
  const existing = prior ?? queue.items.find((entry) =>
    entry.ownerIdentity === ownerIdentity && entry.learningLanguage === learningLanguage &&
    entry.itemType === itemType && entry.canonical === canonical &&
    entry.contentLanguage === contentLanguage && entry.sourceId === source.sourceId &&
    entry.sourceTitle === source.sourceTitle &&
    entry.contextSentence === source.contextSentence && entry.submission.content_revision === submission.content_revision);
  if (existing) return { queue, item: existing, added: false };
  return { queue: pendingWordbookSyncQueueWithItems([...queue.items, item], now), item, added: true };
}

export function claimAnonymousPendingWordbookSyncItems(
  value: unknown,
  ownerIdentity: string,
  now = Date.now()
): { queue: PendingWordbookSyncQueue; claimedCount: number } {
  if (!validOwner(ownerIdentity)) throw new Error("Pending wordbook sync owner identity is required.");
  const queue = normalizePendingWordbookSyncQueue(value, now).queue;
  let claimedCount = 0;
  const items = queue.items.map((item) => {
    if (item.ownerIdentity !== null) return item;
    claimedCount++;
    return { ...item, ownerIdentity, updatedAt: nextTimestamp(item, now) };
  });
  return { queue: claimedCount ? pendingWordbookSyncQueueWithItems(items, now) : queue, claimedCount };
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
  input: { id: string; expectedUpdatedAt: string; ownerIdentity: string; remoteCanonical: string; now?: number }
): { queue: PendingWordbookSyncQueue; item: PendingWordbookSyncItem | null } {
  const now = finiteNonNegativeNumber(input.now, Date.now());
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  let updated: PendingWordbookSyncItem | null = null;
  const items = normalized.items.map((item) => {
    if (item.id !== input.id || item.updatedAt !== input.expectedUpdatedAt || item.phase !== "pending" ||
        item.ownerIdentity !== input.ownerIdentity || item.canonical !== input.remoteCanonical) {
      return item;
    }
    updated = {
      ...withoutPendingWordbookSyncError(item),
      phase: "uploaded",
      remoteCanonical: input.remoteCanonical,
      updatedAt: nextTimestamp(item, now),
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
      updatedAt: nextTimestamp(item, now),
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
  confirmed: Iterable<PendingWordbookSyncItem>,
  now = Date.now()
): { queue: PendingWordbookSyncQueue; removedCount: number } {
  const normalized = normalizePendingWordbookSyncQueue(value, now).queue;
  const expected = new Map(Array.from(confirmed, (item) => [item.id, item]));
  const items = normalized.items.filter((item) => {
    const match = expected.get(item.id);
    return !match || !item.ownerIdentity || item.phase !== "uploaded" || match.phase !== "uploaded" ||
      match.ownerIdentity !== item.ownerIdentity || match.updatedAt !== item.updatedAt ||
      match.learningLanguage !== item.learningLanguage || match.itemType !== item.itemType ||
      match.canonical !== item.canonical || !sameSubmission(match.submission, item.submission);
  });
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
  const { contentLanguage } = resolveContentLanguage({ text: values.join("\n") });
  const { learningLanguage } = resolveLanguageContext({ contentLanguage });
  if (!learningLanguage) throw new Error("Unsupported wordbook language.");
  for (const value of values) {
    const surface = value.trim();
    if (!surface) continue;
    const identity = lexicalSelection(surface, learningLanguage);
    if (!identity) {
      ignoredCount += 1;
      continue;
    }
    const { canonicalText: canonical, itemType } = identity;
    if (seen.has(canonical)) {
      duplicateCount += 1;
      continue;
    }

    seen.add(canonical);
    const entries = itemType === "phrase" ? phrases : words;
    entries.push(createLocalWordEntry({
      surface, canonical, source: "imported", now, kind: itemType, learningLanguage
    }));
  }

  const revision = revisionFor("imported", now);
  const list: ImportedWordList = {
    id: "imported-default",
    learningLanguage, contentLanguage,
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
  learningLanguage?: LearningLanguage;
  ownerIdentity?: string | null;
  list?: UnknownWordList | null;
  surface: string;
  definition?: CachedLookupResult;
  now?: string;
}): { list: UnknownWordList; entry: LocalWordEntry; added: boolean } {
  const now = input.now ?? new Date().toISOString();
  const surface = input.surface.trim();
  const { learningLanguage = DEFAULT_LEARNING_LANGUAGE, ownerIdentity = null } = input;
  const identity = lexicalSelection(surface, learningLanguage);
  if (!identity) throw new Error("Invalid lexical selection.");
  const { canonicalText: canonical, itemType: kind } = identity;
  const list = cloneUnknownWordList(input.list) ?? createEmptyUnknownWordList(now);
  const entries = kind === "phrase" ? list.phrases! : list.words;
  const existingIndex = entries.findIndex((word) => word.canonical === canonical &&
    word.learningLanguage === learningLanguage && word.ownerIdentity === ownerIdentity);
  const entry = createLocalWordEntry({
    surface,
    canonical,
    source: "unknown",
    ownerIdentity, learningLanguage,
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
  queue: PendingWordbookSyncQueue,
  learningLanguage = DEFAULT_LEARNING_LANGUAGE
): Set<string> {
  const queued = new Set<string>();
  const removable = new Set<string>();
  for (const item of queue.items) {
    if (item.learningLanguage !== learningLanguage) continue;
    const canonical = item.canonical;
    queued.add(canonical);
    queued.add(normalizeImportedWordbookEntry(item.canonical));
    if (isAnonymousPendingSave(item)) {
      removable.add(canonical);
    }
  }
  for (const entry of [...(list?.words ?? []), ...(list?.phrases ?? [])]) {
    if (entry?.source === "unknown" && entry.learningLanguage === learningLanguage && entry.ownerIdentity === null) {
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
  now = Date.now(),
  learningLanguage = DEFAULT_LEARNING_LANGUAGE
): { list: UnknownWordList | null; queue: PendingWordbookSyncQueue } {
  const canonical = normalizeImportedWordbookEntry(value);
  if (!canonical || !removableLocalWordCanonicals(list, queue, learningLanguage).has(canonical)) {
    return { list, queue };
  }

  const items = queue.items.filter((item) => item.learningLanguage !== learningLanguage ||
    item.canonical !== canonical || !isAnonymousPendingSave(item));
  let nextList = list;
  if (list) {
    const keepEntry = (entry: LocalWordEntry) => entry?.source !== "unknown" ||
      entry.ownerIdentity !== null || entry.learningLanguage !== learningLanguage || entry.canonical !== canonical;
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
  learningLanguage?: LearningLanguage;
  importedWordList?: ImportedWordList | null;
  unknownWordList?: UnknownWordList | null;
  revision?: string;
}): Wordbook {
  const words = new Map<string, LocalWordEntry>();
  const phrases = new Map<string, LocalWordEntry>();

  const learningLanguage = input.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
  for (const list of [input.importedWordList, input.unknownWordList]) {
    for (const [target, entries] of [[words, list?.words], [phrases, list?.phrases]] as const) {
      for (const entry of entries ?? []) {
        if (entry.learningLanguage === learningLanguage && entry.highlight && entry.status === "learning") {
          target.set(entry.canonical, entry);
        }
      }
    }
  }

  const revision =
    input.revision ??
    input.unknownWordList?.revision ??
    input.importedWordList?.revision ??
    revisionFor("local", new Date().toISOString());

  return {
    revision,
    lang: learningLanguage,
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
        learningLanguage: word.learningLanguage,
        itemType: word.kind,
        surface: word.surface,
        canonical: word.canonical,
        definition: word.definition,
        source: word.source,
        addedAt: word.addedAt
      })),
      phrases: (safeList.phrases ?? []).map((phrase) => ({
        learningLanguage: phrase.learningLanguage,
        itemType: phrase.kind,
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
  return canonicalizeText(String(value ?? ""));
}

export const normalizeImportedWordbookEntry = normalizeWord;

export function isValidWordSurface(value: string): boolean {
  return lexicalSelection(value)?.itemType === "word";
}

export function isValidPhraseSurface(value: string): boolean {
  return lexicalSelection(value)?.itemType === "phrase";
}

export function revisionFor(prefix: string, now: string): string {
  return `${prefix}-${now}`;
}

function createLocalWordEntry(input: {
  learningLanguage: LearningLanguage;
  ownerIdentity?: string | null;
  surface: string;
  canonical: string;
  source: LocalWordSource;
  now: string;
  kind?: "word" | "phrase";
  definition?: CachedLookupResult;
}): LocalWordEntry {
  return {
    id: `${input.source}:${input.learningLanguage}:${input.kind}:${input.canonical}`,
    learningLanguage: input.learningLanguage,
    ownerIdentity: input.ownerIdentity ?? null,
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

function sameSubmission(left: Readonly<VocabularyLogRequest>, right: Readonly<VocabularyLogRequest>) {
  // The wire payload has scalar fields. Storage may reorder them across worker restarts.
  return Object.keys(left).length === Object.keys(right).length &&
    (Object.keys(left) as Array<keyof VocabularyLogRequest>).every((key) => left[key] === right[key]);
}

function validOwner(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const owner = JSON.parse(value);
    return JSON.stringify(owner) === value && Array.isArray(owner) && owner.length === 2 && typeof owner[0] === "string" &&
      new URL(owner[0]).origin === owner[0] && typeof owner[1] === "string" && !!owner[1].trim();
  } catch {
    return false;
  }
}

function nextTimestamp(item: PendingWordbookSyncItem, now: number): string {
  return new Date(Math.max(now, Date.parse(item.updatedAt) + 1)).toISOString();
}

function validPendingItem(value: unknown): value is PendingWordbookSyncItem {
  if (!isRecord(value) || !isLearningLanguage(value.learningLanguage) ||
      typeof value.surface !== "string" || typeof value.contentLanguage !== "string" ||
      typeof value.id !== "string" || !/^[a-zA-Z0-9:_-]{1,200}$/.test(value.id) ||
      !(value.ownerIdentity === null || validOwner(value.ownerIdentity)) ||
      !validIsoTimestamp(value.createdAt) || !validIsoTimestamp(value.updatedAt) ||
      Date.parse(value.updatedAt as string) < Date.parse(value.createdAt as string) ||
      (value.lastErrorMessage !== undefined && typeof value.lastErrorMessage !== "string") ||
      (value.lastErrorCategory !== undefined && typeof value.lastErrorCategory !== "string") ||
      typeof value.retainLocal !== "boolean" || !Number.isSafeInteger(value.attemptCount) ||
      Number(value.attemptCount) < 0 || !Number.isFinite(value.nextAttemptAt) || Number(value.nextAttemptAt) < 0 ||
      !isVocabularyLogRequest(value.submission)) return false;
  const { submission } = value;
  const context = resolveLanguageContext({ contentLanguage: value.contentLanguage, defaultLanguage: value.learningLanguage });
  const identity = lexicalSelection(value.surface, value.learningLanguage);
  return context.contentLanguage === value.contentLanguage && context.learningLanguage === value.learningLanguage &&
    !!identity && identity.itemType === value.itemType && identity.canonicalText === value.canonical &&
    submission.operation_id === value.id && submission.word === value.surface &&
    submission.learning_language === value.learningLanguage && submission.content_language === value.contentLanguage &&
    submission.item_type === value.itemType && submission.source_type === "browser_extension" &&
    submission.source_id === (value.sourceId ?? null) && submission.source_title === (value.sourceTitle ?? null) &&
    submission.context_sentence === (value.contextSentence ?? null) &&
    ((value.phase === "pending" && value.remoteCanonical === undefined) ||
      (value.phase === "uploaded" && value.ownerIdentity !== null && value.remoteCanonical === value.canonical));
}

function optionalPendingSourceFields(
  value: {
    sourceId?: unknown;
    sourceTitle?: unknown;
    contextSentence?: unknown;
  }
): Pick<PendingWordbookSyncItem, "sourceId" | "sourceTitle" | "contextSentence"> {
  const sourceId = typeof value.sourceId === "string" ? value.sourceId.trim() : undefined;
  const sourceTitle = boundedOptionalString(value.sourceTitle, 512);
  const contextSentence = typeof value.contextSentence === "string" ? value.contextSentence.trim() : undefined;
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
