export type LlmProviderProtocol = "openai-compatible" | "anthropic" | "gemini";

export type LlmApiKeyPlacement = "bearer" | "header" | "query" | "none";

export type LlmMaxTokensField = "max_tokens" | "max_completion_tokens";

export type LlmReasoning = "provider-default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export type LlmPresetCategory = "Official APIs" | "OpenAI-compatible clouds" | "Local runtimes" | "Custom";

export interface LlmProviderPreset {
  id: string;
  name: string;
  category: LlmPresetCategory;
  description: string;
  protocol: LlmProviderProtocol;
  baseUrl: string;
  endpointPath: string;
  model: string;
  modelSuggestions: string[];
  apiKeyPlacement: LlmApiKeyPlacement;
  apiKeyRequired: boolean;
  apiKeyHeader: string;
  apiKeyPrefix: string;
  apiKeyQueryParam: string;
  maxTokensField: LlmMaxTokensField;
  customHeaders: string;
}

export interface LlmProviderProfile {
  id: string;
  name: string;
  presetId: string;
  protocol: LlmProviderProtocol;
  baseUrl: string;
  endpointPath: string;
  apiKey: string;
  apiKeyPlacement: LlmApiKeyPlacement;
  apiKeyRequired: boolean;
  apiKeyHeader: string;
  apiKeyPrefix: string;
  apiKeyQueryParam: string;
  model: string;
  timeoutMs: number;
  temperature: number;
  maxTokens: number;
  maxTokensField: LlmMaxTokensField;
  reasoning: LlmReasoning;
  customHeaders: string;
  prompt: string;
}

export interface LegacyLlmConfig {
  llmProviderType?: unknown;
  llmBaseUrl?: unknown;
  llmApiKey?: unknown;
  llmModel?: unknown;
  llmPrompt?: unknown;
  llmTimeoutMs?: unknown;
}

export interface LlmProfileStorageConfig extends LegacyLlmConfig {
  llmProfiles?: unknown;
  activeLlmProfileId?: unknown;
}

export interface LlmStorageMigration {
  profiles: LlmProviderProfile[];
  activeProfileId: string;
  migrated: boolean;
}

export interface LlmProfileValidation {
  errors: string[];
  warnings: string[];
}

