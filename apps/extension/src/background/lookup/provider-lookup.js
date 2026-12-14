import { DEFAULT_LEARNING_LANGUAGE, isLearningLanguage, resolveLanguageContext } from "@lumoralingo/language-core";
import {
  CONTEXT_GLOSS_PROMPT_VERSION,
  createAiSdkContextGlossProvider,
  createAiSdkContextProvider,
  createDatamuseProvider,
  createDeepLProvider,
  createDeepLXProvider,
  createFreeDictionaryProvider,
  createGoogleTranslateProvider,
  createMicrosoftTranslatorProvider,
  createMyMemoryTranslationProvider,
  ProviderHttpError,
  ProviderTimeoutError
} from "../../provider-sdk.js";
import {
  isLlmProfileReady,
  parseLlmCustomHeaders,
  resolveActiveLlmProfile,
  validateLlmProfile
} from "../../llm-provider-config.js";
import { normalizeInlineGlossSource } from "../../extension-config.js";
import {
  LumoraApiError,
  sessionIdentity
} from "../../lumoralingo-api.js";
import {
  isLookupCacheEntryFresh,
  LOOKUP_CACHE_TTL_MS,
  normalizeWord
} from "../../local-wordbook.js";
import { arrayOfStrings, trimTrailingSlash, safeJson, uniqueStrings } from "../values.js";

const LUMORA_DICTIONARY_PROVIDER_ID = "lumoralingo";
const LOOKUP_SENTENCE_SEGMENTER = new Intl.Segmenter("en", { granularity: "sentence" });
const MOCK_BACKEND_AVAILABLE = typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__;
const BUILTIN_TRANSLATION_PROVIDER_IDS = new Set([
  "mymemory-translate",
  "google-translate",
  "microsoft-translator",
  "deepl",
  "deeplx"
]);

