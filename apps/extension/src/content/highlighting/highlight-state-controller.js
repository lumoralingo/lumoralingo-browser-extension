import { DEFAULT_LEARNING_LANGUAGE } from "@lumoralingo/language-core";
import { languageAtNode, pageLanguage } from "../language-context.js";
export function createHighlightStateController(controllerOptions) {
  const {
    captionHistory,
    diagnostics,
    legacyHandleByElement,
    legacyHandleUnregister,
    runtimeConfigState,
    wordbook
  } = controllerOptions;
  const DIAGNOSTICS_ID = controllerOptions.diagnosticsId;
  const HIGHLIGHT_CLASS = controllerOptions.highlightClass;
  const configuration = controllerOptions.configuration;
  const { apply: applyRuntimeConfiguration, configFromPayload, reconcile: reconcileConfig, scheduleReconcile: scheduleConfigReconcile } = configuration;
  const { applyWordbookEntries } = wordbook;
  const { cancelArmedCaptionLookupOperation } = controllerOptions.captionLookup;
  const { closePopup } = controllerOptions.lookupPopup;
  const { closeLookupTrigger } = controllerOptions.lookupToolbar;
  const domHighlighter = controllerOptions.highlighter;
  const {
    collectMatchingElements,
    installMutationObserver,
    installOpenShadowRootObservers,
    reconcileHighlightsForMatcherChange,
    refreshDiagnostics,
    scanRoot,
    writeDiagnostics
  } = domHighlighter;
  const {
    logLearningEvent,
    opaqueKeyFromPayload,
    sendMessage
  } = controllerOptions.actions;
  let waitingForLanguage = false;

  function supportedSourceLanguage() {
    const page = pageLanguage();
    if (page.learningLanguage) return page.learningLanguage;
    for (const element of document.body?.querySelectorAll("[lang]") ?? []) {
      const { learningLanguage } = languageAtNode(element);
      if (learningLanguage) return learningLanguage;
    }
    return controllerOptions.captionLanguage?.();
  }

  function sourceLanguageChanged() {
    if (waitingForLanguage && runtimeConfigState.siteEnabled && supportedSourceLanguage()) {
      waitingForLanguage = false;
      scheduleConfigReconcile("supported-content", { reloadWordbook: true });
    }
  }

  async function loadAndApplyWordbook(totalStartedAt = performance.now(), options = {}) {
    if (!runtimeConfigState.siteEnabled) {
      return;
    }
    const learningLanguage = supportedSourceLanguage();
    waitingForLanguage = !learningLanguage;
    if (!learningLanguage) {
      wordbook.invalidateMatcherRequests();
      diagnostics.revision = `unsupported:${pageLanguage().contentLanguage}`;
      installMutationObserver();
      installOpenShadowRootObservers(document.body);
      refreshDiagnostics();
      writeDiagnostics();
      return;
    }
    const request = wordbook.beginMatcherRequest(
      configuration.generation,
      runtimeConfigState.opaqueWordbookKey
    );
    const wordbookResponse = await sendMessage({
      type: "OWH_GET_WORDBOOK", learningLanguage,
      site: location.origin
    });
    const responseOpaqueKey = opaqueKeyFromPayload(
      wordbookResponse,
      wordbookResponse?.source ?? wordbookResponse?.wordbook?.source ?? wordbook.wordbookSource
    );

    const responseConfig = configFromPayload(wordbookResponse, {
      inferSiteFromWordbook: true,
      ignoreWordbookScope: true
    });
    const configTransition = applyRuntimeConfiguration(responseConfig, "wordbook-response");
    if (!runtimeConfigState.siteEnabled) {
      wordbook.clearActiveMatcherRequest();
      disableHighlightingForCurrentPage({ preserveRuntimeConfig: true });
      return;
    }
    if (!wordbook.isMatcherRequestCurrent(
      request,
      responseOpaqueKey,
      configuration.generation,
      runtimeConfigState.opaqueWordbookKey
    )) {
      if (configTransition.changed && runtimeConfigState.siteEnabled) {
        scheduleConfigReconcile("wordbook-config-race", { reloadWordbook: true });
      }
      return;
    }
    wordbook.clearActiveMatcherRequest();
    diagnostics.timing.wordbookFetchMs = Number(wordbookResponse.wordbookFetchMs ?? 0);

    if (!wordbookResponse.ok) {
      if (wordbookResponse.disabled) {
        applyRuntimeConfiguration({ ...responseConfig, siteEnabled: false }, "wordbook-site-disabled");
        disableHighlightingForCurrentPage({ preserveRuntimeConfig: true });
        return;
      }
      diagnostics.errors.push({
        phase: "wordbook",
        message: wordbookResponse.error ?? "Unable to fetch wordbook.",
        status: wordbookResponse.status ?? null
      });
      refreshDiagnostics();
      writeDiagnostics();
      return;
    }

    controllerOptions.setHighlightingDisabled(false);
    domHighlighter.clearPendingRoots();
    wordbook.setSource(wordbookResponse.source ?? wordbookResponse.wordbook?.source ?? "local");
    const vocabStartedAt = performance.now();
    const previousMatcher = wordbook.highlightMatcher;
    applyWordbookEntries(wordbookResponse.wordbook, {
      opaqueWordbookKey: responseOpaqueKey,
      reason: options.reconcile ? "remote-refresh" : "initial"
    });
    diagnostics.timing.vocabBuildMs = performance.now() - vocabStartedAt;

    if (options.reconcile) {
      const reconciliation = await reconcileHighlightsForMatcherChange(previousMatcher, "revision");
      logLearningEvent("state-update:reconciled", reconciliation);
    } else {
      await scanRoot(document.body, "initial", { force: true });
    }
    installMutationObserver();
    installOpenShadowRootObservers(document.body);
    diagnostics.timing.totalMs = performance.now() - totalStartedAt;

    refreshDiagnostics();
    writeDiagnostics();
  }

  async function applyHighlightStateUpdate(message) {
    if (message?.wordbook?.lang && message.wordbook.lang !== DEFAULT_LEARNING_LANGUAGE) return;
    logLearningEvent("state-update:start", {
      operationId: message?.operationId ?? null,
      incomingRevision: message?.revision ?? message?.wordbook?.revision ?? null,
      currentRevision: diagnostics.revision,
      reset: Boolean(message?.reset),
      hasInlineWordbook: Boolean(message?.wordbook)
    });
    if (message?.reset) {
      wordbook.invalidateMatcherRequests();
      wordbook.clearPendingLearningMutations();
      diagnostics.revision = null;
      wordbook.setSource("local");
      applyWordbookEntries({ words: [], phrases: [], revision: null }, {
        opaqueWordbookKey: opaqueKeyFromPayload(message, "local"),
        reason: "remote-refresh",
        force: true
      });
      unwrapHighlights();
      await loadAndApplyWordbook(performance.now());
      return;
    }
    if (controllerOptions.isHighlightingDisabled()) {
      return;
    }
    const nextRevision = message?.revision ?? message?.wordbook?.revision ?? null;
    const nextSource = String(message.source ?? message.wordbook?.source ?? wordbook.wordbookSource);
    const nextOpaqueKey = opaqueKeyFromPayload(message, nextSource);
    if (nextRevision !== null && nextRevision !== undefined &&
        nextRevision === diagnostics.revision && nextOpaqueKey === wordbook.opaqueWordbookKey) {
      logLearningEvent("state-update:skipped", {
        operationId: message?.operationId ?? null,
        revision: nextRevision,
        reason: "revision-already-selected"
      });
      return;
    }
    if (message?.wordbook) {
      wordbook.invalidateMatcherRequests();
      wordbook.setSource(nextSource);
      const previousMatcher = wordbook.highlightMatcher;
      applyWordbookEntries({ ...message.wordbook, revision: message.wordbook.revision ?? nextRevision }, {
        opaqueWordbookKey: nextOpaqueKey,
        reason: "remote-refresh"
      });
      const reconciliation = await reconcileHighlightsForMatcherChange(previousMatcher, "revision");
      refreshDiagnostics();
      writeDiagnostics();
      logLearningEvent("state-update:complete", {
        operationId: message?.operationId ?? null,
        revision: diagnostics.revision,
        highlightCount: collectMatchingElements(`.${HIGHLIGHT_CLASS}`).length,
        ...reconciliation
      });
      return;
    }
    await loadAndApplyWordbook(performance.now(), { reconcile: true });
  }

  function disableHighlightingForCurrentPage(options = {}) {
    controllerOptions.setHighlightingDisabled(true);
    if (!options.preserveRuntimeConfig) {
      applyRuntimeConfiguration({
        ...runtimeConfigState,
        initialized: true,
        siteEnabled: false
      }, "site-disabled");
    }
    wordbook.clearPendingLearningMutations();
    applyWordbookEntries({ words: [], phrases: [], revision: null }, {
      opaqueWordbookKey: wordbook.opaqueWordbookKey,
      reason: "remote-refresh",
      force: true
    });
    domHighlighter.resetPendingScan();
    cancelArmedCaptionLookupOperation("highlighting-disabled");
    closeLookupTrigger();
    closePopup();
    captionHistory.reset();
    unwrapHighlights();
    if (!controllerOptions.isDiagnosticsEnabled()) {
      document.getElementById(DIAGNOSTICS_ID)?.remove();
    }
  }

  async function enableHighlightingForCurrentPage() {
    await reconcileConfig("legacy-site-enable", { reloadWordbook: true });
  }

  function unwrapHighlights() {
    const highlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`);
    const affectedParents = new Set();
    for (const highlight of highlights) {
      legacyHandleUnregister.get(highlight)?.();
      legacyHandleUnregister.delete(highlight);
      legacyHandleByElement.delete(highlight);
      if (highlight.parentNode) {
        affectedParents.add(highlight.parentNode);
      }
      highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
    }
    for (const parent of affectedParents) {
      parent.normalize();
    }
  }

  return Object.freeze({
    applyHighlightStateUpdate,
    disableHighlightingForCurrentPage,
    enableHighlightingForCurrentPage,
    loadAndApplyWordbook,
    sourceLanguageChanged,
    unwrapHighlights
  });
}
