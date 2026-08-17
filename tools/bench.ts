import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { startBenchSite } from "../apps/bench-site/src/server.js";
import { startMockBackend } from "../apps/mock-backend/src/server.js";
import {
  benchmarkCorrectnessFromDiagnostics,
  benchmarkCorrectnessIsClean,
  captionTeardownResidueIsClean,
  type BenchmarkBaselines,
  type BenchmarkCaseReport,
  type BenchmarkFeatureMetrics,
  type BenchmarkFailure,
  type BenchmarkReport,
  type BenchmarkScenarioPerformance,
  type BenchmarkStability,
  type CaptionBenchmarkMetrics,
  type CaptionNativeDomInvariantEvidence,
  summarizeBenchmarkReport
} from "../packages/benchmark-schema/src/index.js";
import { createEmptyLookupCacheStore } from "../packages/local-wordbook/src/index.js";
import {
  type Diagnostics,
  readDiagnostics,
  waitForCleanDiagnostics,
  waitForCleanDiagnosticsCount,
  waitForYouTubeCaptionsDisposed
} from "../packages/test-harness/src/diagnostics.js";
import { getExtensionId, launchExtensionContext, setExtensionStorage } from "../packages/test-harness/src/extension.js";
import { extensionDistDir, reportsDir } from "../packages/test-harness/src/paths.js";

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
const extensionVersion = await readBuiltExtensionVersion();

