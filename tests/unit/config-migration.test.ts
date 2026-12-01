import { describe, expect, test } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  applyConfigMigrationPlan,
  createConfigMigrationPlan,
  extensionConfigDefaultsForMode,
  lookupExplanationFlagsForSource,
  normalizeExtensionConfig,
  normalizeSchemaVersion,
  resolveLookupExplanationSource
} from "../../packages/extension-config/src/index.js";

describe("lookup explanation source", () => {
  test.each([
    [{}, "account"],
    [{ accountExplanationsEnabled: true, llmEnabled: false }, "account"],
    [{ accountExplanationsEnabled: false, llmEnabled: false }, "off"],
    [{ accountExplanationsEnabled: false, llmEnabled: true }, "custom"],
    [{ accountExplanationsEnabled: true, llmEnabled: true }, "custom"]
  ] as const)("preserves the effective source for stored flags %j", (stored, source) => {
    expect(resolveLookupExplanationSource(stored)).toBe(source);
  });

  test.each([
    ["account", true, false],
    ["custom", false, true],
    ["off", false, false],
    ["", false, false]
  ] as const)("stores mutually exclusive flags for %j", (source, accountExplanationsEnabled, llmEnabled) => {
    const flags = lookupExplanationFlagsForSource(source);
    expect(flags).toEqual({ accountExplanationsEnabled, llmEnabled });
    expect(resolveLookupExplanationSource(flags)).toBe(source || "off");
  });
});

