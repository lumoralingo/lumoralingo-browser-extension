const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};

const DEFAULTS = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  authToken: BUILD_CONFIG.authTokenDefault ?? "",
  authRefreshToken: BUILD_CONFIG.authRefreshTokenDefault ?? "",
  providerId: "free-dictionary-api",
  enabledDictionaryProviderIds: ["free-dictionary-api", "datamuse"],
  enabledTranslationProviderIds: BUILD_CONFIG.mode === "test" ? [] : ["mymemory-translate"],
  customHttpProviderConfig: "",
  targetLanguage: "zh-Hans",
  myMemoryEmail: "",
  googleTranslateApiKey: "",
  microsoftTranslatorApiKey: "",
  microsoftTranslatorRegion: "",
  deepLApiKey: "",
  deepLApiBaseUrl: "https://api-free.deepl.com/v2/translate",
  deepLXBaseUrl: "http://127.0.0.1:1188",
  deepLXApiKey: "",
  llmEnabled: false,
  llmProviderType: "openai-compatible",
  llmBaseUrl: "https://api.openai.com/v1",
  llmApiKey: "",
  llmModel: "gpt-4.1-mini",
  llmPrompt: "",
  llmTimeoutMs: 3500,
  lookupTimeoutMs: 5000,
  sendContext: true,
  diagnosticsEnabled: true,
  enableAllSites: false,
  enableLocalhostByDefault: Boolean(BUILD_CONFIG.enableLocalhostByDefaultDefault),
  siteAllowlist: [],
  siteBlocklist: []
};

const form = document.getElementById("options-form");
const statusNode = document.getElementById("status");
const wordListFileInput = document.getElementById("wordListFile");
const providerIdInput = document.getElementById("providerId");
const SECTION_STATE_KEY = "owh-options-collapsed-sections";

initializeSectionToggles();
void loadOptions();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveOptions({ requestPermissions: true });
  await refreshWordListStatus();
});

form.addEventListener("change", async (event) => {
  if (event.target === wordListFileInput) {
    return;
  }
  await saveOptions({ requestPermissions: shouldRequestPermissionsForChange(event.target) });
});

providerIdInput.addEventListener("input", () => {
  syncDictionaryCheckboxesToProviderId(providerIdInput.value.trim());
});

document.getElementById("test-connection").addEventListener("click", async () => {
  await chrome.storage.local.set(readForm());
  const response = await chrome.runtime.sendMessage({ type: "OWH_TEST_CONNECTION" });
  setStatus(response.ok ? "Connection ok." : `Connection failed (${response.status ?? "unknown"}).`);
});

document.getElementById("clear-cache").addEventListener("click", async () => {
  const response = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_LOOKUP_CACHE" });
  setStatus(response.ok ? "Cache cleared." : "Unable to clear cache.");
});

wordListFileInput.addEventListener("change", async () => {
  await importSelectedWordList();
});

document.getElementById("import-wordlist").addEventListener("click", async () => {
  await importSelectedWordList();
});

async function importSelectedWordList() {
  const file = wordListFileInput.files?.[0];
  if (!file) {
    return;
  }

  wordListFileInput.disabled = true;
  setStatus("Importing...");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "OWH_IMPORT_WORDLIST",
      fileName: file.name,
      text: await file.text()
    });
    if (!response.ok) {
      setStatus(response.error ?? "Import failed.");
      return;
    }
    setStatus(
      `Imported ${response.importedCount} words. Ignored ${response.ignoredCount}; duplicates ${response.duplicateCount}.`
    );
    await refreshWordListStatus();
  } finally {
    wordListFileInput.disabled = false;
    wordListFileInput.value = "";
  }
}

document.getElementById("export-unknown-txt").addEventListener("click", async () => {
  await exportUnknownWords("txt");
});

document.getElementById("export-unknown-json").addEventListener("click", async () => {
  await exportUnknownWords("json");
});

