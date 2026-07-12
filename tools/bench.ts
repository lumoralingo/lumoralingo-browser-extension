import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { startBenchSite } from "../apps/bench-site/src/server.js";
import { startMockBackend } from "../apps/mock-backend/src/server.js";
import {
  type BenchmarkBaselines,
  type BenchmarkCaseReport,
  type BenchmarkFailure,
  type BenchmarkReport,
  type BenchmarkScenarioPerformance,
  type BenchmarkStability,
  summarizeBenchmarkReport
} from "../packages/benchmark-schema/src/index.js";
import { createEmptyLookupCacheStore } from "../packages/local-wordbook/src/index.js";
import {
  type Diagnostics,
  readDiagnostics,
  waitForCleanDiagnostics,
  waitForCleanDiagnosticsCount
} from "../packages/test-harness/src/diagnostics.js";
import { getExtensionId, launchExtensionContext, setExtensionStorage } from "../packages/test-harness/src/extension.js";
import { reportsDir } from "../packages/test-harness/src/paths.js";

const defaultCases = [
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
const stressCases = ["large-static-1m"];
const allCases = [...defaultCases, ...stressCases];
const selectedCases = readSelectedCases();

await mkdir(reportsDir, { recursive: true });
const benchSite = await startBenchSite();
const mockBackend = await startMockBackend();
const noExtensionBrowser = await chromium.launch({ channel: "chromium", headless: true });
const noExtensionContext = await noExtensionBrowser.newContext();
const disabledExtension = await launchExtensionContext();
const enabledExtension = await launchExtensionContext();

try {
  const reports: BenchmarkCaseReport[] = [];

  for (const caseId of selectedCases) {
    const caseConfig = benchmarkCaseFor(caseId, mockBackend.apiBaseUrl);
    const caseReportDir = join(reportsDir, caseId);
    await mkdir(caseReportDir, { recursive: true });
    const screenshotPath = join(caseReportDir, "screenshot.png");
    const tracePath = join(caseReportDir, "trace.zip");
    await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
    await setExtensionStorage(disabledExtension.context, disabledStorageFor(caseConfig));
    await setExtensionStorage(enabledExtension.context, enabledStorageFor(caseConfig));

    const url = `${benchSite.baseUrl}/cases/${caseConfig.urlCaseId}.html`;
    const noExtension = await measureScenario(noExtensionContext, url, {
      expectDiagnostics: false,
      settleMs: settleMsFor(caseId),
      scenarioAction: "none",
      expectedHighlightsAfterAction: expectedHighlightsAfterActionFor(caseId)
    });
    const extensionLoadedDisabled = await measureScenario(
      disabledExtension.context,
      url,
      {
        expectDiagnostics: false,
        settleMs: settleMsFor(caseId),
        scenarioAction: "none",
        expectedHighlightsAfterAction: expectedHighlightsAfterActionFor(caseId)
      }
    );
    const highlightEnabled = await measureScenario(enabledExtension.context, url, {
      expectDiagnostics: true,
      settleMs: settleMsFor(caseId),
      scenarioAction: caseConfig.scenarioAction,
      expectedHighlightsAfterAction: expectedHighlightsAfterActionFor(caseId),
      screenshotPath,
      tracePath
    });

    const diagnostics = highlightEnabled.diagnostics;
    if (!diagnostics) {
      throw new Error(`Missing diagnostics for ${caseId}.`);
    }

    const correctness = diagnostics.correctness;
    const stability = stabilityFor(highlightEnabled);
    const baselines = baselinesFor(noExtension, extensionLoadedDisabled, highlightEnabled);
    const failures = failuresFor(diagnostics, stability, baselines);

    await writeCaseArtifacts(caseId, diagnostics, stability, baselines, mockBackend.baseUrl);

    reports.push({
      status: failures.length > 0 ? "fail" : "pass",
      caseId,
      browser: "chromium",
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
        mutationScanP95Ms: diagnostics.timing.mutationScanP95Ms,
        hoverLookupP95Ms: diagnostics.timing.hoverLookupP95Ms,
        popupRenderP95Ms: diagnostics.timing.popupRenderP95Ms,
        totalMs: diagnostics.timing.totalMs,
        maxSingleLongFrameMs: highlightEnabled.maxSingleLongFrameMs,
        scrollRafP95Ms: highlightEnabled.scrollRafP95Ms,
        jsHeapUsedDeltaBytes: highlightEnabled.jsHeapUsedDeltaBytes,
        layoutCountDelta: highlightEnabled.layoutCountDelta,
        recalcStyleCountDelta: highlightEnabled.recalcStyleCountDelta,
        scriptDurationDeltaMs: highlightEnabled.scriptDurationDeltaMs
      },
      baselines,
      stability,
      artifacts: artifactsFor(caseId),
      failures
    });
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
  await enabledExtension.context.close();
  await disabledExtension.context.close();
  await noExtensionContext.close();
  await noExtensionBrowser.close();
  await benchSite.close();
  await mockBackend.close();
}

interface ScenarioMeasurement extends BenchmarkScenarioPerformance {
  consoleErrors: string[];
  pageErrors: string[];
  pageStillResponsive: boolean;
  diagnostics?: Diagnostics;
}

interface BenchmarkCaseConfig {
  caseId: string;
  urlCaseId: string;
  scenarioAction: ScenarioAction;
  storage: Record<string, unknown>;
}

function benchmarkCaseFor(caseId: string, backendBaseUrl: string): BenchmarkCaseConfig {
  const baseStorage = baseExtensionStorage(backendBaseUrl);

  if (caseId === "offline-import-basic" || caseId === "offline-import-large-static") {
    return {
      caseId,
      urlCaseId: caseId,
      scenarioAction: "none",
      storage: {
        ...baseStorage,
        providerId: "free-dictionary-api",
        enabledDictionaryProviderIds: ["free-dictionary-api"],
        importedWordList: importedWordListFixture(["resilient", "context", "before"]),
        unknownWordList: null,
        lookupCacheByWord: createEmptyLookupCacheStore(),
        wordbookRevision: "imported-benchmark"
      }
    };
  }

  if (caseId === "double-click-lookup-add") {
    return {
      caseId,
      urlCaseId: caseId,
      scenarioAction: "double-click-lookup-add",
      storage: {
        ...baseStorage,
        providerId: "backend",
        importedWordList: null,
        unknownWordList: null,
        lookupCacheByWord: createEmptyLookupCacheStore(),
        wordbookRevision: null
      }
    };
  }

  if (caseId === "unknown-export") {
    const unknownWordList = unknownWordListFixture(["before"]);
    return {
      caseId,
      urlCaseId: caseId,
      scenarioAction: "export-unknown",
      storage: {
        ...baseStorage,
        providerId: "backend",
        importedWordList: null,
        unknownWordList,
        lookupCacheByWord: createEmptyLookupCacheStore(),
        wordbookRevision: unknownWordList.revision
      }
    };
  }

  return {
    caseId,
    urlCaseId: caseId,
    scenarioAction: scenarioActionFor(caseId),
    storage: {
      ...baseStorage,
      providerId: "backend",
      importedWordList: null,
      unknownWordList: null,
      lookupCacheByWord: createEmptyLookupCacheStore(),
      wordbookRevision: null
    }
  };
}

function baseExtensionStorage(backendBaseUrl: string): Record<string, unknown> {
  return {
    backendBaseUrl,
    authToken: "test-token",
    enabledDictionaryProviderIds: ["backend"],
    enabledTranslationProviderIds: [],
    diagnosticsEnabled: true,
    enableAllSites: false,
    sendContext: true
  };
}

function disabledStorageFor(config: BenchmarkCaseConfig): Record<string, unknown> {
  return {
    ...config.storage,
    enableLocalhostByDefault: false
  };
}

function enabledStorageFor(config: BenchmarkCaseConfig): Record<string, unknown> {
  return {
    ...config.storage,
    enableLocalhostByDefault: true
  };
}

function importedWordListFixture(words: string[]): Record<string, unknown> {
  return {
    id: "imported-default",
    name: "Benchmark Imported Words",
    importedAt: "2026-06-26T00:00:00.000Z",
    revision: "imported-benchmark",
    words: words.map((word) => localWordEntryFixture(word, "imported"))
  };
}

function unknownWordListFixture(words: string[]): Record<string, unknown> {
  return {
    id: "unknown-default",
    name: "Unknown Words",
    revision: "unknown-benchmark",
    words: words.map((word) => ({
      ...localWordEntryFixture(word, "unknown"),
      definition: lookupResultFixture(word)
    }))
  };
}

function localWordEntryFixture(word: string, source: "imported" | "unknown"): Record<string, unknown> {
  return {
    id: `${source}:${word}`,
    surface: word,
    canonical: word,
    variants: [],
    status: "learning",
    highlight: true,
    source,
    addedAt: "2026-06-26T00:00:00.000Z"
  };
}

function lookupResultFixture(word: string): Record<string, unknown> {
  return {
    word,
    definitions: [
      {
        pos: "adjective",
        meaning: `benchmark definition for ${word}`
      }
    ],
    examples: [`${word} benchmark example.`],
    source: "mock",
    fetchedAt: "2026-06-26T00:00:00.000Z"
  };
}

async function measureScenario(
  context: BrowserContext,
  url: string,
  options: {
    expectDiagnostics: boolean;
    settleMs: number;
    scenarioAction: ScenarioAction;
    expectedHighlightsAfterAction?: number;
    screenshotPath?: string;
    tracePath?: string;
  }
): Promise<ScenarioMeasurement> {
  if (options.tracePath) {
    await context.tracing.start({
      screenshots: true,
      snapshots: true,
      sources: false
    });
  }

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  try {
    await cdp.send("Performance.enable");
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    await installPerformanceProbe(page);
    const beforeMetrics = await readCdpMetrics(cdp);

    const startedAt = performance.now();
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    const pageLoadMs = performance.now() - startedAt;
    if (!response?.ok()) {
      throw new Error(`Unable to load ${url}: ${response?.status()}`);
    }

    if (options.scenarioAction === "scroll") {
      await runScrollSmoke(page);
    } else if (options.scenarioAction === "next-caption") {
      await page.locator("#next-caption").click();
    } else if (options.scenarioAction === "double-click-lookup-add") {
      await runDoubleClickLookupAdd(page);
    } else if (options.scenarioAction === "export-unknown") {
      await assertUnknownExport(context);
    }

    let diagnostics: Diagnostics | undefined;
    if (options.expectDiagnostics) {
      try {
        diagnostics =
          options.expectedHighlightsAfterAction === undefined
            ? await waitForCleanDiagnostics(page, Math.max(5000, options.settleMs + 2500))
            : await waitForCleanDiagnosticsCount(page, options.expectedHighlightsAfterAction, Math.max(5000, options.settleMs + 2500));
      } catch {
        diagnostics = await readDiagnostics(page);
      }
    } else {
      await page.waitForTimeout(options.settleMs);
    }

    await runScrollSmoke(page);
    const pageStillResponsive = await page.evaluate(() => new Promise<boolean>((resolve) => requestAnimationFrame(() => resolve(true))));
    const probe = await readPerformanceProbe(page);
    if (options.screenshotPath) {
      await page.screenshot({ path: options.screenshotPath, fullPage: false });
    }
    const afterMetrics = await readCdpMetrics(cdp);
    const cdpDelta = cdpDeltaFor(beforeMetrics, afterMetrics);
    const scenarioTotalMs = performance.now() - startedAt;

    return {
      pageLoadMs,
      scenarioTotalMs,
      scrollRafP95Ms: percentile(probe.rafDeltas, 95),
      maxSingleLongFrameMs: Math.max(0, ...probe.loafs.map((entry) => entry.duration)),
      ...cdpDelta,
      consoleErrors,
      pageErrors,
      pageStillResponsive,
      diagnostics
    };
  } finally {
    await cdp.detach().catch(() => undefined);
    await page.close().catch(() => undefined);
    if (options.tracePath) {
      await context.tracing.stop({ path: options.tracePath }).catch(() => undefined);
    }
  }
}

async function installPerformanceProbe(page: Page): Promise<void> {
  await page.addInitScript({
    content: `
      (() => {
        window.__owhBenchmarkPerf = {
          rafDeltas: [],
          loafs: []
        };

        try {
          if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes("long-animation-frame")) {
            const observer = new PerformanceObserver((list) => {
              window.__owhBenchmarkPerf.loafs.push(
                ...list.getEntries().map((entry) => ({
                  duration: entry.duration,
                  blockingDuration: Number(entry.blockingDuration ?? 0)
                }))
              );
            });
            observer.observe({ type: "long-animation-frame", buffered: true });
          }
        } catch {
          window.__owhBenchmarkPerf.loafs = [];
        }

        let previous = 0;
        const tick = (now) => {
          if (previous > 0 && window.__owhBenchmarkPerf.rafDeltas.length < 600) {
            window.__owhBenchmarkPerf.rafDeltas.push(now - previous);
          }
          previous = now;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })();
    `
  });
}

async function runScrollSmoke(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    for (let step = 0; step <= 5; step += 1) {
      window.scrollTo(0, Math.round((maxY * step) / 5));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }
  });
}

