import { describe, expect, test } from "vitest";
import {
  addUnknownWordToList,
  createEmptyLookupCacheStore,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  LOOKUP_CACHE_MAX_ENTRIES,
  LOOKUP_CACHE_SCHEMA_VERSION,
  LOOKUP_CACHE_TTL_MS,
  mergeWordbooks,
  normalizeLookupCacheStore,
  putLookupCacheEntry,
  parseWordListText
} from "../../packages/local-wordbook/src/index.js";

const NOW = "2026-06-26T10:00:00.000Z";

describe("local wordbook parser", () => {
  test("parses txt as one word per line with canonical dedupe", () => {
    const result = parseWordListText({
      text: " Resilient \ncontext\nresilient\nbad-token!\n\ncan't\n",
      format: "txt",
      name: "words.txt",
      now: NOW
    });

    expect(result.importedCount).toBe(3);
    expect(result.ignoredCount).toBe(1);
    expect(result.duplicateCount).toBe(1);
    expect(result.list).toMatchObject({
      id: "imported-default",
      name: "words.txt",
      importedAt: NOW,
      revision: `imported-${NOW}`
    });
    expect(result.list.words.map((word) => [word.surface, word.canonical, word.source])).toEqual([
      ["Resilient", "resilient", "imported"],
      ["context", "context", "imported"],
      ["can't", "can't", "imported"]
    ]);
  });

  test("parses csv first column and skips a word header", () => {
    const result = parseWordListText({
      text: 'word,notes\nStudy,verb\n"context",ignored\n42\nstudy,duplicate\n',
      format: "csv",
      now: NOW
    });

    expect(result.importedCount).toBe(2);
    expect(result.ignoredCount).toBe(1);
    expect(result.duplicateCount).toBe(1);
    expect(result.list.words.map((word) => word.canonical)).toEqual(["study", "context"]);
  });
});

describe("local wordbook operations", () => {
  test("merges imported and unknown word lists with unknown entries winning duplicates", () => {
    const imported = parseWordListText({
      text: "resilient\ncontext\n",
      format: "txt",
      now: NOW
    }).list;
    const { list: unknown } = addUnknownWordToList({
      surface: "Context",
      definition: lookupResult("context"),
      now: "2026-06-26T10:01:00.000Z"
    });

    const wordbook = mergeWordbooks({ importedWordList: imported, unknownWordList: unknown });

    expect(wordbook.lang).toBe("en");
    expect(wordbook.revision).toBe("unknown-2026-06-26T10:01:00.000Z");
    expect(wordbook.words.map((word) => [word.canonical, word.source])).toEqual([
      ["resilient", "imported"],
      ["context", "unknown"]
    ]);
  });

  test("exports unknown words as txt and json with definitions", () => {
    const { list } = addUnknownWordToList({
      surface: "Resilient",
      definition: lookupResult("resilient"),
      now: NOW
    });

    expect(exportUnknownWordsTxt(list)).toBe("resilient");
    const exported = JSON.parse(exportUnknownWordsJson(list)) as {
      revision: string;
      words: Array<{ canonical: string; definition?: { source: string } }>;
    };
    expect(exported.revision).toBe(`unknown-${NOW}`);
    expect(exported.words).toEqual([
      expect.objectContaining({
        canonical: "resilient",
        definition: expect.objectContaining({ source: "free-dictionary-api" })
      })
    ]);
  });
});

describe("lookup cache lifecycle", () => {
  test("uses a versioned 24-hour store and clears legacy unversioned data", () => {
    expect(LOOKUP_CACHE_SCHEMA_VERSION).toBe(2);
    expect(LOOKUP_CACHE_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(LOOKUP_CACHE_MAX_ENTRIES).toBe(500);

    const normalized = normalizeLookupCacheStore({ legacy: lookupResult("legacy") }, { now: Date.parse(NOW) });

    expect(normalized.changed).toBe(true);
    expect(normalized.store).toEqual(createEmptyLookupCacheStore());
  });

  test("drops expired and malformed entries while retaining fresh results", () => {
    const now = Date.parse(NOW);
    const normalized = normalizeLookupCacheStore(
      {
        schemaVersion: LOOKUP_CACHE_SCHEMA_VERSION,
        entries: {
          fresh: { cachedAt: now - 999, result: lookupResult("fresh") },
          expired: { cachedAt: now - 1000, result: lookupResult("expired") },
          malformed: { cachedAt: "not-a-number", result: lookupResult("malformed") }
        }
      },
      { now, ttlMs: 1000 }
    );

    expect(normalized.changed).toBe(true);
    expect(Object.keys(normalized.store.entries)).toEqual(["fresh"]);
  });

  test("keeps only the newest configured number of entries", () => {
    let store = createEmptyLookupCacheStore<ReturnType<typeof lookupResult>>();
    const policy = { ttlMs: 10_000, maxEntries: 2 };
    store = putLookupCacheEntry(store, "oldest", lookupResult("oldest"), { ...policy, now: 1000 });
    store = putLookupCacheEntry(store, "middle", lookupResult("middle"), { ...policy, now: 2000 });
    store = putLookupCacheEntry(store, "newest", lookupResult("newest"), { ...policy, now: 3000 });

    expect(Object.keys(store.entries)).toEqual(["newest", "middle"]);

    store = putLookupCacheEntry(store, "middle", lookupResult("middle-refreshed"), { ...policy, now: 4000 });
    expect(Object.keys(store.entries)).toEqual(["middle", "newest"]);
    expect(store.entries.middle.result.word).toBe("middle-refreshed");
  });
});

function lookupResult(word: string) {
  return {
    word,
    phonetic: "/fixture/",
    definitions: [{ pos: "adjective", meaning: `definition for ${word}` }],
    examples: [`${word} example.`],
    source: "free-dictionary-api",
    fetchedAt: NOW
  };
}
