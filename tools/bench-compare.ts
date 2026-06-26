import { readFile } from "node:fs/promises";
import type { BenchmarkCaseReport, BenchmarkReport } from "../packages/benchmark-schema/src/index.js";

const [baselinePath, currentPath] = process.argv.slice(2);
const maxTotalRatio = Number(process.env.OWH_BENCH_MAX_TOTAL_RATIO ?? "1.3");
const maxScanRatio = Number(process.env.OWH_BENCH_MAX_SCAN_RATIO ?? "1.3");

if (!baselinePath || !currentPath) {
  throw new Error("Usage: pnpm bench:compare <baseline-report.json> <current-report.json>");
}

const baseline = JSON.parse(await readFile(baselinePath, "utf8")) as BenchmarkReport;
const current = JSON.parse(await readFile(currentPath, "utf8")) as BenchmarkReport;
const baselineByCase = new Map(baseline.cases.map((testCase) => [testCase.caseId, testCase]));
const failures: string[] = [];
const lines = [`Benchmark compare baseline=${baselinePath} current=${currentPath}`];

for (const currentCase of current.cases) {
  const baselineCase = baselineByCase.get(currentCase.caseId);
  if (!baselineCase) {
    failures.push(`${currentCase.caseId}: missing baseline case`);
    continue;
  }

  compareCase(baselineCase, currentCase, lines, failures);
}

for (const line of lines) {
  console.log(line);
}

if (failures.length > 0) {
  console.error("Benchmark compare failed:");
  for (const failure of failures) {
    console.error(`  ${failure}`);
  }
  process.exitCode = 1;
}

function compareCase(
  baselineCase: BenchmarkCaseReport,
  currentCase: BenchmarkCaseReport,
  lines: string[],
  failures: string[]
): void {
  const totalRatio = safeRatio(currentCase.performance.totalMs, baselineCase.performance.totalMs);
  const scanRatio = safeRatio(currentCase.performance.initialScanMs, baselineCase.performance.initialScanMs);
  lines.push(
    `${currentCase.caseId}: totalRatio=${totalRatio.toFixed(2)} scanRatio=${scanRatio.toFixed(2)} correctness=${currentCase.correctness.actual}/${currentCase.correctness.expected}`
  );

  if (
    currentCase.correctness.missing > baselineCase.correctness.missing ||
    currentCase.correctness.falsePositive > baselineCase.correctness.falsePositive ||
    currentCase.correctness.wrongContainer > baselineCase.correctness.wrongContainer ||
    currentCase.correctness.duplicateWrap > baselineCase.correctness.duplicateWrap
  ) {
    failures.push(`${currentCase.caseId}: correctness regressed; inspect reports/${currentCase.caseId}/diff.json`);
  }

  if (totalRatio > maxTotalRatio) {
    failures.push(
      `${currentCase.caseId}: totalMs ratio ${totalRatio.toFixed(2)} exceeds ${maxTotalRatio}; inspect top timing phases`
    );
  }

  if (scanRatio > maxScanRatio) {
    failures.push(
      `${currentCase.caseId}: initialScanMs ratio ${scanRatio.toFixed(2)} exceeds ${maxScanRatio}; consider viewport-first scanning or chunking`
    );
  }
}

function safeRatio(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}
