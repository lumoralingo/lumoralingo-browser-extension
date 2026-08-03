import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import {
  getExtensionId,
  launchExtensionContext
} from "../../packages/test-harness/src/extension.js";

let context: BrowserContext;
let extensionId: string;
let mockBackend: StartedMockBackend;

test.beforeAll(async () => {
  mockBackend = await startMockBackend({ port: 0 });
  const launched = await launchExtensionContext();
  context = launched.context;
  extensionId = await getExtensionId(context);
});

test.afterAll(async () => {
  await context?.close();
  await mockBackend?.close();
});

test("History opens Settings without an intermediate toolbar menu", async () => {
  const historyPage = await openExtensionPage("history.html");
  await expect(historyPage).toHaveURL(`chrome-extension://${extensionId}/history.html`);
  await expect(historyPage.getByRole("heading", { name: "Learning history" })).toBeVisible();

  const settingsPagePromise = context.waitForEvent("page");
  await historyPage.getByRole("button", { name: "Settings", exact: true }).click();
  const settingsPage = await settingsPagePromise;
  await settingsPage.waitForLoadState("domcontentloaded");
  await expect(settingsPage).toHaveURL(`chrome-extension://${extensionId}/options.html`);
  await expect(settingsPage.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

  await settingsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
  await settingsPage.locator("#lumoraEmail").fill("learner@example.com");
  await settingsPage.locator("#lumoraPassword").fill("secret");
  await settingsPage.locator("#lumoraPassword").press("Enter");
  await expect(settingsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");

  const refreshButton = historyPage.getByRole("button", { name: "Refresh" });
  await expect(refreshButton).toBeEnabled();
  await refreshButton.click();
  await expect(historyPage.locator("#history-state")).toBeHidden();

  const today = historyPage.locator("[data-time-bucket='today']");
  const yesterday = historyPage.locator("[data-time-bucket='yesterday']");
  await expect(today.getByRole("heading", { name: /Today/ })).toContainText("Today");
  await expect(yesterday.getByRole("heading", { name: /Yesterday/ })).toContainText("Yesterday");

  const bookGroup = today.locator(".content-group").filter({ hasText: "The Resilient Reader" });
  await expect(bookGroup).toHaveCount(1);
  await expect(bookGroup.locator(".content-count")).toHaveText("4 lookups");
  await expect(bookGroup.locator(".activity-item")).toHaveCount(2);
  await expect(bookGroup.locator(".lookup-count-badge")).toHaveText("3 lookups");
  const resilientContext = bookGroup
    .locator(".activity-item", { hasText: "resilient" })
    .locator(".activity-context");
  await expect(resilientContext.locator("mark.activity-context-hit")).toHaveCount(1);
  await expect(resilientContext.locator("mark.activity-context-hit")).toHaveText("resilient");
  await expect(resilientContext).toContainText(
    "A resilient system can recover after a difficult event."
  );
  await expect(today.locator(".content-group").filter({ hasText: "The Language Lab · Episode 42" })).toHaveCount(1);
  await expect(yesterday).toContainText("A practical guide to studying");
  await expect(yesterday.locator("mark.activity-context-hit")).toHaveText("study");
  await expect(historyPage.locator("#history-count")).toHaveText("6");

  await expect.poll(
    () => mockBackend.requests.filter((request) => request.path === "/api/vocabulary/logs").length
  ).toBe(1);
  const historyRequest = mockBackend.requests.find((request) => request.path === "/api/vocabulary/logs");
  expect(historyRequest?.query).toEqual({ limit: ["100"], offset: ["0"] });

  await historyPage.close();
  await settingsPage.close();
});

async function openExtensionPage(path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}
