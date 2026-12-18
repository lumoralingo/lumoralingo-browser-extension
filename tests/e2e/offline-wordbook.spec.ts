import { expect, test, type BrowserContext } from "@playwright/test";
import { parseWordListText } from "../../packages/local-wordbook/src/index.js";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import { readDiagnostics } from "../../packages/test-harness/src/diagnostics.js";
import {
  getExtensionId,
  launchExtensionContext,
  setExtensionStorage
} from "../../packages/test-harness/src/extension.js";

let benchSite: StartedBenchSite;
let context: BrowserContext;

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  const launched = await launchExtensionContext();
  context = launched.context;
  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    diagnosticsEnabled: true,
    enableAllSites: false,
    enableLocalhostByDefault: false,
    siteAllowlist: ["127.0.0.1"],
    siteBlocklist: [],
    youtubeCaptionsEnabled: false
  });
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
});

test("imported word list highlights bench page without starting mock backend", async () => {
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
  const wordbookFile = optionsPage.locator("#wordListFile");
  const replacementNotice = optionsPage.getByText(
    "Importing another file replaces the current wordbook.",
    { exact: true }
  );
  const savedWordbook = optionsPage.getByRole("heading", { name: "Saved wordbook", exact: true });
  await expect(wordbookFile).toBeVisible();
  await expect(savedWordbook).toBeHidden();
  await expect(replacementNotice).toBeHidden();
  await wordbookFile.setInputFiles({
    name: "offline-only.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("resilient\ncontext\nbefore\n")
  });
  await optionsPage.locator("#import-wordlist").click();
  await expect(optionsPage.locator("#status")).toHaveText("Imported 3 words. Ignored 0; duplicates 0.");
  await expect(savedWordbook).toBeVisible();
  await expect(replacementNotice).toBeVisible();
  await optionsPage.close();

  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/offline-import-basic.html`);
  await expect(page.locator("[data-owh-canonical='resilient']")).toHaveText("Resilient");
  await expect(page.locator("[data-owh-canonical='context']")).toHaveText("context");
  await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");
  await expect(page.locator("[data-owh-canonical='art']")).toHaveCount(0);

  const diagnostics = await readDiagnostics(page);
  expect(diagnostics.correctness).toMatchObject({
    expected: 3,
    actual: 3,
    missing: [],
    falsePositive: [],
    wrongContainer: [],
    duplicateWrap: []
  });
  await page.close();
});

test("replacing the first article on a language-tagged page preserves sidebar highlights", async () => {
  await setExtensionStorage(context, {
    importedWordList: parseWordListText({ text: "consonants\ncontext", format: "txt" }).list
  });
  const page = await context.newPage();
  try {
    const url = `${benchSite.baseUrl}/practice-cards`;
    await page.route(url, (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en-US"><body>
        <article>Practice</article><nav>Consonants</nav><main><button>coat</button></main>
      </body></html>`
    }));
    await page.goto(url);
    const sidebar = page.locator("nav .owh-highlight");
    await expect(sidebar).toHaveText("Consonants");
    const original = await sidebar.elementHandle();
    await page.evaluate(() => {
      document.querySelector("button")!.addEventListener("click", (event) => {
        if (!event.ctrlKey) return;
        const card = document.createElement("article");
        card.textContent = "context";
        document.querySelector("article")!.replaceWith(card);
      });
    });
    await page.getByRole("button", { name: "coat" }).click({ modifiers: ["Control"] });
    await expect(page.locator("article .owh-highlight")).toHaveText("context");
    // Waiting only for the final text would miss an unwrap and rewrap between frames.
    expect(await sidebar.evaluate((node, before) => node === before, original)).toBe(true);
  } finally {
    await page.close();
  }
});

test("offline Unicode matching retains original text and removes stale marks when the page language changes", async () => {
  await setExtensionStorage(context, {
    importedWordList: parseWordListText({ text: "ni\ncafé\npan", format: "txt" }).list
  });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/offline-import-basic.html`);
  await page.evaluate(() => {
    document.documentElement.lang = "en-GB";
    const block = document.createElement("p");
    block.id = "language-sample";
    block.textContent = "niño CAFE\u0301 pan";
    document.body.append(block);
  });
  const block = page.locator("#language-sample");
  await expect(block.locator("[data-owh-canonical]")).toHaveText(["CAFE\u0301", "pan"]);
  await page.evaluate(() => { document.documentElement.lang = "es"; });
  await expect(block.locator("[data-owh-canonical]")).toHaveCount(0);
  await expect(block).toHaveText("niño CAFE\u0301 pan");
  await block.evaluate((node) => { node.setAttribute("lang", "en"); });
  await expect(block.locator("[data-owh-canonical]")).toHaveText(["CAFE\u0301", "pan"]);
  await page.close();
});

test("an unknown queue blocks destructive writes and remains byte-for-byte equivalent", async () => {
  const damaged = { schemaVersion: 999, revision: "future", items: [{ id: "retain" }] };
  await setExtensionStorage(context, { pendingWordbookSyncQueueV1: damaged });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${await getExtensionId(context)}/options.html`);
  const result = await page.evaluate(async () => {
    const { chrome } = globalThis as typeof globalThis & {
      chrome: {
        runtime: { sendMessage(message: unknown): Promise<unknown> };
        storage: { local: { get(key: string): Promise<Record<string, unknown>> } };
      };
    };
    const cleared = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_UNKNOWN_WORDS" });
    const stored = await chrome.storage.local.get("pendingWordbookSyncQueueV1");
    return { cleared, queue: stored.pendingWordbookSyncQueueV1 };
  });
  expect(result.cleared).toMatchObject({ ok: false, error: expect.stringMatching(/retained/i) });
  expect(result.queue).toEqual(damaged);
  await page.close();
});
