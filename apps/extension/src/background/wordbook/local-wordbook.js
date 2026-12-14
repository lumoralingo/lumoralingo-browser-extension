import {
  DEFAULT_LEARNING_LANGUAGE,
  createEmptyUnknownWordList,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  mergeWordbooks,
  normalizeImportedWordbookEntry,
  normalizePendingWordbookSyncQueue,
  parseWordListText,
  removableLocalWordCanonicals
} from "../../local-wordbook.js";
import { hashString, trimTrailingSlash } from "../values.js";

export const LOCAL_OPAQUE_WORDBOOK_KEY = "local";
// The slot is stable: changing its name would silently orphan a damaged or
// unsupported queue. The embedded schema version controls admission.
export const PENDING_WORDBOOK_SYNC_STORAGE_KEY = "pendingWordbookSyncQueueV1";
const LOCAL_WORDLIST_STORAGE_KEYS = [
  "importedWordList",
  "unknownWordList",
  "wordbookRevision",
  PENDING_WORDBOOK_SYNC_STORAGE_KEY
];

export function createLocalWordbookService(options) {
  const { broadcastEffectiveHighlightStateUpdate } = options;
  let importStorageQueue = Promise.resolve();

  function withImportStorageLock(operation) {
    const task = importStorageQueue.then(operation, operation);
    importStorageQueue = task.then(() => undefined, () => undefined);
    return task;
  }

  async function importWordList(message) {
    const fileName = String(message.fileName ?? "").trim();
    if (!/^.+\.(txt|csv)$/iu.test(fileName)) {
      return { ok: false, error: "Choose a named TXT or CSV wordbook." };
    }
    const parsed = parseWordListText({
      text: String(message.text ?? ""),
      format: fileName.toLowerCase().endsWith(".csv") ? "csv" : "txt",
      name: fileName
    });
    if (parsed.importedCount === 0) {
      return { ok: false, error: "The wordbook contains no usable words or phrases." };
    }
    const importedWordList = {
      ...parsed.list,
      revision: `${parsed.list.revision}-${crypto.randomUUID()}`,
      sync: { ownerIdentity: null, attemptCount: 0, nextAttemptAt: 0 }
    };
    await withImportStorageLock(async () => {
      const { importedWordList: previous } = await chrome.storage.local.get("importedWordList");
      if (previous?.sync?.ownerIdentity) throw new Error("Finish syncing the existing wordbook before replacing it.");
      await chrome.storage.local.set({ importedWordList, wordbookRevision: importedWordList.revision });
    });
    const update = await broadcastEffectiveHighlightStateUpdate("local-import", { learningLanguage: importedWordList.learningLanguage });
    return {
      ok: true,
      opaqueWordbookKey: update.opaqueWordbookKey,
      importedCount: parsed.importedCount,
      ignoredCount: parsed.ignoredCount,
      duplicateCount: parsed.duplicateCount,
      phraseCount: importedWordList.phrases.length,
      revision: importedWordList.revision
    };
  }

  async function updateWordbookImportSync(revision, update) {
    return withImportStorageLock(async () => {
      const { importedWordList } = await chrome.storage.local.get("importedWordList");
      if (importedWordList?.revision !== revision || !importedWordList.sync) {
        return null;
      }
      const sync = await update(importedWordList.sync);
      if (sync === undefined) {
        return null;
      }
      if (sync === importedWordList.sync) {
        return importedWordList;
      }
      const updated = { ...importedWordList, sync };
      await chrome.storage.local.set({ importedWordList: updated });
      return updated;
    });
  }

  async function getWordListStatus(ownerIdentity) {
    const localState = await getLocalWordbookState();
    const imported = localState.importedWordList;
    const pending = pendingWordbookImportForOwner(imported, ownerIdentity);
    const unknown = ownedEntries(localState.unknownWordList, ownerIdentity);
    return {
      ok: true,
      opaqueWordbookKey: LOCAL_OPAQUE_WORDBOOK_KEY,
      imported: imported
        ? {
            name: imported.name,
            importedAt: imported.importedAt,
            revision: imported.revision,
            wordCount: imported.words.length,
            phraseCount: imported.phrases?.length ?? 0
          }
        : null,
      importSync: pending ? { name: pending.name, failed: pending.sync.attemptCount > 0 } : null,
      unknown: {
        name: unknown.name,
        revision: unknown.revision,
        wordCount: unknown.words.length,
        phraseCount: unknown.phrases?.length ?? 0,
        entryCount: unknown.words.length + (unknown.phrases?.length ?? 0),
        updatedAt: latestWordAddedAt(unknown)
      },
      sync: pendingSyncStatus({
        items: localState.pendingWordbookSyncQueue.items.filter((item) =>
          item.ownerIdentity === null || item.ownerIdentity === ownerIdentity)
      }),
      wordbookRevision: localState.wordbookRevision ?? unknown.revision ?? imported?.revision ?? null
    };
  }

  async function exportUnknownWords(message, ownerIdentity) {
    const format = String(message.format ?? "txt").toLocaleLowerCase("en-US");
    const unknownWordList = ownedEntries((await getLocalWordbookState()).unknownWordList, ownerIdentity);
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

  async function clearUnknownWordStorage() {
    const { unknownWordList, pendingWordbookSyncQueue } = await getLocalWordbookState();
    const list = createEmptyUnknownWordList();
    const keep = (entry) => entry.ownerIdentity !== null;
    list.words = (unknownWordList?.words ?? []).filter(keep);
    list.phrases = (unknownWordList?.phrases ?? []).filter(keep);
    await chrome.storage.local.set({
      unknownWordList: list, wordbookRevision: list.revision,
      [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: {
        ...pendingWordbookSyncQueue, revision: list.revision, items: pendingWordbookSyncQueue.items.filter(keep)
      }
    });
    return list.revision;
  }

  async function getLocalWordbookState() {
    const stored = await chrome.storage.local.get(LOCAL_WORDLIST_STORAGE_KEYS);
    if (stored.unknownWordList != null && (!isLocalWordList(stored.unknownWordList) ||
        (stored.unknownWordList.phrases != null && !Array.isArray(stored.unknownWordList.phrases)))) {
      throw new Error("Damaged local word list. Original data retained.");
    }
    return {
      importedWordList: isLocalWordList(stored.importedWordList) ? stored.importedWordList : null,
      unknownWordList: isLocalWordList(stored.unknownWordList) ? stored.unknownWordList : null,
      pendingWordbookSyncQueue: normalizePendingWordbookSyncQueue(
        stored[PENDING_WORDBOOK_SYNC_STORAGE_KEY]
      ).queue,
      wordbookRevision: typeof stored.wordbookRevision === "string" ? stored.wordbookRevision : undefined
    };
  }

  async function listLocalHistory({ limit, offset, learningLanguage }) {
    const stored = await chrome.storage.local.get(["unknownWordList", PENDING_WORDBOOK_SYNC_STORAGE_KEY]);
    const list = isLocalWordList(stored.unknownWordList) ? stored.unknownWordList : null;
    const { queue } = normalizePendingWordbookSyncQueue(stored[PENDING_WORDBOOK_SYNC_STORAGE_KEY]);
    const visibleCanonicals = removableLocalWordCanonicals(list, queue, learningLanguage);
    const items = new Map();
    const queued = new Set();
    for (const item of queue.items) {
      if (item.learningLanguage === learningLanguage && item.ownerIdentity === null && item.phase === "pending") {
        queued.add(item.canonical);
        items.set(item.id, {
          id: `local:${item.id}`, learningLanguage, itemType: item.itemType, canonicalText: item.canonical,
          word: item.surface,
          sourceType: "browser_extension",
          sourceId: item.sourceId,
          sourceTitle: item.sourceTitle,
          contextSentence: item.contextSentence,
          createdAt: item.createdAt
        });
      }
    }
    for (const entry of [...(list?.words ?? []), ...(list?.phrases ?? [])]) {
      if (entry?.learningLanguage !== learningLanguage || entry.ownerIdentity !== null ||
          entry.source !== "unknown" || typeof entry.canonical !== "string" ||
          !Number.isFinite(Date.parse(entry.addedAt))) {
        continue;
      }
      const canonical = normalizeImportedWordbookEntry(entry.canonical);
      if (visibleCanonicals.has(canonical) && !queued.has(canonical)) {
        items.set(entry.id, {
          id: `local:${entry.id}`, learningLanguage, itemType: entry.kind, canonicalText: canonical,
          word: entry.surface || canonical,
          sourceType: "unknown",
          createdAt: entry.addedAt
        });
      }
    }
    const ordered = [...items.values()].sort((left, right) =>
      Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.id.localeCompare(right.id)
    );
    return {
      ok: true,
      opaqueWordbookKey: LOCAL_OPAQUE_WORDBOOK_KEY,
      items: ordered.slice(offset, offset + limit),
      hasMore: offset + limit < ordered.length,
      paginationMode: "offset"
    };
  }

  function ownedEntries(list, ownerIdentity) {
    const visible = (entry) => entry.ownerIdentity === null || entry.ownerIdentity === ownerIdentity;
    return {
      ...(list ?? createEmptyUnknownWordList()),
      words: (list?.words ?? []).filter(visible),
      phrases: (list?.phrases ?? []).filter(visible)
    };
  }

  function buildLocalWordbook(localState, learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
    return mergeWordbooks({
      learningLanguage, importedWordList: localState.importedWordList,
      unknownWordList: ownedEntries(localState.unknownWordList, null),
      revision: localState.wordbookRevision
    });
  }

  function buildPendingLocalWordbook(localState, ownerIdentity, learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
    const queue = localState.pendingWordbookSyncQueue;
    const unknown = ownedEntries(localState.unknownWordList, ownerIdentity);
    const visible = new Set(queue.items.filter((item) => item.learningLanguage === learningLanguage &&
      (item.ownerIdentity === null || item.ownerIdentity === ownerIdentity))
      .map((item) => JSON.stringify([item.ownerIdentity, item.itemType, item.canonical])));
    const pending = (entry) => visible.has(JSON.stringify([entry.ownerIdentity, entry.kind, entry.canonical]));
    return mergeWordbooks({
      learningLanguage,
      unknownWordList: { ...unknown, words: unknown.words.filter(pending), phrases: unknown.phrases.filter(pending) },
      revision: queue.revision
    });
  }

  function mergePendingLocalWordbook(remoteWordbook, localState, ownerIdentity,
      learningLanguage = remoteWordbook?.lang ?? DEFAULT_LEARNING_LANGUAGE) {
    const imported = localState.importedWordList?.learningLanguage === learningLanguage
      ? pendingWordbookImportForOwner(localState.importedWordList, ownerIdentity) : null;
    const base = remoteWordbook ?? { revision: "local", lang: learningLanguage, words: [], phrases: [] };
    const effective = imported ? {
      ...base,
      revision: `${base.revision}|${imported.revision}`,
      words: mergeImportedEntries(base.words, base.mastered?.words, imported.words),
      phrases: mergeImportedEntries(base.phrases, base.mastered?.phrases, imported.phrases)
    } : base;
    const pending = buildPendingLocalWordbook(localState, ownerIdentity, learningLanguage);
    if (!localWordbookHasEntries(pending)) {
      return effective;
    }
    return {
      ...effective,
      revision: `${effective.revision}|${pending.revision}`,
      words: mergeImportedEntries(effective.words, effective.mastered?.words, pending.words),
      phrases: mergeImportedEntries(effective.phrases, effective.mastered?.phrases, pending.phrases)
    };
  }

  function localWordbookHasEntries(wordbook) {
    return (wordbook?.words?.length ?? 0) > 0 || (wordbook?.phrases?.length ?? 0) > 0;
  }

  return Object.freeze({
    buildLocalWordbook,
    buildPendingLocalWordbook,
    clearUnknownWordStorage,
    exportUnknownWords,
    getLocalWordbookState,
    getWordListStatus,
    importWordList,
    listLocalHistory,
    localWordbookHasEntries,
    mergePendingLocalWordbook,
    mockBackendOpaqueWordbookKey,
    updateWordbookImportSync
  });
}

export function pendingWordbookImportForOwner(imported, ownerIdentity) {
  const sync = imported?.sync;
  return ownerIdentity && sync && (sync.ownerIdentity === null || sync.ownerIdentity === ownerIdentity)
    ? imported
    : null;
}

function mergeImportedEntries(remote, mastered = [], imported = []) {
  const existing = new Set([
    ...mastered.map(normalizeImportedWordbookEntry),
    ...remote.map((entry) => normalizeImportedWordbookEntry(entry.canonical ?? entry.surface))
  ]);
  return [...remote, ...imported.filter((entry) => !existing.has(entry.canonical))];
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



function mockBackendOpaqueWordbookKey(config) {
  return `mock-backend:${hashString(trimTrailingSlash(config.backendBaseUrl ?? ""))}`;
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
