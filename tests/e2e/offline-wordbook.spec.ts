import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend } from "../../apps/mock-backend/src/server.js";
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

test("one wordbooks panel keeps a failed guest import local and syncs it once to its account", async () => {
  test.setTimeout(90_000);
  const backend = await startMockBackend({ port: 0 });
  const otherBackend = await startMockBackend({ port: 0 });
  const extensionId = await getExtensionId(context);
  const options = await context.newPage();
  const article = await context.newPage();
  const imports = (server: typeof backend) => server.requests.filter(
    (request) => request.path === "/api/settings/wordbooks/import" && request.method === "POST"
  );
  try {
    await options.goto(`chrome-extension://${extensionId}/options.html#section-wordbooks`);
    await expect(options.getByRole("link", { name: "Wordbooks", exact: true })).toBeVisible();
    await expect(options.locator("#section-account").locator("input[type=file]")).toHaveCount(0);
    await expect(options.locator("#section-wordbooks").locator("input[type=file]")).toHaveCount(1);
    await expect(options.locator("#collected-words").getByRole("button", { name: "Export TXT" })).toBeVisible();
    await options.locator("#wordListFile").setInputFiles({
      name: "Reading terms.csv",
      mimeType: "text/csv",
      buffer: Buffer.from('notes,term\n"a, b",context\nexample,"before release"\n')
    });
    await options.getByRole("button", { name: "Import wordbook" }).click();
    await expect(options.locator("#imported-status")).toContainText("Reading terms.csv (1 word · 1 phrase");

    await article.goto(`${benchSite.baseUrl}/cases/offline-import-basic.html`);
    const word = article.locator("[data-owh-canonical='context']");
    const phrase = article.locator("[data-owh-canonical='before release']");
    await expect(word).toHaveText("context");
    await expect(phrase).toHaveText("before release");

    const failure = await fetch(`${backend.baseUrl}/__fail-next-lumora-wordbook-import`, { method: "POST" });
    expect(failure.ok).toBe(true);
    await signIn(options, backend.baseUrl);
    await expect(options.locator("#wordbook-import-sync-status")).toHaveText("Couldn't sync Reading terms.csv.");
    await expect(options.locator("#wordbook-replace-hint")).toBeHidden();
    await expect(article.locator("[data-owh-canonical='resilient']")).toBeVisible();
    await expect(word).toBeVisible();
    await expect(phrase).toBeVisible();
    expect(imports(backend)).toHaveLength(1);

    await signOut(options);
    await signIn(options, otherBackend.baseUrl);
    await expect(options.locator("#lumora-wordbook-empty")).toHaveText("No Shared Wordbooks yet.");
    await expect(options.locator("#wordbook-import-sync")).toBeHidden();
    await expect(word).toHaveCount(0);
    await expect(phrase).toHaveCount(0);
    expect(imports(otherBackend)).toHaveLength(0);

    await signOut(options);
    await signIn(options, backend.baseUrl);
    await options.getByRole("button", { name: "Retry", exact: true }).click();
    const book = options.locator("#lumora-wordbook-list .wordbook-item", { hasText: "Reading terms" });
    await expect(book).toContainText("2 entries");
    await expect(options.locator("#wordbook-import-sync")).toBeHidden();
    await expect(word).toBeVisible();
    await expect(phrase).toBeVisible();

    await signOut(options);
    await expect(phrase).toBeVisible();
    await signIn(options, backend.baseUrl);
    await expect(book).toHaveCount(1);
    await book.getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(phrase).toHaveCount(0);
    await book.getByRole("button", { name: "Activate", exact: true }).click();
    await expect(phrase).toBeVisible();
    await book.getByRole("button", { name: "Delete", exact: true }).click();
    await book.getByRole("button", { name: "Confirm delete", exact: true }).click();
    await expect(book).toHaveCount(0);
    await expect(word).toHaveCount(0);
    await expect(phrase).toHaveCount(0);
    expect(imports(backend)).toHaveLength(2);
  } finally {
    await options.close();
    await article.close();
    await backend.close();
    await otherBackend.close();
  }
});

async function signIn(options: Page, origin: string) {
  await options.locator("#lumoraBackendOrigin").fill(origin);
  await options.locator("#lumora-login").click();
  await expect(options.locator("#lumora-signed-in-status")).toHaveText("Signed in");
  await expect(options.locator("#lumora-login")).toBeEnabled();
}

async function signOut(options: Page) {
  await options.locator("#lumora-logout").click();
  await expect(options.locator("#lumora-signed-in-status")).toHaveText("Signed out");
  await expect(options.locator("#lumora-logout")).toBeEnabled();
  await expect(options.locator("#lumora-logout")).toBeEnabled();
}
