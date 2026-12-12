import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BenchmarkCaseReport,
  BenchmarkReport,
  CaptionBenchmarkMetrics
} from "../packages/benchmark-schema/src/index.js";
import { reportsDir, workspaceRoot } from "../packages/test-harness/src/paths.js";
import { EXTENSION_VERSION, type ProductionPackageValidation } from "./package-extension.js";
import type { SecurityAuditReport } from "./security-audit.js";

export type AuditStatus = "pass" | "fail" | "needs-owner-decision" | "deferred";
export type FeatureMaturity = "stable" | "deferred";

export interface AuditItem {
  id: string;
  status: AuditStatus;
  maturity?: FeatureMaturity;
  requirement: string;
  evidence: string[];
  hint?: string;
}

export interface AuditReport {
  status: Exclude<AuditStatus, "deferred">;
  strict: boolean;
  generatedAt: string;
  evidenceScope: string;
  summary: Record<AuditStatus, number>;
  maturitySummary: Record<FeatureMaturity, number>;
  items: AuditItem[];
}

const reportPath = join(reportsDir, "completion-audit.json");
const summaryPath = join(reportsDir, "completion-audit.txt");
const securityReportPath = join(reportsDir, "security-audit.json");
const packageManifestPath = join(workspaceRoot, "artifacts/extension-package-manifest.json");
const verificationPlaybook = "docs/playbook/post-change-verification.md";
const packageValidationExpectations: Readonly<Partial<Record<keyof ProductionPackageValidation, boolean>>> = {
  prodBuildMode: true,
  diagnosticsDefaultOff: true,
  localhostDefaultOff: true,
  noDefaultAccessToken: true,
  runtimeBundlePresent: true,
  runtimeGlobalPresent: true,
  manifestContentScriptOrderExact: true,
  staticContentScriptMatchesExact: true,
  testBridgeFileAbsent: true,
  testBridgeManifestEntryAbsent: true,
  fixtureSourceAbsent: true,
  fixtureMarkerAbsent: true,
  testBridgeGlobalAbsent: true,
  syntheticActivationBranchAbsent: true,
  enableAllSitesDefaultOn: true,
  youtubeCaptionsDefaultOn: true,
  youtubePlaybackTrackingDefaultOn: true,
  broadStaticContentScriptAccess: true,
  broadRequiredProviderHostPermissions: false,
  broadAccessDisclosed: true,
  optionalProviderHostPermissionsDeclared: true,
  knownTestSecretsAbsent: true,
  manifestVersionCurrent: true,
  runtimeVersionMatchesManifest: true,
  workspaceVersionMatchesManifest: true,
  benchmarkReportVersionMatchesManifest: true,
  productionJavaScriptScanned: true
};
export const YOUTUBE_RELEASE_REQUIRED_PATHS = [
  "apps/extension/runtime-src/index.ts",
  "apps/extension/runtime-src/runtime.ts",
  "apps/extension/runtime-src/activity.ts",
  "apps/extension/runtime-src/route.ts",
  "apps/extension/runtime-src/caption.ts",
  "apps/extension/runtime-src/interaction.ts",
  "apps/extension/runtime-src/playback.ts",
  "apps/extension/runtime-src/scheduling.ts",
  "packages/extension-config/src/index.ts",
  "packages/lumoralingo-api/src/index.ts",
  "apps/extension/src/background/activity/youtube-activity.js",
  "apps/extension/src/pages/options/options.html",
  "apps/mock-backend/src/server.ts",
  verificationPlaybook,
  "PRIVACY.md",
  "packages/text-source-adapters/src/contracts.ts",
  "packages/text-source-adapters/src/youtube.ts",
  "tests/fixtures/extension/youtube-test-bridge-entry.ts",
  "apps/bench-site/cases/assets/short-loop.webm",
  "tests/e2e/youtube-caption-pause.spec.ts",
  "tests/e2e/youtube-fake-live.spec.ts",
  "tests/e2e/youtube-session-lifecycle.spec.ts",
  "tests/e2e/youtube-study-time.spec.ts",
  "tests/unit/caption-geometry.test.ts",
  "tests/unit/config-migration.test.ts",
  "tests/unit/interaction-target-registry.test.ts",
  "tests/unit/media-epoch.test.ts",
  "tests/unit/playback-lease.test.ts",
  "tests/unit/segment-coordinator.test.ts",
  "tests/unit/service-worker-config-contract.test.ts",
  "tests/unit/youtube-activity-worker.test.ts",
  "tests/unit/youtube-playback-activity.test.ts",
  "tests/unit/youtube-caption-locator.test.ts",
  "tests/unit/youtube-caption-parser.test.ts",
  "tests/unit/youtube-caption-route.test.ts",
  "tests/unit/youtube-caption-runtime.test.ts",
  "tests/unit/youtube-diagnostics.test.ts",
  "tests/unit/package-extension.test.ts",
  "tests/unit/security-audit.test.ts",
  "tests/unit/completion-audit-youtube.test.ts"
] as const;

