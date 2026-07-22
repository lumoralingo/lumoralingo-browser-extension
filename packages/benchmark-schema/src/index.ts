export interface BenchmarkCorrectness {
  expected: number;
  actual: number;
  missing: number;
  falsePositive: number;
  wrongContainer: number;
  duplicateWrap: number;
}

export interface BenchmarkCorrectnessDiagnostics {
  readonly errors?: readonly unknown[];
  readonly correctness: {
    readonly expected: number;
    readonly actual: number;
    readonly missing: readonly unknown[];
    readonly falsePositive: readonly unknown[];
    readonly wrongContainer: readonly unknown[];
    readonly duplicateWrap: readonly unknown[];
  };
}

export function benchmarkCorrectnessFromDiagnostics(
  diagnostics: BenchmarkCorrectnessDiagnostics
): BenchmarkCorrectness {
  return {
    expected: diagnostics.correctness.expected,
    actual: diagnostics.correctness.actual,
    missing: diagnostics.correctness.missing.length,
    falsePositive: diagnostics.correctness.falsePositive.length,
    wrongContainer: diagnostics.correctness.wrongContainer.length,
    duplicateWrap: diagnostics.correctness.duplicateWrap.length
  };
}

export function benchmarkCorrectnessIsClean(
  diagnostics: BenchmarkCorrectnessDiagnostics,
  options: { readonly requireNonzero?: boolean } = {}
): boolean {
  const correctness = benchmarkCorrectnessFromDiagnostics(diagnostics);
  return (
    (!options.requireNonzero || (correctness.expected > 0 && correctness.actual > 0)) &&
    correctness.expected === correctness.actual &&
    correctness.missing === 0 &&
    correctness.falsePositive === 0 &&
    correctness.wrongContainer === 0 &&
    correctness.duplicateWrap === 0 &&
    (diagnostics.errors?.length ?? 0) === 0
  );
}

export interface BenchmarkPerformance {
  wordbookFetchMs: number;
  vocabBuildMs: number;
  initialScanMs: number;
  wrapMs: number;
  mutationScanP95Ms: number;
  hoverLookupP95Ms: number;
  popupRenderP95Ms: number;
  totalMs: number;
  maxSingleLongFrameMs: number;
  scrollRafP95Ms: number;
  jsHeapUsedDeltaBytes: number;
  layoutCountDelta: number;
  recalcStyleCountDelta: number;
  scriptDurationDeltaMs: number;
}

export interface BenchmarkScenarioPerformance {
  pageLoadMs: number;
  scenarioTotalMs: number;
  scrollRafP95Ms: number;
  maxSingleLongFrameMs: number;
  jsHeapUsedDeltaBytes: number;
  layoutCountDelta: number;
  recalcStyleCountDelta: number;
  scriptDurationDeltaMs: number;
}

export interface BenchmarkBaselines {
  noExtension: BenchmarkScenarioPerformance;
  extensionLoadedDisabled: BenchmarkScenarioPerformance;
  highlightEnabled: BenchmarkScenarioPerformance;
  ratios: {
    highlightVsNoExtensionTotal: number;
    highlightVsDisabledTotal: number;
    scrollRafP95VsNoExtension: number;
  };
}

export interface BenchmarkStability {
  consoleErrors: number;
  pageErrors: number;
  consoleErrorMessages?: string[];
  pageErrorMessages?: string[];
  pageStillResponsive: boolean;
}

export interface CaptionTeardownResidue {
  readonly observers: number;
  readonly listeners: number;
  readonly timers: number;
  readonly raf: number;
  readonly overlayNodes: number;
  readonly activeLease: number;
}

export function captionTeardownResidueIsClean(
  residue: Readonly<Partial<CaptionTeardownResidue>>
): boolean {
  return (["observers", "listeners", "timers", "raf", "overlayNodes", "activeLease"] as const)
    .every((field) => residue[field] === 0);
}

