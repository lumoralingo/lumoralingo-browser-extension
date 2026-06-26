import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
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

test("imported local word list highlights without requesting backend wordbook", async () => {
  await resetLocalWordbook();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    const extensionId = await getExtensionId(context);
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#wordListFile").setInputFiles({
      name: "offline-words.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("context\nart\n")
    });
    await optionsPage.locator("#import-wordlist").click();
    await expect(optionsPage.locator("#status")).toHaveText("Imported 2 words. Ignored 0; duplicates 0.");
    await expect(optionsPage.locator("#imported-status")).toContainText("offline-words.txt (2 words");
    await optionsPage.close();

    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(page.locator("[data-owh-canonical='context']")).toHaveText("context");
    await expect(page.locator("[data-owh-canonical='art']")).toHaveText("art");
    await expect(page.locator("[data-owh-canonical='resilient']")).toHaveCount(0);

    const diagnostics = await readDiagnostics(page);
    expect(diagnostics.revision).toContain("imported-");
    expect(diagnostics.correctness.actual).toBe(2);

    await expectNoBackendRequests("/v1/wordbook");
    await page.close();
  } finally {
    await resetLocalWordbook();
  }
});

test("csv import replaces the existing imported word list", async () => {
  await resetLocalWordbook();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    const extensionId = await getExtensionId(context);
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);

    await importWordListFile(optionsPage, "first-words.txt", "text/plain", "art\n");
    await expect(optionsPage.locator("#imported-status")).toContainText("first-words.txt (1 words");

    await importWordListFile(
      optionsPage,
      "replacement-words.csv",
      "text/csv",
      "word,notes\ncontext,keep first column\nresilient\nbefore\nbad-token!\ncontext,duplicate\n"
    );
    await expect(optionsPage.locator("#status")).toHaveText("Imported 3 words. Ignored 1; duplicates 1.");
    await expect(optionsPage.locator("#imported-status")).toContainText("replacement-words.csv (3 words");
    await optionsPage.close();

    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(page.locator("[data-owh-canonical='context']")).toHaveText("context");
    await expect(page.locator("[data-owh-canonical='resilient']")).toHaveText("resilient");
    await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");
    await expect(page.locator("[data-owh-canonical='art']")).toHaveCount(0);

    const status = await getWordListStatus();
    expect(status.imported).toMatchObject({
      name: "replacement-words.csv",
      wordCount: 3
    });
    await expectNoBackendRequests("/v1/wordbook");
    await page.close();
  } finally {
    await resetLocalWordbook();
  }
});

test("double-click lookup can add a word to unknown list and highlight it immediately", async () => {
  await resetLocalWordbook();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ providerId: "mock", sendContext: true });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    await doubleClickWord(page, "before");
    const trigger = page.locator("[data-owh-lookup-trigger]");
    await expect(trigger).toBeVisible();
    await trigger.click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await expect(popup).toContainText("mock definition for before");
    await popup.getByRole("button", { name: "Add to unknown words" }).click();
    await expect(popup.getByRole("button")).toHaveText("Added");
    await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");

    await page.reload();
    await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");
    await page.locator("[data-owh-canonical='before']").hover();
    await expect(page.locator("[data-owh-popup]")).toContainText("mock definition for before");
    await page.close();
  } finally {
    await resetLocalWordbook();
  }
});

test("unknown words export as txt and json with definitions and metadata", async () => {
  await resetLocalWordbook();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ providerId: "mock", sendContext: true });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await doubleClickWord(page, "before");
    await page.locator("[data-owh-lookup-trigger]").click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await popup.getByRole("button", { name: "Add to unknown words" }).click();
    await expect(popup.getByRole("button")).toHaveText("Added");
    await page.close();

    const extensionId = await getExtensionId(context);
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);

    const txtDownloadPromise = optionsPage.waitForEvent("download");
    await optionsPage.locator("#export-unknown-txt").click();
    const txtDownload = await txtDownloadPromise;
    expect(txtDownload.suggestedFilename()).toBe("unknown-words.txt");
    expect(await readDownloadText(txtDownload)).toBe("before");

    const jsonDownloadPromise = optionsPage.waitForEvent("download");
    await optionsPage.locator("#export-unknown-json").click();
    const jsonDownload = await jsonDownloadPromise;
    expect(jsonDownload.suggestedFilename()).toBe("unknown-words.json");
    const exported = JSON.parse(await readDownloadText(jsonDownload)) as {
      revision: string;
      words: Array<{
        canonical: string;
        addedAt: string;
        source: string;
        definition?: { source?: string; definitions?: Array<{ meaning: string }> };
      }>;
    };
    expect(exported.revision).toContain("unknown-");
    expect(exported.words).toEqual([
      expect.objectContaining({
        canonical: "before",
        source: "unknown",
        addedAt: expect.any(String),
        definition: expect.objectContaining({
          source: "mock",
          definitions: [expect.objectContaining({ meaning: "mock definition for before" })]
        })
      })
    ]);
    await optionsPage.close();
  } finally {
    await resetLocalWordbook();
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

async function resetLocalWordbook(): Promise<void> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.evaluate(() => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        storage: {
          local: {
            remove: (keys: string[], callback: () => void) => void;
          };
        };
        runtime: {
          lastError?: { message: string };
          sendMessage: (message: unknown, callback: (response: { ok: boolean }) => void) => void;
        };
      };
    }).chrome;
    return new Promise<void>((resolve, reject) => {
      extensionChrome.storage.local.remove(["importedWordList", "unknownWordList", "lookupCacheByWord", "wordbookRevision"], () => {
        extensionChrome.runtime.sendMessage({ type: "OWH_CLEAR_LOOKUP_CACHE" }, (response) => {
          const error = extensionChrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          if (!response.ok) {
            reject(new Error("Unable to clear lookup cache."));
            return;
          }
          resolve();
        });
      });
    });
  });
  await page.close();
}

async function importWordListFile(page: Page, name: string, mimeType: string, content: string): Promise<void> {
  await page.locator("#wordListFile").setInputFiles({
    name,
    mimeType,
    buffer: Buffer.from(content)
  });
  await page.locator("#import-wordlist").click();
}

async function getWordListStatus(): Promise<{
  imported: null | { name: string; wordCount: number };
  unknown: { wordCount: number };
}> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  const response = await page.evaluate(() => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        runtime: {
          lastError?: { message: string };
          sendMessage: (
            message: unknown,
            callback: (response: {
              ok: boolean;
              imported: null | { name: string; wordCount: number };
              unknown: { wordCount: number };
            }) => void
          ) => void;
        };
      };
    }).chrome;
    return new Promise<{
      ok: boolean;
      imported: null | { name: string; wordCount: number };
      unknown: { wordCount: number };
    }>((resolve, reject) => {
      extensionChrome.runtime.sendMessage({ type: "OWH_GET_WORDLIST_STATUS" }, (messageResponse) => {
        const error = extensionChrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve(messageResponse);
      });
    });
  });
  await page.close();
  expect(response.ok).toBe(true);
  return {
    imported: response.imported,
    unknown: response.unknown
  };
}

async function readDownloadText(download: { path: () => Promise<string | null> }): Promise<string> {
  const path = await download.path();
  if (!path) {
    throw new Error("Download path was not available.");
  }
  return readFile(path, "utf8");
}

async function doubleClickWord(page: Page, word: string): Promise<void> {
  await page.evaluate((targetWord) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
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
