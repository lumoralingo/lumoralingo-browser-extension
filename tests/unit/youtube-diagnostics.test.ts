import type { Page } from "@playwright/test";
import { describe, expect, test, vi } from "vitest";
import { startBenchSite } from "../../apps/bench-site/src/server.js";
import {
  benchmarkCorrectnessFromDiagnostics,
  benchmarkCorrectnessIsClean,
  captionTeardownResidueIsClean,
  type BenchmarkCaseReport,
  type CaptionBenchmarkMetrics,
  type CaptionNativeDomInvariantEvidence
} from "../../packages/benchmark-schema/src/index.js";
import {
  type Diagnostics,
  waitForYouTubeCaptionsActive,
  waitForYouTubeCaptionsDisposed
} from "../../packages/test-harness/src/diagnostics.js";
import {
  TEXT_SOURCE_TEST_BRIDGE_GLOBAL,
  textSourceTestBridge,
  YOUTUBE_TEST_FIXTURE_ATTRIBUTE,
  YOUTUBE_TEST_FIXTURE_VALUE
} from "../fixtures/extension/youtube-test-bridge-entry.js";

function diagnosticsWithHealth(health: "active" | "disposed"): Diagnostics {
  return {
    revision: "wordbook-1",
    caseId: "youtube-captions",
    expected: [],
    actualHighlights: [],
    correctness: {
      expected: 0,
      actual: 0,
      missing: [],
      falsePositive: [],
      wrongContainer: [],
      duplicateWrap: []
    },
    timing: {
      wordbookFetchMs: 0,
      vocabBuildMs: 0,
      initialScanMs: 0,
      wrapMs: 0,
      mutationScanP95Ms: 0,
      hoverLookupP95Ms: 0,
      popupRenderP95Ms: 0,
      totalMs: 0
    },
    workload: {
      textNodesVisited: 0,
      charactersScanned: 0,
      matches: 0,
      domNodesInserted: 0,
      mutationBatches: 0
    },
    youtubeCaptions: {
      activation: {
        activationKind: "synthetic-test",
        routeEligible: false,
        syntheticBoundaryEligible: true,
        siteEnabled: true,
        featureEnabled: true,
        effectiveSourceDesired: health === "active",
        reason: health
      },
      source: {
        adapterId: health === "active" ? "youtube-captions" : null,
        rendererId: health === "active" ? "range-overlay" : null,
        health,
        sourceSessionId: health === "active" ? "source-1" : null
      },
      sessions: {
        pageGeneration: 1,
        videoGeneration: 1,
        mediaEpoch: 1,
        sourceGeneration: 1,
        lastAcceptedSequence: 1
      },
      guard: {
        boundaryState: health === "active" ? "reserved" : "not-applicable",
        playerReserved: health === "active",
        claimedRootCount: health === "active" ? 1 : 0
      },
      frame: {
        segmentId: health === "active" ? "segment-1" : null,
        revision: health === "active" ? 1 : null,
        surfaceEpoch: health === "active" ? 1 : null,
        matchUnitCount: health === "active" ? 1 : 0,
        textLength: health === "active" ? 35 : 0
      },
      overlay: {
        logicalHandleCount: 0,
        visualRectCount: 0,
        hitboxCount: 0
      },
      playback: {
        leaseState: "passive",
        owned: false,
        holdReasons: [],
        overrideReason: null
      },
      activity: {
        trackingEnabled: true,
        signedIn: true,
        sessionVersionPresent: true,
        started: true,
        routeEligible: true,
        lifecycleSuspended: false,
        scopeEligible: true,
        playerBound: true,
        videoBound: true,
        observedPlaying: true,
        adShowing: false,
        countable: true,
        pendingMilliseconds: 0,
        generation: 1,
        dispatchAttemptCount: 0,
        uploadSuccessCount: 0,
        uploadRejectedCount: 0,
        lastUploadResult: "idle",
        lastRejectionReason: null,
        lastActiveSecondsDelta: null
      },
      lookupTimeline: {
        schemaVersion: 1,
        buildId: "test-source",
        extensionVersion: "0.1.0",
        contentScriptInstanceId: "content-test",
        lastSequence: 0,
        events: [],
        lastLookupIncident: null
      },
      resources: {
        sessionObservers: 0,
        sessionListeners: 0,
        pendingRaf: 0,
        geometryLoopActive: false
      },
      counters: {
        reconcileCount: 1,
        reservedPlayerPruneCount: 0,
        reservedPlayerLegacyTextNodesVisited: 0,
        reservedPlayerLegacyWrapCount: 0,
        staleLookupMessagesDropped: 0
      },
      metrics: {
        reconcileSampleCount: 1,
        reconcileP50Ms: 1,
        reconcileP95Ms: 1,
        geometrySampleCount: 1,
        geometryMeasureP95Ms: 1,
        pauseIntentSampleCount: 1,
        pauseIntentP95Ms: 1,
        pauseEventSampleCount: 1,
        pauseEventLatencyP95Ms: 1,
        resumeSampleCount: 1,
        resumeLatencyP95Ms: 1,
        maxLogicalHandles: 1,
        maxHitboxes: 1,
        maxPendingRafPerScheduler: 1,
        nativeCaptionDomInvariantPassed: true,
        disposedSessionCount: health === "disposed" ? 1 : 0
      },
      teardown: {
        lastDisposedSessionResidue: {
          observers: 0,
          listeners: 0,
          timers: 0,
          raf: 0,
          overlayNodes: 0,
          activeLease: 0
        }
      }
    },
    errors: []
  };
}

