export interface LookupInput {
  word: string;
  lang: string;
  context?: string;
  signal?: AbortSignal;
}

export interface NormalizedDefinition {
  pos?: string;
  meaning: string;
  translation?: string;
}

export interface NormalizedTranslation {
  text: string;
  provider: string;
  sourceLang?: string;
  targetLang?: string;
}

export interface NormalizedContextExplanation {
  text: string;
  source: string;
  model?: string;
  english?: string;
  simpleEnglish?: string;
  chinese?: string;
  stages?: NormalizedContextExplanationStage[];
}

export interface NormalizedContextExplanationStage {
  id: "english" | "simple-english" | "chinese" | string;
  label: string;
  text: string;
  lang?: string;
}

export interface NormalizedProviderIssue {
  source: string;
  message: string;
  status?: number | string;
}

export interface NormalizedLookupResult {
  word: string;
  phonetic?: string;
  definitions: NormalizedDefinition[];
  examples?: string[];
  translations?: NormalizedTranslation[];
  contextExplanation?: NormalizedContextExplanation;
  providerResults?: NormalizedLookupResult[];
  errors?: NormalizedProviderIssue[];
  source: string;
}

export interface DictionaryProvider {
  id: string;
  displayName: string;
  requiresAuth: boolean;
  lookup(input: LookupInput): Promise<NormalizedLookupResult>;
}

export interface FreeDictionaryProviderOptions {
  baseUrl?: string;
  timeoutMs?: number;
}

export interface DatamuseProviderOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxResults?: number;
}

export interface TranslationProviderOptions {
  baseUrl?: string;
  timeoutMs?: number;
  apiKey?: string;
  sourceLang?: string;
  targetLang?: string;
  region?: string;
  email?: string;
  useFreeApi?: boolean;
}

export interface DeepLXProviderOptions extends TranslationProviderOptions {
  endpoint?: string;
}

export interface ContextExplanationInput extends LookupInput {
  targetLang?: string;
}

export interface ContextExplanationProvider {
  id: string;
  displayName: string;
  requiresAuth: boolean;
  explain(input: ContextExplanationInput): Promise<NormalizedContextExplanation>;
  explainStream(
    input: ContextExplanationInput,
    onProgress: (progress: NormalizedContextExplanation) => void
  ): Promise<NormalizedContextExplanation>;
}

export interface LlmProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  endpointPath?: string;
  model?: string;
  prompt?: string;
  targetLang?: string;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  anthropicVersion?: string;
  apiKeyRequired?: boolean;
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  apiKeyQueryParam?: string;
  headers?: Record<string, string>;
}

export interface HttpProviderConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  requiresAuth?: boolean;
  auth?: {
    type: "bearer";
    token?: string;
  };
  lookup: {
    method?: "GET" | "POST";
    path: string;
    timeoutMs?: number;
    body?: JsonTemplate;
    responseMapping?: {
      word?: string;
      phonetic?: string;
      definitions?: string;
      examples?: string;
      source?: string;
    };
  };
}

export type JsonTemplate =
  | string
  | number
  | boolean
  | null
  | JsonTemplate[]
  | { [key: string]: JsonTemplate };

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

export class ProviderTimeoutError extends Error {
  constructor(readonly timeoutMs?: number) {
    super(timeoutMs ? `Provider lookup timed out after ${timeoutMs} ms.` : "Provider lookup timed out.");
    this.name = "ProviderTimeoutError";
  }
}

export function createHttpDictionaryProvider(
  config: HttpProviderConfig,
  fetchImpl: typeof fetch = fetch
): DictionaryProvider {
  return {
    id: config.id,
    displayName: config.displayName,
    requiresAuth: Boolean(config.requiresAuth ?? config.auth),
    async lookup(input) {
      const url = new URL(config.lookup.path, ensureTrailingSlash(config.baseUrl));
      const method = config.lookup.method ?? "POST";
      const headers = new Headers();
      let body: string | undefined;

      if (config.auth?.type === "bearer" && config.auth.token) {
        headers.set("authorization", `Bearer ${config.auth.token}`);
      }

      if (method === "GET") {
        url.searchParams.set("word", input.word);
        url.searchParams.set("lang", input.lang);
        if (input.context) {
          url.searchParams.set("context", input.context);
        }
      } else {
        headers.set("content-type", "application/json");
        body = JSON.stringify(renderTemplate(config.lookup.body ?? defaultLookupBody(), input));
      }

      const abortScope = createProviderAbortScope(config.lookup.timeoutMs, input.signal);

      try {
        const response = await fetchImpl(url, {
          method,
          headers,
          body,
          signal: abortScope.signal
        });
        const responseBody = await readResponseBody(response);
        if (!response.ok) {
          throw new ProviderHttpError(readErrorMessage(responseBody, response.statusText), response.status);
        }
        return normalizeLookupResult(responseBody, config, input.word);
      } catch (error) {
        throw abortScope.normalize(error);
      } finally {
        abortScope.cleanup();
      }
    }
  };
}

export function createFreeDictionaryProvider(
  fetchImpl: typeof fetch = fetch,
  options: FreeDictionaryProviderOptions = {}
): DictionaryProvider {
  const baseUrl = options.baseUrl ?? "https://api.dictionaryapi.dev/api/v2/entries/en/";

  return {
    id: "free-dictionary-api",
    displayName: "Free Dictionary API",
    requiresAuth: false,
    async lookup(input) {
      const word = input.word.trim().toLocaleLowerCase("en-US");
      const url = new URL(encodeURIComponent(word), ensureTrailingSlash(baseUrl));
      const abortScope = createProviderAbortScope(options.timeoutMs, input.signal);

      try {
        const response = await fetchImpl(url, {
          method: "GET",
          signal: abortScope.signal
        });
        const body = await readResponseBody(response);
        if (!response.ok) {
          throw new ProviderHttpError(readFreeDictionaryErrorMessage(body, response.status), response.status);
        }
        return normalizeFreeDictionaryResult(body, word);
      } catch (error) {
        throw abortScope.normalize(error);
      } finally {
        abortScope.cleanup();
      }
    }
  };
}

export function createDatamuseProvider(
  fetchImpl: typeof fetch = fetch,
  options: DatamuseProviderOptions = {}
): DictionaryProvider {
  const baseUrl = options.baseUrl ?? "https://api.datamuse.com/words";

  return {
    id: "datamuse",
    displayName: "Datamuse",
    requiresAuth: false,
    async lookup(input) {
      const word = input.word.trim().toLocaleLowerCase("en-US");
      const url = new URL(baseUrl);
      url.searchParams.set("sp", word);
      url.searchParams.set("qe", "sp");
      url.searchParams.set("md", "dpr");
      url.searchParams.set("ipa", "1");
      url.searchParams.set("max", String(options.maxResults ?? 5));

      const { response, body } = await fetchResponseBodyWithTimeout(
        fetchImpl,
        url,
        { method: "GET" },
        options.timeoutMs,
        input.signal
      );
      if (!response.ok) {
        throw new ProviderHttpError(readErrorMessage(body, response.statusText), response.status);
      }
      return normalizeDatamuseResult(body, word);
    }
  };
}

