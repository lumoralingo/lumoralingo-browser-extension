import {
  createEmptyPendingWordbookSyncQueue,
  createEmptyUnknownWordList,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  mergeWordbooks,
  normalizePendingWordbookSyncQueue,
  normalizeWord,
  parseWordListText
} from "../../local-wordbook.js";
import { hashString, trimTrailingSlash } from "../values.js";

export const LOCAL_OPAQUE_WORDBOOK_KEY = "local";
export const PENDING_WORDBOOK_SYNC_STORAGE_KEY = "pendingWordbookSyncQueueV1";
const LOCAL_WORDLIST_STORAGE_KEYS = [
  "importedWordList",
  "unknownWordList",
  "wordbookRevision",
  PENDING_WORDBOOK_SYNC_STORAGE_KEY
];

export function createLocalWordbookService(options) {
  const { broadcastEffectiveHighlightStateUpdate } = options;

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
    const update = await broadcastEffectiveHighlightStateUpdate("local-import");
    return {
      ok: true,
      opaqueWordbookKey: update.opaqueWordbookKey,
      importedCount: parsed.importedCount,
      ignoredCount: parsed.ignoredCount,
      duplicateCount: parsed.duplicateCount,
      revision: parsed.list.revision
    };
  }

  async function getWordListStatus() {
    const localState = await getLocalWordbookState();
    const imported = localState.importedWordList;
    const unknown = localState.unknownWordList ?? createEmptyUnknownWordList();
    return {
      ok: true,
      opaqueWordbookKey: LOCAL_OPAQUE_WORDBOOK_KEY,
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
        phraseCount: unknown.phrases?.length ?? 0,
        entryCount: unknown.words.length + (unknown.phrases?.length ?? 0),
        updatedAt: latestWordAddedAt(unknown)
      },
      sync: pendingSyncStatus(localState.pendingWordbookSyncQueue),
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
    return { ok: false, error: `Unsupported export format: ${format}` };
  }

  async function clearUnknownWords() {
    const list = createEmptyUnknownWordList();
    await chrome.storage.local.set({
      unknownWordList: list,
      wordbookRevision: list.revision,
      [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: createEmptyPendingWordbookSyncQueue()
    });
    const update = await broadcastEffectiveHighlightStateUpdate("local-clear");
    return {
      ok: true,
      opaqueWordbookKey: update.opaqueWordbookKey,
      revision: list.revision
    };
  }

  async function getLocalWordbookState() {
    const stored = await chrome.storage.local.get(LOCAL_WORDLIST_STORAGE_KEYS);
    return {
      importedWordList: isLocalWordList(stored.importedWordList) ? stored.importedWordList : null,
      unknownWordList: isLocalWordList(stored.unknownWordList) ? stored.unknownWordList : null,
      pendingWordbookSyncQueue: normalizePendingWordbookSyncQueue(
        stored[PENDING_WORDBOOK_SYNC_STORAGE_KEY]
      ).queue,
      wordbookRevision: typeof stored.wordbookRevision === "string" ? stored.wordbookRevision : undefined
    };
  }

  function buildLocalWordbook(localState) {
    return mergeWordbooks({
      importedWordList: localState.importedWordList,
      unknownWordList: localState.unknownWordList,
      revision: localState.wordbookRevision
    });
  }

  function buildPendingLocalWordbook(localState, ownerIdentity) {
    const pendingItems = localState.pendingWordbookSyncQueue?.items?.filter((item) =>
      item.ownerIdentity === null || item.ownerIdentity === ownerIdentity
    ) ?? [];
    const pendingCanonicals = new Set(pendingItems.map((item) => item.canonical));
    if (pendingCanonicals.size === 0) {
      return mergeWordbooks({ revision: localState.pendingWordbookSyncQueue?.revision });
    }
    const unknown = localState.unknownWordList ?? createEmptyUnknownWordList();
    return mergeWordbooks({
      unknownWordList: {
        ...unknown,
        words: (unknown.words ?? []).filter((entry) => pendingCanonicals.has(entry.canonical)),
        phrases: (unknown.phrases ?? []).filter((entry) => pendingCanonicals.has(entry.canonical))
      },
      revision: localState.pendingWordbookSyncQueue?.revision
    });
  }

  function mergePendingLocalWordbook(remoteWordbook, localState, ownerIdentity) {
    const pending = buildPendingLocalWordbook(localState, ownerIdentity);
    if (!localWordbookHasEntries(pending)) {
      return remoteWordbook;
    }
    const pendingCanonicals = new Set(
      [...pending.words, ...pending.phrases].map((entry) => normalizeWord(entry.canonical ?? entry.surface))
    );
    const words = (remoteWordbook?.words ?? []).filter(
      (entry) => !pendingCanonicals.has(wordbookEntryCanonical(entry))
    );
    const phrases = (remoteWordbook?.phrases ?? []).filter(
      (entry) => !pendingCanonicals.has(wordbookEntryCanonical(entry))
    );
    const masteredWords = (remoteWordbook?.mastered?.words ?? []).filter(
      (entry) => !pendingCanonicals.has(normalizeWord(entry))
    );
    const masteredPhrases = (remoteWordbook?.mastered?.phrases ?? []).filter(
      (entry) => !pendingCanonicals.has(normalizeWord(entry))
    );
    return {
      ...remoteWordbook,
      revision: `${remoteWordbook?.revision ?? "remote"}|${pending.revision}`,
      words: [...words, ...pending.words],
      phrases: [...phrases, ...pending.phrases],
      mastered: {
        words: masteredWords,
        phrases: masteredPhrases
      }
    };
  }

  function localWordbookHasEntries(wordbook) {
    return (wordbook?.words?.length ?? 0) > 0 || (wordbook?.phrases?.length ?? 0) > 0;
  }

  return Object.freeze({
    buildLocalWordbook,
    buildPendingLocalWordbook,
    clearUnknownWords,
    exportUnknownWords,
    getLocalWordbookState,
    getWordListStatus,
    importWordList,
    localWordbookHasEntries,
    mergePendingLocalWordbook,
    mockBackendOpaqueWordbookKey
  });
}