document.getElementById("clear-unknown").addEventListener("click", async () => {
  const response = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_UNKNOWN_WORDS" });
  setStatus(response.ok ? "Unknown words cleared." : response.error ?? "Unable to clear unknown words.");
  await refreshWordListStatus();
});

async function loadOptions() {
  const values = {
    ...DEFAULTS,
    ...(await chrome.storage.local.get(Object.keys(DEFAULTS)))
  };

  document.getElementById("backendBaseUrl").value = values.backendBaseUrl;
  document.getElementById("authToken").value = values.authToken;
  document.getElementById("authRefreshToken").value = values.authRefreshToken;
  document.getElementById("providerId").value = values.providerId;
  setCheckedValues("dictionaryProvider", values.enabledDictionaryProviderIds);
  setCheckedValues("translationProvider", values.enabledTranslationProviderIds);
  document.getElementById("customHttpProviderConfig").value = values.customHttpProviderConfig;
  document.getElementById("targetLanguage").value = values.targetLanguage;
  document.getElementById("myMemoryEmail").value = values.myMemoryEmail;
  document.getElementById("googleTranslateApiKey").value = values.googleTranslateApiKey;
  document.getElementById("microsoftTranslatorApiKey").value = values.microsoftTranslatorApiKey;
  document.getElementById("microsoftTranslatorRegion").value = values.microsoftTranslatorRegion;
  document.getElementById("deepLApiKey").value = values.deepLApiKey;
  document.getElementById("deepLApiBaseUrl").value = values.deepLApiBaseUrl;
  document.getElementById("deepLXBaseUrl").value = values.deepLXBaseUrl;
  document.getElementById("deepLXApiKey").value = values.deepLXApiKey;
  document.getElementById("llmEnabled").checked = Boolean(values.llmEnabled);
  document.getElementById("llmProviderType").value = values.llmProviderType;
  document.getElementById("llmBaseUrl").value = values.llmBaseUrl;
  document.getElementById("llmApiKey").value = values.llmApiKey;
  document.getElementById("llmModel").value = values.llmModel;
  document.getElementById("llmPrompt").value = values.llmPrompt;
  document.getElementById("llmTimeoutMs").value = String(values.llmTimeoutMs);
  document.getElementById("lookupTimeoutMs").value = String(values.lookupTimeoutMs);
  document.getElementById("siteAllowlist").value = Array.isArray(values.siteAllowlist) ? values.siteAllowlist.join("\n") : "";
  document.getElementById("siteBlocklist").value = Array.isArray(values.siteBlocklist) ? values.siteBlocklist.join("\n") : "";
  document.getElementById("diagnosticsEnabled").checked = Boolean(values.diagnosticsEnabled);
  document.getElementById("enableAllSites").checked = Boolean(values.enableAllSites);
  document.getElementById("enableLocalhostByDefault").checked = Boolean(values.enableLocalhostByDefault);
  document.getElementById("sendContext").checked = Boolean(values.sendContext);
  await refreshWordListStatus();
}

