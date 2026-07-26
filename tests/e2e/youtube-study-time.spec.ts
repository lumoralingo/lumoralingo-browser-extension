import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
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
