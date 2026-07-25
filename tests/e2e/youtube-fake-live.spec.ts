import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import {
  readDiagnostics,
  waitForCleanDiagnosticsCount,
  waitForYouTubeCaptionsDisposed
} from "../../packages/test-harness/src/diagnostics.js";
import { launchExtensionContext, setExtensionStorage } from "../../packages/test-harness/src/extension.js";

let benchSite: StartedBenchSite;
let mockBackend: StartedMockBackend;
let context: BrowserContext;

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  mockBackend = await startMockBackend({ port: 0 });
  context = (await launchExtensionContext()).context;
  await enableYouTubeFixture();
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await mockBackend?.close();
});

test("fake-live captions preserve native DOM across overlay interaction and reconcile their lifecycle", async () => {
  test.setTimeout(45_000);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const page = await context.newPage();
  await installNativeCaptionProbe(page);
  await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);
  await page.locator("#fixture-video").evaluate((element) => (element as HTMLVideoElement).pause());
  await setExtensionStorage(context, { youtubeCaptionsEnabled: true });

  const initial = await waitForCleanDiagnosticsCount(page, 2, 10_000);
  await page.locator("#fixture-video").evaluate(async (element) => {
    await (element as HTMLVideoElement).play();
  });
  expect(initial.youtubeCaptions.activation).toMatchObject({
    activationKind: "synthetic-test",
    routeEligible: false,
    syntheticBoundaryEligible: true,
    siteEnabled: true,
    featureEnabled: true,
    effectiveSourceDesired: true
  });
  expect(initial.youtubeCaptions.source).toMatchObject({
    adapterId: "youtube-captions",
    rendererId: "range-overlay",
    health: "active"
  });
  expect(initial.youtubeCaptions.guard).toMatchObject({
    boundaryState: "reserved",
    playerReserved: true,
    claimedRootCount: 1
  });
  expect(initial.youtubeCaptions.overlay).toEqual({
    logicalHandleCount: 5,
    visualRectCount: 2,
    hitboxCount: 5
  });
  expect(initial.youtubeCaptions.counters).toMatchObject({
    reservedPlayerLegacyTextNodesVisited: 0,
    reservedPlayerLegacyWrapCount: 0
  });
  expect(initial.youtubeCaptions.metrics.nativeCaptionDomInvariantPassed).toBe(true);
  expect(await nativeCaptionProbeIsIntact(page)).toBe(true);
  await expect(page.locator("#movie_player .owh-highlight, #movie_player [data-owh-canonical]")).toHaveCount(0);
  await expect(page.locator("#movie_player span.owh-highlight")).toHaveCount(0);
  await expect(page.locator("[data-owh-caption-visual]")).toHaveCount(2);
  await expect(page.locator("[data-owh-interaction-target='caption-highlight']")).toHaveCount(2);
  await expect(page.locator("[data-owh-interaction-target='caption-word']")).toHaveCount(3);

  const popup = page.locator("[data-owh-popup]");
  await activateCaptionTarget(page, page.getByRole("button", { name: "Look up resilient" }));
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup.getByRole("button", { name: /add to (?:unknown words|learning)/i })).toHaveCount(0);
  expect(await nativeCaptionProbeIsIntact(page)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);

  await installSlowCaption(page);
  await waitForCleanDiagnosticsCount(page, 2, 10_000);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await activateCaptionTarget(page, page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up timeout']"
  ));
  await expect(popup).toHaveAttribute("data-state", "loading");
  await clickFixtureAction(page, "#next-caption");
  await expect(popup).toHaveCount(0);

  const updated = await waitForCleanDiagnosticsCount(page, 4, 10_000);
  await expect.poll(
    async () => (await readDiagnostics(page)).youtubeCaptions.counters.staleLookupMessagesDropped,
    { timeout: 5_000 }
  ).toBeGreaterThan(0);
  expect(updated.youtubeCaptions.frame.revision).toBeGreaterThan(initial.youtubeCaptions.frame.revision ?? 0);
  expect(updated.youtubeCaptions.overlay.logicalHandleCount).toBe(8);
  await expect(page.locator("[data-owh-caption-visual]")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Look up studies" })).toBeVisible();
  expect(await currentCaptionRootHasNoExtensionWrap(page)).toBe(true);

  const updatedRevision = updated.youtubeCaptions.frame.revision;
  const updatedSurfaceEpoch = updated.youtubeCaptions.frame.surfaceEpoch ?? 0;
  await rememberCurrentCaptionRoot(page);
  await clickFixtureAction(page, "#rebuild-caption");
  await page.waitForFunction(
    (previousEpoch) => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      const diagnostics = JSON.parse(node.textContent);
      return diagnostics.youtubeCaptions?.frame?.surfaceEpoch > previousEpoch;
    },
    updatedSurfaceEpoch
  );
  const rebuilt = await readDiagnostics(page);
  expect(rebuilt.youtubeCaptions.frame.revision).toBe(updatedRevision);
  expect(rebuilt.youtubeCaptions.frame.surfaceEpoch).toBeGreaterThan(updatedSurfaceEpoch);
  expect(await currentCaptionRootWasReplaced(page)).toBe(true);
  await expect(page.locator("[data-owh-caption-visual]")).toHaveCount(4);
  await expect(page.locator("#movie_player .owh-highlight, #movie_player [data-owh-canonical]")).toHaveCount(0);

  await clickFixtureAction(page, "#hide-caption");
  const hidden = await waitForCleanDiagnosticsCount(page, 0, 10_000);
  expect(hidden.youtubeCaptions.frame).toMatchObject({
    segmentId: null,
    revision: null,
    matchUnitCount: 0,
    textLength: 0
  });
  await expect(page.locator("body")).toHaveAttribute("data-owh-youtube-fixture-state", "hidden");
  await expect(page.locator(
    "[data-owh-caption-visual], [data-owh-interaction-target='caption-highlight'], [data-owh-interaction-target='caption-word']"
  )).toHaveCount(0);

  await clickFixtureAction(page, "#dispose-caption");
  await expect(page.locator("body")).toHaveAttribute("data-owh-youtube-fixture-state", "disposed");
  const disposed = await waitForYouTubeCaptionsDisposed(page, 10_000);
  expect(disposed.youtubeCaptions.metrics.disposedSessionCount).toBeGreaterThanOrEqual(1);
  expect(disposed.youtubeCaptions.teardown.lastDisposedSessionResidue).toMatchObject({
    timers: 0,
    overlayNodes: 0,
    activeLease: 0
  });
  await expect(page.locator(
    "[data-owh-caption-portal], [data-owh-caption-overlay], [data-owh-caption-history-window]"
  )).toHaveCount(0);
  await expect(page.locator("#movie_player")).toHaveCount(0);
  await page.close();
});