async function runDoubleClickLookupAdd(page: Page): Promise<void> {
  await page.locator("[data-owh-canonical='resilient']").waitFor({ state: "visible", timeout: 5000 });
  await doubleClickWord(page, "before");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await trigger.waitFor({ state: "visible", timeout: 5000 });
  await trigger.evaluate((button) => (button as HTMLButtonElement).click());
  const popup = page.locator("[data-owh-popup]");
  await popup.waitFor({ state: "visible", timeout: 5000 });
  await page.locator("[data-owh-popup][data-state='success']").waitFor({ state: "visible", timeout: 5000 });
  const addButton = page.locator("[data-owh-popup] button", { hasText: "Add to unknown words" });
  try {
    await addButton.click({ timeout: 5000 });
  } catch (error) {
    const popupText = await popup.textContent().catch(() => "<unavailable>");
    throw new Error(`Unable to click Add to unknown words in lookup popup. popup=${popupText}; ${String(error)}`);
  }
  try {
    await page.locator("[data-owh-canonical='before']").waitFor({ state: "visible", timeout: 5000 });
  } catch (error) {
    const popupText = await popup.textContent().catch(() => "<unavailable>");
    const diagnosticsText = await page.locator("#__owh_diagnostics__").textContent().catch(() => "<unavailable>");
    throw new Error(`Unknown word was not highlighted after add. popup=${popupText}; diagnostics=${diagnosticsText}; ${String(error)}`);
  }
}

