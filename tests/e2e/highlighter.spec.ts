import { expect, test, type BrowserContext } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import {
  assertCleanDiagnostics,
  readDiagnostics,
  waitForCleanDiagnostics,
  waitForCleanDiagnosticsCount
} from "../../packages/test-harness/src/diagnostics.js";
import { getExtensionId, launchExtensionContext } from "../../packages/test-harness/src/extension.js";

let benchSite: StartedBenchSite;
let mockBackend: StartedMockBackend;
let context: BrowserContext;

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  mockBackend = await startMockBackend();
  const launched = await launchExtensionContext();
  context = launched.context;
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await mockBackend?.close();
});

for (const caseId of [
  "basic-article",
  "punctuation",
  "skip-zones",
  "large-static",
  "shadow-open",
  "hostile-css",
  "long-page-scroll",
  "iframe-same-origin"
]) {
  test(`${caseId} highlights exactly the expected words`, async () => {
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/${caseId}.html`);

    const diagnostics = await readDiagnostics(page);
    assertCleanDiagnostics(diagnostics);
    expect(diagnostics.revision).toBe("mock-v0.1");
    expect(diagnostics.correctness.actual).toBe(diagnostics.correctness.expected);
    expect(diagnostics.workload.domNodesInserted).toBe(diagnostics.correctness.expected);
  });
}

test("same-origin iframe exposes independent clean diagnostics", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/iframe-same-origin.html`);
  const iframeHandle = await page.locator("iframe[title='same origin learning frame']").elementHandle();
  const childFrame = await iframeHandle?.contentFrame();

  expect(childFrame).toBeTruthy();
  const diagnostics = await waitForCleanDiagnostics(childFrame!);
  expect(diagnostics.caseId).toBe("iframe-child");
  expect(diagnostics.correctness.actual).toBe(4);
});

test("dynamic-spa highlights appended and edited text without duplicate wrapping", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/dynamic-spa.html`);

  const diagnostics = await waitForCleanDiagnostics(page);
  expect(diagnostics.workload.mutationBatches).toBeGreaterThan(0);
  expect(diagnostics.timing.mutationScanP95Ms).toBeGreaterThanOrEqual(0);
  expect(diagnostics.correctness.actual).toBe(7);
});

test("infinite-scroll highlights new feed items after scrolling", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/infinite-scroll.html`);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const diagnostics = await waitForCleanDiagnostics(page);
  expect(diagnostics.workload.mutationBatches).toBeGreaterThan(0);
  expect(diagnostics.correctness.actual).toBe(8);
});

test("hostile-css keeps highlights and popup visible", async () => {
  await saveOptions({ authToken: "test-token" });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/hostile-css.html`);
  await waitForCleanDiagnostics(page);

  const resilient = page.locator("[data-owh-canonical='resilient']").first();
  await expect(resilient).toBeVisible();
  await resilient.hover();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toContainText("有韧性的");
});

test("mock YouTube captions re-highlight after segment changes and close stale popup", async () => {
  await saveOptions({ authToken: "test-token" });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);

  const initialDiagnostics = await waitForCleanDiagnostics(page);
  expect(initialDiagnostics.correctness.actual).toBe(2);

  await page.locator("[data-owh-canonical='resilient']").first().hover();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("data-state", "success");

  await page.locator("#next-caption").click();
  await expect(popup).toHaveCount(0);

  const nextDiagnostics = await waitForCleanDiagnosticsCount(page, 4);
  expect(nextDiagnostics.correctness.actual).toBe(4);
  await expect(page.locator("[data-owh-canonical='study']")).toHaveText("studies");
});

test("hover lookup shows popup result and reuses cache", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);

  await readDiagnostics(page);
  const resilient = page.locator("[data-owh-canonical='resilient']").first();
  await resilient.hover();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("有韧性的");
  await expect(popup).toContainText("source: mock");

  await page.locator("body").hover({ position: { x: 1, y: 1 } });
  await resilient.hover();
  await expect(popup).toHaveAttribute("data-cache-hit", "true");

  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as { requests: Array<{ path: string; headers: Record<string, string> }> };
  const lookupRequests = log.requests.filter((request) => request.path === "/v1/lookup");
  expect(lookupRequests).toHaveLength(1);
  expect(lookupRequests[0].headers.authorization).toBe("Bearer test-token");
});

test("hover lookup shows authentication error on 401", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  try {
    await saveOptions({ authToken: "bad-token" });
    await page.locator("[data-owh-canonical='art']").first().hover();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute("data-state", "401");
    await expect(popup).toContainText("Authentication required.");
  } finally {
    await saveOptions({ authToken: "test-token" });
  }
});

test("service worker refreshes expired access token and retries wordbook", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ authToken: "expired-token", authRefreshToken: "refresh-token" });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);

    const diagnostics = await waitForCleanDiagnostics(page);
    expect(diagnostics.correctness.actual).toBe(5);

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as { requests: Array<{ path: string; headers: Record<string, string> }> };
    const wordbookRequests = log.requests.filter((request) => request.path === "/v1/wordbook");
    const refreshRequests = log.requests.filter((request) => request.path === "/v1/auth/refresh");
    expect(wordbookRequests).toHaveLength(2);
    expect(wordbookRequests[0].headers.authorization).toBe("Bearer expired-token");
    expect(wordbookRequests[1].headers.authorization).toBe("Bearer test-token");
    expect(refreshRequests).toHaveLength(1);
    await page.close();
  } finally {
    await saveOptions({ authToken: "test-token", authRefreshToken: "" });
  }
});

test("hover lookup can retry after timeout", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ authToken: "test-token" });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/timeout.html`);
  await readDiagnostics(page);

  await page.locator("[data-owh-canonical='timeout']").first().hover();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("data-state", "timeout");
  await expect(popup).toContainText("Lookup timed out.");

  await popup.getByRole("button", { name: "Retry" }).click();
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toContainText("mock definition for timeout");

  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as { requests: Array<{ path: string }> };
  expect(log.requests.filter((request) => request.path === "/v1/lookup")).toHaveLength(2);
});

