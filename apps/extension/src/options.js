const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};

const DEFAULTS = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  authToken: BUILD_CONFIG.authTokenDefault ?? "",
  authRefreshToken: BUILD_CONFIG.authRefreshTokenDefault ?? "",
  providerId: BUILD_CONFIG.mode === "test" ? "mock" : "free-dictionary-api",
  customHttpProviderConfig: "",
  sendContext: true,
  diagnosticsEnabled: true,
  enableAllSites: false,
  enableLocalhostByDefault: Boolean(BUILD_CONFIG.enableLocalhostByDefaultDefault),
  siteAllowlist: []
};

const form = document.getElementById("options-form");
const statusNode = document.getElementById("status");
const wordListFileInput = document.getElementById("wordListFile");

void loadOptions();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveOptions();
  await refreshWordListStatus();
});

form.addEventListener("change", async (event) => {
  if (event.target === wordListFileInput) {
    return;
  }
  await saveOptions();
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
  document.getElementById("customHttpProviderConfig").value = values.customHttpProviderConfig;
  document.getElementById("siteAllowlist").value = Array.isArray(values.siteAllowlist) ? values.siteAllowlist.join("\n") : "";
  document.getElementById("diagnosticsEnabled").checked = Boolean(values.diagnosticsEnabled);
  document.getElementById("enableAllSites").checked = Boolean(values.enableAllSites);
  document.getElementById("enableLocalhostByDefault").checked = Boolean(values.enableLocalhostByDefault);
  document.getElementById("sendContext").checked = Boolean(values.sendContext);
  await refreshWordListStatus();
}

function readForm() {
  return {
    backendBaseUrl: document.getElementById("backendBaseUrl").value.trim(),
    authToken: document.getElementById("authToken").value,
    authRefreshToken: document.getElementById("authRefreshToken").value,
    providerId: document.getElementById("providerId").value.trim() || "mock",
    customHttpProviderConfig: document.getElementById("customHttpProviderConfig").value.trim(),
    siteAllowlist: document
      .getElementById("siteAllowlist")
      .value.split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean),
    diagnosticsEnabled: document.getElementById("diagnosticsEnabled").checked,
    enableAllSites: document.getElementById("enableAllSites").checked,
    enableLocalhostByDefault: document.getElementById("enableLocalhostByDefault").checked,
    sendContext: document.getElementById("sendContext").checked
  };
}

async function saveOptions() {
  await chrome.storage.local.set(readForm());
  setStatus("Saved.");
}

function setStatus(message) {
  statusNode.textContent = message;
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
