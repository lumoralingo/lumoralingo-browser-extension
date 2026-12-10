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
  DEFAULT_INLINE_GLOSS_SOURCE,
  EXTENSION_CONFIG_STORAGE_KEYS,
  extensionConfigDefaultsForMode,
  lookupExplanationFlagsForSource,
  normalizeInlineGlossSource,
  normalizeYouTubeCaptionHistoryCount,
  resolveLookupExplanationSource
} from "./extension-config.js";
import { normalizeBackendOrigin } from "./lumoralingo-api.js";
import {
  extensionI18n,
  extensionLocaleDefaults,
  localizeDocument,
  pluralKey,
  resolveSupportedLocale
} from "./i18n.js";

const BUILD_CONFIG = globalThis.__OWH_BUILD_CONFIG__ ?? {};
const BUILD_MODE = ["test", "dev", "prod"].includes(BUILD_CONFIG.mode) ? BUILD_CONFIG.mode : "prod";
const LOCALE_DEFAULTS = extensionLocaleDefaults();
const EXTENSION_CONFIG_DEFAULTS = extensionConfigDefaultsForMode(BUILD_MODE, LOCALE_DEFAULTS);
const RUNTIME_DIAGNOSTICS_AVAILABLE = BUILD_MODE === "dev" || BUILD_MODE === "test";
const t = (key, values) => extensionI18n.t(key, values);

const DEFAULTS = {
  lumoraBackendOrigin: "",
  enabledDictionaryProviderIds: ["free-dictionary-api"],
  enabledTranslationProviderIds: [],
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
  accountExplanationsEnabled: true,
  llmEnabled: false,
  llmProviderType: "openai-compatible",
  llmBaseUrl: "https://api.openai.com/v1",
  llmApiKey: "",
  llmModel: "gpt-4.1-mini",
  llmPrompt: "",
  llmTimeoutMs: 5_000,
  llmProfiles: [],
  activeLlmProfileId: "",
  inlineGlossSource: DEFAULT_INLINE_GLOSS_SOURCE,
  lookupTimeoutMs: 5000,
  sendContext: true,
  lookupPopupTheme: "light",
  diagnosticsEnabled: Boolean(BUILD_CONFIG.diagnosticsEnabledDefault),
  runtimeDiagnosticsEnabled: false,
  ...EXTENSION_CONFIG_DEFAULTS,
  userConfirmedEnableAllSitesAt: undefined
};

const SECTION_STATE_KEY = "owh-options-collapsed-sections";
const ACCOUNT_HIGHLIGHT_DURATION_MS = 3000;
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
const importWordbookButton = byId("import-wordlist");
const llmProfileList = byId("llm-profile-list");
const llmNewPreset = byId("llm-new-preset");
const llmConnectionResult = byId("llm-connection-result");

let enabledDictionaryProviderIds = [];
let llmProfiles = [];
let activeLlmProfileId = "";
let optionsReady = false;
let lumoraSignedOut = false;
let wordbooksAccountKey;
let latestSessionStatusRequestId = 0;
let latestWordbookListRequestId = 0;
let latestWordListStatusRequestId = 0;
let llmApiKeyVisible = false;
let deleteConfirmationTimer = null;
let autoSaveTimer = null;
let statusDismissTimer = null;
let formRevision = 0;
let latestSaveRequestId = 0;
let configSchemaVersion = EXTENSION_CONFIG_DEFAULTS.configSchemaVersion;
let globalAccessNeedsReconfirmation = EXTENSION_CONFIG_DEFAULTS.globalAccessNeedsReconfirmation;
let userConfirmedEnableAllSitesAt;

initializeSectionToggles();
initializeSectionNavigation();
initializeRuntimeDiagnosticsSection();
registerEventHandlers();
void loadOptions().catch(async () => {
  if (document.documentElement.hasAttribute("data-i18n-pending")) {
    const locales = await chrome.storage.local.get(["uiLocale", "explanationLocale"]).catch(() => ({}));
    applyLanguageSettings(locales);
  }
  setStatus(t("options.status.loadFailed"), { state: "error", dismissAfterMs: 0 });
});

