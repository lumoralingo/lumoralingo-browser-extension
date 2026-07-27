import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import type { YouTubeCaptionDiagnostics } from "../../packages/test-harness/src/diagnostics.js";
import {
  getExtensionId,
  launchExtensionContext,
  setExtensionStorage
} from "../../packages/test-harness/src/extension.js";

let benchSite: StartedBenchSite;
let mockBackend: StartedMockBackend;
let context: BrowserContext;
let extensionId: string;

const ACTIVITY_PATH = "/api/content/activity";

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  mockBackend = await startMockBackend({ port: 0 });
  const launched = await launchExtensionContext();
  context = launched.context;
  extensionId = await getExtensionId(context);
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await mockBackend?.close();
});

test("default-on tracking sends only aggregate YouTube seconds and disable discards pending time", async () => {
  const optionsPage = await openExtensionPage("options.html");
  const trackingToggle = optionsPage.locator("#youtubePlaybackTrackingEnabled");
  await expect(trackingToggle).toBeChecked();
  await expect(optionsPage.locator("#youtube-playback-tracking-disclosure")).toContainText(
    "enabled by default for new installs"
  );
  await expect(optionsPage.locator("#youtube-playback-tracking-disclosure")).toContainText(
    "aggregated active seconds and your local date"
  );
  await expect(optionsPage.locator("#youtube-playback-tracking-disclosure")).toContainText(
    "does not send video identity, title, URL, or captions"
  );

  await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
  await optionsPage.locator("#lumoraEmail").fill("learner@example.com");
  await optionsPage.locator("#lumoraPassword").fill("secret");
  await optionsPage.locator("#lumoraPassword").press("Enter");
  await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
  await optionsPage.close();

  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    enableAllSites: false,
    enableLocalhostByDefault: false,
    siteAllowlist: [],
    siteBlocklist: [],
    youtubeCaptionsEnabled: false,
    youtubePlaybackTrackingEnabled: true,
    diagnosticsEnabled: true
  });

  const page = await context.newPage();
  const activityConsoleLogs: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("[LumoraLingo][youtube-activity] upload:success")) {
      activityConsoleLogs.push(text);
    }
  });
  await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);
  const video = page.locator("#fixture-video");
  await video.evaluate((element) => {
    const media = element as HTMLVideoElement;
    media.pause();
    media.currentTime = 0;
  });
  await page.waitForTimeout(100);
  await resetMockBackend();

  await video.evaluate(async (element) => {
    await (element as HTMLVideoElement).play();
  });
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await page.waitForTimeout(1_200);
  await video.evaluate((element) => (element as HTMLVideoElement).pause());

  await expect.poll(() => activityRequests().length, { timeout: 5_000 }).toBeGreaterThan(0);
  const requests = activityRequests();
  await expect.poll(() => activityConsoleLogs.length, { timeout: 5_000 }).toBe(requests.length);
  await expect.poll(async () =>
    (await readActivityDiagnostics(page)).uploadSuccessCount
  ).toBe(requests.length);
  const activityDiagnostics = await readActivityDiagnostics(page);
  expect(activityDiagnostics).toMatchObject({
    trackingEnabled: true,
    signedIn: true,
    sessionVersionPresent: true,
    started: true,
    routeEligible: true,
    scopeEligible: true,
    playerBound: true,
    videoBound: true,
    countable: false,
    dispatchAttemptCount: requests.length,
    uploadSuccessCount: requests.length,
    uploadRejectedCount: 0,
    lastUploadResult: "success"
  });
  expect(activityConsoleLogs).toEqual([
    expect.stringContaining("localDate"),
  ]);
  expect(activityConsoleLogs[0]).toContain("activeSecondsDelta");
  expect(requests.reduce((sum, request) => {
    const body = request.body as { active_seconds_delta?: number };
    return sum + Number(body.active_seconds_delta ?? 0);
  }, 0)).toBeGreaterThanOrEqual(1);
  for (const request of requests) {
    expect(request.headers.authorization).toBe("Bearer lumora-access-token");
    expect(Object.keys(request.body as Record<string, unknown>).sort()).toEqual([
      "active_seconds_delta",
      "local_date",
      "mode",
      "source_id",
      "source_type"
    ]);
    expect(request.body).toMatchObject({
      source_type: "youtube",
      source_id: "youtube",
      mode: "youtube"
    });
    expect((request.body as { local_date: string }).local_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((request.body as { active_seconds_delta: number }).active_seconds_delta).toBeGreaterThanOrEqual(1);
    expect((request.body as { active_seconds_delta: number }).active_seconds_delta).toBeLessThanOrEqual(300);
  }
  await expect(page.locator("[data-owh-caption-portal]")).toHaveCount(0);

  await video.evaluate((element) => {
    const media = element as HTMLVideoElement;
    media.pause();
    media.currentTime = 0;
  });
  await page.waitForTimeout(100);
  await resetMockBackend();
  await video.evaluate(async (element) => {
    await (element as HTMLVideoElement).play();
  });
  await page.waitForTimeout(1_200);
  await setExtensionStorage(context, { youtubePlaybackTrackingEnabled: false });
  await page.waitForTimeout(500);
  await video.evaluate((element) => (element as HTMLVideoElement).pause());
  await page.waitForTimeout(500);
  expect(activityRequests()).toEqual([]);
  expect(activityConsoleLogs).toHaveLength(requests.length);

  await page.close();
});