function readForm() {
  const enabledDictionaryProviderIds = checkedValues("dictionaryProvider");
  const enabledTranslationProviderIds = checkedValues("translationProvider");
  const providerId = document.getElementById("providerId").value.trim() || enabledDictionaryProviderIds[0] || "free-dictionary-api";
  return {
    backendBaseUrl: document.getElementById("backendBaseUrl").value.trim(),
    authToken: document.getElementById("authToken").value,
    authRefreshToken: document.getElementById("authRefreshToken").value,
    providerId,
    enabledDictionaryProviderIds:
      enabledDictionaryProviderIds.length > 0 || enabledTranslationProviderIds.length > 0 ? enabledDictionaryProviderIds : [providerId],
    enabledTranslationProviderIds,
    customHttpProviderConfig: document.getElementById("customHttpProviderConfig").value.trim(),
    targetLanguage: document.getElementById("targetLanguage").value.trim() || "zh-Hans",
    myMemoryEmail: document.getElementById("myMemoryEmail").value.trim(),
    googleTranslateApiKey: document.getElementById("googleTranslateApiKey").value,
    microsoftTranslatorApiKey: document.getElementById("microsoftTranslatorApiKey").value,
    microsoftTranslatorRegion: document.getElementById("microsoftTranslatorRegion").value.trim(),
    deepLApiKey: document.getElementById("deepLApiKey").value,
    deepLApiBaseUrl: document.getElementById("deepLApiBaseUrl").value.trim(),
    deepLXBaseUrl: document.getElementById("deepLXBaseUrl").value.trim(),
    deepLXApiKey: document.getElementById("deepLXApiKey").value,
    llmEnabled: document.getElementById("llmEnabled").checked,
    llmProviderType: document.getElementById("llmProviderType").value,
    llmBaseUrl: document.getElementById("llmBaseUrl").value.trim(),
    llmApiKey: document.getElementById("llmApiKey").value,
    llmModel: document.getElementById("llmModel").value.trim(),
    llmPrompt: document.getElementById("llmPrompt").value.trim(),
    llmTimeoutMs: Number(document.getElementById("llmTimeoutMs").value) || 3500,
    lookupTimeoutMs: Number(document.getElementById("lookupTimeoutMs").value) || 5000,
    siteAllowlist: document
      .getElementById("siteAllowlist")
      .value.split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean),
    siteBlocklist: document
      .getElementById("siteBlocklist")
      .value.split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean),
    diagnosticsEnabled: document.getElementById("diagnosticsEnabled").checked,
    enableAllSites: document.getElementById("enableAllSites").checked,
    enableLocalhostByDefault: document.getElementById("enableLocalhostByDefault").checked,
    sendContext: document.getElementById("sendContext").checked
  };
}

async function saveOptions(options = {}) {
  const values = readForm();
  let permissionWarning = "";
  if (options.requestPermissions) {
    const permissionResult = await requestConfiguredHostPermissions(values);
    permissionWarning = permissionResult.warning;
  }
  await chrome.storage.local.set(values);
  setStatus(permissionWarning || "Saved.");
}

function shouldRequestPermissionsForChange(target) {
  if (!(target instanceof Element)) {
    return false;
  }
  const permissionFieldIds = new Set([
    "backendBaseUrl",
    "deepLApiBaseUrl",
    "deepLXBaseUrl",
    "llmBaseUrl",
    "customHttpProviderConfig"
  ]);
  const providerNames = new Set(["dictionaryProvider", "translationProvider"]);
  return permissionFieldIds.has(target.id) || providerNames.has(target.getAttribute("name") ?? "");
}

function setStatus(message) {
  statusNode.textContent = message;
}

function initializeSectionToggles() {
  const collapsedSections = readCollapsedSections();
  for (const section of document.querySelectorAll("[data-section-id]")) {
    const sectionId = section.dataset.sectionId;
    const toggle = section.querySelector("[data-section-toggle]");
    const body = section.querySelector("[data-section-body]");
    if (!sectionId || !toggle || !body) {
      continue;
    }

    const collapsed = collapsedSections.includes(sectionId);
    setSectionCollapsed(section, collapsed);
    toggle.addEventListener("click", () => {
      const nextCollapsed = toggle.getAttribute("aria-expanded") === "true";
      setSectionCollapsed(section, nextCollapsed);
      writeCollapsedSections();
    });
  }
}

function setSectionCollapsed(section, collapsed) {
  const toggle = section.querySelector("[data-section-toggle]");
  const body = section.querySelector("[data-section-body]");
  if (!toggle || !body) {
    return;
  }
  body.hidden = collapsed;
  toggle.setAttribute("aria-expanded", String(!collapsed));
  section.dataset.collapsed = String(collapsed);
}