await mkdir(reportsDir, { recursive: true });
await removeLegacyTraceArtifacts(reportsDir);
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
    await rm(caseReportDir, { recursive: true, force: true });
    await mkdir(caseReportDir, { recursive: true });
    const screenshotPath = join(caseReportDir, "screenshot.png");
    await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
    await setExtensionStorage(disabledExtension.context, disabledStorageFor(caseConfig));
    await setExtensionStorage(enabledExtension.context, enabledStorageFor(caseConfig));

    const url = `${benchSite.baseUrl}/cases/${caseConfig.urlCaseId}.html`;
    const noExtension = await measureScenario(noExtensionContext, url, {
      expectDiagnostics: false,
      settleMs: settleMsFor(caseId),
      scenarioAction: baselineScenarioActionFor(caseConfig.scenarioAction),
      expectedHighlightsAfterAction: expectedHighlightsAfterActionFor(caseId)
    });
    const extensionLoadedDisabled = await measureScenario(
      disabledExtension.context,
      url,
      {
        expectDiagnostics: false,
        settleMs: settleMsFor(caseId),
        scenarioAction: baselineScenarioActionFor(caseConfig.scenarioAction),
        expectedHighlightsAfterAction: expectedHighlightsAfterActionFor(caseId)
      }
    );
    const highlightEnabled = await measureScenario(enabledExtension.context, url, {
      expectDiagnostics: true,
      settleMs: settleMsFor(caseId),
      scenarioAction: caseConfig.scenarioAction,
      expectedHighlightsAfterAction: expectedHighlightsAfterActionFor(caseId),
      screenshotPath
    });

    const diagnostics = highlightEnabled.diagnostics;
    if (!diagnostics) {
      throw new Error(`Missing diagnostics for ${caseId}.`);
    }

    const correctnessDiagnostics = caseId === "youtube-captions"
      ? highlightEnabled.correctnessDiagnostics
      : diagnostics;
    if (!correctnessDiagnostics) {
      throw new Error(`Missing correctness diagnostics for ${caseId}.`);
    }
    const correctness = benchmarkCorrectnessFromDiagnostics(correctnessDiagnostics);
    const stability = stabilityFor(highlightEnabled);
    const baselines = baselinesFor(noExtension, extensionLoadedDisabled, highlightEnabled);
    const featureMetrics = featureMetricsFor(caseId, diagnostics, highlightEnabled.youtubeCaptionEvidence);
    const failures = failuresFor(caseId, correctnessDiagnostics, stability, baselines, featureMetrics);

    await writeCaseArtifacts(
      caseId,
      diagnostics,
      correctnessDiagnostics,
      stability,
      baselines,
      mockBackend.baseUrl
    );

    reports.push({
      status: failures.length > 0 ? "fail" : "pass",
      caseId,
      browser: "chromium",
      extensionVersion,
      correctness,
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
      ...(featureMetrics ? { featureMetrics } : {}),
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
  correctnessDiagnostics?: Diagnostics;
  youtubeCaptionEvidence?: YouTubeCaptionScenarioEvidence;
}

interface YouTubeCaptionScenarioEvidence {
  nativeCaptionDomInvariantPassed: boolean;
  nativeCaptionDomEvidence: CaptionNativeDomInvariantEvidence;
}

interface YouTubeCaptionLifecycleResult {
  evidence: YouTubeCaptionScenarioEvidence;
  correctnessDiagnostics?: Diagnostics;
  teardownDiagnostics?: Diagnostics;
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
        importedWordList: importedWordListFixture(["resilient"]),
        unknownWordList: null,
        lookupCacheByWord: createEmptyLookupCacheStore(),
        wordbookRevision: "imported-benchmark"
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

  if (caseId === "youtube-captions") {
    return {
      caseId,
      urlCaseId: caseId,
      scenarioAction: "youtube-caption-lifecycle",
      storage: {
        ...baseStorage,
        providerId: "backend",
        importedWordList: null,
        unknownWordList: null,
        lookupCacheByWord: createEmptyLookupCacheStore(),
        wordbookRevision: null,
        youtubeCaptionsEnabled: true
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
    enableLocalhostByDefault: false,
    ...(config.caseId === "youtube-captions" ? { siteAllowlist: [] } : {})
  };
}

function enabledStorageFor(config: BenchmarkCaseConfig): Record<string, unknown> {
  return {
    ...config.storage,
    enableLocalhostByDefault: config.caseId === "youtube-captions" ? false : true,
    ...(config.caseId === "youtube-captions"
      ? { siteAllowlist: ["127.0.0.1"], youtubeCaptionsEnabled: true }
      : {})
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
  }
): Promise<ScenarioMeasurement> {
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

    let youtubeCaptionEvidence: YouTubeCaptionScenarioEvidence | undefined;
    let correctnessDiagnostics: Diagnostics | undefined;
    let lifecycleDiagnostics: Diagnostics | undefined;
    if (options.scenarioAction === "scroll") {
      await runScrollSmoke(page);
    } else if (options.scenarioAction === "youtube-caption-lifecycle") {
      const lifecycle = await runYouTubeCaptionLifecycle(page, options.expectDiagnostics);
      youtubeCaptionEvidence = lifecycle.evidence;
      correctnessDiagnostics = lifecycle.correctnessDiagnostics;
      lifecycleDiagnostics = lifecycle.teardownDiagnostics;
    } else if (options.scenarioAction === "double-click-lookup-add") {
      await runDoubleClickLookupAdd(page);
    } else if (options.scenarioAction === "export-unknown") {
      await assertUnknownExport(context);
    }

    let diagnostics = lifecycleDiagnostics;
    if (options.expectDiagnostics) {
      if (!diagnostics) {
        try {
          diagnostics =
            options.expectedHighlightsAfterAction === undefined
              ? await waitForCleanDiagnostics(page, Math.max(5000, options.settleMs + 2500))
              : await waitForCleanDiagnosticsCount(page, options.expectedHighlightsAfterAction, Math.max(5000, options.settleMs + 2500));
        } catch {
          diagnostics = await readDiagnostics(page);
        }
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
      diagnostics,
      correctnessDiagnostics,
      youtubeCaptionEvidence
    };
  } finally {
    await cdp.detach().catch(() => undefined);
    await page.close().catch(() => undefined);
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

async function runYouTubeCaptionLifecycle(
  page: Page,
  expectDiagnostics: boolean
): Promise<YouTubeCaptionLifecycleResult> {
  const video = page.locator("#fixture-video");
  await video.waitFor({ state: "attached", timeout: 5000 });

  if (expectDiagnostics) {
    await waitForCleanDiagnosticsCount(page, 2, 10_000);
    await page.locator("[data-owh-caption-overlay='range-overlay']").waitFor({ state: "attached", timeout: 5000 });
    await page.getByRole("button", { name: "Look up resilient" }).waitFor({ state: "visible", timeout: 5000 });
  } else {
    await page.locator("#caption-layer > .caption-window").waitFor({ state: "visible", timeout: 5000 });
  }
  await captureNativeCaptionDomIdentity(page);

  await video.evaluate(async (element) => {
    const media = element as HTMLVideoElement;
    if (media.paused) {
      await media.play();
    }
  });

  const hoverTarget = expectDiagnostics
    ? page.getByRole("button", { name: "Look up The" })
    : page.locator("#fixture-playback-target");
  await hoverTarget.hover();
  if (expectDiagnostics) {
    await page.waitForFunction(() => {
      const videoElement = document.getElementById("fixture-video") as HTMLVideoElement | null;
      const node = document.getElementById("__owh_diagnostics__");
      if (!videoElement?.paused || !node?.textContent) {
        return false;
      }
      const diagnostics = JSON.parse(node.textContent);
      return diagnostics.youtubeCaptions?.playback?.owned === true &&
        diagnostics.youtubeCaptions?.metrics?.pauseIntentSampleCount >= 1 &&
        diagnostics.youtubeCaptions?.metrics?.pauseEventSampleCount >= 1;
    });
  } else {
    await page.waitForTimeout(180);
  }

  await page.mouse.move(1, 1);
  if (expectDiagnostics) {
    await page.waitForFunction(() => {
      const videoElement = document.getElementById("fixture-video") as HTMLVideoElement | null;
      return videoElement?.paused === false;
    });
  } else {
    await page.waitForTimeout(260);
  }

  const originalNativeEvidence = await readOriginalNativeCaptionDomEvidence(page);

  await page.locator("#next-caption").click();
  let correctnessDiagnostics: Diagnostics | undefined;
  if (expectDiagnostics) {
    correctnessDiagnostics = await waitForCleanDiagnosticsCount(page, 4, 10_000);
  } else {
    await page.waitForFunction(() => document.body.dataset.owhYoutubeFixtureState === "updated");
  }
  const updatedNativeEvidence = await readUpdatedNativeCaptionDomEvidence(page);
  const nativeCaptionDomEvidence: CaptionNativeDomInvariantEvidence = {
    ...originalNativeEvidence,
    ...updatedNativeEvidence
  };

  await page.locator("#dispose-caption").click();
  let teardownDiagnostics: Diagnostics | undefined;
  if (expectDiagnostics) {
    teardownDiagnostics = await waitForYouTubeCaptionsDisposed(page, 10_000);
  } else {
    await page.waitForFunction(() => document.body.dataset.owhYoutubeFixtureState === "disposed");
  }

  return {
    evidence: {
      nativeCaptionDomInvariantPassed: nativeCaptionDomEvidencePassed(nativeCaptionDomEvidence),
      nativeCaptionDomEvidence
    },
    correctnessDiagnostics,
    teardownDiagnostics
  };
}

async function captureNativeCaptionDomIdentity(page: Page): Promise<void> {
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#caption-layer > .caption-window");
    if (!root) {
      throw new Error("The native caption root is unavailable.");
    }
    type ProbeRecord = {
      node: Node;
      children: Node[];
      textData: string | null;
      attributes: Array<[string, string]>;
    };
    const records: ProbeRecord[] = [];
    const pending: Node[] = [root];
    while (pending.length > 0) {
      const node = pending.pop() as Node;
      const children = Array.from(node.childNodes);
      records.push({
        node,
        children,
        textData: node.nodeType === Node.TEXT_NODE ? node.nodeValue : null,
        attributes: node instanceof Element
          ? Array.from(node.attributes, (attribute) => [attribute.name, attribute.value] as [string, string])
            .sort(([left], [right]) => left.localeCompare(right))
          : []
      });
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push(children[index]);
      }
    }
    const probe = {
      root,
      records,
      mutationCount: 0,
      observer: null as MutationObserver | null
    };
    probe.observer = new MutationObserver((mutations) => {
      probe.mutationCount += mutations.length;
    });
    probe.observer.observe(root, { attributes: true, characterData: true, childList: true, subtree: true });
    (window as Window & { __owhBenchmarkNativeCaptionProbe?: typeof probe }).__owhBenchmarkNativeCaptionProbe = probe;
  });
}

async function readOriginalNativeCaptionDomEvidence(
  page: Page
): Promise<Pick<CaptionNativeDomInvariantEvidence,
  | "originalElementCount"
  | "originalTextCount"
  | "originalRootIdentityPreserved"
  | "originalElementIdentityPreserved"
  | "originalTextIdentityPreserved"
  | "originalChildStructurePreserved"
  | "originalTextDataPreserved"
  | "originalAttributeDataPreserved"
  | "originalMutationCount"
>> {
  return page.evaluate(() => {
    type ProbeRecord = {
      node: Node;
      children: Node[];
      textData: string | null;
      attributes: Array<[string, string]>;
    };
    const probe = (window as Window & {
      __owhBenchmarkNativeCaptionProbe?: {
        root: HTMLElement;
        records: ProbeRecord[];
        mutationCount: number;
      };
    }).__owhBenchmarkNativeCaptionProbe;
    const currentRoot = document.querySelector<HTMLElement>("#caption-layer > .caption-window");
    if (!probe || !currentRoot) {
      return {
        originalElementCount: 0,
        originalTextCount: 0,
        originalRootIdentityPreserved: false,
        originalElementIdentityPreserved: false,
        originalTextIdentityPreserved: false,
        originalChildStructurePreserved: false,
        originalTextDataPreserved: false,
        originalAttributeDataPreserved: false,
        originalMutationCount: -1
      };
    }
    const currentNodes: Node[] = [];
    const pending: Node[] = [currentRoot];
    while (pending.length > 0) {
      const node = pending.pop() as Node;
      currentNodes.push(node);
      const children = Array.from(node.childNodes);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push(children[index]);
      }
    }
    const elementIndexes = probe.records.flatMap((record, index) =>
      record.node.nodeType === Node.ELEMENT_NODE ? [index] : []
    );
    const textIndexes = probe.records.flatMap((record, index) =>
      record.node.nodeType === Node.TEXT_NODE ? [index] : []
    );
    return {
      originalElementCount: elementIndexes.length,
      originalTextCount: textIndexes.length,
      originalRootIdentityPreserved: currentRoot.isSameNode(probe.root),
      originalElementIdentityPreserved: elementIndexes.length > 0 && elementIndexes.every((index) => Boolean(
        currentNodes[index]?.isSameNode(probe.records[index].node) && probe.records[index].node.isConnected
      )),
      originalTextIdentityPreserved: textIndexes.length > 0 && textIndexes.every((index) => Boolean(
        currentNodes[index]?.isSameNode(probe.records[index].node) && probe.records[index].node.isConnected
      )),
      originalChildStructurePreserved: probe.records.every((record) => {
        const children = Array.from(record.node.childNodes);
        return children.length === record.children.length &&
          children.every((child, index) => child.isSameNode(record.children[index]));
      }),
      originalTextDataPreserved: textIndexes.every(
        (index) => probe.records[index].node.nodeValue === probe.records[index].textData
      ),
      originalAttributeDataPreserved: elementIndexes.every((index) => {
        const node = probe.records[index].node;
        const attributes: Array<[string, string]> = node instanceof Element
          ? Array.from(node.attributes, (attribute) => [attribute.name, attribute.value] as [string, string])
            .sort(([left], [right]) => left.localeCompare(right))
          : [];
        return JSON.stringify(attributes) === JSON.stringify(probe.records[index].attributes);
      }),
      originalMutationCount: probe.mutationCount
    };
  });
}

async function readUpdatedNativeCaptionDomEvidence(
  page: Page
): Promise<Pick<CaptionNativeDomInvariantEvidence, "updatedRootReplaced" | "updatedRootHasNoExtensionWrap">> {
  return page.evaluate(() => {
    const probe = (window as Window & {
      __owhBenchmarkNativeCaptionProbe?: { root: HTMLElement };
    }).__owhBenchmarkNativeCaptionProbe;
    const root = document.querySelector<HTMLElement>("#caption-layer > .caption-window");
    const elements = root ? [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))] : [];
    const textWalker = root ? document.createTreeWalker(root, NodeFilter.SHOW_TEXT) : null;
    const hasText = Boolean(textWalker?.nextNode());
    const hasExtensionWrap = elements.some((element) =>
      element.classList.contains("owh-highlight") ||
      element.hasAttribute("data-owh-canonical") ||
      element.hasAttribute("data-owh-word-id") ||
      element.hasAttribute("data-owh-occurrence")
    );
    return {
      updatedRootReplaced: Boolean(probe && root && !root.isSameNode(probe.root) && !probe.root.isConnected),
      updatedRootHasNoExtensionWrap: Boolean(root && elements.length > 0 && hasText && !hasExtensionWrap)
    };
  });
}

