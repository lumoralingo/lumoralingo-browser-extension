import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  canonicalizeText, identifyLexicalItem, resolveLanguageContext, DEFAULT_LEARNING_LANGUAGE
} from "@lumoralingo/language-core";
import { isVocabularyLogRequest, isLexicalMasteryRequest } from "@lumoralingo/language-core/contracts";

export interface BackendRequestLog {
  method: string;
  path: string;
  query: Record<string, string[]>;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  receivedAt: string;
}

export interface StartedMockBackend {
  baseUrl: string;
  apiBaseUrl: string;
  port: number;
  requests: BackendRequestLog[];
  close: () => Promise<void>;
}

export interface StartMockBackendOptions {
  host?: string;
  port?: number;
  token?: string;
}

interface MockVocabularyLog {
  id: number;
  word: string;
  source_type: string;
  source_id: string | null;
  source_title: string | null;
  chapter_title: string | null;
  source_label: string;
  context_sentence: string | null;
  created_at: string;
  lookup_count: number;
  first_looked_up_at: string;
  last_looked_up_at: string;
  is_mastered: boolean;
}

interface MockWordbook {
  id: number;
  lifetime_id: string;
  name: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  entries: Set<string>;
}

const DEFAULT_TOKEN = "test-token";
const LUMORA_ACCESS_TOKEN = "lumora-access-token";
const LUMORA_REFRESH_TOKEN = "lumora-refresh-token";
const LUMORA_EMAIL = "learner@example.com";
const LUMORA_ENABLED_DICTIONARY_SOURCE_IDS = ["free_ecdict", "free_wiktextract_en"];
const MOCK_DICTIONARY_AUDIO_WAV = createSilentWav();

const wordbook = {
  revision: "mock-v0.1",
  lang: "en",
  words: [
    {
      id: "w_resilient",
      surface: "resilient",
      variants: ["resilience", "resiliency"],
      status: "learning",
      priority: 0.9,
      highlight: true
    },
    {
      id: "w_study",
      surface: "study",
      variants: ["studies", "studied", "studying"],
      status: "learning",
      priority: 0.8,
      highlight: true
    },
    {
      id: "w_run",
      surface: "run",
      variants: ["ran"],
      status: "learning",
      priority: 0.7,
      highlight: true
    },
    {
      id: "w_art",
      surface: "art",
      variants: [],
      status: "learning",
      priority: 0.6,
      highlight: true
    },
    {
      id: "w_context",
      surface: "context",
      variants: ["contexts"],
      status: "learning",
      priority: 0.5,
      highlight: true
    },
    {
      id: "w_timeout",
      surface: "timeout",
      variants: [],
      status: "learning",
      priority: 0.4,
      highlight: true
    },
    {
      id: "w_mastered",
      surface: "mastered",
      variants: ["mastery"],
      status: "mastered",
      priority: 0.1,
      highlight: false
    }
  ]
};