async function doubleClickWord(page: Page, word: string): Promise<void> {
  await page.evaluate((targetWord) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent?.closest("script, style, noscript")) {
        continue;
      }
      const index = node.nodeValue?.indexOf(targetWord) ?? -1;
      if (index < 0) {
        continue;
      }
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + targetWord.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const rect = range.getBoundingClientRect();
      const target = document.elementFromPoint(rect.left + 1, rect.top + 1) ?? document.body;
      target.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 1,
          clientY: rect.top + 1
        })
      );
      return;
    }
    throw new Error(`Unable to find word: ${targetWord}`);
  }, word);
}

async function assertUnknownExport(context: BrowserContext): Promise<void> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const exports = (await page.evaluate(`(async () => {
      const send = (format) =>
        new Promise((resolve, reject) => {
          chrome.runtime.sendMessage({ type: "OWH_EXPORT_UNKNOWN_WORDS", format }, (response) => {
            const error = chrome.runtime.lastError;
            if (error) {
              reject(new Error(error.message));
              return;
            }
            resolve(response);
          });
        });

      return Promise.all([send("txt"), send("json")]);
    })()`)) as Array<{ ok: boolean; content?: string; error?: string }>;

    const [txtExport, jsonExport] = exports;
    if (!txtExport.ok || txtExport.content !== "before") {
      throw new Error(`Unexpected TXT unknown export: ${txtExport.error ?? txtExport.content}`);
    }
    if (!jsonExport.ok || !jsonExport.content) {
      throw new Error(`Unexpected JSON unknown export: ${jsonExport.error ?? "<empty>"}`);
    }
    const parsed = JSON.parse(jsonExport.content) as {
      words?: Array<{ canonical?: string; definition?: { source?: string } }>;
    };
    const before = parsed.words?.find((word) => word.canonical === "before");
    if (before?.definition?.source !== "mock") {
      throw new Error("JSON unknown export did not include the cached mock definition for before.");
    }
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function readPerformanceProbe(page: Page): Promise<{
  rafDeltas: number[];
  loafs: Array<{ duration: number; blockingDuration?: number }>;
}> {
  return page.evaluate(() => {
    const benchmarkWindow = window as Window & {
      __owhBenchmarkPerf?: {
        rafDeltas: number[];
        loafs: Array<{ duration: number; blockingDuration?: number }>;
      };
    };
    return benchmarkWindow.__owhBenchmarkPerf ?? { rafDeltas: [], loafs: [] };
  });
}