function nativeCaptionDomEvidencePassed(evidence: CaptionNativeDomInvariantEvidence): boolean {
  return evidence.originalElementCount > 0 &&
    evidence.originalTextCount > 0 &&
    evidence.originalRootIdentityPreserved &&
    evidence.originalElementIdentityPreserved &&
    evidence.originalTextIdentityPreserved &&
    evidence.originalChildStructurePreserved &&
    evidence.originalTextDataPreserved &&
    evidence.originalAttributeDataPreserved &&
    evidence.originalMutationCount === 0 &&
    evidence.updatedRootReplaced &&
    evidence.updatedRootHasNoExtensionWrap;
}

async function runDoubleClickLookupAdd(page: Page): Promise<void> {
  await page.locator("[data-owh-canonical='resilient']").waitFor({ state: "visible", timeout: 5000 });
  await doubleClickWord(page, "before");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await trigger.waitFor({ state: "visible", timeout: 5000 });
  await trigger.click();
  const popup = page.locator("[data-owh-popup]");
  await popup.waitFor({ state: "visible", timeout: 5000 });
  await page.locator("[data-owh-popup][data-state='success']").waitFor({ state: "visible", timeout: 5000 });
  const addButton = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
  try {
    await addButton.locator("[data-owh-wordbook-icon='add']").waitFor({ state: "visible", timeout: 5000 });
    await addButton.click({ timeout: 5000 });
  } catch (error) {
    const popupText = await popup.textContent().catch(() => "<unavailable>");
    throw new Error(`Unable to click Add to wordbook in lookup popup. popup=${popupText}; ${String(error)}`);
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
  const point = await page.evaluate((targetWord) => {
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
      return { x: rect.left + 1, y: rect.top + 1 };
    }
    throw new Error(`Unable to find word: ${targetWord}`);
  }, word);
  await page.mouse.dblclick(point.x, point.y);
}