async function enableYouTubeFixture(): Promise<void> {
  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    backendBaseUrl: mockBackend.apiBaseUrl,
    authToken: "test-token",
    providerId: "backend",
    enabledDictionaryProviderIds: ["backend"],
    enabledTranslationProviderIds: [],
    diagnosticsEnabled: true,
    enableAllSites: false,
    enableLocalhostByDefault: false,
    siteAllowlist: ["127.0.0.1"],
    siteBlocklist: [],
    youtubeCaptionsEnabled: false,
    sendContext: true
  });
}

async function installNativeCaptionProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const root = document.querySelector<HTMLElement>("#caption-layer > .caption-window");
      if (!root) {
        return;
      }
      type ProbeRecord = {
        node: Node;
        children: Node[];
        textData: string | null;
        attributes: Array<[string, string]>;
      };
      const records: ProbeRecord[] = [];
      const visit = (node: Node): void => {
        records.push({
          node,
          children: Array.from(node.childNodes),
          textData: node.nodeType === Node.TEXT_NODE ? node.nodeValue : null,
          attributes: node instanceof Element
            ? Array.from(node.attributes, (attribute) => [attribute.name, attribute.value] as [string, string])
              .sort(([left], [right]) => left.localeCompare(right))
            : []
        });
        for (const child of node.childNodes) {
          visit(child);
        }
      };
      visit(root);
      const probe = {
        root,
        records,
        mutationCount: 0,
        observer: null as MutationObserver | null
      };
      probe.observer = new MutationObserver((records) => {
        probe.mutationCount += records.length;
      });
      probe.observer.observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
      (window as Window & { __owhNativeCaptionProbe?: typeof probe }).__owhNativeCaptionProbe = probe;
    }, { once: true });
  });
}

