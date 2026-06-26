import { expect, test, type BrowserContext } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { assertCleanDiagnostics, readDiagnostics } from "../../packages/test-harness/src/diagnostics.js";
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

for (const caseId of ["basic-article", "punctuation", "skip-zones", "large-static"]) {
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

test("hover lookup shows popup result and reuses cache", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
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
  await page.locator("#diagnosticsEnabled").setChecked(true);
  await page.locator("button[type='submit']").click();

  await expect(page.locator("#status")).toHaveText("Saved.");
});

async function saveOptions(overrides: { authToken?: string; backendBaseUrl?: string }): Promise<void> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.locator("#backendBaseUrl").fill(overrides.backendBaseUrl ?? "http://127.0.0.1:5123/v1");
  await page.locator("#authToken").fill(overrides.authToken ?? "test-token");
  await page.locator("#diagnosticsEnabled").setChecked(true);
  await page.locator("button[type='submit']").click();
  await expect(page.locator("#status")).toHaveText("Saved.");
  await page.close();
}
