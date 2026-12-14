import {
  LumoraApiError,
  LumoraAuthClient,
  buildHighlightSnapshotCache,
  buildSession,
  buildWordbookFromHighlightSnapshot,
  createExtensionAuthorizationRequest,
  readExtensionAuthorizationCode,
  isTerminalLumoraRefreshError,
  normalizeBackendOrigin,
  publicHighlightCache,
  sessionIdentity,
  shouldRefreshAccessToken,
  toPublicSession
} from "../../lumoralingo-api.js";
import { normalizeWord } from "../../local-wordbook.js";
import { DEFAULT_LEARNING_LANGUAGE, enabledLanguages, identifyLexicalItem, isLearningLanguage } from "@lumoralingo/language-core";
import { createContextExplanationTextStream } from "../../provider-sdk.js";
import { LOCAL_OPAQUE_WORDBOOK_KEY } from "../wordbook/local-wordbook.js";
import { arrayOfStrings, hashString, uniqueStrings } from "../values.js";
import { launchExtensionWebAuthFlow } from "./authorization-window.js";

const LUMORA_SESSION_STORAGE_KEY = "lumoraSession";
const LUMORA_ACCESS_TOKEN_SESSION_KEY = "lumoraAccessToken";
const LUMORA_BACKEND_ORIGIN_KEY = "lumoraBackendOrigin";
const highlightCacheKey = (language) => `lumoraHighlightCacheV3:${language}`;
const LUMORA_DICTIONARY_SELECTION_TTL_MS = 60_000;
const LUMORA_EXPLANATION_TIMEOUT_MS = 30_000;
const WORD_WISE_POLICY_KEYS = [
  "inlineGlossEnabled", "inlineGlossSource", "sendContext", LUMORA_BACKEND_ORIGIN_KEY,
  "enableAllSites", "enableLocalhostByDefault", "siteAllowlist", "siteBlocklist"
];

