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
  totalMs: number;
  maxSingleLongFrameMs: number;
  scrollRafP95Ms: number;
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

    for (const failure of testCase.failures) {
      lines.push(`  ${failure.type}:${failure.metric} ${failure.actual} ${failure.hint}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
