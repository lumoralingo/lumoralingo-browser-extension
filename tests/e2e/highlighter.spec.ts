import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import { addUnknownWordToList, parseWordListText } from "../../packages/local-wordbook/src/index.js";
import {
  assertCleanDiagnostics,
  type Diagnostics,
  readDiagnostics,
  waitForCleanDiagnostics,
  waitForCleanDiagnosticsCount
} from "../../packages/test-harness/src/diagnostics.js";
import { getExtensionId, launchExtensionContext, setExtensionStorage } from "../../packages/test-harness/src/extension.js";

let benchSite: StartedBenchSite;
let mockBackend: StartedMockBackend;
let context: BrowserContext;
const TEST_SITE_ALLOWLIST = ["127.0.0.1"];
const HOVER_GLOSS_SELECTOR = "[data-owh-inline-gloss-layer='document'][data-owh-inline-gloss-layout='hover']";

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  mockBackend = await startMockBackend({ port: 0 });
  const launched = await launchExtensionContext();
  context = launched.context;
  await saveOptions({ providerId: "backend", siteAllowlist: TEST_SITE_ALLOWLIST });
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await mockBackend?.close();
});

test("unsupported pages translate Unicode selections without loading English learning state", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ enabledTranslationProviderIds: ["deeplx"], deepLXBaseUrl: `${mockBackend.baseUrl}/translate` });
  const page = await context.newPage();
  try {
    const url = `${benchSite.baseUrl}/language-scope`;
    await page.route(url, (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: '<!doctype html><html lang="es-MX"><body><p>niño resilient</p><p id="local">context</p></body></html>'
    }));
    await page.goto(url);
    await readDiagnostics(page);
    await expect(page.locator("[data-owh-canonical]")).toHaveCount(0);
    await doubleClickWord(page, "niño");
    await page.locator("[data-owh-lookup-trigger]").click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toContainText("translated: niño");
    await expect(popup.locator("[data-owh-learning-action], [data-owh-popup-wordbook-toggle]")).toHaveCount(0);
    const requests = mockBackend.requests.filter((r) => !r.path.startsWith("/__"));
    expect(requests.map((r) => r.path)).toEqual(["/translate"]);
    expect(requests[0].body).toMatchObject({ source_lang: "ES", text: "niño" });
    await page.locator("#local").evaluate((node) => node.setAttribute("lang", "en-GB"));
    await expect(page.locator("[data-owh-canonical]")).toHaveText(["context"]);
    await expect(popup).toHaveCount(0);
  } finally {
    await page.close();
    await saveOptions({ providerId: "backend" });
  }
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

test("Word Wise does not rewrite inactive highlights when hovering one word on a long page", async () => {
  await clearLookupCache();
  const profile = mockLlmProfile("mock-inline-gloss-inactive-style-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/large-static-100k.html`);
    await waitForCleanDiagnosticsCount(page, 600);
    await page.mouse.move(1, 1);
    await page.waitForTimeout(300);
    const target = page.locator("[data-owh-canonical='resilient']").first();
    await target.evaluate((element) => {
      const inactive = new Set(document.querySelectorAll(".owh-highlight"));
      inactive.delete(element);
      const probe = { writes: 0, observer: null as MutationObserver | null };
      probe.observer = new MutationObserver((records) => {
        probe.writes += records.filter((record) => inactive.has(record.target as Element)).length;
      });
      probe.observer.observe(document.body, { attributes: true, attributeFilter: ["style"], subtree: true });
      (window as Window & { __inactiveGlossStyleProbe?: typeof probe }).__inactiveGlossStyleProbe = probe;
    });
    await target.hover();
    await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveText("able to recover");
    await page.waitForTimeout(250);
    const writes = await page.evaluate(() => {
      const probe = (window as Window & {
        __inactiveGlossStyleProbe?: { writes: number; observer: MutationObserver | null };
      }).__inactiveGlossStyleProbe!;
      probe.observer?.disconnect();
      return probe.writes;
    });
    expect(writes).toBe(0);
    await expect(page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']")).toHaveCount(0);
    await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveCount(1);
  } finally {
    await page.close();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

for (const rootKind of ["document", "shadow"] as const) {
  test(`Word Wise keeps a stationary hover stable beside punctuation and a citation in ${rootKind} content`, async () => {
    const profile = mockLlmProfile(`mock-inline-gloss-stationary-${rootKind}`);
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/word-wise-interactions.html`);
      await waitForCleanDiagnostics(page);
      await page.mouse.move(1, 1);
      await page.evaluate((kind) => {
        const host = document.createElement("section");
        host.dataset.testid = "stationary-gloss";
        const root = kind === "shadow" ? host.attachShadow({ mode: "open" }) : host;
        const paragraph = document.createElement("p");
        paragraph.style.cssText = "width: 600px; font: 16px/26px Arial, sans-serif;";
        paragraph.innerHTML = '<span data-prefix>They remain </span><span data-term>resilient</span>.<sup>[84]</sup> The next sentence follows.';
        root.append(paragraph);
        document.querySelector("article")!.append(host);
      }, rootKind);
      const fixture = page.getByTestId("stationary-gloss");
      const target = fixture.locator(".owh-highlight");
      await expect(target).toBeVisible();
      await target.evaluate((element) => {
        const paragraph = element.closest("p")!;
        const prefix = paragraph.querySelector("[data-prefix]")!;
        // The word alone fits at the line end; word + punctuation/citation do not.
        // Turning it into an atomic inline-grid creates a new break opportunity.
        paragraph.style.width = `${prefix.getBoundingClientRect().width + element.getBoundingClientRect().width + 1}px`;
      });
      await target.scrollIntoViewIfNeeded();
      const before = (await target.boundingBox())!;
      const prefix = (await fixture.locator("[data-prefix]").boundingBox())!;
      expect(before.y).toBeGreaterThan(prefix.y);
      await target.evaluate((element) => {
        const counts = { over: 0, out: 0 };
        element.addEventListener("pointerover", () => { counts.over += 1; });
        element.addEventListener("pointerout", () => { counts.out += 1; });
        (window as Window & { __stationaryHoverCounts?: typeof counts }).__stationaryHoverCounts = counts;
      });
      // One real input event only: locator.hover() retries could hide the loop.
      await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
      await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveText("able to recover");
      await expect(target.locator("[data-owh-inline-gloss-base]")).toHaveCount(0);
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => (window as Window & {
        __stationaryHoverCounts?: { over: number; out: number };
      }).__stationaryHoverCounts)).toEqual({ over: 1, out: 0 });
      expect(await target.boundingBox()).toEqual(before);
      await expect(target).toHaveText("resilient");
      await page.mouse.move(1, 1);
      await expect(target).not.toHaveAttribute("data-owh-inline-gloss");
      // Cached re-entry must be just as stable as the first response.
      await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
      await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveText("able to recover");
      await page.waitForTimeout(350);
      expect(await target.boundingBox()).toEqual(before);
      expect(await page.evaluate(() => (window as Window & {
        __stationaryHoverCounts?: { over: number; out: number };
      }).__stationaryHoverCounts)).toEqual({ over: 2, out: 1 });
    } finally {
      await page.close();
      await saveOptions({ inlineGlossEnabled: false });
    }
  });
}

for (const rootKind of ["document", "shadow"] as const) {
  test(`Word Wise hover escapes clipped titles and comments without changing their layout in ${rootKind} content`, async () => {
    await resetLocalWordbook();
    await setExtensionStorage(context, {
      importedWordList: parseWordListText({
        text: "resilient\nstudy\ncontext\nart\nrun",
        format: "txt",
        name: "Hover tooltip regression"
      }).list,
      // TXT import accepts single words; seed the phrase through its supported list.
      unknownWordList: addUnknownWordToList({ surface: "make up for" }).list
    });
    const profile = mockLlmProfile(`mock-inline-gloss-clipping-${rootKind}`);
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/word-wise-interactions.html`);
      await waitForCleanDiagnostics(page);
      await page.mouse.move(1, 1);
      await page.evaluate((kind) => {
        const host = document.createElement("section");
        host.dataset.testid = "clipped-hover-fixture";
        const root = kind === "shadow" ? host.attachShadow({ mode: "open" }) : host;
        const template = document.getElementById("clipped-hover-template") as HTMLTemplateElement;
        root.append(template.content.cloneNode(true));
        document.querySelector("article")!.append(host);
      }, rootKind);
      const fixture = page.getByTestId("clipped-hover-fixture");
      const readMore = fixture.getByTestId("clipped-read-more");
      const tip = page.locator(HOVER_GLOSS_SELECTOR);
      for (const [id, term, gloss] of [
        ["clipped-title", "resilient", "able to recover"],
        ["clipped-comment", "make up for", "plain meaning"]
      ]) {
        const container = fixture.getByTestId(id);
        const target = container.locator(".owh-highlight");
        await expect(target).toBeVisible();
        await target.scrollIntoViewIfNeeded();
        const before = (await target.boundingBox())!;
        const readMoreBefore = await readMore.boundingBox();
        const dimensions = () => container.evaluate((element) => ({
          height: element.getBoundingClientRect().height,
          scrollHeight: element.scrollHeight,
          scrollWidth: element.scrollWidth
        }));
        const dimensionsBefore = await dimensions();
        const point = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
        await page.mouse.move(point.x, point.y);
        await expect(tip).toHaveText(gloss);
        await expect(tip).toHaveAttribute("data-owh-gloss-term", term);
        await expect(tip).toBeVisible();
        await expect.poll(async () => Math.abs((await tip.boundingBox())!.y - (point.y + 24))).toBeLessThanOrEqual(1);
        expect(await tip.evaluate((element) => element.parentElement === document.documentElement)).toBe(true);
        expect(await tip.evaluate((element) => element.childElementCount)).toBe(0);
        expect(await target.boundingBox()).toEqual(before);
        expect(await dimensions()).toEqual(dimensionsBefore);
        expect(await readMore.boundingBox()).toEqual(readMoreBefore);
        await expect(readMore).toHaveAttribute("aria-expanded", "false");
        await expect(target.locator("[data-owh-inline-gloss-base]")).toHaveCount(0);
        await expect(target).not.toHaveAttribute("title");
        await page.mouse.move(point.x + 2, point.y);
        await expect.poll(async () => Math.abs((await tip.boundingBox())!.x - (point.x + 12))).toBeLessThanOrEqual(1);
        await page.keyboard.press("Escape");
        await expect(tip).toHaveCount(0);
        await page.mouse.move(1, 1);
      }
      await expect(fixture.locator(".owh-highlight")).toHaveCount(2);
      await expect(fixture.getByTestId("clipped-comment").locator(".owh-highlight"))
        .toHaveAttribute("data-owh-match-kind", "phrase");
    } finally {
      await page.close();
      await resetLocalWordbook();
      await saveOptions({ inlineGlossEnabled: false });
    }
  });
}

test("Word Wise keeps word spacing and double-Control toggles page-wide display", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = mockLlmProfile("mock-inline-gloss-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmEnabled: false,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await waitForCleanDiagnostics(page);
    const resilientHighlight = page.locator("[data-owh-canonical='resilient']").first();
    await page.waitForTimeout(300);
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(0);
    await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);

    await resilientHighlight.dispatchEvent("pointerover");
    await page.evaluate(() => {
      for (let index = 0; index < 2; index += 1) {
        window.dispatchEvent(new KeyboardEvent("keydown", {
          bubbles: true,
          ctrlKey: true,
          key: "Control"
        }));
        window.dispatchEvent(new KeyboardEvent("keyup", {
          bubbles: true,
          key: "Control"
        }));
      }
    });
    await page.waitForTimeout(100);
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(0);
    await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);

    await page.keyboard.press("Control");
    await page.waitForTimeout(400);
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(0);

    await resilientHighlight.hover();
    const hoverGloss = page.locator(HOVER_GLOSS_SELECTOR);
    await expect(hoverGloss).toHaveText("able to recover");
    await expect(resilientHighlight).toBeVisible();
    await expect(page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']")).toHaveCount(0);
    const initialGlossRequests = mockBackend.requests.filter(
      (request) => request.path === "/v1/llm/chat/completions" &&
        JSON.stringify(request.body).includes("A resilient team studies context before each release.")
    );
    expect(initialGlossRequests).toHaveLength(1);
    const initialGlossBody = initialGlossRequests[0].body as {
      messages?: Array<{ content?: string }>;
    };
    expect(initialGlossBody.messages?.some((message) =>
      message.content?.includes('"term":"resilient"')
    )).toBe(true);
    await expect(resilientHighlight).toHaveText("resilient");
    await expect(resilientHighlight.locator("[data-owh-inline-gloss]")).toHaveCount(0);
    await expect(resilientHighlight).toHaveAttribute("aria-description", "Short meaning: able to recover");
    await expect(hoverGloss).toHaveCount(1);
    await expect(hoverGloss).toHaveCSS("position", "fixed");
    await expect(hoverGloss).toHaveCSS("font-size", "13px");
    await expect(hoverGloss).toHaveCSS("background-color", "rgb(250, 250, 250)");
    await expect(hoverGloss).toHaveCSS("pointer-events", "none");
    await expect(resilientHighlight.locator("[data-owh-inline-gloss-base]")).toHaveCount(0);
    await expect(resilientHighlight).not.toHaveAttribute("data-owh-inline-gloss");
    await expect(resilientHighlight).not.toHaveAttribute("title");

    const requestCountAfterFirstHover = mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    ).length;
    await page.mouse.move(1, 1);
    await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);
    await expect(resilientHighlight).not.toHaveAttribute("aria-description", /.+/u);
    await resilientHighlight.hover();
    await expect(hoverGloss).toHaveText("able to recover");
    await page.waitForTimeout(250);
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(requestCountAfterFirstHover);
    await page.mouse.move(1, 1);

    await page.evaluate(() => {
      const fixture = document.createElement("div");
      fixture.dataset.testid = "inline-gloss-line-layout";
      fixture.style.cssText = "width: 260px; font: 20px/20px Arial, sans-serif;";
      fixture.innerHTML = [
        '<span data-testid="inline-gloss-first-line">',
        '<span data-testid="inline-gloss-left">A </span>',
        '<span data-testid="inline-gloss-term">resilient</span>',
        '<span data-testid="inline-gloss-right"> team.</span>',
        "</span><br>",
        '<span data-testid="inline-gloss-next-line">The next line remains readable.</span>'
      ].join("");
      document.querySelector("article")?.append(fixture);
    });
    const layoutHighlight = page.locator("[data-testid='inline-gloss-term'] [data-owh-canonical='resilient']");
    // Wait for the dynamic highlight before measuring sibling positions.
    await expect(layoutHighlight).toBeVisible();
    const leftWord = page.locator("[data-testid='inline-gloss-left']");
    const rightWord = page.locator("[data-testid='inline-gloss-right']");
    const nextLine = page.locator("[data-testid='inline-gloss-next-line']");
    const [highlightBefore, leftBefore, rightBefore, nextLineBefore] = await Promise.all([
      layoutHighlight.boundingBox(),
      leftWord.boundingBox(),
      rightWord.boundingBox(),
      nextLine.boundingBox()
    ]);
    await layoutHighlight.hover();
    await expect(hoverGloss).toHaveText("able to recover");
    await expect(layoutHighlight.locator("[data-owh-inline-gloss-base]")).toHaveCount(0);
    const [highlightAfter, leftAfter, rightAfter, nextLineAfter] = await Promise.all([
      layoutHighlight.boundingBox(),
      leftWord.boundingBox(),
      rightWord.boundingBox(),
      nextLine.boundingBox()
    ]);
    expect(highlightBefore).toBeTruthy();
    expect(highlightAfter).toBeTruthy();
    expect(leftBefore).toBeTruthy();
    expect(leftAfter).toBeTruthy();
    expect(rightBefore).toBeTruthy();
    expect(rightAfter).toBeTruthy();
    expect(nextLineAfter).toBeTruthy();
    expect(highlightAfter).toEqual(highlightBefore);
    expect(leftAfter!.x + leftAfter!.width).toBeCloseTo(leftBefore!.x + leftBefore!.width, 1);
    expect(rightAfter!.x).toBeCloseTo(rightBefore!.x, 1);
    expect(nextLineAfter).toEqual(nextLineBefore);

    // Explicit page-wide mode still reserves a meaning row between prose lines.
    await doubleTapControl(page);
    await expect(layoutHighlight).toHaveAttribute("data-owh-inline-gloss-layout", "page");
    await expect(hoverGloss).toHaveCount(0);
    const [pageHighlight, pageBase, pageNextLine] = await Promise.all([
      layoutHighlight.boundingBox(),
      layoutHighlight.locator("[data-owh-inline-gloss-base]").boundingBox(),
      nextLine.boundingBox()
    ]);
    expect(pageBase!.width).toBeCloseTo(highlightBefore!.width, 1);
    expect(pageNextLine!.y).toBeGreaterThanOrEqual(pageHighlight!.y + pageHighlight!.height - 1.1);
    expect(pageNextLine!.y).toBeGreaterThan(pageBase!.y + pageBase!.height + 8);
    await doubleTapControl(page);

    await page.mouse.move(1, 1);
    await page.evaluate(() => {
      const paragraph = document.createElement("p");
      paragraph.dataset.testid = "dynamic-inline-gloss";
      paragraph.textContent = "The timeout protects this request.";
      document.querySelector("article")?.append(paragraph);
    });
    const timeoutHighlight = page.locator("[data-testid='dynamic-inline-gloss'] [data-owh-canonical='timeout']");
    await expect(timeoutHighlight).toBeVisible();
    await timeoutHighlight.hover();
    await expect(hoverGloss).toHaveText("time limit");
    await expect.poll(() => mockBackend.requests.filter(
      (request) => request.path === "/v1/llm/chat/completions" &&
        JSON.stringify(request.body).includes("The timeout protects this request.")
    ).length).toBeGreaterThanOrEqual(1);

    await page.evaluate(() => {
      const duplicates = document.createElement("section");
      duplicates.dataset.testid = "inline-gloss-duplicates";
      duplicates.style.cssText = "font: 16px/24px Arial, sans-serif;";
      for (let index = 0; index < 10; index += 1) {
        const paragraph = document.createElement("p");
        paragraph.style.margin = "0";
        paragraph.textContent = "A resilient team studies context before each release.";
        duplicates.append(paragraph);
      }
      document.querySelector("article")?.append(duplicates);
    });
    const duplicateHighlights = page.locator(
      "[data-testid='inline-gloss-duplicates'] [data-owh-canonical='resilient']"
    );
    await expect(duplicateHighlights).toHaveCount(10);
    await page.mouse.move(1, 1);
    await duplicateHighlights.last().hover();
    await expect(hoverGloss).toHaveText("able to recover");
    await expect(duplicateHighlights.filter({ has: page.locator("[data-owh-inline-gloss-base]") }))
      .toHaveCount(0);
    await page.mouse.move(1, 1);
    await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);

    await doubleTapControl(page);
    await expect(page.locator(
      "[data-testid='inline-gloss-duplicates'] [data-owh-canonical='resilient'][data-owh-inline-gloss-state='ready']"
    )).toHaveCount(10);

    await page.evaluate(() => {
      for (const selector of [
        "[data-testid='inline-gloss-line-layout']",
        "[data-testid='dynamic-inline-gloss']",
        "[data-testid='inline-gloss-duplicates']"
      ]) {
        document.querySelector(selector)?.remove();
      }
    });
    await expect(page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']")).toHaveCount(5);
    await page.waitForTimeout(500);
    const requestCountBeforeToggle = mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    ).length;

    await doubleTapControl(page);
    await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);
    await expect(resilientHighlight).not.toHaveAttribute("aria-description", /.+/u);

    await resilientHighlight.hover();
    await expect(hoverGloss).toHaveText("able to recover");
    await page.waitForTimeout(250);
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(requestCountBeforeToggle);
    await page.mouse.move(1, 1);

    await doubleTapControl(page);
    await expect(page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']")).toHaveCount(5);
    await page.reload();
    await waitForCleanDiagnostics(page);
    await page.waitForTimeout(300);
    await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(requestCountBeforeToggle);

    await saveOptions({ inlineGlossEnabled: false });
  } finally {
    await page.keyboard.up("Control").catch(() => undefined);
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.close();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

for (const rootKind of ["document", "shadow"] as const) {
  test(`Word Wise isolates paragraph indentation in ${rootKind} content`, async () => {
    await clearLookupCache();
    const profile = mockLlmProfile("mock-inline-gloss-indent-model");
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/word-wise-interactions.html`);
      await waitForCleanDiagnostics(page);
      await page.mouse.move(1, 1);
      await page.evaluate((kind) => {
        const host = document.createElement("div");
        host.style.cssText = "width: 800px; font: 16px/1.3 'Times New Roman', serif;";
        const root = kind === "shadow" ? host.attachShadow({ mode: "open" }) : host;
        const style = document.createElement("style");
        // Real-page failure: the generated blocks inherited the paragraph's
        // first-line indent, while the site's noindent table prose worked.
        style.textContent = ".indent-prose { text-indent: 32px; } .indent-prose.noindent { text-indent: 0; }";
        root.append(style);
        for (const noindent of [false, true]) {
          const paragraph = document.createElement("p");
          paragraph.className = `indent-prose${noindent ? " noindent" : ""}`;
          paragraph.dataset.testid = "indent-prose";
          // Cover a highlight at the paragraph start as well as mid-sentence.
          paragraph.textContent = "run before lunch; we run after lunch.";
          root.append(paragraph);
        }
        document.querySelector("article")!.replaceChildren(host);
      }, rootKind);
      const paragraphs = page.getByTestId("indent-prose");
      const highlights = paragraphs.locator(".owh-highlight");
      await expect(highlights).toHaveCount(4);
      const measureProse = () => paragraphs.evaluateAll((elements) => elements.map((element) => {
        const glyphs: number[] = [];
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          for (const match of (node.textContent ?? "").matchAll(/\S/gu)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + 1);
            glyphs.push(range.getBoundingClientRect().left);
          }
        }
        return {
          indent: getComputedStyle(element).textIndent,
          firstInset: glyphs[0] - element.getBoundingClientRect().left,
          glyphs,
          widths: Array.from(element.querySelectorAll(".owh-highlight"), (word) => word.getBoundingClientRect().width)
        };
      }));
      const before = await measureProse();
      expect(before.map((paragraph) => paragraph.indent)).toEqual(["32px", "0px"]);
      expect(before[0].firstInset - before[1].firstInset).toBe(32);

      await doubleTapControl(page);
      await expect(paragraphs.locator("[data-owh-inline-gloss-state='ready']")).toHaveCount(4);
      await expect.poll(() => highlights.evaluateAll((elements) => elements.every((element) =>
        getComputedStyle(element, "::after").visibility === "visible"
      ))).toBe(true);
      expect(await measureProse()).toEqual(before);
      const meanings = await highlights.evaluateAll((elements) => elements.map((element) => {
        const pseudo = getComputedStyle(element, "::after");
        const measure = document.createElement("canvas").getContext("2d")!;
        measure.font = `${pseudo.fontStyle} ${pseudo.fontWeight} ${pseudo.fontSize} ${pseudo.fontFamily}`;
        return {
          hostIndent: getComputedStyle(element).textIndent,
          baseIndent: getComputedStyle(element.querySelector("[data-owh-inline-gloss-base]")!).textIndent,
          meaningIndent: pseudo.textIndent,
          content: pseudo.content,
          width: Number.parseFloat(pseudo.width),
          textWidth: measure.measureText(element.getAttribute("data-owh-inline-gloss-text")!).width +
            Number.parseFloat(pseudo.paddingLeft) + Number.parseFloat(pseudo.paddingRight)
        };
      }));
      for (const meaning of meanings) {
        expect(meaning.hostIndent).toBe("0px");
        expect(meaning.baseIndent).toBe("0px");
        expect(meaning.meaningIndent).toBe("0px");
        expect(meaning.content).toBe('"operate"');
        expect(meaning.width).toBeGreaterThanOrEqual(meaning.textWidth);
        // A 32px inherited indent used to consume nearly this entire label.
        expect(meaning.width).toBeLessThan(40);
      }

      await doubleTapControl(page);
      await expect(paragraphs.locator("[data-owh-inline-gloss]")).toHaveCount(0);
      await expect(paragraphs.locator("[data-owh-inline-gloss-base]")).toHaveCount(0);
      expect(await measureProse()).toEqual(before);
      expect(await highlights.evaluateAll((elements) => elements.map((element) => ({
        inlineIndent: (element as HTMLElement).style.getPropertyValue("text-indent"),
        inheritedIndent: getComputedStyle(element).textIndent
      })))).toEqual([
        { inlineIndent: "", inheritedIndent: "32px" },
        { inlineIndent: "", inheritedIndent: "32px" },
        { inlineIndent: "", inheritedIndent: "0px" },
        { inlineIndent: "", inheritedIndent: "0px" }
      ]);
    } finally {
      await page.close();
      await saveOptions({ inlineGlossEnabled: false });
    }
  });

  test(`Word Wise preserves prose and switches crowded tips in ${rootKind} content`, async () => {
    await clearLookupCache();
    const profile = mockLlmProfile("mock-inline-gloss-single-line-model");
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/word-wise-interactions.html`);
      await waitForCleanDiagnostics(page);
      await page.mouse.move(1, 1);
      await page.evaluate((kind) => {
        const host = document.createElement("div");
        host.style.cssText = "width: min(480px, 100%); font: 20px/20px Arial, sans-serif;";
        const root = kind === "shadow" ? host.attachShadow({ mode: "open" }) : host;
        const row = document.createElement("p");
        row.dataset.testid = "adjacent-gloss-words";
        row.style.margin = "0";
        row.textContent = "art run context resilient";
        const sparse = document.createElement("p");
        sparse.dataset.testid = "sparse-gloss-words";
        sparse.style.margin = "0";
        sparse.textContent = "That is art. This context stays clear.";
        const nextLine = document.createElement("p");
        nextLine.dataset.testid = "adjacent-gloss-next-line";
        nextLine.style.margin = "0";
        nextLine.textContent = "The following line stays readable.";
        root.append(row, sparse, nextLine);
        document.querySelector("article")!.replaceChildren(host);
      }, rootKind);
      const row = page.getByTestId("adjacent-gloss-words");
      const sparse = page.getByTestId("sparse-gloss-words");
      const highlights = row.locator(".owh-highlight");
      await expect(highlights).toHaveCount(4);
      await expect(sparse.locator(".owh-highlight")).toHaveCount(2);

      // Measure actual prose (including punctuation), not just annotation boxes.
      // Labels must not change horizontal advance or cause extra word wrapping.
      for (const width of [800, 240, 100, 800]) {
        await page.keyboard.press("Escape");
        await expect(row.locator("[data-owh-inline-gloss]")).toHaveCount(0);
        await page.setViewportSize({ width, height: 800 });
        for (const fixture of [row, sparse]) {
          await fixture.evaluate((element) => {
            const samples: Array<{ node: Node; offset: number; left: number }> = [];
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              for (const match of (node.textContent ?? "").matchAll(/\S/gu)) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + 1);
                samples.push({ node, offset: match.index, left: range.getBoundingClientRect().left });
              }
            }
            (element as Element & { glyphSamples?: typeof samples }).glyphSamples = samples;
          });
        }
        await doubleTapControl(page);
        await expect(row.locator("[data-owh-inline-gloss-state='ready']")).toHaveCount(4);
        await expect(sparse.locator("[data-owh-inline-gloss-state='ready']")).toHaveCount(2);
        await expect(row.locator("[data-owh-canonical='resilient']")).toHaveAttribute(
          "data-owh-inline-gloss-text", "recovering quickly after difficulties"
        );
        await expect.poll(() => highlights.evaluateAll((elements) => elements.every((element) =>
          getComputedStyle(element, "::after").visibility === "visible"
        ))).toBe(true);
        for (const fixture of [row, sparse]) {
          const shift = await fixture.evaluate((element) => Math.max(...(element as Element & {
            glyphSamples?: Array<{ node: Node; offset: number; left: number }>;
          }).glyphSamples!.map(({ node, offset, left }) => {
            // Live Ranges collapse when a text node is moved into the gloss base.
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            return Math.abs(range.getBoundingClientRect().left - left);
          })));
          expect(shift).toBeLessThanOrEqual(0.1);
        }
        const boxes = await highlights.evaluateAll((elements) => elements.map((element) => {
          const host = element.getBoundingClientRect();
          const base = element.querySelector("[data-owh-inline-gloss-base]")!.getBoundingClientRect();
          const pseudo = getComputedStyle(element, "::after");
          const width = Number.parseFloat(pseudo.width);
          const height = Number.parseFloat(pseudo.height);
          const offset = Number.parseFloat(pseudo.translate) || 0;
          const left = host.left + (host.width - width) / 2 + offset;
          const bottom = host.bottom - Number.parseFloat(getComputedStyle(element).paddingBottom);
          const measure = document.createElement("canvas").getContext("2d")!;
          measure.font = `${pseudo.fontStyle} ${pseudo.fontWeight} ${pseudo.fontSize} ${pseudo.fontFamily}`;
          const textWidth = measure.measureText(element.getAttribute("data-owh-inline-gloss-text")!).width +
            Number.parseFloat(pseudo.paddingLeft) + Number.parseFloat(pseudo.paddingRight);
          return {
            hostWidth: host.width,
            hostHeight: host.height,
            baseHeight: base.height,
            baseWidth: base.width,
            baseTop: base.top,
            title: element.getAttribute("title"),
            gloss: element.getAttribute("data-owh-inline-gloss-text"),
            textWidth,
            whiteSpace: pseudo.whiteSpace,
            textOverflow: pseudo.textOverflow,
            lineHeight: Number.parseFloat(pseudo.lineHeight),
            width,
            height,
            left,
            right: left + width,
            top: bottom - height,
            bottom
          };
        }));
        for (const box of boxes) {
          // Checking highlight bounds alone misses the overhanging ::after text.
          expect(box.width).toBeGreaterThan(0);
          expect(box.hostWidth).toBeLessThanOrEqual(box.baseWidth + 0.1);
          expect(box.hostHeight).toBeGreaterThanOrEqual(box.baseHeight + box.height);
          expect(box.height).toBeCloseTo(box.lineHeight, 1);
          expect(box.whiteSpace).toBe("nowrap");
          if (box.width < box.textWidth - 0.1) {
            expect(box.textOverflow).toBe("ellipsis");
            expect(box.title).toBe(box.gloss);
          }
        }
        const textLines = new Set(boxes.map((box) => Math.round(box.baseTop)));
        if (width === 800) {
          expect(textLines.size).toBe(1);
          expect(new Set(boxes.map((box) => Math.round(box.top))).size).toBe(1);
          expect(boxes[3].width).toBeGreaterThanOrEqual(boxes[3].textWidth - 0.1);
        } else if (width === 100) {
          expect(textLines.size).toBeGreaterThan(1);
        }
        expect(await row.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
        for (let index = 0; index < boxes.length; index += 1) {
          for (const other of boxes.slice(index + 1)) {
            const box = boxes[index];
            const overlaps = box.left < other.right - 0.1 && box.right > other.left + 0.1 &&
              box.top < other.bottom - 0.1 && box.bottom > other.top + 0.1;
            expect(overlaps).toBe(false);
          }
        }
        const nextLine = await page.getByTestId("adjacent-gloss-next-line").boundingBox();
        expect(nextLine!.y).toBeGreaterThanOrEqual(Math.max(...boxes.map((box) => box.bottom)) - 0.1);
        await expect(row).toHaveText("art run context resilient");
        await row.screenshot({ path: test.info().outputPath(`word-wise-${width}.png`) });
        await sparse.screenshot({ path: test.info().outputPath(`word-wise-sparse-${width}.png`) });
      }

      const measureTips = () => highlights.evaluateAll((elements) => elements.map((element) => {
        const host = element.getBoundingClientRect();
        const pseudo = getComputedStyle(element, "::after");
        const width = Number.parseFloat(pseudo.width);
        const height = Number.parseFloat(pseudo.height);
        const left = host.left + (host.width - width) / 2 + (Number.parseFloat(pseudo.translate) || 0);
        const bottom = host.bottom - Number.parseFloat(getComputedStyle(element).paddingBottom);
        const measure = document.createElement("canvas").getContext("2d")!;
        measure.font = `${pseudo.fontStyle} ${pseudo.fontWeight} ${pseudo.fontSize} ${pseudo.fontFamily}`;
        return {
          host: { left: host.left, top: host.top, width: host.width, height: host.height },
          foreground: element.hasAttribute("data-owh-inline-gloss-foreground"),
          zIndex: Number(getComputedStyle(element).zIndex),
          background: pseudo.backgroundColor,
          opacity: pseudo.opacity,
          textWidth: measure.measureText(element.getAttribute("data-owh-inline-gloss-text")!).width +
            Number.parseFloat(pseudo.paddingLeft) + Number.parseFloat(pseudo.paddingRight),
          left, right: left + width, top: bottom - height, bottom, width
        };
      }));
      const resting = await measureTips();
      const rowBefore = await row.boundingBox();
      const requestCount = mockBackend.requests.filter((request) =>
        request.path === "/v1/llm/chat/completions" &&
        (request.body as { model?: string })?.model === profile.model
      ).length;
      for (const [index, action] of [[0, "hover"], [1, "hover"], [0, "click"], [1, "click"], [0, "hover"]] as const) {
        const target = highlights.nth(index);
        await target[action]({ position: { x: 5, y: 5 } });
        await expect(target).toHaveAttribute("data-owh-inline-gloss-foreground", "");
        await expect.poll(async () => (await measureTips())[index].width >= resting[index].textWidth).toBe(true);
        const tips = await measureTips();
        const active = tips[index];
        expect(tips.filter((tip) => tip.foreground)).toHaveLength(1);
        expect(active.background).toBe("rgb(255, 251, 230)");
        expect(active.opacity).toBe("1");
        await expect(target).not.toHaveAttribute("title");
        for (let otherIndex = 0; otherIndex < tips.length; otherIndex += 1) {
          expect(tips[otherIndex].host).toEqual(resting[otherIndex].host);
          if (otherIndex !== index) {
            expect(active.zIndex).toBeGreaterThan(tips[otherIndex].zIndex);
            expect(tips[otherIndex].width).toBe(resting[otherIndex].width);
          }
        }
        const neighbor = tips.find((tip, otherIndex) => otherIndex !== index &&
          tip.left < active.right && tip.right > active.left &&
          tip.top < active.bottom && tip.bottom > active.top
        );
        expect(neighbor).toBeTruthy();
        // Temporarily enable pseudo hit-testing to check actual stacking order,
        // not just z-index values. This does not change the rendered appearance.
        const onTop = await target.evaluate((element, point) => {
          const root = element.getRootNode() as Document | ShadowRoot;
          const style = document.createElement("style");
          style.textContent = ".owh-highlight[data-owh-inline-gloss-state='ready']::after { pointer-events: auto !important; }";
          (root instanceof Document ? root.head : root).append(style);
          try {
            return root.elementFromPoint(point.x, point.y) === element;
          } finally {
            style.remove();
          }
        }, {
          x: (Math.max(active.left, neighbor!.left) + Math.min(active.right, neighbor!.right)) / 2,
          y: (Math.max(active.top, neighbor!.top) + Math.min(active.bottom, neighbor!.bottom)) / 2
        });
        expect(onTop).toBe(true);
        expect(await row.boundingBox()).toEqual(rowBefore);
        await row.screenshot({ path: test.info().outputPath(`word-wise-foreground-${index}-${action}.png`) });
      }
      await page.mouse.move(1, 1);
      await expect(highlights.first()).toHaveAttribute("data-owh-inline-gloss-foreground", "");
      expect(mockBackend.requests.filter((request) =>
        request.path === "/v1/llm/chat/completions" &&
        (request.body as { model?: string })?.model === profile.model
      )).toHaveLength(requestCount);

      await doubleTapControl(page);
      await expect(row.locator("[data-owh-inline-gloss-foreground]")).toHaveCount(0);
      await expect(row.locator("[data-owh-inline-gloss]")).toHaveCount(0);
      await expect(row.locator("[data-owh-inline-gloss-base]")).toHaveCount(0);
      await expect(row.locator("[data-owh-inline-gloss-layout]")).toHaveCount(0);
      await expect(row.locator(".owh-highlight[title]")).toHaveCount(0);
      expect(await highlights.evaluateAll((elements) => elements.every((element) =>
        !(element as HTMLElement).style.getPropertyValue("--owh-inline-gloss-width")
      ))).toBe(true);
      await expect(highlights).toHaveCount(4);
      await expect(row).toHaveText("art run context resilient");
    } finally {
      await page.close();
      await saveOptions({ inlineGlossEnabled: false });
    }
  });
}

