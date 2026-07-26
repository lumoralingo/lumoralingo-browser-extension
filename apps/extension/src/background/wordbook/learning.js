import {
  addUnknownWordToList,
  normalizeWord
} from "../../local-wordbook.js";
import {
  LumoraApiError,
  LumoraAuthClient
} from "../../lumoralingo-api.js";
import { loadVocabularyHistoryPage } from "./history-pagination.js";
import { LOCAL_OPAQUE_WORDBOOK_KEY } from "./local-wordbook.js";
import { hashString } from "../values.js";

const REJECTED_OPAQUE_WORDBOOK_KEY = "rejected";
const ALLOWED_ADD_INTERACTION_ORIGINS = new Set([
  "legacy-dom",
  "manual-page",
  "youtube-caption",
  "reserved-player-selection"
]);

export function createLearningService(options) {
  const {
    ensureConfigReady,
    httpPageUrlForSender,
    localWordbookService,
    logLearningEvent,
    lookupCacheService,
    lumoraSessionService,
    tabTitleForSender,
    warnLearningEvent
  } = options;
  const {
    getLocalWordbookState
  } = localWordbookService;
  const {
    afterWordbookMutation,
    broadcastEffectiveHighlightStateUpdate,
    ensureValidLumoraAccessToken,
    lumoraOpaqueWordbookKey,
    readLumoraSession,
    runLumoraAuthenticated,
    withValidLumoraClient
  } = lumoraSessionService;
  const cachedLookupResult = (...args) => lookupCacheService.cachedLookupResult(...args);
  const writeLookupCache = (...args) => lookupCacheService.writeLookupCache(...args);

  function validateAddUnknownWordInteractionOrigin(message) {
    const interactionOrigin = message?.interactionOrigin;
    if (ALLOWED_ADD_INTERACTION_ORIGINS.has(interactionOrigin)) {
      return null;
    }
    return {
      ok: false,
      status: "invalid-interaction-origin",
      opaqueWordbookKey: REJECTED_OPAQUE_WORDBOOK_KEY,
      error: "OWH_ADD_UNKNOWN_WORD requires a recognized page interaction origin."
    };
  }

  async function addUnknownWord(message, sender) {
    const rejection = validateAddUnknownWordInteractionOrigin(message);
    if (rejection) {
      return rejection;
    }
    await ensureConfigReady();
    const surface = String(message.surface ?? message.word ?? message.canonical ?? "").trim();
    const canonical = normalizeWord(String(message.canonical ?? surface));
    const operationId = String(message.operationId ?? "") || null;
    const definition = cachedLookupResult(message.definition ?? message.result, canonical);
    const session = await readLumoraSession();
    const opaqueWordbookKey = session
      ? lumoraOpaqueWordbookKey(session)
      : LOCAL_OPAQUE_WORDBOOK_KEY;
    logLearningEvent("add:route", {
      operationId,
      mode: session ? "lumoralingo" : "local",
      canonical,
      termLength: canonical.length
    });
    if (session) {
      return addLumoraLearningWord({
        surface: surface || canonical,
        canonical,
        definition,
        sourceId: httpPageUrlForSender(sender) || message.sourceId || message.pageUrl || null,
        sourceTitle: tabTitleForSender(sender) || message.sourceTitle || message.pageTitle || null,
        contextSentence: message.contextSentence ?? message.context ?? null,
        operationId,
        opaqueWordbookKey
      });
    }

    const localState = await getLocalWordbookState();
    const { list, entry, added } = addUnknownWordToList({
      list: localState.unknownWordList,
      surface: surface || canonical,
      definition
    });
    const cacheKey = `${entry.canonical}|${definition.source}|${hashString("")}`;
    await chrome.storage.local.set({
      unknownWordList: list,
      wordbookRevision: list.revision
    });
    await writeLookupCache(cacheKey, definition);
    const update = await broadcastEffectiveHighlightStateUpdate("add-learning");
    return {
      ok: true,
      mode: "local",
      opaqueWordbookKey: update.opaqueWordbookKey,
      added,
      entry,
      revision: list.revision
    };
  }

  async function addLumoraLearningWord(input) {
    logLearningEvent("add:mutation-start", {
      operationId: input.operationId ?? null,
      canonical: input.canonical,
      termLength: input.canonical.length
    });
    const validSession = await ensureValidLumoraAccessToken(await readLumoraSession());
    if (!validSession?.accessToken) {
      return {
        ok: false,
        opaqueWordbookKey: input.opaqueWordbookKey,
        category: "signed_out",
        error: "Not signed in to LumoraLingo."
      };
    }

    try {
      const request = await runLumoraAuthenticated(validSession, (session) =>
        new LumoraAuthClient({ backendOrigin: session.backendOrigin }).logVocabulary(session.accessToken, {
          word: input.surface || input.canonical,
          sourceType: "browser_extension",
          sourceId: input.sourceId,
          sourceTitle: input.sourceTitle,
          contextSentence: input.contextSentence
        })
      );
      const logged = request.value;
      const canonical = logged.canonical || input.canonical;
      const kind = canonical.includes(" ") ? "phrase" : "word";
      const sync = await afterWordbookMutation(request.session, {
        operationId: input.operationId,
        action: "add-learning",
        canonical,
        state: "learning"
      });
      if (input.definition) {
        const cacheKey = `${canonical}|${input.definition.source}|${hashString("")}`;
        await writeLookupCache(cacheKey, input.definition);
      }
      const response = {
        ok: true,
        operationId: input.operationId ?? null,
        mode: "lumoralingo",
        opaqueWordbookKey: input.opaqueWordbookKey,
        added: logged.status !== "duplicate_skipped",
        status: logged.status,
        entry: {
          id: `unfamiliar:${kind}:${canonical}`,
          surface: input.surface || canonical,
          canonical,
          variants: [canonical],
          status: "learning",
          highlight: true,
          source: "unfamiliar",
          kind
        },
        ...sync
      };
      logLearningEvent("add:mutation-complete", {
        operationId: input.operationId ?? null,
        status: response.status,
        added: response.added,
        revision: response.revision,
        stale: response.stale,
        refreshError: response.refreshError
      });
      return response;
    } catch (error) {
      warnLearningEvent("add:mutation-failed", {
        operationId: input.operationId ?? null,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      });
      return {
        ok: false,
        operationId: input.operationId ?? null,
        opaqueWordbookKey: input.opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function listLumoraWordbooks() {
    const auth = await withValidLumoraClient();
    if (!auth.ok) {
      return auth;
    }
    try {
      const { value: items } = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.listWordbooks(session.accessToken)
      );
      return { ok: true, opaqueWordbookKey: auth.opaqueWordbookKey, items };
    } catch (error) {
      return {
        ok: false,
        opaqueWordbookKey: auth.opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function listLumoraHistory(message = {}) {
    const auth = await withValidLumoraClient();
    if (!auth.ok) {
      return auth;
    }
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(message.limit) || 100)));
    const offset = Math.max(0, Math.trunc(Number(message.offset) || 0));
    const hasCursorInput = message.beforeCreatedAt !== undefined || message.beforeId !== undefined;
    const cursor = hasCursorInput
      ? {
          beforeCreatedAt: String(message.beforeCreatedAt ?? "").trim(),
          beforeId: Number(message.beforeId)
        }
      : null;
    let requestSession = auth.session;
    const requestPage = async (requestOptions) => {
      const request = await runLumoraAuthenticated(requestSession, (session) =>
        auth.client.listVocabularyLogs(session.accessToken, requestOptions)
      );
      requestSession = request.session;
      return request.value;
    };
    try {
      const page = await loadVocabularyHistoryPage({
        limit,
        offset,
        cursor,
        requestPage
      });
      return {
        ok: true,
        opaqueWordbookKey: auth.opaqueWordbookKey,
        limit,
        offset,
        ...page
      };
    } catch (error) {
      return {
        ok: false,
        opaqueWordbookKey: auth.opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function importLumoraWordbook(message) {
    const auth = await withValidLumoraClient();
    if (!auth.ok) {
      return auth;
    }
    try {
      const fileName = String(message.fileName ?? message.name ?? "wordbook.txt");
      const content =
        message.bytes instanceof ArrayBuffer
          ? message.bytes
          : Array.isArray(message.bytes) && message.bytes.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)
            ? Uint8Array.from(message.bytes)
          : typeof message.text === "string"
            ? new TextEncoder().encode(message.text)
            : null;
      if (!content) {
        return {
          ok: false,
          opaqueWordbookKey: auth.opaqueWordbookKey,
          error: "Wordbook file content is required."
        };
      }
      const request = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.importWordbook(session.accessToken, {
          fileName,
          content
        })
      );
      const result = request.value;
      const sync = await afterWordbookMutation(request.session);
      return {
        ok: true,
        ...result,
        ...sync
      };
    } catch (error) {
      return {
        ok: false,
        opaqueWordbookKey: auth.opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function setLumoraWordbookActive(message) {
    const auth = await withValidLumoraClient();
    if (!auth.ok) {
      return auth;
    }
    try {
      const request = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.setWordbookActive(
          session.accessToken,
          message.bookId,
          Boolean(message.isActive)
        )
      );
      const item = request.value;
      const sync = await afterWordbookMutation(request.session);
      return {
        ok: true,
        item,
        ...sync
      };
    } catch (error) {
      return {
        ok: false,
        opaqueWordbookKey: auth.opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function deleteLumoraWordbook(message) {
    const auth = await withValidLumoraClient();
    if (!auth.ok) {
      return auth;
    }
    try {
      const request = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.deleteWordbook(session.accessToken, message.bookId)
      );
      const sync = await afterWordbookMutation(request.session);
      return {
        ok: true,
        bookId: message.bookId,
        ...sync
      };
    } catch (error) {
      return {
        ok: false,
        opaqueWordbookKey: auth.opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function markLumoraProficiency(message, status) {
    const surface = String(message.surface ?? message.word ?? message.canonical ?? "").trim();
    const canonical = normalizeWord(String(message.canonical ?? surface));
    const operationId = String(message.operationId ?? "") || null;
    logLearningEvent("proficiency:mutation-start", {
      operationId,
      action: status,
      canonical,
      termLength: canonical.length
    });
    const storedSession = await readLumoraSession();
    const opaqueWordbookKey = storedSession
      ? lumoraOpaqueWordbookKey(storedSession)
      : LOCAL_OPAQUE_WORDBOOK_KEY;
    const validSession = await ensureValidLumoraAccessToken(storedSession);
    if (!validSession?.accessToken) {
      return {
        ok: false,
        operationId,
        opaqueWordbookKey,
        category: "signed_out",
        error: "Not signed in to LumoraLingo."
      };
    }

    try {
      const request = await runLumoraAuthenticated(validSession, (session) =>
        new LumoraAuthClient({ backendOrigin: session.backendOrigin }).updateProficiency(session.accessToken, {
          word: surface || canonical,
          status
        })
      );
      const result = request.value;
      const sync = await afterWordbookMutation(request.session, {
        operationId,
        action: status === "mastered" ? "mark-known" : "mark-learning",
        canonical: result.word || canonical,
        state: status
      });
      const response = {
        ok: true,
        operationId,
        mode: "lumoralingo",
        opaqueWordbookKey,
        word: result.word || canonical,
        newStatus: result.newStatus,
        entry: {
          id: `unfamiliar:word:${result.word || canonical}`,
          surface: surface || result.word || canonical,
          canonical: result.word || canonical,
          variants: [result.word || canonical],
          status: "learning",
          highlight: true,
          source: "unfamiliar"
        },
        ...sync
      };
      logLearningEvent("proficiency:mutation-complete", {
        operationId,
        action: status,
        revision: response.revision,
        stale: response.stale,
        refreshError: response.refreshError
      });
      return response;
    } catch (error) {
      warnLearningEvent("proficiency:mutation-failed", {
        operationId,
        action: status,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      });
      return {
        ok: false,
        operationId,
        opaqueWordbookKey,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  return Object.freeze({
    addUnknownWord,
    deleteLumoraWordbook,
    importLumoraWordbook,
    listLumoraHistory,
    listLumoraWordbooks,
    markLumoraProficiency,
    setLumoraWordbookActive,
    validateAddUnknownWordInteractionOrigin
  });
}
