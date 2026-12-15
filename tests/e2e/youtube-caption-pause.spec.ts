import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import {
  readDiagnostics,
  waitForCleanDiagnosticsCount
} from "../../packages/test-harness/src/diagnostics.js";
import {
  getExtensionId,
  launchExtensionContext,
  setExtensionStorage
} from "../../packages/test-harness/src/extension.js";

let benchSite: StartedBenchSite;
let mockBackend: StartedMockBackend;
let context: BrowserContext;

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  mockBackend = await startMockBackend({ port: 0 });
  context = (await launchExtensionContext()).context;
});

test.beforeEach(async () => {
  await enableYouTubeFixture();
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
  await mockBackend?.close();
});

test("caption language changes invalidate overlays even when the same subtitle text stays on screen", async () => {
  const page = await openYouTubeFixture();
  const hits = page.locator("[data-owh-interaction-target='caption-highlight']");
  await expect(hits).toHaveCount(2);
  const caption = page.locator(".caption-window").first();
  await caption.evaluate((node) => node.setAttribute("lang", "es"));
  await expect(hits).toHaveCount(0);
  await page.evaluate(() => { document.documentElement.lang = "es"; });
  await caption.evaluate((node) => node.setAttribute("lang", "en-US"));
  await expect(hits).toHaveCount(2);
  expect(lookupRequestCount()).toBe(0);
  await page.close();
});

test("caption hover pauses after intent without lookup and popup-open holds until close", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  const hitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up resilient']"
  );
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  const beforeIntent = await readDiagnostics(page);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  expect(beforeIntent.youtubeCaptions.playback.leaseState).toBe("IDLE");
  await hitbox.hover();
  expect(lookupRequestCount()).toBe(0);

  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("HELD_OWNED");
  const paused = await readDiagnostics(page);
  expect(paused.youtubeCaptions.playback.owned).toBe(true);
  expect(paused.youtubeCaptions.metrics.pauseIntentSampleCount).toBeGreaterThanOrEqual(1);
  expect(paused.youtubeCaptions.metrics.pauseEventSampleCount).toBeGreaterThanOrEqual(1);
  expect(lookupRequestCount()).toBe(0);

  await activateCaptionTarget(page, hitbox);
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await page.mouse.move(1, 1);
  await expect(page.locator("[data-owh-quick-actions]")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  const heldByPopup = await readDiagnostics(page);
  expect(heldByPopup.youtubeCaptions.playback.holdReasons).toContain("popup-open");
  expect(heldByPopup.youtubeCaptions.playback.owned).toBe(true);
  expect(lookupRequestCount()).toBe(1);

  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");

  await hitbox.hover();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await activateCaptionTarget(page, hitbox);
  await expect(popup).toHaveAttribute("data-state", "success");
  const contextHitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up context']"
  );
  await activateCaptionTarget(page, contextHitbox);
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toContainText("mock definition for context");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.locator("#fixture-playback-target").focus();

  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");
  await page.close();
});

for (const portalMode of ["document", "scaled-fullscreen"] as const) {
  test(`whole subtitle block pauses over blank space without selecting a word in ${portalMode}`, async () => {
    const page = await openYouTubeFixture();
    try {
      const video = page.locator("#fixture-video");
      await page.locator("#ragged-caption").click();
      await waitForCleanDiagnosticsCount(page, 1);
      if (portalMode === "scaled-fullscreen") {
        await page.locator("#movie_player").evaluate(async (element) => {
          const player = element as HTMLElement;
          await player.requestFullscreen();
          player.style.transform = "scale(0.85)";
          player.style.transformOrigin = "top left";
        });
        await expect(page.locator("[data-owh-caption-portal]")).toHaveAttribute(
          "data-owh-caption-portal", "fullscreen"
        );
      }
      await page.mouse.move(1, 1);
      await ensurePlaying(page);

      const blankPoints = await page.evaluate(() => {
        const caption = document.querySelector(".caption-window")!;
        const segment = document.querySelector("[data-caption-segment-id='seg-ragged-b']")!;
        const range = document.createRange();
        range.selectNodeContents(segment);
        const textRect = range.getBoundingClientRect();
        const captionRect = caption.getBoundingClientRect();
        if (captionRect.right - textRect.right < 60) {
          throw new Error("The ragged caption must leave a clear empty area beside its second line.");
        }
        const y = (textRect.top + textRect.bottom) / 2;
        return {
          inside: [
            { x: (textRect.right + captionRect.right) / 2, y },
            { x: captionRect.right - 4, y }
          ],
          outside: { x: (textRect.left + textRect.right) / 2, y: captionRect.bottom + 12 }
        };
      });
      // The complete caption rectangle is a pause target, but blank space must
      // not be converted into a nearby word's highlight or lookup selection.
      for (const point of blankPoints.inside) {
        await page.mouse.move(point.x, point.y);
        await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
        await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
          .toBe("HELD_OWNED");
        expect(await page.evaluate(() => CSS.highlights?.get("owh-caption-hover")?.size ?? 0)).toBe(0);
        await expect(page.locator("[data-owh-quick-actions], [data-owh-popup]")).toHaveCount(0);
        await expect(page.locator("[data-owh-caption-history-window]")).toBeVisible();
      }
      await page.mouse.move(blankPoints.outside.x, blankPoints.outside.y);
      await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
      await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
        .toBe("IDLE");
      expect(lookupRequestCount()).toBe(0);

      // Moving from a word into blank space in the same block must keep the
      // pause. Only leaving the entire block releases this hover-only hold.
      for (const word of ["ordinary", "resilient"]) {
        await page.getByRole("button", { name: `Look up ${word}`, exact: true }).hover();
        await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
        expect(await page.evaluate(() => CSS.highlights?.get("owh-caption-hover")?.size ?? 0)).toBeGreaterThan(0);
        await page.mouse.move(blankPoints.inside[0].x, blankPoints.inside[0].y);
        await page.waitForTimeout(300);
        expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
        expect((await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("HELD_OWNED");
        expect(await page.evaluate(() => CSS.highlights?.get("owh-caption-hover")?.size ?? 0)).toBe(0);
        await page.mouse.move(blankPoints.outside.x, blankPoints.outside.y);
        await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
      }

      await page.mouse.move(blankPoints.inside[0].x, blankPoints.inside[0].y);
      await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
      const surfaceEpoch = Number((await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch ?? 0);
      await page.locator("#rebuild-caption").evaluate((element) => (element as HTMLButtonElement).click());
      await expect.poll(async () => Number((await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch ?? 0))
        .toBeGreaterThan(surfaceEpoch);
      await page.waitForTimeout(300);
      expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
      await page.locator("#hide-caption").evaluate((element) => (element as HTMLButtonElement).click());
      await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
      await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
        .toBe("IDLE");
      expect(lookupRequestCount()).toBe(0);
    } finally {
      await page.close();
    }
  });
}

test("mouse outside-dismiss resumes a caption lookup without the leave grace", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  await page.locator("[data-owh-lookup-trigger]").click();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);

  await page.evaluate(() => {
    const media = document.querySelector<HTMLVideoElement>("#fixture-video");
    if (!media) {
      throw new Error("The fixture video is unavailable.");
    }
    const probe = { pointerDownAt: 0, playAt: 0, playCount: 0, nativeClickCount: 0 };
    (window as Window & { __owhOutsideDismissProbe?: typeof probe }).__owhOutsideDismissProbe = probe;
    window.addEventListener("pointerdown", () => {
      probe.pointerDownAt = performance.now();
    }, { capture: true, once: true });
    media.addEventListener("play", () => {
      probe.playAt = performance.now();
      probe.playCount += 1;
    });
    // Reproduce the host player's click-to-toggle behavior. Dismissing the
    // popup must consume this gesture instead of pausing the resumed video.
    document.getElementById("movie_player")!.addEventListener("click", () => {
      probe.nativeClickCount += 1;
      if (media.paused) void media.play();
      else media.pause();
    });
  });
  const player = page.locator("#movie_player");
  const playerBox = await player.boundingBox();
  expect(playerBox).not.toBeNull();
  await page.mouse.click(playerBox!.x + 8, playerBox!.y + 8);

  await expect(popup).toHaveCount(0);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
    .toBe("IDLE");
  const probe = await page.evaluate(() => (window as Window & {
    __owhOutsideDismissProbe?: {
      pointerDownAt: number; playAt: number; playCount: number; nativeClickCount: number;
    };
  }).__owhOutsideDismissProbe!);
  expect(probe.pointerDownAt).toBeGreaterThan(0);
  expect(probe.playAt).toBeGreaterThanOrEqual(probe.pointerDownAt);
  expect(probe.playAt - probe.pointerDownAt).toBeLessThan(150);
  expect(probe.playCount).toBe(1);
  expect(probe.nativeClickCount).toBe(0);
  await page.close();
});

test("caption hover reveals one dimmed previous sentence and sends it as lookup context", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);

  await page.locator("#next-caption").click();
  await expect.poll(async () => Number(
    (await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0
  )).toBeGreaterThan(initialRevision);

  const currentWord = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up studies']"
  );
  await currentWord.hover();

  const historyWindow = page.locator("[data-owh-caption-history-window]");
  await expect(historyWindow).toBeVisible();
  await expect(historyWindow).toHaveAttribute("data-owh-caption-history-state", "previous");
  await expect(historyWindow).toContainText("The resilient context starts here.");
  await expect(historyWindow.locator("[data-owh-caption-history-line]")).toHaveCSS(
    "color",
    "rgba(255, 255, 255, 0.68)"
  );

  const previousWord = historyWindow.getByRole("button", {
    name: "Look up resilient from previous caption",
    exact: true
  });
  await expect(previousWord).toHaveAttribute("data-owh-caption-history-highlighted", "true");
  await expect(previousWord).toHaveAttribute(
    "data-owh-interaction-target",
    "caption-history-highlight"
  );
  await expect(previousWord).toHaveCSS("color", "rgba(253, 224, 71, 0.78)");
  await expect(historyWindow.getByRole("button", {
    name: "Look up The from previous caption",
    exact: true
  })).toHaveAttribute("data-owh-caption-history-highlighted", "false");
  await previousWord.click();
  const lookupTrigger = page.locator("[data-owh-lookup-trigger]");
  await expect(lookupTrigger).toHaveAttribute("aria-label", "Look up resilient");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);

  const previousWordBox = await previousWord.boundingBox();
  const lookupTriggerBox = await lookupTrigger.boundingBox();
  expect(previousWordBox).not.toBeNull();
  expect(lookupTriggerBox).not.toBeNull();
  expect(lookupTriggerBox!.y).toBeLessThan(previousWordBox!.y);
  await page.mouse.move(
    lookupTriggerBox!.x + lookupTriggerBox!.width / 2,
    lookupTriggerBox!.y + lookupTriggerBox!.height / 2,
    { steps: 8 }
  );
  await page.waitForTimeout(250);
  await expect(historyWindow).toBeVisible();
  await expect(historyWindow).toContainText("The resilient context starts here.");

  await lookupTrigger.click();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toHaveAttribute("data-owh-glass-tone", "light");
  await expect(popup).toHaveCSS("background-color", "rgba(236, 238, 240, 0.76)");
  await page.mouse.move(1, 1);
  await page.waitForTimeout(250);
  await expect(historyWindow).toBeVisible();
  await expect(historyWindow).toContainText("The resilient context starts here.");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  expect(lookupRequestCount()).toBe(1);
  expect(
    mockBackend.requests.find((request) => request.path === "/v1/lookup")?.body
  ).toMatchObject({
    word: "resilient",
    sentence: "The resilient context starts here.\nThe next caption studies art\nand ran context."
  });

  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(historyWindow).toBeHidden();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await page.close();
});

