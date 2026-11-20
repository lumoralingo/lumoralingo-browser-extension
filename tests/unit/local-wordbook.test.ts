import { describe, expect, test } from "vitest";
import {
  addUnknownWordToList,
  claimAnonymousPendingWordbookSyncItems,
  createEmptyLookupCacheStore,
  createEmptyPendingWordbookSyncQueue,
  enqueuePendingWordbookSync,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  LOOKUP_CACHE_MAX_ENTRIES,
  LOOKUP_CACHE_SCHEMA_VERSION,
  LOOKUP_CACHE_TTL_MS,
  markPendingWordbookSyncFailed,
  markPendingWordbookSyncUploaded,
  mergeWordbooks,
  normalizeLookupCacheStore,
  normalizePendingWordbookSyncQueue,
  pendingWordbookSyncItemsForOwner,
  PENDING_WORDBOOK_SYNC_INITIAL_RETRY_MS,
  putLookupCacheEntry,
  removableLocalWordCanonicals,
  removeConfirmedPendingWordbookSyncItems,
  removeLocallySavedWord,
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

describe("pending wordbook synchronization", () => {
  const now = Date.parse(NOW);
  const ownerA = '["https://api.example.test","user-a"]';
  const ownerB = '["https://api.example.test","user-b"]';

  test("queues signed-out additions and lets the first signed-in account claim them", () => {
    const queued = enqueuePendingWordbookSync(createEmptyPendingWordbookSyncQueue(NOW), {
      id: "sync-1",
      surface: "Resilient",
      sourceId: "https://example.test/article",
      sourceTitle: "Example article",
      contextSentence: "A resilient system keeps local work.",
      now
    });

    expect(queued.item).toMatchObject({
      ownerIdentity: null,
      canonical: "resilient",
      phase: "pending",
      attemptCount: 0,
      nextAttemptAt: now
    });
    expect(pendingWordbookSyncItemsForOwner(queued.queue, ownerA)).toHaveLength(1);

    const claimed = claimAnonymousPendingWordbookSyncItems(queued.queue, ownerA, now + 1);
    expect(claimed.claimedCount).toBe(1);
    expect(pendingWordbookSyncItemsForOwner(claimed.queue, ownerA)).toHaveLength(1);
    expect(pendingWordbookSyncItemsForOwner(claimed.queue, ownerB)).toHaveLength(0);
  });

  test("removes an unqueued local word and an anonymous phrase with a different lookup headword", () => {
    const { list: olderList } = addUnknownWordToList({ surface: "Resilient", now: NOW });
    const { list } = addUnknownWordToList({ list: olderList, surface: "Take Care", now: NOW });
    const queued = enqueuePendingWordbookSync(null, {
      id: "anonymous",
      surface: "Take Care",
      canonical: "care",
      now
    });
    expect([...removableLocalWordCanonicals(list, queued.queue)].sort()).toEqual(["resilient", "take care"]);

    const phraseRemoved = removeLocallySavedWord(list, queued.queue, "take care", now + 1);
    expect(phraseRemoved.queue.items).toEqual([]);
    expect(phraseRemoved.list?.phrases).toEqual([]);
    expect(phraseRemoved.list?.words).toEqual(olderList.words);

    const wordRemoved = removeLocallySavedWord(phraseRemoved.list, phraseRemoved.queue, "resilient", now + 2);
    expect(wordRemoved.list?.words).toEqual([]);
    const imported = parseWordListText({ text: "Resilient\nTake Care", format: "txt", now: NOW }).list;
    const wordbook = mergeWordbooks({ importedWordList: imported, unknownWordList: wordRemoved.list });
    expect(wordbook.words.map((entry) => entry.canonical)).toEqual(["resilient"]);
    expect(wordbook.phrases.map((entry) => entry.canonical)).toEqual(["take care"]);
  });

  test("cancelling an anonymous save preserves an account's pending item and local copy", () => {
    const { list } = addUnknownWordToList({ surface: "Context", now: NOW });
    const owned = enqueuePendingWordbookSync(null, { id: "owned", ownerIdentity: ownerA, surface: "Context", now });
    const guest = enqueuePendingWordbookSync(owned.queue, { id: "guest", surface: "context", now });

    expect(removableLocalWordCanonicals(list, guest.queue).has("context")).toBe(true);
    const removed = removeLocallySavedWord(list, guest.queue, "context", now + 1);
    expect(removed.queue.items).toEqual([owned.item]);
    expect(removed.list).toEqual(list);
    expect(removableLocalWordCanonicals(removed.list, removed.queue).has("context")).toBe(false);
    expect(removeLocallySavedWord(removed.list, removed.queue, "context", now + 2)).toEqual(removed);
  });

  test("backs off failures and removes only uploaded items after snapshot confirmation", () => {
    const queued = enqueuePendingWordbookSync(null, {
      id: "sync-2",
      ownerIdentity: ownerA,
      surface: "Context",
      now
    });
    const failed = markPendingWordbookSyncFailed(queued.queue, {
      id: queued.item.id,
      expectedUpdatedAt: queued.item.updatedAt,
      category: "network",
      message: "Backend unavailable",
      now: now + 10
    });

    expect(failed.item).toMatchObject({
      phase: "pending",
      attemptCount: 1,
      nextAttemptAt: now + 10 + PENDING_WORDBOOK_SYNC_INITIAL_RETRY_MS,
      lastErrorCategory: "network"
    });
    expect(pendingWordbookSyncItemsForOwner(failed.queue, ownerA, {
      now: now + 11,
      dueOnly: true
    })).toHaveLength(0);

    const uploaded = markPendingWordbookSyncUploaded(failed.queue, {
      id: failed.item!.id,
      expectedUpdatedAt: failed.item!.updatedAt,
      remoteCanonical: "context",
      now: now + 20
    });
    expect(uploaded.item).toMatchObject({
      phase: "uploaded",
      remoteCanonical: "context"
    });
    expect(uploaded.item).not.toHaveProperty("lastErrorMessage");

    const removed = removeConfirmedPendingWordbookSyncItems(uploaded.queue, [uploaded.item!.id], now + 30);
    expect(removed.removedCount).toBe(1);
    expect(removed.queue.items).toEqual([]);
  });

  test("normalizes malformed queue data without leaking it into synchronization", () => {
    const normalized = normalizePendingWordbookSyncQueue({
      schemaVersion: 1,
      revision: "pending-test",
      items: [
        { id: "", surface: "invalid" },
        {
          id: "sync-valid",
          ownerIdentity: ownerA,
          surface: "Study",
          canonical: "STUDY",
          createdAt: NOW,
          updatedAt: NOW,
          phase: "pending",
          attemptCount: 0,
          nextAttemptAt: now
        }
      ]
    }, now);

    expect(normalized.changed).toBe(true);
    expect(normalized.queue.items).toHaveLength(1);
    expect(normalized.queue.items[0].canonical).toBe("study");
  });
});

describe("lookup cache lifecycle", () => {
  test("uses a versioned 24-hour store and clears legacy unversioned data", () => {
    expect(LOOKUP_CACHE_SCHEMA_VERSION).toBe(3);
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