export function createLumoraSessionService(options) {
  const {
    getConfig,
    localWordbookService,
    logLearningEvent,
    logSessionEvent = () => undefined,
    shouldUseLocalWordbookOnly
  } = options;
  const {
    buildLocalWordbook,
    getLocalWordbookState,
    localWordbookHasEntries,
    mergePendingLocalWordbook,
    mockBackendOpaqueWordbookKey
  } = localWordbookService;
  const lumoraRefreshPromises = new Map();
  const lumoraHighlightRefreshPromises = new Map();
  const lumoraDictionarySelectionCache = new Map();
  let lumoraSessionGeneration = 0;
  let lumoraLoginAttemptGeneration = 0;
  let lumoraSessionCommitQueue = Promise.resolve();
  let lumoraHighlightCacheCommitQueue = Promise.resolve();

  async function lookupLumoraExplanation(config, input, onProgress) {
    const requestSession = input.lumoraSession;
    const generation = lumoraSessionGeneration;
    const controller = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
    const sameSession = (session) => session?.backendOrigin === requestSession.backendOrigin &&
      String(session?.userId ?? "") === requestSession.userId &&
      String(session?.sessionVersion ?? "") === requestSession.sessionVersion;
    const onStorageChange = (changes, area) => {
      if (area === "local" && (
        (changes[LUMORA_SESSION_STORAGE_KEY] && !sameSession(changes[LUMORA_SESSION_STORAGE_KEY].newValue)) ||
        changes.accountExplanationsEnabled?.newValue === false ||
        changes.llmEnabled?.newValue === true ||
        changes.sendContext?.newValue === false
      )) {
        controller.abort();
      }
    };
    const requireCurrentSession = async (activeSession) => {
      if (!sameSession(activeSession) || generation !== lumoraSessionGeneration ||
        !(await storedLumoraSessionMatches(requestSession, { matchSessionVersion: true }))) {
        throw new LumoraApiError("signed_out", "LumoraLingo session changed.");
      }
      signal.throwIfAborted();
    };
    chrome.storage.onChanged.addListener(onStorageChange);
    try {
      await requireCurrentSession(requestSession);
      const validSession = await ensureValidLumoraAccessToken(requestSession);
      if (!validSession?.accessToken) {
        throw new LumoraApiError("signed_out", "LumoraLingo session is unavailable.");
      }
      const { value: explanation } = await runLumoraAuthenticated(validSession, async (activeSession) => {
        await requireCurrentSession(activeSession);
        const client = new LumoraAuthClient({
          backendOrigin: activeSession.backendOrigin,
          timeoutMs: LUMORA_EXPLANATION_TIMEOUT_MS
        });
        // Check the current account permission without sending any of the page text.
        if (!(await client.hasPhraseAiConsent(activeSession.accessToken, signal))) {
          throw new LumoraApiError("account_unavailable", "AI permission is required.", 403, "ai.consent.required");
        }
        const sharing = await getConfig();
        if (sharing.accountExplanationsEnabled === false || sharing.llmEnabled ||
          (input.accountSentence && sharing.sendContext === false)) {
          controller.abort();
        }
        await requireCurrentSession(activeSession);
        const stream = createContextExplanationTextStream(config.explanationLocale);
        let receivedLength = 0;
        await client.explainLookup(activeSession.accessToken, {
          text: input.surface,
          learningLanguage: input.learningLanguage,
          contentLanguage: input.contentLanguage,
          sentence: input.accountSentence,
          explanationLocale: config.explanationLocale,
          signal,
          onProgress(text) {
            if (signal.aborted || generation !== lumoraSessionGeneration) return;
            // The client reports cumulative text; the stage parser consumes deltas.
            const progress = stream.push(text.slice(receivedLength));
            receivedLength = text.length;
            if (progress) onProgress?.({ ...progress, source: "LumoraLingo" });
          }
        });
        return stream.finish();
      });
      await requireCurrentSession(requestSession);
      if (!explanation) throw new LumoraApiError("protocol", "Invalid explanation text.");
      return { ok: true, result: { ...explanation, source: "LumoraLingo" } };
    } catch (error) {
      // Do not forward backend error detail, which could contain request text.
      const status = signal.aborted ? "cancelled"
        : error instanceof LumoraApiError && error.code === "ai.consent.required" ? "ai-consent-required"
          : lumoraProviderErrorResponse(error).status;
      return { ok: false, status, error: "LumoraLingo explanation unavailable." };
    } finally {
      chrome.storage.onChanged.removeListener(onStorageChange);
    }
  }

  async function generateLumoraInlineGlosses(items, { learningLanguage, sessionVersion, isAllowed, signal: parentSignal }) {
    const requestSession = await readLumoraSession();
    if (!requestSession?.sessionVersion || sessionVersion !== requestSession.sessionVersion) {
      return { ok: false, status: "not-signed-in" };
    }
    const generation = lumoraSessionGeneration;
    const controller = new AbortController();
    const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
    const sameSession = (session) => session?.backendOrigin === requestSession.backendOrigin &&
      String(session?.userId ?? "") === requestSession.userId && session?.sessionVersion === sessionVersion;
    const onStorageChange = (changes, area) => {
      if (area === "local" && (
        (changes[LUMORA_SESSION_STORAGE_KEY] && !sameSession(changes[LUMORA_SESSION_STORAGE_KEY].newValue)) ||
        WORD_WISE_POLICY_KEYS.some((key) => Object.hasOwn(changes, key))
      )) {
        controller.abort();
      }
    };
    const requireCurrent = async (activeSession) => {
      const current = await getConfig();
      if (!sameSession(activeSession) || !sameSession(current.lumoraSession) || generation !== lumoraSessionGeneration ||
        !isAllowed(current) || normalizeBackendOrigin(current.lumoraBackendOrigin) !== requestSession.backendOrigin) {
        controller.abort();
      }
      signal.throwIfAborted();
    };
    chrome.storage.onChanged.addListener(onStorageChange);
    try {
      await requireCurrent(requestSession);
      if (!(await ensureLumoraHostPermission(requestSession.backendOrigin)).granted) {
        return { ok: false, status: "account-unavailable" };
      }
      const validSession = await ensureValidLumoraAccessToken(requestSession);
      if (!validSession?.accessToken) return { ok: false, status: "not-signed-in" };
      const { value: results, session } = await runLumoraAuthenticated(validSession, async (activeSession) => {
        await requireCurrent(activeSession);
        const client = new LumoraAuthClient({
          backendOrigin: activeSession.backendOrigin,
          timeoutMs: LUMORA_EXPLANATION_TIMEOUT_MS
        });
        // The preflight contains no page text; the backend rechecks the grant before its AI call.
        if (!(await client.hasPhraseAiConsent(activeSession.accessToken, signal))) {
          throw new LumoraApiError("account_unavailable", "AI permission is required.", 403, "ai.consent.required");
        }
        await requireCurrent(activeSession);
        return client.generateWordWise(activeSession.accessToken, items, signal, learningLanguage);
      });
      await requireCurrent(session);
      return { ok: true, results };
    } catch (error) {
      const status = signal.aborted ? "cancelled"
        : error?.code === "ai.consent.required" ? "ai-consent-required"
          : error?.status === 403 ? "account-unavailable"
            : [404, 405].includes(error?.status) ? "unsupported-provider"
              : lumoraProviderErrorResponse(error).status;
      // Never echo backend details, which may include submitted text.
      return { ok: false, status };
    } finally {
      chrome.storage.onChanged.removeListener(onStorageChange);
    }
  }

  async function lookupLumoraDictionaryProvider(config, input) {
    if (input.lumoraDictionarySelection?.ok === false) {
      return input.lumoraDictionarySelection;
    }
    const sourceIds = input.lumoraDictionarySelection?.selection?.sourceIds ?? [];
    if (sourceIds.length === 0) {
      return {
        ok: false,
        status: "no-enabled-sources",
        error: "No enabled LumoraLingo dictionary source is available."
      };
    }
    const rawSession = input.lumoraSession ?? (await readLumoraSession());
    const validSession = await ensureValidLumoraAccessToken(rawSession);
    if (!validSession?.accessToken) {
      const unavailable = await describeLumoraAccessFailure(rawSession);
      return {
        ok: false,
        status: unavailable.category,
        error: unavailable.error
      };
    }

    try {
      const sourceDisplayNames = Object.fromEntries(
        (input.lumoraDictionarySelection?.selection?.sources ?? [])
          .filter((source) => source?.sourceId && source?.displayName)
          .map((source) => [source.sourceId, source.displayName])
      );
      const request = await runLumoraAuthenticated(validSession, (session) =>
        new LumoraAuthClient({
          backendOrigin: session.backendOrigin,
          timeoutMs: Number(config.lookupTimeoutMs)
        }).lookupDictionary(session.accessToken, input.word, {
          signal: input.signal,
          learningLanguage: input.learningLanguage,
          sourceIds,
          sourceDisplayNames
        })
      );
      return {
        ok: true,
        result: request.value
      };
    } catch (error) {
      return lumoraProviderErrorResponse(error);
    }
  }

  async function resolveLumoraDictionarySelection(config, session, signal, learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
    const identity = JSON.stringify([sessionIdentity(session.backendOrigin, session.userId), session.sessionVersion, learningLanguage]);
    const cached = lumoraDictionarySelectionCache.get(identity);
    if (cached && Date.now() - cached.fetchedAt < LUMORA_DICTIONARY_SELECTION_TTL_MS) {
      return {
        ok: true,
        selection: cached.selection,
        session
      };
    }

    const requestGeneration = lumoraSessionGeneration;
    const validSession = await ensureValidLumoraAccessToken(session);
    if (!validSession?.accessToken) {
      const unavailable = await describeLumoraAccessFailure(session);
      return {
        ok: false,
        status: unavailable.category,
        error: unavailable.error
      };
    }

    try {
      const request = await runLumoraAuthenticated(validSession, (activeSession) =>
        new LumoraAuthClient({
          backendOrigin: activeSession.backendOrigin,
          timeoutMs: Number(config.lookupTimeoutMs)
        }).getDictionarySelection(activeSession.accessToken, { signal, learningLanguage })
      );
      if (
        requestGeneration === lumoraSessionGeneration &&
        (await storedLumoraSessionMatches(request.session, { matchSessionVersion: true }))
      ) {
        lumoraDictionarySelectionCache.set(identity, {
          fetchedAt: Date.now(),
          selection: request.value
        });
      }
      return {
        ok: true,
        selection: request.value,
        session: request.session
      };
    } catch (error) {
      return lumoraProviderErrorResponse(error);
    }
  }

  async function withValidLumoraClient() {
    const storedSession = await readLumoraSession();
    const opaqueWordbookKey = storedSession
      ? lumoraOpaqueWordbookKey(storedSession)
      : LOCAL_OPAQUE_WORDBOOK_KEY;
    const validSession = await ensureValidLumoraAccessToken(storedSession);
    if (!validSession?.accessToken) {
      const unavailable = await describeLumoraAccessFailure(storedSession);
      return {
        ok: false,
        opaqueWordbookKey,
        category: unavailable.category,
        error: unavailable.error,
        session: null,
        client: null
      };
    }
    return {
      ok: true,
      opaqueWordbookKey: lumoraOpaqueWordbookKey(validSession),
      session: validSession,
      client: new LumoraAuthClient({ backendOrigin: validSession.backendOrigin })
    };
  }

  async function runLumoraAuthenticated(session, operation) {
    try {
      return {
        value: await operation(session),
        session
      };
    } catch (error) {
      if (!(error instanceof LumoraApiError) || error.status !== 401) {
        throw error;
      }
      let authError = error;
      let recoverySession = session;
      const currentSession = await readLumoraSession();
      try {
        if (
          !currentSession || currentSession.sessionVersion !== session.sessionVersion ||
          sessionIdentity(currentSession.backendOrigin, currentSession.userId) !==
            sessionIdentity(session.backendOrigin, session.userId)
        ) {
          throw error;
        }
        recoverySession = currentSession;
      } catch (identityError) {
        throw identityError instanceof LumoraApiError ? identityError : error;
      }

      if (currentSession.accessToken && currentSession.accessToken !== session.accessToken) {
        try {
          return {
            value: await operation(currentSession),
            session: currentSession
          };
        } catch (retryError) {
          if (!(retryError instanceof LumoraApiError) || retryError.status !== 401) {
            throw retryError;
          }
          authError = retryError;
        }
      }

      const refreshed = await refreshLumoraSession(recoverySession);
      if (!refreshed?.accessToken) {
        throw authError;
      }
      return {
        value: await operation(refreshed),
        session: refreshed
      };
    }
  }

  async function afterWordbookMutation(session, options = {}) {
    const startedAt = performance.now();
    logLearningEvent("snapshot:refresh-start", {
      operationId: options.operationId ?? null,
      action: options.action ?? "wordbook-mutation",
      bypassEtag: true
    });
    const highlight = await refreshLumoraHighlightState({
      force: true,
      bypassEtag: true,
      learningLanguage: options.learningLanguage,
      session,
      operationId: options.operationId
    });
    let remoteWordbook = highlight.cache ? buildWordbookFromHighlightSnapshot(highlight.cache) : null;
    const result = {
      opaqueWordbookKey: lumoraOpaqueWordbookKey(session, highlight.cache?.identity),
      revision: highlight.cache?.revision ?? null,
      highlight: publicHighlightCache(highlight.cache),
      remoteWordbook,
      wordbook: remoteWordbook ? await effectiveLumoraWordbook(remoteWordbook, session) : null,
      stale: Boolean(highlight.stale),
      refreshError: highlight.ok && !highlight.stale ? null : highlight.error ?? "Highlight state refresh failed."
    };
    if (
      options.canonical &&
      options.optimisticAction &&
      !wordbookConfirmsMutation(
        result.remoteWordbook,
        options.canonical,
        options.optimisticAction
      )
    ) {
      const optimisticCache = await writeOptimisticMutationCache(
        session,
        options.canonical,
        options.optimisticAction,
        options.learningLanguage
      );
      if (optimisticCache) {
        result.revision = optimisticCache.revision;
        result.highlight = publicHighlightCache(optimisticCache);
        remoteWordbook = buildWordbookFromHighlightSnapshot(optimisticCache);
        result.remoteWordbook = remoteWordbook;
        result.wordbook = await effectiveLumoraWordbook(remoteWordbook, session);
        result.stale = true;
        result.optimistic = true;
        result.refreshError = result.refreshError ?? "Highlight snapshot has not confirmed the learning change yet.";
      }
    }
    logLearningEvent("snapshot:refresh-complete", {
      operationId: options.operationId ?? null,
      action: options.action ?? "wordbook-mutation",
      ok: highlight.ok,
      stale: result.stale,
      revision: result.revision,
      refreshError: result.refreshError,
      optimistic: Boolean(result.optimistic),
      counts: result.highlight?.counts ?? null,
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10
    });
    return result;
  }

  function wordbookConfirmsMutation(wordbook, canonicalValue, action) {
    const canonical = normalizeWord(canonicalValue);
    const key = identifyLexicalItem(canonical, wordbook?.lang).itemType === "phrase" ? "phrases" : "words";
    const highlighted = Array.isArray(wordbook?.[key]) && wordbook[key].some(
      (entry) => normalizeWord(entry?.surface ?? entry?.canonical ?? "") === canonical
    );
    const mastered = Array.isArray(wordbook?.mastered?.[key]) && wordbook.mastered[key].some(
      (entry) => normalizeWord(entry) === canonical
    );
    if (action === "record-evidence") {
      return highlighted || mastered;
    }
    if (action === "clear-mastered") {
      return !mastered;
    }
    return !highlighted && mastered;
  }

  async function writeOptimisticMutationCache(session, canonicalValue, action, learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
    let identity;
    try {
      identity = sessionIdentity(session.backendOrigin, session.userId);
    } catch {
      return null;
    }
    const canonical = normalizeWord(canonicalValue);
    const key = identifyLexicalItem(canonical, learningLanguage).itemType === "phrase" ? "phrases" : "words";
    const existing = await readLumoraHighlightCache(identity, learningLanguage);
    const cache = {
      identity, learningLanguage,
      etag: null,
      revision: `v3:optimistic:${Date.now().toString(36)}:${hashString(`${action}:${canonical}`)}`,
      fetchedAt: new Date().toISOString(),
      stale: true,
      schemaVersion: 3,
      wordbook: cloneHighlightEntries(existing?.wordbook),
      unfamiliar: cloneHighlightEntries(existing?.unfamiliar),
      mastered: cloneHighlightEntries(existing?.mastered)
    };
    if (action === "record-evidence") {
      if (cache.mastered[key].includes(canonical)) {
        return null;
      }
      cache.unfamiliar[key] = uniqueStrings([...cache.unfamiliar[key], canonical]).sort();
    } else if (action === "clear-mastered") {
      cache.mastered[key] = cache.mastered[key].filter((entry) => entry !== canonical);
    } else {
      cache.unfamiliar[key] = cache.unfamiliar[key].filter((entry) => entry !== canonical);
      cache.mastered[key] = uniqueStrings([...cache.mastered[key], canonical]).sort();
    }
    const written = await writeLumoraHighlightCache(cache, { generation: lumoraSessionGeneration });
    return written ? cache : null;
  }

  async function effectiveLumoraWordbook(remoteWordbook, session) {
    if (!session?.backendOrigin || !session?.userId) {
      return remoteWordbook;
    }
    let identity;
    try {
      identity = sessionIdentity(session.backendOrigin, session.userId);
    } catch {
      return remoteWordbook;
    }
    return mergePendingLocalWordbook(
      remoteWordbook,
      await getLocalWordbookState(),
      identity
    );
  }

  function cloneHighlightEntries(entries) {
    return {
      words: arrayOfStrings(entries?.words),
      phrases: arrayOfStrings(entries?.phrases)
    };
  }

  function lumoraOpaqueWordbookKey(session, fallbackIdentity = "") {
    let identity = String(fallbackIdentity ?? "");
    let sessionVersion = "";
    if (session?.backendOrigin && session?.userId) {
      try {
        const currentIdentity = sessionIdentity(session.backendOrigin, session.userId);
        if (!identity || identity === currentIdentity) {
          identity = currentIdentity;
          sessionVersion = String(session.sessionVersion ?? "");
        }
      } catch {
        // The fallback still keeps malformed session data out of the public protocol.
      }
    }
    return `lumoralingo:${hashString(`${identity}\u0000${sessionVersion}`)}`;
  }

  async function getLumoraSessionPublic() {
    const session = await readLumoraSession();
    return {
      ok: true,
      opaqueWordbookKey: session ? lumoraOpaqueWordbookKey(session) : LOCAL_OPAQUE_WORDBOOK_KEY,
      session: toPublicSession(session)
    };
  }

  async function getLumoraDictionarySourcesPublic(message = {}) {
    const session = await readLumoraSession();
    if (!session) {
      return {
        ok: false,
        category: "signed_out",
        error: "Not signed in to LumoraLingo.",
        sources: []
      };
    }
    const identity = sessionIdentity(session.backendOrigin, session.userId);
    if (message.force) {
      lumoraDictionarySelectionCache.delete(identity);
    }
    const result = await resolveLumoraDictionarySelection(await getConfig(), session);
    if (!result.ok) {
      return {
        ...result,
        sources: []
      };
    }
    return {
      ok: true,
      revision: result.selection.revision,
      sourceIds: result.selection.sourceIds,
      configuredSourceIds: result.selection.configuredSourceIds,
      usesDefaults: result.selection.usesDefaults,
      sources: result.selection.sources
    };
  }

  async function loginLumoraAccount(message) {
    const loginAttempt = ++lumoraLoginAttemptGeneration;
    let backendOrigin;
    try {
      backendOrigin = normalizeBackendOrigin(message?.backendOrigin ?? message?.backendBaseUrl ?? "");
    } catch (error) {
      return {
        ok: false,
        category: error instanceof LumoraApiError ? error.category : "invalid_origin",
        error: error instanceof Error ? error.message : String(error)
      };
    }

    const permission = await ensureLumoraHostPermission(backendOrigin);
    if (!permission.granted) {
      return {
        ok: false,
        category: "permission_denied",
        error: "Host permission was not granted for this backend origin."
      };
    }

    const client = new LumoraAuthClient({ backendOrigin });
    let issuedTokens = null;
    let sessionCommitted = false;
    let previousSession = null;
    try {
      if (!chrome.identity?.launchWebAuthFlow || !chrome.identity?.getRedirectURL) {
        throw new LumoraApiError("protocol", "Reload the extension to enable website sign-in.");
      }
      const request = await createExtensionAuthorizationRequest(
        backendOrigin, chrome.identity.getRedirectURL("oauth/callback")
      );
      let callbackUrl;
      try {
        callbackUrl = await launchExtensionWebAuthFlow(request.url, message?.authScreen);
      } catch {
        throw new LumoraApiError("auth_cancelled", "Website sign-in was closed or could not be opened.");
      }
      if (loginAttempt !== lumoraLoginAttemptGeneration) {
        throw new LumoraApiError("signed_out", "Sign-in attempt was superseded.");
      }
      const code = readExtensionAuthorizationCode(callbackUrl ?? "", request);
      issuedTokens = await client.exchangeExtensionCode(code, request);
      const user = await client.getMe(issuedTokens.accessToken);
      if (loginAttempt !== lumoraLoginAttemptGeneration) {
        return {
          ok: false,
          category: "signed_out",
          error: "Sign-in attempt was superseded."
        };
      }
      const session = {
        ...buildSession({ backendOrigin, user, tokens: issuedTokens }),
        authProtocol: "extension",
        sessionVersion: globalThis.crypto.randomUUID()
      };
      const committedGeneration = await serializeLumoraSessionCommit(async () => {
        if (loginAttempt !== lumoraLoginAttemptGeneration) {
          return null;
        }
        const commitGeneration = ++lumoraSessionGeneration;
        const previous = await readLumoraSession();
        previousSession = previous;
        if (commitGeneration !== lumoraSessionGeneration) {
          return null;
        }
        if (previous && sessionIdentity(previous.backendOrigin, previous.userId) !== sessionIdentity(session.backendOrigin, session.userId)) {
          await clearLumoraSessionStorage();
        }
        if (commitGeneration !== lumoraSessionGeneration) {
          return null;
        }
        lumoraRefreshPromises.clear();
        lumoraHighlightRefreshPromises.clear();
        lumoraDictionarySelectionCache.clear();
        await writeLumoraSession(session);
        if (commitGeneration !== lumoraSessionGeneration) {
          await clearLumoraSessionStorage();
          return null;
        }
        return commitGeneration;
      });
      if (committedGeneration === null) {
        return {
          ok: false,
          category: "signed_out",
          error: "Sign-in attempt was superseded."
        };
      }
      sessionCommitted = true;
      if (previousSession?.authProtocol === "extension") {
        await new LumoraAuthClient({ backendOrigin: previousSession.backendOrigin })
          .revokeExtension(previousSession.refreshToken);
      }
      const highlight = await refreshLumoraHighlightState({ force: true, session });
      if (
        committedGeneration !== lumoraSessionGeneration ||
        !(await storedLumoraSessionMatches(session, { matchSessionVersion: true }))
      ) {
        return {
          ok: false,
          category: "signed_out",
          error: "Sign-in attempt was superseded."
        };
      }
      return {
        ok: true,
        opaqueWordbookKey: lumoraOpaqueWordbookKey(session, highlight.cache?.identity),
        session: toPublicSession(session),
        highlight: publicHighlightCache(highlight.cache)
      };
    } catch (error) {
      return {
        ok: false,
        category: error instanceof LumoraApiError ? error.category : "network",
        error: error instanceof LumoraApiError ? error.message : "Website sign-in failed."
      };
    } finally {
      if (issuedTokens && !sessionCommitted) {
        await client.revokeExtension(issuedTokens.refreshToken);
      }
    }
  }

  async function logoutLumoraAccount() {
    ++lumoraLoginAttemptGeneration;
    const logoutGeneration = ++lumoraSessionGeneration;
    let effectiveUpdate = {
      source: "local",
      opaqueWordbookKey: LOCAL_OPAQUE_WORDBOOK_KEY
    };
    const completed = await serializeLumoraSessionCommit(async () => {
      if (logoutGeneration !== lumoraSessionGeneration) {
        return false;
      }
      const session = await readLumoraSession();
      if (logoutGeneration !== lumoraSessionGeneration) {
        return false;
      }
      effectiveUpdate = await clearLumoraSessionStorage();
      if (session?.backendOrigin) {
        const client = new LumoraAuthClient({ backendOrigin: session.backendOrigin });
        if (session.authProtocol === "extension") {
          await client.revokeExtension(session.refreshToken);
        } else {
          await client.logout(session.accessToken);
        }
      }
      return logoutGeneration === lumoraSessionGeneration;
    });
    if (!completed) {
      return {
        ok: false,
        opaqueWordbookKey: effectiveUpdate.opaqueWordbookKey,
        category: "signed_out",
        error: "Sign-out attempt was superseded."
      };
    }
    return {
      ok: true,
      opaqueWordbookKey: effectiveUpdate.opaqueWordbookKey,
      session: null,
      highlight: publicHighlightCache(null)
    };
  }

  async function readLumoraSession() {
    const stored = await chrome.storage.local.get([LUMORA_SESSION_STORAGE_KEY, LUMORA_BACKEND_ORIGIN_KEY]);
    const session = stored[LUMORA_SESSION_STORAGE_KEY];
    if (!session || typeof session !== "object") {
      return null;
    }

    if (!session.backendOrigin || !session.userId || !session.refreshToken) {
      return null;
    }

    let identity;
    try {
      identity = sessionIdentity(session.backendOrigin, session.userId);
    } catch {
      return null;
    }
    let accessToken = String(session.accessToken ?? "");
    if (chrome.storage.session?.get) {
      const sessionStore = await chrome.storage.session.get(LUMORA_ACCESS_TOKEN_SESSION_KEY);
      const accessState = sessionStore[LUMORA_ACCESS_TOKEN_SESSION_KEY];
      if (typeof accessState === "string") {
        accessToken = accessState;
      } else if (
        accessState &&
        typeof accessState === "object" &&
        accessState.identity === identity &&
        ((!accessState.sessionVersion && !session.sessionVersion) ||
          String(accessState.sessionVersion) === String(session.sessionVersion))
      ) {
        accessToken = String(accessState.accessToken ?? "");
      }
    }

    return {
      backendOrigin: String(session.backendOrigin),
      userId: String(session.userId),
      email: String(session.email ?? ""),
      accessToken,
      refreshToken: String(session.refreshToken),
      accessTokenExpiresAt: Number(session.accessTokenExpiresAt) || 0,
      sessionVersion: String(session.sessionVersion ?? ""),
      ...(session.authProtocol === "extension" ? {
        authProtocol: "extension",
        refreshPending: session.refreshPending === true
      } : {})
    };
  }

  async function writeLumoraSession(session) {
    const localSession = {
      backendOrigin: session.backendOrigin,
      userId: String(session.userId),
      email: session.email,
      refreshToken: session.refreshToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      sessionVersion: String(session.sessionVersion ?? ""),
      ...(session.authProtocol === "extension" ? { authProtocol: "extension" } : {})
    };
    if (chrome.storage.session?.set) {
      await chrome.storage.session.set({
        [LUMORA_ACCESS_TOKEN_SESSION_KEY]: {
          identity: sessionIdentity(session.backendOrigin, session.userId),
          sessionVersion: String(session.sessionVersion ?? ""),
          accessToken: session.accessToken
        }
      });
      await chrome.storage.local.set({
        [LUMORA_BACKEND_ORIGIN_KEY]: session.backendOrigin,
        [LUMORA_SESSION_STORAGE_KEY]: localSession
      });
    } else {
      await chrome.storage.local.set({
        [LUMORA_BACKEND_ORIGIN_KEY]: session.backendOrigin,
        [LUMORA_SESSION_STORAGE_KEY]: {
          ...localSession,
          accessToken: session.accessToken
        }
      });
    }
  }

  async function clearLumoraSessionState() {
    return serializeLumoraSessionCommit(clearLumoraSessionStorage);
  }

  async function clearLumoraSessionStorage() {
    await chrome.storage.local.remove(LUMORA_SESSION_STORAGE_KEY);
    if (chrome.storage.session?.remove) {
      await chrome.storage.session.remove(LUMORA_ACCESS_TOKEN_SESSION_KEY);
    }
    lumoraRefreshPromises.clear();
    lumoraHighlightRefreshPromises.clear();
    lumoraDictionarySelectionCache.clear();
    return serializeLumoraHighlightCacheCommit(async () => {
      await chrome.storage.local.remove(enabledLanguages.map(highlightCacheKey));
      return broadcastEffectiveHighlightStateUpdate("lumora-session-cleared", { forceReset: true });
    });
  }

  function serializeLumoraSessionCommit(operation) {
    const task = lumoraSessionCommitQueue.then(operation, operation);
    lumoraSessionCommitQueue = task.then(() => undefined, () => undefined);
    return task;
  }

  function serializeLumoraHighlightCacheCommit(operation) {
    const task = lumoraHighlightCacheCommitQueue.then(operation, operation);
    lumoraHighlightCacheCommitQueue = task.then(() => undefined, () => undefined);
    return task;
  }

  async function storedLumoraSessionMatches(session, options = {}) {
    if (!session?.backendOrigin || !session?.userId) {
      return false;
    }
    const stored = await chrome.storage.local.get(LUMORA_SESSION_STORAGE_KEY);
    const current = stored[LUMORA_SESSION_STORAGE_KEY];
    if (!current?.backendOrigin || !current?.userId) {
      return false;
    }
    try {
      if (
        sessionIdentity(current.backendOrigin, current.userId) !==
        sessionIdentity(session.backendOrigin, session.userId)
      ) {
        return false;
      }
    } catch {
      return false;
    }
    if (
      options.matchSessionVersion &&
      String(current.sessionVersion ?? "") !== String(session.sessionVersion ?? "")
    ) {
      return false;
    }
    if (options.matchAccessToken) {
      const currentSession = await readLumoraSession();
      if (String(currentSession?.accessToken ?? "") !== String(session.accessToken ?? "")) {
        return false;
      }
    }
    return !options.matchRefreshToken || String(current.refreshToken ?? "") === String(session.refreshToken ?? "");
  }

  async function describeLumoraAccessFailure(session) {
    const current = await readLumoraSession();
    let sessionPreserved = false;
    try {
      sessionPreserved = Boolean(
        session &&
        current &&
        sessionIdentity(current.backendOrigin, current.userId) ===
          sessionIdentity(session.backendOrigin, session.userId) &&
        String(current.sessionVersion ?? "") === String(session.sessionVersion ?? "")
      );
    } catch {
      sessionPreserved = false;
    }
    return sessionPreserved
      ? {
          category: "network",
          error: "LumoraLingo session refresh is temporarily unavailable."
        }
      : {
          category: "signed_out",
          error: "Not signed in to LumoraLingo."
        };
  }

  async function clearLumoraSessionStateIfCurrent(session) {
    return serializeLumoraSessionCommit(async () => {
      if (!(await storedLumoraSessionMatches(session, {
        matchRefreshToken: true,
        matchSessionVersion: true,
        matchAccessToken: session.authProtocol !== "extension"
      }))) {
        return false;
      }
      await clearLumoraSessionStorage();
      return true;
    });
  }

  async function getLumoraHighlightStatePublic(message = {}) {
    const learningLanguage = message.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
    const result = message.force
      ? await refreshLumoraHighlightState({ force: true, learningLanguage })
      : await getLumoraHighlightState(learningLanguage);
    const session = await readLumoraSession();
    return {
      ok: result.ok,
      opaqueWordbookKey: result.cache?.identity
        ? lumoraOpaqueWordbookKey(session, result.cache.identity)
        : session
          ? lumoraOpaqueWordbookKey(session)
          : LOCAL_OPAQUE_WORDBOOK_KEY,
      stale: result.stale,
      category: result.category ?? null,
      error: result.error ?? null,
      highlight: publicHighlightCache(result.cache)
    };
  }

  async function refreshLumoraHighlightStatePublic(message = {}) {
    lumoraDictionarySelectionCache.clear();
    return getLumoraHighlightStatePublic({ ...message, force: true });
  }

  async function getLumoraHighlightState(learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
    if (!isLearningLanguage(learningLanguage)) throw new LumoraApiError("protocol", "Unsupported learning language.");
    const session = await readLumoraSession();
    if (!session) {
      return {
        ok: false,
        stale: false,
        category: "signed_out",
        error: "Not signed in to LumoraLingo.",
        cache: null
      };
    }

    const identity = sessionIdentity(session.backendOrigin, session.userId);
    const cached = await readLumoraHighlightCache(identity, learningLanguage);
    if (cached) {
      void refreshLumoraHighlightState({ session, learningLanguage }).catch(() => {
        // Background revalidation is best-effort; callers already have a cache.
      });
      return {
        ok: true,
        stale: Boolean(cached.stale),
        cache: cached
      };
    }

    return refreshLumoraHighlightState({ session, learningLanguage, force: true });
  }

  async function refreshLumoraHighlightState(options = {}) {
    const learningLanguage = options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
    if (!isLearningLanguage(learningLanguage)) throw new LumoraApiError("protocol", "Unsupported learning language.");
    const rawSession = options.session ?? (await readLumoraSession());
    if (!rawSession) {
      return {
        ok: false,
        stale: false,
        category: "signed_out",
        error: "Not signed in to LumoraLingo.",
        cache: null
      };
    }

    let identity;
    try {
      identity = sessionIdentity(rawSession.backendOrigin, rawSession.userId);
    } catch {
      return {
        ok: false,
        stale: false,
        category: "signed_out",
        error: "LumoraLingo session is invalid.",
        cache: null
      };
    }
    const scopeKey = JSON.stringify([identity, rawSession.sessionVersion, learningLanguage]);
    const activeTask = lumoraHighlightRefreshPromises.get(scopeKey);
    if (activeTask) {
      if (!options.force) {
        return activeTask;
      }
      logLearningEvent("snapshot:wait-start", { operationId: options.operationId });
      await activeTask.catch(() => undefined);
      logLearningEvent("snapshot:wait-complete", { operationId: options.operationId });
      const currentSession = await readLumoraSession();
      let currentIdentity = null;
      try {
        currentIdentity = currentSession
          ? sessionIdentity(currentSession.backendOrigin, currentSession.userId)
          : null;
      } catch {
        currentIdentity = null;
      }
      if (
        currentIdentity !== identity ||
        String(currentSession?.sessionVersion ?? "") !== String(rawSession.sessionVersion ?? "")
      ) {
        return {
          ok: false,
          stale: false,
          category: "signed_out",
          error: "LumoraLingo session changed during highlight refresh.",
          cache: null
        };
      }
      return refreshLumoraHighlightState({
        ...options,
        session: currentSession
      });
    }

    const requestGeneration = lumoraSessionGeneration;
    const task = (async () => {
      const existing = await readLumoraHighlightCache(identity, learningLanguage);
      const validSession = rawSession ? await ensureValidLumoraAccessToken(rawSession) : null;
      if (!validSession?.accessToken) {
        const unavailable = await describeLumoraAccessFailure(rawSession);
        if (existing && unavailable.category !== "signed_out") {
          const staleCache = {
            ...existing,
            stale: true
          };
          if (!(await writeLumoraHighlightCache(staleCache, { generation: requestGeneration }))) {
            return {
              ok: false,
              stale: false,
              category: "signed_out",
              error: "LumoraLingo session changed during highlight refresh.",
              cache: null
            };
          }
          return {
            ok: true,
            stale: true,
            category: unavailable.category,
            error: unavailable.error,
            cache: staleCache
          };
        }
        return {
          ok: false,
          stale: false,
          category: unavailable.category,
          error: unavailable.error,
          cache: null
        };
      }

      if (
        requestGeneration !== lumoraSessionGeneration ||
        sessionIdentity(validSession.backendOrigin, validSession.userId) !== identity ||
        !(await storedLumoraSessionMatches(validSession, { matchSessionVersion: true }))
      ) {
        return {
          ok: false,
          stale: false,
          category: "signed_out",
          error: "LumoraLingo session changed during highlight refresh.",
          cache: null
        };
      }

      const etag = options.bypassEtag ? null : existing?.etag ?? null;

      try {
        logLearningEvent("snapshot:request-start", { operationId: options.operationId });
        const fetchSnapshot = (tag) => runLumoraAuthenticated(validSession, (session) =>
          new LumoraAuthClient({ backendOrigin: session.backendOrigin }).getHighlightState(
            session.accessToken, tag, { learningLanguage, bypassCache: !tag }
          )
        );
        let { value: result } = await fetchSnapshot(etag);
        if (result.notModified && (!etag || result.etag !== etag)) {
          ({ value: result } = await fetchSnapshot(null));
          if (result.notModified) throw new LumoraApiError("protocol", "Unconditional highlight request returned 304.");
        }
        logLearningEvent("snapshot:request-complete", { operationId: options.operationId, ok: true });
        if (result.notModified && existing && etag === existing.etag) {
          const refreshed = {
            ...existing,
            etag: result.etag ?? existing.etag,
            stale: false,
            fetchedAt: new Date().toISOString()
          };
          if (!(await writeLumoraHighlightCache(refreshed, { generation: requestGeneration }))) {
            return {
              ok: false,
              stale: false,
              category: "signed_out",
              error: "LumoraLingo session changed during highlight refresh.",
              cache: null
            };
          }
          return {
            ok: true,
            stale: false,
            cache: refreshed
          };
        }
        if (!result.snapshot) {
          throw new LumoraApiError("protocol", "Highlight state response was empty.");
        }
        const cache = buildHighlightSnapshotCache({
          identity,
          etag: result.etag,
          snapshot: result.snapshot,
          fetchedAt: new Date().toISOString(),
          stale: false
        });
        if (!(await writeLumoraHighlightCache(cache, { generation: requestGeneration }))) {
          return {
            ok: false,
            stale: false,
            category: "signed_out",
            error: "LumoraLingo session changed during highlight refresh.",
            cache: null
          };
        }
        return {
          ok: true,
          stale: false,
          cache
        };
      } catch (error) {
        logLearningEvent("snapshot:request-failed", {
          operationId: options.operationId,
          ok: false,
          category: error instanceof LumoraApiError ? error.category : "network"
        });
        if (existing) {
          const staleCache = {
            ...existing,
            stale: true
          };
          if (!(await writeLumoraHighlightCache(staleCache, { generation: requestGeneration }))) {
            return {
              ok: false,
              stale: false,
              category: "signed_out",
              error: "LumoraLingo session changed during highlight refresh.",
              cache: null
            };
          }
          return {
            ok: true,
            stale: true,
            category: error instanceof LumoraApiError ? error.category : "network",
            error: error instanceof Error ? error.message : String(error),
            cache: staleCache
          };
        }
        return {
          ok: false,
          stale: false,
          category: error instanceof LumoraApiError ? error.category : "network",
          error: error instanceof Error ? error.message : String(error),
          cache: null
        };
      }
    })();

    let trackedTask;
    trackedTask = task.finally(() => {
      if (lumoraHighlightRefreshPromises.get(scopeKey) === trackedTask) {
        lumoraHighlightRefreshPromises.delete(scopeKey);
      }
    });
    lumoraHighlightRefreshPromises.set(scopeKey, trackedTask);
    return trackedTask;
  }

  async function readLumoraHighlightCache(identity, learningLanguage = DEFAULT_LEARNING_LANGUAGE) {
    const key = highlightCacheKey(learningLanguage);
    const cache = (await chrome.storage.local.get(key))[key];
    if (!cache || cache.identity !== identity || cache.learningLanguage !== learningLanguage ||
        cache.schemaVersion !== 3 || typeof cache.revision !== "string" ||
        !Number.isFinite(Date.parse(cache.fetchedAt)) ||
        ![cache.wordbook, cache.unfamiliar, cache.mastered].every((group) =>
          [group?.words, group?.phrases].every((list) =>
            Array.isArray(list) && list.every((term) => typeof term === "string" && term.length)))) return null;
    if (cache.stale && cache.revision.startsWith("v3:optimistic:") && cache.etag === null) return cache;
    if (!/^v3:sha256:[a-f0-9]{64}$/.test(cache.revision) ||
        (cache.etag !== null && cache.etag !== `W/"highlight-state-v3-${cache.revision.slice(10)}"`)) return null;
    return cache;
  }

  async function writeLumoraHighlightCache(cache, options = {}) {
    const storageKey = highlightCacheKey(cache.learningLanguage);
    logLearningEvent("snapshot:cache-commit-queued");
    return serializeLumoraHighlightCacheCommit(async () => {
      logLearningEvent("snapshot:cache-commit-start");
      if (
        (options.generation !== undefined && options.generation !== lumoraSessionGeneration) ||
        !(await storedLumoraIdentityMatches(cache?.identity))
      ) {
        return false;
      }
      await chrome.storage.local.set({
        [storageKey]: cache
      });
      if (
        (options.generation !== undefined && options.generation !== lumoraSessionGeneration) ||
        !(await storedLumoraIdentityMatches(cache.identity))
      ) {
        const stored = await chrome.storage.local.get(storageKey);
        const currentCache = stored[storageKey];
        if (
          currentCache?.identity === cache.identity &&
          currentCache?.revision === cache.revision &&
          currentCache?.etag === cache.etag &&
          currentCache?.fetchedAt === cache.fetchedAt
        ) {
          await chrome.storage.local.remove(storageKey);
        }
        return false;
      }
      const session = await readLumoraSession();
      if (!session || sessionIdentity(session.backendOrigin, session.userId) !== cache.identity) {
        return false;
      }
      const wordbook = await effectiveLumoraWordbook(buildWordbookFromHighlightSnapshot(cache), session);
      await broadcastHighlightStateUpdate({
        source: "lumoralingo",
        opaqueWordbookKey: lumoraOpaqueWordbookKey(session, cache.identity),
        revision: wordbook.revision,
        stale: Boolean(cache.stale),
        wordbook,
        reason: "remote-refresh"
      });
      logLearningEvent("snapshot:cache-commit-complete");
      return true;
    });
  }

  async function storedLumoraIdentityMatches(identity) {
    if (!identity) {
      return false;
    }
    const stored = await chrome.storage.local.get(LUMORA_SESSION_STORAGE_KEY);
    const session = stored[LUMORA_SESSION_STORAGE_KEY];
    if (!session?.backendOrigin || !session?.userId) {
      return false;
    }
    try {
      return sessionIdentity(session.backendOrigin, session.userId) === identity;
    } catch {
      return false;
    }
  }

  async function broadcastEffectiveHighlightStateUpdate(reason, options = {}) {
    const learningLanguage = options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
    const config = await getConfig();
    const session = await readLumoraSession();
    if (session) {
      let identity = "";
      try {
        identity = sessionIdentity(session.backendOrigin, session.userId);
      } catch {
        // A reset event is sufficient when a corrupt session cannot select a cache.
      }
      const cache = identity ? await readLumoraHighlightCache(identity, learningLanguage) : null;
      const remoteWordbook = cache ? buildWordbookFromHighlightSnapshot(cache) : null;
      const wordbook = options.forceReset ? null : await effectiveLumoraWordbook(remoteWordbook, session);
      return broadcastHighlightStateUpdate({
        source: "lumoralingo",
        opaqueWordbookKey: lumoraOpaqueWordbookKey(session, identity),
        revision: wordbook?.revision ?? null,
        stale: !cache || Boolean(cache.stale),
        wordbook,
        reset: Boolean(options.forceReset),
        reason
      });
    }

    const localWordbook = buildLocalWordbook(await getLocalWordbookState(), learningLanguage);
    const useLocal = localWordbookHasEntries(localWordbook) || shouldUseLocalWordbookOnly(config);
    return broadcastHighlightStateUpdate({
      source: useLocal ? "local" : "mock-backend",
      opaqueWordbookKey: useLocal
        ? LOCAL_OPAQUE_WORDBOOK_KEY
        : mockBackendOpaqueWordbookKey(config),
      revision: useLocal ? localWordbook.revision ?? null : null,
      stale: false,
      wordbook: !options.forceReset && useLocal ? localWordbook : null,
      reset: Boolean(options.forceReset || !useLocal),
      reason
    });
  }

  async function broadcastHighlightStateUpdate(update) {
    const message = {
      type: "OWH_HIGHLIGHT_STATE_UPDATED",
      learningLanguage: update.wordbook?.lang,
      source: update.source,
      opaqueWordbookKey: update.opaqueWordbookKey
    };
    if (update.reset) {
      message.reset = true;
    } else {
      if (update.revision !== null && update.revision !== undefined) {
        message.revision = update.revision;
      }
      message.stale = Boolean(update.stale);
      if (update.wordbook) {
        message.wordbook = update.wordbook;
      }
    }
    if (update.reason) {
      message.reason = update.reason;
    }

    const descriptor = {
      source: update.source,
      opaqueWordbookKey: update.opaqueWordbookKey
    };
    if (!chrome.tabs?.query) {
      return descriptor;
    }
    logLearningEvent("snapshot:broadcast-start");
    const tabs = await chrome.tabs.query({}).catch(() => []);
    logLearningEvent("snapshot:broadcast-dispatch", { actualCount: tabs.length });
    await Promise.all(
      (tabs ?? []).map(
        (tab) =>
          new Promise((resolve) => {
            if (!tab?.id) {
              resolve();
              return;
            }
            chrome.tabs.sendMessage(tab.id, message, () => {
              logLearningEvent("snapshot:broadcast-tab-complete", { ok: !chrome.runtime.lastError });
              resolve();
            });
          })
      )
    );
    logLearningEvent("snapshot:broadcast-complete");
    return descriptor;
  }

  async function ensureValidLumoraAccessToken(session) {
    if (!session) {
      return null;
    }
    if (!shouldRefreshAccessToken(session) && session.accessToken) {
      return session;
    }
    return refreshLumoraSession(session);
  }

  async function refreshLumoraSession(session) {
    if (!session?.refreshToken || !session.backendOrigin) {
      logSessionEvent("invalid-session-cleared", {
        reasonCode: "missing-refresh-state"
      }, "warning");
      await clearLumoraSessionStateIfCurrent(session);
      return null;
    }
    let identity;
    try {
      identity = sessionIdentity(session.backendOrigin, session.userId);
    } catch {
      logSessionEvent("invalid-session-cleared", {
        reasonCode: "invalid-session-identity"
      }, "warning");
      await clearLumoraSessionStateIfCurrent(session);
      return null;
    }
    const activeTask = lumoraRefreshPromises.get(identity);
    if (activeTask) {
      return activeTask;
    }

    const refreshGeneration = lumoraSessionGeneration;
    const startedAt = performance.now();
    logSessionEvent("refresh-start");
    const task = (async () => {
      try {
        const client = new LumoraAuthClient({ backendOrigin: session.backendOrigin });
        if (session.authProtocol === "extension") {
          const current = await readLumoraSession();
          if (
            !current || refreshGeneration !== lumoraSessionGeneration ||
            current.sessionVersion !== session.sessionVersion ||
            sessionIdentity(current.backendOrigin, current.userId) !== identity
          ) return null;
          if (current.refreshToken !== session.refreshToken) return current;
          // A persisted marker means the previous worker may have sent this token.
          // Never replay it after an uncertain response or worker restart.
          if (current.refreshPending) {
            await clearLumoraSessionStateIfCurrent(current);
            return null;
          }
          const reserved = await serializeLumoraSessionCommit(async () => {
            if (refreshGeneration !== lumoraSessionGeneration ||
              !(await storedLumoraSessionMatches(session, { matchRefreshToken: true, matchSessionVersion: true }))) {
              return false;
            }
            const stored = await chrome.storage.local.get(LUMORA_SESSION_STORAGE_KEY);
            await chrome.storage.local.set({
              [LUMORA_SESSION_STORAGE_KEY]: { ...stored[LUMORA_SESSION_STORAGE_KEY], refreshPending: true }
            });
            return true;
          });
          if (!reserved) return null;
        }
        const tokens = session.authProtocol === "extension"
          ? await client.refreshExtension(session.refreshToken)
          : await client.refresh(session.refreshToken);
        if (
          refreshGeneration !== lumoraSessionGeneration ||
          !(await storedLumoraSessionMatches(session, {
            matchRefreshToken: true,
            matchSessionVersion: true,
            matchAccessToken: true
          }))
        ) {
          logSessionEvent("refresh-superseded", {
            durationMs: performance.now() - startedAt
          }, "warning");
          return null;
        }
        const next = {
          ...session,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: Date.now() + tokens.expiresIn * 1000
        };
        const committed = await serializeLumoraSessionCommit(async () => {
          if (
            refreshGeneration !== lumoraSessionGeneration ||
            !(await storedLumoraSessionMatches(session, {
              matchRefreshToken: true,
              matchSessionVersion: true,
              matchAccessToken: true
            }))
          ) {
            return false;
          }
          await writeLumoraSession(next);
          if (refreshGeneration !== lumoraSessionGeneration) {
            await clearLumoraSessionStorage();
            return false;
          }
          return true;
        });
        logSessionEvent(committed ? "refresh-complete" : "refresh-superseded", {
          ok: committed,
          durationMs: performance.now() - startedAt
        }, committed ? "info" : "warning");
        return committed ? next : null;
      } catch (error) {
        const terminalError = session.authProtocol === "extension" || isTerminalLumoraRefreshError(error);
        const sessionCleared = terminalError && refreshGeneration === lumoraSessionGeneration
          ? await clearLumoraSessionStateIfCurrent(session)
          : false;
        const event = sessionCleared
          ? "refresh-rejected-session-cleared"
          : terminalError
            ? "refresh-rejected-session-superseded"
            : "refresh-failed-session-preserved";
        logSessionEvent(
          event,
          {
            ok: false,
            reasonCode: error instanceof LumoraApiError ? error.category : error?.name ?? "unknown-error",
            statusCode: Number.isFinite(error?.status) ? String(error.status) : "none",
            durationMs: performance.now() - startedAt
          },
          "warning"
        );
        return null;
      }
    })();

    let trackedTask;
    trackedTask = task.finally(() => {
      if (lumoraRefreshPromises.get(identity) === trackedTask) {
        lumoraRefreshPromises.delete(identity);
      }
    });
    lumoraRefreshPromises.set(identity, trackedTask);
    return trackedTask;
  }

  async function ensureLumoraHostPermission(backendOrigin) {
    const originPattern = `${backendOrigin}/*`;
    if (!chrome.permissions?.contains) {
      return { granted: true };
    }
    try {
      const url = new URL(backendOrigin);
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
        return { granted: true };
      }
    } catch {
      return { granted: false };
    }
    const already = await chrome.permissions.contains({ origins: [originPattern] }).catch(() => false);
    return { granted: Boolean(already) };
  }

  function lumoraProviderErrorResponse(error) {
    if (error instanceof LumoraApiError) {
      return {
        ok: false,
        status: error.message === "Request timed out." ? "timeout" : error.status ?? error.category,
        error: error.message
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      status: error?.name === "AbortError" ? "timeout" : "provider-error",
      error: message
    };
  }

  return Object.freeze({
    afterWordbookMutation,
    broadcastEffectiveHighlightStateUpdate,
    ensureValidLumoraAccessToken,
    generateLumoraInlineGlosses,
    getLumoraDictionarySourcesPublic,
    getLumoraHighlightState,
    getLumoraHighlightStatePublic,
    getLumoraSessionPublic,
    loginLumoraAccount,
    logoutLumoraAccount,
    lookupLumoraDictionaryProvider,
    lookupLumoraExplanation,
    lumoraOpaqueWordbookKey,
    readLumoraSession,
    refreshLumoraHighlightStatePublic,
    resolveLumoraDictionarySelection,
    runLumoraAuthenticated,
    storedLumoraSessionMatches,
    withValidLumoraClient
  });
}