test("Word Wise preserves show-all across trusted window blur and focus", async () => {
  await clearLookupCache();
  const profile = mockLlmProfile("mock-inline-gloss-focus-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/word-wise-interactions.html`);
    await waitForCleanDiagnostics(page);
    await page.mouse.move(1, 1);
    await doubleTapControl(page);
    const meanings = page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']");
    await expect(meanings).toHaveCount(5);
    const requestCount = mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    ).length;
    await page.evaluate(() => {
      const article = document.querySelector("article")!;
      const bases = new Set(article.querySelectorAll("[data-owh-inline-gloss-base]"));
      const probe = {
        frames: [] as Array<{ count: number; height: number }>,
        removedBases: 0,
        frame: 0,
        observer: null as MutationObserver | null
      };
      probe.observer = new MutationObserver((records) => {
        for (const record of records) {
          probe.removedBases += Array.from(record.removedNodes).filter((node) => bases.has(node as Element)).length;
        }
      });
      probe.observer.observe(article, { childList: true, subtree: true });
      const sample = () => {
        if (probe.frames.length < 120) {
          probe.frames.push({
            count: article.querySelectorAll("[data-owh-inline-gloss-state='ready']").length,
            height: article.getBoundingClientRect().height
          });
          probe.frame = requestAnimationFrame(sample);
        }
      };
      sample();
      (window as Window & { __wordWiseFocusProbe?: typeof probe }).__wordWiseFocusProbe = probe;
      window.addEventListener("blur", (event) => {
        if (event.target === window && event.isTrusted) {
          document.body.dataset.trustedWindowBlur = "true";
        }
      }, true);
      // Synthetic lifecycle events must not change the user's chosen mode.
      window.dispatchEvent(new FocusEvent("blur"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(meanings).toHaveCount(5);

    // Headless tabs stay focused. Entering an iframe produces a real, trusted
    // window blur, exercising the same handler as switching applications.
    await page.frameLocator("iframe").getByRole("button").click();
    await expect(page.locator("body")).toHaveAttribute("data-trusted-window-blur", "true");
    await page.getByTestId("focus-control").click();
    await page.mouse.move(1, 1);
    await expect(meanings).toHaveCount(5);
    const focusProbe = await page.evaluate(() => {
      const probe = (window as Window & {
        __wordWiseFocusProbe?: {
          frames: Array<{ count: number; height: number }>;
          removedBases: number;
          frame: number;
          observer: MutationObserver | null;
        };
      }).__wordWiseFocusProbe!;
      cancelAnimationFrame(probe.frame);
      probe.observer?.disconnect();
      return { frames: probe.frames, removedBases: probe.removedBases };
    });
    expect(focusProbe.removedBases).toBe(0);
    expect(focusProbe.frames.length).toBeGreaterThan(1);
    for (const frame of focusProbe.frames) {
      expect(frame.count).toBe(5);
      expect(frame.height).toBeCloseTo(focusProbe.frames[0].height, 1);
    }
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(requestCount);

    await page.keyboard.press("Escape");
    await expect(meanings).toHaveCount(0);
    await page.frameLocator("iframe").getByRole("button").click();
    await page.getByTestId("focus-control").click();
    await expect(meanings).toHaveCount(0);
  } finally {
    await page.close();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

for (const modifier of ["Control", "Meta"] as const) {
  test(`Word Wise preserves show-all during ${modifier}-double-click with element blur`, async () => {
    await resetLocalWordbook();
    // Keep the existing highlights in the local wordbook after quick-add;
    // otherwise the first local entry replaces the internal backend fixture.
    await setExtensionStorage(context, {
      importedWordList: parseWordListText({
        text: "resilient\nstudy\ncontext\nart\nrun",
        format: "txt",
        name: "Word Wise focus regression"
      }).list
    });
    const profile = mockLlmProfile(`mock-inline-gloss-quick-add-${modifier}-model`);
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/word-wise-interactions.html`);
      await waitForCleanDiagnostics(page);
      const control = page.getByTestId("focus-control");
      await control.click();
      await control.evaluate((element) => {
        element.addEventListener("blur", (event) => {
          if (event.isTrusted) {
            element.setAttribute("data-trusted-blur", "true");
          }
        });
      });
      await doubleTapControl(page);
      const meanings = page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']");
      await expect(meanings).toHaveCount(5);
      await page.evaluate(() => {
        const removed: string[] = [];
        const observer = new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            for (const node of mutation.removedNodes) {
              if (node instanceof Element && node.hasAttribute("data-owh-inline-gloss-base")) {
                removed.push(node.textContent ?? "");
              }
            }
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        (window as Window & { __glossContinuityProbe?: { removed: string[]; observer: MutationObserver } })
          .__glossContinuityProbe = { removed, observer };
      });

      await page.keyboard.down(modifier);
      try {
        await doubleClickWord(page, "before");
      } finally {
        await page.keyboard.up(modifier);
      }
      await expect(control).toHaveAttribute("data-trusted-blur", "true");
      await expect(page.locator("[data-owh-canonical='before']")).toHaveCount(1);
      await page.mouse.move(1, 1);
      await expect(meanings).toHaveCount(6);
      await page.waitForTimeout(500);
      const removedGlosses = await page.evaluate(() => {
        const probe = (window as Window & {
          __glossContinuityProbe?: { removed: string[]; observer: MutationObserver };
        }).__glossContinuityProbe!;
        probe.observer.disconnect();
        return probe.removed;
      });
      expect(removedGlosses).toEqual([]);
      await expect(page.locator("[data-owh-lookup-trigger], [data-owh-popup]")).toHaveCount(0);
      // The modifier+pointer gesture must not seed the next double-tap either.
      await page.keyboard.press(modifier);
      await expect(meanings).toHaveCount(6);
      await page.keyboard.press("Escape");
      await expect(meanings).toHaveCount(0);
    } finally {
      await page.close();
      await resetLocalWordbook();
      await saveOptions({ inlineGlossEnabled: false });
    }
  });
}

test("Word Wise shows a hover loading wave and retries an invalid provider response once", async () => {
  await Promise.all(context.pages().map((existingPage) => existingPage.close()));
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = mockLlmProfile("mock-inline-gloss-retry-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmEnabled: false,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await waitForCleanDiagnostics(page);
    const resilient = page.locator("[data-owh-canonical='resilient']").first();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await resilient.hover();
    const loading = page.locator(`${HOVER_GLOSS_SELECTOR}[data-owh-inline-gloss-state='loading']`);
    await expect(loading).toBeVisible();
    await expect(loading.locator("span").first()).toHaveCSS("animation-name", "owh-inline-gloss-wave");

    await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveText("able to recover");
    await expect(loading).toHaveCount(0);
    await expect.poll(() => mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    ).length).toBe(2);
  } finally {
    await page.close();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

test("Word Wise mode requests new meanings only when highlights enter the viewport", async () => {
  await clearLookupCache();
  const profile = mockLlmProfile("mock-inline-gloss-viewport-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 900, height: 500 });
    await page.goto(`${benchSite.baseUrl}/cases/long-page-scroll.html`);
    await waitForCleanDiagnostics(page);
    await doubleTapControl(page);

    const first = page.locator("[data-owh-canonical='resilient']").first();
    const last = page.locator("[data-owh-canonical='resilient']").last();
    await expect(first).toHaveAttribute("aria-description", "Short meaning: able to recover");
    await expect(last).not.toHaveAttribute("aria-description", /.+/u);

    await last.scrollIntoViewIfNeeded();
    await expect(last).toHaveAttribute("aria-description", "Short meaning: able to recover");
  } finally {
    await page.close();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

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

  const initialDiagnostics = await readDiagnostics(page);
  expect(initialDiagnostics.correctness.actual).toBe(2);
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
  await expect(resilient.locator("xpath=..")).toHaveCSS("pointer-events", "none");
  await resilient.hover();
  await expect(page.locator("[data-owh-quick-actions]")).toBeVisible();
  await openHighlightLookup(page, resilient);

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toHaveAttribute("data-owh-glass-tone", "light");
  await expect(popup.getByRole("button", { name: "Close" })).toHaveCount(0);
  await expect(popup).toContainText("有韧性的");
  const firstSense = popup.locator("[data-owh-dictionary-sense]").first();
  const partOfSpeech = firstSense.locator("[data-owh-dictionary-part-of-speech]");
  await expect(partOfSpeech).toHaveText("adjective");
  await expect(partOfSpeech).toHaveCSS("border-radius", "999px");
  expect(await firstSense.locator("[data-owh-dictionary-definition-line]").evaluate((line) => {
    const tag = line.querySelector("[data-owh-dictionary-part-of-speech]");
    const definition = line.querySelector("[data-owh-dictionary-definition]");
    if (!tag || !definition) {
      return false;
    }
    return definition.contains(tag) && getComputedStyle(line).display === "block";
  })).toBe(true);
  const popupOverflow = await popup.evaluate((element) => {
    const tallContent = document.createElement("div");
    tallContent.style.setProperty("height", "900px", "important");
    tallContent.style.setProperty("min-height", "900px", "important");
    element.append(tallContent);
    const style = getComputedStyle(element);
    const scrollbarStyle = getComputedStyle(element, "::-webkit-scrollbar");
    const scrollbarThumbStyle = getComputedStyle(element, "::-webkit-scrollbar-thumb");
    const dimensions = {
      height: element.getBoundingClientRect().height,
      maxHeight: Number.parseFloat(style.maxHeight),
      overflowY: style.overflowY,
      scrollbarWidth: scrollbarStyle.width,
      scrollbarThumbRadius: scrollbarThumbStyle.borderRadius,
      scrollable: element.scrollHeight > element.clientHeight
    };
    tallContent.remove();
    return dimensions;
  });
  expect(popupOverflow).toMatchObject({
    height: 560,
    maxHeight: 560,
    overflowY: "auto",
    scrollbarWidth: "10px",
    scrollbarThumbRadius: "999px",
    scrollable: true
  });
});

test("synthetic YouTube captions use range overlays and close a stale popup after segment changes", async () => {
  await saveOptions({
    authToken: "test-token",
    enableLocalhostByDefault: false,
    siteAllowlist: TEST_SITE_ALLOWLIST,
    youtubeCaptionsEnabled: true
  });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);

  const initialDiagnostics = await waitForCleanDiagnosticsCount(page, 2);
  expect(initialDiagnostics.correctness.actual).toBe(2);
  expect(initialDiagnostics.youtubeCaptions.activation).toMatchObject({
    activationKind: "synthetic-test",
    syntheticBoundaryEligible: true,
    siteEnabled: true,
    featureEnabled: true,
    effectiveSourceDesired: true
  });
  expect(initialDiagnostics.youtubeCaptions.source).toMatchObject({
    adapterId: "youtube-captions",
    rendererId: "range-overlay",
    health: "active"
  });
  expect(initialDiagnostics.youtubeCaptions.guard).toMatchObject({
    boundaryState: "reserved",
    playerReserved: true,
    claimedRootCount: 1
  });
  expect(initialDiagnostics.youtubeCaptions.overlay).toEqual({
    logicalHandleCount: 5,
    visualRectCount: 2,
    hitboxCount: 5
  });
  expect(initialDiagnostics.actualHighlights).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ canonical: "resilient", rendererId: "range-overlay", sourceId: "youtube-captions" }),
      expect.objectContaining({ canonical: "context", rendererId: "range-overlay", sourceId: "youtube-captions" })
    ])
  );
  await expect(page.locator("#movie_player .owh-highlight, #movie_player [data-owh-canonical]")).toHaveCount(0);
  await expect(page.locator("[data-owh-caption-visual='resilient']")).toBeVisible();

  const initialHitbox = page.getByRole("button", { name: "Look up resilient" });
  await initialHitbox.hover();
  const quickActions = page.locator("[data-owh-quick-actions]");
  await expect(initialHitbox).toHaveCSS("cursor", "pointer");
  await expect(quickActions).toHaveCount(0);
  await initialHitbox.click();
  await expect(quickActions).toHaveAttribute("data-owh-glass-tone", "dark");
  expect(await quickActions.evaluate((toolbar) => {
    const bounds = toolbar.getBoundingClientRect();
    return Array.from(toolbar.querySelectorAll("button")).every((button) => {
      const buttonBounds = button.getBoundingClientRect();
      return buttonBounds.top >= bounds.top && buttonBounds.bottom <= bounds.bottom;
    });
  })).toBe(true);

  await page.locator("[data-owh-lookup-trigger]").click();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toHaveAttribute("data-owh-glass-tone", "light");
  await expect(popup.getByRole("button", { name: "Close" })).toHaveCount(0);

  await page.locator("#next-caption").click();
  await expect(popup).toHaveCount(0);

  const nextDiagnostics = await waitForCleanDiagnosticsCount(page, 4);
  expect(nextDiagnostics.correctness.actual).toBe(4);
  expect(nextDiagnostics.youtubeCaptions.frame.revision).toBeGreaterThan(initialDiagnostics.youtubeCaptions.frame.revision ?? 0);
  expect(nextDiagnostics.youtubeCaptions.overlay).toEqual({
    logicalHandleCount: 8,
    visualRectCount: 4,
    hitboxCount: 8
  });
  await expect(page.locator("[data-owh-caption-visual='study']")).toBeVisible();
  await expect(page.getByRole("button", { name: "Look up studies" })).toBeVisible();
  await expect(page.locator("#movie_player [data-owh-canonical]")).toHaveCount(0);
});

for (const portalMode of ["document", "scaled-fullscreen"] as const) {
  test(`Word Wise caption hover follows the cursor and switches presentation in ${portalMode}`, async () => {
    await clearLookupCache();
    const profile = mockLlmProfile(`mock-inline-gloss-caption-${portalMode}-model`);
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true,
      youtubeCaptionsEnabled: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);
      await page.locator(".captions-text").evaluate((captions) => {
        const line = document.createElement("span");
        line.className = "caption-visual-line";
        const segment = document.createElement("span");
        segment.className = "ytp-caption-segment";
        segment.textContent = "We go to restaurants for dinner.";
        line.append(segment);
        captions.prepend(line);
      });
      if (portalMode === "scaled-fullscreen") {
        await page.locator("#movie_player").evaluate(async (player) => {
          await (player as HTMLElement).requestFullscreen();
          (player as HTMLElement).style.setProperty("transform", "scale(0.85)", "important");
          (player as HTMLElement).style.setProperty("transform-origin", "top left", "important");
        });
      }
      await waitForCleanDiagnosticsCount(page, 2);
      const portal = page.locator("[data-owh-caption-portal]");
      await expect(portal).toHaveAttribute(
        "data-owh-caption-portal", portalMode === "document" ? "document" : "fullscreen"
      );
      await expect(page.locator("[data-owh-inline-gloss]")).toHaveCount(0);
      const source = page.locator(".captions-text");
      const originalMarkup = await source.innerHTML();
      const originalBox = await source.boundingBox();
      const target = page.getByRole("button", { name: "Look up resilient", exact: true });
      const targetBox = (await target.boundingBox())!;
      const pointer = {
        x: Math.floor(targetBox.x + targetBox.width / 2),
        y: Math.floor(targetBox.y + targetBox.height / 2)
      };
      await page.mouse.move(pointer.x, pointer.y);

      const gloss = portal.locator(
        "[data-owh-inline-gloss][data-owh-gloss-source='caption'][data-owh-gloss-term='resilient']"
      );
      await expect(gloss).toHaveText("able to recover");
      await expect(gloss).toBeVisible();
      await expect(gloss).toHaveAttribute("data-owh-inline-gloss-layout", "hover");
      await expect(gloss).toHaveCSS("font-size", "13px");
      await expect(gloss).toHaveCSS("background-color", "rgb(250, 250, 250)");
      await expect(gloss).toHaveCSS("pointer-events", "none");
      await expect.poll(async () => {
        const box = (await gloss.boundingBox())!;
        return Math.abs(box.x - pointer.x - 10) + Math.abs(box.y - pointer.y - 24);
      }).toBeLessThan(3);
      await expect(page.locator("[data-owh-inline-gloss-layer='document']")).toHaveCount(0);
      if (portalMode === "document") {
        await expect(page.locator("#movie_player [data-owh-inline-gloss]")).toHaveCount(0);
      }
      // Caption actions appear on click; hover alone only reveals the meaning.
      const trigger = page.locator("[data-owh-lookup-trigger]");
      await expect(trigger).toHaveCount(0);
      await page.mouse.click(pointer.x, pointer.y);
      await expect(trigger).toBeVisible();
      await expect(gloss).toBeVisible();
      const triggerBox = (await trigger.boundingBox())!;
      const hoverBox = (await gloss.boundingBox())!;
      expect(hoverBox.x + hoverBox.width <= triggerBox.x ||
        triggerBox.x + triggerBox.width <= hoverBox.x ||
        hoverBox.y + hoverBox.height <= triggerBox.y ||
        triggerBox.y + triggerBox.height <= hoverBox.y).toBe(true);
      expect(await source.innerHTML()).toBe(originalMarkup);
      expect(await source.boundingBox()).toEqual(originalBox);
      await page.screenshot({ path: test.info().outputPath(`caption-hover-${portalMode}.png`) });

      await page.mouse.move(pointer.x + 10, pointer.y);
      await expect.poll(async () => (await gloss.boundingBox())!.x).toBeCloseTo(hoverBox.x + 10, 0);
      await doubleTapControl(page);
      await expect(gloss).toHaveAttribute("data-owh-inline-gloss-layout", "page");
      await expect(gloss).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await doubleTapControl(page);
      await expect(gloss).toHaveAttribute("data-owh-inline-gloss-layout", "hover");
      await expect(gloss).toHaveCSS("font-size", "13px");
      await expect.poll(async () => (await gloss.boundingBox())!.x).toBeCloseTo(hoverBox.x + 10, 0);
      await page.keyboard.press("Escape");
      await expect(gloss).toHaveCount(0);
      await page.mouse.move(1, 1);
      await target.hover();
      await expect(gloss).toBeVisible();
      await page.mouse.move(1, 1);
      await expect(gloss).toHaveCount(0);
      await doubleTapControl(page);
      await expect(gloss).toHaveAttribute("data-owh-inline-gloss-layout", "page");
      await expect(gloss).toBeVisible();
    } finally {
      await page.close();
      await saveOptions({ inlineGlossEnabled: false, youtubeCaptionsEnabled: false });
    }
  });
}

for (const portalMode of ["document", "scaled-fullscreen"] as const) {
  test(`Word Wise previous caption hover shows meanings only for highlights in ${portalMode}`, async () => {
    await clearLookupCache();
    const profile = mockLlmProfile(`mock-inline-gloss-history-${portalMode}-model`);
    await saveOptions({
      inlineGlossEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id,
      sendContext: true,
      youtubeCaptionsEnabled: true
    });
    const page = await context.newPage();
    try {
      await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);
      await waitForCleanDiagnosticsCount(page, 2);
      if (portalMode === "scaled-fullscreen") {
        await page.locator("#movie_player").evaluate(async (player) => {
          await (player as HTMLElement).requestFullscreen();
          (player as HTMLElement).style.setProperty("transform", "scale(0.85)", "important");
          (player as HTMLElement).style.setProperty("transform-origin", "top left", "important");
        });
      }
      await page.locator("#next-caption").evaluate((button) => (button as HTMLButtonElement).click());
      await waitForCleanDiagnosticsCount(page, 4);
      await page.getByRole("button", { name: "Look up studies", exact: true }).hover();
      const history = page.locator("[data-owh-caption-history-window]");
      await expect(history).toBeVisible();
      await expect(history.locator("[data-owh-caption-history-word][title]")).toHaveCount(0);
      const previousWord = history.getByRole("button", {
        name: "Look up resilient from previous caption", exact: true
      });
      await expect(previousWord).toHaveAttribute("data-owh-caption-history-highlighted", "true");
      const wordBox = (await previousWord.boundingBox())!;
      const pointer = {
        x: Math.floor(wordBox.x + wordBox.width / 2),
        y: Math.floor(wordBox.y + wordBox.height / 2)
      };
      await page.mouse.move(pointer.x, pointer.y);
      const gloss = page.locator(
        "[data-owh-caption-portal] [data-owh-inline-gloss][data-owh-gloss-source='caption-history'][data-owh-gloss-term='resilient']"
      );
      await expect(gloss).toBeVisible();
      await expect(gloss).toHaveText("able to recover");
      await expect(gloss).toHaveAttribute("data-owh-inline-gloss-layout", "hover");
      await expect(gloss).toHaveCSS("font-size", "13px");
      await expect(gloss).toHaveCSS("background-color", "rgb(250, 250, 250)");
      await expect.poll(async () => {
        const box = (await gloss.boundingBox())!;
        return Math.abs(box.x - pointer.x - 10) + Math.abs(box.y - pointer.y - 24);
      }).toBeLessThan(3);
      await expect(previousWord).toHaveAttribute("aria-description", "Short meaning: able to recover");
      await page.screenshot({ path: test.info().outputPath(`previous-caption-hover-${portalMode}.png`) });
      const plainWord = history.getByRole("button", {
        name: "Look up The from previous caption", exact: true
      });
      await expect(plainWord).toHaveAttribute("data-owh-caption-history-highlighted", "false");
      await plainWord.hover();
      await expect(gloss).toHaveCount(0);
      await expect(page.locator("[data-owh-inline-gloss-layout='hover']")).toHaveCount(0);
      await previousWord.hover();
      await expect(gloss).toBeVisible();
      // Remove the panel while the cursor stays over its word; disposal must
      // clear the tooltip without relying on another pointerout event.
      await page.locator("#fixture-subtitles-toggle").evaluate((button) => (button as HTMLButtonElement).click());
      await expect(history).toBeHidden();
      await expect(gloss).toHaveCount(0);
    } finally {
      await page.close();
      await saveOptions({ inlineGlossEnabled: false, youtubeCaptionsEnabled: false });
    }
  });
}

test("highlight hover shows a lookup trigger and its click reuses cache", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);

  await readDiagnostics(page);
  const resilient = page.locator("[data-owh-canonical='resilient']").first();
  await expect(resilient).toHaveAttribute("role", "button");
  await expect(resilient).toHaveAttribute("tabindex", "0");
  const highlightBox = await resilient.boundingBox();
  expect(highlightBox).not.toBeNull();
  await page.mouse.move(
    highlightBox!.x + highlightBox!.width / 2,
    highlightBox!.y + highlightBox!.height / 2
  );

  const popup = page.locator("[data-owh-popup]");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  const actions = page.locator("[data-owh-quick-actions]");
  await expect(trigger).toBeVisible();
  await expect(actions).toBeVisible();
  await expect(popup).toHaveCount(0);

  await trigger.hover();
  await page.waitForTimeout(180);
  await expect(actions).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(actions).toHaveCount(0);
  await page.mouse.move(
    highlightBox!.x + highlightBox!.width / 2,
    highlightBox!.y + highlightBox!.height / 2
  );
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("有韧性的");
  const backendDictionaryToggle = popup.getByRole("button", {
    name: "Backend Dictionary",
    exact: true
  });
  await expect(backendDictionaryToggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    backendDictionaryToggle.locator("[data-owh-dictionary-source-indicator]")
  ).toHaveText("-");
  await expect(
    popup.locator("[data-owh-dictionary-source-heading='backend'] svg")
  ).toHaveCount(0);
  await backendDictionaryToggle.click();
  await expect(backendDictionaryToggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    backendDictionaryToggle.locator("[data-owh-dictionary-source-indicator]")
  ).toHaveText("+");
  await backendDictionaryToggle.click();
  await expect(popup).toHaveAttribute("data-owh-glass-tone", "light");

  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await openHighlightLookup(page, resilient);
  await expect(popup).toHaveAttribute("data-cache-hit", "true");

  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as { requests: Array<{ path: string; headers: Record<string, string> }> };
  const lookupRequests = log.requests.filter((request) => request.path === "/v1/lookup");
  expect(lookupRequests).toHaveLength(1);
  expect(lookupRequests[0].headers.authorization).toBe("Bearer test-token");
});

test("lookup popup appearance can switch between light and dark without changing the adaptive toolbar", async () => {
  const page = await context.newPage();
  try {
    await saveOptions({ lookupPopupTheme: "dark" });
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    const resilient = page.locator("[data-owh-canonical='resilient']").first();
    await resilient.hover();
    const actions = page.locator("[data-owh-quick-actions]");
    await expect(actions).toHaveAttribute("data-owh-glass-tone", "light");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await expect(popup).toHaveAttribute("data-owh-glass-tone", "dark");
    await expect(popup).toHaveCSS("background-color", "rgba(18, 21, 24, 0.76)");

    await saveOptions({ lookupPopupTheme: "light" });
    await expect(popup).toHaveAttribute("data-owh-glass-tone", "light");
    await expect(popup).toHaveCSS("background-color", "rgba(236, 238, 240, 0.76)");
  } finally {
    await page.close();
    await saveOptions({ lookupPopupTheme: "light" });
  }
});

test("lookup cache invalidates automatically when lookup configuration changes", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const page = await context.newPage();
  try {
    await saveOptions({ providerId: "backend", targetLanguage: "zh-Hans" });
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    const resilient = page.locator("[data-owh-canonical='resilient']").first();
    await openHighlightLookup(page, resilient);
    await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
    await expect.poll(() => readLookupCacheEntryCount(optionsPage)).toBe(1);

    await page.locator("body").hover({ position: { x: 1, y: 1 } });
    await saveOptions({ providerId: "backend", targetLanguage: "fr" });
    await expect.poll(() => readLookupCacheEntryCount(optionsPage)).toBe(0);

    await openHighlightLookup(page, resilient);
    await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
    await expect.poll(() => readLookupCacheEntryCount(optionsPage)).toBe(1);

    await page.locator("body").hover({ position: { x: 1, y: 1 } });
    await saveOptions({
      providerId: "backend",
      targetLanguage: "fr",
      explanationLocale: "en-US"
    });
    await expect.poll(() => readLookupCacheEntryCount(optionsPage)).toBe(0);

    await openHighlightLookup(page, resilient);
    await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as { requests: Array<{ path: string }> };
    expect(log.requests.filter((request) => request.path === "/v1/lookup")).toHaveLength(3);
  } finally {
    await page.close();
    await optionsPage.close();
    await saveOptions({ providerId: "backend", targetLanguage: "zh-Hans" });
  }
});

test("selected sentence shows a translate trigger", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  await saveOptions({
    providerId: "backend",
    sendContext: true,
    enabledTranslationProviderIds: ["deeplx"],
    deepLXBaseUrl: `${mockBackend.baseUrl}/translate`
  });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  await selectParagraphText(page, "[data-owh-container-id='basic-p1']");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-label", "Translate selection");
  await trigger.click();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toContainText("translated: a resilient team studies context before each release.");
  const translationResult = popup.locator("[data-owh-provider-result='deeplx']");
  await expect(translationResult.locator("[data-owh-translation-text]")).toBeVisible();
  await expect(translationResult.locator("[data-owh-entry-title]")).toHaveCount(0);
  await expect(popup.getByRole("button", { name: "Add to unknown words" })).toHaveCount(0);
  await expect(
    popup.locator("[data-owh-popup-wordbook-toggle], [data-owh-learning-action='add-learning']")
  ).toHaveCount(0);

  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as { requests: Array<{ path: string; body: { text?: string } }> };
  const translateRequest = log.requests.find((request) => request.path === "/translate");
  expect(translateRequest?.body.text).toBe("a resilient team studies context before each release.");
  await page.close();
});

test("selected clean phrase can be added to unknown words on a regular page", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  await saveOptions({
    providerId: "backend",
    sendContext: true,
    enabledTranslationProviderIds: ["deeplx"],
    deepLXBaseUrl: `${mockBackend.baseUrl}/translate`
  });
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.evaluate(() => {
      const phrase = document.createElement("p");
      phrase.dataset.testid = "manual-selection-phrase";
      phrase.textContent = "look beyond limits";
      document.body.append(phrase);
    });

    await doubleClickDragSelection(
      page,
      "[data-testid='manual-selection-phrase']",
      "forward"
    );
    const trigger = page.locator("[data-owh-lookup-trigger]");
    await expect(trigger).toHaveAttribute("aria-label", "Translate selection");
    await trigger.click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    const addButton = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(addButton.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await expect(addButton).toHaveAccessibleName("Add to wordbook");
    await addButton.click();
    await expect(addButton.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(addButton).toHaveAccessibleName("Remove from wordbook");
    await expect(addButton).toHaveAccessibleDescription("Saved locally. Sign in to sync.");
    await expect(page.locator("[data-owh-canonical='look beyond limits']")).toHaveCount(1);

    await page.reload();
    await page.evaluate(() => {
      const phrase = document.createElement("p");
      phrase.dataset.testid = "manual-selection-phrase-reloaded";
      phrase.textContent = "look beyond limits";
      document.body.append(phrase);
    });
    await expect(page.locator("[data-owh-canonical='look beyond limits']")).toHaveCount(1);
  } finally {
    await page.close();
    await resetLocalWordbook();
  }
});

test("Ctrl-double-click adds a word without opening lookup or toggling Word Wise globally", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  const profile = mockLlmProfile("mock-quick-add-no-gloss-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    await page.keyboard.down("Control");
    try {
      await doubleClickWord(page, "before");
    } finally {
      await page.keyboard.up("Control");
    }

    const status = page.locator("[data-owh-quick-add-status]");
    await expect(status).toBeHidden();
    await expect(page.locator("[data-owh-canonical='before']")).toHaveCount(1);
    await expect(status).toHaveCount(0);
    await expect(page.locator("[data-owh-lookup-trigger], [data-owh-popup]")).toHaveCount(0);
    await expect.poll(async () => (await getWordListStatus()).unknown.wordCount).toBe(1);
    await expectNoBackendRequests("/v1/lookup");
    await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveText("plain meaning");
    expect(mockBackend.requests.filter((request) =>
      request.path === "/v1/llm/chat/completions" &&
      (request.body as { model?: string })?.model === profile.model
    )).toHaveLength(1);
    await expect(page.locator(HOVER_GLOSS_SELECTOR)).toHaveCount(1);
    await expect(page.locator(".owh-highlight[data-owh-inline-gloss-state='ready']"))
      .toHaveCount(0);

    await openHighlightLookup(page, page.locator("[data-owh-canonical='before']"));
    await expect(page.locator("[data-owh-popup]")).toContainText("mock definition for before");
    expect(mockBackend.requests.filter((request) => request.path === "/v1/lookup")).toHaveLength(1);
  } finally {
    await page.close();
    await resetLocalWordbook();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

test("Word Wise keeps a quick-added tip mounted when cloud sync replaces its local word id", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  await clearLookupCache();
  const profile = mockLlmProfile("mock-inline-gloss-sync-model");
  await saveOptions({
    inlineGlossEnabled: true,
    llmProfiles: [profile],
    activeLlmProfileId: profile.id,
    sendContext: true
  });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const page = await context.newPage();
  let signedIn = false;
  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(page.locator("[data-owh-canonical='resilient']").first()).toBeVisible();
    await doubleTapControl(page);

    // Hold the local-to-cloud handoff until the first meaning is visible.
    await fetch(`${mockBackend.baseUrl}/__fail-next-lumora-vocabulary`, { method: "POST" });
    await page.keyboard.down("Control");
    try {
      await doubleClickWord(page, "before");
    } finally {
      await page.keyboard.up("Control");
    }
    const highlight = page.locator("[data-owh-canonical='before']");
    await expect(highlight).toHaveAttribute("data-owh-inline-gloss-text", "plain meaning");
    await expect.poll(async () => (await getWordListStatus()).sync.pendingCount).toBe(1);
    const originalHighlight = await highlight.elementHandle();
    const originalBase = await highlight.locator("[data-owh-inline-gloss-base]").elementHandle();
    const localWordId = await highlight.getAttribute("data-owh-word-id");
    const occurrence = await highlight.getAttribute("data-owh-occurrence");

    await sendExtensionRuntimeMessage(optionsPage, { type: "OWH_SYNC_PENDING_WORDS" });
    await expect.poll(async () => (await getWordListStatus()).sync.pendingCount).toBe(0);
    await expect(highlight).toHaveAttribute("data-owh-word-id", "unfamiliar:word:before");
    expect(localWordId).not.toBe("unfamiliar:word:before");
    expect(await originalHighlight!.evaluate((node) => node.isConnected)).toBe(true);
    expect(await originalBase!.evaluate((node) => node.isConnected)).toBe(true);
    await expect(highlight).toHaveAttribute("data-owh-occurrence", occurrence!);
    await expect(highlight).toHaveAttribute("data-owh-inline-gloss-text", "plain meaning");
  } finally {
    await page.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
    await resetLocalWordbook();
    await saveOptions({ inlineGlossEnabled: false });
  }
});

test("Ctrl-drag adds a clean phrase directly without opening lookup", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.evaluate(() => {
      const phrase = document.createElement("p");
      phrase.dataset.testid = "quick-add-selection-phrase";
      phrase.textContent = "look beyond limits";
      document.body.append(phrase);
    });

    await ctrlDragSelectElement(page, "[data-testid='quick-add-selection-phrase']");

    const status = page.locator("[data-owh-quick-add-status]");
    await expect(status).toBeHidden();
    await expect(page.locator("[data-owh-canonical='look beyond limits']")).toHaveCount(1);
    await expect(status).toHaveCount(0);
    await expect(page.locator("[data-owh-lookup-trigger], [data-owh-popup]")).toHaveCount(0);
    await expect.poll(async () => (await getWordListStatus()).unknown.phraseCount).toBe(1);
    await expectNoBackendRequests("/v1/lookup");
  } finally {
    await page.close();
    await resetLocalWordbook();
  }
});

test("a signed-out local add syncs automatically after login", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  await saveOptions({ providerId: "backend", sendContext: true });
  const extensionId = await getExtensionId(context);
  const contentPage = await context.newPage();
  const optionsPage = await context.newPage();
  let signedIn = false;

  try {
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await doubleClickWord(contentPage, "before");
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    const popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    const toggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(toggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await toggle.click();
    await expect(toggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(toggle).toHaveAccessibleName("Remove from wordbook");
    await expect(toggle).toHaveAccessibleDescription("Saved locally. Sign in to sync.");
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(1);
    await expect.poll(async () => (await getWordListStatus()).sync.pendingCount).toBe(1);
    expect(mockBackend.requests.filter((request) => request.path === "/api/vocabulary/log")).toHaveLength(0);

    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(optionsPage.getByRole("heading", { name: "Locally saved words" })).toBeVisible();
    await expect(optionsPage.locator("#unknown-status")).toContainText("1 word");
    await expect(optionsPage.locator("#wordbook-sync-status")).toContainText(
      "Saved locally. Sign in to sync 1 item"
    );
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;

    await expect.poll(() =>
      mockBackend.requests
        .filter((request) => request.path === "/api/vocabulary/log")
        .map((request) => (request.body as { word?: string }).word)
    ).toEqual(["before"]);
    await expect.poll(async () => (await getWordListStatus()).sync.pendingCount).toBe(0);
    await expect.poll(async () => (await getWordListStatus()).unknown.wordCount).toBe(0);
    await expect(optionsPage.locator("#wordbook-sync-status")).toHaveText("Nothing to sync");
    await expect(optionsPage.locator("#unknown-status")).toBeHidden();
  } finally {
    await contentPage.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
    await resetLocalWordbook();
  }
});

test("after logout, lookup removes a locally saved word on enabled and blocked sites", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  await saveOptions({ providerId: "backend" });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const contentPage = await context.newPage();
  let signedIn = false;
  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(contentPage.locator("[data-owh-canonical='resilient']").first()).toBeVisible();
    await optionsPage.locator("#lumora-logout").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed out");
    signedIn = false;
    await expect(optionsPage.locator("#lumora-login")).toBeEnabled();

    const popup = contentPage.locator("[data-owh-popup]");
    const toggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    const highlight = contentPage.locator("[data-owh-canonical='before']");
    const wordListStatus = () => sendExtensionRuntimeMessage(optionsPage, { type: "OWH_GET_WORDLIST_STATUS" });
    for (const blocked of [false, true]) {
      if (blocked) {
        await saveOptions({ providerId: "backend", siteBlocklist: TEST_SITE_ALLOWLIST });
        await contentPage.reload();
      }
      await doubleClickWord(contentPage, "before");
      await contentPage.locator("[data-owh-lookup-trigger]").click();
      await expect(toggle).toHaveAccessibleName("Add to wordbook");
      await toggle.click();
      await expect(toggle).toHaveAccessibleName("Remove from wordbook");
      await expect(highlight).toHaveCount(blocked ? 0 : 1);
      await expect(optionsPage.locator("#unknown-status")).toContainText("1 word");
      await expect(optionsPage.locator("#wordbook-sync-status")).toContainText("Saved locally. Sign in to sync 1 item");

      await contentPage.keyboard.press("Escape");
      await expect(popup).toHaveCount(0);
      if (blocked) {
        await doubleClickWord(contentPage, "before");
        await contentPage.locator("[data-owh-lookup-trigger]").click();
      } else {
        await openHighlightLookup(contentPage, highlight);
      }
      await expect(toggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
      await expect(toggle).toHaveAccessibleName("Remove from wordbook");
      await toggle.click();
      await expect(highlight).toHaveCount(0);
      await expect.poll(wordListStatus).toMatchObject({
        unknown: { wordCount: 0 },
        sync: { pendingCount: 0 }
      });
      await expect(optionsPage.locator("#wordbook-sync-status")).toHaveText("Nothing to sync");
      if (blocked) {
        await expect(toggle).toHaveAccessibleName("Add to wordbook");
      }
    }

    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    await sendExtensionRuntimeMessage(optionsPage, { type: "OWH_SYNC_PENDING_WORDS" });
    expect(mockBackend.requests.filter((request) =>
      ["/api/vocabulary/log", "/api/vocabulary/mastery"].includes(request.path)
    )).toHaveLength(0);
  } finally {
    await contentPage.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click({ timeout: 3500 });
      await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed out");
    }
    await optionsPage.close();
    await resetLocalWordbook();
    await saveOptions({ providerId: "backend" });
  }
});

test("uncertain account refresh keeps an add local until website sign-in", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  await saveOptions({ providerId: "backend", sendContext: true });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  let contentPage: Page | null = null;
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;

    contentPage = await context.newPage();
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await doubleClickWord(contentPage, "before");
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    const popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await optionsPage.evaluate(async () => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<unknown> } };
      }).chrome;
      await extensionChrome.runtime.sendMessage({ type: "OWH_SYNC_PENDING_WORDS" });
    });
    await optionsPage.evaluate(async () => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: { storage: { session: { remove: (key: string) => Promise<void> } } };
      }).chrome;
      await extensionChrome.storage.session.remove("lumoraAccessToken");
    });
    await fetch(`${mockBackend.baseUrl}/__fail-lumora-refresh`, { method: "POST" });
    const toggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await toggle.click();

    // The sign-out can close the popup before the transient saved state paints.
    // The account's pending record must survive, but stay hidden from guests.
    await expect.poll(async () => {
      const response = await sendExtensionRuntimeMessage<{ session: unknown }>(optionsPage, {
        type: "OWH_GET_LUMORA_SESSION"
      });
      return response.session;
    }).toBeNull();
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(0);
    expect((await getWordListStatus()).sync.pendingCount).toBe(0);
    const stored = await context.serviceWorkers()[0].evaluate(
      "chrome.storage.local.get('pendingWordbookSyncQueueV1')"
    );
    expect(stored).toMatchObject({
      pendingWordbookSyncQueueV1: { items: [{
        ownerIdentity: expect.any(String), phase: "pending",
        submission: { learning_language: "en", word: "before" }
      }] }
    });
    await fetch(`${mockBackend.baseUrl}/__restore-lumora-refresh`, { method: "POST" });
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#status")).toHaveText("Signed in as learner@example.com.");

    await expect.poll(async () => {
      const response = await optionsPage.evaluate(async () => {
        const extensionChrome = (globalThis as typeof globalThis & {
          chrome: { runtime: { sendMessage: (message: unknown) => Promise<{
            ok: boolean;
            pendingCount: number;
          }> } };
        }).chrome;
        return extensionChrome.runtime.sendMessage({ type: "OWH_SYNC_PENDING_WORDS" });
      });
      return response.ok ? response.pendingCount : -1;
    }).toBe(0);
    await expect.poll(() =>
      mockBackend.requests.filter((request) => request.path === "/api/vocabulary/log").length
    ).toBe(1);
  } finally {
    await contentPage?.close();
    await fetch(`${mockBackend.baseUrl}/__restore-lumora-refresh`, { method: "POST" }).catch(() => undefined);
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
    await resetLocalWordbook();
  }
});

test("selection lookup trigger waits for mouseup", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  await selectParagraphTextWithoutMouseup(page, "[data-owh-container-id='basic-p1']");
  await page.waitForTimeout(160);
  await expect(page.locator("[data-owh-lookup-trigger]")).toHaveCount(0);

  await dispatchSelectionMouseup(page, "[data-owh-container-id='basic-p1']");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-label", "Translate selection");
  await page.close();
});

test("triple-click selection shows a lookup trigger after selection settles", async () => {
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.addEventListener(
      "mouseup",
      (event) => {
        if (event.detail === 3) {
          window.getSelection()?.removeAllRanges();
        }
      },
      true
    );
    window.addEventListener(
      "click",
      (event) => {
        if (event.detail !== 3) {
          return;
        }
        const target = document.querySelector("[data-owh-container-id='basic-p1']");
        if (!target) {
          return;
        }
        const range = document.createRange();
        range.selectNodeContents(target);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      },
      true
    );
  });
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  await tripleClickWord(page, "resilient");

  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString().trim() ?? ""))
    .not.toBe("");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-label", "Translate selection");
  const triggerHandle = await trigger.elementHandle();
  await page.waitForTimeout(160);
  expect(await triggerHandle!.evaluate((node) => node.isConnected)).toBe(true);
  await expect(trigger).toBeVisible();
  await page.close();
});

test("lookup trigger hides while starting a new drag after double-click", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  await doubleClickWord(page, "resilient");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();

  await pointerDownOnWord(page, "resilient");
  await page.waitForTimeout(160);
  await expect(trigger).toHaveCount(0);
  await page.mouse.up();

  await selectParagraphText(page, "[data-owh-container-id='basic-p1']");
  await expect(page.locator("[data-owh-lookup-trigger]")).toBeVisible();
  await page.close();
});

test("double-click lookup trigger stays in place after the mouseup debounce", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  await doubleClickWord(page, "resilient", { dispatchMouseup: true });
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();

  const triggerHandle = await trigger.elementHandle();
  const initialBox = await trigger.boundingBox();
  expect(triggerHandle).not.toBeNull();
  expect(initialBox).not.toBeNull();

  await page.waitForTimeout(160);

  expect(await triggerHandle!.evaluate((node) => node.isConnected)).toBe(true);
  const settledBox = await trigger.boundingBox();
  expect(settledBox).not.toBeNull();
  expect(settledBox!.x).toBe(initialBox!.x);
  expect(settledBox!.y).toBe(initialBox!.y);
  await page.close();
});

for (const direction of ["forward", "backward"] as const) {
  test(`double-click ${direction} drag selection trigger anchors at the drag endpoint`, async () => {
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    const endpoint = await doubleClickDragSelection(
      page,
      "[data-owh-container-id='basic-p1']",
      direction
    );
    const trigger = page.locator("[data-owh-lookup-trigger]");
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-label", "Translate selection");

    const initialBox = await trigger.boundingBox();
    expect(initialBox).not.toBeNull();
    expect(Math.abs(initialBox!.x - endpoint.x)).toBeLessThanOrEqual(10);

    await page.waitForTimeout(160);

    const settledBox = await trigger.boundingBox();
    expect(settledBox).not.toBeNull();
    expect(settledBox!.x).toBe(initialBox!.x);
    expect(settledBox!.y).toBe(initialBox!.y);
    await page.close();
  });
}

test("selection lookup trigger anchors near mouseup on multiline selections", async () => {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  const mouseup = await selectMultilineFixtureText(page);
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();

  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThan(mouseup.x - 96);
  await page.close();
});

test("selected sentence sends surrounding context to the LLM without dictionary lookup", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const llmProfile = mockLlmProfile("selection-context-model");
  await saveOptions({
    providerId: "backend",
    sendContext: true,
    enabledDictionaryProviderIds: ["backend"],
    enabledTranslationProviderIds: ["deeplx"],
    deepLXBaseUrl: `${mockBackend.baseUrl}/translate`,
    llmEnabled: true,
    llmProfiles: [llmProfile],
    activeLlmProfileId: llmProfile.id
  });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  await selectParagraphText(page, "[data-owh-container-id='basic-p1']");
  await page.locator("[data-owh-lookup-trigger]").click();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toContainText("translated: a resilient team studies context before each release.");
  await expect(popup.getByRole("button", { name: "DeepLX", exact: true })).toBeVisible();
  await expect(popup).not.toContainText("mock definition for a resilient team studies context before each release.");
  await expect(popup).not.toContainText("Provider issues");
  await expect(
    popup.locator("[data-owh-popup-wordbook-toggle], [data-owh-learning-action='add-learning']")
  ).toHaveCount(0);

  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as {
    requests: Array<{
      path: string;
      body: { messages?: Array<{ role: string; content: string }> };
    }>;
  };
  expect(log.requests.filter((request) => request.path === "/v1/lookup")).toHaveLength(0);
  const llmRequests = log.requests.filter(
    (request) => request.path === "/v1/llm/chat/completions"
  );
  expect(llmRequests).toHaveLength(1);
  const systemPrompt = llmRequests[0].body.messages?.find((message) => message.role === "system")?.content;
  const userPrompt = llmRequests[0].body.messages?.find((message) => message.role === "user")?.content;
  expect(systemPrompt).toContain("Treat the entire selected text as the target");
  expect(userPrompt).toContain(
    "Selected text: A resilient team studies context before each release."
  );
  expect(userPrompt).toContain(
    "Surrounding context: A resilient team studies context before each release. The art workshop ran after lunch."
  );
  expect(log.requests.filter((request) => request.path === "/translate")).toHaveLength(1);
  await page.close();
});

test("word lookup keeps a late queried word inside the bounded context", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const model = "late-word-context-model";
  const profile = mockLlmProfile(model);
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      sendContext: true,
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.locator("article").evaluate((article) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = "“I see.” Caitlyn squinted at her computer screen, finally digging out Vi’s file and expanding it to fully fit the monitor. She sucked in a shocked breath upon seeing the astronaut’s image displayed at the top of the document. Vi was… well she was stunning. Feathered pink hair and sharp features contrasted by the soft powder blue of her eyes. Cute freckles adorned her cheeks along with a small roman numeral tattoo, piercings lining the one visible ear and sticking out slightly from the neck of her space suit was unmistakable black ink etched into her skin. “Tattoos…”";
      article.append(paragraph);
    });

    await doubleClickWord(page, "lining");
    const trigger = page.locator("[data-owh-lookup-trigger]");
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{
        path: string;
        body: { model?: string; messages?: Array<{ role?: string; content?: string }> };
      }>;
    };
    const llmRequest = log.requests.find(
      (request) => request.path === "/v1/llm/chat/completions" && request.body.model === model
    );
    const userPrompt = llmRequest?.body.messages?.find((message) => message.role === "user")?.content;
    expect(userPrompt).toContain("Word: lining");
    const lookupContext = userPrompt?.split("\nContext: ")[1] ?? "";
    expect(lookupContext).toContain("piercings lining the one visible ear");
    expect(lookupContext).not.toContain("Caitlyn squinted");
    expect(lookupContext.length).toBeLessThanOrEqual(280);
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("highlight lookup shows authentication error on 401", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await readDiagnostics(page);

  try {
    await saveOptions({ authToken: "bad-token" });
    await openHighlightLookup(page, page.locator("[data-owh-canonical='art']").first());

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

test("highlight lookup can retry after timeout", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ authToken: "test-token", lookupTimeoutMs: 900 });
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/timeout.html`);
  await readDiagnostics(page);

  await openHighlightLookup(page, page.locator("[data-owh-canonical='timeout']").first());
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

test("options page automatically saves dictionary selections and other settings", async () => {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.locator("button[type='submit']:not(#lumora-login)")).toHaveCount(0);
  await expect(page.locator("#lumora-login")).toHaveAttribute("type", "submit");
  await expect(page.locator("#test-connection, #clear-cache")).toHaveCount(0);
  await expect(page.locator(".save-bar")).toHaveCount(0);
  await expect(page.locator("#status")).toBeHidden();
  await expect(page.locator("#targetLanguage")).toHaveValue("zh-Hans");
  await expect(page.locator("#providerId, #backendBaseUrl, #authToken, #authRefreshToken")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Free Dictionary", exact: true }).check();
  await page.locator("[data-section-id='providers'] details > summary").click();
  await page.locator("#siteAllowlist").fill("example.com\nlearning.test");
  await page.locator("#diagnosticsEnabled").setChecked(true);
  await page.locator("#enableLocalhostByDefault").setChecked(false);
  await page.locator("#youtubeCaptionsEnabled").setChecked(true);
  await page.locator("#sendContext").setChecked(false);
  await page.locator("#lookupPopupTheme").selectOption("dark");
  await page.locator("#lookupTimeoutMs").fill("6200");

  await expect(page.locator("#lookupTimeoutMs")).toBeFocused();
  await expect(page.locator("#status")).toHaveText("Saving changes…");
  await expect(page.locator("#status")).toHaveText("Saved automatically.");
  await expect(page.locator("#status")).toBeHidden();
  const providerSection = page.locator("[data-section-id='providers']");
  await providerSection.locator("[data-section-toggle]").click();
  await expect(providerSection.locator("[data-section-body]")).toBeHidden();
  await providerSection.locator("[data-section-toggle]").click();
  await expect(providerSection.locator("[data-section-body]")).toBeVisible();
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
      extensionChrome.storage.local.get(
        [
          "configSchemaVersion",
          "enabledDictionaryProviderIds",
          "siteAllowlist",
          "lookupTimeoutMs",
          "sendContext",
          "lookupPopupTheme",
          "enableLocalhostByDefault",
          "youtubeCaptionsEnabled",
          "globalAccessNeedsReconfirmation"
        ],
        resolve
      );
    });
  });
  expect(saved).toEqual({
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    enabledDictionaryProviderIds: ["free-dictionary-api"],
    siteAllowlist: ["example.com", "learning.test"],
    lookupTimeoutMs: 6200,
    sendContext: false,
    lookupPopupTheme: "dark",
    enableLocalhostByDefault: false,
    youtubeCaptionsEnabled: true,
    globalAccessNeedsReconfirmation: false
  });
  await page.close();
  await saveOptions({
    providerId: "backend",
    enableLocalhostByDefault: true,
    sendContext: true,
    lookupPopupTheme: "light",
    lookupTimeoutMs: 5000
  });
});

test("keeps interface and detailed-explanation locales independent across extension pages", async () => {
  await saveOptions({
    providerId: "backend",
    uiLocale: "en-US",
    explanationLocale: "zh-CN"
  });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const historyPage = await context.newPage();
  const contentPage = await context.newPage();

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(optionsPage.locator("html")).toHaveAttribute("lang", "en-US");
    await expect(optionsPage.locator("h1")).toHaveText("Settings");

    await optionsPage.locator("#uiLocale").selectOption("zh-CN");
    await expect(optionsPage.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(optionsPage.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(optionsPage.locator("h1")).toHaveText("设置");
    await expect(optionsPage.locator("[data-section-id='language'] .section-title")).toHaveText("语言");

    await optionsPage.locator("#explanationLocale").selectOption("en-US");
    await expect.poll(() => optionsPage.evaluate(() => {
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
        extensionChrome.storage.local.get(["uiLocale", "explanationLocale"], resolve);
      });
    })).toEqual({
      uiLocale: "zh-CN",
      explanationLocale: "en-US"
    });

    await historyPage.goto(`chrome-extension://${extensionId}/history.html`);
    await expect(historyPage.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(historyPage.locator("h1")).toHaveText("学习记录");

    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(contentPage);
    await doubleClickWord(contentPage, "resilient");
    await expect(contentPage.locator("[data-owh-lookup-trigger]")).toHaveAttribute(
      "aria-label",
      "查询 resilient"
    );
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    await expect(contentPage.locator("[data-owh-popup]")).toContainText("词典");
  } finally {
    await optionsPage.close();
    await historyPage.close();
    await contentPage.close();
    await saveOptions({
      providerId: "backend",
      uiLocale: "en-US",
      explanationLocale: "zh-CN"
    });
  }
});

test("options signs in through the MV3 worker and revalidates highlight state", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const llmProfile = mockLlmProfile("mock-context-model");
  await saveOptions({
    providerId: "backend",
    sendContext: true,
    llmEnabled: true,
    llmProfiles: [llmProfile],
    activeLlmProfileId: llmProfile.id
  });
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  let contentPage: Page | null = null;
  let signedOut = false;
  await page.goto(`chrome-extension://${extensionId}/options.html`);

  try {
    await page.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await page.locator("#lumora-login").click();

    await expect(page.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    await expect(page.locator("#lumora-account-status")).toHaveText("learner@example.com");
    await expect(page.locator("#lumoraPassword")).toHaveCount(0);
    await expect(page.locator("#lumora-session-status").getByText("Account highlights", { exact: true })).toBeVisible();
    await expect(page.locator("#lumora-highlight-status")).toHaveText(/^3 items · updated \d/);
    await expect(page.locator("#lumora-dictionary-summary")).toHaveText(
      "2 enabled · 3 registered"
    );
    await expect(page.locator("#lumora-dictionary-list .account-dictionary-check")).toHaveCount(3);
    await expect(
      page.locator("[data-source-id='free_ecdict']")
    ).toHaveAttribute("data-enabled", "true");
    await expect(
      page.locator("[data-source-id='free_ecdict'] input[type='checkbox']")
    ).toBeChecked();
    await expect(
      page.locator("[data-source-id='free_wiktextract_en'] input[type='checkbox']")
    ).toBeChecked();
    await expect(
      page.locator("[data-source-id='local_private']")
    ).toHaveAttribute("data-enabled", "false");
    await expect(
      page.locator("[data-source-id='local_private'] input[type='checkbox']")
    ).not.toBeChecked();
    await expect(
      page.locator("#lumora-dictionary-list input[type='checkbox']").first()
    ).toBeDisabled();

    const accountPaths = mockBackend.requests
      .map((request) => request.path)
      .filter((path) => path.startsWith("/api/auth/") || path === "/api/learning/highlight-state");
    expect(accountPaths).not.toContain("/api/auth/login");
    expect(accountPaths.indexOf("/api/auth/extension/token")).toBeLessThan(accountPaths.indexOf("/api/auth/me"));
    expect(accountPaths.indexOf("/api/auth/me")).toBeLessThan(
      accountPaths.indexOf("/api/learning/highlight-state")
    );

    const initialHighlightRequests = mockBackend.requests.filter(
      (request) => request.path === "/api/learning/highlight-state"
    ).length;
    await page.evaluate(async () => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<unknown> } };
      }).chrome;
      await extensionChrome.runtime.sendMessage({ type: "OWH_GET_LUMORA_HIGHLIGHT_STATE" });
    });
    await expect
      .poll(
        () =>
          mockBackend.requests.filter(
            (request) => request.path === "/api/learning/highlight-state"
          ).length
      )
      .toBeGreaterThan(initialHighlightRequests);

    await fetch(`${mockBackend.baseUrl}/__expire-lumora-access`, { method: "POST" });
    await page.locator("#lumora-refresh-highlight").click();
    await expect(page.locator("#status")).toHaveText("Highlight state refreshed.");
    expect(
      mockBackend.requests.filter((request) => request.path === "/api/auth/extension/token" &&
        (request.body as { grant_type?: string })?.grant_type === "refresh_token")
    ).toHaveLength(1);

    contentPage = await context.newPage();
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await contentPage.evaluate(() => {
      const selectionPhrase = document.createElement("p");
      selectionPhrase.dataset.testid = "lumora-selection-phrase";
      selectionPhrase.textContent = "to fold together";
      document.body.append(selectionPhrase);
    });
    await doubleClickDragSelection(
      contentPage,
      "[data-testid='lumora-selection-phrase']",
      "forward"
    );
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    const selectionPopup = contentPage.locator("[data-owh-popup]");
    const selectionWordbookToggle = selectionPopup.locator(
      ":scope > [data-owh-popup-wordbook-toggle]"
    );
    await expect(selectionWordbookToggle).toBeVisible();
    await expect(selectionWordbookToggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await expect(selectionWordbookToggle).toHaveAttribute("aria-pressed", "false");
    await selectionWordbookToggle.click();
    await expect(selectionPopup).toBeVisible();
    await expect(selectionWordbookToggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(selectionWordbookToggle).toHaveAttribute("aria-pressed", "true");

    const learnedSelectionPhrase = contentPage.locator(
      "[data-owh-canonical='to fold together']"
    );
    await expect(learnedSelectionPhrase).toHaveCount(1);
    await contentPage.keyboard.press("Escape");
    await expect(selectionPopup).toHaveCount(0);
    await openHighlightLookup(contentPage, learnedSelectionPhrase);
    const contextualPhrasePopup = contentPage.locator("[data-owh-popup]");
    await expect(
      contextualPhrasePopup.locator("[data-owh-lookup-slot='context']")
    ).toHaveAttribute("data-state", "success");
    await expect(contextualPhrasePopup).toHaveAttribute("data-state", "success");
    await expect(contextualPhrasePopup.locator("[data-owh-provider-result]")).toHaveCount(0);
    await expect(contextualPhrasePopup.locator("[data-owh-lookup-slot='providers']")).toBeHidden();
    await expect(contextualPhrasePopup).not.toContainText("No definition returned.");
    await expect(contextualPhrasePopup).not.toContainText("Provider issues");
    await expect(contextualPhrasePopup).not.toContainText("No definition found.");
    expect(mockBackend.requests.some((request) =>
      request.path === "/v1/lookup" &&
      (request.body as { word?: string }).word === "to fold together"
    )).toBe(true);
    expect(mockBackend.requests.some((request) =>
      request.path.startsWith("/api/dictionary/sources/lookup/") &&
      decodeURIComponent(request.path.slice("/api/dictionary/sources/lookup/".length)) ===
        "to fold together"
    )).toBe(true);
    await contentPage.keyboard.press("Escape");

    await contentPage.evaluate(() => {
      window.getSelection()?.removeAllRanges();
      document.querySelector("[data-testid='lumora-selection-phrase']")?.remove();
      const paragraph = document.createElement("p");
      paragraph.dataset.testid = "lumora-phrase";
      paragraph.textContent = "Please take care while studying.";
      document.body.append(paragraph);
    });
    const phrase = contentPage.locator("[data-owh-canonical='take care']");
    await expect(phrase).toHaveCount(1);
    await openHighlightLookup(contentPage, phrase);
    const popup = contentPage.locator("[data-owh-popup]");
    const wordbookToggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect.poll(async () => popup.evaluate((element) =>
      Boolean(element.querySelector(":scope > [data-owh-popup-wordbook-toggle]")) &&
        ["loading", "streaming"].includes((element as HTMLElement).dataset.contextState ?? "")
    )).toBe(true);
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(wordbookToggle).toHaveAttribute("aria-pressed", "true");
    await expect(wordbookToggle).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(wordbookToggle).toHaveCSS("border-top-width", "0px");
    await expect(wordbookToggle).toHaveCSS("box-shadow", "none");
    await expect(popup).toHaveAttribute("data-state", "success");
    const lumoraResult = popup.locator("[data-owh-provider-result='lumoralingo']");
    await expect(lumoraResult).toHaveAttribute("data-owh-rich-dictionary", "");
    await expect(
      popup.locator("[data-owh-lookup-slot='providers'] > [data-owh-slot-title]")
    ).toBeHidden();
    const ecdictToggle = lumoraResult.getByRole("button", { name: "ECDICT", exact: true });
    const wiktextractToggle = lumoraResult.getByRole("button", {
      name: "Wiktextract",
      exact: true
    });
    const backendToggle = popup.getByRole("button", {
      name: "Backend Dictionary",
      exact: true
    });
    await expect(backendToggle).toBeVisible();
    if ((await ecdictToggle.getAttribute("aria-expanded")) !== "true") {
      await ecdictToggle.click();
    }
    await expect(ecdictToggle).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    await expect(wiktextractToggle).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    await expect(backendToggle).toHaveAttribute("aria-expanded", "false");
    const ecdictPanel = lumoraResult.locator("[data-owh-dictionary-source='free_ecdict']");
    await expect(ecdictPanel).toBeVisible();
    await expect(
      lumoraResult.locator("[data-owh-entry-title]:visible").filter({ hasText: /^take care$/ })
    ).toHaveCount(1);
    await expect(ecdictPanel).toContainText("to be careful or stay safe");
    await expect(ecdictPanel).toContainText("to look after someone or something");
    await expect(ecdictPanel.locator("[data-owh-dictionary-sense='2']")).toContainText("verb");
    await expect(ecdictPanel).toContainText("The nurse took care of the patient.");
    await expect(ecdictPanel).toContainText("Take care on your way home.");
    await expect(ecdictPanel).not.toContainText("Please take care in the rain.");
    await expect(ecdictPanel).not.toContainText("Take care when crossing the road.");
    await expect(ecdictPanel).not.toContainText("Often used when saying goodbye.");
    await expect(ecdictPanel).toContainText("Forms");
    await expect(ecdictPanel).toContainText("takes care");
    await expect(ecdictPanel).toContainText("Phrases");
    await expect(ecdictPanel).toContainText("take care of");
    await expect(ecdictPanel).not.toContainText("Related Terms");
    await expect(ecdictPanel).not.toContainText("Cross References");
    await expect(ecdictPanel).not.toContainText("related: cautious");
    const ukAudioButton = ecdictPanel.getByRole("button", { name: "Play UK audio" });
    const usAudioButton = ecdictPanel.getByRole("button", { name: "Play US audio" });
    await expect(ukAudioButton).toHaveCount(1);
    await expect(usAudioButton).toHaveCount(1);
    await contentPage.evaluate(() => {
      const policy = document.createElement("meta");
      policy.httpEquiv = "Content-Security-Policy";
      policy.content = "media-src 'none'";
      document.head.append(policy);
    });
    await ukAudioButton.click();
    await expect.poll(() => mockBackend.requests.filter((request) =>
      request.path === "/api/dictionary/sources/free_ecdict/assets/audio/take-care-uk.wav"
    ).length).toBeGreaterThan(0);
    await expect.poll(() => ukAudioButton.getAttribute("aria-busy")).toBeNull();
    await expect(ukAudioButton).not.toHaveAttribute("data-owh-audio-state", "error");
    const firstTranslation = ecdictPanel
      .locator("[data-owh-dictionary-sense='1'] [data-owh-dictionary-translation]")
      .first();
    await expect(firstTranslation).toBeHidden();
    await ecdictPanel
      .locator("[data-owh-dictionary-sense='1']")
      .getByRole("button", { name: "Translate" })
      .first()
      .click();
    await expect(firstTranslation).toBeVisible();
    await expect(firstTranslation).toHaveText("小心；保重");
    await ecdictPanel.getByRole("button", { name: "Word Origin" }).click();
    await expect(ecdictPanel).toContainText("The farewell sense developed from the idea of caution.");

    await expect(wordbookToggle).toBeVisible();
    await expect(wordbookToggle).toHaveCount(1);
    await expect(wordbookToggle).toHaveAttribute("title", "Remove from wordbook");
    await expect(wordbookToggle).toHaveCSS("position", "absolute");
    await expect(
      popup.locator("[data-owh-dictionary-entry-heading] [data-owh-popup-wordbook-toggle]")
    ).toHaveCount(0);
    await wiktextractToggle.click();
    await expect(ecdictToggle).toHaveAttribute("aria-expanded", "false");
    await expect(wiktextractToggle).toHaveAttribute("aria-expanded", "true");
    await expect(ecdictPanel).toBeHidden();
    const wiktextractPanel = lumoraResult.locator(
      "[data-owh-dictionary-source='free_wiktextract_en']"
    );
    await expect(wiktextractPanel).toBeVisible();
    await expect(wiktextractPanel).toContainText("Used as a friendly farewell.");
    await expect(wordbookToggle).toBeVisible();
    await expect(
      lumoraResult.locator("[data-owh-dictionary-source-heading] svg")
    ).toHaveCount(0);
    await backendToggle.click();
    await expect(wiktextractToggle).toHaveAttribute("aria-expanded", "false");
    await expect(backendToggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      popup.locator("[data-owh-dictionary-source='backend']")
    ).toBeVisible();
    await backendToggle.click();
    await expect(backendToggle).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    await expect(wiktextractPanel).toBeHidden();
    const dictionaryRequest = mockBackend.requests.find((request) =>
      request.path.startsWith("/api/dictionary/sources/lookup/") &&
      decodeURIComponent(request.path.slice("/api/dictionary/sources/lookup/".length)) ===
        "take care"
    );
    expect(dictionaryRequest).toBeDefined();
    expect(dictionaryRequest?.query.source_id).toEqual([
      "free_ecdict",
      "free_wiktextract_en"
    ]);
    expect(dictionaryRequest?.query.source_id).not.toContain("local_private");
    expect(dictionaryRequest?.headers.authorization).toMatch(/^Bearer lumora-access-token/);
    const dictionaryRequestCount = mockBackend.requests.filter((request) =>
      request.path.startsWith("/api/dictionary/sources/lookup/")
    ).length;
    await contentPage.keyboard.press("Escape");

    await openHighlightLookup(contentPage, phrase);
    const cachedLumoraResult = contentPage.locator(
      "[data-owh-popup] [data-owh-provider-result='lumoralingo']"
    );
    await expect(cachedLumoraResult).toHaveAttribute("data-owh-rich-dictionary", "");
    await expect(cachedLumoraResult).toContainText("to look after someone or something");
    await expect(
      cachedLumoraResult.getByRole("button", { name: "Play UK audio" })
    ).toHaveCount(1);
    expect(
      mockBackend.requests.filter((request) =>
        request.path.startsWith("/api/dictionary/sources/lookup/")
      )
    ).toHaveLength(dictionaryRequestCount);
    await contentPage.keyboard.press("Escape");

    await page.locator("#lumora-logout").click();
    await expect(page.locator("#lumora-signed-in-status")).toHaveText("Signed out");
    await expect(page.locator("#lumora-dictionary-summary")).toHaveText("Signed out");
    await expect(page.locator("#lumora-dictionary-list .account-dictionary-check")).toHaveCount(0);
    signedOut = true;
    await expect(contentPage.locator("[data-owh-canonical='take care']")).toHaveCount(0);
  } finally {
    if (!signedOut) {
      await page.locator("#lumora-logout").click().catch(() => undefined);
    }
    await contentPage?.close();
    await page.close();
  }
});

test("extension refresh rotates once and requires website sign-in after an uncertain response", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ providerId: "backend", sendContext: true });
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  const refreshRequests = () => mockBackend.requests.filter((request) =>
    request.path === "/api/auth/extension/token" &&
    (request.body as { grant_type?: string })?.grant_type === "refresh_token"
  );
  const removeAccessToken = () => page.evaluate(async () => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: { storage: { session: { remove(key: string): Promise<void> } } }
    }).chrome;
    await extensionChrome.storage.session.remove("lumoraAccessToken");
  });
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await page.locator("#lumora-login").click();
    await expect(page.locator("#status")).toHaveText("Signed in as learner@example.com.");

    await removeAccessToken();
    // GET can return a cached snapshot before background token rotation completes.
    const results = await Promise.all(Array.from({ length: 3 }, () =>
      sendExtensionRuntimeMessage<{ ok: boolean }>(page, { type: "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE" })
    ));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(refreshRequests()).toHaveLength(1);

    await removeAccessToken();
    await fetch(`${mockBackend.baseUrl}/__fail-lumora-refresh`, { method: "POST" });
    const failed = await sendExtensionRuntimeMessage<{ ok: boolean; category?: string }>(
      page, { type: "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE" }
    );
    expect(failed).toMatchObject({ ok: false, category: "signed_out" });
    expect(refreshRequests()).toHaveLength(2);
    await fetch(`${mockBackend.baseUrl}/__restore-lumora-refresh`, { method: "POST" });
    await sendExtensionRuntimeMessage(page, { type: "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE" });
    expect(refreshRequests()).toHaveLength(2);
    expect(await sendExtensionRuntimeMessage(page, { type: "OWH_GET_LUMORA_SESSION" }))
      .toMatchObject({ ok: true, session: null });

    await page.locator("#lumora-login").click();
    await expect(page.locator("#status")).toHaveText("Signed in as learner@example.com.");
    // Simulate a worker interrupted after reserving a refresh but before persisting the response.
    await page.evaluate(async () => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: { storage: {
          local: { get(key: string): Promise<Record<string, unknown>>; set(values: Record<string, unknown>): Promise<void> };
          session: { remove(key: string): Promise<void> }
        } }
      }).chrome;
      const stored = await extensionChrome.storage.local.get("lumoraSession");
      await extensionChrome.storage.local.set({
        lumoraSession: { ...(stored.lumoraSession as Record<string, unknown>), refreshPending: true }
      });
      await extensionChrome.storage.session.remove("lumoraAccessToken");
    });
    await sendExtensionRuntimeMessage(page, { type: "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE" });
    expect(refreshRequests()).toHaveLength(2);
    expect(await sendExtensionRuntimeMessage(page, { type: "OWH_GET_LUMORA_SESSION" }))
      .toMatchObject({ ok: true, session: null });
  } finally {
    await fetch(`${mockBackend.baseUrl}/__restore-lumora-refresh`, { method: "POST" });
    await page.locator("#lumora-logout").click().catch(() => undefined);
    await page.close();
  }
});
test("Lumora mastery records progress and completes with another highlighted tab frozen", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ providerId: "backend", sendContext: true });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const frozenPage = await context.newPage();
  const contentPage = await context.newPage();
  const frozenSession = await context.newCDPSession(frozenPage);
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await sendExtensionRuntimeMessage(optionsPage, {
      type: "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED", enabled: true
    });
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;

    await frozenPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(frozenPage.locator("[data-owh-canonical='resilient']").first()).toBeVisible();
    await frozenSession.send("Page.setWebLifecycleState", { state: "frozen" });

    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    const word = contentPage.locator("[data-owh-canonical='resilient']").first();
    await expect(word).toBeVisible();
    await openHighlightLookup(contentPage, word);
    const popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await popup.locator("[data-owh-popup-wordbook-toggle]").click();
    await expect.poll(() => mockBackend.requests.some((request) =>
      request.path === "/api/vocabulary/mastery" &&
      (request.body as { mastered?: boolean })?.mastered === true
    )).toBe(true);
    await expect(contentPage.locator("[data-owh-canonical='resilient']")).toHaveCount(0);
    await expect(contentPage.locator("[data-owh-popup-wordbook-toggle][data-owh-state='saving']")).toHaveCount(0);

    await contentPage.reload();
    await contentPage.evaluate(() => document.body.append(" Please take care."));
    await expect(contentPage.locator("[data-owh-canonical='take care']")).toBeVisible();
    await expect(contentPage.locator("[data-owh-canonical='resilient']")).toHaveCount(0);
    const exported = await sendExtensionRuntimeMessage<{
      ok: boolean;
      bundle: { events: Array<{ event: string; context: { operationHash?: string } }> };
    }>(optionsPage, { type: "OWH_EXPORT_RUNTIME_DIAGNOSTICS" });
    expect(exported.ok).toBe(true);
    const masteryStart = exported.bundle.events.find((entry) => entry.event === "mastery:mutation-start");
    expect(masteryStart?.context.operationHash).toBeTruthy();
    const operationEvents = exported.bundle.events.filter((entry) =>
      entry.context.operationHash === masteryStart?.context.operationHash
    ).map((entry) => entry.event);
    expect(operationEvents).toEqual(expect.arrayContaining([
      "mastery:session-read", "mastery:session-ready",
      "mastery:request-start", "mastery:request-complete",
      "snapshot:refresh-start", "snapshot:request-start", "snapshot:request-complete",
      "snapshot:refresh-complete", "mastery:mutation-complete", "message-complete"
    ]));
    expect(exported.bundle.events.map((entry) => entry.event)).toEqual(expect.arrayContaining([
      "snapshot:cache-commit-start", "snapshot:cache-commit-complete",
      "snapshot:broadcast-start", "snapshot:broadcast-dispatch", "snapshot:broadcast-complete"
    ]));
    expect(JSON.stringify(exported.bundle)).not.toContain("resilient");
  } finally {
    await sendExtensionRuntimeMessage(optionsPage, {
      type: "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED", enabled: false
    }).catch(() => undefined);
    await frozenSession.send("Page.setWebLifecycleState", { state: "active" }).catch(() => undefined);
    await frozenSession.detach();
    await contentPage.close();
    await frozenPage.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
  }
});

