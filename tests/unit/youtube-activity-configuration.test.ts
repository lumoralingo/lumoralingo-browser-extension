import { describe, expect, test, vi } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createConfigurationController } from "../../apps/extension/src/content/state/configuration-controller.js";

describe("YouTube activity content configuration", () => {
  test("updates tracking independently from site highlighting and Caption Live", () => {
    const state = {
      initialized: false,
      siteEnabled: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: false,
      lumoraSignedIn: false,
      lumoraSessionVersion: "",
      sendContext: true,
      lookupPopupTheme: "light",
      diagnosticsEnabled: false,
      opaqueWordbookKey: ""
    };
    const updateTextSourceConfig = vi.fn();
    const controller = createConfigurationController(controllerOptions(state, updateTextSourceConfig));
    const next = controller.configFromPayload({
      config: {
        enableAllSites: false,
        siteAllowlist: [],
        siteBlocklist: [],
        youtubeCaptionsEnabled: false,
        youtubePlaybackTrackingEnabled: true,
        lumoraSignedIn: true,
        lumoraSessionVersion: "session-v1"
      }
    });

    const transition = controller.apply(next, "initialize");

    expect(transition).toMatchObject({
      changed: true,
      siteChanged: false,
      featureChanged: false,
      activityScopeChanged: true
    });
    expect(updateTextSourceConfig).toHaveBeenCalledWith({
      siteEnabled: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      lumoraSignedIn: true,
      lumoraSessionVersion: "session-v1",
      buildMode: "test"
    });
  });

  test("publishes a session-version change even when other settings stay unchanged", () => {
    const state = {
      initialized: true,
      siteEnabled: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: true,
      lumoraSignedIn: true,
      lumoraSessionVersion: "session-v1",
      sendContext: true,
      lookupPopupTheme: "light",
      diagnosticsEnabled: false,
      opaqueWordbookKey: "scope"
    };
    const updateTextSourceConfig = vi.fn();
    const controller = createConfigurationController(controllerOptions(state, updateTextSourceConfig));

    const transition = controller.apply({
      ...state,
      lumoraSessionVersion: "session-v2"
    }, "storage");

    expect(transition.activityScopeChanged).toBe(true);
    expect(updateTextSourceConfig).toHaveBeenCalledWith(expect.objectContaining({
      youtubePlaybackTrackingEnabled: true,
      lumoraSignedIn: true,
      lumoraSessionVersion: "session-v2"
    }));
  });
});

function controllerOptions(state: Record<string, unknown>, updateTextSourceConfig: ReturnType<typeof vi.fn>) {
  return {
    state,
    buildMode: "test",
    location: { hostname: "www.youtube.com", href: "https://www.youtube.com/watch?v=x" },
    arrayOfStrings: (value: unknown) => Array.isArray(value) ? value : [],
    firstBoolean: (...values: unknown[]) => values.find((value) => typeof value === "boolean"),
    firstLookupPopupTheme: (...values: unknown[]) => values.find((value) => value === "dark" || value === "light") ?? "light",
    invalidateMatcherRequests: vi.fn(),
    setDiagnosticsEnabled: vi.fn(),
    refreshActiveLookupPopupTheme: vi.fn(),
    clearPendingLearningMutations: vi.fn(),
    invalidateCaptionInteractions: vi.fn(),
    syncYouTubeRuntimeDiagnostics: vi.fn(),
    updateTextSourceConfig,
    diagnostics: { errors: [], timing: {}, revision: null },
    writeDiagnostics: vi.fn(),
    sendMessage: vi.fn(),
    disableHighlighting: vi.fn(),
    enableHighlighting: vi.fn(),
    clearHighlighterPendingRoots: vi.fn(),
    loadWordbook: vi.fn()
  };
}
