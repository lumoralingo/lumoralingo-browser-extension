const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};

const DEFAULTS = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  authToken: BUILD_CONFIG.authTokenDefault ?? "",
  authRefreshToken: BUILD_CONFIG.authRefreshTokenDefault ?? "",
  providerId: "mock",
  customHttpProviderConfig: "",
  sendContext: true,
  diagnosticsEnabled: true,
  enableAllSites: false,
  enableLocalhostByDefault: Boolean(BUILD_CONFIG.enableLocalhostByDefaultDefault),
  siteAllowlist: []
};

const form = document.getElementById("options-form");
const statusNode = document.getElementById("status");

void loadOptions();

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = readForm();
  await chrome.storage.local.set(values);
  setStatus("Saved.");
});

document.getElementById("test-connection").addEventListener("click", async () => {
  await chrome.storage.local.set(readForm());
  const response = await chrome.runtime.sendMessage({ type: "OWH_TEST_CONNECTION" });
  setStatus(response.ok ? "Connection ok." : `Connection failed (${response.status ?? "unknown"}).`);
});

document.getElementById("clear-cache").addEventListener("click", async () => {
  const response = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_CACHE" });
  setStatus(response.ok ? "Cache cleared." : "Unable to clear cache.");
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

function setStatus(message) {
  statusNode.textContent = message;
}