export async function startMockBackend(options: StartMockBackendOptions = {}): Promise<StartedMockBackend> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 5123;
  const token = options.token ?? DEFAULT_TOKEN;
  const requests: BackendRequestLog[] = [];
  const lookupCounts = new Map<string, number>();
  const inlineGlossRequestCounts = new Map<string, number>();
  let lumoraAccessToken = LUMORA_ACCESS_TOKEN;
  let lumoraRefreshCount = 0;
  let extensionRefreshToken = "";
  const extensionCodes = new Map<string, { redirect: string; challenge: string }>();
  const receipts = new Map<string, { digest: string; result: object }>();
  let lumoraHighlightState = createLumoraHighlightState();
  let lumoraVocabularyLogs = createLumoraVocabularyLogs();
  let lumoraEvidence = createLumoraEvidence(
    lumoraHighlightState,
    lumoraVocabularyLogs
  );
  let failLumoraHighlightState = false;
  let phraseAiEnabled = false;
  let explanationDelayMs = 0;
  let explanationAborts = 0;
  let failLumoraRefresh = false;
  let failNextLumoraRefresh = false;
  let failNextLumoraVocabularyMutation = false;
  let failNextLumoraWordbookImport = false;
  let nextWordbookId = 1;
  const lumoraWordbooks = new Map<number, MockWordbook>();

  function refreshWordbookHighlights() {
    const highlights = createLumoraHighlightState().wordbook;
    for (const book of lumoraWordbooks.values()) {
      if (book.is_active) {
        for (const entry of book.entries) {
          addUnique(highlights[identifyLexicalItem(entry).itemType === "phrase" ? "phrases" : "words"], entry);
        }
      }
    }
    lumoraHighlightState.wordbook = highlights;
    updateLumoraHighlightRevision(lumoraHighlightState);
  }

  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", `http://${host}`);
    const body = await readJsonBody(request);
    requests.push({
      method: request.method ?? "GET",
      path: requestUrl.pathname,
      query: Object.fromEntries(
        [...new Set(requestUrl.searchParams.keys())].map((key) => [key,
          requestUrl.pathname === "/auth/extension/authorize" && !["client_id", "response_type", "code_challenge_method"].includes(key)
            ? ["[redacted]"] : requestUrl.searchParams.getAll(key)])
      ),
      headers: request.headers,
      body: requestUrl.pathname.startsWith("/api/auth/extension/") && body && typeof body === "object"
        ? Object.fromEntries(Object.entries(body).map(([key, value]) => [key,
          ["grant_type", "client_id"].includes(key) ? value : "[redacted]"])) : body,
      receivedAt: new Date().toISOString()
    });

    if (requestUrl.pathname === "/__health") {
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__requests") {
      writeJson(response, 200, { requests });
      return;
    }

    if (requestUrl.pathname === "/__reset" && request.method === "POST") {
      requests.length = 0;
      lookupCounts.clear();
      inlineGlossRequestCounts.clear();
      lumoraAccessToken = LUMORA_ACCESS_TOKEN;
      lumoraRefreshCount = 0;
      extensionRefreshToken = "";
      extensionCodes.clear();
      receipts.clear();
      lumoraHighlightState = createLumoraHighlightState();
      lumoraVocabularyLogs = createLumoraVocabularyLogs();
      lumoraEvidence = createLumoraEvidence(
        lumoraHighlightState,
        lumoraVocabularyLogs
      );
      failLumoraHighlightState = false;
      phraseAiEnabled = false;
      explanationDelayMs = 0;
      explanationAborts = 0;
      failLumoraRefresh = false;
      failNextLumoraRefresh = false;
      failNextLumoraVocabularyMutation = false;
      failNextLumoraWordbookImport = false;
      nextWordbookId = 1;
      lumoraWordbooks.clear();
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__lumora-phrase-ai") {
      if (request.method === "POST") {
        const settings = body as { enabled?: boolean; delayMs?: number } | null;
        phraseAiEnabled = settings?.enabled === true;
        explanationDelayMs = Math.max(0, Math.min(10_000, Number(settings?.delayMs) || 0));
      }
      writeJson(response, 200, { enabled: phraseAiEnabled, aborted: explanationAborts });
      return;
    }

    if (requestUrl.pathname === "/__restore-lumora-highlight" && request.method === "POST") {
      failLumoraHighlightState = false;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__fail-lumora-highlight" && request.method === "POST") {
      failLumoraHighlightState = true;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (
      requestUrl.pathname === "/__fail-next-lumora-vocabulary" &&
      request.method === "POST"
    ) {
      failNextLumoraVocabularyMutation = true;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__fail-next-lumora-wordbook-import" && request.method === "POST") {
      failNextLumoraWordbookImport = true;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__fail-next-lumora-refresh" && request.method === "POST") {
      failNextLumoraRefresh = true;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__fail-lumora-refresh" && request.method === "POST") {
      failLumoraRefresh = true;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__restore-lumora-refresh" && request.method === "POST") {
      failLumoraRefresh = false;
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__expire-lumora-access" && request.method === "POST") {
      lumoraAccessToken = "expired-lumora-access-token";
      writeJson(response, 200, { ok: true });
      return;
    }

    // Synthetic website approval for tests; the browser still uses its real identity API.
    if (requestUrl.pathname === "/auth/extension/authorize" && request.method === "GET") {
      const query = requestUrl.searchParams;
      const redirect = query.get("redirect_uri") ?? "";
      const challenge = query.get("code_challenge") ?? "";
      const state = query.get("state") ?? "";
      if (query.get("client_id") !== "lumoralingo-extension" || query.get("response_type") !== "code" ||
        query.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
        !/^[A-Za-z0-9_-]{43}$/.test(state) ||
        !/^https:\/\/[a-p]{32}\.chromiumapp\.org\/oauth\/callback$/.test(redirect)) {
        writeJson(response, 400, { error: "invalid_request" });
        return;
      }
      const code = randomBytes(32).toString("base64url");
      extensionCodes.set(code, { redirect, challenge });
      const callback = new URL(redirect);
      callback.search = new URLSearchParams({ code, state }).toString();
      // An absent fragment inherits the authorization window's marker on a
      // browser redirect; explicitly clear it for the strict callback parser.
      callback.hash = "#";
      response.writeHead(302, { Location: callback.href, "Cache-Control": "no-store" });
      response.end();
      return;
    }

    if (requestUrl.pathname === "/api/auth/extension/token" && request.method === "POST") {
      const fields = body as Record<string, string>;
      if (fields?.client_id !== "lumoralingo-extension") {
        writeJson(response, 400, { error: "invalid_client" });
        return;
      }
      if (fields.grant_type === "authorization_code") {
        const authorization = extensionCodes.get(fields.code);
        extensionCodes.delete(fields.code);
        if (!authorization || authorization.redirect !== fields.redirect_uri ||
          authorization.challenge !== createHash("sha256").update(fields.code_verifier ?? "").digest("base64url")) {
          writeJson(response, 400, { error: "invalid_grant" });
          return;
        }
      } else if (fields.grant_type === "refresh_token") {
        if (failLumoraRefresh || failNextLumoraRefresh) {
          failNextLumoraRefresh = false;
          writeJson(response, 503, { error: "temporarily_unavailable" });
          return;
        }
        if (!extensionRefreshToken || fields.refresh_token !== extensionRefreshToken) {
          writeJson(response, 400, { error: "invalid_grant" });
          return;
        }
      } else {
        writeJson(response, 400, { error: "invalid_request" });
        return;
      }
      extensionRefreshToken = randomBytes(32).toString("base64url");
      lumoraAccessToken = `${LUMORA_ACCESS_TOKEN}-${++lumoraRefreshCount}`;
      writeJson(response, 200, {
        access_token: lumoraAccessToken, refresh_token: extensionRefreshToken,
        token_type: "bearer", expires_in: 3600
      }, { "Cache-Control": "no-store" });
      return;
    }

    if (requestUrl.pathname === "/api/auth/extension/revoke" && request.method === "POST") {
      if ((body as Record<string, string>)?.token === extensionRefreshToken) {
        extensionRefreshToken = "";
        lumoraAccessToken = "revoked-extension-session";
      }
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      return;
    }

    if (requestUrl.pathname === "/api/auth/login" && request.method === "POST") {
      const loginBody = body as { email?: string; password?: string };
      if (loginBody.email !== LUMORA_EMAIL || loginBody.password !== "secret") {
        writeJson(response, 401, { detail: "Invalid email or password" });
        return;
      }
      lumoraAccessToken = LUMORA_ACCESS_TOKEN;
      lumoraRefreshCount = 0;
      writeJson(response, 200, {
        access_token: lumoraAccessToken,
        refresh_token: LUMORA_REFRESH_TOKEN,
        token_type: "bearer",
        expires_in: 3600
      });
      return;
    }

    if (requestUrl.pathname === "/api/auth/refresh" && request.method === "POST") {
      if (failLumoraRefresh || failNextLumoraRefresh) {
        failNextLumoraRefresh = false;
        writeJson(response, 503, { detail: "Session refresh is temporarily unavailable" });
        return;
      }
      const refreshBody = body as { refresh_token?: string };
      if (refreshBody.refresh_token !== LUMORA_REFRESH_TOKEN) {
        writeJson(response, 401, { detail: "Refresh token is invalid" });
        return;
      }
      lumoraRefreshCount += 1;
      lumoraAccessToken = `${LUMORA_ACCESS_TOKEN}-${lumoraRefreshCount}`;
      writeJson(response, 200, {
        access_token: lumoraAccessToken,
        refresh_token: LUMORA_REFRESH_TOKEN,
        token_type: "bearer",
        expires_in: 3600
      });
      return;
    }

    if (requestUrl.pathname === "/api/auth/me" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      writeJson(response, 200, { id: 42, email: LUMORA_EMAIL, is_active: true });
      return;
    }

    if (requestUrl.pathname === "/api/auth/logout" && request.method === "POST") {
      writeJson(response, 200, { status: "ok" });
      return;
    }

    if (request.method === "GET" && ["/api/learning/highlight-state", "/api/vocabulary/logs", "/api/settings/wordbooks"]
      .includes(requestUrl.pathname) && requestUrl.searchParams.get("learning_language") !== DEFAULT_LEARNING_LANGUAGE) {
      writeJson(response, 422, { detail: "Invalid learning language." });
      return;
    }

    if (requestUrl.pathname === "/api/learning/highlight-state" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      if (failLumoraHighlightState) {
        writeJson(response, 503, { detail: "Highlight state is temporarily unavailable" });
        return;
      }
      const etag = `W/"highlight-state-v3-${lumoraHighlightState.revision.slice(10)}"`;
      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304, { ETag: etag });
        response.end();
        return;
      }
      writeJson(response, 200, lumoraHighlightState, { ETag: etag });
      return;
    }

    if (requestUrl.pathname === "/api/settings/preferences" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      writeJson(response, 200, {
        schema_version: 1,
        revision: 7,
        preferences: {
          enabledDictionarySourceIds: LUMORA_ENABLED_DICTIONARY_SOURCE_IDS
        },
        field_updated_at: {},
        updated_at: "2026-07-20T00:00:00Z"
      });
      return;
    }

    if (requestUrl.pathname === "/api/settings/ai-consent" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      writeJson(response, 200, { choices: [{ feature: "phrase", enabled: phraseAiEnabled }] },
        { "Cache-Control": "private, no-store" });
      return;
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/reading/wordwise/extension") {
      const { learning_language, items } = (body ?? {}) as {
        learning_language?: string; items?: Array<{ id: string; term: string; context: string }>
      };
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
      } else if (!phraseAiEnabled) {
        writeJson(response, 403, { error: "ai.consent.required" });
      } else if (learning_language !== DEFAULT_LEARNING_LANGUAGE || !Array.isArray(items) ||
          !items.length || items.length > 8 || items.some((item) => !item?.id || !item.term || !item.context) ||
          new Set(items.map(({ id }) => id)).size !== items.length) {
        writeJson(response, 422, { detail: "Invalid Word Wise request." });
      } else {
        writeJson(response, 200, { items: items.map(({ id }) => ({ id, status: "ready", gloss: "helpful" })) });
      }
      return;
    }

    if (request.method === "POST" && (requestUrl.pathname === "/api/sentence-study/explain-word" ||
      requestUrl.pathname === "/api/dictionary/explain-selection")) {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      if (!phraseAiEnabled) {
        writeJson(response, 403, { error: "ai.consent.required", message: "AI permission is required." });
        return;
      }
      const { text, stage, learning_language } = (body ?? {}) as { text?: string; stage?: string; learning_language?: string };
      if (learning_language !== DEFAULT_LEARNING_LANGUAGE) {
        writeJson(response, 422, { detail: "Invalid learning language." });
        return;
      }
      if (typeof text !== "string" || !text.trim()) {
        writeJson(response, 422, { detail: "Selected text is required." });
        return;
      }
      const accept = request.headers.accept ?? "";
      const selectionOnly = requestUrl.pathname === "/api/dictionary/explain-selection";
      const label = selectionOnly ? "Account selection explanation" : "Account contextual explanation";
      if (selectionOnly && !accept.includes("text/event-stream")) {
        writeJson(response, 200, { stage, explanation: `${label} for ${text}.` });
        return;
      }
      const staged = accept === "text/event-stream; profile=lumora-context-stages-v1";
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      const event = (payload: object) => `data: ${JSON.stringify(payload)}\n\n`;
      const chunk = (content: string) => event({ type: "chunk", content });
      response.write(staged ? chunk("## E") + chunk(`N\n${label}`) : chunk(label));
      const finish = setTimeout(() => {
        const supplemental = staged ? chunk(`\n## SE\nA simpler explanation for ${text}.`) +
          chunk("\n## LOCAL\n这是详细解释。") : "";
        response.end(chunk(` for ${text}.`) + supplemental + event({ type: "done" }));
      }, explanationDelayMs);
      response.on("close", () => {
        clearTimeout(finish);
        if (!response.writableEnded) explanationAborts += 1;
      });
      return;
    }

    if (requestUrl.pathname === "/api/dictionary/sources" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      writeJson(response, 200, {
        items: [
          dictionarySourceSummary("free_ecdict", "ECDICT", "free"),
          dictionarySourceSummary("free_wiktextract_en", "Wiktextract", "free"),
          dictionarySourceSummary("local_private", "Private Dictionary", "local")
        ],
        runtime: {
          state: "ready",
          source_count: 3,
          queryable_source_count: 3,
          issues: []
        }
      });
      return;
    }

    const lumoraDictionaryAudioPaths = new Set([
      "/api/dictionary/sources/free_ecdict/assets/audio/take-care-uk.wav",
      "/api/dictionary/sources/free_ecdict/assets/audio/take-care-us.wav"
    ]);
    if (lumoraDictionaryAudioPaths.has(requestUrl.pathname) && request.method === "GET") {
      response.writeHead(200, {
        "accept-ranges": "bytes",
        "access-control-allow-origin": "*",
        "cache-control": "public, max-age=3600",
        "content-length": String(MOCK_DICTIONARY_AUDIO_WAV.length),
        "content-type": "audio/wav",
        "x-content-type-options": "nosniff"
      });
      response.end(MOCK_DICTIONARY_AUDIO_WAV);
      return;
    }

    const lumoraDictionaryLookupPrefix = "/api/dictionary/sources/lookup/";
    if (requestUrl.pathname.startsWith(lumoraDictionaryLookupPrefix) && request.method === "GET") {
      if (requestUrl.searchParams.get("learning_language") !== DEFAULT_LEARNING_LANGUAGE) {
        writeJson(response, 422, { detail: "Invalid dictionary language." });
        return;
      }
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      let lookupWord: string;
      try {
        lookupWord = decodeURIComponent(requestUrl.pathname.slice(lumoraDictionaryLookupPrefix.length));
      } catch {
        writeJson(response, 400, { detail: "Invalid dictionary lookup term" });
        return;
      }
      writeJson(
        response,
        200,
        lumoraDictionaryLookupResultFor(
          lookupWord,
          requestUrl.searchParams.getAll("source_id")
        )
      );
      return;
    }

    if (requestUrl.pathname === "/api/content/activity" && request.method === "POST") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      const activity = body as {
        source_type?: string;
        source_id?: string;
        mode?: string;
        local_date?: string;
        active_seconds_delta?: number;
      };
      if (
        activity.source_type !== "youtube" ||
        activity.source_id !== "youtube" ||
        activity.mode !== "youtube" ||
        !isCalendarDate(activity.local_date) ||
        !Number.isSafeInteger(activity.active_seconds_delta) ||
        Number(activity.active_seconds_delta) < 1 ||
        Number(activity.active_seconds_delta) > 300
      ) {
        writeJson(response, 422, { detail: "YouTube content activity payload is malformed" });
        return;
      }
      writeJson(response, 200, { status: "ok" });
      return;
    }

    if (requestUrl.pathname === "/api/vocabulary/logs" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      const limit = boundedInteger(requestUrl.searchParams.get("limit"), 100, 1, 500);
      const offset = boundedInteger(requestUrl.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
      const beforeCreatedAt = requestUrl.searchParams.get("before_created_at");
      const beforeIdRaw = requestUrl.searchParams.get("before_id");
      if ((beforeCreatedAt === null) !== (beforeIdRaw === null)) {
        writeJson(response, 422, { detail: "History cursor pair is incomplete" });
        return;
      }
      let pageSource = lumoraVocabularyLogs;
      if (beforeCreatedAt !== null && beforeIdRaw !== null) {
        const beforeTime = Date.parse(beforeCreatedAt);
        const beforeId = Number(beforeIdRaw);
        if (!Number.isFinite(beforeTime) || !Number.isSafeInteger(beforeId) || beforeId < 1 || offset > 0) {
          writeJson(response, 422, { detail: "History cursor is malformed" });
          return;
        }
        pageSource = lumoraVocabularyLogs.filter((item) => {
          const itemTime = Date.parse(item.created_at);
          return itemTime < beforeTime || (itemTime === beforeTime && item.id < beforeId);
        });
      }
      writeJson(response, 200, pageSource.slice(offset, offset + limit).map((row) => ({
        ...row, ...wireIdentity(row.word)
      })));
      return;
    }

    if (requestUrl.pathname === "/api/vocabulary/log" && request.method === "POST") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      if (failNextLumoraVocabularyMutation) {
        failNextLumoraVocabularyMutation = false;
        writeJson(response, 503, {
          detail: "Vocabulary service is temporarily unavailable"
        });
        return;
      }
      if (!isVocabularyLogRequest(body) || !body.word.trim() ||
          resolveLanguageContext({ contentLanguage: body.content_language }).learningLanguage !== body.learning_language ||
          wireIdentity(body.word).item_type !== body.item_type) {
        writeJson(response, 422, { detail: "Invalid lexical identity." });
        return;
      }
      const mutationBody = body;
      const digest = requestDigest(body);
      const prior = receipts.get(`vocabulary:${body.operation_id}`);
      if (prior) {
        if (prior.digest === digest) writeJson(response, 200, prior.result);
        else writeJson(response, 409, { detail: "Conflicting operation." });
        return;
      }
      const canonical = canonicalizeLumoraEntry(mutationBody.word);
      const kind = body.item_type === "phrase" ? "phrases" : "words";
      const wasUnfamiliar = lumoraHighlightState.unfamiliar[kind].includes(canonical);
      const isMastered = lumoraHighlightState.mastered[kind].includes(canonical);
      lumoraEvidence[kind].add(canonical);
      if (!wasUnfamiliar && !isMastered) {
        addUnique(lumoraHighlightState.unfamiliar[kind], canonical);
        updateLumoraHighlightRevision(lumoraHighlightState);
      }
      const sourceType = mutationBody.source_type ?? "browser_extension";
      const sourceId = mutationBody.source_id ?? null;
      const contextSentence = mutationBody.context_sentence?.trim() || null;
      const existingLog = lumoraVocabularyLogs.find((item) =>
        canonicalizeLumoraEntry(item.word) === canonical &&
        item.source_type === sourceType &&
        item.source_id === sourceId &&
        (item.context_sentence?.trim() || null) === contextSentence
      );
      const lookedUpAt = new Date().toISOString();
      let status = "logged";
      let historyLog: MockVocabularyLog;
      if (existingLog) {
        historyLog = existingLog;
        const elapsedMs = Date.parse(lookedUpAt) - Date.parse(existingLog.last_looked_up_at);
        if (elapsedMs < 60_000) {
          status = "duplicate_skipped";
        } else {
          existingLog.lookup_count += 1;
          existingLog.last_looked_up_at = lookedUpAt;
          existingLog.created_at = lookedUpAt;
          status = "repeat_recorded";
        }
      } else {
        const historyId = Math.max(0, ...lumoraVocabularyLogs.map((item) => item.id)) + 1;
        historyLog = {
          id: historyId,
          word: mutationBody.word,
          source_type: sourceType,
          source_id: sourceId,
          source_title: mutationBody.source_title ?? null,
          chapter_title: mutationBody.chapter_title ?? null,
          source_label: mutationBody.chapter_title ?? mutationBody.source_title ?? sourceId ?? "Web page",
          context_sentence: contextSentence,
          created_at: lookedUpAt,
          lookup_count: 1,
          first_looked_up_at: lookedUpAt,
          last_looked_up_at: lookedUpAt,
          is_mastered: isMastered
        };
        lumoraVocabularyLogs.push(historyLog);
      }
      lumoraVocabularyLogs.sort((left, right) =>
        Date.parse(right.last_looked_up_at) - Date.parse(left.last_looked_up_at) || right.id - left.id
      );
      const result = {
        ...wireIdentity(mutationBody.word), operation_id: body.operation_id, status, id: historyLog.id,
        lookup_count: historyLog.lookup_count,
        first_looked_up_at: historyLog.first_looked_up_at, last_looked_up_at: historyLog.last_looked_up_at
      };
      receipts.set(`vocabulary:${body.operation_id}`, { digest, result });
      writeJson(response, 200, result);
      return;
    }

    if (requestUrl.pathname === "/api/vocabulary/mastery" && request.method === "PUT") {
      if (failNextLumoraVocabularyMutation) {
        failNextLumoraVocabularyMutation = false;
        writeJson(response, 503, { detail: "Simulated mastery failure" });
        return;
      }
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      if (!isLexicalMasteryRequest(body) || !body.operation_id || !body.text.trim() ||
          wireIdentity(body.text).item_type !== body.item_type) {
        writeJson(response, 422, { detail: "Invalid mastery identity." });
        return;
      }
      const digest = requestDigest(body);
      const prior = receipts.get(`mastery:${body.operation_id}`);
      if (prior) {
        if (prior.digest === digest) writeJson(response, 200, prior.result);
        else writeJson(response, 409, { detail: "Conflicting operation." });
        return;
      }
      const mutationBody = body;
      const canonical = canonicalizeLumoraEntry(mutationBody.text);
      const kind = mutationBody.item_type === "phrase" ? "phrases" : "words";
      const before = JSON.stringify({
        unfamiliar: lumoraHighlightState.unfamiliar[kind],
        mastered: lumoraHighlightState.mastered[kind]
      });
      if (mutationBody.mastered) {
        removeValue(lumoraHighlightState.unfamiliar[kind], canonical);
        addUnique(lumoraHighlightState.mastered[kind], canonical);
      } else {
        removeValue(lumoraHighlightState.mastered[kind], canonical);
        if (lumoraEvidence[kind].has(canonical)) {
          addUnique(lumoraHighlightState.unfamiliar[kind], canonical);
        }
      }
      for (const item of lumoraVocabularyLogs) {
        if (canonicalizeLumoraEntry(item.word) === canonical) {
          item.is_mastered = mutationBody.mastered;
        }
      }
      const after = JSON.stringify({
        unfamiliar: lumoraHighlightState.unfamiliar[kind],
        mastered: lumoraHighlightState.mastered[kind]
      });
      if (before !== after) {
        updateLumoraHighlightRevision(lumoraHighlightState);
      }
      const result = { ...wireIdentity(body.text), operation_id: body.operation_id, mastered: body.mastered };
      receipts.set(`mastery:${body.operation_id}`, { digest, result });
      writeJson(response, 200, result);
      return;
    }

    if (requestUrl.pathname === "/api/settings/wordbooks" && request.method === "GET") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      writeJson(response, 200, { learning_language: DEFAULT_LEARNING_LANGUAGE, items: Array.from(lumoraWordbooks.values(), mockWordbookSummary) });
      return;
    }

    if (requestUrl.pathname === "/api/settings/wordbooks/import" && request.method === "POST") {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      if (failNextLumoraWordbookImport) {
        failNextLumoraWordbookImport = false;
        writeJson(response, 503, { detail: "Simulated wordbook upload failure" });
        return;
      }
      let file: FormDataEntryValue | null = null;
      if (typeof body === "string") {
        const form = await new Response(body, {
          headers: { "content-type": request.headers["content-type"] ?? "" }
        }).formData().catch(() => null);
        if (form?.get("learning_language") !== DEFAULT_LEARNING_LANGUAGE) {
          writeJson(response, 422, { detail: "Wordbook language is required." });
          return;
        }
        file = form?.get("file") ?? null;
      }
      if (!(file instanceof File) || !/\.txt$/iu.test(file.name)) {
        writeJson(response, 422, { detail: "The fixture expects a TXT wordbook upload" });
        return;
      }
      const name = file.name.slice(0, -4).trim();
      const entries = (await file.text()).split(/\r?\n/).map(canonicalizeLumoraEntry).filter(Boolean);
      if (!name || entries.length === 0) {
        writeJson(response, 422, { detail: "Wordbook name and entries are required" });
        return;
      }
      const existing = Array.from(lumoraWordbooks.values()).find((book) => book.name.toLowerCase() === name.toLowerCase());
      const book = existing ?? {
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        id: nextWordbookId++, lifetime_id: randomUUID(), name, is_active: true, entries: new Set<string>()
      };
      const previousCount = book.entries.size;
      for (const entry of entries) {
        book.entries.add(entry);
      }
      const importedCount = book.entries.size - previousCount;
      book.updated_at = new Date().toISOString();
      book.is_active = true;
      lumoraWordbooks.set(book.id, book);
      refreshWordbookHighlights();
      writeJson(response, 200, {
        item: mockWordbookSummary(book),
        created: !existing,
        imported_count: importedCount,
        duplicate_count: entries.length - importedCount,
        skipped_count: 0,
        total_count: book.entries.size
      });
      return;
    }

    const wordbookMutation = /^\/api\/settings\/wordbooks\/(\d+)(\/active)?$/u.exec(requestUrl.pathname);
    if (wordbookMutation && request.method === (wordbookMutation[2] ? "PATCH" : "DELETE")) {
      if (!isLumoraAuthorized(request, lumoraAccessToken)) {
        writeJson(response, 401, { detail: "Not authenticated" });
        return;
      }
      const bookId = Number(wordbookMutation[1]);
      const book = lumoraWordbooks.get(bookId);
      const fields = body as { book_lifetime_id?: string; is_active?: boolean; learning_language?: string } | null;
      const language = wordbookMutation[2] ? fields?.learning_language : requestUrl.searchParams.get("learning_language");
      if (language !== DEFAULT_LEARNING_LANGUAGE) {
        writeJson(response, 422, { detail: "Wordbook language is required." });
        return;
      }
      const lifetimeId = wordbookMutation[2] ? fields?.book_lifetime_id : requestUrl.searchParams.get("book_lifetime_id");
      if (!lifetimeId || (wordbookMutation[2] && typeof fields?.is_active !== "boolean")) {
        writeJson(response, 422, { detail: "Wordbook lifetime and mutation fields are required" });
        return;
      }
      if (!book || book.lifetime_id !== lifetimeId) {
        writeJson(response, 404, { detail: "Wordbook not found" });
        return;
      }
      if (wordbookMutation[2]) {
        book.is_active = fields!.is_active!;
        book.updated_at = new Date().toISOString();
        refreshWordbookHighlights();
        writeJson(response, 200, { item: mockWordbookSummary(book) });
      } else {
        lumoraWordbooks.delete(bookId);
        refreshWordbookHighlights();
        writeJson(response, 200, { status: "ok", learning_language: language, book_id: bookId, book_lifetime_id: lifetimeId });
      }
      return;
    }

    if (requestUrl.pathname === "/v1/auth/refresh" && request.method === "POST") {
      const refreshBody = body as { refreshToken?: string };
      if (refreshBody.refreshToken !== "refresh-token") {
        writeJson(response, 401, {
          error: "invalid_refresh_token",
          message: "Refresh token is invalid."
        });
        return;
      }
      writeJson(response, 200, {
        accessToken: token,
        expiresIn: 3600
      });
      return;
    }

    if (requestUrl.pathname === "/v1/custom-provider/lookup" && request.method === "POST") {
      if (request.headers.authorization !== "Bearer custom-provider-token") {
        writeJson(response, 401, {
          error: "custom_provider_unauthorized",
          message: "Custom provider token is invalid."
        });
        return;
      }
      const lookupBody = body as { query?: string; language?: string; sentence?: string };
      const lookupWord = lookupBody.query ?? "";
      writeJson(response, 200, {
        payload: {
          word: lookupWord,
          phonetic: "/custom/",
          definitions: [
            {
              pos: "adjective",
              meaning: `custom provider definition for ${lookupWord}`,
              translation: `${lookupWord} 的自定义释义`
            }
          ],
          examples: [lookupBody.sentence ?? ""]
        },
        meta: {
          source: "custom-http"
        }
      });
      return;
    }

    if (requestUrl.pathname === "/translate" && request.method === "POST") {
      const translateBody = body as { text?: string };
      writeJson(response, 200, {
        code: 200,
        data: `translated: ${translateBody.text ?? ""}`
      });
      return;
    }

    if (requestUrl.pathname === "/v1/llm/messages" && request.method === "POST") {
      if (request.headers["x-api-key"] !== "llm-profile-key") {
        writeJson(response, 401, {
          type: "error",
          error: { type: "authentication_error", message: "The Anthropic profile key is invalid." }
        });
        return;
      }
      const llmBody = body as { model?: string; stream?: boolean };
      if (llmBody.stream) {
        await writeAnthropicStream(response, llmBody.model);
        return;
      }
      writeJson(response, 200, {
        id: "msg_mock_context_explanation",
        type: "message",
        role: "assistant",
        model: llmBody.model,
        content: [
          {
            type: "text",
            text: "## EN\nAnthropic context explanation\n## SE\nSimple Anthropic explanation\n## LOCAL\nAnthropic 中文解释"
          }
        ],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 18 }
      });
      return;
    }

    if (requestUrl.pathname === "/v1/llm/chat/completions" && request.method === "POST") {
      if (request.headers.authorization !== "Bearer llm-profile-key") {
        writeJson(response, 401, {
          error: { message: "The LLM profile key is invalid." }
        });
        return;
      }
      const llmBody = body as {
        model?: string;
        stream?: boolean;
        messages?: Array<{ role?: string; content?: string }>;
      };
      if (isInlineGlossRequest(llmBody)) {
        const items = readInlineGlossItems(llmBody);
        const model = llmBody.model ?? "mock-inline-gloss";
        const requestCount = (inlineGlossRequestCounts.get(model) ?? 0) + 1;
        inlineGlossRequestCounts.set(model, requestCount);
        if (model === "mock-inline-gloss-retry-model") {
          await delay(450);
          if (requestCount === 1) {
            writeJson(response, 200, {
              id: "mock-inline-gloss-invalid",
              model,
              choices: [{ message: { role: "assistant", content: '{"glosses":[]}' } }]
            });
            return;
          }
        }
        writeJson(response, 200, {
          id: "mock-inline-gloss",
          model: llmBody.model,
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  glosses: items.map((item) => ({
                    id: item.id,
                    gloss: mockInlineGloss(item.term, model)
                  }))
                })
              }
            }
          ]
        });
        return;
      }
      if (llmBody.stream) {
        await writeOpenAIStream(response, llmBody.model);
        return;
      }
      writeJson(response, 200, {
        id: "mock-context-explanation",
        model: llmBody.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: [
                "## EN",
                "In this context, **resilient** means able to `recover` after difficulty.",
                "",
                "- It describes recovery after pressure.",
                "- It is the meaning that fits this sentence.",
                "",
                "See [usage guidance](https://example.com/vocabulary) and [blocked guidance](javascript:alert).",
                "## SE",
                "It can become **strong again** after a problem.",
                "## LOCAL",
                "在这里，**resilient** 表示遇到困难后能够恢复。"
              ].join("\n")
            }
          }
        ]
      });
      return;
    }

    if (!isAuthorized(request, token)) {
      writeJson(response, 401, {
        error: "unauthorized",
        message: "Missing or invalid bearer token."
      });
      return;
    }

    if (requestUrl.pathname === "/v1/wordbook" && request.method === "GET") {
      writeJson(response, 200, wordbook);
      return;
    }

    if (requestUrl.pathname === "/v1/lookup" && request.method === "POST") {
      const lookupBody = body as { word?: string; lang?: string; sentence?: string };
      const lookupWord = lookupBody.word ?? "";
      const lookupCount = (lookupCounts.get(lookupWord) ?? 0) + 1;
      lookupCounts.set(lookupWord, lookupCount);
      if (lookupWord === "timeout" && lookupCount === 1) {
        await delay(1500);
      }
      if (lookupWord === "to fold together") {
        writeJson(response, 404, {
          error: "not_found",
          message: "No definition found."
        });
        return;
      }

      writeJson(response, 200, lookupResultFor(lookupWord));
      return;
    }

    writeJson(response, 404, { error: "not_found" });
  });

  await listen(server, requestedPort, host);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Mock backend did not bind to a TCP port.");
  }

  const baseUrl = `http://${host}:${address.port}`;
  return {
    baseUrl,
    apiBaseUrl: `${baseUrl}/v1`,
    port: address.port,
    requests,
    close: () => close(server)
  };
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isAuthorized(request: IncomingMessage, token: string): boolean {
  return request.headers.authorization === `Bearer ${token}`;
}

