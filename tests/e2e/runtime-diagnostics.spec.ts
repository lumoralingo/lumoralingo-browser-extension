import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext } from "@playwright/test";
import { startBenchSite, type StartedBenchSite } from "../../apps/bench-site/src/server.js";
import {
  getExtensionId,
  launchExtensionContext,
  setExtensionStorage
} from "../../packages/test-harness/src/extension.js";
import { validateRuntimeDiagnosticBundle } from "../../tools/inspect-runtime-diagnostics.js";

let benchSite: StartedBenchSite;
let context: BrowserContext;
let extensionId: string;

test.beforeAll(async () => {
  benchSite = await startBenchSite();
  const launched = await launchExtensionContext();
  context = launched.context;
  extensionId = await getExtensionId(context);
});

test.afterAll(async () => {
  await context?.close();
  await benchSite?.close();
});

test("Diagnose is opt-in, mounts the right-edge panel, rotates status, and exports a redacted bundle", async () => {
  const optionsPage = await context.newPage();
  await optionsPage.goto(`chrome-extension://${extensionId}/options.html#section-diagnostics`);
  const diagnoseToggle = optionsPage.locator("#runtimeDiagnosticsEnabled");
  await expect(diagnoseToggle).not.toBeChecked();
  await expect(optionsPage.locator("#runtime-diagnostics-recording")).toContainText("Off");
  await expect(optionsPage.locator("#runtime-diagnostics-events")).toContainText("/2,500");

  const page = await context.newPage();
  await page.goto(`${benchSite.baseUrl}/cases/basic-article.html`);
  await expect(page.locator("#__owh_runtime_diagnostics_panel__")).toHaveCount(0);

  await diagnoseToggle.check();
  await expect(optionsPage.locator("#runtime-diagnostics-recording")).toContainText("Recording");
  await expect(page.locator("#__owh_runtime_diagnostics_panel__")).toBeAttached();
  const panelHost = page.locator("#__owh_runtime_diagnostics_panel__");
  await expect(panelHost).toHaveAttribute("data-owh-owned-ui", "runtime-diagnostics");
  await page.addStyleTag({
    content: `#__owh_runtime_diagnostics_panel__ {
      display: none !important;
      position: static !important;
      right: 500px !important;
      z-index: 1 !important;
    }`
  });
  expect(await panelHost.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      display: style.display,
      position: style.position,
      right: style.right,
      zIndex: style.zIndex
    };
  })).toEqual({
    display: "block",
    position: "fixed",
    right: "0px",
    zIndex: "2147483647"
  });

  await page.reload();
  await expect(page.locator("#__owh_runtime_diagnostics_panel__")).toBeAttached();
  await expect.poll(async () => {
    await optionsPage.locator("#refresh-runtime-diagnostics").click();
    const text = await optionsPage.locator("#runtime-diagnostics-events").textContent();
    return Number(text?.match(/^(\d+)\//)?.[1] ?? 0);
  }).toBeGreaterThan(0);

  const downloadPromise = optionsPage.waitForEvent("download");
  await optionsPage.locator("#export-runtime-diagnostics").click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const bundle = JSON.parse(await readFile(downloadPath!, "utf8")) as {
    kind: string;
    privacy: Record<string, boolean>;
    capture: {
      recordingEnabled: boolean;
      eventCount: number;
      maxEventCount: number;
      maxBytes: number;
      retentionHours: number;
    };
    events: unknown[];
    liveSnapshots: unknown[];
  };
  expect(validateRuntimeDiagnosticBundle(bundle)).toEqual([]);
  expect(bundle.kind).toBe("lumoralingo-runtime-diagnostics");
  expect(bundle.privacy).toMatchObject({
    redacted: true,
    containsPageText: false,
    containsUrls: false,
    containsTitles: false,
    containsCredentials: false,
    containsAccountIdentity: false,
    containsMediaIdentity: false
  });
  expect(bundle.capture).toMatchObject({
    recordingEnabled: true,
    maxEventCount: 2500,
    maxBytes: 1_500_000,
    retentionHours: 24
  });
  expect(bundle.capture.eventCount).toBeGreaterThan(0);
  expect(bundle.events.length).toBe(bundle.capture.eventCount);
  expect(bundle.liveSnapshots.length).toBeGreaterThan(0);

  const serialized = JSON.stringify(bundle);
  for (const privateValue of [
    "Basic Article Case",
    "A resilient team studies context before each release.",
    "The art workshop ran after lunch.",
    `${benchSite.baseUrl}/cases/basic-article.html`
  ]) {
    expect(serialized).not.toContain(privateValue);
  }

  await diagnoseToggle.uncheck();
  await expect(optionsPage.locator("#runtime-diagnostics-recording")).toContainText("Off");
  await expect(page.locator("#__owh_runtime_diagnostics_panel__")).toHaveCount(0);
});

test("diagnostic exports target the main document instead of racing iframe replies", async () => {
  await setExtensionStorage(context, { inlineGlossEnabled: true });
  const page = await context.newPage();
  const optionsPage = await context.newPage();
  const worker = context.serviceWorkers()[0]!;
  await worker.evaluate(`(() => {
    const original = chrome.tabs.sendMessage.bind(chrome.tabs);
    globalThis.__diagnosticMainFrameRequests = [];
    globalThis.__restoreDiagnosticSendMessage = () => { chrome.tabs.sendMessage = original; };
    chrome.tabs.sendMessage = (tabId, message, options) => {
      if (message?.type === 'OWH_GET_REDACTED_RUNTIME_DIAGNOSTICS') {
        globalThis.__diagnosticMainFrameRequests.push(options?.frameId === 0);
      }
      return original(tabId, message, options);
    };
  })()`);
  try {
    await page.goto(`${benchSite.baseUrl}/cases/iframe-same-origin.html`);
    await expect.poll(() => page.frames().length).toBeGreaterThan(1);
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html#section-diagnostics`);
    const downloadPromise = optionsPage.waitForEvent("download");
    await optionsPage.locator("#export-runtime-diagnostics").click();
    const download = await downloadPromise;
    const bundle = JSON.parse(await readFile((await download.path())!, "utf8")) as {
      configuration: { inlineGlossEnabled: boolean };
      liveSnapshots: Array<{ topFrame: boolean; configuration: { inlineGlossEnabled: boolean } }>;
    };
    expect(validateRuntimeDiagnosticBundle(bundle)).toEqual([]);
    const targetedMainFrames = await worker.evaluate<boolean[]>("globalThis.__diagnosticMainFrameRequests");
    expect(targetedMainFrames.length).toBeGreaterThan(0);
    expect(targetedMainFrames.every(Boolean)).toBe(true);
    expect(bundle.configuration.inlineGlossEnabled).toBe(true);
    expect(bundle.liveSnapshots.length).toBeGreaterThan(0);
    expect(bundle.liveSnapshots.every((snapshot) => snapshot.topFrame)).toBe(true);
  } finally {
    await worker.evaluate("globalThis.__restoreDiagnosticSendMessage()");
    await page.close();
    await optionsPage.close();
    await setExtensionStorage(context, { inlineGlossEnabled: false });
  }
});
