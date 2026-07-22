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
}

export interface UnknownWordList {
  id: "unknown-default";
  name: "Unknown Words";
  revision: string;
  words: LocalWordEntry[];
  phrases?: LocalWordEntry[];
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
export const LOOKUP_CACHE_SCHEMA_VERSION = 2;
export const LOOKUP_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const LOOKUP_CACHE_MAX_ENTRIES = 500;

const WORD_RE = /^[A-Za-z]+(?:['’\-][A-Za-z]+)*$/;
const LOOKUP_CACHE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function createEmptyLookupCacheStore<T = unknown>(): LookupCacheStore<T> {
  return {
    schemaVersion: LOOKUP_CACHE_SCHEMA_VERSION,
    entries: {}
  };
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
  let ignoredCount = 0;
  let duplicateCount = 0;

  const rows = String(input.text)
    .split(/\r?\n/)
    .map((line) => parseInputLine(line, input.format));

  for (let index = 0; index < rows.length; index += 1) {
    const surface = rows[index].trim();
    if (!surface) {
      continue;
    }
    if (input.format === "csv" && index === 0 && normalizeWord(surface) === "word") {
      continue;
    }
    if (!isValidWordSurface(surface)) {
      ignoredCount += 1;
      continue;
    }

    const canonical = normalizeWord(surface);
    if (seen.has(canonical)) {
      duplicateCount += 1;
      continue;
    }

    seen.add(canonical);
    words.push(createLocalWordEntry({ surface, canonical, source: "imported", now }));
  }

  const revision = revisionFor("imported", now);
  const list: ImportedWordList = {
    id: "imported-default",
    name: input.name?.trim() || "Imported Word List",
    importedAt: now,
    revision,
    words
  };

  return {
    list,
    importedCount: words.length,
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

function parseInputLine(line: string, format: WordListFormat): string {
  if (format === "txt") {
    return line;
  }
  return readFirstCsvCell(line);
}

function readFirstCsvCell(line: string): string {
  const value = String(line);
  if (!value.startsWith('"')) {
    return value.split(",")[0] ?? "";
  }

  let cell = "";
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index];
    if (char === '"' && value[index + 1] === '"') {
      cell += '"';
      index += 1;
      continue;
    }
    if (char === '"') {
      return cell;
    }
    cell += char;
  }
  return cell;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function finitePositiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function finiteNonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
