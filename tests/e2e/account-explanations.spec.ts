import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { startMockBackend, type StartedMockBackend } from "../../apps/mock-backend/src/server.js";
import { readDiagnostics } from "../../packages/test-harness/src/diagnostics.js";
import { getExtensionId, launchExtensionContext, setExtensionStorage } from "../../packages/test-harness/src/extension.js";

const consentPath = "/api/settings/ai-consent";
const contextPath = "/api/sentence-study/explain-word";
const selectionPath = "/api/dictionary/explain-selection";
const customPath = "/v1/llm/chat/completions";
const fixtureSentence = "We stay resilient under pressure.";
const zhConsentCopy = "请前往 LumoraLingo → 设置 → AI 权限，开启短语讲解";
let backend: StartedMockBackend;
let context: BrowserContext;
let settings: Page;

async function signIn() {
  backend = await startMockBackend({ port: 0 });
  ({ context } = await launchExtensionContext());
  await setExtensionStorage(context, {
    backendBaseUrl: backend.apiBaseUrl,
    authToken: "test-token",
    enabledDictionaryProviderIds: ["backend"],
    enableAllSites: false,
    siteAllowlist: ["127.0.0.1"],
    diagnosticsEnabled: true,
    uiLocale: "en-US",
    explanationLocale: "zh-CN"
  });
  settings = await context.newPage();
  await settings.goto(`chrome-extension://${await getExtensionId(context)}/options.html`);
  await settings.locator("#lumoraBackendOrigin").fill(backend.baseUrl);
  await settings.locator("#lumora-login").click();
  await expect(settings.locator("#lumora-signed-in-status")).toHaveText("Signed in");
}

