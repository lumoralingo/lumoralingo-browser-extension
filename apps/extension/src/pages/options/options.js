import {
  LLM_PROVIDER_PRESETS,
  cloneLlmProfile,
  createLlmProfileFromPreset,
  getLlmProviderPreset,
  legacyLlmFieldsForProfile,
  migrateLlmStorage,
  normalizeLlmProfiles,
  validateLlmProfile
} from "./llm-provider-config.js";
import {
  EXTENSION_CONFIG_STORAGE_KEYS,
  extensionConfigDefaultsForMode
} from "./extension-config.js";
import { normalizeBackendOrigin } from "./lumoralingo-api.js";

const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};
const BUILD_MODE = ["test", "dev", "prod"].includes(BUILD_CONFIG.mode) ? BUILD_CONFIG.mode : "prod";
const EXTENSION_CONFIG_DEFAULTS = extensionConfigDefaultsForMode(BUILD_MODE);
const RUNTIME_DIAGNOSTICS_AVAILABLE = BUILD_MODE === "dev" || BUILD_MODE === "test";

const DEFAULTS = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  lumoraBackendOrigin: "",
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
  llmTimeoutMs: 5_000,
  llmProfiles: [],
  activeLlmProfileId: "",
  lookupTimeoutMs: 5000,
  sendContext: true,
  lookupPopupTheme: "light",
  diagnosticsEnabled: Boolean(BUILD_CONFIG.diagnosticsEnabledDefault),
  runtimeDiagnosticsEnabled: false,
  ...EXTENSION_CONFIG_DEFAULTS,
  userConfirmedEnableAllSitesAt: undefined
};

const SECTION_STATE_KEY = "owh-options-collapsed-sections";
const AUTO_SAVE_DELAY_MS = 500;
const STATUS_DISMISS_DELAY_MS = 3000;
const AUTO_SAVE_STATUS_DISMISS_DELAY_MS = 1500;
const LLM_EDITOR_FIELD_IDS = new Set([
  "llmProfileName",
  "llmProviderType",
  "llmBaseUrl",
  "llmModel",
  "llmApiKey",
  "llmEndpointPath",
  "llmApiKeyPlacement",
  "llmApiKeyHeader",
  "llmApiKeyPrefix",
  "llmApiKeyQueryParam",
  "llmTimeoutMs",
  "llmTemperature",
  "llmMaxTokens",
  "llmMaxTokensField",
  "llmReasoning",
  "llmApiKeyRequired",
  "llmCustomHeaders",
  "llmPrompt"
]);

const form = byId("options-form");
const statusNode = byId("status");
const wordListFileInput = byId("wordListFile");
const providerIdInput = byId("providerId");
const llmProfileList = byId("llm-profile-list");
const llmNewPreset = byId("llm-new-preset");
const llmConnectionResult = byId("llm-connection-result");

let llmProfiles = [];
let activeLlmProfileId = "";
let optionsReady = false;
let llmApiKeyVisible = false;
let deleteConfirmationTimer = null;
let autoSaveTimer = null;
let statusDismissTimer = null;
let formRevision = 0;
let latestSaveRequestId = 0;
let configSchemaVersion = EXTENSION_CONFIG_DEFAULTS.configSchemaVersion;
let globalAccessNeedsReconfirmation = EXTENSION_CONFIG_DEFAULTS.globalAccessNeedsReconfirmation;
let userConfirmedEnableAllSitesAt;