function isLumoraAuthorized(request: IncomingMessage, accessToken: string): boolean {
  return request.headers.authorization === `Bearer ${accessToken}`;
}

function mockWordbookSummary({ entries, ...book }: MockWordbook) {
  const phraseCount = Array.from(entries).filter((entry) => identifyLexicalItem(entry).itemType === "phrase").length;
  return {
    ...book,
    learning_language: DEFAULT_LEARNING_LANGUAGE,
    word_count: entries.size - phraseCount,
    phrase_count: phraseCount,
    entry_count: entries.size
  };
}

function createLumoraHighlightState(): {
  schema_version: number;
  learning_language: string;
  revision: string;
  generated_at: string;
  wordbook: { words: string[]; phrases: string[] };
  unfamiliar: { words: string[]; phrases: string[] };
  mastered: { words: string[]; phrases: string[] };
} {
  const state = {
    schema_version: 3,
    learning_language: DEFAULT_LEARNING_LANGUAGE,
    revision: "",
    generated_at: "2026-07-16T00:00:00Z",
    wordbook: { words: ["resilient"], phrases: ["take care"] },
    unfamiliar: { words: ["study"], phrases: [] },
    mastered: { words: ["mastered"], phrases: [] }
  };
  updateLumoraHighlightRevision(state);
  return state;
}

