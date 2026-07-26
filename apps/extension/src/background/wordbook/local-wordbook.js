import {
  createEmptyUnknownWordList,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  mergeWordbooks,
  parseWordListText
} from "../../local-wordbook.js";
import { hashString, trimTrailingSlash } from "../values.js";

export const LOCAL_OPAQUE_WORDBOOK_KEY = "local";
const LOCAL_WORDLIST_STORAGE_KEYS = ["importedWordList", "unknownWordList", "wordbookRevision"];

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
      wordbookRevision: list.revision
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

  function localWordbookHasEntries(wordbook) {
    return (wordbook?.words?.length ?? 0) > 0 || (wordbook?.phrases?.length ?? 0) > 0;
  }

  return Object.freeze({
    buildLocalWordbook,
    clearUnknownWords,
    exportUnknownWords,
    getLocalWordbookState,
    getWordListStatus,
    importWordList,
    localWordbookHasEntries,
    mockBackendOpaqueWordbookKey
  });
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