test("caption history count saves in options and updates the open video without a reload", async () => {
  const page = await openYouTubeFixture();
  const optionsPage = await context.newPage();
  try {
    const extensionId = await getExtensionId(context);
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html#section-sites`);
    const countInput = optionsPage.getByLabel("Previous captions shown on hover", { exact: true });
    await expect(countInput).toHaveValue("2");

    const saveCount = async (count: number) => {
      await countInput.fill(String(count));
      await countInput.press("Tab");
      await expect.poll(() => optionsPage.evaluate(
        "chrome.storage.local.get('youtubeCaptionHistoryCount').then(values => values.youtubeCaptionHistoryCount)"
      )).toBe(count);
    };
    await saveCount(3);
    await page.bringToFront();
    await page.locator("#next-caption").click();
    await waitForCleanDiagnosticsCount(page, 4);
    await page.locator("#ragged-caption").click();
    await waitForCleanDiagnosticsCount(page, 1);
    await page.locator("#initial-caption").click();
    await waitForCleanDiagnosticsCount(page, 2);
    await page.getByRole("button", { name: "Look up resilient", exact: true }).hover();
    const history = page.locator("[data-owh-caption-history-window]");
    const historyLines = history.locator("[data-owh-caption-history-line]");
    await expect(history).toBeVisible();
    await expect(historyLines).toHaveText([
      "The resilient context starts here.",
      "The next caption studies art\nand ran context.",
      "The resilient caption has more words\nHover ordinary words"
    ]);

    await optionsPage.bringToFront();
    await saveCount(1);
    await page.bringToFront();
    await page.getByRole("button", { name: "Look up resilient", exact: true }).hover();
    await expect(historyLines).toHaveText([
      "The resilient caption has more words\nHover ordinary words"
    ]);

    await optionsPage.bringToFront();
    await saveCount(0);
    await optionsPage.reload();
    await expect(countInput).toHaveValue("0");
    const dictionaryIds = await optionsPage.evaluate(
      "chrome.storage.local.get('enabledDictionaryProviderIds').then(values => values.enabledDictionaryProviderIds)"
    );
    expect(dictionaryIds).toEqual(["backend"]);
    await page.bringToFront();
    await page.getByRole("button", { name: "Look up resilient", exact: true }).hover();
    await expect(history).toBeHidden();
    await page.mouse.move(1, 1);
    await page.locator("#next-caption").click();
    await waitForCleanDiagnosticsCount(page, 4);
    await page.getByRole("button", { name: "Look up context", exact: true }).hover();
    await expect(history).toBeHidden();
  } finally {
    await optionsPage.close();
    await page.close();
  }
});

for (const portalMode of ["document", "scaled-fullscreen"] as const) {
  test(`history card keeps two previous captions paused over its label and blank space in ${portalMode}`, async () => {
    const page = await openYouTubeFixture();
    try {
      const video = page.locator("#fixture-video");
      await page.locator("#next-caption").click();
      await waitForCleanDiagnosticsCount(page, 4);
      await page.locator("#ragged-caption").click();
      await waitForCleanDiagnosticsCount(page, 1);
      if (portalMode === "scaled-fullscreen") {
        await page.locator("#movie_player").evaluate(async (element) => {
          const player = element as HTMLElement;
          await player.requestFullscreen();
          player.style.transform = "scale(0.85)";
          player.style.transformOrigin = "top left";
        });
        await expect(page.locator("[data-owh-caption-portal]")).toHaveAttribute(
          "data-owh-caption-portal", "fullscreen"
        );
      }
      await ensurePlaying(page);
      await page.getByRole("button", { name: "Look up resilient", exact: true }).hover();
      await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);

      const history = page.locator("[data-owh-caption-history-window]");
      const historyLines = history.locator("[data-owh-caption-history-line]");
      await expect(historyLines).toHaveText([
        "The resilient context starts here.",
        "The next caption studies art\nand ran context."
      ]);
      await page.evaluate(() => {
        const probe = { playCount: 0 };
        (window as Window & { __owhHistoryHoverProbe?: typeof probe }).__owhHistoryHoverProbe = probe;
        document.querySelector("#fixture-video")!.addEventListener("play", () => {
          probe.playCount += 1;
        });
      });

      // Both generations remain lookup targets, and crossing their surrounding
      // label, padding or row gap must never release the owned pause.
      for (const word of ["resilient", "studies"]) {
        await history.getByRole("button", {
          name: `Look up ${word} from previous caption`, exact: true
        }).hover();
        await page.waitForTimeout(250);
        expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
      }
      const blankPoints = await history.evaluate((panel) => {
        const rect = panel.getBoundingClientRect();
        const label = panel.querySelector("[data-owh-caption-history-label]")!.getBoundingClientRect();
        const rows = panel.querySelectorAll("[data-owh-caption-history-line]");
        const first = rows[0].getBoundingClientRect();
        const second = rows[1].getBoundingClientRect();
        return [
          { x: label.left + label.width / 2, y: label.top + label.height / 2 },
          { x: rect.left + 4, y: rect.top + 4 },
          { x: rect.right - 4, y: rect.bottom - 4 },
          { x: rect.left + rect.width / 2, y: (first.bottom + second.top) / 2 }
        ];
      });
      for (const point of blankPoints) {
        await page.mouse.move(point.x, point.y, { steps: 8 });
        await page.waitForTimeout(250);
        expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
        expect((await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("HELD_OWNED");
        expect(await page.evaluate(() => CSS.highlights?.get("owh-caption-hover")?.size ?? 0)).toBe(0);
        await expect(history).toBeVisible();
      }
      expect(await page.evaluate(() => (window as Window & {
        __owhHistoryHoverProbe?: { playCount: number };
      }).__owhHistoryHoverProbe!.playCount)).toBe(0);
      expect(lookupRequestCount()).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`caption-history-two-${portalMode}.png`) });

      // Use distinct terms so the shared extension cache cannot hide either
      // mode's request from the backend payload assertion.
      const lookupWord = portalMode === "document" ? "resilient" : "context";
      await historyLines.first().getByRole("button", {
        name: `Look up ${lookupWord} from previous caption`, exact: true
      }).click();
      await page.locator("[data-owh-lookup-trigger]").click();
      await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
      expect(mockBackend.requests.find((request) => request.path === "/v1/lookup")?.body).toMatchObject({
        word: lookupWord,
        sentence: "The resilient context starts here.\nThe next caption studies art\nand ran context.\nThe resilient caption has more words\nHover ordinary words"
      });
      await page.mouse.move(1, 1);
      await page.keyboard.press("Escape");
      await expect(history).toBeHidden();
      await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);

      // A third transition evicts the oldest cue. Rebuilding an unchanged cue
      // keeps the same two entries instead of consuming another history slot.
      await page.locator("#initial-caption").evaluate((element) => (element as HTMLButtonElement).click());
      await waitForCleanDiagnosticsCount(page, 2);
      await page.locator("#rebuild-caption").evaluate((element) => (element as HTMLButtonElement).click());
      await waitForCleanDiagnosticsCount(page, 2);
      await page.getByRole("button", { name: "Look up resilient", exact: true }).hover();
      await expect(historyLines).toHaveText([
        "The next caption studies art\nand ran context.",
        "The resilient caption has more words\nHover ordinary words"
      ]);
      await page.mouse.move(1, 1);
      await expect(history).toBeHidden();
      await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
      await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
        .toBe("IDLE");
    } finally {
      await page.close();
    }
  });
}

for (const portalMode of ["document", "scaled-fullscreen"] as const) {
  for (const hoverSource of ["current", "previous"] as const) {
    test(`caption positions stay under a stationary ${hoverSource} pointer when controls hide in ${portalMode}`, async () => {
      const page = await openYouTubeFixture();
      try {
        if (portalMode === "scaled-fullscreen") {
          await page.locator("#movie_player").evaluate(async (element) => {
            const player = element as HTMLElement;
            await player.requestFullscreen();
            player.style.transform = "scale(0.85)";
            player.style.transformOrigin = "top left";
          });
          await expect(page.locator("[data-owh-caption-portal]")).toHaveAttribute(
            "data-owh-caption-portal", "fullscreen"
          );
        }
        await page.locator("#next-caption").evaluate((element) => (element as HTMLButtonElement).click());
        await waitForCleanDiagnosticsCount(page, 4);
        await installAutoHidingControls(page);
        await ensurePlaying(page);
        const currentWord = page.getByRole("button", { name: "Look up studies", exact: true });
        await currentWord.hover();
        const history = page.locator("[data-owh-caption-history-window]");
        await expect(history).toBeVisible();
        const target = hoverSource === "current" ? currentWord : history.getByRole("button", {
          name: "Look up resilient from previous caption", exact: true
        });
        const targetBox = (await target.boundingBox())!;
        const pointer = { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height / 2 };
        await page.mouse.move(pointer.x, pointer.y);
        await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
          .toBe("HELD_OWNED");
        const source = page.locator(".captions-text");
        const nativeBox = (await source.boundingBox())!;
        const currentBox = (await currentWord.boundingBox())!;
        const historyBox = (await history.boundingBox())!;
        const originalMarkup = await source.innerHTML();
        const expectedLabel = await target.getAttribute("aria-label");

        // No further mouse movement or retrying hover: the controls timer alone
        // changes native class/inline layout, as in the reported recording.
        const samples = await hideControlsUnderStationaryPointer(page, pointer);
        await expect(page.locator(".ytp-chrome-bottom")).toHaveCSS("opacity", "0");
        for (const sample of samples) {
          expect(Math.abs(sample.captionTop - nativeBox.y)).toBeLessThan(1);
          expect(Math.abs(sample.historyTop - historyBox.y)).toBeLessThan(1);
          expect(sample.hoveredLabel).toBe(expectedLabel);
        }
        expect((await currentWord.boundingBox())!.y).toBeCloseTo(currentBox.y, 0);
        expect(await source.innerHTML()).toBe(originalMarkup);
        await page.screenshot({ path: test.info().outputPath(`caption-position-${hoverSource}-${portalMode}.png`) });

        await page.mouse.move(1, 1);
        await expectCaptionPositionHeld(page, false);
        await expect(page.locator("[data-owh-caption-position-held]")).toHaveCount(0);
        await expect(history).toBeHidden();
        await expect.poll(async () => (await source.boundingBox())!.y - nativeBox.y).toBeGreaterThan(40);
        const shift = (await source.boundingBox())!.y - nativeBox.y;
        expect((await currentWord.boundingBox())!.y - currentBox.y).toBeCloseTo(shift, 0);
        await expect(page.locator("#caption-layer")).toHaveCSS("bottom", "20px");
        expect(await source.innerHTML()).toBe(originalMarkup);
      } finally {
        await page.close();
      }
    });
  }
}