function updateLumoraHighlightRevision(state: ReturnType<typeof createLumoraHighlightState>): void {
  // Match the server's sorted-key JSON domain. Generation time is not part of the identity.
  const groups = [state.wordbook, state.unfamiliar, state.mastered];
  for (const group of groups) {
    group.words.sort();
    group.phrases.sort();
  }
  const { schema_version, learning_language, wordbook, unfamiliar, mastered } = state;
  const payload = { schema_version, learning_language, wordbook, unfamiliar, mastered };
  const keys = [...Object.keys(payload), "words", "phrases"].sort();
  state.revision = "v3:sha256:" + createHash("sha256")
    .update(JSON.stringify(payload, keys)).digest("hex");
  state.generated_at = new Date().toISOString();
}

function createLumoraEvidence(
  state: ReturnType<typeof createLumoraHighlightState>,
  logs: MockVocabularyLog[]
): { words: Set<string>; phrases: Set<string> } {
  const evidence = {
    words: new Set(state.unfamiliar.words),
    phrases: new Set(state.unfamiliar.phrases)
  };
  for (const item of logs) {
    const canonical = canonicalizeLumoraEntry(item.word);
    if (canonical) {
      evidence[canonical.includes(" ") ? "phrases" : "words"].add(canonical);
    }
  }
  return evidence;
}