export interface ParsedCustomHeaders {
  headers: Record<string, string>;
  errors: string[];
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_TEMPERATURE = 0.2;
const DEFAULT_MAX_TOKENS = 700;
const DEFAULT_REASONING: LlmReasoning = "none";
const PROFILE_LIMIT = 30;

export const DEFAULT_LEGACY_LLM_FIELDS = Object.freeze({
  llmProviderType: "openai-compatible",
  llmBaseUrl: "https://api.openai.com/v1",
  llmApiKey: "",
  llmModel: "gpt-4.1-mini",
  llmPrompt: "",
  llmTimeoutMs: DEFAULT_TIMEOUT_MS
} as const);

export const LLM_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  preset({
    id: "openai",
    name: "OpenAI",
    category: "Official APIs",
    description: "OpenAI Chat Completions with sensible defaults for contextual explanations.",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    modelSuggestions: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "gpt-4o", "o4-mini"]
  }),
  preset({
    id: "anthropic",
    name: "Anthropic Claude",
    category: "Official APIs",
    description: "Native Anthropic Messages API through the official Vercel AI SDK provider.",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    endpointPath: "messages",
    model: "claude-haiku-4-5",
    modelSuggestions: ["claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-6"],
    apiKeyPlacement: "header",
    apiKeyHeader: "x-api-key",
    apiKeyPrefix: ""
  }),
  preset({
    id: "gemini",
    name: "Google Gemini",
    category: "Official APIs",
    description: "Native Gemini generateContent API with model-aware endpoint construction.",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    endpointPath: "models/{model}:generateContent",
    model: "gemini-2.0-flash",
    modelSuggestions: ["gemini-2.0-flash", "gemini-2.5-flash", "gemini-2.5-pro"],
    apiKeyPlacement: "query",
    apiKeyQueryParam: "key"
  }),
  preset({
    id: "azure-openai",
    name: "Azure OpenAI",
    category: "OpenAI-compatible clouds",
    description: "Azure deployment endpoint. Replace both uppercase placeholders before testing.",
    baseUrl: "https://YOUR-RESOURCE.openai.azure.com/openai/deployments/YOUR-DEPLOYMENT",
    endpointPath: "chat/completions?api-version=2024-10-21",
    model: "deployment-model",
    modelSuggestions: ["deployment-model"],
    apiKeyPlacement: "header",
    apiKeyHeader: "api-key",
    apiKeyPrefix: ""
  }),
  preset({
    id: "openrouter",
    name: "OpenRouter",
    category: "OpenAI-compatible clouds",
    description: "One OpenAI-compatible endpoint for models from multiple vendors.",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4.1-mini",
    modelSuggestions: [
      "openai/gpt-4.1-mini",
      "anthropic/claude-3.5-haiku",
      "google/gemini-2.5-flash",
      "deepseek/deepseek-chat-v3-0324:free"
    ],
    customHeaders: "X-Title: LumoraLingo"
  }),
  preset({
    id: "deepseek",
    name: "DeepSeek",
    category: "OpenAI-compatible clouds",
    description: "DeepSeek's OpenAI-compatible chat endpoint.",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    modelSuggestions: ["deepseek-chat", "deepseek-reasoner"]
  }),
  preset({
    id: "groq",
    name: "Groq",
    category: "OpenAI-compatible clouds",
    description: "Groq's low-latency OpenAI-compatible API.",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
    modelSuggestions: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "gemma2-9b-it"]
  }),
  preset({
    id: "xai",
    name: "xAI",
    category: "OpenAI-compatible clouds",
    description: "xAI's OpenAI-compatible Grok API.",
    baseUrl: "https://api.x.ai/v1",
    model: "grok-3-mini",
    modelSuggestions: ["grok-3-mini", "grok-3", "grok-2-latest"]
  }),
  preset({
    id: "mistral",
    name: "Mistral AI",
    category: "OpenAI-compatible clouds",
    description: "Mistral's OpenAI-compatible chat completion API.",
    baseUrl: "https://api.mistral.ai/v1",
    model: "mistral-small-latest",
    modelSuggestions: ["mistral-small-latest", "mistral-large-latest", "ministral-8b-latest"]
  }),
  preset({
    id: "together",
    name: "Together AI",
    category: "OpenAI-compatible clouds",
    description: "Together's hosted open-model catalog through Chat Completions.",
    baseUrl: "https://api.together.xyz/v1",
    model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    modelSuggestions: [
      "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      "Qwen/Qwen2.5-72B-Instruct-Turbo",
      "deepseek-ai/DeepSeek-V3"
    ]
  }),
  preset({
    id: "perplexity",
    name: "Perplexity",
    category: "OpenAI-compatible clouds",
    description: "Perplexity Sonar models through an OpenAI-compatible request shape.",
    baseUrl: "https://api.perplexity.ai",
    model: "sonar",
    modelSuggestions: ["sonar", "sonar-pro", "sonar-reasoning", "sonar-reasoning-pro"]
  }),
  preset({
    id: "fireworks",
    name: "Fireworks AI",
    category: "OpenAI-compatible clouds",
    description: "Fireworks hosted models through its inference API.",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    model: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    modelSuggestions: [
      "accounts/fireworks/models/llama-v3p3-70b-instruct",
      "accounts/fireworks/models/deepseek-v3"
    ]
  }),
  preset({
    id: "nvidia-nim",
    name: "NVIDIA NIM",
    category: "OpenAI-compatible clouds",
    description: "NVIDIA-hosted NIM models using Chat Completions.",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    model: "meta/llama-3.1-70b-instruct",
    modelSuggestions: ["meta/llama-3.1-70b-instruct", "nvidia/llama-3.1-nemotron-70b-instruct"]
  }),
  preset({
    id: "cerebras",
    name: "Cerebras",
    category: "OpenAI-compatible clouds",
    description: "Cerebras inference through its OpenAI-compatible API.",
    baseUrl: "https://api.cerebras.ai/v1",
    model: "llama-3.3-70b",
    modelSuggestions: ["llama-3.3-70b", "llama3.1-8b"]
  }),
  preset({
    id: "siliconflow",
    name: "SiliconFlow",
    category: "OpenAI-compatible clouds",
    description: "SiliconFlow's OpenAI-compatible model platform.",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
    modelSuggestions: ["Qwen/Qwen2.5-7B-Instruct", "deepseek-ai/DeepSeek-V3", "Pro/deepseek-ai/DeepSeek-R1"]
  }),
  preset({
    id: "moonshot",
    name: "Moonshot AI",
    category: "OpenAI-compatible clouds",
    description: "Moonshot/Kimi models through Chat Completions.",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    modelSuggestions: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k", "kimi-latest"]
  }),
  preset({
    id: "zhipu",
    name: "Zhipu GLM",
    category: "OpenAI-compatible clouds",
    description: "Zhipu BigModel's OpenAI-compatible GLM endpoint.",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4-flash",
    modelSuggestions: ["glm-4-flash", "glm-4-plus", "glm-4-air"]
  }),
  preset({
    id: "ollama",
    name: "Ollama",
    category: "Local runtimes",
    description: "Ollama's local OpenAI-compatible endpoint; an API key is normally unnecessary.",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "llama3.2",
    modelSuggestions: ["llama3.2", "qwen2.5", "gemma3", "deepseek-r1"],
    apiKeyPlacement: "none",
    apiKeyRequired: false
  }),
  preset({
    id: "lm-studio",
    name: "LM Studio",
    category: "Local runtimes",
    description: "LM Studio's local OpenAI-compatible server.",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    modelSuggestions: ["local-model"],
    apiKeyPlacement: "none",
    apiKeyRequired: false
  }),
  preset({
    id: "vllm",
    name: "vLLM",
    category: "Local runtimes",
    description: "A local or self-hosted vLLM OpenAI-compatible server.",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "served-model",
    modelSuggestions: ["served-model"],
    apiKeyPlacement: "none",
    apiKeyRequired: false
  }),
  preset({
    id: "custom-openai",
    name: "Custom compatible server",
    category: "Custom",
    description: "A blank OpenAI-compatible profile for proxies, gateways, or self-hosted endpoints.",
    baseUrl: "https://api.example.com/v1",
    model: "model-id",
    modelSuggestions: [],
    apiKeyPlacement: "bearer",
    apiKeyRequired: true
  })
] as const;