test("options page saves backend configuration", async () => {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.locator("#backendBaseUrl").fill("http://127.0.0.1:5123/v1");
  await page.locator("#authToken").fill("test-token");
  await page.locator("#providerId").fill("mock");
  await page.locator("#siteAllowlist").fill("example.com\nlearning.test");
  await page.locator("#diagnosticsEnabled").setChecked(true);
  await page.locator("#enableLocalhostByDefault").setChecked(false);
  await page.locator("#sendContext").setChecked(false);
  await page.locator("button[type='submit']").click();

  await expect(page.locator("#status")).toHaveText("Saved.");
  const saved = await page.evaluate(() => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        storage: {
          local: {
            get: (keys: string[], callback: (values: Record<string, unknown>) => void) => void;
          };
        };
      };
    }).chrome;
    return new Promise<Record<string, unknown>>((resolve) => {
      extensionChrome.storage.local.get(["providerId", "siteAllowlist", "sendContext", "enableLocalhostByDefault"], resolve);
    });
  });
  expect(saved).toEqual({
    providerId: "mock",
    siteAllowlist: ["example.com", "learning.test"],
    sendContext: false,
    enableLocalhostByDefault: false
  });
  await page.close();
});

test("site activation supports disabled, allowlisted, and revoked states", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ enableLocalhostByDefault: false, siteAllowlist: [] });
    const disabledPage = await context.newPage();
    await disabledPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await disabledPage.waitForTimeout(250);
    await expect(disabledPage.locator("#__owh_diagnostics__")).toHaveCount(0);
    await expectNoBackendRequests("/v1/wordbook");
    await disabledPage.close();

    await saveOptions({ enableLocalhostByDefault: false, siteAllowlist: ["127.0.0.1"] });
    const allowlistedPage = await context.newPage();
    await allowlistedPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    const diagnostics = await waitForCleanDiagnostics(allowlistedPage);
    expect(diagnostics.correctness.actual).toBe(5);
    await allowlistedPage.close();

    await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
    await saveOptions({ enableLocalhostByDefault: false, siteAllowlist: [] });
    const revokedPage = await context.newPage();
    await revokedPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await revokedPage.waitForTimeout(250);
    await expect(revokedPage.locator("#__owh_diagnostics__")).toHaveCount(0);
    await expectNoBackendRequests("/v1/wordbook");
    await revokedPage.close();
  } finally {
    await saveOptions({ enableLocalhostByDefault: true, siteAllowlist: [] });
  }
});

test("runtime public config does not expose access or refresh tokens", async () => {
  try {
    await saveOptions({
      authToken: "secret-access-token",
      authRefreshToken: "secret-refresh-token",
      customHttpProviderConfig: customHttpProviderConfig()
    });
    const extensionId = await getExtensionId(context);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const response = await page.evaluate(() => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: {
          runtime: {
            lastError?: { message: string };
            sendMessage: (message: unknown, callback: (response: { ok: boolean; config: Record<string, unknown> }) => void) => void;
          };
        };
      }).chrome;
      return new Promise<{ ok: boolean; config: Record<string, unknown> }>((resolve, reject) => {
        extensionChrome.runtime.sendMessage({ type: "OWH_GET_CONFIG" }, (messageResponse) => {
          const error = extensionChrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          resolve(messageResponse);
        });
      });
    });

    expect(response.ok).toBe(true);
    expect(response.config.authToken).toBeUndefined();
    expect(response.config.authRefreshToken).toBeUndefined();
    expect(response.config.customHttpProviderConfig).toBeUndefined();
    await page.close();
  } finally {
    await saveOptions({ authToken: "test-token", authRefreshToken: "" });
  }
});

