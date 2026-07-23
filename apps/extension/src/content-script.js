(() => {
  const CORE = globalThis.__OWH_CORE_HIGHLIGHTER__ ?? null;
  const BUILD_MODE = ["prod", "dev", "test"].includes(globalThis.__OWH_BUILD_CONFIG__?.mode)
    ? globalThis.__OWH_BUILD_CONFIG__.mode
    : "prod";
  const pendingRuntimeUiEvents = [];
  let runtimeUiReady = false;
  const textSourceTestBridge =
    typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__
      ? globalThis.__OWH_TEXT_SOURCE_TEST_BRIDGE__
      : undefined;
  const textSourceRuntimeShouldStart = location.hostname === "www.youtube.com" ||
    isExactTextSourceTestFixture(textSourceTestBridge);
  const textSourceRuntimeApi = globalThis.__OWH_TEXT_SOURCE_RUNTIME__;
  const textSourceRuntime = textSourceRuntimeApi?.createTextSourceRuntime?.({
    document,
    window,
    config: {
      siteEnabled: false,
      youtubeCaptionsEnabled: false,
      buildMode: BUILD_MODE
    },
    core: CORE ?? { findTextMatches: fallbackFindTextMatches },
    isTopFrame: isTopFrame(),
    testBridge: textSourceTestBridge,
    ui: {
      onPortalChange: (portal) => enqueueRuntimeUiEvent("portal", portal),
      onFrame: (frame, result) => enqueueRuntimeUiEvent("frame", frame, result),
      onGeometry: (sample, detail) => enqueueRuntimeUiEvent("geometry", sample, detail),
      onBoundaryChange: (previousState, currentState) =>
        enqueueRuntimeUiEvent("boundary", previousState, currentState),
      onInvalidate: (reason) => enqueueRuntimeUiEvent("invalidate", reason),
      onHealth: (health) => enqueueRuntimeUiEvent("health", health),
      onPlaybackChange: (snapshot) => enqueueRuntimeUiEvent("playback", snapshot),
      onSessionStateChange: (state) => enqueueRuntimeUiEvent("session", state),
      onError: (error) => enqueueRuntimeUiEvent("error", error)
    }
  }) ?? null;
  const scanGuard = textSourceRuntime?.scanGuard ?? {
    shouldSkip: () => ({ skip: false }),
    recordReservedPlayerPrune: () => false,
    boundaryState: "not-applicable",
    player: null,
    playerGeneration: 0,
    selectionSurfaceEpoch: 0,
    reservedPlayerPruneCount: 0
  };
  if (textSourceRuntimeShouldStart) {
    textSourceRuntime?.start();
  }

  const HIGHLIGHT_CLASS = "owh-highlight";
  const DIAGNOSTICS_ID = "__owh_diagnostics__";
  const EXPECTED_ID = "owh-expected";
  const SHADOW_STYLE_ID = "__owh_shadow_style__";
  const LIQUID_GLASS_FILTER_ID = "__owh_liquid_glass_filter__";
  const LIQUID_GLASS_POPUP_FILTER_ID = "__owh_liquid_glass_popup_filter__";
  const LIQUID_GLASS_SVG_ID = "__owh_liquid_glass_svg__";
  const QUICK_MARK_KNOWN_USED_KEY = "quickMarkKnownUsed";
  const TOKEN_RE = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);
  const MUTATION_DEBOUNCE_MS = 40;
  const SELECTION_LOOKUP_DEBOUNCE_MS = 80;
  const CAPTION_HOVER_INTENT_MS = 150;
  const HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS = 140;
  const MAX_SELECTION_LOOKUP_CHARS = 500;
  const WRAP_CHUNK_TEXT_NODE_COUNT = 100;
  const TRUSTED_OPERATION_MAX_AGE_MS = 1000;
  const DISPOSE_DIAGNOSTICS_POLL_MS = 50;
  const DISPOSE_DIAGNOSTICS_SETTLE_TIMEOUT_MS = 1500;
  const RUNTIME_METRIC_SAMPLE_LIMIT = 512;
  const GEOMETRY_DIAGNOSTICS_INTERVAL_MS = 250;
  const CAPTION_HOVER_HIGHLIGHT_NAME = "owh-caption-hover";
  const CAPTION_SELECTION_HIGHLIGHT_NAME = "owh-caption-selection";
  const POPUP_CAPTION_HOLD_REASONS = ["popup-open", "popup-pointer", "popup-focus"];
  const ALL_CAPTION_HOLD_REASONS = [
    "highlight-pointer",
    "highlight-focus",
    "toolbar-pointer",
    "toolbar-focus",
    ...POPUP_CAPTION_HOLD_REASONS
  ];

  const CONFIG_STORAGE_KEYS = new Set([
    "enableAllSites",
    "enableLocalhostByDefault",
    "siteAllowlist",
    "siteBlocklist",
    "youtubeCaptionsEnabled",
    "sendContext",
    "diagnosticsEnabled",
    "lumoraSession",
    "importedWordList",
    "unknownWordList",
    "wordbookRevision"
  ]);
  const WORDBOOK_STORAGE_KEYS = new Set([
    "lumoraSession",
    "importedWordList",
    "unknownWordList",
    "wordbookRevision"
  ]);

  let diagnosticsEnabled = false;
  let vocabulary = new Map();
  let highlightMatcher = { words: vocabulary, phrases: new Map() };
  let entrySourceByCanonical = new Map();
  let masteredEntries = new Set();
  let selectedWordbook = { words: [], phrases: [], mastered: { words: [], phrases: [] }, revision: null };
  let wordbookSource = "local";
  let opaqueWordbookKey = "bootstrap";
  let publishedMatcherIdentity = "";
  let matcherGeneration = 0;
  let matcherRequestEpoch = 0;
  let activeMatcherRequest = null;
  let configGeneration = 0;
  let configReconcileScheduled = false;
  let configReconcileRunning = false;
  let configReconcilePending = false;
  let configReloadWordbookPending = false;
  const configReconcileReasons = new Set();
  const runtimeConfigState = {
    initialized: false,
    siteEnabled: false,
    youtubeCaptionsEnabled: false,
    sendContext: true,
    diagnosticsEnabled: false,
    opaqueWordbookKey: ""
  };
  let occurrenceIndex = 0;
  let mutationTimer = 0;
  let scanInProgress = false;
  let latestPopupRequestId = 0;
  let activePopupHandle = null;
  let activeLookupTrigger = null;
  let activeLookupTriggerSignature = "";
  let activeLookupHandle = null;
  let lookupTriggerCloseTimer = 0;
  let quickMarkKnownUsed = false;
  let highlightingDisabled = true;
  let highlightLookupHandlersInstalled = false;
  let doubleClickLookupInstalled = false;
  let popupDismissHandlersInstalled = false;
  let selectionLookupTimer = 0;
  let activeLookupCancel = null;
  let contextProgressFrame = 0;
  let pendingContextProgress = null;
  let contextExplanationInstance = 0;
  let dictionaryResultInstance = 0;
  let suppressHoverLookupUntil = 0;
  let suppressPlayerToggleUntil = 0;
  let learningOperationIndex = 0;
  let interactionIndex = 0;
  let transportRequestIndex = 0;
  let activeLookupIdentity = null;
  let activeToolbarUnmount = null;
  let activePopupUnmount = null;
  let activePopupElement = null;
  let nativeCaptionHoverHandle = null;
  let pointerCaptionHandle = null;
  let stationaryCaptionExit = null;
  let pendingCaptionHoverContinuation = null;
  let blockedCaptionHoverPoint = null;
  let lastPointerMotionAt = 0;
  let captionClickSelectionHandle = null;
  let selectedCaptionHandles = [];
  let currentCaptionPortal = null;
  let currentCaptionFrame = null;
  let currentCaptionHandles = [];
  let captionActualHighlights = [];
  let lastInputModality = "pointer";
  let lastTrustedPointer = null;
  let captionPauseIntentStartedAt = 0;
  let captionResumeStartedAt = 0;
  let lastPlaybackState = "IDLE";
  let lastPlaybackOwned = false;
  let lastCaptionSessionState = "ELIGIBLE_DISABLED";
  let disposeDiagnosticsTimer = 0;
  let disposeDiagnosticsDeadline = 0;
  let runtimeDiagnosticsSourceGeneration = -1;
  let runtimeDiagnosticsSourceReady = false;
  let forceDocumentRescanPending = false;
  let lastRuntimeBoundaryState = scanGuard.boundaryState ?? "not-applicable";
  let lastGeometryDiagnosticsSyncAt = 0;

  const pendingMutationRoots = new Set();
  const pendingLearningMutations = new Map();
  const scannedTextNodes = new WeakSet();
  const mutationScanDurations = [];
  const hoverLookupDurations = [];
  const popupRenderDurations = [];
  const observedMutationRoots = new WeakSet();
  const popupAnchorRects = new WeakMap();
  const legacyHandleUnregister = new WeakMap();
  const legacyHandleByElement = new WeakMap();
  const popupInteractionHoldRoots = new WeakSet();
  const popupLearningContexts = new WeakMap();
  const captionReconcileDurations = [];
  const captionGeometryDurations = [];
  const captionPauseIntentDurations = [];
  const captionPauseEventDurations = [];
  const captionResumeDurations = [];
  const trustedOperationCapabilities = new WeakSet();
  const consumedTrustedOperationCapabilities = new WeakSet();

  const diagnostics = {
    revision: null,
    caseId: document.body?.dataset?.owhCaseId ?? null,
    expected: [],
    actualHighlights: [],
    correctness: {
      expected: 0,
      actual: 0,
      missing: [],
      falsePositive: [],
      wrongContainer: [],
      duplicateWrap: []
    },
    timing: {
      wordbookFetchMs: 0,
      vocabBuildMs: 0,
      initialScanMs: 0,
      wrapMs: 0,
      mutationScanP95Ms: 0,
      hoverLookupP95Ms: 0,
      popupRenderP95Ms: 0,
      totalMs: 0
    },
    workload: {
      textNodesVisited: 0,
      charactersScanned: 0,
      matches: 0,
      domNodesInserted: 0,
      mutationBatches: 0
    },
    youtubeCaptions: createEmptyYouTubeCaptionDiagnostics(),
    errors: []
  };

  runtimeUiReady = true;
  for (const event of pendingRuntimeUiEvents.splice(0)) {
    handleRuntimeUiEvent(event.type, ...event.args);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "OWH_SITE_HIGHLIGHTING_DISABLED") {
      scheduleConfigReconcile("tab-site-disabled", { reloadWordbook: false });
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "OWH_SITE_HIGHLIGHTING_ENABLED") {
      scheduleConfigReconcile("tab-site-enabled", { reloadWordbook: true });
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "OWH_HIGHLIGHT_STATE_UPDATED") {
      void applyHighlightStateUpdate(message);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }
    if (changes[QUICK_MARK_KNOWN_USED_KEY]) {
      quickMarkKnownUsed = changes[QUICK_MARK_KNOWN_USED_KEY].newValue === true;
    }
    const changedConfigKeys = Object.keys(changes).filter((key) => CONFIG_STORAGE_KEYS.has(key));
    if (changedConfigKeys.length > 0) {
      scheduleConfigReconcile("storage", {
        reloadWordbook: changedConfigKeys.some((key) => WORDBOOK_STORAGE_KEYS.has(key))
      });
    }
  });

  for (const eventName of ["yt-navigate-start", "yt-navigate-finish", "popstate", "pagehide"]) {
    window.addEventListener(eventName, () => invalidateCaptionInteractions(eventName), true);
  }
  window.addEventListener("blur", cancelCaptionPointerInteraction, true);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      invalidateCaptionInteractions("document-hidden");
    }
  }, true);

  void initialize();

  async function initialize() {
    const totalStartedAt = performance.now();
    try {
      await loadQuickMarkKnownPreference();
      installMutationObserver();
      installOpenShadowRootObservers(document.body);
      installHighlightLookupHandlers();
      installDoubleClickLookup();
      installPopupDismissHandlers();
      await reconcileConfig("initialize", { reloadWordbook: true, totalStartedAt });
    } catch (error) {
      diagnostics.errors.push({
        phase: "initialize",
        message: error instanceof Error ? error.message : String(error)
      });
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;
      refreshDiagnostics();
      writeDiagnostics();
    }
  }

  async function loadQuickMarkKnownPreference() {
    try {
      const stored = await chrome.storage.local.get([QUICK_MARK_KNOWN_USED_KEY]);
      quickMarkKnownUsed = stored[QUICK_MARK_KNOWN_USED_KEY] === true;
    } catch (error) {
      console.warn("[LumoraLingo] Unable to read the quick Mark Known preference.", error);
    }
  }

  function rememberQuickMarkKnownUse() {
    if (quickMarkKnownUsed) {
      return;
    }
    quickMarkKnownUsed = true;
    void Promise.resolve(
      chrome.storage.local.set({ [QUICK_MARK_KNOWN_USED_KEY]: true })
    ).catch((error) => {
      console.warn("[LumoraLingo] Unable to save the quick Mark Known preference.", error);
    });
  }

  function scheduleConfigReconcile(reason, options = {}) {
    configReconcilePending = true;
    configReloadWordbookPending ||= Boolean(options.reloadWordbook);
    configReconcileReasons.add(reason);
    invalidateMatcherRequests();
    if (configReconcileScheduled || configReconcileRunning) {
      return;
    }
    configReconcileScheduled = true;
    queueMicrotask(() => {
      configReconcileScheduled = false;
      void drainConfigReconciles();
    });
  }

  async function drainConfigReconciles() {
    if (configReconcileRunning) {
      return;
    }
    configReconcileRunning = true;
    try {
      while (configReconcilePending) {
        configReconcilePending = false;
        const reloadWordbook = configReloadWordbookPending;
        configReloadWordbookPending = false;
        const reason = Array.from(configReconcileReasons).sort().join("+") || "config-change";
        configReconcileReasons.clear();
        try {
          await reconcileConfig(reason, { reloadWordbook });
        } catch (error) {
          diagnostics.errors.push({
            phase: "config",
            message: error instanceof Error ? error.message : String(error)
          });
          syncYouTubeRuntimeDiagnostics("config-error");
          writeDiagnostics();
        }
      }
    } finally {
      configReconcileRunning = false;
      if (configReconcilePending) {
        scheduleConfigReconcile("coalesced-follow-up", {
          reloadWordbook: configReloadWordbookPending
        });
      }
    }
  }

  async function reconcileConfig(reason, options = {}) {
    const response = await sendMessage({
      type: "OWH_GET_CONFIG",
      site: location.href
    });
    if (!response?.ok) {
      throw new Error(response?.error ?? "Unable to load extension configuration.");
    }
    const transition = applyRuntimeConfiguration(configFromPayload(response), reason);
    const wordbookSignal = Boolean(options.reloadWordbook) && (
      reason === "initialize" ||
      reason.includes("storage") ||
      transition.siteChanged ||
      transition.scopeChanged
    );
    if (wordbookSignal && !transition.changed) {
      configGeneration += 1;
      invalidateMatcherRequests();
    }

    if (!runtimeConfigState.siteEnabled) {
      disableHighlightingForCurrentPage({ preserveRuntimeConfig: true });
      diagnostics.timing.totalMs = performance.now() - (options.totalStartedAt ?? performance.now());
      syncYouTubeRuntimeDiagnostics(reason);
      writeDiagnostics();
      return transition;
    }

    highlightingDisabled = false;
    pendingMutationRoots.clear();
    forceDocumentRescanPending = false;
    if (wordbookSignal || transition.siteChanged || !diagnostics.revision) {
      await loadAndApplyWordbook(options.totalStartedAt ?? performance.now(), {
        reconcile: runtimeConfigState.initialized && diagnostics.revision !== null
      });
    }
    return transition;
  }

  function configFromPayload(payload, options = {}) {
    const config = payload?.config && typeof payload.config === "object" ? payload.config : payload ?? {};
    const explicitSiteEnabled = firstBoolean(
      payload?.siteEnabled,
      config.siteEnabled,
      payload?.highlightingEnabled,
      config.highlightingEnabled
    );
    const siteEnabled = explicitSiteEnabled ?? (
      options.inferSiteFromWordbook
        ? payload?.disabled === true
          ? false
          : payload?.ok === true
            ? true
            : runtimeConfigState.siteEnabled
        : computeSiteEnabled(config)
    );
    return {
      siteEnabled,
      youtubeCaptionsEnabled: firstBoolean(
        payload?.youtubeCaptionsEnabled,
        config.youtubeCaptionsEnabled,
        runtimeConfigState.youtubeCaptionsEnabled
      ) ?? false,
      sendContext: firstBoolean(payload?.sendContext, config.sendContext, runtimeConfigState.sendContext) ?? true,
      diagnosticsEnabled: firstBoolean(
        payload?.diagnosticsEnabled,
        config.diagnosticsEnabled,
        runtimeConfigState.diagnosticsEnabled
      ) ?? false,
      opaqueWordbookKey: options.ignoreWordbookScope
        ? runtimeConfigState.opaqueWordbookKey
        : String(
            payload?.opaqueWordbookKey ??
            config.opaqueWordbookKey ??
            runtimeConfigState.opaqueWordbookKey ??
            ""
          )
    };
  }

  function computeSiteEnabled(config) {
    if (!config || typeof config !== "object") {
      return runtimeConfigState.siteEnabled;
    }
    const hostname = location.hostname;
    if (arrayOfStrings(config.siteBlocklist).includes(hostname)) {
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
    return arrayOfStrings(config.siteAllowlist).includes(hostname);
  }

  function applyRuntimeConfiguration(next, reason) {
    const previous = { ...runtimeConfigState };
    const changed =
      !runtimeConfigState.initialized ||
      next.siteEnabled !== previous.siteEnabled ||
      next.youtubeCaptionsEnabled !== previous.youtubeCaptionsEnabled ||
      next.sendContext !== previous.sendContext ||
      next.diagnosticsEnabled !== previous.diagnosticsEnabled ||
      next.opaqueWordbookKey !== previous.opaqueWordbookKey;
    const siteChanged = next.siteEnabled !== previous.siteEnabled;
    const featureChanged = next.youtubeCaptionsEnabled !== previous.youtubeCaptionsEnabled;
    const scopeChanged = Boolean(
      next.opaqueWordbookKey &&
      previous.opaqueWordbookKey &&
      next.opaqueWordbookKey !== previous.opaqueWordbookKey
    );
    Object.assign(runtimeConfigState, next, { initialized: true });
    diagnosticsEnabled = next.diagnosticsEnabled;

    if (changed) {
      configGeneration += 1;
      invalidateMatcherRequests();
      if (scopeChanged) {
        pendingLearningMutations.clear();
      }
    }
    if (!previous.initialized || siteChanged || featureChanged) {
      textSourceRuntime?.updateConfig({
        siteEnabled: next.siteEnabled,
        youtubeCaptionsEnabled: next.youtubeCaptionsEnabled,
        buildMode: BUILD_MODE
      });
    }
    if ((!next.siteEnabled || !next.youtubeCaptionsEnabled) && (siteChanged || featureChanged)) {
      invalidateCaptionInteractions(reason);
    }
    syncYouTubeRuntimeDiagnostics(reason);
    return { changed, siteChanged, featureChanged, scopeChanged };
  }

  function firstBoolean(...values) {
    return values.find((value) => typeof value === "boolean");
  }

  async function loadAndApplyWordbook(totalStartedAt = performance.now(), options = {}) {
    if (!runtimeConfigState.siteEnabled) {
      return;
    }
    const request = beginMatcherRequest();
    const wordbookResponse = await sendMessage({
      type: "OWH_GET_WORDBOOK",
      site: location.origin
    });
    const responseOpaqueKey = opaqueKeyFromPayload(
      wordbookResponse,
      wordbookResponse?.source ?? wordbookResponse?.wordbook?.source ?? wordbookSource
    );

    const responseConfig = configFromPayload(wordbookResponse, {
      inferSiteFromWordbook: true,
      ignoreWordbookScope: true
    });
    const configTransition = applyRuntimeConfiguration(responseConfig, "wordbook-response");
    if (!runtimeConfigState.siteEnabled) {
      activeMatcherRequest = null;
      disableHighlightingForCurrentPage({ preserveRuntimeConfig: true });
      return;
    }
    if (!isMatcherRequestCurrent(request, responseOpaqueKey)) {
      if (configTransition.changed && runtimeConfigState.siteEnabled) {
        scheduleConfigReconcile("wordbook-config-race", { reloadWordbook: true });
      }
      return;
    }
    activeMatcherRequest = null;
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

    highlightingDisabled = false;
    pendingMutationRoots.clear();
    forceDocumentRescanPending = false;
    wordbookSource = String(wordbookResponse.source ?? wordbookResponse.wordbook?.source ?? "local");
    const vocabStartedAt = performance.now();
    applyWordbookEntries(wordbookResponse.wordbook, {
      opaqueWordbookKey: responseOpaqueKey,
      reason: options.reconcile ? "remote-refresh" : "initial"
    });
    diagnostics.timing.vocabBuildMs = performance.now() - vocabStartedAt;

    if (options.reconcile) {
      unwrapHighlights();
    }
    await scanRoot(document.body, "initial", { force: true });
    installMutationObserver();
    installOpenShadowRootObservers(document.body);
    diagnostics.timing.totalMs = performance.now() - totalStartedAt;

    refreshDiagnostics();
    writeDiagnostics();
  }

  async function applyHighlightStateUpdate(message) {
    logLearningEvent("state-update:start", {
      operationId: message?.operationId ?? null,
      incomingRevision: message?.revision ?? message?.wordbook?.revision ?? null,
      currentRevision: diagnostics.revision,
      reset: Boolean(message?.reset),
      hasInlineWordbook: Boolean(message?.wordbook)
    });
    if (message?.reset) {
      invalidateMatcherRequests();
      pendingLearningMutations.clear();
      diagnostics.revision = null;
      wordbookSource = "local";
      applyWordbookEntries({ words: [], phrases: [], revision: null }, {
        opaqueWordbookKey: opaqueKeyFromPayload(message, "local"),
        reason: "remote-refresh",
        force: true
      });
      unwrapHighlights();
      await loadAndApplyWordbook(performance.now());
      return;
    }
    if (highlightingDisabled) {
      return;
    }
    const nextRevision = message?.revision ?? message?.wordbook?.revision ?? null;
    const nextSource = String(message.source ?? message.wordbook?.source ?? wordbookSource);
    const nextOpaqueKey = opaqueKeyFromPayload(message, nextSource);
    if (nextRevision !== null && nextRevision !== undefined &&
        nextRevision === diagnostics.revision && nextOpaqueKey === opaqueWordbookKey) {
      logLearningEvent("state-update:skipped", {
        operationId: message?.operationId ?? null,
        revision: nextRevision,
        reason: "revision-already-selected"
      });
      return;
    }
    if (message?.wordbook) {
      invalidateMatcherRequests();
      wordbookSource = nextSource;
      applyWordbookEntries({ ...message.wordbook, revision: message.wordbook.revision ?? nextRevision }, {
        opaqueWordbookKey: nextOpaqueKey,
        reason: "remote-refresh"
      });
      unwrapHighlights();
      await scanRoot(document.body, "revision", { force: true });
      refreshDiagnostics();
      writeDiagnostics();
      logLearningEvent("state-update:complete", {
        operationId: message?.operationId ?? null,
        revision: diagnostics.revision,
        highlightCount: collectMatchingElements(`.${HIGHLIGHT_CLASS}`).length
      });
      return;
    }
    await loadAndApplyWordbook(performance.now(), { reconcile: true });
  }

  function applyWordbookEntries(wordbook, options = {}) {
    const nextOpaqueKey = String(options.opaqueWordbookKey || opaqueWordbookKey || "local:default");
    if (opaqueWordbookKey !== "bootstrap" && nextOpaqueKey !== opaqueWordbookKey) {
      pendingLearningMutations.clear();
    }
    opaqueWordbookKey = nextOpaqueKey;
    selectedWordbook = {
      words: cloneWordbookEntries(wordbook?.words),
      phrases: cloneWordbookEntries(wordbook?.phrases),
      mastered: {
        words: arrayOfStrings(wordbook?.mastered?.words),
        phrases: arrayOfStrings(wordbook?.mastered?.phrases)
      },
      revision: wordbook?.revision ?? null
    };
    diagnostics.revision = selectedWordbook.revision;
    return publishSelectedWordbook(options.reason ?? "remote-refresh", {
      force: Boolean(options.force)
    });
  }

  function publishSelectedWordbook(reason, options = {}) {
    const effective = effectiveWordbookWithPending(selectedWordbook, opaqueWordbookKey);
    const nextMatcher = CORE?.buildHighlightMatcher
      ? CORE.buildHighlightMatcher({ words: effective.words, phrases: effective.phrases })
      : fallbackBuildHighlightMatcher({ words: effective.words, phrases: effective.phrases });
    const identity = matcherContentIdentity(effective, wordbookSource, opaqueWordbookKey);
    if (!options.force && identity === publishedMatcherIdentity) {
      return false;
    }

    const nextGeneration = matcherGeneration + 1;
    const activeCanonicals = new Set([
      ...Array.from(nextMatcher.words.values(), (match) => normalize(match.canonical)),
      ...Array.from(nextMatcher.phrases.values(), (match) => normalize(match.canonical))
    ].filter(Boolean));
    const masteredSnapshot = new Set(effective.mastered);
    const sourceSnapshot = normalizedWordbookSource(wordbookSource);
    const snapshot = {
      matcherGeneration: nextGeneration,
      wordbookRevision: selectedWordbook.revision,
      opaqueWordbookKey,
      matcher: nextMatcher,
      learningState: {
        wordbookSource: sourceSnapshot,
        masteredCanonicals: masteredSnapshot,
        policyFor: (canonical, origin) => actionPolicyForState(
          normalize(canonical),
          origin,
          activeCanonicals,
          masteredSnapshot,
          sourceSnapshot
        )
      }
    };
    const previousLocalMatcher = {
      highlightMatcher,
      vocabulary,
      masteredEntries,
      entrySourceByCanonical
    };
    // Runtime publication synchronously re-renders active captions; expose the matching
    // local snapshot first so diagnostics serialize that same generation.
    highlightMatcher = nextMatcher;
    vocabulary = nextMatcher.words;
    masteredEntries = masteredSnapshot;
    entrySourceByCanonical = buildEntrySources([...effective.words, ...effective.phrases]);
    try {
      if (textSourceRuntime && !textSourceRuntime.setMatcher(snapshot)) {
        highlightMatcher = previousLocalMatcher.highlightMatcher;
        vocabulary = previousLocalMatcher.vocabulary;
        masteredEntries = previousLocalMatcher.masteredEntries;
        entrySourceByCanonical = previousLocalMatcher.entrySourceByCanonical;
        return false;
      }
    } catch (error) {
      highlightMatcher = previousLocalMatcher.highlightMatcher;
      vocabulary = previousLocalMatcher.vocabulary;
      masteredEntries = previousLocalMatcher.masteredEntries;
      entrySourceByCanonical = previousLocalMatcher.entrySourceByCanonical;
      throw error;
    }

    matcherGeneration = nextGeneration;
    publishedMatcherIdentity = identity;
    reconcileActiveInteractionPolicies(reason);
    syncYouTubeRuntimeDiagnostics(`matcher-${reason}`);
    return true;
  }

  function effectiveWordbookWithPending(wordbook, key) {
    let words = cloneWordbookEntries(wordbook.words);
    let phrases = cloneWordbookEntries(wordbook.phrases);
    const mastered = new Set([
      ...arrayOfStrings(wordbook.mastered?.words),
      ...arrayOfStrings(wordbook.mastered?.phrases)
    ].map(normalize).filter(Boolean));
    const activeCanonicals = () => new Set([...words, ...phrases]
      .filter((entry) => entryIsHighlightable(entry))
      .map(entryCanonical)
      .filter(Boolean));

    for (const [canonical, pending] of pendingLearningMutations) {
      if (pending.opaqueWordbookKey !== key) {
        continue;
      }
      const active = activeCanonicals();
      const confirmed = pending.state === "learning"
        ? active.has(canonical) && !mastered.has(canonical)
        : !active.has(canonical) && mastered.has(canonical);
      if (confirmed) {
        pendingLearningMutations.delete(canonical);
        logLearningEvent("pending-state:confirmed", {
          operationId: pending.operationId,
          action: pending.state,
          canonical,
          revision: wordbook.revision
        });
        continue;
      }

      words = words.filter((entry) => entryCanonical(entry) !== canonical);
      phrases = phrases.filter((entry) => entryCanonical(entry) !== canonical);
      if (pending.state === "learning" && pending.entry) {
        const entry = cloneWordbookEntry(pending.entry);
        if (canonical.includes(" ") || entry?.kind === "phrase") {
          phrases.push(entry);
        } else {
          words.push(entry);
        }
        mastered.delete(canonical);
      } else {
        mastered.add(canonical);
      }
      logLearningEvent("pending-state:overlaid", {
        operationId: pending.operationId,
        action: pending.state,
        canonical,
        revision: wordbook.revision
      });
    }
    return { words, phrases, mastered };
  }

  function beginMatcherRequest() {
    const token = {
      requestEpoch: ++matcherRequestEpoch,
      configGeneration,
      opaqueWordbookKey: runtimeConfigState.opaqueWordbookKey || null
    };
    activeMatcherRequest = token;
    return token;
  }

  function invalidateMatcherRequests() {
    matcherRequestEpoch += 1;
    activeMatcherRequest = null;
    textSourceRuntime?.matcher?.invalidateRequests?.();
  }

  function isMatcherRequestCurrent(token, responseOpaqueKey) {
    if (!token.opaqueWordbookKey) {
      token.opaqueWordbookKey = responseOpaqueKey;
    }
    return Boolean(
      activeMatcherRequest === token &&
      token.requestEpoch === matcherRequestEpoch &&
      token.configGeneration === configGeneration &&
      token.opaqueWordbookKey === responseOpaqueKey &&
      (!runtimeConfigState.opaqueWordbookKey ||
        token.opaqueWordbookKey === runtimeConfigState.opaqueWordbookKey)
    );
  }

  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve(response);
      });
    });
  }

  function lookupMessage(message, identity, handle, onProgress) {
    cancelActiveLookup();
    activeLookupIdentity = identity;
    return new Promise((resolve) => {
      let port;
      let settled = false;

      const finish = (response) => {
        if (settled) {
          return;
        }
        settled = true;
        if (activeLookupCancel === cancel) {
          activeLookupCancel = null;
        }
        try {
          port?.disconnect();
        } catch {
          // The service worker already closed the port.
        }
        resolve(response);
      };

      const cancel = () => {
        if (settled) {
          return;
        }
        try {
          port?.postMessage({
            type: "OWH_LOOKUP_STREAM_CANCEL",
            transportRequestId: identity.transportRequestId,
            lookupToken: identity.lookupToken
          });
        } catch {
          // The page or extension context already closed the port.
        }
        finish({
          ok: false,
          status: "cancelled",
          error: "Lookup cancelled."
        });
      };

      try {
        port = chrome.runtime.connect({ name: "owh-lookup-stream" });
        activeLookupCancel = cancel;
        port.onMessage.addListener((streamMessage) => {
          const envelope = lookupEnvelopeFromMessage(streamMessage);
          if (!lookupEnvelopeIsCurrent(envelope, identity, handle)) {
            dropStaleLookupMessage();
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_START" && streamMessage.plan) {
            onProgress?.({ kind: "start", plan: streamMessage.plan, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_PROVIDER_RESULT" && streamMessage.providerResult) {
            onProgress?.({ kind: "provider", providerResult: streamMessage.providerResult, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_PROGRESS" && streamMessage.contextExplanation) {
            onProgress?.({ kind: "context-progress", contextExplanation: streamMessage.contextExplanation, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_CONTEXT_RESULT" && streamMessage.response) {
            onProgress?.({ kind: "context-result", response: streamMessage.response, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_COMPLETE") {
            finish(streamMessage.response ?? {
              ok: false,
              status: "runtime-error",
              error: "The lookup stream ended without a response."
            });
          }
        });
        port.onDisconnect.addListener(() => {
          if (settled) {
            return;
          }
          const messageText = chrome.runtime.lastError?.message ?? "The lookup stream disconnected.";
          finish({
            ok: false,
            status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
            error: messageText
          });
        });
        port.postMessage({
          ...message,
          type: "OWH_LOOKUP_STREAM",
          transportRequestId: identity.transportRequestId,
          lookupToken: identity.lookupToken
        });
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        finish({
          ok: false,
          status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
          error: messageText
        });
      }
    });
  }

  function cancelActiveLookup() {
    const cancel = activeLookupCancel;
    activeLookupCancel = null;
    activeLookupIdentity = null;
    cancel?.();
    cancelScheduledContextProgress();
  }

  function lookupEnvelopeFromMessage(message) {
    return {
      transportRequestId: String(message?.transportRequestId ?? ""),
      lookupToken: message?.lookupToken ?? null
    };
  }

  function lookupEnvelopeIsCurrent(envelope, expected, handle) {
    return Boolean(
      envelope?.transportRequestId &&
      envelope.transportRequestId === expected.transportRequestId &&
      lookupTokensEqual(envelope.lookupToken, expected.lookupToken) &&
      activeLookupIdentity?.transportRequestId === expected.transportRequestId &&
      lookupTokensEqual(activeLookupIdentity.lookupToken, expected.lookupToken) &&
      expected.lookupToken.popupGeneration === latestPopupRequestId &&
      interactionHandleIsCurrent(handle, expected.lookupToken.target)
    );
  }

  function lookupTokensEqual(left, right) {
    return Boolean(
      left &&
      right &&
      left.popupGeneration === right.popupGeneration &&
      targetTokensEqual(left.target, right.target)
    );
  }

  function targetTokensEqual(left, right) {
    if (!left || !right ||
        left.source !== right.source ||
        left.interactionId !== right.interactionId ||
        left.matchId !== right.matchId) {
      return false;
    }
    if (left.source === "youtube-caption") {
      return left.sourceSessionId === right.sourceSessionId &&
        left.sourceGeneration === right.sourceGeneration &&
        left.segmentId === right.segmentId &&
        left.segmentRevision === right.segmentRevision;
    }
    if (left.source === "reserved-player-selection") {
      return left.playerGeneration === right.playerGeneration &&
        left.selectionSurfaceEpoch === right.selectionSurfaceEpoch;
    }
    return true;
  }

  function dropStaleLookupMessage() {
    diagnostics.youtubeCaptions.counters.staleLookupMessagesDropped += 1;
    writeDiagnostics();
  }

  function buildVocabulary(words) {
    const nextVocabulary = new Map();
    for (const word of words) {
      if (word.highlight === false || word.status === "mastered" || word.status === "ignored") {
        continue;
      }

      const canonical = normalize(word.surface);
      const surfaces = new Set([word.surface, ...(word.variants ?? [])]);
      for (const surface of surfaces) {
        const normalized = normalize(surface);
        if (!normalized || nextVocabulary.has(normalized)) {
          continue;
        }
        nextVocabulary.set(normalized, {
          wordId: word.id,
          canonical
        });
      }
    }
    return nextVocabulary;
  }

  function buildEntrySources(words) {
    const sources = new Map();
    for (const word of words) {
      const canonical = entryCanonical(word);
      if (!canonical) {
        continue;
      }
      sources.set(
        canonical,
        word?.source === "unfamiliar" ? "unfamiliar" : word?.source === "wordbook" ? "wordbook" : "local"
      );
    }
    return sources;
  }

  function isLumoraWordbook() {
    return wordbookSource === "lumoralingo";
  }

  function installMutationObserver(root = document.documentElement) {
    if (!root || observedMutationRoots.has(root)) {
      return;
    }

    const observer = new MutationObserver((mutations) => {
      const popup = activePopupElement;
      if (
        popup &&
        !popup.isConnected &&
        mutations.some((mutation) => Array.from(mutation.removedNodes).some(
          (node) => node === popup || node.contains?.(popup)
        ))
      ) {
        closePopup({ restorePointerHold: false });
      }
      if (highlightingDisabled) {
        if (mutations.some((mutation) => !shouldIgnoreMutation(mutation))) {
          pendingMutationRoots.clear();
          pendingMutationRoots.add(document.body ?? document.documentElement);
        }
        return;
      }
      for (const mutation of mutations) {
        if (shouldIgnoreMutation(mutation)) {
          continue;
        }

        if (mutation.type === "characterData") {
          scannedTextNodes.delete(mutation.target);
          pendingMutationRoots.add(mutation.target);
          continue;
        }

        for (const node of mutation.removedNodes) {
          unregisterLegacyTargetsInSubtree(node);
          if (
            activeLookupTrigger &&
            !activeLookupTrigger.isConnected &&
            (node === activeLookupTrigger || node.contains?.(activeLookupTrigger))
          ) {
            closeLookupTrigger();
          }
        }

        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            if (legacyScanDecision(node).skip) {
              continue;
            }
            scannedTextNodes.delete(node);
            pendingMutationRoots.add(node);
          } else if (node.nodeType === Node.ELEMENT_NODE && !shouldPruneLegacyElement(node, true)) {
            if (node.shadowRoot) {
              ensureShadowStyle(node.shadowRoot);
              installMutationObserver(node.shadowRoot);
            }
            pendingMutationRoots.add(node);
          }
        }
      }

      closeInvalidInteractionTargets("dom-mutation");

      if (pendingMutationRoots.size > 0) {
        scheduleMutationScan();
      }
    });

    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true
    });
    observedMutationRoots.add(root);
  }

  function installOpenShadowRootObservers(root) {
    for (const shadowRoot of collectOpenShadowRoots(root, { recordPrune: true })) {
      ensureShadowStyle(shadowRoot);
      installMutationObserver(shadowRoot);
    }
  }

  function unregisterLegacyTargetsInSubtree(root) {
    const highlights = [];
    if (root instanceof Element && root.classList.contains(HIGHLIGHT_CLASS)) {
      highlights.push(root);
    }
    if (typeof root?.querySelectorAll === "function") {
      highlights.push(...root.querySelectorAll(`.${HIGHLIGHT_CLASS}`));
    }
    for (const highlight of highlights) {
      legacyHandleUnregister.get(highlight)?.();
      legacyHandleUnregister.delete(highlight);
      legacyHandleByElement.delete(highlight);
    }
  }

  function shouldIgnoreMutation(mutation) {
    const target = mutation.target;
    if (target.nodeType === Node.ELEMENT_NODE && shouldPruneLegacyElement(target, false)) {
      return true;
    }
    if (target.nodeType === Node.TEXT_NODE && shouldSkipLegacyScanNode(target)) {
      return true;
    }
    return false;
  }

  function scheduleMutationScan() {
    if (highlightingDisabled) {
      return;
    }
    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(async () => {
      if (highlightingDisabled) {
        return;
      }
      if (scanInProgress) {
        scheduleMutationScan();
        return;
      }
      const roots = Array.from(pendingMutationRoots);
      pendingMutationRoots.clear();
      const force = forceDocumentRescanPending;
      forceDocumentRescanPending = false;
      const startedAt = performance.now();
      scanInProgress = true;
      try {
        for (const root of roots) {
          await scanRoot(root, force ? "boundary-reserved" : "mutation", { force });
        }
      } catch (error) {
        diagnostics.errors.push({
          phase: "mutation",
          message: error instanceof Error ? error.message : String(error)
        });
      } finally {
        scanInProgress = false;
      }

      mutationScanDurations.push(performance.now() - startedAt);
      diagnostics.workload.mutationBatches += 1;
      diagnostics.timing.mutationScanP95Ms = percentile(mutationScanDurations, 95);
      closePopupIfTargetDetached();
      refreshDiagnostics();
      writeDiagnostics();
    }, MUTATION_DEBOUNCE_MS);
  }

  async function scanRoot(root, phase, options = {}) {
    if (highlightingDisabled || !root || shouldSkipLegacyScanNode(root, { recordPrune: true })) {
      return;
    }
    const scanStartedAt = performance.now();
    const textNodes = collectTextNodes(root, { force: Boolean(options.force), observeShadowRoots: phase !== "initial" });
    const scanElapsedMs = performance.now() - scanStartedAt;
    if (phase === "initial") {
      diagnostics.timing.initialScanMs += scanElapsedMs;
    }

    diagnostics.timing.wrapMs += await highlightTextNodes(textNodes);
  }

  function collectTextNodes(root, options = {}) {
    if (!root || shouldSkipLegacyScanNode(root, { recordPrune: true })) {
      return [];
    }
    const textNodes = [];
    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (acceptTextNode(node, options)) {
          textNodes.push(node);
        }
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && shouldPruneLegacyElement(node, true)) {
        continue;
      }
      if (node instanceof ShadowRoot && shouldSkipLegacyScanNode(node.host, { recordPrune: true })) {
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && node.shadowRoot) {
        ensureShadowStyle(node.shadowRoot);
        if (options.observeShadowRoots !== false) {
          installMutationObserver(node.shadowRoot);
        }
        stack.push(node.shadowRoot);
      }
      for (let child = node.lastChild; child; child = child.previousSibling) {
        stack.push(child);
      }
    }
    return textNodes;
  }

  function collectOpenShadowRoots(root, options = {}) {
    const roots = [];
    const stack = root ? [root] : [];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && shouldPruneLegacyElement(node, Boolean(options.recordPrune))) {
        continue;
      }
      if (node instanceof ShadowRoot && shouldSkipLegacyScanNode(node.host, {
        recordPrune: Boolean(options.recordPrune)
      })) {
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && node.shadowRoot) {
        roots.push(node.shadowRoot);
        stack.push(node.shadowRoot);
      }
      for (let child = node.lastElementChild; child; child = child.previousElementSibling) {
        stack.push(child);
      }
    }
    return roots;
  }

  function acceptTextNode(node, options = {}) {
    if (nodeInsideReservedPlayer(node)) {
      diagnostics.youtubeCaptions.counters.reservedPlayerLegacyTextNodesVisited += 1;
      return false;
    }
    if (
      (!options.force && scannedTextNodes.has(node)) ||
      !node.nodeValue?.trim() ||
      shouldSkipLegacyScanNode(node)
    ) {
      return false;
    }

    diagnostics.workload.textNodesVisited += 1;
    diagnostics.workload.charactersScanned += node.nodeValue.length;
    scannedTextNodes.add(node);
    return true;
  }

  function shouldSkipNode(node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      return shouldSkipElement(node);
    }

    let element = node.parentElement;
    while (element) {
      if (shouldSkipElement(element)) {
        return true;
      }
      element = element.parentElement;
    }
    return false;
  }

  function shouldSkipLegacyScanNode(node, options = {}) {
    if (!node || shouldSkipNode(node)) {
      return true;
    }
    const guardedNode = node instanceof ShadowRoot ? node.host : node;
    const decision = legacyScanDecision(guardedNode);
    if (decision.skip && options.recordPrune && guardedNode.nodeType === Node.ELEMENT_NODE) {
      recordReservedPlayerPrune(guardedNode, decision);
    }
    return decision.skip;
  }

  function shouldPruneLegacyElement(element, recordPrune) {
    if (shouldSkipElement(element)) {
      return true;
    }
    const decision = legacyScanDecision(element);
    if (decision.skip && recordPrune) {
      recordReservedPlayerPrune(element, decision);
    }
    return decision.skip;
  }

  function legacyScanDecision(node) {
    try {
      return scanGuard.shouldSkip(node) ?? { skip: false };
    } catch (error) {
      diagnostics.errors.push({
        phase: "scan-guard",
        message: error instanceof Error ? error.message : String(error)
      });
      return { skip: true, reason: "guard-error" };
    }
  }

  function recordReservedPlayerPrune(node, decision) {
    if (decision.reason !== "reserved-player") {
      return;
    }
    scanGuard.recordReservedPlayerPrune?.(node);
    diagnostics.youtubeCaptions.counters.reservedPlayerPruneCount =
      Number(scanGuard.reservedPlayerPruneCount ?? diagnostics.youtubeCaptions.counters.reservedPlayerPruneCount);
  }

  function shouldSkipElement(element) {
    return Boolean(
      SKIP_TAGS.has(element.tagName) ||
        element.isContentEditable ||
        element.id === EXPECTED_ID ||
        element.id === DIAGNOSTICS_ID ||
        element.classList?.contains(HIGHLIGHT_CLASS) ||
        element.hasAttribute("data-owh-popup") ||
        element.hasAttribute("data-owh-quick-actions") ||
        element.hasAttribute("data-owh-lookup-trigger") ||
        element.hasAttribute("data-owh-caption-portal") ||
        element.hasAttribute("data-owh-caption-overlay") ||
        element.hasAttribute("data-owh-caption-visual") ||
        element.hasAttribute("data-owh-interaction-target")
    );
  }

  async function highlightTextNodes(textNodes, onlyCanonical = null) {
    if (highlightingDisabled) {
      return 0;
    }
    let elapsedMs = 0;
    let chunkStartedAt = performance.now();

    for (let index = 0; index < textNodes.length; index += 1) {
      const textNode = textNodes[index];
      if (!textNode.isConnected || shouldSkipLegacyScanNode(textNode)) {
        continue;
      }
      const text = textNode.nodeValue ?? "";
      const matches = findMatches(text, onlyCanonical);
      if (matches.length > 0) {
        const wrapDecision = legacyScanDecision(textNode);
        if (wrapDecision.skip) {
          if (wrapDecision.reason === "reserved-player" || nodeInsideReservedPlayer(textNode)) {
            diagnostics.youtubeCaptions.counters.reservedPlayerLegacyWrapCount += 1;
          }
          scannedTextNodes.delete(textNode);
          continue;
        }
        diagnostics.workload.matches += matches.length;
        const fragment = document.createDocumentFragment();
        const insertedHighlights = [];
        let cursor = 0;
        const parent = textNode.parentElement;
        const containerTestId = parent?.closest("[data-owh-container-id]")?.getAttribute("data-owh-container-id") ?? "body";

        for (const match of matches) {
          if (match.start > cursor) {
            fragment.append(document.createTextNode(text.slice(cursor, match.start)));
          }

          const highlight = document.createElement("span");
          const occurrenceId = `${diagnostics.caseId ?? "case"}-${occurrenceIndex}`;
          highlight.className = HIGHLIGHT_CLASS;
          highlight.textContent = match.text;
          highlight.dataset.owhWordId = match.wordId;
          highlight.dataset.owhWord = match.text;
          highlight.dataset.owhCanonical = match.canonical;
          highlight.dataset.owhOccurrence = occurrenceId;
          highlight.dataset.owhContainer = containerTestId;
          highlight.dataset.owhMatchKind = match.kind ?? "word";
          highlight.tabIndex = 0;
          highlight.setAttribute("role", "button");
          highlight.setAttribute("aria-label", `Look up ${match.text}`);
          applyHighlightStyle(highlight);
          fragment.append(highlight);
          insertedHighlights.push(highlight);

          diagnostics.workload.domNodesInserted += 1;
          occurrenceIndex += 1;
          cursor = match.end;
        }

        if (cursor < text.length) {
          fragment.append(document.createTextNode(text.slice(cursor)));
        }

        textNode.replaceWith(fragment);
        for (const highlight of insertedHighlights) {
          registerLegacyHighlightTarget(highlight);
        }
      }

      if ((index + 1) % WRAP_CHUNK_TEXT_NODE_COUNT === 0 && index < textNodes.length - 1) {
        elapsedMs += performance.now() - chunkStartedAt;
        await yieldToMainThread();
        chunkStartedAt = performance.now();
      }
    }

    return elapsedMs + performance.now() - chunkStartedAt;
  }

  function yieldToMainThread() {
    return new Promise((resolve) => window.setTimeout(resolve, 0));
  }

  function findMatches(text, onlyCanonical = null) {
    if (highlightingDisabled) {
      return [];
    }
    if (CORE?.findTextMatches) {
      return CORE.findTextMatches(text, highlightMatcher, { onlyCanonical }).map((match) => ({
        start: match.start,
        end: match.end,
        text: match.text,
        wordId: match.wordId,
        canonical: match.canonical,
        kind: match.kind
      }));
    }
    const matches = [];
    const canonicalFilter = onlyCanonical ? normalize(onlyCanonical) : null;
    TOKEN_RE.lastIndex = 0;
    for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
      const token = match[0];
      const vocabularyMatch = vocabulary.get(normalize(token));
      if (!vocabularyMatch) {
        continue;
      }
      if (canonicalFilter && vocabularyMatch.canonical !== canonicalFilter) {
        continue;
      }

      matches.push({
        start: match.index,
        end: match.index + token.length,
        text: token,
        wordId: vocabularyMatch.wordId,
        canonical: vocabularyMatch.canonical,
        kind: vocabularyMatch.kind ?? "word"
      });
    }
    return matches;
  }

  function refreshDiagnostics() {
    const expected = readExpected();
    diagnostics.expected = expected.expectedHighlights;
    diagnostics.actualHighlights = collectActualHighlights();
    diagnostics.correctness = computeCorrectness(expected, diagnostics.actualHighlights);
  }

  function collectActualHighlights() {
    const legacyHighlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`).map((node) => ({
      sourceId: "legacy-dom",
      rendererId: "dom-span",
      canonical: node.getAttribute("data-owh-canonical") ?? "",
      text: node.textContent ?? "",
      matchedText: node.textContent ?? "",
      matchKind: node.getAttribute("data-owh-match-kind") ?? "word",
      containerTestId: node.getAttribute("data-owh-container") ?? "body",
      occurrenceId: node.getAttribute("data-owh-occurrence") ?? "",
      wordId: node.getAttribute("data-owh-word-id") ?? "",
      start: 0,
      end: (node.textContent ?? "").length
    }));
    return [...legacyHighlights, ...captionActualHighlights];
  }

  function readExpected() {
    const fallback = {
      caseId: diagnostics.caseId,
      expectedHighlights: [],
      mustNotHighlight: []
    };
    const expectedNode = document.getElementById(EXPECTED_ID);
    if (!expectedNode?.textContent) {
      return fallback;
    }

    try {
      return {
        ...fallback,
        ...JSON.parse(expectedNode.textContent)
      };
    } catch (error) {
      diagnostics.errors.push({
        phase: "expected",
        message: error instanceof Error ? error.message : String(error)
      });
      return fallback;
    }
  }

  function computeCorrectness(expected, actual) {
    const expectedHighlights = expected.expectedHighlights ?? [];
    const missing = [];
    const falsePositive = [];
    const wrongContainer = [];
    const expectedCounts = countByKey(expectedHighlights);

    for (const item of actual) {
      const key = highlightKey(item);
      const remaining = expectedCounts.get(key) ?? 0;
      if (remaining > 0) {
        expectedCounts.set(key, remaining - 1);
      } else {
        falsePositive.push(item);
      }
    }

    for (const item of expectedHighlights) {
      const key = highlightKey(item);
      const remaining = expectedCounts.get(key) ?? 0;
      if (remaining > 0) {
        missing.push(item);
        expectedCounts.set(key, remaining - 1);
      }
    }

    for (const blocked of expected.mustNotHighlight ?? []) {
      const blockedWord = normalize(blocked.canonical ?? blocked.word ?? blocked.text ?? "");
      for (const item of actual) {
        if (
          item.containerTestId === blocked.containerTestId &&
          (normalize(item.canonical) === blockedWord || normalize(item.text) === blockedWord)
        ) {
          wrongContainer.push(item);
        }
      }
    }

    return {
      expected: expectedHighlights.length,
      actual: actual.length,
      missing,
      falsePositive,
      wrongContainer,
      duplicateWrap: collectMatchingElements(`.${HIGHLIGHT_CLASS} .${HIGHLIGHT_CLASS}`).map((node) => ({
        canonical: node.getAttribute("data-owh-canonical") ?? "",
        text: node.textContent ?? "",
        containerTestId: node.getAttribute("data-owh-container") ?? "body"
      }))
    };
  }

  function collectMatchingElements(selector, root = document) {
    const nodes = [];
    if (typeof root.querySelectorAll === "function") {
      nodes.push(...root.querySelectorAll(selector));
    }
    for (const shadowRoot of collectOpenShadowRoots(root)) {
      nodes.push(...shadowRoot.querySelectorAll(selector));
    }
    return nodes;
  }

  function countByKey(items) {
    const counts = new Map();
    for (const item of items) {
      const key = highlightKey(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  function highlightKey(item) {
    return [normalize(item.canonical), normalize(item.text), item.containerTestId].join("|");
  }

  function writeDiagnostics() {
    if (!diagnosticsEnabled) {
      return;
    }
    const runtimeSnapshot = syncRuntimeDiagnosticsPublicationGeneration();
    if (runtimeSnapshot?.effectiveSourceDesired && !runtimeDiagnosticsSourceReady) {
      return;
    }

    let node = document.getElementById(DIAGNOSTICS_ID);
    if (!node) {
      node = document.createElement("script");
      node.id = DIAGNOSTICS_ID;
      node.type = "application/json";
      document.documentElement.append(node);
    }
    node.textContent = JSON.stringify(diagnostics);
  }

  function syncRuntimeDiagnosticsPublicationGeneration() {
    const snapshot = textSourceRuntime?.snapshot ?? null;
    const sourceGeneration = Number(snapshot?.sourceGeneration ?? 0);
    if (sourceGeneration !== runtimeDiagnosticsSourceGeneration) {
      runtimeDiagnosticsSourceGeneration = sourceGeneration;
      runtimeDiagnosticsSourceReady = !snapshot?.effectiveSourceDesired;
    }
    return snapshot;
  }

  function createEmptyYouTubeCaptionDiagnostics() {
    return {
      activation: {
        activationKind: "none",
        routeEligible: false,
        syntheticBoundaryEligible: false,
        siteEnabled: false,
        featureEnabled: false,
        effectiveSourceDesired: false,
        reason: "bootstrap"
      },
      source: {
        adapterId: null,
        rendererId: null,
        health: "idle",
        sourceSessionId: null
      },
      sessions: {
        pageGeneration: 1,
        videoGeneration: 0,
        mediaEpoch: 0,
        sourceGeneration: 0,
        lastAcceptedSequence: 0
      },
      guard: {
        boundaryState: "not-applicable",
        playerReserved: false,
        claimedRootCount: 0
      },
      frame: {
        segmentId: null,
        revision: null,
        surfaceEpoch: null,
        matchUnitCount: 0,
        textLength: 0
      },
      overlay: {
        logicalHandleCount: 0,
        visualRectCount: 0,
        hitboxCount: 0
      },
      playback: {
        leaseState: "IDLE",
        owned: false,
        holdReasons: [],
        overrideReason: null
      },
      resources: {
        sessionObservers: 0,
        sessionListeners: 0,
        pendingRaf: 0,
        geometryLoopActive: false
      },
      counters: {
        reconcileCount: 0,
        reservedPlayerPruneCount: 0,
        reservedPlayerLegacyTextNodesVisited: 0,
        reservedPlayerLegacyWrapCount: 0,
        staleLookupMessagesDropped: 0
      },
      metrics: {
        reconcileSampleCount: 0,
        reconcileP50Ms: 0,
        reconcileP95Ms: 0,
        geometrySampleCount: 0,
        geometryMeasureP95Ms: 0,
        pauseIntentSampleCount: 0,
        pauseIntentP95Ms: 0,
        pauseEventSampleCount: 0,
        pauseEventLatencyP95Ms: 0,
        resumeSampleCount: 0,
        resumeLatencyP95Ms: 0,
        maxLogicalHandles: 0,
        maxHitboxes: 0,
        maxPendingRafPerScheduler: 0,
        nativeCaptionDomInvariantPassed: true,
        disposedSessionCount: 0
      },
      teardown: {
        lastDisposedSessionResidue: {
          observers: 0,
          listeners: 0,
          timers: 0,
          raf: 0,
          overlayNodes: 0,
          activeLease: 0
        }
      }
    };
  }

  function enqueueRuntimeUiEvent(type, ...args) {
    if (!runtimeUiReady) {
      pendingRuntimeUiEvents.push({ type, args });
      return;
    }
    handleRuntimeUiEvent(type, ...args);
  }

  function handleRuntimeUiEvent(type, value, detail) {
    const startedAt = performance.now();
    syncRuntimeDiagnosticsPublicationGeneration();
    if (type === "frame" || type === "health") {
      runtimeDiagnosticsSourceReady = true;
    }
    if (type === "portal") {
      currentCaptionPortal = value ?? null;
      document.documentElement.toggleAttribute("data-owh-caption-active", Boolean(currentCaptionPortal));
      repositionActiveInteractionUi();
    } else if (type === "frame") {
      currentCaptionFrame = value ?? null;
      if (detail?.handles) {
        currentCaptionHandles = Array.from(detail.handles);
      } else if (!value) {
        currentCaptionHandles = [];
      }
      if (value) {
        restoreCaptionHoverContinuation();
      }
      captionActualHighlights = value
        ? serializeCaptionActualHighlights(value, currentCaptionHandles)
        : [];
      const youtube = diagnostics.youtubeCaptions;
      if (detail) {
        youtube.overlay.logicalHandleCount = detail.handles?.length ?? 0;
        youtube.overlay.visualRectCount = Number(detail.visualRectCount ?? 0);
        youtube.overlay.hitboxCount = Number(detail.hitboxCount ?? 0);
        youtube.metrics.maxLogicalHandles = Math.max(
          youtube.metrics.maxLogicalHandles,
          youtube.overlay.logicalHandleCount
        );
        youtube.metrics.maxHitboxes = Math.max(youtube.metrics.maxHitboxes, youtube.overlay.hitboxCount);
      } else if (!value) {
        youtube.overlay.logicalHandleCount = 0;
        youtube.overlay.visualRectCount = 0;
        youtube.overlay.hitboxCount = 0;
      }
      if (value) {
        youtube.source.health = "active";
        youtube.source.adapterId = "youtube-captions";
        youtube.source.rendererId = "range-overlay";
      } else {
        invalidateCaptionInteractions("caption-frame-cleared");
      }
      recordRuntimeMetric(captionReconcileDurations, performance.now() - startedAt);
      refreshDiagnostics();
    } else if (type === "geometry") {
      recordRuntimeGeometrySample(value, detail);
      repositionActiveInteractionUi();
      const now = performance.now();
      if (
        !diagnosticsEnabled ||
        now - lastGeometryDiagnosticsSyncAt < GEOMETRY_DIAGNOSTICS_INTERVAL_MS
      ) {
        return;
      }
      lastGeometryDiagnosticsSyncAt = now;
    } else if (type === "boundary") {
      handleRuntimeBoundaryChange(value, detail);
    } else if (type === "invalidate") {
      invalidateCaptionInteractions(String(value ?? "runtime-invalidated"));
    } else if (type === "health") {
      diagnostics.youtubeCaptions.source.health = value ?? "idle";
    } else if (type === "playback") {
      updatePlaybackDiagnostics(value);
    } else if (type === "session") {
      updateSessionDiagnostics(String(value ?? "ELIGIBLE_DISABLED"));
    } else if (type === "error") {
      diagnostics.errors.push({
        phase: "youtube-runtime",
        message: value instanceof Error ? value.message : String(value)
      });
    }
    syncYouTubeRuntimeDiagnostics(type);
    writeDiagnostics();
  }

  function recordRuntimeGeometrySample(sample, detail) {
    const durationMs = Number(
      sample?.durationMs ??
      sample?.measureDurationMs ??
      (typeof detail === "number" ? detail : detail?.durationMs) ??
      sample
    );
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      recordRuntimeMetric(captionGeometryDurations, durationMs);
    }
  }

  function handleRuntimeBoundaryChange(value, detail) {
    const previousState = typeof value === "object" && value
      ? value.previousState ?? value.previous ?? lastRuntimeBoundaryState
      : typeof detail === "string"
        ? value
        : lastRuntimeBoundaryState;
    const currentState = typeof value === "object" && value
      ? value.currentState ?? value.current ?? value.state
      : typeof detail === "string"
        ? detail
        : value;
    if (typeof currentState !== "string") {
      return;
    }
    lastRuntimeBoundaryState = currentState;
    if (previousState !== "pending" || currentState !== "reserved" || !document.body) {
      return;
    }
    forceDocumentRescanPending = true;
    pendingMutationRoots.clear();
    pendingMutationRoots.add(document.body);
    scheduleMutationScan();
  }

  function syncYouTubeRuntimeDiagnostics(reason = "reconcile", options = {}) {
    const youtube = diagnostics.youtubeCaptions;
    const snapshot = textSourceRuntime?.snapshot ?? null;
    const synthetic = isSyntheticCaptionFixture();
    const routeEligible = Boolean(snapshot?.routeEligible);
    youtube.activation.activationKind = routeEligible ? "live" : "none";
    if (typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__ && synthetic) {
      youtube.activation.activationKind = "synthetic-test";
    }
    youtube.activation.routeEligible = routeEligible;
    youtube.activation.syntheticBoundaryEligible = synthetic;
    youtube.activation.siteEnabled = runtimeConfigState.siteEnabled;
    youtube.activation.featureEnabled = runtimeConfigState.youtubeCaptionsEnabled;
    youtube.activation.effectiveSourceDesired = Boolean(snapshot?.effectiveSourceDesired);
    youtube.activation.reason = String(reason);
    youtube.sessions.pageGeneration = Number(snapshot?.pageGeneration ?? youtube.sessions.pageGeneration);
    youtube.sessions.videoGeneration = Number(snapshot?.videoGeneration ?? 0);
    youtube.sessions.mediaEpoch = Number(snapshot?.mediaEpoch ?? 0);
    youtube.sessions.sourceGeneration = Number(snapshot?.sourceGeneration ?? 0);
    youtube.sessions.lastAcceptedSequence = Number(snapshot?.lastAcceptedSequence ?? 0);
    const boundaryState = scanGuard.boundaryState ?? "not-applicable";
    if (boundaryState !== lastRuntimeBoundaryState) {
      handleRuntimeBoundaryChange(lastRuntimeBoundaryState, boundaryState);
    }
    youtube.guard.boundaryState = boundaryState;
    youtube.guard.playerReserved = Boolean(snapshot?.playerReserved ?? scanGuard.player);
    youtube.guard.claimedRootCount = Number(snapshot?.claimedRootCount ?? 0);
    youtube.counters.reconcileCount = Number(snapshot?.counters?.reconcileCount ?? 0);
    youtube.counters.reservedPlayerPruneCount = Number(
      snapshot?.counters?.reservedPlayerPruneCount ?? scanGuard.reservedPlayerPruneCount ?? 0
    );
    const frame = currentCaptionFrame;
    youtube.frame.segmentId = frame?.segmentId ?? null;
    youtube.frame.revision = frame?.revision ?? null;
    youtube.frame.surfaceEpoch = frame?.surfaceEpoch ?? null;
    youtube.frame.matchUnitCount = frame?.matchUnits?.length ?? 0;
    youtube.frame.textLength = frame?.matchUnits?.reduce((sum, unit) => sum + unit.rawText.length, 0) ?? 0;
    youtube.source.sourceSessionId = lastCaptionSessionState === "DISPOSED"
      ? null
      : (snapshot?.sourceSessionId ?? currentCaptionHandles.find(
          (handle) => handle?.token?.source === "youtube-caption"
        )?.token?.sourceSessionId ?? (
          snapshot?.sourceGeneration > 0
            ? `youtube:${snapshot.pageGeneration}:${snapshot.videoGeneration}:${snapshot.mediaEpoch}:${snapshot.sourceGeneration}`
            : null
        ));
    if (snapshot?.effectiveSourceDesired && !currentCaptionFrame) {
      const healthByState = {
        DISCOVERING_PLAYER: "discovering-player",
        PLAYER_BOUND: "player-bound",
        DISCOVERING_VIDEO: "discovering-video",
        SUSPENDED_AD: "suspended-ad",
        SUSPENDED_PIP: "suspended-pip",
        SUSPENDED_HIDDEN: "suspended-hidden"
      };
      youtube.source.health = healthByState[snapshot.state] ?? youtube.source.health;
    }
    if (snapshot?.sourceGeneration > 0 && lastCaptionSessionState !== "DISPOSED") {
      youtube.source.adapterId = "youtube-captions";
      youtube.source.rendererId = "range-overlay";
    }
    if (!snapshot?.effectiveSourceDesired) {
      youtube.source.adapterId = null;
      youtube.source.rendererId = null;
      youtube.source.sourceSessionId = null;
      if (youtube.source.health !== "disposed") {
        youtube.source.health = "idle";
      }
    }
    if (lastCaptionSessionState === "DISPOSED") {
      youtube.source.adapterId = null;
      youtube.source.rendererId = null;
      youtube.source.sourceSessionId = null;
    }
    const runtimeResources = snapshot?.resources;
    youtube.resources.sessionObservers = Number(runtimeResources?.sessionObservers ?? 0);
    youtube.resources.sessionListeners = Number(runtimeResources?.sessionListeners ?? 0);
    youtube.resources.pendingRaf = Number(runtimeResources?.pendingRaf ?? 0);
    youtube.resources.geometryLoopActive = Boolean(runtimeResources?.geometryLoopActive);
    youtube.metrics.maxPendingRafPerScheduler = Math.max(
      youtube.metrics.maxPendingRafPerScheduler,
      Number(snapshot?.counters?.maxPendingRafPerScheduler ?? 0)
    );
    const runtimeDisposedSessionCount = Number(snapshot?.counters?.disposedSessionCount ?? 0);
    const runtimeTeardown = snapshot?.teardown;
    const runtimeResidue = runtimeTeardown?.lastDisposedSessionResidue;
    const teardownIsSettling = Boolean(
      runtimeResidue &&
      runtimeDisposedSessionCount > youtube.metrics.disposedSessionCount &&
      (
        Number(runtimeResidue.activeLease ?? 0) > 0 ||
        Number(runtimeResidue.timers ?? 0) > 0
      ) &&
      !options.forceTeardownPublication
    );
    if (teardownIsSettling) {
      scheduleDisposedDiagnosticsSettlement();
    } else if (runtimeResidue) {
      youtube.metrics.disposedSessionCount = runtimeDisposedSessionCount;
      youtube.teardown = {
        ...runtimeTeardown,
        lastDisposedSessionResidue: {
          observers: Number(runtimeResidue.observers ?? 0),
          listeners: Number(runtimeResidue.listeners ?? 0),
          timers: Number(runtimeResidue.timers ?? 0),
          raf: Number(runtimeResidue.raf ?? 0),
          overlayNodes: Number(runtimeResidue.overlayNodes ?? 0),
          activeLease: Number(runtimeResidue.activeLease ?? 0)
        }
      };
      window.clearTimeout(disposeDiagnosticsTimer);
      disposeDiagnosticsTimer = 0;
      disposeDiagnosticsDeadline = 0;
    }
    youtube.metrics.reconcileSampleCount = captionReconcileDurations.length;
    youtube.metrics.reconcileP50Ms = percentile(captionReconcileDurations, 50);
    youtube.metrics.reconcileP95Ms = percentile(captionReconcileDurations, 95);
    youtube.metrics.geometrySampleCount = captionGeometryDurations.length;
    youtube.metrics.geometryMeasureP95Ms = percentile(captionGeometryDurations, 95);
    youtube.metrics.pauseIntentSampleCount = captionPauseIntentDurations.length;
    youtube.metrics.pauseIntentP95Ms = percentile(captionPauseIntentDurations, 95);
    youtube.metrics.pauseEventSampleCount = captionPauseEventDurations.length;
    youtube.metrics.pauseEventLatencyP95Ms = percentile(captionPauseEventDurations, 95);
    youtube.metrics.resumeSampleCount = captionResumeDurations.length;
    youtube.metrics.resumeLatencyP95Ms = percentile(captionResumeDurations, 95);
    const playerHasLegacyWrap = Boolean(scanGuard.player?.querySelector?.(`.${HIGHLIGHT_CLASS}`));
    const sourceHasLegacyWrap = Boolean(frame?.surface?.captionRoots?.some((root) =>
      root.matches?.(`.${HIGHLIGHT_CLASS}`) || root.querySelector?.(`.${HIGHLIGHT_CLASS}`)
    ));
    youtube.metrics.nativeCaptionDomInvariantPassed =
      !playerHasLegacyWrap &&
      !sourceHasLegacyWrap &&
      youtube.counters.reservedPlayerLegacyTextNodesVisited === 0 &&
      youtube.counters.reservedPlayerLegacyWrapCount === 0;
  }

  function scheduleDisposedDiagnosticsSettlement() {
    if (!disposeDiagnosticsDeadline) {
      disposeDiagnosticsDeadline = performance.now() + DISPOSE_DIAGNOSTICS_SETTLE_TIMEOUT_MS;
    }
    if (disposeDiagnosticsTimer) {
      return;
    }
    disposeDiagnosticsTimer = window.setTimeout(() => {
      disposeDiagnosticsTimer = 0;
      const residue = textSourceRuntime?.snapshot?.teardown?.lastDisposedSessionResidue;
      const settled = Number(residue?.activeLease ?? 0) === 0 && Number(residue?.timers ?? 0) === 0;
      const timedOut = performance.now() >= disposeDiagnosticsDeadline;
      if (!settled && !timedOut) {
        scheduleDisposedDiagnosticsSettlement();
        return;
      }
      syncYouTubeRuntimeDiagnostics("dispose-settled", {
        forceTeardownPublication: timedOut
      });
      writeDiagnostics();
    }, DISPOSE_DIAGNOSTICS_POLL_MS);
  }

  function serializeCaptionActualHighlights(frame, handles) {
    const handleCounts = new Map();
    for (const handle of handles) {
      const key = [handle.wordId ?? "", normalize(handle.canonical), handle.matchedText ?? ""].join("|");
      handleCounts.set(key, (handleCounts.get(key) ?? 0) + 1);
    }
    const records = [];
    for (const unit of frame.matchUnits ?? []) {
      const matches = CORE?.findTextMatches
        ? CORE.findTextMatches(unit.rawText, highlightMatcher)
        : fallbackFindTextMatches(unit.rawText, highlightMatcher);
      for (const match of matches) {
        const key = [match.wordId ?? "", normalize(match.canonical), match.text ?? ""].join("|");
        const remaining = handleCounts.get(key) ?? 0;
        if (remaining <= 0) {
          continue;
        }
        handleCounts.set(key, remaining - 1);
        const captionRoot = frame.surface?.captionRoots?.[unit.windowOrdinal];
        const containerTestId = captionRoot?.closest?.("[data-owh-container-id]")
          ?.getAttribute("data-owh-container-id") ?? "body";
        records.push({
          sourceId: "youtube-captions",
          rendererId: "range-overlay",
          wordId: match.wordId,
          canonical: match.canonical,
          matchKind: match.kind ?? "word",
          containerTestId,
          text: isSyntheticCaptionFixture() ? match.text : "",
          ...(isSyntheticCaptionFixture() ? { matchedText: match.text } : {}),
          segmentId: frame.segmentId,
          revision: frame.revision,
          unitId: unit.snapshotUnitId,
          start: match.start,
          end: match.end,
          occurrenceId: `${frame.segmentId}:${frame.revision}:${unit.snapshotUnitId}:${match.start}`
        });
      }
    }
    return records;
  }

  function updatePlaybackDiagnostics(snapshot) {
    if (!snapshot) {
      return;
    }
    const now = performance.now();
    const youtube = diagnostics.youtubeCaptions;
    youtube.playback.leaseState = snapshot.state;
    youtube.playback.owned = Boolean(snapshot.owned);
    youtube.playback.holdReasons = Array.from(snapshot.holdReasons ?? []);
    youtube.playback.overrideReason = snapshot.overrideReason ?? null;
    if ((snapshot.state === "HELD_OWNED" || snapshot.state === "HELD_PASSIVE") && captionPauseIntentStartedAt) {
      recordRuntimeMetric(captionPauseIntentDurations, now - captionPauseIntentStartedAt);
      if (snapshot.owned) {
        recordRuntimeMetric(captionPauseEventDurations, now - captionPauseIntentStartedAt);
      }
      captionPauseIntentStartedAt = 0;
    }
    const previousWasHeld = lastPlaybackState === "HELD_OWNED" || lastPlaybackState === "HELD_PASSIVE";
    if (
      snapshot.state === "RELEASE_PENDING" &&
      previousWasHeld &&
      lastPlaybackOwned &&
      (snapshot.holdReasons?.length ?? 0) === 0
    ) {
      captionResumeStartedAt = now;
    } else if (
      (snapshot.state === "HELD_OWNED" || snapshot.state === "HELD_PASSIVE") &&
      captionResumeStartedAt
    ) {
      captionResumeStartedAt = 0;
    } else if (snapshot.state === "IDLE" && captionResumeStartedAt) {
      if (snapshot.lastReleaseOutcome === "resumed") {
        recordRuntimeMetric(captionResumeDurations, now - captionResumeStartedAt);
      }
      captionResumeStartedAt = 0;
    } else if (
      captionResumeStartedAt &&
      ["RELEASED_PAUSED", "OVERRIDDEN", "DISPOSED"].includes(snapshot.state)
    ) {
      captionResumeStartedAt = 0;
    }
    lastPlaybackState = snapshot.state;
    lastPlaybackOwned = Boolean(snapshot.owned);
  }

  function updateSessionDiagnostics(state) {
    const youtube = diagnostics.youtubeCaptions;
    const healthByState = {
      DISCOVERING_PLAYER: "discovering-player",
      PLAYER_BOUND: "player-bound",
      DISCOVERING_VIDEO: "discovering-video",
      VIDEO_ACTIVE: currentCaptionFrame ? "active" : "captions-hidden",
      SUSPENDED_AD: "suspended-ad",
      SUSPENDED_PIP: "suspended-pip",
      SUSPENDED_HIDDEN: "suspended-hidden",
      ELIGIBLE_DISABLED: "idle",
      DISPOSED: "disposed"
    };
    youtube.source.health = healthByState[state] ?? youtube.source.health;
    lastCaptionSessionState = state;
  }

  function isExactTextSourceTestFixture(bridge) {
    if (typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__) {
      try {
        return Boolean(bridge?.activation === "synthetic-test" && bridge.isFixture(document));
      } catch {
        return false;
      }
    }
    return false;
  }

  function isSyntheticCaptionFixture() {
    return isExactTextSourceTestFixture(textSourceTestBridge);
  }

  function issueTrustedOperationCapability(event, operation) {
    if (event?.isTrusted !== true) {
      return null;
    }
    const capability = Object.freeze({
      operation,
      expiresAt: performance.now() + TRUSTED_OPERATION_MAX_AGE_MS
    });
    trustedOperationCapabilities.add(capability);
    return capability;
  }

  function isTrustedOperationCapability(capability, operation) {
    return Boolean(
      capability &&
      trustedOperationCapabilities.has(capability) &&
      !consumedTrustedOperationCapabilities.has(capability) &&
      capability.operation === operation &&
      performance.now() <= capability.expiresAt
    );
  }

  function consumeTrustedOperationCapability(capability, operation) {
    if (!isTrustedOperationCapability(capability, operation)) {
      return false;
    }
    consumedTrustedOperationCapabilities.add(capability);
    return true;
  }

  function registerLegacyHighlightTarget(element) {
    if (!(element instanceof HTMLElement) || legacyHandleByElement.has(element)) {
      return legacyHandleByElement.get(element) ?? null;
    }
    const occurrenceId = element.dataset.owhOccurrence || `legacy-${++interactionIndex}`;
    let disposed = false;
    const handle = {
      targetKind: "element",
      token: Object.freeze({
        source: "legacy-dom",
        interactionId: `legacy:${occurrenceId}`,
        matchId: occurrenceId
      }),
      wordId: element.dataset.owhWordId ?? "",
      canonical: element.dataset.owhCanonical ?? normalize(element.textContent ?? ""),
      matchedText: element.dataset.owhWord ?? element.textContent ?? "",
      matchKind: element.dataset.owhMatchKind === "phrase" ? "phrase" : "word",
      get contextText() {
        return nearestSentence(element);
      },
      anchor: elementAnchor(element),
      primaryElement: element,
      hitboxElements: [element],
      getActionPolicy() {
        return currentActionPolicy(handle);
      },
      isValid() {
        return !disposed &&
          element.isConnected &&
          element.classList.contains(HIGHLIGHT_CLASS) &&
          normalize(element.dataset.owhCanonical) === normalize(handle.canonical);
      },
      dispose() {
        disposed = true;
      }
    };
    legacyHandleByElement.set(element, handle);
    if (textSourceRuntime?.targets) {
      const unregister = textSourceRuntime.targets.register(handle);
      legacyHandleUnregister.set(element, unregister);
    }
    return handle;
  }

  function elementAnchor(element) {
    return {
      getClientRects: () => Array.from(element.getClientRects()),
      getPreferredRect(pointer) {
        const rects = Array.from(element.getClientRects());
        if (pointer) {
          const pointed = rects.find((rect) => pointInsideRect(pointer, rect));
          if (pointed) {
            return pointed;
          }
        }
        return rects[0] ?? (element.isConnected ? element.getBoundingClientRect() : null);
      },
      isValid: () => element.isConnected && element.getClientRects().length > 0
    };
  }

  function installHighlightLookupHandlers() {
    if (highlightLookupHandlersInstalled) {
      return;
    }
    highlightLookupHandlersInstalled = true;
    document.addEventListener("pointerdown", (event) => {
      if (!event.isTrusted) {
        return;
      }
      lastInputModality = "pointer";
      lastTrustedPointer = { x: event.clientX, y: event.clientY };
      prepareNativeCaptionSelection(event);
      if (isCaptionScopedHandle(highlightTargetFromEvent(event))) {
        event.stopImmediatePropagation();
      }
    }, true);
    for (const eventName of ["mousedown", "dragstart", "touchstart"]) {
      document.addEventListener(eventName, (event) => {
        if (!event.isTrusted || !eventTargetsNativeCaption(event)) {
          return;
        }
        prepareNativeCaptionSelection(event);
        if (eventName === "dragstart") {
          event.preventDefault();
        }
        event.stopImmediatePropagation();
      }, { capture: true, passive: false });
    }
    document.addEventListener("pointerover", (event) => {
      if (!event.isTrusted || performance.now() < suppressHoverLookupUntil) {
        return;
      }
      if (shouldIgnoreBlockedCaptionHover(event)) {
        return;
      }
      cancelCaptionHoverContinuationForPointerMotion(event);
      if (lastTrustedPointer && pointerPositionChanged(lastTrustedPointer, event)) {
        lastPointerMotionAt = performance.now();
      }
      if (stationaryCaptionExit && !pointerMovedFromStationaryExit(event)) {
        return;
      }
      lastTrustedPointer = { x: event.clientX, y: event.clientY };
      const handle = highlightTargetFromEvent(event);
      if (!handle || sameInteractionHandle(handle, resolveRelatedInteractionTarget(event.relatedTarget))) {
        return;
      }
      cancelHighlightActionsClose();
      if (isCaptionHandle(handle)) {
        if (captionClickSelectionHandle?.isValid?.()) {
          pointerCaptionHandle = handle;
          syncCaptionTargetVisual();
          showHighlightLookupTrigger(handle, { x: event.clientX, y: event.clientY });
          return;
        }
        if (sameInteractionHandle(pointerCaptionHandle, handle)) {
          showHighlightLookupTrigger(handle, { x: event.clientX, y: event.clientY });
          return;
        }
        if (activePopupHandle && !sameInteractionHandle(activePopupHandle, handle)) {
          closePopup({ restorePointerHold: false });
        }
        captionPauseIntentStartedAt = performance.now();
        textSourceRuntime?.pointerEnterInteraction(
          handle.token.interactionId,
          { x: event.clientX, y: event.clientY }
        );
        pointerCaptionHandle = handle;
        syncCaptionTargetVisual();
      }
      showHighlightLookupTrigger(handle, { x: event.clientX, y: event.clientY });
    }, true);
    document.addEventListener("pointermove", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (shouldIgnoreBlockedCaptionHover(event)) {
        return;
      }
      cancelCaptionHoverContinuationForPointerMotion(event);
      if (lastTrustedPointer && pointerPositionChanged(lastTrustedPointer, event, 0)) {
        lastPointerMotionAt = performance.now();
      }
      lastTrustedPointer = { x: event.clientX, y: event.clientY };
      if (event.buttons & 1) {
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (stationaryCaptionExit && pointerMovedFromStationaryExit(event)) {
        const retainedHandle = stationaryCaptionExit.handle;
        stationaryCaptionExit = null;
        if (!sameInteractionHandle(retainedHandle, handle)) {
          textSourceRuntime?.pointerLeaveInteraction(retainedHandle.token.interactionId);
          if (sameInteractionHandle(pointerCaptionHandle, retainedHandle)) {
            pointerCaptionHandle = null;
          }
          if (!isCaptionHandle(handle)) {
            scheduleHighlightActionsClose();
          }
        }
      }
      if (stationaryCaptionExit) {
        return;
      }
      if (captionClickSelectionHandle?.isValid?.()) {
        pointerCaptionHandle = isCaptionHandle(handle) ? handle : null;
        syncCaptionTargetVisual();
        if (isCaptionHandle(handle)) {
          showHighlightLookupTrigger(handle, { x: event.clientX, y: event.clientY });
        }
        return;
      }
      if (isCaptionHandle(handle)) {
        if (!sameInteractionHandle(handle, pointerCaptionHandle)) {
          if (isCaptionHandle(pointerCaptionHandle)) {
            textSourceRuntime?.pointerLeaveInteraction(pointerCaptionHandle.token.interactionId);
          }
          captionPauseIntentStartedAt = performance.now();
          textSourceRuntime?.pointerEnterInteraction(
            handle.token.interactionId,
            { x: event.clientX, y: event.clientY }
          );
          pointerCaptionHandle = handle;
          syncCaptionTargetVisual();
          showHighlightLookupTrigger(handle, { x: event.clientX, y: event.clientY });
          return;
        }
        if (textSourceRuntime?.pointerMoveInteraction({ x: event.clientX, y: event.clientY })) {
          captionPauseIntentStartedAt = performance.now();
        }
        return;
      }
      if (isCaptionHandle(pointerCaptionHandle)) {
        textSourceRuntime?.pointerLeaveInteraction(pointerCaptionHandle.token.interactionId);
        pointerCaptionHandle = null;
        syncCaptionTargetVisual();
        scheduleHighlightActionsClose();
      }
    }, true);
    document.addEventListener("pointerout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      cancelCaptionHoverContinuationForPointerMotion(event);
      const previousPointer = lastTrustedPointer;
      lastTrustedPointer = { x: event.clientX, y: event.clientY };
      const handle = highlightTargetFromEvent(event);
      if (!handle) {
        return;
      }
      const isActiveUiHandle = sameInteractionHandle(handle, activeLookupHandle) ||
        sameInteractionHandle(handle, activePopupHandle);
      if (!isCaptionHandle(handle) && !isActiveUiHandle) {
        return;
      }
      const related = resolveRelatedInteractionTarget(event.relatedTarget);
      if (sameInteractionHandle(handle, related)) {
        return;
      }
      if (captionClickSelectionHandle?.isValid?.()) {
        pointerCaptionHandle = null;
        stationaryCaptionExit = null;
        syncCaptionTargetVisual();
        return;
      }
      if (isCaptionHandle(handle)) {
        if (
          related !== "ui" &&
          previousPointer &&
          !pointerPositionChanged(previousPointer, event) &&
          performance.now() - lastPointerMotionAt > 64
        ) {
          stationaryCaptionExit = {
            handle,
            point: { x: event.clientX, y: event.clientY }
          };
          return;
        }
        stationaryCaptionExit = null;
        if (sameInteractionHandle(pointerCaptionHandle, handle)) {
          pointerCaptionHandle = null;
        }
        transferCaptionHoldToUi(handle, event.relatedTarget);
        textSourceRuntime?.pointerLeaveInteraction(handle.token.interactionId);
        syncCaptionTargetVisual();
      }
      if (isActiveUiHandle && related !== "ui") {
        scheduleHighlightActionsClose();
      }
    }, true);
    document.addEventListener("pointercancel", (event) => {
      if (event.isTrusted) {
        cancelCaptionPointerInteraction();
      }
    }, true);
    document.documentElement.addEventListener("pointerleave", (event) => {
      if (event.isTrusted && event.target === document.documentElement) {
        cancelCaptionPointerInteraction();
      }
    }, true);
    document.addEventListener("focusin", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (!handle) {
        return;
      }
      cancelHighlightActionsClose();
      if (isCaptionHandle(handle) && lastInputModality === "keyboard") {
        if (activePopupHandle && !sameInteractionHandle(activePopupHandle, handle)) {
          closePopup({ restorePointerHold: false });
        }
        holdCaptionInteraction(handle, "highlight-focus", true);
      }
      showHighlightLookupTrigger(handle);
    }, true);
    document.addEventListener("focusout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (!handle) {
        return;
      }
      const related = resolveRelatedInteractionTarget(event.relatedTarget);
      if (sameInteractionHandle(handle, related)) {
        return;
      }
      if (!isCaptionHandle(handle)) {
        if (sameInteractionHandle(handle, activeLookupHandle) && related !== "ui") {
          scheduleHighlightActionsClose();
        }
        return;
      }
      transferCaptionHoldToUi(handle, event.relatedTarget, true);
      releaseCaptionInteraction(handle, "highlight-focus");
    }, true);
    document.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (
        performance.now() < suppressPlayerToggleUntil &&
        event.target instanceof Node &&
        scanGuard.player?.contains?.(event.target)
      ) {
        suppressPlayerToggleUntil = 0;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      const selectionHandle = multiwordCaptionSelectionTarget({ x: event.clientX, y: event.clientY });
      if (selectionHandle) {
        event.preventDefault();
        event.stopImmediatePropagation();
        window.clearTimeout(selectionLookupTimer);
        clearCaptionClickSelection("native-selection");
        showLookupTrigger(selectionHandle, { x: event.clientX, y: event.clientY });
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (!handle) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (isCaptionHandle(handle)) {
        event.stopImmediatePropagation();
        toggleCaptionClickSelection(handle, { x: event.clientX, y: event.clientY });
      } else {
        showHighlightLookupTrigger(handle, { x: event.clientX, y: event.clientY });
      }
    }, true);
    document.addEventListener("keydown", (event) => {
      if (!event.isTrusted) {
        return;
      }
      lastInputModality = "keyboard";
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (!handle) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (isCaptionHandle(handle)) {
        event.stopImmediatePropagation();
      }
      openHighlightPopup(
        handle,
        isCaptionHandle(handle),
        issueTrustedOperationCapability(event, "lookup")
      );
    }, true);
    document.addEventListener("keyup", (event) => {
      if (!event.isTrusted || (event.key !== "Enter" && event.key !== " ")) {
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (!isCaptionHandle(handle)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  function highlightTargetFromEvent(event) {
    const path = event.composedPath?.() ?? [event.target].filter(Boolean);
    if (
      textSourceRuntime?.targets?.isUiPath?.(path) ||
      path.some((node) => node instanceof Element && (
        node.hasAttribute("data-owh-popup") || node.hasAttribute("data-owh-quick-actions")
      ))
    ) {
      return null;
    }
    const registered = textSourceRuntime?.targets?.resolvePath?.(path);
    if (registered) {
      return isCaptionHandle(registered)
        ? captionHandleAtPoint({ x: event.clientX, y: event.clientY }) ?? registered
        : registered;
    }
    if (
      event.type === "pointerout" &&
      path.some((node) => node instanceof Element && node.closest?.(".caption-window"))
    ) {
      const activeCaptionHandle = [activeLookupHandle, activePopupHandle].find(isCaptionHandle);
      if (activeCaptionHandle?.isValid?.()) {
        return activeCaptionHandle;
      }
    }
    for (const node of path) {
      if (node instanceof HTMLElement && node.classList.contains(HIGHLIGHT_CLASS)) {
        if (node.closest(".caption-window") && scanGuard.player?.contains?.(node)) {
          continue;
        }
        return registerLegacyHighlightTarget(node);
      }
    }
    const element = event.target instanceof Element ? event.target.closest(`.${HIGHLIGHT_CLASS}`) : null;
    if (
      element instanceof HTMLElement &&
      !(element.closest(".caption-window") && scanGuard.player?.contains?.(element))
    ) {
      return registerLegacyHighlightTarget(element);
    }
    const captionTarget = captionHandleAtPoint({ x: event.clientX, y: event.clientY });
    if (captionTarget) {
      return captionTarget;
    }
    return nativeCaptionTargetFromEvent(event, path);
  }

  function captionHandleAtPoint(point) {
    if (!isFinitePoint(point) || !textSourceRuntime?.snapshot?.effectiveSourceDesired) {
      return null;
    }
    let best = null;
    for (const handle of currentCaptionHandles) {
      if (!isCaptionHandle(handle) || !handle.isValid?.()) {
        continue;
      }
      let rects;
      try {
        rects = Array.from(handle.hitboxElements ?? [])
          .filter(captionHitboxIsInteractive)
          .map((element) => element.getBoundingClientRect());
      } catch {
        continue;
      }
      for (const rect of rects) {
        if (!pointInsideRect(point, rect)) {
          continue;
        }
        const distance = Math.hypot(
          point.x - (rect.left + rect.right) / 2,
          point.y - (rect.top + rect.bottom) / 2
        );
        if (!best || distance < best.distance) {
          best = { handle, distance };
        }
      }
    }
    return best?.handle ?? null;
  }

  function captionHitboxIsInteractive(element) {
    return element.isConnected &&
      element.style.getPropertyValue("pointer-events") !== "none" &&
      element.style.getPropertyValue("visibility") !== "hidden";
  }

  function nativeCaptionTargetFromEvent(event, path) {
    if (!textSourceRuntime?.snapshot?.effectiveSourceDesired || !currentCaptionFrame) {
      return null;
    }
    const point = { x: event.clientX, y: event.clientY };
    const captionWindow = path.reduce((found, node) => {
      if (found || !(node instanceof Element)) {
        return found;
      }
      return node.matches(".caption-window") ? node : node.closest(".caption-window");
    }, null) ?? Array.from(currentCaptionFrame.surface?.captionRoots ?? []).find((root) => {
      try {
        return pointInsideExpandedRect(point, root.getBoundingClientRect(), 8, 5);
      } catch {
        return false;
      }
    });
    if (
      !(captionWindow instanceof HTMLElement) ||
      !scanGuard.player?.contains?.(captionWindow)
    ) {
      return null;
    }
    if (
      event.type === "pointerout" &&
      nativeCaptionHoverHandle?.isValid?.()
    ) {
      return nativeCaptionHoverHandle;
    }
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return null;
    }
    if (
      nativeCaptionHoverHandle?.isValid?.() &&
      Array.from(nativeCaptionHoverHandle.anchor?.getClientRects?.() ?? []).some((rect) =>
        pointInsideExpandedRect(point, rect, 8, 5)
      )
    ) {
      return nativeCaptionHoverHandle;
    }

    const range = rangeFromPoint(point.x, point.y);
    if (
      !range ||
      range.startContainer.nodeType !== Node.TEXT_NODE ||
      !captionWindow.contains(range.startContainer.parentElement)
    ) {
      return null;
    }
    const token = tokenAtOffset(range.startContainer.nodeValue ?? "", range.startOffset);
    if (!token) {
      return null;
    }
    try {
      range.setStart(range.startContainer, token.start);
      range.setEnd(range.startContainer, token.end);
    } catch {
      return null;
    }
    const previous = nativeCaptionHoverHandle;
    const handle = createRangeLookupTarget(range, token.text, "word", {
      anchorPoint: point,
      contextText: currentCaptionFrame?.contextText ?? captionWindow.textContent ?? token.text
    });
    if (!handle) {
      return null;
    }
    nativeCaptionHoverHandle = handle;
    disposeEphemeralHandle(previous, "native-caption-target-changed", handle);
    return handle;
  }

  function eventTargetsNativeCaption(event) {
    if (!textSourceRuntime?.snapshot?.effectiveSourceDesired) {
      return false;
    }
    const path = event.composedPath?.() ?? [event.target].filter(Boolean);
    return path.some((node) => {
      if (!(node instanceof Element)) {
        return false;
      }
      const captionWindow = node.matches(".caption-window") ? node : node.closest(".caption-window");
      return Boolean(captionWindow && scanGuard.player?.contains?.(captionWindow));
    });
  }

  function prepareNativeCaptionSelection(event) {
    const path = event.composedPath?.() ?? [event.target].filter(Boolean);
    for (const node of path) {
      if (!(node instanceof Element)) {
        continue;
      }
      const captionWindow = node.matches(".caption-window") ? node : node.closest(".caption-window");
      if (captionWindow && scanGuard.player?.contains?.(captionWindow)) {
        captionWindow.draggable = false;
        return;
      }
    }
  }

  function pointerPositionChanged(point, event, tolerance = 1) {
    return Math.hypot(event.clientX - point.x, event.clientY - point.y) > tolerance;
  }

  function pointerMovedFromStationaryExit(event) {
    return Boolean(stationaryCaptionExit && pointerPositionChanged(stationaryCaptionExit.point, event));
  }

  function resolveRelatedInteractionTarget(target) {
    const registered = textSourceRuntime?.targets?.resolveRelatedTarget?.(target) ?? null;
    if (registered) {
      return registered;
    }
    const element = target instanceof Element ? target : target?.parentElement;
    return nativeCaptionHoverHandle?.isValid?.() &&
      element?.closest?.(".caption-window") &&
      scanGuard.player?.contains?.(element)
      ? nativeCaptionHoverHandle
      : null;
  }

  function openHighlightPopup(handle, immediateCaptionHold = false, capability) {
    if (
      !isTrustedOperationCapability(capability, "lookup") ||
      !validateTargetAction(handle, "lookup")
    ) {
      return;
    }
    if (isCaptionHandle(handle) && immediateCaptionHold) {
      holdCaptionInteraction(handle, "popup-open", true);
    }
    const popup = document.querySelector("[data-owh-popup]");
    if (sameInteractionHandle(activePopupHandle, handle) && popup) {
      const rect = preferredTargetRect(handle);
      if (rect) {
        positionPopup(popup, rect);
      }
      return;
    }
    void showPopup(handle, capability);
  }

  function showHighlightLookupTrigger(handle, pointer) {
    if (
      isCaptionHandle(handle) &&
      captionClickSelectionHandle?.isValid?.() &&
      handle !== captionClickSelectionHandle
    ) {
      syncCaptionTargetVisual();
      return;
    }
    showLookupTrigger(handle, pointer);
  }

  function installDoubleClickLookup() {
    if (doubleClickLookupInstalled) {
      return;
    }
    doubleClickLookupInstalled = true;
    document.addEventListener(
      "dblclick",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        window.clearTimeout(selectionLookupTimer);
        if (isLookupUiEvent(event) || highlightTargetFromEvent(event)) {
          return;
        }
        const target = readLookupTarget(event);
        if (!target) {
          return;
        }
        showLookupTrigger(target);
      },
      true
    );

    document.addEventListener(
      "mouseup",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        if (isLookupUiEvent(event)) {
          window.clearTimeout(selectionLookupTimer);
          return;
        }
        if (hasEligibleLookupSelection()) {
          scheduleSelectionLookupTrigger({ x: event.clientX, y: event.clientY });
          return;
        }
        if (highlightTargetFromEvent(event)) {
          window.clearTimeout(selectionLookupTimer);
          return;
        }
        scheduleSelectionLookupTrigger({ x: event.clientX, y: event.clientY });
      },
      true
    );

    document.addEventListener(
      "keydown",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        if (event.key === "Escape") {
          window.clearTimeout(selectionLookupTimer);
          closeLookupTrigger();
          closePopup();
        }
      },
      true
    );

    document.addEventListener(
      "keyup",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        if (event.key === "Escape") {
          return;
        }
        if (isLookupUiEvent(event)) {
          window.clearTimeout(selectionLookupTimer);
          return;
        }
        scheduleSelectionLookupTrigger();
      },
      true
    );
  }

  function isLookupUiEvent(event) {
    const path = event.composedPath?.() ?? [];
    return Boolean(textSourceRuntime?.targets?.isUiPath?.(path)) || path.some(
      (node) =>
        node instanceof Element &&
        (node.hasAttribute("data-owh-popup") || node.hasAttribute("data-owh-quick-actions"))
    );
  }

  function installPopupDismissHandlers() {
    if (popupDismissHandlersInstalled) {
      return;
    }
    popupDismissHandlersInstalled = true;
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        const target = event.target;
        const popup = document.querySelector("[data-owh-popup]");
        if (!(target instanceof Element)) {
          return;
        }
        const lookupActionsTarget = target.closest?.("[data-owh-quick-actions]");
        if (!lookupActionsTarget) {
          window.clearTimeout(selectionLookupTimer);
          closeLookupTrigger();
        }
        if (!popup) {
          return;
        }
        if (
          popup.contains(target) ||
          highlightTargetFromEvent(event) ||
          lookupActionsTarget
        ) {
          return;
        }
        const extensionOwnsPause = Boolean(
          isCaptionHandle(activePopupHandle) &&
          textSourceRuntime?.snapshot?.playback?.owned
        );
        const consumePlayerToggle = extensionOwnsPause && isPlayerPlaybackToggleSurface(target);
        const resumeImmediately = extensionOwnsPause && (
          consumePlayerToggle || !scanGuard.player?.contains?.(target)
        );
        if (consumePlayerToggle) {
          suppressPlayerToggleUntil = performance.now() + 750;
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        closePopup({ resumePlaybackImmediately: resumeImmediately });
      },
      true
    );
    for (const eventName of ["mousedown", "pointerup", "mouseup"]) {
      document.addEventListener(eventName, (event) => {
        if (
          !event.isTrusted ||
          performance.now() >= suppressPlayerToggleUntil ||
          !(event.target instanceof Node) ||
          !scanGuard.player?.contains?.(event.target)
        ) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
    }
  }

  function isPlayerPlaybackToggleSurface(target) {
    if (!(target instanceof Element) || !scanGuard.player?.contains?.(target)) {
      return false;
    }
    return !target.closest(
      "a, button, input, select, textarea, [role='button'], [role='slider'], " +
      ".ytp-chrome-controls, .ytp-popup, .ytp-menuitem"
    );
  }

  function readLookupTarget(event) {
    const selectionTarget = lookupTargetFromSelection({ x: event.clientX, y: event.clientY });
    if (selectionTarget) {
      return selectionTarget;
    }

    const range = rangeFromPoint(event.clientX, event.clientY);
    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) {
      return null;
    }

    const token = tokenAtOffset(range.startContainer.nodeValue ?? "", range.startOffset);
    if (!token) {
      return null;
    }

    try {
      range.setStart(range.startContainer, token.start);
      range.setEnd(range.startContainer, token.end);
    } catch {
      return null;
    }
    return createRangeLookupTarget(range, token.text, "word", {
      contextText: textContextForNode(range.startContainer)
    });
  }

  function lookupTargetFromSelection(anchorPoint) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return null;
    }

    const text = normalizeSelectedText(selection.toString());
    if (!isLookupSelectionText(text)) {
      return null;
    }

    const range = selection.getRangeAt(0);
    if (range.collapsed || shouldSkipNode(range.commonAncestorContainer)) {
      return null;
    }

    if (!rectForSelectionRange(range, anchorPoint)) {
      return null;
    }
    const isWord = isSingleToken(text);
    return createRangeLookupTarget(range, text, isWord ? "word" : "selection", {
      anchorPoint,
      contextText: isWord ? textContextForNode(range.commonAncestorContainer) : text
    });
  }

  function hasEligibleLookupSelection() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.getRangeAt(0).collapsed) {
      return false;
    }
    return isLookupSelectionText(normalizeSelectedText(selection.toString()));
  }

  function multiwordCaptionSelectionTarget(anchorPoint) {
    const selection = window.getSelection();
    const text = normalizeSelectedText(selection?.toString());
    if (!selection || selection.rangeCount === 0 || !isLookupSelectionText(text) || isSingleToken(text)) {
      return null;
    }
    const target = lookupTargetFromSelection(anchorPoint);
    if (target && isCaptionScopedHandle(target)) {
      return target;
    }
    disposeEphemeralHandle(target, "non-caption-selection");
    return null;
  }

  function createRangeLookupTarget(range, text, matchKind, options = {}) {
    let ownedRange;
    try {
      ownedRange = range.cloneRange();
    } catch {
      return null;
    }
    const boundaryNode = ownedRange.commonAncestorContainer;
    const captionSession = activeCaptionSessionForRange(ownedRange);
    const decision = legacyScanDecision(boundaryNode);
    const reserved = !captionSession && (
      decision.reason === "reserved-player" || decision.reason === "claimed-caption"
    );
    const ordinal = ++interactionIndex;
    const token = captionSession
      ? Object.freeze({
          source: "youtube-caption",
          interactionId: `${captionSession.sourceSessionId}:${captionSession.segmentId}:${captionSession.segmentRevision}:caption-selection:${ordinal}`,
          matchId: `caption-selection:${ordinal}`,
          sourceSessionId: captionSession.sourceSessionId,
          sourceGeneration: captionSession.sourceGeneration,
          segmentId: captionSession.segmentId,
          segmentRevision: captionSession.segmentRevision
        })
      : reserved
      ? Object.freeze({
          source: "reserved-player-selection",
          interactionId: `reserved-selection:${ordinal}`,
          matchId: `selection:${ordinal}`,
          playerGeneration: Number(scanGuard.playerGeneration ?? 0),
          selectionSurfaceEpoch: Number(scanGuard.selectionSurfaceEpoch ?? 0)
        })
      : Object.freeze({
          source: "manual-page",
          interactionId: `manual:${ordinal}`,
          matchId: `selection:${ordinal}`
        });
    const normalizedText = normalizeSelectedText(text);
    let disposed = false;
    const anchor = {
      getClientRects() {
        if (disposed) {
          return [];
        }
        try {
          return Array.from(ownedRange.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0);
        } catch {
          return [];
        }
      },
      getPreferredRect(pointer = options.anchorPoint) {
        const rects = this.getClientRects();
        if (pointer) {
          const pointed = rects.find((rect) => pointInsideRect(pointer, rect));
          if (pointed) {
            return pointed;
          }
        }
        return rects[rects.length - 1] ?? null;
      },
      isValid() {
        return !disposed && this.getClientRects().length > 0;
      }
    };
    const handle = {
      targetKind: "range",
      token,
      canonical: normalize(normalizedText),
      matchedText: normalizedText,
      matchKind,
      contextText: captionSession
        ? String(currentCaptionFrame?.contextText ?? normalizedText).slice(0, 280)
        : reserved
          ? normalizedText
          : String(options.contextText ?? "").slice(0, 280),
      anchor,
      highlightRanges: Object.freeze([ownedRange]),
      primaryElement: null,
      hitboxElements: [],
      getActionPolicy() {
        return currentActionPolicy(handle);
      },
      isValid() {
        if (disposed || !rangeBoundaryIsConnected(ownedRange) || !anchor.isValid()) {
          return false;
        }
        if (normalizeSelectedText(ownedRange.toString()) !== normalizedText) {
          return false;
        }
        if (token.source === "reserved-player-selection") {
          return token.playerGeneration === Number(scanGuard.playerGeneration ?? 0) &&
            token.selectionSurfaceEpoch === Number(scanGuard.selectionSurfaceEpoch ?? 0) &&
            [ownedRange.startContainer, ownedRange.endContainer].every((node) =>
              scanGuard.player?.contains?.(node) || node === scanGuard.player
            );
        }
        if (token.source === "youtube-caption") {
          const currentSession = activeCaptionSessionForRange(ownedRange);
          return Boolean(
            currentSession &&
            currentSession.sourceSessionId === token.sourceSessionId &&
            currentSession.sourceGeneration === token.sourceGeneration &&
            currentSession.segmentId === token.segmentId &&
            currentSession.segmentRevision === token.segmentRevision
          );
        }
        return true;
      },
      dispose() {
        if (disposed) {
          return;
        }
        disposed = true;
        try {
          ownedRange.detach();
        } catch {
          // Range.detach is optional.
        }
      }
    };
    textSourceRuntime?.targets?.register?.(handle);
    return handle;
  }

  function activeCaptionSessionForRange(range) {
    const frame = currentCaptionFrame;
    if (!frame || !rangeBoundaryBelongsToCaptionFrame(range, frame)) {
      return null;
    }
    const snapshot = textSourceRuntime?.snapshot;
    if (
      !snapshot?.effectiveSourceDesired ||
      Number(snapshot.sourceGeneration ?? 0) <= 0 ||
      snapshot.activeFrame?.segmentId !== frame.segmentId ||
      Number(snapshot.activeFrame?.revision ?? -1) !== Number(frame.revision)
    ) {
      return null;
    }
    const activeHandle = currentCaptionHandles.find(
      (handle) => handle?.token?.source === "youtube-caption" && handle.isValid?.()
    );
    const sourceSessionId = snapshot.sourceSessionId ?? activeHandle?.token?.sourceSessionId ??
      `youtube:${snapshot.pageGeneration}:${snapshot.videoGeneration}:${snapshot.mediaEpoch}:${snapshot.sourceGeneration}`;
    return {
      sourceSessionId,
      sourceGeneration: Number(snapshot.sourceGeneration),
      segmentId: frame.segmentId,
      segmentRevision: frame.revision
    };
  }

  function rangeBoundaryBelongsToCaptionFrame(range, frame) {
    const roots = Array.from(frame?.surface?.captionRoots ?? []);
    return roots.length > 0 && [range.startContainer, range.endContainer].every((node) =>
      roots.some((root) => root === node || root.contains?.(node.nodeType === Node.TEXT_NODE ? node.parentElement : node))
    );
  }

  function rangeBoundaryIsConnected(range) {
    return Boolean(range.startContainer?.isConnected && range.endContainer?.isConnected);
  }

  function pointInsideRect(point, rect) {
    return Boolean(
      point && rect &&
      point.x >= rect.left && point.x <= rect.right &&
      point.y >= rect.top && point.y <= rect.bottom
    );
  }

  function pointInsideExpandedRect(point, rect, horizontalPadding, verticalPadding) {
    return Boolean(
      point && rect &&
      point.x >= rect.left - horizontalPadding &&
      point.x <= rect.right + horizontalPadding &&
      point.y >= rect.top - verticalPadding &&
      point.y <= rect.bottom + verticalPadding
    );
  }

  function preferredTargetRect(handle, pointer) {
    if (!handle?.isValid?.()) {
      return null;
    }
    try {
      return handle.anchor?.getPreferredRect?.(pointer) ?? null;
    } catch {
      return null;
    }
  }

  function interactionHandleIsCurrent(handle, expectedToken = handle?.token) {
    if (!handle || !expectedToken || !targetTokensEqual(handle.token, expectedToken) || !handle.isValid?.()) {
      return false;
    }
    const registered = textSourceRuntime?.targets?.get?.(expectedToken.interactionId);
    return registered ? registered === handle && targetTokensEqual(registered.token, expectedToken) : !textSourceRuntime;
  }

  function validateTargetAction(handle, action, expectedToken = handle?.token) {
    if (!interactionHandleIsCurrent(handle, expectedToken)) {
      return false;
    }
    const policy = handle.getActionPolicy?.() ?? {};
    if (action === "lookup") {
      return policy.allowLookup !== false;
    }
    if (action === "mark-known") {
      return policy.allowMarkKnown === true;
    }
    if (action === "mark-learning") {
      return policy.allowMarkLearning === true;
    }
    if (action === "add-learning") {
      return policy.allowAddLearning === true;
    }
    return false;
  }

  function currentActionPolicy(handle) {
    const origin = interactionOriginForHandle(handle);
    const runtimePolicy = textSourceRuntime?.matcher?.current?.learningState?.policyFor?.(
      handle?.canonical ?? "",
      origin
    );
    const policy = runtimePolicy ?? actionPolicyForState(
      normalize(handle?.canonical),
      origin,
      new Set([
        ...Array.from(highlightMatcher.words.values(), (match) => normalize(match.canonical)),
        ...Array.from(highlightMatcher.phrases.values(), (match) => normalize(match.canonical))
      ]),
      masteredEntries,
      normalizedWordbookSource(wordbookSource)
    );
    return handle?.matchKind === "selection" && !isCaptionScopedHandle(handle)
      ? Object.freeze({ ...policy, allowAddLearning: false })
      : policy;
  }

  function actionPolicyForState(canonical, origin, activeCanonicals, mastered, source) {
    const active = Boolean(canonical && activeCanonicals.has(canonical));
    const known = Boolean(canonical && mastered.has(canonical));
    const lumora = source === "lumoralingo";
    return Object.freeze({
      allowLookup: true,
      allowMarkKnown: lumora && active && !known,
      allowMarkLearning: lumora && known,
      allowAddLearning:
        ["manual-page", "youtube-caption", "reserved-player-selection"].includes(origin) &&
        !active &&
        !known,
      allowCaptionContextForLearning: true
    });
  }

  function interactionOriginForHandle(handle) {
    return handle?.token?.source ?? "manual-page";
  }

  function sameInteractionHandle(left, right) {
    return Boolean(
      left &&
      right &&
      left !== "ui" &&
      right !== "ui" &&
      targetTokensEqual(left.token, right.token)
    );
  }

  function isCaptionHandle(handle) {
    return handle?.token?.source === "youtube-caption";
  }

  function isCaptionScopedHandle(handle) {
    return isCaptionHandle(handle) || handle?.token?.source === "reserved-player-selection";
  }

  function toggleCaptionClickSelection(handle, pointer) {
    if (!isCaptionHandle(handle) || !interactionHandleIsCurrent(handle)) {
      return;
    }
    if (activePopupHandle) {
      closePopup({ restorePointerHold: false });
    }
    const previousSelection = captionClickSelectionHandle;
    if (previousSelection && sameInteractionHandle(activeLookupHandle, previousSelection)) {
      closeLookupTrigger({ preserveCaptionSelection: true });
    } else if (previousSelection) {
      textSourceRuntime?.targets?.invalidate?.(
        previousSelection.token.interactionId,
        "caption-click-selection-rebuilt"
      );
    }
    captionClickSelectionHandle = null;
    selectedCaptionHandles = selectedCaptionHandles.filter(
      (candidate) => isCaptionHandle(candidate) && candidate.isValid?.()
    );
    const selectedIndex = selectedCaptionHandles.findIndex((candidate) =>
      sameInteractionHandle(candidate, handle)
    );
    if (selectedIndex >= 0) {
      selectedCaptionHandles.splice(selectedIndex, 1);
    } else {
      selectedCaptionHandles.push(handle);
    }
    if (selectedCaptionHandles.length === 0) {
      pointerCaptionHandle = handle;
      captionPauseIntentStartedAt = performance.now();
      textSourceRuntime?.pointerEnterInteraction(handle.token.interactionId, pointer);
      showHighlightLookupTrigger(handle, pointer);
      syncCaptionTargetVisual();
      return;
    }
    const selectionHandle = createCaptionClickSelectionHandle(selectedCaptionHandles, pointer);
    if (!selectionHandle) {
      selectedCaptionHandles = [];
      syncCaptionTargetVisual();
      return;
    }
    captionClickSelectionHandle = selectionHandle;
    showLookupTrigger(selectionHandle, pointer);
  }

  function createCaptionClickSelectionHandle(handles, pointer) {
    const orderedHandles = handles
      .map((handle) => ({ handle, rect: preferredTargetRect(handle, pointer) }))
      .filter((item) => item.rect)
      .sort((left, right) =>
        Math.abs(left.rect.top - right.rect.top) > 4
          ? left.rect.top - right.rect.top
          : left.rect.left - right.rect.left
      )
      .map((item) => item.handle);
    const reference = orderedHandles[0];
    if (
      !reference ||
      orderedHandles.some((handle) =>
        handle.token.sourceSessionId !== reference.token.sourceSessionId ||
        handle.token.segmentId !== reference.token.segmentId ||
        handle.token.segmentRevision !== reference.token.segmentRevision
      )
    ) {
      return null;
    }
    selectedCaptionHandles = orderedHandles;
    const text = normalizeSelectedText(orderedHandles.map((handle) => handle.matchedText).join(" "));
    const ordinal = ++interactionIndex;
    const matchKind = orderedHandles.length === 1 ? reference.matchKind : "selection";
    let disposed = false;
    const anchor = {
      getClientRects() {
        if (disposed) {
          return [];
        }
        return orderedHandles.flatMap((handle) => {
          try {
            return Array.from(handle.anchor?.getClientRects?.() ?? []);
          } catch {
            return [];
          }
        });
      },
      getPreferredRect(anchorPoint = pointer) {
        const rects = this.getClientRects();
        if (isFinitePoint(anchorPoint)) {
          const pointed = rects.find((rect) => pointInsideRect(anchorPoint, rect));
          if (pointed) {
            return pointed;
          }
        }
        return rects[rects.length - 1] ?? null;
      },
      isValid() {
        return !disposed && this.getClientRects().length > 0;
      }
    };
    const token = Object.freeze({
      source: "youtube-caption",
      interactionId: `${reference.token.sourceSessionId}:${reference.token.segmentId}:${reference.token.segmentRevision}:caption-click-selection:${ordinal}`,
      matchId: `caption-click-selection:${ordinal}`,
      sourceSessionId: reference.token.sourceSessionId,
      sourceGeneration: reference.token.sourceGeneration,
      segmentId: reference.token.segmentId,
      segmentRevision: reference.token.segmentRevision
    });
    const selectionHandle = {
      targetKind: "range",
      token,
      wordId: orderedHandles.length === 1 ? reference.wordId : undefined,
      canonical: normalize(text),
      matchedText: text,
      matchKind,
      contextText: String(currentCaptionFrame?.contextText ?? text).slice(0, 280),
      anchor,
      primaryElement: null,
      hitboxElements: [],
      selectedHandles: Object.freeze(orderedHandles),
      captionClickSelection: true,
      getActionPolicy() {
        return currentActionPolicy(selectionHandle);
      },
      isValid() {
        return !disposed &&
          anchor.isValid() &&
          orderedHandles.every((handle) => interactionHandleIsCurrent(handle));
      },
      dispose() {
        disposed = true;
      }
    };
    textSourceRuntime?.targets?.register?.(selectionHandle);
    return selectionHandle;
  }

  function clearCaptionClickSelection(reason) {
    const handle = captionClickSelectionHandle;
    captionClickSelectionHandle = null;
    selectedCaptionHandles = [];
    if (!handle) {
      syncCaptionTargetVisual();
      return;
    }
    if (sameInteractionHandle(activeLookupHandle, handle)) {
      closeLookupTrigger({ preserveCaptionSelection: true });
    }
    if (sameInteractionHandle(activePopupHandle, handle)) {
      closePopup({ restorePointerHold: false, preserveCaptionSelection: true });
    }
    textSourceRuntime?.targets?.invalidate?.(handle.token.interactionId, reason);
    syncCaptionTargetVisual();
  }

  function holdCaptionInteraction(handle, reason, immediate = reason !== "highlight-pointer") {
    if (!isCaptionHandle(handle) || !interactionHandleIsCurrent(handle)) {
      return false;
    }
    if (immediate && !captionPauseIntentStartedAt) {
      captionPauseIntentStartedAt = performance.now();
    }
    return Boolean(textSourceRuntime?.holdInteraction(handle.token.interactionId, reason, immediate));
  }

  function releaseCaptionInteraction(handle, reason) {
    if (!isCaptionHandle(handle)) {
      return;
    }
    textSourceRuntime?.releaseInteraction(handle.token.interactionId, reason);
  }

  function releaseCaptionInteractionReasons(handleOrInteractionId, reasons, cancelPointer = false) {
    const interactionId = typeof handleOrInteractionId === "string"
      ? handleOrInteractionId
      : isCaptionHandle(handleOrInteractionId)
        ? handleOrInteractionId.token.interactionId
        : "";
    if (!interactionId) {
      return;
    }
    if (cancelPointer) {
      textSourceRuntime?.pointerLeaveInteraction(interactionId);
    }
    for (const reason of reasons) {
      textSourceRuntime?.releaseInteraction(interactionId, reason);
    }
  }

  function transferCaptionHoldToUi(handle, target, focus = false) {
    if (!isCaptionHandle(handle)) {
      return;
    }
    const element = target instanceof Element ? target : target?.parentElement;
    if (element?.closest?.("[data-owh-popup]")) {
      holdCaptionInteraction(handle, focus ? "popup-focus" : "popup-pointer", true);
    } else if (element?.closest?.("[data-owh-quick-actions]")) {
      holdCaptionInteraction(handle, focus ? "toolbar-focus" : "toolbar-pointer", true);
    }
  }

  function installInteractionUiHolds(element, handle, kind) {
    const pointerReason = kind === "popup" ? "popup-pointer" : "toolbar-pointer";
    const focusReason = kind === "popup" ? "popup-focus" : "toolbar-focus";
    element.addEventListener("pointerenter", (event) => {
      if (!event.isTrusted) {
        return;
      }
      cancelHighlightActionsClose();
      holdCaptionInteraction(handle, pointerReason, true);
      releaseCaptionInteraction(handle, "highlight-pointer");
    });
    element.addEventListener("pointerleave", (event) => {
      if (!event.isTrusted) {
        return;
      }
      transferCaptionHoldToUi(handle, event.relatedTarget);
      releaseCaptionInteraction(handle, pointerReason);
      const related = resolveRelatedInteractionTarget(event.relatedTarget);
      if (kind === "toolbar" && !sameInteractionHandle(handle, related) && related !== "ui") {
        scheduleHighlightActionsClose();
      }
    });
    element.addEventListener("focusin", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (lastInputModality === "keyboard") {
        holdCaptionInteraction(handle, focusReason, true);
      }
    });
    element.addEventListener("focusout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      transferCaptionHoldToUi(handle, event.relatedTarget, true);
      releaseCaptionInteraction(handle, focusReason);
      const related = resolveRelatedInteractionTarget(event.relatedTarget);
      if (kind === "toolbar" && !sameInteractionHandle(handle, related) && related !== "ui") {
        scheduleHighlightActionsClose();
      }
    });
  }

  function releaseAllCaptionInteractionHolds(handleOrInteractionId) {
    releaseCaptionInteractionReasons(handleOrInteractionId, ALL_CAPTION_HOLD_REASONS, true);
  }

  function releasePopupCaptionInteractionHolds(handle) {
    releaseCaptionInteractionReasons(handle, POPUP_CAPTION_HOLD_REASONS);
  }

  function cancelCaptionInteractionState(handles = []) {
    pointerCaptionHandle = null;
    stationaryCaptionExit = null;
    const interactionIds = new Set();
    for (const handle of handles) {
      if (isCaptionHandle(handle)) {
        interactionIds.add(handle.token.interactionId);
      }
    }
    const activeInteractionId = textSourceRuntime?.snapshot?.playback?.activeInteractionId;
    if (activeInteractionId) {
      interactionIds.add(activeInteractionId);
    }
    for (const interactionId of interactionIds) {
      releaseAllCaptionInteractionHolds(interactionId);
    }
    captionClickSelectionHandle = null;
    selectedCaptionHandles = [];
    syncCaptionTargetVisual();
    captionPauseIntentStartedAt = 0;
    captionResumeStartedAt = 0;
  }

  function cancelCaptionPointerInteraction() {
    const handle = pointerCaptionHandle;
    pointerCaptionHandle = null;
    stationaryCaptionExit = null;
    pendingCaptionHoverContinuation = null;
    blockedCaptionHoverPoint = null;
    captionPauseIntentStartedAt = 0;
    if (isCaptionHandle(handle)) {
      textSourceRuntime?.pointerLeaveInteraction(handle.token.interactionId);
    }
    if (isCaptionScopedHandle(activeLookupHandle) && !activePopupElement) {
      closeLookupTrigger();
    }
    syncCaptionTargetVisual();
  }

  function cancelCaptionHoverContinuationForPointerMotion(event) {
    if (
      pendingCaptionHoverContinuation &&
      pointerPositionChanged(pendingCaptionHoverContinuation.point, event, 0)
    ) {
      pendingCaptionHoverContinuation = null;
    }
  }

  function shouldIgnoreBlockedCaptionHover(event) {
    if (!blockedCaptionHoverPoint) {
      return false;
    }
    if (pointerPositionChanged(blockedCaptionHoverPoint, event, 0)) {
      if (textSourceRuntime?.snapshot?.playback?.activeInteractionId) {
        blockedCaptionHoverPoint = { x: event.clientX, y: event.clientY };
        return true;
      }
      blockedCaptionHoverPoint = null;
      return false;
    }
    return true;
  }

  function canContinueCaptionHoverAfterInvalidation(reason) {
    return reason === "caption-mutation" ||
      reason === "caption-revision-changed" ||
      (typeof reason === "string" && reason.startsWith("rebind-"));
  }

  function captureCaptionHoverContinuation(reason) {
    if (!canContinueCaptionHoverAfterInvalidation(reason)) {
      return null;
    }
    if (pendingCaptionHoverContinuation) {
      return pendingCaptionHoverContinuation;
    }
    if (
      isCaptionHandle(pointerCaptionHandle) &&
      pointerCaptionHandle.isValid?.() &&
      isFinitePoint(lastTrustedPointer)
    ) {
      const playback = textSourceRuntime?.snapshot?.playback;
      const wasHeld = playback?.activeInteractionId === pointerCaptionHandle.token.interactionId &&
        ["HELD_OWNED", "HELD_PASSIVE", "RELEASE_PENDING", "RESUMING"].includes(playback.state);
      if (captionPauseIntentStartedAt || wasHeld) {
        return {
          point: { ...lastTrustedPointer },
          intentStartedAt: captionPauseIntentStartedAt,
          wasHeld,
          canonical: pointerCaptionHandle.canonical
        };
      }
    }
    return null;
  }

  function restoreCaptionHoverContinuation() {
    const continuation = pendingCaptionHoverContinuation;
    if (!continuation) {
      return;
    }
    pendingCaptionHoverContinuation = null;
    if (
      document.hidden ||
      !isFinitePoint(lastTrustedPointer) ||
      Math.hypot(
        continuation.point.x - lastTrustedPointer.x,
        continuation.point.y - lastTrustedPointer.y
      ) > 0
    ) {
      return;
    }
    const handle = captionHandleAtPoint(continuation.point);
    if (!isCaptionHandle(handle)) {
      return;
    }
    const sameWord = handle.canonical === continuation.canonical;
    if (continuation.wasHeld && !sameWord) {
      blockedCaptionHoverPoint = continuation.point;
      return;
    }
    const intentStartedAt = continuation.wasHeld || sameWord
      ? continuation.intentStartedAt
      : performance.now();
    const elapsedIntentMs = continuation.wasHeld
      ? CAPTION_HOVER_INTENT_MS
      : Math.max(0, performance.now() - intentStartedAt);
    captionPauseIntentStartedAt = continuation.wasHeld ? 0 : intentStartedAt;
    if (!textSourceRuntime?.pointerEnterInteraction(
      handle.token.interactionId,
      continuation.point,
      elapsedIntentMs
    )) {
      captionPauseIntentStartedAt = 0;
      return;
    }
    pointerCaptionHandle = handle;
    syncCaptionTargetVisual();
    showHighlightLookupTrigger(handle, continuation.point);
  }

  function disposeEphemeralHandle(handle, reason, preserveHandle = null) {
    const ephemeral = ["manual-page", "reserved-player-selection"].includes(handle?.token?.source) ||
      (handle?.targetKind === "range" && handle?.token?.source === "youtube-caption");
    if (!handle || handle === preserveHandle || !ephemeral) {
      return;
    }
    if (sameInteractionHandle(handle, activePopupHandle) || sameInteractionHandle(handle, activeLookupHandle)) {
      return;
    }
    textSourceRuntime?.targets?.invalidate?.(handle.token.interactionId, reason);
    if (!textSourceRuntime) {
      handle.dispose?.(reason);
    }
  }

  function closeInvalidInteractionTargets(reason) {
    const invalidLookupHandle = activeLookupHandle && !interactionHandleIsCurrent(activeLookupHandle)
      ? activeLookupHandle
      : null;
    const invalidPopupHandle = activePopupHandle && !interactionHandleIsCurrent(activePopupHandle)
      ? activePopupHandle
      : null;
    if (isCaptionHandle(invalidLookupHandle) || isCaptionHandle(invalidPopupHandle)) {
      cancelCaptionInteractionState([invalidLookupHandle, invalidPopupHandle]);
    }
    if (invalidLookupHandle) {
      closeLookupTrigger();
    }
    if (invalidPopupHandle) {
      closePopup({ restorePointerHold: false });
    }
  }

  function invalidateCaptionInteractions(reason) {
    if (!canContinueCaptionHoverAfterInvalidation(reason)) {
      blockedCaptionHoverPoint = null;
    }
    const hoverContinuation = captureCaptionHoverContinuation(reason);
    cancelCaptionInteractionState([
      activeLookupHandle,
      activePopupHandle,
      ...currentCaptionHandles
    ]);
    pendingCaptionHoverContinuation = hoverContinuation;
    if (isCaptionScopedHandle(activeLookupHandle)) {
      closeLookupTrigger();
    }
    if (isCaptionScopedHandle(activePopupHandle)) {
      closePopup({ restorePointerHold: false });
    }
    currentCaptionHandles = currentCaptionHandles.filter((handle) => handle?.isValid?.());
    if (!currentCaptionFrame) {
      captionActualHighlights = [];
    }
    syncYouTubeRuntimeDiagnostics(reason);
  }

  function repositionActiveInteractionUi() {
    if (!activeLookupTrigger && !activePopupElement) {
      return;
    }
    const toolbarRect = preferredTargetRect(activeLookupHandle);
    if (activeLookupTrigger && toolbarRect) {
      positionLookupTrigger(activeLookupTrigger, toolbarRect);
    }
    const popup = document.querySelector("[data-owh-popup]");
    const popupRect = preferredTargetRect(activePopupHandle);
    if (popup && popupRect) {
      positionPopup(popup, popupRect);
    }
  }

  function reconcileActiveInteractionPolicies(_reason) {
    if (activeLookupHandle && !validateTargetAction(activeLookupHandle, "lookup")) {
      closeLookupTrigger();
    }
    if (activePopupHandle && !validateTargetAction(activePopupHandle, "lookup")) {
      closePopup();
      return;
    }
    const quickMarkButton = activeLookupTrigger?.querySelector("[data-owh-mark-known-trigger]");
    if (quickMarkButton && !validateTargetAction(activeLookupHandle, "mark-known")) {
      quickMarkButton.previousElementSibling?.matches?.("[data-owh-quick-action-divider]") &&
        quickMarkButton.previousElementSibling.remove();
      quickMarkButton.remove();
    }
    const popup = document.querySelector("[data-owh-popup]");
    if (!popup || !activePopupHandle) {
      return;
    }
    const context = popupLearningContexts.get(popup);
    if (!context) {
      return;
    }
    popup.querySelector("[data-owh-popup-wordbook-toggle]")?.remove();
    popup.querySelector("[data-owh-final-actions]")?.remove();
    const root = popup.querySelector("[data-owh-progressive-result]") ??
      popup.querySelector("[data-owh-popup-content]") ?? popup;
    appendLearningActionButtons(root, {
      popup,
      learningActions: learningActionsFor(context.handle),
      onLearningAction: async (action, button, capability) => runLearningAction(action, {
        surface: context.surface,
        canonical: context.canonical,
        result: context.result,
        context: learningContextForHandle(context.handle),
        button,
        handle: context.handle,
        interactionOrigin: interactionOriginForHandle(context.handle),
        capability
      })
    });
  }

  function showLookupTrigger(handle, pointer) {
    if (!validateTargetAction(handle, "lookup")) {
      disposeEphemeralHandle(handle, "invalid-toolbar-target");
      return;
    }
    cancelHighlightActionsClose();
    const rect = preferredTargetRect(handle, pointer);
    if (!rect) {
      disposeEphemeralHandle(handle, "missing-toolbar-anchor");
      return;
    }
    const showMarkKnown = handle.targetKind === "element" &&
      learningActionsFor(handle).some((action) => action.action === "mark-known");
    const showMarkKnownLabel = showMarkKnown && !quickMarkKnownUsed;
    const signature = lookupTriggerSignature(handle, rect, { showMarkKnown, showMarkKnownLabel });
    if (
      activeLookupTrigger?.isConnected &&
      activeLookupTriggerSignature === signature &&
      sameInteractionHandle(activeLookupHandle, handle)
    ) {
      positionLookupTrigger(activeLookupTrigger, rect);
      return;
    }

    closeLookupTrigger();
    if (
      isCaptionHandle(handle) &&
      (handle.matchKind === "selection" || handle.captionClickSelection)
    ) {
      holdCaptionInteraction(handle, "toolbar-focus", true);
    }
    const glassWidth = showMarkKnown ? showMarkKnownLabel ? 149 : 69 : 36;
    const glassFilterId = ensureLiquidGlassFilter(glassWidth);
    const actions = document.createElement("div");
    actions.setAttribute("data-owh-quick-actions", "");
    actions.setAttribute("role", "toolbar");
    actions.setAttribute("aria-label", "Word actions");
    const glassTone = lookupSurfaceTone(handle, rect);
    actions.dataset.owhGlassTone = glassTone;
    actions.dataset.owhMarkKnownLabel = showMarkKnown
      ? showMarkKnownLabel ? "expanded" : "compact"
      : "none";
    applyLookupActionsStyle(actions, glassTone, glassFilterId, glassWidth);
    actions.append(lookupTriggerSheen(glassTone));

    const button = document.createElement("button");
    button.type = "button";
    button.replaceChildren(lookupTriggerIcon());
    button.setAttribute("data-owh-lookup-trigger", "");
    button.dataset.owhLookupKind = handle.matchKind ?? "word";
    const label = handle.matchKind === "selection" ? "Translate selection" : `Look up ${handle.matchedText}`;
    button.setAttribute("aria-label", label);
    button.title = label;
    applyLookupTriggerStyle(button);
    button.addEventListener("click", (event) => {
      if (event.detail > 1) {
        return;
      }
      const capability = issueTrustedOperationCapability(event, "lookup");
      if (!capability) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      window.clearTimeout(selectionLookupTimer);
      suppressHoverLookupUntil = performance.now() + 400;
      if (!validateTargetAction(handle, "lookup")) {
        closeLookupTrigger();
        return;
      }
      if (isCaptionHandle(handle)) {
        holdCaptionInteraction(handle, "popup-open", true);
      }
      void showPopup(handle, capability);
      closeLookupTrigger({ preserveHandle: handle });
    });
    actions.append(button);

    if (showMarkKnown) {
      const markKnownButton = document.createElement("button");
      markKnownButton.type = "button";
      markKnownButton.setAttribute("data-owh-mark-known-trigger", "");
      markKnownButton.dataset.owhState = "ready";
      const markKnownLabel = document.createElement("span");
      markKnownLabel.setAttribute("data-owh-quick-action-label", "");
      markKnownLabel.textContent = "Mark Known";
      applyQuickActionLabelStyle(markKnownLabel, showMarkKnownLabel);
      markKnownButton.replaceChildren(markKnownTriggerIcon(), markKnownLabel);
      markKnownButton.setAttribute("aria-label", `Mark ${handle.matchedText} as known`);
      markKnownButton.title = `Mark ${handle.matchedText} as known`;
      applyQuickMarkKnownStyle(markKnownButton, showMarkKnownLabel);
      markKnownButton.addEventListener("click", async (event) => {
        const capability = issueTrustedOperationCapability(event, "learning");
        if (!capability) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        rememberQuickMarkKnownUse();
        const succeeded = await runLearningAction("mark-known", {
          surface: handle.matchedText,
          canonical: handle.canonical,
          button: markKnownButton,
          quickAction: true,
          handle,
          interactionOrigin: interactionOriginForHandle(handle),
          capability
        });
        if (succeeded && activeLookupTrigger === actions) {
          closeLookupTrigger();
        }
      });
      actions.append(lookupActionDivider(glassTone), markKnownButton);
    }

    installInteractionUiHolds(actions, handle, "toolbar");
    document.documentElement.append(actions);
    if (isCaptionScopedHandle(handle)) {
      activeToolbarUnmount = textSourceRuntime?.mountToolbar(actions) ?? null;
    }
    activeLookupTrigger = actions;
    activeLookupTriggerSignature = signature;
    activeLookupHandle = handle;
    syncCaptionTargetVisual();
    positionLookupTrigger(actions, rect);
  }

  function syncCaptionTargetVisual() {
    const registry = captionHighlightRegistry();
    registry?.delete?.(CAPTION_HOVER_HIGHLIGHT_NAME);
    registry?.delete?.(CAPTION_SELECTION_HIGHLIGHT_NAME);

    const handle = [activePopupHandle, activeLookupHandle, captionClickSelectionHandle]
      .find(isCaptionScopedHandle) ?? null;
    if (!handle) {
      return;
    }
    const selectedHandles = Array.from(handle.selectedHandles ?? []);
    if (selectedHandles.length > 0) {
      setCaptionTextHighlight(registry, CAPTION_SELECTION_HIGHLIGHT_NAME, selectedHandles);
      if (
        isCaptionHandle(pointerCaptionHandle) &&
        !selectedHandles.some((selectedHandle) => sameInteractionHandle(selectedHandle, pointerCaptionHandle))
      ) {
        setCaptionTextHighlight(registry, CAPTION_HOVER_HIGHLIGHT_NAME, [pointerCaptionHandle]);
      }
      return;
    }
    setCaptionTextHighlight(
      registry,
      handle.matchKind === "selection" ? CAPTION_SELECTION_HIGHLIGHT_NAME : CAPTION_HOVER_HIGHLIGHT_NAME,
      [handle]
    );
  }

  function setCaptionTextHighlight(registry, name, handles) {
    const HighlightConstructor = globalThis.Highlight;
    if (!registry || typeof HighlightConstructor !== "function") {
      return;
    }
    const ranges = handles.flatMap((handle) =>
      Array.from(handle?.highlightRanges ?? []).filter(
        (range) => range instanceof Range && !range.collapsed
      )
    );
    if (ranges.length === 0) {
      return;
    }
    try {
      registry.set(name, new HighlightConstructor(...ranges));
    } catch {
      // Native selection remains available when the Custom Highlight API is unavailable.
    }
  }

  function captionHighlightRegistry() {
    try {
      return globalThis.CSS?.highlights ?? null;
    } catch {
      return null;
    }
  }

  function lookupTriggerSignature(handle, rect, options = {}) {
    return [
      handle.token.interactionId,
      handle.matchKind ?? "word",
      handle.matchedText,
      options.showMarkKnown ? "mark-known" : "lookup-only",
      options.showMarkKnownLabel ? "expanded" : "compact",
      Math.round(rect.left ?? 0),
      Math.round(rect.top ?? 0),
      Math.round(rect.width ?? 0),
      Math.round(rect.height ?? 0)
    ].join("|");
  }

  function lookupTriggerIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "10.5");
    circle.setAttribute("cy", "10.5");
    circle.setAttribute("r", "5.5");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", "15");
    line.setAttribute("y1", "15");
    line.setAttribute("x2", "20");
    line.setAttribute("y2", "20");
    svg.append(circle, line);
    applyLookupTriggerIconStyle(svg);
    return svg;
  }

  function markKnownTriggerIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "8.5");
    const check = document.createElementNS("http://www.w3.org/2000/svg", "path");
    check.setAttribute("d", "m8 12.5 2.6 2.5 5.5-6");
    svg.append(circle, check);
    applyLookupTriggerIconStyle(svg);
    return svg;
  }

  function cancelHighlightActionsClose() {
    window.clearTimeout(lookupTriggerCloseTimer);
    lookupTriggerCloseTimer = 0;
  }

  function scheduleHighlightActionsClose() {
    if (
      !activeLookupHandle ||
      (captionClickSelectionHandle && sameInteractionHandle(activeLookupHandle, captionClickSelectionHandle))
    ) {
      return;
    }
    cancelHighlightActionsClose();
    lookupTriggerCloseTimer = window.setTimeout(() => {
      if (
        activeLookupHandle?.hitboxElements?.some?.((element) => element.matches?.(":hover")) ||
        activeLookupTrigger?.matches(":hover")
      ) {
        return;
      }
      closeLookupTrigger();
    }, HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS);
  }

  function lookupTriggerSheen(tone) {
    const sheen = document.createElement("span");
    sheen.setAttribute("aria-hidden", "true");
    applyLookupTriggerSheenStyle(sheen, tone);
    return sheen;
  }

  function lookupActionDivider(tone) {
    const divider = document.createElement("span");
    divider.setAttribute("aria-hidden", "true");
    divider.setAttribute("data-owh-quick-action-divider", "");
    applyLookupActionDividerStyle(divider, tone);
    return divider;
  }

  function lookupSurfaceTone(handle, inputRect) {
    const rect = inputRect ?? preferredTargetRect(handle) ?? {};
    const x = Math.max(
      0,
      Math.min(window.innerWidth - 1, Number(rect.left ?? 0) + Number(rect.width ?? 0) / 2)
    );
    const y = Math.max(
      0,
      Math.min(window.innerHeight - 1, Number(rect.top ?? 0) + Number(rect.height ?? 0) / 2)
    );
    const pointTarget = document.elementFromPoint(x, y);
    let element = handle?.primaryElement?.parentElement ?? (pointTarget instanceof Element ? pointTarget : null);
    let red = 0;
    let green = 0;
    let blue = 0;
    let opacity = 0;

    while (element && opacity < 0.98) {
      const color = parseCssRgb(getComputedStyle(element).backgroundColor);
      if (color && color.alpha > 0) {
        const contribution = color.alpha * (1 - opacity);
        red += color.red * contribution;
        green += color.green * contribution;
        blue += color.blue * contribution;
        opacity += contribution;
      }
      const root = element.getRootNode();
      element = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }

    const rootColorScheme = getComputedStyle(document.documentElement).colorScheme.toLowerCase();
    const supportedSchemes = rootColorScheme.split(/\s+/);
    const supportsDark = supportedSchemes.includes("dark");
    const supportsLight = supportedSchemes.includes("light");
    const darkFallback = supportsDark && (
      !supportsLight || window.matchMedia("(prefers-color-scheme: dark)").matches
    );
    const fallback = darkFallback ? 18 : 255;
    red += fallback * (1 - opacity);
    green += fallback * (1 - opacity);
    blue += fallback * (1 - opacity);

    return relativeLuminance(red, green, blue) < 0.24 ? "dark" : "light";
  }

  function parseCssRgb(value) {
    const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
    if (channels.length < 3 || channels.some((channel) => !Number.isFinite(channel))) {
      return null;
    }
    return {
      red: channels[0],
      green: channels[1],
      blue: channels[2],
      alpha: Math.max(0, Math.min(1, channels[3] ?? 1))
    };
  }

  function relativeLuminance(red, green, blue) {
    const [r, g, b] = [red, green, blue].map((channel) => {
      const value = Math.max(0, Math.min(255, channel)) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function ensureLiquidGlassFilter(width) {
    const height = 36;
    const filterId = `${LIQUID_GLASS_FILTER_ID}_${width}`;
    if (document.getElementById(filterId)) {
      return filterId;
    }
    const mapUrl = liquidGlassDisplacementMap(width, height, {
      radius: height / 2,
      edgeDepth: 5,
      resolution: 2
    });
    if (!mapUrl) {
      return "";
    }
    installLiquidGlassFilter(filterId, width, height, mapUrl, [9.2, 8.6, 8]);
    return filterId;
  }

  function refreshPopupLiquidGlassFilter(popup) {
    const width = Math.round(popup.offsetWidth);
    const height = Math.round(popup.offsetHeight);
    if (width <= 0 || height <= 0) {
      return;
    }
    const signature = `${width}x${height}`;
    if (popup.dataset.owhGlassFilterSize === signature) {
      return;
    }
    const mapUrl = liquidGlassDisplacementMap(width, height, {
      radius: Math.min(20, width / 2, height / 2),
      edgeDepth: 8,
      resolution: 1
    });
    if (!mapUrl) {
      return;
    }
    installLiquidGlassFilter(LIQUID_GLASS_POPUP_FILTER_ID, width, height, mapUrl, [14, 13, 12]);
    popup.dataset.owhGlassFilterSize = signature;
    const backdropFilter = `blur(0.5px) url(#${LIQUID_GLASS_POPUP_FILTER_ID}) blur(5px) saturate(1.16) brightness(1.02)`;
    popup.style.setProperty("backdrop-filter", backdropFilter, "important");
    popup.style.setProperty("-webkit-backdrop-filter", backdropFilter, "important");
  }

  function installLiquidGlassFilter(filterId, width, height, mapUrl, scales) {
    document.getElementById(filterId)?.remove();
    const svg = ensureLiquidGlassSvg();
    const filter = liquidGlassSvgElement("filter", {
      id: filterId,
      x: 0,
      y: 0,
      width,
      height,
      filterUnits: "userSpaceOnUse",
      primitiveUnits: "userSpaceOnUse",
      "color-interpolation-filters": "sRGB"
    });
    const map = liquidGlassSvgElement("feImage", {
      href: mapUrl,
      x: 0,
      y: 0,
      width,
      height,
      preserveAspectRatio: "none",
      result: "owh-glass-map"
    });
    const channel = (name, scale, values) => {
      const displaced = liquidGlassSvgElement("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "owh-glass-map",
        scale,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: `owh-glass-${name}-source`
      });
      const matrix = liquidGlassSvgElement("feColorMatrix", {
        in: `owh-glass-${name}-source`,
        type: "matrix",
        values,
        result: `owh-glass-${name}`
      });
      return [displaced, matrix];
    };
    const red = channel("red", scales[0], "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0");
    const green = channel("green", scales[1], "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0");
    const blue = channel("blue", scales[2], "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0");
    const redGreen = liquidGlassSvgElement("feBlend", {
      in: "owh-glass-red",
      in2: "owh-glass-green",
      mode: "screen",
      result: "owh-glass-red-green"
    });
    const output = liquidGlassSvgElement("feBlend", {
      in: "owh-glass-red-green",
      in2: "owh-glass-blue",
      mode: "screen"
    });

    filter.append(map, ...red, ...green, ...blue, redGreen, output);
    svg.querySelector("defs")?.append(filter);
  }

  function ensureLiquidGlassSvg() {
    let svg = document.getElementById(LIQUID_GLASS_SVG_ID);
    if (svg) {
      return svg;
    }
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.id = LIQUID_GLASS_SVG_ID;
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.style.setProperty("position", "fixed", "important");
    svg.style.setProperty("width", "0", "important");
    svg.style.setProperty("height", "0", "important");
    svg.style.setProperty("overflow", "hidden", "important");
    svg.style.setProperty("pointer-events", "none", "important");
    svg.append(document.createElementNS("http://www.w3.org/2000/svg", "defs"));
    document.documentElement.append(svg);
    return svg;
  }

  function liquidGlassSvgElement(name, attributes = {}) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) {
      node.setAttribute(key, String(value));
    }
    return node;
  }

  function liquidGlassDisplacementMap(width, height, options = {}) {
    const resolution = options.resolution ?? 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * resolution;
    canvas.height = height * resolution;
    const context = canvas.getContext("2d");
    if (!context) {
      return "";
    }

    const pixels = context.createImageData(canvas.width, canvas.height);
    const radius = Math.max(1, Math.min(options.radius ?? height / 2, width / 2, height / 2));
    const edgeDepth = Math.max(1, Math.min(options.edgeDepth ?? 5, radius));
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    for (let pixelY = 0; pixelY < canvas.height; pixelY += 1) {
      const y = (pixelY + 0.5) / resolution;
      for (let pixelX = 0; pixelX < canvas.width; pixelX += 1) {
        const x = (pixelX + 0.5) / resolution;
        const relativeX = x - halfWidth;
        const relativeY = y - halfHeight;
        const quadrantX = Math.abs(relativeX) - (halfWidth - radius);
        const quadrantY = Math.abs(relativeY) - (halfHeight - radius);
        const outsideX = Math.max(quadrantX, 0);
        const outsideY = Math.max(quadrantY, 0);
        const signedDistance = Math.hypot(outsideX, outsideY) + Math.min(Math.max(quadrantX, quadrantY), 0) - radius;
        const distanceFromEdge = -signedDistance;
        let normalX;
        let normalY;
        if (quadrantX > 0 && quadrantY > 0) {
          const length = Math.hypot(quadrantX, quadrantY) || 1;
          normalX = Math.sign(relativeX) * quadrantX / length;
          normalY = Math.sign(relativeY) * quadrantY / length;
        } else if (quadrantX > quadrantY) {
          normalX = Math.sign(relativeX) || 1;
          normalY = 0;
        } else {
          normalX = 0;
          normalY = Math.sign(relativeY) || 1;
        }

        const offset = (pixelY * canvas.width + pixelX) * 4;
        let red = 128;
        let green = 128;
        if (distanceFromEdge >= 0 && distanceFromEdge < edgeDepth) {
          const edgeFade = Math.min(1, distanceFromEdge / 0.75);
          const depthRatio = distanceFromEdge / edgeDepth;
          const refraction = edgeFade * (1 - depthRatio) ** 0.7;
          red += -normalX * refraction * 127;
          green += -normalY * refraction * 127;
        }
        pixels.data[offset] = Math.max(0, Math.min(255, Math.round(red)));
        pixels.data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
        pixels.data[offset + 2] = 128;
        pixels.data[offset + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png");
  }

  async function showManualLookupPopup(handle, capability) {
    return showPopup(handle, capability);
  }

  async function showPopup(handle, capability) {
    if (!consumeTrustedOperationCapability(capability, "lookup")) {
      return;
    }
    if (!validateTargetAction(handle, "lookup")) {
      disposeEphemeralHandle(handle, "invalid-popup-target");
      return;
    }
    if (activePopupHandle && !sameInteractionHandle(activePopupHandle, handle)) {
      closePopup({ restorePointerHold: false });
    }
    const requestId = latestPopupRequestId + 1;
    latestPopupRequestId = requestId;
    activePopupHandle = handle;
    syncCaptionTargetVisual();
    if (isCaptionHandle(handle)) {
      holdCaptionInteraction(handle, "popup-open", true);
    }
    const initialRect = preferredTargetRect(handle);
    if (!initialRect) {
      closePopup();
      return;
    }
    const popup = getPopup(handle, initialRect);
    mountPopupForHandle(popup, handle);
    popup.dataset.owhPlacement = isCaptionScopedHandle(handle) ? "above" : "auto";
    popup.dataset.state = "loading";
    popup.dataset.providerState = "loading";
    popup.dataset.contextState = "loading";
    popup.dataset.streamUpdates = "0";
    const surface = handle.matchedText;
    const canonical = normalize(handle.canonical ?? surface);
    const learningContext = {
      handle,
      surface,
      canonical,
      result: { word: surface }
    };
    popupLearningContexts.set(popup, learningContext);
    const learningActionOptions = {
      popup,
      learningActions: learningActionsFor(handle),
      onLearningAction: async (action, button, learningCapability) => {
        await runLearningAction(action, {
          surface,
          canonical,
          result: learningContext.result,
          context: learningContextForHandle(handle),
          button,
          handle,
          interactionOrigin: interactionOriginForHandle(handle),
          capability: learningCapability
        });
      }
    };
    const progressRoot = lookupProgressNode();
    popup.replaceChildren(progressRoot);
    if (learningActionOptions.learningActions.some((action) => isPopupWordbookAction(action.action))) {
      appendLearningActionButtons(progressRoot, learningActionOptions);
    }
    positionPopup(popup, initialRect);

    const lookupStartedAt = performance.now();
    const identity = Object.freeze({
      transportRequestId: `lookup-${Date.now().toString(36)}-${(++transportRequestIndex).toString(36)}`,
      lookupToken: Object.freeze({
        popupGeneration: requestId,
        target: handle.token
      })
    });
    const response = await lookupMessage({
      word: handle.matchedText,
      canonical,
      context: lookupContextForHandle(handle),
      lookupKind: handle.matchKind ?? "word"
    }, identity, handle, (update) => {
      handleLookupProgress({
        requestId,
        identity,
        handle,
        popup,
        update,
        rect: () => preferredTargetRect(handle)
      });
    });
    cancelScheduledContextProgress(requestId);
    hoverLookupDurations.push(performance.now() - lookupStartedAt);
    diagnostics.timing.hoverLookupP95Ms = percentile(hoverLookupDurations, 95);

    if (!lookupWriteIsCurrent(identity, handle, popup)) {
      dropStaleLookupMessage();
      return;
    }

    const renderStartedAt = performance.now();
    popup.dataset.cacheHit = String(Boolean(response.cacheHit));
    if (!response.ok) {
      popup.dataset.state = String(response.status ?? "error");
      const wordbookToggle = popup.querySelector("[data-owh-popup-wordbook-toggle]");
      popup.replaceChildren(errorNode(response, (retryCapability) => {
        if (validateTargetAction(handle, "lookup", identity.lookupToken.target)) {
          void showPopup(handle, retryCapability);
        }
      }));
      if (wordbookToggle) {
        placePopupWordbookToggle(popup, wordbookToggle);
      }
      const rect = preferredTargetRect(handle);
      if (rect) {
        positionPopup(popup, rect);
      }
      popupRenderDurations.push(performance.now() - renderStartedAt);
      diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
      refreshDiagnostics();
      writeDiagnostics();
      return;
    }

    popup.dataset.state = "success";
    learningContext.result = response.result;
    completeLookupPopup(popup, response.result, learningActionOptions);
    const rect = preferredTargetRect(handle);
    if (rect) {
      positionPopup(popup, rect);
    }
    popupRenderDurations.push(performance.now() - renderStartedAt);
    diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
  }

  function learningActionsFor(handle) {
    const policy = handle?.getActionPolicy?.() ?? {};
    if (policy.allowMarkLearning) {
      return [{ action: "mark-learning", label: "Mark Learning" }];
    }
    if (policy.allowMarkKnown) {
      return [{ action: "mark-known", label: "Mark Known" }];
    }
    if (policy.allowAddLearning) {
      return [{
        action: "add-learning",
        label: isLumoraWordbook() ? "Add to Learning" : "Add to unknown words"
      }];
    }
    return [];
  }

  function lookupContextForHandle(handle) {
    if (!runtimeConfigState.sendContext) {
      return "";
    }
    return String(handle?.contextText ?? "").slice(0, 280);
  }

  function learningContextForHandle(handle) {
    return handle?.getActionPolicy?.().allowCaptionContextForLearning
      ? lookupContextForHandle(handle)
      : "";
  }

  function lookupProgressNode() {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-owh-progressive-result", "");
    wrapper.setAttribute("aria-live", "polite");
    applyPopupContentStyle(wrapper);
    wrapper.append(
      lookupProgressSlot("context", "AI Context", "Loading context explanation…"),
      lookupProgressSlot("providers", "Dictionary", "Loading dictionary…")
    );
    return wrapper;
  }

  function lookupProgressSlot(kind, titleText, loadingText) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-lookup-slot", kind);
    section.dataset.state = "loading";
    const title = document.createElement("strong");
    title.setAttribute("data-owh-slot-title", "");
    title.textContent = titleText;
    const body = document.createElement("div");
    body.setAttribute("data-owh-slot-body", "");
    body.style.setProperty("display", "grid", "important");
    body.style.setProperty("gap", "6px", "important");
    const loading = document.createElement("p");
    loading.setAttribute("data-owh-slot-loading", "");
    loading.textContent = loadingText;
    body.append(loading);
    section.append(title, body);
    applyLookupProgressSlotStyle(section);
    return section;
  }

  function applyLookupProgressSlotStyle(section) {
    applyPopupSectionStyle(section);
    section.style.setProperty("position", "relative", "important");
    section.style.setProperty("padding", "0", "important");
    section.style.setProperty("border", "0", "important");
    section.style.setProperty("border-radius", "0", "important");
    section.style.setProperty("background", "transparent", "important");
    section.style.setProperty("box-shadow", "none", "important");
  }

  function handleLookupProgress(progress) {
    if (
      !lookupWriteIsCurrent(progress.identity, progress.handle, progress.popup) ||
      !lookupEnvelopeIsCurrent(progress.update.envelope, progress.identity, progress.handle)
    ) {
      dropStaleLookupMessage();
      return;
    }
    const rect = progress.rect();
    if (!rect) {
      closePopup();
      return;
    }
    if (progress.update.kind === "start") {
      applyLookupPlan(progress.popup, progress.update.plan);
      positionPopup(progress.popup, rect);
      return;
    }
    if (progress.update.kind === "provider") {
      renderProviderLookupResult(progress.popup, progress.update.providerResult);
      positionPopup(progress.popup, rect);
      return;
    }
    if (progress.update.kind === "context-result") {
      renderContextLookupResult(progress.requestId, progress.popup, progress.update.response);
      positionPopup(progress.popup, rect);
      return;
    }
    if (progress.update.kind === "context-progress") {
      queueContextExplanationProgress({
        requestId: progress.requestId,
        identity: progress.identity,
        handle: progress.handle,
        popup: progress.popup,
        contextExplanation: progress.update.contextExplanation,
        rect: progress.rect
      });
    }
  }

  function applyLookupPlan(popup, plan) {
    const dictionaryProviderIds = arrayOfStrings(plan.dictionaryProviderIds);
    const translationProviderIds = arrayOfStrings(plan.translationProviderIds);
    const providerCount = dictionaryProviderIds.length + translationProviderIds.length;
    const providerSlot = popup.querySelector("[data-owh-lookup-slot='providers']");
    if (providerSlot) {
      providerSlot.dataset.expected = String(providerCount);
      providerSlot.dataset.completed = "0";
      providerSlot.dataset.succeeded = "0";
      if (providerCount === 0) {
        hideLookupProgressSlot(providerSlot);
        popup.dataset.providerState = "skipped";
      } else {
        const title = providerSlot.querySelector("[data-owh-slot-title]");
        if (title) {
          title.textContent =
            dictionaryProviderIds.length > 0 && translationProviderIds.length > 0
              ? "Dictionary & Translation"
              : translationProviderIds.length > 0
                ? "Translation"
                : "Dictionary";
        }
        const loading = providerSlot.querySelector("[data-owh-slot-loading]");
        if (loading) {
          loading.textContent =
            translationProviderIds.length > 0 && dictionaryProviderIds.length === 0
              ? "Loading translation…"
              : "Loading dictionary…";
        }
      }
    }

    const contextSlot = popup.querySelector("[data-owh-lookup-slot='context']");
    if (contextSlot && !plan.includeContextExplanation) {
      hideLookupProgressSlot(contextSlot);
      popup.dataset.contextState = "skipped";
    }
    updatePopupProgressState(popup);
  }

  function hideLookupProgressSlot(slot) {
    slot.dataset.state = "skipped";
    slot.setAttribute("aria-hidden", "true");
    slot.style.setProperty("display", "none", "important");
  }

  function renderProviderLookupResult(popup, providerResult) {
    const slot = popup.querySelector("[data-owh-lookup-slot='providers']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    body.querySelector("[data-owh-slot-loading]")?.remove();

    const response = providerResult.response ?? {};
    if (response.ok && response.result) {
      const learningContext = popupLearningContexts.get(popup);
      if (learningContext) {
        learningContext.result = response.result;
      }
      const node = singleProviderResultNode(response.result, {
        providerId: providerResult.providerId
      });
      node.setAttribute("data-owh-provider-result", providerResult.providerId ?? "provider");
      body.insertBefore(node, body.querySelector("[data-owh-provider-errors]"));
      slot.dataset.succeeded = String(Number(slot.dataset.succeeded ?? 0) + 1);
    } else {
      const issue = providerErrorsNode([
        {
          source: providerResult.providerId ?? "provider",
          status: response.status,
          message: response.error ?? "Provider lookup failed."
        }
      ]);
      issue.setAttribute("data-owh-progress-error", "");
      body.append(issue);
    }
    syncProviderDictionaryAccordion(body);
    syncRichDictionarySlotHeading(slot);

    const completed = Number(slot.dataset.completed ?? 0) + 1;
    const expected = Math.max(1, Number(slot.dataset.expected ?? 1));
    slot.dataset.completed = String(completed);
    const state =
      completed < expected ? "partial" : Number(slot.dataset.succeeded ?? 0) > 0 ? "success" : "error";
    slot.dataset.state = state;
    popup.dataset.providerState = state;
    updatePopupProgressState(popup);
  }

  function renderContextLookupResult(requestId, popup, response) {
    cancelScheduledContextProgress(requestId);
    const slot = popup.querySelector("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    if (response.ok && response.result) {
      body.replaceChildren(
        contextExplanationNode(response.result, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      slot.dataset.state = "success";
      popup.dataset.contextState = "success";
    } else if (response.partialResult) {
      body.replaceChildren(
        contextExplanationNode({
          ...response.partialResult,
          incomplete: true,
          errorStatus: response.status,
          errorMessage: response.error ?? "Context explanation did not finish."
        }, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      slot.dataset.state = "partial";
      popup.dataset.contextState = "partial";
    } else {
      const issue = providerErrorsNode([
        {
          source: "AI context",
          status: response.status,
          message: response.error ?? "Context explanation failed."
        }
      ]);
      issue.setAttribute("data-owh-progress-error", "");
      body.replaceChildren(issue);
      slot.dataset.state = "error";
      popup.dataset.contextState = "error";
    }
    updatePopupProgressState(popup);
  }

  function completeLookupPopup(popup, result, options = {}) {
    const popupOptions = { ...options, popup };
    const root = popup.querySelector("[data-owh-progressive-result]");
    if (!root) {
      popup.replaceChildren(resultNode(result, popupOptions));
      popup.dataset.state = "success";
      return;
    }

    completeProviderLookupSlot(popup, result);
    completeContextLookupSlot(popup, result);

    if (
      Array.isArray(result.errors) &&
      result.errors.length > 0 &&
      !root.querySelector("[data-owh-progress-error]") &&
      !root.querySelector("[data-owh-final-errors]")
    ) {
      const issues = providerErrorsNode(result.errors);
      issues.setAttribute("data-owh-final-errors", "");
      const providerBody = popup.querySelector("[data-owh-lookup-slot='providers'] [data-owh-slot-body]");
      (providerBody ?? root).append(issues);
    }

    appendLearningActionButtons(root, popupOptions);
    const hasCompletedProvider =
      Array.isArray(result.providerResults) && result.providerResults.length > 0;
    popup.dataset.state = result.contextExplanation?.incomplete && !hasCompletedProvider ? "partial" : "success";
  }

  function appendLearningActionButtons(root, options = {}) {
    const actions = Array.isArray(options.learningActions) ? options.learningActions : [];
    if (actions.length === 0) {
      return;
    }
    const popup = options.popup ?? root.closest("[data-owh-popup]");
    let row = root.querySelector("[data-owh-final-actions]");
    const rowAlreadyRendered = Boolean(row);
    for (const action of actions) {
      const popupWordbookAction = Boolean(popup && isPopupWordbookAction(action.action));
      const existingToggle = popupWordbookAction
        ? popup.querySelector("[data-owh-popup-wordbook-toggle]")
        : null;
      if (existingToggle) {
        continue;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.owhLearningAction = action.action;
      button.addEventListener("click", (event) => {
        const capability = issueTrustedOperationCapability(event, "learning");
        if (!capability) {
          return;
        }
        const currentAction = button.dataset.owhLearningAction;
        if (currentAction) {
          void options.onLearningAction?.(currentAction, button, capability);
        }
      });
      if (popupWordbookAction) {
        applyPopupWordbookToggleStyle(button);
        setPopupWordbookToggleState(button, action.action);
        placePopupWordbookToggle(popup, button);
        continue;
      }
      if (rowAlreadyRendered) {
        continue;
      }
      if (!row) {
        row = document.createElement("div");
        row.setAttribute("data-owh-final-actions", "");
        row.style.setProperty("margin-top", "2px", "important");
        row.style.setProperty("display", "flex", "important");
        row.style.setProperty("flex-wrap", "wrap", "important");
        row.style.setProperty("gap", "6px", "important");
      }
      button.textContent = action.label;
      applyButtonStyle(button);
      row.append(button);
    }
    if (row && !row.isConnected) {
      root.append(row);
    }
  }

  function lookupWriteIsCurrent(identity, handle, popup) {
    return Boolean(
      popup?.isConnected &&
      popup === document.querySelector("[data-owh-popup]") &&
      sameInteractionHandle(activePopupHandle, handle) &&
      activeLookupIdentity?.transportRequestId === identity?.transportRequestId &&
      lookupTokensEqual(activeLookupIdentity?.lookupToken, identity?.lookupToken) &&
      identity?.lookupToken?.popupGeneration === latestPopupRequestId &&
      interactionHandleIsCurrent(handle, identity?.lookupToken?.target)
    );
  }

  function isPopupWordbookAction(action) {
    return action === "mark-known" || action === "mark-learning" || (action === "add-learning" && isLumoraWordbook());
  }

  function setPopupWordbookToggleState(button, action) {
    const added = action === "mark-known";
    const label = added ? "Remove from wordbook" : "Add to wordbook";
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.dataset.owhState = "ready";
    button.setAttribute("aria-pressed", String(added));
    button.setAttribute("aria-label", label);
    button.title = label;
    button.style.setProperty(
      "color",
      added ? "var(--owh-popup-accent)" : "var(--owh-popup-muted)",
      "important"
    );
    button.replaceChildren(popupWordbookToggleIcon(added ? "added" : "add"));
  }

  function setPopupWordbookTogglePending(button) {
    const removing = button.dataset.owhLearningAction === "mark-known";
    const label = removing ? "Removing from wordbook" : "Adding to wordbook";
    button.disabled = true;
    button.dataset.owhState = "saving";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.replaceChildren(popupWordbookToggleIcon("saving"));
  }

  function promotePopupWordbookToggle(button, action) {
    const popup = button.closest("[data-owh-popup]");
    if (!popup) {
      return false;
    }
    const row = button.closest("[data-owh-final-actions]");
    popup.querySelector("[data-owh-popup-wordbook-toggle]")?.remove();
    button.removeAttribute("data-owh-popup-action");
    applyPopupWordbookToggleStyle(button);
    setPopupWordbookToggleState(button, action);
    placePopupWordbookToggle(popup, button);
    if (row && row.querySelector("button") === null) {
      row.remove();
    }
    return true;
  }

  function nodeInsideReservedPlayer(node) {
    const player = scanGuard.player;
    if (!player || !node) {
      return false;
    }
    try {
      return node === player || player.contains(node);
    } catch {
      return false;
    }
  }

  function placePopupWordbookToggle(popup, button) {
    popup.append(button);
  }

  function popupWordbookToggleIcon(state) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("data-owh-wordbook-icon", state);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
      "d",
      state === "saving"
        ? "M19.4 8.5A8 8 0 1 0 20 12"
        : state === "added"
          ? "m5.5 12.5 4 4 9-10"
          : "M12 5v14M5 12h14"
    );
    svg.append(path);
    applyPopupWordbookToggleIconStyle(svg);
    return svg;
  }

  function completeProviderLookupSlot(popup, result) {
    const slot = popup.querySelector("[data-owh-lookup-slot='providers']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    const providerResults = Array.isArray(result.providerResults) ? result.providerResults : [];
    const hasDirectResult =
      providerResults.length === 0 &&
      (Boolean(result.phonetic) ||
        (Array.isArray(result.definitions) && result.definitions.length > 0) ||
        (Array.isArray(result.translations) && result.translations.length > 0));
    const resultsToRender = providerResults.length > 0 ? providerResults : hasDirectResult ? [result] : [];

    if (resultsToRender.length === 0 && slot.dataset.expected === "0") {
      hideLookupProgressSlot(slot);
      popup.dataset.providerState = "skipped";
      return;
    }
    showLookupProgressSlot(slot);
    if (!body.querySelector("[data-owh-provider-result]") && resultsToRender.length > 0) {
      body.replaceChildren();
      for (const providerResult of resultsToRender) {
        const node = singleProviderResultNode(providerResult);
        node.setAttribute(
          "data-owh-provider-result",
          providerResult.providerId ?? providerResult.source ?? "provider"
        );
        body.append(node);
      }
    }

    if (resultsToRender.length > 0 || body.querySelector("[data-owh-provider-result]")) {
      slot.dataset.state = "success";
      popup.dataset.providerState = "success";
    } else if (slot.dataset.state === "loading") {
      const message = document.createElement("p");
      message.textContent = "No dictionary or translation result returned.";
      body.replaceChildren(message);
      slot.dataset.state = "error";
      popup.dataset.providerState = "error";
    }
    syncProviderDictionaryAccordion(body);
    syncRichDictionarySlotHeading(slot);
  }

  function syncRichDictionarySlotHeading(slot) {
    const title = slot.querySelector("[data-owh-slot-title]");
    if (!title) {
      return;
    }
    const hidden = Boolean(slot.querySelector("[data-owh-rich-dictionary]"));
    title.hidden = hidden;
    title.setAttribute("aria-hidden", String(hidden));
    title.style.setProperty("display", hidden ? "none" : "flex", "important");
  }

  function completeContextLookupSlot(popup, result) {
    const slot = popup.querySelector("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    if (result.contextExplanation?.text) {
      showLookupProgressSlot(slot);
      body.replaceChildren(
        contextExplanationNode(result.contextExplanation, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      const state = result.contextExplanation.incomplete ? "partial" : "success";
      slot.dataset.state = state;
      popup.dataset.contextState = state;
      return;
    }
    if (slot.dataset.state === "loading") {
      hideLookupProgressSlot(slot);
      popup.dataset.contextState = "skipped";
    }
  }

  function showLookupProgressSlot(slot) {
    slot.removeAttribute("aria-hidden");
    applyLookupProgressSlotStyle(slot);
  }

  function updatePopupProgressState(popup) {
    const providerState = popup.dataset.providerState;
    const contextState = popup.dataset.contextState;
    if (contextState === "streaming") {
      popup.dataset.state = "streaming";
      return;
    }
    if ([providerState, contextState].some((state) => ["partial", "success", "error"].includes(state))) {
      popup.dataset.state = "partial";
      return;
    }
    popup.dataset.state = "loading";
  }

  function queueContextExplanationProgress(update) {
    if (!lookupWriteIsCurrent(update.identity, update.handle, update.popup)) {
      dropStaleLookupMessage();
      return;
    }
    pendingContextProgress = update;
    if (contextProgressFrame) {
      return;
    }
    contextProgressFrame = window.requestAnimationFrame(() => {
      contextProgressFrame = 0;
      const nextUpdate = pendingContextProgress;
      pendingContextProgress = null;
      if (
        !nextUpdate ||
        !lookupWriteIsCurrent(nextUpdate.identity, nextUpdate.handle, nextUpdate.popup)
      ) {
        if (nextUpdate) {
          dropStaleLookupMessage();
        }
        return;
      }
      renderContextExplanationProgress(nextUpdate);
    });
  }

  function cancelScheduledContextProgress(requestId) {
    if (requestId !== undefined && pendingContextProgress?.requestId !== requestId) {
      return;
    }
    if (contextProgressFrame) {
      window.cancelAnimationFrame(contextProgressFrame);
      contextProgressFrame = 0;
    }
    pendingContextProgress = null;
  }

  function renderContextExplanationProgress(update) {
    if (!lookupWriteIsCurrent(update.identity, update.handle, update.popup)) {
      dropStaleLookupMessage();
      return;
    }
    const slot = update.popup.querySelector("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    body.replaceChildren(
      contextExplanationNode(update.contextExplanation, {
        streaming: true,
        showTitle: false,
        expandedStageIds: expandedContextStageIds(body)
      })
    );
    slot.dataset.state = "streaming";
    update.popup.dataset.contextState = "streaming";
    update.popup.dataset.streamUpdates = String(Number(update.popup.dataset.streamUpdates ?? 0) + 1);
    updatePopupProgressState(update.popup);
    const rect = update.rect();
    if (rect) {
      positionPopup(update.popup, rect);
    }
  }

  function getPopup(handle, rect) {
    let popup = document.querySelector("[data-owh-popup]");
    if (!popup) {
      popup = document.createElement("div");
      popup.setAttribute("data-owh-popup", "");
      popup.className = "owh-popup";
      document.documentElement.append(popup);
    }
    installPopupInteractionHolds(popup);
    const tone = handle ? lookupSurfaceTone(handle, rect) : "light";
    popup.dataset.owhGlassTone = tone;
    applyPopupStyle(popup, tone);
    return popup;
  }

  function installPopupInteractionHolds(popup) {
    if (popupInteractionHoldRoots.has(popup)) {
      return;
    }
    popupInteractionHoldRoots.add(popup);
    popup.addEventListener("pointerenter", (event) => {
      if (!event.isTrusted) {
        return;
      }
      holdCaptionInteraction(activePopupHandle, "popup-pointer", true);
    });
    popup.addEventListener("pointerleave", (event) => {
      if (!event.isTrusted) {
        return;
      }
      transferCaptionHoldToUi(activePopupHandle, event.relatedTarget);
      releaseCaptionInteraction(activePopupHandle, "popup-pointer");
    });
    popup.addEventListener("focusin", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (lastInputModality === "keyboard") {
        holdCaptionInteraction(activePopupHandle, "popup-focus", true);
      }
    });
    popup.addEventListener("focusout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      transferCaptionHoldToUi(activePopupHandle, event.relatedTarget, true);
      releaseCaptionInteraction(activePopupHandle, "popup-focus");
    });
  }

  function mountPopupForHandle(popup, handle) {
    activePopupUnmount?.();
    activePopupUnmount = null;
    activePopupElement = popup;
    if (isCaptionScopedHandle(handle)) {
      activePopupUnmount = textSourceRuntime?.mountPopup(popup) ?? null;
      return;
    }
    popup.removeAttribute("data-owh-caption-portal-child");
    if (popup.parentNode !== document.documentElement) {
      document.documentElement.append(popup);
    }
  }

  function closePopupIfTargetDetached() {
    if (activePopupHandle && !interactionHandleIsCurrent(activePopupHandle)) {
      if (isCaptionHandle(activePopupHandle)) {
        cancelCaptionInteractionState([activePopupHandle]);
      }
      closePopup({ restorePointerHold: false });
    }
  }

  function closePopup(options = {}) {
    const handle = activePopupHandle;
    const popup = activePopupElement ?? document.querySelector("[data-owh-popup]");
    latestPopupRequestId += 1;
    cancelActiveLookup();
    if (options.resumePlaybackImmediately === true && isCaptionHandle(handle)) {
      textSourceRuntime?.releasePlaybackInteractionImmediately?.(
        handle.token.interactionId,
        "popup-outside-dismiss"
      );
    }
    if (options.restorePointerHold !== false && pointerIsInsideCaptionHandle(handle)) {
      holdCaptionInteraction(handle, "highlight-pointer", false);
    }
    releasePopupCaptionInteractionHolds(handle);
    activePopupHandle = null;
    activePopupElement = null;
    if (
      handle === captionClickSelectionHandle &&
      options.preserveCaptionSelection !== true
    ) {
      captionClickSelectionHandle = null;
      selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    activePopupUnmount?.();
    activePopupUnmount = null;
    if (popup) {
      suppressHoverLookupUntil = Math.max(
        suppressHoverLookupUntil,
        performance.now() + SELECTION_LOOKUP_DEBOUNCE_MS
      );
      popupLearningContexts.delete(popup);
      popup.remove();
    }
    disposeEphemeralHandle(handle, "popup-closed");
  }

  function pointerIsInsideCaptionHandle(handle) {
    if (!isCaptionHandle(handle) || !lastTrustedPointer || !interactionHandleIsCurrent(handle)) {
      return false;
    }
    try {
      return Array.from(handle.anchor?.getClientRects?.() ?? []).some((rect) =>
        pointInsideRect(lastTrustedPointer, rect)
      );
    } catch {
      return false;
    }
  }

  function closeLookupTrigger(options = {}) {
    const handle = activeLookupHandle;
    const preserveCaptionSelection = options.preserveCaptionSelection === true ||
      options.preserveHandle === handle ||
      sameInteractionHandle(activePopupHandle, handle);
    cancelHighlightActionsClose();
    releaseCaptionInteraction(handle, "toolbar-pointer");
    releaseCaptionInteraction(handle, "toolbar-focus");
    activeToolbarUnmount?.();
    activeToolbarUnmount = null;
    activeLookupTrigger?.remove();
    activeLookupTrigger = null;
    activeLookupTriggerSignature = "";
    activeLookupHandle = null;
    if (handle === captionClickSelectionHandle && !preserveCaptionSelection) {
      captionClickSelectionHandle = null;
      selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    disposeEphemeralHandle(handle, "toolbar-closed", options.preserveHandle ?? null);
  }

  function disableHighlightingForCurrentPage(options = {}) {
    highlightingDisabled = true;
    if (!options.preserveRuntimeConfig) {
      applyRuntimeConfiguration({
        ...runtimeConfigState,
        initialized: true,
        siteEnabled: false
      }, "site-disabled");
    }
    pendingLearningMutations.clear();
    applyWordbookEntries({ words: [], phrases: [], revision: null }, {
      opaqueWordbookKey,
      reason: "remote-refresh",
      force: true
    });
    pendingMutationRoots.clear();
    forceDocumentRescanPending = false;
    window.clearTimeout(mutationTimer);
    closeLookupTrigger();
    closePopup();
    unwrapHighlights();
    if (!diagnosticsEnabled) {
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

  async function runLearningAction(action, input) {
    if (!consumeTrustedOperationCapability(input.capability, "learning")) {
      return false;
    }
    const handle = input.handle;
    const expectedToken = handle?.token;
    if (!validateTargetAction(handle, action, expectedToken)) {
      return false;
    }
    const interactionOrigin = input.interactionOrigin ?? interactionOriginForHandle(handle);
    if (action === "add-learning") {
      return addLookupResultToUnknown(
        input.surface,
        input.result,
        input.button,
        input.context,
        interactionOrigin,
        handle
      );
    }
    if (action === "mark-known") {
      return markWordKnown(input.surface, input.canonical, input.button, {
        quickAction: Boolean(input.quickAction),
        interactionOrigin,
        handle
      });
    }
    if (action === "mark-learning") {
      return markWordLearning(input.surface, input.canonical, input.button, {
        interactionOrigin,
        handle
      });
    }
  }

  async function addLookupResultToUnknown(
    surface,
    result,
    button,
    context = "",
    interactionOrigin = "manual-page",
    handle = null
  ) {
    const operationId = nextLearningOperationId();
    const requestedCanonical = normalize(
      handle?.matchKind === "selection" ? surface : result.word ?? surface
    );
    const requestedKind = requestedCanonical.includes(" ") ? "phrase" : "word";
    logLearningEvent("add:start", {
      operationId,
      canonical: requestedCanonical,
      currentRevision: diagnostics.revision,
      wordbookSource,
      highlightingDisabled
    });
    const popupToggle = button.hasAttribute("data-owh-popup-wordbook-toggle");
    const previousAction = button.dataset.owhLearningAction ?? "add-learning";
    const previousLabel = button.textContent;
    if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = "Adding...";
    }
    const response = await sendMessage({
      type: "OWH_ADD_UNKNOWN_WORD",
      word: surface,
      canonical: requestedCanonical,
      definition: result,
      context,
      contextSentence: context,
      pageUrl: location.href,
      pageTitle: document.title,
      sourceId: location.href,
      sourceTitle: document.title,
      operationId,
      interactionOrigin
    });

    logLearningEvent("add:response", {
      operationId,
      ok: Boolean(response?.ok),
      mode: response?.mode ?? null,
      status: response?.status ?? response?.category ?? null,
      responseRevision: response?.revision ?? null,
      stale: Boolean(response?.stale),
      refreshError: response?.refreshError ?? null,
      hasWordbook: Boolean(response?.wordbook)
    });

    if (!response.ok) {
      if (!canUpdateLearningUi(handle, button)) {
        return false;
      }
      if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.disabled = false;
        button.textContent = previousLabel ? `Retry ${previousLabel}` : "Retry add";
      }
      button.title = response.error ?? "Unable to add this word to learning.";
      return;
    }

    if (response.mode === "lumoralingo") {
      wordbookSource = "lumoralingo";
      const siteHighlightingEnabled = await enableSiteHighlightingForLearning(operationId);
      const entry = response.entry ?? {
        id: `unfamiliar:${requestedKind}:${requestedCanonical}`,
        surface: surface || requestedCanonical,
        canonical: requestedCanonical,
        variants: [surface, requestedCanonical].filter(Boolean),
        source: "unfamiliar",
        kind: requestedKind
      };
      const canonical = normalize(entry.canonical ?? result.word ?? surface);
      pendingLearningMutations.set(canonical, {
        state: "learning",
        entry,
        operationId,
        opaqueWordbookKey
      });
      if (response.wordbook && !response.stale && !response.refreshError) {
        await applyHighlightStateUpdate({
          source: "lumoralingo",
          wordbook: response.wordbook,
          operationId,
          opaqueWordbookKey: response.opaqueWordbookKey
        });
      }
      addVocabularyEntry(entry, operationId);
      await rescanForCanonical(canonical);
      if (canUpdateLearningUi(handle, button)) {
        setLearningActionButton(button, "mark-known", "Mark Known");
      }
      if (response.refreshError && button.isConnected) {
        button.title = response.refreshError;
      }
      const finalHighlightCount = highlightCountForCanonical(canonical);
      const completionDetails = {
        operationId,
        canonical,
        revision: diagnostics.revision,
        matcherHasCanonical: vocabulary.has(canonical) || highlightMatcher.phrases.has(canonical),
        highlightCount: finalHighlightCount,
        pendingSnapshotConfirmation: pendingLearningMutations.has(canonical),
        highlightingDisabled,
        siteHighlightingEnabled
      };
      logLearningEvent("add:complete", completionDetails);
      if (finalHighlightCount === 0) {
        console.warn("[LumoraLingo][learning] add:no-highlights", completionDetails);
      }
      return;
    }
    const localEntry = response.entry ?? {
      id: `local:${requestedKind}:${requestedCanonical}`,
      surface: surface || requestedCanonical,
      canonical: requestedCanonical,
      variants: [surface, requestedCanonical].filter(Boolean),
      source: "local",
      kind: requestedKind
    };
    addVocabularyEntry(localEntry, operationId);
    await rescanForCanonical(localEntry.canonical ?? requestedCanonical);
    if (canUpdateLearningUi(handle, button)) {
      button.textContent = response.added ? "Added" : "Already added";
      button.removeAttribute("title");
    }
    if (response.refreshError && button.isConnected) {
      button.title = response.refreshError;
    }
    return true;
  }

  async function markWordKnown(surface, canonical, button, options = {}) {
    const operationId = nextLearningOperationId();
    const popupToggle = button.hasAttribute("data-owh-popup-wordbook-toggle");
    const previousAction = button.dataset.owhLearningAction ?? "mark-known";
    const previousLabel = button.querySelector("[data-owh-quick-action-label]")?.textContent ?? button.textContent;
    if (options.quickAction) {
      button.disabled = true;
      setQuickMarkKnownButtonState(button, "Saving...", "saving");
    } else if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = "Saving...";
    }
    const response = await sendMessage({
      type: "OWH_MARK_KNOWN",
      word: surface,
      canonical: normalize(canonical ?? surface),
      operationId,
      interactionOrigin: options.interactionOrigin ?? "legacy-dom"
    });
    if (!response.ok) {
      if (!canUpdateLearningUi(options.handle, button)) {
        return false;
      }
      button.disabled = false;
      const retryLabel = previousLabel ? `Retry ${previousLabel}` : "Retry Mark Known";
      if (options.quickAction) {
        setQuickMarkKnownButtonState(button, retryLabel, "error");
      } else if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.textContent = retryLabel;
      }
      button.title = response.error ?? "Unable to mark this word as known.";
      return false;
    }
    if (response.mode === "lumoralingo") {
      const normalized = normalize(response.word || canonical || surface);
      pendingLearningMutations.set(normalized, {
        state: "mastered",
        operationId,
        opaqueWordbookKey
      });
      if (response.wordbook && !response.stale && !response.refreshError) {
        await applyHighlightStateUpdate({
          source: "lumoralingo",
          wordbook: response.wordbook,
          operationId,
          opaqueWordbookKey: response.opaqueWordbookKey
        });
      }
      removeVocabularyEntry(normalized, operationId);
      unwrapHighlightsForCanonical(normalized);
      if (!options.quickAction && canUpdateLearningUi(options.handle, button)) {
        setLearningActionButton(button, "mark-learning", "Mark Learning");
      }
      if (response.refreshError && button.isConnected) {
        button.title = response.refreshError;
      }
      return true;
    }
    removeVocabularyEntry(response.word || canonical || surface, operationId);
    unwrapHighlightsForCanonical(response.word || canonical || surface);
    if (!options.quickAction && canUpdateLearningUi(options.handle, button)) {
      button.textContent = "Marked Known";
    }
    if (response.refreshError && button.isConnected) {
      button.title = response.refreshError;
    }
    return true;
  }

  async function markWordLearning(surface, canonical, button, options = {}) {
    const operationId = nextLearningOperationId();
    const popupToggle = button.hasAttribute("data-owh-popup-wordbook-toggle");
    const previousAction = button.dataset.owhLearningAction ?? "mark-learning";
    const previousLabel = button.textContent;
    if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = "Saving...";
    }
    const response = await sendMessage({
      type: "OWH_MARK_LEARNING",
      word: surface,
      canonical: normalize(canonical ?? surface),
      operationId,
      interactionOrigin: options.interactionOrigin ?? "legacy-dom"
    });
    if (!response.ok) {
      if (!canUpdateLearningUi(options.handle, button)) {
        return false;
      }
      if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.disabled = false;
        button.textContent = previousLabel ? `Retry ${previousLabel}` : "Retry Mark Learning";
      }
      button.title = response.error ?? "Unable to mark this word as learning.";
      return;
    }
    const normalized = normalize(response.word || canonical || surface);
    const entry = response.entry ?? {
      id: `unfamiliar:word:${normalized}`,
      surface: surface || normalized,
      canonical: normalized,
      variants: [surface, normalized].filter(Boolean),
      source: "unfamiliar"
    };
    pendingLearningMutations.set(normalized, {
      state: "learning",
      entry,
      operationId,
      opaqueWordbookKey
    });
    if (response.wordbook && !response.stale && !response.refreshError) {
      await applyHighlightStateUpdate({
        source: "lumoralingo",
        wordbook: response.wordbook,
        operationId,
        opaqueWordbookKey: response.opaqueWordbookKey
      });
    }
    addVocabularyEntry(entry, operationId);
    await rescanForCanonical(normalized);
    if (canUpdateLearningUi(options.handle, button)) {
      setLearningActionButton(button, "mark-known", "Mark Known");
    }
    if (response.refreshError && button.isConnected) {
      button.title = response.refreshError;
    }
    return true;
  }

  function setQuickMarkKnownButtonState(button, label, state) {
    const labelNode = button.querySelector("[data-owh-quick-action-label]");
    const expanded = button.parentElement?.dataset.owhMarkKnownLabel === "expanded";
    if (labelNode) {
      labelNode.textContent = label;
      applyQuickActionLabelStyle(labelNode, expanded);
    }
    button.dataset.owhState = state;
    button.setAttribute("aria-label", label);
    button.title = label;
    applyQuickMarkKnownStyle(button, expanded);
  }

  function setLearningActionButton(button, action, label) {
    if (button.hasAttribute("data-owh-popup-wordbook-toggle")) {
      setPopupWordbookToggleState(button, action);
      return;
    }
    if (isPopupWordbookAction(action) && promotePopupWordbookToggle(button, action)) {
      return;
    }
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.textContent = label;
    button.removeAttribute("title");
  }

  function addVocabularyEntry(entry, operationId = nextLearningOperationId()) {
    if (!entry) {
      return false;
    }
    const canonical = normalize(entry.canonical ?? entry.surface);
    if (!canonical) {
      return false;
    }
    const alreadyActive = Array.from(highlightMatcher.words.values()).some(
      (match) => normalize(match.canonical) === canonical
    ) || highlightMatcher.phrases.has(canonical);
    if (alreadyActive && !masteredEntries.has(canonical)) {
      return false;
    }
    pendingLearningMutations.set(canonical, {
      state: "learning",
      entry: cloneWordbookEntry(entry),
      operationId,
      opaqueWordbookKey
    });
    invalidateMatcherRequests();
    return publishSelectedWordbook("add-learning", { force: true });
  }

  function removeVocabularyEntry(value, operationId = nextLearningOperationId()) {
    const canonical = normalize(value);
    if (!canonical) {
      return false;
    }
    const alreadyRemoved = !Array.from(highlightMatcher.words.values()).some(
      (match) => normalize(match.canonical) === canonical
    ) && !highlightMatcher.phrases.has(canonical);
    if (alreadyRemoved && masteredEntries.has(canonical)) {
      return false;
    }
    pendingLearningMutations.set(canonical, {
      state: "mastered",
      operationId,
      opaqueWordbookKey
    });
    invalidateMatcherRequests();
    return publishSelectedWordbook("mark-known", { force: true });
  }

  function canUpdateLearningUi(handle, button) {
    return Boolean(button?.isConnected && interactionHandleIsCurrent(handle));
  }

  function unwrapHighlightsForCanonical(value) {
    const canonical = normalize(value);
    if (!canonical) {
      return;
    }
    const highlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`);
    for (const highlight of highlights) {
      const nodeCanonical = normalize(highlight.getAttribute("data-owh-canonical") ?? "");
      if (nodeCanonical === canonical) {
        legacyHandleUnregister.get(highlight)?.();
        legacyHandleUnregister.delete(highlight);
        legacyHandleByElement.delete(highlight);
        const parent = highlight.parentNode;
        highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
        parent?.normalize?.();
      }
    }
    closeInvalidInteractionTargets("canonical-unwrapped");
  }

  async function rescanForCanonical(canonical) {
    if (highlightingDisabled) {
      console.warn("[LumoraLingo][learning] rescan:skipped", {
        canonical: normalize(canonical),
        reason: "site-highlighting-disabled",
        revision: diagnostics.revision
      });
      return;
    }
    const normalized = normalize(canonical);
    if (!normalized) {
      return;
    }
    const startedAt = performance.now();
    const beforeCount = highlightCountForCanonical(normalized);
    logLearningEvent("rescan:start", {
      canonical: normalized,
      beforeCount,
      revision: diagnostics.revision
    });
    scanInProgress = true;
    try {
      const textNodes = collectTextNodes(document.body, { force: true });
      diagnostics.timing.wrapMs += await highlightTextNodes(textNodes, normalized);
    } catch (error) {
      diagnostics.errors.push({
        phase: "rescan",
        message: error instanceof Error ? error.message : String(error)
      });
    } finally {
      scanInProgress = false;
    }

    mutationScanDurations.push(performance.now() - startedAt);
    diagnostics.workload.mutationBatches += 1;
    diagnostics.timing.mutationScanP95Ms = percentile(mutationScanDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
    logLearningEvent("rescan:complete", {
      canonical: normalized,
      beforeCount,
      afterCount: highlightCountForCanonical(normalized),
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      revision: diagnostics.revision
    });
  }

  function highlightCountForCanonical(value) {
    const canonical = normalize(value);
    return collectMatchingElements(`.${HIGHLIGHT_CLASS}`).filter(
      (node) => normalize(node.getAttribute("data-owh-canonical") ?? "") === canonical
    ).length;
  }

  async function enableSiteHighlightingForLearning(operationId) {
    if (!highlightingDisabled) {
      return true;
    }
    const configResponse = await sendMessage({ type: "OWH_GET_CONFIG" });
    const blocked = arrayOfStrings(configResponse?.config?.siteBlocklist).includes(location.hostname);
    if (blocked) {
      console.warn("[LumoraLingo][learning] site-activation:blocked", {
        operationId,
        host: location.hostname,
        reason: "site-is-explicitly-blocked"
      });
      return false;
    }

    highlightingDisabled = false;
    const response = await sendMessage({
      type: "OWH_ENABLE_HIGHLIGHTING_FOR_SITE",
      site: location.href
    });
    if (!response?.ok) {
      highlightingDisabled = true;
      console.warn("[LumoraLingo][learning] site-activation:failed", {
        operationId,
        host: location.hostname,
        error: response?.error ?? "Unable to enable highlighting."
      });
      return false;
    }
    logLearningEvent("site-activation:enabled", {
      operationId,
      host: location.hostname,
      allowlisted: Boolean(response.siteAllowlist?.includes?.(location.hostname))
    });
    return true;
  }

  function nextLearningOperationId() {
    learningOperationIndex += 1;
    return `learning-${Date.now().toString(36)}-${learningOperationIndex.toString(36)}`;
  }

  function logLearningEvent(event, details = {}) {
    console.info(`[LumoraLingo][learning] ${event}`, details);
  }

  function popupMarkdownNode(markdown) {
    const root = document.createElement("div");
    root.setAttribute("data-owh-markdown", "");
    applyPopupMarkdownRootStyle(root);
    renderPopupMarkdownBlocks(root, String(markdown ?? ""));
    return root;
  }

  function renderPopupMarkdownBlocks(root, markdown, depth = 0) {
    if (depth >= 12) {
      const paragraph = document.createElement("p");
      paragraph.textContent = markdown;
      applyPopupMarkdownElementStyle(paragraph, "paragraph");
      root.append(paragraph);
      return;
    }
    const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        index += 1;
        continue;
      }

      const fence = /^\s{0,3}(`{3,}|~{3,})\s*([^`]*)$/.exec(line);
      if (fence) {
        const fenceCharacter = fence[1][0];
        const closingFence = new RegExp(`^\\s{0,3}${fenceCharacter}{${fence[1].length},}\\s*$`);
        const codeLines = [];
        index += 1;
        while (index < lines.length && !closingFence.test(lines[index])) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) {
          index += 1;
        }
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        const language = fence[2].trim().split(/\s+/)[0];
        if (language) {
          code.dataset.language = language;
        }
        code.textContent = codeLines.join("\n");
        pre.append(code);
        applyPopupMarkdownElementStyle(pre, "pre");
        applyPopupMarkdownElementStyle(code, "block-code");
        root.append(pre);
        continue;
      }

      const heading = /^\s{0,3}(#{1,6})[\t ]+(.+)$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        const node = document.createElement(`h${level}`);
        appendPopupMarkdownInline(node, heading[2].replace(/[\t ]+#+[\t ]*$/, ""));
        applyPopupMarkdownElementStyle(node, "heading", level);
        root.append(node);
        index += 1;
        continue;
      }

      if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        const rule = document.createElement("hr");
        applyPopupMarkdownElementStyle(rule, "rule");
        root.append(rule);
        index += 1;
        continue;
      }

      if (/^\s{0,3}>/.test(line)) {
        const quoteLines = [];
        while (index < lines.length) {
          const quote = /^\s{0,3}>[\t ]?(.*)$/.exec(lines[index]);
          if (!quote) {
            break;
          }
          quoteLines.push(quote[1]);
          index += 1;
        }
        const quote = document.createElement("blockquote");
        applyPopupMarkdownElementStyle(quote, "quote");
        renderPopupMarkdownBlocks(quote, quoteLines.join("\n"), depth + 1);
        root.append(quote);
        continue;
      }

      const firstListItem = popupMarkdownListItem(line);
      if (firstListItem) {
        const list = document.createElement(firstListItem.ordered ? "ol" : "ul");
        if (firstListItem.ordered && firstListItem.start !== 1) {
          list.start = firstListItem.start;
        }
        applyPopupMarkdownElementStyle(list, firstListItem.ordered ? "ordered-list" : "unordered-list");
        while (index < lines.length) {
          const item = popupMarkdownListItem(lines[index]);
          if (!item || item.ordered !== firstListItem.ordered) {
            break;
          }
          const listItem = document.createElement("li");
          appendPopupMarkdownInline(listItem, item.text);
          applyPopupMarkdownElementStyle(listItem, "list-item");
          list.append(listItem);
          index += 1;
        }
        root.append(list);
        continue;
      }

      const paragraphLines = [line];
      index += 1;
      while (index < lines.length && lines[index].trim() && !isPopupMarkdownBlockStart(lines[index])) {
        paragraphLines.push(lines[index]);
        index += 1;
      }
      const paragraph = document.createElement("p");
      for (let lineIndex = 0; lineIndex < paragraphLines.length; lineIndex += 1) {
        const paragraphLine = paragraphLines[lineIndex];
        const hardBreak = /(?:[\t ]{2,}|\\)$/.test(paragraphLine);
        appendPopupMarkdownInline(paragraph, paragraphLine.replace(/(?:[\t ]{2,}|\\)$/, ""));
        if (lineIndex < paragraphLines.length - 1) {
          if (hardBreak) {
            const breakNode = document.createElement("br");
            applyPopupMarkdownElementStyle(breakNode, "break");
            paragraph.append(breakNode);
          } else {
            paragraph.append(document.createTextNode(" "));
          }
        }
      }
      applyPopupMarkdownElementStyle(paragraph, "paragraph");
      root.append(paragraph);
    }
  }

  function popupMarkdownListItem(line) {
    const unordered = /^\s{0,3}[-+*][\t ]+(.+)$/.exec(line);
    if (unordered) {
      return { ordered: false, start: 1, text: unordered[1] };
    }
    const ordered = /^\s{0,3}(\d{1,9})[.)][\t ]+(.+)$/.exec(line);
    if (!ordered) {
      return null;
    }
    return {
      ordered: true,
      start: Math.max(1, Number(ordered[1])),
      text: ordered[2]
    };
  }

  function isPopupMarkdownBlockStart(line) {
    return Boolean(
      /^\s{0,3}(?:`{3,}|~{3,})/.test(line) ||
      /^\s{0,3}#{1,6}[\t ]+/.test(line) ||
      /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
      /^\s{0,3}>/.test(line) ||
      popupMarkdownListItem(line)
    );
  }

  function appendPopupMarkdownInline(parent, markdown, depth = 0) {
    if (!markdown || depth >= 12) {
      parent.append(document.createTextNode(markdown));
      return;
    }

    let remaining = markdown;
    while (remaining) {
      const token = nextPopupMarkdownInlineToken(remaining);
      if (!token) {
        parent.append(document.createTextNode(remaining));
        return;
      }
      if (token.match.index > 0) {
        parent.append(document.createTextNode(remaining.slice(0, token.match.index)));
      }

      if (token.type === "escape") {
        parent.append(document.createTextNode(token.match[1]));
      } else if (token.type === "code") {
        const code = document.createElement("code");
        code.textContent = token.match[2].replace(/[\t ]*\n[\t ]*/g, " ");
        applyPopupMarkdownElementStyle(code, "inline-code");
        parent.append(code);
      } else if (token.type === "link" || token.type === "autolink") {
        const label = token.match[1];
        const rawTarget = token.type === "link" ? token.match[2] : token.match[1];
        const target = safePopupMarkdownLink(rawTarget);
        if (!target) {
          appendPopupMarkdownInline(parent, label, depth + 1);
        } else {
          const link = document.createElement("a");
          link.href = target.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.referrerPolicy = "no-referrer";
          if (target.title) {
            link.title = target.title;
          }
          appendPopupMarkdownInline(link, label, depth + 1);
          applyPopupMarkdownElementStyle(link, "link");
          parent.append(link);
        }
      } else if (token.type === "image") {
        // Provider-controlled Markdown must not trigger image requests from the current page.
        const alt = document.createElement("span");
        alt.setAttribute("role", "img");
        alt.setAttribute("aria-label", token.match[1]);
        alt.textContent = token.match[1];
        applyPopupMarkdownElementStyle(alt, "image-alt");
        parent.append(alt);
      } else {
        const tag = token.type === "strong" ? "strong" : token.type === "emphasis" ? "em" : "del";
        const element = document.createElement(tag);
        appendPopupMarkdownInline(element, token.match[1], depth + 1);
        applyPopupMarkdownElementStyle(element, token.type);
        parent.append(element);
      }
      remaining = remaining.slice(token.match.index + token.match[0].length);
    }
  }

  function nextPopupMarkdownInlineToken(markdown) {
    const candidates = [
      { type: "escape", match: /\\([\\`*{}\[\]()#+\-.!_>~|])/.exec(markdown) },
      { type: "code", match: /(`+)([^\n]*?)\1/.exec(markdown) },
      { type: "image", match: /!\[([^\]\n]*)\]\(([^)\n]*)\)/.exec(markdown) },
      { type: "link", match: /\[([^\]\n]+)\]\(([^)\n]*)\)/.exec(markdown) },
      { type: "autolink", match: /<((?:https?:\/\/|mailto:)[^<>\s]+)>/i.exec(markdown) },
      { type: "strong", match: /\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(markdown) },
      { type: "strong", match: /__(?=\S)([\s\S]*?\S)__/.exec(markdown) },
      { type: "strikethrough", match: /~~(?=\S)([\s\S]*?\S)~~/.exec(markdown) },
      { type: "emphasis", match: /\*(?!\*)(?=\S)([\s\S]*?\S)\*(?!\*)/.exec(markdown) },
      { type: "emphasis", match: /_(?!_)(?=\S)([\s\S]*?\S)_(?!_)/.exec(markdown) }
    ].filter((candidate) => candidate.match);
    candidates.sort((left, right) => left.match.index - right.match.index);
    return candidates[0] ?? null;
  }

  function safePopupMarkdownLink(rawValue) {
    const value = rawValue.trim();
    const parsed = /^(?:<([^>]+)>|(\S+?))(?:[\t ]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?$/.exec(value);
    const href = parsed?.[1] ?? parsed?.[2];
    if (!href) {
      return null;
    }
    try {
      const url = new URL(href, location.href);
      if (!["http:", "https:", "mailto:"].includes(url.protocol)) {
        return null;
      }
      return {
        href: url.href,
        title: parsed?.[3] ?? parsed?.[4] ?? parsed?.[5] ?? ""
      };
    } catch {
      return null;
    }
  }

  function applyPopupMarkdownRootStyle(root) {
    const style = root.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "5px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("overflow-wrap", "anywhere", "important");
    style.setProperty("white-space", "normal", "important");
  }

  function applyPopupMarkdownElementStyle(element, kind, level = 0) {
    const style = element.style;
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("max-width", "100%", "important");
    style.setProperty("color", "inherit", "important");
    if (kind === "paragraph") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", "inherit", "important");
    } else if (kind === "heading") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "3px 0 0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", `700 ${level <= 2 ? "14px" : "13px"}/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`, "important");
    } else if (kind === "unordered-list" || kind === "ordered-list") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0 0 0 18px", "important");
      style.setProperty("list-style-position", "outside", "important");
      style.setProperty("list-style-type", kind === "ordered-list" ? "decimal" : "disc", "important");
    } else if (kind === "list-item") {
      style.setProperty("display", "list-item", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", "inherit", "important");
    } else if (kind === "quote") {
      style.setProperty("display", "grid", "important");
      style.setProperty("gap", "5px", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0 0 0 9px", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("border-left", "2px solid var(--owh-popup-divider)", "important");
      style.setProperty("font", "inherit", "important");
    } else if (kind === "pre") {
      style.setProperty("display", "block", "important");
      style.setProperty("overflow", "auto", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "7px 8px", "important");
      style.setProperty("border", "1px solid var(--owh-popup-divider)", "important");
      style.setProperty("border-radius", "7px", "important");
      style.setProperty("background", "var(--owh-popup-surface)", "important");
      style.setProperty("white-space", "pre-wrap", "important");
      style.setProperty("overflow-wrap", "anywhere", "important");
      style.setProperty("font", "12px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace", "important");
    } else if (kind === "block-code") {
      style.setProperty("display", "inline", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("background", "transparent", "important");
      style.setProperty("color", "inherit", "important");
      style.setProperty("font", "inherit", "important");
      style.setProperty("white-space", "inherit", "important");
    } else if (kind === "inline-code") {
      style.setProperty("display", "inline", "important");
      style.setProperty("margin", "0 1px", "important");
      style.setProperty("padding", "1px 4px", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("border-radius", "4px", "important");
      style.setProperty("background", "var(--owh-popup-surface)", "important");
      style.setProperty("font", "12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace", "important");
      style.setProperty("white-space", "break-spaces", "important");
    } else if (kind === "strong" || kind === "emphasis" || kind === "strikethrough") {
      style.setProperty("display", "inline", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", "inherit", "important");
      if (kind === "strong") {
        style.setProperty("font-weight", "700", "important");
      } else if (kind === "emphasis") {
        style.setProperty("font-style", "italic", "important");
      } else {
        style.setProperty("text-decoration", "line-through", "important");
      }
    } else if (kind === "link") {
      style.setProperty("display", "inline", "important");
      style.setProperty("color", "var(--owh-popup-accent)", "important");
      style.setProperty("cursor", "pointer", "important");
      style.setProperty("text-decoration", "underline", "important");
      style.setProperty("text-underline-offset", "2px", "important");
    } else if (kind === "image-alt") {
      style.setProperty("display", "inline", "important");
      style.setProperty("font-style", "italic", "important");
      style.setProperty("color", "var(--owh-popup-muted)", "important");
    } else if (kind === "rule") {
      style.setProperty("display", "block", "important");
      style.setProperty("width", "100%", "important");
      style.setProperty("height", "1px", "important");
      style.setProperty("margin", "2px 0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("background", "var(--owh-popup-divider)", "important");
    } else if (kind === "break") {
      style.setProperty("display", "inline", "important");
    }
  }

  function resultNode(result, options = {}) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);

    if (result.contextExplanation?.text) {
      wrapper.append(contextExplanationNode(result.contextExplanation));
    }

    const providerResults = Array.isArray(result.providerResults) && result.providerResults.length > 0 ? result.providerResults : [result];
    for (const providerResult of providerResults) {
      wrapper.append(singleProviderResultNode(providerResult));
    }
    syncProviderDictionaryAccordion(wrapper);

    if (Array.isArray(result.errors) && result.errors.length > 0) {
      wrapper.append(providerErrorsNode(result.errors));
    }

    appendLearningActionButtons(wrapper, options);
    return wrapper;
  }

  function contextExplanationNode(explanation, options = {}) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-context-explanation", "");
    if (options.streaming) {
      section.setAttribute("data-owh-streaming", "");
    }
    const title = document.createElement("strong");
    title.textContent = "Context";
    if (options.showTitle !== false) {
      section.append(title);
    }
    const stages = Array.isArray(explanation.stages) && explanation.stages.length > 0 ? explanation.stages : null;
    const expandedStageIds = options.expandedStageIds instanceof Set ? options.expandedStageIds : new Set();
    const supplementalStages = [];
    if (stages) {
      for (const stage of stages) {
        const stageNode = document.createElement("div");
        stageNode.setAttribute("data-owh-context-stage", stage.id ?? "stage");
        const supplementalKind = supplementalContextStageKind(stage);
        const stageTitle = document.createElement("b");
        stageTitle.textContent = stage.label;
        const stageText = popupMarkdownNode(stage.text);
        stageNode.append(...(supplementalKind ? [stageText] : [stageTitle, stageText]));
        applyPopupStageStyle(stageNode);
        if (supplementalKind) {
          contextExplanationInstance += 1;
          stageNode.id = `owh-context-${supplementalKind}-${contextExplanationInstance}`;
          stageNode.setAttribute("data-owh-context-supplemental", supplementalKind);
          if (supplementalKind === "chinese") {
            stageNode.setAttribute("data-owh-context-chinese", "");
          }
          setContextStageExpanded(stageNode, expandedStageIds.has(supplementalKind));
          supplementalStages.push({ kind: supplementalKind, node: stageNode });
          continue;
        }
        section.append(stageNode);
      }
    } else {
      const text = popupMarkdownNode(explanation.text);
      section.append(text);
    }
    const source = document.createElement("small");
    source.setAttribute("data-owh-context-status", "");
    source.textContent = `source: ${explanation.source}${explanation.model ? ` / ${explanation.model}` : ""}${
      options.streaming ? " · generating…" : explanation.incomplete ? " · incomplete" : ""
    }`;
    if (explanation.incomplete) {
      const warning = document.createElement("p");
      warning.setAttribute("data-owh-context-incomplete", "");
      warning.setAttribute("data-owh-progress-error", "");
      warning.textContent = explanation.errorStatus === "timeout"
        ? `Response incomplete: no new stream data arrived before the timeout. ${explanation.errorMessage ?? ""}`.trim()
        : `Response incomplete. ${explanation.errorMessage ?? ""}`.trim();
      warning.style.setProperty("margin", "2px 0", "important");
      warning.style.setProperty("color", "var(--owh-popup-warning)", "important");
      section.append(warning);
    }
    section.append(source);
    if (supplementalStages.length > 0) {
      const controls = document.createElement("div");
      controls.setAttribute("data-owh-context-stage-actions", "");
      applyContextStageActionsStyle(controls);
      for (const stage of supplementalStages) {
        controls.append(contextStageToggleNode(stage.node, stage.kind, expandedStageIds.has(stage.kind)));
      }
      section.append(controls, ...supplementalStages.map((stage) => stage.node));
    }
    applyPopupSectionStyle(section);
    return section;
  }

  function supplementalContextStageKind(stage) {
    const id = String(stage?.id ?? "").toLowerCase();
    const lang = String(stage?.lang ?? "").toLowerCase();
    if (id === "simple-english" || id === "simple_english" || id === "simple") {
      return "simple-english";
    }
    if (id === "chinese" || lang === "zh" || lang.startsWith("zh-")) {
      return "chinese";
    }
    return null;
  }

  function expandedContextStageIds(container) {
    return new Set(
      Array.from(container.querySelectorAll("[data-owh-context-stage-toggle][aria-expanded='true']"))
        .map((button) => button.getAttribute("data-owh-context-stage-toggle"))
        .filter(Boolean)
    );
  }

  function setContextStageExpanded(stage, expanded) {
    stage.hidden = !expanded;
    if (expanded) {
      stage.removeAttribute("aria-hidden");
      applyPopupStageStyle(stage);
      stage.style.setProperty("margin-top", "8px", "important");
      return;
    }
    stage.setAttribute("aria-hidden", "true");
    stage.style.setProperty("display", "none", "important");
  }

  function contextStageToggleNode(stage, kind, expanded) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-context-stage-toggle", kind);
    if (kind === "chinese") {
      button.setAttribute("data-owh-context-chinese-toggle", "");
    } else {
      button.setAttribute("data-owh-context-simple-toggle", "");
    }
    button.setAttribute("aria-controls", stage.id);
    button.setAttribute("aria-expanded", String(expanded));

    const label = document.createElement("span");
    label.textContent = kind === "chinese" ? "中文解释" : "Simple English";
    const updateState = (nextExpanded) => {
      button.setAttribute("aria-expanded", String(nextExpanded));
      const name = kind === "chinese" ? "中文解释" : "Simple English";
      button.setAttribute("aria-label", `${nextExpanded ? "Hide" : "Show"} ${name}`);
      button.title = `${nextExpanded ? "Hide" : "Show"} ${name}`;
      setContextStageExpanded(stage, nextExpanded);
    };

    button.append(kind === "chinese" ? contextChineseToggleIcon() : contextSimpleEnglishToggleIcon(), label);
    applyContextStageToggleStyle(button);
    updateState(expanded);
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      updateState(button.getAttribute("aria-expanded") !== "true");
      const popup = button.closest("[data-owh-popup]");
      const anchorRect = popup ? popupAnchorRects.get(popup) : null;
      if (popup && anchorRect) {
        positionPopup(popup, anchorRect);
      }
    });
    return button;
  }

  function contextSimpleEnglishToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (const data of ["M4 19 9.5 5h2L17 19", "M6 14h9", "m18 5 .7 1.6L20.5 7l-1.8.5L18 9l-.7-1.5L15.5 7l1.8-.4Z"]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function contextChineseToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const paths = [
      "m5 8 6 6",
      "m4 14 6-6 2-3",
      "M2 5h12",
      "M7 2h1",
      "m22 22-5-10-5 10",
      "M14 18h6"
    ];
    for (const data of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function singleProviderResultNode(result, options = {}) {
    const dictionarySources = dictionaryDisplaySources(result);
    return richDictionaryResultNode(
      dictionarySources.length > 0
        ? dictionarySources
        : [genericDictionarySource(result, options.providerId ?? result?.providerId)]
    );
  }

  function genericDictionarySource(result, providerId) {
    const sourceId = dictionaryText(providerId) ?? dictionaryText(result?.source) ?? "provider";
    const definitions = Array.isArray(result?.definitions)
      ? result.definitions
          .map((definition) => dictionaryRecord(definition))
          .filter((definition) => dictionaryText(definition.meaning))
      : [];
    const examples = Array.isArray(result?.examples)
      ? result.examples.map((text) => ({ text: dictionaryText(text) })).filter((example) => example.text)
      : [];
    const translations = Array.isArray(result?.translations)
      ? result.translations
          .map((translation) => dictionaryText(dictionaryRecord(translation).text))
          .filter(Boolean)
      : [];
    const entry = dictionaryDisplayEntry(
      {
        word: dictionaryText(result?.word) ?? "lookup",
        headword: dictionaryText(result?.word) ?? "lookup",
        pronunciation: dictionaryText(result?.phonetic),
        senses: definitions.map((definition, index) => ({
          index: index + 1,
          part_of_speech: dictionaryText(definition.pos),
          definitions: [{
            text: dictionaryText(definition.meaning),
            translation: dictionaryText(definition.translation),
            markdown: true
          }],
          examples: index === 0 ? examples : []
        })),
        translations,
        examples,
        extra_examples: []
      },
      sourceId
    );
    return {
      sourceId,
      displayName: dictionaryProviderDisplayName(sourceId),
      entries: entry ? [entry] : []
    };
  }

  function dictionaryProviderDisplayName(sourceId) {
    const names = {
      "free-dictionary-api": "Free Dictionary API",
      datamuse: "Datamuse",
      backend: "Backend Dictionary",
      mock: "Mock Dictionary",
      "custom-http": "Custom Dictionary",
      "mymemory-translate": "MyMemory",
      "google-translate": "Google Translate",
      "microsoft-translator": "Microsoft Translator",
      deepl: "DeepL",
      deeplx: "DeepLX"
    };
    return names[sourceId] ?? sourceId
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.length <= 3 ? part.toUpperCase() : `${part[0].toUpperCase()}${part.slice(1)}`)
      .join(" ");
  }

  const ECDICT_POS_LABELS = {
    a: "adjective",
    adj: "adjective",
    adv: "adverb",
    art: "article",
    c: "conjunction",
    conj: "conjunction",
    d: "determiner",
    e: "exclamation",
    i: "preposition",
    int: "interjection",
    interj: "interjection",
    j: "adjective",
    m: "numeral",
    n: "noun",
    num: "numeral",
    o: "pronoun",
    p: "pronoun",
    prep: "preposition",
    pron: "pronoun",
    q: "quantifier",
    r: "adverb",
    t: "article",
    u: "interjection",
    v: "verb",
    vi: "intransitive verb",
    vt: "transitive verb",
    x: "unknown"
  };
  const ECDICT_SPACE_ONLY_POS_PREFIXES = new Set(["n", "v", "vi", "vt"]);

  function dictionaryDisplaySources(result) {
    if (!Array.isArray(result?.dictionarySources)) {
      return [];
    }
    return result.dictionarySources
      .map((rawSource) => {
        const source = dictionaryRecord(rawSource);
        const sourceId = dictionaryText(source.sourceId);
        const entries = Array.isArray(source.entries)
          ? source.entries
              .map((entry) => dictionaryDisplayEntry(entry, sourceId))
              .filter(Boolean)
          : [];
        if (!sourceId || entries.length === 0) {
          return null;
        }
        return {
          sourceId,
          displayName: dictionaryText(source.displayName) ?? sourceId,
          entries
        };
      })
      .filter(Boolean);
  }

  function dictionaryDisplayEntry(value, sourceId) {
    const entry = dictionaryRecord(value);
    if (Object.keys(entry).length === 0) {
      return null;
    }
    const definitions = dictionaryDefinitions(entry.definitions, sourceId);
    const translations = dictionaryUniqueStrings([
      ...dictionaryStrings(entry.translations),
      ...definitions.map((definition) => definition.translation)
    ]);
    const senses = dictionarySenses(entry, sourceId, definitions, translations);
    const pronunciations = Array.isArray(entry.pronunciations)
      ? entry.pronunciations.map(dictionaryRecord)
      : [];
    const regionalPronunciation = (region) =>
      pronunciations.find(
        (pronunciation) => dictionaryText(pronunciation.region)?.toLowerCase() === region
      );
    const primaryPronunciation = pronunciations[0] ?? {};
    const ukPronunciation = regionalPronunciation("uk") ?? {};
    const usPronunciation = regionalPronunciation("us") ?? {};
    const phrases = dictionaryPhrases(entry.phrases, sourceId);

    return {
      sourceId,
      word: dictionaryText(entry.word),
      headword: dictionaryText(entry.headword) ?? dictionaryText(entry.word) ?? "lookup",
      homnum: typeof entry.homnum === "string" || typeof entry.homnum === "number" ? entry.homnum : undefined,
      partOfSpeech:
        dictionaryText(entry.part_of_speech) ?? senses.find((sense) => sense.partOfSpeech)?.partOfSpeech,
      pronunciation:
        dictionaryText(entry.pronunciation) ?? dictionaryText(primaryPronunciation.value),
      pronunciationUk:
        dictionaryText(entry.pronunciation_uk) ?? dictionaryText(ukPronunciation.value),
      pronunciationUs:
        dictionaryText(entry.pronunciation_us) ?? dictionaryText(usPronunciation.value),
      frequency: typeof entry.frequency === "number" && Number.isFinite(entry.frequency)
        ? entry.frequency
        : undefined,
      inflections: dictionaryInflections(
        Array.isArray(entry.inflections) || typeof entry.inflections === "string"
          ? entry.inflections
          : entry.forms
      ),
      senses,
      definitions,
      translations,
      tags: dictionaryStrings(entry.tags),
      labels: dictionaryStrings(entry.labels),
      phrasalVerbs: [
        ...dictionaryPhrases(entry.phrasal_verbs, sourceId),
        ...phrases.filter((phrase) => phrase.type === "phrasal_verb")
      ],
      phrases: phrases.filter((phrase) => phrase.type !== "phrasal_verb"),
      idioms: dictionaryPhrases(entry.idioms, sourceId),
      collocations: [
        ...dictionaryPhrases(entry.collocations, sourceId),
        ...senses.flatMap((sense) => sense.collocations)
      ],
      relatedTerms: dictionaryRelatedTerms(entry.related_terms),
      links: dictionaryLinks(entry.links),
      etymology: entry.etymology,
      verbTable: entry.verb_table,
      thesaurus: entry.thesaurus,
      extraExamples: dictionaryExamples(entry.extra_examples ?? entry.examples)
    };
  }

  function dictionarySenses(entry, sourceId, entryDefinitions, entryTranslations) {
    if (Array.isArray(entry.senses) && entry.senses.length > 0) {
      return entry.senses.map((rawSense, index) => {
        const sense = dictionaryRecord(rawSense);
        const definitions = dictionaryDefinitions(sense.definitions, sourceId);
        const translations = dictionaryUniqueStrings([
          ...dictionaryStrings(sense.translations),
          ...definitions.map((definition) => definition.translation)
        ]);
        const firstRawDefinition = dictionaryRecord(
          Array.isArray(sense.definitions) ? sense.definitions[0] : undefined
        );
        const rawDefinition =
          dictionaryText(sense.definition) ??
          dictionaryText(firstRawDefinition.text) ??
          dictionaryText(firstRawDefinition.meaning) ??
          definitions[0]?.text;
        const ecdictDefinition = sourceId === "free_ecdict"
          ? parseEcdictDefinition(rawDefinition)
          : null;
        const definition = ecdictDefinition?.text ?? rawDefinition ?? translations[0];
        const translation =
          dictionaryText(sense.definition_cn) ??
          translations[0] ??
          definitions.find((item) => item.translation)?.translation;
        const metadata = dictionaryRecord(sense.metadata);
        const relatedTerms = dictionaryRelatedTerms(sense.related_terms);
        return {
          index:
            typeof sense.index === "number" || typeof sense.index === "string"
              ? sense.index
              : index + 1,
          grammar: dictionaryText(sense.grammar),
          partOfSpeech: dictionaryText(sense.part_of_speech) ?? ecdictDefinition?.partOfSpeech,
          domain:
            dictionaryText(sense.domain) ??
            dictionaryText(metadata.domain) ??
            dictionaryText(metadata.topic),
          definition,
          definitionMarkdown: Boolean(
            definitions.find((item) => item.text === definition)?.markdown
          ),
          translation: translation && translation !== definition ? translation : undefined,
          definitions,
          examples: dictionaryExamples(sense.examples),
          synonyms: dictionaryUniqueStrings([
            ...dictionaryStrings(sense.synonyms),
            ...relatedTerms
              .filter((term) => term.relation === "synonym")
              .map((term) => term.term)
          ]),
          relatedTerms,
          labels: dictionaryStrings(sense.labels),
          tags: dictionaryStrings(sense.tags),
          note:
            dictionaryText(sense.note) ??
            dictionaryText(metadata.note) ??
            dictionaryText(metadata.usage_note),
          noteExamples: dictionaryExamples(sense.note_examples),
          collocations: dictionaryPhrases(sense.collocations, sourceId)
        };
      });
    }

    const examples = dictionaryExamples(entry.examples);
    if (entryDefinitions.length > 0) {
      return entryDefinitions.map((definition, index) => ({
        index: index + 1,
        definition: definition.text,
        definitionMarkdown: Boolean(definition.markdown),
        translation: definition.translation,
        definitions: [definition],
        examples,
        synonyms: [],
        relatedTerms: [],
        labels: definition.labels,
        tags: dictionaryStrings(entry.tags),
        noteExamples: [],
        collocations: []
      }));
    }
    if (entryTranslations.length > 0) {
      return [{
        index: 1,
        definition: entryTranslations.join("; "),
        definitionMarkdown: false,
        definitions: [],
        examples,
        synonyms: [],
        relatedTerms: [],
        labels: dictionaryStrings(entry.labels),
        tags: dictionaryStrings(entry.tags),
        noteExamples: [],
        collocations: []
      }];
    }
    return [];
  }

  function dictionaryDefinitions(value, sourceId) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawDefinition) => {
        if (typeof rawDefinition === "string") {
          const text = rawDefinition.trim();
          return text ? { text, labels: [] } : null;
        }
        const definition = dictionaryRecord(rawDefinition);
        const rawText =
          dictionaryText(definition.text) ??
          dictionaryText(definition.meaning) ??
          dictionaryText(definition.definition);
        if (!rawText) {
          return null;
        }
        const ecdictDefinition = sourceId === "free_ecdict"
          ? parseEcdictDefinition(rawText)
          : null;
        return {
          text: ecdictDefinition?.text ?? rawText,
          translation: dictionaryText(definition.translation),
          language: dictionaryText(definition.language),
          labels: dictionaryStrings(definition.labels),
          markdown: definition.markdown === true
        };
      })
      .filter(Boolean);
  }

  function dictionaryExamples(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawExample) => {
        if (typeof rawExample === "string") {
          const text = rawExample.trim();
          return text ? { text, labels: [] } : null;
        }
        const example = dictionaryRecord(rawExample);
        const metadata = dictionaryRecord(example.metadata);
        const text = dictionaryText(example.text);
        const translation = dictionaryText(example.translation);
        if (!text && !translation) {
          return null;
        }
        return {
          text,
          translation,
          source: dictionaryText(example.source),
          grammarPattern:
            dictionaryText(example.grammar_pattern) ?? dictionaryText(metadata.grammar_pattern),
          labels: dictionaryStrings(example.labels)
        };
      })
      .filter(Boolean);
  }

  function dictionaryRelatedTerms(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawTerm) => {
        if (typeof rawTerm === "string") {
          const term = rawTerm.trim();
          return term ? { term, labels: [] } : null;
        }
        const item = dictionaryRecord(rawTerm);
        const term = dictionaryText(item.term) ?? dictionaryText(item.word);
        if (!term) {
          return null;
        }
        return {
          term,
          relation: dictionaryText(item.relation),
          definition: dictionaryText(item.definition),
          translation: dictionaryText(item.translation),
          labels: dictionaryStrings(item.labels)
        };
      })
      .filter(Boolean);
  }

  function dictionaryLinks(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawLink) => {
        const link = dictionaryRecord(rawLink);
        const text =
          dictionaryText(link.label) ??
          dictionaryText(link.source_text) ??
          dictionaryText(link.target) ??
          dictionaryText(link.href);
        return text
          ? { text, relation: dictionaryText(link.relation), target: dictionaryText(link.target) }
          : null;
      })
      .filter(Boolean);
  }

  function dictionaryPhrases(value, sourceId) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawPhrase) => {
        if (typeof rawPhrase === "string") {
          const phrase = rawPhrase.trim();
          return phrase ? { phrase, type: "phrase", examples: [], labels: [] } : null;
        }
        const item = dictionaryRecord(rawPhrase);
        const definitions = dictionaryDefinitions(item.definitions, sourceId);
        const translations = dictionaryUniqueStrings([
          ...dictionaryStrings(item.translations),
          ...definitions.map((definition) => definition.translation)
        ]);
        const phrase =
          dictionaryText(item.phrase) ??
          dictionaryText(item.pattern) ??
          dictionaryText(item.word);
        const definition = dictionaryText(item.definition) ?? definitions[0]?.text;
        const translation =
          dictionaryText(item.definition_cn) ?? translations[0] ?? definitions[0]?.translation;
        if (!phrase && !definition && !translation) {
          return null;
        }
        return {
          phrase,
          pattern: dictionaryText(item.pattern),
          type: dictionaryText(item.type),
          partOfSpeech: dictionaryText(item.part_of_speech),
          definition,
          translation,
          examples: dictionaryExamples(item.examples),
          labels: dictionaryStrings(item.labels)
        };
      })
      .filter(Boolean);
  }

  function dictionaryInflections(value) {
    if (typeof value === "string") {
      return value.trim();
    }
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawForm) => {
        if (typeof rawForm === "string") {
          const form = rawForm.trim();
          return form ? { form, tags: [] } : null;
        }
        const item = dictionaryRecord(rawForm);
        const form = dictionaryText(item.form);
        const label = dictionaryText(item.label);
        return form || label
          ? { form, label, tags: dictionaryStrings(item.tags) }
          : null;
      })
      .filter(Boolean);
  }

  function parseEcdictDefinition(value) {
    const text = dictionaryText(value);
    if (!text) {
      return null;
    }
    const match = text.match(/^\s*([A-Za-z][A-Za-z-]*)\.?\s+(.+?)\s*$/);
    if (!match) {
      return null;
    }
    const prefix = match[1]?.toLowerCase();
    const definition = dictionaryText(match[2]);
    if (!prefix || !definition || !ECDICT_POS_LABELS[prefix]) {
      return null;
    }
    const hasDot = text.slice(0, match[1].length + 1).includes(".");
    if (!hasDot && !ECDICT_SPACE_ONLY_POS_PREFIXES.has(prefix)) {
      return null;
    }
    return { text: definition, partOfSpeech: ECDICT_POS_LABELS[prefix] };
  }

  function dictionaryRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function dictionaryText(value) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  function dictionaryStrings(value) {
    return Array.isArray(value) ? dictionaryUniqueStrings(value) : [];
  }

  function dictionaryUniqueStrings(values) {
    const result = [];
    const seen = new Set();
    for (const value of values) {
      const text = dictionaryText(value);
      if (!text || seen.has(text)) {
        continue;
      }
      seen.add(text);
      result.push(text);
    }
    return result;
  }

  function richDictionaryResultNode(sources) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-rich-dictionary", "");
    applyPopupSectionStyle(section);
    applyImportantStyles(section, { gap: "0" });

    dictionaryResultInstance += 1;
    const resultId = `owh-dictionary-result-${dictionaryResultInstance}`;
    const items = sources.map((source, index) =>
      dictionarySourceAccordionNode(source, index, resultId)
    );
    section.append(...items);
    return section;
  }

  function syncProviderDictionaryAccordion(container) {
    const toggles = Array.from(
      container.querySelectorAll("[data-owh-dictionary-source-toggle]")
    );
    if (toggles.length === 0) {
      return;
    }
    const activeToggle = toggles.find(
      (toggle) => toggle.getAttribute("aria-expanded") === "true"
    );
    const shouldRemainCollapsed = container.dataset.owhDictionaryAccordionCollapsed === "true";
    setProviderDictionaryAccordionActive(
      container,
      activeToggle ?? (shouldRemainCollapsed ? null : toggles[0]),
      container
    );
  }

  function toggleProviderDictionaryAccordion(toggle) {
    const container =
      toggle.closest("[data-owh-slot-body]") ??
      toggle.closest("[data-owh-popup-content]") ??
      toggle.closest("[data-owh-rich-dictionary]");
    if (!container) {
      return;
    }
    const collapse = toggle.getAttribute("aria-expanded") === "true";
    container.dataset.owhDictionaryAccordionCollapsed = String(collapse);
    setProviderDictionaryAccordionActive(container, collapse ? null : toggle, toggle);
  }

  function setProviderDictionaryAccordionActive(container, activeToggle, trigger) {
    const roots = Array.from(
      container.querySelectorAll("[data-owh-dictionary-source-item]")
    );
    for (const root of roots) {
      const item = dictionarySourceItemParts(root);
      if (!item) {
        continue;
      }
      const active = item.toggle === activeToggle;
      root.setAttribute("data-active", String(active));
      item.heading.setAttribute("data-active", String(active));
      item.toggle.setAttribute("aria-expanded", String(active));
      item.indicator.textContent = active ? "-" : "+";
      item.panel.hidden = !active;
      item.panel.setAttribute("aria-hidden", String(!active));
      item.panel.style.setProperty("display", active ? "grid" : "none", "important");
      applyDictionarySourceState(item, active);
    }
    repositionDictionaryPopup(trigger);
  }

  function dictionarySourceItemParts(root) {
    const heading = root.querySelector("[data-owh-dictionary-source-heading]");
    const toggle = root.querySelector("[data-owh-dictionary-source-toggle]");
    const dot = root.querySelector("[data-owh-dictionary-source-dot]");
    const indicator = root.querySelector("[data-owh-dictionary-source-indicator]");
    const panel = root.querySelector("[data-owh-dictionary-source]");
    return heading && toggle && dot && indicator && panel
      ? { heading, toggle, dot, indicator, panel }
      : null;
  }

  function dictionarySourceAccordionNode(source, index, resultId) {
    const root = document.createElement("section");
    root.setAttribute("data-owh-dictionary-source-item", source.sourceId);
    applyImportantStyles(root, {
      display: "grid",
      gap: "0",
      margin: "0",
      padding: index === 0 ? "0" : "9px 0 0",
      border: "0",
      "border-top": index === 0 ? "0" : "1px solid var(--owh-popup-divider)",
      "min-width": "0"
    });

    const heading = document.createElement("div");
    heading.setAttribute("data-owh-dictionary-source-heading", source.sourceId);
    heading.setAttribute("data-active", "false");
    applyImportantStyles(heading, {
      display: "flex",
      "align-items": "center",
      gap: "8px",
      width: "100%",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = `${resultId}-source-${index}`;
    toggle.setAttribute("data-owh-dictionary-control", "source");
    toggle.setAttribute("data-owh-dictionary-source-toggle", source.sourceId);
    toggle.setAttribute("aria-expanded", "false");
    applyDictionaryControlStyle(toggle, "source");
    toggle.addEventListener("click", (event) => {
      if (event.isTrusted) {
        toggleProviderDictionaryAccordion(toggle);
      }
    });

    const dot = document.createElement("span");
    dot.setAttribute("data-owh-dictionary-source-dot", "");
    dot.setAttribute("aria-hidden", "true");
    applyImportantStyles(dot, {
      display: "block",
      width: "7px",
      height: "7px",
      flex: "0 0 7px",
      "border-radius": "999px",
      background: "var(--owh-popup-muted)"
    });
    const label = document.createElement("span");
    label.textContent = source.displayName;
    applyImportantStyles(label, {
      overflow: "hidden",
      "min-width": "0",
      "text-overflow": "ellipsis",
      "white-space": "nowrap"
    });
    const indicator = document.createElement("span");
    indicator.setAttribute("data-owh-dictionary-source-indicator", "");
    indicator.setAttribute("aria-hidden", "true");
    applyImportantStyles(indicator, {
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      width: "18px",
      height: "18px",
      flex: "0 0 18px",
      margin: "0 0 0 auto",
      color: "var(--owh-popup-muted)",
      font: "700 15px/1 system-ui, sans-serif"
    });
    toggle.append(dot, label, indicator);
    heading.append(toggle);

    const panel = dictionarySourcePanelNode(source, index);
    panel.id = `${resultId}-panel-${index}`;
    panel.setAttribute("aria-labelledby", toggle.id);
    toggle.setAttribute("aria-controls", panel.id);
    root.append(heading, panel);
    const item = { heading, toggle, dot, indicator, panel };
    panel.hidden = true;
    panel.setAttribute("aria-hidden", "true");
    panel.style.setProperty("display", "none", "important");
    indicator.textContent = "+";
    applyDictionarySourceState(item, false);
    return root;
  }

  function applyDictionarySourceState(item, active) {
    item.toggle.style.setProperty(
      "color",
      active ? "var(--owh-popup-text)" : "var(--owh-popup-muted)",
      "important"
    );
    item.dot.style.setProperty(
      "background",
      active ? "var(--owh-popup-dictionary-accent)" : "var(--owh-popup-muted)",
      "important"
    );
    item.dot.style.setProperty("opacity", active ? "1" : "0.55", "important");
  }

  function dictionarySourcePanelNode(source, index) {
    const panel = document.createElement("div");
    panel.setAttribute("role", "region");
    panel.setAttribute("data-owh-dictionary-source", source.sourceId);
    panel.setAttribute("data-owh-dictionary-source-index", String(index));
    applyImportantStyles(panel, {
      display: "grid",
      gap: "8px",
      margin: "0",
      padding: "9px 0 0",
      "min-width": "0"
    });
    panel.append(...source.entries.map(dictionaryEntryNode));
    return panel;
  }

  function dictionaryEntryNode(entry) {
    const card = document.createElement("article");
    card.setAttribute("data-owh-dictionary-entry", entry.headword);
    applyImportantStyles(card, {
      display: "grid",
      gap: "0",
      overflow: "hidden",
      margin: "0",
      padding: "0",
      border: "1px solid var(--owh-popup-divider)",
      "border-radius": "12px",
      background: "color-mix(in srgb, var(--owh-popup-surface) 72%, transparent)",
      color: "var(--owh-popup-text)",
      "min-width": "0"
    });
    card.append(dictionaryEntryHeaderNode(entry));

    const body = document.createElement("div");
    applyImportantStyles(body, {
      display: "grid",
      gap: "12px",
      margin: "0",
      padding: "11px",
      "min-width": "0"
    });
    if (entry.senses.length > 0) {
      entry.senses.forEach((sense) => body.append(dictionarySenseNode(sense)));
    } else {
      const empty = dictionaryParagraphNode("No definition returned.");
      empty.style.setProperty("color", "var(--owh-popup-muted)", "important");
      body.append(empty);
    }

    appendDictionaryPhraseSection(body, "Phrasal Verbs", entry.phrasalVerbs);
    appendDictionaryPhraseSection(body, "Phrases", entry.phrases);
    appendDictionaryPhraseSection(body, "Idioms", entry.idioms);
    appendDictionaryExtendedSections(body, entry);
    card.append(body);
    return card;
  }

  function dictionaryEntryHeaderNode(entry) {
    const header = document.createElement("header");
    applyImportantStyles(header, {
      display: "grid",
      gap: "7px",
      margin: "0",
      padding: "10px 11px",
      border: "0",
      "border-bottom": "1px solid var(--owh-popup-divider)",
      background: "var(--owh-popup-surface)",
      color: "var(--owh-popup-text)"
    });
    const row = document.createElement("div");
    row.setAttribute("data-owh-dictionary-entry-heading", "");
    applyImportantStyles(row, {
      display: "flex",
      "align-items": "center",
      "flex-wrap": "wrap",
      gap: "6px",
      margin: "0",
      padding: "0"
    });
    const headword = document.createElement("b");
    headword.setAttribute("data-owh-entry-title", "");
    headword.textContent = entry.headword;
    applyImportantStyles(headword, {
      margin: "0",
      color: "var(--owh-popup-text)",
      font: "700 15px/1.3 ui-serif, Georgia, Cambria, serif"
    });
    row.append(headword);
    if (entry.homnum !== undefined) {
      row.append(dictionaryMetaText(`#${entry.homnum}`));
    }
    if (entry.frequency !== undefined) {
      row.append(dictionaryChip(`Frequency ${entry.frequency}/5`, true));
    }
    if (entry.partOfSpeech) {
      row.append(dictionaryChip(entry.partOfSpeech, true));
    }
    const labels = dictionaryChipsNode([...entry.labels, ...entry.tags]);
    if (labels) {
      row.append(labels);
    }
    header.append(row);

    const pronunciation = dictionaryPronunciationNode(entry);
    if (pronunciation) {
      header.append(pronunciation);
    }
    const inflections = dictionaryInflectionsNode(entry.inflections);
    if (inflections) {
      header.append(inflections);
    }
    return header;
  }

  function dictionaryPronunciationNode(entry) {
    const items = [];
    if (entry.pronunciationUk) {
      items.push(["UK", entry.pronunciationUk]);
    }
    if (entry.pronunciationUs) {
      items.push(["US", entry.pronunciationUs]);
    }
    const primary = cleanDictionaryPronunciation(entry.pronunciation);
    const regionalValues = new Set(
      [entry.pronunciationUk, entry.pronunciationUs]
        .map(cleanDictionaryPronunciation)
        .filter(Boolean)
    );
    if (primary && !regionalValues.has(primary)) {
      items.push([items.length > 0 ? "IPA" : "", primary]);
    }
    if (items.length === 0) {
      return null;
    }

    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "flex",
      "flex-wrap": "wrap",
      "align-items": "center",
      gap: "5px 12px",
      margin: "0",
      padding: "0"
    });
    items.forEach(([marker, value]) => {
      const item = document.createElement("span");
      applyImportantStyles(item, {
        display: "inline-flex",
        "align-items": "center",
        gap: "5px",
        margin: "0",
        color: "var(--owh-popup-muted)",
        font: "12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace"
      });
      if (marker) {
        const label = document.createElement("b");
        label.textContent = marker;
        applyImportantStyles(label, {
          margin: "0",
          color: "var(--owh-popup-muted)",
          font: "700 9px/1.3 system-ui, sans-serif",
          "letter-spacing": "0.06em"
        });
        item.append(label);
      }
      const phonetic = cleanDictionaryPronunciation(value);
      item.append(document.createTextNode(`/${phonetic}/`));
      row.append(item);
    });
    return row;
  }

  function cleanDictionaryPronunciation(value) {
    return dictionaryText(value)?.replace(/^\/+|\/+$/g, "");
  }

  function dictionaryInflectionsNode(inflections) {
    if (typeof inflections === "string") {
      const text = dictionaryMetaText(inflections);
      text.style.setProperty("font-style", "italic", "important");
      return text;
    }
    if (!Array.isArray(inflections) || inflections.length === 0) {
      return null;
    }
    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "flex",
      "align-items": "center",
      "flex-wrap": "wrap",
      gap: "5px 8px",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-muted)",
      font: "11px/1.4 system-ui, sans-serif"
    });
    const title = dictionaryMetaText("Forms");
    title.style.setProperty("font-weight", "700", "important");
    title.style.setProperty("text-transform", "uppercase", "important");
    title.style.setProperty("letter-spacing", "0.06em", "important");
    row.append(title);
    inflections.forEach((inflection) => {
      const value = [
        inflection.form,
        inflection.label ? `(${inflection.label})` : "",
        inflection.tags.length > 0 ? `[${inflection.tags.map(dictionaryLabelText).join(", ")}]` : ""
      ].filter(Boolean).join(" ");
      if (value) {
        const form = dictionaryMetaText(value);
        form.style.setProperty("color", "var(--owh-popup-text)", "important");
        form.style.setProperty("font-family", "ui-serif, Georgia, Cambria, serif", "important");
        row.append(form);
      }
    });
    return row;
  }

  function dictionarySenseNode(sense) {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-owh-dictionary-sense", String(sense.index));
    applyImportantStyles(wrapper, {
      display: "grid",
      gap: "7px",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });
    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "grid",
      "grid-template-columns": "23px minmax(0, 1fr)",
      gap: "8px",
      "align-items": "start",
      margin: "0",
      padding: "0"
    });
    const index = document.createElement("span");
    index.textContent = String(sense.index);
    applyImportantStyles(index, {
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      width: "22px",
      height: "22px",
      margin: "0",
      padding: "0",
      "border-radius": "999px",
      background: "color-mix(in srgb, var(--owh-popup-accent) 14%, transparent)",
      color: "var(--owh-popup-accent)",
      font: "700 10px/1 system-ui, sans-serif"
    });
    const content = document.createElement("div");
    applyImportantStyles(content, {
      display: "grid",
      gap: "5px",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });
    const metaValues = [sense.partOfSpeech ?? sense.grammar, sense.domain].filter(Boolean);
    if (metaValues.length > 0) {
      const meta = dictionaryMetaText(metaValues.join(" · "));
      meta.style.setProperty("font-weight", "600", "important");
      content.append(meta);
    }
    if (sense.definition) {
      content.append(
        sense.definitionMarkdown
          ? popupMarkdownNode(sense.definition)
          : dictionaryParagraphNode(sense.definition)
      );
    }
    if (sense.translation) {
      content.append(dictionaryTranslationNode(sense.translation));
    }
    const additionalDefinitions = sense.definitions
      .filter((definition) => definition.text !== sense.definition)
      .slice(0, 4);
    additionalDefinitions.forEach((definition) => {
      const text = definition.markdown
        ? popupMarkdownNode(definition.text)
        : dictionaryParagraphNode(definition.text);
      text.style.setProperty("color", "var(--owh-popup-muted)", "important");
      text.style.setProperty("font-size", "12px", "important");
      content.append(text);
      if (definition.translation) {
        content.append(dictionaryTranslationNode(definition.translation));
      }
    });
    const labels = dictionaryChipsNode([...sense.labels, ...sense.tags]);
    if (labels) {
      content.append(labels);
    }
    const synonymChips = dictionaryChipsNode(
      sense.synonyms.map((synonym) => `synonym: ${synonym}`)
    );
    if (synonymChips) {
      content.append(synonymChips);
    }
    row.append(index, content);
    wrapper.append(row);

    if (sense.examples.length > 0) {
      const examples = dictionaryExamplesNode(sense.examples.slice(0, 1));
      examples.style.setProperty("margin-left", "31px", "important");
      wrapper.append(examples);
    }
    if (sense.collocations.length > 0) {
      const collocations = dictionaryChipsNode(
        sense.collocations.slice(0, 8).map((phrase) => phrase.phrase ?? phrase.pattern)
      );
      if (collocations) {
        collocations.style.setProperty("margin-left", "31px", "important");
        wrapper.append(collocations);
      }
    }
    return wrapper;
  }

  function dictionaryExamplesNode(examples) {
    const list = document.createElement("div");
    applyImportantStyles(list, {
      display: "grid",
      gap: "6px",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });
    examples.forEach((example) => {
      const item = document.createElement("div");
      applyImportantStyles(item, {
        display: "grid",
        gap: "2px",
        margin: "0",
        padding: "0 0 0 9px",
        border: "0",
        "border-left": "2px solid var(--owh-popup-divider)"
      });
      if (example.grammarPattern) {
        const grammar = dictionaryMetaText(example.grammarPattern);
        grammar.style.setProperty("font-family", "ui-monospace, SFMono-Regular, Consolas, monospace", "important");
        item.append(grammar);
      }
      if (example.text) {
        const text = dictionaryParagraphNode(example.text);
        text.style.setProperty("font-style", "italic", "important");
        item.append(text);
      }
      if (example.translation) {
        item.append(dictionaryTranslationNode(example.translation));
      }
      list.append(item);
    });
    return list;
  }

  function dictionaryTranslationNode(text) {
    const wrapper = document.createElement("div");
    applyImportantStyles(wrapper, {
      display: "grid",
      gap: "2px",
      margin: "0",
      padding: "0"
    });
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-dictionary-control", "translation");
    button.setAttribute("aria-expanded", "false");
    button.textContent = "Translate";
    applyDictionaryControlStyle(button, "link");
    const translation = dictionaryParagraphNode(text);
    translation.setAttribute("data-owh-dictionary-translation", "");
    translation.hidden = true;
    applyImportantStyles(translation, {
      display: "none",
      color: "var(--owh-popup-muted)",
      font: "12px/1.45 system-ui, sans-serif"
    });
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const expanded = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(expanded));
      button.textContent = expanded ? "Hide translation" : "Translate";
      translation.hidden = !expanded;
      translation.style.setProperty("display", expanded ? "block" : "none", "important");
      repositionDictionaryPopup(button);
    });
    wrapper.append(button, translation);
    return wrapper;
  }

  function appendDictionaryPhraseSection(parent, title, phrases) {
    if (!Array.isArray(phrases) || phrases.length === 0) {
      return;
    }
    const section = dictionarySubsectionNode(title);
    const list = document.createElement("div");
    applyImportantStyles(list, { display: "grid", gap: "6px", margin: "0", padding: "0" });
    phrases.slice(0, 12).forEach((phrase) => {
      const item = document.createElement("div");
      applyImportantStyles(item, {
        display: "grid",
        gap: "4px",
        margin: "0",
        padding: "7px 8px",
        "border-radius": "8px",
        background: "var(--owh-popup-surface)"
      });
      const line = document.createElement("p");
      applyImportantStyles(line, { margin: "0", padding: "0", color: "var(--owh-popup-text)" });
      if (phrase.phrase || phrase.pattern) {
        const phraseName = document.createElement("b");
        phraseName.textContent = phrase.phrase ?? phrase.pattern;
        applyImportantStyles(phraseName, {
          display: "inline",
          margin: "0 6px 0 0",
          color: "var(--owh-popup-accent)",
          font: "700 12px/1.45 system-ui, sans-serif"
        });
        line.append(phraseName);
      }
      if (phrase.definition) {
        line.append(document.createTextNode(phrase.definition));
      }
      if (line.textContent) {
        item.append(line);
      }
      if (phrase.translation) {
        item.append(dictionaryTranslationNode(phrase.translation));
      }
      const labels = dictionaryChipsNode(phrase.labels);
      if (labels) {
        item.append(labels);
      }
      if (phrase.examples.length > 0) {
        item.append(dictionaryExamplesNode(phrase.examples.slice(0, 3)));
      }
      list.append(item);
    });
    section.append(list);
    parent.append(section);
  }

  function appendDictionaryExtendedSections(parent, entry) {
    const etymology = dictionaryEtymologyNode(entry.etymology);
    if (etymology) {
      parent.append(dictionaryCollapsibleSectionNode("Word Origin", etymology));
    }
    const verbTable = dictionaryVerbTableNode(entry.verbTable);
    if (verbTable) {
      parent.append(dictionaryCollapsibleSectionNode("Verb Table", verbTable));
    }
    const thesaurus = dictionaryThesaurusNode(entry.thesaurus);
    if (thesaurus) {
      parent.append(dictionaryCollapsibleSectionNode("Thesaurus", thesaurus));
    }
    if (entry.collocations.length > 0) {
      const content = document.createElement("div");
      applyImportantStyles(content, { display: "grid", gap: "6px", margin: "0", padding: "0" });
      entry.collocations.slice(0, 12).forEach((collocation) => {
        const phrase = collocation.phrase ?? collocation.pattern;
        const details = [phrase, collocation.partOfSpeech, collocation.definition]
          .filter(Boolean)
          .join(" · ");
        if (details) {
          content.append(dictionaryParagraphNode(details));
        }
        if (collocation.examples.length > 0) {
          content.append(dictionaryExamplesNode(collocation.examples.slice(0, 3)));
        }
      });
      parent.append(
        dictionaryCollapsibleSectionNode("Collocations", content, entry.collocations.length)
      );
    }
    if (entry.extraExamples.length > 0) {
      parent.append(
        dictionaryCollapsibleSectionNode(
          "Extra Examples",
          dictionaryExamplesNode(entry.extraExamples.slice(0, 8)),
          entry.extraExamples.length
        )
      );
    }
  }

  function dictionaryEtymologyNode(value) {
    const directText = dictionaryText(value);
    if (directText) {
      return dictionaryParagraphNode(directText);
    }
    const etymology = dictionaryRecord(value);
    const fields = [
      dictionaryText(etymology.century),
      dictionaryText(etymology.origin) ? `from ${dictionaryText(etymology.origin)}` : undefined,
      dictionaryText(etymology.meaning),
      dictionaryText(etymology.note)
    ].filter(Boolean);
    return fields.length > 0 ? dictionaryParagraphNode(fields.join(" · ")) : null;
  }

  function dictionaryVerbTableNode(value) {
    const table = dictionaryRecord(value);
    const simpleForms = dictionaryVerbForms(table.simple_forms);
    const continuousForms = dictionaryVerbForms(table.continuous_forms);
    const lemma = dictionaryText(table.lemma);
    if (!lemma && simpleForms.length === 0 && continuousForms.length === 0) {
      return null;
    }
    const content = document.createElement("div");
    applyImportantStyles(content, { display: "grid", gap: "7px", margin: "0", padding: "0" });
    if (lemma) {
      content.append(dictionaryParagraphNode(`Base form: ${lemma}`));
    }
    if (simpleForms.length > 0) {
      content.append(dictionaryVerbFormsNode("Simple Forms", simpleForms));
    }
    if (continuousForms.length > 0) {
      content.append(dictionaryVerbFormsNode("Continuous Forms", continuousForms));
    }
    return content;
  }

  function dictionaryVerbForms(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawForm) => {
        const form = dictionaryRecord(rawForm);
        const valueText = dictionaryText(form.form);
        if (!valueText) {
          return null;
        }
        return {
          tense: dictionaryText(form.tense),
          auxiliary: dictionaryText(form.auxiliary),
          form: valueText
        };
      })
      .filter(Boolean);
  }

  function dictionaryVerbFormsNode(title, forms) {
    const section = document.createElement("div");
    applyImportantStyles(section, { display: "grid", gap: "3px", margin: "0", padding: "0" });
    section.append(dictionarySectionLabel(title));
    forms.slice(0, 8).forEach((form) => {
      section.append(
        dictionaryMetaText(
          [form.tense ? `${form.tense}:` : "", form.auxiliary, form.form].filter(Boolean).join(" ")
        )
      );
    });
    return section;
  }

  function dictionaryThesaurusNode(value) {
    const thesaurus = dictionaryRecord(value);
    const entries = Array.isArray(thesaurus.entries) ? thesaurus.entries : [];
    const wordSets = dictionaryStrings(thesaurus.word_sets);
    if (entries.length === 0 && wordSets.length === 0) {
      return null;
    }
    const content = document.createElement("div");
    applyImportantStyles(content, { display: "grid", gap: "7px", margin: "0", padding: "0" });
    const topic = dictionaryText(thesaurus.topic);
    if (topic) {
      content.append(dictionaryMetaText(topic));
    }
    entries.slice(0, 8).forEach((rawEntry) => {
      const entry = dictionaryRecord(rawEntry);
      const word = dictionaryText(entry.word);
      const definition = dictionaryText(entry.definition);
      if (word || definition) {
        content.append(dictionaryParagraphNode([word, definition].filter(Boolean).join(" · ")));
      }
      const examples = dictionaryStrings(entry.examples);
      if (examples.length > 0) {
        content.append(dictionaryExamplesNode(examples.map((text) => ({ text }))));
      }
    });
    const chips = dictionaryChipsNode(wordSets.slice(0, 20));
    if (chips) {
      content.append(chips);
    }
    return content;
  }

  function dictionaryCollapsibleSectionNode(title, content, count) {
    const section = dictionarySubsectionNode();
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-dictionary-control", "details");
    button.setAttribute("aria-expanded", "false");
    button.textContent = `${title}${count ? ` (${count})` : ""}`;
    applyDictionaryControlStyle(button, "details");
    content.hidden = true;
    content.style.setProperty("display", "none", "important");
    content.style.setProperty("margin-top", "7px", "important");
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const expanded = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(expanded));
      content.hidden = !expanded;
      content.style.setProperty("display", expanded ? "grid" : "none", "important");
      repositionDictionaryPopup(button);
    });
    section.append(button, content);
    return section;
  }

  function dictionarySubsectionNode(title) {
    const section = document.createElement("section");
    applyImportantStyles(section, {
      display: "grid",
      gap: "7px",
      margin: "2px 0 0",
      padding: "10px 0 0",
      border: "0",
      "border-top": "1px solid var(--owh-popup-divider)"
    });
    if (title) {
      section.append(dictionarySectionLabel(title));
    }
    return section;
  }

  function dictionarySectionLabel(text) {
    const label = document.createElement("span");
    label.textContent = text;
    applyImportantStyles(label, {
      display: "block",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-muted)",
      font: "700 10px/1.3 system-ui, sans-serif",
      "text-transform": "uppercase",
      "letter-spacing": "0.08em"
    });
    return label;
  }

  function dictionaryChipsNode(values) {
    const labels = dictionaryUniqueStrings(values);
    if (labels.length === 0) {
      return null;
    }
    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "flex",
      "flex-wrap": "wrap",
      gap: "4px",
      margin: "0",
      padding: "0"
    });
    labels.forEach((label) => row.append(dictionaryChip(dictionaryLabelText(label))));
    return row;
  }

  function dictionaryChip(text, emphasized = false) {
    const chip = document.createElement("span");
    chip.textContent = text;
    applyImportantStyles(chip, {
      display: "inline-flex",
      "align-items": "center",
      margin: "0",
      padding: "2px 6px",
      border: "1px solid var(--owh-popup-divider)",
      "border-radius": "5px",
      background: emphasized
        ? "color-mix(in srgb, var(--owh-popup-accent) 11%, transparent)"
        : "var(--owh-popup-surface)",
      color: emphasized ? "var(--owh-popup-accent)" : "var(--owh-popup-muted)",
      font: "10px/1.3 system-ui, sans-serif"
    });
    return chip;
  }

  function dictionaryLabelText(value) {
    return String(value ?? "").replace(/_/g, " ");
  }

  function dictionaryParagraphNode(text) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    applyImportantStyles(paragraph, {
      display: "block",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-text)",
      font: "13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif",
      "overflow-wrap": "anywhere",
      "white-space": "normal"
    });
    return paragraph;
  }

  function dictionaryMetaText(text) {
    const meta = document.createElement("span");
    meta.textContent = text;
    applyImportantStyles(meta, {
      display: "inline",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-muted)",
      font: "10.5px/1.4 system-ui, sans-serif"
    });
    return meta;
  }

  function applyDictionaryControlStyle(button, kind) {
    const base = {
      appearance: "none",
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      position: "relative",
      inset: "auto",
      margin: "0",
      border: "0",
      color: "var(--owh-popup-muted)",
      cursor: "pointer",
      font: "600 10.5px/1.3 system-ui, sans-serif"
    };
    if (kind === "source") {
      Object.assign(base, {
        "justify-content": "flex-start",
        flex: "1 1 auto",
        gap: "8px",
        "min-width": "0",
        width: "auto",
        padding: "3px 0",
        background: "transparent",
        font: "700 14px/1.35 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
      });
    } else if (kind === "details") {
      Object.assign(base, {
        "justify-content": "flex-start",
        width: "100%",
        padding: "0",
        background: "transparent",
        "text-transform": "uppercase",
        "letter-spacing": "0.08em"
      });
    } else {
      Object.assign(base, {
        "justify-content": "flex-start",
        width: "fit-content",
        padding: "0",
        background: "transparent",
        color: "var(--owh-popup-accent)",
        font: "600 10px/1.35 system-ui, sans-serif"
      });
    }
    applyImportantStyles(button, base);
  }

  function applyImportantStyles(node, values) {
    for (const [property, value] of Object.entries(values)) {
      node.style.setProperty(property, value, "important");
    }
  }

  function repositionDictionaryPopup(node) {
    const popup = node.closest("[data-owh-popup]");
    const anchorRect = popup ? popupAnchorRects.get(popup) : null;
    if (popup && anchorRect) {
      positionPopup(popup, anchorRect);
    }
  }

  function providerErrorsNode(errors) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-provider-errors", "");
    const title = document.createElement("strong");
    title.textContent = "Provider issues";
    const list = document.createElement("ul");
    for (const error of errors.slice(0, 3)) {
      const item = document.createElement("li");
      item.textContent = `${error.source}: ${error.message}`;
      list.append(item);
    }
    section.append(title, list);
    applyPopupSectionStyle(section);
    applyProviderErrorsStyle(section);
    return section;
  }

  function applyProviderErrorsStyle(section) {
    const style = section.style;
    style.setProperty("gap", "4px", "important");
    style.setProperty("margin", "6px 0 0", "important");
    style.setProperty("padding", "8px 10px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-left", "2px solid var(--owh-popup-warning)", "important");
    style.setProperty("border-radius", "8px", "important");
    style.setProperty("background", "var(--owh-popup-warning-surface)", "important");
    style.setProperty("color", "var(--owh-popup-muted)", "important");
    const title = section.querySelector("strong");
    if (title) {
      title.style.setProperty("margin", "0", "important");
      title.style.setProperty("color", "var(--owh-popup-warning)", "important");
      title.style.setProperty("font", "600 11px/1.3 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    }
    const list = section.querySelector("ul");
    if (list) {
      list.style.setProperty("font", "12px/1.45 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    }
  }

  function errorNode(response, onRetry) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);
    const message = document.createElement("p");
    if (response.status === 401) {
      message.textContent = "Authentication required.";
    } else if (response.status === "timeout") {
      message.textContent = "Lookup timed out.";
    } else if (response.status === "extension-context") {
      message.textContent = "Extension was reloaded. Refresh this page.";
    } else {
      message.textContent = response.error ?? "Lookup failed.";
    }
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    applyButtonStyle(retry);
    retry.addEventListener("click", (event) => {
      const capability = issueTrustedOperationCapability(event, "lookup");
      if (capability) {
        onRetry(capability);
      }
    });

    const actions = document.createElement("div");
    actions.style.setProperty("display", "flex", "important");
    actions.style.setProperty("gap", "8px", "important");
    actions.append(retry);
    wrapper.append(message);
    if (Array.isArray(response.errors) && response.errors.length > 0) {
      wrapper.append(providerErrorsNode(response.errors));
    }
    wrapper.append(actions);
    return wrapper;
  }

  function applyHighlightStyle(highlight) {
    const style = highlight.style;
    style.setProperty("display", "inline", "important");
    style.setProperty("pointer-events", "auto", "important");
    style.setProperty("background", "#ffe66d", "important");
    style.setProperty("border-bottom", "2px solid #0f766e", "important");
    style.setProperty("border-radius", "2px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("padding", "0 1px", "important");
  }

  function applyPopupStyle(popup, tone) {
    const style = popup.style;
    const dark = tone === "dark";
    const palette = dark
      ? {
          "--owh-popup-text": "rgba(248, 252, 253, 0.96)",
          "--owh-popup-muted": "rgba(211, 226, 232, 0.70)",
          "--owh-popup-surface": "rgba(255, 255, 255, 0.07)",
          "--owh-popup-surface-hover": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-divider": "rgba(255, 255, 255, 0.14)",
          "--owh-popup-dictionary-accent": "#aab4b9",
          "--owh-popup-border": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-button-border": "rgba(255, 255, 255, 0.18)",
          "--owh-popup-highlight": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-accent": "#c5cdd1",
          "--owh-popup-warning": "#b8c0c4",
          "--owh-popup-warning-surface": "rgba(255, 255, 255, 0.055)"
        }
      : {
          "--owh-popup-text": "rgba(12, 24, 31, 0.94)",
          "--owh-popup-muted": "rgba(54, 75, 85, 0.72)",
          "--owh-popup-surface": "rgba(255, 255, 255, 0.46)",
          "--owh-popup-surface-hover": "rgba(255, 255, 255, 0.72)",
          "--owh-popup-divider": "rgba(54, 65, 72, 0.14)",
          "--owh-popup-dictionary-accent": "#7a858b",
          "--owh-popup-border": "rgba(46, 69, 79, 0.13)",
          "--owh-popup-button-border": "rgba(72, 82, 88, 0.22)",
          "--owh-popup-highlight": "rgba(255, 255, 255, 0.68)",
          "--owh-popup-accent": "#58646a",
          "--owh-popup-warning": "#687278",
          "--owh-popup-warning-surface": "rgba(80, 90, 96, 0.065)"
        };
    for (const [property, value] of Object.entries(palette)) {
      style.setProperty(property, value, "important");
    }
    style.setProperty("display", "grid", "important");
    style.setProperty("align-items", "start", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("isolation", "isolate", "important");
    style.setProperty("width", "min(420px, calc(100vw - 16px))", "important");
    style.setProperty("height", "auto", "important");
    style.setProperty("max-height", "calc(100vh - 16px)", "important");
    style.setProperty("overflow", "auto", "important");
    style.setProperty("overscroll-behavior", "contain", "important");
    style.setProperty("min-height", "66px", "important");
    style.setProperty("padding", "18px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-border)", "important");
    style.setProperty("border-radius", "20px", "important");
    style.setProperty("background", dark ? "rgba(18, 21, 24, 0.76)" : "rgba(236, 238, 240, 0.76)", "important");
    style.setProperty("backdrop-filter", "blur(16px) saturate(1.16) brightness(1.02)", "important");
    style.setProperty("-webkit-backdrop-filter", "blur(16px) saturate(1.16) brightness(1.02)", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "0 18px 48px rgba(0, 0, 0, 0.38), 0 3px 10px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.16)"
        : "0 18px 48px rgba(18, 37, 46, 0.20), 0 3px 10px rgba(18, 37, 46, 0.11), inset 0 1px 0 rgba(255, 255, 255, 0.82)",
      "important"
    );
    style.setProperty("color", "var(--owh-popup-text)", "important");
    style.setProperty("color-scheme", dark ? "dark" : "light", "important");
    style.setProperty("font", "13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("text-rendering", "optimizeLegibility", "important");
  }

  function applyPopupContentStyle(content) {
    const style = content.style;
    content.setAttribute("data-owh-popup-content", "");
    style.setProperty("display", "grid", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("gap", "14px", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "0", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("backdrop-filter", "none", "important");
    style.setProperty("-webkit-backdrop-filter", "none", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
  }

  function applyPopupSectionStyle(section) {
    const style = section.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "3px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
    for (const paragraph of section.querySelectorAll("p, ul")) {
      paragraph.style.setProperty("margin", "0", "important");
      paragraph.style.setProperty("padding", "0", "important");
    }
    for (const list of section.querySelectorAll("ul")) {
      list.style.setProperty("padding-left", "16px", "important");
    }
  }

  function applyPopupStageStyle(stage) {
    const style = stage.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "2px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    const title = stage.querySelector("b");
    if (title) {
      title.style.setProperty("font", "600 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
      title.style.setProperty("color", "var(--owh-popup-muted)", "important");
    }
  }

  function applyButtonStyle(button) {
    const style = button.style;
    button.setAttribute("data-owh-popup-action", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("min-height", "30px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "600 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("padding", "6px 11px", "important");
  }

  function applyContextStageActionsStyle(actions) {
    const style = actions.style;
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("gap", "8px", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("margin", "8px 0 0", "important");
    style.setProperty("padding", "0", "important");
  }

  function applyContextStageToggleStyle(button) {
    const style = button.style;
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("appearance", "none", "important");
    style.setProperty("flex", "1 1 0", "important");
    style.setProperty("gap", "6px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("min-height", "32px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "6px 10px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "var(--owh-popup-accent)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "600 11.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyContextStageToggleIconStyle(icon) {
    const style = icon.style;
    style.setProperty("display", "block", "important");
    style.setProperty("width", "14px", "important");
    style.setProperty("height", "14px", "important");
    style.setProperty("flex", "0 0 14px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "1.8", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
  }

  function applyPopupWordbookToggleStyle(button) {
    const style = button.style;
    button.setAttribute("data-owh-popup-wordbook-toggle", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("gap", "0", "important");
    style.setProperty("position", "absolute", "important");
    style.setProperty("z-index", "3", "important");
    style.setProperty("top", "14px", "important");
    style.setProperty("right", "14px", "important");
    style.setProperty("bottom", "auto", "important");
    style.setProperty("left", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "24px", "important");
    style.setProperty("min-width", "24px", "important");
    style.setProperty("height", "24px", "important");
    style.setProperty("min-height", "24px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "0", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("vertical-align", "middle", "important");
  }

  function applyPopupWordbookToggleIconStyle(icon) {
    const style = icon.style;
    style.setProperty("display", "block", "important");
    style.setProperty("width", "18px", "important");
    style.setProperty("height", "18px", "important");
    style.setProperty("flex", "0 0 18px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("pointer-events", "none", "important");
  }

  function applyLookupActionsStyle(actions, tone, filterId, width) {
    const style = actions.style;
    const dark = tone === "dark";
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("overflow", "hidden", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("isolation", "isolate", "important");
    style.setProperty(
      "border",
      dark ? "1px solid rgba(255, 255, 255, 0.28)" : "1px solid rgba(46, 69, 79, 0.16)",
      "important"
    );
    style.setProperty("border-radius", "999px", "important");
    style.setProperty(
      "background",
      dark
        ? "rgba(8, 14, 18, 0.46)"
        : "rgba(242, 248, 250, 0.56)",
      "important"
    );
    style.setProperty("background-clip", "padding-box", "important");
    const backdropFilter = filterId
      ? `blur(0.5px) url(#${filterId}) blur(3.5px) saturate(1.12) brightness(1.02)`
      : "blur(10px) saturate(1.18)";
    style.setProperty("backdrop-filter", backdropFilter, "important");
    style.setProperty("-webkit-backdrop-filter", backdropFilter, "important");
    style.setProperty("color", dark ? "rgba(248, 252, 253, 0.94)" : "rgba(12, 24, 31, 0.88)", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "0 5px 16px rgba(0, 0, 0, 0.28), 0 1px 2px rgba(0, 0, 0, 0.18)"
        : "0 5px 16px rgba(18, 37, 46, 0.14), 0 1px 2px rgba(18, 37, 46, 0.10)",
      "important"
    );
    style.setProperty("width", `${width}px`, "important");
    style.setProperty("height", "36px", "important");
    style.setProperty("padding", "1px", "important");
    style.setProperty("font", "600 12px/1 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyLookupTriggerStyle(button) {
    const style = button.style;
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("flex", "0 0 32px", "important");
    style.setProperty("width", "32px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("max-width", "none", "important");
    style.setProperty("height", "100%", "important");
    style.setProperty("min-height", "0", "important");
    style.setProperty("max-height", "none", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "inherit", "important");
  }

  function applyQuickMarkKnownStyle(button, expanded) {
    applyLookupTriggerStyle(button);
    const style = button.style;
    style.setProperty("justify-content", expanded ? "flex-start" : "center", "important");
    style.setProperty("gap", expanded ? "6px" : "0", "important");
    style.setProperty("flex-basis", expanded ? "112px" : "32px", "important");
    style.setProperty("width", expanded ? "112px" : "32px", "important");
    style.setProperty("padding", expanded ? "0 10px 0 9px" : "0", "important");
  }

  function applyQuickActionLabelStyle(label, visible) {
    const style = label.style;
    style.setProperty("display", visible ? "block" : "none", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("white-space", "nowrap", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("font", "inherit", "important");
  }

  function applyLookupTriggerIconStyle(svg) {
    const style = svg.style;
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("width", "17px", "important");
    style.setProperty("height", "17px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("filter", "drop-shadow(0 1px 1px rgba(0, 0, 0, 0.18))", "important");
  }

  function applyLookupActionDividerStyle(divider, tone) {
    const style = divider.style;
    const dark = tone === "dark";
    style.setProperty("display", "block", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "2", "important");
    style.setProperty("flex", "0 0 1px", "important");
    style.setProperty("width", "1px", "important");
    style.setProperty("height", "16px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty(
      "background",
      dark
        ? "rgba(255, 255, 255, 0.14)"
        : "rgba(12, 24, 31, 0.12)",
      "important"
    );
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("pointer-events", "none", "important");
  }

  function applyLookupTriggerSheenStyle(sheen, tone) {
    const style = sheen.style;
    const dark = tone === "dark";
    style.setProperty("position", "absolute", "important");
    style.setProperty("inset", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "inset 0 1px 0 rgba(255, 255, 255, 0.42), inset 0 -1px 0 rgba(0, 0, 0, 0.18)"
        : "inset 0 1px 0 rgba(255, 255, 255, 0.78), inset 0 -1px 0 rgba(14, 35, 44, 0.10)",
      "important"
    );
    style.setProperty("pointer-events", "none", "important");
  }

  function ensureShadowStyle(root) {
    if (root.getElementById?.(SHADOW_STYLE_ID)) {
      return;
    }
    const style = document.createElement("style");
    style.id = SHADOW_STYLE_ID;
    style.textContent = `
      .${HIGHLIGHT_CLASS} {
        display: inline !important;
        background: #ffe66d !important;
        border-bottom: 2px solid #0f766e !important;
        border-radius: 2px !important;
        color: #111827 !important;
        cursor: help !important;
        opacity: 1 !important;
        padding: 0 1px !important;
        text-shadow: none !important;
        -webkit-text-fill-color: #111827 !important;
      }
    `;
    root.append(style);
  }

  function positionPopup(popup, rect) {
    popupAnchorRects.set(popup, rect);
    refreshPopupLiquidGlassFilter(popup);
    const space = interactionPositioningSpace(popup, rect);
    rect = space.rect;
    const margin = 8;
    const popupHeight = popup.offsetHeight || popup.getBoundingClientRect().height;
    const spaceBelow = space.height - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const preferredTop = popup.dataset.owhPlacement === "above"
      ? rect.top - popupHeight - margin
      : popupHeight <= spaceBelow || spaceBelow >= spaceAbove
        ? rect.bottom + margin
        : rect.top - popupHeight - margin;
    const top = Math.max(margin, Math.min(space.height - popupHeight - margin, preferredTop));
    const left = Math.max(margin, Math.min(space.width - popup.offsetWidth - margin, rect.left));
    popup.style.setProperty("position", space.position, "important");
    popup.style.setProperty("top", `${top}px`, "important");
    popup.style.setProperty("left", `${left}px`, "important");
  }

  function positionLookupTrigger(button, rect) {
    const space = interactionPositioningSpace(button, rect);
    rect = space.rect;
    const margin = 8;
    const gap = 4;
    const spaceAbove = rect.top - margin;
    const spaceBelow = space.height - rect.bottom - margin;
    const preferredTop =
      spaceAbove >= button.offsetHeight + gap || spaceAbove >= spaceBelow
        ? rect.top - button.offsetHeight - gap
        : rect.bottom + gap;
    const top = Math.max(
      margin,
      Math.min(space.height - button.offsetHeight - margin, preferredTop)
    );
    const left = Math.max(margin, Math.min(space.width - button.offsetWidth - margin, rect.left));
    button.style.setProperty("position", space.position, "important");
    button.style.setProperty("top", `${top}px`, "important");
    button.style.setProperty("left", `${left}px`, "important");
  }

  function interactionPositioningSpace(node, viewportRect) {
    const captionPortalChild = node.hasAttribute("data-owh-caption-portal-child");
    const portal = captionPortalChild ? currentCaptionPortal : null;
    if (!portal || portal.mode === "document") {
      return {
        rect: viewportRect,
        width: window.innerWidth,
        height: window.innerHeight,
        position: "fixed"
      };
    }
    try {
      const quad = portal.viewportToLocal(viewportRect);
      const left = Math.min(quad.p1.x, quad.p2.x, quad.p3.x, quad.p4.x);
      const top = Math.min(quad.p1.y, quad.p2.y, quad.p3.y, quad.p4.y);
      const right = Math.max(quad.p1.x, quad.p2.x, quad.p3.x, quad.p4.x);
      const bottom = Math.max(quad.p1.y, quad.p2.y, quad.p3.y, quad.p4.y);
      return {
        rect: { left, top, right, bottom, width: right - left, height: bottom - top },
        width: portal.root.clientWidth || portal.host.clientWidth || window.innerWidth,
        height: portal.root.clientHeight || portal.host.clientHeight || window.innerHeight,
        position: "absolute"
      };
    } catch {
      textSourceRuntime?.invalidateGeometry("ui-coordinate-conversion-failed");
      return {
        rect: viewportRect,
        width: window.innerWidth,
        height: window.innerHeight,
        position: "fixed"
      };
    }
  }

  function rangeFromPoint(x, y) {
    if (document.caretRangeFromPoint) {
      return document.caretRangeFromPoint(x, y);
    }
    if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      if (!position) {
        return null;
      }
      const range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.collapse(true);
      return range;
    }
    return null;
  }

  function rectForRange(range, fallbackX, fallbackY) {
    const rect = range.getBoundingClientRect();
    if (rect.width || rect.height) {
      return rect;
    }
    return {
      top: fallbackY,
      right: fallbackX,
      bottom: fallbackY,
      left: fallbackX,
      width: 0,
      height: 0
    };
  }

  function rectForSelectionRange(range, anchorPoint) {
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0);
    const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      return null;
    }
    if (isFinitePoint(anchorPoint)) {
      return {
        top: anchorPoint.y,
        right: anchorPoint.x,
        bottom: anchorPoint.y,
        left: anchorPoint.x,
        width: 0,
        height: 0
      };
    }
    return rect;
  }

  function isFinitePoint(point) {
    return Number.isFinite(point?.x) && Number.isFinite(point?.y);
  }

  function tokenAtOffset(text, offset) {
    TOKEN_RE.lastIndex = 0;
    for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
      const start = match.index;
      const end = match.index + match[0].length;
      if (offset >= start && offset <= end) {
        return {
          text: match[0],
          start,
          end
        };
      }
    }
    return null;
  }

  function isSingleToken(value) {
    TOKEN_RE.lastIndex = 0;
    const match = TOKEN_RE.exec(value);
    const matched = Boolean(match && match.index === 0 && match[0].length === value.length);
    TOKEN_RE.lastIndex = 0;
    return matched;
  }

  function scheduleSelectionLookupTrigger(anchorPoint) {
    window.clearTimeout(selectionLookupTimer);
    selectionLookupTimer = window.setTimeout(() => {
      const target = lookupTargetFromSelection(anchorPoint);
      if (target) {
        showLookupTrigger(target);
        return;
      }
      closeLookupTrigger();
    }, SELECTION_LOOKUP_DEBOUNCE_MS);
  }

  function isLookupSelectionText(text) {
    if (!text || text.length > MAX_SELECTION_LOOKUP_CHARS || !/[A-Za-z]/.test(text)) {
      return false;
    }
    return isSingleToken(text) || /\s/.test(text);
  }

  function normalizeSelectedText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function textContextForNode(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const text = element?.closest?.("p, li, article, section, main")?.textContent ?? element?.textContent ?? "";
    return text.replace(/\s+/g, " ").trim().slice(0, 280);
  }

  function nearestSentence(target) {
    const text = target.closest("p, li, article, section, main")?.textContent ?? target.textContent ?? "";
    return text.replace(/\s+/g, " ").trim().slice(0, 280);
  }

  function opaqueKeyFromPayload(payload, source) {
    return String(
      payload?.opaqueWordbookKey ??
      payload?.wordbook?.opaqueWordbookKey ??
      `${normalizedWordbookSource(source)}:default`
    );
  }

  function normalizedWordbookSource(source) {
    if (source === "lumoralingo" || source === "mock-backend") {
      return source;
    }
    return "local";
  }

  function cloneWordbookEntries(value) {
    return Array.isArray(value) ? value.map(cloneWordbookEntry).filter((entry) => entry !== null) : [];
  }

  function cloneWordbookEntry(entry) {
    if (typeof entry === "string") {
      return entry;
    }
    if (!entry || typeof entry !== "object") {
      return null;
    }
    return {
      ...entry,
      ...(Array.isArray(entry.variants) ? { variants: [...entry.variants] } : {})
    };
  }

  function entryCanonical(entry) {
    return normalize(typeof entry === "string" ? entry : entry?.canonical ?? entry?.surface ?? "");
  }

  function entryIsHighlightable(entry) {
    return typeof entry === "string" || Boolean(
      entry && entry.highlight !== false && entry.status !== "mastered" && entry.status !== "ignored"
    );
  }

  function matcherContentIdentity(effective, source, key) {
    const serializeEntry = (entry) => typeof entry === "string"
      ? [normalize(entry), "", "", true, []]
      : [
          entryCanonical(entry),
          String(entry?.id ?? ""),
          String(entry?.status ?? ""),
          entry?.highlight !== false,
          arrayOfStrings(entry?.variants).map(normalize).sort()
        ];
    return JSON.stringify({
      source: normalizedWordbookSource(source),
      key,
      revision: selectedWordbook.revision,
      words: effective.words.map(serializeEntry),
      phrases: effective.phrases.map(serializeEntry),
      mastered: Array.from(effective.mastered).sort()
    });
  }

  function fallbackBuildHighlightMatcher(input) {
    const words = buildVocabulary((input.words ?? []).filter((entry) => typeof entry !== "string"));
    const phrases = new Map();
    for (const entry of input.phrases ?? []) {
      const canonical = entryCanonical(entry);
      if (!canonical || !canonical.includes(" ") || !entryIsHighlightable(entry)) {
        continue;
      }
      phrases.set(canonical, {
        wordId: typeof entry === "string" ? `phrase:${canonical}` : entry.id,
        canonical,
        surface: canonical,
        kind: "phrase"
      });
    }
    return { words, phrases };
  }

  function fallbackFindTextMatches(text, matcher, options = {}) {
    const matches = [];
    const canonicalFilter = options.onlyCanonical ? normalize(options.onlyCanonical) : null;
    TOKEN_RE.lastIndex = 0;
    for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
      const token = match[0];
      const vocabularyMatch = matcher?.words?.get(normalize(token));
      if (!vocabularyMatch || (canonicalFilter && normalize(vocabularyMatch.canonical) !== canonicalFilter)) {
        continue;
      }
      matches.push({
        start: match.index,
        end: match.index + token.length,
        text: token,
        lowerText: normalize(token),
        wordId: vocabularyMatch.wordId,
        canonical: vocabularyMatch.canonical,
        kind: vocabularyMatch.kind ?? "word"
      });
    }
    TOKEN_RE.lastIndex = 0;
    return matches;
  }

  function isTopFrame() {
    try {
      return window.top === window;
    } catch {
      return false;
    }
  }

  function percentile(values, p) {
    if (values.length === 0) {
      return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[index];
  }

  function recordRuntimeMetric(samples, value) {
    samples.push(value);
    if (samples.length > RUNTIME_METRIC_SAMPLE_LIMIT) {
      samples.splice(0, samples.length - RUNTIME_METRIC_SAMPLE_LIMIT);
    }
  }

  function normalize(value) {
    if (CORE?.normalizeSurface) {
      return CORE.normalizeSurface(value);
    }
    return String(value ?? "")
      .trim()
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/gu, " ")
      .toLocaleLowerCase("en-US");
  }

  function arrayOfStrings(value) {
    return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
  }
})();