export function getLlmProviderPreset(presetId: unknown): LlmProviderPreset | undefined {
  const normalizedId = stringValue(presetId);
  return LLM_PROVIDER_PRESETS.find((candidate) => candidate.id === normalizedId);
}

export function createLlmProfileFromPreset(
  presetId: unknown,
  options: { id?: string; name?: string } = {}
): LlmProviderProfile {
  const selectedPreset = getLlmProviderPreset(presetId) ?? getLlmProviderPreset("custom-openai")!;
  return {
    id: cleanProfileId(options.id) || `llm-${selectedPreset.id}`,
    name: stringValue(options.name) || selectedPreset.name,
    presetId: selectedPreset.id,
    protocol: selectedPreset.protocol,
    baseUrl: selectedPreset.baseUrl,
    endpointPath: selectedPreset.endpointPath,
    apiKey: "",
    apiKeyPlacement: selectedPreset.apiKeyPlacement,
    apiKeyRequired: selectedPreset.apiKeyRequired,
    apiKeyHeader: selectedPreset.apiKeyHeader,
    apiKeyPrefix: selectedPreset.apiKeyPrefix,
    apiKeyQueryParam: selectedPreset.apiKeyQueryParam,
    model: selectedPreset.model,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    temperature: DEFAULT_TEMPERATURE,
    maxTokens: DEFAULT_MAX_TOKENS,
    maxTokensField: selectedPreset.maxTokensField,
    reasoning: DEFAULT_REASONING,
    customHeaders: selectedPreset.customHeaders,
    prompt: ""
  };
}

