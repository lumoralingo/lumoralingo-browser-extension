import {
  canonicalizeText, DEFAULT_LEARNING_LANGUAGE, identifyLexicalItem, isLearningLanguage,
  resolveLanguageContext, type LearningLanguage, type ItemType
} from "@lumoralingo/language-core";
import {
  isHighlightStateResponse, isVocabularyLogItem, isVocabularyLogRequest, isVocabularyLogWriteResponse,
  isLexicalMasteryRequest, isLexicalMasteryResponse, type VocabularyLogRequest, type LexicalMasteryRequest
} from "@lumoralingo/language-core/contracts";

function requireLanguage(value: unknown): LearningLanguage {
  if (!isLearningLanguage(value)) throw new LumoraApiError("protocol", "Unsupported learning language.");
  return value;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
}

export interface LumoraUser {
  id: string;
  email: string;
  username?: string | null;
  isActive: boolean;
}

export interface LumoraSession {
  backendOrigin: string;
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  sessionVersion?: string;
  authProtocol?: "extension";
  refreshPending?: boolean;
}

export interface PublicLumoraSession {
  backendOrigin: string;
  userId: string;
  email: string;
  accessTokenExpiresAt: number;
  signedIn: boolean;
}

export interface NormalizeBackendOriginOptions {
  allowHttpLocalhost?: boolean;
  requireHttps?: boolean;
}

export type LumoraAuthErrorCategory =
  | "invalid_origin"
  | "permission_denied"
  | "auth_failed"
  | "auth_cancelled"
  | "account_unavailable"
  | "network"
  | "protocol"
  | "signed_out";

export interface HighlightEntries {
  words: string[];
  phrases: string[];
}

export interface HighlightStateSnapshot {
  learningLanguage: LearningLanguage;
  schemaVersion: 3;
  revision: string;
  generatedAt: string;
  wordbook: HighlightEntries;
  unfamiliar: HighlightEntries;
  mastered: HighlightEntries;
}

export interface HighlightStateFetchResult {
  notModified: boolean;
  etag: string | null;
  snapshot?: HighlightStateSnapshot;
}

export interface HighlightSnapshotCache {
  identity: string;
  etag: string | null;
  revision: string;
  fetchedAt: string;
  stale: boolean;
  schemaVersion: 3;
  learningLanguage: LearningLanguage;
  wordbook: HighlightEntries;
  unfamiliar: HighlightEntries;
  mastered: HighlightEntries;
}

export interface EffectiveHighlightSets {
  studyWords: string[];
  studyPhrases: string[];
  wordbookWords: string[];
  wordbookPhrases: string[];
  masteredWords: string[];
  masteredPhrases: string[];
  effectiveWords: string[];
  effectivePhrases: string[];
}

export interface HighlightSnapshotCounts {
  wordbookWords: number;
  wordbookPhrases: number;
  unfamiliarWords: number;
  unfamiliarPhrases: number;
  masteredWords: number;
  masteredPhrases: number;
  effectiveHighlights: number;
}

export interface WordbookSummary {
  learningLanguage: LearningLanguage;
  id: number;
  lifetimeId: string;
  name: string;
  isActive: boolean;
  wordCount: number;
  phraseCount: number;
  entryCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WordbookImportResult {
  item: WordbookSummary;
  created: boolean;
  importedCount: number;
  duplicateCount: number;
  skippedCount: number;
  totalCount: number;
}

export interface VocabularyLogItem {
  learningLanguage: LearningLanguage;
  itemType: ItemType;
  canonicalText: string;
  id: number;
  word: string;
  sourceType: string;
  sourceId?: string | null;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
  sourceLabel?: string | null;
  contextSentence?: string | null;
  createdAt: string;
  lookupCount: number;
  firstLookedUpAt: string;
  lastLookedUpAt: string;
  isMastered: boolean;
}

export interface VocabularyLogListOptions {
  learningLanguage?: LearningLanguage;
  limit?: number;
  offset?: number;
  beforeCreatedAt?: string;
  beforeId?: number;
}

export interface LexicalMasteryResult {
  operationId: string;
  learningLanguage: LearningLanguage;
  canonicalText: string;
  itemType: "word" | "phrase";
  mastered: boolean;
}

export interface LumoraDictionaryDefinition {
  pos?: string;
  meaning: string;
  translation?: string;
}

export interface LumoraDictionaryTranslation {
  text: string;
  provider: string;
}

export interface LumoraDictionaryLookupSource {
  sourceId: string;
  displayName: string;
  entries: Record<string, unknown>[];
}

export interface LumoraDictionaryLookupResult {
  word: string;
  phonetic?: string;
  resourceBaseUrl?: string;
  definitions: LumoraDictionaryDefinition[];
  examples: string[];
  translations: LumoraDictionaryTranslation[];
  dictionarySources: LumoraDictionaryLookupSource[];
  source: string;
}

export interface LumoraDictionarySelection {
  revision: number;
  sourceIds: string[];
  configuredSourceIds: string[];
  usesDefaults: boolean;
  sources: LumoraDictionarySource[];
}

export interface LumoraDictionarySource {
  sourceId: string;
  displayName: string;
  kind: string;
  status: string;
  capabilities: string[];
  enabled: boolean;
  queryable: boolean;
}

export class LumoraApiError extends Error {
  readonly category: LumoraAuthErrorCategory;
  readonly status?: number;
  readonly code?: string;

  constructor(category: LumoraAuthErrorCategory, message: string, status?: number, code?: string) {
    super(message);
    this.name = "LumoraApiError";
    this.category = category;
    this.status = status;
    this.code = code;
  }
}

export function isTerminalLumoraRefreshError(error: unknown): boolean {
  return error instanceof LumoraApiError &&
    (error.category === "auth_failed" || error.category === "account_unavailable");
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

export interface LumoraAuthClientOptions {
  backendOrigin: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export const EXTENSION_CLIENT_ID = "lumoralingo-extension";

export interface ExtensionAuthorizationRequest {
  url: string;
  redirectUri: string;
  state: string;
  verifier: string;
  expiresAt: number;
}

export async function createExtensionAuthorizationRequest(
  backendOrigin: string,
  redirectUri: string
): Promise<ExtensionAuthorizationRequest> {
  const callback = new URL(redirectUri);
  if (
    callback.protocol !== "https:" ||
    !/^[a-p]{32}\.chromiumapp\.org$/.test(callback.hostname) ||
    callback.port || callback.username || callback.password || callback.search || callback.hash ||
    callback.pathname !== "/oauth/callback"
  ) {
    throw new LumoraApiError("protocol", "Invalid browser authorization callback.");
  }
  const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  ));
  const url = new URL("/auth/extension/authorize", normalizeBackendOrigin(backendOrigin));
  url.search = new URLSearchParams({
    client_id: EXTENSION_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state
  }).toString();
  return { url: url.href, redirectUri, state, verifier, expiresAt: Date.now() + 15 * 60_000 };
}

export function readExtensionAuthorizationCode(
  callbackUrl: string,
  request: ExtensionAuthorizationRequest
): string {
  let callback: URL;
  try {
    callback = new URL(callbackUrl);
  } catch {
    throw new LumoraApiError("protocol", "Invalid authorization response.");
  }
  const expected = new URL(request.redirectUri);
  const params = callback.searchParams;
  const keys = [...params.keys()].sort().join(",");
  if (
    Date.now() >= request.expiresAt ||
    callback.origin !== expected.origin || callback.pathname !== expected.pathname ||
    callback.username || callback.password || callback.hash ||
    params.get("state") !== request.state ||
    (keys !== "code,state" && keys !== "error,state")
  ) {
    throw new LumoraApiError("protocol", "Authorization response did not match this sign-in attempt.");
  }
  if (params.get("error") === "access_denied") {
    throw new LumoraApiError("auth_cancelled", "Sign-in was cancelled.");
  }
  const code = params.get("code") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) {
    throw new LumoraApiError("protocol", "Authorization did not return a valid code.");
  }
  return code;
}

