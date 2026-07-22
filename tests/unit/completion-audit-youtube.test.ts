import { describe, expect, test } from "vitest";
import type {
  BenchmarkCaseReport,
  CaptionBenchmarkMetrics
} from "../../packages/benchmark-schema/src/index.js";
import {
  evaluateYouTubeBenchmarkHardGates,
  evaluateYouTubeCompletionEvidence
} from "../../tools/completion-audit.js";

function passingMetrics(): CaptionBenchmarkMetrics {
  return {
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
    nativeCaptionDomEvidence: {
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
    },
    disposedSessionCount: 1,
    teardownResidue: {
      observers: 0,
      listeners: 0,
      timers: 0,
      raf: 0,
      overlayNodes: 0,
      activeLease: 0
    }
  };
}

function youtubeCase(metrics: CaptionBenchmarkMetrics | null = passingMetrics()): BenchmarkCaseReport {
  return {
    status: "pass",
    caseId: "youtube-captions",
    browser: "chromium",
    extensionVersion: "0.2.1",
    correctness: {
      expected: 2,
      actual: 2,
      missing: 0,
      falsePositive: 0,
      wrongContainer: 0,
      duplicateWrap: 0
    },
    performance: {
      wordbookFetchMs: 1,
      vocabBuildMs: 1,
      initialScanMs: 1,
      wrapMs: 0,
      mutationScanP95Ms: 1,
      hoverLookupP95Ms: 0,
      popupRenderP95Ms: 1,
      totalMs: 10,
      maxSingleLongFrameMs: 0,
      scrollRafP95Ms: 16,
      jsHeapUsedDeltaBytes: 0,
      layoutCountDelta: 0,
      recalcStyleCountDelta: 0,
      scriptDurationDeltaMs: 1
    },
    ...(metrics ? { featureMetrics: { youtubeCaptions: metrics } } : {}),
    failures: []
  };
}

describe("YouTube completion audit evidence", () => {
  test("maps passing deterministic evidence to pass with beta maturity", () => {
    const evaluation = evaluateYouTubeCompletionEvidence({
      requiredArtifactsPresent: true,
      packageEvidencePassed: true,
      securityEvidencePassed: true,
      documentationEvidencePassed: true,
      benchmarkReportPassed: true,
      benchmarkArtifactsPresent: true,
      versionEvidencePassed: true,
      benchmarkCase: youtubeCase()
    });

    expect(evaluation).toMatchObject({ status: "pass", maturity: "beta", failures: [] });
    expect(evaluation.status).not.toBe("beta");
  });

  test("does not accept an older benchmark without caption feature metrics", () => {
    const hardGates = evaluateYouTubeBenchmarkHardGates(youtubeCase(null));
    const evaluation = evaluateYouTubeCompletionEvidence({
      requiredArtifactsPresent: true,
      packageEvidencePassed: true,
      securityEvidencePassed: true,
      documentationEvidencePassed: true,
      benchmarkReportPassed: true,
      benchmarkArtifactsPresent: true,
      versionEvidencePassed: true,
      benchmarkCase: youtubeCase(null)
    });

    expect(hardGates.passed).toBe(false);
    expect(hardGates.failures).toContain(
      "featureMetrics.youtubeCaptions is missing; an older benchmark report cannot prove v0.2.1"
    );
    expect(evaluation).toMatchObject({ status: "fail", maturity: "deferred" });
  });

  test("does not promote an older benchmark version to beta", () => {
    const evaluation = evaluateYouTubeCompletionEvidence({
      requiredArtifactsPresent: true,
      packageEvidencePassed: true,
      securityEvidencePassed: true,
      documentationEvidencePassed: true,
      benchmarkReportPassed: true,
      benchmarkArtifactsPresent: true,
      versionEvidencePassed: false,
      benchmarkCase: youtubeCase()
    });

    expect(evaluation).toMatchObject({ status: "fail", maturity: "deferred" });
    expect(evaluation.failures).toContain("versionEvidencePassed is missing or failed");
  });

  test("enforces sample, no-wrap, rAF, DOM identity, disposal, and residue hard gates", () => {
    const metrics: CaptionBenchmarkMetrics = {
      ...passingMetrics(),
      pauseEventSampleCount: 0,
      reservedPlayerLegacyWrapCount: 1,
      maxPendingRafPerScheduler: 2,
      nativeCaptionDomInvariantPassed: false,
      disposedSessionCount: 0,
      teardownResidue: {
        ...passingMetrics().teardownResidue,
        listeners: 1,
        timers: 1
      }
    };

    const evaluation = evaluateYouTubeBenchmarkHardGates(youtubeCase(metrics));

    expect(evaluation.passed).toBe(false);
    expect(evaluation.failures.join("\n")).toMatch(/pauseEventSampleCount/);
    expect(evaluation.failures.join("\n")).toMatch(/reservedPlayerLegacyWrapCount/);
    expect(evaluation.failures.join("\n")).toMatch(/maxPendingRafPerScheduler/);
    expect(evaluation.failures.join("\n")).toMatch(/nativeCaptionDomInvariantPassed/);
    expect(evaluation.failures.join("\n")).toMatch(/disposedSessionCount/);
    expect(evaluation.failures.join("\n")).toMatch(/teardownResidue.listeners/);
    expect(evaluation.failures.join("\n")).toMatch(/teardownResidue.timers/);
  });

  test("rejects timer-only teardown residue", () => {
    const metrics: CaptionBenchmarkMetrics = {
      ...passingMetrics(),
      teardownResidue: {
        ...passingMetrics().teardownResidue,
        timers: 1
      }
    };

    const evaluation = evaluateYouTubeBenchmarkHardGates(youtubeCase(metrics));

    expect(evaluation.passed).toBe(false);
    expect(evaluation.failures).toContain("teardownResidue.timers gate failed (actual=1)");
  });
});