test("custom HTTP provider lookup uses declarative mapping without remote code", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  try {
    await saveOptions({
      providerId: "custom-http",
      customHttpProviderConfig: customHttpProviderConfig(),
      sendContext: true
    });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.locator("[data-owh-canonical='resilient']").first().hover();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute("data-state", "success");
    await expect(popup).toContainText("custom provider definition for resilient");
    await expect(popup).toContainText("source: custom-http");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{ path: string; headers: Record<string, string>; body: { query?: string; language?: string; sentence?: string } }>;
    };
    const customRequest = log.requests.find((request) => request.path === "/v1/custom-provider/lookup");
    expect(customRequest?.headers.authorization).toBe("Bearer custom-provider-token");
    expect(customRequest?.body.query).toBe("resilient");
    expect(customRequest?.body.language).toBe("en");
    expect(customRequest?.body.sentence).toContain("resilient");
    await page.close();
  } finally {
    await saveOptions({ providerId: "mock", customHttpProviderConfig: "", sendContext: true });
  }
});

test("lookup request respects provider and context options", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ providerId: "custom-http", sendContext: false });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.locator("[data-owh-canonical='resilient']").first().hover();
    await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as { requests: Array<{ path: string; body: { provider?: string; sentence?: string } }> };
    const lookupRequest = log.requests.find((request) => request.path === "/v1/lookup");
    expect(lookupRequest?.body.provider).toBe("custom-http");
    expect(lookupRequest?.body.sentence).toBe("");
    await page.close();
  } finally {
    await saveOptions({ providerId: "mock", sendContext: true });
  }
});

async function saveOptions(overrides: {
  authToken?: string;
  authRefreshToken?: string;
  backendBaseUrl?: string;
  providerId?: string;
  customHttpProviderConfig?: string;
  sendContext?: boolean;
  siteAllowlist?: string[];
  enableLocalhostByDefault?: boolean;
}): Promise<void> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.locator("#backendBaseUrl").fill(overrides.backendBaseUrl ?? "http://127.0.0.1:5123/v1");
  await page.locator("#authToken").fill(overrides.authToken ?? "test-token");
  await page.locator("#authRefreshToken").fill(overrides.authRefreshToken ?? "");
  await page.locator("#providerId").fill(overrides.providerId ?? "mock");
  await page.locator("#customHttpProviderConfig").fill(overrides.customHttpProviderConfig ?? "");
  await page.locator("#siteAllowlist").fill((overrides.siteAllowlist ?? []).join("\n"));
  await page.locator("#diagnosticsEnabled").setChecked(true);
  await page.locator("#enableAllSites").setChecked(false);
  await page.locator("#enableLocalhostByDefault").setChecked(overrides.enableLocalhostByDefault ?? true);
  await page.locator("#sendContext").setChecked(overrides.sendContext ?? true);
  await page.locator("button[type='submit']").click();
  await expect(page.locator("#status")).toHaveText("Saved.");
  await page.close();
}

async function clearLookupCache(): Promise<void> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  const response = await page.evaluate(() => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        runtime: {
          lastError?: { message: string };
          sendMessage: (message: unknown, callback: (response: { ok: boolean }) => void) => void;
        };
      };
    }).chrome;
    return new Promise<{ ok: boolean }>((resolve, reject) => {
      extensionChrome.runtime.sendMessage({ type: "OWH_CLEAR_CACHE" }, (messageResponse) => {
        const error = extensionChrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve(messageResponse);
      });
    });
  });
  expect(response.ok).toBe(true);
  await page.close();
}

async function expectNoBackendRequests(path: string): Promise<void> {
  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as { requests: Array<{ path: string }> };
  expect(log.requests.filter((request) => request.path === path)).toHaveLength(0);
}

function customHttpProviderConfig(): string {
  return JSON.stringify(
    {
      id: "custom-http",
      displayName: "Custom HTTP",
      baseUrl: `${mockBackend.apiBaseUrl}/`,
      auth: {
        type: "bearer",
        token: "custom-provider-token"
      },
      lookup: {
        method: "POST",
        path: "custom-provider/lookup",
        body: {
          query: "$word",
          language: "$lang",
          sentence: "$context"
        },
        responseMapping: {
          word: "$.payload.word",
          phonetic: "$.payload.phonetic",
          definitions: "$.payload.definitions",
          examples: "$.payload.examples",
          source: "$.meta.source"
        }
      }
    },
    null,
    2
  );
}
