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

test("toolbar popup opens Settings and a two-level History page", async () => {
  const popupPage = await openExtensionPage("popup.html");
  await expect(popupPage.getByRole("heading", { name: "Quick access" })).toBeVisible();
  await expect(popupPage.getByRole("button", { name: /History/ })).toBeVisible();
  await expect(popupPage.getByRole("button", { name: /Settings/ })).toBeVisible();

  const settingsPagePromise = context.waitForEvent("page");
  await popupPage.getByRole("button", { name: /Settings/ }).click();
  const settingsPage = await settingsPagePromise;
  await settingsPage.waitForLoadState("domcontentloaded");
  await expect(settingsPage).toHaveURL(`chrome-extension://${extensionId}/options.html`);
  await expect(settingsPage.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

  await settingsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
  await settingsPage.locator("#lumoraEmail").fill("learner@example.com");
  await settingsPage.locator("#lumoraPassword").fill("secret");
  await settingsPage.locator("#lumoraPassword").press("Enter");
  await expect(settingsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");

  const secondPopupPage = await openExtensionPage("popup.html");
  const historyPagePromise = context.waitForEvent("page");
  await secondPopupPage.getByRole("button", { name: /History/ }).click();
  const historyPage = await historyPagePromise;
  await historyPage.waitForLoadState("domcontentloaded");
  await expect(historyPage).toHaveURL(`chrome-extension://${extensionId}/history.html`);
  await expect(historyPage.getByRole("heading", { name: "Learning history" })).toBeVisible();
  await expect(historyPage.locator("#history-state")).toBeHidden();

  const today = historyPage.locator("[data-time-bucket='today']");
  const yesterday = historyPage.locator("[data-time-bucket='yesterday']");
  await expect(today.getByRole("heading", { name: /Today/ })).toContainText("Today");
  await expect(yesterday.getByRole("heading", { name: /Yesterday/ })).toContainText("Yesterday");

  const bookGroup = today.locator(".content-group").filter({ hasText: "The Resilient Reader" });
  await expect(bookGroup).toHaveCount(1);
  await expect(bookGroup.locator(".content-count")).toHaveText("2 lookups");
  await expect(bookGroup.locator(".activity-item")).toHaveCount(2);
  await expect(today.locator(".content-group").filter({ hasText: "The Language Lab · Episode 42" })).toHaveCount(1);
  await expect(yesterday).toContainText("A practical guide to studying");
  await expect(historyPage.locator("#history-count")).toHaveText("4");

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
