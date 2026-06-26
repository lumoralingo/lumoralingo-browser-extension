import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { BenchmarkReport } from "../packages/benchmark-schema/src/index.js";
import { reportsDir, workspaceRoot } from "../packages/test-harness/src/paths.js";

type AuditStatus = "pass" | "fail" | "needs-owner-decision" | "deferred";

interface AuditItem {
  id: string;
  status: AuditStatus;
  requirement: string;
  evidence: string[];
  hint?: string;
}

interface AuditReport {
  status: Exclude<AuditStatus, "deferred">;
  strict: boolean;
  generatedAt: string;
  summary: Record<AuditStatus, number>;
  items: AuditItem[];
}

const strict = process.argv.includes("--strict");
const reportPath = join(reportsDir, "completion-audit.json");
const summaryPath = join(reportsDir, "completion-audit.txt");

const packageJson = await readJson<{ scripts?: Record<string, string> }>(join(workspaceRoot, "package.json"));
const benchmarkReport = await readOptionalJson<BenchmarkReport>(join(reportsDir, "benchmark-current.json"));
const packageManifest = await readOptionalJson<{
  packagePath?: string;
  sha256?: string;
  validation?: Record<string, boolean>;
}>(join(workspaceRoot, "artifacts/extension-package-manifest.json"));

const items: AuditItem[] = [];

addScriptChecks();
addWorkspaceChecks();
addCiChecks();
addBuildModeChecks();
addOfflineWordbookChecks();
addBenchmarkChecks();
addPackageChecks();
await addArtifactRedactionChecks();
addOwnerDecisionChecks();
addDeferredRoadmapChecks();

const summary = summarize(items);
const reportStatus = summary.fail > 0 || (strict && summary["needs-owner-decision"] > 0) ? "fail" : summary["needs-owner-decision"] > 0 ? "needs-owner-decision" : "pass";
const report: AuditReport = {
  status: reportStatus,
  strict,
  generatedAt: new Date().toISOString(),
  summary,
  items
};