async function nativeCaptionProbeIsIntact(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const probe = (window as Window & {
      __owhNativeCaptionProbe?: {
        root: HTMLElement;
        records: Array<{
          node: Node;
          children: Node[];
          textData: string | null;
          attributes: Array<[string, string]>;
        }>;
        mutationCount: number;
      };
    }).__owhNativeCaptionProbe;
    const currentRoot = document.querySelector("#caption-layer > .caption-window");
    const currentNodes: Node[] = [];
    const visit = (node: Node): void => {
      currentNodes.push(node);
      for (const child of node.childNodes) {
        visit(child);
      }
    };
    if (currentRoot) {
      visit(currentRoot);
    }
    const attributesFor = (node: Node): Array<[string, string]> => node instanceof Element
      ? Array.from(node.attributes, (attribute) => [attribute.name, attribute.value] as [string, string])
        .sort(([left], [right]) => left.localeCompare(right))
      : [];
    const elementRecords = probe?.records.filter((record) => record.node.nodeType === Node.ELEMENT_NODE) ?? [];
    const textRecords = probe?.records.filter((record) => record.node.nodeType === Node.TEXT_NODE) ?? [];
    return Boolean(
      probe &&
        currentRoot?.isSameNode(probe.root) &&
        probe.mutationCount === 0 &&
        elementRecords.length > 0 &&
        textRecords.length > 0 &&
        currentNodes.length === probe.records.length &&
        probe.records.every((record, index) => currentNodes[index]?.isSameNode(record.node)) &&
        probe.records.every((record) => {
          const children = Array.from(record.node.childNodes);
          return record.node.isConnected &&
            children.length === record.children.length &&
            children.every((child, childIndex) => child.isSameNode(record.children[childIndex]));
        }) &&
        textRecords.every((record) => record.node.nodeValue === record.textData) &&
        elementRecords.every(
          (record) => JSON.stringify(attributesFor(record.node)) === JSON.stringify(record.attributes)
        )
    );
  });
}

async function currentCaptionRootHasNoExtensionWrap(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#caption-layer > .caption-window");
    if (!root) {
      return false;
    }
    const elements = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))];
    const textWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    return Boolean(textWalker.nextNode()) && !elements.some((element) =>
      element.classList.contains("owh-highlight") ||
      element.hasAttribute("data-owh-canonical") ||
      element.hasAttribute("data-owh-word-id") ||
      element.hasAttribute("data-owh-occurrence")
    );
  });
}

async function installSlowCaption(page: Page): Promise<void> {
  await page.evaluate(() => {
    const segments = Array.from(document.querySelectorAll<HTMLElement>("[data-caption-segment-id]"));
    const expected = document.getElementById("owh-expected");
    if (segments.length < 2 || !expected) {
      throw new Error("The initial caption fixture is unavailable.");
    }
    segments[0].textContent = "The timeout ";
    segments[1].textContent = "context starts here.";
    expected.textContent = JSON.stringify({
      caseId: "youtube-captions",
      expectedHighlights: [
        { canonical: "timeout", text: "timeout", containerTestId: "caption-seg-1" },
        { canonical: "context", text: "context", containerTestId: "caption-seg-1" }
      ],
      mustNotHighlight: []
    });
    document.body.dataset.owhYoutubeFixtureState = "slow-lookup";
  });
}

async function rememberCurrentCaptionRoot(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as Window & { __owhUpdatedCaptionRoot?: Element | null }).__owhUpdatedCaptionRoot =
      document.querySelector("#caption-layer > .caption-window");
  });
}

async function currentCaptionRootWasReplaced(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const previous = (window as Window & { __owhUpdatedCaptionRoot?: Element | null }).__owhUpdatedCaptionRoot;
    const current = document.querySelector("#caption-layer > .caption-window");
    return Boolean(previous && current && !current.isSameNode(previous) && !previous.isConnected);
  });
}

async function clickFixtureAction(page: Page, selector: string): Promise<void> {
  await page.locator(selector).click();
}

async function activateCaptionTarget(page: Page, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press("Enter");
}
