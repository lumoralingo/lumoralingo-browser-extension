import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

const workspace = new URL("../../", import.meta.url);
const backend = "https://account.example.test";
const consentPath = "/api/settings/ai-consent";
const wordWisePath = "/api/reading/wordwise/extension";
const customBackend = "https://custom.example.test/v1";
const item = { id: "h1", term: "fragile", context: "The fragile box broke.", lookupKind: "word" };
const ready = { id: item.id, status: "ready", gloss: "easily broken" };
const message = { source: "account", lumoraSessionVersion: "s1", items: [item] };
const session = {
  backendOrigin: backend, userId: "42", sessionVersion: "s1", accessToken: "access",
  refreshToken: "refresh", accessTokenExpiresAt: Date.now() + 3600_000, authProtocol: "extension"
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const consent = (enabled: boolean) => response({ choices: [{ feature: "phrase", enabled }] });

// The worker's generated ESM imports are resolved to the same source packages the build uses.
let workerServices: Record<string, (...args: any[]) => any>;
let workerBundleUrl: string;
let configFixtureId = 0;
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { createProviderLookupService } from "./background/lookup/provider-lookup.js";
        export { createLumoraSessionService } from "./background/session/lumora-session.js";
        export { createInlineGlossCacheService } from "./background/lookup/inline-gloss-cache.js";
        export { getConfig, publicConfig } from "./background/config.js";
      `,
      resolveDir: fileURLToPath(new URL("apps/extension/src/", workspace))
    },
    bundle: true,
    write: false,
    format: "esm",
    plugins: [{
      name: "extension-runtime-sources",
      setup(build) {
        build.onResolve({ filter: /^(\.\.\/){1,2}(extension-config|provider-sdk|llm-provider-config|lumoralingo-api|local-wordbook)\.js$/ }, ({ path }) => {
          const pkg = path.split("/").at(-1)!.replace(/\.js$/u, "");
          return { path: fileURLToPath(new URL(`packages/${pkg}/src/index.ts`, workspace)) };
        });
      }
    }]
  });
  workerBundleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`;
  workerServices = await import(workerBundleUrl);
}, 15_000);

afterEach(() => vi.unstubAllGlobals());

async function setupStoredConfig(stored: Record<string, unknown>) {
  // Config initialization is cached for the worker's lifetime. Give each fixture its own instance.
  const { getConfig } = await import(`${workerBundleUrl}#config-${++configFixtureId}`);
  return setup(stored, getConfig);
}

function setup(stored: Record<string, unknown> = {}, readConfig?: () => Promise<Record<string, unknown>>) {
  const store: Record<string, any> = {
    inlineGlossEnabled: true, inlineGlossSource: "account", sendContext: true,
    siteEnabled: true, lumoraBackendOrigin: backend, lumoraSession: { ...session },
    accountExplanationsEnabled: false, llmEnabled: false, llmProfiles: [],
    ...stored
  };
  type StorageListener = (changes: Record<string, unknown>, area: string) => void;
  const listeners = new Set<StorageListener>();
  const set = async (values: Record<string, unknown>) => {
    const changes = Object.fromEntries(Object.entries(values)
      .filter(([key, value]) => value !== store[key])
      .map(([key, newValue]) => [key, { oldValue: store[key], newValue }]));
    Object.assign(store, values);
    for (const listener of listeners) listener(changes, "local");
  };
  const contains = vi.fn(async () => true);
  vi.stubGlobal("chrome", { permissions: { contains }, storage: {
    local: {
      get: async (keys: string | string[] | null) => keys === null ? { ...store } : Object.fromEntries(
        [keys].flat().map((key) => [key, store[key]])
      ),
      set
    },
    onChanged: {
      addListener: (listener: StorageListener) => listeners.add(listener),
      removeListener: (listener: StorageListener) => listeners.delete(listener)
    }
  } });
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", fetch);
  const getConfig = readConfig ?? (async () => ({ ...store }));
  const sessionService = workerServices.createLumoraSessionService({ getConfig, localWordbookService: {} });
  const provider = workerServices.createProviderLookupService({
    getConfig, inlineGlossCacheService: workerServices.createInlineGlossCacheService(), lookupCacheService: {},
    generateLumoraInlineGlosses: sessionService.generateLumoraInlineGlosses
  });
  return {
    set, contains, fetch, listeners,
    publicConfig: async () => workerServices.publicConfig(await getConfig()),
    generate: (input: { source?: string; lumoraSessionVersion?: string; items: typeof message.items } = message) =>
      provider.generateInlineGlosses({ ...input, learningLanguage: "en" }, { siteAllowed: () => store.siteEnabled })
  };
}