const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeBackendOrigin(
  value: string,
  options: NormalizeBackendOriginOptions = {}
): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    throw new LumoraApiError("invalid_origin", "Backend URL is required.");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LumoraApiError("invalid_origin", "Backend URL must be an absolute URL.");
  }

  if (url.username || url.password) {
    throw new LumoraApiError("invalid_origin", "Backend URL must not include credentials.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new LumoraApiError("invalid_origin", "Backend URL must use http or https.");
  }

  const allowHttpLocalhost = options.allowHttpLocalhost ?? true;
  const requireHttps = options.requireHttps ?? false;
  const isLocalhost = LOCALHOST_HOSTS.has(url.hostname);

  if (url.protocol === "http:" && !(allowHttpLocalhost && isLocalhost)) {
    throw new LumoraApiError("invalid_origin", "Backend URL must use HTTPS outside localhost.");
  }

  if (requireHttps && url.protocol !== "https:" && !isLocalhost) {
    throw new LumoraApiError("invalid_origin", "Backend URL must use HTTPS.");
  }

  if (url.pathname !== "/" || url.search || url.hash) {
    throw new LumoraApiError(
      "invalid_origin",
      "Backend URL must be an origin only (no path, query, or fragment)."
    );
  }

  return url.origin;
}

export function sessionIdentity(backendOrigin: string, userId: string | number): string {
  return JSON.stringify([normalizeBackendOrigin(backendOrigin), String(userId)]);
}

export function toPublicSession(session: LumoraSession | null | undefined): PublicLumoraSession | null {
  if (!session?.userId || !session.backendOrigin) {
    return null;
  }
  return {
    backendOrigin: session.backendOrigin,
    userId: String(session.userId),
    email: session.email ?? "",
    accessTokenExpiresAt: Number(session.accessTokenExpiresAt) || 0,
    signedIn: Boolean(session.accessToken || session.refreshToken)
  };
}

export function parseTokenResponse(body: unknown): TokenPair {
  if (!body || typeof body !== "object") {
    throw new LumoraApiError("protocol", "Token response was empty.");
  }
  const record = body as Record<string, unknown>;
  const accessToken = stringField(record, "access_token") ?? stringField(record, "accessToken");
  const refreshToken = stringField(record, "refresh_token") ?? stringField(record, "refreshToken");
  const tokenType = stringField(record, "token_type") ?? stringField(record, "tokenType") ?? "bearer";
  const expiresInRaw = record.expires_in ?? record.expiresIn;
  const expiresIn = typeof expiresInRaw === "number" ? expiresInRaw : Number(expiresInRaw);

  if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new LumoraApiError("protocol", "Token response is missing required fields.");
  }

  return {
    accessToken,
    refreshToken,
    tokenType,
    expiresIn
  };
}

export function parseUserResponse(body: unknown): LumoraUser {
  if (!body || typeof body !== "object") {
    throw new LumoraApiError("protocol", "User response was empty.");
  }
  const record = body as Record<string, unknown>;
  const id = record.id;
  const email = stringField(record, "email");
  if ((typeof id !== "string" && typeof id !== "number") || !email) {
    throw new LumoraApiError("protocol", "User response is missing id or email.");
  }
  return {
    id: String(id),
    email,
    username: stringField(record, "username"),
    isActive: record.is_active === undefined && record.isActive === undefined
      ? true
      : Boolean(record.is_active ?? record.isActive)
  };
}

export function buildSession(input: {
  backendOrigin: string;
  user: LumoraUser;
  tokens: TokenPair;
  now?: number;
}): LumoraSession {
  const now = input.now ?? Date.now();
  return {
    backendOrigin: normalizeBackendOrigin(input.backendOrigin),
    userId: String(input.user.id),
    email: input.user.email,
    accessToken: input.tokens.accessToken,
    refreshToken: input.tokens.refreshToken,
    accessTokenExpiresAt: now + input.tokens.expiresIn * 1000
  };
}

export function shouldRefreshAccessToken(
  session: Pick<LumoraSession, "accessTokenExpiresAt"> | null | undefined,
  options: { now?: number; skewMs?: number } = {}
): boolean {
  if (!session?.accessTokenExpiresAt) {
    return true;
  }
  const now = options.now ?? Date.now();
  const skewMs = options.skewMs ?? 60_000;
  return session.accessTokenExpiresAt - skewMs <= now;
}

export function emptyHighlightEntries(): HighlightEntries {
  return { words: [], phrases: [] };
}

export function canonicalizeWordbookEntry(value: string): string {
  return canonicalizeText(String(value ?? ""));
}

export function parseHighlightEntries(value: unknown): HighlightEntries {
  if (!value || typeof value !== "object") {
    return emptyHighlightEntries();
  }
  const record = value as Record<string, unknown>;
  return {
    words: normalizeCanonicalList(record.words),
    phrases: normalizeCanonicalList(record.phrases)
  };
}

export function parseHighlightStateResponse(body: unknown, learningLanguage = DEFAULT_LEARNING_LANGUAGE): HighlightStateSnapshot {
  if (!isHighlightStateResponse(body) || body.learning_language !== learningLanguage ||
      !/^v3:sha256:[a-f0-9]{64}$/u.test(body.revision) || !Number.isFinite(Date.parse(body.generated_at))) {
    throw new LumoraApiError("protocol", "Invalid highlight state schema, revision or language.");
  }
  for (const group of [body.wordbook, body.unfamiliar, body.mastered]) {
    if (group.words.some((text) => !text.trim() || identifyLexicalItem(text, learningLanguage).itemType !== "word") ||
        group.phrases.some((text) => !text.trim() || identifyLexicalItem(text, learningLanguage).itemType !== "phrase")) {
      throw new LumoraApiError("protocol", "Mismatched lexical type in highlight state.");
    }
  }
  return {
    schemaVersion: body.schema_version, learningLanguage: body.learning_language,
    revision: body.revision, generatedAt: body.generated_at,
    wordbook: parseHighlightEntries(body.wordbook),
    unfamiliar: parseHighlightEntries(body.unfamiliar),
    mastered: parseHighlightEntries(body.mastered)
  };
}