async function readBuiltExtensionVersion(): Promise<string> {
  const manifest = JSON.parse(
    await readFile(join(extensionDistDir, "manifest.json"), "utf8")
  ) as { version?: unknown };
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new Error("Built extension manifest is missing a valid version.");
  }
  return manifest.version;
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

function featureMetricsFor(
  caseId: string,
  diagnostics: Diagnostics,
  evidence?: YouTubeCaptionScenarioEvidence
): BenchmarkFeatureMetrics | undefined {
  if (caseId !== "youtube-captions") {
    return undefined;
  }
  const youtubeCaptions = captionBenchmarkMetricsFor(diagnostics, evidence);
  return youtubeCaptions ? { youtubeCaptions } : undefined;
}

function captionBenchmarkMetricsFor(
  diagnostics: Diagnostics,
  evidence?: YouTubeCaptionScenarioEvidence
): CaptionBenchmarkMetrics | null {
  const youtube = (diagnostics as unknown as {
    youtubeCaptions?: {
      counters?: Record<string, unknown>;
      metrics?: Record<string, unknown>;
      teardown?: { lastDisposedSessionResidue?: Record<string, unknown> };
    };
  }).youtubeCaptions;
  const counters = youtube?.counters;
  const metrics = youtube?.metrics;
  const residue = youtube?.teardown?.lastDisposedSessionResidue;
  const numericValues = [
    metrics?.reconcileSampleCount,
    counters?.reconcileCount,
    metrics?.reconcileP50Ms,
    metrics?.reconcileP95Ms,
    metrics?.geometrySampleCount,
    metrics?.geometryMeasureP95Ms,
    metrics?.pauseIntentP95Ms,
    metrics?.pauseIntentSampleCount,
    metrics?.pauseEventLatencyP95Ms,
    metrics?.pauseEventSampleCount,
    metrics?.resumeLatencyP95Ms,
    metrics?.resumeSampleCount,
    metrics?.maxLogicalHandles,
    metrics?.maxHitboxes,
    metrics?.maxPendingRafPerScheduler,
    counters?.reservedPlayerPruneCount,
    counters?.reservedPlayerLegacyTextNodesVisited,
    counters?.reservedPlayerLegacyWrapCount,
    counters?.staleLookupMessagesDropped,
    metrics?.disposedSessionCount,
    residue?.observers,
    residue?.listeners,
    residue?.timers,
    residue?.raf,
    residue?.overlayNodes,
    residue?.activeLease
  ];
  if (
    numericValues.some((value) => typeof value !== "number" || !Number.isFinite(value)) ||
    typeof metrics?.nativeCaptionDomInvariantPassed !== "boolean" ||
    !evidence?.nativeCaptionDomEvidence
  ) {
    return null;
  }

  return {
    reconcileSampleCount: Number(metrics.reconcileSampleCount),
    reconcileCount: Number(counters!.reconcileCount),
    reconcileP50Ms: Number(metrics.reconcileP50Ms),
    reconcileP95Ms: Number(metrics.reconcileP95Ms),
    geometrySampleCount: Number(metrics.geometrySampleCount),
    geometryMeasureP95Ms: Number(metrics.geometryMeasureP95Ms),
    pauseIntentP95Ms: Number(metrics.pauseIntentP95Ms),
    pauseIntentSampleCount: Number(metrics.pauseIntentSampleCount),
    pauseEventLatencyP95Ms: Number(metrics.pauseEventLatencyP95Ms),
    pauseEventSampleCount: Number(metrics.pauseEventSampleCount),
    resumeLatencyP95Ms: Number(metrics.resumeLatencyP95Ms),
    resumeSampleCount: Number(metrics.resumeSampleCount),
    maxLogicalHandles: Number(metrics.maxLogicalHandles),
    maxHitboxes: Number(metrics.maxHitboxes),
    maxPendingRafPerScheduler: Number(metrics.maxPendingRafPerScheduler),
    reservedPlayerPruneCount: Number(counters!.reservedPlayerPruneCount),
    reservedPlayerLegacyTextNodesVisited: Number(counters!.reservedPlayerLegacyTextNodesVisited),
    reservedPlayerLegacyWrapCount: Number(counters!.reservedPlayerLegacyWrapCount),
    staleLookupMessagesDropped: Number(counters!.staleLookupMessagesDropped),
    nativeCaptionDomInvariantPassed:
      metrics.nativeCaptionDomInvariantPassed === true &&
      evidence.nativeCaptionDomInvariantPassed === true &&
      nativeCaptionDomEvidencePassed(evidence.nativeCaptionDomEvidence),
    nativeCaptionDomEvidence: evidence.nativeCaptionDomEvidence,
    disposedSessionCount: Number(metrics.disposedSessionCount),
    teardownResidue: {
      observers: Number(residue!.observers),
      listeners: Number(residue!.listeners),
      timers: Number(residue!.timers),
      raf: Number(residue!.raf),
      overlayNodes: Number(residue!.overlayNodes),
      activeLease: Number(residue!.activeLease)
    }
  };
}

