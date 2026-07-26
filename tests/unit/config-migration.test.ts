import { describe, expect, test } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  applyConfigMigrationPlan,
  createConfigMigrationPlan,
  extensionConfigDefaultsForMode,
  normalizeExtensionConfig,
  normalizeSchemaVersion
} from "../../packages/extension-config/src/index.js";

describe("extension config schema v3", () => {
  test("defaults YouTube playback tracking on in every mode", () => {
    expect(extensionConfigDefaultsForMode("prod")).toMatchObject({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      enableAllSites: false,
      enableLocalhostByDefault: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true
    });
    expect(extensionConfigDefaultsForMode("dev")).toMatchObject({
      enableAllSites: false,
      enableLocalhostByDefault: true,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true
    });
    expect(extensionConfigDefaultsForMode("test")).toMatchObject({
      enableAllSites: false,
      enableLocalhostByDefault: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true
    });
  });

  test("normalizes missing and invalid schema versions to zero", () => {
    expect(normalizeSchemaVersion(undefined)).toBe(0);
    expect(normalizeSchemaVersion(null)).toBe(0);
    expect(normalizeSchemaVersion("2")).toBe(0);
    expect(normalizeSchemaVersion(-1)).toBe(0);
    expect(normalizeSchemaVersion(1.5)).toBe(0);
    expect(normalizeSchemaVersion(2)).toBe(2);
    expect(normalizeSchemaVersion(3)).toBe(3);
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
      targetSchemaVersion: 3,
      steps: [
        {
          phase: "migration",
          values: {
            enableAllSites: false,
            youtubeCaptionsEnabled: false,
            youtubePlaybackTrackingEnabled: true,
            globalAccessNeedsReconfirmation: true,
            configSchemaVersion: 3
          }
        },
        {
          phase: "defaults",
          values: {
            enableLocalhostByDefault: false
          }
        }
      ]
    });

    const migrated = applyConfigMigrationPlan(stored, plan);
    expect(migrated).toMatchObject({
      configSchemaVersion: 3,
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
      configSchemaVersion: 3,
      enableAllSites: true,
      enableLocalhostByDefault: true,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      siteAllowlist: ["dev.example"]
    });

    expect(normalizeExtensionConfig({}, "test")).toEqual({
      configSchemaVersion: 3,
      enableAllSites: false,
      enableLocalhostByDefault: false,
      siteAllowlist: [],
      siteBlocklist: [],
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      globalAccessNeedsReconfirmation: false
    });
  });

  test("upgrades v2 without rerunning the v2 production reset", () => {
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
      configSchemaVersion: 3,
      youtubePlaybackTrackingEnabled: true
    });

    for (const explicitChoice of [false, true]) {
      const storedWithExplicitChoice = {
        ...stored,
        youtubePlaybackTrackingEnabled: explicitChoice
      };
      expect(applyConfigMigrationPlan(
        storedWithExplicitChoice,
        createConfigMigrationPlan(storedWithExplicitChoice, "prod")
      )).toEqual({
        ...storedWithExplicitChoice,
        configSchemaVersion: 3
      });
    }
  });

  test("preserves an existing v3 opt-out", () => {
    const stored = {
      ...extensionConfigDefaultsForMode("prod"),
      youtubePlaybackTrackingEnabled: false
    };

    expect(createConfigMigrationPlan(stored, "prod").steps).toEqual([]);
    expect(normalizeExtensionConfig(stored, "prod").youtubePlaybackTrackingEnabled).toBe(false);
  });

  test("normalizes config values without retaining mutable storage arrays", () => {
    const siteAllowlist = [" learning.example ", "learning.example", "", 12];
    const normalized = normalizeExtensionConfig(
      {
        configSchemaVersion: 3,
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
      configSchemaVersion: 3,
      enableAllSites: false,
      enableLocalhostByDefault: true,
      siteAllowlist: ["learning.example"],
      siteBlocklist: [],
      youtubeCaptionsEnabled: true,
      youtubePlaybackTrackingEnabled: true,
      globalAccessNeedsReconfirmation: false,
      userConfirmedEnableAllSitesAt: 1234
    });
    expect(normalized.siteAllowlist).not.toBe(siteAllowlist);
  });
});