export function buildHighlightSnapshotCache(input: {
  identity: string;
  etag: string | null;
  snapshot: HighlightStateSnapshot;
  fetchedAt?: string;
  stale?: boolean;
}): HighlightSnapshotCache {
  return {
    identity: input.identity,
    etag: input.etag,
    revision: input.snapshot.revision,
    fetchedAt: input.fetchedAt ?? new Date().toISOString(),
    stale: Boolean(input.stale),
    schemaVersion: input.snapshot.schemaVersion,
    learningLanguage: input.snapshot.learningLanguage,
    wordbook: input.snapshot.wordbook,
    unfamiliar: input.snapshot.unfamiliar,
    mastered: input.snapshot.mastered
  };
}

export function buildEffectiveHighlightSets(
  snapshot: Pick<HighlightStateSnapshot, "wordbook" | "unfamiliar" | "mastered">
): EffectiveHighlightSets {
  const masteredWords = toCanonicalSet(snapshot.mastered.words);
  const masteredPhrases = toCanonicalSet(snapshot.mastered.phrases);
  const studyWords = toCanonicalSet(snapshot.unfamiliar.words);
  const studyPhrases = toCanonicalSet(snapshot.unfamiliar.phrases);
  const wordbookWords = toCanonicalSet(snapshot.wordbook.words);
  const wordbookPhrases = toCanonicalSet(snapshot.wordbook.phrases);

  for (const word of masteredWords) {
    studyWords.delete(word);
    wordbookWords.delete(word);
  }
  for (const phrase of masteredPhrases) {
    studyPhrases.delete(phrase);
    wordbookPhrases.delete(phrase);
  }
  for (const word of studyWords) {
    wordbookWords.delete(word);
  }
  for (const phrase of studyPhrases) {
    wordbookPhrases.delete(phrase);
  }

  const studyWordList = sortedSet(studyWords);
  const studyPhraseList = sortedSet(studyPhrases);
  const wordbookWordList = sortedSet(wordbookWords);
  const wordbookPhraseList = sortedSet(wordbookPhrases);

  return {
    studyWords: studyWordList,
    studyPhrases: studyPhraseList,
    wordbookWords: wordbookWordList,
    wordbookPhrases: wordbookPhraseList,
    masteredWords: sortedSet(masteredWords),
    masteredPhrases: sortedSet(masteredPhrases),
    effectiveWords: sortedSet(new Set([...studyWordList, ...wordbookWordList])),
    effectivePhrases: sortedSet(new Set([...studyPhraseList, ...wordbookPhraseList]))
  };
}

export function countHighlightSnapshot(
  snapshot: Pick<HighlightStateSnapshot, "wordbook" | "unfamiliar" | "mastered">
): HighlightSnapshotCounts {
  const effective = buildEffectiveHighlightSets(snapshot);
  return {
    wordbookWords: snapshot.wordbook.words.length,
    wordbookPhrases: snapshot.wordbook.phrases.length,
    unfamiliarWords: snapshot.unfamiliar.words.length,
    unfamiliarPhrases: snapshot.unfamiliar.phrases.length,
    masteredWords: snapshot.mastered.words.length,
    masteredPhrases: snapshot.mastered.phrases.length,
    effectiveHighlights: effective.effectiveWords.length + effective.effectivePhrases.length
  };
}

export function parseVocabularyLogsResponse(body: unknown, learningLanguage = DEFAULT_LEARNING_LANGUAGE): VocabularyLogItem[] {
  if (!Array.isArray(body)) throw new LumoraApiError("protocol", "Vocabulary history response is malformed.");
  return body.map((value) => {
    if (!isVocabularyLogItem(value) || value.learning_language !== learningLanguage || !value.word.trim() ||
        !Number.isFinite(Date.parse(value.first_looked_up_at)) || !Number.isFinite(Date.parse(value.last_looked_up_at))) {
      throw new LumoraApiError("protocol", "Vocabulary history item is missing required fields.");
    }
    const identity = identifyLexicalItem(value.word, value.learning_language);
    if (identity.canonicalText !== value.canonical_text || identity.itemType !== value.item_type) {
      throw new LumoraApiError("protocol", "Vocabulary history identity mismatch.");
    }
    return {
      ...identity, id: value.id, word: value.word, sourceType: value.source_type,
      sourceId: value.source_id, sourceTitle: value.source_title, chapterTitle: value.chapter_title,
      sourceLabel: value.source_label, contextSentence: value.context_sentence, createdAt: value.last_looked_up_at,
      lookupCount: value.lookup_count ?? 1, firstLookedUpAt: value.first_looked_up_at,
      lastLookedUpAt: value.last_looked_up_at, isMastered: value.is_mastered ?? false
    };
  });
}

