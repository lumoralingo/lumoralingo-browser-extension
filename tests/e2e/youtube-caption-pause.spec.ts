import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { CONFIG_SCHEMA_VERSION } from "../../packages/extension-config/src/index.js";
import {
  readDiagnostics,
  waitForCleanDiagnosticsCount
} from "../../packages/test-harness/src/diagnostics.js";
import { launchExtensionContext, setExtensionStorage } from "../../packages/test-harness/src/extension.js";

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

test("an unhighlighted caption word pauses after natural pointer movement and shows lookup", async () => {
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
  await expect(
    page.locator("[data-owh-quick-actions]").getByRole("button", { name: "Look up The", exact: true })
  ).toBeVisible();
  expect(lookupRequestCount()).toBe(0);

  await page.mouse.move(1, 1);
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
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

test("host popup removal inside the ignored caption portal cancels lookup and releases playback", async () => {
  const page = await openYouTubeFixture();
  const video = page.locator("#fixture-video");
  await installSlowCaption(page);
  await waitForCleanDiagnosticsCount(page, 2, 10_000);
  await ensurePlaying(page);
  await fetch(`${mockBackend.baseUrl}/__reset`, { method: "POST" });

  const hitbox = page.locator(
    "button[data-owh-interaction-target='caption-highlight'][aria-label='Look up timeout']"
  );
  await activateCaptionTarget(page, hitbox);
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toHaveAttribute("data-state", "loading");
  await expect.poll(() => lookupRequestCount()).toBe(1);
  await page.mouse.move(1, 1);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.holdReasons)
    .toContain("popup-open");

  await page.evaluate(() => document.querySelector("[data-owh-popup]")?.remove());

  await expect(popup).toHaveCount(0);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.holdReasons)
    .not.toContain("popup-open");
  await expect.poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused)).toBe(false);
  await expect.poll(async () => (await readDiagnostics(page)).youtubeCaptions.playback.leaseState).toBe("IDLE");
  await page.waitForTimeout(1600);
  await expect(popup).toHaveCount(0);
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
    providerId: "backend",
    enabledDictionaryProviderIds: ["backend"],
    enabledTranslationProviderIds: [],
    diagnosticsEnabled: true,
    enableAllSites: false,
    enableLocalhostByDefault: false,
    siteAllowlist: ["127.0.0.1"],
    siteBlocklist: [],
    youtubeCaptionsEnabled: false,
    sendContext: true
  });
}
