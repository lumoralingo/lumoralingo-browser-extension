import { expect, test, type BrowserContext } from "@playwright/test";
import { getExtensionId, launchExtensionContext, setExtensionStorage } from "../../packages/test-harness/src/extension.js";

async function findInstallGuide(context: BrowserContext) {
  const origin = `chrome-extension://${await getExtensionId(context)}`;
  const guideTabs = () => context.pages().filter((page) => page.url() === `${origin}/onboarding.html`);
  await expect.poll(() => guideTabs().length).toBe(1);
  return { page: guideTabs()[0]!, origin };
}

test("five-step install guide uses real lookup, quick-save, Word Wise, and caption controls without changing History", async () => {
  const { context } = await launchExtensionContext();
  try {
    const { page, origin } = await findInstallGuide(context);
    const next = page.getByRole("button", { name: "Next", exact: true });
    const progress = page.locator("#tour-progress");
    const modifierKeycap = page.locator("#practice-modifier");
    const practice = page.frameLocator("#practice-frame iframe");
    const lookup = practice.locator("[data-owh-lookup-trigger]");
    const popup = practice.locator("[data-owh-popup]");
    const contextSlot = popup.locator("[data-owh-lookup-slot='context']");
    const contextExplanation = contextSlot.locator("[data-owh-context-explanation]");
    const expectContext = async (sentence: string) => {
      await expect(popup).toHaveAttribute("data-context-state", "success");
      await expect(contextSlot.locator("[data-owh-slot-title]")).toHaveText("Context");
      await expect(contextExplanation).toBeVisible();
      await expect(contextExplanation.locator("[data-owh-context-stage]")).toHaveCount(3);
      const english = contextExplanation.locator("[data-owh-context-stage='english']");
      await expect(english.locator("b")).toHaveText("Quick explanation");
      await expect(english.locator("[data-owh-markdown]")).toHaveAttribute("lang", "en");
      await expect(english.locator("blockquote")).toContainText(sentence);
    };

    await expect(progress).toHaveText("Step 1 of 5");
    await expect(modifierKeycap).toBeHidden();
    await practice.locator(".owh-highlight[data-owh-canonical='curiosity']").press("Enter");
    await expectContext("On this walk, curiosity led me away from the main road.");
    await expect(popup).toContainText("A strong desire to learn or know something.");
    const simple = contextExplanation.locator("[data-owh-context-stage='simple-english']");
    const detailed = contextExplanation.locator("[data-owh-context-stage='localized']");
    await expect(simple).toBeHidden();
    await expect(detailed).toBeHidden();
    await contextExplanation.getByRole("button", { name: "Show Simple explanation" }).click();
    await expect(simple).toBeVisible();
    await expect(simple).toContainText("The walker wants to see what is off the main road");
    await contextExplanation.getByRole("button", { name: "Show Deep explanation" }).click();
    await expect(detailed).toBeVisible();
    await expect(detailed).toContainText("is the subject of");
    await expect(detailed.locator("blockquote")).toContainText("Out of curiosity, I opened the old box.");
    await contextExplanation.getByRole("button", { name: "Hide Simple explanation" }).click();
    await expect(simple).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();

    await page.getByRole("button", { name: "Start guide" }).click();
    await expect(page.getByRole("heading", { name: "Look up a word or phrase" })).toBeFocused();
    await expect(progress).toHaveText("Step 2 of 5");

    const phrase = practice.getByRole("button", { name: "change of plans", exact: true });
    await phrase.click();
    expect(await phrase.evaluate(() => window.getSelection()?.toString())).toBe("change of plans");
    await expect(lookup).toHaveAttribute("data-owh-lookup-kind", "selection");
    await lookup.click();
    await expectContext("With a change of plans, we had time to walk beside the river.");
    await expect(popup).toContainText("A decision to do something different from what you had planned.");
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();

    const word = practice.getByRole("button", { name: "detour", exact: true });
    await word.click();
    expect(await word.evaluate(() => window.getSelection()?.toString())).toBe("detour");
    await expect(lookup).toHaveAttribute("data-owh-lookup-kind", "word");
    await lookup.click();
    await expectContext("A detour took us past the old station.");
    await expect(popup).toContainText("A different route taken instead of the usual or direct one.");
    await popup.locator("[data-owh-popup-wordbook-toggle]").click();
    await expect(practice.locator(".owh-highlight[data-owh-canonical='detour']")).toBeVisible();

    await next.click();
    await expect(progress).toHaveText("Step 3 of 5");
    await expect(popup).toBeHidden();
    await practice.locator(".owh-highlight[data-owh-canonical='resilient']").press("Enter");
    await expectContext("A resilient little garden grew beside the path, even after the storm.");
    await expect(popup).toContainText("Able to recover after something difficult happens.");
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();
    const improvise = practice.locator("#practice-improvise");
    const selectedText = () => improvise.evaluate(() => window.getSelection()?.toString() ?? "");
    await expect(modifierKeycap).toBeVisible();
    const modifier = (await modifierKeycap.textContent()) === "⌘" ? "Meta" : "Control";
    await page.keyboard.down(modifier);
    try {
      await expect(modifierKeycap).toHaveAttribute("data-pressed", "");
      await improvise.dblclick();
      await expect(modifierKeycap).toHaveAttribute("data-pressed", "");
    } finally {
      await page.keyboard.up(modifier);
    }
    await expect(modifierKeycap).not.toHaveAttribute("data-pressed", "");
    expect(await selectedText()).toBe("");
    const saved = practice.locator(".owh-highlight[data-owh-canonical='improvise']");
    const status = practice.locator("[data-owh-quick-add-status]");
    await expect(saved).toBeVisible();
    await expect(popup).toBeHidden();
    await expect(status).toHaveCount(0);
    await saved.dblclick({ modifiers: ["ControlOrMeta"] });
    expect(await selectedText()).toBe("");
    await expect(saved).toHaveCount(0);
    await expect(status).toHaveCount(0);
    expect(await selectedText()).toBe("");

    // Reuse the same gesture on the same page to return the mastered word to Learning.
    await improvise.dblclick({ modifiers: ["ControlOrMeta"] });
    await expect(saved).toBeVisible();
    await expect(status).toHaveCount(0);
    await expect(popup).toBeHidden();
    expect(await selectedText()).toBe("");

    await next.click();
    await expect(page.getByRole("heading", { name: "Read with Word Wise" })).toBeFocused();
    await expect(progress).toHaveText("Step 4 of 5");
    const wordWiseKeycap = page.locator("#practice-wordwise-modifier");
    const hoverGloss = practice.locator("[data-owh-inline-gloss-layer='document'][data-owh-inline-gloss-layout='hover']");
    const wordWiseHighlights = practice.locator(".owh-highlight");
    const pageGlosses = practice.locator(".owh-highlight[data-owh-inline-gloss-layout='page']");
    await expect(modifierKeycap).toBeHidden();
    await expect(wordWiseKeycap).toBeVisible();
    await expect(wordWiseKeycap).toHaveText(modifier === "Meta" ? "⌘" : "Ctrl");
    await expect(wordWiseKeycap).not.toHaveAttribute("data-pressed", "");
    await expect(wordWiseHighlights).toHaveCount(3);
    for (const [term, gloss] of [
      ["detour", "a different route"],
      ["improvise", "find a way without a plan"],
      ["change of plans", "a switch to another plan"]
    ]) {
      await practice.locator(`.owh-highlight[data-owh-canonical='${term}']`).hover();
      await expect(hoverGloss).toHaveAttribute("data-owh-gloss-term", term);
      await expect(hoverGloss).toHaveText(gloss);
      await expect(pageGlosses).toHaveCount(0);
    }
    await practice.getByRole("heading", { name: "The scenic route" }).click();
    await expect(hoverGloss).toHaveCount(0);
    await page.keyboard.press(modifier);
    await page.keyboard.press(modifier);
    await expect(pageGlosses).toHaveCount(3);
    await expect(popup).toBeHidden();

    await page.keyboard.down(modifier);
    try {
      await expect(wordWiseKeycap).toHaveAttribute("data-pressed", "");
    } finally {
      await page.keyboard.up(modifier);
    }
    await expect(wordWiseKeycap).not.toHaveAttribute("data-pressed", "");
    await page.keyboard.press("Escape");
    await expect(pageGlosses).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await next.click();
    await expect(page.getByRole("heading", { name: "Learn from YouTube captions" })).toBeFocused();
    await expect(progress).toHaveText("Step 5 of 5");
    await expect(wordWiseKeycap).toBeHidden();
    await expect(next).toBeHidden();
    await expect(practice.getByText("YouTube", { exact: true })).toBeVisible();
    await expect(practice.locator("svg.practice-caption-scene")).toBeVisible();
    await expect(practice.locator("audio, video[src], video[controls], video[autoplay], video source")).toHaveCount(0);
    const captionLines = practice.locator(".caption-window .caption-visual-line");
    const openingCue = ["Stay curious.", "Look out the window."];
    await expect(captionLines).toHaveText(openingCue);
    await expect(practice.locator("[data-owh-caption-visual='curious']")).toBeVisible();
    await expect(practice.locator(".caption-window .owh-highlight")).toHaveCount(0);

    const train = practice.locator(".practice-scene-train");
    await expect(train).toHaveCSS("animation-name", "none");
    await practice.locator("#movie_player").hover({ position: { x: 12, y: 12 } });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(train).toHaveCSS("animation-play-state", "paused");
    await practice.locator("[data-owh-interaction-target='caption-highlight'][aria-label='Look up curious']").hover();
    await expect(train).toHaveCSS("animation-play-state", "paused");
    await lookup.click();
    await expectContext("Stay curious.");
    await expect(popup).toContainText("Eager to learn or know more about something.");
    await expect(captionLines).toHaveText(openingCue);
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();

    await progress.hover();
    await expect(train).toHaveCSS("animation-play-state", "running");
    await expect(captionLines).toHaveText(["The river winds", "through the valley."]);
    await expect(practice.locator("[data-owh-caption-visual='valley']")).toBeVisible();

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(progress).toHaveText("Step 4 of 5");
    await expect(wordWiseKeycap).not.toHaveAttribute("data-pressed", "");
    await expect(pageGlosses).toHaveCount(0);
    await next.click();
    await page.getByRole("link", { name: "Finish guide" }).click();
    await expect(page).toHaveURL(`${origin}/history.html`);
    await expect(page.getByRole("heading", { name: "No learning history yet" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("guide can be skipped and reopened from History and Settings in the user's interface language", async () => {
  const { context } = await launchExtensionContext();
  try {
    const { page, origin } = await findInstallGuide(context);
    await page.getByRole("link", { name: "Skip guide" }).click();
    await expect(page).toHaveURL(`${origin}/history.html`);
    await page.getByRole("link", { name: "Quick guide" }).click();
    await expect(page.getByRole("button", { name: "Start guide" })).toBeEnabled();

    await setExtensionStorage(context, { uiLocale: "ar-SA", explanationLocale: "ar-SA" });
    await page.setViewportSize({ width: 375, height: 700 });
    await page.goto(`${origin}/options.html`);
    await page.getByRole("link", { name: "دليل البدء السريع" }).click();
    await expect(page).toHaveURL(`${origin}/onboarding.html`);
    await expect(page.locator("html")).toHaveAttribute("lang", "ar-SA");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const practice = page.frameLocator("#practice-frame iframe");
    await practice.locator(".owh-highlight[data-owh-canonical='curiosity']").press("Enter");
    const popup = practice.locator("[data-owh-popup]");
    await expect(popup).toHaveAttribute("data-context-state", "success");
    const detailed = popup.locator("[data-owh-context-stage='localized'] [data-owh-markdown]");
    await popup.getByRole("button", { name: "إظهار شرح متعمّق" }).click();
    await expect(detailed).toBeVisible();
    await expect(detailed).toHaveAttribute("lang", "ar-SA");
    await expect(detailed).toHaveAttribute("dir", "rtl");
    await expect(detailed).toContainText("الفضول هو الدافع");
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();

    const start = page.getByRole("button", { name: "ابدأ الدليل" });
    const primary = page.locator(".tour-actions .primary:not([inert])");
    await expect(start).toBeEnabled();
    await start.scrollIntoViewIfNeeded();
    const startBounds = await start.boundingBox();
    expect(startBounds).not.toBeNull();
    await start.click();
    await expect(page.getByRole("heading", { name: "ابحث عن كلمة أو عبارة" })).toBeFocused();
    await expect.poll(() => primary.boundingBox()).toEqual(startBounds);
    for (const scenario of ["wordbook", "wordwise", "captions"]) {
      await primary.click();
      await expect(page.locator(`[data-tour-step="${scenario}"] h2`)).toBeFocused();
      await expect.poll(() => primary.boundingBox()).toEqual(startBounds);
    }
    await expect(page.locator("#tour-finish")).toBeVisible();
    await page.locator("#tour-back").click();
    await expect(page.locator('[data-tour-step="wordwise"] h2')).toBeFocused();
    await expect(page.locator("#practice-wordwise-modifier")).toBeVisible();
    await expect(page.locator('[data-practice-step="wordwise"] p')).toContainText("مرّر المؤشر فوق أي كلمة أو عبارة مميّزة");
    await expect.poll(() => primary.boundingBox()).toEqual(startBounds);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  } finally {
    await context.close();
  }
});