test("modifier double-click masters whole highlighted lexical targets and preserves highlights on failure", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ providerId: "backend", sendContext: true });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const page = await context.newPage();
  let signedIn = false;
  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await page.evaluate(() => {
      const phrase = document.createElement("p");
      phrase.textContent = "Please take care.";
      document.body.append(phrase);
    });
    for (const [canonical, modifier] of [["resilient", "Control"], ["take care", "Meta"]] as const) {
      const target = page.locator(`[data-owh-canonical='${canonical}']`).first();
      await expect(target).toBeVisible();
      if (canonical === "resilient") {
        // Unmodified double-click retains website/lookup behavior, never mastery.
        await target.dblclick();
        expect(mockBackend.requests.filter((r) => r.path === "/api/vocabulary/mastery")).toHaveLength(0);
        await page.keyboard.press("Escape");
        await fetch(`${mockBackend.baseUrl}/__fail-next-lumora-vocabulary`, { method: "POST" });
      }
      await target.dblclick({ modifiers: [modifier], position: { x: 5, y: 5 } });
      if (canonical === "resilient") {
        const retry = page.locator("[data-owh-quick-add-status-button]");
        await expect(retry).toHaveText("Retry Mark Known");
        await expect(target).toBeVisible();
        await retry.click();
      }
      await expect(page.locator(`[data-owh-canonical='${canonical}']`)).toHaveCount(0);
      await expect(page.locator("[data-owh-popup], [data-owh-lookup-trigger]")).toHaveCount(0);
    }
    expect(mockBackend.requests.filter((r) => r.path === "/api/vocabulary/mastery").map((r) => r.body)).toEqual([
      { text: expect.stringMatching(/^resilient$/i), mastered: true, learning_language: "en", item_type: "word", operation_id: expect.any(String) },
      { text: expect.stringMatching(/^resilient$/i), mastered: true, learning_language: "en", item_type: "word", operation_id: expect.any(String) },
      { text: expect.stringMatching(/^take care$/i), mastered: true, learning_language: "en", item_type: "phrase", operation_id: expect.any(String) }
    ]);
    expect(mockBackend.requests.filter((r) => r.path === "/api/vocabulary/log" || r.path === "/v1/lookup")).toHaveLength(0);
    await page.reload();
    await readDiagnostics(page);
    await expect(page.locator("[data-owh-canonical='resilient']")).toHaveCount(0);
  } finally {
    await page.close();
    if (signedIn) await optionsPage.locator("#lumora-logout").click();
    await optionsPage.close();
  }
});