let strict = false;
let packageJson: { version?: string; scripts?: Record<string, string> } = {};
let benchmarkReport: BenchmarkReport | undefined;
let packageManifest: {
  version?: string;
  packagePath?: string;
  sha256?: string;
  versions?: {
    workspace?: string;
    manifest?: string;
    runtime?: string;
    benchmark?: string[];
  };
  validation?: Record<string, boolean>;
} | undefined;
let securityReport: SecurityAuditReport | undefined;
let items: AuditItem[] = [];

export async function runCompletionAudit(): Promise<AuditReport> {
  strict = process.argv.includes("--strict");
  packageJson = await readJson<{ version?: string; scripts?: Record<string, string> }>(join(workspaceRoot, "package.json"));
  benchmarkReport = await readOptionalJson<BenchmarkReport>(join(reportsDir, "benchmark-current.json"));
  packageManifest = await readOptionalJson<{
    version?: string;
    packagePath?: string;
    sha256?: string;
    versions?: {
      workspace?: string;
      manifest?: string;
      runtime?: string;
      benchmark?: string[];
    };
    validation?: Record<string, boolean>;
  }>(packageManifestPath);
  securityReport = await readOptionalJson<SecurityAuditReport>(securityReportPath);
  items = [];

  addScriptChecks();
  addWorkspaceChecks();
  addCiChecks();
  addBuildModeChecks();
  addOfflineWordbookChecks();
  addBenchmarkChecks();
  addPackageChecks();
  addVersionChecks();
  addSecurityChecks();
  addYouTubeReleaseChecks();
  await addArtifactRedactionChecks();
  addOwnerDecisionChecks();
  addDeferredRoadmapChecks();

  const summary = summarize(items);
  const reportStatus =
    summary.fail > 0 || (strict && summary["needs-owner-decision"] > 0)
      ? "fail"
      : summary["needs-owner-decision"] > 0
        ? "needs-owner-decision"
        : "pass";
  const report: AuditReport = {
    status: reportStatus,
    strict,
    generatedAt: new Date().toISOString(),
    evidenceScope: "Static repository artifacts and existing machine-readable reports only; this command does not run or attest fresh unit/E2E execution.",
    summary,
    maturitySummary: summarizeMaturity(items),
    items
  };

  await mkdir(reportsDir, { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(summaryPath, formatReport(report), "utf8");
  console.log(formatReport(report));

  if (reportStatus === "fail") {
    process.exitCode = 1;
  }
  return report;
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
    "apps/extension/src/entries/service-worker.js",
    "apps/extension/src/entries/content-script.js",
    "apps/extension/src/pages/options/options.html",
    "apps/extension/src/pages/options/options.js",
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
    "CONTRIBUTING.md",
    "docs/guides/developer-onboarding.md",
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
  const backgroundModuleDir = join(workspaceRoot, "apps/extension/src/background");
  const contentModuleDir = join(workspaceRoot, "apps/extension/src/content");
  const serviceWorkerPaths = [
    join(workspaceRoot, "apps/extension/src/entries/service-worker.js"),
    ...collectJavaScriptPathsSync(backgroundModuleDir)
  ];
  const contentScriptPaths = [
    join(workspaceRoot, "apps/extension/src/entries/content-script.js"),
    ...collectJavaScriptPathsSync(contentModuleDir)
  ];
  const serviceWorkerEvidence = serviceWorkerPaths.map((path) => relative(workspaceRoot, path).replaceAll("\\", "/"));
  const contentScriptEvidence = contentScriptPaths.map((path) => relative(workspaceRoot, path).replaceAll("\\", "/"));
  const serviceWorkerText = serviceWorkerPaths.map(readTextSync).join("\n");
  const contentScriptText = contentScriptPaths.map(readTextSync).join("\n");
  const optionsText = readTextSync(join(workspaceRoot, "apps/extension/src/pages/options/options.html"));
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
      evidence: serviceWorkerEvidence,
      hint: `Wire ${messageType} in the service worker runtime message switch.`
    });
  }

  add({
    id: "offline:local-wordbook-priority",
    status: serviceWorkerText.includes("mergeWordbooks") && serviceWorkerText.includes("getBackendWordbook") ? "pass" : "fail",
    requirement: "`OWH_GET_WORDBOOK` can serve the merged local imported/unknown wordbook before backend fallback.",
    evidence: [...serviceWorkerEvidence, "packages/local-wordbook/src/index.ts"]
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
    evidence: ["apps/extension/src/pages/options/options.html"]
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
    evidence: contentScriptEvidence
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
    hint: "Inspect reports/<case>/diff.json, stability.json, baselines.json, screenshot.png, and console/page errors."
  });
  const traceDeclarations = benchmarkReport.cases
    .filter((testCase) => typeof testCase.artifacts?.trace === "string")
    .map((testCase) => `${testCase.caseId}:${testCase.artifacts?.trace}`);
  add({
    id: "benchmark:no-trace-artifact-declarations",
    status: traceDeclarations.length === 0 ? "pass" : "fail",
    requirement: "Current benchmark report does not claim Playwright trace artifacts.",
    evidence: traceDeclarations.length === 0 ? ["artifacts.trace absent for every case"] : traceDeclarations,
    hint: "Rerun pnpm bench with tracing disabled to replace the stale benchmark report."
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

    for (const artifactName of ["diagnostics", "diff", "stability", "baselines", "backendRequests", "screenshot"] as const) {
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
  add({
    id: "package:manifest",
    status: packageManifest ? "pass" : "fail",
    requirement: "`pnpm package:extension` writes production package manifest.",
    evidence: [relativePath(packageManifestPath)],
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

  for (const [validationName, expected] of Object.entries(packageValidationExpectations)) {
    const actual = packageManifest.validation?.[validationName];
    const validationPassed = actual === expected;
    add({
      id: `package:validation:${validationName}`,
      status: validationPassed ? "pass" : "fail",
      requirement: `Production package records ${validationName}=${String(expected)}.`,
      evidence: [`artifacts/extension-package-manifest.json validation.${validationName}=${String(actual ?? "<missing>")}`],
      hint: "Fix production build defaults or package validation."
    });
  }
}

function addVersionChecks(): void {
  const sourceManifestText = readTextSync(join(workspaceRoot, "apps/extension/src/manifest.json"));
  const sourceManifestVersion = readJsonVersion(sourceManifestText);
  const productionVersions = {
    workspace: packageJson.version,
    sourceManifest: sourceManifestVersion,
    packagedManifest: packageManifest?.versions?.manifest ?? packageManifest?.version,
    runtime: packageManifest?.versions?.runtime
  };
  const productionVersionPassed = Object.values(productionVersions).every(
    (version) => version === EXTENSION_VERSION
  );
  add({
    id: "version:production",
    status: productionVersionPassed ? "pass" : "fail",
    requirement: `Workspace, source manifest, packaged manifest, and runtime versions all equal ${EXTENSION_VERSION}.`,
    evidence: Object.entries(productionVersions).map(
      ([name, version]) => `${name}=${version ?? "<missing>"}`
    ),
    hint: "Rebuild the production package after aligning package.json, manifest.json, and runtime version."
  });

  const benchmarkVersions = benchmarkReport?.cases.map((testCase) => testCase.extensionVersion) ?? [];
  const benchmarkVersionPassed =
    benchmarkVersions.length > 0 && benchmarkVersions.every((version) => version === EXTENSION_VERSION);
  add({
    id: "version:benchmark-report",
    status: benchmarkVersionPassed ? "pass" : "fail",
    requirement: `Every case in the current benchmark report records extensionVersion=${EXTENSION_VERSION}.`,
    evidence:
      benchmarkVersions.length > 0
        ? [...new Set(benchmarkVersions)].map((version) => `reported extensionVersion=${version}`)
        : ["reports/benchmark-current.json contains no case version evidence"],
    hint: `Regenerate the benchmark with the ${EXTENSION_VERSION} manifest; an older report is not valid release evidence.`
  });
}

function addSecurityChecks(): void {
  add({
    id: "security:report",
    status: securityReport ? "pass" : "fail",
    requirement: "`pnpm security:audit` writes a machine-readable security report.",
    evidence: [relativePath(securityReportPath)],
    hint: "Run `pnpm security:audit`; this item checks its report and does not infer a fresh run."
  });
  if (!securityReport) {
    return;
  }

  add({
    id: "security:status",
    status: securityReport.status === "pass" ? "pass" : "fail",
    requirement: "The current security report passes its source, production, permission, bridge, token, and redaction gates.",
    evidence: [`reports/security-audit.json status=${securityReport.status}`],
    hint: "Inspect reports/security-audit.json failures."
  });

  const expectations: Readonly<Record<keyof SecurityAuditReport["validation"], boolean>> = {
    runtimeSourceScanned: true,
    productionDistScanned: true,
    productionJavaScriptScanned: true,
    remoteCodePolicyPassed: true,
    knownTestTokensAbsent: true,
    artifactRedactionPassed: true,
    traceArtifactsAbsent: true,
    playwrightTraceDisabled: true,
    broadStaticContentScriptAccess: true,
    broadRequiredProviderHostPermissions: false,
    broadAccessDisclosed: true,
    productionTestBridgeAbsent: true
  };
  for (const [name, expected] of Object.entries(expectations) as Array<
    [keyof SecurityAuditReport["validation"], boolean]
  >) {
    const actual = securityReport.validation?.[name];
    add({
      id: `security:validation:${name}`,
      status: actual === expected ? "pass" : "fail",
      requirement: `Security report records ${name}=${String(expected)}.`,
      evidence: [`reports/security-audit.json validation.${name}=${String(actual ?? "<missing>")}`],
      hint: "Regenerate the production security report after fixing the named gate."
    });
  }
}

export interface YouTubeBenchmarkGateEvaluation {
  passed: boolean;
  failures: string[];
  evidence: string[];
}

export interface YouTubeCompletionEvidence {
  requiredArtifactsPresent: boolean;
  packageEvidencePassed: boolean;
  securityEvidencePassed: boolean;
  documentationEvidencePassed: boolean;
  benchmarkReportPassed: boolean;
  benchmarkArtifactsPresent: boolean;
  versionEvidencePassed: boolean;
  benchmarkCase?: BenchmarkCaseReport;
}

export interface YouTubeCompletionEvaluation {
  status: Extract<AuditStatus, "pass" | "fail">;
  maturity: FeatureMaturity;
  failures: string[];
  evidence: string[];
}

export function evaluateYouTubeBenchmarkHardGates(
  testCase: BenchmarkCaseReport | undefined
): YouTubeBenchmarkGateEvaluation {
  if (!testCase) {
    return {
      passed: false,
      failures: ["benchmark case youtube-captions is missing"],
      evidence: ["reports/benchmark-current.json case youtube-captions=<missing>"]
    };
  }

  const failures: string[] = [];
  const evidence: string[] = [`youtube-captions status=${testCase.status}`];
  const requireGate = (name: string, passed: boolean, actual: unknown): void => {
    evidence.push(`${name}=${formatEvidenceValue(actual)}`);
    if (!passed) {
      failures.push(`${name} gate failed (actual=${formatEvidenceValue(actual)})`);
    }
  };

  requireGate("caseStatus", testCase.status === "pass", testCase.status);
  requireGate("caseFailures", Array.isArray(testCase.failures) && testCase.failures.length === 0, testCase.failures?.length);
  requireGate("correctness.missing", testCase.correctness?.missing === 0, testCase.correctness?.missing);
  requireGate("correctness.falsePositive", testCase.correctness?.falsePositive === 0, testCase.correctness?.falsePositive);
  requireGate("correctness.wrongContainer", testCase.correctness?.wrongContainer === 0, testCase.correctness?.wrongContainer);
  requireGate("correctness.duplicateWrap", testCase.correctness?.duplicateWrap === 0, testCase.correctness?.duplicateWrap);

  const metrics: CaptionBenchmarkMetrics | undefined = testCase.featureMetrics?.youtubeCaptions;
  if (!metrics) {
    failures.push("featureMetrics.youtubeCaptions is missing; an older benchmark report cannot prove v0.3.0");
    evidence.push("featureMetrics.youtubeCaptions=<missing>");
    return { passed: false, failures, evidence };
  }

  requireGate("reconcileCount", metrics.reconcileCount >= 1, metrics.reconcileCount);
  requireGate("reconcileSampleCount", metrics.reconcileSampleCount >= 1, metrics.reconcileSampleCount);
  requireGate("geometrySampleCount", metrics.geometrySampleCount >= 1, metrics.geometrySampleCount);
  requireGate("pauseIntentSampleCount", metrics.pauseIntentSampleCount >= 1, metrics.pauseIntentSampleCount);
  requireGate("pauseEventSampleCount", metrics.pauseEventSampleCount >= 1, metrics.pauseEventSampleCount);
  requireGate("resumeSampleCount", metrics.resumeSampleCount >= 1, metrics.resumeSampleCount);
  requireGate("disposedSessionCount", metrics.disposedSessionCount >= 1, metrics.disposedSessionCount);
  requireGate(
    "reservedPlayerLegacyTextNodesVisited",
    metrics.reservedPlayerLegacyTextNodesVisited === 0,
    metrics.reservedPlayerLegacyTextNodesVisited
  );
  requireGate(
    "reservedPlayerLegacyWrapCount",
    metrics.reservedPlayerLegacyWrapCount === 0,
    metrics.reservedPlayerLegacyWrapCount
  );
  requireGate(
    "maxPendingRafPerScheduler",
    metrics.maxPendingRafPerScheduler <= 1,
    metrics.maxPendingRafPerScheduler
  );
  requireGate(
    "nativeCaptionDomInvariantPassed",
    metrics.nativeCaptionDomInvariantPassed === true,
    metrics.nativeCaptionDomInvariantPassed
  );
  for (const residueName of ["observers", "listeners", "timers", "raf", "overlayNodes", "activeLease"] as const) {
    const actual = metrics.teardownResidue?.[residueName];
    requireGate(`teardownResidue.${residueName}`, actual === 0, actual);
  }

  return { passed: failures.length === 0, failures, evidence };
}

export function evaluateYouTubeCompletionEvidence(
  input: YouTubeCompletionEvidence
): YouTubeCompletionEvaluation {
  const hardGates = evaluateYouTubeBenchmarkHardGates(input.benchmarkCase);
  const failures = [...hardGates.failures];
  const evidence = [...hardGates.evidence];
  const requireEvidence = (name: string, passed: boolean): void => {
    evidence.push(`${name}=${String(passed)}`);
    if (!passed) {
      failures.push(`${name} is missing or failed`);
    }
  };
  requireEvidence("requiredArtifactsPresent", input.requiredArtifactsPresent);
  requireEvidence("packageEvidencePassed", input.packageEvidencePassed);
  requireEvidence("securityEvidencePassed", input.securityEvidencePassed);
  requireEvidence("documentationEvidencePassed", input.documentationEvidencePassed);
  requireEvidence("benchmarkReportPassed", input.benchmarkReportPassed);
  requireEvidence("benchmarkArtifactsPresent", input.benchmarkArtifactsPresent);
  requireEvidence("versionEvidencePassed", input.versionEvidencePassed);

  return {
    status: failures.length === 0 ? "pass" : "fail",
    maturity: failures.length === 0 ? "stable" : "deferred",
    failures,
    evidence
  };
}

export function hasYouTubeReleaseDocumentation(verificationText: string, privacyText: string): boolean {
  const sections = verificationText.split(/^## /m);
  const hasChecklist = (title: string) => sections.some(
    (section) => section.startsWith(title) && /^- \[[ x]\] \S/m.test(section)
  );
  return (
    hasChecklist("YouTube Study Time Manual Checklist") &&
    hasChecklist("YouTube Captions Manual Checklist") &&
    verificationText.includes("https://www.youtube.com/watch") &&
    privacyText.includes("## YouTube Study Time") &&
    privacyText.includes("active-second delta") &&
    privacyText.includes("280 Unicode code points") &&
    privacyText.includes("Caption-origin Add to Learning")
  );
}

function addYouTubeReleaseChecks(): void {
  const missingPaths = YOUTUBE_RELEASE_REQUIRED_PATHS.filter((path) => !existsSync(join(workspaceRoot, path)));
  for (const path of YOUTUBE_RELEASE_REQUIRED_PATHS) {
    addFileItem(`youtube:file:${path}`, path, `YouTube v0.3.0 repository artifact exists: \`${path}\`.`);
  }

  const youtubeCase = benchmarkReport?.cases.find((testCase) => testCase.caseId === "youtube-captions");
  const benchmarkArtifactNames = [
    "diagnostics",
    "diff",
    "stability",
    "baselines",
    "backendRequests",
    "screenshot"
  ] as const;
  const benchmarkArtifactsPresent = Boolean(
    youtubeCase &&
      benchmarkArtifactNames.every((name) => {
        const path = youtubeCase.artifacts?.[name];
        return typeof path === "string" && existsSync(join(workspaceRoot, path));
      })
  );
  const packageEvidencePassed = Boolean(
    packageManifest &&
      Object.entries(packageValidationExpectations).every(
        ([name, expected]) => packageManifest?.validation?.[name] === expected
      )
  );
  const securityEvidencePassed = Boolean(
    securityReport?.status === "pass" &&
      securityReport.validation.runtimeSourceScanned === true &&
      securityReport.validation.productionDistScanned === true &&
      securityReport.validation.productionJavaScriptScanned === true &&
      securityReport.validation.remoteCodePolicyPassed === true &&
      securityReport.validation.knownTestTokensAbsent === true &&
      securityReport.validation.artifactRedactionPassed === true &&
      securityReport.validation.traceArtifactsAbsent === true &&
      securityReport.validation.playwrightTraceDisabled === true &&
      securityReport.validation.broadStaticContentScriptAccess === true &&
      securityReport.validation.broadRequiredProviderHostPermissions === false &&
      securityReport.validation.broadAccessDisclosed === true &&
      securityReport.validation.productionTestBridgeAbsent === true
  );
  const documentationEvidencePassed = hasYouTubeReleaseDocumentation(
    readTextSync(join(workspaceRoot, verificationPlaybook)),
    readTextSync(join(workspaceRoot, "PRIVACY.md"))
  );
  const benchmarkVersionEvidencePassed = Boolean(
    youtubeCase?.extensionVersion === EXTENSION_VERSION &&
      packageManifest?.versions?.workspace === EXTENSION_VERSION &&
      packageManifest.versions.manifest === EXTENSION_VERSION &&
      packageManifest.versions.runtime === EXTENSION_VERSION
  );
  const evaluation = evaluateYouTubeCompletionEvidence({
    requiredArtifactsPresent: missingPaths.length === 0,
    packageEvidencePassed,
    securityEvidencePassed,
    documentationEvidencePassed,
    benchmarkReportPassed: benchmarkReport?.status === "pass",
    benchmarkArtifactsPresent,
    versionEvidencePassed: benchmarkVersionEvidencePassed,
    benchmarkCase: youtubeCase
  });

  add({
    id: "feature:youtube-captions",
    status: evaluation.status,
    maturity: evaluation.maturity,
    requirement: "YouTube captions and study-time tracking require all v0.3.0 file, E2E, benchmark, package, security, documentation, and version checks to pass.",
    evidence: [
      ...evaluation.evidence,
      `Documentation: ${verificationPlaybook} and PRIVACY.md`,
      ...(missingPaths.length > 0 ? missingPaths.map((path) => `missing=${path}`) : ["required v0.3.0 files present"]),
      "This audit reads existing evidence; it does not claim unit or E2E tests were run by this command."
    ],
    hint:
      evaluation.status === "pass"
        ? undefined
        : `Resolve: ${evaluation.failures.join("; ")}. Regenerate benchmark/package/security evidence rather than hard-coding pass.`
  });
}

async function addArtifactRedactionChecks(): Promise<void> {
  const roots = ["reports", "artifacts"];
  const secretPattern = /test-token|refresh-token|custom-provider-token|secret-token|secret-access-token|secret-refresh-token/;
  const leakedFiles: string[] = [];
  const forbiddenTraceFiles: string[] = [];
  const binaryZipFiles: string[] = [];
  for (const root of roots) {
    const absoluteRoot = join(workspaceRoot, root);
    if (!existsSync(absoluteRoot)) {
      continue;
    }
    for (const file of await listFiles(absoluteRoot)) {
      const path = relativePath(file);
      if (/(^|\/)trace\.zip$/i.test(path)) {
        forbiddenTraceFiles.push(path);
        continue;
      }
      if (/\.zip$/i.test(path)) {
        binaryZipFiles.push(file);
        continue;
      }
      const text = await readFile(file, "utf8").catch(() => "");
      if (secretPattern.test(text)) {
        leakedFiles.push(path);
      }
    }
  }

  const unverifiedZipFiles: string[] = [];
  for (const file of binaryZipFiles) {
    const path = relativePath(file);
    const declaredPath = packageManifest?.packagePath?.replaceAll("\\", "/");
    const expectedSha256 = packageManifest?.sha256;
    const packageValidated = packageManifest?.validation?.knownTestSecretsAbsent === true;
    if (path !== declaredPath || !packageValidated || !expectedSha256) {
      unverifiedZipFiles.push(`${path} (not covered by the current package manifest and validation)`);
      continue;
    }
    const actualSha256 = createHash("sha256").update(await readFile(file)).digest("hex");
    if (actualSha256 !== expectedSha256) {
      unverifiedZipFiles.push(`${path} (SHA-256 does not match extension-package-manifest.json)`);
    }
  }

  add({
    id: "privacy:trace-artifacts-absent",
    status: forbiddenTraceFiles.length === 0 ? "pass" : "fail",
    requirement: "Reports contain no trace.zip archives with potentially captured authorization headers.",
    evidence:
      forbiddenTraceFiles.length === 0
        ? ["reports/**/trace.zip absent"]
        : forbiddenTraceFiles,
    hint: "Delete historical trace.zip files, keep Playwright trace off, and rerun the affected benchmark case."
  });

  add({
    id: "privacy:artifact-redaction",
    status:
      leakedFiles.length === 0 && forbiddenTraceFiles.length === 0 && unverifiedZipFiles.length === 0
        ? "pass"
        : "fail",
    requirement: "Text artifacts contain no known secrets; binary ZIPs are never treated as UTF-8 and must be absent or verified by package SHA-256 and validation evidence.",
    evidence:
      leakedFiles.length === 0 && forbiddenTraceFiles.length === 0 && unverifiedZipFiles.length === 0
        ? [
            ...roots.map((root) => `${root} text artifacts checked`),
            binaryZipFiles.length > 0
              ? "declared production package ZIP hash and knownTestSecretsAbsent validation verified"
              : "no binary ZIP artifacts present"
          ]
        : [...leakedFiles, ...forbiddenTraceFiles, ...unverifiedZipFiles],
    hint: "Remove trace/unknown ZIPs, redact request fields, and regenerate the production package manifest and ZIP together."
  });
}

function addOwnerDecisionChecks(): void {
  const licensePath = join(workspaceRoot, "LICENSE");
  add({
    id: "owner:license",
    status: existsSync(licensePath) ? "pass" : "needs-owner-decision",
    requirement: "Public open-source release has an explicit LICENSE file.",
    evidence: existsSync(licensePath) ? ["LICENSE"] : ["Missing root LICENSE file."],
    hint: "Restore the AGPL-3.0-only LICENSE file before public release."
  });
}

function addDeferredRoadmapChecks(): void {
  const deferredItems = [
    {
      id: "deferred:ci-dashboard",
      requirement: "CI benchmark dashboard is future productization; V0.3.0 writes reports/history locally and in CI artifacts.",
      evidence: ["tools/benchmark-history.ts", ".github/workflows/ci.yml"]
    }
  ];

  for (const item of deferredItems) {
    add({ ...item, status: "deferred", maturity: "deferred" });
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

function add(item: Omit<AuditItem, "maturity"> & { maturity?: FeatureMaturity }): void {
  items.push({
    ...item,
    maturity: item.maturity ?? (item.status === "deferred" ? "deferred" : "stable")
  });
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

function summarizeMaturity(auditItems: AuditItem[]): Record<FeatureMaturity, number> {
  return auditItems.reduce<Record<FeatureMaturity, number>>(
    (accumulator, item) => {
      accumulator[item.maturity ?? "stable"] += 1;
      return accumulator;
    },
    { stable: 0, deferred: 0 }
  );
}

function formatReport(report: AuditReport): string {
  const lines = [
    `Completion audit ${report.status.toUpperCase()}`,
    `generatedAt: ${report.generatedAt}`,
    `strict: ${report.strict}`,
    `evidenceScope: ${report.evidenceScope}`,
    `summary: pass=${report.summary.pass} fail=${report.summary.fail} needs-owner-decision=${report.summary["needs-owner-decision"]} deferred=${report.summary.deferred}`,
    `maturity: stable=${report.maturitySummary.stable} deferred=${report.maturitySummary.deferred}`
  ];

  for (const item of report.items) {
    const maturity = item.maturity ?? "stable";
    if (item.status === "pass" && maturity === "stable") {
      continue;
    }
    lines.push(`${item.status.toUpperCase()} ${item.id} maturity=${maturity}: ${item.requirement}`);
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

function collectJavaScriptPathsSync(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectJavaScriptPathsSync(path);
    }
    return entry.isFile() && entry.name.endsWith(".js") ? [path] : [];
  });
}

function readTextSync(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function readJsonVersion(text: string): string | undefined {
  try {
    const value = JSON.parse(text) as { version?: unknown };
    return typeof value.version === "string" ? value.version : undefined;
  } catch {
    return undefined;
  }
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

function formatEvidenceValue(value: unknown): string {
  if (value === undefined) {
    return "<missing>";
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isMainModule(): boolean {
  return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  await runCompletionAudit();
}
