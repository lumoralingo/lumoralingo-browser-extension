export const CONFIG_SCHEMA_VERSION = 5 as const;
export const DEFAULT_YOUTUBE_CAPTION_HISTORY_COUNT = 2;

export type ExtensionConfigMode = "test" | "dev" | "prod";
export type InlineGlossSource = "account" | "custom";
export const DEFAULT_INLINE_GLOSS_SOURCE = "account";

export function normalizeInlineGlossSource(value: unknown): InlineGlossSource {
  return value === "custom" ? "custom" : DEFAULT_INLINE_GLOSS_SOURCE;
}

export type LookupExplanationSource = "account" | "custom" | "off";

// Present the existing lookup flags as one choice without migrating stored settings.
export function resolveLookupExplanationSource(config: {
  accountExplanationsEnabled?: unknown;
  llmEnabled?: unknown;
}): LookupExplanationSource {
  if (config.llmEnabled) return "custom";
  return config.accountExplanationsEnabled === false ? "off" : "account";
}

export function lookupExplanationFlagsForSource(source: unknown) {
  return {
    accountExplanationsEnabled: source === "account",
    llmEnabled: source === "custom"
  };
}

export const SUPPORTED_EXTENSION_LOCALES = [
  "en-US",
  "zh-CN",
  "zh-TW",
  "ja-JP",
  "ko-KR",
  "es-419",
  "pt-BR",
  "fr-FR",
  "de-DE",
  "ru-RU",
  "ar-SA",
  "hi-IN",
  "id-ID",
  "vi-VN",
  "th-TH"
] as const;
export type ExtensionLocale = (typeof SUPPORTED_EXTENSION_LOCALES)[number];

const SUPPORTED_EXTENSION_LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_EXTENSION_LOCALES);

export interface ExtensionLocaleDefaults {
  uiLocale: ExtensionLocale;
  explanationLocale: ExtensionLocale;
}

const FALLBACK_LOCALE_DEFAULTS: Readonly<ExtensionLocaleDefaults> = Object.freeze({
  uiLocale: "en-US",
  explanationLocale: "en-US"
});

export interface ExtensionConfigModeDefaults {
  enableAllSites: boolean;
  enableLocalhostByDefault: boolean;
  youtubeCaptionsEnabled: boolean;
  youtubePlaybackTrackingEnabled: boolean;
}

export interface ExtensionConfig extends ExtensionConfigModeDefaults, ExtensionLocaleDefaults {
  configSchemaVersion: number;
  inlineGlossEnabled: boolean;
  youtubeCaptionHistoryCount: number;
  siteAllowlist: string[];
  siteBlocklist: string[];
  globalAccessNeedsReconfirmation: boolean;
  userConfirmedEnableAllSitesAt?: number;
}

export type ExtensionConfigDefaults = Omit<ExtensionConfig, "userConfirmedEnableAllSitesAt">;

export interface ConfigMigrationStep {
  phase: "migration" | "defaults";
  values: Partial<ExtensionConfig>;
}

export interface ConfigMigrationPlan {
  currentSchemaVersion: number;
  targetSchemaVersion: typeof CONFIG_SCHEMA_VERSION;
  steps: ConfigMigrationStep[];
}

export const EXTENSION_CONFIG_MODE_DEFAULTS: Readonly<
  Record<ExtensionConfigMode, Readonly<ExtensionConfigModeDefaults>>
> = Object.freeze({
  prod: Object.freeze({
    enableAllSites: false,
    enableLocalhostByDefault: false,
    youtubeCaptionsEnabled: false,
    youtubePlaybackTrackingEnabled: true
  }),
  dev: Object.freeze({
    enableAllSites: false,
    enableLocalhostByDefault: true,
    youtubeCaptionsEnabled: false,
    youtubePlaybackTrackingEnabled: true
  }),
  test: Object.freeze({
    enableAllSites: false,
    enableLocalhostByDefault: false,
    youtubeCaptionsEnabled: false,
    youtubePlaybackTrackingEnabled: true
  })
});

export const EXTENSION_CONFIG_STORAGE_KEYS = [
  "configSchemaVersion",
  "uiLocale",
  "explanationLocale",
  "inlineGlossEnabled",
  "enableAllSites",
  "enableLocalhostByDefault",
  "siteAllowlist",
  "siteBlocklist",
  "youtubeCaptionsEnabled",
  "youtubeCaptionHistoryCount",
  "youtubePlaybackTrackingEnabled",
  "globalAccessNeedsReconfirmation",
  "userConfirmedEnableAllSitesAt"
] as const;

