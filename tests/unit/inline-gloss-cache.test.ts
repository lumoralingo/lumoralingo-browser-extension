import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  INLINE_GLOSS_CACHE_STORAGE_KEY,
  createInlineGlossCacheService,
  normalizeInlineGlossCacheResult
} from "../../apps/extension/src/background/lookup/inline-gloss-cache.js";

let storage: Record<string, unknown>;

beforeEach(() => {
  storage = {};
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        async get(keys: string[]) {
          return Object.fromEntries(keys.filter((key) => key in storage).map((key) => [key, storage[key]]));
        },
        async set(values: Record<string, unknown>) {
          Object.assign(storage, values);
        }
      }
    }
  });
});

describe("inline gloss cache", () => {
  test("versions provider cache identities with the shared gloss prompt revision", async () => {
    const source = await readFile(new URL(
      "../../apps/extension/src/background/lookup/provider-lookup.js", import.meta.url
    ), "utf8");
    expect(source).toMatch(/import\s*\{[^}]*CONTEXT_GLOSS_PROMPT_VERSION[^}]*\}\s*from "\.\.\/\.\.\/provider-sdk\.js"/s);
    const identity = source.slice(source.indexOf("async function inlineGlossCacheKey"), source.indexOf("function shouldIncludeContextExplanation"));
    expect(identity).toContain("promptVersion: CONTEXT_GLOSS_PROMPT_VERSION");
    expect(identity).toContain('digest("SHA-256", new TextEncoder().encode(identity))');
  });

  test("persists validated short meanings without storing page context", async () => {
    const first = createInlineGlossCacheService();
    await first.writeMany([
      {
        cacheKey: "inline-gloss-v1:hashed-context",
        cachedAt: Date.now(),
        result: { gloss: "able to recover", source: "openai", model: "small-model" }
      }
    ]);

    expect(JSON.stringify(storage[INLINE_GLOSS_CACHE_STORAGE_KEY])).not.toContain("The system is resilient");

    const second = createInlineGlossCacheService();
    const hits = await second.getMany(["inline-gloss-v1:hashed-context"]);
    expect(hits.get("inline-gloss-v1:hashed-context")?.result).toEqual({
      gloss: "able to recover",
      source: "openai",
      model: "small-model"
    });
  });

  test("accepts natural phrases, rejects unsafe stored values, and clears all entries", async () => {
    expect(normalizeInlineGlossCacheResult({ gloss: "a natural explanation with more than four words" }))
      .toMatchObject({ gloss: "a natural explanation with more than four words" });
    expect(normalizeInlineGlossCacheResult({ gloss: "x".repeat(81) })).toBeNull();
    expect(normalizeInlineGlossCacheResult({ gloss: "unsafe <b>meaning</b>" })).toBeNull();
    expect(normalizeInlineGlossCacheResult({ gloss: "" })).toBeNull();

    const cache = createInlineGlossCacheService();
    await cache.writeMany([
      {
        cacheKey: "valid",
        result: { gloss: "learn about", source: "llm" }
      }
    ]);
    expect((await cache.getMany(["valid"])).has("valid")).toBe(true);

    await cache.clearAll();
    expect((await cache.getMany(["valid"])).has("valid")).toBe(false);
  });
});