function failuresFor(
  caseId: string,
  diagnostics: Diagnostics,
  stability: BenchmarkStability,
  baselines: BenchmarkBaselines,
  featureMetrics?: BenchmarkFeatureMetrics
): BenchmarkFailure[] {
  const correctness = diagnostics.correctness;
  const failures: BenchmarkFailure[] = [];

  if (
    diagnostics.errors.length > 0 ||
    correctness.expected !== correctness.actual ||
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
        expected: correctness.expected,
        actual: correctness.actual,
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
      hint: "Inspect console/pageerror output, the case screenshot, and deterministic JSON artifacts before changing budgets."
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

  if (caseId === "youtube-captions") {
    if (!benchmarkCorrectnessIsClean(diagnostics, { requireNonzero: true })) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-correctness-snapshot",
        actual: JSON.stringify(benchmarkCorrectnessFromDiagnostics(diagnostics)),
        phase: "scenario",
        hint: "Capture the clean nonzero diagnostics snapshot after the updated caption reaches four highlights, before disposal."
      });
    }
    const caption = featureMetrics?.youtubeCaptions;
    if (!caption) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-diagnostics-schema",
        actual: "missing-or-invalid",
        phase: "diagnostics",
        hint: "Inspect diagnostics.youtubeCaptions and preserve every CaptionBenchmarkMetrics field."
      });
      return failures;
    }

    const missingSamples = Object.fromEntries(
      Object.entries({
        reconcileSampleCount: caption.reconcileSampleCount,
        geometrySampleCount: caption.geometrySampleCount,
        pauseIntentSampleCount: caption.pauseIntentSampleCount,
        pauseEventSampleCount: caption.pauseEventSampleCount,
        resumeSampleCount: caption.resumeSampleCount,
        disposedSessionCount: caption.disposedSessionCount,
        maxLogicalHandles: caption.maxLogicalHandles,
        maxHitboxes: caption.maxHitboxes
      }).filter(([, value]) => value < 1)
    );
    if (Object.keys(missingSamples).length > 0) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-samples",
        actual: JSON.stringify(missingSamples),
        phase: "scenario",
        hint: "Run initial overlay, pause, resume, caption mutation, and session disposal; zero defaults are not samples."
      });
    }

    if (
      caption.reservedPlayerLegacyTextNodesVisited !== 0 ||
      caption.reservedPlayerLegacyWrapCount !== 0
    ) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-no-wrap",
        actual: JSON.stringify({
          reservedPlayerLegacyTextNodesVisited: caption.reservedPlayerLegacyTextNodesVisited,
          reservedPlayerLegacyWrapCount: caption.reservedPlayerLegacyWrapCount
        }),
        phase: "scan",
        hint: "The reserved player subtree must never fall back to legacy scanning or DOM-span wrapping."
      });
    }

    if (!caption.nativeCaptionDomInvariantPassed) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-native-dom-invariant",
        actual: JSON.stringify(caption.nativeCaptionDomEvidence),
        phase: "runtime",
        hint: "Inspect original Element/Text identity and data before mutation, then verify the replacement root has no extension wrapping."
      });
    }

    if (caption.maxPendingRafPerScheduler < 0 || caption.maxPendingRafPerScheduler > 1) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-pending-raf",
        actual: caption.maxPendingRafPerScheduler,
        phase: "runtime",
        hint: "Each caption scheduler may own at most one pending animation frame."
      });
    }

    const nonzeroResidue = Object.fromEntries(
      Object.entries(caption.teardownResidue).filter(([, value]) => value !== 0)
    );
    if (!captionTeardownResidueIsClean(caption.teardownResidue)) {
      failures.push({
        type: "correctness",
        metric: "youtube-caption-teardown-residue",
        actual: JSON.stringify(nonzeroResidue),
        phase: "teardown",
        hint: "Dispose the caption session and remove its observers, listeners, timers, rAF, overlays, and playback lease."
      });
    }
  }

  return failures;
}

