import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startBenchSite } from "../apps/bench-site/src/server.js";
import { startMockBackend } from "../apps/mock-backend/src/server.js";
import {
  type BenchmarkCaseReport,
  type BenchmarkReport,
  summarizeBenchmarkReport
} from "../packages/benchmark-schema/src/index.js";
import { readDiagnostics } from "../packages/test-harness/src/diagnostics.js";
import { launchExtensionContext } from "../packages/test-harness/src/extension.js";
import { reportsDir } from "../packages/test-harness/src/paths.js";

const cases = ["basic-article", "punctuation", "skip-zones", "large-static"];

await mkdir(reportsDir, { recursive: true });
const benchSite = await startBenchSite();
const mockBackend = await startMockBackend();
const launched = await launchExtensionContext();

try {
  const reports: BenchmarkCaseReport[] = [];

  for (const caseId of cases) {
    const page = await launched.context.newPage();
    const response = await page.goto(`${benchSite.baseUrl}/cases/${caseId}.html`, { waitUntil: "domcontentloaded" });
    if (!response?.ok()) {
      throw new Error(`Unable to load ${caseId}: ${response?.status()}`);
    }

    const diagnostics = await readDiagnostics(page);
    const correctness = diagnostics.correctness;
    const failures = [];
    if (
      diagnostics.errors.length > 0 ||
      correctness.missing.length > 0 ||
      correctness.falsePositive.length > 0 ||
      correctness.wrongContainer.length > 0 ||
      correctness.duplicateWrap.length > 0
    ) {
      failures.push({
        type: "correctness" as const,
        metric: "highlight-diff",
        actual: JSON.stringify({
          errors: diagnostics.errors.length,
          missing: correctness.missing.length,
          falsePositive: correctness.falsePositive.length,
          wrongContainer: correctness.wrongContainer.length,
          duplicateWrap: correctness.duplicateWrap.length
        }),
        phase: "scan",
        hint: "Open the case diagnostics and compare expectedHighlights with actualHighlights."
      });
    }

    reports.push({
      status: failures.length > 0 ? "fail" : "pass",
      caseId,
      browser: "chrome",
      extensionVersion: "0.1.0",
      correctness: {
        expected: correctness.expected,
        actual: correctness.actual,
        missing: correctness.missing.length,
        falsePositive: correctness.falsePositive.length,
        wrongContainer: correctness.wrongContainer.length,
        duplicateWrap: correctness.duplicateWrap.length
      },
      performance: {
        wordbookFetchMs: diagnostics.timing.wordbookFetchMs,
        vocabBuildMs: diagnostics.timing.vocabBuildMs,
        initialScanMs: diagnostics.timing.initialScanMs,
        wrapMs: diagnostics.timing.wrapMs,
        totalMs: diagnostics.timing.totalMs,
        maxSingleLongFrameMs: 0,
        scrollRafP95Ms: 0
      },
      failures
    });
    await page.close();
  }

  const report: BenchmarkReport = {
    status: reports.every((item) => item.status === "pass") ? "pass" : "fail",
    generatedAt: new Date().toISOString(),
    cases: reports
  };

  await writeFile(join(reportsDir, "benchmark-current.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(join(reportsDir, "benchmark-current.txt"), summarizeBenchmarkReport(report), "utf8");

  console.log(summarizeBenchmarkReport(report));
  process.exitCode = report.status === "pass" ? 0 : 1;
} finally {
  await launched.context.close();
  await benchSite.close();
  await mockBackend.close();
}