function stabilityFor(measurement: ScenarioMeasurement): BenchmarkStability {
  return {
    consoleErrors: measurement.consoleErrors.length,
    pageErrors: measurement.pageErrors.length,
    consoleErrorMessages: measurement.consoleErrors,
    pageErrorMessages: measurement.pageErrors,
    pageStillResponsive: measurement.pageStillResponsive
  };
}

function baselinesFor(
  noExtension: ScenarioMeasurement,
  extensionLoadedDisabled: ScenarioMeasurement,
  highlightEnabled: ScenarioMeasurement
): BenchmarkBaselines {
  return {
    noExtension: scenarioPerformance(noExtension),
    extensionLoadedDisabled: scenarioPerformance(extensionLoadedDisabled),
    highlightEnabled: scenarioPerformance(highlightEnabled),
    ratios: {
      highlightVsNoExtensionTotal: safeRatio(highlightEnabled.scenarioTotalMs, noExtension.scenarioTotalMs),
      highlightVsDisabledTotal: safeRatio(highlightEnabled.scenarioTotalMs, extensionLoadedDisabled.scenarioTotalMs),
      scrollRafP95VsNoExtension: safeRatio(highlightEnabled.scrollRafP95Ms, noExtension.scrollRafP95Ms)
    }
  };
}

