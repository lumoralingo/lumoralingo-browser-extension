import {
  CONFIG_SCHEMA_VERSION,
  DEFAULT_INLINE_GLOSS_SOURCE,
  EXTENSION_CONFIG_STORAGE_KEYS,
  createConfigMigrationPlan,
  extensionConfigDefaultsForMode,
  normalizeExtensionConfig,
  normalizeInlineGlossSource
} from "../extension-config.js";
import { isLlmProfileReady, resolveActiveLlmProfile } from "../llm-provider-config.js";
import { extensionLocaleDefaults } from "../i18n.js";

const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};
export const CONFIG_MODE = ["test", "dev", "prod"].includes(BUILD_CONFIG.mode)
  ? BUILD_CONFIG.mode
  : "prod";
const LOCALE_DEFAULTS = extensionLocaleDefaults();
const SHARED_CONFIG_DEFAULTS = extensionConfigDefaultsForMode(CONFIG_MODE, LOCALE_DEFAULTS);

const DEFAULT_CONFIG = {
  ...(CONFIG_MODE === "test" ? {
    backendBaseUrl: "http://127.0.0.1:5123/v1",
    authToken: BUILD_CONFIG.authTokenDefault ?? "",
    authRefreshToken: BUILD_CONFIG.authRefreshTokenDefault ?? ""
  } : {}),
  lumoraBackendOrigin: "",
  lumoraSession: null,
  lumoraHighlightCacheV2: null,
  enabledDictionaryProviderIds: ["free-dictionary-api"],
  enabledTranslationProviderIds: [],
  customHttpProviderConfig: "",
  targetLanguage: "zh-Hans",
  myMemoryEmail: "",
  googleTranslateApiKey: "",
  microsoftTranslatorApiKey: "",
  microsoftTranslatorRegion: "",
  deepLApiKey: "",
  deepLApiBaseUrl: "https://api-free.deepl.com/v2/translate",
  deepLXBaseUrl: "http://127.0.0.1:1188",
  deepLXApiKey: "",
  accountExplanationsEnabled: true,
  llmEnabled: false,
  llmProviderType: "openai-compatible",
  llmBaseUrl: "https://api.openai.com/v1",
  llmApiKey: "",
  llmModel: "gpt-4.1-mini",
  llmPrompt: "",
  llmTimeoutMs: 5_000,
  llmProfiles: [],
  activeLlmProfileId: "",
  inlineGlossSource: DEFAULT_INLINE_GLOSS_SOURCE,
  sendContext: true,
  lookupPopupTheme: "light",
  ...SHARED_CONFIG_DEFAULTS,
  diagnosticsEnabled: Boolean(BUILD_CONFIG.diagnosticsEnabledDefault),
  runtimeDiagnosticsEnabled: false,
  lookupTimeoutMs: 5000
};
const CONFIG_STORAGE_KEYS = Array.from(
  new Set([...Object.keys(DEFAULT_CONFIG), ...EXTENSION_CONFIG_STORAGE_KEYS])
);

let configReadyPromise = null;

export { CONFIG_SCHEMA_VERSION };

export function ensureConfigReady() {
  if (!configReadyPromise) {
    configReadyPromise = migrateThenFillConfigDefaults();
  }
  return configReadyPromise;
}