async function writeCaseArtifacts(
  caseId: string,
  diagnostics: Diagnostics,
  correctnessDiagnostics: Diagnostics,
  stability: BenchmarkStability,
  baselines: BenchmarkBaselines,
  backendBaseUrl: string
): Promise<void> {
  const caseReportDir = join(reportsDir, caseId);
  await mkdir(caseReportDir, { recursive: true });
  await writeFile(join(caseReportDir, "diagnostics.json"), `${JSON.stringify(diagnostics, null, 2)}\n`, "utf8");
  if (caseId === "youtube-captions") {
    await writeFile(
      join(caseReportDir, "correctness-diagnostics.json"),
      `${JSON.stringify(correctnessDiagnostics, null, 2)}\n`,
      "utf8"
    );
  }
  await writeFile(join(caseReportDir, "stability.json"), `${JSON.stringify(stability, null, 2)}\n`, "utf8");
  await writeFile(join(caseReportDir, "baselines.json"), `${JSON.stringify(baselines, null, 2)}\n`, "utf8");
  await writeFile(
    join(caseReportDir, "actual-highlights.json"),
    `${JSON.stringify(correctnessDiagnostics.actualHighlights, null, 2)}\n`,
    "utf8"
  );
  await writeFile(
    join(caseReportDir, "diff.json"),
    `${JSON.stringify(
      {
        missing: correctnessDiagnostics.correctness.missing,
        falsePositive: correctnessDiagnostics.correctness.falsePositive,
        wrongContainer: correctnessDiagnostics.correctness.wrongContainer,
        duplicateWrap: correctnessDiagnostics.correctness.duplicateWrap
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

type ScenarioAction =
  | "none"
  | "scroll"
  | "youtube-caption-lifecycle"
  | "double-click-lookup-add"
  | "export-unknown";

function baselineScenarioActionFor(action: ScenarioAction): ScenarioAction {
  return action === "youtube-caption-lifecycle" ? action : "none";
}

function scenarioActionFor(caseId: string): ScenarioAction {
  if (caseId === "infinite-scroll") {
    return "scroll";
  }
  if (caseId === "youtube-captions") {
    return "youtube-caption-lifecycle";
  }
  return "none";
}

function expectedHighlightsAfterActionFor(caseId: string): number | undefined {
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
    ...(caseId === "youtube-captions"
      ? { correctnessDiagnostics: `reports/${caseId}/correctness-diagnostics.json` }
      : {}),
    diff: `reports/${caseId}/diff.json`,
    stability: `reports/${caseId}/stability.json`,
    baselines: `reports/${caseId}/baselines.json`,
    backendRequests: `reports/${caseId}/backend-requests.json`,
    screenshot: `reports/${caseId}/screenshot.png`
  };
}

async function removeLegacyTraceArtifacts(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await removeLegacyTraceArtifacts(path);
    } else if (entry.isFile() && entry.name.toLocaleLowerCase("en-US") === "trace.zip") {
      await rm(path, { force: true });
    }
  }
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