test("signed-out modifier double-click keeps the highlight and offers account sign-in", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await resetLocalWordbook();
  const page = await context.newPage();
  try {
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    const target = page.locator("[data-owh-canonical='resilient']").first();
    await expect(target).toBeVisible();
    await target.dblclick({ modifiers: ["Control"] });
    const signIn = page.locator("[data-owh-quick-add-status-button]");
    await expect(signIn).toHaveText("Sign in on website");
    await expect(target).toBeVisible();
    const opened = context.waitForEvent("page");
    await signIn.click();
    const accountPage = await opened;
    await expect(accountPage).toHaveURL(/options\.html/);
    await expect(accountPage.locator("#lumora-login")).toBeVisible();
    await accountPage.close();
    expect(mockBackend.requests.filter((r) => r.path === "/api/vocabulary/mastery")).toHaveLength(0);
  } finally {
    await page.close();
  }
});

test("Lumora learning actions update page highlights and subsequent lookup state", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ providerId: "backend", sendContext: true });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  let contentPage: Page | null = null;
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;

    contentPage = await context.newPage();
    const learningLogs: string[] = [];
    contentPage.on("console", (message) => {
      if (message.text().includes("[LumoraLingo][learning]")) {
        learningLogs.push(message.text());
      }
    });
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);

    await contentPage.evaluate(() => {
      document.querySelector("[data-owh-container-id='basic-p1']")?.append(" Please take care.");
    });
    const resilient = contentPage.locator("[data-owh-canonical='resilient']").first();
    const phraseBeforeMarkKnown = contentPage.locator("[data-owh-canonical='take care']").first();
    await expect(resilient).toBeVisible();
    await expect(phraseBeforeMarkKnown).toBeVisible();
    const stablePhraseBeforeMarkHandle = await phraseBeforeMarkKnown.elementHandle();
    expect(stablePhraseBeforeMarkHandle).not.toBeNull();
    await resilient.hover();
    const quickActions = contentPage.locator("[data-owh-quick-actions]");
    await expect(quickActions.locator("button")).toHaveCount(2);
    const quickMarkKnown = quickActions.locator("[data-owh-mark-known-trigger]");
    await expect(quickMarkKnown).toHaveAccessibleName("Mark resilient as known");
    await expect(quickMarkKnown).toHaveText("");
    await expect(quickMarkKnown.locator("svg")).toBeVisible();
    const pendingLayout = await clickQuickMarkKnownAndReadPendingLayout(contentPage);
    expect(pendingLayout).toMatchObject({
      state: "saving",
      buttonText: "",
      buttonWidthBefore: 32,
      buttonWidthAfter: 32
    });
    expect(Math.abs(pendingLayout.iconShift)).toBeLessThan(0.5);
    await expect(contentPage.locator("[data-owh-canonical='resilient']")).toHaveCount(0);
    expect(await stablePhraseBeforeMarkHandle!.evaluate((node) => node.isConnected)).toBe(true);
    expect(mockBackend.requests.filter((request) => request.path === "/v1/lookup")).toHaveLength(0);
    expect(
      mockBackend.requests.find((request) => request.path === "/api/vocabulary/mastery")?.body
    ).toEqual({ text: expect.stringMatching(/^resilient$/i), mastered: true, learning_language: "en", item_type: "word", operation_id: expect.any(String) });

    await contentPage.goto(`${benchSite.baseUrl}/cases/long-page-scroll.html`);
    const study = contentPage.locator("[data-owh-canonical='study']").first();
    await expect(study).toBeVisible();
    await study.hover();
    await expect(quickMarkKnown).toHaveText("");
    await quickMarkKnown.click();
    await expect(contentPage.locator("[data-owh-canonical='study']")).toHaveCount(0);
    await expect(quickActions).toHaveCount(0);

    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await contentPage.evaluate(() => {
      const filler = document.createDocumentFragment();
      for (let index = 0; index < 220; index += 1) {
        const paragraph = document.createElement("p");
        paragraph.textContent = `Neutral filler node ${index}.`;
        filler.append(paragraph);
      }
      document.body.append(filler);
      const stablePhrase = document.createElement("p");
      stablePhrase.dataset.testid = "stable-learning-phrase";
      stablePhrase.textContent = "Please take care while waiting.";
      document.body.append(stablePhrase);
      const paragraph = document.createElement("p");
      paragraph.dataset.testid = "repeated-learning-word";
      paragraph.textContent = "before another before";
      document.body.append(paragraph);
    });
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(0);
    const stablePhrase = contentPage.locator("[data-owh-canonical='take care']");
    await expect(stablePhrase).toHaveCount(1);
    const stablePhraseHandle = await stablePhrase.elementHandle();
    expect(stablePhraseHandle).not.toBeNull();

    await doubleClickWord(contentPage, "before");
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    let popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await contentPage.evaluate(() => {
      const state = globalThis as typeof globalThis & {
        __owhAddCompletion?: { highlightCount: number } | null;
      };
      state.__owhAddCompletion = null;
      const repeated = document.querySelector("[data-testid='repeated-learning-word']");
      if (!repeated) {
        throw new Error("Repeated learning fixture was not found.");
      }
      const capture = () => {
        const highlightCount = repeated.querySelectorAll("[data-owh-canonical='before']").length;
        if (highlightCount !== 2) {
          return;
        }
        state.__owhAddCompletion = { highlightCount };
        observer.disconnect();
      };
      const observer = new MutationObserver(capture);
      observer.observe(repeated, { childList: true, subtree: true });
      capture();
    });
    let wordbookToggle = popup.locator("[data-owh-popup-wordbook-toggle]");
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await expect(wordbookToggle).toHaveAttribute("aria-pressed", "false");
    await wordbookToggle.click();
    await expect(popup).toBeVisible();
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(wordbookToggle).toHaveAttribute("aria-pressed", "true");
    await expect(contentPage.locator("[data-owh-lookup-trigger]")).toHaveCount(0);
    await expect.poll(
      () => contentPage!.evaluate(() =>
        (globalThis as typeof globalThis & {
          __owhAddCompletion?: { highlightCount: number } | null;
        }).__owhAddCompletion
      )
    ).toEqual({ highlightCount: 2 });
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(3);
    expect(await stablePhraseHandle!.evaluate((node) => node.isConnected)).toBe(true);
    expect(learningLogs.some((message) => message.includes("add:start"))).toBe(true);
    expect(learningLogs.some((message) => message.includes("add:response"))).toBe(true);
    expect(learningLogs.some((message) => message.includes("add:complete"))).toBe(true);
    expect(learningLogs.some((message) => message.includes("add:no-highlights"))).toBe(false);

    await wordbookToggle.click();
    await expect(popup).toBeVisible();
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await expect(wordbookToggle).toHaveAttribute("aria-pressed", "false");
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(0);

    await wordbookToggle.click();
    await expect(popup).toBeVisible();
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(wordbookToggle).toHaveAttribute("aria-pressed", "true");
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(3);
    await expect.poll(() =>
      mockBackend.requests
        .filter((request) => request.path === "/api/vocabulary/mastery")
        .map((request) => request.body)
    ).toEqual(expect.arrayContaining([
      { text: "before", mastered: true, learning_language: "en", item_type: "word", operation_id: expect.any(String) },
      { text: "before", mastered: false, learning_language: "en", item_type: "word", operation_id: expect.any(String) }
    ]));

    await contentPage.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await contentPage.locator("[data-owh-canonical='before']").first().click();
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    wordbookToggle = popup.locator("[data-owh-popup-wordbook-toggle]");
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();

    const vocabularyRequests = mockBackend.requests.filter(
      (request) => request.path === "/api/vocabulary/log"
    );
    expect(vocabularyRequests).toHaveLength(1);
    const mutationIndex = mockBackend.requests.indexOf(vocabularyRequests[0]);
    const mutationRefreshes = mockBackend.requests
      .slice(mutationIndex + 1)
      .filter((request) => request.path === "/api/learning/highlight-state");
    expect(
      mutationRefreshes.some((request) => request.headers["if-none-match"] === undefined)
    ).toBe(true);
  } finally {
    await contentPage?.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
  }
});

