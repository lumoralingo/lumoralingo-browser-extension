import { expect, test, type BrowserContext } from "@playwright/test";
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