function requestDigest(body: object) {
  return createHash("sha256").update(JSON.stringify(body, Object.keys(body).sort())).digest("hex");
}

function wireIdentity(word: string) {
  const identity = identifyLexicalItem(word);
  return { learning_language: identity.learningLanguage, item_type: identity.itemType, canonical_text: identity.canonicalText };
}

function canonicalizeLumoraEntry(value: unknown): string {
  return canonicalizeText(String(value ?? ""));
}

function addUnique(values: string[], value: string): void {
  if (!values.includes(value)) {
    values.push(value);
  }
}

function removeValue(values: string[], value: string): void {
  const index = values.indexOf(value);
  if (index >= 0) {
    values.splice(index, 1);
  }
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD") {
    return null;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) {
    return null;
  }

  if (request.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function lookupResultFor(word: string): unknown {
  const lowerWord = word.toLocaleLowerCase("en-US");
  const definitions: Record<string, unknown> = {
    resilient: {
      word: lowerWord,
      phonetic: "/rɪˈzɪliənt/",
      definitions: [
        {
          pos: "adjective",
          meaning: "able to **recover quickly**",
          translation: "有韧性的；能恢复的"
        }
      ],
      examples: ["The system is resilient under load."],
      source: "mock"
    },
    study: {
      word: lowerWord,
      phonetic: "/ˈstʌdi/",
      definitions: [
        {
          pos: "verb",
          meaning: "to learn about a subject",
          translation: "学习；研究"
        }
      ],
      examples: ["The team studies the benchmark report."],
      source: "mock"
    },
    preempt: {
      word: "pre-empt",
      definitions: [
        {
          pos: "verb",
          meaning: "to take action before something can happen",
          translation: "先发制人；预先阻止"
        }
      ],
      examples: ["The update pre-empts the older request."],
      source: "mock"
    }
  };

  return definitions[lowerWord] ?? {
    word: lowerWord,
    definitions: [
      {
        pos: "noun",
        meaning: `mock definition for ${lowerWord}`,
        translation: `${lowerWord} 的模拟释义`
      }
    ],
    examples: [],
    source: "mock"
  };
}

function lumoraDictionaryLookupResultFor(value: string, sourceIds: string[] = []): unknown {
  const word = canonicalizeLumoraEntry(value);
  if (word === "preempt") {
    const normalizedWord = "pre-empt";
    return selectLumoraDictionaryResults({
      word: normalizedWord,
      found: true,
      results: [
        {
          source_id: "free_ecdict",
          word: normalizedWord,
          found: true,
          artifact_version: 1,
          entry: {
            source_id: "free_ecdict",
            word: normalizedWord,
            headword: normalizedWord,
            part_of_speech: "verb",
            senses: [
              {
                index: 1,
                part_of_speech: "verb",
                definitions: [{ text: "to take action before something can happen" }]
              }
            ],
            definitions: [{ text: "to take action before something can happen" }],
            translations: [],
            examples: []
          }
        },
        {
          source_id: "free_wiktextract_en",
          word: normalizedWord,
          found: false,
          artifact_version: 1
        }
      ]
    }, sourceIds);
  }
  if (word === "resilient") {
    return selectLumoraDictionaryResults({
      word,
      found: true,
      results: [
        {
          source_id: "free_ecdict",
          word,
          found: true,
          artifact_version: 1,
          entry: {
            source_id: "free_ecdict",
            word,
            headword: word,
            pronunciations: [{ value: "/rɪˈzɪliənt/", system: "ipa" }],
            senses: [
              {
                part_of_speech: "adjective",
                definitions: [
                  {
                    text: "able to recover quickly after difficulty",
                    translation: "有韧性的；能恢复的"
                  }
                ],
                examples: [{ text: "The system is resilient under load." }]
              }
            ],
            definitions: [{ text: "able to recover quickly after difficulty" }],
            translations: ["有韧性的；能恢复的"],
            examples: []
          }
        },
        {
          source_id: "free_wiktextract_en",
          word,
          found: true,
          artifact_version: 1,
          entry: {
            source_id: "free_wiktextract_en",
            word,
            headword: word,
            pronunciations: [],
            senses: [
              {
                part_of_speech: "adjective",
                definitions: [{ text: "Returning quickly to an original state." }],
                examples: []
              }
            ],
            definitions: [],
            translations: [],
            examples: []
          }
        }
      ]
    }, sourceIds);
  }

  if (word === "to fold together") {
    return selectLumoraDictionaryResults({
      word,
      found: true,
      results: [
        {
          source_id: "free_ecdict",
          word,
          found: true,
          artifact_version: 1,
          entry: {
            source_id: "free_ecdict",
            word,
            headword: word,
            senses: []
          }
        },
        {
          source_id: "free_wiktextract_en",
          word,
          found: false,
          artifact_version: 1
        }
      ]
    }, sourceIds);
  }

  if (word === "take care") {
    return selectLumoraDictionaryResults({
      word,
      found: true,
      results: [
        {
          source_id: "free_ecdict",
          word,
          found: true,
          artifact_version: 1,
          entry: {
            source_id: "free_ecdict",
            word,
            headword: word,
            pronunciations: [
              {
                value: "teɪk keə",
                system: "ipa",
                region: "uk",
                audio: {
                  api_url: "/api/dictionary/sources/free_ecdict/assets/audio/take-care-uk.wav",
                  media_type: "audio/wav"
                }
              },
              {
                value: "teɪk ker",
                system: "ipa",
                region: "us",
                audio: {
                  api_url: "/api/dictionary/sources/free_ecdict/assets/audio/take-care-us.wav",
                  media_type: "audio/wav"
                }
              }
            ],
            audio: [
              {
                api_url: "/api/dictionary/sources/free_ecdict/assets/audio/take-care-uk.wav",
                media_type: "audio/wav"
              },
              {
                api_url: "/api/dictionary/sources/free_ecdict/assets/audio/take-care-us.wav",
                media_type: "audio/wav"
              }
            ],
            forms: [
              { form: "takes care", label: "third-person singular" },
              { form: "took care", label: "past tense" }
            ],
            labels: ["common_expression"],
            senses: [
              {
                index: 1,
                part_of_speech: "phrase",
                domain: "general",
                definitions: [
                  {
                    text: "to be careful or stay safe",
                    translation: "小心；保重"
                  },
                  { text: "to act with caution" }
                ],
                translations: ["小心；保重"],
                examples: [
                  {
                    text: "Take care on your way home.",
                    translation: "回家路上要小心。",
                    grammar_pattern: "take care + adverbial"
                  },
                  { text: "Please take care in the rain." },
                  { text: "Take care when crossing the road." }
                ],
                labels: ["spoken"],
                synonyms: ["be careful"],
                related_terms: [{ term: "cautious", relation: "related" }],
                note: "Often used when saying goodbye.",
                collocations: [
                  {
                    phrase: "take great care",
                    type: "collocation",
                    definitions: [{ text: "act very carefully" }]
                  }
                ]
              },
              {
                index: 2,
                definitions: [
                  {
                    text: "v to look after someone or something",
                    translation: "照顾；处理"
                  }
                ],
                examples: [
                  {
                    text: "The nurse took care of the patient.",
                    translation: "护士照顾了病人。"
                  }
                ]
              }
            ],
            definitions: [
              {
                text: "to be careful or stay safe",
                translation: "小心；保重"
              }
            ],
            translations: ["小心；保重"],
            examples: [{ text: "Take care on your way home." }],
            phrases: [
              {
                phrase: "take care of",
                type: "phrase",
                definitions: [{ text: "to deal with or be responsible for" }],
                translations: ["负责；照料"],
                examples: [{ text: "I will take care of the booking." }]
              }
            ],
            idioms: [
              {
                phrase: "take care of number one",
                type: "idiom",
                definition: "to put your own interests first"
              }
            ],
            related_terms: [{ term: "careful", relation: "related" }],
            links: [{ label: "care", target: "care", relation: "cross_reference" }],
            etymology: {
              century: "Old English",
              origin: "caru",
              meaning: "sorrow or concern",
              note: "The farewell sense developed from the idea of caution."
            },
            collocations: [
              {
                phrase: "take special care",
                pattern: "take + adjective + care",
                part_of_speech: "verb phrase",
                examples: [{ text: "Take special care with fragile items." }]
              }
            ],
            extra_examples: [
              { text: "Take care, and write soon.", source: "CORPUS" }
            ]
          }
        },
        {
          source_id: "free_wiktextract_en",
          word,
          found: true,
          artifact_version: 1,
          entry: {
            source_id: "free_wiktextract_en",
            word,
            headword: word,
            part_of_speech: "interjection",
            senses: [
              {
                index: 1,
                part_of_speech: "interjection",
                definitions: [{ text: "Used as a friendly farewell." }],
                examples: [{ text: "See you next week. Take care!" }]
              }
            ],
            definitions: [{ text: "Used as a friendly farewell." }],
            translations: [],
            examples: []
          }
        }
      ]
    }, sourceIds);
  }

  return selectLumoraDictionaryResults({
    word,
    found: false,
    results: [
      { source_id: "free_ecdict", word, found: false, artifact_version: 1 },
      { source_id: "free_wiktextract_en", word, found: false, artifact_version: 1 }
    ]
  }, sourceIds);
}

function dictionarySourceSummary(
  sourceId: string,
  displayName: string,
  kind: "free" | "local"
): unknown {
  return {
    source_id: sourceId,
    display_name: displayName,
    kind,
    format: "fixture",
    capabilities: ["entry"],
    status: "ready",
    entry_count: 100,
    artifact_version: 1,
    license: {
      name: kind === "free" ? "fixture-free" : "fixture-private",
      redistributable: kind === "free"
    }
  };
}

function selectLumoraDictionaryResults(
  payload: { word: string; found: boolean; results: Array<Record<string, unknown>> },
  sourceIds: string[]
): unknown {
  const selectedSourceIds = sourceIds.length > 0
    ? [...new Set(sourceIds)]
    : ["free_ecdict", "free_wiktextract_en", "local_private"];
  const resultsBySourceId = new Map(
    payload.results.map((result) => [String(result.source_id), result])
  );
  const results = selectedSourceIds.map((sourceId) =>
    resultsBySourceId.get(sourceId) ?? {
      source_id: sourceId,
      word: payload.word,
      found: false,
      artifact_version: 1
    }
  );
  return {
    word: payload.word,
    found: results.some((result) => result.found === true),
    results
  };
}

function createLumoraVocabularyLogs(now = new Date()): MockVocabularyLog[] {
  const timestamp = (dayOffset: number, hour: number, minute = 0) => {
    const value = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hour, minute);
    return value.toISOString();
  };
  return [
    {
      id: 103,
      word: "resilient",
      source_type: "epub",
      source_id: "epub:0123456789abcdef@u4:2",
      source_title: "The Resilient Reader",
      chapter_title: "Chapter 3 · Recovering",
      source_label: "Chapter 3 · Recovering",
      context_sentence: "A resilient system can recover after a difficult event.",
      created_at: timestamp(0, 10, 15),
      lookup_count: 3,
      first_looked_up_at: timestamp(-2, 8),
      last_looked_up_at: timestamp(0, 10, 15),
      is_mastered: false
    },
    {
      id: 102,
      word: "context",
      source_type: "podcast",
      source_id: "podcast:42:0",
      source_title: "The Language Lab · Episode 42",
      chapter_title: null,
      source_label: "The Language Lab · Episode 42",
      context_sentence: "Context helps listeners choose the intended meaning.",
      created_at: timestamp(0, 9, 30),
      lookup_count: 1,
      first_looked_up_at: timestamp(0, 9, 30),
      last_looked_up_at: timestamp(0, 9, 30),
      is_mastered: true
    },
    {
      id: 101,
      word: "recover",
      source_type: "epub",
      source_id: "epub:0123456789abcdef@u3:1",
      source_title: "The Resilient Reader",
      chapter_title: "Chapter 2 · Pressure",
      source_label: "Chapter 2 · Pressure",
      context_sentence: "They recover quickly when the pressure is removed.",
      created_at: timestamp(0, 8, 45),
      lookup_count: 1,
      first_looked_up_at: timestamp(0, 8, 45),
      last_looked_up_at: timestamp(0, 8, 45),
      is_mastered: false
    },
    {
      id: 100,
      word: "study",
      source_type: "browser_extension",
      source_id: "https://example.com/learning/article?utm_source=fixture",
      source_title: "A practical guide to studying",
      chapter_title: null,
      source_label: "A practical guide to studying",
      context_sentence: "A short daily study session is easier to maintain.",
      created_at: timestamp(-1, 18, 0),
      lookup_count: 1,
      first_looked_up_at: timestamp(-1, 18, 0),
      last_looked_up_at: timestamp(-1, 18, 0),
      is_mastered: false
    }
  ];
}

