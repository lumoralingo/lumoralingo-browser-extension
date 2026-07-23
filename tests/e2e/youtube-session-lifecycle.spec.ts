import { expect, test, type BrowserContext } from "@playwright/test";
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
  await setYouTubeFixtureConfig(false);
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await mockBackend?.close();
});

test("feature toggle disposes an active caption session and restarts exactly one clean session", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);
  await page.locator("#fixture-video").evaluate((element) => (element as HTMLVideoElement).pause());
  await setExtensionStorage(context, { youtubeCaptionsEnabled: true });
  const initial = await waitForCleanDiagnosticsCount(page, 2, 10_000);
  const initialSessionId = initial.youtubeCaptions.source.sourceSessionId;
  const initialSourceGeneration = initial.youtubeCaptions.sessions.sourceGeneration;
  const initialDisposedCount = initial.youtubeCaptions.metrics.disposedSessionCount;
  expect(initialSessionId).toBeTruthy();
  expect(initial.youtubeCaptions.activation).toMatchObject({
    activationKind: "synthetic-test",
    siteEnabled: true,
    featureEnabled: true,
    effectiveSourceDesired: true
  });
  await expect(page.locator("[data-owh-caption-portal]")).toHaveCount(1);

  const video = page.locator("#fixture-video");
  await video.evaluate(async (element) => {
    const media = element as HTMLVideoElement;
    if (media.paused) {
      await media.play();
    }
  });
  const lookupTarget = page.getByRole("button", { name: "Look up resilient" });
  await lookupTarget.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await expect(page.locator("[data-owh-popup]")).toBeVisible();

  await setExtensionStorage(context, { youtubeCaptionsEnabled: false });
  await expect.poll(async () => {
    const diagnostics = await readDiagnostics(page);
    return diagnostics.youtubeCaptions.activation.featureEnabled === false &&
      diagnostics.youtubeCaptions.activation.effectiveSourceDesired === false &&
      diagnostics.youtubeCaptions.metrics.disposedSessionCount > initialDisposedCount;
  }).toBe(true);
  const disabled = await readDiagnostics(page);
  expect(disabled.youtubeCaptions.activation).toMatchObject({
    siteEnabled: true,
    featureEnabled: false,
    effectiveSourceDesired: false
  });
  expect(disabled.youtubeCaptions.source).toMatchObject({
    adapterId: null,
    rendererId: null,
    health: "idle",
    sourceSessionId: null
  });
  expect(disabled.youtubeCaptions.guard).toMatchObject({
    boundaryState: "reserved",
    playerReserved: true
  });
  expect(disabled.youtubeCaptions.teardown.lastDisposedSessionResidue).toMatchObject({
    timers: 0,
    overlayNodes: 0,
    activeLease: 0
  });
  await expect(page.locator("[data-owh-caption-portal], [data-owh-caption-overlay]")).toHaveCount(0);
  await expect(page.locator("[data-owh-popup], [data-owh-quick-actions]")).toHaveCount(0);
  await expect(page.locator("#movie_player .owh-highlight, #movie_player [data-owh-canonical]")).toHaveCount(0);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);

  await video.evaluate((element) => (element as HTMLVideoElement).pause());
  await setExtensionStorage(context, { youtubeCaptionsEnabled: true });
  await expect.poll(async () => {
    const diagnostics = await readDiagnostics(page);
    return diagnostics.youtubeCaptions.source.health === "active" &&
      diagnostics.youtubeCaptions.source.sourceSessionId !== null &&
      diagnostics.youtubeCaptions.source.sourceSessionId !== initialSessionId &&
      diagnostics.youtubeCaptions.sessions.sourceGeneration > initialSourceGeneration;
  }, { timeout: 10_000 }).toBe(true);
  const restarted = await waitForCleanDiagnosticsCount(page, 2, 10_000);
  const restartedSessionId = restarted.youtubeCaptions.source.sourceSessionId;
  expect(restarted.youtubeCaptions.source).toMatchObject({
    adapterId: "youtube-captions",
    rendererId: "range-overlay",
    health: "active"
  });
  expect(restarted.youtubeCaptions.overlay.logicalHandleCount).toBe(5);
  await expect(page.locator("[data-owh-caption-portal]")).toHaveCount(1);
  await expect(page.locator("[data-owh-caption-overlay='range-overlay']")).toHaveCount(1);

  await setExtensionStorage(context, { youtubeCaptionsEnabled: true });
  await page.waitForTimeout(250);
  const idempotent = await readDiagnostics(page);
  expect(idempotent.youtubeCaptions.source.sourceSessionId).toBe(restartedSessionId);
  await expect(page.locator("[data-owh-caption-portal]")).toHaveCount(1);

  await page.locator("#dispose-caption").click();
  const disposed = await waitForYouTubeCaptionsDisposed(
    page,
    10_000,
    restarted.youtubeCaptions.metrics.disposedSessionCount + 1
  );
  expect(disposed.youtubeCaptions.metrics.disposedSessionCount).toBeGreaterThan(
    restarted.youtubeCaptions.metrics.disposedSessionCount
  );
  expect(disposed.youtubeCaptions.teardown.lastDisposedSessionResidue).toMatchObject({
    timers: 0,
    overlayNodes: 0,
    activeLease: 0
  });
  await expect(page.locator("[data-owh-caption-portal], [data-owh-caption-overlay]")).toHaveCount(0);
  await page.close();
});

async function setYouTubeFixtureConfig(youtubeCaptionsEnabled: boolean): Promise<void> {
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
    youtubeCaptionsEnabled,
    sendContext: true
  });
}
