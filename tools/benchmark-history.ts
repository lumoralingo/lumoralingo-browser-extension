import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { BenchmarkReport } from "../packages/benchmark-schema/src/index.js";
import { reportsDir } from "../packages/test-harness/src/paths.js";

const [reportPath = join(reportsDir, "benchmark-current.json")] = process.argv.slice(2);
const historyDir = join(reportsDir, "history");
await mkdir(historyDir, { recursive: true });

const report = JSON.parse(await readFile(reportPath, "utf8")) as BenchmarkReport;
const timestamp = report.generatedAt.replace(/[:.]/g, "-");
const historyPath = join(historyDir, `benchmark-${timestamp}.json`);
await copyFile(reportPath, historyPath);

const summary = summarizeHistory(report, basename(historyPath));
await writeFile(join(historyDir, "latest-summary.txt"), summary, "utf8");
console.log(summary);

function summarizeHistory(report: BenchmarkReport, fileName: string): string {
  const lines = [
    `Saved benchmark history: reports/history/${fileName}`,
    `status: ${report.status}`,
    `cases: ${report.cases.length}`
  ];

  const slowest = [...report.cases]
    .sort((left, right) => right.performance.totalMs - left.performance.totalMs)
    .slice(0, 5);
  lines.push("slowest totalMs:");
  for (const testCase of slowest) {
    lines.push(`  ${testCase.caseId}: ${testCase.performance.totalMs.toFixed(1)}ms`);
  }

  const largestRatios = [...report.cases]
    .filter((testCase) => testCase.baselines)
    .sort((left, right) => right.baselines!.ratios.highlightVsDisabledTotal - left.baselines!.ratios.highlightVsDisabledTotal)
    .slice(0, 5);
  lines.push("largest highlight-vs-disabled ratios:");
  for (const testCase of largestRatios) {
    lines.push(`  ${testCase.caseId}: ${testCase.baselines!.ratios.highlightVsDisabledTotal.toFixed(2)}`);
  }

  return `${lines.join("\n")}\n`;
}
