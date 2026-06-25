import { expect, test } from "@playwright/test";

test("Playwright can launch the installed Chrome channel", async ({ page }) => {
  await page.setContent("<main>environment ready</main>");

  await expect(page.locator("main")).toHaveText("environment ready");
});

