import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { getExtensionId, setExtensionStorage } from "../packages/test-harness/src/extension.js";
import { getExtensionDir } from "../packages/test-harness/src/paths.js";

// The original English SVGs own the timeline, pointer, sample articles, English
// glosses and train. Only these named layers contain language-dependent UI.
async function captureLayer(page: Page, svg: string, id: string) {
  const slot = new RegExp(`<g id="${id}"[^>]*>\\s*(<image [^>]+/>)`).exec(svg)?.[1];
  assert(slot, `Missing image layer: ${id}`);
  const size = (key: string) => Number(new RegExp(` ${key}="([\\d.]+)"`).exec(slot)?.[1]);
  const clip = { x: size("x"), y: size("y"), width: size("width"), height: size("height") };
  // Wait for hover/selection transitions without resetting the train's infinite clock.
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime));
    await Promise.allSettled(finite.map(a => a.finished));
  });
  const png = await page.screenshot({ clip });
  return svg.replace(slot, () => slot.replace(/href="[^"]+"/, `href="data:image/png;base64,${png.toString("base64")}"`));
}

async function previousCaption(page: Page, svg: string) {
  // Advance the real practice scene's clock, then match the paused train in the master.
  const seek = (time: number) => page.evaluate(ms => {
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSAnimation && animation.animationName.startsWith("practice-")) animation.currentTime = ms;
    }
  }, time);
  await page.locator('[data-owh-caption-visual="curious"]').waitFor();
  await seek(3500);
  await page.locator('[data-owh-interaction-target="caption-highlight"][aria-label*="valley"]').hover();
  const history = page.locator("[data-owh-caption-history-window]");
  const previous = history.locator('[data-owh-caption-history-word][aria-label*="curious"]');
  await previous.waitFor();
  await seek(5250.358);
  svg = await captureLayer(page, svg, "current-word");
  await history.hover({ position: { x: 90, y: 69 } });
  svg = await captureLayer(page, svg, "previous-caption");
  await previous.hover();
  svg = await captureLayer(page, svg, "previous-word");
  await previous.click();
  const lens = page.locator("[data-owh-lookup-trigger]");
  await lens.waitFor();
  svg = await captureLayer(page, svg, "magnifier");
  await lens.hover();
  return captureLayer(page, svg, "magnifier-hover");
}

async function explanation(page: Page, svg: string, locale: string, isCaption: boolean) {
  const layer = isCaption ? "meaning" : "definition";
  await page.locator("[data-owh-lookup-trigger]").click();
  const popup = page.locator('[data-owh-popup][data-state="success"]');
  const toggle = popup.locator("[data-owh-context-localized-toggle]");
  await toggle.waitFor();
  await page.mouse.move(16, 155);
  const button = await toggle.boundingBox();
  assert(button, "Missing detailed explanation button");
  const quick = await page.screenshot({ clip: { x: 0, y: 0, width: 440, height: 396 } });
  // Fold the dictionary so the translated note fits without scrolling.
  await popup.locator('[data-owh-dictionary-source-toggle][aria-expanded="true"]').click();
  await toggle.click();
  await page.mouse.move(16, 155);
  await popup.locator(`[data-owh-context-localized] [lang="${locale}"]`).waitFor();
  assert(await popup.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.getBoundingClientRect().bottom < 396),
    `Explanation clipped in ${locale}/${layer}`);
  svg = await captureLayer(page, svg, layer);

  // The popup's existing group controls visibility. Show the tap on Deep
  // explanation during that interval; reduced motion keeps the expanded result.
  const tap = isCaption ? 72 : 40;
  const css = `  @media (prefers-reduced-motion: no-preference) {
    #quick-note { animation: quick-note 8.4s linear 0s infinite; }
    #show-note { animation: show-note 8.4s ease-in-out 0s infinite; }
  }
  @keyframes quick-note {
    0%, ${tap}% { opacity: 1; }
    ${tap + 0.8}%, 100% { opacity: 0; }
  }
  @keyframes show-note {
    0%, ${tap - 6}% { opacity: 0; transform: translate(-32px, 16px); }
    ${tap - 2}% { opacity: 1; transform: translate(0, 0); }
    ${tap}% { opacity: 1; transform: scale(.8); }
    ${tap + 2}%, 100% { opacity: 0; transform: scale(1); }
  }`;
  const action = `<image id="quick-note" opacity="0" width="440" height="396" href="data:image/png;base64,${quick.toString("base64")}"/>
<g transform="translate(${Math.round(button.x + button.width / 2)} ${Math.round(button.y + button.height / 2)})">
  <use id="show-note" href="#press" opacity="0"/>
</g>`;
  return svg.replace("</style>", `${css}\n</style>`)
    .replace(new RegExp(`(<g id="${layer}"[^>]*>\\s*<image [^>]+/>)`), (_, image) => `${image}\n${action}`);
}

export async function renderDemoUi(locale: string, demos: Map<string, string>) {
  const dir = getExtensionDir();
  assert.match(readFileSync(join(dir, "build-config.js"), "utf8"), /"mode"\s*:\s*"prod"/, "Use a production build for README captures");
  const extension = dir.replaceAll("\\", "/");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, offline: true, locale, colorScheme: "light", reducedMotion: "no-preference",
    deviceScaleFactor: 2, viewport: { width: 440, height: 412 }, ignoreDefaultArgs: ["--disable-extensions"],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  try {
    await setExtensionStorage(context, { uiLocale: locale, explanationLocale: locale });
    const base = `chrome-extension://${await getExtensionId(context)}/onboarding-practice.html`;
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    for (const name of ["lookup", "captions"]) {
      let svg = demos.get(name)!;
      await page.mouse.move(434, 406); // Hovering the player on entry would pause the very first cue.
      await page.goto(`${base}#${name}`);
      await page.bringToFront();
      if (name === "captions") svg = await previousCaption(page, svg);
      else {
        const word = page.locator("[data-practice-select]").first();
        await word.dblclick();
        await page.locator(".is-selecting").waitFor({ state: "detached" });
      }
      demos.set(name, await explanation(page, svg, locale, name === "captions"));
      await page.goto("about:blank"); // A fragment-only change won't reload the practice scenario.
    }
  } finally {
    await context.close();
  }
}