function createSilentWav(sampleRate = 8000, durationMs = 100): Buffer {
  const sampleCount = Math.max(1, Math.round(sampleRate * durationMs / 1000));
  const dataLength = sampleCount * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataLength, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataLength, 40);
  return wav;
}

function boundedInteger(value: string | null, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, parsed));
}

function writeJson(
  response: import("node:http").ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  response.end(JSON.stringify(body));
}

async function writeAnthropicStream(
  response: import("node:http").ServerResponse,
  model = "claude-haiku-4-5"
): Promise<void> {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive"
  });
  response.flushHeaders();

  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_mock_context_explanation",
        model,
        role: "assistant",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 12 }
      }
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: {
        type: "text_delta",
        text: "## EN\nAnthropic context explanation\n## SE\nSimple Anthropic explanation\n## LOCAL\nAnthropic 中文解释"
      }
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 18 }
    },
    { type: "message_stop" }
  ];
  response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

function isInlineGlossRequest(body: {
  messages?: Array<{ role?: string; content?: string }>;
}): boolean {
  return body.messages?.some((message) =>
    message.role === "system" && message.content?.includes("compact contextual English glosses")
  ) === true;
}

function readInlineGlossItems(body: {
  messages?: Array<{ role?: string; content?: string }>;
}): Array<{ id: string; term: string }> {
  let content = "";
  for (let index = (body.messages?.length ?? 0) - 1; index >= 0; index -= 1) {
    const message = body.messages?.[index];
    if (message?.role === "user") {
      content = message.content ?? "";
      break;
    }
  }
  const firstBrace = content.indexOf("{");
  const lastBrace = content.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    return [];
  }
  try {
    const parsed = JSON.parse(content.slice(firstBrace, lastBrace + 1)) as {
      items?: Array<{ id?: unknown; term?: unknown }>;
    };
    return Array.isArray(parsed.items)
      ? parsed.items.flatMap((item) =>
          typeof item?.id === "string" && typeof item?.term === "string"
            ? [{ id: item.id, term: item.term }]
            : []
        )
      : [];
  } catch {
    return [];
  }
}