function scenarioPerformance(measurement: ScenarioMeasurement): BenchmarkScenarioPerformance {
  return {
    pageLoadMs: measurement.pageLoadMs,
    scenarioTotalMs: measurement.scenarioTotalMs,
    scrollRafP95Ms: measurement.scrollRafP95Ms,
    maxSingleLongFrameMs: measurement.maxSingleLongFrameMs,
    jsHeapUsedDeltaBytes: measurement.jsHeapUsedDeltaBytes,
    layoutCountDelta: measurement.layoutCountDelta,
    recalcStyleCountDelta: measurement.recalcStyleCountDelta,
    scriptDurationDeltaMs: measurement.scriptDurationDeltaMs
  };
}

function failuresFor(
  diagnostics: Diagnostics,
  stability: BenchmarkStability,
  baselines: BenchmarkBaselines
): BenchmarkFailure[] {
  const correctness = diagnostics.correctness;
  const failures: BenchmarkFailure[] = [];

  if (
    diagnostics.errors.length > 0 ||
    correctness.missing.length > 0 ||
    correctness.falsePositive.length > 0 ||
    correctness.wrongContainer.length > 0 ||
    correctness.duplicateWrap.length > 0
  ) {
    failures.push({
      type: "correctness",
      metric: "highlight-diff",
      actual: JSON.stringify({
        errors: diagnostics.errors.length,
        missing: correctness.missing.length,
        falsePositive: correctness.falsePositive.length,
        wrongContainer: correctness.wrongContainer.length,
        duplicateWrap: correctness.duplicateWrap.length
      }),
      phase: "scan",
      hint: "Open reports/<case>/diff.json and compare expectedHighlights with actualHighlights."
    });
  }

  if (stability.consoleErrors > 0 || stability.pageErrors > 0 || !stability.pageStillResponsive) {
    failures.push({
      type: "stability",
      metric: "page-errors",
      actual: JSON.stringify(stability),
      phase: "runtime",
      hint: "Open the case page with Playwright trace or inspect console/pageerror output before changing budgets."
    });
  }

  if (baselines.highlightEnabled.maxSingleLongFrameMs > 500) {
    failures.push({
      type: "performance-budget",
      metric: "maxSingleLongFrameMs",
      actual: baselines.highlightEnabled.maxSingleLongFrameMs,
      budget: 500,
      phase: "runtime",
      hint: "Inspect scan and wrap timings, then add chunking or reduce TreeWalker scope."
    });
  }

  if (baselines.ratios.highlightVsDisabledTotal > 5) {
    failures.push({
      type: "performance-budget",
      metric: "highlightVsDisabledTotal",
      actual: Number(baselines.ratios.highlightVsDisabledTotal.toFixed(2)),
      budget: 5,
      phase: "highlight",
      hint: "Compare extension-loaded-disabled with highlight-enabled to isolate scanning and wrapping overhead."
    });
  }

  return failures;
}