export function normalizeLlmProfile(value: unknown, fallbackId = "llm-profile"): LlmProviderProfile {
  const record = isRecord(value) ? value : {};
  const guessedPreset =
    getLlmProviderPreset(record.presetId) ??
    guessPresetForConfig({
      llmProviderType: record.protocol,
      llmBaseUrl: record.baseUrl
    });
  const defaults = createLlmProfileFromPreset(guessedPreset?.id ?? "custom-openai", {
    id: cleanProfileId(record.id) || fallbackId
  });
  const protocol = normalizeProtocol(record.protocol, defaults.protocol);
  const apiKeyPlacement = normalizeApiKeyPlacement(record.apiKeyPlacement, defaults.apiKeyPlacement);
  return {
    id: cleanProfileId(record.id) || fallbackId,
    name: stringField(record, "name", defaults.name),
    presetId: stringValue(record.presetId) || guessedPreset?.id || "custom-openai",
    protocol,
    baseUrl: stringField(record, "baseUrl", defaults.baseUrl),
    endpointPath: stringField(record, "endpointPath", defaultEndpointPath(protocol)),
    apiKey: rawStringValue(record.apiKey),
    apiKeyPlacement,
    apiKeyRequired: booleanValue(record.apiKeyRequired, defaults.apiKeyRequired),
    apiKeyHeader: stringField(record, "apiKeyHeader", defaultApiKeyHeader(apiKeyPlacement)),
    apiKeyPrefix:
      typeof record.apiKeyPrefix === "string" ? record.apiKeyPrefix : defaultApiKeyPrefix(apiKeyPlacement, defaults.apiKeyPrefix),
    apiKeyQueryParam: stringField(record, "apiKeyQueryParam", defaults.apiKeyQueryParam || "key"),
    model: stringField(record, "model", defaults.model),
    timeoutMs: boundedNumber(record.timeoutMs, defaults.timeoutMs, 500, 120_000),
    temperature: boundedNumber(record.temperature, defaults.temperature, 0, 2),
    maxTokens: boundedNumber(record.maxTokens, defaults.maxTokens, 1, 32_768),
    maxTokensField: normalizeMaxTokensField(record.maxTokensField, defaults.maxTokensField),
    reasoning: normalizeReasoning(record.reasoning, defaults.reasoning),
    customHeaders: normalizeCustomHeadersText(record.customHeaders),
    prompt: rawStringValue(record.prompt).trim()
  };
}

export function normalizeLlmProfiles(value: unknown): LlmProviderProfile[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const profiles: LlmProviderProfile[] = [];
  const ids = new Set<string>();
  for (const [index, candidate] of value.slice(0, PROFILE_LIMIT).entries()) {
    if (!isRecord(candidate)) {
      continue;
    }
    const profile = normalizeLlmProfile(candidate, `llm-profile-${index + 1}`);
    profile.id = uniqueProfileId(profile.id, ids);
    ids.add(profile.id);
    profiles.push(profile);
  }
  return profiles;
}

export function migrateLlmStorage(config: LlmProfileStorageConfig): LlmStorageMigration {
  const storedProfiles = normalizeLlmProfiles(config.llmProfiles);
  const migrateLegacy = storedProfiles.length === 0 && hasConfiguredLegacyProvider(config);
  const profiles = migrateLegacy ? [profileFromLegacyConfig(config)] : storedProfiles;
  const requestedActiveId = cleanProfileId(config.activeLlmProfileId);
  const activeProfileId = profiles.some((profile) => profile.id === requestedActiveId)
    ? requestedActiveId
    : profiles[0]?.id ?? "";
  const storedProfileCount = Array.isArray(config.llmProfiles) ? config.llmProfiles.length : 0;
  const migrated = migrateLegacy || requestedActiveId !== activeProfileId || storedProfileCount !== profiles.length;
  return { profiles, activeProfileId, migrated };
}