test("failed remote adds stay local and sync on a later retry", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({
    providerId: "backend",
    enableLocalhostByDefault: false,
    siteAllowlist: TEST_SITE_ALLOWLIST,
    siteBlocklist: []
  });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  let contentPage: Page | null = null;
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    await fetch(`${mockBackend.baseUrl}/__fail-next-lumora-vocabulary`, {
      method: "POST"
    });

    contentPage = await context.newPage();
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await doubleClickWord(contentPage, "before");
    await contentPage.locator("[data-owh-lookup-trigger]").click();

    const popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    const toggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(toggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();

    await toggle.click();

    await expect(toggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(1);
    await expect.poll(async () => (await getWordListStatus()).sync.pendingCount).toBe(1);
    await expect.poll(async () => (await getWordListStatus()).sync.lastErrorMessage ?? "").toMatch(
      /vocabulary service is temporarily unavailable/i
    );

    const syncResponse = await optionsPage.evaluate(async () => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<{
          ok: boolean;
          pendingCount: number;
        }> } };
      }).chrome;
      return extensionChrome.runtime.sendMessage({ type: "OWH_SYNC_PENDING_WORDS" });
    });
    expect(syncResponse).toMatchObject({ ok: true, pendingCount: 0 });
    const attempts = mockBackend.requests.filter((r) => r.path === "/api/vocabulary/log");
    expect(attempts[1].body).toEqual(attempts[0].body);
    expect(attempts[1].body).toMatchObject({
      word: "before", item_type: "word", learning_language: "en", operation_id: expect.any(String)
    });
    await expect.poll(() =>
      mockBackend.requests.filter((request) => request.path === "/api/vocabulary/log").length
    ).toBe(2);
    await expect.poll(async () => (await getWordListStatus()).unknown.wordCount).toBe(0);
  } finally {
    await contentPage?.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
    await resetLocalWordbook();
  }
});