export function parseDictionaryLookupResponse(
  body: unknown,
  fallbackWord: string,
  sourceDisplayNames: Readonly<Record<string, string>> = {},
  resourceBaseUrl?: string
): LumoraDictionaryLookupResult {
  if (!isRecord(body) || !Array.isArray(body.results)) {
    throw new LumoraApiError("protocol", "Dictionary lookup response is malformed.");
  }

  const definitions = new Map<string, LumoraDictionaryDefinition>();
  const examples = new Set<string>();
  const translations = new Map<string, LumoraDictionaryTranslation>();
  const sourceIds = new Set<string>();
  const dictionarySources = new Map<string, LumoraDictionaryLookupSource>();
  const word = stringField(body, "word") ?? fallbackWord;
  let phonetic: string | undefined;

  const addDefinition = (value: unknown, pos: string | undefined, provider: string) => {
    if (!isRecord(value)) {
      return;
    }
    const meaning = stringField(value, "text") ?? stringField(value, "meaning");
    if (!meaning) {
      return;
    }
    const translation = stringField(value, "translation");
    const key = meaning;
    if (!definitions.has(key)) {
      definitions.set(key, { pos, meaning, translation });
    }
    if (translation && !translations.has(translation)) {
      translations.set(translation, { text: translation, provider });
    }
  };
  const addTranslation = (value: unknown, provider: string) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || translations.has(text)) {
      return;
    }
    translations.set(text, { text, provider });
  };
  const addExample = (value: unknown) => {
    const text = isRecord(value) ? stringField(value, "text") : undefined;
    if (text) {
      examples.add(text);
    }
  };

  for (const rawResult of body.results) {
    if (!isRecord(rawResult) || rawResult.found !== true || !isRecord(rawResult.entry)) {
      continue;
    }
    const entry = rawResult.entry;
    const sourceId = stringField(rawResult, "source_id") ?? stringField(entry, "source_id");
    const provider = sourceId ? `lumoralingo:${sourceId}` : "lumoralingo";
    if (sourceId) {
      sourceIds.add(sourceId);
    }
    const lookupSourceId = sourceId ?? "lumoralingo";
    const existingSource = dictionarySources.get(lookupSourceId);
    if (existingSource) {
      existingSource.entries.push(entry);
    } else {
      dictionarySources.set(lookupSourceId, {
        sourceId: lookupSourceId,
        displayName: sourceDisplayNames[lookupSourceId]?.trim() || lookupSourceId,
        entries: [entry]
      });
    }

    if (!phonetic && Array.isArray(entry.pronunciations)) {
      for (const pronunciation of entry.pronunciations) {
        if (isRecord(pronunciation)) {
          phonetic = stringField(pronunciation, "value");
        }
        if (phonetic) {
          break;
        }
      }
    }

    if (Array.isArray(entry.senses)) {
      for (const rawSense of entry.senses) {
        if (!isRecord(rawSense)) {
          continue;
        }
        const pos = stringField(rawSense, "part_of_speech");
        if (Array.isArray(rawSense.definitions)) {
          rawSense.definitions.forEach((definition) => addDefinition(definition, pos, provider));
        }
        if (Array.isArray(rawSense.translations)) {
          rawSense.translations.forEach((translation) => addTranslation(translation, provider));
        }
        if (Array.isArray(rawSense.examples)) {
          rawSense.examples.forEach(addExample);
        }
      }
    }
    if (Array.isArray(entry.definitions)) {
      entry.definitions.forEach((definition) => addDefinition(definition, undefined, provider));
    }
    if (Array.isArray(entry.translations)) {
      entry.translations.forEach((translation) => addTranslation(translation, provider));
    }
    if (Array.isArray(entry.examples)) {
      entry.examples.forEach(addExample);
    }
  }

  return {
    word,
    phonetic,
    resourceBaseUrl,
    definitions: [...definitions.values()],
    examples: [...examples],
    translations: [...translations.values()],
    dictionarySources: [...dictionarySources.values()],
    source: sourceIds.size > 0 ? `lumoralingo:${[...sourceIds].join(",")}` : "lumoralingo"
  };
}

export function parseDictionarySelectionResponses(
  preferencesBody: unknown,
  sourcesBody: unknown,
  learningLanguage = DEFAULT_LEARNING_LANGUAGE
): LumoraDictionarySelection {
  if (!isRecord(preferencesBody) || !isRecord(sourcesBody) || !Array.isArray(sourcesBody.items)) {
    throw new LumoraApiError("protocol", "Dictionary source preferences response is malformed.");
  }

  const preferences = isRecord(preferencesBody.preferences) ? preferencesBody.preferences : {};
  const configuredSourceIds = normalizeStringValues(preferences.enabledDictionarySourceIds);
  const registeredSources = sourcesBody.items
    .filter(isRecord)
    .filter((source) => Boolean(stringField(source, "source_id")) &&
      (source.headword_language ?? source.learning_language ?? DEFAULT_LEARNING_LANGUAGE) === learningLanguage);
  const readySources = registeredSources.filter(
    (source) => source.status === "ready" && normalizeStringValues(source.capabilities).includes("entry")
  );
  const readySourceIds = new Set(
    readySources.map((source) => stringField(source, "source_id")).filter((sourceId): sourceId is string => Boolean(sourceId))
  );
  const fieldUpdatedAt = isRecord(preferencesBody.field_updated_at) ? preferencesBody.field_updated_at : {};
  const usesDefaults = configuredSourceIds.length === 0 &&
    !Object.prototype.hasOwnProperty.call(fieldUpdatedAt, "enabledDictionarySourceIds");
  let sourceIds: string[];
  if (!usesDefaults) {
    sourceIds = configuredSourceIds.filter((sourceId) => readySourceIds.has(sourceId));
  } else {
    const isFreeSource = (source: Record<string, unknown>) => {
      const license = isRecord(source.license) ? source.license : null;
      return source.kind === "free" || license?.redistributable === true;
    };
    // Match the app defaults; explicitly selected translated sources remain valid.
    const defaultSources = readySources.filter((source) =>
      isFreeSource(source) && !source.is_synthetic &&
      normalizeStringValues(source.translation_languages).length === 0
    );
    const fallbackSources = readySources.filter((source) =>
      !source.is_synthetic && !isFreeSource(source)
    );
    sourceIds = (defaultSources.length > 0 ? defaultSources : fallbackSources)
      .map((source) => stringField(source, "source_id"))
      .filter((sourceId): sourceId is string => Boolean(sourceId));
  }

  return {
    revision: numberField(preferencesBody, "revision") ?? 0,
    sourceIds,
    configuredSourceIds,
    usesDefaults,
    sources: registeredSources.map((source) => {
      const sourceId = stringField(source, "source_id") as string;
      const capabilities = normalizeStringValues(source.capabilities);
      const queryable = source.status === "ready" && capabilities.includes("entry");
      return {
        sourceId,
        displayName: stringField(source, "display_name") ?? sourceId,
        kind: stringField(source, "kind") ?? "unknown",
        status: stringField(source, "status") ?? "unknown",
        capabilities,
        enabled: usesDefaults ? sourceIds.includes(sourceId) : configuredSourceIds.includes(sourceId),
        queryable
      };
    })
  };
}

export function publicHighlightCache(
  cache: HighlightSnapshotCache | null | undefined
): {
  learningLanguage: LearningLanguage | null;
  identitySelected: boolean;
  revision: string | null;
  stale: boolean;
  lastSuccessAt: string | null;
  counts: HighlightSnapshotCounts | null;
} {
  if (!cache) {
    return {
      learningLanguage: null,
      identitySelected: false,
      revision: null,
      stale: false,
      lastSuccessAt: null,
      counts: null
    };
  }
  return {
    learningLanguage: cache.learningLanguage,
    identitySelected: true,
    revision: cache.revision,
    stale: Boolean(cache.stale),
    lastSuccessAt: cache.fetchedAt,
    counts: countHighlightSnapshot(cache)
  };
}

export interface HighlightWordbookEntry {
  id: string;
  surface: string;
  variants: string[];
  status: "learning";
  highlight: true;
  source: "unfamiliar" | "wordbook";
  kind: "word" | "phrase";
}

export interface HighlightWordbook {
  revision: string;
  lang: LearningLanguage;
  source: "lumoralingo";
  stale: boolean;
  words: HighlightWordbookEntry[];
  phrases: HighlightWordbookEntry[];
  mastered: HighlightEntries;
}