populateLlmPresetSelect();
initializeSectionToggles();
initializeSectionNavigation();
initializeRuntimeDiagnosticsSection();
registerEventHandlers();
void loadOptions().catch((error) =>
  setStatus(`Unable to load settings: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 })
);

function registerEventHandlers() {
  byId("lumora-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await signInLumoraAccount();
  });

  form.addEventListener("change", async (event) => {
    if (!optionsReady || event.target === wordListFileInput || event.target?.matches?.("[data-no-autosave]")) {
      return;
    }
    if (event.target?.id === "enableAllSites" && event.target.checked) {
      userConfirmedEnableAllSitesAt = Date.now();
      globalAccessNeedsReconfirmation = false;
      renderGlobalAccessReconfirmation();
    }
    if (isLlmEditorField(event.target)) {
      captureActiveLlmProfile();
      renderLlmProfileValidation();
      updateLlmConditionalFields();
    }
    if (event.target.id === "llmEnabled") {
      updateLlmEditorHeadings();
    }
    try {
      await saveOptions({ requestPermissions: shouldRequestPermissionsForChange(event.target) });
      if (event.target.id === "runtimeDiagnosticsEnabled") {
        const response = await chrome.runtime.sendMessage({
          type: "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED",
          enabled: event.target.checked
        });
        if (!response?.ok) {
          throw new Error(response?.error ?? response?.status ?? "Unable to update Diagnose mode.");
        }
        await refreshRuntimeDiagnosticStatus();
      }
    } catch (error) {
      if (event.target.id === "runtimeDiagnosticsEnabled") {
        setStatus(`Unable to update Diagnose mode: ${errorMessage(error)}`, {
          state: "error",
          dismissAfterMs: 0
        });
      }
      // saveOptions reports ordinary storage failures through the shared status node.
    }
  });

  form.addEventListener("input", (event) => {
    if (!optionsReady || event.target === wordListFileInput || event.target?.matches?.("[data-no-autosave]")) {
      return;
    }
    if (event.target === providerIdInput) {
      syncDictionaryCheckboxesToProviderId(providerIdInput.value.trim());
    }
    if (isLlmEditorField(event.target)) {
      captureActiveLlmProfile();
      renderLlmProfileList();
      renderLlmProfileValidation();
      updateLlmEditorHeadings();
      if (event.target.id === "llmProviderType" || event.target.id === "llmApiKeyPlacement") {
        updateLlmConditionalFields();
      }
    }
    scheduleAutoSave();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushScheduledAutoSave();
    }
  });
  window.addEventListener("pagehide", flushScheduledAutoSave);
  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (
      !optionsReady ||
      areaName !== "local" ||
      !["unknownWordList", "pendingWordbookSyncQueueV1", "wordbookRevision"].some(
        (key) => Object.hasOwn(changes, key)
      )
    ) {
      return;
    }
    void refreshWordListStatus().catch(() => {
      // The next foreground action will retry if the extension page is closing.
    });
  });

  llmProfileList.addEventListener("click", async (event) => {
    const button = event.target.closest?.("[data-llm-profile-id]");
    if (!button || button.dataset.llmProfileId === activeLlmProfileId) {
      return;
    }
    captureActiveLlmProfile();
    activeLlmProfileId = button.dataset.llmProfileId;
    resetDeleteConfirmation();
    renderLlmWorkspace();
    await saveOptions({
      requestPermissions: byId("llmEnabled").checked,
      statusMessage: `Switched to ${activeLlmProfile()?.name ?? "provider"}.`
    });
  });

  byId("add-llm-profile").addEventListener("click", async () => {
    captureActiveLlmProfile();
    const presetId = llmNewPreset.value || "openai";
    const profile = createLlmProfileFromPreset(presetId, { id: createProfileId(presetId) });
    llmProfiles.push(profile);
    activeLlmProfileId = profile.id;
    resetDeleteConfirmation();
    renderLlmWorkspace();
    byId("llmProfileName").focus();
    await saveOptions({ statusMessage: `${profile.name} profile added.` });
  });

  byId("duplicate-llm-profile").addEventListener("click", async () => {
    captureActiveLlmProfile();
    const profile = activeLlmProfile();
    if (!profile) {
      return;
    }
    const duplicate = cloneLlmProfile(profile, createProfileId(profile.presetId || "copy"));
    llmProfiles.push(duplicate);
    activeLlmProfileId = duplicate.id;
    resetDeleteConfirmation();
    renderLlmWorkspace();
    byId("llmProfileName").select();
    await saveOptions({ statusMessage: `${duplicate.name} created.` });
  });

  byId("delete-llm-profile").addEventListener("click", async () => {
    const button = byId("delete-llm-profile");
    if (button.dataset.confirm !== "true") {
      button.dataset.confirm = "true";
      button.textContent = "Confirm delete";
      setStatus("Click “Confirm delete” to remove this provider profile.", {
        state: "warning",
        dismissAfterMs: 5000
      });
      deleteConfirmationTimer = setTimeout(resetDeleteConfirmation, 5000);
      return;
    }
    const index = llmProfiles.findIndex((profile) => profile.id === activeLlmProfileId);
    if (index < 0) {
      return;
    }
    const [deleted] = llmProfiles.splice(index, 1);
    activeLlmProfileId = llmProfiles[Math.min(index, llmProfiles.length - 1)]?.id ?? "";
    if (llmProfiles.length === 0) {
      byId("llmEnabled").checked = false;
    }
    resetDeleteConfirmation();
    renderLlmWorkspace();
    await saveOptions({ statusMessage: `${deleted.name} deleted.` });
  });

  byId("toggle-llm-api-key").addEventListener("click", () => {
    llmApiKeyVisible = !llmApiKeyVisible;
    const input = byId("llmApiKey");
    const button = byId("toggle-llm-api-key");
    input.type = llmApiKeyVisible ? "text" : "password";
    button.textContent = llmApiKeyVisible ? "Hide" : "Show";
    button.setAttribute("aria-pressed", String(llmApiKeyVisible));
  });

  byId("test-llm-connection").addEventListener("click", testActiveLlmProvider);

  byId("lumora-refresh-highlight").addEventListener("click", refreshLumoraHighlightState);
  byId("lumora-logout").addEventListener("click", signOutLumoraAccount);
  byId("lumora-import-wordbook").addEventListener("click", importLumoraWordbookFile);
  byId("lumora-refresh-wordbooks").addEventListener("click", () => refreshLumoraWordbooks({ force: true }));
  byId("lumora-wordbook-list").addEventListener("click", handleLumoraWordbookListClick);

  wordListFileInput.addEventListener("change", importSelectedWordList);
  byId("import-wordlist").addEventListener("click", importSelectedWordList);
  byId("export-unknown-txt").addEventListener("click", () => exportUnknownWords("txt"));
  byId("export-unknown-json").addEventListener("click", () => exportUnknownWords("json"));
  byId("sync-pending-words").addEventListener("click", syncPendingWords);
  byId("clear-unknown").addEventListener("click", async () => {
    const response = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_UNKNOWN_WORDS" });
    setStatus(response.ok ? "Collected words cleared." : response.error ?? "Unable to clear collected words.", {
      state: response.ok ? "success" : "error",
      dismissAfterMs: response.ok ? STATUS_DISMISS_DELAY_MS : 0
    });
    await refreshWordListStatus();
  });

  if (RUNTIME_DIAGNOSTICS_AVAILABLE) {
    byId("export-runtime-diagnostics").addEventListener("click", exportRuntimeDiagnostics);
    byId("refresh-runtime-diagnostics").addEventListener("click", refreshRuntimeDiagnosticStatus);
    byId("clear-runtime-diagnostics").addEventListener("click", clearRuntimeDiagnostics);
  }
}

function initializeRuntimeDiagnosticsSection() {
  const section = byId("section-diagnostics");
  section.hidden = !RUNTIME_DIAGNOSTICS_AVAILABLE;
  document.querySelector('[data-section-nav="diagnostics"]').hidden = !RUNTIME_DIAGNOSTICS_AVAILABLE;
  if (RUNTIME_DIAGNOSTICS_AVAILABLE && location.hash === "#section-diagnostics") {
    setSectionCollapsed(section, false);
    requestAnimationFrame(() => section.scrollIntoView({ block: "start" }));
  }
  const pageDiagnosticsControl = byId("diagnosticsEnabled").closest("label");
  if (pageDiagnosticsControl) {
    pageDiagnosticsControl.hidden = !RUNTIME_DIAGNOSTICS_AVAILABLE;
  }
}

async function loadOptions() {
  await ensureConfigReady();
  const storageKeys = Array.from(new Set([...Object.keys(DEFAULTS), ...EXTENSION_CONFIG_STORAGE_KEYS]));
  const values = {
    ...DEFAULTS,
    ...(await chrome.storage.local.get(storageKeys))
  };

  configSchemaVersion =
    Number.isSafeInteger(values.configSchemaVersion) && values.configSchemaVersion >= EXTENSION_CONFIG_DEFAULTS.configSchemaVersion
      ? values.configSchemaVersion
      : EXTENSION_CONFIG_DEFAULTS.configSchemaVersion;
  globalAccessNeedsReconfirmation = values.globalAccessNeedsReconfirmation === true;
  userConfirmedEnableAllSitesAt =
    Number.isSafeInteger(values.userConfirmedEnableAllSitesAt) && values.userConfirmedEnableAllSitesAt > 0
      ? values.userConfirmedEnableAllSitesAt
      : undefined;

  setValue("backendBaseUrl", values.backendBaseUrl);
  setValue("lumoraBackendOrigin", values.lumoraBackendOrigin);
  setValue("authToken", values.authToken);
  setValue("authRefreshToken", values.authRefreshToken);
  setValue("providerId", values.providerId);
  setCheckedValues("dictionaryProvider", values.enabledDictionaryProviderIds);
  setCheckedValues("translationProvider", values.enabledTranslationProviderIds);
  setValue("customHttpProviderConfig", values.customHttpProviderConfig);
  setValue("targetLanguage", values.targetLanguage);
  setValue("myMemoryEmail", values.myMemoryEmail);
  setValue("googleTranslateApiKey", values.googleTranslateApiKey);
  setValue("microsoftTranslatorApiKey", values.microsoftTranslatorApiKey);
  setValue("microsoftTranslatorRegion", values.microsoftTranslatorRegion);
  setValue("deepLApiKey", values.deepLApiKey);
  setValue("deepLApiBaseUrl", values.deepLApiBaseUrl);
  setValue("deepLXBaseUrl", values.deepLXBaseUrl);
  setValue("deepLXApiKey", values.deepLXApiKey);
  setValue("lookupTimeoutMs", values.lookupTimeoutMs);
  setValue("lookupPopupTheme", values.lookupPopupTheme === "dark" ? "dark" : "light");
  setValue("siteAllowlist", Array.isArray(values.siteAllowlist) ? values.siteAllowlist.join("\n") : "");
  setValue("siteBlocklist", Array.isArray(values.siteBlocklist) ? values.siteBlocklist.join("\n") : "");
  setChecked("diagnosticsEnabled", RUNTIME_DIAGNOSTICS_AVAILABLE && values.diagnosticsEnabled);
  setChecked("runtimeDiagnosticsEnabled", RUNTIME_DIAGNOSTICS_AVAILABLE && values.runtimeDiagnosticsEnabled);
  setChecked("enableAllSites", values.enableAllSites);
  setChecked("enableLocalhostByDefault", values.enableLocalhostByDefault);
  setChecked("youtubeCaptionsEnabled", values.youtubeCaptionsEnabled);
  setChecked("youtubePlaybackTrackingEnabled", values.youtubePlaybackTrackingEnabled);
  setChecked("sendContext", values.sendContext);
  setChecked("llmEnabled", values.llmEnabled);
  renderGlobalAccessReconfirmation();

  const migration = migrateLlmStorage(values);
  llmProfiles = migration.profiles;
  activeLlmProfileId = migration.activeProfileId;
  renderLlmWorkspace();
  optionsReady = true;

  if (migration.migrated) {
    const activeProfile = activeLlmProfile();
    await chrome.storage.local.set({
      llmProfiles,
      activeLlmProfileId,
      ...(activeProfile ? legacyLlmFieldsForProfile(activeProfile) : {})
    });
  }
  await refreshWordListStatus();
  await refreshLumoraSessionStatus();
  if (RUNTIME_DIAGNOSTICS_AVAILABLE) {
    await refreshRuntimeDiagnosticStatus();
  }
}

async function ensureConfigReady() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_ENSURE_CONFIG_READY" });
  if (!response?.ok) {
    throw new Error(response?.error ?? "Extension configuration initialization failed.");
  }
}

function readForm() {
  captureActiveLlmProfile();
  llmProfiles = normalizeLlmProfiles(llmProfiles);
  if (!llmProfiles.some((profile) => profile.id === activeLlmProfileId)) {
    activeLlmProfileId = llmProfiles[0]?.id ?? "";
  }
  const enabledDictionaryProviderIds = checkedValues("dictionaryProvider");
  const enabledTranslationProviderIds = checkedValues("translationProvider");
  const providerId = byId("providerId").value.trim() || enabledDictionaryProviderIds[0] || "free-dictionary-api";
  const activeProfile = activeLlmProfile();
  const legacyFields = activeProfile
    ? legacyLlmFieldsForProfile(activeProfile)
    : {
        llmProviderType: "openai-compatible",
        llmBaseUrl: "https://api.openai.com/v1",
        llmApiKey: "",
        llmModel: "gpt-4.1-mini",
        llmPrompt: "",
        llmTimeoutMs: 5_000
      };
  return {
    configSchemaVersion,
    backendBaseUrl: byId("backendBaseUrl").value.trim(),
    lumoraBackendOrigin: byId("lumoraBackendOrigin").value.trim(),
    authToken: byId("authToken").value,
    authRefreshToken: byId("authRefreshToken").value,
    providerId,
    enabledDictionaryProviderIds:
      enabledDictionaryProviderIds.length > 0 || enabledTranslationProviderIds.length > 0 ? enabledDictionaryProviderIds : [providerId],
    enabledTranslationProviderIds,
    customHttpProviderConfig: byId("customHttpProviderConfig").value.trim(),
    targetLanguage: byId("targetLanguage").value.trim() || "zh-Hans",
    myMemoryEmail: byId("myMemoryEmail").value.trim(),
    googleTranslateApiKey: byId("googleTranslateApiKey").value,
    microsoftTranslatorApiKey: byId("microsoftTranslatorApiKey").value,
    microsoftTranslatorRegion: byId("microsoftTranslatorRegion").value.trim(),
    deepLApiKey: byId("deepLApiKey").value,
    deepLApiBaseUrl: byId("deepLApiBaseUrl").value.trim(),
    deepLXBaseUrl: byId("deepLXBaseUrl").value.trim(),
    deepLXApiKey: byId("deepLXApiKey").value,
    llmEnabled: byId("llmEnabled").checked && llmProfiles.length > 0,
    llmProfiles,
    activeLlmProfileId,
    ...legacyFields,
    lookupTimeoutMs: Number(byId("lookupTimeoutMs").value) || 5000,
    lookupPopupTheme: byId("lookupPopupTheme").value === "dark" ? "dark" : "light",
    siteAllowlist: linesFrom("siteAllowlist"),
    siteBlocklist: linesFrom("siteBlocklist"),
    diagnosticsEnabled: RUNTIME_DIAGNOSTICS_AVAILABLE && byId("diagnosticsEnabled").checked,
    runtimeDiagnosticsEnabled: RUNTIME_DIAGNOSTICS_AVAILABLE && byId("runtimeDiagnosticsEnabled").checked,
    enableAllSites: byId("enableAllSites").checked,
    enableLocalhostByDefault: byId("enableLocalhostByDefault").checked,
    youtubeCaptionsEnabled: byId("youtubeCaptionsEnabled").checked,
    youtubePlaybackTrackingEnabled: byId("youtubePlaybackTrackingEnabled").checked,
    globalAccessNeedsReconfirmation,
    ...(userConfirmedEnableAllSitesAt === undefined ? {} : { userConfirmedEnableAllSitesAt }),
    sendContext: byId("sendContext").checked
  };
}

async function saveOptions(options = {}) {
  cancelScheduledAutoSave();
  const saveRequestId = ++latestSaveRequestId;
  const revision = formRevision;
  try {
    const values = readForm();
    const storageWrite = chrome.storage.local.set(values);
    let permissionWarning = "";
    if (options.requestPermissions) {
      const permissionResult = await requestConfiguredHostPermissions(values);
      permissionWarning = permissionResult.warning;
    }
    await storageWrite;
    if (options.updateStatus !== false && saveRequestId === latestSaveRequestId && revision === formRevision) {
      setStatus(permissionWarning || options.statusMessage || "Saved automatically.", {
        state: permissionWarning ? "warning" : "success",
        dismissAfterMs: permissionWarning
          ? 0
          : options.statusMessage
            ? STATUS_DISMISS_DELAY_MS
            : AUTO_SAVE_STATUS_DISMISS_DELAY_MS
      });
    }
    return { values, permissionWarning };
  } catch (error) {
    if (options.updateStatus !== false && saveRequestId === latestSaveRequestId && revision === formRevision) {
      setStatus(`Unable to save settings: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
    }
    throw error;
  }
}