export function createMyMemoryTranslationProvider(
  fetchImpl: typeof fetch = fetch,
  options: TranslationProviderOptions = {}
): DictionaryProvider {
  const baseUrl = options.baseUrl ?? "https://api.mymemory.translated.net/get";

  return {
    id: "mymemory-translate",
    displayName: "MyMemory Translate",
    requiresAuth: false,
    async lookup(input) {
      const sourceLang = normalizeSourceLang(options.sourceLang ?? input.lang, "mymemory");
      const targetLang = normalizeTargetLang(options.targetLang, "mymemory");
      const url = new URL(baseUrl);
      url.searchParams.set("q", input.word);
      url.searchParams.set("langpair", `${sourceLang}|${targetLang}`);
      if (options.apiKey) {
        url.searchParams.set("key", options.apiKey);
      }
      if (options.email) {
        url.searchParams.set("de", options.email);
      }

      const { response, body } = await fetchResponseBodyWithTimeout(
        fetchImpl,
        url,
        { method: "GET" },
        options.timeoutMs,
        input.signal
      );
      if (!response.ok) {
        throw new ProviderHttpError(readErrorMessage(body, response.statusText), response.status);
      }
      return normalizedTranslationResult({
        word: input.word,
        text: optionalString(readJsonPathOrUndefined(body, "$.responseData.translatedText")),
        provider: "mymemory-translate",
        sourceLang,
        targetLang
      });
    }
  };
}

export function createGoogleTranslateProvider(
  fetchImpl: typeof fetch = fetch,
  options: TranslationProviderOptions = {}
): DictionaryProvider {
  const baseUrl = options.baseUrl ?? "https://translation.googleapis.com/language/translate/v2";

  return {
    id: "google-translate",
    displayName: "Google Cloud Translation",
    requiresAuth: true,
    async lookup(input) {
      if (!options.apiKey) {
        throw new ProviderHttpError("Google Cloud Translation API key is required.", 401);
      }
      const sourceLang = normalizeSourceLang(options.sourceLang ?? input.lang, "google");
      const targetLang = normalizeTargetLang(options.targetLang, "google");
      const url = new URL(baseUrl);
      url.searchParams.set("key", options.apiKey);
      url.searchParams.set("q", input.word);
      url.searchParams.set("source", sourceLang);
      url.searchParams.set("target", targetLang);
      url.searchParams.set("format", "text");

      const { response, body } = await fetchResponseBodyWithTimeout(
        fetchImpl,
        url,
        { method: "POST" },
        options.timeoutMs,
        input.signal
      );
      if (!response.ok) {
        throw new ProviderHttpError(readGoogleErrorMessage(body, response.statusText), response.status);
      }
      return normalizedTranslationResult({
        word: input.word,
        text: optionalString(readJsonPathOrUndefined(body, "$.data.translations.0.translatedText")),
        provider: "google-translate",
        sourceLang,
        targetLang
      });
    }
  };
}

export function createMicrosoftTranslatorProvider(
  fetchImpl: typeof fetch = fetch,
  options: TranslationProviderOptions = {}
): DictionaryProvider {
  const baseUrl = options.baseUrl ?? "https://api.cognitive.microsofttranslator.com/translate";

  return {
    id: "microsoft-translator",
    displayName: "Microsoft Translator",
    requiresAuth: true,
    async lookup(input) {
      if (!options.apiKey) {
        throw new ProviderHttpError("Microsoft Translator API key is required.", 401);
      }
      const sourceLang = normalizeSourceLang(options.sourceLang ?? input.lang, "microsoft");
      const targetLang = normalizeTargetLang(options.targetLang, "microsoft");
      const url = new URL(baseUrl);
      url.searchParams.set("api-version", "3.0");
      url.searchParams.set("from", sourceLang);
      url.searchParams.set("to", targetLang);
      const headers = new Headers({
        "content-type": "application/json",
        "ocp-apim-subscription-key": options.apiKey
      });
      if (options.region) {
        headers.set("ocp-apim-subscription-region", options.region);
      }

      const { response, body } = await fetchResponseBodyWithTimeout(
        fetchImpl,
        url,
        {
          method: "POST",
          headers,
          body: JSON.stringify([{ text: input.word }])
        },
        options.timeoutMs,
        input.signal
      );
      if (!response.ok) {
        throw new ProviderHttpError(readMicrosoftErrorMessage(body, response.statusText), response.status);
      }
      return normalizedTranslationResult({
        word: input.word,
        text: optionalString(readJsonPathOrUndefined(body, "$.0.translations.0.text")),
        provider: "microsoft-translator",
        sourceLang,
        targetLang
      });
    }
  };
}