export function buildWordbookFromHighlightSnapshot(
  snapshot: Pick<
    HighlightSnapshotCache,
    "revision" | "stale" | "learningLanguage" | "wordbook" | "unfamiliar" | "mastered"
  >
): HighlightWordbook {
  const effective = buildEffectiveHighlightSets(snapshot);
  const words: HighlightWordbookEntry[] = [
    ...effective.studyWords.map((surface) => ({
      id: `unfamiliar:word:${surface}`,
      surface,
      variants: [surface],
      status: "learning" as const,
      highlight: true as const,
      source: "unfamiliar" as const,
      kind: "word" as const
    })),
    ...effective.wordbookWords.map((surface) => ({
      id: `wordbook:word:${surface}`,
      surface,
      variants: [surface],
      status: "learning" as const,
      highlight: true as const,
      source: "wordbook" as const,
      kind: "word" as const
    }))
  ];
  const phrases: HighlightWordbookEntry[] = [
    ...effective.studyPhrases.map((surface) => ({
      id: `unfamiliar:phrase:${surface}`,
      surface,
      variants: [surface],
      status: "learning" as const,
      highlight: true as const,
      source: "unfamiliar" as const,
      kind: "phrase" as const
    })),
    ...effective.wordbookPhrases.map((surface) => ({
      id: `wordbook:phrase:${surface}`,
      surface,
      variants: [surface],
      status: "learning" as const,
      highlight: true as const,
      source: "wordbook" as const,
      kind: "phrase" as const
    }))
  ];

  return {
    revision: snapshot.revision,
    lang: snapshot.learningLanguage,
    source: "lumoralingo",
    stale: Boolean(snapshot.stale),
    words,
    phrases,
    mastered: {
      words: effective.masteredWords,
      phrases: effective.masteredPhrases
    }
  };
}

export interface WordWiseTarget {
  id: string;
  term: string;
  context: string;
}

export type WordWiseHint =
  | { id: string; status: "ready"; gloss: string }
  | { id: string; status: "unavailable" | "error" };

export class LumoraAuthClient {
  readonly backendOrigin: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private refreshPromise: Promise<TokenPair> | null = null;

  constructor(options: LumoraAuthClientOptions) {
    this.backendOrigin = normalizeBackendOrigin(options.backendOrigin);
    this.fetchImpl = (options.fetchImpl ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async exchangeExtensionCode(code: string, request: ExtensionAuthorizationRequest): Promise<TokenPair> {
    return this.requestExtensionTokens({
      grant_type: "authorization_code",
      code,
      redirect_uri: request.redirectUri,
      code_verifier: request.verifier
    });
  }

  async refreshExtension(refreshToken: string): Promise<TokenPair> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.requestExtensionTokens({
      grant_type: "refresh_token",
      refresh_token: refreshToken
    }).finally(() => { this.refreshPromise = null; });
    return this.refreshPromise;
  }

  async revokeExtension(refreshToken: string): Promise<void> {
    try {
      await this.request("/api/auth/extension/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: EXTENSION_CLIENT_ID, token: refreshToken }),
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer"
      }, { extensionAuth: true });
    } catch {
      // Local sign-out still completes when the server is unreachable.
    }
  }