test("caption position remains held through the lookup toolbar and popup until dismissal", async () => {
  const page = await openYouTubeFixture();
  try {
    await installAutoHidingControls(page);
    const source = page.locator(".captions-text");
    await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
    const originalTop = (await source.boundingBox())!.y;
    const trigger = page.locator("[data-owh-lookup-trigger]");
    await trigger.hover();
    const triggerBox = (await trigger.boundingBox())!;
    await hideControlsUnderStationaryPointer(page, {
      x: triggerBox.x + triggerBox.width / 2, y: triggerBox.y + triggerBox.height / 2
    });
    expect((await source.boundingBox())!.y).toBeCloseTo(originalTop, 0);
    await trigger.click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    await page.mouse.move(1, 1);
    await expectCaptionPositionHeld(page, true);
    expect((await source.boundingBox())!.y).toBeCloseTo(originalTop, 0);
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expectCaptionPositionHeld(page, false);
    await expect.poll(async () => (await source.boundingBox())!.y - originalTop).toBeGreaterThan(40);
  } finally {
    await page.close();
  }
});

test("caption position recalibrates for fullscreen and viewport changes during selection", async () => {
  const page = await openYouTubeFixture();
  try {
    await installAutoHidingControls(page);
    await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
    await hideControlsUnderStationaryPointer(page, { x: 1, y: 1 });
    await expect(page.locator("#caption-layer")).toHaveCSS("bottom", "80px");
    await page.locator("#movie_player").evaluate(async (element) => (element as HTMLElement).requestFullscreen());
    await expect(page.locator("[data-owh-caption-portal]")).toHaveAttribute("data-owh-caption-portal", "fullscreen");
    await expect(page.locator("#caption-layer")).toHaveCSS("bottom", "20px");
    await expectCaptionPositionHeld(page, true);
    await page.setViewportSize({ width: 900, height: 650 });
    await expect(page.locator("#caption-layer")).toHaveCSS("bottom", "20px");
    await expectCaptionPositionHeld(page, true);
    await expect.poll(async () => {
      const sourceBox = (await page.locator(".ytp-caption-segment").first().boundingBox())!;
      const hitbox = (await page.locator("[data-owh-interaction-target='caption-highlight'][aria-label='Look up resilient']").boundingBox())!;
      return hitbox.y <= sourceBox.y && hitbox.y + hitbox.height >= sourceBox.y + sourceBox.height;
    }).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    await expect(page.locator("[data-owh-caption-portal]")).toHaveAttribute("data-owh-caption-portal", "document");
    await expect(page.locator("#caption-layer")).toHaveCSS("bottom", "20px");
    await page.keyboard.press("Escape");
    await page.mouse.move(1, 1);
    await expectCaptionPositionHeld(page, false);
  } finally {
    await page.close();
  }
});

test("automatic rollup history retires a completed line instead of echoing the growing frame", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);

  const setRollupCaption = async (lines: string[]) => {
    const previousRevision = Number(
      (await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0
    );
    await page.evaluate((captionLines) => {
      const layer = document.getElementById("caption-layer");
      if (!layer) {
        throw new Error("The caption layer fixture is unavailable.");
      }
      const captionWindow = document.createElement("div");
      captionWindow.id = "caption-window-rollup-history";
      captionWindow.className =
        "caption-window ytp-caption-window-bottom ytp-caption-window-rollup";
      const captions = document.createElement("span");
      captions.className = "captions-text";
      for (const text of captionLines) {
        const visualLine = document.createElement("span");
        visualLine.className = "caption-visual-line";
        const segment = document.createElement("span");
        segment.className = "ytp-caption-segment";
        segment.textContent = text;
        visualLine.append(segment);
        captions.append(visualLine);
      }
      captionWindow.append(captions);
      layer.replaceChildren(captionWindow);
    }, lines);
    await expect.poll(async () => Number(
      (await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0
    )).toBeGreaterThan(previousRevision);
  };

  await setRollupCaption([
    "An earlier completed line.",
    "The current automatic caption"
  ]);
  await setRollupCaption([
    "An earlier completed line.",
    "The current automatic caption",
    "keeps"
  ]);
  await setRollupCaption([
    "The current automatic caption",
    "keeps growing now"
  ]);

  await page.getByRole("button", { name: "Look up now", exact: true }).hover();
  const historyWindow = page.locator("[data-owh-caption-history-window]");
  await expect(historyWindow).toBeVisible();
  await expect(historyWindow.locator("[data-owh-caption-history-line]")).toHaveText([
    "The resilient context starts here.",
    "An earlier completed line."
  ]);
  await expect(historyWindow).not.toContainText("The current automatic caption");

  await page.mouse.move(1, 1);
  await expect(historyWindow).toBeHidden();
  await expect.poll(() => page.locator("#fixture-video").evaluate(
    (element) => (element as HTMLVideoElement).paused
  )).toBe(false);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
    .toBe("IDLE");
  await page.close();
});

test("the last flashed caption can be recovered by hovering its former screen area", async () => {
  const page = await openYouTubeFixture();
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segments = Array.from(document.querySelectorAll<HTMLElement>("[data-caption-segment-id]"));
    if (segments.length < 2) {
      throw new Error("The initial caption fixture is unavailable.");
    }
    segments[0].textContent = "The flashbackproof ";
    segments[1].textContent = "context starts here.";
  });
  await expect.poll(async () => Number(
    (await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0
  )).toBeGreaterThan(initialRevision);
  const captionRect = await page.locator(".caption-window").boundingBox();
  expect(captionRect).not.toBeNull();

  await page.locator("#hide-caption").click();
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.segmentId).toBeNull();
  await page.mouse.move(1, 1);
  await page.mouse.move(
    captionRect!.x + captionRect!.width / 2,
    captionRect!.y + captionRect!.height / 2
  );

  const historyWindow = page.locator("[data-owh-caption-history-window]");
  await expect(historyWindow).toBeVisible();
  await expect(historyWindow).toHaveAttribute("data-owh-caption-history-state", "retained");
  await expect(historyWindow).toContainText("The flashbackproof context starts here.");

  await historyWindow.getByRole("button", {
    name: "Look up flashbackproof from previous caption",
    exact: true
  }).click();
  await expect(page.locator("[data-owh-lookup-trigger]")).toHaveAttribute(
    "aria-label",
    "Look up flashbackproof"
  );
  await page.locator("[data-owh-lookup-trigger]").click();
  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(
    mockBackend.requests.find((request) => request.path === "/v1/lookup")?.body
  ).toMatchObject({
    word: "flashbackproof",
    sentence: "The resilient context starts here.\nThe flashbackproof context starts here."
  });
  await page.close();
});

test("turning native captions off clears the retained hover history", async () => {
  const page = await openYouTubeFixture();
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);

  await page.locator("#next-caption").click();
  await expect.poll(async () => Number(
    (await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0
  )).toBeGreaterThan(initialRevision);

  const currentWord = page.getByRole("button", { name: "Look up studies", exact: true });
  await currentWord.hover();
  const historyWindow = page.locator("[data-owh-caption-history-window]");
  await expect(historyWindow).toBeVisible();
  await expect(historyWindow).toContainText("The resilient context starts here.");
  const captionRect = await page.locator(".caption-window").boundingBox();
  expect(captionRect).not.toBeNull();

  const subtitlesToggle = page.locator("#fixture-subtitles-toggle");
  await subtitlesToggle.click();
  await expect(subtitlesToggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.segmentId)
    .toBeNull();
  await expect(historyWindow).toBeHidden();

  await page.mouse.move(1, 1);
  await page.mouse.move(
    captionRect!.x + captionRect!.width / 2,
    captionRect!.y + captionRect!.height / 2
  );
  await page.waitForTimeout(250);
  await expect(historyWindow).toBeHidden();

  await subtitlesToggle.click();
  await expect(subtitlesToggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.segmentId)
    .not.toBeNull();
  await page.close();
});

test("caption hover paints a stable highlight through a same-text rebuild", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  const ordinaryWord = page.locator(
    "button[data-owh-interaction-target='caption-word'][aria-label='Look up The']"
  );
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  const box = await ordinaryWord.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 1, box!.y + box!.height / 2);
  await page.mouse.move(box!.x + box!.width - 1, box!.y + box!.height / 2, { steps: 4 });

  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await expect(ordinaryWord).toHaveCSS("cursor", "pointer");
  await expect(page.locator("[data-owh-quick-actions]")).toHaveCount(0);
  expect(await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement, "::highlight(owh-caption-hover)");
    return {
      hoverCount: CSS.highlights?.get("owh-caption-hover")?.size ?? 0,
      selectionCount: CSS.highlights?.get("owh-caption-selection")?.size ?? 0,
      textShadow: style.textShadow
    };
  })).toMatchObject({
    hoverCount: 1,
    selectionCount: 0,
    textShadow: expect.stringContaining("0.35px")
  });
  const surfaceEpoch = Number(
    (await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch ?? 0
  );
  await page.evaluate(() => {
    const targetWindow = window as Window & { __owhCaptionHoverContinuity?: number[] };
    targetWindow.__owhCaptionHoverContinuity = [];
    let remainingFrames = 8;
    const sample = () => {
      const ranges = Array.from(CSS.highlights?.get("owh-caption-hover") ?? []);
      targetWindow.__owhCaptionHoverContinuity!.push(
        ranges.filter((range) => range.startContainer.isConnected && range.endContainer.isConnected).length
      );
      remainingFrames -= 1;
      if (remainingFrames > 0) {
        requestAnimationFrame(sample);
      }
    };
    requestAnimationFrame(sample);
    const current = document.querySelector<HTMLElement>(".caption-window");
    if (!current?.parentNode) {
      throw new Error("The caption window is unavailable.");
    }
    current.parentNode.replaceChild(current.cloneNode(true), current);
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch)
    .toBeGreaterThan(surfaceEpoch);
  await page.waitForTimeout(150);
  expect(await page.evaluate(
    () => (window as Window & { __owhCaptionHoverContinuity?: number[] })
      .__owhCaptionHoverContinuity ?? []
  )).not.toContain(0);

  await ordinaryWord.click();
  await expect(
    page.locator("[data-owh-quick-actions]").getByRole("button", { name: "Look up The", exact: true })
  ).toBeVisible();
  await expect.poll(() => page.evaluate(
    () => CSS.highlights?.get("owh-caption-selection")?.size ?? 0
  )).toBe(1);
  expect(lookupRequestCount()).toBe(0);
  await page.locator("[data-owh-lookup-trigger]").click();
  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(lookupRequestCount()).toBe(1);

  await page.mouse.move(1, 1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-owh-popup]")).toHaveCount(0);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await page.close();
});