function pageWithDiagnostics(diagnostics: Diagnostics): {
  page: Page;
  waitForFunction: ReturnType<typeof vi.fn>;
} {
  const waitForFunction = vi.fn().mockResolvedValue(undefined);
  const locator = {
    waitFor: vi.fn().mockResolvedValue(undefined),
    textContent: vi.fn().mockResolvedValue(JSON.stringify(diagnostics))
  };
  return {
    page: {
      locator: vi.fn().mockReturnValue(locator),
      waitForFunction
    } as unknown as Page,
    waitForFunction
  };
}

function passingNativeDomEvidence(): CaptionNativeDomInvariantEvidence {
  return {
    originalElementCount: 6,
    originalTextCount: 2,
    originalRootIdentityPreserved: true,
    originalElementIdentityPreserved: true,
    originalTextIdentityPreserved: true,
    originalChildStructurePreserved: true,
    originalTextDataPreserved: true,
    originalAttributeDataPreserved: true,
    originalMutationCount: 0,
    updatedRootReplaced: true,
    updatedRootHasNoExtensionWrap: true
  };
}

describe("YouTube diagnostics foundation", () => {
  test("waits for active diagnostics", async () => {
    const diagnostics = diagnosticsWithHealth("active");
    const { page, waitForFunction } = pageWithDiagnostics(diagnostics);

    await expect(waitForYouTubeCaptionsActive(page, 321)).resolves.toEqual(diagnostics);
    expect(waitForFunction).toHaveBeenNthCalledWith(1, expect.any(Function), undefined, { timeout: 321 });
  });

  test("waits for stable teardown diagnostics after disposal", async () => {
    const diagnostics = diagnosticsWithHealth("disposed");
    const { page, waitForFunction } = pageWithDiagnostics(diagnostics);

    await expect(waitForYouTubeCaptionsDisposed(page, 321, 2)).resolves.toEqual(diagnostics);
    expect(waitForFunction).toHaveBeenNthCalledWith(1, expect.any(Function), 2, { timeout: 321 });
  });

  test("maps updated-caption correctness separately from teardown diagnostics", () => {
    const correctnessDiagnostics = diagnosticsWithHealth("active");
    correctnessDiagnostics.correctness.expected = 4;
    correctnessDiagnostics.correctness.actual = 4;
    correctnessDiagnostics.actualHighlights = [
      { canonical: "study" },
      { canonical: "art" },
      { canonical: "run" },
      { canonical: "context" }
    ];
    const teardownDiagnostics = diagnosticsWithHealth("disposed");

    expect(benchmarkCorrectnessFromDiagnostics(correctnessDiagnostics)).toEqual({
      expected: 4,
      actual: 4,
      missing: 0,
      falsePositive: 0,
      wrongContainer: 0,
      duplicateWrap: 0
    });
    expect(benchmarkCorrectnessIsClean(correctnessDiagnostics, { requireNonzero: true })).toBe(true);
    expect(benchmarkCorrectnessIsClean(teardownDiagnostics, { requireNonzero: true })).toBe(false);

    const artifacts: NonNullable<BenchmarkCaseReport["artifacts"]> = {
      diagnostics: "reports/youtube-captions/diagnostics.json",
      correctnessDiagnostics: "reports/youtube-captions/correctness-diagnostics.json"
    };
    expect(artifacts.correctnessDiagnostics).toContain("correctness-diagnostics.json");
  });

  test("caption benchmark metrics expose every report field", () => {
    const metrics = {
      reconcileSampleCount: 1,
      reconcileCount: 2,
      reconcileP50Ms: 1,
      reconcileP95Ms: 2,
      geometrySampleCount: 1,
      geometryMeasureP95Ms: 2,
      pauseIntentP95Ms: 2,
      pauseIntentSampleCount: 1,
      pauseEventLatencyP95Ms: 2,
      pauseEventSampleCount: 1,
      resumeLatencyP95Ms: 2,
      resumeSampleCount: 1,
      maxLogicalHandles: 2,
      maxHitboxes: 2,
      maxPendingRafPerScheduler: 1,
      reservedPlayerPruneCount: 0,
      reservedPlayerLegacyTextNodesVisited: 0,
      reservedPlayerLegacyWrapCount: 0,
      staleLookupMessagesDropped: 0,
      nativeCaptionDomInvariantPassed: true,
      nativeCaptionDomEvidence: passingNativeDomEvidence(),
      disposedSessionCount: 1,
      teardownResidue: {
        observers: 0,
        listeners: 0,
        timers: 0,
        raf: 0,
        overlayNodes: 0,
        activeLease: 0
      }
    } satisfies CaptionBenchmarkMetrics;
    const featureMetrics: NonNullable<BenchmarkCaseReport["featureMetrics"]> = { youtubeCaptions: metrics };

    expect(featureMetrics.youtubeCaptions?.disposedSessionCount).toBe(1);
    expect(featureMetrics.youtubeCaptions?.teardownResidue).toEqual({
      observers: 0,
      listeners: 0,
      timers: 0,
      raf: 0,
      overlayNodes: 0,
      activeLease: 0
    });
    expect(captionTeardownResidueIsClean(metrics.teardownResidue)).toBe(true);
    expect(captionTeardownResidueIsClean({ ...metrics.teardownResidue, timers: 1 })).toBe(false);
  });

  test("bridge registers globally and accepts only the exact marker", () => {
    const registeredBridge = (globalThis as Record<string, unknown>)[TEXT_SOURCE_TEST_BRIDGE_GLOBAL];
    const fixtureDocument = {
      body: {
        getAttribute: (name: string) =>
          name === YOUTUBE_TEST_FIXTURE_ATTRIBUTE ? YOUTUBE_TEST_FIXTURE_VALUE : null
      }
    } as unknown as Document;
    const broadMarkerDocument = {
      body: {
        getAttribute: (name: string) => (name === "data-owh-case-id" ? "youtube-captions" : null)
      }
    } as unknown as Document;

    expect(registeredBridge).toBe(textSourceTestBridge);
    expect(textSourceTestBridge.isFixture(fixtureDocument)).toBe(true);
    expect(textSourceTestBridge.isFixture(broadMarkerDocument)).toBe(false);
    expect(() => textSourceTestBridge.createLocator(broadMarkerDocument)).toThrow(/exact fixture marker/);
  });

  test("bench site serves the production-like fixture and WebM media", async () => {
    const benchSite = await startBenchSite();
    try {
      const [fixtureResponse, expectedResponse, mediaResponse] = await Promise.all([
        fetch(`${benchSite.baseUrl}/cases/youtube-captions.html`),
        fetch(`${benchSite.baseUrl}/cases/youtube-captions.expected.json`),
        fetch(`${benchSite.baseUrl}/cases/assets/short-loop.webm`)
      ]);
      const fixture = await fixtureResponse.text();
      const expected = (await expectedResponse.json()) as { expectedHighlights: unknown[] };
      const media = new Uint8Array(await mediaResponse.arrayBuffer());

      expect(fixtureResponse.status).toBe(200);
      expect(fixture).toContain(`${YOUTUBE_TEST_FIXTURE_ATTRIBUTE}="${YOUTUBE_TEST_FIXTURE_VALUE}"`);
      expect(fixture).toContain('id="movie_player" class="html5-video-player');
      expect(fixture).toMatch(/<video[\s\S]*autoplay[\s\S]*muted[\s\S]*loop[\s\S]*playsinline/);
      expect(fixture).toContain('class="caption-window ytp-caption-window-bottom"');
      expect(fixture).toContain('class="caption-visual-line"');
      expect(fixture).toContain('id="fixture-playback-target"');
      for (const action of ["initial", "update", "same-text-rebuild", "hide", "dispose"]) {
        expect(fixture).toContain(`data-owh-fixture-action="${action}"`);
      }
      expect(fixture).toContain('id="caption-initial-template"');
      expect(fixture).toContain('id="caption-updated-template"');
      expect(fixture).not.toMatch(/\.play\(|\.pause\(/);
      expect(expected.expectedHighlights).toHaveLength(2);
      expect(mediaResponse.headers.get("content-type")).toBe("video/webm");
      expect(media.length).toBeGreaterThan(512);
      expect(Array.from(media.slice(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    } finally {
      await benchSite.close();
    }
  });
});