describe("extension config schema v5", () => {
  test("defaults caption history to two entries and fills the setting for existing installs", () => {
    for (const mode of ["prod", "dev", "test"] as const) {
      expect(extensionConfigDefaultsForMode(mode).youtubeCaptionHistoryCount).toBe(2);
    }
    const { youtubeCaptionHistoryCount, ...stored } = extensionConfigDefaultsForMode("prod");
    expect(youtubeCaptionHistoryCount).toBe(2);
    expect(createConfigMigrationPlan(stored, "prod").steps).toEqual([
      { phase: "defaults", values: { youtubeCaptionHistoryCount: 2 } }
    ]);
    expect(normalizeExtensionConfig(stored, "prod").youtubeCaptionHistoryCount).toBe(2);
  });

  test.each([0, 1, 2, 5, 20])("preserves a caption history count of %s", (count) => {
    const stored = { ...extensionConfigDefaultsForMode("prod"), youtubeCaptionHistoryCount: count };
    expect(createConfigMigrationPlan(stored, "prod").steps).toEqual([]);
    expect(normalizeExtensionConfig(stored, "prod").youtubeCaptionHistoryCount).toBe(count);
  });

  test.each([undefined, null, "3", -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "falls back to two captions for an invalid history count of %s",
    (count) => {
      expect(normalizeExtensionConfig({ youtubeCaptionHistoryCount: count }, "prod").youtubeCaptionHistoryCount).toBe(2);
    }
  );

  test.each(["prod", "dev", "test"] as const)("uses safe defaults in %s mode", (mode) => {
    expect(extensionConfigDefaultsForMode(mode)).toMatchObject({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      uiLocale: "en-US",
      explanationLocale: "en-US",
      inlineGlossEnabled: true,
      enableAllSites: false,
      enableLocalhostByDefault: mode === "dev",
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true
    });
  });

  test("enables site and YouTube caption highlighting on a fresh production install", () => {
    const stored = {};
    const initialized = applyConfigMigrationPlan(stored, createConfigMigrationPlan(stored, "prod"));
    const expected = {
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      enableAllSites: true,
      youtubeCaptionsEnabled: true,
      enableLocalhostByDefault: false,
      globalAccessNeedsReconfirmation: false
    };

    expect(initialized).toMatchObject(expected);
    expect(initialized).not.toHaveProperty("userConfirmedEnableAllSitesAt");
    expect(normalizeExtensionConfig(stored, "prod")).toMatchObject(expected);
    expect(createConfigMigrationPlan(initialized, "prod").steps).toEqual([]);
  });

  test.each([{}, { enableAllSites: false, youtubeCaptionsEnabled: false }])(
    "does not enable highlighting for an existing production install with settings %j",
    (settings) => {
      const stored = {
        configSchemaVersion: CONFIG_SCHEMA_VERSION,
        siteBlocklist: ["blocked.example"],
        youtubePlaybackTrackingEnabled: false,
        ...settings
      };
      expect(normalizeExtensionConfig(stored, "prod")).toMatchObject({
        enableAllSites: false,
        youtubeCaptionsEnabled: false,
        siteBlocklist: ["blocked.example"],
        youtubePlaybackTrackingEnabled: false
      });
    }
  );

  test("normalizes missing and invalid schema versions to zero", () => {
    expect(normalizeSchemaVersion(undefined)).toBe(0);
    expect(normalizeSchemaVersion(null)).toBe(0);
    expect(normalizeSchemaVersion("2")).toBe(0);
    expect(normalizeSchemaVersion(-1)).toBe(0);
    expect(normalizeSchemaVersion(1.5)).toBe(0);
    expect(normalizeSchemaVersion(2)).toBe(2);
    expect(normalizeSchemaVersion(3)).toBe(3);
    expect(normalizeSchemaVersion(4)).toBe(4);
    expect(normalizeSchemaVersion(5)).toBe(5);
  });

  test("safely migrates pre-v2 production access before filling defaults", () => {
    const stored = {
      enableAllSites: true,
      youtubeCaptionsEnabled: true,
      siteAllowlist: ["learning.example"],
      siteBlocklist: ["blocked.example"],
      providerId: "backend",
      importedWordList: ["resilient"]
    };
    const plan = createConfigMigrationPlan(stored, "prod");

    expect(plan).toMatchObject({
      currentSchemaVersion: 0,
      targetSchemaVersion: CONFIG_SCHEMA_VERSION,
      steps: [
        {
          phase: "migration",
          values: {
            enableAllSites: false,
            youtubeCaptionsEnabled: false,
            youtubePlaybackTrackingEnabled: true,
            globalAccessNeedsReconfirmation: true,
            configSchemaVersion: CONFIG_SCHEMA_VERSION
          }
        },
        {
          phase: "defaults",
          values: {
            uiLocale: "en-US",
            explanationLocale: "en-US",
            inlineGlossEnabled: true,
            enableLocalhostByDefault: false
          }
        }
      ]
    });

    const migrated = applyConfigMigrationPlan(stored, plan);
    expect(migrated).toMatchObject({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      uiLocale: "en-US",
      explanationLocale: "en-US",
      inlineGlossEnabled: true,
      enableAllSites: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      globalAccessNeedsReconfirmation: true,
      siteAllowlist: ["learning.example"],
      siteBlocklist: ["blocked.example"],
      providerId: "backend",
      importedWordList: ["resilient"]
    });
    expect(stored.enableAllSites).toBe(true);
    expect(createConfigMigrationPlan(migrated, "prod").steps).toEqual([]);
  });

  test("keeps non-production legacy choices while applying safe fresh defaults", () => {
    const stored = { enableAllSites: true, siteAllowlist: ["dev.example"] };
    const migratedDev = applyConfigMigrationPlan(stored, createConfigMigrationPlan(stored, "dev"));
    expect(migratedDev).toMatchObject({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      uiLocale: "en-US",
      explanationLocale: "en-US",
      inlineGlossEnabled: true,
      enableAllSites: true,
      enableLocalhostByDefault: true,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      siteAllowlist: ["dev.example"]
    });

    expect(normalizeExtensionConfig({}, "test")).toEqual({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      uiLocale: "en-US",
      explanationLocale: "en-US",
      inlineGlossEnabled: true,
      youtubeCaptionHistoryCount: 2,
      enableAllSites: false,
      enableLocalhostByDefault: false,
      siteAllowlist: [],
      siteBlocklist: [],
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      globalAccessNeedsReconfirmation: false
    });
  });

  test("upgrades v2 through v5 without rerunning the v2 production reset", () => {
    const stored = {
      configSchemaVersion: 2,
      enableAllSites: true,
      enableLocalhostByDefault: false,
      siteAllowlist: [],
      siteBlocklist: [],
      youtubeCaptionsEnabled: true,
      globalAccessNeedsReconfirmation: false,
      userConfirmedEnableAllSitesAt: 1234
    };

    expect(applyConfigMigrationPlan(stored, createConfigMigrationPlan(stored, "prod"))).toEqual({
      ...stored,
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      youtubePlaybackTrackingEnabled: true,
      uiLocale: "en-US",
      explanationLocale: "en-US",
      inlineGlossEnabled: true,
      youtubeCaptionHistoryCount: 2
    });

    for (const explicitChoice of [false, true]) {
      const storedWithExplicitChoice = {
        ...stored,
        youtubePlaybackTrackingEnabled: explicitChoice
      };
      expect(
        applyConfigMigrationPlan(storedWithExplicitChoice, createConfigMigrationPlan(storedWithExplicitChoice, "prod"))
      ).toEqual({
        ...storedWithExplicitChoice,
        configSchemaVersion: CONFIG_SCHEMA_VERSION,
        uiLocale: "en-US",
        explanationLocale: "en-US",
        inlineGlossEnabled: true,
        youtubeCaptionHistoryCount: 2
      });
    }
  });

  test("upgrades v3 while preserving its explicit playback choice", () => {
    const stored = {
      ...extensionConfigDefaultsForMode("prod"),
      configSchemaVersion: 3,
      youtubePlaybackTrackingEnabled: false
    };

    const plan = createConfigMigrationPlan(stored, "prod");
    expect(plan.steps).toEqual([
      {
        phase: "migration",
        values: { configSchemaVersion: CONFIG_SCHEMA_VERSION }
      }
    ]);
    expect(normalizeExtensionConfig(stored, "prod").youtubePlaybackTrackingEnabled).toBe(false);
  });

  test("enables the missing inline gloss preference when upgrading v4", () => {
    const stored = {
      configSchemaVersion: 4,
      uiLocale: "en-US",
      explanationLocale: "en-US",
      enableAllSites: false,
      enableLocalhostByDefault: false,
      siteAllowlist: [],
      siteBlocklist: [],
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: false,
      globalAccessNeedsReconfirmation: false
    };

    const migrated = applyConfigMigrationPlan(stored, createConfigMigrationPlan(stored, "prod"));
    expect(migrated).toMatchObject({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      inlineGlossEnabled: true,
      youtubePlaybackTrackingEnabled: false
    });
  });

  test.each([false, true])("preserves a saved inline gloss choice of %s", (inlineGlossEnabled) => {
    const stored = { ...extensionConfigDefaultsForMode("prod"), inlineGlossEnabled };

    expect(createConfigMigrationPlan(stored, "prod").steps).toEqual([]);
    expect(normalizeExtensionConfig(stored, "prod").inlineGlossEnabled).toBe(inlineGlossEnabled);
  });

  test("does not default on a custom source without a saved hover preference", () => {
    const stored = { inlineGlossSource: "custom" };
    const migrated = applyConfigMigrationPlan(stored, createConfigMigrationPlan(stored, "prod"));
    expect(migrated).toMatchObject({ inlineGlossSource: "custom", inlineGlossEnabled: false });
    expect(normalizeExtensionConfig(stored, "prod").inlineGlossEnabled).toBe(false);
  });

  test("persists system-derived locales once and keeps the two preferences independent", () => {
    const localeDefaults = {
      uiLocale: "zh-CN",
      explanationLocale: "zh-CN"
    } as const;
    const firstPlan = createConfigMigrationPlan({}, "prod", localeDefaults);
    const firstStored = applyConfigMigrationPlan({}, firstPlan);

    expect(firstStored).toMatchObject(localeDefaults);
    expect(
      normalizeExtensionConfig(firstStored, "prod", {
        uiLocale: "en-US",
        explanationLocale: "en-US"
      })
    ).toMatchObject(localeDefaults);

    expect(
      normalizeExtensionConfig(
        {
          ...firstStored,
          uiLocale: "en-US",
          explanationLocale: "zh-CN"
        },
        "prod",
        localeDefaults
      )
    ).toMatchObject({
      uiLocale: "en-US",
      explanationLocale: "zh-CN"
    });
  });

  test("preserves supported locales and normalizes invalid values independently", () => {
    expect(
      normalizeExtensionConfig(
        {
          configSchemaVersion: CONFIG_SCHEMA_VERSION,
          uiLocale: "ar-SA",
          explanationLocale: "th-TH"
        },
        "prod"
      )
    ).toMatchObject({
      uiLocale: "ar-SA",
      explanationLocale: "th-TH"
    });

    const normalized = normalizeExtensionConfig(
      {
        configSchemaVersion: CONFIG_SCHEMA_VERSION,
        uiLocale: "en-GB",
        explanationLocale: "invalid"
      },
      "prod",
      {
        uiLocale: "zh-CN",
        explanationLocale: "en-US"
      }
    );

    expect(normalized.uiLocale).toBe("zh-CN");
    expect(normalized.explanationLocale).toBe("en-US");
  });

  test("normalizes config values without retaining mutable storage arrays", () => {
    const siteAllowlist = [" learning.example ", "learning.example", "", 12];
    const normalized = normalizeExtensionConfig(
      {
        configSchemaVersion: CONFIG_SCHEMA_VERSION,
        uiLocale: "zh-CN",
        explanationLocale: "en-US",
        inlineGlossEnabled: "yes",
        enableAllSites: "yes",
        enableLocalhostByDefault: true,
        siteAllowlist,
        siteBlocklist: null,
        youtubeCaptionsEnabled: true,
        youtubePlaybackTrackingEnabled: true,
        globalAccessNeedsReconfirmation: false,
        userConfirmedEnableAllSitesAt: 1234
      },
      "prod"
    );

    expect(normalized).toEqual({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      uiLocale: "zh-CN",
      explanationLocale: "en-US",
      inlineGlossEnabled: false,
      enableAllSites: false,
      enableLocalhostByDefault: true,
      siteAllowlist: ["learning.example"],
      siteBlocklist: [],
      youtubeCaptionsEnabled: true,
      youtubeCaptionHistoryCount: 2,
      youtubePlaybackTrackingEnabled: true,
      globalAccessNeedsReconfirmation: false,
      userConfirmedEnableAllSitesAt: 1234
    });
    expect(normalized.siteAllowlist).not.toBe(siteAllowlist);
  });
});