test("caption hover retains its deadline through repeated native surface replacements", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  const target = page.getByRole("button", { name: "Look up resilient", exact: true });
  const box = await target.boundingBox();
  expect(box).not.toBeNull();

  await page.evaluate(() => {
    const media = document.querySelector<HTMLVideoElement>("#fixture-video")!;
    const probe = { rebuildCount: 0, rebuildsBeforePause: -1 };
    (window as Window & { __owhHoverRebuildProbe?: typeof probe }).__owhHoverRebuildProbe = probe;
    const start = (event: PointerEvent) => {
      if (!(event.target instanceof Element) ||
          !event.target.closest("[data-owh-interaction-target^='caption-']")) {
        return;
      }
      window.removeEventListener("pointerover", start, true);
      const timer = window.setInterval(() => {
        if (media.paused || probe.rebuildCount >= 8) {
          window.clearInterval(timer);
          return;
        }
        const caption = document.querySelector(".caption-window")!;
        caption.replaceWith(caption.cloneNode(true));
        probe.rebuildCount += 1;
      }, 25);
      media.addEventListener("pause", () => {
        probe.rebuildsBeforePause = probe.rebuildCount;
        window.clearInterval(timer);
      }, { once: true });
    };
    window.addEventListener("pointerover", start, true);
  });
  // One real pointer input: locator retries must not renew the hover intent.
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  const probe = await page.evaluate(() => (window as Window & {
    __owhHoverRebuildProbe?: { rebuildCount: number; rebuildsBeforePause: number };
  }).__owhHoverRebuildProbe!);
  expect(probe.rebuildsBeforePause).toBeGreaterThan(0);
  expect(probe.rebuildsBeforePause).toBeLessThan(8);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
    .toBe("HELD_OWNED");
  expect(lookupRequestCount()).toBe(0);
  await page.close();
});

test("caption pointerdown uses click selection and blocks native selection", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  const nativeSegment = page.locator("[data-caption-segment-id='seg-1-a']");
  await expect(nativeSegment).toHaveCSS("cursor", "pointer");
  await expect(nativeSegment).toHaveCSS("user-select", "none");
  const point = await page.evaluate(() => {
    const segment = document.querySelector("[data-caption-segment-id='seg-1-a']");
    const textNode = segment?.firstChild;
    if (!(textNode instanceof Text)) {
      throw new Error("The initial caption text is unavailable.");
    }
    const start = textNode.data.indexOf("resilient");
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + "resilient".length);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });

  await page.mouse.move(1, 1);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await expect(page.locator("[data-owh-lookup-trigger]")).toHaveAttribute(
    "aria-label",
    "Look up resilient"
  );
  await page.close();
});

test("dragging across caption text does not select or activate a word", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  const box = await page.locator("[data-caption-segment-id='seg-1-a']").boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box!.x + 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width - 2, box!.y + box!.height / 2, { steps: 6 });
  await page.mouse.up();

  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await expect(page.locator("[data-owh-quick-actions]")).toHaveCount(0);
  await page.close();
});

test("caption words support click-only multi-selection", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);

  await page.getByRole("button", { name: "Look up The", exact: true }).click();
  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toHaveAttribute("aria-label", "Translate selection");
  await expect.poll(() => page.evaluate(
    () => CSS.highlights?.get("owh-caption-selection")?.size ?? 0
  )).toBe(2);

  await trigger.click();
  await expect(page.locator("[data-owh-popup]")).toBeVisible();
  await page.close();
});

test("Ctrl-double-click adds a YouTube caption word directly without opening lookup", async () => {
  await resetLocalWordbook();
  const page = await openYouTubeFixture();
  try {
    const knownTarget = page.getByRole("button", { name: "Look up resilient", exact: true });
    await page.keyboard.down("Control");
    try {
      await knownTarget.dblclick();
    } finally {
      await page.keyboard.up("Control");
    }
    await expect(knownTarget).toHaveAttribute("data-owh-interaction-target", "caption-highlight");
    await expect(page.locator("[data-owh-lookup-trigger], [data-owh-popup]")).toHaveCount(0);

    await page.evaluate(() => {
      const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-b']");
      if (!segment) {
        throw new Error("The initial caption segment is unavailable.");
      }
      segment.textContent = "context shortcutproof here.";
    });

    const target = page.getByRole("button", { name: "Look up shortcutproof", exact: true });
    await expect(target).toBeVisible();
    await expect(page.locator("[data-owh-caption-visual='shortcutproof']")).toHaveCount(0);

    await page.keyboard.down("Control");
    try {
      await target.dblclick();
    } finally {
      await page.keyboard.up("Control");
    }

    await expect(
      page.getByRole("button", { name: "Look up shortcutproof", exact: true })
    ).toHaveAttribute("data-owh-interaction-target", "caption-highlight");
    await expect(page.locator("[data-owh-caption-visual='shortcutproof']")).toBeVisible();
    await expect(page.locator("[data-owh-quick-add-status]")).toHaveCount(0);
    await expect(page.locator("[data-owh-lookup-trigger], [data-owh-popup]")).toHaveCount(0);
    expect(lookupRequestCount()).toBe(0);
  } finally {
    await page.close();
    await resetLocalWordbook();
  }
});

test("multiline caption popup keeps the clicked word anchor when controls move captions", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
    if (!captions) {
      throw new Error("The caption text fixture is unavailable.");
    }
    captions.innerHTML = `
      <span class="caption-visual-line"><span class="ytp-caption-segment">One two three four anchor</span></span>
      <span class="caption-visual-line"><span class="ytp-caption-segment">fallback five six seven eight</span></span>`;
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  const fallbackWord = page.getByRole("button", { name: "Look up fallback", exact: true });
  const anchorWord = page.getByRole("button", { name: "Look up anchor", exact: true });
  await fallbackWord.click();
  await anchorWord.click();
  const trigger = page.getByRole("button", { name: "Translate selection", exact: true });
  await trigger.click();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  const initialPopupBox = await popup.boundingBox();
  const initialAnchorBox = await anchorWord.boundingBox();
  expect(initialPopupBox).not.toBeNull();
  expect(initialAnchorBox).not.toBeNull();
  const initialGeometrySamples = (await readDiagnostics(page))
    .youtubeCaptions.metrics.geometrySampleCount;

  await page.evaluate(() => {
    const layer = document.getElementById("caption-layer");
    if (!layer) {
      throw new Error("The caption layer fixture is unavailable.");
    }
    layer.style.bottom = "34%";
    window.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => (await readDiagnostics(page))
    .youtubeCaptions.metrics.geometrySampleCount).toBeGreaterThan(initialGeometrySamples);

  const shiftedPopupBox = await popup.boundingBox();
  const shiftedAnchorBox = await anchorWord.boundingBox();
  expect(shiftedPopupBox).not.toBeNull();
  expect(shiftedAnchorBox).not.toBeNull();
  expect(Math.abs(shiftedPopupBox!.x - initialPopupBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(
    (shiftedPopupBox!.x - shiftedAnchorBox!.x) -
    (initialPopupBox!.x - initialAnchorBox!.x)
  )).toBeLessThanOrEqual(1);
  await page.close();
});

test("click-selected caption word survives a same-text surface rebuild", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toHaveAttribute("aria-label", "Look up resilient");
  const surfaceEpoch = Number(
    (await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch ?? 0
  );
  await page.evaluate(() => {
    const targetWindow = window as Window & { __owhCaptionSelectionContinuity?: number[] };
    targetWindow.__owhCaptionSelectionContinuity = [];
    let remainingFrames = 8;
    const sample = () => {
      const ranges = Array.from(CSS.highlights?.get("owh-caption-selection") ?? []);
      targetWindow.__owhCaptionSelectionContinuity!.push(
        ranges.filter((range) => range.startContainer.isConnected && range.endContainer.isConnected).length
      );
      remainingFrames -= 1;
      if (remainingFrames > 0) {
        requestAnimationFrame(sample);
      }
    };
    requestAnimationFrame(sample);
  });

  await page.evaluate(() => {
    const current = document.querySelector<HTMLElement>(".caption-window");
    if (!current?.parentNode) {
      throw new Error("The caption window is unavailable.");
    }
    current.parentNode.replaceChild(current.cloneNode(true), current);
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch)
    .toBeGreaterThan(surfaceEpoch);
  await page.waitForTimeout(150);
  expect(await page.evaluate(
    () => (window as Window & { __owhCaptionSelectionContinuity?: number[] })
      .__owhCaptionSelectionContinuity ?? []
  )).not.toContain(0);
  await expect(trigger).toBeVisible();
  await trigger.click();

  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  await page.close();
});

test("a second-line word completes its first lookup across a pending caption rollup", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
    if (!captions) {
      throw new Error("The caption text fixture is unavailable.");
    }
    captions.innerHTML = `
      <span class="caption-visual-line"><span class="ytp-caption-segment">Earlier words remain above.</span></span>
      <span class="caption-visual-line"><span class="ytp-caption-segment">The resilient answer stays visible.</span></span>`;
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toHaveAttribute("aria-label", "Look up resilient");
  const selectedRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);

  await page.evaluate(() => {
    const lookupTrigger = document.querySelector<HTMLElement>("[data-owh-lookup-trigger]");
    if (!lookupTrigger) {
      throw new Error("The lookup trigger is unavailable.");
    }
    lookupTrigger.addEventListener("pointerdown", () => {
      const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
      if (!captions) {
        throw new Error("The caption text fixture is unavailable.");
      }
      captions.innerHTML = `
        <span class="caption-visual-line"><span class="ytp-caption-segment">The resilient answer stays visible.</span></span>
        <span class="caption-visual-line"><span class="ytp-caption-segment">A later line arrives below.</span></span>`;
    }, { once: true });
  });
  const triggerBox = await trigger.boundingBox();
  expect(triggerBox).not.toBeNull();
  await page.mouse.click(
    triggerBox!.x + triggerBox!.width / 2,
    triggerBox!.y + triggerBox!.height / 2
  );

  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(selectedRevision);
  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(lookupRequestCount()).toBe(1);
  await page.close();
});

