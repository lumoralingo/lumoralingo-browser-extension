import { extensionI18n, resolveSupportedLocale } from "../../i18n.js";
import {
  normalizeInlineGlossSource,
  normalizeYouTubeCaptionHistoryCount
} from "../../../../../packages/extension-config/src/index.js";

export function createConfigurationController(options) {
  const state = options.state;
  let generation = 0;
  let reconcileScheduled = false;
  let reconcileRunning = false;
  let reconcilePending = false;
  let reloadWordbookPending = false;
  const reconcileReasons = new Set();

  function scheduleReconcile(reason, scheduleOptions = {}) {
    reconcilePending = true;
    reloadWordbookPending ||= Boolean(scheduleOptions.reloadWordbook);
    reconcileReasons.add(reason);
    options.invalidateMatcherRequests();
    if (reconcileScheduled || reconcileRunning) {
      return;
    }
    reconcileScheduled = true;
    queueMicrotask(() => {
      reconcileScheduled = false;
      void drainReconciles();
    });
  }

  async function drainReconciles() {
    if (reconcileRunning) {
      return;
    }
    reconcileRunning = true;
    try {
      while (reconcilePending) {
        reconcilePending = false;
        const reloadWordbook = reloadWordbookPending;
        reloadWordbookPending = false;
        const reason = Array.from(reconcileReasons).sort().join("+") || "config-change";
        reconcileReasons.clear();
        try {
          await reconcile(reason, { reloadWordbook });
        } catch (error) {
          options.diagnostics.errors.push({
            phase: "config",
            message: error instanceof Error ? error.message : String(error)
          });
          options.syncYouTubeRuntimeDiagnostics("config-error");
          options.writeDiagnostics();
        }
      }
    } finally {
      reconcileRunning = false;
      if (reconcilePending) {
        scheduleReconcile("coalesced-follow-up", {
          reloadWordbook: reloadWordbookPending
        });
      }
    }
  }

  async function reconcile(reason, reconcileOptions = {}) {
    const response = await options.sendMessage({
      type: "OWH_GET_CONFIG",
      site: options.location.href
    });
    if (!response?.ok) {
      throw new Error(response?.error ?? "Unable to load extension configuration.");
    }
    const transition = apply(configFromPayload(response), reason);
    const wordbookSignal = Boolean(reconcileOptions.reloadWordbook) && (
      reason === "initialize" ||
      reason.includes("storage") ||
      reason.includes("supported-content") ||
      transition.siteChanged ||
      transition.scopeChanged
    );
    if (wordbookSignal && !transition.changed) {
      generation += 1;
      options.invalidateMatcherRequests();
    }

    if (!state.siteEnabled) {
      options.disableHighlighting({ preserveRuntimeConfig: true });
      options.diagnostics.timing.totalMs = performance.now() -
        (reconcileOptions.totalStartedAt ?? performance.now());
      options.syncYouTubeRuntimeDiagnostics(reason);
      options.writeDiagnostics();
      return transition;
    }

    options.enableHighlighting();
    options.clearHighlighterPendingRoots();
    if (wordbookSignal || transition.siteChanged || !options.diagnostics.revision) {
      await options.loadWordbook(reconcileOptions.totalStartedAt ?? performance.now(), {
        reconcile: state.initialized && options.diagnostics.revision !== null
      });
    }
    return transition;
  }

  function configFromPayload(payload, parseOptions = {}) {
    const config = payload?.config && typeof payload.config === "object" ? payload.config : payload ?? {};
    const explicitSiteEnabled = options.firstBoolean(
      payload?.siteEnabled,
      config.siteEnabled,
      payload?.highlightingEnabled,
      config.highlightingEnabled
    );
    const siteEnabled = explicitSiteEnabled ?? (
      parseOptions.inferSiteFromWordbook
        ? payload?.disabled === true
          ? false
          : payload?.ok === true
            ? true
            : state.siteEnabled
        : computeSiteEnabled(config)
    );
    return {
      siteEnabled,
      youtubeCaptionsEnabled: options.firstBoolean(
        payload?.youtubeCaptionsEnabled,
        config.youtubeCaptionsEnabled,
        state.youtubeCaptionsEnabled
      ) ?? false,
      youtubeCaptionHistoryCount: normalizeYouTubeCaptionHistoryCount(
        payload?.youtubeCaptionHistoryCount ?? config.youtubeCaptionHistoryCount ?? state.youtubeCaptionHistoryCount
      ),
      youtubePlaybackTrackingEnabled: options.firstBoolean(
        payload?.youtubePlaybackTrackingEnabled,
        config.youtubePlaybackTrackingEnabled,
        state.youtubePlaybackTrackingEnabled
      ) ?? false,
      lumoraSignedIn: options.firstBoolean(
        payload?.lumoraSignedIn,
        config.lumoraSignedIn,
        state.lumoraSignedIn
      ) ?? false,
      lumoraSessionVersion: String(
        payload?.lumoraSessionVersion ??
        config.lumoraSessionVersion ??
        state.lumoraSessionVersion ??
        ""
      ),
      sendContext: options.firstBoolean(payload?.sendContext, config.sendContext, state.sendContext) ?? true,
      accountExplanationsEnabled: options.firstBoolean(
        payload?.accountExplanationsEnabled,
        config.accountExplanationsEnabled,
        state.accountExplanationsEnabled
      ) ?? true,
      llmEnabled: options.firstBoolean(payload?.llmEnabled, config.llmEnabled, state.llmEnabled) ?? false,
      inlineGlossEnabled: options.firstBoolean(
        payload?.inlineGlossEnabled,
        config.inlineGlossEnabled,
        state.inlineGlossEnabled
      ) ?? false,
      inlineGlossSource: normalizeInlineGlossSource(
        payload?.inlineGlossSource ?? config.inlineGlossSource ?? state.inlineGlossSource
      ),
      activeLlmProfileId: String(
        payload?.activeLlmProfileId ?? config.activeLlmProfileId ?? state.activeLlmProfileId ?? ""
      ),
      activeLlmProfileRevision: String(
        payload?.activeLlmProfileRevision ??
        config.activeLlmProfileRevision ??
        state.activeLlmProfileRevision ??
        ""
      ),
      llmProviderType: String(
        payload?.llmProviderType ?? config.llmProviderType ?? state.llmProviderType ?? ""
      ),
      llmBaseUrl: String(payload?.llmBaseUrl ?? config.llmBaseUrl ?? state.llmBaseUrl ?? ""),
      llmModel: String(payload?.llmModel ?? config.llmModel ?? state.llmModel ?? ""),
      uiLocale: resolveSupportedLocale(payload?.uiLocale ?? config.uiLocale ?? state.uiLocale),
      explanationLocale: resolveSupportedLocale(
        payload?.explanationLocale ?? config.explanationLocale ?? state.explanationLocale
      ),
      lookupPopupTheme: options.firstLookupPopupTheme(
        payload?.lookupPopupTheme,
        config.lookupPopupTheme,
        state.lookupPopupTheme
      ),
      diagnosticsEnabled: options.firstBoolean(
        payload?.diagnosticsEnabled,
        config.diagnosticsEnabled,
        state.diagnosticsEnabled
      ) ?? false,
      runtimeDiagnosticsEnabled: options.firstBoolean(
        payload?.runtimeDiagnosticsEnabled,
        config.runtimeDiagnosticsEnabled,
        state.runtimeDiagnosticsEnabled
      ) ?? false,
      opaqueWordbookKey: parseOptions.ignoreWordbookScope
        ? state.opaqueWordbookKey
        : String(
            payload?.opaqueWordbookKey ??
            config.opaqueWordbookKey ??
            state.opaqueWordbookKey ??
            ""
          )
    };
  }

  function computeSiteEnabled(config) {
    if (!config || typeof config !== "object") {
      return state.siteEnabled;
    }
    const hostname = options.location.hostname;
    if (options.arrayOfStrings(config.siteBlocklist).includes(hostname)) {
      return false;
    }
    if (config.enableAllSites === true) {
      return true;
    }
    if (
      config.enableLocalhostByDefault === true &&
      (hostname === "127.0.0.1" || hostname === "localhost")
    ) {
      return true;
    }
    return options.arrayOfStrings(config.siteAllowlist).includes(hostname);
  }

  function apply(next, reason) {
    const previous = { ...state };
    const accountSessionChanged = next.lumoraSignedIn !== previous.lumoraSignedIn ||
      next.lumoraSessionVersion !== previous.lumoraSessionVersion;
    const lookupPolicyChanged = accountSessionChanged || next.sendContext !== previous.sendContext ||
      next.accountExplanationsEnabled !== previous.accountExplanationsEnabled || next.llmEnabled !== previous.llmEnabled;
    const changed =
      !state.initialized ||
      next.siteEnabled !== previous.siteEnabled ||
      next.youtubeCaptionsEnabled !== previous.youtubeCaptionsEnabled ||
      next.youtubeCaptionHistoryCount !== previous.youtubeCaptionHistoryCount ||
      next.youtubePlaybackTrackingEnabled !== previous.youtubePlaybackTrackingEnabled ||
      lookupPolicyChanged ||
      next.inlineGlossEnabled !== previous.inlineGlossEnabled ||
      next.inlineGlossSource !== previous.inlineGlossSource ||
      next.activeLlmProfileId !== previous.activeLlmProfileId ||
      next.activeLlmProfileRevision !== previous.activeLlmProfileRevision ||
      next.llmProviderType !== previous.llmProviderType ||
      next.llmBaseUrl !== previous.llmBaseUrl ||
      next.llmModel !== previous.llmModel ||
      next.uiLocale !== previous.uiLocale ||
      next.explanationLocale !== previous.explanationLocale ||
      next.lookupPopupTheme !== previous.lookupPopupTheme ||
      next.diagnosticsEnabled !== previous.diagnosticsEnabled ||
      next.runtimeDiagnosticsEnabled !== previous.runtimeDiagnosticsEnabled ||
      next.opaqueWordbookKey !== previous.opaqueWordbookKey;
    const siteChanged = next.siteEnabled !== previous.siteEnabled;
    const featureChanged = next.youtubeCaptionsEnabled !== previous.youtubeCaptionsEnabled;
    const activityScopeChanged = accountSessionChanged ||
      next.youtubePlaybackTrackingEnabled !== previous.youtubePlaybackTrackingEnabled;
    const popupThemeChanged = next.lookupPopupTheme !== previous.lookupPopupTheme;
    const localeChanged = next.uiLocale !== previous.uiLocale;
    const inlineGlossChanged =
      next.inlineGlossSource !== previous.inlineGlossSource ||
      (next.inlineGlossSource === "account" && accountSessionChanged) ||
      next.inlineGlossEnabled !== previous.inlineGlossEnabled ||
      next.sendContext !== previous.sendContext ||
      next.activeLlmProfileId !== previous.activeLlmProfileId ||
      next.activeLlmProfileRevision !== previous.activeLlmProfileRevision ||
      next.llmProviderType !== previous.llmProviderType ||
      next.llmBaseUrl !== previous.llmBaseUrl ||
      next.llmModel !== previous.llmModel;
    const scopeChanged = Boolean(
      next.opaqueWordbookKey &&
      previous.opaqueWordbookKey &&
      next.opaqueWordbookKey !== previous.opaqueWordbookKey
    );
    Object.assign(state, next, { initialized: true });
    extensionI18n.setLocale(next.uiLocale);
    options.setDiagnosticsEnabled(next.diagnosticsEnabled);
    if (popupThemeChanged) {
      options.refreshActiveLookupPopupTheme();
    }

    if (changed) {
      generation += 1;
      options.invalidateMatcherRequests();
      if (scopeChanged) {
        options.clearPendingLearningMutations();
      }
    }
    if (!previous.initialized || siteChanged || featureChanged || activityScopeChanged) {
      options.updateTextSourceConfig({
        siteEnabled: next.siteEnabled,
        youtubeCaptionsEnabled: next.youtubeCaptionsEnabled,
        youtubePlaybackTrackingEnabled: next.youtubePlaybackTrackingEnabled,
        lumoraSignedIn: next.lumoraSignedIn,
        lumoraSessionVersion: next.lumoraSessionVersion,
        buildMode: options.buildMode
      });
    }
    if ((!next.siteEnabled || !next.youtubeCaptionsEnabled) && (siteChanged || featureChanged)) {
      options.invalidateCaptionInteractions(reason);
    }
    options.syncYouTubeRuntimeDiagnostics(reason);
    const transition = {
      changed,
      siteChanged,
      featureChanged,
      activityScopeChanged,
      lookupPolicyChanged: previous.initialized && lookupPolicyChanged,
      localeChanged,
      inlineGlossChanged,
      scopeChanged
    };
    options.onApplied?.(next, reason, transition);
    return transition;
  }

  return Object.freeze({
    apply,
    configFromPayload,
    reconcile,
    scheduleReconcile,
    state,
    get generation() { return generation; }
  });
}