function mockInlineGloss(term: string, model: string): string {
  const meanings: Record<string, string> = {
    art: "creative work",
    context: "surrounding information",
    resilient: model === "mock-inline-gloss-single-line-model"
      ? "recovering quickly after difficulties"
      : "able to recover",
    ran: "operate",
    run: "operate",
    studies: "learn about",
    study: "learn about",
    "take care": "look after",
    timeout: "time limit"
  };
  return meanings[term.toLocaleLowerCase("en-US").trim()] ?? "plain meaning";
}

async function writeOpenAIStream(
  response: import("node:http").ServerResponse,
  model = "mock-context-model"
): Promise<void> {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive"
  });
  response.flushHeaders();

  if (model === "mock-timeout-context-model") {
    response.write(
      `data: ${JSON.stringify({
        id: "mock-context-explanation",
        model,
        choices: [{ index: 0, delta: { content: "## EN\nStarted" }, finish_reason: null }]
      })}\n\n`
    );
    await delay(1500);
    if (!response.destroyed && !response.writableEnded) {
      response.end();
    }
    return;
  }

  if (model === "mock-empty-stream-context-model") {
    response.end(
      `data: ${JSON.stringify({
        id: "mock-context-explanation",
        model,
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: "stop" }]
      })}\n\ndata: [DONE]\n\n`
    );
    return;
  }

  if (model === "mock-context-model") {
    await delay(450);
  }

  const contentChunks = [
    "## EN\nIn this context, **resilient** means able to `recover`",
    " after difficulty.\n\n- It describes recovery after pressure.\n- It is the meaning that fits this sentence.\n\nSee [usage guidance](https://example.com/vocabulary) and [blocked guidance](javascript:alert).\n## SE\nIt can become **strong again** after a problem.",
    "\n## LOCAL\n在这里，**resilient** 表示遇到困难后能够恢复。"
  ];
  for (let index = 0; index < contentChunks.length; index += 1) {
    if (response.destroyed || response.writableEnded) {
      return;
    }
    response.write(
      `data: ${JSON.stringify({
        id: "mock-context-explanation",
        model,
        choices: [
          {
            index: 0,
            delta: { content: contentChunks[index] },
            finish_reason: null
          }
        ]
      })}\n\n`
    );
    if (index < contentChunks.length - 1) {
      await delay(300);
    }
  }
  response.end("data: [DONE]\n\n");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
