import { describe, expect, test } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  applyConfigMigrationPlan,
  createConfigMigrationPlan,
  extensionConfigDefaultsForMode,
  normalizeExtensionConfig,
  normalizeSchemaVersion
} from "../../packages/extension-config/src/index.js";

describe("extension config schema v2", () => {
  test("uses safe per-mode site and YouTube defaults", () => {
    expect(extensionConfigDefaultsForMode("prod")).toMatchObject({
      configSchemaVersion: CONFIG_SCHEMA_VERSION,
      enableAllSites: false,
      enableLocalhostByDefault: false,
      youtubeCaptionsEnabled: false
    });
    expect(extensionConfigDefaultsForMode("dev")).toMatchObject({
      enableAllSites: false,
      enableLocalhostByDefault: true,
      youtubeCaptionsEnabled: false
    });
    expect(extensionConfigDefaultsForMode("test")).toMatchObject({
      enableAllSites: false,
      enableLocalhostByDefault: false,
      youtubeCaptionsEnabled: false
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
      targetSchemaVersion: 2,
      steps: [
        {
          phase: "migration",
          values: {
            enableAllSites: false,
            youtubeCaptionsEnabled: false,
            globalAccessNeedsReconfirmation: true,
            configSchemaVersion: 2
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
      configSchemaVersion: 2,
      enableAllSites: false,
      youtubeCaptionsEnabled: false,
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
      configSchemaVersion: 2,
      enableAllSites: true,
      enableLocalhostByDefault: true,
      youtubeCaptionsEnabled: false,
      siteAllowlist: ["dev.example"]
    });

    expect(normalizeExtensionConfig({}, "test")).toEqual({
      configSchemaVersion: 2,
      enableAllSites: false,
      enableLocalhostByDefault: false,
      siteAllowlist: [],
      siteBlocklist: [],
      youtubeCaptionsEnabled: false,
      globalAccessNeedsReconfirmation: false
    });
  });

  test("normalizes config values without retaining mutable storage arrays", () => {
    const siteAllowlist = [" learning.example ", "learning.example", "", 12];
    const normalized = normalizeExtensionConfig(
      {
        configSchemaVersion: 2,
        enableAllSites: "yes",
        enableLocalhostByDefault: true,
        siteAllowlist,
        siteBlocklist: null,
        youtubeCaptionsEnabled: true,
        globalAccessNeedsReconfirmation: false,
        userConfirmedEnableAllSitesAt: 1234
      },
      "prod"
    );

    expect(normalized).toEqual({
      configSchemaVersion: 2,
      enableAllSites: false,
      enableLocalhostByDefault: true,
      siteAllowlist: ["learning.example"],
      siteBlocklist: [],
      youtubeCaptionsEnabled: true,
      globalAccessNeedsReconfirmation: false,
      userConfirmedEnableAllSitesAt: 1234
    });
    expect(normalized.siteAllowlist).not.toBe(siteAllowlist);
  });
});