export function resolveActiveLlmProfile(
  config: LlmProfileStorageConfig,
  requestedProfileId?: unknown
): LlmProviderProfile | undefined {
  const migration = migrateLlmStorage(config);
  const requestedId = cleanProfileId(requestedProfileId);
  return (
    migration.profiles.find((profile) => profile.id === requestedId) ??
    migration.profiles.find((profile) => profile.id === migration.activeProfileId)
  );
}

export function legacyLlmFieldsForProfile(profileValue: unknown): Required<LegacyLlmConfig> {
  const profile = normalizeLlmProfile(profileValue);
  return {
    llmProviderType: profile.protocol,
    llmBaseUrl: profile.baseUrl,
    llmApiKey: profile.apiKey,
    llmModel: profile.model,
    llmPrompt: profile.prompt,
    llmTimeoutMs: profile.timeoutMs
  };
}

export function cloneLlmProfile(profileValue: unknown, id: string): LlmProviderProfile {
  const profile = normalizeLlmProfile(profileValue);
  return {
    ...profile,
    id: cleanProfileId(id) || `${profile.id}-copy`,
    name: `${profile.name} copy`
  };
}

export function validateLlmProfile(profileValue: unknown): LlmProfileValidation {
  const profile = normalizeLlmProfile(profileValue);
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!profile.name.trim()) {
    errors.push("Give this profile a name.");
  }
  let url: URL | null = null;
  try {
    url = new URL(profile.baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      errors.push("Base URL must use http or https.");
    }
  } catch {
    errors.push("Base URL must be a valid absolute URL.");
  }
  if (/YOUR[-_A-Z]*|api\.example\.com|model-id|deployment-model/i.test(`${profile.baseUrl} ${profile.model}`)) {
    errors.push("Replace the preset placeholders with your provider values.");
  }
  if (!profile.endpointPath.trim()) {
    errors.push("Endpoint path is required.");
  }
  if (!profile.model.trim()) {
    errors.push("Model ID is required.");
  }
  if (profile.apiKeyRequired && !profile.apiKey.trim()) {
    errors.push("API key is required for this profile.");
  }
  if (profile.apiKeyPlacement === "header" && !isHttpToken(profile.apiKeyHeader)) {
    errors.push("API key header must be a valid HTTP header name.");
  }
  if (profile.apiKeyPlacement === "header" && isForbiddenCustomHeader(profile.apiKeyHeader)) {
    errors.push(`The browser does not allow the API key header ${profile.apiKeyHeader}.`);
  }
  if (profile.apiKeyPlacement === "query" && !profile.apiKeyQueryParam.trim()) {
    errors.push("API key query parameter is required.");
  }
  const parsedHeaders = parseLlmCustomHeaders(profile.customHeaders);
  errors.push(...parsedHeaders.errors);
  if (url?.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    warnings.push("This provider uses unencrypted HTTP outside localhost.");
  }
  if (url?.username || url?.password) {
    errors.push("Base URL must not contain embedded credentials.");
  }
  if (profile.apiKeyPlacement === "none" && profile.apiKey.trim()) {
    warnings.push("The saved API key is not sent while authentication is set to None.");
  }
  if (profile.protocol !== "openai-compatible" && profile.maxTokensField === "max_completion_tokens") {
    warnings.push("max_completion_tokens only affects OpenAI-compatible requests.");
  }
  return { errors: uniqueStrings(errors), warnings: uniqueStrings(warnings) };
}

export function isLlmProfileReady(profileValue: unknown): boolean {
  return isRecord(profileValue) && validateLlmProfile(profileValue).errors.length === 0;
}

