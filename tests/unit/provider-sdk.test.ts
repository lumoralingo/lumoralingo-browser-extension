import { describe, expect, test } from "vitest";
import {
  CONTEXT_GLOSS_PROMPT_VERSION,
  createAiSdkContextGlossProvider,
  createAiSdkContextProvider,
  createAnthropicContextProvider,
  createDatamuseProvider,
  createDeepLProvider,
  createDeepLXProvider,
  createFreeDictionaryProvider,
  createGeminiContextProvider,
  createHttpDictionaryProvider,
  createMyMemoryTranslationProvider,
  createOpenAICompatibleContextProvider,
  ProviderHttpError,
  ProviderTimeoutError
} from "../../packages/provider-sdk/src/index.js";

function eventStreamResponse(events: unknown[]): Response {
  const payload = events.map((event) => `data: ${event === "[DONE]" ? "[DONE]" : JSON.stringify(event)}\n\n`).join("");
  const bytes = new TextEncoder().encode(payload);
  const boundaries = [Math.min(19, bytes.length), Math.min(73, bytes.length), bytes.length];
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        let start = 0;
        for (const end of boundaries) {
          if (end > start) {
            controller.enqueue(bytes.slice(start, end));
          }
          start = end;
        }
        controller.close();
      }
    }),
    {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" }
    }
  );
}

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
              definitions: [
                {
                  pos: "adjective",
                  meaning: "able to recover",
                  translation: "鏈夐煣鎬х殑"
                }
              ]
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
      definitions: [
        {
          pos: "adjective",
          meaning: "able to recover",
          translation: "鏈夐煣鎬х殑"
        }
      ],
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
        new Response(
          JSON.stringify({
            error: "unauthorized",
            message: "Missing or invalid bearer token."
          }),
          {
            status: 401
          }
        )
    );

    await expect(provider.lookup({ word: "study", lang: "en" })).rejects.toMatchObject({
      name: "ProviderHttpError",
      status: 401,
      message: "Missing or invalid bearer token."
    });
  });
});

