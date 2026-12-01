import { expect, test, type BrowserContext } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import { getExtensionId, launchExtensionContext, setExtensionStorage } from "../../packages/test-harness/src/extension.js";

let context: BrowserContext;
let benchSite: StartedBenchSite;
let backend: StartedMockBackend;

function postMarkup(index: number) {
  return `<article class="post"><a class="post-link" href="#post-${index}">Post ${index}</a>
    <span class="counter">10 votes</span><span class="counter">10 comments</span>
    ${"<p>A resilient team studies context before each release.</p>".repeat(8)}
    <feed-shadow></feed-shadow></article>`;
}

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  backend = await startMockBackend({ port: 0 });
  ({ context } = await launchExtensionContext());
  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    backendBaseUrl: backend.apiBaseUrl,
    authToken: "test-token",
    enabledDictionaryProviderIds: ["backend"],
    siteAllowlist: ["127.0.0.1"],
    diagnosticsEnabled: true,
    inlineGlossEnabled: true,
    inlineGlossSource: "custom",
    sendContext: true
  });
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await backend?.close();
});

test("a growing shadow-DOM feed does not rediscover all gloss targets for every counter update", async () => {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  let contentContextId = 0;
  cdp.on("Runtime.executionContextCreated", ({ context: executionContext }) => {
    if (executionContext.origin === `chrome-extension://${extensionId}` || executionContext.name === extensionId) {
      contentContextId = executionContext.id;
    }
  });
  await cdp.send("Runtime.enable");
  await page.route("**/feed-performance.html", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><style>
      body{font:16px sans-serif}.post{content-visibility:auto;contain-intrinsic-size:auto 500px;padding:20px}
      .counter{margin:10px}
    </style><main>${Array.from({ length: 32 }, (_, index) => postMarkup(index)).join("")}</main>
    <script>for(const host of document.querySelectorAll('feed-shadow')) {
      host.attachShadow({mode:'open'}).innerHTML='<p>A resilient team.</p>';
    }</script>`
  }));
  try {
    await page.goto(`${benchSite.baseUrl}/feed-performance.html`);
    await page.waitForFunction(() => {
      const diagnostics = JSON.parse(document.getElementById("__owh_diagnostics__")?.textContent ?? "{}");
      return diagnostics.correctness?.actual === 800 && diagnostics.workload?.mutationBatches >= 1;
    });
    expect(contentContextId).toBeGreaterThan(0);
    // Count queries in the extension's actual isolated world. Patching the page
    // world's Document prototype would miss content-script work entirely.
    await cdp.send("Runtime.evaluate", {
      contextId: contentContextId,
      expression: `(() => {
        const original = Document.prototype.querySelectorAll;
        globalThis.__feedTargetQueries = 0;
        Document.prototype.querySelectorAll = function(selector) {
          if (selector === '.owh-highlight') globalThis.__feedTargetQueries++;
          return original.call(this, selector);
        };
      })()`
    });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.evaluate(() => window.scrollTo(0, 0));
    const batchBefore = await page.evaluate(() => JSON.parse(
      document.getElementById("__owh_diagnostics__")!.textContent!
    ).workload.mutationBatches as number);
    await page.evaluate(() => {
      for (const counter of document.querySelectorAll(".counter")) counter.textContent = "11 votes";
    });
    await page.waitForFunction((previous) => JSON.parse(
      document.getElementById("__owh_diagnostics__")?.textContent ?? "{}"
    ).workload?.mutationBatches > previous, batchBefore);
    let queries = await cdp.send("Runtime.evaluate", {
      contextId: contentContextId, expression: "globalThis.__feedTargetQueries", returnByValue: true
    });
    // Only the diagnostic snapshot collects highlights; unchanged counters do
    // not need Word Wise discovery at all. This is a work-count, not a time budget.
    expect(queries.result.value).toBe(1);

    await cdp.send("Runtime.evaluate", { contextId: contentContextId, expression: "globalThis.__feedTargetQueries = 0" });
    await page.evaluate((markup) => document.querySelector("main")!.insertAdjacentHTML("beforeend", markup),
      Array.from({ length: 8 }, (_, index) => postMarkup(32 + index)).join(""));
    await page.waitForFunction(() => JSON.parse(
      document.getElementById("__owh_diagnostics__")?.textContent ?? "{}"
    ).correctness?.actual === 992);
    queries = await cdp.send("Runtime.evaluate", {
      contextId: contentContextId, expression: "globalThis.__feedTargetQueries", returnByValue: true
    });
    // New highlights still get discovered, once for the whole batch, plus the
    // batch's correctness snapshot. Our split text triggers no extra discovery.
    expect(queries.result.value).toBeLessThanOrEqual(3);
    await page.locator(".post-link").first().click();
    await expect(page).toHaveURL(/#post-0$/);
  } finally {
    await page.close();
  }
});