async function openArticle(precedingSentence = "Other notes first.") {
  const article = await context.newPage();
  const url = `${backend.baseUrl}/reading`;
  await article.route(url, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><title>Local fixture title</title><article>
      <p>${precedingSentence} We stay <span id="word">resilient</span> under pressure. Other notes follow.</p>
      <p>We can <span id="selection">take stock</span> during a break.</p>
    </article>`
  }));
  await article.goto(url);
  await readDiagnostics(article);
  return article;
}

async function lookupWord(article: Page) {
  // Hovering the account highlight also asks for Word Wise consent, independently of lookup.
  await article.locator("#word .owh-highlight").press("Enter");
  return article.locator("[data-owh-popup]");
}

async function lookupSelection(article: Page) {
  const point = await article.locator("#selection").evaluate((element) => {
    const { left, right, top, height } = element.getBoundingClientRect();
    return { start: left, end: right, y: top + height / 2 };
  });
  await article.mouse.move(point.start, point.y);
  await article.mouse.down();
  await article.mouse.move(point.end, point.y, { steps: 8 });
  await article.mouse.up();
  await article.locator("[data-owh-lookup-trigger]").click();
  return article.locator("[data-owh-popup]");
}

async function setConsent(enabled: boolean, delayMs = 0) {
  const response = await fetch(`${backend.baseUrl}/__lumora-phrase-ai`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled, delayMs })
  });
  expect(response.ok).toBe(true);
}

const requestsFor = (path: string) => backend.requests.filter((request) => request.path === path);

async function expandAccountStages(ai: Locator, text: string) {
  const simple = ai.getByRole("button", { name: "Show Simple explanation" });
  const detailed = ai.getByRole("button", { name: "Show Deep explanation" });
  const simpleStage = ai.locator("[data-owh-context-stage='simple-english']");
  const localizedStage = ai.locator("[data-owh-context-stage='localized']");
  await expect(ai.locator("[data-owh-context-stage-toggle]")).toHaveCount(2);
  await expect(simpleStage).toBeHidden();
  await expect(localizedStage).toBeHidden();
  await simple.click();
  await expect(simpleStage).toBeVisible();
  await expect(simpleStage).toContainText(`A simpler explanation for ${text}.`);
  await detailed.click();
  await expect(localizedStage).toBeVisible();
  await expect(localizedStage).toContainText("这是详细解释。");
}

test.afterEach(async () => {
  await context?.close();
  await backend?.close();
});

test("signed-in lookups stream account AI without a profile and check consent again on a warm dictionary lookup", async () => {
  await signIn();
  const source = settings.getByRole("combobox", { name: "Lookup explanation source" });
  await expect(source).toBeEnabled();
  await expect(source).toHaveValue("account");
  await setConsent(true, 1_000);
  const article = await openArticle();
  const popup = await lookupWord(article);
  const ai = popup.locator("[data-owh-lookup-slot='context']");
  const dictionary = popup.locator("[data-owh-lookup-slot='providers']");
  const english = ai.locator("[data-owh-context-stage='english']");
  await expect(ai).toHaveAttribute("data-state", "streaming");
  await expect(english).toContainText("Account contextual explanation");
  await expect(english).not.toContainText("for resilient");
  await expect(dictionary).toHaveAttribute("data-state", "success");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(english).toContainText("Account contextual explanation for resilient.");
  await expect(ai).toContainText("LumoraLingo");
  await expandAccountStages(ai, "resilient");
  expect(requestsFor(contextPath).map(({ method, body }) => ({ method, body }))).toEqual([{
    method: "POST",
    body: { text: "resilient", sentence: fixtureSentence, learning_language: "en", content_language: "en", explanation_locale: "zh-CN" }
  }]);
  expect(requestsFor(contextPath)[0].headers.authorization).toMatch(/^Bearer lumora-access-token-/u);
  expect(requestsFor(contextPath)[0].headers.referer).toBeUndefined();
  expect(requestsFor(selectionPath)).toHaveLength(0);
  expect(requestsFor(customPath)).toHaveLength(0);
  const cache = await context.serviceWorkers()[0].evaluate(`chrome.storage.local.get("lookupCacheByWord")`);
  expect(JSON.stringify(cache)).toContain("resilient");
  expect(JSON.stringify(cache)).not.toContain("Account contextual explanation");

  await article.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await setConsent(false);
  // Switch only the UI language; the finished dictionary lookup stays reusable.
  await setExtensionStorage(context, { uiLocale: "zh-CN" });
  await article.reload();
  await readDiagnostics(article);
  const dictionaryRequestCount = requestsFor("/api/dictionary/sources/lookup/resilient").length;
  await lookupWord(article);
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(ai.locator("[data-owh-progress-error]")).toHaveText(zhConsentCopy);
  await expect(dictionary).toHaveAttribute("data-state", "success");
  await expect(ai).not.toContainText("Account contextual explanation");
  expect(requestsFor("/api/dictionary/sources/lookup/resilient")).toHaveLength(dictionaryRequestCount);
  expect(requestsFor(contextPath)).toHaveLength(1);
  expect(requestsFor(consentPath).map(({ method, query, body }) => ({ method, query, body }))).toEqual([
    { method: "GET", query: {}, body: null }, { method: "GET", query: {}, body: null }
  ]);
});

test("streaming selection-only stages send no sentence even after refreshing the account session", async () => {
  await signIn();
  await settings.getByText("Provider credentials and advanced settings", { exact: true }).click();
  await settings.locator("#sendContext").uncheck();
  await expect(settings.locator("#status")).toHaveText("Saved automatically.");
  await setConsent(true, 1_000);
  const article = await openArticle();
  await fetch(`${backend.baseUrl}/__expire-lumora-access`, { method: "POST" });
  const popup = await lookupSelection(article);
  const ai = popup.locator("[data-owh-lookup-slot='context']");
  const english = ai.locator("[data-owh-context-stage='english']");
  await expect(ai).toHaveAttribute("data-state", "streaming");
  await expect(english).toContainText("Account selection explanation");
  await expect(english).not.toContainText("for take stock");
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(english).toContainText("Account selection explanation for take stock.");
  await expandAccountStages(ai, "take stock");
  expect(requestsFor(selectionPath).map((request) => request.body)).toEqual([
    { text: "take stock", stage: "brief", learning_language: "en", content_language: "en", explanation_locale: "zh-CN" }
  ]);
  expect(requestsFor(contextPath)).toHaveLength(0);
  expect(requestsFor("/api/auth/extension/token").map((request) => request.body)).toContainEqual({
    grant_type: "refresh_token", client_id: "lumoralingo-extension", refresh_token: "[redacted]"
  });
});

test("ambiguous context sends only the term, and Off stops lookup explanations without changing Word Wise", async () => {
  await signIn();
  await setConsent(true);
  const article = await openArticle("Another resilient team signed up.");
  const popup = await lookupWord(article);
  await expect(popup.locator("[data-owh-lookup-slot='context']")).toContainText("Account selection explanation for resilient.");
  expect(requestsFor(selectionPath).map((request) => request.body)).toEqual([
    { text: "resilient", stage: "brief", learning_language: "en", content_language: "en", explanation_locale: "zh-CN" }
  ]);
  expect(requestsFor(contextPath)).toHaveLength(0);

  await article.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  const source = settings.getByRole("combobox", { name: "Lookup explanation source" });
  await source.selectOption("off");
  await expect(settings.locator("#status")).toHaveText("Saved automatically.");
  await settings.reload();
  await expect(source).toHaveValue("off");
  await expect(settings.locator("#inlineGlossEnabled")).toBeChecked();
  await expect(settings.locator("#inlineGlossSource")).toHaveValue("account");
  await article.reload();
  await readDiagnostics(article);
  await lookupWord(article);
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup.locator("[data-owh-context-explanation]")).toHaveCount(0);
  expect(requestsFor(consentPath)).toHaveLength(1);
  expect(requestsFor(selectionPath)).toHaveLength(1);
});

test("signing out cancels an open account stream and no more explanations are requested", async () => {
  await signIn();
  await setConsent(true, 9_000);
  const article = await openArticle();
  const popup = await lookupWord(article);
  await expect(popup.locator("[data-owh-lookup-slot='context']")).toHaveAttribute("data-state", "streaming");
  // Sign out without focusing a different tab: the pending stream is still attached to the article.
  const result = await settings.evaluate(`chrome.runtime.sendMessage({ type: "OWH_LUMORA_LOGOUT" })`);
  expect(result).toMatchObject({ ok: true });
  await expect(popup).toBeHidden();
  await expect.poll(async () => {
    const response = await fetch(`${backend.baseUrl}/__lumora-phrase-ai`);
    return (await response.json()).aborted;
  }).toBe(1);
  await lookupWord(article);
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup.locator("[data-owh-context-explanation]")).toHaveCount(0);
  expect(requestsFor(contextPath)).toHaveLength(1);
});

test("the source picker preserves a legacy custom choice and uses only the selected provider", async () => {
  await signIn();
  const profile = {
    id: "fixture-custom-profile", name: "Fixture Custom", presetId: "custom-openai", protocol: "openai-compatible",
    baseUrl: backend.apiBaseUrl, endpointPath: "llm/chat/completions", apiKey: "llm-profile-key",
    model: "mock-context-model", reasoning: "none", timeoutMs: 5_000, apiKeyRequired: true
  };
  await setExtensionStorage(context, {
    accountExplanationsEnabled: true,
    llmEnabled: true,
    activeLlmProfileId: profile.id,
    llmProfiles: [profile]
  });
  await settings.reload();
  const source = settings.getByRole("combobox", { name: "Lookup explanation source" });
  await expect(source).toHaveValue("custom"); // Both old switches were on; custom wins.
  const storedFlags = () => settings.evaluate("chrome.storage.local.get(['accountExplanationsEnabled', 'llmEnabled'])");
  await source.selectOption("account");
  await expect.poll(storedFlags).toEqual({ accountExplanationsEnabled: true, llmEnabled: false });
  await source.selectOption("custom");
  await expect.poll(storedFlags).toEqual({ accountExplanationsEnabled: false, llmEnabled: true });
  await expect(settings.locator("#inlineGlossSource")).toHaveValue("account");
  const article = await openArticle();
  const popup = await lookupWord(article);
  await expect(popup.locator("[data-owh-context-stage='english']")).toContainText("In this context");
  await expect(popup).toHaveAttribute("data-state", "success");
  expect(requestsFor(customPath)).toHaveLength(1);
  expect(requestsFor(customPath)[0].headers.authorization).toBe("Bearer llm-profile-key");

  // An unconfigured custom provider stays selected and never sends a lookup to the account.
  await setExtensionStorage(context, { llmProfiles: [{ ...profile, apiKey: "" }] });
  await settings.reload();
  await expect(source).toHaveValue("custom");
  await article.reload();
  await readDiagnostics(article);
  await lookupWord(article);
  await expect(popup).toHaveAttribute("data-state", "success");
  await expect(popup.locator("[data-owh-context-explanation]")).toHaveCount(0);
  expect(requestsFor(customPath)).toHaveLength(1);
  expect(requestsFor(consentPath)).toHaveLength(0);
  expect(requestsFor(contextPath)).toHaveLength(0);
});
