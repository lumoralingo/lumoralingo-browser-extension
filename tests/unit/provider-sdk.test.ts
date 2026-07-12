import { describe, expect, test } from "vitest";
import {
  createAnthropicContextProvider,
  createDatamuseProvider,
  createDeepLProvider,
  createDeepLXProvider,
  createFreeDictionaryProvider,
  createGeminiContextProvider,
  createHttpDictionaryProvider,
  createMyMemoryTranslationProvider,
  createOpenAICompatibleContextProvider,
  ProviderHttpError
} from "../../packages/provider-sdk/src/index.js";

describe("provider-sdk HTTP provider", () => {
  test("renders declarative lookup request and normalizes response", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createHttpDictionaryProvider(
      {
        id: "custom-http",
        displayName: "Custom HTTP",
        baseUrl: "https://provider.example/api",
        auth: { type: "bearer", token: "secret-token" },
        lookup: {
          path: "lookup",
          body: {
            q: "$word",
            language: "$lang",
            sentence: "$context"
          },
          responseMapping: {
            definitions: "$.payload.definitions",
            phonetic: "$.payload.phonetic",
            source: "$.meta.source"
          }
        }
      },
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            word: "resilient",
            payload: {
              phonetic: "/r/",
              definitions: [{ pos: "adjective", meaning: "able to recover", translation: "鏈夐煣鎬х殑" }]
            },
            meta: { source: "fixture" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    );

    const result = await provider.lookup({
      word: "resilient",
      lang: "en",
      context: "The system is resilient."
    });

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://provider.example/api/lookup");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBe("Bearer secret-token");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      q: "resilient",
      language: "en",
      sentence: "The system is resilient."
    });
    expect(result).toEqual({
      word: "resilient",
      phonetic: "/r/",
      definitions: [{ pos: "adjective", meaning: "able to recover", translation: "鏈夐煣鎬х殑" }],
      examples: [],
      source: "fixture"
    });
  });

  test("throws typed HTTP errors without exposing token values", async () => {
    const provider = createHttpDictionaryProvider(
      {
        id: "custom-http",
        displayName: "Custom HTTP",
        baseUrl: "https://provider.example/api",
        auth: { type: "bearer", token: "secret-token" },
        lookup: { path: "lookup" }
      },
      async () =>
        new Response(JSON.stringify({ error: "unauthorized", message: "Missing or invalid bearer token." }), {
          status: 401
        })
    );

    await expect(provider.lookup({ word: "study", lang: "en" })).rejects.toMatchObject({
      name: "ProviderHttpError",
      status: 401,
      message: "Missing or invalid bearer token."
    });
  });
});

