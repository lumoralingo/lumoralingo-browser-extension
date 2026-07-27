import { describe, expect, test } from "vitest";
import {
  formatRuntimeDiagnosticInspection,
  inspectRuntimeDiagnosticBundle,
  validateRuntimeDiagnosticBundle
} from "../../tools/inspect-runtime-diagnostics.js";

function validBundle() {
  return {
    schemaVersion: 1,
    kind: "lumoralingo-runtime-diagnostics",
    exportedAt: "2026-04-01T12:00:00.000Z",
    privacy: {
      redacted: true,
      containsPageText: false,
      containsUrls: false,
      containsTitles: false,
      containsCredentials: false,
      containsAccountIdentity: false,
      containsMediaIdentity: false
    },
    build: { mode: "dev", id: "dev-build", extensionVersion: "1.2.3" },
    capture: {
      id: "capture-a",
      recordingEnabled: true,
      eventCount: 3,
      droppedEventCount: 4,
      maxEventCount: 2500,
      maxBytes: 1_500_000,
      retentionHours: 24
    },
    configuration: {
      signedIn: true,
      runtimeDiagnosticsEnabled: true,
      dictionaryProviderCount: 2
    },
    events: [
      {
        sequence: 1,
        timestamp: "2026-04-01T11:59:58.000Z",
        source: "service-worker",
        category: "lookup",
        event: "message-start",
        level: "info",
        context: {}
      },
      {
        sequence: 2,
        timestamp: "2026-04-01T11:59:59.000Z",
        source: "content-script",
        category: "diagnostics",
        event: "user-incident-marker",
        level: "warning",
        context: { reasonCode: "user-reported-incident" }
      },
      {
        sequence: 3,
        timestamp: "2026-04-01T12:00:00.000Z",
        source: "service-worker",
        category: "provider",
        event: "provider-result",
        level: "error",
        context: { statusCode: "network-error" }
      }
    ],
    liveSnapshots: []
  };
}

describe("runtime diagnostic bundle inspector", () => {
  test("validates and summarizes a redacted export", () => {
    const inspection = inspectRuntimeDiagnosticBundle(validBundle());
    expect(inspection.validationErrors).toEqual([]);
    expect(inspection).toMatchObject({
      build: "dev-build",
      eventCount: 3,
      droppedEventCount: 4,
      categoryCounts: {
        diagnostics: 1,
        lookup: 1,
        provider: 1
      }
    });
    expect(inspection.incidentMarkers).toHaveLength(1);
    expect(inspection.warningAndErrorTail).toHaveLength(2);
    const formatted = formatRuntimeDiagnosticInspection(inspection);
    expect(formatted).toContain("Incident markers: 1");
    expect(formatted).toContain("provider.provider-result (network-error)");
    expect(formatted).toContain("Validation: passed");
  });

  test("rejects credentials, URLs, page text fields, and false privacy claims", () => {
    const bundle = validBundle();
    bundle.privacy.containsCredentials = true;
    Object.assign(bundle.configuration, {
      authToken: "secret-token-value",
      pageUrl: "https://private.example/path",
      captionText: "private caption"
    });
    const errors = validateRuntimeDiagnosticBundle(bundle);
    expect(errors).toEqual(expect.arrayContaining([
      "Privacy flag containsCredentials must be false.",
      "Forbidden key at $.configuration.authToken.",
      "Forbidden key at $.configuration.pageUrl.",
      "Forbidden key at $.configuration.captionText."
    ]));
    expect(errors.some((error) => error.includes("Potential sensitive value"))).toBe(true);
  });
});
