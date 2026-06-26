export interface BenchmarkCorrectness {
  expected: number;
  actual: number;
  missing: number;
  falsePositive: number;
  wrongContainer: number;
  duplicateWrap: number;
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
  baselines?: BenchmarkBaselines;
  stability?: BenchmarkStability;
  artifacts?: {
    diagnostics?: string;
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