export function createProviderLookupService(options) {
  const {
    getConfig,
    generateLumoraInlineGlosses,
    inlineGlossCacheService,
    lookupCacheService,
    lookupLumoraDictionaryProvider,
    lookupLumoraExplanation,
    readLumoraSession,
    resolveLumoraDictionarySelection,
    storedLumoraSessionMatches
  } = options;
  const cachedLookupResult = (...args) => lookupCacheService.cachedLookupResult(...args);
  const writeLookupCache = (...args) => lookupCacheService.writeLookupCache(...args);

  async function lookupWord(message, options = {}) {
    const config = await getConfig();
    const cacheGeneration = lookupCacheService.generation;
    const canonical = normalizeWord(String(message.canonical ?? message.word ?? ""));
    const context = config.sendContext === false ? "" : String(message.context ?? "");
    const lookupKind = String(message.lookupKind ?? "word");
    const isSelectionLookup = lookupKind === "selection";
    const surface = String(message.word ?? canonical).replace(/\s+/gu, " ").trim() || canonical;
    const { contentLanguage, learningLanguage: resolved } = resolveLanguageContext({ contentLanguage: message.contentLanguage });
    const learningLanguage = message.learningLanguage === undefined || message.learningLanguage === resolved ? resolved : null;
    const sourceLanguage = learningLanguage ?? contentLanguage.split("-")[0];
    const lumoraSession = learningLanguage ? await readLumoraSession() : null;
    const lumoraDictionarySelection = !isSelectionLookup && lumoraSession
      ? await resolveLumoraDictionarySelection(config, lumoraSession, options.signal, learningLanguage)
      : null;
    const includeLumoraDictionary = Boolean(
      lumoraSession &&
      (lumoraDictionarySelection?.ok === false || lumoraDictionarySelection?.selection?.sourceIds?.length > 0)
    );
    const dictionaryProviderIds = !learningLanguage || isSelectionLookup
      ? []
      : uniqueStrings([
          ...(includeLumoraDictionary ? [LUMORA_DICTIONARY_PROVIDER_ID] : []),
          ...resolveEnabledDictionaryProviderIds(config).filter((id) =>
            !["free-dictionary-api", "datamuse"].includes(id) || learningLanguage === "en")
        ]);
    const translationProviderIds = resolveEnabledTranslationProviderIds(config);
    // A previously enabled custom provider remains the explicit choice. Its failures do not
    // cause cross-provider retries, and account permission failures never fall back to custom.
    const explainWithAccount = Boolean(lumoraSession && surface &&
      config.accountExplanationsEnabled !== false && !config.llmEnabled);
    options.onLookupStart?.({
      dictionaryProviderIds,
      translationProviderIds,
      includeContextExplanation: Boolean(learningLanguage && (explainWithAccount || shouldIncludeContextExplanation(config, context)))
    });
    const cacheKey = lookupCacheKey({
      canonical, contentLanguage, learningLanguage,
      context,
      lookupKind,
      config,
      dictionaryProviderIds,
      translationProviderIds,
      lumoraIdentity: lumoraSession
        ? JSON.stringify([sessionIdentity(lumoraSession.backendOrigin, lumoraSession.userId), lumoraSession.sessionVersion])
        : "",
      lumoraSourceIds: lumoraDictionarySelection?.ok
        ? lumoraDictionarySelection.selection.sourceIds
        : []
    });

    const input = {
      word: learningLanguage ? canonical : surface,
      lang: sourceLanguage, contentLanguage, learningLanguage,
      context,
      lookupKind,
      surface,
      lumoraSession: lumoraDictionarySelection?.session ?? lumoraSession,
      lumoraDictionarySelection,
      signal: options.signal
    };
    const providerLookup = lookupWithCache({
      config, input, dictionaryProviderIds, translationProviderIds, cacheKey, cacheGeneration, explainWithAccount
    }, options);
    if (!explainWithAccount) return providerLookup;

    // Keep ordinary results cacheable, but require a fresh consent check for every account explanation.
    const startedAt = performance.now();
    const [providers, explanation] = await Promise.all([
      providerLookup,
      lookupLumoraExplanation(config, {
        ...input,
        lumoraSession,
        accountSentence: config.sendContext === false ? "" : lookupSentence(message.accountContext ?? context, surface)
      }, options.onContextProgress).then((response) => {
        options.onContextResult?.(response);
        return response;
      })
    ]);
    if (options.signal?.aborted || !(await storedLumoraSessionMatches(lumoraSession, { matchSessionVersion: true }))) {
      // Account lookups from a prior connection must not be displayed or reused.
      return { ok: false, status: "cancelled", error: "Lookup cancelled." };
    }
    const elapsedMs = performance.now() - startedAt;
    const errors = [...((providers.ok ? providers.result.errors : providers.errors) ?? [])];
    if (!explanation.ok) {
      errors.unshift({ source: "LumoraLingo AI", status: explanation.status, message: explanation.error });
    }
    if (!providers.ok && !explanation.ok) {
      return { ok: false, cacheHit: false, elapsedMs, status: explanation.status,
        error: summarizeProviderErrors(errors), errors };
    }
    return {
      ok: true,
      cacheHit: false,
      elapsedMs,
      result: {
        ...(providers.ok ? providers.result : aggregateLookupResults(canonical, [], { contextExplanation: explanation.result })),
        contextExplanation: explanation.ok ? explanation.result : undefined,
        errors: errors.filter((error) => !isExpectedProviderMiss(error))
      }
    };
  }

  async function lookupWithCache(params, options) {
    const {
      config, input, dictionaryProviderIds, translationProviderIds, cacheKey, cacheGeneration, explainWithAccount
    } = params;
    const canonical = input.word;
    const cacheHit = (result) => {
      if (explainWithAccount) {
        for (const cached of result.providerResults ?? []) {
          options.onProviderResult?.({
            category: translationProviderIds.includes(cached.providerId) ? "translation" : "dictionary",
            providerId: cached.providerId,
            response: { ok: true, cacheHit: true, result: cached }
          });
        }
      }
      return { ok: true, cacheHit: true, result };
    };
    const memoryCacheHit = lookupCacheService.getMemory(cacheKey);
    if (
      isLookupCacheEntryFresh(memoryCacheHit, { ttlMs: LOOKUP_CACHE_TTL_MS }) &&
      !lookupCacheService.hasProviderIssues(memoryCacheHit.result)
    ) {
      return cacheHit(memoryCacheHit.result);
    }
    lookupCacheService.deleteMemory(cacheKey);

    const storedCacheHit = await lookupCacheService.getStoredLookupCacheHit(cacheKey);
    if (storedCacheHit) {
      lookupCacheService.setMemoryLookupCacheEntry(cacheKey, storedCacheHit);
      return cacheHit(storedCacheHit.result);
    }

    const startedAt = performance.now();

    try {
      const lookupResponse = await lookupConfiguredProviders(
        config,
        input,
        dictionaryProviderIds,
        translationProviderIds,
        options
      );
      const elapsedMs = performance.now() - startedAt;

      if (!lookupResponse.ok) {
        return {
          ok: false,
          cacheHit: false,
          status: lookupResponse.status,
          elapsedMs,
          error: lookupResponse.error,
          errors: lookupResponse.errors
        };
      }

      const result = cachedLookupResult(lookupResponse.result, canonical);
      if (cacheGeneration === lookupCacheService.generation && result.errors.length === 0) {
        const cachedAt = Date.now();
        lookupCacheService.setMemoryLookupCacheEntry(cacheKey, { cachedAt, result });
        await writeLookupCache(cacheKey, result, cachedAt);
      }
      return {
        ok: true,
        cacheHit: false,
        elapsedMs,
        result
      };
    } catch (error) {
      return {
        ok: false,
        cacheHit: false,
        status: error?.name === "AbortError" ? "timeout" : "network-error",
        elapsedMs: performance.now() - startedAt,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async function generateInlineGlosses(message, options = {}) {
    const { learningLanguage } = message;
    if (!isLearningLanguage(learningLanguage)) return { ok: false, status: "unsupported_language" };
    const config = await getConfig();
    if (config.inlineGlossEnabled !== true || !options.siteAllowed(config)) {
      return { ok: false, status: "disabled", error: "Inline short meanings are disabled." };
    }
    if (config.sendContext !== true) {
      return { ok: false, status: "context-disabled", error: "Sentence context sharing is disabled." };
    }
    const source = normalizeInlineGlossSource(config.inlineGlossSource);
    // Reject stale content requests instead of routing them to a different recipient.
    if ((message?.source ?? "custom") !== source) {
      return { ok: false, status: "cancelled" };
    }
    const isAllowed = (current) => current.inlineGlossEnabled === true && current.sendContext === true &&
      normalizeInlineGlossSource(current.inlineGlossSource) === source && options.siteAllowed(current);
    const items = normalizeInlineGlossRequestItems(message?.items);
    if (items.length === 0) {
      return { ok: false, status: "invalid-request", error: "No valid highlighted terms were provided." };
    }
    if (source === "account") {
      return generateLumoraInlineGlosses(items, {
        learningLanguage, sessionVersion: message.lumoraSessionVersion,
        isAllowed,
        signal: options.signal
      });
    }

    const profile = resolveActiveLlmProfile(config);
    if (!profile) {
      return { ok: false, status: "invalid-config", error: "No custom AI provider is configured." };
    }
    const validation = validateLlmProfile(profile);
    if (validation.errors.length > 0) {
      return {
        ok: false,
        status: "invalid-config",
        error: validation.errors.join(" ") || "The active AI provider is not ready."
      };
    }
    const generation = inlineGlossCacheService.generation;
    const stillAllowed = async () => isAllowed(await getConfig()) && generation === inlineGlossCacheService.generation;
    const keyedItems = await Promise.all(items.map(async (item) => ({
      ...item,
      cacheKey: await inlineGlossCacheKey(item, profile, learningLanguage, config.explanationLocale)
    })));
    const cached = await inlineGlossCacheService.getMany(keyedItems.map((item) => item.cacheKey));
    const results = [];
    const misses = [];
    for (const item of keyedItems) {
      const hit = cached.get(item.cacheKey);
      if (hit) {
        results.push({ id: item.id, ...hit.result, cacheHit: true });
      } else {
        misses.push(item);
      }
    }
    if (!(await stillAllowed())) {
      return { ok: false, status: "cancelled" };
    }
    if (misses.length === 0) {
      return { ok: true, cacheHit: true, results };
    }

    const provider = createContextGlossProvider(config, profile);
    if (!provider) {
      return {
        ok: results.length > 0,
        partial: results.length > 0,
        status: "unsupported-provider",
        error: `Unsupported LLM provider protocol: ${profile.protocol}`,
        results
      };
    }

    try {
      const generated = await provider.generate({
        items: misses.map(({ id, term, context, lookupKind }) => ({ id, term, context, lookupKind })),
        signal: options.signal
      });
      const generatedById = new Map(generated.glosses.map((item) => [item.id, item.gloss]));
      const cachedAt = Date.now();
      const writes = [];
      for (const item of misses) {
        const gloss = generatedById.get(item.id);
        if (!gloss) {
          continue;
        }
        const result = {
          gloss,
          source: generated.source,
          model: generated.model
        };
        results.push({ id: item.id, ...result, cacheHit: false });
        writes.push({ cacheKey: item.cacheKey, cachedAt, result });
      }
      await inlineGlossCacheService.writeMany(writes, generation);
      if (!(await stillAllowed())) return { ok: false, status: "cancelled" };
      return {
        ok: results.length > 0,
        cacheHit: false,
        partial: results.length < keyedItems.length,
        results
      };
    } catch (error) {
      if (!(await stillAllowed())) return { ok: false, status: "cancelled" };
      const failure = providerErrorResponse(error);
      return {
        ok: results.length > 0,
        partial: true,
        status: failure.status,
        error: failure.error,
        results
      };
    }
  }

  async function lookupConfiguredProviders(config, input, dictionaryProviderIds, translationProviderIds, options = {}) {
    const providerResults = [];
    const errors = [];
    let contextExplanation = null;
    const activeLlmProfile = resolveActiveLlmProfile(config);

    const shouldExplainContext = input.learningLanguage && shouldIncludeContextExplanation(config, input.context, activeLlmProfile);
    const providerRequests = [
      ...dictionaryProviderIds.map((providerId) => ({
        category: "dictionary",
        providerId,
        promise: lookupDictionaryProviderById(config, providerId, input).catch(providerErrorResponse)
      })),
      ...translationProviderIds.map((providerId) => ({
        category: "translation",
        providerId,
        promise: lookupTranslationProviderById(config, providerId, input).catch(providerErrorResponse)
      }))
    ];
    const explanationPromise = shouldExplainContext
      ? explainContext(config, input, activeLlmProfile, options).then((response) => {
          options.onContextResult?.(response);
          return response;
        })
      : Promise.resolve(null);
    const providerPromises = providerRequests.map((request) =>
      request.promise.then((rawResponse) => {
        const response = normalizeProviderLookupResponse(rawResponse);
        options.onProviderResult?.({
          category: request.category,
          providerId: request.providerId,
          response
        });
        return response;
      })
    );
    const [explanationResponse, ...responses] = await Promise.all([
      explanationPromise,
      ...providerPromises
    ]);

    if (explanationResponse) {
      if (explanationResponse.ok) {
        contextExplanation = explanationResponse.result;
      } else {
        if (explanationResponse.partialResult) {
          contextExplanation = {
            ...explanationResponse.partialResult,
            incomplete: true,
            errorStatus: explanationResponse.status,
            errorMessage: explanationResponse.error
          };
        }
        errors.push({
          source: `llm:${activeLlmProfile.name || activeLlmProfile.protocol}`,
          status: explanationResponse.status,
          message: explanationResponse.error
        });
      }
    }

    for (let index = 0; index < responses.length; index += 1) {
      const providerId = providerRequests[index].providerId;
      const response = responses[index];
      if (response.ok) {
        providerResults.push({
          ...response.result,
          providerId
        });
      } else {
        errors.push({
          source: providerId,
          status: response.status,
          message: response.error,
          notFound: response.notFound === true
        });
      }
    }

    if (providerResults.length === 0 && !contextExplanation) {
      const primaryError = primaryProviderError(errors);
      return {
        ok: false,
        status: primaryError?.status ?? "provider-error",
        error: summarizeProviderErrors(errors),
        errors
      };
    }

    return {
      ok: true,
      result: aggregateLookupResults(input.word, providerResults, {
        contextExplanation,
        errors: errors.filter((error) => !isExpectedProviderMiss(error))
      })
    };
  }

  async function explainContext(config, input, profile, options = {}) {
    const provider = createContextExplanationProvider(config, profile);
    if (!provider) {
      return {
        ok: false,
        status: "unsupported-provider",
        error: `Unsupported LLM provider protocol: ${profile.protocol}`
      };
    }
    let partialResult = null;
    try {
      const explanationInput = {
        word: input.lookupKind === "selection" ? input.surface : input.word,
        lang: input.lang,
        context: input.context,
        lookupKind: input.lookupKind,
        explanationLang: config.explanationLocale,
        signal: options.signal
      };
      let result;
      if (typeof options.onContextProgress === "function" && typeof provider.explainStream === "function") {
        try {
          result = await provider.explainStream(explanationInput, (progress) => {
            partialResult = progress;
            options.onContextProgress(progress);
          });
        } catch (error) {
          if (options.signal?.aborted || !shouldFallbackFromStreaming(error)) {
            throw error;
          }
          result = await provider.explain(explanationInput);
        }
      } else {
        result = await provider.explain(explanationInput);
      }
      return {
        ok: true,
        result
      };
    } catch (error) {
      return {
        ...providerErrorResponse(error),
        ...(partialResult ? { partialResult } : {})
      };
    }
  }

  async function lookupDictionaryProviderById(config, providerId, input) {
    if (providerId === LUMORA_DICTIONARY_PROVIDER_ID) {
      return lookupLumoraDictionaryProvider(config, input);
    }
    if (providerId === "free-dictionary-api") {
      return lookupSdkProvider(
        createFreeDictionaryProvider(fetch, {
          timeoutMs: Number(config.lookupTimeoutMs)
        }),
        input,
        {
          context: ""
        }
      );
    }
    if (providerId === "datamuse") {
      return lookupSdkProvider(
        createDatamuseProvider(fetch, {
          timeoutMs: Number(config.lookupTimeoutMs)
        }),
        input,
        {
          context: ""
        }
      );
    }
    if (providerId === "custom-http" && config.customHttpProviderConfig) {
      return lookupCustomHttpProvider(config, input, timeoutSignal(config.lookupTimeoutMs, input.signal));
    }
    if (MOCK_BACKEND_AVAILABLE && providerId === "backend") {
      return lookupBackendProvider(config, input, timeoutSignal(config.lookupTimeoutMs, input.signal));
    }
    return {
      ok: false,
      status: "unsupported-provider",
      error: `Unsupported dictionary provider: ${providerId}`
    };
  }

  async function lookupTranslationProviderById(config, providerId, input) {
    const common = {
      timeoutMs: Number(config.lookupTimeoutMs),
      sourceLang: input.lang,
      targetLang: config.targetLanguage
    };
    if (providerId === "mymemory-translate") {
      return lookupSdkProvider(
        createMyMemoryTranslationProvider(fetch, {
          ...common,
          email: config.myMemoryEmail
        }),
        input,
        { context: "" }
      );
    }
    if (providerId === "google-translate") {
      return lookupSdkProvider(
        createGoogleTranslateProvider(fetch, {
          ...common,
          apiKey: config.googleTranslateApiKey
        }),
        input,
        { context: "" }
      );
    }
    if (providerId === "microsoft-translator") {
      return lookupSdkProvider(
        createMicrosoftTranslatorProvider(fetch, {
          ...common,
          apiKey: config.microsoftTranslatorApiKey,
          region: config.microsoftTranslatorRegion
        }),
        input,
        { context: "" }
      );
    }
    if (providerId === "deepl") {
      return lookupSdkProvider(
        createDeepLProvider(fetch, {
          ...common,
          apiKey: config.deepLApiKey,
          baseUrl: config.deepLApiBaseUrl,
          useFreeApi: String(config.deepLApiBaseUrl ?? "").includes("api-free.deepl.com")
        }),
        input
      );
    }
    if (providerId === "deeplx") {
      return lookupSdkProvider(
        createDeepLXProvider(fetch, {
          ...common,
          apiKey: config.deepLXApiKey,
          baseUrl: config.deepLXBaseUrl
        }),
        input,
        { context: "" }
      );
    }
    return {
      ok: false,
      status: "unsupported-provider",
      error: `Unsupported translation provider: ${providerId}`
    };
  }

  async function lookupSdkProvider(provider, input, overrides = {}) {
    try {
      return {
        ok: true,
        result: await provider.lookup({
          word: input.word,
          lang: input.lang,
          context: overrides.context ?? input.context,
          signal: overrides.signal ?? input.signal
        })
      };
    } catch (error) {
      return providerErrorResponse(error);
    }
  }

  function createContextExplanationProvider(config, profile) {
    const providerOptions = aiSdkOptionsForProfile(config, profile);
    return providerOptions ? createAiSdkContextProvider(fetch, providerOptions) : null;
  }

  function createContextGlossProvider(config, profile) {
    const providerOptions = aiSdkOptionsForProfile(config, profile);
    return providerOptions ? createAiSdkContextGlossProvider(fetch, providerOptions) : null;
  }

  function aiSdkOptionsForProfile(config, profile) {
    const parsedHeaders = parseLlmCustomHeaders(profile.customHeaders);
    const authOptions = llmAuthOptions(profile);
    const provider = aiSdkProviderForProfile(profile);
    if (!provider) {
      return null;
    }
    return {
      provider,
      providerName: profile.presetId || "lumora-compatible",
      apiKey: profile.apiKey,
      apiKeyPlacement: profile.apiKeyPlacement,
      baseUrl: profile.baseUrl,
      endpointPath: profile.endpointPath,
      model: profile.model,
      prompt: profile.prompt,
      explanationLang: config.explanationLocale,
      timeoutMs: Number(profile.timeoutMs || 5_000),
      temperature: Number(profile.temperature),
      maxTokens: Number(profile.maxTokens),
      maxTokensField: profile.maxTokensField,
      reasoning: profile.reasoning,
      apiKeyRequired: Boolean(profile.apiKeyRequired),
      headers: parsedHeaders.headers,
      ...authOptions
    };
  }

  function aiSdkProviderForProfile(profile) {
    if (profile.protocol === "anthropic") {
      return "anthropic";
    }
    if (profile.protocol === "gemini") {
      return "google";
    }
    if (profile.protocol !== "openai-compatible") {
      return null;
    }
    if (profile.presetId === "deepseek" || providerHostname(profile.baseUrl) === "api.deepseek.com") {
      return "deepseek";
    }
    if (profile.presetId === "openai" || providerHostname(profile.baseUrl) === "api.openai.com") {
      return "openai";
    }
    return "openai-compatible";
  }

  function providerHostname(baseUrl) {
    try {
      return new URL(baseUrl).hostname.toLocaleLowerCase("en-US");
    } catch {
      return "";
    }
  }

  function llmAuthOptions(profile) {
    if (profile.apiKeyPlacement === "none") {
      return {
        apiKey: "",
        apiKeyHeader: "",
        apiKeyQueryParam: ""
      };
    }
    if (profile.apiKeyPlacement === "query") {
      return {
        apiKeyQueryParam: profile.apiKeyQueryParam || "key"
      };
    }
    if (profile.apiKeyPlacement === "header") {
      return {
        apiKeyHeader: profile.apiKeyHeader || "x-api-key",
        apiKeyPrefix: profile.apiKeyPrefix ?? "",
        apiKeyQueryParam: undefined
      };
    }
    return {
      apiKeyHeader: "authorization",
      apiKeyPrefix: "Bearer ",
      apiKeyQueryParam: undefined
    };
  }

  function normalizeProviderLookupResponse(response) {
    if (!response?.ok) {
      return isExpectedProviderMiss(response)
        ? { ...response, notFound: true }
        : response;
    }
    if (lookupResultHasDisplayContent(response.result)) {
      return response;
    }
    return {
      ok: false,
      status: "not-found",
      error: "No definition found.",
      notFound: true
    };
  }

  function lookupResultHasDisplayContent(result) {
    if (!result || typeof result !== "object") {
      return false;
    }
    if (typeof result.phonetic === "string" && result.phonetic.trim()) {
      return true;
    }
    for (const field of ["definitions", "examples", "translations"]) {
      if (providerValueHasContent(result[field])) {
        return true;
      }
    }
    return Array.isArray(result.dictionarySources) && result.dictionarySources.some((source) =>
      Array.isArray(source?.entries) && source.entries.some(dictionaryEntryHasDisplayContent)
    );
  }

  function dictionaryEntryHasDisplayContent(entry) {
    if (!entry || typeof entry !== "object") {
      return false;
    }
    return [
      "part_of_speech",
      "pronunciation",
      "pronunciation_uk",
      "pronunciation_us",
      "pronunciations",
      "frequency",
      "inflections",
      "forms",
      "senses",
      "definitions",
      "translations",
      "examples",
      "extra_examples",
      "phrasal_verbs",
      "phrases",
      "idioms",
      "collocations",
      "related_terms",
      "links",
      "etymology",
      "verb_table",
      "thesaurus",
      "tags",
      "labels"
    ].some((field) => providerValueHasContent(entry[field]));
  }

  function providerValueHasContent(value) {
    if (typeof value === "string") {
      return Boolean(value.trim());
    }
    if (typeof value === "number") {
      return Number.isFinite(value);
    }
    if (Array.isArray(value)) {
      return value.some(providerValueHasContent);
    }
    if (value && typeof value === "object") {
      return Object.values(value).some(providerValueHasContent);
    }
    return false;
  }

  function isExpectedProviderMiss(value) {
    if (value?.notFound === true || ["not-found", "not_found"].includes(String(value?.status ?? "").toLowerCase())) {
      return true;
    }
    const message = String(value?.message ?? value?.error ?? "");
    return Number(value?.status) === 404 && /\bno definitions? (?:were )?found\b/i.test(message);
  }

  function providerErrorResponse(error) {
    if (error instanceof ProviderHttpError) {
      return {
        ok: false,
        status: error.status,
        error: error.message
      };
    }
    if (error instanceof LumoraApiError) {
      return {
        ok: false,
        status: error.message === "Request timed out." ? "timeout" : error.status ?? error.category,
        error: error.message
      };
    }
    if (error instanceof ProviderTimeoutError) {
      return {
        ok: false,
        status: "timeout",
        error: error.message
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Failed to fetch") {
      return {
        ok: false,
        status: "network-error",
        error: "Network request failed before the provider responded. Check the provider URL, host permission, CORS, or local network."
      };
    }
    return {
      ok: false,
      status: error?.name === "AbortError" ? "timeout" : "provider-error",
      error: message
    };
  }

  function shouldFallbackFromStreaming(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ProviderHttpError)) {
      return /(?:stream returned no text content|empty response stream)/i.test(message);
    }
    if ([404, 405, 415, 501].includes(error.status)) {
      return true;
    }
    return [400, 422].includes(error.status) && /\b(?:stream|streaming|sse|event stream)\b/i.test(message);
  }

  function primaryProviderError(errors) {
    if (!Array.isArray(errors) || errors.length === 0) {
      return null;
    }
    return (
      errors.find((error) => error.status !== "network-error" && error.status !== "timeout") ??
      errors.find((error) => error.status === "timeout") ??
      errors[0]
    );
  }

  function summarizeProviderErrors(errors) {
    if (!Array.isArray(errors) || errors.length === 0) {
      return "No lookup providers are enabled.";
    }
    return `All lookup providers failed. ${errors
      .slice(0, 5)
      .map((error) => `${error.source}: ${error.message}`)
      .join(" | ")}`;
  }

  function aggregateLookupResults(word, providerResults, options = {}) {
    const definitions = [];
    const examples = [];
    const translations = [];
    const dictionarySources = [];
    const sources = [];
    let phonetic;

    for (const result of providerResults) {
      if (!phonetic && result.phonetic) {
        phonetic = result.phonetic;
      }
      definitions.push(...(Array.isArray(result.definitions) ? result.definitions : []));
      examples.push(...(Array.isArray(result.examples) ? result.examples : []));
      translations.push(...(Array.isArray(result.translations) ? result.translations : []));
      dictionarySources.push(...(Array.isArray(result.dictionarySources) ? result.dictionarySources : []));
      if (result.source) {
        sources.push(result.source);
      }
    }

    return {
      word,
      phonetic,
      definitions,
      examples,
      translations,
      dictionarySources,
      contextExplanation: options.contextExplanation ?? undefined,
      providerResults,
      errors: options.errors ?? [],
      source: sources.length > 0 ? Array.from(new Set(sources)).join(", ") : options.contextExplanation?.source ?? "unknown"
    };
  }

  async function lookupFreeDictionaryProvider(config, input, signal) {
    const provider = createFreeDictionaryProvider(fetch, {
      timeoutMs: Number(config.lookupTimeoutMs)
    });

    try {
      return {
        ok: true,
        result: await provider.lookup({
          word: input.word,
          lang: input.lang,
          context: input.context,
          signal
        })
      };
    } catch (error) {
      if (error instanceof ProviderHttpError) {
        return {
          ok: false,
          status: error.status,
          error: error.message
        };
      }
      throw error;
    }
  }

  function shouldUseLocalWordbookOnly(config) {
    return !MOCK_BACKEND_AVAILABLE || !resolveEnabledDictionaryProviderIds(config).includes("backend");
  }

  function resolveEnabledDictionaryProviderIds(config) {
    return uniqueStrings(arrayOfStrings(config.enabledDictionaryProviderIds)).filter((providerId) =>
      MOCK_BACKEND_AVAILABLE || providerId !== "backend"
    );
  }

  function resolveEnabledTranslationProviderIds(config) {
    return uniqueStrings(arrayOfStrings(config.enabledTranslationProviderIds)).filter((providerId) =>
      BUILTIN_TRANSLATION_PROVIDER_IDS.has(providerId)
    );
  }

  function normalizeInlineGlossRequestItems(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    const items = [];
    const ids = new Set();
    for (const raw of value.slice(0, 8)) {
      const id = boundedInlineGlossText(raw?.id, 80);
      const term = boundedInlineGlossText(raw?.term, 160);
      const context = boundedInlineGlossText(raw?.context, 280);
      if (!id || !term || !context || ids.has(id)) {
        continue;
      }
      ids.add(id);
      items.push({
        id,
        term,
        context,
        lookupKind: raw?.lookupKind === "phrase" ? "phrase" : "word"
      });
    }
    return items;
  }

  function boundedInlineGlossText(value, maxLength) {
    return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, maxLength) : "";
  }

  async function inlineGlossCacheKey(item, profile, learningLanguage, explanationLocale) {
    const identity = JSON.stringify({
      version: 2, learningLanguage, explanationLocale,
      promptVersion: CONTEXT_GLOSS_PROMPT_VERSION,
      term: normalizeWord(item.term),
      context: item.context,
      lookupKind: item.lookupKind,
      profile: {
        id: profile.id,
        protocol: profile.protocol,
        presetId: profile.presetId,
        baseUrl: profile.baseUrl,
        endpointPath: profile.endpointPath,
        model: profile.model,
        prompt: profile.prompt,
        temperature: profile.temperature,
        maxTokens: profile.maxTokens,
        maxTokensField: profile.maxTokensField,
        reasoning: profile.reasoning,
        customHeaders: profile.customHeaders
      }
    });
    if (globalThis.crypto?.subtle) {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
      return `inline-gloss-v1:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    }
    return `inline-gloss-v1:${hashString(identity)}:${identity.length}`;
  }

  function lookupSentence(context, surface) {
    const window = String(context ?? "").slice(0, 280).replace(/\s+/gu, " ").trim();
    const target = surface.toLowerCase();
    let match = "";
    for (const { segment } of LOOKUP_SENTENCE_SEGMENTER.segment(window)) {
      const sentence = segment.trim();
      if (!sentence.toLowerCase().includes(target)) continue;
      // If multiple sentences contain the term, don't guess which one was selected.
      if (match) return "";
      match = sentence;
    }
    return match.length > surface.length ? match : "";
  }

  function shouldIncludeContextExplanation(config, context, profile = resolveActiveLlmProfile(config)) {
    return Boolean(config.llmEnabled && isLlmProfileReady(profile) && String(context ?? "").trim());
  }

  function lookupCacheKey(input) {
    const activeLlmProfile = resolveActiveLlmProfile(input.config);
    return [
      input.learningLanguage ?? "unsupported", input.contentLanguage, input.canonical,
      input.lookupKind ?? "word",
      input.dictionaryProviderIds.join(","),
      input.translationProviderIds.join(","),
      input.lumoraIdentity ? hashString(input.lumoraIdentity) : "",
      input.lumoraSourceIds?.length
        ? hashString(arrayOfStrings(input.lumoraSourceIds).join("\u0000"))
        : "",
      input.config.targetLanguage ?? "",
      input.config.explanationLocale ?? "",
      hashString(input.config.customHttpProviderConfig ?? ""),
      hashString(
        JSON.stringify({
          myMemoryEmail: input.config.myMemoryEmail ?? "",
          googleTranslateApiKey: input.config.googleTranslateApiKey ?? "",
          microsoftTranslatorApiKey: input.config.microsoftTranslatorApiKey ?? "",
          microsoftTranslatorRegion: input.config.microsoftTranslatorRegion ?? "",
          deepLApiKey: input.config.deepLApiKey ?? "",
          deepLApiBaseUrl: input.config.deepLApiBaseUrl ?? "",
          deepLXBaseUrl: input.config.deepLXBaseUrl ?? "",
          deepLXApiKey: input.config.deepLXApiKey ?? "",
          backendBaseUrl: input.config.backendBaseUrl ?? "",
          backendCredentials: hashString(`${input.config.authToken ?? ""}\u0000${input.config.authRefreshToken ?? ""}`),
          sendContext: input.config.sendContext !== false,
          llmEnabled: Boolean(input.config.llmEnabled),
          activeLlmProfile
        })
      ),
      shouldPartitionLookupCacheByContext(input) ? hashString(input.context) : ""
    ].join("|");
  }

  function shouldPartitionLookupCacheByContext(input) {
    if (!input.context) {
      return false;
    }
    return (
      input.translationProviderIds.length > 0 ||
      input.dictionaryProviderIds.some((providerId) => providerId === "backend" || providerId === "custom-http") ||
      shouldIncludeContextExplanation(input.config, input.context)
    );
  }

  function timeoutSignal(timeoutMs, parentSignal) {
    const timeout = Number(timeoutMs);
    if (!timeout) {
      return parentSignal;
    }
    const controller = new AbortController();
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) {
      abortFromParent();
    } else {
      parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    }
    setTimeout(() => controller.abort(), timeout);
    return controller.signal;
  }

  function arrayOfStrings(value) {
    return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
  }

  function uniqueStrings(value) {
    return Array.from(new Set(value));
  }

  async function lookupBackendProvider(config, input, signal) {
    const response = await fetchWithAuthRetry(config, `${trimTrailingSlash(config.backendBaseUrl)}/lookup`, {
      method: "POST",
      headers: {
        ...authHeaders(config),
        "content-type": "application/json"
      },
      body: JSON.stringify({
        word: input.word,
        lang: input.lang,
        sentence: input.context,
        provider: "backend"
      }),
      signal
    });
    const body = await safeJson(response);

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: body?.message ?? body?.error ?? response.statusText
      };
    }

    return {
      ok: true,
      result: body
    };
  }

  async function lookupCustomHttpProvider(config, input, signal) {
    const providerConfig = parseCustomHttpProviderConfig(config.customHttpProviderConfig);
    const lookupConfig = providerConfig.lookup ?? {};
    const method = String(lookupConfig.method ?? "POST").toUpperCase();
    const url = new URL(lookupConfig.path ?? "/lookup", ensureTrailingSlash(providerConfig.baseUrl));
    const headers = {};

    if (providerConfig.auth?.type === "bearer" && providerConfig.auth.token) {
      headers.authorization = `Bearer ${providerConfig.auth.token}`;
    }

    let body;
    if (method === "GET") {
      url.searchParams.set("word", input.word);
      url.searchParams.set("lang", input.lang);
      if (input.context) {
        url.searchParams.set("context", input.context);
      }
    } else {
      headers["content-type"] = "application/json";
      body = JSON.stringify(renderTemplate(lookupConfig.body ?? defaultLookupTemplate(), input));
    }

    const response = await fetch(url, {
      method,
      headers,
      body,
      signal
    });
    const responseBody = await safeJson(response);

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: responseBody?.message ?? responseBody?.error ?? response.statusText
      };
    }

    return {
      ok: true,
      result: normalizeCustomLookupResult(responseBody, providerConfig, input.word)
    };
  }

  function parseCustomHttpProviderConfig(value) {
    let parsed;
    try {
      parsed = JSON.parse(String(value));
    } catch {
      throw new Error("Custom HTTP provider config must be valid JSON.");
    }

    if (!parsed || typeof parsed !== "object") {
      throw new Error("Custom HTTP provider config must be an object.");
    }
    if (typeof parsed.baseUrl !== "string" || !parsed.baseUrl) {
      throw new Error("Custom HTTP provider config requires baseUrl.");
    }
    if (!parsed.lookup || typeof parsed.lookup !== "object" || typeof parsed.lookup.path !== "string") {
      throw new Error("Custom HTTP provider config requires lookup.path.");
    }
    return parsed;
  }

  function normalizeCustomLookupResult(body, providerConfig, fallbackWord) {
    const mapping = providerConfig.lookup?.responseMapping ?? {};
    const definitions = readMappedValue(body, mapping.definitions, "definitions");
    return {
      word: String(readMappedValue(body, mapping.word, "word") ?? fallbackWord),
      phonetic: optionalString(readMappedValue(body, mapping.phonetic, "phonetic")),
      definitions: Array.isArray(definitions) ? definitions.map(normalizeDefinition).filter(Boolean) : [],
      examples: stringArray(readMappedValue(body, mapping.examples, "examples")),
      source: String(readMappedValue(body, mapping.source, "source") ?? providerConfig.id ?? "custom-http")
    };
  }

  function normalizeDefinition(value) {
    if (!value || typeof value !== "object") {
      return null;
    }
    const meaning = optionalString(value.meaning);
    if (!meaning) {
      return null;
    }
    return {
      pos: optionalString(value.pos),
      meaning,
      translation: optionalString(value.translation)
    };
  }

  function renderTemplate(template, input) {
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

  function readMappedValue(body, mappingPath, fallbackKey) {
    if (mappingPath) {
      return readJsonPath(body, mappingPath);
    }
    return body && typeof body === "object" ? body[fallbackKey] : undefined;
  }

  function readJsonPath(value, path) {
    if (!String(path).startsWith("$.")) {
      throw new Error(`Only simple $.field.path mappings are supported: ${path}`);
    }

    return String(path)
      .slice(2)
      .split(".")
      .filter(Boolean)
      .reduce((current, key) => {
        if (!current || typeof current !== "object") {
          return undefined;
        }
        return current[key];
      }, value);
  }

  function defaultLookupTemplate() {
    return {
      word: "$word",
      lang: "$lang",
      context: "$context"
    };
  }

  function stringArray(value) {
    return Array.isArray(value) ? value.map((item) => optionalString(item)).filter(Boolean) : [];
  }

  function optionalString(value) {
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }

  function ensureTrailingSlash(value) {
    return String(value).endsWith("/") ? String(value) : `${value}/`;
  }

  function hashString(value) {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
    }
    return hash.toString(16);
  }

  async function testLlmProvider(message) {
    const config = await getConfig();
    const profile = resolveActiveLlmProfile(config, message?.profileId);
    if (!profile) {
      return { ok: false, status: "invalid-config", error: "No custom AI provider is configured." };
    }
    const validation = validateLlmProfile(profile);
    if (validation.errors.length > 0) {
      return {
        ok: false,
        status: "invalid-config",
        providerId: profile.id,
        providerName: profile.name,
        error: validation.errors.join(" ")
      };
    }
    const startedAt = performance.now();
    const response = await explainContext(
      config,
      {
        word: "resilient",
        lang: DEFAULT_LEARNING_LANGUAGE,
        context: "A resilient learner keeps going after a difficult lesson."
      },
      profile
    );
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (!response.ok) {
      return {
        ...response,
        providerId: profile.id,
        providerName: profile.name,
        model: profile.model,
        elapsedMs
      };
    }
    return {
      ok: true,
      providerId: profile.id,
      providerName: profile.name,
      model: profile.model,
      elapsedMs,
      preview: String(response.result?.text ?? "").slice(0, 240)
    };
  }

  function authHeaders(config) {
    return config.authToken
      ? {
          authorization: `Bearer ${config.authToken}`
        }
      : {};
  }

  async function fetchWithAuthRetry(config, input, init) {
    const response = await fetch(input, init);
    if (response.status !== 401 || !config.authRefreshToken) {
      return response;
    }

    const refreshedToken = await refreshAccessToken(config);
    if (!refreshedToken) {
      return response;
    }

    return fetch(input, {
      ...init,
      headers: {
        ...Object.fromEntries(new Headers(init?.headers ?? {}).entries()),
        authorization: `Bearer ${refreshedToken}`
      }
    });
  }

  async function refreshAccessToken(config) {
    const response = await fetch(`${trimTrailingSlash(config.backendBaseUrl)}/auth/refresh`, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        refreshToken: config.authRefreshToken
      })
    });
    const body = await safeJson(response);
    if (!response.ok || !body?.accessToken) {
      return null;
    }

    config.authToken = String(body.accessToken);
    await chrome.storage.local.set({ authToken: config.authToken });
    return config.authToken;
  }

  return Object.freeze({
    authHeaders,
    fetchWithAuthRetry,
    generateInlineGlosses,
    lookupWord,
    providerErrorResponse,
    shouldUseLocalWordbookOnly,
    testLlmProvider
  });
}