function scheduleAutoSave() {
  formRevision += 1;
  cancelScheduledAutoSave();
  setStatus("Saving changes…", { state: "pending", dismissAfterMs: 0 });
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    void saveOptions().catch(() => {
      // saveOptions reports storage failures through the shared status node.
    });
  }, AUTO_SAVE_DELAY_MS);
}

function cancelScheduledAutoSave() {
  if (autoSaveTimer === null) {
    return;
  }
  clearTimeout(autoSaveTimer);
  autoSaveTimer = null;
}

function flushScheduledAutoSave() {
  if (autoSaveTimer === null) {
    return;
  }
  cancelScheduledAutoSave();
  clearStatus();
  void saveOptions({ updateStatus: false }).catch(() => {
    // The page is becoming hidden; there is no durable surface for an error message.
  });
}

function captureActiveLlmProfile() {
  const index = llmProfiles.findIndex((profile) => profile.id === activeLlmProfileId);
  if (index < 0 || !optionsReady && !byId("llmProfileName").value) {
    return;
  }
  llmProfiles[index] = {
    ...llmProfiles[index],
    name: byId("llmProfileName").value.trim(),
    protocol: byId("llmProviderType").value,
    baseUrl: byId("llmBaseUrl").value.trim(),
    model: byId("llmModel").value.trim(),
    apiKey: byId("llmApiKey").value,
    endpointPath: byId("llmEndpointPath").value.trim(),
    apiKeyPlacement: byId("llmApiKeyPlacement").value,
    apiKeyHeader: byId("llmApiKeyHeader").value.trim(),
    apiKeyPrefix: byId("llmApiKeyPrefix").value,
    apiKeyQueryParam: byId("llmApiKeyQueryParam").value.trim(),
    timeoutMs: numericValue("llmTimeoutMs", 5_000),
    temperature: numericValue("llmTemperature", 0.2),
    maxTokens: numericValue("llmMaxTokens", 700),
    maxTokensField: byId("llmMaxTokensField").value,
    reasoning: byId("llmReasoning").value,
    apiKeyRequired: byId("llmApiKeyRequired").checked,
    customHeaders: byId("llmCustomHeaders").value.trim(),
    prompt: byId("llmPrompt").value.trim()
  };
}