test("Add to Learning enables an inactive site and survives highlight-state failure", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({
    providerId: "backend",
    enableLocalhostByDefault: false,
    siteAllowlist: [],
    siteBlocklist: []
  });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  let contentPage: Page | null = null;
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    // Clear observations without invalidating the freshly rotated auth session.
    mockBackend.requests.length = 0;
    await fetch(`${mockBackend.baseUrl}/__fail-lumora-highlight`, { method: "POST" });

    contentPage = await context.newPage();
    const learningLogs: string[] = [];
    contentPage.on("console", (message) => {
      if (message.text().includes("[LumoraLingo][learning]")) {
        learningLogs.push(message.text());
      }
    });
    await contentPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(contentPage.locator("[data-owh-canonical], .owh-highlight")).toHaveCount(0);
    await expectNoBackendRequests("/v1/wordbook");
    await expectNestedIdleDiagnostics(contentPage);

    await doubleClickWord(contentPage, "before");
    await contentPage.locator("[data-owh-lookup-trigger]").click();
    const popup = contentPage.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    const addLearning = popup.locator("[data-owh-learning-action='add-learning']");
    await expect(addLearning).toBeVisible();
    await addLearning.click();
    await expect.poll(
      () => contentPage?.locator("[data-owh-canonical='before']").count(),
      { message: learningLogs.join("\n") }
    ).toBe(1);
    await expect.poll(async () => (await getWordListStatus()).sync.pendingCount).toBe(1);

    await contentPage.keyboard.press("Escape");
    await openHighlightLookup(contentPage, contentPage.locator("[data-owh-canonical='before']"));
    await expect(contentPage.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
    await expect(
      contentPage.locator("[data-owh-popup] [data-owh-wordbook-icon='added']")
    ).toBeVisible();

    const activation = await optionsPage.evaluate(() => {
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
        extensionChrome.storage.local.get(
          [
            "siteAllowlist",
            "lumoraHighlightCache",
            "lumoraHighlightCacheV3:en",
            "unknownWordList",
            "pendingWordbookSyncQueueV1"
          ],
          resolve
        );
      });
    });
    expect(activation.siteAllowlist).toEqual(["127.0.0.1"]);
    expect(activation.lumoraHighlightCache).toBeUndefined();
    expect(activation["lumoraHighlightCacheV3:en"]).toMatchObject({
      schemaVersion: 3, learningLanguage: "en",
      stale: true
    });
    expect(activation.unknownWordList).toMatchObject({
      words: [expect.objectContaining({ canonical: "before" })]
    });
    expect(activation.pendingWordbookSyncQueueV1).toMatchObject({
      items: [expect.objectContaining({ canonical: "before", phase: "uploaded" })]
    });

    const cdp = await context.newCDPSession(contentPage);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await cdp.detach();
    await contentPage.reload();
    await expect(contentPage.locator("[data-owh-canonical='before']")).toHaveCount(1);
    await fetch(`${mockBackend.baseUrl}/__restore-lumora-highlight`, { method: "POST" });
    const confirmed = await sendExtensionRuntimeMessage(optionsPage, { type: "OWH_SYNC_PENDING_WORDS" });
    expect(confirmed).toMatchObject({ ok: true, pendingCount: 0 });
    expect(mockBackend.requests.filter((request) => request.path === "/api/vocabulary/log")).toHaveLength(1);
  } finally {
    await contentPage?.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
    await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
    await saveOptions({
      providerId: "backend",
      enableLocalhostByDefault: true,
      siteAllowlist: [],
      siteBlocklist: []
    });
    await resetLocalWordbook();
  }
});

test("test builds keep site and YouTube caption activation off until explicitly enabled", async () => {
  await Promise.all(context.pages().map((page) => page.close()));
  const freshInstall = await launchExtensionContext();
  const page = await freshInstall.context.newPage();
  try {
    const extensionId = await getExtensionId(freshInstall.context);
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const allSitesToggle = page.locator("#enableAllSites");
    const youtubeToggle = page.locator("#youtubeCaptionsEnabled");
    const popupThemeSelect = page.locator("#lookupPopupTheme");
    const reconfirmation = page.locator("#global-access-reconfirmation");
    await expect(allSitesToggle).not.toBeChecked();
    await expect(youtubeToggle).not.toBeChecked();
    await expect(popupThemeSelect).toHaveValue("light");
    await expect(reconfirmation).toBeHidden();
    await expect.poll(() => readStoredBoolean(page, "enableAllSites")).toBe(false);
    await expect.poll(() => readStoredBoolean(page, "youtubeCaptionsEnabled")).toBe(false);
    await expect.poll(() => readStoredBoolean(page, "globalAccessNeedsReconfirmation")).toBe(false);

    await setExtensionStorage(freshInstall.context, { backendBaseUrl: mockBackend.apiBaseUrl });
    await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
    const disabledContent = await freshInstall.context.newPage();
    await disabledContent.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(disabledContent.locator("[data-owh-canonical], .owh-highlight")).toHaveCount(0);
    await expectNoBackendRequests("/v1/wordbook");
    await expectNestedIdleDiagnostics(disabledContent);
    await disabledContent.close();

    await youtubeToggle.check();
    await expect.poll(() => readStoredBoolean(page, "youtubeCaptionsEnabled")).toBe(true);
    await page.reload();
    await expect(youtubeToggle).toBeChecked();
    await youtubeToggle.uncheck();
    await expect.poll(() => readStoredBoolean(page, "youtubeCaptionsEnabled")).toBe(false);

    await setExtensionStorage(freshInstall.context, {
      enableAllSites: false,
      globalAccessNeedsReconfirmation: true
    });
    await page.reload();
    await expect(reconfirmation).toBeVisible();
    await expect(reconfirmation).toContainText("previous all-sites setting was turned off");
    expect(await readStoredNumber(page, "userConfirmedEnableAllSitesAt")).toBeUndefined();

    await allSitesToggle.check();
    await expect.poll(() => readStoredBoolean(page, "enableAllSites")).toBe(true);
    await expect.poll(() => readStoredBoolean(page, "globalAccessNeedsReconfirmation")).toBe(false);
    await expect.poll(() => readStoredNumber(page, "userConfirmedEnableAllSitesAt")).toBeGreaterThan(0);
    await expect(reconfirmation).toBeHidden();

    await allSitesToggle.uncheck();
    await expect.poll(() => readStoredBoolean(page, "enableAllSites")).toBe(false);
    await page.reload();
    await expect(allSitesToggle).not.toBeChecked();
  } finally {
    await freshInstall.context.close();
  }
});

test("options page keeps a clear neutral top-level hierarchy", async () => {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1120, height: 900 });
  await page.goto(`chrome-extension://${extensionId}/options.html`);

  const visualContract = await page.evaluate(() => {
    const readStyle = (selector: string) => {
      const node = document.querySelector<HTMLElement>(selector);
      if (!node) {
        throw new Error(`Missing visual-contract node: ${selector}`);
      }
      return getComputedStyle(node);
    };
    const innerLayerSelectors = [
      ".choice-group",
      ".llm-enable-card",
      ".llm-workspace",
      ".profile-sidebar",
      ".provider-summary"
    ];
    const siteAllowlist = document.querySelector<HTMLTextAreaElement>("#siteAllowlist");
    if (!siteAllowlist) {
      throw new Error("Missing visual-contract node: #siteAllowlist");
    }
    const inputBackground = getComputedStyle(siteAllowlist).backgroundColor;
    const panelStyle = readStyle(".panel");
    const controlStyle = (selector: string) => {
      const style = readStyle(selector);
      return {
        minHeight: style.minHeight,
        borderColor: style.borderColor,
        borderRadius: style.borderRadius,
        background: style.backgroundColor,
        padding: style.padding
      };
    };

    return {
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      headingFont: readStyle("h1").fontFamily,
      inputBackground,
      focusColor: getComputedStyle(document.documentElement).getPropertyValue("--focus").trim(),
      manualSaveButtonCount: document.querySelectorAll("button[type='submit'][form='options-form']").length,
      persistentStatusBarCount: document.querySelectorAll(".save-bar").length,
      statusInitiallyHidden: document.querySelector<HTMLElement>("#status")?.hidden,
      accountField: controlStyle("#lumoraBackendOrigin"),
      panel: {
        background: panelStyle.backgroundColor,
        borderColor: panelStyle.borderColor,
        borderRadius: panelStyle.borderRadius,
        boxShadow: panelStyle.boxShadow
      },
      innerLayers: innerLayerSelectors.map((selector) => {
        const style = readStyle(selector);
        return {
          selector,
          background: style.backgroundColor,
          borderRadius: style.borderRadius,
          boxShadow: style.boxShadow
        };
      })
    };
  });

  expect(visualContract.bodyBackground).toBe("rgb(244, 245, 247)");
  expect(visualContract.headingFont).toContain("DM Serif Display");
  expect(visualContract.inputBackground).toBe("rgb(249, 250, 251)");
  expect(visualContract.focusColor).toBe("#2563eb");
  expect(visualContract.manualSaveButtonCount).toBe(0);
  expect(visualContract.persistentStatusBarCount).toBe(0);
  expect(visualContract.statusInitiallyHidden).toBe(true);
  expect(visualContract.accountField.minHeight).toBe("42px");
  await expect(page.locator("#lumoraBackendOrigin")).toHaveAttribute("type", "url");
  await expect(page.locator("#myMemoryEmail")).toHaveAttribute("type", "email");
  expect(visualContract.panel).toEqual({
    background: "rgb(255, 255, 255)",
    borderColor: "rgb(221, 225, 231)",
    borderRadius: "14px",
    boxShadow: "rgba(27, 31, 36, 0.01) 0px 3px 12px 0px"
  });
  expect(visualContract.innerLayers).toEqual(
    visualContract.innerLayers.map(({ selector }) => ({
      selector,
      background: "rgba(0, 0, 0, 0)",
      borderRadius: "0px",
      boxShadow: "none"
    }))
  );

  const navLinks = page.locator("[data-section-nav]");
  await expect(navLinks).toHaveCount(7);
  const desktopNav = await page.locator(".settings-nav").boundingBox();
  const desktopPanel = await page.locator("#section-wordbooks").boundingBox();
  expect(desktopNav).toBeTruthy();
  expect(desktopPanel).toBeTruthy();
  expect(desktopPanel!.x).toBeGreaterThan(desktopNav!.x + desktopNav!.width - 2);

  const providersSection = page.locator("#section-providers");
  if ((await providersSection.locator("[data-section-toggle]").getAttribute("aria-expanded")) === "true") {
    await providersSection.locator("[data-section-toggle]").click();
  }
  await page.locator("[data-section-nav='providers']").click();
  await expect(providersSection.locator("[data-section-body]")).toBeVisible();
  await expect(page.locator("[data-section-nav='providers']")).toHaveAttribute("aria-current", "location");
  await expect(page).toHaveURL(/#section-providers$/);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator("[data-section-nav='diagnostics']")).toHaveAttribute("aria-current", "location");

  await page.setViewportSize({ width: 520, height: 800 });
  const mobileContract = await page.evaluate(() => ({
    pageColumns: getComputedStyle(document.querySelector<HTMLElement>(".settings-layout")!).gridTemplateColumns
      .split(" ")
      .filter(Boolean),
    llmColumns: getComputedStyle(document.querySelector<HTMLElement>(".llm-workspace")!).gridTemplateColumns
      .split(" ")
      .filter(Boolean),
    navListDisplay: getComputedStyle(document.querySelector<HTMLElement>(".settings-nav-list")!).display
  }));
  expect(mobileContract.pageColumns).toHaveLength(1);
  expect(mobileContract.llmColumns).toHaveLength(1);
  expect(mobileContract.navListDisplay).toBe("flex");
  await page.close();
});