function registerEventHandlers() {
  byId("lumora-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await signInLumoraAccount();
  });

  form.addEventListener("change", async (event) => {
    if (!optionsReady || event.target?.matches?.("[data-no-autosave]")) {
      return;
    }
    const uiLocaleChanged = event.target.id === "uiLocale";
    if (event.target.name === "dictionaryProvider") {
      enabledDictionaryProviderIds = checkedValues("dictionaryProvider");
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
    if (event.target.id === "inlineGlossSource") {
      updateInlineGlossSignInHint();
    }
    if (uiLocaleChanged) {
      extensionI18n.setLocale(resolveSupportedLocale(event.target.value));
      localizeDocument(document);
      populateLlmPresetSelect();
      renderLlmWorkspace();
    }
    if (event.target.id === "lookupExplanationSource" || uiLocaleChanged) {
      renderLookupExplanationHint();
    }
    try {
      await saveOptions({ requestPermissions: shouldRequestPermissionsForChange(event.target) });
      if (uiLocaleChanged) {
        await refreshLocalizedDynamicContent();
      }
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
        setStatus(t("options.status.diagnoseUpdateFailed"), {
          state: "error",
          dismissAfterMs: 0
        });
      }
      // saveOptions reports ordinary storage failures through the shared status node.
    }
  });

  form.addEventListener("input", (event) => {
    if (!optionsReady || event.target?.matches?.("[data-no-autosave]")) {
      return;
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
    if (!optionsReady || areaName !== "local") {
      return;
    }
    const sessionChange = changes.lumoraSession;
    if (sessionChange && ["backendOrigin", "userId", "sessionVersion"].some(
      (key) => sessionChange.oldValue?.[key] !== sessionChange.newValue?.[key]
    )) {
      renderWordbookMode(undefined);
      void refreshLumoraSessionStatus().catch(() => {});
      return;
    }
    if (changes.importedWordList?.oldValue?.sync && changes.importedWordList.newValue?.sync === null) {
      void refreshLumoraWordbooks();
    }
    if (["importedWordList", "unknownWordList", "pendingWordbookSyncQueueV1"].some(
      (key) => Object.hasOwn(changes, key)
    )) {
      void refreshWordListStatus().catch(() => {});
    }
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
      requestPermissions: byId("lookupExplanationSource").value === "custom" || customInlineGlossRequested(),
      statusMessage: t("options.status.switchedProfile", {
        name: activeLlmProfile()?.name ?? t("options.status.untitledProvider")
      })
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
    await saveOptions({ statusMessage: t("options.status.profileAdded", { name: profile.name }) });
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
    await saveOptions({ statusMessage: t("options.status.profileCreated", { name: duplicate.name }) });
  });

  byId("delete-llm-profile").addEventListener("click", async () => {
    const button = byId("delete-llm-profile");
    if (button.dataset.confirm !== "true") {
      button.dataset.confirm = "true";
      button.textContent = t("options.status.confirmDelete");
      setStatus(t("options.status.confirmDeleteProfile"), {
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
    if (llmProfiles.length === 0 && byId("inlineGlossSource").value === "custom") {
      byId("inlineGlossEnabled").checked = false;
    }
    resetDeleteConfirmation();
    renderLlmWorkspace();
    await saveOptions({ statusMessage: t("options.status.profileDeleted", { name: deleted.name }) });
  });

  byId("toggle-llm-api-key").addEventListener("click", () => {
    llmApiKeyVisible = !llmApiKeyVisible;
    const input = byId("llmApiKey");
    const button = byId("toggle-llm-api-key");
    input.type = llmApiKeyVisible ? "text" : "password";
    button.textContent = t(llmApiKeyVisible ? "common.hide" : "common.show");
    button.setAttribute("aria-pressed", String(llmApiKeyVisible));
  });

  byId("test-llm-connection").addEventListener("click", testActiveLlmProvider);

  byId("lumora-refresh-highlight").addEventListener("click", refreshLumoraHighlightState);
  byId("lumora-logout").addEventListener("click", signOutLumoraAccount);
  byId("lumora-refresh-wordbooks").addEventListener("click", () => refreshLumoraWordbooks({ force: true }));
  byId("lumora-wordbook-list").addEventListener("click", handleLumoraWordbookListClick);
  importWordbookButton.addEventListener("click", importSelectedWordbook);
  byId("retry-wordbook-import").addEventListener("click", retryLocalWordbookImport);
  byId("export-unknown-txt").addEventListener("click", () => exportUnknownWords("txt"));
  byId("export-unknown-json").addEventListener("click", () => exportUnknownWords("json"));
  byId("sync-pending-words").addEventListener("click", syncPendingWords);
  byId("clear-unknown").addEventListener("click", async () => {
    const response = await chrome.runtime.sendMessage({ type: "OWH_CLEAR_UNKNOWN_WORDS" });
    setStatus(response?.ok ? t("options.status.wordsCleared") : t("options.status.wordsClearFailed"), {
      state: response?.ok ? "success" : "error",
      dismissAfterMs: response?.ok ? STATUS_DISMISS_DELAY_MS : 0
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

  applyLanguageSettings(values);
  setValue("lumoraBackendOrigin", values.lumoraBackendOrigin);
  setCheckedValues("dictionaryProvider", values.enabledDictionaryProviderIds);
  const checkedDictionaryProviderIds = checkedValues("dictionaryProvider");
  // Tests can select the fixture dictionary through storage, outside these controls.
  enabledDictionaryProviderIds = BUILD_MODE === "test" && Array.isArray(values.enabledDictionaryProviderIds)
    ? values.enabledDictionaryProviderIds
    : checkedDictionaryProviderIds;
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
  setValue("youtubeCaptionHistoryCount", normalizeYouTubeCaptionHistoryCount(values.youtubeCaptionHistoryCount));
  setChecked("youtubePlaybackTrackingEnabled", values.youtubePlaybackTrackingEnabled);
  setChecked("sendContext", values.sendContext);
  setValue("lookupExplanationSource", resolveLookupExplanationSource(values));
  renderLookupExplanationHint();
  setChecked("inlineGlossEnabled", values.inlineGlossEnabled === true);
  setValue("inlineGlossSource", normalizeInlineGlossSource(values.inlineGlossSource));
  renderGlobalAccessReconfirmation();

  const migration = migrateLlmStorage(values);
  llmProfiles = migration.profiles;
  activeLlmProfileId = migration.activeProfileId;
  renderLlmWorkspace();
  optionsReady = true;
  byId("lookupExplanationSource").disabled = false;

  if (migration.migrated) {
    const activeProfile = activeLlmProfile();
    await chrome.storage.local.set({
      llmProfiles,
      activeLlmProfileId,
      ...(activeProfile ? legacyLlmFieldsForProfile(activeProfile) : {})
    });
  }
  await refreshLumoraSessionStatus({ highlightSignIn: location.hash === "#account-heading" });
  if (RUNTIME_DIAGNOSTICS_AVAILABLE) {
    await refreshRuntimeDiagnosticStatus();
  }
}

function applyLanguageSettings({ uiLocale, explanationLocale }) {
  extensionI18n.setLocale(resolveSupportedLocale(uiLocale, LOCALE_DEFAULTS.uiLocale));
  setValue("uiLocale", extensionI18n.locale);
  setValue("explanationLocale", resolveSupportedLocale(explanationLocale, LOCALE_DEFAULTS.explanationLocale));
  populateLlmPresetSelect();
  localizeDocument(document);
}

async function ensureConfigReady() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_ENSURE_CONFIG_READY" });
  if (!response?.ok) {
    throw new Error(response?.error ?? "Extension configuration initialization failed.");
  }
}

function readForm() {
  const captionHistoryCountInput = byId("youtubeCaptionHistoryCount");
  if (!captionHistoryCountInput.reportValidity()) {
    throw new Error("Invalid YouTube caption history count.");
  }
  captureActiveLlmProfile();
  llmProfiles = normalizeLlmProfiles(llmProfiles);
  if (!llmProfiles.some((profile) => profile.id === activeLlmProfileId)) {
    activeLlmProfileId = llmProfiles[0]?.id ?? "";
  }
  const inlineGlossSource = normalizeInlineGlossSource(byId("inlineGlossSource").value);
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
    uiLocale: resolveSupportedLocale(byId("uiLocale").value, LOCALE_DEFAULTS.uiLocale),
    explanationLocale: resolveSupportedLocale(
      byId("explanationLocale").value,
      LOCALE_DEFAULTS.explanationLocale
    ),
    lumoraBackendOrigin: byId("lumoraBackendOrigin").value.trim(),
    enabledDictionaryProviderIds,
    enabledTranslationProviderIds: checkedValues("translationProvider"),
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
    ...lookupExplanationFlagsForSource(byId("lookupExplanationSource").value),
    inlineGlossSource,
    inlineGlossEnabled: byId("inlineGlossEnabled").checked && (inlineGlossSource === "account" || llmProfiles.length > 0),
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
    youtubeCaptionHistoryCount: normalizeYouTubeCaptionHistoryCount(Number(captionHistoryCountInput.value)),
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
      setStatus(permissionWarning || options.statusMessage || t("common.saved"), {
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
      setStatus(t("options.status.saveFailed"), { state: "error", dismissAfterMs: 0 });
    }
    throw error;
  }
}

function scheduleAutoSave() {
  formRevision += 1;
  cancelScheduledAutoSave();
  setStatus(t("options.status.saving"), { state: "pending", dismissAfterMs: 0 });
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
    name.textContent = profile.name || t("options.status.untitledProvider");
    const meta = document.createElement("span");
    meta.className = "profile-card-meta";
    meta.textContent = `${protocolLabel(profile.protocol)} · ${profile.model || t("options.status.noModel")}`;
    button.append(dot, name, meta);
    llmProfileList.append(button);
  }
}

function renderLlmProfileValidation() {
  const node = byId("llm-profile-validation");
  const profile = activeLlmProfile();
  if (!profile) {
    node.textContent = t("options.status.addProfile");
    node.dataset.state = "warning";
    return;
  }
  const validation = validateLlmProfile(profile);
  if (validation.errors.length > 0) {
    node.textContent = t("options.status.needsSetup", {
      details: localizeLlmValidationMessages(validation.errors)
    });
    node.dataset.state = "error";
    return;
  }
  if (validation.warnings.length > 0) {
    node.textContent = t("options.status.readyWarning", {
      details: localizeLlmValidationMessages(validation.warnings)
    });
    node.dataset.state = "warning";
    return;
  }
  node.textContent = t("options.status.ready");
  node.dataset.state = "ready";
}

function updateLlmEditorHeadings() {
  const profile = activeLlmProfile();
  if (!profile) {
    return;
  }
  byId("llm-editor-title").textContent = profile.name || t("options.status.untitledProvider");
  byId("llm-editor-subtitle").textContent = `${protocolLabel(profile.protocol)} · ${profile.model || t("options.status.modelNotSet")}`;
  byId("llm-api-key-optional").textContent = profile.apiKeyRequired
    ? ""
    : `(${t("common.optional").toLocaleLowerCase(extensionI18n.locale)})`;
  const preset = getLlmProviderPreset(profile.presetId);
  byId("llm-preset-name").textContent = preset?.name ?? t("common.custom");
}

function renderLookupExplanationHint() {
  const hint = byId("lookup-explanation-hint");
  const source = byId("lookupExplanationSource").value;
  hint.textContent = source === "account"
    ? t("options.llm.accountHint")
    : source === "custom" ? t("options.llm.customLookupHint") : "";
  hint.hidden = !hint.textContent;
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
  const selectedPresetId = llmNewPreset.value;
  llmNewPreset.replaceChildren();
  const groups = new Map();
  for (const preset of LLM_PROVIDER_PRESETS) {
    let group = groups.get(preset.category);
    if (!group) {
      group = document.createElement("optgroup");
      group.label = localizedPresetCategory(preset.category);
      groups.set(preset.category, group);
      llmNewPreset.append(group);
    }
    const option = document.createElement("option");
    option.value = preset.id;
    option.textContent = preset.name;
    group.append(option);
  }
  if (selectedPresetId && llmNewPreset.querySelector(`option[value="${CSS.escape(selectedPresetId)}"]`)) {
    llmNewPreset.value = selectedPresetId;
  }
}

async function testActiveLlmProvider() {
  captureActiveLlmProfile();
  renderLlmProfileList();
  renderLlmProfileValidation();
  const profile = activeLlmProfile();
  if (!profile) {
    showLlmConnectionResult("error", t("options.status.providerBeforeTest"));
    return;
  }
  const validation = validateLlmProfile(profile);
  if (validation.errors.length > 0) {
    showLlmConnectionResult("error", localizeLlmValidationMessages(validation.errors));
    return;
  }
  const button = byId("test-llm-connection");
  button.disabled = true;
  button.textContent = t("options.status.testing");
  showLlmConnectionResult("pending", t("options.status.testingProvider", { name: profile.name }));
  try {
    const { permissionWarning } = await saveOptions({
      requestPermissions: true,
      statusMessage: t("options.status.providerSaved")
    });
    if (permissionWarning) {
      showLlmConnectionResult("error", permissionWarning);
      return;
    }
    const response = await chrome.runtime.sendMessage({
      type: "OWH_TEST_LLM_PROVIDER",
      profileId: profile.id
    });
    if (!response.ok) {
      showLlmConnectionResult("error", t("options.status.providerTestFailedShort"));
      setStatus(t("options.status.providerTestFailed"), { state: "error" });
      return;
    }
    const preview = response.preview ? `\n${response.preview}` : "";
    showLlmConnectionResult(
      "success",
      t("options.status.providerTestResult", {
        name: response.providerName,
        model: response.model,
        elapsed: extensionI18n.number(response.elapsedMs),
        preview
      })
    );
    setStatus(t("options.status.providerTestSucceeded", { name: response.providerName }), {
      state: "success"
    });
  } catch {
    showLlmConnectionResult("error", t("options.status.providerTestFailedShort"));
    setStatus(t("options.status.providerTestFailed"), { state: "error" });
  } finally {
    button.disabled = false;
    button.textContent = t("options.llm.test");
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
  button.textContent = t("common.delete");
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
  return t("options.llm.openAiCompatible");
}

function localizedPresetCategory(category) {
  const keys = {
    "Official APIs": "options.llm.category.official",
    "OpenAI-compatible clouds": "options.llm.category.clouds",
    "Local runtimes": "options.llm.category.local",
    Custom: "options.llm.category.custom"
  };
  return t(keys[category] ?? "options.llm.category.custom");
}

function localizeLlmValidationMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .map(localizeLlmValidationMessage)
    .join(" ");
}

function localizeLlmValidationMessage(message) {
  const exactKeys = {
    "Give this profile a name.": "options.validation.profileName",
    "Base URL must use http or https.": "options.validation.baseProtocol",
    "Base URL must be a valid absolute URL.": "options.validation.baseAbsolute",
    "Replace the preset placeholders with your provider values.": "options.validation.placeholders",
    "Endpoint path is required.": "options.validation.endpointRequired",
    "Model ID is required.": "options.validation.modelRequired",
    "API key is required for this profile.": "options.validation.apiKeyRequired",
    "API key header must be a valid HTTP header name.": "options.validation.apiKeyHeader",
    "API key query parameter is required.": "options.validation.queryRequired",
    "This provider uses unencrypted HTTP outside localhost.": "options.validation.unencryptedHttp",
    "Base URL must not contain embedded credentials.": "options.validation.embeddedCredentials",
    "The saved API key is not sent while authentication is set to None.": "options.validation.unusedApiKey",
    "max_completion_tokens only affects OpenAI-compatible requests.": "options.validation.maxTokensField",
    "Custom headers JSON must be an object.": "options.validation.headersObject",
    "Custom headers must be valid JSON or one Header: value pair per line.": "options.validation.headersFormat"
  };
  if (exactKeys[message]) {
    return t(exactKeys[message]);
  }
  const patterns = [
    [/^The browser does not allow the API key header (.+)\.$/u, "options.validation.forbiddenApiKeyHeader", "name"],
    [/^Custom header line (\d+) must use Header: value\.$/u, "options.validation.headerLine", "line"],
    [/^Invalid custom header name: (.+)\.$/u, "options.validation.headerName", "name"],
    [/^The browser does not allow the custom header (.+)\.$/u, "options.validation.forbiddenHeader", "name"],
    [/^Custom header (.+) must have a string, number, or boolean value\.$/u, "options.validation.headerValue", "name"],
    [/^Custom header (.+) contains an invalid line break\.$/u, "options.validation.headerLineBreak", "name"]
  ];
  for (const [pattern, key, variable] of patterns) {
    const match = pattern.exec(String(message));
    if (match) {
      return t(key, { [variable]: match[1] });
    }
  }
  return t("options.validation.invalid");
}

function wordCountLabel(count) {
  const normalized = Number(count) || 0;
  return t(pluralKey("options.status.wordCount", normalized), {
    count: extensionI18n.number(normalized)
  });
}

function phraseCountLabel(count) {
  const normalized = Number(count) || 0;
  return t(pluralKey("options.status.phraseCount", normalized), {
    count: extensionI18n.number(normalized)
  });
}

function isLlmEditorField(target) {
  return target instanceof Element && LLM_EDITOR_FIELD_IDS.has(target.id);
}

function shouldRequestPermissionsForChange(target) {
  if (!(target instanceof Element)) {
    return false;
  }
  const permissionFieldIds = new Set([
    "lumoraBackendOrigin",
    "deepLApiBaseUrl",
    "deepLXBaseUrl",
    "customHttpProviderConfig"
  ]);
  const llmPermissionFieldIds = new Set(["llmBaseUrl", "llmEndpointPath", "llmApiKey"]);
  if (target.id === "lookupExplanationSource") return target.value === "custom";
  if (target.id === "inlineGlossEnabled" || target.id === "inlineGlossSource") {
    return customInlineGlossRequested();
  }
  if (llmPermissionFieldIds.has(target.id)) {
    return byId("lookupExplanationSource").value === "custom" || customInlineGlossRequested();
  }
  const providerNames = new Set(["dictionaryProvider", "translationProvider"]);
  return permissionFieldIds.has(target.id) || providerNames.has(target.getAttribute("name") ?? "");
}

function customInlineGlossRequested() {
  return byId("inlineGlossEnabled").checked && byId("inlineGlossSource").value === "custom";
}

async function requestConfiguredHostPermissions(values) {
  const origins = configuredPermissionOrigins(values);
  if (origins.length === 0 || !chrome.permissions?.request) {
    return { warning: "" };
  }
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  return {
    warning: granted ? "" : t("options.status.permissionWarning")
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
  const fragmentTarget = document.getElementById(location.hash.slice(1));
  for (const [index, section] of [...document.querySelectorAll("[data-section-id]")].entries()) {
    const sectionId = section.dataset.sectionId;
    const toggle = section.querySelector("[data-section-toggle]");
    const body = section.querySelector("[data-section-body]");
    if (!sectionId || !toggle || !body) {
      continue;
    }
    body.id = `${section.id}-body`;
    toggle.setAttribute("aria-controls", body.id);
    toggle.dataset.sectionNumber = String(index + 1).padStart(2, "0");
    const collapsed = collapsedSections.includes(sectionId) && !section.contains(fragmentTarget);
    setSectionCollapsed(section, collapsed);
    toggle.addEventListener("click", () => {
      const nextCollapsed = toggle.getAttribute("aria-expanded") === "true";
      setSectionCollapsed(section, nextCollapsed, true);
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
  const indicator = document.querySelector(".settings-nav-indicator");
  const setActiveSection = (sectionId) => {
    for (const link of links) {
      if (link.dataset.sectionNav === sectionId) {
        link.setAttribute("aria-current", "location");
        if (indicator) {
          indicator.style.transform = `translate(${link.offsetLeft}px, ${link.offsetTop}px)`;
          indicator.style.width = `${link.offsetWidth}px`;
          indicator.style.height = `${link.offsetHeight}px`;
        }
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
    const visibleSections = sections.filter((section) => !section.hidden);
    let activeSection = visibleSections[0];
    for (const section of visibleSections) {
      if (section.getBoundingClientRect().top <= viewportAnchor) {
        activeSection = section;
      } else {
        break;
      }
    }
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
      activeSection = visibleSections.at(-1) ?? activeSection;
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
  new ResizeObserver(scheduleActiveSectionUpdate).observe(document.querySelector(".settings-nav-list"));
  updateActiveSection();
}

function setSectionCollapsed(section, collapsed, animate = false) {
  const toggle = section.querySelector("[data-section-toggle]");
  const body = section.querySelector("[data-section-body]");
  if (!toggle || !body) {
    return;
  }
  if (collapsed && body.contains(document.activeElement)) {
    toggle.focus();
  }
  body.classList.toggle("is-revealing", !collapsed && animate);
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

async function importSelectedWordbook() {
  const accountKey = wordbooksAccountKey;
  if (accountKey === undefined || importWordbookButton.disabled) {
    return;
  }
  const file = wordListFileInput.files?.[0];
  if (!file) {
    setStatus(t("options.status.chooseWordbookFile"), { state: "error", dismissAfterMs: 0 });
    return;
  }
  wordListFileInput.disabled = true;
  importWordbookButton.disabled = true;
  setStatus(accountKey
    ? t("options.status.uploading", { name: file.name })
    : t("options.status.importing"), { state: "pending", dismissAfterMs: 0 });
  try {
    const request = accountKey
      ? {
          type: "OWH_IMPORT_LUMORA_WORDBOOK",
          fileName: file.name,
          opaqueWordbookKey: accountKey,
          bytes: Array.from(new Uint8Array(await file.arrayBuffer()))
        }
      : { type: "OWH_IMPORT_WORDLIST", fileName: file.name, text: await file.text() };
    const response = await chrome.runtime.sendMessage(request);
    if (!response?.ok) {
      throw new Error(response?.error);
    }
    if (accountKey) {
      setStatus(t("options.status.wordbookImported", {
        count: extensionI18n.number(response.importedCount),
        name: response.item.name,
        duplicates: extensionI18n.number(response.duplicateCount)
      }), { state: "success" });
      await Promise.all([refreshLumoraWordbooks(), refreshLumoraHighlightStatus()]);
    } else {
      const duplicates = extensionI18n.number(response.duplicateCount);
      setStatus(response.phraseCount
        ? t("options.status.wordbookImported", {
            name: file.name,
            count: extensionI18n.number(response.importedCount),
            duplicates
          })
        : t("options.status.importedWords", {
            imported: extensionI18n.number(response.importedCount),
            ignored: extensionI18n.number(response.ignoredCount),
            duplicates
          }), { state: "success" });
      await refreshWordListStatus();
    }
  } catch {
    const errorKey = accountKey ? "options.status.wordbookUploadFailed" : "options.status.importFailed";
    setStatus(t(errorKey), { state: "error", dismissAfterMs: 0 });
  } finally {
    importWordbookButton.disabled = false;
    wordListFileInput.disabled = false;
    wordListFileInput.value = "";
  }
}

async function refreshLocalizedDynamicContent() {
  await Promise.all([
    refreshLumoraSessionStatus(),
    ...(RUNTIME_DIAGNOSTICS_AVAILABLE ? [refreshRuntimeDiagnosticStatus()] : [])
  ]);
}

async function refreshWordListStatus() {
  const requestId = ++latestWordListStatusRequestId;
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_WORDLIST_STATUS" });
  if (requestId !== latestWordListStatusRequestId) {
    return;
  }
  if (!response?.ok) {
    setStatus(t("options.status.wordListLoadFailed"), { state: "error", dismissAfterMs: 0 });
    return;
  }
  const imported = response.imported;
  byId("local-wordbook-saved").hidden = !imported;
  byId("wordbook-replace-hint").hidden = !imported;
  byId("imported-status").textContent = imported
    ? `${imported.name} (${[
        wordCountLabel(imported.wordCount),
        imported.phraseCount ? phraseCountLabel(imported.phraseCount) : "",
        formatDate(imported.importedAt)
      ].filter(Boolean).join(" · ")})`
    : "";
  if (wordbooksAccountKey && response.opaqueWordbookKey === wordbooksAccountKey) {
    renderLocalWordbookImportStatus(response.importSync);
  }
  const { wordCount, phraseCount, updatedAt } = response.unknown;
  const unknownStatus = byId("unknown-status");
  unknownStatus.hidden = !wordCount && !phraseCount;
  unknownStatus.textContent = [
    wordCount ? wordCountLabel(wordCount) : "",
    phraseCount ? phraseCountLabel(phraseCount) : "",
    updatedAt ? t("options.status.updatedAt", { date: formatDate(updatedAt) }) : ""
  ].filter(Boolean).join(" · ");
  const pendingCount = Number(response.sync?.pendingCount ?? 0);
  const pendingUploadCount = Number(response.sync?.pendingUploadCount ?? 0);
  const awaitingConfirmationCount = Number(response.sync?.awaitingConfirmationCount ?? 0);
  const syncStatus = byId("wordbook-sync-status");
  if (pendingCount === 0) {
    syncStatus.textContent = t("options.status.noPendingEntries");
  } else {
    const phases = [
      pendingUploadCount
        ? t("options.status.waitingUpload", { count: extensionI18n.number(pendingUploadCount) })
        : "",
      awaitingConfirmationCount
        ? t("options.status.awaitingConfirmation", {
          count: extensionI18n.number(awaitingConfirmationCount)
        })
        : ""
    ].filter(Boolean).join(" · ");
    const lastError = response.sync?.lastErrorMessage
      ? ` · ${t("options.status.lastAttemptFailed")}`
      : "";
    const prefix = response.sync?.signedIn
      ? t("options.status.pendingSignedIn", {
        count: extensionI18n.number(pendingCount),
        items: t(pluralKey("options.status.items", pendingCount))
      })
      : t("options.status.pendingSignedOut", {
        count: extensionI18n.number(pendingCount),
        items: t(pluralKey("options.status.items", pendingCount))
      });
    syncStatus.textContent = `${prefix}${phases ? ` (${phases})` : ""}${lastError}`;
  }
  byId("sync-pending-words").disabled = pendingCount === 0;
}

function renderLocalWordbookImportStatus(pending) {
  byId("wordbook-import-sync").hidden = !pending;
  byId("wordbook-import-sync-status").textContent = pending
    ? t(pending.failed ? "options.wordbooks.syncFailed" : "options.wordbooks.pending", { name: pending.name })
    : "";
  byId("retry-wordbook-import").hidden = !pending?.failed;
}

async function retryLocalWordbookImport() {
  const button = byId("retry-wordbook-import");
  button.disabled = true;
  setStatus(t("options.status.syncing"), { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({
      type: "OWH_SYNC_IMPORTED_WORDBOOK",
      opaqueWordbookKey: wordbooksAccountKey
    });
    if (!response?.ok) {
      throw new Error(response?.error);
    }
    setStatus(t("options.status.synced"), { state: "success" });
    await Promise.all([refreshLumoraWordbooks(), refreshLumoraHighlightStatus()]);
  } catch {
    setStatus(t("options.status.wordbookUploadFailed"), { state: "error", dismissAfterMs: 0 });
  } finally {
    button.disabled = false;
    await refreshWordListStatus();
  }
}

async function syncPendingWords() {
  const button = byId("sync-pending-words");
  button.disabled = true;
  setStatus(t("options.status.syncing"), { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_SYNC_PENDING_WORDS" });
    await refreshWordListStatus();
    if (response?.ok && Number(response.pendingCount ?? 0) === 0) {
      setStatus(t("options.status.synced"), { state: "success" });
      return;
    }
    setStatus(t("options.status.stillPending", {
      count: extensionI18n.number(Number(response?.pendingCount ?? 0))
    }), {
      state: "warning",
      dismissAfterMs: 0
    });
  } catch {
    setStatus(t("options.status.syncFailed"), { state: "error", dismissAfterMs: 0 });
  } finally {
    await refreshWordListStatus();
  }
}

function updateInlineGlossSignInHint() {
  byId("inline-gloss-sign-in-hint").hidden = !(lumoraSignedOut && byId("inlineGlossSource").value === "account");
}

async function refreshLumoraSessionStatus({ highlightSignIn = false } = {}) {
  const requestId = ++latestSessionStatusRequestId;
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_LUMORA_SESSION" });
  if (requestId !== latestSessionStatusRequestId) {
    return;
  }
  const session = response?.session;
  lumoraSignedOut = response?.ok === true && !session?.signedIn;
  updateInlineGlossSignInHint();
  if (!response?.ok || !session?.signedIn) {
    byId("lumora-signed-in-status").textContent = t(response?.ok ? "common.signedOut" : "common.unavailable");
    byId("lumora-backend-status").textContent = response?.ok
      ? byId("lumoraBackendOrigin").value.trim() || t("common.notSet")
      : "—";
    byId("lumora-account-status").textContent = "—";
    byId("lumora-highlight-status").textContent = "—";
    renderWordbookMode(response?.ok ? null : undefined);
    renderLumoraDictionarySources([], { signedIn: false });
    if (lumoraSignedOut && highlightSignIn) {
      const accountSection = byId("section-account");
      accountSection.classList.add("is-sign-in-highlighted");
      window.setTimeout(() => accountSection.classList.remove("is-sign-in-highlighted"), ACCOUNT_HIGHLIGHT_DURATION_MS);
    }
    await refreshWordListStatus();
    return;
  }
  renderWordbookMode(response.opaqueWordbookKey);
  byId("lumora-signed-in-status").textContent = t("common.signedIn");
  byId("lumora-backend-status").textContent = session.backendOrigin;
  byId("lumora-account-status").textContent = session.email || session.userId;
  if (session.backendOrigin && !byId("lumoraBackendOrigin").value.trim()) {
    setValue("lumoraBackendOrigin", session.backendOrigin);
  }
  await Promise.all([
    refreshLumoraHighlightStatus(),
    refreshLumoraWordbooks(),
    refreshLumoraDictionarySources(),
    refreshWordListStatus()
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
        message: t("options.status.dictionariesLoadFailed")
      });
      return;
    }
    renderLumoraDictionarySources(response.sources ?? [], {
      signedIn: true,
      usesDefaults: Boolean(response.usesDefaults)
    });
  } catch {
    renderLumoraDictionarySources([], {
      signedIn: true,
      message: t("options.status.dictionariesLoadFailed")
    });
  } finally {
    delete list.dataset.loading;
  }
}

function renderLumoraDictionarySources(sources, options = {}) {
  const list = byId("lumora-dictionary-list");
  const summary = byId("lumora-dictionary-summary");
  byId("lumora-dictionary-hint").hidden = !options.signedIn || sources.length === 0;
  list.replaceChildren();
  if (!options.signedIn) {
    summary.textContent = t("common.signedOut");
  } else if (sources.length === 0) {
    summary.textContent = t("common.unavailable");
  } else {
    const enabledCount = sources.filter((source) => source.enabled && source.queryable).length;
    summary.textContent = t("options.status.enabledRegistered", {
      enabled: extensionI18n.number(enabledCount),
      registered: extensionI18n.number(sources.length),
      defaults: options.usesDefaults ? t("options.status.defaultsSuffix") : ""
    });
  }

  if (!options.signedIn || sources.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-hint";
    empty.textContent = options.message ?? (
      options.signedIn
        ? t("options.status.noDictionaries")
        : t("options.providers.accountSignedOut")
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
    checkbox.setAttribute("aria-label", t("options.status.dictionarySourceState", {
      name: source.displayName || source.sourceId,
      state: t(source.enabled ? "options.status.enabled" : "options.status.notEnabled")
    }));
    const copy = document.createElement("span");
    copy.className = "account-dictionary-copy";
    const name = document.createElement("span");
    name.className = "account-dictionary-name";
    name.textContent = source.displayName || source.sourceId;
    const meta = document.createElement("span");
    meta.className = "account-dictionary-meta";
    meta.textContent = `${source.sourceId} · ${source.kind}${
      source.queryable ? "" : ` · ${t("options.status.sourceUnavailable")}`
    }`;
    copy.append(name, meta);
    item.append(checkbox, copy);
    list.append(item);
  }
}

async function refreshLumoraHighlightStatus() {
  const response = await chrome.runtime.sendMessage({ type: "OWH_GET_LUMORA_HIGHLIGHT_STATE" });
  if (!response?.ok && !response?.highlight?.revision) {
    byId("lumora-highlight-status").textContent = t("common.unavailable");
    return;
  }
  const highlight = response.highlight;
  if (!highlight?.revision) {
    byId("lumora-highlight-status").textContent = t("common.notLoaded");
    return;
  }
  const count = highlight.counts?.effectiveHighlights;
  const countLabel = count === undefined
    ? t("options.status.loaded")
    : t(pluralKey("options.status.highlightCount", count), { count: extensionI18n.number(count) });
  const staleLabel = highlight.stale || response.stale ? t("options.status.highlightStale") : "";
  const syncedAt = highlight.lastSuccessAt
    ? ` · ${t("options.status.updatedAt", { date: formatDate(highlight.lastSuccessAt) })}`
    : "";
  byId("lumora-highlight-status").textContent = `${countLabel}${staleLabel}${syncedAt}`;
}

async function refreshLumoraHighlightState() {
  byId("lumora-refresh-highlight").disabled = true;
  setStatus(t("options.status.refreshingHighlight"), { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_REFRESH_LUMORA_HIGHLIGHT_STATE" });
    await Promise.all([
      refreshLumoraHighlightStatus(),
      refreshLumoraDictionarySources({ force: true })
    ]);
    if (!response?.ok && !response?.highlight?.revision) {
      setStatus(t("options.status.highlightRefreshFailed"), { state: "error", dismissAfterMs: 0 });
      return;
    }
    if (response?.stale) {
      setStatus(t("options.status.highlightCached"), {
        state: "warning",
        dismissAfterMs: 0
      });
      return;
    }
    setStatus(t("options.status.highlightRefreshed"), { state: "success" });
  } catch {
    setStatus(t("options.status.highlightRefreshFailed"), { state: "error", dismissAfterMs: 0 });
  } finally {
    byId("lumora-refresh-highlight").disabled = false;
  }
}

function renderWordbookMode(accountKey) {
  const list = byId("lumora-wordbook-list");
  if (accountKey !== wordbooksAccountKey) {
    list.replaceChildren();
    renderLocalWordbookImportStatus(null);
  }
  wordbooksAccountKey = accountKey;
  const signedIn = Boolean(accountKey);
  byId("wordbook-library").hidden = accountKey === undefined;
  byId("local-wordbook-hints").hidden = signedIn;
  byId("local-wordbook-panel").hidden = signedIn;
  byId("account-wordbook-panel").hidden = !signedIn;
}

async function refreshLumoraWordbooks(options = {}) {
  const accountKey = wordbooksAccountKey;
  if (!accountKey) {
    return;
  }
  const requestId = ++latestWordbookListRequestId;
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_LIST_LUMORA_WORDBOOKS" });
    if (accountKey !== wordbooksAccountKey || requestId !== latestWordbookListRequestId) {
      return;
    }
    if (!response?.ok || response.opaqueWordbookKey !== accountKey) {
      throw new Error(response?.error);
    }
    renderLumoraWordbooks(response.items);
    if (options.force) {
      setStatus(t("options.status.wordbooksLoaded", {
        count: extensionI18n.number(response.items.length)
      }), { state: "success" });
    }
  } catch {
    if (accountKey === wordbooksAccountKey && requestId === latestWordbookListRequestId) {
      const message = t("options.status.wordbooksLoadFailed");
      renderLumoraWordbooks([], message);
      if (options.force) {
        setStatus(message, { state: "error", dismissAfterMs: 0 });
      }
    }
  }
}

function renderLumoraWordbooks(items, emptyMessage = t("options.status.noWordbooks")) {
  const list = byId("lumora-wordbook-list");
  list.replaceChildren();
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-hint";
    empty.id = "lumora-wordbook-empty";
    empty.textContent = emptyMessage;
    list.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("article");
    row.className = "wordbook-item";
    row.dataset.bookId = String(item.id);
    row.dataset.bookLifetimeId = item.lifetimeId;

    const info = document.createElement("div");
    const title = document.createElement("p");
    title.className = "wordbook-item-title";
    title.textContent = item.name;
    const meta = document.createElement("p");
    meta.className = "wordbook-item-meta";
    meta.textContent = t("options.status.wordbookMeta", {
      entries: t("options.status.entriesCount", { count: extensionI18n.number(item.entryCount) }),
      words: wordCountLabel(item.wordCount),
      phrases: phraseCountLabel(item.phraseCount),
      state: t(item.isActive ? "common.active" : "common.inactive")
    });
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "wordbook-item-actions";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "button compact";
    toggle.dataset.action = "toggle-active";
    toggle.dataset.bookId = String(item.id);
    toggle.dataset.isActive = String(Boolean(item.isActive));
    toggle.textContent = t(item.isActive ? "common.deactivate" : "common.activate");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button danger compact";
    remove.dataset.action = "delete";
    remove.dataset.bookId = String(item.id);
    remove.dataset.confirm = "false";
    remove.textContent = t("common.delete");
    actions.append(toggle, remove);
    row.append(info, actions);
    list.append(row);
  }
}

async function handleLumoraWordbookListClick(event) {
  const button = event.target.closest?.("button[data-action]");
  if (!button) {
    return;
  }
  const bookId = button.dataset.bookId;
  const bookLifetimeId = button.closest(".wordbook-item")?.dataset.bookLifetimeId;
  const opaqueWordbookKey = wordbooksAccountKey;
  if (!bookId || !bookLifetimeId || !opaqueWordbookKey) {
    return;
  }
  if (button.dataset.action === "toggle-active") {
    button.disabled = true;
    const nextActive = button.dataset.isActive !== "true";
    try {
      const response = await chrome.runtime.sendMessage({
        type: "OWH_SET_LUMORA_WORDBOOK_ACTIVE",
        bookId,
        bookLifetimeId,
        opaqueWordbookKey,
        isActive: nextActive
      });
      if (!response?.ok) {
        setStatus(t("options.status.wordbookUpdateFailed"), { state: "error", dismissAfterMs: 0 });
        return;
      }
      setStatus(t("options.status.wordbookState", {
        name: response.item.name,
        state: t(response.item?.isActive ? "common.active" : "common.inactive")
      }), { state: "success" });
      await refreshLumoraWordbooks();
      await refreshLumoraHighlightStatus();
    } catch {
      setStatus(t("options.status.wordbookUpdateFailed"), { state: "error", dismissAfterMs: 0 });
    } finally {
      button.disabled = false;
    }
    return;
  }

  if (button.dataset.action === "delete") {
    if (button.dataset.confirm !== "true") {
      button.dataset.confirm = "true";
      button.textContent = t("options.status.confirmDelete");
      setStatus(t("options.status.confirmDeleteWordbook"), {
        state: "warning",
        dismissAfterMs: 5000
      });
      setTimeout(() => {
        if (button.isConnected && button.dataset.confirm === "true") {
          button.dataset.confirm = "false";
          button.textContent = t("common.delete");
        }
      }, 5000);
      return;
    }
    button.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "OWH_DELETE_LUMORA_WORDBOOK",
        bookId,
        bookLifetimeId,
        opaqueWordbookKey
      });
      if (!response?.ok) {
        setStatus(t("options.status.wordbookDeleteFailed"), { state: "error", dismissAfterMs: 0 });
        return;
      }
      setStatus(t("options.status.wordbookDeleted"), { state: "success" });
      await refreshLumoraWordbooks();
      await refreshLumoraHighlightStatus();
    } catch {
      setStatus(t("options.status.wordbookDeleteFailed"), { state: "error", dismissAfterMs: 0 });
    } finally {
      button.disabled = false;
    }
  }
}

async function signInLumoraAccount() {
  const backendInput = byId("lumoraBackendOrigin");
  const rawBackendOrigin = backendInput.value.trim();
  if (!rawBackendOrigin) {
    setStatus(t("options.status.loginRequired"), { state: "error", dismissAfterMs: 0 });
    return;
  }

  let backendOrigin;
  try {
    backendOrigin = normalizeBackendOrigin(rawBackendOrigin);
    backendInput.value = backendOrigin;
  } catch {
    backendInput.focus();
    setStatus(t("options.status.backendOriginInvalid"), { state: "error", dismissAfterMs: 0 });
    return;
  }

  byId("lumora-login").disabled = true;
  setStatus(t("options.status.signingIn"), { state: "pending", dismissAfterMs: 0 });
  try {
    const originPattern = originPatternForUrl(backendOrigin);
    if (originPattern && chrome.permissions?.request) {
      const granted = await chrome.permissions.request({ origins: [originPattern] }).catch(() => false);
      if (!granted) {
        setStatus(t("options.status.hostPermissionDenied"), {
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
      authScreen: {
        left: window.screen.availLeft,
        top: window.screen.availTop,
        width: window.screen.availWidth,
        height: window.screen.availHeight
      }
    });
    if (!response?.ok) {
      setStatus(t(response?.category === "auth_cancelled"
        ? "options.status.signInCancelled" : "options.status.signInFailed"), {
        state: response?.category === "auth_cancelled" ? "warning" : "error", dismissAfterMs: 0
      });
      await refreshLumoraSessionStatus();
      return;
    }
    setStatus(t("options.status.signedInAs", {
      email: response.session?.email ?? ""
    }), { state: "success" });
    await refreshLumoraSessionStatus();
  } catch {
    setStatus(t("options.status.signInFailed"), { state: "error", dismissAfterMs: 0 });
  } finally {
    byId("lumora-login").disabled = false;
  }
}

async function signOutLumoraAccount() {
  byId("lumora-logout").disabled = true;
  setStatus(t("options.status.signingOut"), { state: "pending", dismissAfterMs: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_LUMORA_LOGOUT" });
    if (!response?.ok) {
      setStatus(t("options.status.signOutFailed"), { state: "error", dismissAfterMs: 0 });
      return;
    }
    setStatus(t("options.status.signedOut"), { state: "success" });
    await refreshLumoraSessionStatus();
  } catch {
    setStatus(t("options.status.signOutFailed"), { state: "error", dismissAfterMs: 0 });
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
  } catch {
    byId("runtime-diagnostics-recording").textContent = t("common.unavailable");
    byId("runtime-diagnostics-events").textContent = "—";
    byId("runtime-diagnostics-updated").textContent = "—";
    setStatus(t("options.status.diagnosticsReadFailed"), {
      state: "error",
      dismissAfterMs: 0
    });
  } finally {
    button.disabled = false;
  }
}

function renderRuntimeDiagnosticStatus(status) {
  byId("runtime-diagnostics-recording").textContent = !status.available
    ? t("common.unavailable")
    : t(status.enabled ? "options.status.diagnosticsOn" : "options.status.diagnosticsOff", {
      mode: status.buildMode
    });
  byId("runtime-diagnostics-build").textContent = status.buildId ?? "—";
  byId("runtime-diagnostics-events").textContent = status.available
    ? t("options.status.eventsRetained", {
      events: extensionI18n.number(Number(status.eventCount ?? 0)),
      maxEvents: extensionI18n.number(Number(status.maxEventCount ?? 2500)),
      bytes: formatDiagnosticBytes(status.approximateBytes),
      maxBytes: formatDiagnosticBytes(status.maxBytes),
      rotated: status.droppedEventCount > 0
        ? t("options.status.eventsRotated", {
          count: extensionI18n.number(status.droppedEventCount)
        })
        : ""
    })
    : t("options.status.noneRetained");
  byId("runtime-diagnostics-updated").textContent = formatDiagnosticTimestamp(status.updatedAt);
  byId("runtimeDiagnosticsEnabled").checked = status.enabled === true;
  byId("export-runtime-diagnostics").disabled = !status.available;
  byId("clear-runtime-diagnostics").disabled = !status.available;
}

async function exportRuntimeDiagnostics() {
  const button = byId("export-runtime-diagnostics");
  button.disabled = true;
  setStatus(t("options.status.preparingDiagnostics"), { state: "pending", dismissAfterMs: 0 });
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
    setStatus(t("options.status.exported", { name: response.fileName }), { state: "success" });
    await refreshRuntimeDiagnosticStatus();
  } catch {
    setStatus(t("options.status.diagnosticExportFailed"), {
      state: "error",
      dismissAfterMs: 0
    });
  } finally {
    button.disabled = false;
  }
}

async function clearRuntimeDiagnostics() {
  if (!globalThis.confirm(t("options.status.clearDiagnosticsConfirm"))) {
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
    setStatus(t("options.status.diagnosticsCleared"), { state: "success" });
  } catch {
    setStatus(t("options.status.diagnosticsClearFailed"), {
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
    return `${extensionI18n.number(Math.max(1, Math.round(bytes / 1000)))} KB`;
  }
  return `${extensionI18n.number(Math.round((bytes / 1_000_000) * 10) / 10, {
    maximumFractionDigits: 1
  })} MB`;
}

function formatDiagnosticTimestamp(value) {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : extensionI18n.date(date);
}

async function exportUnknownWords(format) {
  const response = await chrome.runtime.sendMessage({ type: "OWH_EXPORT_UNKNOWN_WORDS", format });
  if (!response?.ok) {
    setStatus(t("options.status.exportFailed"), { state: "error", dismissAfterMs: 0 });
    return;
  }
  const url = URL.createObjectURL(new Blob([response.content], { type: response.mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = response.fileName;
  link.click();
  URL.revokeObjectURL(url);
  setStatus(t("options.status.exported", { name: response.fileName }), { state: "success" });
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
  return value ? extensionI18n.date(value) : t("common.unknown");
}