function renderLlmWorkspace() {
  renderLlmProfileList();
  const profile = activeLlmProfile();
  byId("llm-profile-editor").hidden = !profile;
  byId("llm-profile-editor-empty").hidden = Boolean(profile);
  byId("llm-profile-empty").hidden = llmProfiles.length > 0;
  if (!profile) {
    return;
  }
  setValue("llmProfileName", profile.name);
  setValue("llmProviderType", profile.protocol);
  setValue("llmBaseUrl", profile.baseUrl);
  setValue("llmModel", profile.model);
  setValue("llmApiKey", profile.apiKey);
  setValue("llmEndpointPath", profile.endpointPath);
  setValue("llmApiKeyPlacement", profile.apiKeyPlacement);
  setValue("llmApiKeyHeader", profile.apiKeyHeader);
  setValue("llmApiKeyPrefix", profile.apiKeyPrefix);
  setValue("llmApiKeyQueryParam", profile.apiKeyQueryParam);
  setValue("llmTimeoutMs", profile.timeoutMs);
  setValue("llmTemperature", profile.temperature);
  setValue("llmMaxTokens", profile.maxTokens);
  setValue("llmMaxTokensField", profile.maxTokensField);
  setValue("llmReasoning", profile.reasoning);
  setChecked("llmApiKeyRequired", profile.apiKeyRequired);
  setValue("llmCustomHeaders", profile.customHeaders);
  setValue("llmPrompt", profile.prompt);
  llmConnectionResult.hidden = true;
  renderModelSuggestions(profile);
  updateLlmConditionalFields();
  updateLlmEditorHeadings();
  renderLlmProfileValidation();
}

function renderLlmProfileList() {
  llmProfileList.replaceChildren();
  for (const profile of llmProfiles) {
    const validation = validateLlmProfile(profile);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "profile-card";
    button.dataset.llmProfileId = profile.id;
    button.dataset.ready = String(validation.errors.length === 0);
    button.setAttribute("aria-pressed", String(profile.id === activeLlmProfileId));

    const dot = document.createElement("span");
    dot.className = "profile-state-dot";
    dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "profile-card-name";
    name.textContent = profile.name || "Untitled provider";
    const meta = document.createElement("span");
    meta.className = "profile-card-meta";
    meta.textContent = `${protocolLabel(profile.protocol)} · ${profile.model || "No model"}`;
    button.append(dot, name, meta);
    llmProfileList.append(button);
  }
  byId("llm-profile-empty").hidden = llmProfiles.length > 0;
}

function renderLlmProfileValidation() {
  const node = byId("llm-profile-validation");
  const profile = activeLlmProfile();
  if (!profile) {
    node.textContent = "Add a provider profile to continue.";
    node.dataset.state = "warning";
    return;
  }
  const validation = validateLlmProfile(profile);
  if (validation.errors.length > 0) {
    node.textContent = `Needs setup · ${validation.errors.join(" ")}`;
    node.dataset.state = "error";
    return;
  }
  if (validation.warnings.length > 0) {
    node.textContent = `Ready with warning · ${validation.warnings.join(" ")}`;
    node.dataset.state = "warning";
    return;
  }
  node.textContent = "Ready · Endpoint, model, and authentication look complete.";
  node.dataset.state = "ready";
}

function updateLlmEditorHeadings() {
  const profile = activeLlmProfile();
  if (!profile) {
    return;
  }
  byId("llm-editor-title").textContent = profile.name || "Untitled provider";
  byId("llm-editor-subtitle").textContent = `${protocolLabel(profile.protocol)} · ${profile.model || "Model not set"}`;
  byId("llm-api-key-optional").textContent = profile.apiKeyRequired ? "" : "(optional)";
  const preset = getLlmProviderPreset(profile.presetId);
  byId("llm-preset-name").textContent = preset?.name ?? "Custom";
  byId("llm-preset-description").textContent =
    preset?.description ?? "A custom provider profile using one of the supported request protocols.";
  const enabledDescription = byId("llm-enabled-description");
  enabledDescription.textContent = byId("llmEnabled").checked
    ? `${profile.name || "The active profile"} will explain words when sentence context is available.`
    : "AI explanations are disabled. Your provider profiles remain saved.";
}

function updateLlmConditionalFields() {
  const placement = byId("llmApiKeyPlacement").value;
  const protocol = byId("llmProviderType").value;
  byId("llm-api-key-header-row").hidden = placement !== "header";
  byId("llm-api-key-prefix-row").hidden = placement !== "header";
  byId("llm-api-key-query-row").hidden = placement !== "query";
  byId("llm-max-tokens-field-row").hidden = protocol !== "openai-compatible";
}

function renderModelSuggestions(profile) {
  const datalist = byId("llm-model-suggestions");
  datalist.replaceChildren();
  const preset = getLlmProviderPreset(profile.presetId);
  for (const model of preset?.modelSuggestions ?? []) {
    const option = document.createElement("option");
    option.value = model;
    datalist.append(option);
  }
}

function populateLlmPresetSelect() {
  const groups = new Map();
  for (const preset of LLM_PROVIDER_PRESETS) {
    let group = groups.get(preset.category);
    if (!group) {
      group = document.createElement("optgroup");
      group.label = preset.category;
      groups.set(preset.category, group);
      llmNewPreset.append(group);
    }
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.name;
    group.append(option);
  }
}

async function testActiveLlmProvider() {
  captureActiveLlmProfile();
  renderLlmProfileList();
  renderLlmProfileValidation();
  const profile = activeLlmProfile();
  if (!profile) {
    showLlmConnectionResult("error", "Add and select a provider before testing.");
    return;
  }
  const validation = validateLlmProfile(profile);
  if (validation.errors.length > 0) {
    showLlmConnectionResult("error", validation.errors.join(" "));
    return;
  }
  const button = byId("test-llm-connection");
  button.disabled = true;
  button.textContent = "Testing…";
  showLlmConnectionResult("pending", `Sending a small request to ${profile.name}…`);
  try {
    const { permissionWarning } = await saveOptions({ requestPermissions: true, statusMessage: "Provider configuration saved." });
    if (permissionWarning) {
      showLlmConnectionResult("error", permissionWarning);
      return;
    }
    const response = await chrome.runtime.sendMessage({
      type: "OWH_TEST_LLM_PROVIDER",
      profileId: profile.id
    });
    if (!response.ok) {
      showLlmConnectionResult(
        "error",
        `${response.providerName ?? profile.name} failed (${response.status ?? "provider-error"}) · ${response.error ?? "Unknown error"}`
      );
      setStatus("Provider test failed. Review the result above.", { state: "error" });
      return;
    }
    const preview = response.preview ? `\n${response.preview}` : "";
    showLlmConnectionResult(
      "success",
      `${response.providerName} · ${response.model} · ${response.elapsedMs} ms${preview}`
    );
    setStatus(`${response.providerName} connection succeeded.`, { state: "success" });
  } catch (error) {
    showLlmConnectionResult("error", `Provider test failed · ${errorMessage(error)}`);
    setStatus("Provider test failed. Review the result above.", { state: "error" });
  } finally {
    button.disabled = false;
    button.textContent = "Test active provider";
  }
}