test("a first-line lookup commits across a revision that removes the pressed toolbar", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The raceproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up raceproof", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toHaveAttribute("aria-label", "Look up raceproof");
  const selectedRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);

  await page.evaluate(() => {
    const lookupTrigger = document.querySelector<HTMLElement>("[data-owh-lookup-trigger]");
    if (!lookupTrigger) {
      throw new Error("The lookup trigger is unavailable.");
    }
    lookupTrigger.addEventListener("pointerdown", () => {
      const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
      if (!captions) {
        throw new Error("The caption text fixture is unavailable.");
      }
      captions.innerHTML = `
        <span class="caption-visual-line"><span class="ytp-caption-segment">A much longer streaming prefix shifts the still-visible raceproof context here.</span></span>`;
    }, { once: true });
  });

  const triggerBox = await trigger.boundingBox();
  expect(triggerBox).not.toBeNull();
  const point = {
    x: triggerBox!.x + triggerBox!.width / 2,
    y: triggerBox!.y + triggerBox!.height / 2
  };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(selectedRevision);
  await page.mouse.up();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  expect(lookupRequestCount()).toBe(1);
  expect(
    mockBackend.requests.find((request) => request.path === "/v1/lookup")?.body
  ).toMatchObject({
    word: "raceproof",
    sentence: "The resilient context starts here.\nThe raceproof context starts here."
  });
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await expect.poll(async () =>
    (await readDiagnostics(page)).youtubeCaptions.playback.holdReasons.includes("lookup-operation")
  ).toBe(true);
  const timelineEvents = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timelineEvents.filter((event) => event.event === "request-started")).toHaveLength(1);
  expect(timelineEvents.find((event) => event.event === "request-started")?.intentState)
    .toBe("COMMITTED");
  expect(timelineEvents.map((event) => event.event)).toEqual(expect.arrayContaining([
    "arm-success",
    "soft-invalidation",
    "commit",
    "request-started"
  ]));
  const popupVisibleSequence = timelineEvents.find((event) => event.event === "popup-visible")?.sequence;
  const toolbarCloseSequence = timelineEvents.find(
    (event) => event.event === "toolbar-close" && event.reasonCode === "popup-visible"
  )?.sequence;
  const requestStartedSequence = timelineEvents.find((event) => event.event === "request-started")?.sequence;
  expect(popupVisibleSequence).toBeLessThan(requestStartedSequence!);
  if (toolbarCloseSequence !== undefined) {
    expect(popupVisibleSequence).toBeLessThan(toolbarCloseSequence);
    expect(toolbarCloseSequence).toBeLessThan(requestStartedSequence!);
  }

  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  expect(lookupRequestCount()).toBe(1);
  await page.close();
});

test("window capture arms lookup before document capture removes the toolbar", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The captureproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up captureproof", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  await page.evaluate(() => {
    document.addEventListener("pointerdown", (event) => {
      const path = event.composedPath();
      if (!path.some((node) => node instanceof Element && node.hasAttribute("data-owh-lookup-trigger"))) {
        return;
      }
      document.querySelector("[data-owh-quick-actions]")?.remove();
      event.stopImmediatePropagation();
    }, { capture: true, once: true });
  });

  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.up();

  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(lookupRequestCount()).toBe(1);
  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: "input-pointerdown-window-capture" }),
    expect.objectContaining({ event: "arm-success" }),
    expect.objectContaining({ event: "transport-start" })
  ]));
  expect(timeline.some((event) => event.event === "input-pointerdown-button-target")).toBe(false);
  await page.close();
});

test("caption snapshot failure never falls back to legacy lookup", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-owh-test-caption-snapshot-failure", "true");
  });

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  await page.waitForTimeout(100);

  await expect(page.locator("[data-owh-quick-actions], [data-owh-popup]")).toHaveCount(0);
  expect(lookupRequestCount()).toBe(0);
  const diagnostics = await readDiagnostics(page);
  expect(diagnostics.youtubeCaptions.lookupTimeline.events).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: "snapshot-failed",
      reasonCode: "selection-snapshot-unavailable",
      snapshotAvailable: false
    })
  ]));
  expect(diagnostics.youtubeCaptions.lookupTimeline.events.some(
    (event) => event.event === "arm-success" || event.event === "request-started"
  )).toBe(false);
  await page.close();
});

test("normal commit keeps toolbar until popup is visible and request can start", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The orderproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up orderproof", exact: true }).click();
  await page.locator("[data-owh-lookup-trigger]").click();
  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");

  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline;
  expect(timeline.buildId).toMatch(/^test-[0-9a-f]{16}$/);
  expect(timeline.extensionVersion).toBe("1.1.0");
  expect(timeline.contentScriptInstanceId).not.toBe("unknown");
  const visible = timeline.events.find((event) => event.event === "popup-visible")?.sequence;
  const toolbarClosed = timeline.events.find(
    (event) => event.event === "toolbar-close" && event.reasonCode === "popup-visible"
  )?.sequence;
  const requestStarted = timeline.events.find((event) => event.event === "request-started")?.sequence;
  expect(visible).toBeLessThan(toolbarClosed!);
  expect(toolbarClosed).toBeLessThan(requestStarted!);
  expect(lookupRequestCount()).toBe(1);
  await page.close();
});

test("transport start failure leaves a visible error view instead of empty UI", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-owh-test-lookup-start-failure", "true");
  });

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  await page.locator("[data-owh-lookup-trigger]").click();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute("data-state", "runtime-error");
  await expect(popup).toContainText("Lookup failed.");
  await expect(popup).not.toContainText("Forced lookup transport start failure");
  expect(lookupRequestCount()).toBe(0);
  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: "popup-visible" }),
    expect.objectContaining({ event: "request-start-failed", reasonCode: "transport-not-started" })
  ]));
  await page.close();
});

test("portal ancestor detach before commit uses a connected fallback lookup view", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The portalproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up portalproof", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  await page.evaluate(() => {
    document.addEventListener("pointerdown", (event) => {
      if (!event.composedPath().some(
        (node) => node instanceof Element && node.hasAttribute("data-owh-lookup-trigger")
      )) {
        return;
      }
      document.querySelector("[data-owh-caption-portal]")?.remove();
    }, { capture: true, once: true });
  });

  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.up();

  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup).toBeVisible();
  expect(lookupRequestCount()).toBe(1);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: "popup-fallback-mounted" }),
    expect.objectContaining({ event: "request-started" })
  ]));
  await page.close();
});

test("an armed first-line lookup keeps its original payload after the word disappears", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The vanishproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up vanishproof", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  const selectedRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const lookupTrigger = document.querySelector<HTMLElement>("[data-owh-lookup-trigger]");
    if (!lookupTrigger) {
      throw new Error("The lookup trigger is unavailable.");
    }
    lookupTrigger.addEventListener("pointerdown", () => {
      const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
      if (!captions) {
        throw new Error("The caption text fixture is unavailable.");
      }
      captions.innerHTML = `
        <span class="caption-visual-line"><span class="ytp-caption-segment">The replacement caption contains no original target.</span></span>`;
    }, { once: true });
  });

  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(selectedRevision);
  await page.mouse.up();

  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(lookupRequestCount()).toBe(1);
  expect(
    mockBackend.requests.find((request) => request.path === "/v1/lookup")?.body
  ).toMatchObject({
    word: "vanishproof",
    sentence: "The resilient context starts here.\nThe vanishproof context starts here."
  });
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.close();
});

test("an armed multiword lookup preserves the complete phrase across replacement", async () => {
  await setExtensionStorage(context, {
    enabledTranslationProviderIds: ["deeplx"],
    deepLXBaseUrl: `${mockBackend.baseUrl}/translate`
  });
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "Alphaomega betagamma ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up Alphaomega", exact: true }).click();
  await page.getByRole("button", { name: "Look up betagamma", exact: true }).click();
  const trigger = page.getByRole("button", { name: "Translate selection", exact: true });
  const selectedRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await trigger.evaluate((button) => {
    button.addEventListener("pointerdown", () => {
      const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
      if (!captions) {
        throw new Error("The caption text fixture is unavailable.");
      }
      captions.innerHTML = `
        <span class="caption-visual-line"><span class="ytp-caption-segment">Entirely different caption words replace the selected phrase.</span></span>`;
    }, { once: true });
  });

  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(selectedRevision);
  await page.mouse.up();

  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  const translationRequests = mockBackend.requests.filter((request) => request.path === "/translate");
  expect(translationRequests).toHaveLength(1);
  expect(translationRequests[0].body).toMatchObject({
    text: "alphaomega betagamma"
  });
  await page.close();
});

test("dragging away from an armed lookup cancels without dispatch", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The dragproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up dragproof", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  const point = {
    x: box!.x + box!.width / 2,
    y: box!.y + box!.height / 2
  };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 30, point.y, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(150);

  await expect(page.locator("[data-owh-popup]")).toHaveCount(0);
  expect(lookupRequestCount()).toBe(0);
  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: "cancel",
      reasonCode: "pointerup-outside-activation-rect"
    })
  ]));
  await page.close();
});

test("Escape cancels an armed gesture before pointerup with zero requests", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(100);

  await expect(page.locator("[data-owh-popup]")).toHaveCount(0);
  expect(lookupRequestCount()).toBe(0);
  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: "arm-success" }),
    expect.objectContaining({ event: "cancel", reasonCode: "user-escape" })
  ]));
  await page.close();
});

test("a hard route boundary cancels an armed lookup before pointerup", async () => {
  const page = await openYouTubeFixture();
  await ensurePlaying(page);
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    if (!segment) {
      throw new Error("The initial caption segment is unavailable.");
    }
    segment.textContent = "The routeproof ";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up routeproof", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await trigger.evaluate((button) => {
    button.addEventListener("pointerdown", () => {
      window.dispatchEvent(new Event("yt-navigate-start"));
    }, { once: true });
  });
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(150);

  await expect(page.locator("[data-owh-popup]")).toHaveCount(0);
  expect(lookupRequestCount()).toBe(0);
  const timeline = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: "cancel",
      reasonCode: "invalidation:yt-navigate-start"
    })
  ]));
  await page.close();
});

test("stable media key change aborts an in-flight request and drops the old view", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await installSlowCaption(page);
  await waitForCleanDiagnosticsCount(page, 2, 10_000);
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  const hitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up timeout']"
  );
  await hitbox.click();
  await page.locator("[data-owh-lookup-trigger]").click();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "loading");
  await expect.poll(() => lookupRequestCount()).toBe(1);
  const requestId = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events.find(
    (event) => event.event === "request-started"
  )?.requestId;
  expect(requestId).toBeTruthy();

  await page.evaluate(() => {
    history.pushState({}, "", `${location.pathname}?v=other-video`);
    window.dispatchEvent(new Event("yt-navigate-start"));
  });

  await expect(popup).toHaveCount(0);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events)
    .toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: "transport-cancel",
        requestId
      }),
      expect.objectContaining({
        event: "popup-close",
        reasonCode: "invalidation:yt-navigate-start"
      })
    ]));
  await page.waitForTimeout(1600);
  await expect(popup).toHaveCount(0);
  await page.close();
});