export function parseLlmCustomHeaders(value: unknown): ParsedCustomHeaders {
  const text = normalizeCustomHeadersText(value).trim();
  if (!text) {
    return { headers: {}, errors: [] };
  }
  let entries: Array<[string, unknown]>;
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!isRecord(parsed)) {
        return { headers: {}, errors: ["Custom headers JSON must be an object."] };
      }
      entries = Object.entries(parsed);
    } catch {
      return { headers: {}, errors: ["Custom headers must be valid JSON or one Header: value pair per line."] };
    }
  } else {
    entries = [];
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim() || line.trim().startsWith("#")) {
        continue;
      }
      const separator = line.indexOf(":");
      if (separator <= 0) {
        return { headers: {}, errors: [`Custom header line ${index + 1} must use Header: value.`] };
      }
      entries.push([line.slice(0, separator).trim(), line.slice(separator + 1).trim()]);
    }
  }
  const headers: Record<string, string> = {};
  const errors: string[] = [];
  for (const [rawName, rawValue] of entries.slice(0, 30)) {
    const name = rawName.trim();
    if (!isHttpToken(name)) {
      errors.push(`Invalid custom header name: ${name || "(empty)"}.`);
      continue;
    }
    if (isForbiddenCustomHeader(name)) {
      errors.push(`The browser does not allow the custom header ${name}.`);
      continue;
    }
    if (typeof rawValue !== "string" && typeof rawValue !== "number" && typeof rawValue !== "boolean") {
      errors.push(`Custom header ${name} must have a string, number, or boolean value.`);
      continue;
    }
    const headerValue = String(rawValue).trim();
    if (/\r|\n/.test(headerValue)) {
      errors.push(`Custom header ${name} contains an invalid line break.`);
      continue;
    }
    headers[name] = headerValue;
  }
  return { headers, errors: uniqueStrings(errors) };
}

export function isForbiddenCustomHeader(name: string): boolean {
  const normalized = name.trim().toLocaleLowerCase("en-US");
  return (
    [
      "accept-charset",
      "accept-encoding",
      "access-control-request-headers",
      "access-control-request-method",
      "connection",
      "content-length",
      "cookie",
      "cookie2",
      "date",
      "dnt",
      "expect",
      "host",
      "keep-alive",
      "origin",
      "referer",
      "te",
      "trailer",
      "transfer-encoding",
      "upgrade",
      "via",
      "__proto__",
      "constructor",
      "prototype"
    ].includes(normalized) ||
    normalized.startsWith("proxy-") ||
    normalized.startsWith("sec-")
  );
}

function hasConfiguredLegacyProvider(config: LegacyLlmConfig): boolean {
  // Older installs filled these fields even when no custom provider was configured.
  const defaults = DEFAULT_LEGACY_LLM_FIELDS;
  const baseUrl = normalizeComparableUrl(stringValue(config.llmBaseUrl));
  const model = stringValue(config.llmModel);
  const timeoutMs = Number(config.llmTimeoutMs);
  return (
    normalizeProtocol(config.llmProviderType, defaults.llmProviderType) !== defaults.llmProviderType ||
    (baseUrl !== "" && baseUrl !== defaults.llmBaseUrl) ||
    stringValue(config.llmApiKey) !== "" ||
    (model !== "" && model !== defaults.llmModel) ||
    stringValue(config.llmPrompt) !== "" ||
    (Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs !== defaults.llmTimeoutMs)
  );
}

function profileFromLegacyConfig(config: LegacyLlmConfig): LlmProviderProfile {
  const guessedPreset = guessPresetForConfig(config) ?? getLlmProviderPreset("openai")!;
  const profile = createLlmProfileFromPreset(guessedPreset.id, {
    id: `llm-${guessedPreset.id}`
  });
  const protocol = normalizeProtocol(config.llmProviderType, guessedPreset.protocol);
  return normalizeLlmProfile({
    ...profile,
    protocol,
    baseUrl: stringValue(config.llmBaseUrl) || profile.baseUrl,
    apiKey: rawStringValue(config.llmApiKey),
    model: stringValue(config.llmModel) || profile.model,
    prompt: rawStringValue(config.llmPrompt),
    timeoutMs: boundedNumber(config.llmTimeoutMs, DEFAULT_TIMEOUT_MS, 500, 120_000),
    endpointPath: defaultEndpointPath(protocol)
  });
}