test("options keeps independent LLM profiles and switches them without overwriting credentials", async () => {
  await saveOptions({ providerId: "backend" });
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1120, height: 900 });
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const llmSection = page.locator("[data-section-id='llm']");
    if ((await llmSection.locator("[data-section-toggle]").getAttribute("aria-expanded")) !== "true") {
      await llmSection.locator("[data-section-toggle]").click();
    }

    await expect(page.locator("#llm-new-preset option")).toHaveCount(21);
    await expect(page.locator("#llm-new-preset option[value='anthropic']")).toHaveCount(1);
    const profilesList = page.locator("[data-llm-profile-id]");
    await expect(profilesList).toHaveCount(0);
    await expect(page.locator("#llm-profile-editor-empty")).toBeVisible();
    await page.locator("#llm-new-preset").selectOption("openai");
    await page.locator("#add-llm-profile").click();
    await expect(profilesList).toHaveCount(1);
    const openAiProfile = profilesList.filter({ has: page.getByText("OpenAI", { exact: true }) });
    const desktopSidebar = await page.locator(".profile-sidebar").boundingBox();
    const desktopEditor = await page.locator("#llm-profile-editor").boundingBox();
    expect(desktopSidebar).toBeTruthy();
    expect(desktopEditor).toBeTruthy();
    expect(desktopEditor!.x).toBeGreaterThan(desktopSidebar!.x + desktopSidebar!.width - 2);
    await page.locator("#llmApiKey").fill("openai-profile-key");
    await page.locator("#llmModel").fill("gpt-profile-model");

    await page.locator("#llm-new-preset").selectOption("deepseek");
    await page.locator("#add-llm-profile").click();
    await expect(page.locator("[data-llm-profile-id]")).toHaveCount(2);
    await page.locator("#llmProfileName").fill("Fast DeepSeek");
    await page.locator("#llmApiKey").fill("deepseek-profile-key");
    await page.locator("#llmModel").fill("deepseek-test-model");
    await expect(page.locator("[data-llm-profile-id]").filter({ hasText: "Fast DeepSeek" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await openAiProfile.click();
    await expect(openAiProfile).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#llmApiKey")).toHaveValue("openai-profile-key");
    await expect(page.locator("#llmModel")).toHaveValue("gpt-profile-model");

    await page.locator("[data-llm-profile-id]").filter({ hasText: "Fast DeepSeek" }).click();
    await expect(page.locator("#llmApiKey")).toHaveValue("deepseek-profile-key");
    await expect(page.locator("#llmModel")).toHaveValue("deepseek-test-model");
    await expect(page.locator("#llmReasoning")).toHaveValue("none");
    await expect(page.locator("#llm-profile-validation")).toHaveAttribute("data-state", "ready");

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
        extensionChrome.storage.local.get(
          ["llmProfiles", "activeLlmProfileId", "llmProviderType", "llmApiKey", "llmModel"],
          resolve
        );
      });
    });
    const profiles = saved.llmProfiles as Array<Record<string, unknown>>;
    expect(profiles).toHaveLength(2);
    expect(profiles.map((profile) => profile.apiKey)).toEqual(["openai-profile-key", "deepseek-profile-key"]);
    expect(profiles.map((profile) => profile.reasoning)).toEqual(["none", "none"]);
    expect(saved.activeLlmProfileId).toBe(profiles[1].id);
    expect(saved.llmProviderType).toBe("openai-compatible");
    expect(saved.llmApiKey).toBe("deepseek-profile-key");
    expect(saved.llmModel).toBe("deepseek-test-model");

    await page.setViewportSize({ width: 700, height: 900 });
    const narrowSidebar = await page.locator(".profile-sidebar").boundingBox();
    const narrowEditor = await page.locator("#llm-profile-editor").boundingBox();
    expect(narrowSidebar).toBeTruthy();
    expect(narrowEditor).toBeTruthy();
    expect(narrowEditor!.y).toBeGreaterThan(narrowSidebar!.y + narrowSidebar!.height - 2);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
    ).toBe(true);
  } finally {
    await page.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("DeepSeek profiles disable thinking through the Vercel AI SDK adapter", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const profile = {
    ...mockLlmProfile("mock-context-model"),
    presetId: "deepseek",
    name: "Mock DeepSeek"
  };
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    const extensionId = await getExtensionId(context);
    page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const llmSection = page.locator("[data-section-id='llm']");
    if ((await llmSection.locator("[data-section-toggle]").getAttribute("aria-expanded")) !== "true") {
      await llmSection.locator("[data-section-toggle]").click();
    }
    await page.locator("#test-llm-connection").click();
    await expect(page.locator("#llm-connection-result")).toHaveAttribute("data-state", "success");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{ path: string; body: Record<string, unknown> }>;
    };
    const request = log.requests.find((entry) => entry.path === "/v1/llm/chat/completions");
    expect(request?.body).toMatchObject({
      model: "mock-context-model",
      thinking: { type: "disabled" }
    });
    expect(request?.body).not.toHaveProperty("reasoning_effort");
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("Anthropic profiles use the native Messages AI SDK adapter", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const profile = {
    ...mockLlmProfile("claude-haiku-4-5"),
    name: "Mock Anthropic",
    presetId: "anthropic",
    protocol: "anthropic",
    baseUrl: `${mockBackend.baseUrl}/v1/llm`,
    endpointPath: "messages",
    apiKeyPlacement: "header",
    apiKeyHeader: "x-api-key",
    apiKeyPrefix: ""
  };
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    const extensionId = await getExtensionId(context);
    page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const llmSection = page.locator("[data-section-id='llm']");
    if ((await llmSection.locator("[data-section-toggle]").getAttribute("aria-expanded")) !== "true") {
      await llmSection.locator("[data-section-toggle]").click();
    }
    await page.locator("#test-llm-connection").click();
    await expect(page.locator("#llm-connection-result")).toHaveAttribute("data-state", "success");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{
        path: string;
        headers: Record<string, string | string[] | undefined>;
        body: Record<string, unknown>;
      }>;
    };
    const request = log.requests.find((entry) => entry.path === "/v1/llm/messages");
    expect(request?.headers["x-api-key"]).toBe("llm-profile-key");
    expect(request?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(request?.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(request?.headers.authorization).toBeUndefined();
    expect(request?.body).toMatchObject({
      model: "claude-haiku-4-5",
      max_tokens: 500,
      thinking: { type: "disabled" }
    });
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("active LLM profile drives contextual explanations through its custom endpoint", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = {
    ...mockLlmProfile("mock-context-model"),
    timeoutMs: 700
  };
  try {
    await saveOptions({
      providerId: "backend",
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    const extensionId = await getExtensionId(context);
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    const llmSection = optionsPage.locator("[data-section-id='llm']");
    if ((await llmSection.locator("[data-section-toggle]").getAttribute("aria-expanded")) !== "true") {
      await llmSection.locator("[data-section-toggle]").click();
    }
    await optionsPage.locator("#test-llm-connection").click();
    await expect(optionsPage.locator("#llm-connection-result")).toHaveAttribute("data-state", "success");
    await expect(optionsPage.locator("#llm-connection-result")).toContainText("mock-context-model");
    await optionsPage.close();

    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    const providerSlot = popup.locator("[data-owh-lookup-slot='providers']");
    const contextSlot = popup.locator("[data-owh-lookup-slot='context']");
    await expect(providerSlot).toHaveAttribute("data-state", "success");
    await expect(providerSlot).toContainText("able to recover quickly");
    await expect(providerSlot.locator("[data-owh-markdown] strong")).toHaveText("recover quickly");
    await expect(contextSlot).toHaveAttribute("data-state", "loading");
    await expect(contextSlot).toContainText("Loading context explanation");
    await expect(popup).toHaveAttribute("data-state", "partial");
    await expect(popup).toHaveAttribute("data-state", "streaming");
    await expect(contextSlot.locator("[data-owh-context-stage='english']")).toContainText("In this context");
    await expect(popup).not.toContainText("遇到困难后能够恢复");
    await expect(contextSlot.locator("[data-owh-context-status]")).toContainText("generating");
    await expect(popup).toHaveAttribute("data-state", "success");
    expect(Number(await popup.getAttribute("data-stream-updates"))).toBeGreaterThan(0);
    await expect(popup).toContainText("Context");
    await expect(popup).toContainText("able to recover after difficulty");
    const englishMarkdown = contextSlot.locator("[data-owh-context-stage='english'] [data-owh-markdown]");
    await expect(englishMarkdown.locator("strong")).toHaveText("resilient");
    await expect(englishMarkdown.locator("code")).toHaveText("recover");
    await expect(englishMarkdown.locator("li")).toHaveCount(2);
    await expect(englishMarkdown.locator("a")).toHaveText("usage guidance");
    await expect(englishMarkdown.locator("a")).toHaveCount(1);
    await expect(englishMarkdown.locator("a")).toHaveAttribute("href", "https://example.com/vocabulary");
    await expect(englishMarkdown.locator("a")).toHaveAttribute("rel", "noopener noreferrer");
    await expect(englishMarkdown).toContainText("blocked guidance");
    await expect(englishMarkdown).not.toContainText("**resilient**");
    const localizedStage = contextSlot.locator("[data-owh-context-stage='localized']");
    const simpleStage = contextSlot.locator("[data-owh-context-stage='simple-english']");
    const simpleToggle = contextSlot.locator("[data-owh-context-simple-toggle]");
    const localizedToggle = contextSlot.locator("[data-owh-context-localized-toggle]");
    await expect(simpleStage).toBeHidden();
    await expect(localizedStage).toBeHidden();
    await expect(simpleToggle).toBeVisible();
    await expect(localizedToggle).toBeVisible();
    await expect(simpleToggle).toHaveAttribute("aria-expanded", "false");
    await expect(localizedToggle).toHaveAttribute("aria-expanded", "false");
    await expect(simpleToggle).toContainText("Simple explanation");
    await expect(localizedToggle).toContainText("Deep explanation");
    await expect(localizedToggle.locator("svg[aria-hidden='true']")).toBeVisible();
    expect(await simpleToggle.evaluate((button) => button.parentElement === button.nextElementSibling?.parentElement)).toBe(true);
    await simpleToggle.click();
    await expect(simpleToggle).toHaveAttribute("aria-expanded", "true");
    await expect(simpleStage).toBeVisible();
    await localizedToggle.click();
    await expect(localizedToggle).toHaveAttribute("aria-expanded", "true");
    await expect(localizedStage).toBeVisible();
    await expect(localizedStage).toContainText("遇到困难后能够恢复");
    await expect(popup).toContainText("mock-context-model");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }>;
    };
    const llmRequest = log.requests.find(
      (request) => request.path === "/v1/llm/chat/completions" && request.body.stream === true
    );
    expect(llmRequest?.headers.authorization).toBe("Bearer llm-profile-key");
    expect(llmRequest?.headers["x-client"]).toBe("LumoraLingo-E2E");
    expect(llmRequest?.body).toMatchObject({ model: "mock-context-model", max_tokens: 500, stream: true });
    expect(JSON.stringify(llmRequest?.body)).toContain("## LOCAL");
    expect(JSON.stringify(llmRequest?.body)).toContain("Simplified Chinese (zh-CN)");
    expect(llmRequest?.body).not.toHaveProperty("reasoning_effort");
    await page.close();
  } finally {
    await saveOptions({ providerId: "backend" });
  }
});

test("an empty compatible stream retries the context request without streaming", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = {
    ...mockLlmProfile("mock-empty-stream-context-model"),
    timeoutMs: 1000
  };
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    const contextSlot = popup.locator("[data-owh-lookup-slot='context']");
    await expect(contextSlot).toHaveAttribute("data-state", "success");
    await expect(contextSlot).toContainText("In this context");
    await expect(popup).not.toContainText("stream returned no text content");
    await expect(popup).not.toContainText("Provider issues");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{ path: string; body: { stream?: boolean } }>;
    };
    const contextRequests = log.requests.filter(
      (request) => request.path === "/v1/llm/chat/completions"
    );
    expect(contextRequests).toHaveLength(2);
    expect(contextRequests.map((request) => request.body.stream)).toEqual([true, undefined]);
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("stream idle timeout preserves partial context and is not cached", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = {
    ...mockLlmProfile("mock-timeout-context-model"),
    timeoutMs: 500
  };
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    const providerSlot = popup.locator("[data-owh-lookup-slot='providers']");
    const contextSlot = popup.locator("[data-owh-lookup-slot='context']");
    await expect(providerSlot).toHaveAttribute("data-state", "success");
    await expect(contextSlot).toHaveAttribute("data-state", "partial");
    await expect(contextSlot).toContainText("Started");
    await expect(contextSlot).toContainText("Response incomplete: no new stream data arrived before the timeout.");
    await expect(contextSlot).not.toContainText("Provider lookup timed out after 500 ms.");
    await expect(contextSlot).not.toContainText("Provider issues");
    await expect(popup).not.toContainText("BodyStreamBuffer was aborted");
    await expect(popup).toHaveAttribute("data-state", "success");
    await expect(popup).toHaveAttribute("data-cache-hit", "false");

    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();
    await expect(contextSlot).toHaveAttribute("data-state", "partial");
    await expect(contextSlot).toContainText("Started");
    await expect(popup).toHaveAttribute("data-cache-hit", "false");

    await expect
      .poll(async () => {
        const response = await fetch(`${mockBackend.baseUrl}/__requests`);
        const log = (await response.json()) as { requests: Array<{ path: string }> };
        return log.requests.filter((request) => request.path === "/v1/lookup").length;
      })
      .toBe(2);
    await expect
      .poll(async () => {
        const response = await fetch(`${mockBackend.baseUrl}/__requests`);
        const log = (await response.json()) as { requests: Array<{ path: string }> };
        return log.requests.filter((request) => request.path === "/v1/llm/chat/completions").length;
      })
      .toBe(2);
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("an LLM-only idle timeout keeps the partial streamed response", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = {
    ...mockLlmProfile("mock-timeout-context-model"),
    timeoutMs: 500
  };
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      enabledDictionaryProviderIds: [],
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);

    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "partial");
    await expect(popup).toContainText("Started");
    await expect(popup).toContainText("Response incomplete: no new stream data arrived before the timeout.");
    await expect(popup).not.toContainText("Provider lookup timed out after 500 ms.");
    await expect(popup).not.toContainText("BodyStreamBuffer was aborted");
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("AI context can render before a slower dictionary result", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  const profile = mockLlmProfile("mock-fast-context-model");
  let page: Page | undefined;
  try {
    await saveOptions({
      providerId: "backend",
      lookupTimeoutMs: 3000,
      llmEnabled: true,
      llmProfiles: [profile],
      activeLlmProfileId: profile.id
    });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.evaluate(() => {
      const paragraph = document.createElement("p");
      paragraph.setAttribute("data-owh-container-id", "slow-dictionary-fixture");
      paragraph.textContent = "The timeout example keeps enough context for an AI explanation.";
      document.querySelector("article")?.append(paragraph);
    });
    await expect(page.locator("[data-owh-canonical='timeout']")).toBeVisible();

    await doubleClickWord(page, "timeout");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    const providerSlot = popup.locator("[data-owh-lookup-slot='providers']");
    const contextSlot = popup.locator("[data-owh-lookup-slot='context']");
    await expect(popup.locator("[data-owh-lookup-slot]").first()).toHaveAttribute("data-owh-lookup-slot", "context");
    await expect(popup.locator("[data-owh-lookup-slot]").last()).toHaveAttribute("data-owh-lookup-slot", "providers");
    await expect(contextSlot).toHaveAttribute("data-state", "streaming");
    await expect(contextSlot).toContainText("In this context");
    await expect(providerSlot).toHaveAttribute("data-state", "loading");
    await expect(providerSlot).toContainText("Loading dictionary");
    await expect(contextSlot).toHaveAttribute("data-state", "success");
    await expect(providerSlot).toHaveAttribute("data-state", "loading");
    await expect(popup).toHaveAttribute("data-state", "partial");

    await expect(providerSlot).toHaveAttribute("data-state", "success");
    await expect(providerSlot).toContainText("mock definition for timeout");
    await expect(popup).toHaveAttribute("data-state", "success");
  } finally {
    await page?.close();
    await saveOptions({ providerId: "backend" });
  }
});

test("site activation supports disabled, allowlisted, and revoked states", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ enableLocalhostByDefault: false, siteAllowlist: [] });
    const disabledPage = await context.newPage();
    await disabledPage.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await expect(disabledPage.locator("[data-owh-canonical], .owh-highlight")).toHaveCount(0);
    await expectNestedIdleDiagnostics(disabledPage);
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
    await expect(revokedPage.locator("[data-owh-canonical], .owh-highlight")).toHaveCount(0);
    await expectNestedIdleDiagnostics(revokedPage);
    await expectNoBackendRequests("/v1/wordbook");
    await revokedPage.close();
  } finally {
    await saveOptions({ enableLocalhostByDefault: true, siteAllowlist: [] });
  }
});

test("site blocklist disables highlighting while double-click lookup still works", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await clearLookupCache();
  let page: Page | null = null;
  try {
    await saveOptions({ providerId: "backend", enableLocalhostByDefault: true, siteBlocklist: [] });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await waitForCleanDiagnostics(page);
    await expect(page.locator("[data-owh-canonical]")).toHaveCount(5);

    await saveOptions({ providerId: "backend", enableLocalhostByDefault: true, siteBlocklist: ["127.0.0.1"] });
    await expect(page.locator("[data-owh-canonical]")).toHaveCount(0);

    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute("data-state", "success");
    await expect(
      popup.getByRole("button", { name: "Backend Dictionary", exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await saveOptions({ providerId: "backend", enableLocalhostByDefault: true, siteBlocklist: [] });
    await expect(page.locator("[data-owh-canonical]")).toHaveCount(5);
  } finally {
    await saveOptions({ providerId: "backend", enableLocalhostByDefault: true, siteBlocklist: [] });
    if (page && !page.isClosed()) {
      await page.close();
    }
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
    await page.evaluate(() => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: {
          storage: {
            local: {
              set: (values: Record<string, unknown>, callback?: () => void) => void;
            };
          };
        };
      }).chrome;
      return new Promise<void>((resolve) => {
        extensionChrome.storage.local.set(
          {
            googleTranslateApiKey: "secret-google-key",
            microsoftTranslatorApiKey: "secret-microsoft-key",
            deepLApiKey: "secret-deepl-key",
            deepLXApiKey: "secret-deeplx-key",
            llmApiKey: "secret-llm-key",
            activeLlmProfileId: "secret-profile",
            llmProfiles: [
              {
                id: "secret-profile",
                name: "Secret profile",
                presetId: "openai",
                protocol: "openai-compatible",
                baseUrl: "https://api.openai.com/v1",
                endpointPath: "chat/completions",
                apiKey: "secret-profile-key",
                model: "secret-model"
              }
            ]
          },
          resolve
        );
      });
    });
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
    expect(response.config.googleTranslateApiKey).toBeUndefined();
    expect(response.config.microsoftTranslatorApiKey).toBeUndefined();
    expect(response.config.deepLApiKey).toBeUndefined();
    expect(response.config.deepLXApiKey).toBeUndefined();
    expect(response.config.llmApiKey).toBeUndefined();
    expect(response.config.llmProfiles).toBeUndefined();
    expect(JSON.stringify(response.config)).not.toContain("secret-profile-key");
    await page.close();
  } finally {
    const cleanupPage = await context.newPage();
    const extensionId = await getExtensionId(context);
    await cleanupPage.goto(`chrome-extension://${extensionId}/options.html`);
    await cleanupPage.evaluate(() => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: {
          storage: {
            local: {
              set: (values: Record<string, unknown>, callback?: () => void) => void;
            };
          };
        };
      }).chrome;
      return new Promise<void>((resolve) => {
        extensionChrome.storage.local.set(
          {
            googleTranslateApiKey: "",
            microsoftTranslatorApiKey: "",
            deepLApiKey: "",
            deepLXApiKey: "",
            llmApiKey: "",
            activeLlmProfileId: "",
            llmProfiles: []
          },
          resolve
        );
      });
    });
    await cleanupPage.close();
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
    await doubleClickWord(page, "resilient");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute("data-state", "success");
    await expect(popup).toContainText("custom provider definition for resilient");
    await expect(
      popup.getByRole("button", { name: "Custom Dictionary", exact: true })
    ).toBeVisible();

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as {
      requests: Array<{ path: string; headers: Record<string, string>; body: { query?: string; language?: string; sentence?: string } }>;
    };
    const customRequest = log.requests.find((request) => request.path === "/v1/custom-provider/lookup");
    expect(customRequest?.headers.authorization).toBe("Bearer custom-provider-token");
    expect(customRequest?.body.query).toBe("resilient");
    expect(customRequest?.body.language).toBe("en");
    expect(customRequest?.body.sentence).toContain("resilient");
    expect(log.requests.some((request) => request.path === "/v1/wordbook")).toBe(false);
    await page.close();
  } finally {
    await saveOptions({ providerId: "backend", customHttpProviderConfig: "", sendContext: true });
  }
});