test("a click selection expires when the same word only appears in unrelated new captions", async () => {
  const page = await openYouTubeFixture();
  const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
    if (!captions) {
      throw new Error("The caption text fixture is unavailable.");
    }
    captions.innerHTML = `
      <span class="caption-visual-line"><span class="ytp-caption-segment">Select resilient in this old line.</span></span>
      <span class="caption-visual-line"><span class="ytp-caption-segment">The retained line has no target.</span></span>`;
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(initialRevision);

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  const trigger = page.locator("[data-owh-lookup-trigger]");
  await expect(trigger).toBeVisible();
  const selectedRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
  await page.evaluate(() => {
    const captions = document.querySelector<HTMLElement>(".caption-window .captions-text");
    if (!captions) {
      throw new Error("The caption text fixture is unavailable.");
    }
    captions.innerHTML = `
      <span class="caption-visual-line"><span class="ytp-caption-segment">The retained line has no target.</span></span>
      <span class="caption-visual-line"><span class="ytp-caption-segment">A different speaker says resilient elsewhere.</span></span>`;
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .toBeGreaterThan(selectedRevision);

  await expect(trigger).toHaveCount(0);
  await expect.poll(() => page.evaluate(
    () => CSS.highlights?.get("owh-caption-selection")?.size ?? 0
  )).toBe(0);
  expect(lookupRequestCount()).toBe(0);
  await page.close();
});

test("a caption add paints its saved checkmark before the canonical page rescan", async () => {
  await resetLocalWordbook();
  await setExtensionStorage(context, { lumoraSession: null, "lumoraHighlightCacheV3:en": null });
  const page = await openYouTubeFixture();
  const cdp = await context.newCDPSession(page);
  try {
    await page.locator("[data-caption-segment-id='seg-1-a']").evaluate((segment) => {
      segment.textContent = "The quizzacious resilient ";
    });
    await page.getByRole("button", { name: "Look up quizzacious", exact: true }).click();
    await page.locator("[data-owh-lookup-trigger]").click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    const toggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(toggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();

    const extensionId = await getExtensionId(context);
    let contentContextId = 0;
    cdp.on("Runtime.executionContextCreated", ({ context: executionContext }) => {
      if (executionContext.origin === `chrome-extension://${extensionId}` || executionContext.name === extensionId) {
        contentContextId = executionContext.id;
      }
    });
    await cdp.send("Runtime.enable");
    expect(contentContextId).toBeGreaterThan(0);
    // Probe the extension's isolated world, not the page's console. Record
    // booleans only: a rendering frame must see the check before rescan starts.
    await cdp.send("Runtime.evaluate", {
      contextId: contentContextId,
      expression: `(() => {
        const button = document.querySelector('[data-owh-popup] > [data-owh-popup-wordbook-toggle]');
        const probe = globalThis.__savedWordPaintProbe = {
          frameSawSaved: false, rescanStarted: false, rescanSawSavedFrame: false
        };
        const observer = new MutationObserver(() => {
          if (!button.querySelector('[data-owh-wordbook-icon="added"]')) return;
          observer.disconnect();
          requestAnimationFrame(() => {
            probe.frameSawSaved = button.isConnected && !!button.querySelector('[data-owh-wordbook-icon="added"]');
          });
        });
        observer.observe(button, { childList: true, subtree: true });
        const original = console.info;
        console.info = function(message, ...details) {
          if (message === '[LumoraLingo][learning] rescan:start') {
            probe.rescanStarted = true;
            probe.rescanSawSavedFrame = probe.frameSawSaved;
          }
          original.call(this, message, ...details);
        };
      })()`
    });

    await toggle.click();
    await expect(toggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect.poll(async () => {
      const result = await cdp.send("Runtime.evaluate", {
        contextId: contentContextId,
        expression: "globalThis.__savedWordPaintProbe",
        returnByValue: true
      });
      return result.result.value;
    }).toEqual({ frameSawSaved: true, rescanStarted: true, rescanSawSavedFrame: true });
    await expect(page.getByRole("button", { name: "Look up quizzacious", exact: true }))
      .toHaveAttribute("data-owh-interaction-target", "caption-highlight");
    expect(mockBackend.requests.filter((request) => request.path === "/api/vocabulary/log")).toHaveLength(0);
  } finally {
    await cdp.detach();
    await page.close();
    await resetLocalWordbook();
  }
});

test("adding a selected caption word keeps the lookup popup and selection-style highlight", async () => {
  const page = await openYouTubeFixture();
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;
    await expect(
      page.getByRole("button", { name: "Look up context", exact: true })
    ).toHaveAttribute("data-owh-interaction-target", "caption-word");

    await page.evaluate(() => {
      const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
      if (!segment) {
        throw new Error("The initial caption segment is unavailable.");
      }
      segment.textContent = "The quizzacious resilient ";
    });
    const target = page.getByRole("button", { name: "Look up quizzacious", exact: true });
    await expect(target).toBeVisible();

    await target.click();
    await page.locator("[data-owh-lookup-trigger]").click();
    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-state", "success");
    let wordbookToggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();

    await wordbookToggle.click();

    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute("data-state", "success");
    wordbookToggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='added']")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Look up quizzacious", exact: true })
    ).toHaveAttribute("data-owh-interaction-target", "caption-highlight");
    await expect(page.locator("[data-owh-caption-visual='quizzacious']")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)"
    );
    const highlightState = await page.evaluate(() => {
      const rangeText = (range: AbstractRange) => {
        const liveRange = document.createRange();
        liveRange.setStart(range.startContainer, range.startOffset);
        liveRange.setEnd(range.endContainer, range.endOffset);
        return liveRange.toString().toLowerCase();
      };
      const texts = (name: string) => Array.from(
        CSS.highlights?.get(name) ?? [],
        rangeText
      );
      const style = (name: string) => {
        const computed = getComputedStyle(document.documentElement, `::highlight(${name})`);
        return {
          color: computed.color,
          decoration: computed.textDecoration,
          shadow: computed.textShadow
        };
      };
      return {
        learningTexts: texts("owh-caption-learning"),
        selectionTexts: texts("owh-caption-selection"),
        learningStyle: style("owh-caption-learning"),
        selectionStyle: style("owh-caption-selection")
      };
    });
    expect(highlightState.learningTexts).toContain("quizzacious");
    expect(highlightState.selectionTexts).toContain("quizzacious");
    expect(highlightState.learningStyle).toEqual(highlightState.selectionStyle);
  } finally {
    await page.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
  }
});

test("a learned phrase spanning visual lines is matched and stays highlighted after popup dismiss", async () => {
  const page = await openYouTubeFixture();
  const extensionId = await getExtensionId(context);
  const optionsPage = await context.newPage();
  let signedIn = false;

  try {
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optionsPage.locator("#lumoraBackendOrigin").fill(mockBackend.baseUrl);
    await optionsPage.locator("#lumora-login").click();
    await expect(optionsPage.locator("#lumora-signed-in-status")).toHaveText("Signed in");
    signedIn = true;

    const initialRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
    await page.evaluate(() => {
      const layer = document.getElementById("caption-layer");
      if (!layer) {
        throw new Error("The caption layer fixture is unavailable.");
      }
      layer.innerHTML = `
        <div class="caption-window ytp-caption-window-bottom ytp-caption-window-rollup" id="caption-window-1" dir="ltr" tabindex="0" lang="en" draggable="true" style="left: 21.2%; width: 728px; height: 66px; bottom: 2%;">
          <span class="captions-text" style="overflow-wrap: normal; display: block;">
            <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap;">Rolly 64 does a great job at just kind</span></span>
            <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap;">of letting you run wild and discover the</span></span>
          </span>
        </div>`;
    });
    await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
      .toBeGreaterThan(initialRevision);

    const secondRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
    await page.evaluate(() => {
      const captions = document.querySelector<HTMLElement>("#caption-window-1 .captions-text");
      if (!captions) {
        throw new Error("The rollup caption text is unavailable.");
      }
      captions.innerHTML = `
        <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap;">of letting you run wild and discover the</span></span>
        <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap;">mechanics in pretty much any</span></span>`;
    });
    await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
      .toBeGreaterThan(secondRevision);

    const targetRevision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
    await page.evaluate(() => {
      const captions = document.querySelector<HTMLElement>("#caption-window-1 .captions-text");
      if (!captions) {
        throw new Error("The rollup caption text is unavailable.");
      }
      captions.innerHTML = `
        <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap;">mechanics in pretty much any order. Off</span></span>
        <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap;">rip, you</span></span>`;
    });
    await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
      .toBeGreaterThan(targetRevision);

    const first = page.getByRole("button", { name: "Look up Off", exact: true });
    const second = page.getByRole("button", { name: "Look up rip", exact: true });
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    await first.click();
    await second.click();
    await page.getByRole("button", { name: "Translate selection", exact: true }).click();

    const popup = page.locator("[data-owh-popup]");
    await expect(popup).toBeVisible();
    const wordbookToggle = popup.locator(":scope > [data-owh-popup-wordbook-toggle]");
    await expect(wordbookToggle.locator("[data-owh-wordbook-icon='add']")).toBeVisible();
    await wordbookToggle.click();
    await expect(
      popup.locator(":scope > [data-owh-popup-wordbook-toggle] [data-owh-wordbook-icon='added']")
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Look up Off rip", exact: true }).first()
    ).toHaveAttribute("data-owh-interaction-target", "caption-highlight");
    await expect(page.locator("[data-owh-caption-visual='off rip']")).toHaveCount(2);
    await page.locator("#fixture-playback-target").click();
    await expect(popup).toHaveCount(0);

    const sourceGeneration = Number(
      (await readDiagnostics(page)).youtubeCaptions.sessions.sourceGeneration ?? 0
    );
    await page.evaluate(() => {
      const video = document.getElementById("fixture-video");
      if (!video?.parentNode) {
        throw new Error("The fixture video is unavailable.");
      }
      video.parentNode.replaceChild(video.cloneNode(true), video);
    });
    await expect.poll(async () =>
      (await readDiagnostics(page)).youtubeCaptions.sessions.sourceGeneration
    ).toBeGreaterThan(sourceGeneration);
    await expect.poll(async () =>
      Number((await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch ?? 0)
    ).toBeGreaterThan(0);

    const surfaceEpoch = Number(
      (await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch ?? 0
    );
    expect(surfaceEpoch).toBeGreaterThan(0);
    await page.evaluate(() => {
      const current = document.getElementById("caption-window-1");
      if (!current?.parentNode) {
        throw new Error("The rollup caption window is unavailable.");
      }
      current.parentNode.replaceChild(current.cloneNode(true), current);
    });
    await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.surfaceEpoch)
      .toBeGreaterThan(surfaceEpoch);

    const revision = Number((await readDiagnostics(page)).youtubeCaptions.frame.revision ?? 0);
    expect(revision).toBeGreaterThan(0);
    await page.evaluate(() => {
      const firstLine = document.querySelector<HTMLElement>(
        "#caption-window-1 .caption-visual-line:first-child .ytp-caption-segment"
      );
      if (!firstLine) {
        throw new Error("The first rollup caption line is unavailable.");
      }
      firstLine.textContent = "updated mechanics in a different order. Off";
    });
    await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
      .toBeGreaterThan(revision);

    await expect.poll(() => page.evaluate(() => {
      const text = (range: AbstractRange) => {
        const liveRange = document.createRange();
        liveRange.setStart(range.startContainer, range.startOffset);
        liveRange.setEnd(range.endContainer, range.endOffset);
        return liveRange.toString().toLowerCase();
      };
      return {
        learning: Array.from(CSS.highlights?.get("owh-caption-learning") ?? [], text).sort(),
        selectionCount: CSS.highlights?.get("owh-caption-selection")?.size ?? 0
      };
    })).toEqual({
      learning: ["off", "rip"],
      selectionCount: 0
    });
  } finally {
    await page.close();
    if (signedIn) {
      await optionsPage.locator("#lumora-logout").click().catch(() => undefined);
    }
    await optionsPage.close();
  }
});

test("a learning highlight stays painted while a rolling caption waits for reconciliation", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await video.evaluate((element) => (element as HTMLVideoElement).pause());
  const revisionBeforeMutation = (await readDiagnostics(page)).youtubeCaptions.frame.revision;

  const continuity = await page.evaluate(async () => {
    const registry = CSS.highlights;
    const before = registry?.get("owh-caption-learning");
    const segment = document.querySelector<HTMLElement>("[data-caption-segment-id='seg-1-a']");
    const textNode = segment?.firstChild;
    if (!registry || !before || !(textNode instanceof Text)) {
      throw new Error("The initial learning highlight is unavailable.");
    }

    const mutationObserved = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(textNode, { characterData: true });
    });
    textNode.nodeValue = "The resilient phrase keeps rolling ";
    await mutationObserved;

    const after = registry.get("owh-caption-learning");
    const ranges = Array.from(after ?? []);
    const resilientStart = textNode.data.indexOf("resilient");
    const probe = document.createRange();
    probe.setStart(textNode, resilientStart);
    probe.setEnd(textNode, resilientStart + "resilient".length);
    const rect = probe.getBoundingClientRect();
    const pointRegistry = registry as HighlightRegistry & {
      highlightsFromPoint(x: number, y: number): Array<{ highlight: Highlight }>;
    };
    const hits = pointRegistry.highlightsFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    );
    return {
      sameHighlightObject: after === before,
      usesStableRanges: ranges.length > 0 && ranges.every((range) => range instanceof StaticRange),
      stillPainted: hits.some((hit) => hit.highlight === after)
    };
  });

  expect(continuity).toEqual({
    sameHighlightObject: true,
    usesStableRanges: true,
    stillPainted: true
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .not.toBe(revisionBeforeMutation);
  await expect.poll(() => page.evaluate(() => {
    const highlight = CSS.highlights?.get("owh-caption-learning");
    return Array.from(highlight ?? []).some((range) => {
      const liveRange = document.createRange();
      liveRange.setStart(range.startContainer, range.startOffset);
      liveRange.setEnd(range.endContainer, range.endOffset);
      return liveRange.toString() === "resilient";
    });
  })).toBe(true);
  await page.close();
});