function guessPresetForConfig(config: LegacyLlmConfig): LlmProviderPreset | undefined {
  const protocol = normalizeProtocol(config.llmProviderType, "openai-compatible");
  if (protocol === "anthropic") {
    return getLlmProviderPreset("anthropic");
  }
  if (protocol === "gemini") {
    return getLlmProviderPreset("gemini");
  }
  const baseUrl = stringValue(config.llmBaseUrl).toLocaleLowerCase("en-US");
  return (
    LLM_PROVIDER_PRESETS.find(
      (candidate) =>
        candidate.protocol === "openai-compatible" &&
        candidate.id !== "custom-openai" &&
        baseUrl.length > 0 &&
        normalizeComparableUrl(candidate.baseUrl) === normalizeComparableUrl(baseUrl)
    ) ?? getLlmProviderPreset("openai")
  );
}

function preset(
  value: Partial<LlmProviderPreset> & Pick<LlmProviderPreset, "id" | "name" | "category" | "description" | "baseUrl" | "model">
): LlmProviderPreset {
  return {
    protocol: "openai-compatible",
    endpointPath: "chat/completions",
    modelSuggestions: [],
    apiKeyPlacement: "bearer",
    apiKeyRequired: true,
    apiKeyHeader: "authorization",
    apiKeyPrefix: "Bearer ",
    apiKeyQueryParam: "key",
    maxTokensField: "max_tokens",
    customHeaders: "",
    ...value
  };
}

function normalizeProtocol(value: unknown, fallback: LlmProviderProtocol): LlmProviderProtocol {
  const normalized = stringValue(value);
  if (normalized === "openai" || normalized === "openai-compatible") {
    return "openai-compatible";
  }
  if (normalized === "anthropic" || normalized === "gemini") {
    return normalized;
  }
  return fallback;
}

function normalizeApiKeyPlacement(value: unknown, fallback: LlmApiKeyPlacement): LlmApiKeyPlacement {
  const normalized = stringValue(value);
  return normalized === "bearer" || normalized === "header" || normalized === "query" || normalized === "none"
    ? normalized
    : fallback;
}

function normalizeMaxTokensField(value: unknown, fallback: LlmMaxTokensField): LlmMaxTokensField {
  return value === "max_completion_tokens" || value === "max_tokens" ? value : fallback;
}

function normalizeReasoning(value: unknown, fallback: LlmReasoning): LlmReasoning {
  return value === "provider-default" ||
    value === "none" ||
    value === "minimal" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh"
    ? value
    : fallback;
}

function defaultEndpointPath(protocol: LlmProviderProtocol): string {
  if (protocol === "anthropic") {
    return "messages";
  }
  if (protocol === "gemini") {
    return "models/{model}:generateContent";
  }
  return "chat/completions";
}

function defaultApiKeyHeader(placement: LlmApiKeyPlacement): string {
  return placement === "bearer" ? "authorization" : "x-api-key";
}

function defaultApiKeyPrefix(placement: LlmApiKeyPlacement, fallback: string): string {
  return placement === "bearer" ? "Bearer " : fallback;
}

function normalizeCustomHeadersText(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (isRecord(value)) {
    return Object.entries(value)
      .map(([name, headerValue]) => `${name}: ${String(headerValue)}`)
      .join("\n");
  }
  return "";
}

function cleanProfileId(value: unknown): string {
  return stringValue(value)
    .replace(/[^a-zA-Z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function uniqueProfileId(requestedId: string, ids: Set<string>): string {
  const baseId = requestedId || "llm-profile";
  if (!ids.has(baseId)) {
    return baseId;
  }
  let suffix = 2;
  while (ids.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-${suffix}`;
}

function normalizeComparableUrl(value: string): string {
  return value.trim().replace(/\/+$/, "").toLocaleLowerCase("en-US");
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numeric) ? Math.min(max, Math.max(min, numeric)) : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function rawStringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringValue(value: unknown): string {
  return rawStringValue(value).trim();
}

function stringField(record: Record<string, unknown>, key: string, fallback: string): string {
  return typeof record[key] === "string" ? String(record[key]).trim() : fallback;
}

function isHttpToken(value: string): boolean {
  return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value);
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values));
}
