const DEFAULTS = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  authToken: "test-token",
  diagnosticsEnabled: true,
  enableAllSites: false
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
  document.getElementById("diagnosticsEnabled").checked = Boolean(values.diagnosticsEnabled);
  document.getElementById("enableAllSites").checked = Boolean(values.enableAllSites);
}

function readForm() {
  return {
    backendBaseUrl: document.getElementById("backendBaseUrl").value.trim(),
    authToken: document.getElementById("authToken").value,
    diagnosticsEnabled: document.getElementById("diagnosticsEnabled").checked,
    enableAllSites: document.getElementById("enableAllSites").checked
  };
}

function setStatus(message) {
  statusNode.textContent = message;
}