test("rollup caption mutations preserve hover intent under a stationary pointer", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await page.evaluate(() => {
    const layer = document.getElementById("caption-layer");
    if (!layer) {
      throw new Error("The caption layer is unavailable.");
    }
    layer.innerHTML = `
      <div class="caption-window ytp-caption-window-bottom ytp-caption-window-rollup" id="caption-window-1" dir="ltr" tabindex="0" lang="en" draggable="true" style="touch-action: none; text-align: left; overflow: hidden; left: 21.2%; width: 728px; height: 66px; bottom: 2%;">
        <span class="captions-text" style="overflow-wrap: normal; display: block;">
          <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap; background: rgba(8, 8, 8, 0.75); font-size: 27.7333px; color: rgb(255, 255, 255);">we'll get to gdau but I highly suggest</span></span>
          <span class="caption-visual-line" style="display: block;"><span class="ytp-caption-segment" style="display: inline-block; white-space: pre-wrap; background: rgba(8, 8, 8, 0.75); font-size: 27.7333px; color: rgb(255, 255, 255);">starting with pico8 here's</span></span>
        </span>
      </div>`;
  });
  const target = page.getByRole("button", { name: "Look up highly", exact: true });
  await expect(target).toBeVisible();
  await ensurePlaying(page);
  const box = await target.boundingBox();
  expect(box).not.toBeNull();

  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("#caption-window-1 .ytp-caption-segment");
    const video = document.getElementById("fixture-video") as HTMLVideoElement | null;
    if (!segment?.firstChild || !video) {
      throw new Error("The rollup caption fixture is unavailable.");
    }
    document.addEventListener("pointermove", () => {
      let update = 0;
      const timer = window.setInterval(() => {
        if (video.paused || update >= 20) {
          window.clearInterval(timer);
          return;
        }
        update += 1;
        segment.firstChild!.nodeValue = `we'll get to gdau but I highly suggest${update % 2 ? " " : ""}`;
      }, 100);
    }, { once: true });
  });
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);

  await expect.poll(
    () => video.evaluate((element) => (element as HTMLVideoElement).paused),
    { timeout: 1_500 }
  ).toBe(true);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState)
    .toBe("HELD_OWNED");
  expect((await readDiagnostics(page)).youtubeCaptions.metrics.pauseIntentSampleCount)
    .toBeGreaterThanOrEqual(1);

  await page.waitForTimeout(120);
  const revisionBeforeHeldMutation = (await readDiagnostics(page)).youtubeCaptions.frame.revision;
  await video.evaluate((element) => {
    const targetWindow = window as Window & { __owhPlayEventsDuringRollup?: number };
    targetWindow.__owhPlayEventsDuringRollup = 0;
    element.addEventListener("play", () => {
      targetWindow.__owhPlayEventsDuringRollup =
        (targetWindow.__owhPlayEventsDuringRollup ?? 0) + 1;
    });
  });
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("#caption-window-1 .ytp-caption-segment");
    if (!segment?.firstChild) {
      throw new Error("The held rollup caption is unavailable.");
    }
    segment.firstChild.nodeValue = `${segment.firstChild.nodeValue} still`;
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .not.toBe(revisionBeforeHeldMutation);
  await page.waitForTimeout(300);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  expect(await page.evaluate(
    () => (window as Window & { __owhPlayEventsDuringRollup?: number }).__owhPlayEventsDuringRollup ?? 0
  )).toBe(0);

  const revisionBeforeWordReplacement = (await readDiagnostics(page)).youtubeCaptions.frame.revision;
  await page.evaluate(() => {
    const segment = document.querySelector<HTMLElement>("#caption-window-1 .ytp-caption-segment");
    if (!segment?.firstChild) {
      throw new Error("The rollup caption word is unavailable.");
    }
    segment.firstChild.nodeValue = "we'll get to gdau but I deeply suggest still";
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.frame.revision)
    .not.toBe(revisionBeforeWordReplacement);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await page.waitForTimeout(300);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);

  await page.mouse.move(1, 1);
  await page.getByRole("button", { name: "Look up deeply", exact: true }).hover();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.close();
});

test("native playback controls stay responsive during unrelated player style churn", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  const control = page.locator("#fixture-playback-target");
  await ensurePlaying(page);
  const before = await readDiagnostics(page);

  await page.evaluate(() => {
    const media = document.getElementById("fixture-video") as HTMLVideoElement;
    const button = document.getElementById("fixture-playback-target") as HTMLButtonElement;
    const progress = document.querySelector<HTMLElement>(".ytp-play-progress")!;
    button.addEventListener("click", () => {
      if (media.paused) {
        void media.play();
      } else {
        media.pause();
      }
    });
    let frame = 0;
    const churn = () => {
      frame += 1;
      progress.style.transform = `translateX(${frame % 3}px)`;
      if (frame < 90) {
        requestAnimationFrame(churn);
      } else {
        (window as Window & { __owhControlChurnDone?: boolean }).__owhControlChurnDone = true;
      }
    };
    requestAnimationFrame(churn);
  });

  const pauseStartedAt = performance.now();
  await control.click();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  expect(performance.now() - pauseStartedAt).toBeLessThan(1_000);

  const playStartedAt = performance.now();
  await control.click();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  expect(performance.now() - playStartedAt).toBeLessThan(1_000);

  await page.waitForFunction(() => (
    window as Window & { __owhControlChurnDone?: boolean }
  ).__owhControlChurnDone === true);
  const after = await readDiagnostics(page);
  expect(after.youtubeCaptions.counters.reconcileCount).toBe(before.youtubeCaptions.counters.reconcileCount);
  await page.close();
});

test("trusted keyboard focus transfers popup ownership to the next caption and resumes after leaving", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  const first = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up resilient']"
  );
  const second = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up context']"
  );
  await ensurePlaying(page);

  await tabTo(page, first);
  await page.keyboard.press("Enter");
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);

  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await expect(popup).toHaveCount(0);
  await expect(
    page.locator("[data-owh-quick-actions]").getByRole("button", { name: "Look up context", exact: true })
  ).toBeVisible();
  const transferred = await readDiagnostics(page);
  expect(transferred.youtubeCaptions.playback.holdReasons).toContain("highlight-focus");
  expect(transferred.youtubeCaptions.playback.holdReasons).not.toContain("popup-open");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);

  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");
  await page.close();
});

test("video loss pending and same-media recovery preserve request and playback intent", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await installSlowCaption(page);
  await waitForCleanDiagnosticsCount(page, 2, 10_000);
  await ensurePlaying(page);
  await page.evaluate(() => {
    const videoElement = document.querySelector<HTMLVideoElement>("#fixture-video");
    if (!videoElement) {
      throw new Error("The fixture video is unavailable.");
    }
    const originalPlay = videoElement.play.bind(videoElement);
    (window as Window & { __owhLookupPlayCalls?: number }).__owhLookupPlayCalls = 0;
    videoElement.play = () => {
      const testWindow = window as Window & { __owhLookupPlayCalls?: number };
      testWindow.__owhLookupPlayCalls = (testWindow.__owhLookupPlayCalls ?? 0) + 1;
      return originalPlay();
    };
  });
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  const hitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up timeout']"
  );
  await hitbox.click();
  await page.locator("[data-owh-lookup-trigger]").click();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "loading");
  await expect.poll(() => lookupRequestCount()).toBe(1);
  const before = await readDiagnostics(page);
  const requestId = before.youtubeCaptions.lookupTimeline.events.find(
    (event) => event.event === "request-started"
  )?.requestId;
  expect(requestId).toBeTruthy();

  await page.evaluate(() => {
    const videoElement = document.querySelector<HTMLVideoElement>("#fixture-video");
    const parent = videoElement?.parentElement;
    if (!videoElement || !parent) {
      throw new Error("The fixture video is unavailable.");
    }
    videoElement.remove();
    window.setTimeout(() => parent.append(videoElement), 50);
  });

  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events)
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "invalidation", reasonCode: "video-loss-pending" }),
      expect.objectContaining({ event: "playback-handoff-start", reasonCode: "video-loss-pending" }),
      expect.objectContaining({ event: "playback-handoff-complete", reasonCode: "binding-recovered" })
    ]));
  await expect(popup).toBeVisible();
  expect(lookupRequestCount()).toBe(1);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  expect(await page.evaluate(
    () => (window as Window & { __owhLookupPlayCalls?: number }).__owhLookupPlayCalls ?? 0
  )).toBe(0);
  const after = await readDiagnostics(page);
  expect(after.youtubeCaptions.lookupTimeline.events.filter(
    (event) => event.event === "request-started"
  ).map((event) => event.requestId)).toEqual([requestId]);
  expect(after.youtubeCaptions.lookupTimeline.events.some(
    (event) => event.event === "transport-cancel" && event.requestId === requestId
  )).toBe(false);
  await page.close();
});

