import { describe, expect, test } from "vitest";
import {
  DEFAULT_LEGACY_LLM_FIELDS,
  LLM_PROVIDER_PRESETS,
  cloneLlmProfile,
  createLlmProfileFromPreset,
  legacyLlmFieldsForProfile,
  migrateLlmStorage,
  normalizeLlmProfiles,
  parseLlmCustomHeaders,
  resolveActiveLlmProfile,
  validateLlmProfile
} from "../../packages/llm-provider-config/src/index.js";

describe("LLM provider profile configuration", () => {
  test("ships unique presets across official, compatible, local, and custom categories", () => {
    expect(LLM_PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(LLM_PROVIDER_PRESETS.map((preset) => preset.id)).size).toBe(LLM_PROVIDER_PRESETS.length);
    expect(new Set(LLM_PROVIDER_PRESETS.map((preset) => preset.category))).toEqual(
      new Set(["Official APIs", "OpenAI-compatible clouds", "Local runtimes", "Custom"])
    );
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "anthropic")).toMatchObject({
      protocol: "anthropic",
      endpointPath: "messages",
      apiKeyPlacement: "header",
      apiKeyHeader: "x-api-key"
    });
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "gemini")?.apiKeyPlacement).toBe("query");
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "ollama")?.apiKeyRequired).toBe(false);
  });

  test("leaves fresh installs and storage reset after deleting a provider empty", () => {
    for (const config of [{}, { ...DEFAULT_LEGACY_LLM_FIELDS, llmProfiles: [], activeLlmProfileId: "" }]) {
      expect(migrateLlmStorage(config)).toEqual({ profiles: [], activeProfileId: "", migrated: false });
      expect(resolveActiveLlmProfile(config)).toBeUndefined();
    }
  });

  test("preserves a saved OpenAI draft even without an API key", () => {
    const draft = createLlmProfileFromPreset("openai", { id: "my-openai-draft" });
    const config = { ...DEFAULT_LEGACY_LLM_FIELDS, llmProfiles: [draft], activeLlmProfileId: draft.id };
    expect(migrateLlmStorage(config)).toEqual({ profiles: [draft], activeProfileId: draft.id, migrated: false });
  });

  test("migrates legacy fields into a matching profile without losing credentials or timeout", () => {
    const migration = migrateLlmStorage({
      llmProfiles: [],
      llmProviderType: "anthropic",
      llmBaseUrl: "https://proxy.example/anthropic/v1",
      llmApiKey: "legacy-secret",
      llmModel: "claude-test",
      llmPrompt: "Use beginner language.",
      llmTimeoutMs: 9200
    });

    expect(migration.migrated).toBe(true);
    expect(migration.profiles).toHaveLength(1);
    expect(migration.profiles[0]).toMatchObject({
      id: "llm-anthropic",
      presetId: "anthropic",
      protocol: "anthropic",
      baseUrl: "https://proxy.example/anthropic/v1",
      endpointPath: "messages",
      apiKey: "legacy-secret",
      model: "claude-test",
      prompt: "Use beginner language.",
      timeoutMs: 9200,
      reasoning: "none"
    });
    expect(migration.activeProfileId).toBe("llm-anthropic");
  });

  test("prefers saved profiles, repairs duplicate IDs, and resolves the requested active profile", () => {
    const openAi = createLlmProfileFromPreset("openai", { id: "shared", name: "Work" });
    const local = createLlmProfileFromPreset("ollama", { id: "shared", name: "Local" });
    const profiles = normalizeLlmProfiles([{ ...openAi, apiKey: "work-secret" }, local]);

    expect(profiles.map((profile) => profile.id)).toEqual(["shared", "shared-2"]);
    const active = resolveActiveLlmProfile(
      {
        llmProfiles: profiles,
        activeLlmProfileId: "shared-2",
        llmApiKey: "ignored-legacy-secret"
      },
      "shared"
    );
    expect(active).toMatchObject({ name: "Work", apiKey: "work-secret" });
  });

  test("clones a profile independently and mirrors the active profile into legacy fields", () => {
    const original = {
      ...createLlmProfileFromPreset("deepseek", { id: "deepseek-main" }),
      apiKey: "secret",
      prompt: "Explain at CEFR A2 level."
    };
    const cloned = cloneLlmProfile(original, "deepseek-copy");

    expect(cloned).toMatchObject({
      id: "deepseek-copy",
      name: "DeepSeek copy",
      apiKey: "secret",
      prompt: "Explain at CEFR A2 level."
    });
    expect(legacyLlmFieldsForProfile(cloned)).toEqual({
      llmProviderType: "openai-compatible",
      llmBaseUrl: "https://api.deepseek.com/v1",
      llmApiKey: "secret",
      llmModel: "deepseek-chat",
      llmPrompt: "Explain at CEFR A2 level.",
      llmTimeoutMs: 5_000
    });
  });

  test("defaults reasoning off and normalizes supported portable AI SDK levels", () => {
    expect(createLlmProfileFromPreset("deepseek").reasoning).toBe("none");
    expect(createLlmProfileFromPreset("anthropic").reasoning).toBe("none");
    expect(normalizeLlmProfiles([{ ...createLlmProfileFromPreset("gemini"), reasoning: "high" }])[0]?.reasoning).toBe(
      "high"
    );
    expect(normalizeLlmProfiles([{ ...createLlmProfileFromPreset("openai"), reasoning: "unsupported" }])[0]?.reasoning).toBe(
      "none"
    );
  });

  test("parses line and JSON custom headers while rejecting browser-forbidden headers", () => {
    expect(parseLlmCustomHeaders("X-Title: LumoraLingo\nX-Tenant: study")).toEqual({
      headers: { "X-Title": "LumoraLingo", "X-Tenant": "study" },
      errors: []
    });
    expect(parseLlmCustomHeaders('{"X-Title":"LumoraLingo","X-Retry":2}')).toEqual({
      headers: { "X-Title": "LumoraLingo", "X-Retry": "2" },
      errors: []
    });
    expect(parseLlmCustomHeaders("Cookie: secret\nSec-Fetch-Site: cross-site").errors).toEqual([
      "The browser does not allow the custom header Cookie.",
      "The browser does not allow the custom header Sec-Fetch-Site."
    ]);
    expect(parseLlmCustomHeaders('{"__proto__":"unsafe"}').errors).toEqual([
      "The browser does not allow the custom header __proto__."
    ]);
  });

  test("validates cloud placeholders, authentication, local HTTP, and empty draft fields", () => {
    const azure = createLlmProfileFromPreset("azure-openai");
    expect(validateLlmProfile(azure).errors).toContain("Replace the preset placeholders with your provider values.");
    expect(validateLlmProfile(azure).errors).toContain("API key is required for this profile.");

    const local = createLlmProfileFromPreset("ollama");
    expect(validateLlmProfile(local)).toEqual({ errors: [], warnings: [] });

    const unsafeAuth = {
      ...local,
      baseUrl: "http://user:password@127.0.0.1:11434/v1",
      apiKeyPlacement: "header" as const,
      apiKeyHeader: "Cookie"
    };
    expect(validateLlmProfile(unsafeAuth).errors).toEqual(
      expect.arrayContaining([
        "Base URL must not contain embedded credentials.",
        "The browser does not allow the API key header Cookie."
      ])
    );

    const draft = { ...createLlmProfileFromPreset("openai"), name: "", baseUrl: "", model: "", apiKey: "" };
    expect(validateLlmProfile(draft).errors).toEqual(
      expect.arrayContaining([
        "Give this profile a name.",
        "Base URL must be a valid absolute URL.",
        "Model ID is required.",
        "API key is required for this profile."
      ])
    );
  });
});