function pendingSyncStatus(queue) {
  const items = Array.isArray(queue?.items) ? queue.items : [];
  const pendingUploadCount = items.filter((item) => item.phase === "pending").length;
  const awaitingConfirmationCount = items.filter((item) => item.phase === "uploaded").length;
  const nextAttemptAt = items.length > 0
    ? Math.min(...items.map((item) => Number(item.nextAttemptAt) || 0))
    : null;
  const latestError = [...items]
    .filter((item) => item.lastErrorMessage)
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  return {
    pendingCount: items.length,
    pendingUploadCount,
    awaitingConfirmationCount,
    nextAttemptAt,
    lastErrorCategory: latestError?.lastErrorCategory ?? null,
    lastErrorMessage: latestError?.lastErrorMessage ?? null
  };
}

function wordbookEntryCanonical(entry) {
  return normalizeWord(typeof entry === "string" ? entry : entry?.canonical ?? entry?.surface ?? "");
}

function mockBackendOpaqueWordbookKey(config) {
  return `mock-backend:${hashString(trimTrailingSlash(config.backendBaseUrl ?? ""))}`;
}

function readWordListFormat(message) {
  const explicit = String(message.format ?? "").toLocaleLowerCase("en-US");
  if (explicit === "txt" || explicit === "csv") {
    return explicit;
  }
  const fileName = String(message.fileName ?? "").toLocaleLowerCase("en-US");
  return fileName.endsWith(".csv") ? "csv" : "txt";
}

function latestWordAddedAt(list) {
  const timestamps = [...(list.words ?? []), ...(list.phrases ?? [])]
    .map((entry) => entry.addedAt)
    .filter(Boolean)
    .sort();
  return timestamps.at(-1) ?? list.createdAt ?? null;
}

function isLocalWordList(value) {
  return Boolean(value && typeof value === "object" && Array.isArray(value.words));
}