export interface CaptionNativeDomInvariantEvidence {
  readonly originalElementCount: number;
  readonly originalTextCount: number;
  readonly originalRootIdentityPreserved: boolean;
  readonly originalElementIdentityPreserved: boolean;
  readonly originalTextIdentityPreserved: boolean;
  readonly originalChildStructurePreserved: boolean;
  readonly originalTextDataPreserved: boolean;
  readonly originalAttributeDataPreserved: boolean;
  readonly originalMutationCount: number;
  readonly updatedRootReplaced: boolean;
  readonly updatedRootHasNoExtensionWrap: boolean;
}

export interface CaptionBenchmarkMetrics {
  readonly reconcileSampleCount: number;
  readonly reconcileCount: number;
  readonly reconcileP50Ms: number;
  readonly reconcileP95Ms: number;
  readonly geometrySampleCount: number;
  readonly geometryMeasureP95Ms: number;
  readonly pauseIntentP95Ms: number;
  readonly pauseIntentSampleCount: number;
  readonly pauseEventLatencyP95Ms: number;
  readonly pauseEventSampleCount: number;
  readonly resumeLatencyP95Ms: number;
  readonly resumeSampleCount: number;
  readonly maxLogicalHandles: number;
  readonly maxHitboxes: number;
  readonly maxPendingRafPerScheduler: number;
  readonly reservedPlayerPruneCount: number;
  readonly reservedPlayerLegacyTextNodesVisited: number;
  readonly reservedPlayerLegacyWrapCount: number;
  readonly staleLookupMessagesDropped: number;
  readonly nativeCaptionDomInvariantPassed: boolean;
  readonly nativeCaptionDomEvidence: CaptionNativeDomInvariantEvidence;
  readonly disposedSessionCount: number;
  readonly teardownResidue: CaptionTeardownResidue;
}

export interface BenchmarkFeatureMetrics {
  readonly youtubeCaptions?: CaptionBenchmarkMetrics;
}

export interface BenchmarkFailure {
  type: "correctness" | "performance-budget" | "stability";
  metric: string;
  actual: number | string;
  budget?: number;
  phase?: string;
  hint: string;
}

export interface BenchmarkCaseReport {
  status: "pass" | "fail";
  caseId: string;
  browser: string;
  extensionVersion: string;
  correctness: BenchmarkCorrectness;
  performance: BenchmarkPerformance;
  featureMetrics?: BenchmarkFeatureMetrics;
  baselines?: BenchmarkBaselines;
  stability?: BenchmarkStability;
  artifacts?: {
    diagnostics?: string;
    correctnessDiagnostics?: string;
    diff?: string;
    stability?: string;
    baselines?: string;
    backendRequests?: string;
    screenshot?: string;
    trace?: string;
  };
  failures: BenchmarkFailure[];
}

export interface BenchmarkReport {
  status: "pass" | "fail";
  generatedAt: string;
  cases: BenchmarkCaseReport[];
}

export function summarizeBenchmarkReport(report: BenchmarkReport): string {
  const lines = [
    `Benchmark ${report.status.toUpperCase()} (${report.cases.length} cases)`,
    `generatedAt: ${report.generatedAt}`
  ];

  for (const testCase of report.cases) {
    lines.push(
      `${testCase.status.toUpperCase()} ${testCase.caseId}: expected=${testCase.correctness.expected} actual=${testCase.correctness.actual} missing=${testCase.correctness.missing} false+=${testCase.correctness.falsePositive} totalMs=${testCase.performance.totalMs.toFixed(1)}`
    );
    if (testCase.baselines) {
      lines.push(
        `  baselines: noExt=${testCase.baselines.noExtension.scenarioTotalMs.toFixed(1)}ms disabled=${testCase.baselines.extensionLoadedDisabled.scenarioTotalMs.toFixed(1)}ms enabled=${testCase.baselines.highlightEnabled.scenarioTotalMs.toFixed(1)}ms ratioVsDisabled=${testCase.baselines.ratios.highlightVsDisabledTotal.toFixed(2)}`
      );
    }

    for (const failure of testCase.failures) {
      lines.push(`  ${failure.type}:${failure.metric} ${failure.actual} ${failure.hint}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
