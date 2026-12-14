import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { addUnknownWordToList, createEmptyPendingWordbookSyncQueue, enqueuePendingWordbookSync, parseWordListText } from "../../packages/local-wordbook/src/index.js";
import {
  getExtensionId,
  launchExtensionContext,
  setExtensionStorage
} from "../../packages/test-harness/src/extension.js";

let context: BrowserContext;
let extensionId: string;
let mockBackend: StartedMockBackend;
let benchSite: StartedBenchSite;

test.beforeAll(async () => {
  mockBackend = await startMockBackend({ port: 0 });
  benchSite = await startBenchSite();
  const launched = await launchExtensionContext();
  context = launched.context;
  extensionId = await getExtensionId(context);
});

test.afterAll(async () => {
  await context?.close();
  await Promise.all([mockBackend?.close(), benchSite?.close()]);
});

test("Datamuse is off by default and can be enabled in Settings", async () => {
  const { context: freshContext } = await launchExtensionContext();
  try {
    const page = await freshContext.newPage();
    await page.goto(`chrome-extension://${await getExtensionId(freshContext)}/options.html#section-providers`);
    const datamuse = page.getByRole("checkbox", { name: "Datamuse", exact: true });
    await expect(page.getByRole("checkbox", { name: "Free Dictionary", exact: true })).toBeChecked();
    await expect(datamuse).not.toBeChecked();

    await datamuse.check();
    await expect(page.locator("#status")).toHaveText("Saved automatically.");
    await page.reload();
    await expect(datamuse).toBeChecked();
  } finally {
    await freshContext.close();
  }
});

