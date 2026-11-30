import {
  addUnknownWordToList,
  claimAnonymousPendingWordbookSyncItems,
  enqueuePendingWordbookSync,
  markPendingWordbookSyncFailed,
  markPendingWordbookSyncUploaded,
  normalizePendingWordbookSyncQueue,
  normalizeWord,
  pendingWordbookSyncItemsForOwner,
  pendingWordbookSyncRetryDelayMs,
  removableLocalWordCanonicals,
  removeConfirmedPendingWordbookSyncItems,
  removeLocallySavedWord as removeLocalWord,
  revisionFor
} from "../../local-wordbook.js";
import {
  LumoraApiError,
  LumoraAuthClient,
  sessionIdentity
} from "../../lumoralingo-api.js";
import { loadVocabularyHistoryPage } from "./history-pagination.js";
import {
  LOCAL_OPAQUE_WORDBOOK_KEY,
  PENDING_WORDBOOK_SYNC_STORAGE_KEY,
  pendingWordbookImportForOwner
} from "./local-wordbook.js";
import { hashString } from "../values.js";

export const PENDING_WORDBOOK_SYNC_ALARM = "owh-pending-wordbook-sync";
export const PENDING_WORDBOOK_IMPORT_ALARM = "owh-pending-wordbook-import";

const REJECTED_OPAQUE_WORDBOOK_KEY = "rejected";
const PENDING_SYNC_BATCH_SIZE = 50;
const PENDING_SYNC_MIN_ALARM_DELAY_MS = 60_000;
const ALLOWED_LEARNING_INTERACTION_ORIGINS = new Set([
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
    clearUnknownWordStorage,
    getLocalWordbookState,
    listLocalHistory,
    updateWordbookImportSync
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
  let learningStorageQueue = Promise.resolve();
  let pendingSyncTask = null;
  const pendingImportTasks = new Map();

  function validateAddUnknownWordInteractionOrigin(message) {
    const interactionOrigin = message?.interactionOrigin;
    if (ALLOWED_LEARNING_INTERACTION_ORIGINS.has(interactionOrigin)) {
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
    const definitionInput = message.definition ?? message.result;
    // An explicit wordbook save can retain definitions, not account AI output.
    const definition = definitionInput && typeof definitionInput === "object"
      ? cachedLookupResult(definitionInput.contextExplanation?.source === "LumoraLingo"
        ? { ...definitionInput, contextExplanation: undefined }
        : definitionInput, canonical)
      : undefined;
    const sourceId = httpPageUrlForSender(sender) || message.sourceId || message.pageUrl || null;
    const sourceTitle = tabTitleForSender(sender) || message.sourceTitle || message.pageTitle || null;
    const contextSentence = message.contextSentence ?? message.context ?? null;
    const persisted = await withLearningStorageLock(async () => {
      const localState = await getLocalWordbookState();
      const session = await readLumoraSession();
      const ownerIdentity = lumoraSyncOwnerIdentity(session);
      logLearningEvent("add:local-commit-start", {
        operationId,
        canonical,
        signedIn: Boolean(ownerIdentity),
        termLength: canonical.length
      });
      const { list, entry, added } = addUnknownWordToList({
        list: localState.unknownWordList,
        surface: surface || canonical,
        definition
      });
      const queued = enqueuePendingWordbookSync(localState.pendingWordbookSyncQueue, {
        id: operationId ? `learning-sync:${operationId}` : globalThis.crypto.randomUUID(),
        ownerIdentity,
        surface: surface || canonical,
        canonical: entry.canonical,
        retainLocal: !added,
        sourceId,
        sourceTitle,
        contextSentence
      });
      await chrome.storage.local.set({
        unknownWordList: list,
        wordbookRevision: list.revision,
        [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: queued.queue
      });
      return { list, entry, added, queued, session, ownerIdentity };
    });
    const { session, ownerIdentity } = persisted;

    if (definition) {
      const cacheKey = `${persisted.entry.canonical}|${definition.source}|${hashString("")}`;
      void writeLookupCache(cacheKey, definition).catch((error) => {
        warnLearningEvent("add:lookup-cache-failed", {
          operationId,
          category: "storage",
          error: error instanceof Error ? error.message : String(error)
        });
      });
    }
    void broadcastEffectiveHighlightStateUpdate("add-learning-local-commit").catch((error) => {
      warnLearningEvent("add:broadcast-failed", {
        operationId,
        category: "runtime",
        error: error instanceof Error ? error.message : String(error)
      });
    });
    void syncPendingLearningWords({ trigger: "add", force: true }).catch((error) => {
      warnLearningEvent("sync:background-failed", {
        trigger: "add",
        error: error instanceof Error ? error.message : String(error)
      });
    });
    logLearningEvent("add:local-commit-complete", {
      operationId,
      canonical,
      added: persisted.added,
      syncStatus: ownerIdentity ? "pending" : "waiting-for-sign-in",
      pendingCount: persisted.queued.queue.items.length
    });
    return {
      ok: true,
      mode: "local",
      operationId,
      opaqueWordbookKey: session ? lumoraOpaqueWordbookKey(session) : LOCAL_OPAQUE_WORDBOOK_KEY,
      added: persisted.added,
      entry: persisted.entry,
      revision: persisted.list.revision,
      syncStatus: ownerIdentity ? "pending" : "waiting-for-sign-in",
      pendingSyncCount: persisted.queued.queue.items.length
    };
  }

  async function getRemovableLocalWords() {
    if (await readLumoraSession()) {
      return { ok: true, canonicals: [] };
    }
    const { unknownWordList, pendingWordbookSyncQueue } = await getLocalWordbookState();
    return {
      ok: true,
      canonicals: [...removableLocalWordCanonicals(unknownWordList, pendingWordbookSyncQueue)]
    };
  }

  async function removeLocallySavedWord(message) {
    if (!ALLOWED_LEARNING_INTERACTION_ORIGINS.has(message.interactionOrigin)) {
      return { ok: false, status: "invalid-interaction-origin" };
    }
    if (typeof message.canonical !== "string" || !message.canonical.trim()) {
      return { ok: false, status: "invalid-word" };
    }
    const result = await withLearningStorageLock(async () => {
      const { unknownWordList, pendingWordbookSyncQueue } = await getLocalWordbookState();
      if (await readLumoraSession()) {
        return { ok: false, status: "account-changed" };
      }
      const { list, queue } = removeLocalWord(unknownWordList, pendingWordbookSyncQueue, message.canonical);
      if (list === unknownWordList && queue === pendingWordbookSyncQueue) {
        return { ok: true, removed: false };
      }
      await chrome.storage.local.set({
        ...(list && list !== unknownWordList ? { unknownWordList: list, wordbookRevision: list.revision } : {}),
        [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: queue
      });
      return { ok: true, removed: true };
    });
    if (result.removed) {
      void broadcastEffectiveHighlightStateUpdate("remove-learning-local-commit").catch((error) => {
        warnLearningEvent("remove-local:broadcast-failed", {
          category: "runtime",
          error: error instanceof Error ? error.message : String(error)
        });
      });
    }
    return result;
  }

  async function clearUnknownWords() {
    const revision = await withLearningStorageLock(clearUnknownWordStorage);
    const update = await broadcastEffectiveHighlightStateUpdate("local-clear");
    return { ok: true, opaqueWordbookKey: update.opaqueWordbookKey, revision };
  }

  async function syncPendingLearningWords(options = {}) {
    if (pendingSyncTask) {
      return pendingSyncTask;
    }
    const task = runPendingLearningSync(options);
    pendingSyncTask = task;
    try {
      return await task;
    } finally {
      if (pendingSyncTask === task) {
        pendingSyncTask = null;
      }
    }
  }

  async function runPendingLearningSync(options) {
    await ensureConfigReady();
    const rawSession = await readLumoraSession();
    if (!rawSession) {
      await schedulePendingLearningSyncAlarm();
      return pendingSyncResult({
        ok: false,
        status: "signed-out",
        category: "signed_out",
        error: "Sign in to sync locally saved words."
      });
    }

    const rawOwnerIdentity = lumoraSyncOwnerIdentity(rawSession);
    const validSession = await ensureValidLumoraAccessToken(rawSession);
    if (!validSession?.accessToken) {
      const currentSession = await readLumoraSession();
      const category = currentSession ? "network" : "signed_out";
      const error = currentSession
        ? "LumoraLingo session refresh is temporarily unavailable."
        : "Sign in to sync locally saved words.";
      if (rawOwnerIdentity && currentSession) {
        const dueItems = await readPendingSyncItems(rawOwnerIdentity, {
          dueOnly: !options.force
        });
        await recordPendingSyncFailures(dueItems, { category, message: error });
      }
      await schedulePendingLearningSyncAlarm();
      return pendingSyncResult({ ok: false, status: "pending", category, error });
    }

    const ownerIdentity = sessionIdentity(validSession.backendOrigin, validSession.userId);
    if (!await claimAnonymousPendingSyncItems(ownerIdentity, validSession.sessionVersion)) {
      await schedulePendingLearningSyncAlarm();
      return pendingSyncResult({ ok: false, status: "account-changed" }, ownerIdentity);
    }
    const candidates = (await readPendingSyncItems(ownerIdentity, { dueOnly: !options.force }))
      .filter((item) => item.ownerIdentity === ownerIdentity)
      .slice(0, PENDING_SYNC_BATCH_SIZE);
    if (candidates.length === 0) {
      await schedulePendingLearningSyncAlarm();
      return pendingSyncResult({ ok: true, status: "idle" }, ownerIdentity);
    }

    logLearningEvent("sync:start", {
      trigger: options.trigger ?? "automatic",
      candidateCount: candidates.length,
      force: Boolean(options.force)
    });
    let activeSession = validSession;
    let uploadedCount = 0;
    let lastError = null;
    const pendingCandidates = candidates.filter((item) => item.phase === "pending");
    for (let index = 0; index < pendingCandidates.length; index += 1) {
      const item = pendingCandidates[index];
      try {
        const request = await runLumoraAuthenticated(activeSession, (session) =>
          new LumoraAuthClient({ backendOrigin: session.backendOrigin }).logVocabulary(session.accessToken, {
            word: item.surface || item.canonical,
            sourceType: "browser_extension",
            sourceId: item.sourceId ?? null,
            sourceTitle: item.sourceTitle ?? null,
            contextSentence: item.contextSentence ?? null
          })
        );
        activeSession = request.session;
        const uploaded = await recordPendingSyncUploaded(item, request.value.canonical);
        if (uploaded) {
          uploadedCount += 1;
        }
      } catch (error) {
        lastError = syncErrorDetails(error);
        await recordPendingSyncFailures(
          pendingCandidates.slice(index),
          lastError
        );
        warnLearningEvent("sync:upload-failed", {
          trigger: options.trigger ?? "automatic",
          category: lastError.category,
          error: lastError.message,
          remainingCount: pendingCandidates.length - index
        });
        break;
      }
    }

    const uploadedItems = (await readPendingSyncItems(ownerIdentity, {
      dueOnly: !options.force
    })).filter((item) => item.phase === "uploaded");
    let confirmedCount = 0;
    if (uploadedItems.length > 0) {
      try {
        const snapshot = await afterWordbookMutation(activeSession, {
          action: "pending-wordbook-sync"
        });
        const confirmedIds = snapshot.remoteWordbook
          ? uploadedItems
              .filter((item) => remoteWordbookConfirmsPendingItem(snapshot.remoteWordbook, item))
              .map((item) => item.id)
          : [];
        confirmedCount = await removeConfirmedPendingSyncItems(confirmedIds);
        const confirmedIdSet = new Set(confirmedIds);
        const unconfirmed = uploadedItems.filter((item) => !confirmedIdSet.has(item.id));
        if (unconfirmed.length > 0) {
          const snapshotError = {
            category: snapshot.refreshError ? "network" : "protocol",
            message: snapshot.refreshError ?? "Remote highlight state has not confirmed the saved words yet."
          };
          await recordPendingSyncFailures(unconfirmed, snapshotError);
          lastError = lastError ?? snapshotError;
        }
      } catch (error) {
        lastError = syncErrorDetails(error);
        await recordPendingSyncFailures(uploadedItems, lastError);
      }
    }

    if (uploadedCount > 0 || confirmedCount > 0) {
      await broadcastEffectiveHighlightStateUpdate("pending-wordbook-sync");
    }
    await schedulePendingLearningSyncAlarm();
    const result = await pendingSyncResult({
      ok: !lastError,
      status: lastError ? "pending" : "synced",
      ...(lastError ? { category: lastError.category, error: lastError.message } : {}),
      uploadedCount,
      confirmedCount
    }, ownerIdentity);
    logLearningEvent("sync:complete", {
      trigger: options.trigger ?? "automatic",
      status: result.status,
      uploadedCount,
      confirmedCount,
      pendingCount: result.pendingCount,
      category: result.category ?? null
    });
    return result;
  }

  async function claimAnonymousPendingSyncItems(ownerIdentity, sessionVersion) {
    return withLearningStorageLock(async () => {
      const localState = await getLocalWordbookState();
      const session = await readLumoraSession();
      if (lumoraSyncOwnerIdentity(session) !== ownerIdentity || session.sessionVersion !== sessionVersion) {
        return false;
      }
      const claimed = claimAnonymousPendingWordbookSyncItems(
        localState.pendingWordbookSyncQueue,
        ownerIdentity
      );
      if (claimed.claimedCount > 0) {
        await chrome.storage.local.set({
          [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: claimed.queue
        });
      }
      return true;
    });
  }

  async function readPendingSyncItems(ownerIdentity, options = {}) {
    const localState = await getLocalWordbookState();
    return pendingWordbookSyncItemsForOwner(
      localState.pendingWordbookSyncQueue,
      ownerIdentity,
      options
    );
  }

  async function recordPendingSyncUploaded(item, remoteCanonical) {
    return withLearningStorageLock(async () => {
      const localState = await getLocalWordbookState();
      const updated = markPendingWordbookSyncUploaded(localState.pendingWordbookSyncQueue, {
        id: item.id,
        expectedUpdatedAt: item.updatedAt,
        remoteCanonical
      });
      if (!updated.item) {
        return null;
      }
      await chrome.storage.local.set({
        [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: updated.queue
      });
      return updated.item;
    });
  }

  async function recordPendingSyncFailures(items, error) {
    if (!Array.isArray(items) || items.length === 0) {
      return 0;
    }
    return withLearningStorageLock(async () => {
      const localState = await getLocalWordbookState();
      let queue = localState.pendingWordbookSyncQueue;
      let updatedCount = 0;
      for (const item of items) {
        const updated = markPendingWordbookSyncFailed(queue, {
          id: item.id,
          expectedUpdatedAt: item.updatedAt,
          category: error.category,
          message: error.message
        });
        queue = updated.queue;
        if (updated.item) {
          updatedCount += 1;
        }
      }
      if (updatedCount > 0) {
        await chrome.storage.local.set({ [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: queue });
      }
      return updatedCount;
    });
  }

  async function removeConfirmedPendingSyncItems(itemIds) {
    if (itemIds.length === 0) {
      return 0;
    }
    return withLearningStorageLock(async () => {
      const localState = await getLocalWordbookState();
      const confirmedIds = new Set(itemIds);
      const confirmedItems = localState.pendingWordbookSyncQueue.items.filter(
        (item) => item.phase === "uploaded" && confirmedIds.has(item.id)
      );
      const removed = removeConfirmedPendingWordbookSyncItems(
        localState.pendingWordbookSyncQueue,
        itemIds
      );
      if (removed.removedCount > 0) {
        const remainingCanonicals = new Set(removed.queue.items.map((item) => item.canonical));
        const removableCanonicals = new Set(
          confirmedItems
            .filter((item) => !item.retainLocal && !remainingCanonicals.has(item.canonical))
            .map((item) => item.canonical)
        );
        const unknownWordList = localState.unknownWordList && removableCanonicals.size > 0
          ? {
              ...localState.unknownWordList,
              revision: revisionFor("unknown", new Date().toISOString()),
              words: (localState.unknownWordList.words ?? []).filter(
                (entry) => !removableCanonicals.has(entry.canonical)
              ),
              phrases: (localState.unknownWordList.phrases ?? []).filter(
                (entry) => !removableCanonicals.has(entry.canonical)
              )
            }
          : localState.unknownWordList;
        await chrome.storage.local.set({
          [PENDING_WORDBOOK_SYNC_STORAGE_KEY]: removed.queue,
          ...(unknownWordList
            ? {
                unknownWordList,
                wordbookRevision: unknownWordList.revision
              }
            : {})
        });
      }
      return removed.removedCount;
    });
  }

  async function pendingSyncResult(result, ownerIdentity = null) {
    const localState = await getLocalWordbookState();
    const queue = normalizePendingWordbookSyncQueue(localState.pendingWordbookSyncQueue).queue;
    const relevantItems = ownerIdentity
      ? pendingWordbookSyncItemsForOwner(queue, ownerIdentity)
      : queue.items;
    return {
      ...result,
      pendingCount: relevantItems.length,
      pendingUploadCount: relevantItems.filter((item) => item.phase === "pending").length,
      awaitingConfirmationCount: relevantItems.filter((item) => item.phase === "uploaded").length
    };
  }

  async function schedulePendingLearningSyncAlarm() {
    if (!chrome.alarms?.create || !chrome.alarms?.clear) {
      return;
    }
    const session = await readLumoraSession();
    const ownerIdentity = lumoraSyncOwnerIdentity(session);
    if (!ownerIdentity) {
      await chrome.alarms.clear(PENDING_WORDBOOK_SYNC_ALARM).catch(() => false);
      return;
    }
    const items = await readPendingSyncItems(ownerIdentity);
    if (items.length === 0) {
      await chrome.alarms.clear(PENDING_WORDBOOK_SYNC_ALARM).catch(() => false);
      return;
    }
    const nextAttemptAt = Math.min(...items.map((item) => item.nextAttemptAt));
    chrome.alarms.create(PENDING_WORDBOOK_SYNC_ALARM, {
      when: Math.max(Date.now() + PENDING_SYNC_MIN_ALARM_DELAY_MS, nextAttemptAt)
    });
  }

  function withLearningStorageLock(operation) {
    const pending = learningStorageQueue.then(operation, operation);
    learningStorageQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  async function syncImportedWordbook({ force = false, opaqueWordbookKey } = {}) {
    const [session, localState] = await Promise.all([readLumoraSession(), getLocalWordbookState()]);
    const ownerIdentity = lumoraSyncOwnerIdentity(session);
    const accountKey = session ? lumoraOpaqueWordbookKey(session) : null;
    if (opaqueWordbookKey && accountKey !== opaqueWordbookKey) {
      return { ok: false, category: "signed_out", error: "The LumoraLingo account changed." };
    }
    const imported = pendingWordbookImportForOwner(localState.importedWordList, ownerIdentity);
    if (!imported) {
      return { ok: true };
    }
    const activeTask = pendingImportTasks.get(imported.revision);
    if (activeTask) {
      return activeTask;
    }
    if (!force && imported.sync.nextAttemptAt > Date.now()) {
      await chrome.alarms?.create(PENDING_WORDBOOK_IMPORT_ALARM, { when: imported.sync.nextAttemptAt });
      return { ok: true };
    }
    const task = uploadImportedWordbook(imported.revision, ownerIdentity, accountKey)
      .finally(() => pendingImportTasks.delete(imported.revision));
    pendingImportTasks.set(imported.revision, task);
    return task;
  }

  async function uploadImportedWordbook(revision, ownerIdentity, accountKey) {
    const imported = await updateWordbookImportSync(revision, (sync) => {
      if (sync.ownerIdentity === null) {
        return { ...sync, ownerIdentity };
      }
      return sync.ownerIdentity === ownerIdentity ? sync : undefined;
    });
    if (!imported) {
      return { ok: true };
    }
    let request;
    try {
      const auth = await withWordbookClient(accountKey);
      if (!auth.ok) {
        throw new LumoraApiError(auth.category, auth.error);
      }
      // Upload the same entries that the browser accepted for offline highlighting.
      const text = [...imported.words, ...(imported.phrases ?? [])].map((entry) => entry.surface).join("\n");
      request = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.importWordbook(session.accessToken, {
          fileName: imported.name.replace(/\.(txt|csv)$/iu, ".txt"),
          content: new TextEncoder().encode(text)
        })
      );
      await updateWordbookImportSync(revision, () => null);
    } catch (error) {
      const attemptCount = imported.sync.attemptCount + 1;
      const delay = Math.max(PENDING_SYNC_MIN_ALARM_DELAY_MS, pendingWordbookSyncRetryDelayMs(attemptCount));
      const nextAttemptAt = Date.now() + delay;
      if (await updateWordbookImportSync(revision, (sync) => ({ ...sync, attemptCount, nextAttemptAt }))) {
        await chrome.alarms?.create(PENDING_WORDBOOK_IMPORT_ALARM, { when: nextAttemptAt });
      }
      return { ok: false, error: syncErrorDetails(error).message };
    }
    await afterWordbookMutation(request.session, { action: "offline-wordbook-import" }).catch(() => {
      // The upload is complete. The regular highlight refresh will pick up the account copy.
    });
    return { ok: true };
  }

  async function withWordbookClient(accountKey) {
    const auth = await withValidLumoraClient();
    if (auth.ok && auth.opaqueWordbookKey !== accountKey) {
      return { ok: false, category: "signed_out", error: "The LumoraLingo account changed." };
    }
    return auth;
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
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(message.limit) || 100)));
    const offset = Math.max(0, Math.trunc(Number(message.offset) || 0));
    const expectedKey = message.opaqueWordbookKey;
    const auth = await withValidLumoraClient();
    const session = await readLumoraSession();
    const currentKey = session ? lumoraOpaqueWordbookKey(session) : LOCAL_OPAQUE_WORDBOOK_KEY;
    const scopeChanged = { ok: false, category: "history_scope_changed" };
    if (expectedKey && expectedKey !== currentKey) {
      return scopeChanged;
    }
    if (!session) {
      const page = await listLocalHistory({ limit, offset });
      return (await readLumoraSession()) ? scopeChanged : page;
    }
    if (auth.opaqueWordbookKey !== currentKey) {
      return scopeChanged;
    }
    if (!auth.ok) {
      return auth;
    }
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
      const latestSession = await readLumoraSession();
      if (!latestSession || lumoraOpaqueWordbookKey(latestSession) !== currentKey) {
        return scopeChanged;
      }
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
    const auth = await withWordbookClient(message.opaqueWordbookKey);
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
    const auth = await withWordbookClient(message.opaqueWordbookKey);
    if (!auth.ok) {
      return auth;
    }
    try {
      const request = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.setWordbookActive(
          session.accessToken,
          message.bookId,
          message.bookLifetimeId,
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
    const auth = await withWordbookClient(message.opaqueWordbookKey);
    if (!auth.ok) {
      return auth;
    }
    try {
      const request = await runLumoraAuthenticated(auth.session, (session) =>
        auth.client.deleteWordbook(session.accessToken, message.bookId, message.bookLifetimeId)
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

  async function setLumoraLexicalMastery(message, mastered) {
    const surface = String(message.surface ?? message.word ?? message.canonical ?? "").trim();
    const canonical = normalizeWord(String(message.canonical ?? surface));
    const operationId = String(message.operationId ?? "") || null;
    logLearningEvent("mastery:mutation-start", {
      operationId,
      mastered,
      canonical,
      termLength: canonical.length
    });
    const storedSession = await readLumoraSession();
    logLearningEvent("mastery:session-read", { operationId, ok: Boolean(storedSession) });
    const opaqueWordbookKey = storedSession
      ? lumoraOpaqueWordbookKey(storedSession)
      : LOCAL_OPAQUE_WORDBOOK_KEY;
    const validSession = await ensureValidLumoraAccessToken(storedSession);
    logLearningEvent("mastery:session-ready", { operationId, ok: Boolean(validSession?.accessToken) });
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
      logLearningEvent("mastery:request-start", { operationId, mastered });
      const request = await runLumoraAuthenticated(validSession, (session) =>
        new LumoraAuthClient({ backendOrigin: session.backendOrigin }).setLexicalMastery(
          session.accessToken,
          {
            text: surface || canonical,
            mastered
          }
        )
      );
      const result = request.value;
      logLearningEvent("mastery:request-complete", { operationId, mastered: result.mastered, ok: true });
      const sync = await afterWordbookMutation(request.session, {
        operationId,
        action: mastered ? "mark-known" : "mark-learning",
        canonical: result.canonicalText || canonical,
        optimisticAction: mastered ? "set-mastered" : "clear-mastered"
      });
      const response = {
        ok: true,
        operationId,
        mode: "lumoralingo",
        opaqueWordbookKey,
        canonicalText: result.canonicalText || canonical,
        itemType: result.itemType,
        mastered: result.mastered,
        ...sync
      };
      logLearningEvent("mastery:mutation-complete", {
        operationId,
        mastered,
        revision: response.revision,
        stale: response.stale,
        refreshError: response.refreshError
      });
      return response;
    } catch (error) {
      warnLearningEvent("mastery:mutation-failed", {
        operationId,
        mastered,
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
    clearUnknownWords,
    deleteLumoraWordbook,
    getRemovableLocalWords,
    importLumoraWordbook,
    listLumoraHistory,
    listLumoraWordbooks,
    removeLocallySavedWord,
    schedulePendingLearningSyncAlarm,
    setLumoraLexicalMastery,
    setLumoraWordbookActive,
    syncImportedWordbook,
    syncPendingLearningWords,
    validateAddUnknownWordInteractionOrigin
  });
}

function lumoraSyncOwnerIdentity(session) {
  if (!session?.backendOrigin || !session?.userId) {
    return null;
  }
  try {
    return sessionIdentity(session.backendOrigin, session.userId);
  } catch {
    return null;
  }
}

function syncErrorDetails(error) {
  return {
    category: error instanceof LumoraApiError ? error.category : "network",
    message: error instanceof Error ? error.message : String(error)
  };
}

function remoteWordbookConfirmsPendingItem(wordbook, item) {
  const canonical = normalizeWord(item.remoteCanonical ?? item.canonical);
  const kind = canonical.includes(" ") ? "phrases" : "words";
  const active = Array.isArray(wordbook?.[kind]) && wordbook[kind].some(
    (entry) => normalizeWord(
      typeof entry === "string" ? entry : entry?.canonical ?? entry?.surface ?? ""
    ) === canonical
  );
  const mastered = Array.isArray(wordbook?.mastered?.[kind]) && wordbook.mastered[kind].some(
    (entry) => normalizeWord(entry) === canonical
  );
  return active || mastered;
}
