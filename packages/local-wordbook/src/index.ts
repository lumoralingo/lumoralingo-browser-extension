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
}

export interface Wordbook {
  revision: string;
  lang: "en";
  words: LocalWordEntry[];
}

export interface ParseWordListResult {
  list: ImportedWordList;
  importedCount: number;
  ignoredCount: number;
  duplicateCount: number;
}

export type WordListFormat = "txt" | "csv";

export const LOCAL_WORDBOOK_ID = "local-wordbook";

const WORD_RE = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;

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
    words: []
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
  if (!isValidWordSurface(surface)) {
    throw new Error(`Invalid word: ${input.surface}`);
  }

  const canonical = normalizeWord(surface);
  const list = cloneUnknownWordList(input.list) ?? createEmptyUnknownWordList(now);
  const existingIndex = list.words.findIndex((word) => word.canonical === canonical);
  const entry = createLocalWordEntry({
    surface,
    canonical,
    source: "unknown",
    now,
    definition: input.definition
  });

  if (existingIndex >= 0) {
    const existing = list.words[existingIndex];
    const updated = {
      ...existing,
      surface: existing.surface || surface,
      definition: input.definition ?? existing.definition
    };
    list.words[existingIndex] = updated;
    list.revision = revisionFor("unknown", now);
    return { list, entry: updated, added: false };
  }

  list.words.push(entry);
  list.revision = revisionFor("unknown", now);
  return { list, entry, added: true };
}

export function mergeWordbooks(input: {
  importedWordList?: ImportedWordList | null;
  unknownWordList?: UnknownWordList | null;
  revision?: string;
}): Wordbook {
  const words = new Map<string, LocalWordEntry>();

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

  const revision =
    input.revision ??
    input.unknownWordList?.revision ??
    input.importedWordList?.revision ??
    revisionFor("local", new Date().toISOString());

  return {
    revision,
    lang: "en",
    words: Array.from(words.values())
  };
}

export function exportUnknownWordsTxt(list?: UnknownWordList | null): string {
  return (list?.words ?? []).map((word) => word.canonical).join("\n");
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
      }))
    },
    null,
    2
  );
}

export function normalizeWord(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

export function isValidWordSurface(value: string): boolean {
  return WORD_RE.test(value.trim());
}

export function revisionFor(prefix: string, now: string): string {
  return `${prefix}-${now}`;
}

function createLocalWordEntry(input: {
  surface: string;
  canonical: string;
  source: LocalWordSource;
  now: string;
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
    words: Array.isArray(list.words) ? list.words.map((word) => ({ ...word })) : []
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