describe("provider-sdk Free Dictionary provider", () => {
  test("normalizes meanings, definitions, phonetic fallback, and examples", async () => {
    const requests: string[] = [];
    const provider = createFreeDictionaryProvider(async (url) => {
      requests.push(String(url));
      return new Response(
        JSON.stringify([
          {
            word: "resilient",
            phonetics: [{ text: "/r瑟藞z瑟li蓹nt/" }],
            meanings: [
              {
                partOfSpeech: "adjective",
                definitions: [
                  {
                    definition: "Able to recover quickly.",
                    example: "The system is resilient under load."
                  }
                ]
              },
              {
                partOfSpeech: "noun",
                definitions: [{ definition: "A resilient person." }]
              }
            ]
          }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const result = await provider.lookup({ word: "Resilient", lang: "en" });

    expect(requests).toEqual(["https://api.dictionaryapi.dev/api/v2/entries/en/resilient"]);
    expect(result).toEqual({
      word: "resilient",
      phonetic: "/r瑟藞z瑟li蓹nt/",
      definitions: [
        { pos: "adjective", meaning: "Able to recover quickly." },
        { pos: "noun", meaning: "A resilient person." }
      ],
      examples: ["The system is resilient under load."],
      source: "free-dictionary-api"
    });
  });

  test("throws a typed not-found error", async () => {
    const provider = createFreeDictionaryProvider(async () => new Response(JSON.stringify({ title: "No Definitions Found" }), { status: 404 }));

    await expect(provider.lookup({ word: "missing", lang: "en" })).rejects.toMatchObject({
      name: "ProviderHttpError",
      status: 404,
      message: "No definition found."
    });
  });
});

describe("provider-sdk builtin public providers", () => {
  test("normalizes Datamuse definitions and pronunciation metadata", async () => {
    const requests: string[] = [];
    const provider = createDatamuseProvider(async (url) => {
      requests.push(String(url));
      return new Response(
        JSON.stringify([
          {
            word: "resilient",
            defs: ["adj\trecovering readily from adversity", "n\ta resilient person"],
            tags: ["pron:/r瑟藞z瑟li蓹nt/"]
          }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const result = await provider.lookup({ word: "Resilient", lang: "en" });

    expect(requests[0]).toContain("https://api.datamuse.com/words?");
    expect(requests[0]).toContain("sp=resilient");
    expect(result).toEqual({
      word: "resilient",
      phonetic: "/r瑟藞z瑟li蓹nt/",
      definitions: [
        { pos: "adjective", meaning: "recovering readily from adversity" },
        { pos: "noun", meaning: "a resilient person" }
      ],
      examples: [],
      source: "datamuse"
    });
  });

  test("normalizes MyMemory translation response", async () => {
    const requests: string[] = [];
    const provider = createMyMemoryTranslationProvider(
      async (url) => {
        requests.push(String(url));
        return new Response(JSON.stringify({ responseData: { translatedText: "鏈夐煣鎬х殑" } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      },
      { targetLang: "zh-Hans", email: "owner@example.com" }
    );

    const result = await provider.lookup({ word: "resilient", lang: "en" });

    expect(requests[0]).toContain("langpair=en%7Czh-CN");
    expect(requests[0]).toContain("de=owner%40example.com");
    expect(result.translations).toEqual([
      { text: "鏈夐煣鎬х殑", provider: "mymemory-translate", sourceLang: "en", targetLang: "zh-CN" }
    ]);
    expect(result.definitions).toEqual([{ pos: "translation", meaning: "Translation", translation: "鏈夐煣鎬х殑" }]);
  });
});

describe("provider-sdk authenticated providers", () => {
  test("sends DeepL JSON translate request with auth key", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createDeepLProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ translations: [{ text: "鏈夐煣鎬х殑" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      },
      {
        apiKey: "deepl-key",
        baseUrl: "https://api-free.deepl.com/v2/translate",
        targetLang: "zh-Hans"
      }
    );

    const result = await provider.lookup({ word: "resilient", lang: "en", context: "A resilient system recovers." });

    expect(requests[0].url).toBe("https://api-free.deepl.com/v2/translate");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBe("DeepL-Auth-Key deepl-key");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      text: ["resilient"],
      source_lang: "EN",
      target_lang: "ZH-HANS",
      context: "A resilient system recovers."
    });
    expect(result.translations?.[0]).toEqual({
      text: "鏈夐煣鎬х殑",
      provider: "deepl",
      sourceLang: "EN",
      targetLang: "ZH-HANS"
    });
  });

  test("sends DeepLX translate request with proxy path and api key", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createDeepLXProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ data: "有韧性的团队在发布前研究上下文。" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      },
      {
        apiKey: "deeplx-key",
        baseUrl: "https://proxy.example/deeplx",
        targetLang: "zh-Hans"
      }
    );

    const result = await provider.lookup({ word: "A resilient team studies context before each release.", lang: "en" });

    expect(requests[0].url).toBe("https://proxy.example/deeplx/translate");
    const headers = new Headers(requests[0].init.headers);
    expect(headers.get("authorization")).toBe("Bearer deeplx-key");
    expect(headers.get("x-api-key")).toBe("deeplx-key");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      text: "A resilient team studies context before each release.",
      source_lang: "EN",
      target_lang: "ZH"
    });
    expect(result.translations?.[0]).toEqual({
      text: "有韧性的团队在发布前研究上下文。",
      provider: "deeplx",
      sourceLang: "EN",
      targetLang: "ZH"
    });
  });

  test("keeps api.deeplx.org tokenized DeepLX URL intact", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createDeepLXProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ data: "你好" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      },
      {
        apiKey: "deeplx-key",
        baseUrl: "https://api.deeplx.org/deeplx-key/translate",
        targetLang: "zh-Hans"
      }
    );

    await provider.lookup({ word: "hello", lang: "en" });

    expect(requests[0].url).toBe("https://api.deeplx.org/deeplx-key/translate");
    expect(new Headers(requests[0].init.headers).get("x-api-key")).toBe("deeplx-key");
  });

  test("rejects DeepLX service notice URLs as provider errors", async () => {
    const provider = createDeepLXProvider(
      async () =>
        new Response(JSON.stringify({ code: 200, data: "https://linux.do/t/topic/111737" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        }),
      {
        apiKey: "deeplx-key",
        baseUrl: "https://api.deeplx.org/deeplx-key/translate",
        targetLang: "zh-Hans"
      }
    );

    await expect(provider.lookup({ word: "hello", lang: "en" })).rejects.toMatchObject({
      status: 502,
      message: "DeepLX returned a service notice instead of translated text. Check the DeepLX endpoint and API key."
    });
  });

  test("sends OpenAI-compatible chat completion request for staged context explanations", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createOpenAICompatibleContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    english: "In this sentence, resilient means able to recover under pressure.",
                    simple_english: "It can get better after a problem.",
                    chinese: "Here it means the system can recover under pressure."
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
      {
        apiKey: "llm-key",
        baseUrl: "https://llm.example/v1",
        model: "test-model",
        targetLang: "zh-Hans"
      }
    );

    const result = await provider.explain({
      word: "resilient",
      lang: "en",
      context: "The system is resilient under load."
    });

    expect(requests[0].url).toBe("https://llm.example/v1/chat/completions");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBe("Bearer llm-key");
    const body = JSON.parse(String(requests[0].init.body));
    expect(body.model).toBe("test-model");
    expect(body.max_tokens).toBe(700);
    expect(body.messages[0].content).toContain("simple_english");
    expect(body.messages[1].content).toContain("Word: resilient");
    expect(body.messages[1].content).toContain("Context: The system is resilient under load.");
    expect(result).toMatchObject({
      english: "In this sentence, resilient means able to recover under pressure.",
      simpleEnglish: "It can get better after a problem.",
      chinese: "Here it means the system can recover under pressure.",
      source: "openai-compatible",
      model: "test-model"
    });
    expect(result.stages).toEqual([
      {
        id: "english",
        label: "English",
        text: "In this sentence, resilient means able to recover under pressure.",
        lang: "en"
      },
      {
        id: "simple-english",
        label: "Simple English",
        text: "It can get better after a problem.",
        lang: "en"
      },
      {
        id: "chinese",
        label: "中文",
        text: "Here it means the system can recover under pressure.",
        lang: "zh"
      }
    ]);
  });

  test("supports Azure-style endpoint paths, API-key headers, custom headers, and modern token fields", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createOpenAICompatibleContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [{ type: "text", text: '{"english":"Contextual","simple_english":"Simple","chinese":"中文"}' }]
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
      {
        apiKey: "azure-key",
        baseUrl: "https://resource.openai.azure.com/openai/deployments/lesson-model",
        endpointPath: "chat/completions?api-version=2024-10-21",
        apiKeyHeader: "api-key",
        apiKeyPrefix: "",
        model: "deployment-model",
        maxTokens: 450,
        maxTokensField: "max_completion_tokens",
        headers: { "X-Client": "LumoraLingo" }
      }
    );

    const result = await provider.explain({ word: "resilient", lang: "en", context: "A resilient learner continues." });

    expect(requests[0].url).toBe(
      "https://resource.openai.azure.com/openai/deployments/lesson-model/chat/completions?api-version=2024-10-21"
    );
    const headers = new Headers(requests[0].init.headers);
    expect(headers.get("api-key")).toBe("azure-key");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-client")).toBe("LumoraLingo");
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
      model: "deployment-model",
      max_completion_tokens: 450
    });
    expect(result).toMatchObject({ english: "Contextual", simpleEnglish: "Simple", chinese: "中文" });
  });

  test("supports unauthenticated local OpenAI-compatible runtimes", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createOpenAICompatibleContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ choices: [{ message: { content: "Local explanation" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      },
      {
        apiKeyRequired: false,
        baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
        endpointPath: "chat/completions",
        model: "llama3.2"
      }
    );

    const result = await provider.explain({ word: "study", lang: "en", context: "They study every day." });

    expect(provider.requiresAuth).toBe(false);
    expect(requests[0].url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBeNull();
    expect(result.text).toBe("English: Local explanation");
  });

  test("supports native Anthropic and Gemini authentication overrides", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const anthropic = createAnthropicContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ content: [{ type: "text", text: "Anthropic explanation" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      },
      {
        apiKey: "anthropic-key",
        baseUrl: "https://anthropic-proxy.example/v1",
        endpointPath: "messages",
        apiKeyHeader: "authorization",
        apiKeyPrefix: "Bearer ",
        model: "claude-test"
      }
    );
    await anthropic.explain({ word: "study", lang: "en", context: "They study." });

    const gemini = createGeminiContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "Gemini explanation" }] } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
      {
        apiKey: "gemini-key",
        baseUrl: "https://gemini-proxy.example/v1",
        endpointPath: "models/{model}:generateContent",
        apiKeyQueryParam: "token",
        model: "gemini-test"
      }
    );
    await gemini.explain({ word: "study", lang: "en", context: "They study." });

    expect(requests[0].url).toBe("https://anthropic-proxy.example/v1/messages");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBe("Bearer anthropic-key");
    expect(new Headers(requests[0].init.headers).get("x-api-key")).toBeNull();
    expect(requests[1].url).toBe("https://gemini-proxy.example/v1/models/gemini-test:generateContent?token=gemini-key");
  });
});