function showLlmConnectionResult(state, message) {
  llmConnectionResult.hidden = false;
  llmConnectionResult.dataset.state = state;
  llmConnectionResult.textContent = message;
}

function resetDeleteConfirmation() {
  if (deleteConfirmationTimer) {
    clearTimeout(deleteConfirmationTimer);
    deleteConfirmationTimer = null;
  }
  const button = byId("delete-llm-profile");
  button.dataset.confirm = "false";
  button.textContent = "Delete";
}

function activeLlmProfile() {
  return llmProfiles.find((profile) => profile.id === activeLlmProfileId) ?? null;
}

function createProfileId(presetId) {
  const suffix = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `llm-${presetId}-${suffix}`;
}

function protocolLabel(protocol) {
  if (protocol === "anthropic") {
    return "Anthropic";
  }
  if (protocol === "gemini") {
    return "Gemini";
  }
  return "OpenAI compatible";
}

function isLlmEditorField(target) {
  return target instanceof Element && LLM_EDITOR_FIELD_IDS.has(target.id);
}

function shouldRequestPermissionsForChange(target) {
  if (!(target instanceof Element)) {
    return false;
  }
  const permissionFieldIds = new Set([
    "backendBaseUrl",
    "lumoraBackendOrigin",
    "deepLApiBaseUrl",
    "deepLXBaseUrl",
    "customHttpProviderConfig"
  ]);
  const llmPermissionFieldIds = new Set(["llmBaseUrl", "llmEndpointPath", "llmApiKey"]);
  if (target.id === "llmEnabled") {
    return target.checked;
  }
  if (llmPermissionFieldIds.has(target.id)) {
    return byId("llmEnabled").checked;
  }
  const providerNames = new Set(["dictionaryProvider", "translationProvider"]);
  return permissionFieldIds.has(target.id) || providerNames.has(target.getAttribute("name") ?? "");
}

async function requestConfiguredHostPermissions(values) {
  const origins = configuredPermissionOrigins(values);
  if (origins.length === 0 || !chrome.permissions?.request) {
    return { warning: "" };
  }
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  return {
    warning: granted ? "" : "Saved automatically. Some provider host permissions were not granted."
  };
}

function configuredPermissionOrigins(values) {
  const llmUrls = (Array.isArray(values.llmProfiles) ? values.llmProfiles : []).flatMap((profile) => {
    if (profile?.id !== values.activeLlmProfileId) {
      return [];
    }
    if (!profile || typeof profile !== "object" || /YOUR-|api\.example\.com/i.test(String(profile.baseUrl ?? ""))) {
      return [];
    }
    return [profile.baseUrl, /^https?:\/\//i.test(String(profile.endpointPath ?? "")) ? profile.endpointPath : ""];
  });
  const urls = [
    values.backendBaseUrl,
    values.lumoraBackendOrigin,
    values.deepLApiBaseUrl,
    values.deepLXBaseUrl,
    customProviderBaseUrl(values.customHttpProviderConfig),
    ...llmUrls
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
      "generativelanguage.googleapis.com"
    ].includes(url.hostname)
  );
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

function initializeSectionNavigation() {
  const links = Array.from(document.querySelectorAll("[data-section-nav]"));
  const sections = Array.from(document.querySelectorAll("[data-section-id]"));
  if (links.length === 0 || sections.length === 0) {
    return;
  }

  const sectionById = new Map(sections.map((section) => [section.dataset.sectionId, section]));
  const setActiveSection = (sectionId) => {
    for (const link of links) {
      if (link.dataset.sectionNav === sectionId) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  };

  for (const link of links) {
    link.addEventListener("click", () => {
      const sectionId = link.dataset.sectionNav;
      const section = sectionById.get(sectionId);
      if (!section) {
        return;
      }
      if (section.dataset.collapsed === "true") {
        setSectionCollapsed(section, false);
        writeCollapsedSections();
      }
      setActiveSection(sectionId);
    });
  }

  let updateScheduled = false;
  const updateActiveSection = () => {
    updateScheduled = false;
    const viewportAnchor = window.innerWidth <= 980 ? 84 : 32;
    let activeSection = sections[0];
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= viewportAnchor) {
        activeSection = section;
      } else {
        break;
      }
    }
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
      activeSection = sections.at(-1) ?? activeSection;
    }
    setActiveSection(activeSection.dataset.sectionId);
  };
  const scheduleActiveSectionUpdate = () => {
    if (updateScheduled) {
      return;
    }
    updateScheduled = true;
    requestAnimationFrame(updateActiveSection);
  };

  window.addEventListener("scroll", scheduleActiveSectionUpdate, { passive: true });
  window.addEventListener("resize", scheduleActiveSectionUpdate);
  updateActiveSection();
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

async function importSelectedWordList() {
  const file = wordListFileInput.files?.[0];
  if (!file) {
    return;
  }
  wordListFileInput.disabled = true;
  setStatus("Importing…", { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({
      type: "OWH_IMPORT_WORDLIST",
      fileName: file.name,
      text: await file.text()
    });
    if (!response.ok) {
      setStatus(response.error ?? "Import failed.", { state: "error", dismissAfterMs: 0 });
      return;
    }
    setStatus(`Imported ${response.importedCount} words. Ignored ${response.ignoredCount}; duplicates ${response.duplicateCount}.`, {
      state: "success"
    });
    await refreshWordListStatus();
  } finally {
    wordListFileInput.disabled = false;
    wordListFileInput.value = "";
  }
}

async function refreshWordListStatus() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_WORDLIST_STATUS" });
  if (!response.ok) {
    setStatus(response.error ?? "Unable to load word list status.", { state: "error", dismissAfterMs: 0 });
    return;
  }
  byId("imported-status").textContent = response.imported
    ? `${response.imported.name} (${response.imported.wordCount} words, ${formatDate(response.imported.importedAt)})`
    : "None";
  byId("unknown-status").textContent = `${response.unknown.wordCount} words${
    response.unknown.phraseCount ? `, ${response.unknown.phraseCount} phrases` : ""
  }${
    response.unknown.updatedAt ? `, updated ${formatDate(response.unknown.updatedAt)}` : ""
  }`;
  const pendingCount = Number(response.sync?.pendingCount ?? 0);
  const pendingUploadCount = Number(response.sync?.pendingUploadCount ?? 0);
  const awaitingConfirmationCount = Number(response.sync?.awaitingConfirmationCount ?? 0);
  const syncStatus = byId("wordbook-sync-status");
  if (pendingCount === 0) {
    syncStatus.textContent = "Up to date";
  } else {
    const phases = [
      pendingUploadCount ? `${pendingUploadCount} waiting to upload` : "",
      awaitingConfirmationCount ? `${awaitingConfirmationCount} awaiting confirmation` : ""
    ].filter(Boolean).join(", ");
    const lastError = response.sync?.lastErrorMessage
      ? ` · Last attempt: ${response.sync.lastErrorMessage}`
      : "";
    const prefix = response.sync?.signedIn
      ? `${pendingCount} pending`
      : `Saved locally. Sign in to sync ${pendingCount} ${pendingCount === 1 ? "item" : "items"}`;
    syncStatus.textContent = `${prefix}${phases ? ` (${phases})` : ""}${lastError}`;
  }
  byId("sync-pending-words").disabled = pendingCount === 0;
  byId("revision-status").textContent = response.wordbookRevision ?? "None";
}