async function migrateThenFillConfigDefaults() {
  const rawStored = await chrome.storage.local.get(null);
  const migrationPlan = createConfigMigrationPlan(rawStored, CONFIG_MODE, LOCALE_DEFAULTS);
  const projected = { ...rawStored };

  for (const phase of ["migration", "defaults"]) {
    if (phase === "defaults" && rawStored.inlineGlossSource == null) {
      // Preserve a working legacy custom opt-in. Save the source before defaulting the flag,
      // so a worker restart can't mistake a newly enabled preference for a legacy custom opt-in.
      const legacyCustom = rawStored.inlineGlossEnabled === true && isLlmProfileReady(resolveActiveLlmProfile(rawStored));
      const inlineGlossSource = legacyCustom ? "custom" : DEFAULT_INLINE_GLOSS_SOURCE;
      await chrome.storage.local.set({ inlineGlossSource });
      projected.inlineGlossSource = inlineGlossSource;
    }
    for (const step of migrationPlan.steps) {
      if (step.phase !== phase || Object.keys(step.values).length === 0) {
        continue;
      }
      await chrome.storage.local.set(step.values);
      Object.assign(projected, step.values);
    }
  }

  const missingDefaults = {};
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    if (projected[key] === undefined) {
      missingDefaults[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  if (Object.keys(missingDefaults).length > 0) {
    await chrome.storage.local.set(missingDefaults);
  }
}

export async function getConfig() {
  await ensureConfigReady();
  const stored = await chrome.storage.local.get(CONFIG_STORAGE_KEYS);
  return {
    ...DEFAULT_CONFIG,
    ...stored,
    ...normalizeExtensionConfig(stored, CONFIG_MODE, LOCALE_DEFAULTS),
    diagnosticsEnabled: CONFIG_MODE === "prod" ? false : Boolean(
      stored.diagnosticsEnabled ?? DEFAULT_CONFIG.diagnosticsEnabled
    ),
    runtimeDiagnosticsEnabled: CONFIG_MODE === "prod"
      ? false
      : stored.runtimeDiagnosticsEnabled === true
  };
}

export function publicConfig(config) {
  const activeLlmProfile = resolveActiveLlmProfile(config);
  return {
    configSchemaVersion: Number(config.configSchemaVersion),
    uiLocale: config.uiLocale,
    explanationLocale: config.explanationLocale,
    lumoraBackendOrigin: config.lumoraBackendOrigin ?? "",
    lumoraSignedIn: Boolean(config.lumoraSession?.userId),
    lumoraSessionVersion: String(config.lumoraSession?.sessionVersion ?? ""),
    enabledDictionaryProviderIds: arrayOfStrings(config.enabledDictionaryProviderIds),
    enabledTranslationProviderIds: arrayOfStrings(config.enabledTranslationProviderIds),
    targetLanguage: config.targetLanguage,
    accountExplanationsEnabled: config.accountExplanationsEnabled !== false,
    llmEnabled: Boolean(config.llmEnabled),
    inlineGlossEnabled: Boolean(config.inlineGlossEnabled),
    inlineGlossSource: normalizeInlineGlossSource(config.inlineGlossSource),
    activeLlmProfileId: activeLlmProfile.id,
    activeLlmProfileRevision: llmProfileRevision(activeLlmProfile),
    activeLlmProfileName: activeLlmProfile.name,
    llmProviderType: activeLlmProfile.protocol,
    llmBaseUrl: activeLlmProfile.baseUrl,
    llmModel: activeLlmProfile.model,
    lookupTimeoutMs: Number(config.lookupTimeoutMs),
    sendContext: Boolean(config.sendContext),
    lookupPopupTheme: config.lookupPopupTheme === "dark" ? "dark" : "light",
    diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
    runtimeDiagnosticsEnabled: Boolean(config.runtimeDiagnosticsEnabled),
    youtubeCaptionsEnabled: Boolean(config.youtubeCaptionsEnabled),
    youtubeCaptionHistoryCount: config.youtubeCaptionHistoryCount,
    youtubePlaybackTrackingEnabled: Boolean(config.youtubePlaybackTrackingEnabled),
    globalAccessNeedsReconfirmation: Boolean(config.globalAccessNeedsReconfirmation),
    ...(Number.isSafeInteger(config.userConfirmedEnableAllSitesAt) && config.userConfirmedEnableAllSitesAt > 0
      ? { userConfirmedEnableAllSitesAt: Number(config.userConfirmedEnableAllSitesAt) }
      : {}),
    enableLocalhostByDefault: Boolean(config.enableLocalhostByDefault),
    enableAllSites: Boolean(config.enableAllSites),
    siteAllowlist: Array.isArray(config.siteAllowlist) ? config.siteAllowlist : [],
    siteBlocklist: Array.isArray(config.siteBlocklist) ? config.siteBlocklist : []
  };
}

function arrayOfStrings(value) {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

function llmProfileRevision(profile) {
  const value = JSON.stringify({
    id: profile.id,
    protocol: profile.protocol,
    presetId: profile.presetId,
    baseUrl: profile.baseUrl,
    endpointPath: profile.endpointPath,
    model: profile.model,
    timeoutMs: profile.timeoutMs,
    temperature: profile.temperature,
    maxTokens: profile.maxTokens,
    maxTokensField: profile.maxTokensField,
    reasoning: profile.reasoning,
    prompt: profile.prompt,
    customHeaders: profile.customHeaders
  });
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