await mkdir(reportsDir, { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
await writeFile(summaryPath, formatReport(report), "utf8");
console.log(formatReport(report));

if (reportStatus === "fail") {
  process.exitCode = 1;
}

function addScriptChecks(): void {
  const scripts = packageJson.scripts ?? {};
  const requiredScripts = [
    "build:extension",
    "typecheck",
    "test:unit",
    "test:provider",
    "test:e2e",
    "dev:mock-backend",
    "dev:bench-site",
    "bench",
    "bench:compare",
    "bench:history",
    "security:audit",
    "package:extension",
    "completion:audit",
    "completion:audit:strict",
    "verify",
    "release:check"
  ];

  for (const scriptName of requiredScripts) {
    add({
      id: `script:${scriptName}`,
      status: scripts[scriptName] ? "pass" : "fail",
      requirement: `Package script \`${scriptName}\` exists for repeatable validation.`,
      evidence: scripts[scriptName] ? [`package.json scripts.${scriptName} = ${scripts[scriptName]}`] : ["package.json"],
      hint: scripts[scriptName] ? undefined : `Add a package.json script named ${scriptName}.`
    });
  }

  add({
    id: "script:release-check-chain",
    status:
      scripts["release:check"]?.includes("verify") &&
      scripts["release:check"]?.includes("bench:history") &&
      scripts["release:check"]?.includes("security:audit") &&
      scripts["release:check"]?.includes("package:extension") &&
      scripts["release:check"]?.includes("completion:audit")
        ? "pass"
        : "fail",
    requirement: "`release:check` chains verification, benchmark history, security audit, production packaging, and completion audit.",
    evidence: [`package.json scripts.release:check = ${scripts["release:check"] ?? "<missing>"}`],
    hint: "Keep release:check as the release-oriented technical gate."
  });
}

function addWorkspaceChecks(): void {
  const requiredPaths = [
    "apps/extension/src/manifest.json",
    "apps/extension/src/service-worker.js",
    "apps/extension/src/content-script.js",
    "apps/extension/src/options.html",
    "apps/extension/src/options.js",
    "apps/extension/src/build-config.js",
    "apps/mock-backend/src/server.ts",
    "apps/bench-site/src/server.ts",
    "tools/serve-mock-backend.ts",
    "tools/serve-bench-site.ts",
    "packages/core-highlighter/src/index.ts",
    "packages/local-wordbook/src/index.ts",
    "packages/provider-sdk/src/index.ts",
    "packages/text-source-adapters/src/index.ts",
    "packages/test-harness/src/diagnostics.ts",
    "packages/test-harness/src/extension.ts",
    "packages/benchmark-schema/src/index.ts",
    "tests/e2e/highlighter.spec.ts",
    "tests/e2e/offline-wordbook.spec.ts",
    "tests/unit/core-highlighter.test.ts",
    "tests/unit/local-wordbook.test.ts",
    "tests/unit/provider-sdk.test.ts",
    "tests/unit/text-source-adapters.test.ts",
    ".github/workflows/ci.yml",
    "README.md",
    "PRIVACY.md",
    "CONTRIBUTING_AGENT.md",
    "AGENTS.md"
  ];

  for (const requiredPath of requiredPaths) {
    addFileItem(`file:${requiredPath}`, requiredPath, `Required repository artifact exists: \`${requiredPath}\`.`);
  }

  const requiredCases = [
    "basic-article",
    "punctuation",
    "skip-zones",
    "large-static",
    "dynamic-spa",
    "shadow-open",
    "hostile-css",
    "infinite-scroll",
    "long-page-scroll",
    "iframe-same-origin",
    "iframe-child",
    "youtube-captions",
    "timeout"
  ];
  for (const caseId of requiredCases) {
    addFileItem(`case:${caseId}:html`, `apps/bench-site/cases/${caseId}.html`, `Bench case HTML exists for \`${caseId}\`.`);
    addFileItem(
      `case:${caseId}:expected`,
      `apps/bench-site/cases/${caseId}.expected.json`,
      `Bench case expected ground truth exists for \`${caseId}\`.`
    );
  }

  const requiredOfflineCases = ["offline-import-basic", "double-click-lookup-add", "unknown-export"];
  for (const caseId of requiredOfflineCases) {
    addFileItem(`case:${caseId}:html`, `apps/bench-site/cases/${caseId}.html`, `Bench case HTML exists for \`${caseId}\`.`);
    addFileItem(
      `case:${caseId}:expected`,
      `apps/bench-site/cases/${caseId}.expected.json`,
      `Bench case expected ground truth exists for \`${caseId}\`.`
    );
  }
}

function addCiChecks(): void {
  const workflowPath = " .github/workflows/ci.yml".trim();
  const workflowText = readTextSync(join(workspaceRoot, workflowPath));
  add({
    id: "ci:release-check",
    status: workflowText.includes("pnpm release:check") ? "pass" : "fail",
    requirement: "CI runs the full release check.",
    evidence: [workflowPath],
    hint: "Keep `pnpm release:check` in the CI workflow."
  });
  add({
    id: "ci:validation-reports-artifact",
    status:
      workflowText.includes("actions/upload-artifact") &&
      workflowText.includes("validation-reports") &&
      workflowText.includes("reports/")
        ? "pass"
        : "fail",
    requirement: "CI uploads validation reports for Agent-readable failure triage.",
    evidence: [workflowPath],
    hint: "Upload reports/ and test-results/ with actions/upload-artifact."
  });
  add({
    id: "ci:extension-package-artifact",
    status:
      workflowText.includes("actions/upload-artifact") &&
      workflowText.includes("extension-package") &&
      workflowText.includes("artifacts/")
        ? "pass"
        : "fail",
    requirement: "CI uploads production package artifacts for release handoff inspection.",
    evidence: [workflowPath],
    hint: "Upload artifacts/ with actions/upload-artifact."
  });
}

function addBuildModeChecks(): void {
  const buildConfigPath = join(workspaceRoot, "apps/extension/src/build-config.js");
  const manifestPath = join(workspaceRoot, "apps/extension/src/manifest.json");
  const buildConfigText = existsSync(buildConfigPath) ? readTextSync(buildConfigPath) : "";
  const manifestText = existsSync(manifestPath) ? readTextSync(manifestPath) : "";

  add({
    id: "build:test-diagnostics-default",
    status: hasBooleanConfig(buildConfigText, "diagnosticsEnabledDefault", true) ? "pass" : "fail",
    requirement: "Test build defaults diagnostics on for Agent/Playwright automation.",
    evidence: ["apps/extension/src/build-config.js"],
    hint: "Default source build-config.js should represent test mode."
  });
  add({
    id: "build:test-localhost-default",
    status: hasBooleanConfig(buildConfigText, "enableLocalhostByDefaultDefault", true) ? "pass" : "fail",
    requirement: "Test build auto-enables localhost benchmark pages.",
    evidence: ["apps/extension/src/build-config.js"],
    hint: "Keep test-mode localhost auto-enable on."
  });
  add({
    id: "manifest:mv3",
    status: manifestText.includes('"manifest_version": 3') ? "pass" : "fail",
    requirement: "Extension uses Manifest V3.",
    evidence: ["apps/extension/src/manifest.json"]
  });
  add({
    id: "manifest:all-frames",
    status: manifestText.includes('"all_frames": true') ? "pass" : "fail",
    requirement: "Content script can run in same-origin frames for iframe validation.",
    evidence: ["apps/extension/src/manifest.json"],
    hint: "Set content_scripts[].all_frames to true."
  });
}

function addOfflineWordbookChecks(): void {
  const manifestText = readTextSync(join(workspaceRoot, "apps/extension/src/manifest.json"));
  const serviceWorkerText = readTextSync(join(workspaceRoot, "apps/extension/src/service-worker.js"));
  const contentScriptText = readTextSync(join(workspaceRoot, "apps/extension/src/content-script.js"));
  const optionsText = readTextSync(join(workspaceRoot, "apps/extension/src/options.html"));
  const e2eText = readTextSync(join(workspaceRoot, "tests/e2e/highlighter.spec.ts"));
  const offlineE2eText = readTextSync(join(workspaceRoot, "tests/e2e/offline-wordbook.spec.ts"));
  const benchText = readTextSync(join(workspaceRoot, "tools/bench.ts"));
  const benchServerText = readTextSync(join(workspaceRoot, "apps/bench-site/src/server.ts"));
  const privacyText = readTextSync(join(workspaceRoot, "PRIVACY.md"));

  add({
    id: "offline:manifest-free-dictionary-host",
    status: manifestText.includes("https://api.dictionaryapi.dev/*") ? "pass" : "fail",
    requirement: "Manifest allows the default Free Dictionary API host without broad required host permissions.",
    evidence: ["apps/extension/src/manifest.json"],
    hint: "Add the specific dictionary host to host_permissions and keep broad http/https hosts optional."
  });

  for (const messageType of [
    "OWH_IMPORT_WORDLIST",
    "OWH_ADD_UNKNOWN_WORD",
    "OWH_GET_WORDLIST_STATUS",
    "OWH_EXPORT_UNKNOWN_WORDS",
    "OWH_CLEAR_LOOKUP_CACHE"
  ]) {
    add({
      id: `offline:message:${messageType}`,
      status: serviceWorkerText.includes(messageType) ? "pass" : "fail",
      requirement: `Service worker implements offline wordbook message \`${messageType}\`.`,
      evidence: ["apps/extension/src/service-worker.js"],
      hint: `Wire ${messageType} in the service worker runtime message switch.`
    });
  }

  add({
    id: "offline:local-wordbook-priority",
    status: serviceWorkerText.includes("mergeWordbooks") && serviceWorkerText.includes("getBackendWordbook") ? "pass" : "fail",
    requirement: "`OWH_GET_WORDBOOK` can serve the merged local imported/unknown wordbook before backend fallback.",
    evidence: ["apps/extension/src/service-worker.js", "packages/local-wordbook/src/index.ts"]
  });

  add({
    id: "offline:options-import-export",
    status:
      optionsText.includes("wordListFile") &&
      optionsText.includes("export-unknown-txt") &&
      optionsText.includes("export-unknown-json")
        ? "pass"
        : "fail",
    requirement: "Options UI exposes word-list import and unknown-word TXT/JSON export controls.",
    evidence: ["apps/extension/src/options.html"]
  });

  add({
    id: "offline:content-double-click-add",
    status:
      contentScriptText.includes("installDoubleClickLookup") &&
      contentScriptText.includes("OWH_ADD_UNKNOWN_WORD") &&
      contentScriptText.includes("rescanForCanonical")
        ? "pass"
        : "fail",
    requirement: "Content script supports double-click lookup, add-to-unknown, and immediate re-highlight.",
    evidence: ["apps/extension/src/content-script.js"]
  });

  for (const evidenceText of [
    "imported local word list highlights without requesting backend wordbook",
    "csv import replaces the existing imported word list",
    "double-click lookup can add a word to unknown list and highlight it immediately",
    "unknown words export as txt and json with definitions and metadata"
  ]) {
    add({
      id: `offline:e2e:${slug(evidenceText)}`,
      status: e2eText.includes(evidenceText) ? "pass" : "fail",
      requirement: `Playwright E2E covers: ${evidenceText}.`,
      evidence: ["tests/e2e/highlighter.spec.ts"]
    });
  }

  add({
    id: "offline:e2e:no-mock-backend",
    status:
      offlineE2eText.includes("without starting mock backend") &&
      offlineE2eText.includes("startBenchSite") &&
      !offlineE2eText.includes("startMockBackend")
        ? "pass"
        : "fail",
    requirement: "Playwright E2E proves imported local word lists highlight a bench page without starting the mock backend.",
    evidence: ["tests/e2e/offline-wordbook.spec.ts"]
  });

  for (const caseId of ["offline-import-basic", "offline-import-large-static", "double-click-lookup-add", "unknown-export"]) {
    add({
      id: `offline:benchmark-case:${caseId}`,
      status: benchText.includes(`"${caseId}"`) ? "pass" : "fail",
      requirement: `Benchmark runner includes offline scenario \`${caseId}\`.`,
      evidence: ["tools/bench.ts"],
      hint: `Add ${caseId} to tools/bench.ts allCases and case configuration.`
    });
  }

  add({
    id: "offline:generated-large-static",
    status:
      benchServerText.includes("offline-import-large-static.html") &&
      benchServerText.includes("generateOfflineImportLargeStaticExpected")
        ? "pass"
        : "fail",
    requirement: "Bench site serves the generated offline-import-large-static scenario and expected ground truth.",
    evidence: ["apps/bench-site/src/server.ts"]
  });

  add({
    id: "stress:large-static-1m",
    status:
      benchText.includes('"large-static-1m"') &&
      benchText.includes("stressCases") &&
      benchServerText.includes("large-static-1m.html") &&
      benchServerText.includes("generateLargeStatic1mExpected")
        ? "pass"
        : "fail",
    requirement: "Benchmark runner exposes `large-static-1m` as an explicit stress case without adding it to the default release gate.",
    evidence: ["tools/bench.ts", "apps/bench-site/src/server.ts"],
    hint: "Keep large-static-1m selectable with `pnpm run bench -- \"--case=large-static-1m\"`."
  });

  add({
    id: "privacy:offline-word-lists",
    status:
      privacyText.includes("chrome.storage.local") &&
      privacyText.includes("Free Dictionary API lookup sends only the canonical word") &&
      privacyText.includes("Unknown-word TXT/JSON exports contain user word-list data")
        ? "pass"
        : "fail",
    requirement: "Privacy notes document local word-list storage, public dictionary lookup scope, and export data.",
    evidence: ["PRIVACY.md"]
  });
}

function addBenchmarkChecks(): void {
  const benchmarkJson = join(reportsDir, "benchmark-current.json");
  const benchmarkTxt = join(reportsDir, "benchmark-current.txt");
  add({
    id: "benchmark:current-json",
    status: benchmarkReport ? "pass" : "fail",
    requirement: "`pnpm bench` writes a machine-readable current benchmark report.",
    evidence: [relativePath(benchmarkJson)],
    hint: "Run `pnpm bench` or `pnpm release:check`."
  });
  add({
    id: "benchmark:current-summary",
    status: existsSync(benchmarkTxt) ? "pass" : "fail",
    requirement: "`pnpm bench` writes a human-readable benchmark summary.",
    evidence: [relativePath(benchmarkTxt)],
    hint: "Run `pnpm bench` or `pnpm release:check`."
  });

  if (!benchmarkReport) {
    return;
  }

  add({
    id: "benchmark:status",
    status: benchmarkReport.status === "pass" ? "pass" : "fail",
    requirement: "Current benchmark report passes correctness, stability, and smoke performance gates.",
    evidence: [`reports/benchmark-current.json status=${benchmarkReport.status}`],
    hint: "Inspect reports/<case>/diff.json, stability.json, baselines.json, and trace.zip for failing cases."
  });

  const benchmarkCases = [
    "basic-article",
    "punctuation",
    "skip-zones",
    "large-static",
    "large-static-100k",
    "dynamic-spa",
    "shadow-open",
    "hostile-css",
    "infinite-scroll",
    "long-page-scroll",
    "youtube-captions",
    "offline-import-basic",
    "offline-import-large-static",
    "double-click-lookup-add",
    "unknown-export"
  ];
  const reportCases = new Map(benchmarkReport.cases.map((testCase) => [testCase.caseId, testCase]));
  for (const caseId of benchmarkCases) {
    const testCase = reportCases.get(caseId);
    add({
      id: `benchmark:${caseId}:included`,
      status: testCase ? "pass" : "fail",
      requirement: `Benchmark report includes \`${caseId}\`.`,
      evidence: ["reports/benchmark-current.json"],
      hint: `Add ${caseId} to tools/bench.ts allCases or rerun benchmark.`
    });
    if (!testCase) {
      continue;
    }

    add({
      id: `benchmark:${caseId}:correctness`,
      status:
        testCase.status === "pass" &&
        testCase.correctness.missing === 0 &&
        testCase.correctness.falsePositive === 0 &&
        testCase.correctness.wrongContainer === 0 &&
        testCase.correctness.duplicateWrap === 0
          ? "pass"
          : "fail",
      requirement: `Benchmark \`${caseId}\` has 100% synthetic highlight correctness.`,
      evidence: [
        `expected=${testCase.correctness.expected}`,
        `actual=${testCase.correctness.actual}`,
        `missing=${testCase.correctness.missing}`,
        `falsePositive=${testCase.correctness.falsePositive}`,
        `wrongContainer=${testCase.correctness.wrongContainer}`,
        `duplicateWrap=${testCase.correctness.duplicateWrap}`
      ],
      hint: `Open reports/${caseId}/diff.json.`
    });

    add({
      id: `benchmark:${caseId}:baselines`,
      status:
        testCase.baselines?.noExtension &&
        testCase.baselines.extensionLoadedDisabled &&
        testCase.baselines.highlightEnabled &&
        Number.isFinite(testCase.baselines.ratios.highlightVsDisabledTotal)
          ? "pass"
          : "fail",
      requirement: `Benchmark \`${caseId}\` records no-extension, extension-loaded-disabled, and highlight-enabled baselines.`,
      evidence: [`reports/${caseId}/baselines.json`],
      hint: "Benchmark cases must keep all three baseline states."
    });

    for (const artifactName of ["diagnostics", "diff", "stability", "baselines", "backendRequests", "screenshot", "trace"] as const) {
      const artifactPath = testCase.artifacts?.[artifactName];
      add({
        id: `benchmark:${caseId}:artifact:${artifactName}`,
        status: artifactPath && existsSync(join(workspaceRoot, artifactPath)) ? "pass" : "fail",
        requirement: `Benchmark \`${caseId}\` writes artifact \`${artifactName}\`.`,
        evidence: [artifactPath ?? "<missing>"],
        hint: `Rerun \`pnpm bench -- --case=${caseId}\`.`
      });
    }
  }
}

function addPackageChecks(): void {
  const manifestPath = join(workspaceRoot, "artifacts/extension-package-manifest.json");
  add({
    id: "package:manifest",
    status: packageManifest ? "pass" : "fail",
    requirement: "`pnpm package:extension` writes production package manifest.",
    evidence: [relativePath(manifestPath)],
    hint: "Run `pnpm package:extension` or `pnpm release:check`."
  });
  if (!packageManifest) {
    return;
  }

  add({
    id: "package:zip",
    status: packageManifest.packagePath && existsSync(join(workspaceRoot, packageManifest.packagePath)) ? "pass" : "fail",
    requirement: "Production extension ZIP exists.",
    evidence: [packageManifest.packagePath ?? "<missing>"],
    hint: "Run `pnpm package:extension`."
  });
  add({
    id: "package:sha256",
    status: typeof packageManifest.sha256 === "string" && /^[a-f0-9]{64}$/.test(packageManifest.sha256) ? "pass" : "fail",
    requirement: "Production package manifest includes a SHA-256 digest.",
    evidence: [`sha256=${packageManifest.sha256 ?? "<missing>"}`]
  });

  const requiredValidations = [
    "diagnosticsDefaultOff",
    "localhostDefaultOff",
    "noDefaultAccessToken",
    "noBroadHostPermissions"
  ];
  for (const validationName of requiredValidations) {
    const validationPassed = packageManifest.validation?.[validationName] === true;
    add({
      id: `package:validation:${validationName}`,
      status: validationPassed ? "pass" : "fail",
      requirement: `Production package validation passes: ${validationName}.`,
      evidence: ["artifacts/extension-package-manifest.json"],
      hint: "Fix production build defaults or package validation."
    });
  }
}

async function addArtifactRedactionChecks(): Promise<void> {
  const roots = ["reports", "artifacts"];
  const secretPattern = /test-token|refresh-token|custom-provider-token|secret-token|secret-access-token|secret-refresh-token/;
  const leakedFiles: string[] = [];
  for (const root of roots) {
    const absoluteRoot = join(workspaceRoot, root);
    if (!existsSync(absoluteRoot)) {
      continue;
    }
    for (const file of await listFiles(absoluteRoot)) {
      const text = await readFile(file, "utf8").catch(() => "");
      if (secretPattern.test(text)) {
        leakedFiles.push(relativePath(file));
      }
    }
  }

  add({
    id: "privacy:artifact-redaction",
    status: leakedFiles.length === 0 ? "pass" : "fail",
    requirement: "Reports and package artifacts do not contain known test tokens or secrets.",
    evidence: leakedFiles.length === 0 ? roots : leakedFiles,
    hint: "Ensure benchmark request logs and package files redact token-like fields."
  });
}

function addOwnerDecisionChecks(): void {
  const licensePath = join(workspaceRoot, "LICENSE");
  add({
    id: "owner:license",
    status: existsSync(licensePath) ? "pass" : "needs-owner-decision",
    requirement: "Public open-source release has an explicit LICENSE file.",
    evidence: existsSync(licensePath) ? ["LICENSE"] : ["README.md states no open-source license has been selected yet."],
    hint: "Owner should choose MIT, Apache-2.0, or another license before public release."
  });
}

function addDeferredRoadmapChecks(): void {
  const deferredItems = [
    {
      id: "deferred:live-youtube",
      requirement: "Live YouTube integration is deferred; V0.1 uses deterministic mock caption pages.",
      evidence: ["browser_word_highlighter_agent_validation_plan_v0_1_updated.md section 11", "apps/bench-site/cases/youtube-captions.html"]
    },
    {
      id: "deferred:ci-dashboard",
      requirement: "CI benchmark dashboard is future productization; V0.1 writes reports/history locally and in CI artifacts.",
      evidence: ["browser_word_highlighter_agent_validation_plan_v0_1_updated.md section 12.3", ".github/workflows/ci.yml"]
    }
  ];

  for (const item of deferredItems) {
    add({ ...item, status: "deferred" });
  }
}

function addFileItem(id: string, relativeFilePath: string, requirement: string): void {
  add({
    id,
    status: existsSync(join(workspaceRoot, relativeFilePath)) ? "pass" : "fail",
    requirement,
    evidence: [relativeFilePath],
    hint: `Add or restore ${relativeFilePath}.`
  });
}

function add(item: AuditItem): void {
  items.push(item);
}

function summarize(auditItems: AuditItem[]): Record<AuditStatus, number> {
  return auditItems.reduce<Record<AuditStatus, number>>(
    (accumulator, item) => {
      accumulator[item.status] += 1;
      return accumulator;
    },
    { pass: 0, fail: 0, "needs-owner-decision": 0, deferred: 0 }
  );
}

function formatReport(report: AuditReport): string {
  const lines = [
    `Completion audit ${report.status.toUpperCase()}`,
    `generatedAt: ${report.generatedAt}`,
    `strict: ${report.strict}`,
    `summary: pass=${report.summary.pass} fail=${report.summary.fail} needs-owner-decision=${report.summary["needs-owner-decision"]} deferred=${report.summary.deferred}`
  ];

  for (const item of report.items) {
    if (item.status === "pass") {
      continue;
    }
    lines.push(`${item.status.toUpperCase()} ${item.id}: ${item.requirement}`);
    lines.push(`  evidence: ${item.evidence.join(", ")}`);
    if (item.hint) {
      lines.push(`  hint: ${item.hint}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function readOptionalJson<T>(path: string): Promise<T | undefined> {
  try {
    return await readJson<T>(path);
  } catch {
    return undefined;
  }
}

function readTextSync(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolutePath = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolutePath)));
    } else if (entry.isFile()) {
      files.push(absolutePath);
    }
  }
  return files;
}

function relativePath(path: string): string {
  const relativeFilePath = relative(workspaceRoot, path).replaceAll("\\", "/");
  return relativeFilePath || basename(path);
}

function slug(value: string): string {
  return value.toLocaleLowerCase("en-US").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function hasBooleanConfig(text: string, key: string, expected: boolean): boolean {
  return new RegExp(`["']?${key}["']?\\s*:\\s*${expected}`).test(text);
}