async function syncPendingWords() {
  const button = byId("sync-pending-words");
  button.disabled = true;
  setStatus("Syncing locally saved words…", { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_SYNC_PENDING_WORDS" });
    await refreshWordListStatus();
    if (response?.ok && Number(response.pendingCount ?? 0) === 0) {
      setStatus("Locally saved words are synced.", { state: "success" });
      return;
    }
    setStatus(response?.error ?? `${Number(response?.pendingCount ?? 0)} words are still waiting to sync.`, {
      state: "warning",
      dismissAfterMs: 0
    });
  } catch (error) {
    setStatus(`Word sync failed: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
  } finally {
    await refreshWordListStatus();
  }
}

async function refreshLumoraSessionStatus() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_LUMORA_SESSION" });
  if (!response?.ok) {
    byId("lumora-signed-in-status").textContent = "Unavailable";
    byId("lumora-backend-status").textContent = "—";
    byId("lumora-account-status").textContent = "—";
    byId("lumora-highlight-status").textContent = "—";
    renderLumoraWordbooks([], { signedIn: false, message: "Sign in to manage Shared Wordbooks." });
    renderLumoraDictionarySources([], { signedIn: false });
    return;
  }
  const session = response.session;
  if (!session?.signedIn) {
    byId("lumora-signed-in-status").textContent = "Signed out";
    byId("lumora-backend-status").textContent = byId("lumoraBackendOrigin").value.trim() || "Not set";
    byId("lumora-account-status").textContent = "—";
    byId("lumora-highlight-status").textContent = "—";
    renderLumoraWordbooks([], { signedIn: false, message: "Sign in to manage Shared Wordbooks." });
    renderLumoraDictionarySources([], { signedIn: false });
    return;
  }
  byId("lumora-signed-in-status").textContent = "Signed in";
  byId("lumora-backend-status").textContent = session.backendOrigin;
  byId("lumora-account-status").textContent = session.email || session.userId;
  if (session.backendOrigin && !byId("lumoraBackendOrigin").value.trim()) {
    setValue("lumoraBackendOrigin", session.backendOrigin);
  }
  if (session.email && !byId("lumoraEmail").value.trim()) {
    setValue("lumoraEmail", session.email);
  }
  await Promise.all([
    refreshLumoraHighlightStatus(),
    refreshLumoraWordbooks(),
    refreshLumoraDictionarySources()
  ]);
}

async function refreshLumoraDictionarySources(options = {}) {
  const list = byId("lumora-dictionary-list");
  if (options.force) {
    list.dataset.loading = "true";
  }
  try {
    const response = await chrome.runtime.sendMessage({
      type: "OWH_GET_LUMORA_DICTIONARY_SOURCES",
      force: Boolean(options.force)
    });
    if (!response?.ok) {
      renderLumoraDictionarySources([], {
        signedIn: response?.category !== "signed_out",
        message: response?.error ?? "Unable to load account dictionaries."
      });
      return;
    }
    renderLumoraDictionarySources(response.sources ?? [], {
      signedIn: true,
      usesDefaults: Boolean(response.usesDefaults)
    });
  } catch (error) {
    renderLumoraDictionarySources([], {
      signedIn: true,
      message: `Unable to load account dictionaries: ${errorMessage(error)}`
    });
  } finally {
    delete list.dataset.loading;
  }
}

function renderLumoraDictionarySources(sources, options = {}) {
  const list = byId("lumora-dictionary-list");
  const summary = byId("lumora-dictionary-summary");
  list.replaceChildren();
  if (!options.signedIn) {
    summary.textContent = "Signed out";
  } else if (sources.length === 0) {
    summary.textContent = "Unavailable";
  } else {
    const enabledCount = sources.filter((source) => source.enabled && source.queryable).length;
    summary.textContent = `${enabledCount} enabled · ${sources.length} registered${options.usesDefaults ? " · defaults" : ""}`;
  }

  if (!options.signedIn || sources.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-hint";
    empty.textContent = options.message ?? (
      options.signedIn
        ? "No registered dictionary sources are available."
        : "Sign in to view registered dictionaries."
    );
    list.append(empty);
    return;
  }

  for (const source of sources) {
    const item = document.createElement("label");
    item.className = "check-card account-dictionary-check";
    item.dataset.sourceId = source.sourceId;
    item.dataset.enabled = String(Boolean(source.enabled));
    item.dataset.queryable = String(Boolean(source.queryable));

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(source.enabled);
    checkbox.disabled = true;
    checkbox.setAttribute(
      "aria-label",
      `${source.displayName || source.sourceId} is ${source.enabled ? "enabled" : "not enabled"} for this account`
    );
    const copy = document.createElement("span");
    copy.className = "account-dictionary-copy";
    const name = document.createElement("span");
    name.className = "account-dictionary-name";
    name.textContent = source.displayName || source.sourceId;
    const meta = document.createElement("span");
    meta.className = "account-dictionary-meta";
    meta.textContent = `${source.sourceId} · ${source.kind}${source.queryable ? "" : " · unavailable"}`;
    copy.append(name, meta);
    item.append(checkbox, copy);
    list.append(item);
  }
}

async function refreshLumoraHighlightStatus() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_LUMORA_HIGHLIGHT_STATE" });
  if (!response?.ok && !response?.highlight?.revision) {
    byId("lumora-highlight-status").textContent = response?.error ?? "Unavailable";
    return;
  }
  const highlight = response.highlight;
  if (!highlight?.revision) {
    byId("lumora-highlight-status").textContent = response?.error ?? "Not loaded";
    return;
  }
  const counts = highlight.counts;
  const countLabel = counts
    ? `${counts.effectiveHighlights} effective (${counts.unfamiliarWords + counts.unfamiliarPhrases} unfamiliar, ${counts.wordbookWords + counts.wordbookPhrases} wordbook, ${counts.masteredWords + counts.masteredPhrases} mastered)`
    : "loaded";
  const staleLabel = highlight.stale || response.stale ? " · may be stale" : "";
  const syncedAt = highlight.lastSuccessAt ? ` · ${formatDate(highlight.lastSuccessAt)}` : "";
  byId("lumora-highlight-status").textContent = `${countLabel}${staleLabel}${syncedAt}`;
}

async function refreshLumoraHighlightState() {
  byId("lumora-refresh-highlight").disabled = true;
  setStatus("Refreshing highlight state…", { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE" });
    await Promise.all([
      refreshLumoraHighlightStatus(),
      refreshLumoraDictionarySources({ force: true })
    ]);
    if (!response?.ok && !response?.highlight?.revision) {
      setStatus(response?.error ?? "Highlight refresh failed.", { state: "error", dismissAfterMs: 0 });
      return;
    }
    if (response?.stale) {
      setStatus(response?.error ?? "Using cached highlight state; refresh may be stale.", {
        state: "warning",
        dismissAfterMs: 0
      });
      return;
    }
    setStatus("Highlight state refreshed.", { state: "success" });
  } catch (error) {
    setStatus(`Highlight refresh failed: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
  } finally {
    byId("lumora-refresh-highlight").disabled = false;
  }
}

async function refreshLumoraWordbooks(options = {}) {
  const list = byId("lumora-wordbook-list");
  if (options.force) {
    list.dataset.loading = "true";
  }
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_LIST_LUMORA_WORDBOOKS" });
    if (!response?.ok) {
      renderLumoraWordbooks([], {
        signedIn: response?.category !== "signed_out",
        message: response?.error ?? "Unable to load Shared Wordbooks."
      });
      if (options.force) {
        setStatus(response?.error ?? "Unable to load Shared Wordbooks.", { state: "error", dismissAfterMs: 0 });
      }
      return;
    }
    renderLumoraWordbooks(response.items ?? [], { signedIn: true });
    if (options.force) {
      setStatus(`Loaded ${response.items?.length ?? 0} Shared Wordbooks.`, { state: "success" });
    }
  } catch (error) {
    renderLumoraWordbooks([], {
      signedIn: true,
      message: `Unable to load Shared Wordbooks: ${errorMessage(error)}`
    });
  } finally {
    delete list.dataset.loading;
  }
}

function renderLumoraWordbooks(items, options = {}) {
  const list = byId("lumora-wordbook-list");
  list.replaceChildren();
  if (!options.signedIn || items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-hint";
    empty.id = "lumora-wordbook-empty";
    empty.textContent = options.message ?? (options.signedIn ? "No Shared Wordbooks yet." : "Sign in to manage Shared Wordbooks.");
    list.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("article");
    row.className = "wordbook-item";
    row.dataset.bookId = String(item.id);

    const info = document.createElement("div");
    const title = document.createElement("p");
    title.className = "wordbook-item-title";
    title.textContent = item.name;
    const meta = document.createElement("p");
    meta.className = "wordbook-item-meta";
    meta.textContent = `${item.entryCount} entries · ${item.wordCount} words · ${item.phraseCount} phrases · ${item.isActive ? "Active" : "Inactive"}`;
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "wordbook-item-actions";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "button soft";
    toggle.dataset.action = "toggle-active";
    toggle.dataset.bookId = String(item.id);
    toggle.dataset.isActive = String(Boolean(item.isActive));
    toggle.textContent = item.isActive ? "Deactivate" : "Activate";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button danger";
    remove.dataset.action = "delete";
    remove.dataset.bookId = String(item.id);
    remove.dataset.confirm = "false";
    remove.textContent = "Delete";
    actions.append(toggle, remove);
    row.append(info, actions);
    list.append(row);
  }
}

async function importLumoraWordbookFile() {
  const input = byId("lumoraWordbookFile");
  const file = input.files?.[0];
  if (!file) {
    setStatus("Choose a TXT or CSV wordbook file first.", { state: "error", dismissAfterMs: 0 });
    return;
  }
  byId("lumora-import-wordbook").disabled = true;
  setStatus(`Uploading ${file.name}…`, { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({
      type: "OWH_IMPORT_LUMORA_WORDBOOK",
      fileName: file.name,
      bytes: Array.from(new Uint8Array(await file.arrayBuffer()))
    });
    if (!response?.ok) {
      setStatus(response?.error ?? "Wordbook upload failed.", { state: "error", dismissAfterMs: 0 });
      return;
    }
    setStatus(
      `Imported ${response.importedCount ?? 0} entries into ${response.item?.name ?? "wordbook"} (${response.duplicateCount ?? 0} duplicates).`,
      { state: "success" }
    );
    await refreshLumoraWordbooks();
    await refreshLumoraHighlightStatus();
  } catch (error) {
    setStatus(`Wordbook upload failed: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
  } finally {
    byId("lumora-import-wordbook").disabled = false;
    input.value = "";
  }
}

async function handleLumoraWordbookListClick(event) {
  const button = event.target.closest?.("button[data-action]");
  if (!button) {
    return;
  }
  const bookId = button.dataset.bookId;
  if (!bookId) {
    return;
  }
  if (button.dataset.action === "toggle-active") {
    button.disabled = true;
    const nextActive = button.dataset.isActive !== "true";
    try {
      const response = await chrome.runtime.sendMessage({
        type: "OWH_SET_LUMORA_WORDBOOK_ACTIVE",
        bookId,
        isActive: nextActive
      });
      if (!response?.ok) {
        setStatus(response?.error ?? "Unable to update wordbook.", { state: "error", dismissAfterMs: 0 });
        return;
      }
      setStatus(`${response.item?.name ?? "Wordbook"} is now ${response.item?.isActive ? "active" : "inactive"}.`, {
        state: "success"
      });
      await refreshLumoraWordbooks();
      await refreshLumoraHighlightStatus();
    } catch (error) {
      setStatus(`Unable to update wordbook: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
    } finally {
      button.disabled = false;
    }
    return;
  }

  if (button.dataset.action === "delete") {
    if (button.dataset.confirm !== "true") {
      button.dataset.confirm = "true";
      button.textContent = "Confirm delete";
      setStatus("Click “Confirm delete” again to remove this wordbook.", {
        state: "warning",
        dismissAfterMs: 5000
      });
      setTimeout(() => {
        if (button.isConnected && button.dataset.confirm === "true") {
          button.dataset.confirm = "false";
          button.textContent = "Delete";
        }
      }, 5000);
      return;
    }
    button.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "OWH_DELETE_LUMORA_WORDBOOK",
        bookId
      });
      if (!response?.ok) {
        setStatus(response?.error ?? "Unable to delete wordbook.", { state: "error", dismissAfterMs: 0 });
        return;
      }
      setStatus("Wordbook deleted.", { state: "success" });
      await refreshLumoraWordbooks();
      await refreshLumoraHighlightStatus();
    } catch (error) {
      setStatus(`Unable to delete wordbook: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
    } finally {
      button.disabled = false;
    }
  }
}

async function signInLumoraAccount() {
  const backendInput = byId("lumoraBackendOrigin");
  const rawBackendOrigin = backendInput.value.trim();
  const email = byId("lumoraEmail").value.trim();
  const password = byId("lumoraPassword").value;
  if (!rawBackendOrigin || !email || !password) {
    setStatus("Backend origin, email, and password are required.", { state: "error", dismissAfterMs: 0 });
    return;
  }

  let backendOrigin;
  try {
    backendOrigin = normalizeBackendOrigin(rawBackendOrigin);
    backendInput.value = backendOrigin;
  } catch (error) {
    backendInput.focus();
    setStatus(errorMessage(error), { state: "error", dismissAfterMs: 0 });
    return;
  }

  byId("lumora-login").disabled = true;
  setStatus("Signing in…", { state: "pending", dismissAfterMs: 0 });
  try {
    const originPattern = originPatternForUrl(backendOrigin);
    if (originPattern && chrome.permissions?.request) {
      const granted = await chrome.permissions.request({ origins: [originPattern] }).catch(() => false);
      if (!granted) {
        setStatus("Host permission was not granted for this backend origin.", {
          state: "error",
          dismissAfterMs: 0
        });
        return;
      }
    }
    await chrome.storage.local.set({ lumoraBackendOrigin: backendOrigin });
    const response = await chrome.runtime.sendMessage({
      type: "OWH_LUMORA_LOGIN",
      backendOrigin,
      email,
      password
    });
    byId("lumoraPassword").value = "";
    if (!response?.ok) {
      setStatus(response?.error ?? "Sign in failed.", { state: "error", dismissAfterMs: 0 });
      await refreshLumoraSessionStatus();
      return;
    }
    setStatus(`Signed in as ${response.session?.email ?? email}.`, { state: "success" });
    await Promise.all([refreshLumoraSessionStatus(), refreshWordListStatus()]);
  } catch (error) {
    byId("lumoraPassword").value = "";
    setStatus(`Sign in failed: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
  } finally {
    byId("lumora-login").disabled = false;
  }
}

async function signOutLumoraAccount() {
  byId("lumora-logout").disabled = true;
  setStatus("Signing out…", { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_LUMORA_LOGOUT" });
    byId("lumoraPassword").value = "";
    if (!response?.ok) {
      setStatus(response?.error ?? "Sign out failed.", { state: "error", dismissAfterMs: 0 });
      return;
    }
    setStatus("Signed out.", { state: "success" });
    await Promise.all([refreshLumoraSessionStatus(), refreshWordListStatus()]);
  } catch (error) {
    setStatus(`Sign out failed: ${errorMessage(error)}`, { state: "error", dismissAfterMs: 0 });
  } finally {
    byId("lumora-logout").disabled = false;
  }
}

async function refreshRuntimeDiagnosticStatus() {
  const button = byId("refresh-runtime-diagnostics");
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_GET_RUNTIME_DIAGNOSTIC_STATUS" });
    if (!response?.ok || !response.status) {
      throw new Error(response?.error ?? response?.status ?? "Diagnostic status is unavailable.");
    }
    renderRuntimeDiagnosticStatus(response.status);
  } catch (error) {
    byId("runtime-diagnostics-recording").textContent = "Unavailable";
    byId("runtime-diagnostics-events").textContent = "—";
    byId("runtime-diagnostics-updated").textContent = "—";
    setStatus(`Unable to read diagnostic status: ${errorMessage(error)}`, {
      state: "error",
      dismissAfterMs: 0
    });
  } finally {
    button.disabled = false;
  }
}

function renderRuntimeDiagnosticStatus(status) {
  byId("runtime-diagnostics-recording").textContent = !status.available
    ? "Unavailable"
    : status.enabled
      ? `Recording (${status.buildMode})`
      : `Off (${status.buildMode})`;
  byId("runtime-diagnostics-build").textContent = status.buildId ?? "—";
  byId("runtime-diagnostics-events").textContent = status.available
    ? `${Number(status.eventCount ?? 0)}/${Number(status.maxEventCount ?? 2500)} · ${formatDiagnosticBytes(status.approximateBytes)}/${formatDiagnosticBytes(status.maxBytes)}${status.droppedEventCount > 0
      ? ` · ${status.droppedEventCount} rotated`
      : ""}`
    : "0 retained";
  byId("runtime-diagnostics-updated").textContent = formatDiagnosticTimestamp(status.updatedAt);
  byId("runtimeDiagnosticsEnabled").checked = status.enabled === true;
  byId("export-runtime-diagnostics").disabled = !status.available;
  byId("clear-runtime-diagnostics").disabled = !status.available;
}

async function exportRuntimeDiagnostics() {
  const button = byId("export-runtime-diagnostics");
  button.disabled = true;
  setStatus("Preparing redacted diagnostic bundle…", { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_EXPORT_RUNTIME_DIAGNOSTICS" });
    if (!response?.ok || !response.bundle || !response.fileName) {
      throw new Error(response?.error ?? response?.status ?? "Diagnostic export failed.");
    }
    const content = `${JSON.stringify(response.bundle, null, 2)}\n`;
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = response.fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setStatus(`Exported ${response.fileName}.`, { state: "success" });
    await refreshRuntimeDiagnosticStatus();
  } catch (error) {
    setStatus(`Diagnostic export failed: ${errorMessage(error)}`, {
      state: "error",
      dismissAfterMs: 0
    });
  } finally {
    button.disabled = false;
  }
}

async function clearRuntimeDiagnostics() {
  if (!globalThis.confirm("Clear the retained runtime diagnostic log for this build?")) {
    return;
  }
  const button = byId("clear-runtime-diagnostics");
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_RUNTIME_DIAGNOSTICS" });
    if (!response?.ok || !response.status) {
      throw new Error(response?.error ?? response?.status ?? "Unable to clear diagnostics.");
    }
    renderRuntimeDiagnosticStatus(response.status);
    setStatus("Runtime diagnostic log cleared.", { state: "success" });
  } catch (error) {
    setStatus(`Unable to clear diagnostics: ${errorMessage(error)}`, {
      state: "error",
      dismissAfterMs: 0
    });
  } finally {
    button.disabled = false;
  }
}

function formatDiagnosticBytes(value) {
  const bytes = Number(value ?? 0);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 KB";
  }
  if (bytes < 1_000_000) {
    return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  }
  return `${Math.round((bytes / 1_000_000) * 10) / 10} MB`;
}