function readCollapsedSections() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SECTION_STATE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function writeCollapsedSections() {
  const collapsed = Array.from(document.querySelectorAll("[data-section-id][data-collapsed='true']")).map(
    (section) => section.dataset.sectionId
  );
  localStorage.setItem(SECTION_STATE_KEY, JSON.stringify(collapsed));
}

function checkedValues(name) {
  return Array.from(form.querySelectorAll(`input[name="${name}"]:checked`)).map((input) => input.value);
}

function setCheckedValues(name, values) {
  const selected = new Set(Array.isArray(values) ? values : []);
  for (const input of form.querySelectorAll(`input[name="${name}"]`)) {
    input.checked = selected.has(input.value);
  }
}

function syncDictionaryCheckboxesToProviderId(providerId) {
  if (!providerId) {
    return;
  }
  const checkbox = form.querySelector(`input[name="dictionaryProvider"][value="${cssEscape(providerId)}"]`);
  if (!checkbox) {
    return;
  }
  for (const input of form.querySelectorAll('input[name="dictionaryProvider"]')) {
    input.checked = input === checkbox;
  }
}

async function requestConfiguredHostPermissions(values) {
  const origins = configuredPermissionOrigins(values);
  if (origins.length === 0 || !chrome.permissions?.request) {
    return { warning: "" };
  }
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  return {
    warning: granted ? "" : "Saved. Some provider host permissions were not granted."
  };
}

function configuredPermissionOrigins(values) {
  const urls = [
    values.backendBaseUrl,
    values.deepLApiBaseUrl,
    values.deepLXBaseUrl,
    values.llmBaseUrl,
    customProviderBaseUrl(values.customHttpProviderConfig)
  ].filter(Boolean);
  return Array.from(new Set(urls.map(originPatternForUrl).filter(Boolean)));
}

function customProviderBaseUrl(value) {
  if (!value) {
    return "";
  }
  try {
    return JSON.parse(value).baseUrl ?? "";
  } catch {
    return "";
  }
}

function originPatternForUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    if (isRequiredHost(url)) {
      return "";
    }
    return `${url.origin}/*`;
  } catch {
    return "";
  }
}

function isRequiredHost(url) {
  return (
    url.hostname === "127.0.0.1" ||
    url.hostname === "localhost" ||
    [
      "api.dictionaryapi.dev",
      "api.datamuse.com",
      "api.mymemory.translated.net",
      "translation.googleapis.com",
      "api.cognitive.microsofttranslator.com",
      "api.deepl.com",
      "api-free.deepl.com",
      "api.deeplx.org",
      "api.openai.com",
      "api.anthropic.com",
      "generativelanguage.googleapis.com"
    ].includes(url.hostname)
  );
}

function cssEscape(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

async function refreshWordListStatus() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_WORDLIST_STATUS" });
  if (!response.ok) {
    setStatus(response.error ?? "Unable to load word list status.");
    return;
  }

  document.getElementById("imported-status").textContent = response.imported
    ? `${response.imported.name} (${response.imported.wordCount} words, ${formatDate(response.imported.importedAt)})`
    : "None";
  document.getElementById("unknown-status").textContent = `${response.unknown.wordCount} words${
    response.unknown.updatedAt ? `, updated ${formatDate(response.unknown.updatedAt)}` : ""
  }`;
  document.getElementById("revision-status").textContent = response.wordbookRevision ?? "None";
}

async function exportUnknownWords(format) {
  const response = await chrome.runtime.sendMessage({
    type: "OWH_EXPORT_UNKNOWN_WORDS",
    format
  });
  if (!response.ok) {
    setStatus(response.error ?? "Export failed.");
    return;
  }

  const url = URL.createObjectURL(
    new Blob([response.content], {
      type: response.mimeType
    })
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = response.fileName;
  link.click();
  URL.revokeObjectURL(url);
  setStatus(`Exported ${response.fileName}.`);
}

function formatDate(value) {
  if (!value) {
    return "unknown";
  }
  return new Date(value).toLocaleString();
}