export function normalizeSchemaVersion(value: unknown): number {
  return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

export function extensionConfigDefaultsForMode(
  mode: ExtensionConfigMode,
  localeDefaults: Readonly<ExtensionLocaleDefaults> = FALLBACK_LOCALE_DEFAULTS
): ExtensionConfigDefaults {
  const modeDefaults = EXTENSION_CONFIG_MODE_DEFAULTS[mode];
  if (!modeDefaults) {
    throw new Error(`Unsupported extension config mode: ${String(mode)}`);
  }
  return {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    uiLocale: normalizeExtensionLocale(localeDefaults.uiLocale, "en-US"),
    explanationLocale: normalizeExtensionLocale(localeDefaults.explanationLocale, "en-US"),
    inlineGlossEnabled: true,
    youtubeCaptionHistoryCount: DEFAULT_YOUTUBE_CAPTION_HISTORY_COUNT,
    ...modeDefaults,
    siteAllowlist: [],
    siteBlocklist: [],
    globalAccessNeedsReconfirmation: false
  };
}

export function createConfigMigrationPlan(
  stored: Readonly<Record<string, unknown>>,
  mode: ExtensionConfigMode,
  localeDefaults: Readonly<ExtensionLocaleDefaults> = FALLBACK_LOCALE_DEFAULTS
): ConfigMigrationPlan {
  const currentSchemaVersion = normalizeSchemaVersion(stored.configSchemaVersion);
  const migrationValues: Partial<ExtensionConfig> = {};

  if (currentSchemaVersion < 2 && mode === "prod") {
    // Empty storage marks a fresh install. Keep the v2 reset for populated legacy storage.
    const freshInstall = Object.keys(stored).length === 0;
    migrationValues.enableAllSites = freshInstall;
    migrationValues.youtubeCaptionsEnabled = freshInstall;
    migrationValues.globalAccessNeedsReconfirmation = stored.enableAllSites === true;
  }
  if (currentSchemaVersion < 3) {
    // Apply the current default only when this setting has never been stored.
    // An existing explicit true or false choice always wins.
    if (stored.youtubePlaybackTrackingEnabled === undefined) {
      migrationValues.youtubePlaybackTrackingEnabled = true;
    }
  }
  if (currentSchemaVersion < CONFIG_SCHEMA_VERSION) {
    migrationValues.configSchemaVersion = CONFIG_SCHEMA_VERSION;
  }

  const projected: Record<string, unknown> = { ...stored, ...migrationValues };
  const defaultValues: Partial<ExtensionConfig> = {};
  const writableDefaultValues = defaultValues as Record<string, unknown>;
  const defaults = extensionConfigDefaultsForMode(mode, localeDefaults);
  // Choosing a custom source doesn't turn it on if the hover preference is missing.
  if (projected.inlineGlossSource === "custom") defaults.inlineGlossEnabled = false;
  for (const [key, value] of Object.entries(defaults)) {
    if (projected[key] === undefined) {
      writableDefaultValues[key] = cloneConfigValue(value);
    }
  }

  const steps: ConfigMigrationStep[] = [];
  if (Object.keys(migrationValues).length > 0) {
    steps.push({ phase: "migration", values: migrationValues });
  }
  if (Object.keys(defaultValues).length > 0) {
    steps.push({ phase: "defaults", values: defaultValues });
  }

  return {
    currentSchemaVersion,
    targetSchemaVersion: CONFIG_SCHEMA_VERSION,
    steps
  };
}

export function applyConfigMigrationPlan(
  stored: Readonly<Record<string, unknown>>,
  plan: ConfigMigrationPlan
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...stored };
  for (const step of plan.steps) {
    Object.assign(result, step.values);
  }
  return result;
}

export function normalizeExtensionConfig(
  stored: Readonly<Record<string, unknown>>,
  mode: ExtensionConfigMode,
  localeDefaults: Readonly<ExtensionLocaleDefaults> = FALLBACK_LOCALE_DEFAULTS
): ExtensionConfig {
  const defaults = extensionConfigDefaultsForMode(mode, localeDefaults);
  const migrated = applyConfigMigrationPlan(stored, createConfigMigrationPlan(stored, mode, localeDefaults));
  const confirmedAt = normalizeConfirmationTimestamp(migrated.userConfirmedEnableAllSitesAt);
  const normalized: ExtensionConfig = {
    configSchemaVersion: Math.max(CONFIG_SCHEMA_VERSION, normalizeSchemaVersion(migrated.configSchemaVersion)),
    uiLocale: normalizeExtensionLocale(migrated.uiLocale, defaults.uiLocale),
    explanationLocale: normalizeExtensionLocale(migrated.explanationLocale, defaults.explanationLocale),
    inlineGlossEnabled: migrated.inlineGlossEnabled === true,
    enableAllSites: booleanOrDefault(migrated.enableAllSites, defaults.enableAllSites),
    enableLocalhostByDefault: booleanOrDefault(migrated.enableLocalhostByDefault, defaults.enableLocalhostByDefault),
    siteAllowlist: normalizeStringList(migrated.siteAllowlist),
    siteBlocklist: normalizeStringList(migrated.siteBlocklist),
    youtubeCaptionsEnabled: booleanOrDefault(migrated.youtubeCaptionsEnabled, defaults.youtubeCaptionsEnabled),
    youtubeCaptionHistoryCount: normalizeYouTubeCaptionHistoryCount(migrated.youtubeCaptionHistoryCount),
    youtubePlaybackTrackingEnabled: booleanOrDefault(
      migrated.youtubePlaybackTrackingEnabled,
      defaults.youtubePlaybackTrackingEnabled
    ),
    globalAccessNeedsReconfirmation: booleanOrDefault(
      migrated.globalAccessNeedsReconfirmation,
      defaults.globalAccessNeedsReconfirmation
    )
  };

  if (confirmedAt !== undefined) {
    normalized.userConfirmedEnableAllSitesAt = confirmedAt;
  }
  return normalized;
}

export function normalizeExtensionLocale(value: unknown, fallback: ExtensionLocale = "en-US"): ExtensionLocale {
  return typeof value === "string" && SUPPORTED_EXTENSION_LOCALE_SET.has(value) ? (value as ExtensionLocale) : fallback;
}

export function normalizeYouTubeCaptionHistoryCount(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0
    ? Number(value)
    : DEFAULT_YOUTUBE_CAPTION_HISTORY_COUNT;
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const strings = value.filter((item): item is string => typeof item === "string").map((item) => item.trim());
  return [...new Set(strings)].filter(Boolean);
}

function normalizeConfirmationTimestamp(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : undefined;
}

function cloneConfigValue(value: unknown): unknown {
  return Array.isArray(value) ? [...value] : value;
}