  private async requestExtensionTokens(body: Record<string, string>): Promise<TokenPair> {
    const response = await this.request("/api/auth/extension/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: EXTENSION_CLIENT_ID, ...body }),
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer"
    }, { extensionAuth: true });
    return parseTokenResponse(await readJson(response));
  }

  // Retained for legacy sessions and existing fixture clients. New extension sign-ins use PKCE.
  async login(email: string, password: string): Promise<{ tokens: TokenPair; user: LumoraUser }> {
    const tokens = await this.requestTokenPair("/api/auth/login", {
      email: String(email ?? "").trim(),
      password: String(password ?? "")
    });
    const user = await this.getMe(tokens.accessToken);
    return { tokens, user };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.refreshPromise = this.requestTokenPair("/api/auth/refresh", {
      refresh_token: refreshToken
    }).finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  async getMe(accessToken: string): Promise<LumoraUser> {
    const response = await this.request("/api/auth/me", {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`
      }
    });
    return parseUserResponse(await readJson(response));
  }

  async getHighlightState(
    accessToken: string,
    etag?: string | null,
    options: { bypassCache?: boolean; learningLanguage?: LearningLanguage } = {}
  ): Promise<HighlightStateFetchResult> {
    const language = requireLanguage(options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE);
    const response = await this.request(
      `/api/learning/highlight-state?learning_language=${encodeURIComponent(language)}`,
      {
        method: "GET",
        ...(options.bypassCache ? { cache: "no-store" as const } : {}),
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(etag ? { "if-none-match": etag } : {})
        }
      },
      { acceptStatuses: [304] }
    );
    const responseEtag = response.headers.get("ETag");
    if (response.status === 304) return { notModified: true, etag: responseEtag };
    const snapshot = parseHighlightStateResponse(await readJson(response), language);
    if (responseEtag && responseEtag !== `W/"highlight-state-v3-${snapshot.revision.slice(10)}"`) {
      throw new LumoraApiError("protocol", "Highlight ETag does not match the received revision.");
    }
    return { notModified: false, etag: responseEtag, snapshot };
  }

  async hasPhraseAiConsent(accessToken: string, signal?: AbortSignal): Promise<boolean> {
    const body = await this.requestAndConsume("/api/settings/ai-consent", {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal
    }, readJson) as { choices?: unknown } | null;
    if (!Array.isArray(body?.choices)) {
      throw new LumoraApiError("protocol", "Invalid AI permissions response.");
    }
    return body.choices.some((choice) => choice?.feature === "phrase" && choice.enabled === true);
  }

  async generateWordWise(
    accessToken: string,
    items: readonly WordWiseTarget[],
    signal?: AbortSignal,
    learningLanguage = DEFAULT_LEARNING_LANGUAGE
  ): Promise<WordWiseHint[]> {
    if (items.length < 1 || items.length > 8 || items.some(({ id, term, context }) =>
        !id.trim() || id.length > 80 || !term.trim() || term.length > 160 ||
        !context.trim() || context.length > 280
    )) {
      throw new LumoraApiError("protocol", "Invalid Word Wise targets.");
    }
    const ids = new Set(items.map(({ id }) => id));
    if (ids.size !== items.length) throw new LumoraApiError("protocol", "Duplicate Word Wise target IDs.");
    return this.requestAndConsume("/api/reading/wordwise/extension", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ learning_language: requireLanguage(learningLanguage), items: items.map(({ id, term, context }) => ({ id, term, context })) }),
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal
    }, async (response) => parseWordWiseHints(await readJson(response), ids));
  }

  async explainLookup(accessToken: string, input: {
    learningLanguage: LearningLanguage;
    contentLanguage?: string;
    text: string;
    sentence?: string;
    explanationLocale: string;
    signal?: AbortSignal;
    onProgress?: (text: string) => void;
  }): Promise<string> {
    const text = Array.from(input.text.trim()).slice(0, 2_000).join("");
    const sentence = Array.from(input.sentence?.trim() ?? "").slice(0, 280).join("");
    if (!text) {
      throw new LumoraApiError("protocol", "Selected text is required for explanation.");
    }
    const payload = {
      text, ...(sentence ? { sentence } : { stage: "brief" }),
      ...(input.contentLanguage ? { content_language: input.contentLanguage } : {}),
      learning_language: requireLanguage(input.learningLanguage), explanation_locale: input.explanationLocale
    };
    return this.requestAndConsume(
      sentence ? "/api/sentence-study/explain-word" : "/api/dictionary/explain-selection",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",

          accept: "text/event-stream; profile=lumora-context-stages-v1"
        },
        body: JSON.stringify(payload),
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: input.signal
      },
      (response, signal) => readLookupExplanationStream(response, signal, input.onProgress)
    );
  }

  async lookupDictionary(
    accessToken: string,
    value: string,
    options: {
      signal?: AbortSignal;
      learningLanguage?: LearningLanguage;
      sourceIds?: readonly string[];
      sourceDisplayNames?: Readonly<Record<string, string>>;
    } = {}
  ): Promise<LumoraDictionaryLookupResult> {
    const word = canonicalizeWordbookEntry(value);
    if (!word) throw new LumoraApiError("protocol", "Word or phrase is required for dictionary lookup.");
    const language = requireLanguage(options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE);
    const query = new URLSearchParams({ learning_language: language });
    for (const id of normalizeStringValues(options.sourceIds)) query.append("source_id", id);
    const response = await this.request(
      `/api/dictionary/sources/lookup/${encodeURIComponent(word)}?${query}`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${accessToken}`
        },
        signal: options.signal
      }
    );
    return parseDictionaryLookupResponse(
      await readJson(response),
      word,
      options.sourceDisplayNames,
      this.backendOrigin
    );
  }

  async getDictionarySelection(
    accessToken: string,
    options: { signal?: AbortSignal; learningLanguage?: LearningLanguage } = {}
  ): Promise<LumoraDictionarySelection> {
    const requestInit = {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`
      },
      signal: options.signal
    } satisfies RequestInit;
    const [preferencesResponse, sourcesResponse] = await Promise.all([
      this.request("/api/settings/preferences", requestInit),
      this.request("/api/dictionary/sources", requestInit)
    ]);
    const [preferencesBody, sourcesBody] = await Promise.all([
      readJson(preferencesResponse),
      readJson(sourcesResponse)
    ]);
    return parseDictionarySelectionResponses(preferencesBody, sourcesBody, options.learningLanguage);
  }

  async listVocabularyLogs(
    accessToken: string,
    options: VocabularyLogListOptions = {}
  ): Promise<VocabularyLogItem[]> {
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(options.limit) || 100)));
    const offset = Math.max(0, Math.trunc(Number(options.offset) || 0));
    const beforeCreatedAt = String(options.beforeCreatedAt ?? "").trim();
    const beforeId = Number(options.beforeId);
    const hasCursorTime = beforeCreatedAt.length > 0;
    const hasCursorId = options.beforeId !== undefined && options.beforeId !== null;
    if (hasCursorTime !== hasCursorId) {
      throw new LumoraApiError(
        "protocol",
        "History cursor requires both beforeCreatedAt and beforeId."
      );
    }
    if (
      hasCursorTime &&
      (!Number.isFinite(Date.parse(beforeCreatedAt)) || !Number.isSafeInteger(beforeId) || beforeId < 1)
    ) {
      throw new LumoraApiError("protocol", "History cursor is malformed.");
    }
    if (hasCursorTime && offset > 0) {
      throw new LumoraApiError("protocol", "History cursor cannot be combined with offset.");
    }

    const language = requireLanguage(options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE);
    const params = new URLSearchParams({ limit: String(limit), learning_language: language });
    if (hasCursorTime) {
      params.set("before_created_at", beforeCreatedAt);
      params.set("before_id", String(beforeId));
    } else {
      params.set("offset", String(offset));
    }
    const response = await this.request(`/api/vocabulary/logs?${params}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`
      }
    });
    return parseVocabularyLogsResponse(await readJson(response), language);
  }

  async recordContentActivity(
    accessToken: string,
    input: { localDate: string; activeSecondsDelta: number }
  ): Promise<{ status: "ok" }> {
    if (!isValidLocalDate(input.localDate)) {
      throw new LumoraApiError("protocol", "Content activity local date is invalid.");
    }
    if (
      !Number.isSafeInteger(input.activeSecondsDelta) ||
      input.activeSecondsDelta < 1 ||
      input.activeSecondsDelta > 300
    ) {
      throw new LumoraApiError(
        "protocol",
        "Content activity seconds must be an integer from 1 through 300."
      );
    }

    const response = await this.request("/api/content/activity", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        source_type: "youtube",
        source_id: "youtube",
        mode: "youtube",
        local_date: input.localDate,
        active_seconds_delta: input.activeSecondsDelta
      })
    });
    const body = await readJson(response);
    if (!isRecord(body) || body.status !== "ok") {
      throw new LumoraApiError("protocol", "Content activity response is malformed.");
    }
    return { status: "ok" };
  }

  async logVocabulary(accessToken: string, input: Readonly<VocabularyLogRequest>) {
    if (!isVocabularyLogRequest(input) || !input.word.trim() ||
        resolveLanguageContext({ contentLanguage: input.content_language, defaultLanguage: input.learning_language })
          .learningLanguage !== input.learning_language) {
      throw new LumoraApiError("protocol", "Invalid vocabulary submission.");
    }
    const identity = identifyLexicalItem(input.word, input.learning_language);
    if (identity.itemType !== input.item_type) throw new LumoraApiError("protocol", "Invalid vocabulary item type.");
    const response = await this.request("/api/vocabulary/log", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(input)
    });
    const body = await readJson(response);
    if (!isVocabularyLogWriteResponse(body) || body.operation_id !== input.operation_id ||
        body.learning_language !== identity.learningLanguage || body.item_type !== identity.itemType ||
        body.canonical_text !== identity.canonicalText || !Number.isSafeInteger(body.id) || body.id <= 0 ||
        !Number.isSafeInteger(body.lookup_count) || body.lookup_count < 1 ||
        !Number.isFinite(Date.parse(body.first_looked_up_at)) || !Number.isFinite(Date.parse(body.last_looked_up_at))) {
      throw new LumoraApiError("protocol", "Vocabulary receipt does not match this operation.");
    }
    return body;
  }

  async setLexicalMastery(accessToken: string, input: LexicalMasteryRequest): Promise<LexicalMasteryResult> {
    if (!isLexicalMasteryRequest(input) || !input.operation_id || !input.text.trim()) {
      throw new LumoraApiError("protocol", "Invalid mastery submission.");
    }
    const identity = identifyLexicalItem(input.text, input.learning_language);
    if (identity.itemType !== input.item_type) throw new LumoraApiError("protocol", "Invalid mastery item type.");
    const response = await this.request("/api/vocabulary/mastery", {
      method: "PUT",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(input)
    });
    const body = await readJson(response);
    if (!isLexicalMasteryResponse(body) || body.operation_id !== input.operation_id ||
        body.learning_language !== identity.learningLanguage || body.item_type !== identity.itemType ||
        body.canonical_text !== identity.canonicalText || body.mastered !== input.mastered) {
      throw new LumoraApiError("protocol", "Mastery receipt does not match this operation.");
    }
    return { ...identity, operationId: body.operation_id, mastered: body.mastered };
  }

  async listWordbooks(accessToken: string, language = DEFAULT_LEARNING_LANGUAGE): Promise<WordbookSummary[]> {
    const response = await this.request(`/api/settings/wordbooks?learning_language=${requireLanguage(language)}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`
      }
    });
    const body = (await readJson(response)) as Record<string, unknown>;
    if (body.learning_language !== language || !Array.isArray(body.items)) {
      throw new LumoraApiError("protocol", "Invalid wordbook list.");
    }
    return body.items.map((item) => parseWordbookSummary(item, language));
  }

  async importWordbook(
    accessToken: string,
    input: { learningLanguage: LearningLanguage; fileName: string; content: ArrayBuffer | Uint8Array | Blob }
  ): Promise<WordbookImportResult> {
    const form = new FormData();
    const blob =
      input.content instanceof Blob
        ? input.content
        : new Blob([input.content as BlobPart], { type: "application/octet-stream" });
    form.append("learning_language", requireLanguage(input.learningLanguage));
    form.append("file", blob, input.fileName);
    const response = await this.request("/api/settings/wordbooks/import", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`
      },
      body: form
    });
    const body = (await readJson(response)) as Record<string, unknown>;
    const item = parseWordbookSummary(body.item, input.learningLanguage);
    if (canonicalizeText(item.name) !== canonicalizeText(input.fileName.replace(/\.(txt|csv)$/iu, "")) ||
        typeof body.created !== "boolean" ||
        ![body.imported_count, body.duplicate_count, body.skipped_count, body.total_count]
          .every((count) => Number.isSafeInteger(count) && Number(count) >= 0)) {
      throw new LumoraApiError("protocol", "Invalid wordbook import receipt.");
    }
    return {
      item,
      created: Boolean(body.created),
      importedCount: numberField(body, "imported_count") ?? numberField(body, "importedCount") ?? 0,
      duplicateCount: numberField(body, "duplicate_count") ?? numberField(body, "duplicateCount") ?? 0,
      skippedCount: numberField(body, "skipped_count") ?? numberField(body, "skippedCount") ?? 0,
      totalCount: numberField(body, "total_count") ?? numberField(body, "totalCount") ?? 0
    };
  }

  async setWordbookActive(
    accessToken: string,
    bookId: number | string,
    bookLifetimeId: string,
    isActive: boolean,
    language = DEFAULT_LEARNING_LANGUAGE
  ): Promise<WordbookSummary> {
    const response = await this.request(`/api/settings/wordbooks/${encodeURIComponent(String(bookId))}/active`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ learning_language: requireLanguage(language), book_lifetime_id: bookLifetimeId, is_active: isActive })
    });
    const body = (await readJson(response)) as Record<string, unknown>;
    const item = parseWordbookSummary(body.item, language);
    if (item.id !== Number(bookId) || item.lifetimeId !== bookLifetimeId || item.isActive !== isActive) {
      throw new LumoraApiError("protocol", "Mismatched wordbook update receipt.");
    }
    return item;
  }

  async deleteWordbook(accessToken: string, bookId: number | string, bookLifetimeId: string, language = DEFAULT_LEARNING_LANGUAGE): Promise<void> {
    const params = new URLSearchParams({ book_lifetime_id: bookLifetimeId, learning_language: requireLanguage(language) });
    const response = await this.request(`/api/settings/wordbooks/${encodeURIComponent(String(bookId))}?${params}`, {
      method: "DELETE", headers: { authorization: `Bearer ${accessToken}` }
    });
    const body = await readJson(response);
    if (!isRecord(body) || body.status !== "ok" || body.learning_language !== language ||
        body.book_id !== Number(bookId) || body.book_lifetime_id !== bookLifetimeId) {
      throw new LumoraApiError("protocol", "Mismatched wordbook delete receipt.");
    }
  }

  async logout(accessToken?: string): Promise<void> {
    try {
      await this.request("/api/auth/logout", {
        method: "POST",
        headers: accessToken
          ? {
              authorization: `Bearer ${accessToken}`
            }
          : undefined
      });
    } catch {
      // Logout is best-effort; local session is always cleared by the caller.
    }
  }

  private async requestTokenPair(path: string, body: Record<string, unknown>): Promise<TokenPair> {
    const response = await this.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });
    return parseTokenResponse(await readJson(response));
  }

  private request(
    path: string,
    init: RequestInit = {},
    options: { acceptStatuses?: number[]; extensionAuth?: boolean } = {}
  ): Promise<Response> {
    return this.requestAndConsume(path, init, (response) => response, options);
  }

  private async requestAndConsume<T>(
    path: string,
    init: RequestInit,
    consume: (response: Response, signal: AbortSignal) => T | Promise<T>,
    options: { acceptStatuses?: number[]; extensionAuth?: boolean } = {}
  ): Promise<T> {
    const controller = new AbortController();
    const parentSignal = init.signal ?? undefined;
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) {
      abortFromParent();
    } else {
      parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const acceptStatuses = new Set(options.acceptStatuses ?? []);
    try {
      const headers = {
        accept: "application/json",
        ...Object.fromEntries(new Headers(init.headers ?? {}).entries())
      };
      if (init.body instanceof FormData) {
        delete (headers as Record<string, string>)["content-type"];
        delete (headers as Record<string, string>)["Content-Type"];
      }
      controller.signal.throwIfAborted();
      const response = await this.fetchImpl(`${this.backendOrigin}${path}`, {
        ...init,
        credentials: "omit",
        signal: controller.signal,
        headers
      });
      if (response.ok || acceptStatuses.has(response.status)) {
        controller.signal.throwIfAborted();
        const value = await consume(response, controller.signal);
        controller.signal.throwIfAborted();
        return value;
      }
      if (options.extensionAuth) {
        const category = response.status === 400 || response.status === 401
          ? "auth_failed" : response.status === 403 ? "account_unavailable" : "network";
        throw new LumoraApiError(category, "Extension authorization failed. Please sign in again.", response.status);
      }
      throw await readHttpError(response);
    } catch (error) {
      if (parentSignal?.aborted) {
        throw parentSignal.reason instanceof Error
          ? parentSignal.reason
          : new DOMException("The operation was aborted.", "AbortError");
      }
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new LumoraApiError("network", "Request timed out.");
      }
      if (error instanceof LumoraApiError) {
        throw error;
      }
      throw new LumoraApiError(
        "network",
        error instanceof Error ? error.message : "Network request failed."
      );
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
  }
}

