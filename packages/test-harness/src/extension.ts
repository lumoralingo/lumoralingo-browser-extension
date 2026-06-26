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
  const serviceWorker = await getExtensionServiceWorker(context);
  return new URL(serviceWorker.url()).host;
}

export async function setExtensionStorage(context: BrowserContext, values: Record<string, unknown>): Promise<void> {
  const serviceWorker = await getExtensionServiceWorker(context);
  await waitForExtensionStorageDefaults(serviceWorker);
  await serviceWorker.evaluate(`
    new Promise((resolve, reject) => {
      const extensionChrome = globalThis.chrome;
      const storageValues = ${JSON.stringify(values)};
      extensionChrome.storage.local.set(storageValues, () => {
        const error = extensionChrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve();
      });
    })
  `);
}

async function getExtensionServiceWorker(context: BrowserContext) {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 5000 }));
}

async function waitForExtensionStorageDefaults(serviceWorker: Awaited<ReturnType<typeof getExtensionServiceWorker>>): Promise<void> {
  await serviceWorker.evaluate(`
    new Promise((resolve, reject) => {
      const extensionChrome = globalThis.chrome;
      const deadline = Date.now() + 5000;
      function poll() {
        extensionChrome.storage.local.get(["providerId"], (values) => {
          const error = extensionChrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          if (values.providerId !== undefined) {
            resolve();
            return;
          }
          if (Date.now() >= deadline) {
            reject(new Error("Timed out waiting for extension storage defaults."));
            return;
          }
          setTimeout(poll, 25);
        });
      }
      poll();
    })
  `);
}
