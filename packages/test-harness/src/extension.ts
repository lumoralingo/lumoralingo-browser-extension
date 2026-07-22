import { chromium, type BrowserContext } from "@playwright/test";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getExtensionDir, tempDir } from "./paths.js";

const configReadyByContext = new WeakMap<BrowserContext, Promise<void>>();

export interface LaunchedExtensionContext {
  context: BrowserContext;
  userDataDir: string;
}

export async function launchExtensionContext(): Promise<LaunchedExtensionContext> {
  const extensionDir = getExtensionDir();
  await validateTestExtensionDist(extensionDir);
  const userDataDir = join(tempDir, `chrome-profile-${randomUUID()}`);
  await mkdir(userDataDir, { recursive: true });

  let context: BrowserContext;
  try {
    const extensionArgument = extensionDir.replaceAll("\\", "/");
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: true,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        `--disable-extensions-except=${extensionArgument}`,
        `--load-extension=${extensionArgument}`
      ]
    });
  } catch (error) {
    await removeProfileDirectory(userDataDir);
    throw error;
  }
  installProfileCleanup(context, userDataDir);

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
  await ensureExtensionConfigReady(context, serviceWorker);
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

async function ensureExtensionConfigReady(
  context: BrowserContext,
  serviceWorker: Awaited<ReturnType<typeof getExtensionServiceWorker>>
): Promise<void> {
  const existing = configReadyByContext.get(context);
  if (existing) {
    return existing;
  }

  const ready = sendEnsureConfigReady(context, new URL(serviceWorker.url()).host);
  configReadyByContext.set(context, ready);
  try {
    await ready;
  } catch (error) {
    configReadyByContext.delete(context);
    throw error;
  }
}

async function sendEnsureConfigReady(
  context: BrowserContext,
  extensionId: string
): Promise<void> {
  const sender = await context.newPage();
  try {
    await sender.goto(`chrome-extension://${extensionId}/manifest.json`);
    await sender.evaluate(`
      new Promise((resolve, reject) => {
        const extensionChrome = globalThis.chrome;
        extensionChrome.runtime.sendMessage({ type: "OWH_GET_CONFIG" }, (response) => {
          const error = extensionChrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          if (!response?.ok) {
            reject(new Error(response?.error ?? "Extension configuration initialization failed."));
            return;
          }
          resolve();
        });
      })
    `);
  } finally {
    await sender.close();
  }
}

async function validateTestExtensionDist(extensionDir: string): Promise<void> {
  const manifestPath = join(extensionDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    content_scripts?: Array<{ js?: unknown }>;
  };
  const contentScripts = (manifest.content_scripts ?? []).flatMap((entry) =>
    Array.isArray(entry.js) ? entry.js.filter((value): value is string => typeof value === "string") : []
  );
  for (const fileName of ["text-source-runtime.js", "text-source-test-bridge.js"]) {
    if (!contentScripts.includes(fileName)) {
      throw new Error(`Test extension manifest is missing ${fileName}. Run pnpm build:extension.`);
    }
    await readFile(join(extensionDir, fileName), "utf8");
  }

  const buildConfig = await readFile(join(extensionDir, "build-config.js"), "utf8");
  if (!/"mode"\s*:\s*"test"/.test(buildConfig)) {
    throw new Error("Extension automation requires a test-mode dist. Run pnpm build:extension.");
  }
}

function installProfileCleanup(context: BrowserContext, userDataDir: string): void {
  const closeContext = context.close.bind(context);
  let closePromise: Promise<void> | undefined;
  context.close = (...args: Parameters<BrowserContext["close"]>): Promise<void> => {
    closePromise ??= closeContext(...args).finally(() => removeProfileDirectory(userDataDir));
    return closePromise;
  };
}

async function removeProfileDirectory(userDataDir: string): Promise<void> {
  await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