function parseWordWiseHints(value: unknown, expectedIds: ReadonlySet<string>): WordWiseHint[] {
  const items = (value as { items?: unknown } | null)?.items;
  const invalid = () => new LumoraApiError("protocol", "Invalid Word Wise response.");
  if (!Array.isArray(items) || items.length !== expectedIds.size) throw invalid();
  const seen = new Set<string>();
  return items.map((item): WordWiseHint => {
    const { id, status, gloss } = item ?? {};
    if (typeof id !== "string" || !expectedIds.has(id) || seen.has(id)) throw invalid();
    seen.add(id);
    if (status === "ready" && typeof gloss === "string" && gloss.length <= 80 && gloss === gloss.trim() &&
      /^[A-Za-z]+(?:['’\-][A-Za-z]+)*(?: [A-Za-z]+(?:['’\-][A-Za-z]+)*)*$/u.test(gloss)) {
      return { id, status, gloss };
    }
    if ((status === "unavailable" || status === "error") && gloss == null) return { id, status };
    throw invalid();
  });
}

const MAX_LOOKUP_EXPLANATION_LENGTH = 20_000;

function requireLookupExplanation(text: string): string {
  if (!text.trim() || text.length > MAX_LOOKUP_EXPLANATION_LENGTH) {
    throw new LumoraApiError("protocol", "Invalid explanation text.");
  }
  return text.trim();
}