function formatDiagnosticTimestamp(value) {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

async function exportUnknownWords(format) {
  const response = await chrome.runtime.sendMessage({ type: "OWH_EXPORT_UNKNOWN_WORDS", format });
  if (!response.ok) {
    setStatus(response.error ?? "Export failed.", { state: "error", dismissAfterMs: 0 });
    return;
  }
  const url = URL.createObjectURL(new Blob([response.content], { type: response.mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = response.fileName;
  link.click();
  URL.revokeObjectURL(url);
  setStatus(`Exported ${response.fileName}.`, { state: "success" });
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
  const checkbox = Array.from(form.querySelectorAll('input[name="dictionaryProvider"]')).find(
    (input) => input.value === providerId
  );
  if (!checkbox) {
    return;
  }
  for (const input of form.querySelectorAll('input[name="dictionaryProvider"]')) {
    input.checked = input === checkbox;
  }
}

function linesFrom(id) {
  return byId(id)
    .value.split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function numericValue(id, fallback) {
  const value = Number(byId(id).value);
  return Number.isFinite(value) ? value : fallback;
}

function setValue(id, value) {
  byId(id).value = value == null ? "" : String(value);
}

function setChecked(id, value) {
  byId(id).checked = Boolean(value);
}

function renderGlobalAccessReconfirmation() {
  byId("global-access-reconfirmation").hidden = !globalAccessNeedsReconfirmation;
}

function setStatus(message, options = {}) {
  clearStatusDismissTimer();
  statusNode.hidden = false;
  statusNode.dataset.state = options.state ?? "info";
  statusNode.textContent = message;
  const dismissAfterMs = options.dismissAfterMs ?? STATUS_DISMISS_DELAY_MS;
  if (dismissAfterMs > 0) {
    statusDismissTimer = setTimeout(clearStatus, dismissAfterMs);
  }
}

function clearStatus() {
  clearStatusDismissTimer();
  statusNode.hidden = true;
  statusNode.textContent = "";
  delete statusNode.dataset.state;
}

function clearStatusDismissTimer() {
  if (statusDismissTimer === null) {
    return;
  }
  clearTimeout(statusDismissTimer);
  statusDismissTimer = null;
}

function byId(id) {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing options element: ${id}`);
  }
  return node;
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : "unknown";
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