async function writeCaseArtifacts(
  caseId: string,
  diagnostics: Diagnostics,
  stability: BenchmarkStability,
  baselines: BenchmarkBaselines,
  backendBaseUrl: string
): Promise<void> {
  const caseReportDir = join(reportsDir, caseId);
  await mkdir(caseReportDir, { recursive: true });
  await writeFile(join(caseReportDir, "diagnostics.json"), `${JSON.stringify(diagnostics, null, 2)}\n`, "utf8");
  await writeFile(join(caseReportDir, "stability.json"), `${JSON.stringify(stability, null, 2)}\n`, "utf8");
  await writeFile(join(caseReportDir, "baselines.json"), `${JSON.stringify(baselines, null, 2)}\n`, "utf8");
  await writeFile(join(caseReportDir, "actual-highlights.json"), `${JSON.stringify(diagnostics.actualHighlights, null, 2)}\n`, "utf8");
  await writeFile(
    join(caseReportDir, "diff.json"),
    `${JSON.stringify(
      {
        missing: diagnostics.correctness.missing,
        falsePositive: diagnostics.correctness.falsePositive,
        wrongContainer: diagnostics.correctness.wrongContainer,
        duplicateWrap: diagnostics.correctness.duplicateWrap
      },
      null,
      2
    )}\n`,
    "utf8"
  );

  const requestLogResponse = await fetch(`${backendBaseUrl}/__requests`);
  await writeFile(
    join(caseReportDir, "backend-requests.json"),
    `${JSON.stringify(redactSensitiveRequestData(await requestLogResponse.json()), null, 2)}\n`,
    "utf8"
  );
}

function redactSensitiveRequestData(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSensitiveRequestData);
  }
  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, nestedValue]) => {
      const normalizedKey = key.toLocaleLowerCase("en-US");
      if (
        ["authorization", "x-api-key", "api-key"].includes(normalizedKey) ||
        normalizedKey.includes("token") ||
        normalizedKey.includes("password") ||
        normalizedKey.includes("secret")
      ) {
        return [key, "[redacted]"];
      }
      return [key, redactSensitiveRequestData(nestedValue)];
    })
  );
}

function readSelectedCases(): string[] {
  const caseArgument = process.argv.find((arg) => arg.startsWith("--case="))?.split("=")[1];
  if (!caseArgument) {
    return defaultCases;
  }

  const cases = caseArgument.split(",").map((value) => value.trim()).filter(Boolean);
  const unknownCases = cases.filter((caseId) => !allCases.includes(caseId));
  if (unknownCases.length > 0) {
    throw new Error(`Unknown benchmark case(s): ${unknownCases.join(", ")}`);
  }
  return cases;
}

function settleMsFor(caseId: string): number {
  if (caseId === "large-static-1m") {
    return 5000;
  }
  if (caseId === "dynamic-spa" || caseId === "infinite-scroll" || caseId === "youtube-captions") {
    return 650;
  }
  return 100;
}

type ScenarioAction = "none" | "scroll" | "next-caption" | "double-click-lookup-add" | "export-unknown";

function scenarioActionFor(caseId: string): ScenarioAction {
  if (caseId === "infinite-scroll") {
    return "scroll";
  }
  if (caseId === "youtube-captions") {
    return "next-caption";
  }
  return "none";
}

function expectedHighlightsAfterActionFor(caseId: string): number | undefined {
  if (caseId === "youtube-captions") {
    return 4;
  }
  if (caseId === "infinite-scroll") {
    return 8;
  }
  return undefined;
}

type CdpSession = Awaited<ReturnType<BrowserContext["newCDPSession"]>>;

interface CdpMetricDeltas {
  jsHeapUsedDeltaBytes: number;
  layoutCountDelta: number;
  recalcStyleCountDelta: number;
  scriptDurationDeltaMs: number;
}

async function readCdpMetrics(cdp: CdpSession): Promise<Map<string, number>> {
  const response = (await cdp.send("Performance.getMetrics")) as {
    metrics: Array<{ name: string; value: number }>;
  };
  return new Map(response.metrics.map((metric) => [metric.name, metric.value]));
}

function cdpDeltaFor(before: Map<string, number>, after: Map<string, number>): CdpMetricDeltas {
  return {
    jsHeapUsedDeltaBytes: delta(after, before, "JSHeapUsedSize"),
    layoutCountDelta: delta(after, before, "LayoutCount"),
    recalcStyleCountDelta: delta(after, before, "RecalcStyleCount"),
    scriptDurationDeltaMs: delta(after, before, "ScriptDuration") * 1000
  };
}

function delta(after: Map<string, number>, before: Map<string, number>, key: string): number {
  return (after.get(key) ?? 0) - (before.get(key) ?? 0);
}

function artifactsFor(caseId: string): BenchmarkCaseReport["artifacts"] {
  return {
    diagnostics: `reports/${caseId}/diagnostics.json`,
    diff: `reports/${caseId}/diff.json`,
    stability: `reports/${caseId}/stability.json`,
    baselines: `reports/${caseId}/baselines.json`,
    backendRequests: `reports/${caseId}/backend-requests.json`,
    screenshot: `reports/${caseId}/screenshot.png`,
    trace: `reports/${caseId}/trace.zip`
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function safeRatio(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}
