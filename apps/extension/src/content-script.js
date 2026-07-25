import { createCaptionHistoryWindow } from "./content/caption-history.js";
import { captionSpanContinuationKind } from "./content/caption-selection-continuity.js";
import {
  captureClientRectAnchor,
  resolveClientRectAnchor
} from "./content/selection-anchor.js";
import {
  captionLookupActivationTolerance,
  captionLookupPointerupRejection
} from "./content/caption-lookup-gesture.js";
import { createLookupView } from "./content/lookup-view.js";
import { createLookupSurface } from "./content/lookup-surface.js";
import { createDomHighlighter } from "./content/dom-highlighter.js";
import { createLookupTransport, lookupTokensEqual, sendMessage, targetTokensEqual } from "./content/lookup-transport.js";
import { createLookupTimeline, hashDiagnosticIdentity } from "./content/lookup-timeline.js";
import {
  createEmptyYouTubeCaptionDiagnostics,
  createRuntimeDiagnostics,
  isExactTextSourceTestFixture
} from "./content/runtime-diagnostics.js";

(() => {
  const CORE = globalThis.__OWH_CORE_HIGHLIGHTER__ ?? null;
  const BUILD_MODE = ["prod", "dev", "test"].includes(globalThis.__OWH_BUILD_CONFIG__?.mode)
    ? globalThis.__OWH_BUILD_CONFIG__.mode
    : "prod";
  const BUILD_ID = String(globalThis.__OWH_BUILD_CONFIG__?.buildId ?? `${BUILD_MODE}-unknown`);
  const EXTENSION_VERSION = String(chrome.runtime.getManifest?.().version ?? "unknown");
  const CONTENT_SCRIPT_INSTANCE_ID = globalThis.crypto?.randomUUID?.() ??
    `content-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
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
      onInvalidate: (reason, detail) => enqueueRuntimeUiEvent("invalidate", reason, detail),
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
  const QUICK_MARK_KNOWN_USED_KEY = "quickMarkKnownUsed";
  const TOKEN_RE = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);
  const MUTATION_DEBOUNCE_MS = 40;
  const SELECTION_LOOKUP_DEBOUNCE_MS = 80;
  const CAPTION_HOVER_INTENT_MS = 150;
  const CAPTION_CLICK_DRAG_THRESHOLD_PX = 4;
  const CAPTION_LOOKUP_POINTER_TOLERANCE_PX = 8;
  const CAPTION_LOOKUP_TOUCH_SLOP_PX = 24;
  const CAPTION_LOOKUP_GESTURE_DEADMAN_MS = 10_000;
  const CAPTION_LOOKUP_RETARGETED_CLICK_WINDOW_MS = 250;
  const LOOKUP_TIMELINE_EVENT_LIMIT = 256;
  const HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS = 140;
  const MAX_SELECTION_LOOKUP_CHARS = 500;
  const WRAP_CHUNK_TEXT_NODE_COUNT = 100;
  const TRUSTED_OPERATION_MAX_AGE_MS = 1000;
  const DISPOSE_DIAGNOSTICS_POLL_MS = 50;
  const DISPOSE_DIAGNOSTICS_SETTLE_TIMEOUT_MS = 1500;
  const RUNTIME_METRIC_SAMPLE_LIMIT = 512;
  const GEOMETRY_DIAGNOSTICS_INTERVAL_MS = 250;
  const CAPTION_HOVER_HIGHLIGHT_NAME = "owh-caption-hover";
  const CAPTION_LEARNING_HIGHLIGHT_NAME = "owh-caption-learning";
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
    "lookupPopupTheme",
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
    lookupPopupTheme: "light",
    diagnosticsEnabled: false,
    opaqueWordbookKey: ""
  };
  let latestPopupRequestId = 0;
  let activePopupHandle = null;
  let activeLookupTrigger = null;
  let activeLookupTriggerSignature = "";
  let activeLookupHandle = null;
  let activeLookupPointerPress = null;
  let lookupTriggerCloseTimer = 0;
  let quickMarkKnownUsed = false;
  let highlightingDisabled = true;
  let highlightLookupHandlersInstalled = false;
  let doubleClickLookupInstalled = false;
  let popupDismissHandlersInstalled = false;
  let selectionLookupTimer = 0;
  let contextProgressFrame = 0;
  let pendingContextProgress = null;
  let suppressHoverLookupUntil = 0;
  let suppressPlayerToggleUntil = 0;
  let learningOperationIndex = 0;
  let interactionIndex = 0;
  let transportRequestIndex = 0;
  let activeToolbarUnmount = null;
  let activePopupUnmount = null;
  let activePopupElement = null;
  let nativeCaptionHoverHandle = null;
  let pointerCaptionHandle = null;
  let captionPointerGesture = null;
  let stationaryCaptionExit = null;
  let pendingCaptionHoverContinuation = null;
  let pendingCaptionSelectionRebindHandle = null;
  let pendingCaptionSelectionMigration = null;
  let activeLookupSelectionSnapshot = null;
  let activeCaptionLookupOperation = null;
  let suppressedCaptionLookupClick = null;
  let committedCaptionLookupClickSuppression = null;
  let captionLookupSelectionIndex = 0;
  let captionLookupOperationIndex = 0;
  let captionLookupAttemptIndex = 0;
  let captionLookupButtonIndex = 0;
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

  const pendingLearningMutations = new Map();
  const retainedCaptionLearningSelections = new Map();
  const hoverLookupDurations = [];
  const popupRenderDurations = [];
  const popupAnchorRects = new WeakMap();
  const legacyHandleUnregister = new WeakMap();
  const legacyHandleByElement = new WeakMap();
  const popupInteractionHoldRoots = new WeakSet();
  const popupLearningContexts = new WeakMap();
  const captionLookupSnapshotByHandle = new WeakMap();
  const lookupButtonMetadata = new WeakMap();
  const lookupAttemptByPointerId = new Map();
  const trustedOperationCapabilities = new WeakSet();
  const consumedTrustedOperationCapabilities = new WeakSet();
  const captionHistoryHandles = new Set();
  const captionHistory = createCaptionHistoryWindow({
    document,
    window,
    contextLimit: 280,
    resolveMatches: resolveCaptionHistoryMatches,
    createWordHandle: createCaptionHistoryWordHandle,
    onContextChange: refreshCaptionLookupContexts
  });

  const {
    applyButtonStyle,
    applyHighlightStyle,
    applyLookupActionDividerStyle,
    applyLookupActionsStyle,
    applyLookupTriggerIconStyle,
    applyLookupTriggerSheenStyle,
    applyLookupTriggerStyle,
    applyPopupContentStyle,
    applyPopupSectionStyle,
    applyPopupStyle,
    applyPopupWordbookToggleIconStyle,
    applyPopupWordbookToggleStyle,
    applyQuickActionLabelStyle,
    applyQuickMarkKnownStyle,
    contextExplanationNode,
    ensureShadowStyle,
    errorNode,
    expandedContextStageIds,
    providerErrorsNode,
    resultNode,
    singleProviderResultNode,
    syncProviderDictionaryAccordion
  } = createLookupView({
    appendLearningActionButtons,
    issueTrustedOperationCapability,
    popupAnchorRects,
    positionPopup,
    highlightClass: HIGHLIGHT_CLASS,
    shadowStyleId: SHADOW_STYLE_ID
  });

  const {
    ensureLiquidGlassFilter,
    lookupActionDivider,
    lookupSurfaceTone,
    lookupTriggerIcon,
    lookupTriggerSheen,
    lookupTriggerSignature,
    markKnownTriggerIcon,
    refreshPopupLiquidGlassFilter
  } = createLookupSurface({
    applyLookupActionDividerStyle,
    applyLookupTriggerIconStyle,
    applyLookupTriggerSheenStyle,
    preferredTargetRect
  });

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

  let domHighlighter;
  const lookupTimeline = createLookupTimeline({
    diagnostics,
    buildId: BUILD_ID,
    extensionVersion: EXTENSION_VERSION,
    contentScriptInstanceId: CONTENT_SCRIPT_INSTANCE_ID,
    eventLimit: LOOKUP_TIMELINE_EVENT_LIMIT,
    getContext: getLookupTimelineContext,
    writeDiagnostics: () => domHighlighter?.writeDiagnostics?.()
  });
  const recordLookupTimeline = lookupTimeline.record;
  const freezeLookupIncident = lookupTimeline.freezeIncident;
  const runtimeDiagnosticsState = Object.freeze({
    get captionActualHighlights() { return captionActualHighlights; },
    set captionActualHighlights(value) { captionActualHighlights = value; },
    get captionPauseIntentStartedAt() { return captionPauseIntentStartedAt; },
    set captionPauseIntentStartedAt(value) { captionPauseIntentStartedAt = value; },
    get captionResumeStartedAt() { return captionResumeStartedAt; },
    set captionResumeStartedAt(value) { captionResumeStartedAt = value; },
    get currentCaptionFrame() { return currentCaptionFrame; },
    set currentCaptionFrame(value) {
      if (value) {
        acceptCaptionHistoryFrame(value);
      } else {
        captionHistory.markFrameUnavailable(captionHistoryGeometry(currentCaptionFrame));
      }
      currentCaptionFrame = value;
      if (value) {
        queueMicrotask(() => {
          if (currentCaptionFrame === value) {
            ensureCaptionLookupOperationPlaybackHold("frame");
            restorePendingCaptionSelectionInteraction();
          }
        });
      }
    },
    get currentCaptionHandles() { return currentCaptionHandles; },
    set currentCaptionHandles(value) {
      currentCaptionHandles = value;
      refreshCaptionLookupContexts();
      syncCaptionLearningVisual();
      ensureCaptionLookupOperationPlaybackHold("handles");
      restorePendingCaptionSelectionInteraction();
      syncCaptionTargetVisual();
    },
    get currentCaptionPortal() { return currentCaptionPortal; },
    set currentCaptionPortal(value) {
      currentCaptionPortal = value;
      captionHistory.setPortal(value);
      handleCaptionLookupPortalChange(value);
    },
    get diagnosticsEnabled() { return diagnosticsEnabled; },
    get highlightMatcher() { return highlightMatcher; }
  });
  const runtimeDiagnostics = createRuntimeDiagnostics({
    core: CORE,
    diagnostics,
    disposePollMs: DISPOSE_DIAGNOSTICS_POLL_MS,
    disposeSettleTimeoutMs: DISPOSE_DIAGNOSTICS_SETTLE_TIMEOUT_MS,
    fallbackFindTextMatches,
    geometryIntervalMs: GEOMETRY_DIAGNOSTICS_INTERVAL_MS,
    highlightClass: HIGHLIGHT_CLASS,
    invalidateCaptionInteractions,
    normalize,
    percentile,
    recordLookupTimeline,
    recordRuntimeMetric,
    refreshDiagnostics: (...args) => domHighlighter.refreshDiagnostics(...args),
    repositionActiveInteractionUi,
    requestDocumentRescan: (...args) => domHighlighter.requestDocumentRescan(...args),
    restoreCaptionHoverContinuation,
    runtimeConfigState,
    scanGuard,
    state: runtimeDiagnosticsState,
    textSourceRuntime,
    textSourceTestBridge,
    writeDiagnostics: (...args) => domHighlighter.writeDiagnostics(...args)
  });
  const {
    handleRuntimeUiEvent,
    syncRuntimeDiagnosticsPublicationGeneration,
    syncYouTubeRuntimeDiagnostics
  } = runtimeDiagnostics;

  const highlighterState = Object.freeze({
    get activeLookupTrigger() { return activeLookupTrigger; },
    get activePopupElement() { return activePopupElement; },
    get captionActualHighlights() { return captionActualHighlights; },
    get diagnosticsEnabled() { return diagnosticsEnabled; },
    get highlightMatcher() { return highlightMatcher; },
    get highlightingDisabled() { return highlightingDisabled; },
    get runtimeDiagnosticsSourceReady() { return runtimeDiagnostics.sourceReady; },
    get vocabulary() { return vocabulary; }
  });
  domHighlighter = createDomHighlighter({
    applyHighlightStyle,
    closeInvalidInteractionTargets,
    closeLookupTrigger,
    closePopup,
    closePopupIfTargetDetached,
    core: CORE,
    diagnostics,
    diagnosticsId: DIAGNOSTICS_ID,
    ensureShadowStyle,
    expectedId: EXPECTED_ID,
    getHighlightCountForCanonical: highlightCountForCanonical,
    highlightClass: HIGHLIGHT_CLASS,
    legacyHandleByElement,
    legacyHandleUnregister,
    logLearningEvent,
    mutationDebounceMs: MUTATION_DEBOUNCE_MS,
    nodeInsideReservedPlayer,
    normalize,
    onPopupDetached: handlePopupViewDetached,
    percentile,
    registerLegacyHighlightTarget,
    scanGuard,
    skipTags: SKIP_TAGS,
    state: highlighterState,
    syncRuntimeDiagnosticsPublicationGeneration,
    textSourceRuntime,
    wrapChunkTextNodeCount: WRAP_CHUNK_TEXT_NODE_COUNT
  });
  const {
    collectMatchingElements,
    collectTextNodes,
    highlightTextNodes,
    installMutationObserver,
    installOpenShadowRootObservers,
    legacyScanDecision,
    refreshDiagnostics,
    rescanForCanonical,
    scanRoot,
    scheduleMutationScan,
    shouldSkipNode,
    writeDiagnostics
  } = domHighlighter;
  const lookupTransport = createLookupTransport({
    cancelScheduledContextProgress,
    diagnostics,
    getLatestPopupRequestId: () => latestPopupRequestId,
    interactionHandleIsCurrent,
    onTransportEvent: handleLookupTransportEvent,
    writeDiagnostics
  });
  const {
    cancelActiveLookup,
    dropStaleLookupMessage,
    lookupEnvelopeIsCurrent,
    lookupMessage,
    startLookup
  } = lookupTransport;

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
  window.addEventListener("blur", (event) => {
    const operation = activeCaptionLookupOperation;
    const preserveArmedLookup = operation?.status === "ARMED_POINTER";
    recordLookupTimeline("input-window-blur", {
      reasonCode: preserveArmedLookup
        ? "armed-lookup-preserved"
        : event.isTrusted
          ? "window-blur-pointer-cleared"
          : "window-blur-untrusted-ignored",
      attemptId: operation?.attemptId ?? null,
      operationId: operation?.id ?? null,
      pointerId: operation?.pointerId ?? null,
      pointerType: operation?.pointerType ?? null,
      isTrusted: event.isTrusted
    });
    if (!event.isTrusted) {
      return;
    }
    cancelCaptionPointerInteraction({
      preserveLookupTrigger: preserveArmedLookup
    });
  }, true);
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
    domHighlighter.clearPendingRoots();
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
      lookupPopupTheme: firstLookupPopupTheme(
        payload?.lookupPopupTheme,
        config.lookupPopupTheme,
        runtimeConfigState.lookupPopupTheme
      ),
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
      next.lookupPopupTheme !== previous.lookupPopupTheme ||
      next.diagnosticsEnabled !== previous.diagnosticsEnabled ||
      next.opaqueWordbookKey !== previous.opaqueWordbookKey;
    const siteChanged = next.siteEnabled !== previous.siteEnabled;
    const featureChanged = next.youtubeCaptionsEnabled !== previous.youtubeCaptionsEnabled;
    const popupThemeChanged = next.lookupPopupTheme !== previous.lookupPopupTheme;
    const scopeChanged = Boolean(
      next.opaqueWordbookKey &&
      previous.opaqueWordbookKey &&
      next.opaqueWordbookKey !== previous.opaqueWordbookKey
    );
    Object.assign(runtimeConfigState, next, { initialized: true });
    diagnosticsEnabled = next.diagnosticsEnabled;
    if (popupThemeChanged) {
      refreshActiveLookupPopupTheme();
    }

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

  function firstLookupPopupTheme(...values) {
    return values.find((value) => value === "light" || value === "dark") ?? "light";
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
    domHighlighter.clearPendingRoots();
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
    syncCaptionLearningVisual();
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

  function enqueueRuntimeUiEvent(type, ...args) {
    if (!runtimeUiReady) {
      pendingRuntimeUiEvents.push({ type, args });
      return;
    }
    handleRuntimeUiEvent(type, ...args);
  }

  function getLookupTimelineContext() {
    const snapshot = textSourceRuntime?.snapshot ?? null;
    const operation = activeCaptionLookupOperation;
    const stableMediaKey = snapshot?.stableMediaKey?.key ??
      textSourceRuntime?.scanGuard?.route?.routeKey ?? "";
    const operationMediaKey = operation?.stableMediaKey?.key ??
      operation?.mediaIdentity?.routeKey ?? "";
    const playback = snapshot?.playback ?? null;
    let videoPaused = null;
    try {
      const video = scanGuard.player?.querySelector?.("video");
      videoPaused = video instanceof HTMLVideoElement ? video.paused : null;
    } catch {
      videoPaused = null;
    }
    return {
      attemptId: operation?.attemptId ?? null,
      operationId: operation?.id ?? null,
      requestId: operation?.requestId ?? null,
      viewId: operation?.viewId ?? null,
      operationMediaKeyHash: operationMediaKey ? hashDiagnosticIdentity(operationMediaKey) : null,
      currentMediaKeyHash: stableMediaKey ? hashDiagnosticIdentity(stableMediaKey) : null,
      pageGeneration: snapshot?.pageGeneration ?? null,
      playerGeneration: snapshot?.infrastructureIdentity?.playerGeneration ??
        scanGuard.playerGeneration ?? null,
      videoGeneration: snapshot?.videoGeneration ?? null,
      mediaEpoch: snapshot?.mediaEpoch ?? null,
      sourceGeneration: snapshot?.sourceGeneration ?? null,
      portalId: currentCaptionPortal?.id ??
        currentCaptionPortal?.root?.dataset?.owhPortalId ?? null,
      portalConnected: currentCaptionPortal?.root?.isConnected ?? false,
      popupConnected: activePopupElement?.isConnected ?? false,
      toolbarConnected: activeLookupTrigger?.isConnected ?? false,
      intentState: operation?.intentState ?? operation?.status ?? "IDLE",
      requestState: operation?.requestState ?? "NOT_STARTED",
      viewState: operation?.viewState ?? (activePopupElement?.isConnected ? "VISIBLE" : "ABSENT"),
      visualState: operation?.visualState ?? (operation?.visualHandle ? "ANCHORED" : "DETACHED"),
      playbackIntentState: snapshot?.lookupPlaybackIntent?.state ??
        (playback?.holdReasons?.includes?.("lookup-operation") ? "HELD" : "RELEASED"),
      playbackState: playback?.state ?? null,
      playbackOwned: playback?.owned ?? null,
      holdReasons: Array.from(playback?.holdReasons ?? []),
      videoPaused
    };
  }

  function handleLookupTransportEvent(event, detail = {}) {
    const identity = detail.identity ?? null;
    const operationId = identity?.lookupToken?.target?.source === "youtube-caption-operation"
      ? identity.lookupToken.target.operationId
      : activeCaptionLookupOperation?.id ?? null;
    recordLookupTimeline(event, {
      reasonCode: detail.reason ?? detail.response?.status ?? null,
      attemptId: activeCaptionLookupOperation?.id === operationId
        ? activeCaptionLookupOperation.attemptId
        : null,
      operationId,
      requestId: identity?.transportRequestId ?? null,
      viewId: activeCaptionLookupOperation?.id === operationId
        ? activeCaptionLookupOperation.viewId
        : null
    });
  }

  function handleCaptionLookupPortalChange(portal) {
    const operation = activeCaptionLookupOperation;
    if (!operation?.popup || !captionLookupOperationIsActive(operation)) {
      return;
    }
    recordLookupTimeline(portal ? "portal-available" : "portal-unavailable", {
      attemptId: operation.attemptId,
      operationId: operation.id,
      requestId: operation.requestId,
      viewId: operation.viewId,
      targetConnected: operation.popup.isConnected
    });
    if (portal || !operation.popup.isConnected) {
      void remountCaptionLookupOperationView(
        operation,
        portal ? "portal-generation-changed" : "portal-unavailable"
      );
    }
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

  function frozenRect(rect) {
    if (!rect) {
      return null;
    }
    const left = Number(rect.left);
    const top = Number(rect.top);
    const right = Number(rect.right);
    const bottom = Number(rect.bottom);
    if (![left, top, right, bottom].every(Number.isFinite)) {
      return null;
    }
    return Object.freeze({
      x: Number.isFinite(Number(rect.x)) ? Number(rect.x) : left,
      y: Number.isFinite(Number(rect.y)) ? Number(rect.y) : top,
      left,
      top,
      right,
      bottom,
      width: Number.isFinite(Number(rect.width)) ? Number(rect.width) : Math.max(0, right - left),
      height: Number.isFinite(Number(rect.height)) ? Number(rect.height) : Math.max(0, bottom - top)
    });
  }

  function pointInsideFrozenRect(point, rect, tolerance = 0) {
    return Boolean(
      isFinitePoint(point) &&
      rect &&
      point.x >= rect.left - tolerance &&
      point.x <= rect.right + tolerance &&
      point.y >= rect.top - tolerance &&
      point.y <= rect.bottom + tolerance
    );
  }

  function captureCaptionLookupMediaIdentity() {
    if (
      typeof __OWH_TEST_BUILD__ !== "undefined" &&
      __OWH_TEST_BUILD__ &&
      isExactTextSourceTestFixture(textSourceTestBridge) &&
      document.documentElement.getAttribute("data-owh-test-caption-snapshot-failure") === "true"
    ) {
      return null;
    }
    const snapshot = textSourceRuntime?.snapshot;
    const routeKey = String(
      snapshot?.stableMediaKey?.routeMediaKey ??
      textSourceRuntime?.scanGuard?.route?.routeKey ??
      ""
    );
    if (!snapshot || !routeKey) {
      return null;
    }
    const pageGeneration = Number(snapshot.pageGeneration ?? 0);
    return Object.freeze({
      routeKey,
      pageGeneration,
      videoGeneration: Number(snapshot.videoGeneration ?? 0),
      mediaEpoch: Number(snapshot.mediaEpoch ?? 0),
      stableMediaKey: Object.freeze({
        site: String(snapshot.stableMediaKey?.site ?? "youtube"),
        routeMediaKey: routeKey,
        contentEpoch: Number(snapshot.stableMediaKey?.contentEpoch ?? pageGeneration),
        key: String(snapshot.stableMediaKey?.key ?? `youtube:${pageGeneration}:${routeKey}`)
      })
    });
  }

  function captionLookupMediaIdentityIsCurrent(identity) {
    const snapshot = textSourceRuntime?.snapshot;
    const currentKey = String(
      snapshot?.stableMediaKey?.key ??
      (snapshot
        ? `youtube:${Number(snapshot.pageGeneration ?? 0)}:${String(
            textSourceRuntime?.scanGuard?.route?.routeKey ?? ""
          )}`
        : "")
    );
    const expectedKey = String(
      identity?.stableMediaKey?.key ??
      (identity
        ? `youtube:${Number(identity.pageGeneration ?? 0)}:${String(identity.routeKey ?? "")}`
        : "")
    );
    return Boolean(identity && snapshot && currentKey && currentKey === expectedKey);
  }

  function createCaptionLookupSelectionSnapshot(handle, rect) {
    if (!isCaptionHandle(handle)) {
      return null;
    }
    const mediaIdentity = captureCaptionLookupMediaIdentity();
    const anchorRect = frozenRect(rect);
    if (!mediaIdentity || !anchorRect) {
      return null;
    }
    const selection = {
      id: `caption-selection-snapshot:${++captionLookupSelectionIndex}`,
      mediaIdentity,
      stableMediaKey: mediaIdentity.stableMediaKey,
      payload: Object.freeze({
        wordId: handle.wordId ?? "",
        canonical: normalize(handle.canonical),
        matchedText: String(handle.matchedText ?? ""),
        matchKind: handle.matchKind ?? "word",
        contextText: String(handle.contextText ?? "").slice(0, 280)
      }),
      anchorRect,
      visualHandle: handle
    };
    captionLookupSnapshotByHandle.set(handle, selection);
    return selection;
  }

  function currentCaptionLookupVisualHandle(operation) {
    const handle = operation?.visualHandle ?? null;
    return handle && interactionHandleIsCurrent(handle) ? handle : null;
  }

  function createCaptionLookupOperation(selection, inputType, gesture = {}) {
    if (!selection || !captionLookupMediaIdentityIsCurrent(selection.mediaIdentity)) {
      return null;
    }
    const ordinal = ++captionLookupOperationIndex;
    const id = `caption-lookup-operation:${ordinal}`;
    const mediaKeyHash = hashDiagnosticIdentity(selection.stableMediaKey?.key ?? selection.mediaIdentity.routeKey);
    const operation = {
      id,
      attemptId: gesture.attemptId ?? null,
      selection,
      stableMediaKey: selection.stableMediaKey,
      mediaIdentity: selection.mediaIdentity,
      payload: selection.payload,
      status: inputType === "pointer" ? "ARMED_POINTER" : "ARMED_ACTIVATION",
      intentState: "ARMED",
      requestState: "NOT_STARTED",
      viewState: "ABSENT",
      visualState: selection.visualHandle ? "ANCHORED" : "DETACHED",
      playbackIntentState: "ACQUIRING",
      pointerId: gesture.pointerId ?? null,
      pointerType: gesture.pointerType ?? null,
      pointerStart: gesture.pointerStart ?? null,
      buttonRect: gesture.buttonRect ?? null,
      maxMovement: 0,
      commitCount: 0,
      timer: 0,
      visualHandle: selection.visualHandle,
      retainedCaptionOrigin: isCaptionHistoryHandle(selection.visualHandle),
      visualInteractionIds: new Set([
        selection.visualHandle?.token?.interactionId,
        ...Array.from(
          selection.visualHandle?.selectedHandles ?? [],
          (handle) => handle?.token?.interactionId
        )
      ].filter(Boolean)),
      visualRanges: Object.freeze(captionTextHighlightRanges(
        Array.from(selection.visualHandle?.selectedHandles ?? [selection.visualHandle]),
        true
      )),
      anchorRect: selection.anchorRect,
      viewId: `caption-lookup-view:${ordinal}`,
      popup: null,
      requestId: null,
      requestIdentity: null,
      requestController: null,
      remountPromise: null,
      requestToken: Object.freeze({
        source: "youtube-caption-operation",
        interactionId: id,
        matchId: `lookup-operation:${ordinal}`,
        operationId: id,
        mediaKeyHash
      }),
      actionSubject: null
    };
    const actionSubject = {
      lookupOrigin: "youtube-caption",
      wordId: operation.payload.wordId || undefined,
      canonical: operation.payload.canonical,
      matchedText: operation.payload.matchedText,
      matchKind: operation.payload.matchKind,
      contextText: operation.payload.contextText,
      getActionPolicy() {
        return currentActionPolicy(actionSubject);
      }
    };
    operation.actionSubject = actionSubject;
    return operation;
  }

  function captionLookupOperationPreferredRect(operation, pointer) {
    const visual = currentCaptionLookupVisualHandle(operation);
    if (visual) {
      try {
        return visual.anchor?.getPreferredRect?.(pointer) ?? operation.anchorRect;
      } catch {
        // Fall through to the immutable selection rectangle.
      }
    }
    return operation?.anchorRect ?? null;
  }

  function recordCaptionLookupOperationEvent(event, operation, detail = {}) {
    recordLookupTimeline(event === "arm" ? "arm-success" : event, {
      reasonCode: detail.reason ?? null,
      attemptId: operation?.attemptId ?? null,
      operationId: operation?.id ?? null,
      requestId: operation?.requestId ?? null,
      viewId: operation?.viewId ?? null,
      selectionId: operation?.selection?.id ?? null,
      pointerId: operation?.pointerId ?? null,
      pointerType: operation?.pointerType ?? null,
      targetConnected: detail.targetConnected ?? null,
      operationMediaKeyHash: operation?.stableMediaKey?.key
        ? hashDiagnosticIdentity(operation.stableMediaKey.key)
        : null
    });
  }

  function captionLookupOperationMatchesSelection(operation, selection) {
    return Boolean(operation && selection && operation.selection.id === selection.id);
  }

  function lookupButtonMetadataFromEvent(event) {
    for (const node of event.composedPath?.() ?? [event.target].filter(Boolean)) {
      const metadata = lookupButtonMetadata.get(node);
      if (metadata) {
        return metadata;
      }
    }
    return null;
  }

  function beginCaptionLookupAttempt(event, metadata) {
    const attempt = {
      id: `caption-lookup-attempt:${++captionLookupAttemptIndex}`,
      buttonId: metadata?.buttonId ?? null,
      selectionId: metadata?.selectionSnapshot?.id ?? null,
      pointerId: event.pointerId,
      pointerType: String(event.pointerType ?? "unknown"),
      startedAt: performance.now(),
      metadata
    };
    lookupAttemptByPointerId.set(event.pointerId, attempt);
    recordLookupTimeline("input-pointerdown-window-capture", {
      attemptId: attempt.id,
      selectionId: attempt.selectionId,
      buttonId: attempt.buttonId,
      pointerId: event.pointerId,
      pointerType: attempt.pointerType,
      button: event.button,
      isPrimary: event.isPrimary,
      isTrusted: event.isTrusted,
      snapshotAvailable: Boolean(metadata?.selectionSnapshot),
      targetConnected: metadata?.button?.isConnected ?? null
    });
    return attempt;
  }

  function captionLookupAttemptForEvent(event) {
    return lookupAttemptByPointerId.get(event.pointerId) ?? null;
  }

  function recordCaptionLookupInputEvent(name, event, detail = {}) {
    const attempt = captionLookupAttemptForEvent(event);
    const metadata = lookupButtonMetadataFromEvent(event) ?? attempt?.metadata ?? null;
    recordLookupTimeline(name, {
      attemptId: attempt?.id ?? null,
      selectionId: metadata?.selectionSnapshot?.id ?? attempt?.selectionId ?? null,
      buttonId: metadata?.buttonId ?? attempt?.buttonId ?? null,
      operationId: activeCaptionLookupOperation?.attemptId === attempt?.id
        ? activeCaptionLookupOperation.id
        : null,
      pointerId: event.pointerId,
      pointerType: String(event.pointerType ?? attempt?.pointerType ?? "unknown"),
      button: event.button,
      isPrimary: event.isPrimary,
      isTrusted: event.isTrusted,
      snapshotAvailable: Boolean(metadata?.selectionSnapshot),
      targetConnected: metadata?.button?.isConnected ?? null,
      ...detail
    });
  }

  function finishCaptionLookupAttempt(event) {
    const attempt = captionLookupAttemptForEvent(event);
    if (!attempt) {
      return;
    }
    try {
      if (document.documentElement.hasPointerCapture?.(event.pointerId)) {
        document.documentElement.releasePointerCapture?.(event.pointerId);
      }
    } catch {
      // The browser already released capture while the toolbar was rebuilding.
    }
    window.setTimeout(() => {
      if (lookupAttemptByPointerId.get(event.pointerId) === attempt) {
        lookupAttemptByPointerId.delete(event.pointerId);
      }
    }, 0);
  }

  function acquireCaptionLookupPlaybackIntent(operation, reason = "arm") {
    const acquired = Boolean(textSourceRuntime?.acquireLookupPlaybackIntent?.(
      operation.id,
      operation.stableMediaKey
    ));
    operation.playbackIntentState = acquired ? "HELD" : "REJECTED";
    recordLookupTimeline(acquired ? "playback-pin-acquired" : "playback-pin-rejected", {
      reasonCode: reason,
      attemptId: operation.attemptId,
      operationId: operation.id,
      playbackIntentState: operation.playbackIntentState,
      operationMediaKeyHash: hashDiagnosticIdentity(operation.stableMediaKey?.key ?? "")
    });
    return acquired;
  }

  function releaseCaptionLookupPlaybackIntent(operation, reason) {
    if (!operation || operation.playbackIntentState === "RELEASED") {
      return;
    }
    textSourceRuntime?.releaseLookupPlaybackIntent?.(
      operation.id,
      operation.stableMediaKey,
      reason
    );
    operation.playbackIntentState = "RELEASED";
    recordLookupTimeline("playback-pin-release", {
      reasonCode: reason,
      attemptId: operation.attemptId,
      operationId: operation.id,
      requestId: operation.requestId,
      viewId: operation.viewId,
      playbackIntentState: "RELEASED"
    });
  }

  function armCaptionLookupPointerOperation(event, selection, actions, button) {
    if (
      !event.isTrusted ||
      event.button !== 0 ||
      event.isPrimary === false ||
      activeLookupTrigger !== actions ||
      activeLookupSelectionSnapshot !== selection
    ) {
      return false;
    }
    if (suppressedCaptionLookupClick?.selectionId === selection.id) {
      suppressedCaptionLookupClick = null;
    }
    if (activeCaptionLookupOperation) {
      cancelCaptionLookupOperation(activeCaptionLookupOperation, "superseded-by-pointerdown");
    }
    const buttonRect = frozenRect(button.getBoundingClientRect());
    const attempt = captionLookupAttemptForEvent(event);
    recordLookupTimeline("arm-attempt", {
      attemptId: attempt?.id ?? null,
      selectionId: selection.id,
      buttonId: attempt?.buttonId ?? null,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      button: event.button,
      isPrimary: event.isPrimary,
      isTrusted: event.isTrusted,
      snapshotAvailable: true,
      targetConnected: button.isConnected
    });
    const operation = createCaptionLookupOperation(selection, "pointer", {
      attemptId: attempt?.id ?? null,
      pointerId: event.pointerId,
      pointerType: String(event.pointerType ?? "unknown"),
      pointerStart: Object.freeze({ x: event.clientX, y: event.clientY }),
      buttonRect
    });
    if (!operation || !buttonRect) {
      return false;
    }
    activeCaptionLookupOperation = operation;
    if (!acquireCaptionLookupPlaybackIntent(operation, "pointer-arm")) {
      cancelCaptionLookupOperation(operation, "playback-pin-rejected", { restoreToolbarHold: false });
      return false;
    }
    operation.timer = window.setTimeout(() => {
      if (activeCaptionLookupOperation === operation && operation.status === "ARMED_POINTER") {
        suppressCaptionLookupClick(operation.selection.id, false, operation.pointerId);
        cancelCaptionLookupOperation(operation, "pointer-gesture-timeout");
      }
    }, CAPTION_LOOKUP_GESTURE_DEADMAN_MS);
    recordCaptionLookupOperationEvent("arm", operation, {
      targetConnected: button.isConnected
    });
    return true;
  }

  function trackCaptionLookupPointerMotion(event) {
    const operation = activeCaptionLookupOperation;
    if (
      !operation ||
      operation.status !== "ARMED_POINTER" ||
      operation.pointerId !== event.pointerId ||
      !operation.pointerStart
    ) {
      return;
    }
    const movementDistance = Math.hypot(
      event.clientX - operation.pointerStart.x,
      event.clientY - operation.pointerStart.y
    );
    operation.maxMovement = Math.max(operation.maxMovement, movementDistance);
  }

  function suppressCaptionLookupClick(selectionId, clearAfterCurrentTask = true, pointerId = null) {
    const marker = { selectionId, pointerId };
    suppressedCaptionLookupClick = marker;
    if (!clearAfterCurrentTask) {
      return;
    }
    window.setTimeout(() => {
      if (suppressedCaptionLookupClick === marker) {
        suppressedCaptionLookupClick = null;
      }
    }, 0);
  }

  function settleSuppressedCaptionLookupClickAfterPointer(event) {
    const marker = suppressedCaptionLookupClick;
    if (!marker || marker.pointerId !== event.pointerId) {
      return;
    }
    window.setTimeout(() => {
      if (suppressedCaptionLookupClick === marker) {
        suppressedCaptionLookupClick = null;
      }
    }, 0);
  }

  function suppressRetargetedCaptionLookupClick(event, operation) {
    const marker = {
      attemptId: operation.attemptId,
      point: { x: event.clientX, y: event.clientY },
      expiresAt: performance.now() + CAPTION_LOOKUP_RETARGETED_CLICK_WINDOW_MS
    };
    committedCaptionLookupClickSuppression = marker;
    // YouTube can delay the trusted activation click into a later task after rebuilding
    // captions. Keep the one-shot correlation alive for its full bounded window.
    window.setTimeout(() => {
      if (committedCaptionLookupClickSuppression === marker) {
        committedCaptionLookupClickSuppression = null;
      }
    }, CAPTION_LOOKUP_RETARGETED_CLICK_WINDOW_MS);
  }

  function consumeRetargetedCaptionLookupClick(event) {
    const marker = committedCaptionLookupClickSuppression;
    if (
      !marker ||
      performance.now() > marker.expiresAt ||
      Math.hypot(event.clientX - marker.point.x, event.clientY - marker.point.y) > 2
    ) {
      return false;
    }
    committedCaptionLookupClickSuppression = null;
    recordLookupTimeline("input-click-retargeted-suppressed", {
      reasonCode: "committed-pointer-activation",
      attemptId: marker.attemptId,
      isTrusted: event.isTrusted
    });
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }

  function completeCaptionLookupPointerOperation(event) {
    const operation = activeCaptionLookupOperation;
    if (
      !operation ||
      operation.status !== "ARMED_POINTER" ||
      operation.pointerId !== event.pointerId
    ) {
      return false;
    }
    trackCaptionLookupPointerMotion(event);
    const point = { x: event.clientX, y: event.clientY };
    const insideFrozenRect = pointInsideFrozenRect(
      point,
      operation.buttonRect,
      captionLookupActivationTolerance(
        operation.pointerType,
        CAPTION_LOOKUP_POINTER_TOLERANCE_PX,
        CAPTION_LOOKUP_TOUCH_SLOP_PX
      )
    );
    const rejectionReason = captionLookupPointerupRejection({
      isTrusted: event.isTrusted,
      button: event.button,
      pointerType: operation.pointerType,
      movementDistance: operation.maxMovement,
      touchPenSlop: CAPTION_LOOKUP_TOUCH_SLOP_PX,
      insideFrozenRect,
      mediaCurrent: captionLookupMediaIdentityIsCurrent(operation.mediaIdentity)
    });
    if (rejectionReason) {
      recordLookupTimeline("commit-rejected", {
        reasonCode: rejectionReason,
        attemptId: operation.attemptId,
        operationId: operation.id,
        pointerId: event.pointerId,
        pointerType: operation.pointerType,
        button: event.button,
        isPrimary: event.isPrimary,
        isTrusted: event.isTrusted,
        movementDistance: operation.maxMovement,
        insideFrozenRect
      });
      suppressCaptionLookupClick(operation.selection.id);
      cancelCaptionLookupOperation(operation, rejectionReason);
      return true;
    }
    const capability = issueTrustedOperationCapability(event, "lookup");
    if (!capability) {
      suppressCaptionLookupClick(operation.selection.id);
      cancelCaptionLookupOperation(operation, "pointerup-unauthorized");
      return true;
    }
    suppressRetargetedCaptionLookupClick(event, operation);
    commitCaptionLookupOperation(operation, capability, "pointerup");
    return true;
  }

  function activateCaptionLookupFromClick(event, selection) {
    if (!event.isTrusted || !selection) {
      return false;
    }
    if (suppressedCaptionLookupClick?.selectionId === selection.id) {
      suppressedCaptionLookupClick = null;
      return true;
    }
    const current = activeCaptionLookupOperation;
    if (captionLookupOperationMatchesSelection(current, selection)) {
      if (current.intentState === "COMMITTED") {
        return true;
      }
      if (current.status === "ARMED_POINTER") {
        const capability = issueTrustedOperationCapability(event, "lookup");
        if (!capability) {
          cancelCaptionLookupOperation(current, "click-unauthorized");
          return true;
        }
        commitCaptionLookupOperation(current, capability, "click-fallback");
        return true;
      }
    } else if (current) {
      cancelCaptionLookupOperation(current, "superseded-by-click");
    }
    const capability = issueTrustedOperationCapability(event, "lookup");
    if (!capability) {
      return false;
    }
    const attemptId = `caption-lookup-attempt:${++captionLookupAttemptIndex}`;
    recordLookupTimeline("input-click-activation", {
      attemptId,
      selectionId: selection.id,
      isTrusted: event.isTrusted,
      snapshotAvailable: true,
      targetConnected: event.currentTarget?.isConnected ?? null
    });
    const operation = createCaptionLookupOperation(
      selection,
      event.detail === 0 ? "keyboard-or-accessibility" : "click-fallback",
      { attemptId }
    );
    if (!operation) {
      return false;
    }
    activeCaptionLookupOperation = operation;
    if (!acquireCaptionLookupPlaybackIntent(operation, "activation-arm")) {
      cancelCaptionLookupOperation(operation, "playback-pin-rejected", { restoreToolbarHold: false });
      return false;
    }
    recordCaptionLookupOperationEvent("arm", operation, {
      targetConnected: event.currentTarget?.isConnected ?? null
    });
    commitCaptionLookupOperation(operation, capability, "click");
    return true;
  }

  function commitCaptionLookupOperation(operation, capability, reason) {
    const rejectionReason = activeCaptionLookupOperation !== operation
      ? "operation-not-active"
      : !["ARMED_POINTER", "ARMED_ACTIVATION"].includes(operation.status)
        ? "intent-not-armed"
        : operation.commitCount !== 0
          ? "already-committed"
          : !isTrustedOperationCapability(capability, "lookup")
            ? "activation-proof-invalid"
            : !captionLookupMediaIdentityIsCurrent(operation.mediaIdentity)
              ? "stable-media-key-changed"
              : null;
    if (rejectionReason) {
      recordLookupTimeline("commit-rejected", {
        reasonCode: rejectionReason,
        attemptId: operation?.attemptId ?? null,
        operationId: operation?.id ?? null
      });
      cancelCaptionLookupOperation(operation, `commit-rejected:${rejectionReason}`);
      return false;
    }
    if (!consumeTrustedOperationCapability(capability, "lookup")) {
      cancelCaptionLookupOperation(operation, "commit-rejected:activation-proof-consume-failed");
      return false;
    }
    if (operation.timer) {
      window.clearTimeout(operation.timer);
      operation.timer = 0;
    }
    operation.status = "COMMITTED";
    operation.intentState = "COMMITTED";
    operation.commitCount = 1;
    if (operation.retainedCaptionOrigin) {
      // Keep the source sentence visible for as long as its lookup popup owns the pause.
      captionHistory.show();
    } else {
      captionHistory.hide();
    }
    recordCaptionLookupOperationEvent("commit", operation, { reason });
    void startCaptionLookupOperation(operation);
    return true;
  }

  function cancelCaptionLookupOperation(operation, reason, options = {}) {
    if (!operation || ["CANCELLED", "CLOSED"].includes(operation.status)) {
      return;
    }
    if (operation.timer) {
      window.clearTimeout(operation.timer);
      operation.timer = 0;
    }
    operation.status = options.closed === true ? "CLOSED" : "CANCELLED";
    operation.intentState = "TERMINAL";
    if (operation.requestController && operation.requestState === "IN_FLIGHT") {
      operation.requestController.cancel(reason);
      operation.requestState = "ABORTED";
    }
    operation.viewState = options.closed === true ? "USER_CLOSED" : operation.viewState;
    for (const interactionId of operation.visualInteractionIds ?? []) {
      releaseCaptionInteractionReasons(interactionId, ALL_CAPTION_HOLD_REASONS, true);
    }
    releaseCaptionLookupPlaybackIntent(operation, reason);
    if (activeCaptionLookupOperation === operation) {
      activeCaptionLookupOperation = null;
    }
    recordCaptionLookupOperationEvent(options.closed === true ? "close" : "cancel", operation, {
      reason
    });
    if (
      options.restoreToolbarHold !== false &&
      activeLookupTrigger?.isConnected &&
      interactionHandleIsCurrent(activeLookupHandle)
    ) {
      holdCaptionInteraction(activeLookupHandle, "toolbar-focus", true);
    }
  }

  function cancelArmedCaptionLookupOperation(reason) {
    const operation = activeCaptionLookupOperation;
    if (operation?.status === "ARMED_POINTER" || operation?.status === "ARMED_ACTIVATION") {
      cancelCaptionLookupOperation(operation, reason);
    }
  }

  function ensureCaptionLookupOperationPlaybackHold(reason) {
    const operation = activeCaptionLookupOperation;
    if (
      !operation ||
      operation.intentState === "TERMINAL" ||
      !captionLookupMediaIdentityIsCurrent(operation.mediaIdentity)
    ) {
      return false;
    }
    const intent = textSourceRuntime?.snapshot?.lookupPlaybackIntent;
    if (intent?.intentId === operation.id && ["HELD", "HANDOFF_PENDING", "OVERRIDDEN"].includes(intent.state)) {
      operation.playbackIntentState = intent.state;
      return true;
    }
    const held = acquireCaptionLookupPlaybackIntent(operation, reason);
    if (held) {
      recordCaptionLookupOperationEvent("playback-hold-reacquired", operation, { reason });
    }
    return held;
  }

  function captionLookupOperationUsesVisualHandle(handle) {
    return Boolean(
      activeCaptionLookupOperation &&
      activeCaptionLookupOperation.status === "ARMED_POINTER" &&
      activeCaptionLookupOperation.visualHandle === handle &&
      captionLookupMediaIdentityIsCurrent(activeCaptionLookupOperation.mediaIdentity)
    );
  }

  function reanchorCaptionLookupOperation(previousHandle, nextHandle) {
    const operation = activeCaptionLookupOperation;
    if (!operation || operation.visualHandle !== previousHandle) {
      return;
    }
    operation.visualHandle = nextHandle;
    operation.visualState = nextHandle ? "ANCHORED" : "DETACHED";
    if (nextHandle) {
      operation.visualInteractionIds.add(nextHandle.token?.interactionId);
      for (const selectedHandle of nextHandle.selectedHandles ?? []) {
        operation.visualInteractionIds.add(selectedHandle?.token?.interactionId);
      }
    }
    if (nextHandle) {
      const ranges = captionTextHighlightRanges(
        Array.from(nextHandle.selectedHandles ?? [nextHandle]),
        true
      );
      if (ranges.length > 0) {
        operation.visualRanges = Object.freeze(ranges);
      }
    }
    const rect = preferredTargetRect(nextHandle);
    if (rect) {
      operation.anchorRect = frozenRect(rect) ?? operation.anchorRect;
    }
    recordCaptionLookupOperationEvent("reanchor", operation);
  }

  function finishCaptionLookupOperation(operation, reason) {
    if (!operation || operation.intentState === "TERMINAL") {
      return;
    }
    const visualHandle = operation.visualHandle;
    if (captionClickSelectionHandle === visualHandle) {
      captionClickSelectionHandle = null;
      selectedCaptionHandles = [];
    }
    cancelCaptionLookupOperation(operation, reason, {
      closed: true,
      restoreToolbarHold: false
    });
    disposeEphemeralHandle(visualHandle, reason);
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
    window.addEventListener("pointerdown", (event) => {
      const metadata = lookupButtonMetadataFromEvent(event);
      if (!metadata) {
        return;
      }
      const attempt = beginCaptionLookupAttempt(event, metadata);
      if (
        !event.isTrusted ||
        event.button !== 0 ||
        event.isPrimary === false ||
        !metadata.selectionSnapshot
      ) {
        recordLookupTimeline("arm-rejected", {
          reasonCode: !event.isTrusted
            ? "untrusted-pointerdown"
            : event.button !== 0
              ? "non-primary-button"
              : event.isPrimary === false
                ? "non-primary-pointer"
                : "snapshot-missing",
          attemptId: attempt.id,
          selectionId: attempt.selectionId,
          buttonId: attempt.buttonId,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          button: event.button,
          isPrimary: event.isPrimary,
          isTrusted: event.isTrusted,
          snapshotAvailable: Boolean(metadata.selectionSnapshot),
          targetConnected: metadata.button?.isConnected ?? null
        });
        return;
      }
      activeLookupPointerPress = {
        actions: metadata.actions,
        pointerId: event.pointerId
      };
      if (!armCaptionLookupPointerOperation(
        event,
        metadata.selectionSnapshot,
        metadata.actions,
        metadata.button
      )) {
        recordLookupTimeline("arm-rejected", {
          reasonCode: "arm-precondition-rejected",
          attemptId: attempt.id,
          selectionId: attempt.selectionId,
          buttonId: attempt.buttonId,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          snapshotAvailable: true,
          targetConnected: metadata.button?.isConnected ?? null
        });
        return;
      }
      try {
        document.documentElement.setPointerCapture?.(event.pointerId);
        recordLookupTimeline("pointer-capture-acquired", {
          attemptId: attempt.id,
          operationId: activeCaptionLookupOperation?.id ?? null,
          pointerId: event.pointerId,
          pointerType: event.pointerType
        });
      } catch {
        recordLookupTimeline("pointer-capture-unavailable", {
          reasonCode: "stable-root-pointer-capture-failed",
          attemptId: attempt.id,
          operationId: activeCaptionLookupOperation?.id ?? null,
          pointerId: event.pointerId,
          pointerType: event.pointerType
        });
      }
    }, true);
    window.addEventListener("pointermove", (event) => {
      if (activeCaptionLookupOperation?.pointerId === event.pointerId) {
        trackCaptionLookupPointerMotion(event);
      }
    }, true);
    document.addEventListener("pointerdown", (event) => {
      if (lookupButtonMetadataFromEvent(event) || captionLookupAttemptForEvent(event)) {
        recordCaptionLookupInputEvent("input-pointerdown-document-capture", event);
      }
      if (!event.isTrusted) {
        return;
      }
      lastInputModality = "pointer";
      lastTrustedPointer = { x: event.clientX, y: event.clientY };
      prepareNativeCaptionSelection(event);
      const handle = highlightTargetFromEvent(event);
      captionPointerGesture = null;
      if (isCaptionHandle(handle)) {
        showCaptionHistoryWindow();
        captionPointerGesture = {
          pointerId: event.pointerId,
          start: { x: event.clientX, y: event.clientY },
          dragged: false
        };
        event.preventDefault();
        clearNativeCaptionSelection();
        captionPauseIntentStartedAt = performance.now();
        if (textSourceRuntime?.pointerEnterInteraction(
          handle.token.interactionId,
          { x: event.clientX, y: event.clientY },
          CAPTION_HOVER_INTENT_MS
        )) {
          pointerCaptionHandle = handle;
          syncCaptionTargetVisual();
        }
      }
      if (isCaptionScopedHandle(handle)) {
        event.stopImmediatePropagation();
      }
    }, true);
    for (const eventName of ["mousedown", "dragstart", "touchstart", "selectstart"]) {
      document.addEventListener(eventName, (event) => {
        if (!event.isTrusted || !eventTargetsNativeCaption(event)) {
          return;
        }
        prepareNativeCaptionSelection(event);
        clearNativeCaptionSelection();
        event.preventDefault();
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
      if (!handle) {
        if (captionHistory.canRevealAt(lastTrustedPointer)) {
          showCaptionHistoryWindow();
        } else {
          scheduleCaptionHistoryWindowHide();
        }
        return;
      }
      if (sameInteractionHandle(handle, resolveRelatedInteractionTarget(event.relatedTarget))) {
        return;
      }
      cancelHighlightActionsClose();
      if (isCaptionHandle(handle)) {
        showCaptionHistoryWindow();
        if (captionClickSelectionHandle?.isValid?.()) {
          pointerCaptionHandle = handle;
          syncCaptionTargetVisual();
          return;
        }
        if (sameInteractionHandle(pointerCaptionHandle, handle)) {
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
        return;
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
      trackCaptionLookupPointerMotion(event);
      if (event.buttons & 1) {
        if (
          captionPointerGesture &&
          captionPointerGesture.pointerId === event.pointerId &&
          Math.hypot(
            event.clientX - captionPointerGesture.start.x,
            event.clientY - captionPointerGesture.start.y
          ) >= CAPTION_CLICK_DRAG_THRESHOLD_PX
        ) {
          captionPointerGesture.dragged = true;
        }
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (isCaptionHandle(handle) || captionHistory.canRevealAt(lastTrustedPointer)) {
        showCaptionHistoryWindow();
      } else {
        scheduleCaptionHistoryWindowHide();
      }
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
      if (related === "ui" || isCaptionHandle(related)) {
        captionHistory.cancelScheduledHide();
      } else {
        scheduleCaptionHistoryWindowHide();
      }
    }, true);
    window.addEventListener("pointerup", (event) => {
      if (captionLookupAttemptForEvent(event)) {
        recordCaptionLookupInputEvent("input-pointerup-window-capture", event);
      }
      const lookupGestureHandled = event.isTrusted
        ? completeCaptionLookupPointerOperation(event)
        : false;
      if (event.isTrusted) {
        settleSuppressedCaptionLookupClickAfterPointer(event);
      }
      if (
        event.isTrusted &&
        activeLookupPointerPress?.pointerId === event.pointerId
      ) {
        const press = activeLookupPointerPress;
        window.setTimeout(() => {
          if (activeLookupPointerPress === press) {
            activeLookupPointerPress = null;
            repositionActiveInteractionUi();
          }
        }, 0);
      }
      if (lookupGestureHandled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      finishCaptionLookupAttempt(event);
    }, true);
    window.addEventListener("pointercancel", (event) => {
      if (captionLookupAttemptForEvent(event)) {
        recordCaptionLookupInputEvent("input-pointercancel-window-capture", event);
      }
      if (event.isTrusted) {
        if (
          activeCaptionLookupOperation?.status === "ARMED_POINTER" &&
          activeCaptionLookupOperation.pointerId === event.pointerId
        ) {
          suppressCaptionLookupClick(activeCaptionLookupOperation.selection.id);
          cancelCaptionLookupOperation(activeCaptionLookupOperation, "pointercancel");
        }
        if (activeLookupPointerPress?.pointerId === event.pointerId) {
          activeLookupPointerPress = null;
          repositionActiveInteractionUi();
        }
        captionPointerGesture = null;
        cancelCaptionPointerInteraction();
      }
      finishCaptionLookupAttempt(event);
    }, true);
    document.documentElement.addEventListener("pointerleave", (event) => {
      if (event.isTrusted && event.target === document.documentElement) {
        cancelArmedCaptionLookupOperation("pointer-left-document");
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
        showCaptionHistoryWindow();
        if (activePopupHandle && !sameInteractionHandle(activePopupHandle, handle)) {
          closePopup({ restorePointerHold: false });
        }
        holdCaptionInteraction(handle, "highlight-focus", true);
        showHighlightLookupTrigger(handle);
        return;
      }
      if (!isCaptionHandle(handle)) {
        showHighlightLookupTrigger(handle);
      }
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
      if (consumeRetargetedCaptionLookupClick(event) || isLookupUiEvent(event)) {
        return;
      }
      const draggedCaptionGesture = captionPointerGesture?.dragged === true;
      captionPointerGesture = null;
      if (draggedCaptionGesture && isCaptionHandle(highlightTargetFromEvent(event))) {
        event.preventDefault();
        event.stopImmediatePropagation();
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

  function acceptCaptionHistoryFrame(frame) {
    const mediaIdentity = captureCaptionLookupMediaIdentity();
    const token = captionHistoryTokenForFrame(frame);
    if (!mediaIdentity?.stableMediaKey?.key || !token) {
      return;
    }
    captionHistory.acceptFrame({
      text: frame.contextText,
      mediaKey: mediaIdentity.stableMediaKey.key,
      rollup: captionFrameUsesRollupHistory(frame),
      token,
      ...captionHistoryGeometry(frame)
    });
    refreshCaptionLookupContexts();
  }

  function captionFrameUsesRollupHistory(frame) {
    return Array.from(frame?.surface?.captionRoots ?? []).some((root) => {
      try {
        return root.matches?.(".ytp-caption-window-rollup, .ytp-rollup-mode") === true;
      } catch {
        return false;
      }
    });
  }

  function captionHistoryTokenForFrame(frame) {
    const snapshot = textSourceRuntime?.snapshot;
    const session = activeCaptionSessionForFrame(frame);
    const sourceGeneration = Number(session?.sourceGeneration ?? snapshot?.sourceGeneration ?? 0);
    const sourceSessionId = String(
      session?.sourceSessionId ??
      snapshot?.sourceSessionId ??
      `youtube:${snapshot?.pageGeneration ?? 0}:${snapshot?.videoGeneration ?? 0}:${snapshot?.mediaEpoch ?? 0}:${sourceGeneration}`
    );
    if (!frame || !sourceSessionId || sourceGeneration <= 0) {
      return null;
    }
    return Object.freeze({
      sourceSessionId,
      sourceGeneration,
      segmentId: frame.segmentId,
      segmentRevision: frame.revision
    });
  }

  function captionHistoryGeometry(frame = currentCaptionFrame) {
    if (!frame) {
      return {};
    }
    const anchorRect = unionCaptionRects(frame.surface?.captionRoots ?? []);
    let playerRect = null;
    try {
      playerRect = frozenRect(frame.surface?.playerRoot?.getBoundingClientRect?.());
    } catch {
      playerRect = null;
    }
    return { anchorRect, playerRect };
  }

  function unionCaptionRects(elements) {
    const rects = [];
    for (const element of Array.from(elements ?? [])) {
      try {
        const rect = frozenRect(element.getBoundingClientRect());
        if (rect && rect.width > 0 && rect.height > 0) {
          rects.push(rect);
        }
      } catch {
        // Preserve the last measured caption geometry while YouTube rebuilds its surface.
      }
    }
    if (rects.length === 0) {
      return null;
    }
    return frozenRect({
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom))
    });
  }

  function updateCaptionHistoryGeometry() {
    if (currentCaptionFrame) {
      captionHistory.updateGeometry(captionHistoryGeometry(currentCaptionFrame));
    }
  }

  function captionLookupContextText(fallback = "") {
    return String(captionHistory.contextText() || fallback).slice(0, 280);
  }

  function refreshCaptionLookupContexts(context = captionLookupContextText(currentCaptionFrame?.contextText)) {
    for (const handle of [
      ...currentCaptionHandles,
      ...captionHistoryHandles,
      nativeCaptionHoverHandle,
      captionClickSelectionHandle
    ]) {
      if (isCaptionHandle(handle) && typeof handle.contextText === "string") {
        handle.contextText = context;
      }
    }
  }

  function showCaptionHistoryWindow() {
    captionHistory.show();
  }

  function scheduleCaptionHistoryWindowHide() {
    captionHistory.scheduleHide(captionHistoryWindowShouldStayVisible);
  }

  function captionHistoryWindowShouldStayVisible() {
    return Boolean(
      captionHistory.containsNode(document.activeElement) ||
      [pointerCaptionHandle, activeLookupHandle, activePopupHandle, captionClickSelectionHandle]
        .some((handle) => isCaptionHistoryHandle(handle)) ||
      (
        activeCaptionLookupOperation?.retainedCaptionOrigin === true &&
        activeCaptionLookupOperation.intentState !== "TERMINAL"
      ) ||
      isCaptionHandle(pointerCaptionHandle) ||
      captionHistory.canRevealAt(lastTrustedPointer)
    );
  }

  function isCaptionHistoryHandle(handle) {
    return isCaptionHandle(handle) && handle.captionHistory === true;
  }

  function resolveCaptionHistoryMatches(text) {
    try {
      return CORE?.findTextMatches
        ? CORE.findTextMatches(text, highlightMatcher)
        : fallbackFindTextMatches(text, highlightMatcher);
    } catch {
      return [];
    }
  }

  function createCaptionHistoryWordHandle(descriptor) {
    const {
      button,
      word,
      wordIndex,
      highlighted,
      match,
      entry,
      contextText,
      renderGeneration,
      isActive
    } = descriptor;
    const interactionId = `${entry.token.sourceSessionId}:${entry.token.segmentId}:${entry.token.segmentRevision}:caption-history:${entry.id}:${renderGeneration}:${wordIndex}`;
    let disposed = false;
    let highlightRange = null;
    const anchor = elementAnchor(button);
    const handle = {
      targetKind: "element",
      token: Object.freeze({
        source: "youtube-caption",
        interactionId,
        matchId: `caption-history:${entry.id}:${wordIndex}`,
        sourceSessionId: entry.token.sourceSessionId,
        sourceGeneration: entry.token.sourceGeneration,
        segmentId: entry.token.segmentId,
        segmentRevision: entry.token.segmentRevision
      }),
      wordId: match.wordId,
      canonical: normalize(match.canonical ?? word),
      matchedText: word,
      matchKind: match.kind === "phrase" ? "phrase" : "word",
      contextText,
      lookupOrigin: "youtube-caption",
      captionHistory: true,
      captionHistoryHighlighted: highlighted === true,
      captionHistoryEntryId: entry.id,
      anchor,
      primaryElement: button,
      hitboxElements: [button],
      get highlightRanges() {
        if (disposed || !button.isConnected) {
          return [];
        }
        if (!highlightRange) {
          const textNode = button.firstChild;
          if (!(textNode instanceof Text)) {
            return [];
          }
          try {
            highlightRange = document.createRange();
            highlightRange.selectNodeContents(textNode);
          } catch {
            highlightRange = null;
          }
        }
        return highlightRange ? [highlightRange] : [];
      },
      getActionPolicy() {
        return currentActionPolicy(handle);
      },
      isValid() {
        return !disposed &&
          isActive() &&
          captionHistoryEntryMediaIsCurrent(entry) &&
          anchor.isValid();
      },
      dispose() {
        if (disposed) {
          return;
        }
        disposed = true;
        captionHistoryHandles.delete(handle);
        releaseCaptionHistoryHandleInteraction(handle);
        try {
          highlightRange?.detach?.();
        } catch {
          // Range.detach is optional.
        }
        highlightRange = null;
      }
    };
    captionHistoryHandles.add(handle);
    const unregister = textSourceRuntime?.targets?.register?.(handle) ?? null;
    return () => {
      captionHistoryHandles.delete(handle);
      unregister?.();
      handle.dispose();
    };
  }

  function releaseCaptionHistoryHandleInteraction(handle) {
    const wasPointerTarget = sameInteractionHandle(pointerCaptionHandle, handle);
    if (wasPointerTarget) {
      pointerCaptionHandle = null;
      stationaryCaptionExit = null;
    }
    textSourceRuntime?.pointerLeaveInteraction(handle.token.interactionId);
    releaseAllCaptionInteractionHolds(handle);
    if (wasPointerTarget) {
      syncCaptionTargetVisual();
    }
  }

  function captionHistoryEntryMediaIsCurrent(entry) {
    const snapshot = textSourceRuntime?.snapshot;
    return Boolean(
      snapshot?.effectiveSourceDesired &&
      entry?.mediaKey &&
      snapshot.stableMediaKey?.key === entry.mediaKey
    );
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
      contextText: captionLookupContextText(
        currentCaptionFrame?.contextText ?? captionWindow.textContent ?? token.text
      )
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

  function clearNativeCaptionSelection() {
    const selection = window.getSelection();
    if (
      !selection ||
      selection.rangeCount === 0 ||
      !currentCaptionFrame ||
      !rangeBoundaryBelongsToCaptionFrame(selection.getRangeAt(0), currentCaptionFrame)
    ) {
      return;
    }
    selection.removeAllRanges();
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
          cancelArmedCaptionLookupOperation("user-escape");
          closeLookupTrigger({ reason: "user-escape" });
          closePopup({ reason: "user-escape", terminateOperation: true });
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
          closeLookupTrigger({ reason: "outside-pointerdown" });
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
          (
            isCaptionHandle(activePopupHandle) ||
            activeCaptionLookupOperation?.popup === popup
          ) &&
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
        closePopup({
          resumePlaybackImmediately: resumeImmediately,
          reason: "user-outside-dismiss",
          terminateOperation: true
        });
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
    const captionRangeLocator = captionSession
      ? captureCaptionRangeLocator(ownedRange, currentCaptionFrame)
      : null;
    let disposed = false;
    let preferredRectAnchor = null;

    function ensureOwnedRangeCurrent() {
      if (disposed) {
        return false;
      }
      if (token.source !== "youtube-caption") {
        return true;
      }
      const currentSession = activeCaptionSessionForRange(ownedRange);
      if (
        captionSessionsEqual(currentSession, token) &&
        normalizeSelectedText(ownedRange.toString()) === normalizedText
      ) {
        return true;
      }
      if (!captionRangeLocator || !captionRangeTokenIsCurrent(token)) {
        return false;
      }
      const rebound = rebindCaptionRangeLocator(
        captionRangeLocator,
        currentCaptionFrame,
        normalizedText
      );
      if (!rebound) {
        return false;
      }
      const previousRange = ownedRange;
      ownedRange = rebound;
      try {
        previousRange.detach();
      } catch {
        // Range.detach is optional.
      }
      return true;
    }

    const anchor = {
      getClientRects() {
        if (!ensureOwnedRangeCurrent()) {
          return [];
        }
        try {
          return Array.from(ownedRange.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0);
        } catch {
          return [];
        }
      },
      getPreferredRect(pointer) {
        const rects = this.getClientRects();
        preferredRectAnchor ??= captureClientRectAnchor(
          rects,
          pointer ?? options.anchorPoint
        );
        return resolveClientRectAnchor(rects, preferredRectAnchor) ??
          rects[rects.length - 1] ??
          null;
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
        ? captionLookupContextText(currentCaptionFrame?.contextText ?? normalizedText)
        : reserved
          ? normalizedText
          : String(options.contextText ?? "").slice(0, 280),
      anchor,
      get highlightRanges() {
        return Object.freeze([ownedRange]);
      },
      canRebindCaptionSurface: Boolean(captionRangeLocator),
      primaryElement: null,
      hitboxElements: [],
      getActionPolicy() {
        return currentActionPolicy(handle);
      },
      isValid() {
        if (disposed) {
          return false;
        }
        if (token.source === "youtube-caption") {
          return ensureOwnedRangeCurrent() && anchor.isValid();
        }
        if (!rangeBoundaryIsConnected(ownedRange) || !anchor.isValid()) {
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
    return activeCaptionSessionForFrame(frame);
  }

  function activeCaptionSessionForFrame(frame = currentCaptionFrame) {
    if (!frame) {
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

  function captionSessionsEqual(session, token) {
    return Boolean(
      session &&
      token &&
      session.sourceSessionId === token.sourceSessionId &&
      session.sourceGeneration === token.sourceGeneration &&
      session.segmentId === token.segmentId &&
      session.segmentRevision === token.segmentRevision
    );
  }

  function captionRangeTokenIsCurrent(token) {
    return token?.source === "youtube-caption" &&
      captionSessionsEqual(activeCaptionSessionForFrame(), token);
  }

  function captureCaptionRangeLocator(range, frame) {
    if (!frame) {
      return null;
    }
    const start = captionRangeBoundaryLocator(frame, range.startContainer, range.startOffset);
    const end = captionRangeBoundaryLocator(frame, range.endContainer, range.endOffset);
    if (!start || !end) {
      return null;
    }
    return Object.freeze({
      frameFingerprint: frame.frameFingerprint,
      start: Object.freeze(start),
      end: Object.freeze(end)
    });
  }

  function captionRangeBoundaryLocator(frame, container, offset) {
    if (container?.nodeType !== Node.TEXT_NODE || !Number.isSafeInteger(offset)) {
      return null;
    }
    for (const unit of Array.from(frame?.matchUnits ?? [])) {
      for (const run of Array.from(unit.runs ?? [])) {
        if (
          run.node === container &&
          offset >= run.nodeStart &&
          offset <= run.nodeEnd
        ) {
          return {
            snapshotUnitId: unit.snapshotUnitId,
            unitOffset: run.unitStart + offset - run.nodeStart
          };
        }
      }
    }
    return null;
  }

  function rebindCaptionRangeLocator(locator, frame, expectedText) {
    // A stable fingerprint keeps the original segment-revision token valid while only DOM nodes change.
    if (!frame || locator?.frameFingerprint !== frame.frameFingerprint) {
      return null;
    }
    const start = captionRangeBoundaryFromLocator(frame, locator.start, "start");
    const end = captionRangeBoundaryFromLocator(frame, locator.end, "end");
    if (!start || !end) {
      return null;
    }
    try {
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      if (
        range.collapsed ||
        normalizeSelectedText(range.toString()) !== expectedText
      ) {
        return null;
      }
      return range;
    } catch {
      return null;
    }
  }

  function captionRangeBoundaryFromLocator(frame, locator, edge) {
    const unit = Array.from(frame?.matchUnits ?? []).find(
      (candidate) => candidate.snapshotUnitId === locator?.snapshotUnitId
    );
    if (!unit || !Number.isSafeInteger(locator?.unitOffset)) {
      return null;
    }
    const candidates = Array.from(unit.runs ?? []).filter(
      (run) => locator.unitOffset >= run.unitStart && locator.unitOffset <= run.unitEnd
    );
    const run = edge === "start" ? candidates[candidates.length - 1] : candidates[0];
    if (!run) {
      return null;
    }
    return {
      node: run.node,
      offset: run.nodeStart + locator.unitOffset - run.unitStart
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
    return handle?.matchKind === "selection" && interactionOriginForHandle(handle) !== "youtube-caption"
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
    return handle?.lookupOrigin ?? handle?.token?.source ?? "manual-page";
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
    if (activePopupHandle || activeCaptionLookupOperation?.popup?.isConnected) {
      closePopup({
        restorePointerHold: false,
        reason: "superseded-by-caption-selection",
        terminateOperation: true
      });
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
    const selectionRect = preferredTargetRect(selectionHandle, pointer);
    const selectionSnapshot = createCaptionLookupSelectionSnapshot(selectionHandle, selectionRect);
    recordLookupTimeline(
      selectionSnapshot ? "snapshot-created" : "snapshot-failed",
      {
        reasonCode: selectionSnapshot ? null : "selection-snapshot-unavailable",
        selectionId: selectionSnapshot?.id ?? null,
        snapshotAvailable: Boolean(selectionSnapshot),
        targetConnected: selectionHandle.isValid?.() ?? false
      }
    );
    if (!selectionSnapshot) {
      syncCaptionTargetVisual();
      return;
    }
    showLookupTrigger(selectionHandle, pointer);
  }

  function createCaptionClickSelectionHandle(handles, pointer, options = {}) {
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
    let preferredRectAnchor = options.preferredRectAnchor ?? null;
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
      getPreferredRect(anchorPoint) {
        const rects = this.getClientRects();
        preferredRectAnchor ??= captureClientRectAnchor(rects, anchorPoint ?? pointer);
        return resolveClientRectAnchor(rects, preferredRectAnchor) ??
          rects[rects.length - 1] ??
          null;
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
    const selectionLocators = orderedHandles.map((handle) =>
      captureCaptionClickSelectionLocator(handle, currentCaptionFrame)
    );
    const selectionHandle = {
      targetKind: "range",
      token,
      wordId: orderedHandles.length === 1 ? reference.wordId : undefined,
      canonical: normalize(text),
      matchedText: text,
      matchKind,
      contextText: captionLookupContextText(currentCaptionFrame?.contextText ?? text),
      anchor,
      primaryElement: null,
      hitboxElements: [],
      selectedHandles: Object.freeze(orderedHandles),
      selectionLocators: Object.freeze(selectionLocators.filter(Boolean)),
      captionClickSelection: true,
      captionHistory: orderedHandles.some(isCaptionHistoryHandle),
      get preferredRectAnchor() {
        return preferredRectAnchor;
      },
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

  function captureCaptionClickSelectionLocator(handle, frame) {
    if (
      !isCaptionHandle(handle) ||
      !frame ||
      handle.token.sourceSessionId !== activeCaptionSessionForFrame(frame)?.sourceSessionId
    ) {
      return null;
    }
    const span = captionHandleSpanInFrame(handle, frame);
    if (!span) {
      return null;
    }
    return Object.freeze({
      sourceSessionId: handle.token.sourceSessionId,
      sourceGeneration: handle.token.sourceGeneration,
      segmentId: handle.token.segmentId,
      segmentRevision: handle.token.segmentRevision,
      wordId: handle.wordId,
      canonical: normalize(handle.canonical),
      matchedText: normalizeSelectedText(handle.matchedText),
      matchKind: handle.matchKind,
      span: Object.freeze(span)
    });
  }

  function captionHandleSpanInFrame(handle, frame) {
    const ranges = captionTextHighlightRanges([handle]);
    if (ranges.length === 0) {
      return null;
    }
    const boundaries = [];
    for (const range of ranges) {
      const start = captionRangeBoundaryLocator(frame, range.startContainer, range.startOffset);
      const end = captionRangeBoundaryLocator(frame, range.endContainer, range.endOffset);
      if (!start || !end || start.snapshotUnitId !== end.snapshotUnitId) {
        return null;
      }
      boundaries.push({ start, end });
    }
    const unitIds = new Set(boundaries.map((boundary) => boundary.start.snapshotUnitId));
    if (unitIds.size !== 1) {
      return null;
    }
    const snapshotUnitId = boundaries[0].start.snapshotUnitId;
    const unit = Array.from(frame.matchUnits ?? []).find(
      (candidate) => candidate.snapshotUnitId === snapshotUnitId
    );
    const start = Math.min(...boundaries.map((boundary) => boundary.start.unitOffset));
    const end = Math.max(...boundaries.map((boundary) => boundary.end.unitOffset));
    if (
      !unit ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > unit.rawText.length ||
      normalizeSelectedText(unit.rawText.slice(start, end)) !== normalizeSelectedText(handle.matchedText)
    ) {
      return null;
    }
    return {
      snapshotUnitId,
      windowOrdinal: unit.windowOrdinal,
      rawText: unit.rawText,
      start,
      end
    };
  }

  function captionSelectionMigrationForHandle(handle) {
    const selectedHandles = Array.from(handle?.selectedHandles ?? []);
    const locators = Array.from(handle?.selectionLocators ?? []);
    if (
      handle?.captionClickSelection !== true ||
      selectedHandles.length === 0 ||
      locators.length !== selectedHandles.length ||
      !currentCaptionFrame
    ) {
      return null;
    }
    return Object.freeze({
      handle,
      sourceSessionId: handle.token.sourceSessionId,
      sourceGeneration: handle.token.sourceGeneration,
      segmentId: handle.token.segmentId,
      segmentRevision: handle.token.segmentRevision,
      locators: Object.freeze(locators),
      pointer: isFinitePoint(lastTrustedPointer) ? Object.freeze({ ...lastTrustedPointer }) : null,
      preferredRectAnchor: handle.preferredRectAnchor ?? null
    });
  }

  function findMigratedCaptionSelectionHandles(migration, frame) {
    const session = activeCaptionSessionForFrame(frame);
    if (
      !migration ||
      !frame ||
      !session ||
      session.sourceSessionId !== migration.sourceSessionId ||
      session.sourceGeneration !== migration.sourceGeneration ||
      frame.segmentId !== migration.segmentId ||
      frame.revision < migration.segmentRevision
    ) {
      return [];
    }
    const migrated = [];
    for (const locator of migration.locators) {
      const candidates = currentCaptionHandles.filter((handle) => {
        if (
          !isCaptionHandle(handle) ||
          !interactionHandleIsCurrent(handle) ||
          handle.token.sourceSessionId !== locator.sourceSessionId ||
          handle.token.sourceGeneration !== locator.sourceGeneration ||
          normalize(handle.canonical) !== locator.canonical ||
          normalizeSelectedText(handle.matchedText) !== locator.matchedText ||
          handle.matchKind !== locator.matchKind ||
          (locator.wordId && handle.wordId && handle.wordId !== locator.wordId)
        ) {
          return false;
        }
        const span = captionHandleSpanInFrame(handle, frame);
        return Boolean(
          span &&
          span.windowOrdinal === locator.span.windowOrdinal &&
          captionSpanContinuationKind(locator.span, span)
        );
      });
      if (candidates.length !== 1 || migrated.includes(candidates[0])) {
        return [];
      }
      migrated.push(candidates[0]);
    }
    return migrated;
  }

  function clearCaptionClickSelection(reason) {
    const handle = captionClickSelectionHandle;
    if (pendingCaptionSelectionRebindHandle === handle) {
      pendingCaptionSelectionRebindHandle = null;
    }
    if (pendingCaptionSelectionMigration?.handle === handle) {
      pendingCaptionSelectionMigration = null;
    }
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

  function installInteractionUiHolds(element, resolveHandle, kind) {
    const interactionHandle = () => typeof resolveHandle === "function" ? resolveHandle() : resolveHandle;
    const pointerReason = kind === "popup" ? "popup-pointer" : "toolbar-pointer";
    const focusReason = kind === "popup" ? "popup-focus" : "toolbar-focus";
    element.addEventListener("pointerenter", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const handle = interactionHandle();
      cancelHighlightActionsClose();
      holdCaptionInteraction(handle, pointerReason, true);
      releaseCaptionInteraction(handle, "highlight-pointer");
    });
    element.addEventListener("pointerleave", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const handle = interactionHandle();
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
        holdCaptionInteraction(interactionHandle(), focusReason, true);
      }
    });
    element.addEventListener("focusout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const handle = interactionHandle();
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

  function cancelCaptionInteractionState(handles = [], options = {}) {
    pointerCaptionHandle = null;
    stationaryCaptionExit = null;
    const preservedInteractionIds = new Set(options.preserveInteractionIds ?? []);
    const interactionIds = new Set();
    for (const handle of handles) {
      if (
        isCaptionHandle(handle) &&
        !preservedInteractionIds.has(handle.token.interactionId)
      ) {
        interactionIds.add(handle.token.interactionId);
      }
    }
    const activeInteractionId = textSourceRuntime?.snapshot?.playback?.activeInteractionId;
    if (activeInteractionId && !preservedInteractionIds.has(activeInteractionId)) {
      interactionIds.add(activeInteractionId);
    }
    for (const interactionId of interactionIds) {
      releaseAllCaptionInteractionHolds(interactionId);
    }
    if (options.preserveCaptionClickSelection !== true) {
      captionClickSelectionHandle = null;
      selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    captionPauseIntentStartedAt = 0;
    captionResumeStartedAt = 0;
  }

  function cancelCaptionPointerInteraction(options = {}) {
    const handle = pointerCaptionHandle;
    pointerCaptionHandle = null;
    stationaryCaptionExit = null;
    pendingCaptionHoverContinuation = null;
    blockedCaptionHoverPoint = null;
    captionPauseIntentStartedAt = 0;
    if (isCaptionHandle(handle)) {
      textSourceRuntime?.pointerLeaveInteraction(handle.token.interactionId);
    }
    if (
      options.preserveLookupTrigger !== true &&
      isCaptionScopedHandle(activeLookupHandle) &&
      !activePopupElement
    ) {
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

  function captionSelectionCanRebindSurface(handle) {
    return Boolean(
      isCaptionHandle(handle) &&
      handle.targetKind === "range" &&
      (
        handle.canRebindCaptionSurface === true ||
        (handle.captionClickSelection === true && handle.selectedHandles?.length > 0)
      )
    );
  }

  function closeInvalidInteractionTargets(reason) {
    let invalidLookupHandle = activeLookupHandle &&
      activeLookupHandle !== pendingCaptionSelectionRebindHandle &&
      !interactionHandleIsCurrent(activeLookupHandle)
      ? activeLookupHandle
      : null;
    if (
      // The document observer runs before the caption runtime can classify a same-text surface rebuild.
      reason === "dom-mutation" &&
      captionSelectionCanRebindSurface(invalidLookupHandle) &&
      activeLookupTrigger?.isConnected
    ) {
      pendingCaptionSelectionRebindHandle = invalidLookupHandle;
      invalidLookupHandle = null;
    }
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

  function captionInvalidationClass(reason, detail = {}) {
    if (detail?.classification) {
      return detail.classification;
    }
    if ([
      "pagehide",
      "page-hidden",
      "document-hidden",
      "freeze",
      "ended",
      "media-error",
      "page-dispose",
      "site-disabled",
      "feature-disabled"
    ].includes(String(reason))) {
      return "terminal";
    }
    if ([
      "yt-navigate-start",
      "popstate",
      "route-change",
      "route-key-changed",
      "ad-start",
      "pip-start"
    ].includes(String(reason))) {
      return "media-boundary";
    }
    if (
      String(reason).includes("loss-pending") ||
      String(reason).includes("lost-after-grace") ||
      ["player-replaced", "video-replaced", "coordinator-disposed"].includes(String(reason))
    ) {
      return "infrastructure-pending";
    }
    if (String(reason).includes("recovered")) {
      return "infrastructure-recovered";
    }
    return "visual";
  }

  function captionLookupOperationSurvivesInvalidation(operation, reason, detail = {}) {
    if (!operation || !captionLookupMediaIdentityIsCurrent(operation.mediaIdentity)) {
      return false;
    }
    const classification = captionInvalidationClass(reason, detail);
    if (classification === "terminal") {
      return false;
    }
    if (classification === "media-boundary") {
      return ![
        "yt-navigate-start",
        "popstate",
        "route-change",
        "route-key-changed",
        "ad-start",
        "pip-start"
      ].includes(String(reason));
    }
    return true;
  }

  function invalidateCaptionInteractions(reason, detail = {}) {
    if (!canContinueCaptionHoverAfterInvalidation(reason)) {
      blockedCaptionHoverPoint = null;
    }
    const operation = activeCaptionLookupOperation;
    const invalidationClass = captionInvalidationClass(reason, detail);
    if (invalidationClass === "terminal" || invalidationClass === "media-boundary") {
      captionHistory.reset();
    }
    const preserveOperation = captionLookupOperationSurvivesInvalidation(operation, reason, detail);
    if (operation && !preserveOperation) {
      if (activePopupElement && operation.popup === activePopupElement) {
        closePopup({
          restorePointerHold: false,
          reason: `invalidation:${reason}`,
          terminateOperation: true
        });
      } else {
        cancelCaptionLookupOperation(operation, `invalidation:${reason}`, {
          restoreToolbarHold: false
        });
      }
    } else if (operation && preserveOperation) {
      if (invalidationClass === "infrastructure-pending") {
        operation.playbackIntentState = "HANDOFF_PENDING";
        recordLookupTimeline("playback-handoff-start", {
          reasonCode: reason,
          invalidationClass,
          attemptId: operation.attemptId,
          operationId: operation.id,
          requestId: operation.requestId,
          viewId: operation.viewId,
          playbackIntentState: "HANDOFF_PENDING"
        });
      } else if (invalidationClass === "infrastructure-recovered") {
        ensureCaptionLookupOperationPlaybackHold(`recovered:${reason}`);
        if (operation.popup && !operation.popup.isConnected) {
          void remountCaptionLookupOperationView(operation, `recovered:${reason}`);
        }
        recordLookupTimeline("playback-handoff-complete", {
          reasonCode: reason,
          invalidationClass,
          attemptId: operation.attemptId,
          operationId: operation.id,
          requestId: operation.requestId,
          viewId: operation.viewId,
          playbackIntentState: operation.playbackIntentState
        });
      }
      recordCaptionLookupOperationEvent("soft-invalidation", operation, { reason });
    }

    const hoverContinuation = captureCaptionHoverContinuation(reason);
    const activeSelectionHandle = captionSelectionCanRebindSurface(activeLookupHandle) &&
      activeLookupTrigger?.isConnected
      ? activeLookupHandle
      : null;
    const transientCaptionSurface = reason === "caption-mutation" ||
      reason === "caption-revision-changed";
    const selectionHandleToRebind = transientCaptionSurface ? activeSelectionHandle : null;
    if (transientCaptionSurface && activeSelectionHandle?.captionClickSelection === true) {
      pendingCaptionSelectionMigration =
        pendingCaptionSelectionMigration?.handle === activeSelectionHandle
          ? pendingCaptionSelectionMigration
          : captionSelectionMigrationForHandle(activeSelectionHandle);
    } else if (!selectionHandleToRebind) {
      pendingCaptionSelectionMigration = null;
    }
    pendingCaptionSelectionRebindHandle = selectionHandleToRebind;
    cancelCaptionInteractionState([
      activeLookupHandle,
      activePopupHandle,
      ...currentCaptionHandles
    ], {
      preserveCaptionClickSelection: selectionHandleToRebind?.captionClickSelection === true,
      preserveInteractionIds: []
    });
    pendingCaptionHoverContinuation = hoverContinuation;
    if (
      isCaptionScopedHandle(activeLookupHandle) &&
      activeLookupHandle !== selectionHandleToRebind
    ) {
      closeLookupTrigger();
    }
    if (
      isCaptionScopedHandle(activePopupHandle) &&
      !(preserveOperation && operation?.popup === activePopupElement)
    ) {
      closePopup({ restorePointerHold: false });
    }
    currentCaptionHandles = currentCaptionHandles.filter((handle) => handle?.isValid?.());
    if (!currentCaptionFrame) {
      captionActualHighlights = [];
    }
    syncYouTubeRuntimeDiagnostics(reason);
  }

  function restorePendingCaptionSelectionInteraction() {
    const handle = pendingCaptionSelectionRebindHandle;
    if (!handle) {
      return;
    }
    const sameHandle = activeLookupHandle === handle;
    const triggerConnected = Boolean(activeLookupTrigger?.isConnected);
    if (sameHandle && triggerConnected && interactionHandleIsCurrent(handle)) {
      const operationOwnsHandle = captionLookupOperationUsesVisualHandle(handle);
      pendingCaptionSelectionRebindHandle = null;
      pendingCaptionSelectionMigration = null;
      if (!operationOwnsHandle) {
        holdCaptionInteraction(handle, "toolbar-focus", true);
      }
      if (activeLookupSelectionSnapshot?.visualHandle === handle) {
        const rect = preferredTargetRect(handle);
        activeLookupSelectionSnapshot.anchorRect = frozenRect(rect) ??
          activeLookupSelectionSnapshot.anchorRect;
      }
      reanchorCaptionLookupOperation(handle, handle);
      syncCaptionTargetVisual();
      repositionActiveInteractionUi();
      return;
    }

    const migration = pendingCaptionSelectionMigration?.handle === handle
      ? pendingCaptionSelectionMigration
      : null;
    const migratedHandles = sameHandle && triggerConnected && currentCaptionFrame
      ? findMigratedCaptionSelectionHandles(migration, currentCaptionFrame)
      : [];
    const migratedSelection = migratedHandles.length > 0
      ? createCaptionClickSelectionHandle(migratedHandles, migration?.pointer, {
          preferredRectAnchor: migration?.preferredRectAnchor
        })
      : null;
    pendingCaptionSelectionRebindHandle = null;
    pendingCaptionSelectionMigration = null;
    if (!migratedSelection) {
      if (sameHandle && triggerConnected && captionLookupOperationUsesVisualHandle(handle)) {
        activeCaptionLookupOperation.visualHandle = null;
        activeCaptionLookupOperation.visualState = "DETACHED";
        if (activeLookupSelectionSnapshot?.visualHandle === handle) {
          activeLookupSelectionSnapshot.visualHandle = null;
        }
        recordCaptionLookupOperationEvent("visual-detached", activeCaptionLookupOperation, {
          reason: "selection-migration-failed"
        });
        syncCaptionTargetVisual();
        return;
      }
      if (activeLookupHandle === handle) {
        closeLookupTrigger();
      }
      return;
    }

    const operationOwnsHandle = captionLookupOperationUsesVisualHandle(handle);
    reanchorCaptionLookupOperation(handle, migratedSelection);
    if (activeLookupSelectionSnapshot?.visualHandle === handle) {
      activeLookupSelectionSnapshot.visualHandle = migratedSelection;
      const rect = preferredTargetRect(migratedSelection);
      activeLookupSelectionSnapshot.anchorRect = frozenRect(rect) ??
        activeLookupSelectionSnapshot.anchorRect;
      captionLookupSnapshotByHandle.set(migratedSelection, activeLookupSelectionSnapshot);
    }
    captionClickSelectionHandle = migratedSelection;
    activeLookupHandle = migratedSelection;
    activeLookupTriggerSignature = "";
    const button = activeLookupTrigger?.querySelector?.("[data-owh-lookup-trigger]");
    if (button) {
      const label = migratedSelection.matchKind === "selection"
        ? "Translate selection"
        : `Look up ${migratedSelection.matchedText}`;
      button.dataset.owhLookupKind = migratedSelection.matchKind ?? "word";
      button.setAttribute("aria-label", label);
      button.title = label;
    }
    textSourceRuntime?.targets?.invalidate?.(
      handle.token.interactionId,
      "caption-click-selection-migrated"
    );
    if (!operationOwnsHandle) {
      holdCaptionInteraction(migratedSelection, "toolbar-focus", true);
    }
    syncCaptionTargetVisual();
    repositionActiveInteractionUi();
  }

  function repositionActiveInteractionUi() {
    updateCaptionHistoryGeometry();
    if (!activeLookupTrigger && !activePopupElement) {
      return;
    }
    const toolbarRect = preferredTargetRect(activeLookupHandle);
    if (
      activeLookupTrigger &&
      toolbarRect &&
      activeLookupPointerPress?.actions !== activeLookupTrigger
    ) {
      positionLookupTrigger(activeLookupTrigger, toolbarRect);
    }
    const popup = document.querySelector("[data-owh-popup]");
    const popupRect = activeCaptionLookupOperation?.popup === popup
      ? captionLookupOperationPreferredRect(activeCaptionLookupOperation)
      : preferredTargetRect(activePopupHandle);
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
    const popupSubject = activeCaptionLookupOperation?.popup === popup
      ? activeCaptionLookupOperation.actionSubject
      : activePopupHandle;
    if (!popup || !popupSubject) {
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
        handle: context.lookupOperation
          ? currentCaptionLookupVisualHandle(context.lookupOperation)
          : context.handle,
        lookupOperation: context.lookupOperation ?? null,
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

    const captionTarget = isCaptionHandle(handle);
    const existingCaptionSnapshot = captionTarget
      ? captionLookupSnapshotByHandle.get(handle) ?? null
      : null;
    const captionSelectionSnapshot = captionTarget
      ? existingCaptionSnapshot ?? createCaptionLookupSelectionSnapshot(handle, rect)
      : null;
    if (captionTarget && !existingCaptionSnapshot) {
      recordLookupTimeline(
        captionSelectionSnapshot ? "snapshot-created" : "snapshot-failed",
        {
          reasonCode: captionSelectionSnapshot ? null : "selection-snapshot-unavailable",
          selectionId: captionSelectionSnapshot?.id ?? null,
          snapshotAvailable: Boolean(captionSelectionSnapshot),
          targetConnected: true
        }
      );
    }
    closeLookupTrigger();
    if (captionTarget && !captionSelectionSnapshot) {
      syncCaptionTargetVisual();
      return;
    }
    if (isCaptionHandle(handle) && handle.targetKind === "range") {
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
    if (captionSelectionSnapshot) {
      actions.dataset.owhSelectionId = captionSelectionSnapshot.id;
    }
    applyLookupActionsStyle(actions, glassTone, glassFilterId, glassWidth);
    actions.append(lookupTriggerSheen(glassTone));
    const resolveToolbarHandle = () =>
      activeLookupTrigger === actions && activeLookupHandle ? activeLookupHandle : handle;

    const button = document.createElement("button");
    button.type = "button";
    button.replaceChildren(lookupTriggerIcon());
    button.setAttribute("data-owh-lookup-trigger", "");
    button.dataset.owhLookupKind = handle.matchKind ?? "word";
    const label = handle.matchKind === "selection" ? "Translate selection" : `Look up ${handle.matchedText}`;
    button.setAttribute("aria-label", label);
    button.title = label;
    applyLookupTriggerStyle(button);
    const lookupButtonRecord = isCaptionHandle(handle)
      ? {
          button,
          actions,
          buttonId: `caption-lookup-button:${++captionLookupButtonIndex}`,
          selectionSnapshot: captionSelectionSnapshot
        }
      : null;
    if (lookupButtonRecord) {
      lookupButtonMetadata.set(button, lookupButtonRecord);
    }
    button.addEventListener("pointerdown", (event) => {
      if (lookupButtonRecord) {
        recordCaptionLookupInputEvent("input-pointerdown-button-target", event);
      }
      if (!event.isTrusted || event.button !== 0) {
        return;
      }
      if (!activeLookupPointerPress || activeLookupPointerPress.pointerId !== event.pointerId) {
        activeLookupPointerPress = {
          actions,
          pointerId: event.pointerId
        };
      }
    });
    button.addEventListener("click", (event) => {
      if (lookupButtonRecord) {
        recordLookupTimeline("input-click-button-target", {
          attemptId: activeCaptionLookupOperation?.attemptId ?? null,
          operationId: activeCaptionLookupOperation?.id ?? null,
          selectionId: captionSelectionSnapshot?.id ?? null,
          buttonId: lookupButtonRecord.buttonId,
          button: event.button,
          isTrusted: event.isTrusted,
          snapshotAvailable: Boolean(captionSelectionSnapshot),
          targetConnected: button.isConnected
        });
      }
      if (activeLookupPointerPress?.actions === actions) {
        activeLookupPointerPress = null;
      }
      if (event.detail > 1) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      window.clearTimeout(selectionLookupTimer);
      suppressHoverLookupUntil = performance.now() + 400;
      if (captionTarget) {
        if (!captionSelectionSnapshot) {
          recordLookupTimeline("arm-rejected", {
            reasonCode: "caption-snapshot-missing-at-click",
            selectionId: null,
            buttonId: lookupButtonRecord?.buttonId ?? null,
            isTrusted: event.isTrusted,
            snapshotAvailable: false,
            targetConnected: button.isConnected
          });
          return;
        }
        if (!activateCaptionLookupFromClick(event, captionSelectionSnapshot)) {
          recordLookupTimeline("commit-rejected", {
            reasonCode: "caption-click-activation-rejected",
            selectionId: captionSelectionSnapshot.id,
            buttonId: lookupButtonRecord?.buttonId ?? null,
            isTrusted: event.isTrusted,
            snapshotAvailable: true,
            targetConnected: button.isConnected
          });
        }
        return;
      }
      const capability = issueTrustedOperationCapability(event, "lookup");
      if (!capability) {
        return;
      }
      const lookupHandle = resolveToolbarHandle();
      if (!validateTargetAction(lookupHandle, "lookup")) {
        closeLookupTrigger();
        return;
      }
      void showPopup(lookupHandle, capability);
      closeLookupTrigger({ preserveHandle: lookupHandle });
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
        const actionHandle = resolveToolbarHandle();
        const succeeded = await runLearningAction("mark-known", {
          surface: actionHandle.matchedText,
          canonical: actionHandle.canonical,
          button: markKnownButton,
          quickAction: true,
          handle: actionHandle,
          interactionOrigin: interactionOriginForHandle(actionHandle),
          capability
        });
        if (succeeded && activeLookupTrigger === actions) {
          closeLookupTrigger();
        }
      });
      actions.append(lookupActionDivider(glassTone), markKnownButton);
    }

    installInteractionUiHolds(actions, resolveToolbarHandle, "toolbar");
    document.documentElement.append(actions);
    if (isCaptionScopedHandle(handle)) {
      activeToolbarUnmount = textSourceRuntime?.mountToolbar(actions) ?? null;
    }
    activeLookupTrigger = actions;
    activeLookupTriggerSignature = signature;
    activeLookupHandle = handle;
    activeLookupSelectionSnapshot = captionSelectionSnapshot;
    syncCaptionTargetVisual();
    positionLookupTrigger(actions, rect);
  }

  function syncCaptionTargetVisual() {
    const registry = captionHighlightRegistry();
    registry?.delete?.(CAPTION_HOVER_HIGHLIGHT_NAME);
    registry?.delete?.(CAPTION_SELECTION_HIGHLIGHT_NAME);

    const operationVisualHandle = activeCaptionLookupOperation?.intentState !== "TERMINAL"
      ? currentCaptionLookupVisualHandle(activeCaptionLookupOperation)
      : null;
    const selectedHandle = [
      activePopupHandle,
      activeLookupHandle,
      operationVisualHandle,
      captionClickSelectionHandle
    ].find(isCaptionScopedHandle) ?? null;
    const selectedHandles = Array.from(selectedHandle?.selectedHandles ?? []);
    const visualSelection = selectedHandle
      ? selectedHandles.length > 0 ? selectedHandles : [selectedHandle]
      : [];
    if (visualSelection.length > 0) {
      setCaptionTextHighlight(registry, CAPTION_SELECTION_HIGHLIGHT_NAME, visualSelection);
    } else if (activeCaptionLookupOperation && activeCaptionLookupOperation.intentState !== "TERMINAL") {
      setCaptionRangesHighlight(
        registry,
        CAPTION_SELECTION_HIGHLIGHT_NAME,
        activeCaptionLookupOperation.visualRanges
      );
    }
    if (
      isCaptionHandle(pointerCaptionHandle) &&
      !visualSelection.some((handle) => sameInteractionHandle(handle, pointerCaptionHandle))
    ) {
      setCaptionTextHighlight(registry, CAPTION_HOVER_HIGHLIGHT_NAME, [pointerCaptionHandle]);
    }
  }

  function syncCaptionLearningVisual() {
    const registry = captionHighlightRegistry();
    const HighlightConstructor = globalThis.Highlight;
    if (!registry || typeof HighlightConstructor !== "function") {
      return;
    }
    const ranges = [
      ...captionTextHighlightRanges(currentCaptionHandles.filter(isCaptionLearningHandle), true),
      ...retainedCaptionLearningSelectionRanges()
    ];
    if (ranges.length === 0) {
      registry.delete?.(CAPTION_LEARNING_HIGHLIGHT_NAME);
      return;
    }
    try {
      registry.set(CAPTION_LEARNING_HIGHLIGHT_NAME, new HighlightConstructor(...ranges));
    } catch {
      // Keep the previous learning highlight until a complete valid frame can replace it.
    }
  }

  function isCaptionLearningHandle(handle) {
    return isCaptionHandle(handle) &&
      handle.primaryElement?.getAttribute?.("data-owh-interaction-target") === "caption-highlight";
  }

  function captureCaptionLearningSelection(handle) {
    const frame = currentCaptionFrame;
    if (
      !isCaptionHandle(handle) ||
      handle.matchKind !== "selection" ||
      !frame ||
      handle.token.segmentId !== frame.segmentId ||
      handle.token.segmentRevision !== frame.revision
    ) {
      return null;
    }
    const selectedHandles = Array.from(handle.selectedHandles ?? []);
    const ranges = captionTextHighlightRanges(selectedHandles.length > 0 ? selectedHandles : [handle], true);
    if (ranges.length === 0) {
      return null;
    }
    return Object.freeze({
      segmentId: handle.token.segmentId,
      segmentRevision: handle.token.segmentRevision,
      surfaceEpoch: frame.surfaceEpoch,
      selectedInteractionIds: Object.freeze(
        selectedHandles.map((selectedHandle) => selectedHandle.token.interactionId)
      ),
      selectedCanonicals: Object.freeze(
        selectedHandles.map((selectedHandle) => normalize(selectedHandle.canonical))
      ),
      ranges: Object.freeze(ranges)
    });
  }

  function retainCaptionLearningSelection(selection, value) {
    const canonical = normalize(value);
    if (!selection || !canonical) {
      return;
    }
    if (hasCurrentCaptionLearningCanonical(canonical)) {
      retainedCaptionLearningSelections.delete(canonical);
      syncCaptionLearningVisual();
      return;
    }
    retainedCaptionLearningSelections.set(canonical, Object.freeze({
      ...selection,
      canonical,
      matcherGeneration
    }));
    syncCaptionLearningVisual();
  }

  function forgetCaptionLearningSelection(value) {
    const canonical = normalize(value);
    if (canonical && retainedCaptionLearningSelections.delete(canonical)) {
      syncCaptionLearningVisual();
    }
  }

  function retainedCaptionLearningSelectionRanges() {
    const frame = currentCaptionFrame;
    const snapshot = textSourceRuntime?.snapshot;
    const ranges = [];
    for (const [canonical, retainedSelection] of retainedCaptionLearningSelections) {
      if (hasCurrentCaptionLearningCanonical(canonical)) {
        retainedCaptionLearningSelections.delete(canonical);
        continue;
      }
      // YouTube can restart its caption source while the same rollup words remain visible.
      const sourceEnabled = Boolean(snapshot?.effectiveSourceDesired);
      const learningCurrent = matcherContainsCanonical(canonical) ||
        pendingLearningMutations.get(canonical)?.state === "learning" ||
        matcherGeneration <= retainedSelection.matcherGeneration;
      if (!sourceEnabled || !learningCurrent) {
        retainedCaptionLearningSelections.delete(canonical);
        continue;
      }
      if (!frame) {
        continue;
      }
      const selection = rebindRetainedCaptionLearningSelection(retainedSelection, frame);
      if (!selection) {
        if (retainedSelection.selectedCanonicals.length === 0) {
          retainedCaptionLearningSelections.delete(canonical);
        }
        continue;
      }
      if (selection !== retainedSelection) {
        retainedCaptionLearningSelections.set(canonical, selection);
      }
      ranges.push(...selection.ranges);
    }
    return ranges;
  }

  function rebindRetainedCaptionLearningSelection(selection, frame) {
    if (
      frame.segmentId === selection.segmentId &&
      frame.revision === selection.segmentRevision &&
      frame.surfaceEpoch === selection.surfaceEpoch &&
      selection.ranges.every((range) =>
        range.startContainer?.isConnected && range.endContainer?.isConnected
      )
    ) {
      return selection;
    }
    let handles = selection.selectedInteractionIds.map((interactionId) =>
      currentCaptionHandles.find((handle) =>
        handle?.token?.interactionId === interactionId && interactionHandleIsCurrent(handle)
      )
    );
    if (handles.some((handle) => !handle)) {
      handles = findRetainedCaptionSelectionHandles(selection.selectedCanonicals);
    }
    if (handles.length === 0) {
      return null;
    }
    const ranges = captionTextHighlightRanges(handles, true);
    if (ranges.length === 0) {
      return null;
    }
    return Object.freeze({
      ...selection,
      segmentId: frame.segmentId,
      segmentRevision: frame.revision,
      surfaceEpoch: frame.surfaceEpoch,
      selectedInteractionIds: Object.freeze(
        handles.map((handle) => handle.token.interactionId)
      ),
      ranges: Object.freeze(ranges)
    });
  }

  function findRetainedCaptionSelectionHandles(canonicals) {
    if (canonicals.length === 0) {
      return [];
    }
    const handles = currentCaptionHandles.filter((handle) =>
      isCaptionHandle(handle) && interactionHandleIsCurrent(handle)
    );
    const candidates = [];
    for (let index = 0; index <= handles.length - canonicals.length; index += 1) {
      const candidate = handles.slice(index, index + canonicals.length);
      if (
        candidate.every((handle, offset) => normalize(handle.canonical) === canonicals[offset]) &&
        captionHandlesShareWindow(candidate)
      ) {
        candidates.push(candidate);
      }
    }
    return candidates.length === 1 ? candidates[0] : [];
  }

  function captionHandlesShareWindow(handles) {
    let captionWindow = null;
    for (const handle of handles) {
      const range = Array.from(handle.highlightRanges ?? [])[0];
      const boundaryElement = range?.startContainer?.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement
        : range?.startContainer;
      const currentWindow = boundaryElement?.closest?.(".caption-window") ?? null;
      if (!currentWindow || (captionWindow && currentWindow !== captionWindow)) {
        return false;
      }
      captionWindow = currentWindow;
    }
    return Boolean(captionWindow);
  }

  function hasCurrentCaptionLearningCanonical(canonical) {
    return currentCaptionHandles.some((handle) =>
      isCaptionLearningHandle(handle) && normalize(handle.canonical) === canonical
    );
  }

  function matcherContainsCanonical(canonical) {
    return [...highlightMatcher.words.values(), ...highlightMatcher.phrases.values()].some(
      (match) => normalize(match.canonical) === canonical
    );
  }

  function setCaptionTextHighlight(registry, name, handles) {
    setCaptionRangesHighlight(registry, name, captionTextHighlightRanges(handles));
  }

  function setCaptionRangesHighlight(registry, name, inputRanges) {
    const HighlightConstructor = globalThis.Highlight;
    if (!registry || typeof HighlightConstructor !== "function") {
      return;
    }
    const ranges = Array.from(inputRanges ?? []).filter((range) =>
      range?.startContainer?.isConnected !== false && range?.endContainer?.isConnected !== false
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

  function captionTextHighlightRanges(handles, stable = false) {
    const ranges = handles.flatMap((handle) =>
      Array.from(handle?.highlightRanges ?? []).filter(
        (range) => range instanceof Range && !range.collapsed
      )
    );
    const StaticRangeConstructor = globalThis.StaticRange;
    if (!stable || typeof StaticRangeConstructor !== "function") {
      return ranges;
    }
    try {
      return ranges.map((range) => new StaticRangeConstructor({
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset
      }));
    } catch {
      return ranges;
    }
  }

  function captionHighlightRegistry() {
    try {
      return globalThis.CSS?.highlights ?? null;
    } catch {
      return null;
    }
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

  function captionLookupOperationIsActive(operation) {
    return Boolean(
      operation &&
      activeCaptionLookupOperation === operation &&
      operation.intentState === "COMMITTED" &&
      captionLookupMediaIdentityIsCurrent(operation.mediaIdentity)
    );
  }

  function captionLookupOperationRequestIsCurrent(operation, identity) {
    return Boolean(
      captionLookupOperationIsActive(operation) &&
      operation.requestIdentity &&
      operation.requestIdentity.transportRequestId === identity?.transportRequestId &&
      lookupTokensEqual(operation.requestIdentity.lookupToken, identity?.lookupToken)
    );
  }

  function mountCaptionLookupOperationPopup(operation, popup, reason = "initial") {
    activePopupUnmount?.();
    activePopupUnmount = null;
    activePopupElement = popup;
    operation.popup = popup;
    operation.viewState = reason === "initial" ? "MOUNTING" : "REMOUNTING";
    popup.dataset.owhLookupOperationId = operation.id;
    popup.dataset.owhLookupViewId = operation.viewId;
    let mountedToRuntimePortal = false;
    try {
      activePopupUnmount = textSourceRuntime?.mountPopup(popup) ?? null;
      mountedToRuntimePortal = popup.isConnected;
    } catch (error) {
      recordLookupTimeline("popup-mount-error", {
        reasonCode: error instanceof Error ? error.name : "portal-mount-error",
        attemptId: operation.attemptId,
        operationId: operation.id,
        requestId: operation.requestId,
        viewId: operation.viewId,
        targetConnected: popup.isConnected
      });
    }
    if (!popup.isConnected && document.documentElement?.isConnected) {
      popup.removeAttribute("data-owh-caption-portal-child");
      document.documentElement.append(popup);
      mountedToRuntimePortal = false;
      recordLookupTimeline("popup-fallback-mounted", {
        reasonCode: reason,
        attemptId: operation.attemptId,
        operationId: operation.id,
        requestId: operation.requestId,
        viewId: operation.viewId,
        targetConnected: true
      });
    }
    recordLookupTimeline(reason === "initial" ? "popup-mounted" : "popup-remounted", {
      reasonCode: mountedToRuntimePortal ? "caption-portal" : "document-fallback",
      attemptId: operation.attemptId,
      operationId: operation.id,
      requestId: operation.requestId,
      viewId: operation.viewId,
      targetConnected: popup.isConnected
    });
    return popup.isConnected;
  }

  function ensureCaptionLookupOperationPopup(operation, reason = "initial") {
    if (!captionLookupOperationIsActive(operation)) {
      return null;
    }
    let popup = operation.popup;
    if (!(popup instanceof HTMLElement)) {
      const rect = captionLookupOperationPreferredRect(operation);
      if (!rect) {
        return null;
      }
      if (activePopupElement && activePopupElement !== popup) {
        closePopup({
          restorePointerHold: false,
          reason: "superseded-by-caption-operation",
          terminateOperation: true
        });
      }
      popup = getPopup(operation.actionSubject, rect);
      operation.popup = popup;
    }
    mountCaptionLookupOperationPopup(operation, popup, reason);
    const rect = captionLookupOperationPreferredRect(operation);
    if (rect) {
      popup.dataset.owhPlacement = "above";
      positionPopup(popup, rect);
    }
    return popup;
  }

  function nextAnimationFrame() {
    return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
  }

  async function remountCaptionLookupOperationView(operation, reason) {
    if (!captionLookupOperationIsActive(operation)) {
      return null;
    }
    if (operation.remountPromise) {
      return operation.remountPromise;
    }
    const remount = (async () => {
      operation.viewState = "REMOUNTING";
      const popup = ensureCaptionLookupOperationPopup(operation, reason);
      if (!popup) {
        operation.viewState = "DETACHED";
        return null;
      }
      await nextAnimationFrame();
      if (!captionLookupOperationIsActive(operation) || !popup.isConnected) {
        operation.viewState = "DETACHED";
        return null;
      }
      operation.viewState = "VISIBLE";
      recordLookupTimeline("popup-visible", {
        reasonCode: reason,
        attemptId: operation.attemptId,
        operationId: operation.id,
        requestId: operation.requestId,
        viewId: operation.viewId,
        targetConnected: true
      });
      return popup;
    })();
    operation.remountPromise = remount;
    try {
      return await remount;
    } finally {
      if (operation.remountPromise === remount) {
        operation.remountPromise = null;
      }
    }
  }

  async function makeCaptionLookupOperationViewVisible(operation) {
    const popup = ensureCaptionLookupOperationPopup(operation, "initial");
    if (!popup) {
      operation.viewState = "MOUNT_FAILED";
      recordLookupTimeline("popup-mount-error", {
        reasonCode: "no-popup-shell",
        attemptId: operation.attemptId,
        operationId: operation.id,
        viewId: operation.viewId
      });
      return null;
    }
    await nextAnimationFrame();
    if (!captionLookupOperationIsActive(operation)) {
      return null;
    }
    if (!popup.isConnected) {
      mountCaptionLookupOperationPopup(operation, popup, "detached-before-visible");
      await nextAnimationFrame();
    }
    if (!popup.isConnected) {
      operation.viewState = "MOUNT_FAILED";
      recordLookupTimeline("popup-mount-error", {
        reasonCode: "popup-not-connected-after-fallback",
        attemptId: operation.attemptId,
        operationId: operation.id,
        viewId: operation.viewId,
        targetConnected: false
      });
      return null;
    }
    operation.viewState = "VISIBLE";
    recordLookupTimeline("popup-visible", {
      attemptId: operation.attemptId,
      operationId: operation.id,
      requestId: operation.requestId,
      viewId: operation.viewId,
      targetConnected: true
    });
    closeLookupTrigger({
      preserveCaptionSelection: true,
      preserveHandle: operation.visualHandle,
      reason: "popup-visible"
    });
    return popup;
  }

  function captionLookupLearningActionOptions(operation, popup) {
    const subject = operation.actionSubject;
    const learningContext = {
      handle: subject,
      lookupOperation: operation,
      surface: subject.matchedText,
      canonical: normalize(subject.canonical ?? subject.matchedText),
      result: { word: subject.matchedText }
    };
    popupLearningContexts.set(popup, learningContext);
    return {
      popup,
      learningActions: learningActionsFor(subject),
      onLearningAction: async (action, button, learningCapability) => {
        await runLearningAction(action, {
          surface: learningContext.surface,
          canonical: learningContext.canonical,
          result: learningContext.result,
          context: subject.getActionPolicy?.().allowCaptionContextForLearning
            ? String(operation.payload.contextText ?? "").slice(0, 280)
            : "",
          button,
          handle: currentCaptionLookupVisualHandle(operation),
          lookupOperation: operation,
          interactionOrigin: "youtube-caption",
          capability: learningCapability
        });
      }
    };
  }

  function initializeCaptionLookupOperationPopup(operation, popup) {
    popup.dataset.state = "loading";
    popup.dataset.providerState = "loading";
    popup.dataset.contextState = "loading";
    popup.dataset.streamUpdates = "0";
    const learningActionOptions = captionLookupLearningActionOptions(operation, popup);
    const progressRoot = lookupProgressNode();
    popup.replaceChildren(progressRoot);
    if (learningActionOptions.learningActions.some((action) => isPopupWordbookAction(action.action))) {
      appendLearningActionButtons(progressRoot, learningActionOptions);
    }
    return learningActionOptions;
  }

  function handleCaptionLookupOperationProgress(operation, identity, update) {
    if (
      !captionLookupOperationRequestIsCurrent(operation, identity) ||
      !lookupEnvelopeIsCurrent(
        update.envelope,
        identity,
        () => captionLookupOperationRequestIsCurrent(operation, identity)
      )
    ) {
      dropStaleLookupMessage();
      recordLookupTimeline("response-dropped", {
        reasonCode: "operation-progress-stale",
        attemptId: operation.attemptId,
        operationId: operation.id,
        requestId: identity.transportRequestId,
        viewId: operation.viewId
      });
      return;
    }
    const popup = operation.popup;
    if (!(popup instanceof HTMLElement)) {
      return;
    }
    if (!popup.isConnected) {
      operation.viewState = "DETACHED";
      void remountCaptionLookupOperationView(operation, "progress-while-detached");
    }
    if (update.kind === "start") {
      applyLookupPlan(popup, update.plan);
    } else if (update.kind === "provider") {
      renderProviderLookupResult(popup, update.providerResult);
    } else if (update.kind === "context-result") {
      renderContextLookupResult(identity.transportRequestId, popup, update.response);
    } else if (update.kind === "context-progress") {
      renderCaptionLookupOperationContextProgress(operation, update.contextExplanation);
    }
    const rect = captionLookupOperationPreferredRect(operation);
    if (rect) {
      positionPopup(popup, rect);
    }
  }

  function renderCaptionLookupOperationContextProgress(operation, contextExplanation) {
    const popup = operation.popup;
    const slot = popup?.querySelector?.("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector?.("[data-owh-slot-body]");
    if (!popup || !slot || !body) {
      return;
    }
    body.replaceChildren(contextExplanationNode(contextExplanation, {
      streaming: true,
      showTitle: false,
      expandedStageIds: expandedContextStageIds(body)
    }));
    slot.dataset.state = "streaming";
    popup.dataset.contextState = "streaming";
    popup.dataset.streamUpdates = String(Number(popup.dataset.streamUpdates ?? 0) + 1);
    updatePopupProgressState(popup);
  }

  function renderCaptionLookupOperationResponse(operation, response, learningActionOptions) {
    const popup = operation.popup;
    if (!(popup instanceof HTMLElement)) {
      return;
    }
    popup.dataset.cacheHit = String(Boolean(response?.cacheHit));
    if (!response?.ok) {
      popup.dataset.state = String(response?.status ?? "error");
      const wordbookToggle = popup.querySelector("[data-owh-popup-wordbook-toggle]");
      popup.replaceChildren(errorNode(response ?? {
        ok: false,
        status: "runtime-error",
        error: "Lookup failed before a response was available."
      }, (retryCapability) => {
        void retryCaptionLookupOperation(operation, retryCapability);
      }));
      if (wordbookToggle) {
        placePopupWordbookToggle(popup, wordbookToggle);
      }
      return;
    }
    popup.dataset.state = "success";
    const learningContext = popupLearningContexts.get(popup);
    if (learningContext) {
      learningContext.result = response.result;
    }
    completeLookupPopup(popup, response.result, learningActionOptions);
  }

  function shouldForceCaptionLookupTransportStartFailure() {
    if (typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__) {
      return isExactTextSourceTestFixture(textSourceTestBridge) &&
        document.documentElement.getAttribute("data-owh-test-lookup-start-failure") === "true";
    }
    return false;
  }

  async function startCaptionLookupOperationRequest(operation, popup, learningActionOptions) {
    if (!captionLookupOperationIsActive(operation) || !popup?.isConnected) {
      return false;
    }
    operation.requestState = "STARTING";
    const popupGeneration = ++latestPopupRequestId;
    const identity = Object.freeze({
      transportRequestId: `lookup-${Date.now().toString(36)}-${(++transportRequestIndex).toString(36)}`,
      lookupToken: Object.freeze({
        popupGeneration,
        target: operation.requestToken
      })
    });
    operation.requestIdentity = identity;
    operation.requestId = identity.transportRequestId;
    const request = shouldForceCaptionLookupTransportStartFailure()
      ? Object.freeze({
          requestId: identity.transportRequestId,
          started: false,
          response: Promise.resolve({
            ok: false,
            status: "runtime-error",
            error: "Forced lookup transport start failure."
          }),
          cancel() {}
        })
      : startLookup({
          word: operation.payload.matchedText,
          canonical: operation.payload.canonical,
          context: runtimeConfigState.sendContext ? operation.payload.contextText : "",
          lookupKind: operation.payload.matchKind ?? "word"
        }, identity, () => captionLookupOperationRequestIsCurrent(operation, identity), (update) => {
          handleCaptionLookupOperationProgress(operation, identity, update);
        });
    operation.requestController = request;
    if (!request.started) {
      operation.requestState = "FAILED";
      recordLookupTimeline("request-start-failed", {
        reasonCode: "transport-not-started",
        attemptId: operation.attemptId,
        operationId: operation.id,
        requestId: operation.requestId,
        viewId: operation.viewId
      });
    } else {
      operation.requestState = "IN_FLIGHT";
      recordCaptionLookupOperationEvent("request-started", operation, {
        reason: "transport-started"
      });
    }
    const lookupStartedAt = performance.now();
    const response = await request.response;
    hoverLookupDurations.push(performance.now() - lookupStartedAt);
    diagnostics.timing.hoverLookupP95Ms = percentile(hoverLookupDurations, 95);
    if (!captionLookupOperationRequestIsCurrent(operation, identity)) {
      dropStaleLookupMessage();
      recordLookupTimeline("response-dropped", {
        reasonCode: "operation-response-stale",
        attemptId: operation.attemptId,
        operationId: operation.id,
        requestId: identity.transportRequestId,
        viewId: operation.viewId
      });
      return false;
    }
    operation.requestState = response?.ok ? "SUCCEEDED" : "FAILED";
    if (!operation.popup?.isConnected) {
      await remountCaptionLookupOperationView(operation, "response-while-detached");
    }
    renderCaptionLookupOperationResponse(operation, response, learningActionOptions);
    const rect = captionLookupOperationPreferredRect(operation);
    if (rect && operation.popup?.isConnected) {
      positionPopup(operation.popup, rect);
    }
    refreshDiagnostics();
    writeDiagnostics();
    return true;
  }

  async function retryCaptionLookupOperation(operation, capability) {
    if (
      !captionLookupOperationIsActive(operation) ||
      !consumeTrustedOperationCapability(capability, "lookup")
    ) {
      return false;
    }
    operation.requestController?.cancel?.("retry");
    operation.requestController = null;
    operation.requestIdentity = null;
    operation.requestId = null;
    operation.requestState = "NOT_STARTED";
    const popup = operation.popup?.isConnected
      ? operation.popup
      : await remountCaptionLookupOperationView(operation, "retry");
    if (!popup) {
      return false;
    }
    const learningActionOptions = initializeCaptionLookupOperationPopup(operation, popup);
    return startCaptionLookupOperationRequest(operation, popup, learningActionOptions);
  }

  async function startCaptionLookupOperation(operation) {
    if (!captionLookupOperationIsActive(operation)) {
      return false;
    }
    const popup = ensureCaptionLookupOperationPopup(operation, "initial");
    if (!popup) {
      operation.viewState = "MOUNT_FAILED";
      recordLookupTimeline("request-start-failed", {
        reasonCode: "popup-shell-unavailable",
        attemptId: operation.attemptId,
        operationId: operation.id,
        viewId: operation.viewId
      });
      return false;
    }
    const learningActionOptions = initializeCaptionLookupOperationPopup(operation, popup);
    const visiblePopup = await makeCaptionLookupOperationViewVisible(operation);
    if (!visiblePopup) {
      operation.requestState = "FAILED";
      recordLookupTimeline("request-start-failed", {
        reasonCode: "popup-not-visible",
        attemptId: operation.attemptId,
        operationId: operation.id,
        viewId: operation.viewId
      });
      return false;
    }
    return startCaptionLookupOperationRequest(operation, visiblePopup, learningActionOptions);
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
    window.requestAnimationFrame(() => {
      if (popup.isConnected) {
        recordLookupTimeline("popup-visible", {
          operationId: activeCaptionLookupOperation?.id ?? null,
          requestId: activeCaptionLookupOperation?.requestId ?? null,
          viewId: activeCaptionLookupOperation?.viewId ?? null,
          targetConnected: true
        });
      }
    });

    const lookupStartedAt = performance.now();
    const identity = Object.freeze({
      transportRequestId: `lookup-${Date.now().toString(36)}-${(++transportRequestIndex).toString(36)}`,
      lookupToken: Object.freeze({
        popupGeneration: requestId,
        target: handle.token
      })
    });
    const responsePromise = lookupMessage({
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
    recordLookupTimeline("transport-start", {
      operationId: activeCaptionLookupOperation?.id ?? null,
      requestId: identity.transportRequestId,
      viewId: activeCaptionLookupOperation?.viewId ?? null
    });
    const response = await responsePromise;
    recordLookupTimeline(response?.ok ? "transport-response" : "transport-error", {
      reasonCode: response?.ok ? null : response?.status ?? "lookup-failed",
      operationId: activeCaptionLookupOperation?.id ?? null,
      requestId: identity.transportRequestId,
      viewId: activeCaptionLookupOperation?.viewId ?? null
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
      lookupTransport.activeIdentity?.transportRequestId === identity?.transportRequestId &&
      lookupTokensEqual(lookupTransport.activeIdentity?.lookupToken, identity?.lookupToken) &&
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
      recordLookupTimeline("popup-create", {
        operationId: activeCaptionLookupOperation?.id ?? null,
        viewId: activeCaptionLookupOperation?.viewId ?? null,
        targetConnected: popup.isConnected
      });
    }
    installPopupInteractionHolds(popup);
    applyConfiguredLookupPopupTheme(popup);
    return popup;
  }

  function applyConfiguredLookupPopupTheme(popup) {
    // Result popups follow the explicit preference. Sampling elementFromPoint here can
    // accidentally treat our own dark retained-caption window as the page background.
    const tone = runtimeConfigState.lookupPopupTheme === "dark" ? "dark" : "light";
    popup.dataset.owhGlassTone = tone;
    applyPopupStyle(popup, tone);
  }

  function refreshActiveLookupPopupTheme() {
    if (activePopupElement?.isConnected) {
      applyConfiguredLookupPopupTheme(activePopupElement);
    }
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
      recordLookupTimeline("popup-mounted", {
        operationId: activeCaptionLookupOperation?.id ?? null,
        viewId: activeCaptionLookupOperation?.viewId ?? null,
        targetConnected: popup.isConnected
      });
      return;
    }
    popup.removeAttribute("data-owh-caption-portal-child");
    if (popup.parentNode !== document.documentElement) {
      document.documentElement.append(popup);
    }
    recordLookupTimeline("popup-mounted", {
      targetConnected: popup.isConnected
    });
  }

  function handlePopupViewDetached(popup, detail = {}) {
    const operation = activeCaptionLookupOperation?.popup === popup
      ? activeCaptionLookupOperation
      : null;
    recordLookupTimeline("popup-detached", {
      reasonCode: detail.reason ?? "popup-detached",
      attemptId: operation?.attemptId ?? null,
      operationId: operation?.id ?? null,
      requestId: operation?.requestId ?? null,
      viewId: operation?.viewId ?? null,
      targetConnected: popup?.isConnected ?? false
    });
    if (operation && captionLookupOperationIsActive(operation)) {
      operation.viewState = "DETACHED";
      void remountCaptionLookupOperationView(
        operation,
        detail.reason ?? "popup-detached"
      ).then((remountedPopup) => {
        if (!remountedPopup && captionLookupOperationIsActive(operation)) {
          freezeLookupIncident("popup-remount-failed", {
            attemptId: operation.attemptId,
            operationId: operation.id,
            requestId: operation.requestId
          });
        }
      });
      return;
    }
    closePopup({
      restorePointerHold: false,
      reason: detail.reason ?? "popup-detached"
    });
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
    const lookupOperation = activeCaptionLookupOperation?.popup === popup
      ? activeCaptionLookupOperation
      : null;
    const pointerRestoreHandle = lookupOperation ? null : handle;
    recordLookupTimeline("popup-close", {
      reasonCode: options.reason ?? "popup-close-unspecified",
      operationId: lookupOperation?.id ?? null,
      requestId: lookupOperation?.requestId ?? null,
      viewId: lookupOperation?.viewId ?? null,
      targetConnected: popup?.isConnected ?? false
    });
    latestPopupRequestId += 1;
    cancelActiveLookup(options.reason ?? "popup-closed");
    if (options.resumePlaybackImmediately === true && isCaptionHandle(handle)) {
      textSourceRuntime?.releasePlaybackInteractionImmediately?.(
        handle.token.interactionId,
        "popup-outside-dismiss"
      );
    }
    if (
      options.restorePointerHold !== false &&
      pointerIsInsideCaptionHandle(pointerRestoreHandle)
    ) {
      holdCaptionInteraction(pointerRestoreHandle, "highlight-pointer", false);
    }
    if (lookupOperation && isFinitePoint(lastTrustedPointer)) {
      // Removing an operation popup can expose a rebuilt caption under an unmoved
      // pointer. Do not treat that DOM retarget as fresh hover intent.
      cancelCaptionPointerInteraction({ preserveLookupTrigger: true });
      blockedCaptionHoverPoint = { ...lastTrustedPointer };
    }
    releasePopupCaptionInteractionHolds(handle);
    activePopupHandle = null;
    activePopupElement = null;
    const selectedVisualHandle = lookupOperation?.visualHandle ?? handle;
    if (
      selectedVisualHandle === captionClickSelectionHandle &&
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
    if (lookupOperation && options.terminateOperation !== false) {
      finishCaptionLookupOperation(
        lookupOperation,
        options.reason ?? "popup-closed-unspecified"
      );
    }
    disposeEphemeralHandle(handle, options.reason ?? "popup-closed");
    scheduleCaptionHistoryWindowHide();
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
    if (activeLookupTrigger || handle) {
      recordLookupTimeline("toolbar-close", {
        reasonCode: options.reason ?? "toolbar-close-unspecified",
        operationId: activeCaptionLookupOperation?.id ?? null,
        requestId: activeCaptionLookupOperation?.requestId ?? null,
        viewId: activeCaptionLookupOperation?.viewId ?? null,
        targetConnected: activeLookupTrigger?.isConnected ?? false
      });
    }
    if (pendingCaptionSelectionRebindHandle === handle) {
      pendingCaptionSelectionRebindHandle = null;
    }
    if (pendingCaptionSelectionMigration?.handle === handle) {
      pendingCaptionSelectionMigration = null;
    }
    const preserveCaptionSelection = options.preserveCaptionSelection === true ||
      options.preserveHandle === handle ||
      sameInteractionHandle(activePopupHandle, handle);
    cancelHighlightActionsClose();
    if (activeLookupPointerPress?.actions === activeLookupTrigger) {
      activeLookupPointerPress = null;
    }
    releaseCaptionInteraction(handle, "toolbar-pointer");
    releaseCaptionInteraction(handle, "toolbar-focus");
    activeToolbarUnmount?.();
    activeToolbarUnmount = null;
    activeLookupTrigger?.remove();
    activeLookupTrigger = null;
    activeLookupTriggerSignature = "";
    activeLookupHandle = null;
    activeLookupSelectionSnapshot = null;
    if (handle === captionClickSelectionHandle && !preserveCaptionSelection) {
      captionClickSelectionHandle = null;
      selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    disposeEphemeralHandle(handle, "toolbar-closed", options.preserveHandle ?? null);
    scheduleCaptionHistoryWindowHide();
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
    domHighlighter.resetPendingScan();
    cancelArmedCaptionLookupOperation("highlighting-disabled");
    closeLookupTrigger();
    closePopup();
    captionHistory.reset();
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
    const lookupOperation = input.lookupOperation ?? null;
    if (lookupOperation) {
      const policy = lookupOperation.actionSubject?.getActionPolicy?.() ?? {};
      const allowed = captionLookupOperationIsActive(lookupOperation) && (
        (action === "lookup" && policy.allowLookup !== false) ||
        (action === "mark-known" && policy.allowMarkKnown === true) ||
        (action === "mark-learning" && policy.allowMarkLearning === true) ||
        (action === "add-learning" && policy.allowAddLearning === true)
      );
      if (!allowed) {
        return false;
      }
    } else {
      const expectedToken = handle?.token;
      if (!validateTargetAction(handle, action, expectedToken)) {
        return false;
      }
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
    const captionLearningSelection = captureCaptionLearningSelection(handle);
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
      retainCaptionLearningSelection(captionLearningSelection, canonical);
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
    retainCaptionLearningSelection(
      captionLearningSelection,
      localEntry.canonical ?? requestedCanonical
    );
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
    const normalized = normalize(response.word || canonical || surface);
    if (response.mode === "lumoralingo") {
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
      forgetCaptionLearningSelection(normalized);
      unwrapHighlightsForCanonical(normalized);
      if (!options.quickAction && canUpdateLearningUi(options.handle, button)) {
        setLearningActionButton(button, "mark-learning", "Mark Learning");
      }
      if (response.refreshError && button.isConnected) {
        button.title = response.refreshError;
      }
      return true;
    }
    removeVocabularyEntry(normalized, operationId);
    forgetCaptionLearningSelection(normalized);
    unwrapHighlightsForCanonical(normalized);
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
    const captionLearningSelection = captureCaptionLearningSelection(options.handle);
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
    retainCaptionLearningSelection(captionLearningSelection, normalized);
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