test("host popup removal remounts the same caption lookup without releasing playback", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await installSlowCaption(page);
  await waitForCleanDiagnosticsCount(page, 2, 10_000);
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  const hitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up timeout']"
  );
  await hitbox.click();
  await page.locator("[data-owh-lookup-trigger]").click();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "loading");
  await expect.poll(() => lookupRequestCount()).toBe(1);
  await page.mouse.move(1, 1);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.holdReasons)
    .toContain("lookup-operation");
  const beforeRemoval = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  const requestId = beforeRemoval.find((event) => event.event === "request-started")?.requestId;
  expect(requestId).toBeTruthy();

  await page.evaluate(() => document.querySelector("[data-owh-popup]")?.remove());

  await expect(popup).toHaveCount(1);
  await expect(popup).toBeVisible();
  expect(lookupRequestCount()).toBe(1);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.holdReasons)
    .toContain("lookup-operation");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.waitForTimeout(1600);
  await expect(popup).toHaveCount(1);
  const afterRemoval = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(afterRemoval).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: "popup-detached", requestId }),
    expect.objectContaining({ event: "popup-remounted", requestId })
  ]));
  expect(new Set(
    afterRemoval.filter((event) => event.event === "request-started").map((event) => event.requestId)
  )).toEqual(new Set([requestId]));
  await page.close();
});

test("web page script cannot activate caption lookup with an untrusted click", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  const hitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up resilient']"
  );
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });
  const before = await readDiagnostics(page);

  await hitbox.evaluate((element) => (element as HTMLButtonElement).click());
  await page.waitForTimeout(250);

  await expect(page.locator("[data-owh-popup], [data-owh-quick-actions]")).toHaveCount(0);
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  expect(lookupRequestCount()).toBe(0);
  const after = await readDiagnostics(page);
  expect(after.youtubeCaptions.playback.leaseState).toBe("IDLE");
  expect(after.youtubeCaptions.metrics.pauseIntentSampleCount).toBe(
    before.youtubeCaptions.metrics.pauseIntentSampleCount
  );
  await page.close();
});

test("a page-dispatched window blur cannot cancel an armed caption lookup", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await video.evaluate((element) => {
    (element as HTMLVideoElement).pause();
  });
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  await page.evaluate(() => {
    document.addEventListener("pointerdown", (event) => {
      if (!event.composedPath().some(
        (node) => node instanceof Element && node.hasAttribute("data-owh-lookup-trigger")
      )) {
        return;
      }
      window.dispatchEvent(new FocusEvent("blur"));
    }, { capture: true, once: true });
  });
  await page.locator("[data-owh-lookup-trigger]").click();

  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  const events = (await readDiagnostics(page)).youtubeCaptions.lookupTimeline.events;
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({
      event: "input-window-blur",
      reasonCode: "armed-lookup-preserved",
      isTrusted: false
    }),
    expect.objectContaining({ event: "request-started" })
  ]));
  expect(events.some((event) => event.event === "cancel")).toBe(false);
  await page.close();
});

test("lookup remains available when the user paused media before selecting a caption", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await video.evaluate((element) => {
    (element as HTMLVideoElement).pause();
  });
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  await page.getByRole("button", { name: "Look up resilient", exact: true }).click();
  await page.locator("[data-owh-lookup-trigger]").click();

  await expect(page.locator("[data-owh-popup]")).toHaveAttribute("data-state", "success");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.close();
});

test("a caption interaction never resumes media that was already paused", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await video.evaluate((element) => {
    const media = element as HTMLVideoElement;
    media.pause();
    const targetWindow = window as Window & { __owhPlayEvents?: number };
    targetWindow.__owhPlayEvents = 0;
    media.addEventListener("play", () => {
      targetWindow.__owhPlayEvents = (targetWindow.__owhPlayEvents ?? 0) + 1;
    });
  });

  await page.getByRole("button", { name: "Look up resilient" }).hover();
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("HELD_PASSIVE");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await page.mouse.move(1, 1);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");
  await page.waitForTimeout(300);

  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  expect(await page.evaluate(() => (window as Window & { __owhPlayEvents?: number }).__owhPlayEvents ?? 0)).toBe(0);
  await page.close();
});

test("user play overrides an owned caption pause", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  await page.getByRole("button", { name: "Look up resilient" }).hover();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);

  await video.evaluate(async (element) => {
    await (element as HTMLVideoElement).play();
  });
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.overrideReason).toBe("external-play");
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);

  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
  expect((await readDiagnostics(page)).youtubeCaptions.playback.overrideReason).toBe("external-play");
  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await page.close();
});

test("user seek overrides an owned caption pause without an extension resume", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await ensurePlaying(page);
  await page.getByRole("button", { name: "Look up resilient" }).hover();
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  await video.evaluate((element) => {
    const media = element as HTMLVideoElement;
    const targetWindow = window as Window & { __owhPlayEventsAfterSeek?: number };
    targetWindow.__owhPlayEventsAfterSeek = 0;
    media.addEventListener("play", () => {
      targetWindow.__owhPlayEventsAfterSeek = (targetWindow.__owhPlayEventsAfterSeek ?? 0) + 1;
    });
    media.currentTime = media.currentTime > 0.8 ? 0.1 : 1.2;
  });

  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.overrideReason).toBe("seeking");
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);

  expect(await video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(true);
  expect(await page.evaluate(
    () => (window as Window & { __owhPlayEventsAfterSeek?: number }).__owhPlayEventsAfterSeek ?? 0
  )).toBe(0);
  await page.close();
});

async function expectCaptionPositionHeld(page: Page, held: boolean): Promise<void> {
  const targets = page.locator("#caption-layer, #caption-layer > .caption-window");
  await expect.poll(() => targets.evaluateAll((elements) => elements.map((element) =>
    element.getAnimations().filter((animation) => animation.id === "owh-caption-position").length
  ))).toEqual(held ? [1, 1] : [0, 0]);
}

async function installAutoHidingControls(page: Page): Promise<void> {
  await page.addStyleTag({ content: `
    #caption-layer { bottom: 80px; }
    #movie_player.ytp-autohide #caption-layer { bottom: 16px; }
    #movie_player.ytp-autohide .ytp-chrome-bottom { opacity: 0; }
  ` });
  await page.locator("#movie_player").evaluate((player) => player.classList.remove("ytp-autohide"));
  await expect(page.locator("#caption-layer")).toHaveCSS("bottom", "80px");
}

async function hideControlsUnderStationaryPointer(page: Page, pointer: { x: number; y: number }) {
  return page.evaluate(async (point) => {
    // A shortened idle timer models the host transition without moving input.
    await new Promise((resolve) => setTimeout(resolve, 120));
    document.getElementById("movie_player")!.classList.add("ytp-autohide");
    document.getElementById("caption-layer")!.style.bottom = "20px";
    document.querySelector<HTMLElement>(".caption-window")!.style.transform = "translateY(8px)";
    const samples: Array<{ captionTop: number; historyTop: number; hoveredLabel: string | null }> = [];
    for (let index = 0; index < 12; index += 1) {
      await new Promise(requestAnimationFrame);
      samples.push({
        captionTop: document.querySelector(".captions-text")!.getBoundingClientRect().top,
        historyTop: document.querySelector("[data-owh-caption-history-window]")?.getBoundingClientRect().top ?? 0,
        hoveredLabel: document.elementFromPoint(point.x, point.y)?.getAttribute("aria-label") ?? null
      });
    }
    return samples;
  }, pointer);
}

async function openYouTubeFixture(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/youtube-captions.html`);
  await page.locator("#fixture-video").evaluate((element) => (element as HTMLVideoElement).pause());
  await setExtensionStorage(context, { youtubeCaptionsEnabled: true });
  const diagnostics = await waitForCleanDiagnosticsCount(page, 2, 10_000);
  expect(diagnostics.youtubeCaptions.activation).toMatchObject({
    activationKind: "synthetic-test",
    siteEnabled: true,
    featureEnabled: true,
    effectiveSourceDesired: true
  });
  return page;
}

async function ensurePlaying(page: Page): Promise<void> {
  await page.locator("#fixture-video").evaluate(async (element) => {
    const video = element as HTMLVideoElement;
    if (video.paused) {
      await video.play();
    }
  });
  await expect.poll(() => page.locator("#fixture-video").evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
}

async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
  }
  throw new Error("Unable to reach the target with trusted Tab navigation.");
}

async function activateCaptionTarget(page: Page, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press("Enter");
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

async function installSlowCaption(page: Page): Promise<void> {
  await page.evaluate(() => {
    const segments = Array.from(document.querySelectorAll<HTMLElement>("[data-caption-segment-id]"));
    const expected = document.getElementById("owh-expected");
    if (segments.length < 2 || !expected) {
      throw new Error("The initial caption fixture is unavailable.");
    }
    segments[0].textContent = "The timeout ";
    segments[1].textContent = "context starts here.";
    expected.textContent = JSON.stringify({
      caseId: "youtube-captions",
      expectedHighlights: [
        { canonical: "timeout", text: "timeout", containerTestId: "caption-seg-1" },
        { canonical: "context", text: "context", containerTestId: "caption-seg-1" }
      ],
      mustNotHighlight: []
    });
  });
}

function lookupRequestCount(): number {
  return mockBackend.requests.filter((request) => request.path === "/v1/lookup").length;
}

async function enableYouTubeFixture(): Promise<void> {
  await setExtensionStorage(context, {
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    backendBaseUrl: mockBackend.apiBaseUrl,
    authToken: "test-token",
    enabledDictionaryProviderIds: ["backend"],
    enabledTranslationProviderIds: [],
    diagnosticsEnabled: true,
    enableAllSites: false,
    enableLocalhostByDefault: false,
    siteAllowlist: ["127.0.0.1"],
    siteBlocklist: [],
    youtubeCaptionsEnabled: false,
    youtubeCaptionHistoryCount: 2,
    sendContext: true
  });
}