test("lookup request respects provider and context options", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ providerId: "backend", sendContext: false });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await openHighlightLookup(page, page.locator("[data-owh-canonical='resilient']").first());
    await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");

    const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
    const log = (await logResponse.json()) as { requests: Array<{ path: string; body: { provider?: string; sentence?: string } }> };
    const lookupRequest = log.requests.find((request) => request.path === "/v1/lookup");
    expect(lookupRequest?.body.provider).toBe("backend");
    expect(lookupRequest?.body.sentence).toBe("");
    await page.close();
  } finally {
    await saveOptions({ providerId: "backend", sendContext: true });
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
    await expect(optionsPage.locator("#imported-status")).toContainText("first-words.txt (1 word");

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

test("lookup wordbook toggle lets the user choose the queried or dictionary-normalized word", async () => {
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await saveOptions({ providerId: "backend", sendContext: false });
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  const page = await context.newPage();
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;

    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await page.evaluate(() => {
      const fixture = document.createElement("p");
      fixture.dataset.testid = "normalized-word-choice";
      fixture.textContent = "The scheduler can preempt an older request.";
      document.body.append(fixture);
    });

    await doubleClickWord(page, "preempt");
    await page.locator("[data-owh-lookup-trigger]").click();
    let popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    let originalButton = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    const choiceMenu = popup.locator("[data-owh-wordbook-choice-menu]");
    const dictionaryButton = choiceMenu.locator("[data-owh-wordbook-choice='dictionary']");
    await expect(originalButton).toHaveAttribute("data-owh-wordbook-choice", "original");
    await expect(choiceMenu).toBeHidden();
    const collapsedBox = await originalButton.boundingBox();

    await originalButton.hover();
    await expect(originalButton).toHaveAttribute("aria-expanded", "true");
    await expect(originalButton.locator("[data-owh-wordbook-choice-label]")).toHaveText("preempt");
    await expect(dictionaryButton).toBeVisible();
    await expect(dictionaryButton.locator("[data-owh-wordbook-choice-label]")).toHaveText("pre-empt");
    await expect(dictionaryButton.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await expect(dictionaryButton).toHaveAccessibleName("Add “pre-empt” to wordbook");
    const expandedBox = await originalButton.boundingBox();
    expect(collapsedBox).not.toBeNull();
    expect(expandedBox).not.toBeNull();
    expect(expandedBox!.width).toBeGreaterThan(collapsedBox!.width);
    expect(Math.abs(expandedBox!.x + expandedBox!.width - (collapsedBox!.x + collapsedBox!.width)))
      .toBeLessThan(2);

    const choiceMenuBox = await choiceMenu.boundingBox();
    expect(choiceMenuBox).not.toBeNull();
    const sharedLeft = Math.max(expandedBox!.x, choiceMenuBox!.x);
    const sharedRight = Math.min(
      expandedBox!.x + expandedBox!.width,
      choiceMenuBox!.x + choiceMenuBox!.width
    );
    const choiceGapTop = expandedBox!.y + expandedBox!.height;
    const choiceGapBottom = choiceMenuBox!.y;
    expect(choiceGapBottom).toBeGreaterThan(choiceGapTop);
    await page.mouse.move(
      (sharedLeft + sharedRight) / 2,
      (choiceGapTop + choiceGapBottom) / 2
    );
    await page.waitForTimeout(180);
    await expect(dictionaryButton).toBeVisible();

    await page.mouse.move(1, 1);
    await expect(choiceMenu).toBeHidden();
    await originalButton.focus();
    await expect(dictionaryButton).toBeVisible();
    await dictionaryButton.click();
    await expect(dictionaryButton.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect.poll(() => mockBackend.requests
      .filter((request) => request.path === "/api/vocabulary/log")
      .map((request) => (request.body as { word?: string }).word)
    ).toEqual(["pre-empt"]);

    await page.mouse.move(1, 1);
    await expect(choiceMenu).toBeHidden();
    await originalButton.hover();
    await expect(originalButton).toHaveAttribute("aria-expanded", "true");
    await expect(dictionaryButton).toBeVisible();
    await expect(originalButton.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await expect(dictionaryButton.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(originalButton).toHaveAccessibleName("Add “preempt” to wordbook");
    await expect(dictionaryButton).toHaveAccessibleName("Remove “pre-empt” from wordbook");

    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);

    await doubleClickWord(page, "preempt");
    await page.locator("[data-owh-lookup-trigger]").click();
    popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    originalButton = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await originalButton.hover();
    await expect(originalButton).toHaveAccessibleName("Add “preempt” to wordbook");
    await originalButton.click();
    await expect.poll(() => mockBackend.requests
      .filter((request) => request.path === "/api/vocabulary/log")
      .map((request) => (request.body as { word?: string }).word)
    ).toEqual(["pre-empt", "preempt"]);
  } finally {
    await page.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
  }
});

test("bare preformatted mailing-list prose can be added and highlighted immediately", async () => {
  await resetLocalWordbook();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  let page: Page | null = null;
  try {
    await saveOptions({ providerId: "backend", sendContext: true });
    page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await page.evaluate(() => {
      const message = document.createElement("pre");
      message.dataset.testid = "mailing-list-message";
      message.textContent = "Preamble\n--------\nThis archived proposal remains readable prose.";
      document.body.append(message);
    });

    await doubleClickWord(page, "Preamble");
    await page.locator("[data-owh-lookup-trigger]").click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await popup.locator("[data-owh-learning-action='add-learning']").click();
    await expect(
      page.locator("[data-testid='mailing-list-message'] [data-owh-canonical='preamble']")
    ).toHaveCount(1);
  } finally {
    await page?.close();
    await resetLocalWordbook();
  }
});

test("double-click lookup can add a word to unknown list and highlight it immediately", async () => {
  await resetLocalWordbook();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  try {
    await saveOptions({ providerId: "backend", sendContext: true });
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
    const addUnknown = popup.locator("[data-owh-learning-action='add-learning']");
    await expect(addUnknown).toHaveAccessibleName("Add to wordbook");
    await addUnknown.click();
    await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");
    await expect(popup).toBeVisible();
    await expect(
      popup.locator(":scope > [data-owh-popup-wordbook-toggle] [data-owh-wordbook-icon='added']")
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await page.reload();
    await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");
    await openHighlightLookup(page, page.locator("[data-owh-canonical='before']"));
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
    await saveOptions({ providerId: "backend", sendContext: true });
    const page = await context.newPage();
    await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
    await readDiagnostics(page);
    await doubleClickWord(page, "before");
    await page.locator("[data-owh-lookup-trigger]").click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    const addUnknown = popup.locator("[data-owh-learning-action='add-learning']");
    await expect(addUnknown).toHaveAccessibleName("Add to wordbook");
    await addUnknown.click();
    await expect(page.locator("[data-owh-canonical='before']")).toHaveText("before");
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

async function sendExtensionRuntimeMessage<T = unknown>(
  page: Page,
  message: Record<string, unknown>
): Promise<T> {
  return await page.evaluate(async (payload) => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        runtime: {
          sendMessage: (message: unknown) => Promise<unknown>;
        };
      };
    }).chrome;
    return extensionChrome.runtime.sendMessage(payload);
  }, message) as T;
}

function mockLlmProfile(model: string): Record<string, unknown> & { id: string } {
  return {
    id: `mock-llm-profile-${model}`,
    name: "Mock compatible LLM",
    presetId: "custom-openai",
    protocol: "openai-compatible",
    baseUrl: `${mockBackend.baseUrl}/v1`,
    endpointPath: "llm/chat/completions",
    apiKey: "llm-profile-key",
    apiKeyPlacement: "bearer",
    apiKeyRequired: true,
    apiKeyHeader: "authorization",
    apiKeyPrefix: "Bearer ",
    apiKeyQueryParam: "key",
    model,
    timeoutMs: 5000,
    temperature: 0.2,
    maxTokens: 500,
    maxTokensField: "max_tokens",
    reasoning: "none",
    customHeaders: "X-Client: LumoraLingo-E2E",
    prompt: ""
  };
}

async function saveOptions(overrides: {
  authToken?: string;
  authRefreshToken?: string;
  backendBaseUrl?: string;
  providerId?: string;
  targetLanguage?: string;
  uiLocale?: "en-US" | "zh-CN";
  explanationLocale?: "en-US" | "zh-CN";
  customHttpProviderConfig?: string;
  sendContext?: boolean;
  lookupPopupTheme?: "light" | "dark";
  siteAllowlist?: string[];
  siteBlocklist?: string[];
  enableAllSites?: boolean;
  enableLocalhostByDefault?: boolean;
  youtubeCaptionsEnabled?: boolean;
  globalAccessNeedsReconfirmation?: boolean;
  userConfirmedEnableAllSitesAt?: number;
  lookupTimeoutMs?: number;
  enabledDictionaryProviderIds?: string[];
  enabledTranslationProviderIds?: string[];
  deepLXBaseUrl?: string;
  llmEnabled?: boolean;
  inlineGlossEnabled?: boolean;
  llmProfiles?: Array<Record<string, unknown>>;
  activeLlmProfileId?: string;
}): Promise<void> {
  const providerId = overrides.providerId ?? "backend";
  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    backendBaseUrl: overrides.backendBaseUrl ?? mockBackend.apiBaseUrl,
    authToken: overrides.authToken ?? "test-token",
    authRefreshToken: overrides.authRefreshToken ?? "",
    enabledDictionaryProviderIds: overrides.enabledDictionaryProviderIds ?? [providerId],
    enabledTranslationProviderIds: overrides.enabledTranslationProviderIds ?? [],
    customHttpProviderConfig: overrides.customHttpProviderConfig ?? "",
    targetLanguage: overrides.targetLanguage ?? "zh-Hans",
    uiLocale: overrides.uiLocale ?? "en-US",
    explanationLocale: overrides.explanationLocale ?? "zh-CN",
    myMemoryEmail: "",
    googleTranslateApiKey: "",
    microsoftTranslatorApiKey: "",
    microsoftTranslatorRegion: "",
    deepLApiKey: "",
    deepLApiBaseUrl: "https://api-free.deepl.com/v2/translate",
    deepLXBaseUrl: overrides.deepLXBaseUrl ?? "http://127.0.0.1:1188",
    deepLXApiKey: "",
    llmEnabled: overrides.llmEnabled ?? false,
    inlineGlossEnabled: overrides.inlineGlossEnabled ?? false,
    inlineGlossSource: "custom",
    llmProviderType: "openai-compatible",
    llmBaseUrl: "https://api.openai.com/v1",
    llmApiKey: "",
    llmModel: "gpt-4.1-mini",
    llmPrompt: "",
    llmTimeoutMs: 5000,
    llmProfiles: overrides.llmProfiles ?? [],
    activeLlmProfileId: overrides.activeLlmProfileId ?? "",
    lookupTimeoutMs: overrides.lookupTimeoutMs ?? 5000,
    siteAllowlist: overrides.siteAllowlist ?? TEST_SITE_ALLOWLIST,
    siteBlocklist: overrides.siteBlocklist ?? [],
    diagnosticsEnabled: true,
    enableAllSites: overrides.enableAllSites ?? false,
    enableLocalhostByDefault: overrides.enableLocalhostByDefault ?? false,
    youtubeCaptionsEnabled: overrides.youtubeCaptionsEnabled ?? false,
    globalAccessNeedsReconfirmation: overrides.globalAccessNeedsReconfirmation ?? false,
    ...(overrides.userConfirmedEnableAllSitesAt === undefined
      ? {}
      : { userConfirmedEnableAllSitesAt: overrides.userConfirmedEnableAllSitesAt }),
    sendContext: overrides.sendContext ?? true,
    lookupPopupTheme: overrides.lookupPopupTheme ?? "light"
  });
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
      extensionChrome.runtime.sendMessage({ type: "OWH_CLEAR_LOOKUP_CACHE" }, (messageResponse) => {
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

async function readLookupCacheEntryCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        runtime: { lastError?: { message: string } };
        storage: {
          local: {
            get: (keys: string[], callback: (values: Record<string, unknown>) => void) => void;
          };
        };
      };
    }).chrome;
    return new Promise<number>((resolve, reject) => {
      extensionChrome.storage.local.get(["lookupCacheByWord"], (values) => {
        const error = extensionChrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        const store = values.lookupCacheByWord as { entries?: Record<string, unknown> } | undefined;
        resolve(store?.entries && typeof store.entries === "object" ? Object.keys(store.entries).length : 0);
      });
    });
  });
}

async function readStoredBoolean(page: Page, key: string): Promise<boolean | undefined> {
  return page.evaluate((storageKey) => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        storage: {
          local: {
            get: (keys: string[], callback: (values: Record<string, unknown>) => void) => void;
          };
        };
      };
    }).chrome;
    return new Promise<boolean | undefined>((resolve) => {
      extensionChrome.storage.local.get([storageKey], (values) => {
        resolve(typeof values[storageKey] === "boolean" ? values[storageKey] : undefined);
      });
    });
  }, key);
}

async function readStoredNumber(page: Page, key: string): Promise<number | undefined> {
  return page.evaluate((storageKey) => {
    const extensionChrome = (globalThis as typeof globalThis & {
      chrome: {
        storage: {
          local: {
            get: (keys: string[], callback: (values: Record<string, unknown>) => void) => void;
          };
        };
      };
    }).chrome;
    return new Promise<number | undefined>((resolve) => {
      extensionChrome.storage.local.get([storageKey], (values) => {
        resolve(typeof values[storageKey] === "number" ? values[storageKey] : undefined);
      });
    });
  }, key);
}

async function openHighlightLookup(page: Page, highlight: Locator): Promise<void> {
  const trigger = await revealHighlightLookupTrigger(page, highlight);
  await trigger.click();
}

async function revealHighlightLookupTrigger(page: Page, highlight: Locator): Promise<Locator> {
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect.poll(async () => {
    await page.mouse.move(0, 0);
    await highlight.hover();
    return trigger.isVisible();
  }).toBe(true);
  return trigger;
}

async function clickQuickMarkKnownAndReadPendingLayout(page: Page): Promise<{
  state: string | undefined;
  buttonText: string;
  buttonWidthBefore: number;
  buttonWidthAfter: number;
  iconShift: number;
}> {
  const button = page.locator("[data-owh-mark-known-trigger]");
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>("[data-owh-mark-known-trigger]");
    const icon = button?.querySelector<SVGElement>("svg");
    if (!button || !icon) {
      throw new Error("Quick Mark Known controls were not found.");
    }
    const buttonWidthBefore = button.getBoundingClientRect().width;
    const iconLeftBefore = icon.getBoundingClientRect().left;
    const state = globalThis as typeof globalThis & {
      __owhQuickMarkPendingLayout?: {
        state: string | undefined;
        buttonText: string;
        buttonWidthBefore: number;
        buttonWidthAfter: number;
        iconShift: number;
      } | null;
    };
    state.__owhQuickMarkPendingLayout = null;
    const capture = () => {
      if (button.dataset.owhState !== "saving") {
        return;
      }
      state.__owhQuickMarkPendingLayout = {
        state: button.dataset.owhState,
        buttonText: button.textContent ?? "",
        buttonWidthBefore,
        buttonWidthAfter: button.getBoundingClientRect().width,
        iconShift: icon.getBoundingClientRect().left - iconLeftBefore
      };
      observer.disconnect();
    };
    const observer = new MutationObserver(capture);
    observer.observe(button, { attributes: true, childList: true, subtree: true });
  });
  await button.click();
  await page.waitForFunction(
    () => Boolean((globalThis as typeof globalThis & { __owhQuickMarkPendingLayout?: unknown }).__owhQuickMarkPendingLayout)
  );
  return page.evaluate(() => {
    const result = (globalThis as typeof globalThis & {
      __owhQuickMarkPendingLayout?: {
        state: string | undefined;
        buttonText: string;
        buttonWidthBefore: number;
        buttonWidthAfter: number;
        iconShift: number;
      } | null;
    }).__owhQuickMarkPendingLayout;
    if (!result) {
      throw new Error("Quick Mark Known pending layout was not captured.");
    }
    return result;
  });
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
      extensionChrome.storage.local.remove([
        "importedWordList",
        "unknownWordList",
        "lookupCacheByWord",
        "pendingWordbookSyncQueueV1",
        "wordbookRevision"
      ], () => {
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
  const input = page.locator("#wordListFile");
  await expect(input).toBeEnabled();
  await input.setInputFiles({
    name,
    mimeType,
    buffer: Buffer.from(content)
  });
  await page.locator("#import-wordlist").click();
}

async function getWordListStatus(): Promise<{
  imported: null | { name: string; wordCount: number };
  unknown: { wordCount: number; phraseCount: number };
  sync: { pendingCount: number; lastErrorMessage: string | null };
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
              unknown: { wordCount: number; phraseCount: number };
              sync: { pendingCount: number; lastErrorMessage: string | null };
            }) => void
          ) => void;
        };
      };
    }).chrome;
    return new Promise<{
      ok: boolean;
      imported: null | { name: string; wordCount: number };
      unknown: { wordCount: number; phraseCount: number };
      sync: { pendingCount: number; lastErrorMessage: string | null };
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
    unknown: response.unknown,
    sync: response.sync
  };
}

async function readDownloadText(download: { path: () => Promise<string | null> }): Promise<string> {
  const path = await download.path();
  if (!path) {
    throw new Error("Download path was not available.");
  }
  return readFile(path, "utf8");
}

async function doubleTapControl(page: Page): Promise<void> {
  for (let index = 0; index < 2; index += 1) {
    await page.keyboard.down("Control");
    await page.waitForTimeout(35);
    await page.keyboard.up("Control");
    if (index === 0) {
      await page.waitForTimeout(70);
    }
  }
}

async function doubleClickWord(
  page: Page,
  word: string,
  _options: { dispatchMouseup?: boolean } = {}
): Promise<void> {
  const point = await page.evaluate((targetWord) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, noscript, textarea, input, select, option, code, #__owh_diagnostics__")) {
        continue;
      }
      const index = node.nodeValue?.indexOf(targetWord) ?? -1;
      if (index < 0) {
        continue;
      }
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + targetWord.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        continue;
      }
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      };
    }
    throw new Error(`Unable to find word: ${targetWord}`);
  }, word);
  await page.mouse.dblclick(point.x, point.y, { delay: 20 });
}

async function tripleClickWord(page: Page, word: string): Promise<void> {
  const point = await page.evaluate((targetWord) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, noscript, textarea, input, select, option, code, #__owh_diagnostics__")) {
        continue;
      }
      const index = node.nodeValue?.indexOf(targetWord) ?? -1;
      if (index < 0) {
        continue;
      }
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + targetWord.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        continue;
      }
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2
      };
    }
    throw new Error(`Unable to find word: ${targetWord}`);
  }, word);
  await page.mouse.move(point.x, point.y);
  for (let clickCount = 1; clickCount <= 3; clickCount += 1) {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
    await page.waitForTimeout(20);
  }
}

async function pointerDownOnWord(page: Page, word: string): Promise<void> {
  const point = await page.evaluate((targetWord) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, noscript, textarea, input, select, option, code, #__owh_diagnostics__")) {
        continue;
      }
      const index = node.nodeValue?.indexOf(targetWord) ?? -1;
      if (index < 0) {
        continue;
      }
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + targetWord.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        continue;
      }
      return { x: rect.left + 1, y: rect.top + 1 };
    }
    throw new Error(`Unable to find word: ${targetWord}`);
  }, word);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
}

async function selectParagraphText(page: Page, selector: string): Promise<void> {
  await selectParagraphTextWithoutMouseup(page, selector);
  await dispatchSelectionMouseup(page, selector);
}

async function ctrlDragSelectElement(page: Page, selector: string): Promise<void> {
  const geometry = await page.evaluate((targetSelector) => {
    const target = document.querySelector(targetSelector);
    if (!target) {
      throw new Error(`Unable to find selector: ${targetSelector}`);
    }
    const range = document.createRange();
    range.selectNodeContents(target);
    const rect = range.getBoundingClientRect();
    return {
      start: { x: rect.left + 2, y: rect.top + rect.height / 2 },
      end: { x: rect.right - 2, y: rect.top + rect.height / 2 }
    };
  }, selector);
  await page.keyboard.down("Control");
  try {
    await page.mouse.move(geometry.start.x, geometry.start.y);
    await page.mouse.down();
    await page.mouse.move(geometry.end.x, geometry.end.y, { steps: 6 });
    await page.evaluate((targetSelector) => {
      const target = document.querySelector(targetSelector);
      if (!target) {
        throw new Error(`Unable to find selector: ${targetSelector}`);
      }
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }, selector);
    await page.mouse.up();
  } finally {
    await page.keyboard.up("Control");
  }
}

async function doubleClickDragSelection(
  page: Page,
  selector: string,
  direction: "forward" | "backward"
): Promise<{ x: number; y: number }> {
  const geometry = await page.evaluate(({ targetSelector, selectionDirection }) => {
    const target = document.querySelector(targetSelector);
    if (!target) {
      throw new Error(`Unable to find selector: ${targetSelector}`);
    }
    const plainRects: DOMRect[] = [];
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue?.trim() || node.parentElement?.closest(".owh-highlight")) {
        continue;
      }
      const textRange = document.createRange();
      textRange.selectNodeContents(node);
      plainRects.push(...Array.from(textRange.getClientRects()));
    }
    const first = plainRects[0];
    const last = plainRects[plainRects.length - 1];
    if (!first || !last) {
      throw new Error(`Unable to find plain-text drag endpoints: ${targetSelector}`);
    }
    const firstInset = Math.min(8, Math.max(2, first.width / 2));
    const lastInset = Math.min(8, Math.max(2, last.width / 2));
    const start = selectionDirection === "backward"
      ? { x: last.right - lastInset, y: last.bottom - 2 }
      : { x: first.left + firstInset, y: first.bottom - 2 };
    const endpoint = {
      x: selectionDirection === "backward" ? first.left + firstInset : last.left + lastInset,
      y: selectionDirection === "backward" ? first.bottom - 2 : last.bottom - 2
    };
    return { start, endpoint };
  }, { targetSelector: selector, selectionDirection: direction });
  await page.mouse.move(geometry.start.x, geometry.start.y);
  await page.mouse.dblclick(geometry.start.x, geometry.start.y, { delay: 20 });
  await page.mouse.down();
  await page.mouse.move(geometry.endpoint.x, geometry.endpoint.y);
  await page.mouse.up();
  await page.mouse.down();
  await page.evaluate(({ targetSelector, selectionDirection }) => {
    const target = document.querySelector(targetSelector);
    if (!target) {
      throw new Error(`Unable to find selector: ${targetSelector}`);
    }
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    if (selectionDirection === "backward") {
      selection?.collapse(range.endContainer, range.endOffset);
      selection?.extend(range.startContainer, range.startOffset);
    } else {
      selection?.addRange(range);
    }
  }, { targetSelector: selector, selectionDirection: direction });
  await page.mouse.up();
  return geometry.endpoint;
}

async function selectMultilineFixtureText(page: Page): Promise<{ x: number; y: number }> {
  const geometry = await page.evaluate(() => {
    const fixture = document.createElement("p");
    fixture.id = "owh-selection-anchor-fixture";
    fixture.textContent =
      "OCRmyPDF is a Python application and library that adds text layers to images in PDFs, making scanned image PDFs searchable.";
    fixture.style.width = "420px";
    fixture.style.font = "24px/1.4 Arial, sans-serif";
    fixture.style.margin = "40px 0 0 64px";
    document.body.append(fixture);

    const range = document.createRange();
    range.selectNodeContents(fixture);
    const rects = range.getClientRects();
    const first = rects[0] ?? range.getBoundingClientRect();
    const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
    return {
      start: { x: first.left + 2, y: first.bottom - 2 },
      endpoint: { x: last.left + 2, y: last.bottom - 2 }
    };
  });
  await page.mouse.move(geometry.start.x, geometry.start.y);
  await page.mouse.down();
  await page.mouse.move(geometry.endpoint.x, geometry.endpoint.y, { steps: 6 });
  await page.evaluate(() => {
    const fixture = document.getElementById("owh-selection-anchor-fixture");
    if (!fixture) {
      throw new Error("Selection anchor fixture is unavailable.");
    }
    const range = document.createRange();
    range.selectNodeContents(fixture);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.mouse.up();
  return geometry.endpoint;
}

async function selectParagraphTextWithoutMouseup(page: Page, selector: string): Promise<void> {
  const endpoint = await page.evaluate((targetSelector) => {
    const target = document.querySelector(targetSelector);
    if (!target) {
      throw new Error(`Unable to find selector: ${targetSelector}`);
    }
    const range = document.createRange();
    range.selectNodeContents(target);
    const rects = range.getClientRects();
    const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    return { x: rect.right - 1, y: rect.bottom - 1 };
  }, selector);
  await page.mouse.move(endpoint.x, endpoint.y);
  await page.mouse.down();
  await page.evaluate((targetSelector) => {
    const target = document.querySelector(targetSelector);
    if (!target) {
      throw new Error(`Unable to find selector: ${targetSelector}`);
    }
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, selector);
}

async function dispatchSelectionMouseup(page: Page, selector: string): Promise<void> {
  await page.evaluate((targetSelector) => {
    const target = document.querySelector(targetSelector);
    const selection = window.getSelection();
    if (!target || !selection || selection.rangeCount === 0) {
      throw new Error(`Unable to find active selection for selector: ${targetSelector}`);
    }
  }, selector);
  await page.mouse.up();
}

async function expectNoBackendRequests(path: string): Promise<void> {
  const logResponse = await fetch(`${mockBackend.baseUrl}/__requests`);
  const log = (await logResponse.json()) as { requests: Array<{ path: string }> };
  expect(log.requests.filter((request) => request.path === path)).toHaveLength(0);
}

async function expectNestedIdleDiagnostics(page: Page): Promise<Diagnostics> {
  const node = page.locator("#__owh_diagnostics__");
  await node.waitFor({ state: "attached", timeout: 5000 });
  await expect.poll(async () => {
    const raw = await node.textContent();
    if (!raw) {
      return false;
    }
    const diagnostics = JSON.parse(raw) as Diagnostics;
    return diagnostics.youtubeCaptions.activation.siteEnabled === false &&
      diagnostics.youtubeCaptions.activation.effectiveSourceDesired === false &&
      diagnostics.youtubeCaptions.source.health === "idle";
  }).toBe(true);
  const diagnostics = JSON.parse((await node.textContent())!) as Diagnostics;
  expect(diagnostics.errors).toEqual([]);
  expect(diagnostics.correctness.actual).toBe(0);
  expect(diagnostics.youtubeCaptions.activation).toMatchObject({
    activationKind: "none",
    siteEnabled: false,
    effectiveSourceDesired: false
  });
  expect(diagnostics.youtubeCaptions.source).toMatchObject({
    adapterId: null,
    rendererId: null,
    health: "idle",
    sourceSessionId: null
  });
  expect(diagnostics.youtubeCaptions.overlay).toEqual({
    logicalHandleCount: 0,
    visualRectCount: 0,
    hitboxCount: 0
  });
  return diagnostics;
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
