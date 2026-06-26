import { chromium, type BrowserContext } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getExtensionDir, tempDir } from "./paths.js";

export interface LaunchedExtensionContext {
  context: BrowserContext;
  userDataDir: string;
}

export async function launchExtensionContext(): Promise<LaunchedExtensionContext> {
  const extensionDir = getExtensionDir().replaceAll("\\", "/");
  const userDataDir = join(tempDir, `chrome-profile-${randomUUID()}`);
  await mkdir(userDataDir, { recursive: true });

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`
    ]
  });

  return {
    context,
    userDataDir
  };
}

export async function getExtensionId(context: BrowserContext): Promise<string> {
  const serviceWorker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 5000 }));
  return new URL(serviceWorker.url()).host;
}

export async function setExtensionStorage(context: BrowserContext, values: Record<string, unknown>): Promise<void> {
  const extensionId = await getExtensionId(context);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.evaluate((storageValues) => {
    return new Promise<void>((resolve, reject) => {
      const extensionChrome = (globalThis as typeof globalThis & {
        chrome: {
          runtime: { lastError?: { message: string } };
          storage: { local: { set: (values: unknown, callback: () => void) => void } };
        };
      }).chrome;
      extensionChrome.storage.local.set(storageValues, () => {
        const error = extensionChrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve();
      });
    });
  }, values);
  await page.close();
}
