import { describe, expect, test } from "vitest";
import {
  EXTENSION_VERSION,
  inspectProductionPackage,
  type ProductionPackageInput
} from "../../tools/package-extension.js";

const disclosure =
  "Static content_scripts.matches include http://*/* and https://*/*; feature switches do not revoke or remove that access.";

function validInput(): ProductionPackageInput {
  return {
    manifest: {
      manifest_version: 3,
      version: EXTENSION_VERSION,
      host_permissions: ["https://api.dictionaryapi.dev/*"],
      optional_host_permissions: ["http://*/*", "https://*/*"],
      content_scripts: [
        {
          matches: ["http://*/*", "https://*/*"],
          js: ["build-config.js", "core-highlighter.js", "text-source-runtime.js", "content-script.js"]
        }
      ]
    },
    buildConfig: `globalThis.__OWH_BUILD_CONFIG__ = {
      "mode": "prod",
      "diagnosticsEnabledDefault": false,
      "enableLocalhostByDefaultDefault": false,
      "authTokenDefault": ""
    };`,
    files: [
      {
        path: "text-source-runtime.js",
        text: `var TEXT_SOURCE_RUNTIME_VERSION = "${EXTENSION_VERSION}"; globalThis.__OWH_TEXT_SOURCE_RUNTIME__ = { version: TEXT_SOURCE_RUNTIME_VERSION, createTextSourceRuntime() {} };`
      },
      { path: "content-script.js", text: "(() => {})();" },
      { path: "build-config.js", text: "production config" },
      { path: "core-highlighter.js", text: "production highlighter" }
    ],
    prodDefaults: {
      enableAllSites: true,
      youtubeCaptionsEnabled: true,
      youtubePlaybackTrackingEnabled: true
    },
    workspaceVersion: EXTENSION_VERSION,
    benchmarkExtensionVersions: [EXTENSION_VERSION],
    requireBenchmarkVersionEvidence: true,
    readme: disclosure,
    privacy: disclosure
  };
}

describe("production extension package validation", () => {
  test("reports static page access separately from required provider hosts", () => {
    const inspection = inspectProductionPackage(validInput());

    expect(inspection.errors).toEqual([]);
    expect(inspection.access.staticContentScriptMatches).toEqual(["http://*/*", "https://*/*"]);
    expect(inspection.access.requiredProviderHostPermissions).toEqual(["https://api.dictionaryapi.dev/*"]);
    expect(inspection.validation).toMatchObject({
      broadStaticContentScriptAccess: true,
      broadRequiredProviderHostPermissions: false,
      broadAccessDisclosed: true,
      runtimeBundlePresent: true,
      runtimeGlobalPresent: true,
      manifestContentScriptOrderExact: true,
      enableAllSitesDefaultOn: true,
      youtubeCaptionsDefaultOn: true,
      youtubePlaybackTrackingDefaultOn: true,
      manifestVersionCurrent: true,
      runtimeVersionMatchesManifest: true,
      workspaceVersionMatchesManifest: true,
      benchmarkReportVersionMatchesManifest: true,
      productionJavaScriptScanned: true
    });
  });

  test("rejects bridge, fixture, and executable synthetic activation residue", () => {
    const input = validInput();
    input.manifest.content_scripts![0]!.js!.splice(3, 0, "text-source-test-bridge.js");
    input.files.push({ path: "text-source-test-bridge.js", text: "test bridge" });
    input.files.push({
      path: "tests/fixtures/extension/youtube-test-bridge-entry.ts",
      text: "fixture source"
    });
    input.files[0]!.text += `
      globalThis["__OWH_TEXT_" /* split token */ + "SOURCE_TEST_BRIDGE__"] = {};
      const fixtureMarker = "data-owh-" + "youtube-test-fixture";
      if (fixtureMarker) return { activation: "synthetic" + "-test" };
    `;

    const inspection = inspectProductionPackage(input);

    expect(inspection.validation).toMatchObject({
      manifestContentScriptOrderExact: false,
      testBridgeFileAbsent: false,
      testBridgeManifestEntryAbsent: false,
      fixtureSourceAbsent: false,
      fixtureMarkerAbsent: false,
      testBridgeGlobalAbsent: false,
      syntheticActivationBranchAbsent: false
    });
    expect(inspection.errors.join("\n")).toMatch(/test bridge|fixture|synthetic-test/);
  });

  test("rejects invalid production defaults, broad required hosts, and missing disclosure", () => {
    const input = validInput();
    input.prodDefaults = {
      enableAllSites: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: false
    };
    input.manifest.host_permissions = ["https://*/*"];
    input.privacy = "No access details.";

    const inspection = inspectProductionPackage(input);

    expect(inspection.validation).toMatchObject({
      enableAllSitesDefaultOn: false,
      youtubeCaptionsDefaultOn: false,
      youtubePlaybackTrackingDefaultOn: false,
      broadRequiredProviderHostPermissions: true,
      broadAccessDisclosed: false
    });
    expect(inspection.errors).toEqual(
      expect.arrayContaining([
        "production extension config must enable all-sites highlighting on new installs.",
        "production extension config must enable YouTube caption highlighting on new installs.",
        "production extension config must default YouTube playback tracking on.",
        "broad HTTP(S) provider host permissions must not be required."
      ])
    );
  });

  test("requires workspace and runtime versions to match the manifest", () => {
    const input = validInput();
    input.workspaceVersion = "0.1.0";
    input.files[0]!.text = input.files[0]!.text.replace(EXTENSION_VERSION, "0.1.0");

    const inspection = inspectProductionPackage(input);

    expect(inspection.versions).toEqual({
      workspace: "0.1.0",
      manifest: EXTENSION_VERSION,
      runtime: "0.1.0",
      benchmark: [EXTENSION_VERSION]
    });
    expect(inspection.validation).toMatchObject({
      manifestVersionCurrent: true,
      runtimeVersionMatchesManifest: false,
      workspaceVersionMatchesManifest: false
    });
    expect(inspection.errors.join("\n")).toMatch(/runtime version|workspace version/);
  });

  test("rejects benchmark evidence produced by an older extension version", () => {
    const input = validInput();
    input.benchmarkExtensionVersions = ["0.1.0"];

    const inspection = inspectProductionPackage(input);

    expect(inspection.validation.benchmarkReportVersionMatchesManifest).toBe(false);
    expect(inspection.versions.benchmark).toEqual(["0.1.0"]);
    expect(inspection.errors).toContain(
      `benchmark report extension version(s) 0.1.0 must match manifest version ${EXTENSION_VERSION}.`
    );
  });
});