test("YouTube home-to-watch SPA navigation keeps activity sender authorization", async () => {
  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    youtubePlaybackTrackingEnabled: true,
    diagnosticsEnabled: true
  });
  const optionsPage = await openExtensionPage("options.html");
  await expect(optionsPage.locator("#youtubePlaybackTrackingEnabled")).toBeChecked();
  if (await optionsPage.locator("#lumora-signed-in-status").textContent() !== "Signed in") {
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumoraEmail").fill("learner@example.com");
    await optionsPage.locator("#lumoraPassword").fill("secret");
    await optionsPage.locator("#lumoraPassword").press("Enter");
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
  }
  await optionsPage.close();

  const [fixtureHtml, fixtureMedia] = await Promise.all([
    fetch(`${benchSite.baseUrl}/cases/youtube-captions.html`).then((response) => response.text()),
    fetch(`${benchSite.baseUrl}/cases/assets/short-loop.webm`).then(async (response) =>
      Buffer.from(await response.arrayBuffer())
    )
  ]);
  const page = await context.newPage();
  await page.route("https://www.youtube.com/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/cases/assets/short-loop.webm") {
      await route.fulfill({
        status: 200,
        contentType: "video/webm",
        body: fixtureMedia
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "text/html", body: fixtureHtml });
  });
  await page.goto("https://www.youtube.com/");
  const video = page.locator("#fixture-video");
  await video.evaluate((element) => (element as HTMLVideoElement).pause());
  await page.waitForTimeout(100);
  await resetMockBackend();

  await page.evaluate(() => {
    history.pushState({}, "", "/watch?v=spa-video");
    window.dispatchEvent(new Event("yt-navigate-finish"));
  });
  await video.evaluate(async (element) => {
    await (element as HTMLVideoElement).play();
  });
  await page.waitForTimeout(1_200);
  await video.evaluate((element) => (element as HTMLVideoElement).pause());

  await expect.poll(() => activityRequests().length, { timeout: 5_000 }).toBeGreaterThan(0);
  await expect.poll(async () =>
    (await readActivityDiagnostics(page)).lastUploadResult
  ).toBe("success");
  const diagnostics = await readActivityDiagnostics(page);
  expect(diagnostics).toMatchObject({
    routeEligible: true,
    scopeEligible: true,
    playerBound: true,
    videoBound: true,
    dispatchAttemptCount: activityRequests().length,
    uploadSuccessCount: activityRequests().length,
    uploadRejectedCount: 0,
    lastRejectionReason: null
  });
  await page.close();
});

function activityRequests() {
  return mockBackend.requests.filter((request) => request.path === ACTIVITY_PATH);
}

async function resetMockBackend(): Promise<void> {
  const response = await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  expect(response.ok).toBe(true);
}

async function openExtensionPage(path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}

async function readActivityDiagnostics(
  page: Page
): Promise<YouTubeCaptionDiagnostics["activity"]> {
  const node = page.locator("#__owh_diagnostics__");
  await node.waitFor({ state: "attached", timeout: 5_000 });
  const raw = await node.textContent();
  if (!raw) {
    throw new Error("Diagnostics node is empty.");
  }
  return (JSON.parse(raw) as { youtubeCaptions: YouTubeCaptionDiagnostics })
    .youtubeCaptions.activity;
}