export function createDeepLProvider(
  fetchImpl: typeof fetch = fetch,
  options: TranslationProviderOptions = {}
): DictionaryProvider {
  const baseUrl =
    options.baseUrl ?? (options.useFreeApi ? "https://api-free.deepl.com/v2/translate" : "https://api.deepl.com/v2/translate");

  return {
    id: "deepl",
    displayName: "DeepL",
    requiresAuth: true,
    async lookup(input) {
      if (!options.apiKey) {
        throw new ProviderHttpError("DeepL API key is required.", 401);
      }
      const sourceLang = normalizeSourceLang(options.sourceLang ?? input.lang, "deepl").toUpperCase();
      const targetLang = normalizeTargetLang(options.targetLang, "deepl");
      const { response, body } = await fetchResponseBodyWithTimeout(
        fetchImpl,
        baseUrl,
        {
          method: "POST",
          headers: {
            authorization: `DeepL-Auth-Key ${options.apiKey}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            text: [input.word],
            source_lang: sourceLang,
            target_lang: targetLang,
            ...(input.context ? { context: input.context } : {})
          })
        },
        options.timeoutMs,
        input.signal
      );
      if (!response.ok) {
        throw new ProviderHttpError(readDeepLErrorMessage(body, response.statusText), response.status);
      }
      return normalizedTranslationResult({
        word: input.word,
        text: optionalString(readJsonPathOrUndefined(body, "$.translations.0.text")),
        provider: "deepl",
        sourceLang,
        targetLang
      });
    }
  };
}

export function createDeepLXProvider(
  fetchImpl: typeof fetch = fetch,
  options: DeepLXProviderOptions = {}
): DictionaryProvider {
  const baseUrl = options.baseUrl ?? "http://127.0.0.1:1188";
  const endpoint = options.endpoint ?? "translate";

  return {
    id: "deeplx",
    displayName: "DeepLX",
    requiresAuth: Boolean(options.apiKey),
    async lookup(input) {
      const sourceLang = normalizeSourceLang(options.sourceLang ?? input.lang, "deeplx").toUpperCase();
      const targetLang = normalizeTargetLang(options.targetLang, "deeplx");
      const headers = new Headers({ "content-type": "application/json" });
      if (options.apiKey) {
        headers.set("authorization", `Bearer ${options.apiKey}`);
        headers.set("x-api-key", options.apiKey);
      }
      const { response, body } = await fetchResponseBodyWithTimeout(
        fetchImpl,
        deepLXTranslateUrl(baseUrl, endpoint),
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            text: input.word,
            source_lang: sourceLang,
            target_lang: targetLang
          })
        },
        options.timeoutMs,
        input.signal
      );
      if (!response.ok) {
        throw new ProviderHttpError(readErrorMessage(body, response.statusText), response.status);
      }
      const bodyStatusCode = Number(readJsonPathOrUndefined(body, "$.code"));
      if (bodyStatusCode && bodyStatusCode !== 200) {
        throw new ProviderHttpError(readErrorMessage(body, "DeepLX request failed."), bodyStatusCode);
      }
      const translatedText = readDeepLXTranslationText(body);
      if (isUnexpectedDeepLXNotice(translatedText, input.word)) {
        throw new ProviderHttpError("DeepLX returned a service notice instead of translated text. Check the DeepLX endpoint and API key.", 502);
      }
      return normalizedTranslationResult({
        word: input.word,
        text: translatedText,
        provider: "deeplx",
        sourceLang,
        targetLang
      });
    }
  };
}

export function createOpenAICompatibleContextProvider(
  fetchImpl: typeof fetch = fetch,
  options: LlmProviderOptions = {}
): ContextExplanationProvider {
  const baseUrl = options.baseUrl ?? "https://api.openai.com/v1";
  const model = options.model ?? "gpt-4.1-mini";

  const requestExplanation = async (
    input: ContextExplanationInput,
    streaming: boolean,
    onProgress?: (progress: NormalizedContextExplanation) => void
  ): Promise<NormalizedContextExplanation> => {
    if (options.apiKeyRequired !== false && !options.apiKey) {
      throw new ProviderHttpError("LLM API key is required.", 401);
    }
    const url = llmEndpointUrl(baseUrl, options.endpointPath ?? "chat/completions", model);
    const headers = llmRequestHeaders(options, {});
    applyLlmApiKey(url, headers, options, {
      apiKeyHeader: "authorization",
      apiKeyPrefix: "Bearer "
    });
    const requestBody: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: contextSystemPrompt(options.targetLang) },
        { role: "user", content: renderContextPrompt(input, options.prompt) }
      ],
      temperature: options.temperature ?? 0.2
    };
    requestBody[options.maxTokensField ?? "max_tokens"] = options.maxTokens ?? 700;
    if (streaming) {
      requestBody.stream = true;
      headers.set("accept", "text/event-stream");
    }
    const requestInit = {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody)
    };
    const consumeResponse = async (
      response: Response,
      onActivity?: () => void
    ): Promise<NormalizedContextExplanation> => {
      if (!response.ok) {
        const body = await readResponseBody(response);
        throw new ProviderHttpError(readOpenAIErrorMessage(body, response.statusText), response.status);
      }
      if (streaming && isEventStreamResponse(response)) {
        return readContextExplanationEventStream(response, {
          source: "openai-compatible",
          model,
          onProgress,
          onActivity,
          readDelta: readOpenAIStreamDelta,
          readError: (body) => readStreamError(body, readOpenAIErrorMessage)
        });
      }
      const body = await readResponseBody(response);
      return {
        ...normalizeContextExplanation(readOpenAIText(body)),
        source: "openai-compatible",
        model
      };
    };
    return fetchAndConsumeWithTimeout(
      fetchImpl,
      url,
      requestInit,
      options.timeoutMs,
      input.signal,
      consumeResponse,
      { resetTimeoutOnActivity: streaming }
    );
  };

  return {
    id: "openai-compatible",
    displayName: "OpenAI-compatible LLM",
    requiresAuth: options.apiKeyRequired !== false,
    explain(input) {
      return requestExplanation(input, false);
    },
    explainStream(input, onProgress) {
      return requestExplanation(input, true, onProgress);
    }
  };
}

export function createAnthropicContextProvider(
  fetchImpl: typeof fetch = fetch,
  options: LlmProviderOptions = {}
): ContextExplanationProvider {
  const baseUrl = options.baseUrl ?? "https://api.anthropic.com/v1";
  const model = options.model ?? "claude-3-5-haiku-latest";

  const requestExplanation = async (
    input: ContextExplanationInput,
    streaming: boolean,
    onProgress?: (progress: NormalizedContextExplanation) => void
  ): Promise<NormalizedContextExplanation> => {
    if (options.apiKeyRequired !== false && !options.apiKey) {
      throw new ProviderHttpError("Anthropic API key is required.", 401);
    }
    const url = llmEndpointUrl(baseUrl, options.endpointPath ?? "messages", model);
    const headers = llmRequestHeaders(options, {
      defaults: {
        "anthropic-dangerous-direct-browser-access": "true",
        "anthropic-version": options.anthropicVersion ?? "2023-06-01"
      }
    });
    applyLlmApiKey(url, headers, options, {
      apiKeyHeader: "x-api-key",
      apiKeyPrefix: ""
    });
    if (streaming) {
      headers.set("accept", "text/event-stream");
    }
    const requestInit = {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        max_tokens: options.maxTokens ?? 700,
        temperature: options.temperature ?? 0.2,
        system: contextSystemPrompt(options.targetLang),
        messages: [{ role: "user", content: renderContextPrompt(input, options.prompt) }],
        ...(streaming ? { stream: true } : {})
      })
    };
    const consumeResponse = async (
      response: Response,
      onActivity?: () => void
    ): Promise<NormalizedContextExplanation> => {
      if (!response.ok) {
        const body = await readResponseBody(response);
        throw new ProviderHttpError(readAnthropicErrorMessage(body, response.statusText), response.status);
      }
      if (streaming && isEventStreamResponse(response)) {
        return readContextExplanationEventStream(response, {
          source: "anthropic",
          model,
          onProgress,
          onActivity,
          readDelta: readAnthropicStreamDelta,
          readError: (body) => readStreamError(body, readAnthropicErrorMessage)
        });
      }
      const body = await readResponseBody(response);
      return {
        ...normalizeContextExplanation(readAnthropicText(body)),
        source: "anthropic",
        model
      };
    };
    return fetchAndConsumeWithTimeout(
      fetchImpl,
      url,
      requestInit,
      options.timeoutMs,
      input.signal,
      consumeResponse,
      { resetTimeoutOnActivity: streaming }
    );
  };

  return {
    id: "anthropic",
    displayName: "Anthropic Claude",
    requiresAuth: options.apiKeyRequired !== false,
    explain(input) {
      return requestExplanation(input, false);
    },
    explainStream(input, onProgress) {
      return requestExplanation(input, true, onProgress);
    }
  };
}

export function createGeminiContextProvider(
  fetchImpl: typeof fetch = fetch,
  options: LlmProviderOptions = {}
): ContextExplanationProvider {
  const baseUrl = options.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
  const model = options.model ?? "gemini-2.0-flash";

  const requestExplanation = async (
    input: ContextExplanationInput,
    streaming: boolean,
    onProgress?: (progress: NormalizedContextExplanation) => void
  ): Promise<NormalizedContextExplanation> => {
    if (options.apiKeyRequired !== false && !options.apiKey) {
      throw new ProviderHttpError("Gemini API key is required.", 401);
    }
    const endpointPath = options.endpointPath ?? "models/{model}:generateContent";
    const url = llmEndpointUrl(baseUrl, endpointPath, model);
    if (streaming) {
      url.pathname = url.pathname.replace(/:generateContent$/i, ":streamGenerateContent");
      url.searchParams.set("alt", "sse");
    }
    const headers = llmRequestHeaders(options, {});
    applyLlmApiKey(url, headers, options, {
      apiKeyQueryParam: "key"
    });
    if (streaming) {
      headers.set("accept", "text/event-stream");
    }
    const requestInit = {
      method: "POST",
      headers,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: contextSystemPrompt(options.targetLang) }]
        },
        contents: [
          {
            role: "user",
            parts: [{ text: renderContextPrompt(input, options.prompt) }]
          }
        ],
        generationConfig: {
          temperature: options.temperature ?? 0.2,
          maxOutputTokens: options.maxTokens ?? 700
        }
      })
    };
    const consumeResponse = async (
      response: Response,
      onActivity?: () => void
    ): Promise<NormalizedContextExplanation> => {
      if (!response.ok) {
        const body = await readResponseBody(response);
        throw new ProviderHttpError(readGoogleErrorMessage(body, response.statusText), response.status);
      }
      if (streaming && isEventStreamResponse(response)) {
        return readContextExplanationEventStream(response, {
          source: "gemini",
          model,
          onProgress,
          onActivity,
          readDelta: readGeminiStreamDelta,
          readError: (body) => readStreamError(body, readGoogleErrorMessage)
        });
      }
      const body = await readResponseBody(response);
      return {
        ...normalizeContextExplanation(readGeminiText(body)),
        source: "gemini",
        model
      };
    };
    return fetchAndConsumeWithTimeout(
      fetchImpl,
      url,
      requestInit,
      options.timeoutMs,
      input.signal,
      consumeResponse,
      { resetTimeoutOnActivity: streaming }
    );
  };

  return {
    id: "gemini",
    displayName: "Google Gemini",
    requiresAuth: options.apiKeyRequired !== false,
    explain(input) {
      return requestExplanation(input, false);
    },
    explainStream(input, onProgress) {
      return requestExplanation(input, true, onProgress);
    }
  };
}

interface ContextExplanationStreamOptions {
  source: string;
  model: string;
  onProgress?: (progress: NormalizedContextExplanation) => void;
  onActivity?: () => void;
  readDelta: (body: unknown) => string | undefined;
  readError: (body: unknown) => { message: string; status: number } | undefined;
}

interface ServerSentEvent {
  event?: string;
  data: string;
}

type ContextExplanationSectionField = "english" | "simpleEnglish" | "chinese";

interface ContextExplanationSectionStream {
  activeField?: ContextExplanationSectionField;
  buffer: string;
  fields: Record<ContextExplanationSectionField, string>;
  markerFound: boolean;
}

const CONTEXT_EXPLANATION_SECTION_MARKERS: ReadonlyArray<{
  marker: string;
  field: ContextExplanationSectionField;
}> = [
  { marker: "## EN", field: "english" },
  { marker: "## SE", field: "simpleEnglish" },
  { marker: "## ZH", field: "chinese" }
];
const CONTEXT_EXPLANATION_SECTION_MARKER_LENGTH = 5;
const CONTEXT_EXPLANATION_SECTION_BUFFER_LIMIT = CONTEXT_EXPLANATION_SECTION_MARKER_LENGTH - 1;

function isEventStreamResponse(response: Response): boolean {
  return response.headers.get("content-type")?.toLocaleLowerCase("en-US").includes("text/event-stream") ?? false;
}

async function readContextExplanationEventStream(
  response: Response,
  options: ContextExplanationStreamOptions
): Promise<NormalizedContextExplanation> {
  let rawText = "";
  const sectionStream = createContextExplanationSectionStream();
  await readServerSentEvents(response, (event) => {
    if (!event.data || event.data.trim() === "[DONE]") {
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(event.data) as unknown;
    } catch {
      throw new Error(`The ${options.source} stream returned malformed JSON.`);
    }

    const streamError = options.readError(body);
    if (streamError) {
      throw new ProviderHttpError(streamError.message, streamError.status);
    }

    const delta = options.readDelta(body);
    if (!delta) {
      return;
    }
    rawText += delta;
    const sectionProgress = appendContextExplanationSectionChunk(sectionStream, delta);
    const progress = sectionStream.markerFound
      ? sectionProgress
      : sectionStream.buffer
        ? null
        : normalizePartialContextExplanation(rawText);
    if (progress) {
      options.onProgress?.({
        ...progress,
        source: options.source,
        model: options.model
      });
    }
  }, options.onActivity);

  if (!rawText.trim()) {
    throw new Error(`The ${options.source} stream returned no text content.`);
  }
  const sectionResult = appendContextExplanationSectionChunk(sectionStream, "", true);
  return {
    ...(sectionResult ?? normalizeContextExplanation(rawText)),
    source: options.source,
    model: options.model
  };
}

async function readServerSentEvents(
  response: Response,
  onEvent: (event: ServerSentEvent) => void,
  onActivity?: () => void
): Promise<void> {
  if (!response.body) {
    throw new Error("The provider returned an empty response stream.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType: string | undefined;
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length > 0) {
      onEvent({
        event: eventType,
        data: dataLines.join("\n")
      });
    }
    eventType = undefined;
    dataLines = [];
  };

  const consumeLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, "").replace(/^\uFEFF/, "");
    if (!line) {
      dispatch();
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    const rawValue = colon >= 0 ? line.slice(colon + 1) : "";
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
    if (field === "event") {
      eventType = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value && value.byteLength > 0) {
      onActivity?.();
    }
    buffer += decoder.decode(value, { stream: !done });
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      consumeLine(buffer.slice(0, newlineIndex));
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf("\n");
    }
    if (done) {
      break;
    }
  }

  if (buffer) {
    consumeLine(buffer);
  }
  dispatch();
}

function readOpenAIStreamDelta(body: unknown): string | undefined {
  const content = readJsonPathOrUndefined(body, "$.choices.0.delta.content");
  return (
    optionalString(content) ??
    textFromContentBlocks(content) ??
    optionalString(readJsonPathOrUndefined(body, "$.choices.0.text"))
  );
}

function readAnthropicStreamDelta(body: unknown): string | undefined {
  return optionalString(readJsonPathOrUndefined(body, "$.delta.text"));
}

function readGeminiStreamDelta(body: unknown): string | undefined {
  const parts = readJsonPathOrUndefined(body, "$.candidates.0.content.parts");
  if (!Array.isArray(parts)) {
    return undefined;
  }
  const text = parts
    .map((part) => optionalString((part as Record<string, unknown>)?.text))
    .filter(Boolean)
    .join("");
  return text || undefined;
}

function readStreamError(
  body: unknown,
  messageReader: (body: unknown, fallback: string) => string
): { message: string; status: number } | undefined {
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  if (record.type !== "error" && !record.error) {
    return undefined;
  }
  const status = Number(readJsonPathOrUndefined(body, "$.error.status") ?? readJsonPathOrUndefined(body, "$.error.code"));
  return {
    message: messageReader(body, "The provider stream failed."),
    status: Number.isFinite(status) && status >= 400 ? status : 502
  };
}

function llmEndpointUrl(baseUrl: string, endpointPath: string, model: string): URL {
  const renderedEndpoint = endpointPath.replaceAll("{model}", encodeURIComponent(model));
  if (/^https?:\/\//i.test(renderedEndpoint)) {
    return new URL(renderedEndpoint);
  }
  const normalizedEndpoint = renderedEndpoint.replace(/^\/+/, "");
  const parsedBaseUrl = new URL(baseUrl);
  const normalizedBasePath = parsedBaseUrl.pathname.replace(/^\/+|\/+$/g, "");
  const endpointPathname = normalizedEndpoint.split(/[?#]/, 1)[0].replace(/^\/+|\/+$/g, "");
  if (endpointPathname && normalizedBasePath.endsWith(endpointPathname)) {
    const endpointUrl = new URL(parsedBaseUrl.toString());
    const queryIndex = normalizedEndpoint.indexOf("?");
    if (queryIndex >= 0) {
      endpointUrl.search = normalizedEndpoint.slice(queryIndex);
    }
    return endpointUrl;
  }
  return new URL(normalizedEndpoint, ensureTrailingSlash(baseUrl));
}

function llmRequestHeaders(
  options: LlmProviderOptions,
  settings: {
    defaults?: Record<string, string>;
  }
): Headers {
  const headers = new Headers(settings.defaults);
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }
  headers.set("content-type", "application/json");
  return headers;
}

function applyLlmApiKey(
  url: URL,
  headers: Headers,
  options: LlmProviderOptions,
  defaults: {
    apiKeyHeader?: string;
    apiKeyPrefix?: string;
    apiKeyQueryParam?: string;
  }
): void {
  if (!options.apiKey) {
    return;
  }
  if (options.apiKeyQueryParam !== undefined) {
    if (options.apiKeyQueryParam) {
      url.searchParams.set(options.apiKeyQueryParam, options.apiKey);
    }
    return;
  }
  if (options.apiKeyHeader !== undefined) {
    if (options.apiKeyHeader) {
      headers.set(options.apiKeyHeader, `${options.apiKeyPrefix ?? ""}${options.apiKey}`);
    }
    return;
  }
  if (defaults.apiKeyQueryParam) {
    url.searchParams.set(defaults.apiKeyQueryParam, options.apiKey);
    return;
  }
  if (defaults.apiKeyHeader) {
    headers.set(defaults.apiKeyHeader, `${defaults.apiKeyPrefix ?? ""}${options.apiKey}`);
  }
}

function normalizeLookupResult(body: unknown, config: HttpProviderConfig, fallbackWord: string): NormalizedLookupResult {
  const mapping = config.lookup.responseMapping ?? {};
  const word = String(readMappedValue(body, mapping.word, "word") ?? fallbackWord);
  const definitionsValue = readMappedValue(body, mapping.definitions, "definitions");
  const definitions = Array.isArray(definitionsValue)
    ? definitionsValue.map(normalizeDefinition).filter((definition): definition is NormalizedDefinition => Boolean(definition))
    : [];

  return {
    word,
    phonetic: optionalString(readMappedValue(body, mapping.phonetic, "phonetic")),
    definitions,
    examples: stringArray(readMappedValue(body, mapping.examples, "examples")),
    source: String(readMappedValue(body, mapping.source, "source") ?? config.id)
  };
}

function normalizeDefinition(value: unknown): NormalizedDefinition | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const meaning = optionalString(record.meaning);
  if (!meaning) {
    return null;
  }
  return {
    pos: optionalString(record.pos),
    meaning,
    translation: optionalString(record.translation)
  };
}

function normalizeFreeDictionaryResult(body: unknown, fallbackWord: string): NormalizedLookupResult {
  if (!Array.isArray(body) || body.length === 0 || !body[0] || typeof body[0] !== "object") {
    throw new Error("Free Dictionary API returned a malformed response.");
  }

  const entry = body[0] as Record<string, unknown>;
  const meanings = Array.isArray(entry.meanings) ? entry.meanings : [];
  const definitions: NormalizedDefinition[] = [];
  const examples: string[] = [];

  for (const meaning of meanings) {
    if (!meaning || typeof meaning !== "object") {
      continue;
    }
    const meaningRecord = meaning as Record<string, unknown>;
    const pos = optionalString(meaningRecord.partOfSpeech);
    const rawDefinitions = Array.isArray(meaningRecord.definitions) ? meaningRecord.definitions : [];
    for (const definition of rawDefinitions) {
      if (!definition || typeof definition !== "object") {
        continue;
      }
      const definitionRecord = definition as Record<string, unknown>;
      const text = optionalString(definitionRecord.definition);
      if (!text) {
        continue;
      }
      definitions.push({
        pos,
        meaning: text
      });
      const example = optionalString(definitionRecord.example);
      if (example) {
        examples.push(example);
      }
    }
  }

  return {
    word: optionalString(entry.word) ?? fallbackWord,
    phonetic: optionalString(entry.phonetic) ?? firstPhoneticText(entry.phonetics),
    definitions,
    examples,
    source: "free-dictionary-api"
  };
}

function normalizeDatamuseResult(body: unknown, fallbackWord: string): NormalizedLookupResult {
  if (!Array.isArray(body)) {
    throw new Error("Datamuse returned a malformed response.");
  }

  const lowerWord = fallbackWord.toLocaleLowerCase("en-US");
  const entry =
    body.find((item) => item && typeof item === "object" && optionalString((item as Record<string, unknown>).word)?.toLocaleLowerCase("en-US") === lowerWord) ??
    body[0];
  if (!entry || typeof entry !== "object") {
    return {
      word: fallbackWord,
      definitions: [],
      examples: [],
      source: "datamuse"
    };
  }

  const record = entry as Record<string, unknown>;
  const rawDefinitions = Array.isArray(record.defs) ? record.defs : [];
  const definitions = rawDefinitions
    .map((value) => parseDatamuseDefinition(optionalString(value)))
    .filter((definition): definition is NormalizedDefinition => Boolean(definition));

  return {
    word: optionalString(record.word) ?? fallbackWord,
    phonetic: readDatamusePhonetic(record.tags),
    definitions,
    examples: [],
    source: "datamuse"
  };
}

function parseDatamuseDefinition(value: string | undefined): NormalizedDefinition | null {
  if (!value) {
    return null;
  }
  const [rawPos, ...meaningParts] = value.split("\t");
  const meaning = meaningParts.join("\t").trim();
  if (!meaning) {
    return null;
  }
  return {
    pos: normalizeDatamusePartOfSpeech(rawPos),
    meaning
  };
}

function normalizeDatamusePartOfSpeech(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    return undefined;
  }
  const map: Record<string, string> = {
    adj: "adjective",
    adv: "adverb",
    n: "noun",
    u: "unknown",
    v: "verb"
  };
  return map[normalized] ?? normalized;
}

function readDatamusePhonetic(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const tag = value.map((item) => optionalString(item)).find((item): item is string => Boolean(item?.startsWith("pron:")));
  return tag ? tag.slice("pron:".length) : undefined;
}

function normalizedTranslationResult(input: {
  word: string;
  text?: string;
  provider: string;
  sourceLang?: string;
  targetLang?: string;
}): NormalizedLookupResult {
  const text = input.text?.trim();
  return {
    word: input.word,
    definitions: text
      ? [
          {
            pos: "translation",
            meaning: "Translation",
            translation: text
          }
        ]
      : [],
    examples: [],
    translations: text
      ? [
          {
            text,
            provider: input.provider,
            sourceLang: input.sourceLang,
            targetLang: input.targetLang
          }
        ]
      : [],
    source: input.provider
  };
}

async function fetchResponseBodyWithTimeout(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs?: number,
  signal?: AbortSignal
): Promise<{ response: Response; body: unknown }> {
  return fetchAndConsumeWithTimeout(fetchImpl, input, init, timeoutMs, signal, async (response) => ({
    response,
    body: await readResponseBody(response)
  }));
}

async function fetchAndConsumeWithTimeout<T>(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
  consume: (response: Response, onActivity?: () => void) => Promise<T>,
  options: { resetTimeoutOnActivity?: boolean } = {}
): Promise<T> {
  const abortScope = createProviderAbortScope(timeoutMs, signal);

  try {
    const response = await fetchImpl(input, {
      ...init,
      signal: abortScope.signal ?? init.signal
    });
    const onActivity = options.resetTimeoutOnActivity ? abortScope.touch : undefined;
    onActivity?.();
    return await consume(response, onActivity);
  } catch (error) {
    throw abortScope.normalize(error);
  } finally {
    abortScope.cleanup();
  }
}

function createProviderAbortScope(timeoutMs?: number, parentSignal?: AbortSignal) {
  const controller = new AbortController();
  let owner: "parent" | "timeout" | undefined;
  let timeoutError: ProviderTimeoutError | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const armTimeout = () => {
    if (!timeoutMs || controller.signal.aborted) {
      return;
    }
    if (timeout) {
      clearTimeout(timeout);
    }
    timeout = setTimeout(() => {
      if (controller.signal.aborted) {
        return;
      }
      owner = "timeout";
      timeoutError = new ProviderTimeoutError(timeoutMs);
      controller.abort(timeoutError);
    }, timeoutMs);
  };
  const abortFromParent = () => {
    if (controller.signal.aborted) {
      return;
    }
    owner = "parent";
    controller.abort(parentSignal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
  };
  armTimeout();
  if (parentSignal?.aborted) {
    abortFromParent();
  } else {
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  }

  return {
    signal: timeoutMs || parentSignal ? controller.signal : undefined,
    touch: () => {
      if (!owner) {
        armTimeout();
      }
    },
    normalize(error: unknown): unknown {
      if (owner === "timeout") {
        return timeoutError ?? new ProviderTimeoutError(timeoutMs);
      }
      if (owner === "parent") {
        return parentSignal?.reason ?? error;
      }
      return error;
    },
    cleanup() {
      if (timeout) {
        clearTimeout(timeout);
      }
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
  };
}

function normalizeSourceLang(value: string | undefined, provider: string): string {
  const normalized = String(value || "en").trim();
  if (provider === "deepl" || provider === "deeplx") {
    return normalized.toUpperCase().replace(/^EN-.+$/i, "EN");
  }
  if (provider === "microsoft" && normalized.toLocaleLowerCase("en-US") === "zh-cn") {
    return "zh-Hans";
  }
  return normalized;
}

function normalizeTargetLang(value: string | undefined, provider: string): string {
  const normalized = String(value || "zh-Hans").trim();
  const lower = normalized.toLocaleLowerCase("en-US");
  if (provider === "deeplx") {
    if (lower === "zh" || lower === "zh-cn" || lower === "zh-hans") {
      return "ZH";
    }
    if (lower === "zh-tw" || lower === "zh-hant") {
      return "ZH-HANT";
    }
    return normalized.toUpperCase();
  }
  if (provider === "deepl") {
    if (lower === "zh" || lower === "zh-cn" || lower === "zh-hans") {
      return "ZH-HANS";
    }
    if (lower === "zh-tw" || lower === "zh-hant") {
      return "ZH-HANT";
    }
    return normalized.toUpperCase();
  }
  if (provider === "google" || provider === "mymemory") {
    if (lower === "zh" || lower === "zh-hans") {
      return "zh-CN";
    }
    if (lower === "zh-hant") {
      return "zh-TW";
    }
  }
  if (provider === "microsoft") {
    if (lower === "zh" || lower === "zh-cn") {
      return "zh-Hans";
    }
    if (lower === "zh-tw") {
      return "zh-Hant";
    }
  }
  return normalized;
}

function readJsonPathOrUndefined(value: unknown, path: string): unknown {
  try {
    return readJsonPath(value, path);
  } catch {
    return undefined;
  }
}

function readGoogleErrorMessage(body: unknown, fallback: string): string {
  return optionalString(readJsonPathOrUndefined(body, "$.error.message")) ?? readErrorMessage(body, fallback);
}

function readMicrosoftErrorMessage(body: unknown, fallback: string): string {
  return optionalString(readJsonPathOrUndefined(body, "$.error.message")) ?? readErrorMessage(body, fallback);
}

function readDeepLErrorMessage(body: unknown, fallback: string): string {
  return optionalString(readJsonPathOrUndefined(body, "$.message")) ?? readErrorMessage(body, fallback);
}

function readDeepLXTranslationText(body: unknown): string | undefined {
  return (
    optionalString(readJsonPathOrUndefined(body, "$.data")) ??
    optionalString(readJsonPathOrUndefined(body, "$.data.translation")) ??
    optionalString(readJsonPathOrUndefined(body, "$.data.translatedText")) ??
    optionalString(readJsonPathOrUndefined(body, "$.data.text")) ??
    optionalString(readJsonPathOrUndefined(body, "$.alternatives.0")) ??
    optionalString(readJsonPathOrUndefined(body, "$.translations.0.text")) ??
    optionalString(readJsonPathOrUndefined(body, "$.translation")) ??
    optionalString(readJsonPathOrUndefined(body, "$.translatedText"))
  );
}

function isUnexpectedDeepLXNotice(text: string | undefined, inputText: string): boolean {
  if (!text || !/^https?:\/\//i.test(text.trim())) {
    return false;
  }
  return !/^https?:\/\//i.test(inputText.trim());
}

function deepLXTranslateUrl(baseUrl: string, endpoint: string): URL {
  const url = new URL(baseUrl);
  const endpointPath = endpoint.replace(/^\/+/, "");
  if (/\/(?:v2\/)?translate\/?$/i.test(url.pathname)) {
    return url;
  }
  return new URL(endpointPath, ensureTrailingSlash(baseUrl));
}

function readOpenAIErrorMessage(body: unknown, fallback: string): string {
  return optionalString(readJsonPathOrUndefined(body, "$.error.message")) ?? readErrorMessage(body, fallback);
}

function readAnthropicErrorMessage(body: unknown, fallback: string): string {
  return optionalString(readJsonPathOrUndefined(body, "$.error.message")) ?? readErrorMessage(body, fallback);
}

function readOpenAIText(body: unknown): string {
  const content = readJsonPathOrUndefined(body, "$.choices.0.message.content");
  const text =
    optionalString(content) ??
    textFromContentBlocks(content) ??
    optionalString(readJsonPathOrUndefined(body, "$.choices.0.text")) ??
    optionalString(readJsonPathOrUndefined(body, "$.output_text"));
  if (!text) {
    throw new Error("OpenAI-compatible provider returned no message content.");
  }
  return text.trim();
}

function textFromContentBlocks(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const text = value
    .map((item) => {
      if (typeof item === "string") {
        return item;
      }
      if (!item || typeof item !== "object") {
        return undefined;
      }
      const record = item as Record<string, unknown>;
      return optionalString(record.text) ?? optionalString(record.content);
    })
    .filter(Boolean)
    .join("\n")
    .trim();
  return text || undefined;
}

function readAnthropicText(body: unknown): string {
  const content = readJsonPathOrUndefined(body, "$.content");
  if (!Array.isArray(content)) {
    throw new Error("Anthropic returned no content blocks.");
  }
  const text = content.map((item) => optionalString((item as Record<string, unknown>)?.text)).filter(Boolean).join("\n").trim();
  if (!text) {
    throw new Error("Anthropic returned no text content.");
  }
  return text;
}

function readGeminiText(body: unknown): string {
  const parts = readJsonPathOrUndefined(body, "$.candidates.0.content.parts");
  if (!Array.isArray(parts)) {
    throw new Error("Gemini returned no content parts.");
  }
  const text = parts.map((item) => optionalString((item as Record<string, unknown>)?.text)).filter(Boolean).join("\n").trim();
  if (!text) {
    throw new Error("Gemini returned no text content.");
  }
  return text;
}

function contextSystemPrompt(targetLang = "zh-Hans"): string {
  return [
    "You explain English vocabulary in context for a learner.",
    "Choose only the meaning that fits the sentence.",
    "Return only three sections using these exact five-character Markdown headings:",
    "## EN",
    "## SE",
    "## ZH",
    "EN section: natural English explanation with the contextual meaning and one short usage note.",
    "SE section: easier English using common words and short sentences.",
    `ZH section: ${targetLang} explanation that clarifies why this meaning fits the context.`,
    "Keep each heading on its own line and use the order shown above.",
    "Do not include JSON, markdown fences, a preamble, or unrelated dictionary meanings."
  ].join("\n");
}

function renderContextPrompt(input: ContextExplanationInput, overridePrompt?: string): string {
  const basePrompt = overridePrompt?.trim();
  const fields = `Word: ${input.word}\nContext: ${input.context ?? ""}`;
  return basePrompt ? `${basePrompt}\n\n${fields}` : fields;
}

function normalizeContextExplanation(rawText: string): Omit<NormalizedContextExplanation, "source" | "model"> {
  const sectionExplanation = parseContextExplanationSections(rawText);
  if (sectionExplanation) {
    return sectionExplanation;
  }
  const parsed = parseContextExplanationJson(rawText);
  const english = optionalString(parsed?.english) ?? rawText.trim();
  const simpleEnglish =
    optionalString(parsed?.simple_english) ?? optionalString(parsed?.simpleEnglish) ?? optionalString(parsed?.simple);
  const chinese = optionalString(parsed?.chinese) ?? optionalString(parsed?.zh) ?? optionalString(parsed?.translation);
  return contextExplanationFromFields(english, simpleEnglish, chinese);
}

function normalizePartialContextExplanation(
  rawText: string
): Omit<NormalizedContextExplanation, "source" | "model"> | null {
  const parsed = parseContextExplanationJson(rawText);
  if (parsed) {
    return normalizeContextExplanation(rawText);
  }

  const english =
    readPartialJsonStringField(rawText, "english") ?? readPartialJsonStringField(rawText, "explanation");
  const simpleEnglish =
    readPartialJsonStringField(rawText, "simple_english") ??
    readPartialJsonStringField(rawText, "simpleEnglish") ??
    readPartialJsonStringField(rawText, "simple");
  const chinese =
    readPartialJsonStringField(rawText, "chinese") ??
    readPartialJsonStringField(rawText, "zh") ??
    readPartialJsonStringField(rawText, "translation");
  if (english || simpleEnglish || chinese) {
    return contextExplanationFromFields(english, simpleEnglish, chinese);
  }

  const plainText = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  if (!plainText || plainText.startsWith("{")) {
    return null;
  }
  return contextExplanationFromFields(plainText, undefined, undefined);
}

function createContextExplanationSectionStream(): ContextExplanationSectionStream {
  return {
    buffer: "",
    fields: {
      english: "",
      simpleEnglish: "",
      chinese: ""
    },
    markerFound: false
  };
}

function appendContextExplanationSectionChunk(
  state: ContextExplanationSectionStream,
  chunk: string,
  final = false
): Omit<NormalizedContextExplanation, "source" | "model"> | null {
  state.buffer += chunk;
  while (state.buffer) {
    const marker = firstContextExplanationSectionMarker(state.buffer);
    if (marker) {
      appendContextExplanationSectionText(state, state.buffer.slice(0, marker.index));
      state.buffer = state.buffer.slice(marker.index + CONTEXT_EXPLANATION_SECTION_MARKER_LENGTH);
      state.activeField = marker.field;
      state.markerFound = true;
      continue;
    }

    const retainedLength = final ? 0 : contextExplanationSectionMarkerPrefixLength(state.buffer);
    const flushLength = state.buffer.length - retainedLength;
    if (flushLength > 0) {
      appendContextExplanationSectionText(state, state.buffer.slice(0, flushLength));
      state.buffer = state.buffer.slice(flushLength);
    }
    break;
  }

  return contextExplanationFromSectionStream(state);
}

function firstContextExplanationSectionMarker(
  value: string
): { index: number; field: ContextExplanationSectionField } | null {
  let first: { index: number; field: ContextExplanationSectionField } | null = null;
  for (const { marker, field } of CONTEXT_EXPLANATION_SECTION_MARKERS) {
    const index = value.indexOf(marker);
    if (index >= 0 && (!first || index < first.index)) {
      first = { index, field };
    }
  }
  return first;
}

function contextExplanationSectionMarkerPrefixLength(value: string): number {
  const maximumLength = Math.min(CONTEXT_EXPLANATION_SECTION_BUFFER_LIMIT, value.length);
  for (let length = maximumLength; length > 0; length -= 1) {
    const suffix = value.slice(-length);
    if (CONTEXT_EXPLANATION_SECTION_MARKERS.some(({ marker }) => marker.startsWith(suffix))) {
      return length;
    }
  }
  return 0;
}

function appendContextExplanationSectionText(state: ContextExplanationSectionStream, value: string): void {
  if (!state.activeField || !value) {
    return;
  }
  state.fields[state.activeField] += value;
}

function contextExplanationFromSectionStream(
  state: ContextExplanationSectionStream
): Omit<NormalizedContextExplanation, "source" | "model"> | null {
  if (!state.markerFound) {
    return null;
  }
  const english = optionalString(state.fields.english.trim());
  const simpleEnglish = optionalString(state.fields.simpleEnglish.trim());
  const chinese = optionalString(state.fields.chinese.trim());
  if (!english && !simpleEnglish && !chinese) {
    return null;
  }
  return contextExplanationFromFields(english, simpleEnglish, chinese);
}

function parseContextExplanationSections(
  rawText: string
): Omit<NormalizedContextExplanation, "source" | "model"> | null {
  const state = createContextExplanationSectionStream();
  return appendContextExplanationSectionChunk(state, rawText, true);
}

function contextExplanationFromFields(
  english?: string,
  simpleEnglish?: string,
  chinese?: string
): Omit<NormalizedContextExplanation, "source" | "model"> {
  const stages: NormalizedContextExplanationStage[] = [
    ...(english
      ? [{
      id: "english",
      label: "English",
      text: english,
      lang: "en"
        }]
      : [])
  ];
  if (simpleEnglish) {
    stages.push({
      id: "simple-english",
      label: "Simple English",
      text: simpleEnglish,
      lang: "en"
    });
  }
  if (chinese) {
    stages.push({
      id: "chinese",
      label: "中文",
      text: chinese,
      lang: "zh"
    });
  }

  return {
    text: stages.map((stage) => `${stage.label}: ${stage.text}`).join("\n\n"),
    english,
    simpleEnglish,
    chinese,
    stages
  };
}

function readPartialJsonStringField(rawText: string, key: string): string | undefined {
  const marker = `"${key}"`;
  let markerIndex = rawText.indexOf(marker);
  while (markerIndex >= 0) {
    const afterMarker = rawText.slice(markerIndex + marker.length);
    const valuePrefix = /^\s*:\s*"/.exec(afterMarker);
    if (valuePrefix) {
      const valueStart = markerIndex + marker.length + valuePrefix[0].length;
      let escaped = false;
      let valueEnd = rawText.length;
      for (let index = valueStart; index < rawText.length; index += 1) {
        const character = rawText[index];
        if (!escaped && character === '"') {
          valueEnd = index;
          break;
        }
        if (!escaped && character === "\\") {
          escaped = true;
        } else {
          escaped = false;
        }
      }
      return optionalString(decodePartialJsonString(rawText.slice(valueStart, valueEnd)));
    }
    markerIndex = rawText.indexOf(marker, markerIndex + marker.length);
  }
  return undefined;
}

function decodePartialJsonString(value: string): string {
  let safeValue = value;
  const incompleteUnicodeEscape = /\\u[0-9a-fA-F]{0,3}$/.exec(safeValue);
  if (incompleteUnicodeEscape) {
    safeValue = safeValue.slice(0, incompleteUnicodeEscape.index);
  }
  let trailingBackslashes = 0;
  for (let index = safeValue.length - 1; index >= 0 && safeValue[index] === "\\"; index -= 1) {
    trailingBackslashes += 1;
  }
  if (trailingBackslashes % 2 === 1) {
    safeValue = safeValue.slice(0, -1);
  }

  try {
    return JSON.parse(`"${safeValue}"`) as string;
  } catch {
    const escapes: Record<string, string> = {
      '"': '"',
      "\\": "\\",
      "/": "/",
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t"
    };
    return safeValue
      .replace(/\\u([0-9a-fA-F]{4})/g, (_match, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
      .replace(/\\(["\\/bfnrt])/g, (_match, escaped: string) => escapes[escaped] ?? escaped);
  }
}

function parseContextExplanationJson(rawText: string): Record<string, unknown> | null {
  const text = rawText.trim();
  const candidates = [text];
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function firstPhoneticText(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const text = optionalString((item as Record<string, unknown>).text);
    if (text) {
      return text;
    }
  }
  return undefined;
}

function readFreeDictionaryErrorMessage(body: unknown, status: number): string {
  if (status === 404) {
    return "No definition found.";
  }
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    return optionalString(record.message) ?? optionalString(record.title) ?? `Dictionary lookup failed with ${status}.`;
  }
  return `Dictionary lookup failed with ${status}.`;
}

function renderTemplate(template: JsonTemplate, input: LookupInput): unknown {
  if (typeof template === "string") {
    return template
      .replaceAll("$word", input.word)
      .replaceAll("$lang", input.lang)
      .replaceAll("$context", input.context ?? "");
  }
  if (Array.isArray(template)) {
    return template.map((item) => renderTemplate(item, input));
  }
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, renderTemplate(value, input)]));
  }
  return template;
}

function readMappedValue(body: unknown, mappingPath: string | undefined, fallbackKey: string): unknown {
  if (mappingPath) {
    return readJsonPath(body, mappingPath);
  }
  return body && typeof body === "object" ? (body as Record<string, unknown>)[fallbackKey] : undefined;
}

function readJsonPath(value: unknown, path: string): unknown {
  if (!path.startsWith("$.")) {
    throw new Error(`Only simple $.field.path mappings are supported: ${path}`);
  }
  return path
    .slice(2)
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((current, key) => {
      if (!current || typeof current !== "object") {
        return undefined;
      }
      return (current as Record<string, unknown>)[key];
    }, value);
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function readErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    return optionalString(record.message) ?? optionalString(record.error) ?? fallback;
  }
  return optionalString(body) ?? fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => optionalString(item)).filter((item): item is string => Boolean(item)) : [];
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function defaultLookupBody(): JsonTemplate {
  return {
    word: "$word",
    lang: "$lang",
    context: "$context"
  };
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}
