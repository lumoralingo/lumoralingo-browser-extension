import { describe, expect, test } from "vitest";
import {
  RUNTIME_DIAGNOSTIC_EXPORT_KIND,
  RUNTIME_DIAGNOSTIC_STORAGE_KEY,
  createRuntimeDiagnosticJournal,
  diagnosticMessageCategory,
  diagnosticLearningContext,
  diagnosticResponseContext,
  isAllowedDiagnosticContentSender,
  runtimeDiagnosticSenderContext,
  sanitizeLiveSnapshot,
  sanitizeRuntimeDiagnosticEvent
} from "../../apps/extension/src/background/diagnostics/runtime-diagnostics.js";

class MemoryStorage {
  values: Record<string, unknown> = {};

  async get(key: string) {
    return { [key]: this.values[key] };
  }

  async set(values: Record<string, unknown>) {
    Object.assign(this.values, structuredClone(values));
  }
}

describe("runtime diagnostic journal", () => {
  test("persists bounded redacted events for development builds", async () => {
    const storage = new MemoryStorage();
    let now = Date.parse("2026-04-01T12:00:00.000Z");
    const journal = createRuntimeDiagnosticJournal({
      storage,
      buildConfig: { mode: "dev", buildId: "dev-build-a" },
      extensionVersion: "1.2.3",
      recordingEnabled: true,
      eventLimit: 2,
      now: () => now,
      createId: () => "capture-a"
    });

    await journal.record({
      source: "content-script",
      category: "lookup",
      event: "transport-start",
      context: {
        operationId: "operation-private-value",
        requestId: "request-private-value",
        providerId: "deepl",
        isTrusted: true,
        durationMs: 12.34567,
        word: "private-word",
        context: "private sentence",
        pageUrl: "https://example.com/private",
        authorization: "Bearer secret-token",
        apiKey: "secret-api-key"
      }
    });
    now += 1000;
    await journal.record({
      source: "service-worker",
      category: "learning",
      event: "message-complete",
      context: {
        messageType: "OWH_MARK_KNOWN",
        operationId: "operation-private-value",
        requestId: "request-private-value",
        ok: true
      }
    });
    now += 1000;
    await journal.record({
      source: "service-worker",
      category: "youtube-activity",
      event: "message-complete",
      context: { messageType: "OWH_RECORD_YOUTUBE_ACTIVITY", ok: false, statusCode: "stale_session" }
    });

    const result = await journal.exportBundle({
      configuration: {
        diagnosticsEnabled: true,
        signedIn: true,
        inlineGlossEnabled: true,
        allowlistCount: 2,
        lumoraBackendOrigin: "https://private.example",
        authToken: "secret-token"
      }
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected diagnostics export");
    expect(result.bundle.kind).toBe(RUNTIME_DIAGNOSTIC_EXPORT_KIND);
    expect(result.bundle.capture).toMatchObject({
      id: "capture-a",
      eventCount: 2,
      droppedEventCount: 1
    });
    expect(result.bundle.configuration).toMatchObject({
      diagnosticsEnabled: true,
      signedIn: true,
      inlineGlossEnabled: true,
      allowlistCount: 2
    });
    expect(result.bundle.events[1]).toMatchObject({
      sequence: 3,
      category: "youtube-activity",
      event: "message-complete",
      context: {
        messageType: "OWH_RECORD_YOUTUBE_ACTIVITY",
        ok: false,
        statusCode: "stale_session"
      }
    });

    const serialized = JSON.stringify(result.bundle);
    for (const secret of [
      "private-word",
      "private sentence",
      "https://example.com/private",
      "https://private.example",
      "secret-token",
      "secret-api-key",
      "operation-private-value",
      "request-private-value"
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("operationHash");
    expect(serialized).toContain("requestHash");
  });

  test("exports correlated learning checkpoints without copying private log details", async () => {
    const journal = createRuntimeDiagnosticJournal({
      storage: new MemoryStorage(),
      buildConfig: { mode: "test", buildId: "test-learning" },
      recordingEnabled: true
    });
    for (const event of ["mastery:request-start", "mastery:request-complete", "snapshot:refresh-start"]) {
      await journal.record({
        source: "service-worker",
        category: "learning",
        event,
        context: diagnosticLearningContext({
          operationId: "private-operation",
          canonical: "private-phrase",
          termLength: 14,
          revision: "private-revision",
          error: "private-error",
          refreshError: "private-refresh-error",
          opaqueWordbookKey: "private-account",
          mastered: true,
          ok: true,
          stale: false,
          durationMs: 12,
          actualCount: 3
        })
      });
    }
    const result = await journal.exportBundle();
    if (!result.ok) throw new Error("expected diagnostics export");
    expect(result.bundle.events).toHaveLength(3);
    const operationHashes = new Set(result.bundle.events.map((event) => event.context.operationHash));
    expect(operationHashes.size).toBe(1);
    expect(operationHashes.has(undefined)).toBe(false);
    expect(result.bundle.events[0].context).toMatchObject({
      state: "mastered", ok: true, stale: false, revisionPresent: true,
      durationMs: 12, actualCount: 3
    });
    expect(JSON.stringify(result.bundle)).not.toContain("private-");
    expect(JSON.stringify(result.bundle)).not.toContain("termLength");
  });

  test("expires old events and resets the capture when the build changes", async () => {
    const storage = new MemoryStorage();
    let now = Date.parse("2026-04-01T12:00:00.000Z");
    const first = createRuntimeDiagnosticJournal({
      storage,
      buildConfig: { mode: "test", buildId: "test-build-a" },
      extensionVersion: "1",
      recordingEnabled: true,
      retentionMs: 1000,
      now: () => now,
      createId: () => "capture-a"
    });
    await first.record({ source: "service-worker", category: "runtime", event: "worker-start" });

    now += 2000;
    expect(await first.getStatus()).toMatchObject({ eventCount: 0, droppedEventCount: 1 });

    const second = createRuntimeDiagnosticJournal({
      storage,
      buildConfig: { mode: "test", buildId: "test-build-b" },
      extensionVersion: "1",
      recordingEnabled: true,
      now: () => now,
      createId: () => "capture-b"
    });
    expect(await second.getStatus()).toMatchObject({
      buildId: "test-build-b",
      captureId: "capture-b",
      eventCount: 0,
      droppedEventCount: 0
    });
  });

  test("rotates oldest events to stay under the byte limit", async () => {
    const storage = new MemoryStorage();
    let now = Date.parse("2026-04-01T12:00:00.000Z");
    const journal = createRuntimeDiagnosticJournal({
      storage,
      buildConfig: { mode: "dev", buildId: "dev-byte-rotation" },
      extensionVersion: "1",
      recordingEnabled: true,
      eventLimit: 100,
      byteLimit: 700,
      now: () => ++now,
      createId: () => "byte-capture"
    });

    for (let index = 0; index < 20; index += 1) {
      await journal.record({
        source: "service-worker",
        category: "lookup",
        event: `provider-result-${index}`,
        context: {
          providerId: "free-dictionary-api",
          statusCode: "network-error",
          requestId: `request-${index}`
        }
      });
    }
    const status = await journal.getStatus();
    expect(status.eventCount).toBeLessThan(20);
    expect(status.droppedEventCount).toBeGreaterThan(0);
    expect(status.approximateBytes).toBeLessThanOrEqual(700);
  });

  test("defaults recording off and reports all rotation limits", async () => {
    const storage = new MemoryStorage();
    const journal = createRuntimeDiagnosticJournal({
      storage,
      buildConfig: { mode: "dev", buildId: "dev-manual" },
      extensionVersion: "1",
      eventLimit: 10,
      byteLimit: 4096,
      retentionMs: 60_000,
      createId: () => "manual-capture"
    });

    expect(journal.available).toBe(true);
    expect(journal.enabled).toBe(false);
    await expect(journal.record({
      source: "service-worker",
      category: "runtime",
      event: "ignored-until-enabled"
    })).resolves.toEqual({ accepted: 0, enabled: false });
    expect(journal.setRecordingEnabled(true)).toBe(true);
    await journal.record({ source: "service-worker", category: "runtime", event: "captured" });
    expect(await journal.getStatus()).toMatchObject({
      available: true,
      enabled: true,
      eventCount: 1,
      maxEventCount: 10,
      maxBytes: 4096,
      retentionHours: 0
    });
    expect(journal.setRecordingEnabled(false)).toBe(false);
    expect(await journal.getStatus()).toMatchObject({ enabled: false, eventCount: 1 });
  });

  test("is disabled in production and does not write storage", async () => {
    const storage = new MemoryStorage();
    const journal = createRuntimeDiagnosticJournal({
      storage,
      buildConfig: { mode: "prod", buildId: "prod-build" },
      extensionVersion: "1"
    });

    expect(journal.enabled).toBe(false);
    expect(await journal.record({ source: "service-worker", category: "runtime", event: "ignored" }))
      .toEqual({ accepted: 0, enabled: false });
    expect(await journal.getStatus()).toMatchObject({ enabled: false, eventCount: 0 });
    expect(await journal.exportBundle()).toMatchObject({
      ok: false,
      status: "diagnostics-disabled-in-production"
    });
    expect(storage.values).toEqual({});
  });

  test("sanitizes live snapshots using an explicit allowlist", () => {
    const snapshot = sanitizeLiveSnapshot({
      capturedAt: "2026-04-01T12:00:00.000Z",
      buildId: "dev-a",
      extensionVersion: "1",
      contentScriptInstanceId: "content-instance-private",
      pageKind: "youtube",
      topFrame: true,
      configuration: {
        diagnosticsEnabled: true,
        signedIn: true,
        inlineGlossEnabled: true,
        youtubePlaybackTrackingEnabled: true,
        sessionVersion: "private-session-version"
      },
      highlighter: {
        highlightingDisabled: false,
        revisionPresent: true,
        errorPhases: ["initialize"],
        correctness: { expectedCount: 2, actualCount: 1 },
        actualHighlights: [{ text: "private caption" }]
      },
      youtube: {
        source: {
          health: "active",
          sourceSessionId: "private-source-session"
        },
        activity: {
          trackingEnabled: true,
          signedIn: true,
          sessionVersionPresent: true,
          dispatchAttemptCount: 2,
          uploadSuccessCount: 1,
          lastActiveSecondsDelta: null,
          videoId: "private-video-id"
        },
        frame: {
          segmentId: "private-segment",
          textLength: 42,
          matchUnitCount: 3
        }
      },
      pageUrl: "https://www.youtube.com/watch?v=private-video-id",
      title: "private title"
    });

    expect(snapshot).toMatchObject({
      pageKind: "youtube",
      topFrame: true,
      configuration: { inlineGlossEnabled: true },
      highlighter: {
        correctness: { expectedCount: 2, actualCount: 1 }
      },
      youtube: {
        source: { health: "active" },
        activity: {
          trackingEnabled: true,
          sessionVersionPresent: true,
          dispatchAttemptCount: 2,
          uploadSuccessCount: 1
        },
        frame: { textLength: 42, matchUnitCount: 3 }
      }
    });
    expect(snapshot?.youtube.activity).not.toHaveProperty("lastActiveSecondsDelta");
    const serialized = JSON.stringify(snapshot);
    for (const secret of [
      "private caption",
      "private-source-session",
      "private-session-version",
      "private-video-id",
      "private-segment",
      "private title",
      "https://www.youtube.com"
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain("content-instance-private");
  });

  test("classifies message and sender metadata without retaining URLs", () => {
    expect(diagnosticMessageCategory("OWH_RECORD_YOUTUBE_ACTIVITY")).toBe("youtube-activity");
    expect(diagnosticMessageCategory("OWH_MARK_LEARNING")).toBe("learning");
    expect(diagnosticResponseContext({ ok: false, status: "network-error", error: "secret" }))
      .toEqual({ ok: false, statusCode: "network-error", cacheHit: false, stale: false });
    expect(runtimeDiagnosticSenderContext({
      id: "extension-id",
      frameId: 0,
      url: "https://www.youtube.com/watch?v=private"
    }, "extension-id")).toEqual({ pageKind: "youtube", topFrame: true });
    expect(isAllowedDiagnosticContentSender({
      id: "extension-id",
      url: "https://example.com/private"
    }, "extension-id")).toBe(true);
    expect(isAllowedDiagnosticContentSender({
      id: "another-extension",
      url: "https://example.com/private"
    }, "extension-id")).toBe(false);
  });

  test("drops unknown context fields at the event boundary", () => {
    const event = sanitizeRuntimeDiagnosticEvent({
      source: "content-script",
      category: "runtime",
      event: "content-error",
      level: "error",
      context: {
        phase: "initialize",
        ok: false,
        durationMs: null,
        message: "sensitive error containing page text",
        stack: "https://example.com/private.js",
        cookie: "secret-cookie"
      }
    }, { sequence: 7, timestamp: Date.parse("2026-04-01T12:00:00.000Z") });
    expect(event).toEqual({
      sequence: 7,
      timestamp: "2026-04-01T12:00:00.000Z",
      source: "content-script",
      category: "runtime",
      event: "content-error",
      level: "error",
      context: { phase: "initialize", ok: false }
    });
  });
});