describe("Word Wise provider routing", () => {
  test.each([
    ["missing settings", { inlineGlossEnabled: undefined, inlineGlossSource: undefined }],
    ["legacy unset source with no ready custom profile", { inlineGlossEnabled: true, inlineGlossSource: null }],
    ["custom lookup configured but no saved Word Wise preference", {
      inlineGlossEnabled: undefined, inlineGlossSource: null,
      llmEnabled: true, llmBaseUrl: customBackend, llmModel: "custom-model", llmApiKey: "custom-key"
    }]
  ])("defaults to the signed-in account with %s", async (_label, stored) => {
    const app = await setupStoredConfig(stored);
    expect(await app.publicConfig()).toMatchObject({ inlineGlossEnabled: true, inlineGlossSource: "account" });
    await expect(app.generate({ items: [item] })).resolves.toEqual({ ok: false, status: "cancelled" });
    expect(app.fetch).not.toHaveBeenCalled();

    app.fetch.mockResolvedValueOnce(consent(true)).mockResolvedValueOnce(response({ items: [ready] }));
    await expect(app.generate()).resolves.toEqual({ ok: true, results: [ready] });
    expect(app.fetch.mock.calls.map(([url]) => url)).toEqual([backend + consentPath, backend + wordWisePath]);
    expect(app.fetch.mock.calls[0][1]?.body).toBeUndefined();
    const init = app.fetch.mock.calls[1][1];
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access");
    expect(JSON.parse(String(init?.body))).toEqual({ learning_language: "en", items: [{ id: item.id, term: item.term, context: item.context }] });
    expect(app.listeners.size).toBe(0);
  });

  test("preserves saved off and custom source choices on initialization", async () => {
    const app = await setupStoredConfig({ inlineGlossEnabled: false, inlineGlossSource: "custom" });
    expect(await app.publicConfig()).toMatchObject({ inlineGlossEnabled: false, inlineGlossSource: "custom" });
    await expect(app.generate({ source: "custom", items: [item] })).resolves.toMatchObject({ ok: false, status: "disabled" });
    expect(app.fetch).not.toHaveBeenCalled();
  });

  test.each([
    [{ inlineGlossEnabled: false }, "disabled"],
    [{ sendContext: false }, "context-disabled"],
    [{ siteEnabled: false }, "disabled"],
    [{ lumoraSession: null }, "not-signed-in"],
    [{ lumoraSession: { ...session, sessionVersion: "s2" } }, "not-signed-in"],
    [{ inlineGlossSource: "custom" }, "cancelled"]
  ])("does not send page text with %o", async (change, status) => {
    const app = setup();
    await app.set(change);
    await expect(app.generate()).resolves.toMatchObject({ ok: false, status });
    expect(app.fetch).not.toHaveBeenCalled();
  });

  test("does not send page text if the backend's host permission is missing", async () => {
    const app = setup();
    app.contains.mockResolvedValue(false);
    await expect(app.generate()).resolves.toEqual({ ok: false, status: "account-unavailable" });
    expect(app.fetch).not.toHaveBeenCalled();
  });

  test("checks permission without page text and does not fall back to a configured custom profile", async () => {
    const app = setup();
    await app.set({ llmBaseUrl: customBackend, llmModel: "custom-model", llmApiKey: "custom-key" });
    app.fetch.mockResolvedValueOnce(consent(false));
    await expect(app.generate()).resolves.toEqual({ ok: false, status: "ai-consent-required" });
    expect(app.fetch.mock.calls.map(([url, init]) => [url, init?.body])).toEqual([[backend + consentPath, undefined]]);

    app.fetch.mockResolvedValueOnce(consent(true)).mockResolvedValueOnce(response({ detail: "not supported" }, 404));
    await expect(app.generate()).resolves.toEqual({ ok: false, status: "unsupported-provider" });
    expect(app.fetch.mock.calls.slice(1).map(([url]) => url)).toEqual([backend + consentPath, backend + wordWisePath]);
  });

  test("refreshes a rejected token before checking consent and sending page text", async () => {
    const app = setup();
    app.fetch.mockResolvedValueOnce(response({}, 401))
      .mockResolvedValueOnce(response({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600, token_type: "bearer" }))
      .mockResolvedValueOnce(consent(true))
      .mockResolvedValueOnce(response({ items: [ready] }));
    await expect(app.generate()).resolves.toEqual({ ok: true, results: [ready] });
    expect(app.fetch.mock.calls.map(([url]) => url)).toEqual([
      backend + consentPath, backend + "/api/auth/extension/token", backend + consentPath, backend + wordWisePath
    ]);
    expect(new Headers(app.fetch.mock.calls[3][1]?.headers).get("authorization")).toBe("Bearer access-2");
  });

  test("does not post after context sharing is disabled during the consent check", async () => {
    const app = setup();
    app.fetch.mockImplementationOnce(async () => {
      await app.set({ sendContext: false });
      return consent(true);
    });
    await expect(app.generate()).resolves.toEqual({ ok: false, status: "cancelled" });
    expect(app.fetch).toHaveBeenCalledTimes(1);
    expect(app.listeners.size).toBe(0);
  });

  test.each([
    { lumoraSession: { ...session, userId: "other", sessionVersion: "s2" } },
    { inlineGlossSource: "custom" }
  ])("discards an answer after a policy change during generation: %o", async (change) => {
    const app = setup();
    app.fetch.mockResolvedValueOnce(consent(true)).mockImplementationOnce(async (_url, init) => {
      await app.set(change);
      expect(init?.signal?.aborted).toBe(true);
      return response({ items: [ready] });
    });
    await expect(app.generate()).resolves.toEqual({ ok: false, status: "cancelled" });
    expect(app.fetch).toHaveBeenCalledTimes(2);
    expect(app.listeners.size).toBe(0);
  });

  test("legacy enabled hover uses only the ready custom profile, not the signed-in account", async () => {
    const app = await setupStoredConfig({ inlineGlossSource: null, llmBaseUrl: customBackend, llmModel: "custom-model", llmApiKey: "custom-key" });
    expect(await app.publicConfig()).toMatchObject({ inlineGlossEnabled: true, inlineGlossSource: "custom" });
    app.fetch.mockResolvedValueOnce(response({
      id: "chatcmpl-wordwise", object: "chat.completion", created: 1, model: "custom-model",
      choices: [{ index: 0, finish_reason: "stop", message: {
        role: "assistant", content: JSON.stringify({ glosses: [{ id: item.id, gloss: "easily broken" }] })
      } }],
      usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 }
    }));
    const result = await app.generate({ items: [item] });
    expect(result.ok, result.error).toBe(true);
    expect(result.results).toMatchObject([{ gloss: ready.gloss }]);
    expect(app.fetch.mock.calls.map(([url]) => String(url))).toEqual([customBackend + "/chat/completions"]);
  });
});