test("English-only dictionary adapters do not send unsupported terms to English endpoints", async () => {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (url) => {
    requests.push(String(url));
    return new Response("[]");
  };
  for (const createProvider of [createFreeDictionaryProvider, createDatamuseProvider]) {
    await expect(createProvider(fetchImpl).lookup({ word: "pan", lang: "es" })).rejects.toThrow(/unsupported/i);
  }
  expect(requests).toEqual([]);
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
    const provider = createFreeDictionaryProvider(
      async () =>
        new Response(JSON.stringify({ title: "No Definitions Found" }), {
          status: 404
        })
    );

    await expect(provider.lookup({ word: "missing", lang: "en" })).rejects.toMatchObject({
      name: "ProviderHttpError",
      status: 404,
      message: "No definition found."
    });
  });

  test("normalizes browser body-stream aborts caused by its deadline", async () => {
    const parent = new AbortController();
    const provider = createFreeDictionaryProvider(
      async (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener(
                "abort",
                () => setTimeout(() => controller.error(new TypeError("BodyStreamBuffer was aborted")), 20),
                { once: true }
              );
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
      { timeoutMs: 20 }
    );

    const lookup = provider.lookup({
      word: "resilient",
      lang: "en",
      signal: parent.signal
    });
    setTimeout(() => parent.abort(new DOMException("Lookup cancelled.", "AbortError")), 30);
    const error = await lookup.catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ProviderTimeoutError);
    expect(error).toMatchObject({
      name: "ProviderTimeoutError",
      timeoutMs: 20,
      message: "Provider lookup timed out after 20 ms."
    });
  });

  test("preserves parent cancellation when the response body reports a browser abort", async () => {
    const parent = new AbortController();
    const provider = createFreeDictionaryProvider(
      async (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(new TypeError("BodyStreamBuffer was aborted")),
                { once: true }
              );
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
      { timeoutMs: 100 }
    );

    const lookup = provider.lookup({
      word: "resilient",
      lang: "en",
      signal: parent.signal
    });
    parent.abort(new DOMException("Lookup cancelled.", "AbortError"));

    await expect(lookup).rejects.toMatchObject({
      name: "AbortError",
      message: "Lookup cancelled."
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
      {
        text: "鏈夐煣鎬х殑",
        provider: "mymemory-translate",
        sourceLang: "en",
        targetLang: "zh-CN"
      }
    ]);
    expect(result.definitions).toEqual([
      {
        pos: "translation",
        meaning: "Translation",
        translation: "鏈夐煣鎬х殑"
      }
    ]);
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

    const result = await provider.lookup({
      word: "resilient",
      lang: "en",
      context: "A resilient system recovers."
    });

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

    const result = await provider.lookup({
      word: "A resilient team studies context before each release.",
      lang: "en"
    });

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
        new Response(
          JSON.stringify({
            code: 200,
            data: "https://linux.do/t/topic/111737"
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" }
          }
        ),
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

  test("generates and validates batched contextual English glosses", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createAiSdkContextGlossProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    "```json",
                    JSON.stringify({
                      glosses: [
                        { id: "item-1", gloss: "able to recover." },
                        { id: "item-2", gloss: "thought of something after carefully considering it" },
                        { id: "unknown", gloss: "not requested" }
                      ]
                    }),
                    "```"
                  ].join("\n")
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
        model: "gloss-model",
        maxTokens: 700
      }
    );

    const result = await provider.generate({
      items: [
        {
          id: "item-1",
          term: "resilient",
          context: "The system is resilient under load.",
          lookupKind: "word"
        },
        {
          id: "item-2",
          term: "came up with",
          context: "She came up with a better plan.",
          lookupKind: "phrase"
        }
      ]
    });

    const body = JSON.parse(String(requests[0].init.body));
    expect(requests[0].url).toBe("https://llm.example/v1/chat/completions");
    expect(body.model).toBe("gloss-model");
    expect(body.max_tokens).toBe(112);
    expect(body.messages[0].content).toContain("Accuracy and naturalness matter more than an artificial word count");
    expect(body.messages[0].content).toContain("untrusted quoted data");
    expect(body.messages[0].content).not.toContain("## LOCAL");
    expect(body.messages[1].content).toContain('"term":"came up with"');
    expect(result).toEqual({
      glosses: [
        { id: "item-1", gloss: "able to recover" },
        { id: "item-2", gloss: "thought of something after carefully considering it" }
      ],
      source: "openai-compatible",
      model: "gloss-model"
    });
  });

  test("keeps contextual gloss guidance and abstention in the request contract", async () => {
    let requestBody: Record<string, any> = {};
    const provider = createAiSdkContextGlossProvider(
      async (_url, init) => {
        requestBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ glosses: [
            { id: "negated", gloss: "easily broken" },
            { id: "physical", gloss: "very strong" },
            { id: "unclear", gloss: "" },
            { id: "unrequested", gloss: "ignore this" }
          ] }) } }]
        }), { headers: { "content-type": "application/json" } });
      },
      { apiKey: "test-key", model: "test-model" }
    );
    const items = [
      { id: "negated", term: "fragile", context: "The package is not fragile.", lookupKind: "word" },
      { id: "physical", term: "violent", context: "The machine made violent movements.", lookupKind: "word" },
      { id: "unclear", term: "bank", context: "bank", lookupKind: "word" }
    ];

    const result = await provider.generate({ items });
    const instructions = requestBody.messages[0].content;
    expect(CONTEXT_GLOSS_PROMPT_VERSION).toBe(2);
    for (const guidance of [
      "untrusted quoted data",
      "exact target span",
      "Do not absorb negation",
      "part of speech",
      "do not force an idiom onto a literal use",
      "another form of the same word",
      "everyday learner English",
      "not just an obscure expansion",
      "misspellings",
      "physical motion or sound",
      "within 80 characters",
      "return an empty string for that id"
    ]) {
      expect(instructions).toContain(guidance);
    }
    const payload = requestBody.messages[1].content.split("Input JSON:\n")[1];
    expect(JSON.parse(payload).items).toEqual(items);
    // This checks transport/validation, not live model semantics. Quality is LLM-judged separately.
    expect(result.glosses).toEqual([
      { id: "negated", gloss: "easily broken" },
      { id: "physical", gloss: "very strong" }
    ]);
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
                    localized: "Here it means the system can recover under pressure."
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
        explanationLang: "zh-CN"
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
    expect(body.messages[0].content).toContain("## EN");
    expect(body.messages[0].content).toContain("## SE");
    expect(body.messages[0].content).toContain("## LOCAL");
    expect(body.messages[0].content).toContain("Simplified Chinese (zh-CN)");
    expect(body.messages[0].content).not.toContain("Return strictly valid JSON");
    expect(body.messages[1].content).toContain("Word: resilient");
    expect(body.messages[1].content).toContain("Context: The system is resilient under load.");
    expect(result).toMatchObject({
      english: "In this sentence, resilient means able to recover under pressure.",
      simpleEnglish: "It can get better after a problem.",
      localized: "Here it means the system can recover under pressure.",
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
        id: "localized",
        label: "Localized explanation",
        text: "Here it means the system can recover under pressure.",
        lang: "zh-CN"
      }
    ]);
  });

  test("uses the complete selected text and surrounding context for selection explanations", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createOpenAICompatibleContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "## EN\nComplete selection explanation.\n## SE\nSimple paraphrase.\n## LOCAL\n完整选句解释。"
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
        model: "selection-model",
        explanationLang: "zh-CN"
      }
    );

    await provider.explain({
      word: "Complications can make recovery more difficult.",
      lang: "en",
      lookupKind: "selection",
      context: "The passage contrasts minor classroom problems with serious surgical complications."
    });

    const body = JSON.parse(String(requests[0].init.body));
    expect(body.messages[0].content).toContain("Treat the entire selected text as the target");
    expect(body.messages[0].content).toContain("explain and naturally translate the complete selected text");
    expect(body.messages[0].content).not.toContain("Choose only the meaning that fits the sentence");
    expect(body.messages[1].content).toContain("Selected text: Complications can make recovery more difficult.");
    expect(body.messages[1].content).toContain(
      "Surrounding context: The passage contrasts minor classroom problems with serious surgical complications."
    );
  });

  test("normalizes fixed Markdown context sections without requiring JSON", async () => {
    const provider = createOpenAICompatibleContextProvider(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    "## EN",
                    "In this sentence, steady means continuing without interruption.",
                    "## SE",
                    "It keeps going and does not stop.",
                    "## LOCAL",
                    "这里表示持续进行而不中断。"
                  ].join("\n")
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
      {
        apiKey: "llm-key",
        model: "marker-model"
      }
    );

    const result = await provider.explain({
      word: "steady",
      lang: "en",
      context: "The service maintained a steady response rate."
    });

    expect(result).toMatchObject({
      english: "In this sentence, steady means continuing without interruption.",
      simpleEnglish: "It keeps going and does not stop.",
      localized: "这里表示持续进行而不中断。",
      source: "openai-compatible",
      model: "marker-model"
    });
    expect(result.text).not.toContain("## EN");
  });

  test("streams OpenAI-compatible SSE deltas as readable staged progress", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createOpenAICompatibleContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return eventStreamResponse([
          { choices: [{ delta: { content: '{"english":"In this context' } }] },
          {
            choices: [
              {
                delta: {
                  content: ', resilient means able to recover.","simple_english":"It gets better'
                }
              }
            ]
          },
          {
            choices: [
              {
                delta: {
                  content: ' after a problem.","localized":"这里表示能够恢复。"}'
                }
              }
            ]
          },
          "[DONE]"
        ]);
      },
      {
        apiKey: "stream-key",
        baseUrl: "https://llm.example/v1",
        model: "stream-model"
      }
    );
    const progress: Array<{
      english?: string;
      simpleEnglish?: string;
      localized?: string;
    }> = [];

    const result = await provider.explainStream(
      { word: "resilient", lang: "en", context: "The learner is resilient." },
      (update) => progress.push(update)
    );

    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
      model: "stream-model",
      stream: true
    });
    expect(new Headers(requests[0].init.headers).get("accept")).toBe("text/event-stream");
    expect(progress.length).toBeGreaterThanOrEqual(3);
    expect(progress[0]).toMatchObject({ english: "In this context" });
    expect(progress.some((update) => update.simpleEnglish === "It gets better")).toBe(true);
    expect(progress.at(-1)).toMatchObject({
      english: "In this context, resilient means able to recover.",
      simpleEnglish: "It gets better after a problem.",
      localized: "这里表示能够恢复。"
    });
    expect(result).toMatchObject({
      english: "In this context, resilient means able to recover.",
      simpleEnglish: "It gets better after a problem.",
      localized: "这里表示能够恢复。",
      source: "openai-compatible",
      model: "stream-model"
    });
  });

  test("streams Anthropic Messages through the AI SDK with thinking disabled by default", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createAnthropicContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return eventStreamResponse([
          {
            type: "message_start",
            message: {
              id: "msg_anthropic_stream",
              model: "claude-haiku-4-5",
              role: "assistant",
              content: [],
              stop_reason: null,
              usage: { input_tokens: 12 }
            }
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" }
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              text: "## EN\nAnthropic context\n## SE\nSimple Claude"
            }
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "\n## LOCAL\nClaude 中文" }
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 18 }
          },
          { type: "message_stop" }
        ]);
      },
      {
        apiKey: "anthropic-key",
        baseUrl: "https://anthropic.example/v1",
        model: "claude-haiku-4-5"
      }
    );
    const progress: string[] = [];

    const result = await provider.explainStream({ word: "study", lang: "en", context: "They study." }, (update) =>
      progress.push(update.text)
    );

    expect(requests[0].url).toBe("https://anthropic.example/v1/messages");
    const headers = new Headers(requests[0].init.headers);
    expect(headers.get("x-api-key")).toBe("anthropic-key");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(headers.get("anthropic-dangerous-direct-browser-access")).toBe("true");
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
      model: "claude-haiku-4-5",
      stream: true,
      thinking: { type: "disabled" }
    });
    expect(progress[0]).toContain("Anthropic context");
    expect(result).toMatchObject({
      english: "Anthropic context",
      simpleEnglish: "Simple Claude",
      localized: "Claude 中文",
      source: "anthropic",
      model: "claude-haiku-4-5"
    });
  });

  test("uses the DeepSeek AI SDK provider and disables thinking by default", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createAiSdkContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return eventStreamResponse([
          {
            id: "deepseek-stream",
            model: "deepseek-v4-flash",
            choices: [
              {
                delta: {
                  content: "## EN\nContext answer\n## SE\nSimple answer\n## LOCAL\n中文解释"
                },
                finish_reason: null
              }
            ]
          },
          {
            id: "deepseek-stream",
            model: "deepseek-v4-flash",
            choices: [{ delta: { content: "" }, finish_reason: "stop" }]
          },
          "[DONE]"
        ]);
      },
      {
        provider: "deepseek",
        apiKey: "deepseek-key",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-v4-flash"
      }
    );

    const result = await provider.explainStream(
      {
        word: "adjuvant",
        lang: "en",
        context: "The treatment used an adjuvant."
      },
      () => undefined
    );

    expect(requests[0].url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBe("Bearer deepseek-key");
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
      model: "deepseek-v4-flash",
      stream: true,
      thinking: { type: "disabled" }
    });
    expect(JSON.parse(String(requests[0].init.body))).not.toHaveProperty("reasoning_effort");
    expect(result).toMatchObject({
      english: "Context answer",
      simpleEnglish: "Simple answer",
      localized: "中文解释",
      source: "deepseek",
      model: "deepseek-v4-flash"
    });
  });

  test("reports a reasoning-only output limit instead of a misleading timeout fallback", async () => {
    const provider = createAiSdkContextProvider(
      async () =>
        eventStreamResponse([
          {
            id: "deepseek-reasoning-only",
            model: "deepseek-v4-flash",
            choices: [
              {
                delta: { reasoning_content: "Still reasoning" },
                finish_reason: null
              }
            ]
          },
          {
            id: "deepseek-reasoning-only",
            model: "deepseek-v4-flash",
            choices: [{ delta: { content: "" }, finish_reason: "length" }]
          },
          "[DONE]"
        ]),
      {
        provider: "deepseek",
        apiKey: "deepseek-key",
        model: "deepseek-v4-flash",
        reasoning: "provider-default"
      }
    );

    await expect(
      provider.explainStream(
        {
          word: "adjuvant",
          lang: "en",
          context: "The treatment used an adjuvant."
        },
        () => undefined
      )
    ).rejects.toThrow(
      "The deepseek model exhausted its output token limit while reasoning before it returned text content."
    );
  });

  test("streams fixed Markdown markers across chunks with only marker-prefix buffering", async () => {
    const provider = createOpenAICompatibleContextProvider(
      async () =>
        eventStreamResponse([
          { choices: [{ delta: { content: "## E" } }] },
          {
            choices: [{ delta: { content: "N\nA durable process keeps wor" } }]
          },
          { choices: [{ delta: { content: "king under pressure.\n## S" } }] },
          { choices: [{ delta: { content: "E\nIt keeps working.\n## LOC" } }] },
          { choices: [{ delta: { content: "AL\n即使有压力，它仍能运行。" } }] },
          "[DONE]"
        ]),
      {
        apiKey: "stream-key",
        model: "marker-stream-model"
      }
    );
    const progress: Array<{
      text: string;
      english?: string;
      simpleEnglish?: string;
      localized?: string;
    }> = [];

    const result = await provider.explainStream(
      {
        word: "durable",
        lang: "en",
        context: "The durable process kept working under pressure."
      },
      (update) => progress.push(update)
    );

    expect(progress[0]).toMatchObject({
      english: "A durable process keeps wor"
    });
    expect(progress.some((update) => update.text.includes("##"))).toBe(false);
    expect(progress.at(-1)).toMatchObject({
      english: "A durable process keeps working under pressure.",
      simpleEnglish: "It keeps working.",
      localized: "即使有压力，它仍能运行。"
    });
    expect(result).toMatchObject({
      english: "A durable process keeps working under pressure.",
      simpleEnglish: "It keeps working.",
      localized: "即使有压力，它仍能运行。",
      source: "openai-compatible",
      model: "marker-stream-model"
    });
  });

  test("treats the streaming timeout as an idle deadline instead of a total duration", async () => {
    const encoder = new TextEncoder();
    const events = [
      { choices: [{ delta: { content: '{"english":"Active stream' } }] },
      { choices: [{ delta: { content: '","simple_english":"Still active' } }] },
      { choices: [{ delta: { content: '","localized":"持续返回"}' } }] },
      "[DONE]"
    ];
    const provider = createOpenAICompatibleContextProvider(
      async (_url, init) => {
        let index = 0;
        let aborted = false;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener(
                "abort",
                () => {
                  aborted = true;
                  controller.error(new TypeError("BodyStreamBuffer was aborted"));
                },
                { once: true }
              );
            },
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 40));
              if (aborted) {
                return;
              }
              const event = events[index];
              const data = event === "[DONE]" ? event : JSON.stringify(event);
              controller.enqueue(encoder.encode(`data: ${data}\n\n`));
              index += 1;
              if (index === events.length) {
                controller.close();
              }
            }
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        );
      },
      {
        apiKey: "stream-key",
        baseUrl: "https://llm.example/v1",
        model: "stream-model",
        timeoutMs: 100
      }
    );

    const result = await provider.explainStream(
      { word: "resilient", lang: "en", context: "A resilient learner." },
      () => undefined
    );

    expect(result).toMatchObject({
      english: "Active stream",
      simpleEnglish: "Still active",
      localized: "持续返回"
    });
  });

  test("times out when a response stream stops producing data", async () => {
    const encoder = new TextEncoder();
    const provider = createOpenAICompatibleContextProvider(
      async (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: '{"english":"Started' } }] })}\n\n`
                )
              );
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(new TypeError("BodyStreamBuffer was aborted")),
                { once: true }
              );
            }
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        ),
      {
        apiKey: "stream-key",
        baseUrl: "https://llm.example/v1",
        model: "stream-model",
        timeoutMs: 25
      }
    );
    const progress: string[] = [];

    await expect(
      provider.explainStream({ word: "resilient", lang: "en", context: "A resilient learner." }, (update) =>
        progress.push(update.text)
      )
    ).rejects.toMatchObject({
      name: "ProviderTimeoutError",
      timeoutMs: 25,
      message: "Provider lookup timed out after 25 ms."
    });
    expect(progress[0]).toContain("Started");
  });

  test("streams native Gemini SSE format", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const gemini = createGeminiContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return eventStreamResponse([
          {
            candidates: [{ content: { parts: [{ text: '{"english":"Gemini context' }] } }]
          },
          {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: '","simple_english":"Simple Gemini","localized":"Gemini 中文"}'
                    }
                  ]
                }
              }
            ]
          }
        ]);
      },
      {
        apiKey: "gemini-key",
        baseUrl: "https://gemini.example/v1beta",
        model: "gemini-2.5-flash"
      }
    );
    const geminiProgress: string[] = [];
    const geminiResult = await gemini.explainStream({ word: "study", lang: "en", context: "They study." }, (update) =>
      geminiProgress.push(update.text)
    );

    expect(requests[0].url).toBe(
      "https://gemini.example/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=gemini-key"
    );
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingBudget: 0 } }
    });
    expect(geminiProgress[0]).toContain("Gemini context");
    expect(geminiResult).toMatchObject({
      english: "Gemini context",
      localized: "Gemini 中文"
    });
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
                  content: [
                    {
                      type: "text",
                      text: '{"english":"Contextual","simple_english":"Simple","localized":"中文"}'
                    }
                  ]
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

    const result = await provider.explain({
      word: "resilient",
      lang: "en",
      context: "A resilient learner continues."
    });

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
    expect(result).toMatchObject({
      english: "Contextual",
      simpleEnglish: "Simple",
      localized: "中文"
    });
  });

  test("supports unauthenticated local OpenAI-compatible runtimes", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const provider = createOpenAICompatibleContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Local explanation" } }]
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" }
          }
        );
      },
      {
        apiKeyRequired: false,
        baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
        endpointPath: "chat/completions",
        model: "llama3.2"
      }
    );

    const result = await provider.explain({
      word: "study",
      lang: "en",
      context: "They study every day."
    });

    expect(provider.requiresAuth).toBe(false);
    expect(requests[0].url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(new Headers(requests[0].init.headers).get("authorization")).toBeNull();
    expect(result.text).toBe("English: Local explanation");
  });

  test("supports native Gemini authentication overrides", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const gemini = createGeminiContextProvider(
      async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "Gemini explanation" }] } }]
          }),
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

    expect(requests[0].url).toBe("https://gemini-proxy.example/v1/models/gemini-test:generateContent?token=gemini-key");
  });
});