test("Word Wise defaults to the account source and explains when sign-in is needed", async () => {
  const { context: freshContext } = await launchExtensionContext();
  try {
    const page = await freshContext.newPage();
    await page.goto(`chrome-extension://${await getExtensionId(freshContext)}/options.html#section-llm`);
    const hover = page.locator("#inlineGlossEnabled");
    const source = page.locator("#inlineGlossSource");
    const hint = page.locator("#inline-gloss-sign-in-hint");
    await expect(hover).toBeChecked();
    await expect(source).toHaveValue("account");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("Sign in under Account");

    await page.locator("label.switch").filter({ has: hover }).click();
    await expect(hover).not.toBeChecked();
    await source.selectOption("custom");
    await expect(hint).toBeHidden();
    await source.selectOption("account");
    await expect(hint).toBeVisible();

    await page.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await page.locator("#lumora-login").click();
    await expect(page.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    await expect(hint).toBeHidden();
    await expect(source).toHaveValue("account");
    await expect(hover).not.toBeChecked();
    await page.locator("#lumora-logout").click();
    await expect(hint).toBeVisible();
  } finally {
    await freshContext.close();
  }
});

test("History opens Settings without an intermediate toolbar menu", async () => {
  const historyPage = await openExtensionPage("history.html");
  await expect(historyPage).toHaveURL(`chrome-extension://${extensionId}/history.html`);
  await expect(historyPage.getByRole("heading", { name: "Learning history", exact: true })).toBeVisible();
  await expect(historyPage.locator(".brand-mark img")).not.toHaveJSProperty("naturalWidth", 0);

  const settingsUrl = `chrome-extension://${extensionId}/options.html`;
  const findSettings = () => context.pages().find((page) => page.url() === settingsUrl);
  await historyPage.getByRole("button", { name: "Settings", exact: true }).click();
  // A fresh extension can also open its install guide while Settings opens.
  await expect.poll(() => findSettings()?.url()).toBe(settingsUrl);
  const settingsPage = findSettings()!;
  await expect(settingsPage.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(settingsPage.locator(".brand-mark img")).not.toHaveJSProperty("naturalWidth", 0);

  await settingsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
  await settingsPage.locator("#lumora-login").click();
  await expect(settingsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");

  await expect(historyPage.locator("#history-state")).toBeHidden();
  await expect(historyPage.locator("#history-subtitle")).toBeVisible();
  // The signed-in History subtitle must not shift the desktop navigation.
  const tabsTop = (page: Page) => page.locator(".page-tabs").evaluate((tabs) =>
    tabs.getBoundingClientRect().top + window.scrollY
  );
  expect(await tabsTop(historyPage)).toBeCloseTo(await tabsTop(settingsPage), 0);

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
  expect(historyRequest?.query).toEqual({ learning_language: ["en"], limit: ["100"], offset: ["0"] });

  await settingsPage.locator("#lumora-logout").click();
  await expect(historyPage.locator("#history-state")).toHaveAttribute("data-state", "empty");
  await expect(historyPage.locator("#history-activity-label")).toHaveText("Locally saved words");
  await expect(historyPage.locator(".activity-item")).toHaveCount(0);
  await historyPage.close();
  await settingsPage.close();
});

test("History shows local saves and updates when a saved word is removed or synced", async () => {
  const options = await openExtensionPage("options.html");
  const history = await openExtensionPage("history.html");
  const article = await context.newPage();
  const savedWords = history.locator(".activity-item .activity-word");
  const word = "bespoke";
  try {
    await setExtensionStorage(context, {
      backendBaseUrl: mockBackend.apiBaseUrl,
      authToken: "test-token",
      enabledDictionaryProviderIds: ["backend"],
      enableAllSites: false,
      siteAllowlist: ["127.0.0.1"],
      siteBlocklist: [],
      sendContext: true
    });
    await expect(history.locator("#history-state")).toHaveAttribute("data-state", "empty");
    const accountHistoryReads = mockBackend.requests.filter((request) => request.path === "/api/vocabulary/logs").length;

    const url = `${benchSite.baseUrl}/cases/basic-article.html`;
    await article.goto(url);
    await article.evaluate((term) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = `This ${term} design solved the problem.`;
      document.body.prepend(paragraph);
    }, word);
    const paragraph = article.getByText(`This ${word} design solved the problem.`, { exact: true });
    const point = await paragraph.evaluate((element, word) => {
      const text = element.firstChild!;
      const offset = text.textContent!.indexOf(word);
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + word.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, word);
    const popup = article.locator("[data-owh-popup]");
    const toggle = popup.locator("[data-owh-popup-wordbook-toggle]");
    const lookup = async () => {
      await article.mouse.dblclick(point.x, point.y);
      if (!(await popup.isVisible())) await article.locator("[data-owh-lookup-trigger]").click();
    };
    await lookup();
    await expect(toggle).toHaveAccessibleName("Add to wordbook");
    await toggle.click();
    await expect(savedWords).toHaveText([word]);
    await expect(history.locator("#history-count")).toHaveText("1");
    await expect(history.locator(".content-title")).toHaveText("Basic Article Case");
    await expect(history.locator(".content-source a")).toHaveAttribute("href", url);
    await expect(history.locator(".activity-context mark")).toHaveText(word);
    await expect(history.locator("#history-mastered-metric")).toBeHidden();
    expect(mockBackend.requests.filter((request) => request.path === "/api/vocabulary/logs")).toHaveLength(accountHistoryReads);

    await expect(toggle).toHaveAccessibleName("Remove from wordbook");
    await toggle.click();
    await expect(history.locator("#history-state")).toHaveAttribute("data-state", "empty");
    await expect(savedWords).toHaveCount(0);

    await article.keyboard.press("Escape");
    await lookup();
    await expect(toggle).toHaveAccessibleName("Add to wordbook");
    await toggle.click();
    await expect(savedWords).toHaveText([word]);
    await options.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await options.locator("#lumora-login").click();
    await expect(options.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    await expect(options.locator("#wordbook-sync-status")).toHaveText("Nothing to sync");
    await history.getByRole("button", { name: "Refresh" }).click();
    await expect(history.locator("#history-activity-label")).toHaveText("Activity");
    await expect(savedWords.filter({ hasText: word })).toHaveCount(1);

    await options.locator("#lumora-logout").click();
    await expect(history.locator("#history-state")).toHaveAttribute("data-state", "empty");
    await expect(savedWords).toHaveCount(0);
  } finally {
    await article.close();
    await history.close();
    await options.close();
  }
});

test("Local History paginates older saves and keeps account-owned entries private", async () => {
  const date = new Date();
  const legacyWords = Array.from({ length: 100 }, (_, index) => ({
    id: `unknown:term-${index}`,
    surface: `Term${index}`,
    canonical: `term${index}`,
    source: "unknown", kind: "word", learningLanguage: "en", ownerIdentity: null,
    addedAt: new Date(date.getTime() - 60_000 - index).toISOString()
  }));
  const ownerIdentity = JSON.stringify([mockBackend.baseUrl, "account-user"]);
  const { list } = addUnknownWordToList({ surface: "accountword", ownerIdentity, now: date.toISOString() });
  const owned = enqueuePendingWordbookSync(undefined, {
    id: "account-item", learningLanguage: "en", contentLanguage: "und", ownerIdentity,
    surface: "accountword",
    sourceTitle: "Private account source"
  });
  const guest = enqueuePendingWordbookSync(owned.queue, { learningLanguage: "en", contentLanguage: "und", id: "guest-item", surface: "take care" });
  await setExtensionStorage(context, {
    unknownWordList: { ...list, words: [...list.words, ...legacyWords] },
    pendingWordbookSyncQueueV1: guest.queue,
    importedWordList: parseWordListText({ text: "importedword", format: "txt" }).list
  });
  const history = await openExtensionPage("history.html");
  try {
    const rows = history.locator(".activity-item .activity-word");
    await expect(history.locator("#history-count")).toHaveText("100");
    await expect(rows.first()).toHaveText("take care");
    await history.getByRole("button", { name: "Load more" }).click();
    await expect(history.locator("#history-count")).toHaveText("101");
    await expect(rows.last()).toHaveText("Term99");
    await expect(history.getByRole("button", { name: "Load more" })).toBeHidden();
    await expect(history.locator("#history-timeline")).not.toContainText(/accountword|importedword|Private account source/);
  } finally {
    await history.close();
    await setExtensionStorage(context, {
      unknownWordList: null,
      importedWordList: null,
      pendingWordbookSyncQueueV1: createEmptyPendingWordbookSyncQueue()
    });
  }
});

async function openExtensionPage(path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}
