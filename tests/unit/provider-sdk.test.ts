import { describe, expect, test } from "vitest";
import { createHttpDictionaryProvider, ProviderHttpError } from "../../packages/provider-sdk/src/index.js";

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
              definitions: [{ pos: "adjective", meaning: "able to recover", translation: "有韧性的" }]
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
      definitions: [{ pos: "adjective", meaning: "able to recover", translation: "有韧性的" }],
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