async function readLookupExplanationStream(
  response: Response,
  signal: AbortSignal,
  onProgress?: (text: string) => void
): Promise<string> {
  if (!response.body || response.headers.get("content-type")?.split(";")[0] !== "text/event-stream") {
    throw new LumoraApiError("protocol", "Expected an explanation event stream.");
  }
  const reader = response.body.getReader();
  const cancelReader = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancelReader, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        throw new LumoraApiError("protocol", "Explanation stream ended before completion.");
      }
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/u.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r?\n/u)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        let event: { type?: unknown; code?: unknown; content?: unknown } | null;
        try {
          event = JSON.parse(data);
        } catch {
          throw new LumoraApiError("protocol", "Invalid explanation stream event.");
        }
        if (event?.type === "error") {
          throw new LumoraApiError("protocol", "The explanation could not be generated.", undefined,
            typeof event.code === "string" ? event.code : undefined);
        }
        if (event?.type === "done") return requireLookupExplanation(text);
        if (event?.type === "chunk" && typeof event.content === "string") {
          text += event.content;
          if (text.length > MAX_LOOKUP_EXPLANATION_LENGTH) {
            throw new LumoraApiError("protocol", "Explanation exceeds the text limit.");
          }
          onProgress?.(text);
        }
      }
      if (buffer.length > MAX_LOOKUP_EXPLANATION_LENGTH * 6) {
        throw new LumoraApiError("protocol", "Explanation event exceeds the text limit.");
      }
    }
  } finally {
    signal.removeEventListener("abort", cancelReader);
    cancelReader();
    reader.releaseLock();
  }
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}



function normalizeCanonicalList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const canonical = canonicalizeWordbookEntry(item);
    if (canonical) {
      unique.add(canonical);
    }
  }
  return [...unique].sort((left, right) => left.localeCompare(right));
}

function toCanonicalSet(values: string[] = []): Set<string> {
  return new Set(
    values
      .map(canonicalizeWordbookEntry)
      .filter(Boolean)
  );
}

function sortedSet(values: Set<string>): string[] {
  return [...values].sort((left, right) => left.localeCompare(right));
}



function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function isValidLocalDate(value: unknown): value is string {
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

function nullableStringField(
  record: Record<string, unknown>,
  snakeCaseKey: string,
  camelCaseKey: string
): string | null {
  const value = record[snakeCaseKey] ?? record[camelCaseKey];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeStringValues(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const values = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(values)];
}

function parseWordbookSummary(value: unknown, learningLanguage: LearningLanguage): WordbookSummary {
  if (!value || typeof value !== "object") {
    throw new LumoraApiError("protocol", "Wordbook summary was empty.");
  }
  const record = value as Record<string, unknown>;
  const { id, lifetime_id: lifetimeId, name, is_active: isActive, created_at: createdAt, updated_at: updatedAt } = record;
  const { word_count: wordCount, phrase_count: phraseCount, entry_count: entryCount } = record;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 ||
      typeof lifetimeId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(lifetimeId) ||
      typeof name !== "string" || !name.trim() || typeof isActive !== "boolean" ||
      record.learning_language !== learningLanguage ||
      typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt)) ||
      typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt)) ||
      ![wordCount, phraseCount, entryCount].every((count) => Number.isSafeInteger(count) && Number(count) >= 0)) {
    throw new LumoraApiError("protocol", "Invalid wordbook summary.");
  }
  return {
    id, lifetimeId, learningLanguage, name, isActive, createdAt, updatedAt,
    wordCount: Number(wordCount), phraseCount: Number(phraseCount), entryCount: Number(entryCount)
  };
}

function mapHttpError(status: number, detail: string, code?: string): LumoraApiError {
  if (status === 401) {
    return new LumoraApiError("auth_failed", detail || "Invalid email or password.", status, code);
  }
  if (status === 403) {
    return new LumoraApiError("account_unavailable", detail || "Account is unavailable.", status, code);
  }
  if (status === 404 || status === 405) {
    return new LumoraApiError("protocol", detail || "Backend does not support this auth endpoint.", status, code);
  }
  if (status >= 500) {
    return new LumoraApiError("network", detail || "Backend is unavailable.", status, code);
  }
  return new LumoraApiError("protocol", detail || `Unexpected auth response (${status}).`, status, code);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new LumoraApiError("protocol", "Backend returned a non-JSON response.", response.status);
  }
}

async function readHttpError(response: Response): Promise<LumoraApiError> {
  let body: Record<string, unknown> = {};
  try {
    const value = await response.json();
    if (value && typeof value === "object") body = value;
  } catch {
    // Ignore malformed error bodies and fall back to status text.
  }
  const detail = stringField(body, "detail") ?? (Array.isArray(body.detail)
    ? body.detail.map((item) => typeof item === "string" ? item : String(item?.msg ?? ""))
        .filter(Boolean).join("; ")
    : "");
  return mapHttpError(
    response.status,
    detail || stringField(body, "message") || response.statusText,
    stringField(body, "error")
  );
}
