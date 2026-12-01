import { extensionI18n } from "../i18n.js";
import { DEFAULT_YOUTUBE_CAPTION_HISTORY_COUNT } from "../../../../packages/extension-config/src/index.js";
import { onboardingPracticeScenario } from "../../runtime-src/onboarding-document.js";
import { createCaptionHistoryWindow } from "./captions/caption-history.js";
import { createCaptionInteractionController } from "./captions/caption-interaction-controller.js";
import { createCaptionLookupController } from "./captions/caption-lookup-controller.js";
import { createCaptionPositionController } from "./captions/caption-position-controller.js";
import { createConfigurationController } from "./state/configuration-controller.js";
import { createLookupView } from "./lookup/lookup-view.js";
import { createLookupPopupController } from "./lookup/lookup-popup-controller.js";
import { createLookupSurface } from "./lookup/lookup-surface.js";
import { createLookupToolbarController } from "./lookup/lookup-toolbar-controller.js";
import { createDomHighlighter } from "./highlighting/dom-highlighter.js";
import { createHighlightStateController } from "./highlighting/highlight-state-controller.js";
import { createInlineGlossController } from "./gloss/inline-gloss-controller.js";
import { createInteractionEventRouter } from "./interaction/interaction-events.js";
import { createInteractionGeometry } from "./interaction/interaction-geometry.js";
import { createInteractionTargetController } from "./interaction/interaction-target-controller.js";
import { createLearningController, logLearningEvent } from "./wordbook/learning-controller.js";
import { createLookupTransport, sendMessage as sendRuntimeMessage } from "./lookup/lookup-transport.js";
import { createLookupTimeline, hashDiagnosticIdentity } from "./lookup/lookup-timeline.js";
import {
  createEmptyYouTubeCaptionDiagnostics,
  createRuntimeDiagnostics,
  isExactTextSourceTestFixture
} from "./state/runtime-diagnostics.js";
import { createRuntimeDiagnosticClient } from "./state/runtime-diagnostic-client.js";
import { createRuntimeDiagnosticPanel } from "./state/runtime-diagnostic-panel.js";
import {
  isTopFrame,
  normalizeContentValue,
  percentile,
  recordRuntimeMetric
} from "./state/runtime-values.js";
import { createTrustedOperationAuthority } from "./interaction/trusted-operation-authority.js";
import { createWordbookController } from "./wordbook/wordbook-controller.js";
import {
  createWordbookValueTools,
  firstBoolean,
  firstLookupPopupTheme
} from "./wordbook/wordbook-values.js";

export function startContentApplication(practice = null) {
  const practiceScenario = onboardingPracticeScenario(document.location);
  if (Boolean(practice) !== Boolean(practiceScenario) ||
      (practice && (typeof practice.sendMessage !== "function" || typeof practice.connectLookup !== "function"))) {
    throw new Error("Onboarding must use its bundled practice services.");
  }
  const sendMessage = practice ? practice.sendMessage : sendRuntimeMessage;
  const CORE = globalThis.__OWH_CORE_HIGHLIGHTER__ ?? null;
  const normalize = (value) => normalizeContentValue(CORE, value);
  const wordbookValues = createWordbookValueTools({ normalize });
  const {
    arrayOfStrings,
    fallbackFindTextMatches,
    isValidPhraseSurface,
    opaqueKeyFromPayload
  } = wordbookValues;
  const BUILD_MODE = ["prod", "dev", "test"].includes(globalThis.__OWH_BUILD_CONFIG__?.mode)
    ? globalThis.__OWH_BUILD_CONFIG__.mode
    : "prod";
  const BUILD_ID = String(globalThis.__OWH_BUILD_CONFIG__?.buildId ?? `${BUILD_MODE}-unknown`);
  const EXTENSION_VERSION = String(chrome.runtime.getManifest?.().version ?? "unknown");
  const CONTENT_SCRIPT_INSTANCE_ID = globalThis.crypto?.randomUUID?.() ??
    `content-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const TOP_FRAME = isTopFrame();
  const runtimeDiagnosticClient = createRuntimeDiagnosticClient({
    buildConfig: globalThis.__OWH_BUILD_CONFIG__,
    contentScriptInstanceId: CONTENT_SCRIPT_INSTANCE_ID,
    location,
    sendMessage,
    topFrame: TOP_FRAME
  });
  if (!practice) {
    runtimeDiagnosticClient.installGlobalErrorBoundaries(window);
  }
  const runtimeDiagnosticPanel = createRuntimeDiagnosticPanel({
    buildMode: BUILD_MODE,
    document,
    location,
    sendMessage,
    topFrame: TOP_FRAME,
    window
  });
  runtimeDiagnosticClient.record("runtime", "content-script-start", {
    buildMode: BUILD_MODE
  });
  let diagnosticsEnabled = false;
  const pendingRuntimeUiEvents = [];
  let runtimeUiReady = false;
  const textSourceTestBridge =
    typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__
      ? globalThis.__OWH_TEXT_SOURCE_TEST_BRIDGE__
      : undefined;
  const textSourceRuntimeShouldStart = practice ? practiceScenario === "captions" :
    location.hostname === "www.youtube.com" || isExactTextSourceTestFixture(textSourceTestBridge);
  const textSourceRuntimeApi = globalThis.__OWH_TEXT_SOURCE_RUNTIME__;
  const textSourceRuntime = textSourceRuntimeApi?.createTextSourceRuntime?.({
    document,
    window,
    config: {
      siteEnabled: false,
      youtubeCaptionsEnabled: false,
      youtubePlaybackTrackingEnabled: false,
      lumoraSignedIn: false,
      lumoraSessionVersion: "",
      buildMode: BUILD_MODE
    },
    core: CORE ?? { findTextMatches: fallbackFindTextMatches },
    recordYoutubeActivity: practice ? undefined : async (delta) => {
      recordYoutubeActivityUploadDiagnostic("attempt", delta);
      let response;
      try {
        response = await sendMessage({
          type: "OWH_RECORD_YOUTUBE_ACTIVITY",
          localDate: delta.localDate,
          activeSecondsDelta: delta.activeSecondsDelta,
          sessionVersion: delta.sessionVersion
        });
      } catch (error) {
        recordYoutubeActivityUploadDiagnostic("transport-error", delta);
        if (diagnosticsEnabled) {
          console.warn("[LumoraLingo][youtube-activity] upload:transport-error");
        }
        throw error;
      }
      if (response?.ok === true) {
        recordYoutubeActivityUploadDiagnostic("success", delta);
        if (diagnosticsEnabled) {
          console.info("[LumoraLingo][youtube-activity] upload:success", {
            localDate: delta.localDate,
            activeSecondsDelta: delta.activeSecondsDelta
          });
        }
      } else {
        const reason = String(response?.reason ?? "invalid_response");
        recordYoutubeActivityUploadDiagnostic("rejected", delta, reason);
        if (diagnosticsEnabled) {
          console.warn("[LumoraLingo][youtube-activity] upload:rejected", { reason });
        }
      }
      return response;
    },
    isTopFrame: TOP_FRAME,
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
      onActivityChange: (snapshot) => enqueueRuntimeUiEvent("activity", snapshot),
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
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE"]);
  const MUTATION_DEBOUNCE_MS = 40;
  const SELECTION_LOOKUP_DEBOUNCE_MS = 80;
  const CAPTION_HOVER_INTENT_MS = 100;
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
    "youtubeCaptionHistoryCount",
    "youtubePlaybackTrackingEnabled",
    "sendContext",
    "accountExplanationsEnabled",
    "llmEnabled",
    "inlineGlossEnabled",
    "inlineGlossSource",
    "lumoraBackendOrigin",
    "llmProfiles",
    "activeLlmProfileId",
    "uiLocale",
    "explanationLocale",
    "lookupPopupTheme",
    "diagnosticsEnabled",
    "runtimeDiagnosticsEnabled",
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

  const runtimeConfigState = {
    initialized: false,
    siteEnabled: false,
    youtubeCaptionsEnabled: false,
    youtubeCaptionHistoryCount: DEFAULT_YOUTUBE_CAPTION_HISTORY_COUNT,
    youtubePlaybackTrackingEnabled: false,
    lumoraSignedIn: false,
    lumoraSessionVersion: "",
    sendContext: true,
    accountExplanationsEnabled: true,
    llmEnabled: false,
    inlineGlossEnabled: false,
    inlineGlossSource: "custom",
    activeLlmProfileId: "",
    activeLlmProfileRevision: "",
    llmProviderType: "",
    llmBaseUrl: "",
    llmModel: "",
    uiLocale: extensionI18n.locale,
    explanationLocale: extensionI18n.locale,
    lookupPopupTheme: "light",
    diagnosticsEnabled: false,
    runtimeDiagnosticsEnabled: false,
    opaqueWordbookKey: ""
  };
  let latestPopupRequestId = 0;
  let activePopupHandle = null;
  let activeLookupTrigger = null;
  let activeLookupTriggerSignature = "";
  let activeLookupHandle = null;
  let activeLookupPointerPress = null;
  let quickMarkKnownUsed = false;
  let highlightingDisabled = true;
  let selectionLookupTimer = 0;
  let contextProgressFrame = 0;
  let pendingContextProgress = null;
  let suppressHoverLookupUntil = 0;
  let suppressPlayerToggleUntil = 0;
  let interactionIndex = 0;
  let transportRequestIndex = 0;
  let activePopupUnmount = null;
  let activePopupElement = null;
  let pointerCaptionHandle = null;
  let pointerCaptionBlock = false;
  let captionPointerGesture = null;
  let stationaryCaptionExit = null;
  let pendingCaptionHoverContinuation = null;
  let pendingCaptionSelectionRebindHandle = null;
  let pendingCaptionSelectionMigration = null;
  let activeLookupSelectionSnapshot = null;
  let blockedCaptionHoverPoint = null;
  let lastPointerMotionAt = 0;
  let captionClickSelectionHandle = null;
  let selectedCaptionHandles = [];
  let currentCaptionPortal = null;
  let currentCaptionFrame = null;
  const accountContextForCaption = (handle) => String(
    handle?.captionHistoryEntryText ?? currentCaptionFrame?.contextText ?? ""
  ).slice(0, 280);
  let currentCaptionHandles = [];
  let captionActualHighlights = [];
  let lastInputModality = "pointer";
  let lastTrustedPointer = null;
  let captionPauseIntentStartedAt = 0;
  let captionResumeStartedAt = 0;
  let highlightState;
  let interactionGeometry;
  let interactionTargets;
  let inlineGloss;
  let learning;
  let lookupPopup;
  let lookupToolbar;
  let lookupTransport;

  const interactionEventState = {
    get activeLookupHandle() { return activeLookupHandle; },
    set activeLookupHandle(value) { activeLookupHandle = value; },
    get activeLookupPointerPress() { return activeLookupPointerPress; },
    set activeLookupPointerPress(value) { activeLookupPointerPress = value; },
    get activeLookupSelectionSnapshot() { return activeLookupSelectionSnapshot; },
    set activeLookupSelectionSnapshot(value) { activeLookupSelectionSnapshot = value; },
    get activeLookupTrigger() { return activeLookupTrigger; },
    set activeLookupTrigger(value) { activeLookupTrigger = value; },
    get activeLookupTriggerSignature() { return activeLookupTriggerSignature; },
    set activeLookupTriggerSignature(value) { activeLookupTriggerSignature = value; },
    get activePopupElement() { return activePopupElement; },
    set activePopupElement(value) { activePopupElement = value; },
    get activePopupHandle() { return activePopupHandle; },
    set activePopupHandle(value) { activePopupHandle = value; },
    get activePopupUnmount() { return activePopupUnmount; },
    set activePopupUnmount(value) { activePopupUnmount = value; },
    get blockedCaptionHoverPoint() { return blockedCaptionHoverPoint; },
    set blockedCaptionHoverPoint(value) { blockedCaptionHoverPoint = value; },
    get captionActualHighlights() { return captionActualHighlights; },
    set captionActualHighlights(value) { captionActualHighlights = value; },
    get captionClickSelectionHandle() { return captionClickSelectionHandle; },
    set captionClickSelectionHandle(value) { captionClickSelectionHandle = value; },
    get captionPauseIntentStartedAt() { return captionPauseIntentStartedAt; },
    set captionPauseIntentStartedAt(value) { captionPauseIntentStartedAt = value; },
    get captionPointerGesture() { return captionPointerGesture; },
    set captionPointerGesture(value) { captionPointerGesture = value; },
    get captionResumeStartedAt() { return captionResumeStartedAt; },
    set captionResumeStartedAt(value) { captionResumeStartedAt = value; },
    get currentCaptionFrame() { return currentCaptionFrame; },
    set currentCaptionFrame(value) { currentCaptionFrame = value; },
    get contextProgressFrame() { return contextProgressFrame; },
    set contextProgressFrame(value) { contextProgressFrame = value; },
    get currentCaptionHandles() { return currentCaptionHandles; },
    set currentCaptionHandles(value) { currentCaptionHandles = value; },
    get currentCaptionPortal() { return currentCaptionPortal; },
    set currentCaptionPortal(value) { currentCaptionPortal = value; },
    get interactionIndex() { return interactionIndex; },
    set interactionIndex(value) { interactionIndex = value; },
    get lastInputModality() { return lastInputModality; },
    set lastInputModality(value) { lastInputModality = value; },
    get lastPointerMotionAt() { return lastPointerMotionAt; },
    set lastPointerMotionAt(value) { lastPointerMotionAt = value; },
    get lastTrustedPointer() { return lastTrustedPointer; },
    set lastTrustedPointer(value) { lastTrustedPointer = value; },
    get latestPopupRequestId() { return latestPopupRequestId; },
    set latestPopupRequestId(value) { latestPopupRequestId = value; },
    get pendingCaptionHoverContinuation() { return pendingCaptionHoverContinuation; },
    set pendingCaptionHoverContinuation(value) { pendingCaptionHoverContinuation = value; },
    get pendingCaptionSelectionMigration() { return pendingCaptionSelectionMigration; },
    set pendingCaptionSelectionMigration(value) { pendingCaptionSelectionMigration = value; },
    get pendingCaptionSelectionRebindHandle() { return pendingCaptionSelectionRebindHandle; },
    set pendingCaptionSelectionRebindHandle(value) { pendingCaptionSelectionRebindHandle = value; },
    get pendingContextProgress() { return pendingContextProgress; },
    set pendingContextProgress(value) { pendingContextProgress = value; },
    get pointerCaptionHandle() { return pointerCaptionHandle; },
    set pointerCaptionHandle(value) { pointerCaptionHandle = value; },
    get pointerCaptionBlock() { return pointerCaptionBlock; },
    set pointerCaptionBlock(value) { pointerCaptionBlock = value; },
    get quickMarkKnownUsed() { return quickMarkKnownUsed; },
    set quickMarkKnownUsed(value) { quickMarkKnownUsed = value; },
    get selectedCaptionHandles() { return selectedCaptionHandles; },
    set selectedCaptionHandles(value) { selectedCaptionHandles = value; },
    get selectionLookupTimer() { return selectionLookupTimer; },
    set selectionLookupTimer(value) { selectionLookupTimer = value; },
    get stationaryCaptionExit() { return stationaryCaptionExit; },
    set stationaryCaptionExit(value) { stationaryCaptionExit = value; },
    get suppressHoverLookupUntil() { return suppressHoverLookupUntil; },
    set suppressHoverLookupUntil(value) { suppressHoverLookupUntil = value; },
    get suppressPlayerToggleUntil() { return suppressPlayerToggleUntil; },
    set suppressPlayerToggleUntil(value) { suppressPlayerToggleUntil = value; },
    get transportRequestIndex() { return transportRequestIndex; },
    set transportRequestIndex(value) { transportRequestIndex = value; }
  };

  const popupAnchorRects = new WeakMap();
  const legacyHandleUnregister = new WeakMap();
  const legacyHandleByElement = new WeakMap();
  const trustedOperationAuthority = createTrustedOperationAuthority({
    maxAgeMs: TRUSTED_OPERATION_MAX_AGE_MS
  });
  const issueTrustedOperationCapability = trustedOperationAuthority.issue;
  const consumeTrustedOperationCapability = trustedOperationAuthority.consume;
  const captionHistory = createCaptionHistoryWindow({
    document,
    window,
    contextLimit: 280,
    previousCaptionCount: runtimeConfigState.youtubeCaptionHistoryCount,
    resolveMatches: (...args) => interactionTargets.resolveCaptionHistoryMatches(...args),
    createWordHandle: (...args) => interactionTargets.createCaptionHistoryWordHandle(...args),
    onContextChange: (...args) => interactionTargets.refreshCaptionLookupContexts(...args)
  });
  const captionPosition = textSourceRuntimeShouldStart
    ? createCaptionPositionController({
        document,
        window,
        onChange: (reason) => textSourceRuntime?.invalidateGeometry(reason)
      })
    : null;

  const {
    actionableProviderErrors,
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
    applyPopupWordbookChoiceButtonStyle,
    applyPopupWordbookChoiceLabelStyle,
    applyPopupWordbookChoiceMenuStyle,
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
    appendLearningActionButtons: (...args) => lookupPopup.appendLearningActionButtons(...args),
    issueTrustedOperationCapability,
    popupAnchorRects,
    positionPopup: (...args) => interactionGeometry.positionPopup(...args),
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
    preferredTargetRect: (...args) => interactionTargets.preferredTargetRect(...args)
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

  function recordYoutubeActivityUploadDiagnostic(stage, delta, reason = null) {
    const activity = diagnostics.youtubeCaptions.activity;
    activity.lastActiveSecondsDelta = Number(delta?.activeSecondsDelta ?? 0) || null;
    activity.lastRejectionReason = stage === "rejected"
      ? String(reason ?? "invalid_response")
      : stage === "transport-error"
        ? "transport_error"
        : null;
    activity.lastUploadResult = stage;
    if (stage === "attempt") {
      activity.dispatchAttemptCount += 1;
    } else if (stage === "success") {
      activity.uploadSuccessCount += 1;
    } else if (stage === "rejected" || stage === "transport-error") {
      activity.uploadRejectedCount += 1;
    }
    runtimeDiagnosticClient.record("youtube-activity", `upload-${stage}`, {
      activeSecondsDelta: Number(delta?.activeSecondsDelta ?? 0),
      lastUploadResult: stage,
      lastRejectionReason: activity.lastRejectionReason,
      dispatchAttemptCount: activity.dispatchAttemptCount,
      uploadSuccessCount: activity.uploadSuccessCount,
      uploadRejectedCount: activity.uploadRejectedCount
    }, stage === "success" || stage === "attempt" ? "info" : "warning");
    domHighlighter?.writeDiagnostics?.();
  }

  const wordbook = createWordbookController({
    core: CORE,
    diagnostics,
    getTextSourceRuntime: () => textSourceRuntime,
    logLearningEvent,
    normalize,
    onMatcherPublished: (reason) => {
      lookupToolbar.syncCaptionLearningVisual();
      inlineGloss?.refreshLegacyTargets();
      inlineGloss?.setCaptionHandles(currentCaptionHandles);
      lookupToolbar.reconcileActiveInteractionPolicies(reason);
      syncYouTubeRuntimeDiagnostics(`matcher-${reason}`);
    },
    values: wordbookValues
  });
  const applyWordbookEntries = wordbook.applyWordbookEntries;
  const invalidateMatcherRequests = wordbook.invalidateMatcherRequests;
  const isLumoraWordbook = wordbook.isLumoraWordbook;
  let captionInteraction;
  const configuration = createConfigurationController({
    arrayOfStrings,
    buildMode: BUILD_MODE,
    clearHighlighterPendingRoots: () => domHighlighter.clearPendingRoots(),
    clearPendingLearningMutations: wordbook.clearPendingLearningMutations,
    diagnostics,
    disableHighlighting: (...args) => highlightState.disableHighlightingForCurrentPage(...args),
    enableHighlighting: () => { highlightingDisabled = false; },
    firstBoolean,
    firstLookupPopupTheme,
    invalidateCaptionInteractions: (...args) => captionInteraction.invalidateCaptionInteractions(...args),
    invalidateMatcherRequests,
    loadWordbook: (...args) => highlightState.loadAndApplyWordbook(...args),
    location,
    onApplied: (next, reason, transition) => {
      captionHistory.setPreviousCaptionCount(next.youtubeCaptionHistoryCount);
      if (transition.localeChanged) {
        lookupPopup?.closePopup?.("ui-locale-changed");
        lookupToolbar?.closeLookupTrigger?.();
        captionHistory.refreshLocale();
        runtimeDiagnosticPanel.refreshLocale();
      } else if (transition.lookupPolicyChanged) {
        lookupPopup?.closePopup?.("lookup-policy-changed");
      }
      runtimeDiagnosticClient.setEnabled(next.runtimeDiagnosticsEnabled);
      runtimeDiagnosticClient.recordConfiguration({
        diagnosticsEnabled: next.diagnosticsEnabled,
        runtimeDiagnosticsEnabled: next.runtimeDiagnosticsEnabled,
        signedIn: next.lumoraSignedIn,
        siteEnabled: next.siteEnabled,
        youtubeCaptionsEnabled: next.youtubeCaptionsEnabled,
        youtubePlaybackTrackingEnabled: next.youtubePlaybackTrackingEnabled,
        sendContext: next.sendContext,
        inlineGlossEnabled: next.inlineGlossEnabled
      }, reason);
      inlineGloss?.applyConfiguration(next, reason);
      runtimeDiagnosticPanel.setEnabled(next.runtimeDiagnosticsEnabled);
    },
    refreshActiveLookupPopupTheme: (...args) => lookupPopup.refreshActiveLookupPopupTheme(...args),
    sendMessage,
    setDiagnosticsEnabled: (value) => { diagnosticsEnabled = value; },
    state: runtimeConfigState,
    syncYouTubeRuntimeDiagnostics: (...args) => syncYouTubeRuntimeDiagnostics(...args),
    updateTextSourceConfig: (config) => textSourceRuntime?.updateConfig(config),
    writeDiagnostics: (...args) => writeDiagnostics(...args)
  });
  const applyRuntimeConfiguration = configuration.apply;
  const configFromPayload = configuration.configFromPayload;
  const reconcileConfig = configuration.reconcile;
  const scheduleConfigReconcile = configuration.scheduleReconcile;

  let domHighlighter;
  const lookupTimeline = createLookupTimeline({
    diagnostics,
    buildId: BUILD_ID,
    extensionVersion: EXTENSION_VERSION,
    contentScriptInstanceId: CONTENT_SCRIPT_INSTANCE_ID,
    eventLimit: LOOKUP_TIMELINE_EVENT_LIMIT,
    getContext: getLookupTimelineContext,
    onIncident: (incident) => runtimeDiagnosticClient.record("lookup", "incident-frozen", {
      reasonCode: incident.reasonCode,
      attemptId: incident.attemptId,
      operationId: incident.operationId,
      requestId: incident.requestId
    }, "warning"),
    onRecord: (entry) => runtimeDiagnosticClient.recordLookupTimeline(entry),
    writeDiagnostics: () => domHighlighter?.writeDiagnostics?.()
  });
  const recordLookupTimeline = lookupTimeline.record;
  const freezeLookupIncident = lookupTimeline.freezeIncident;
  const captionLookup = createCaptionLookupController({
    accountContextForCaption,
    allCaptionHoldReasons: ALL_CAPTION_HOLD_REASONS,
    captionHistory,
    captionLookupGestureDeadmanMs: CAPTION_LOOKUP_GESTURE_DEADMAN_MS,
    captionLookupPointerTolerancePx: CAPTION_LOOKUP_POINTER_TOLERANCE_PX,
    captionLookupRetargetedClickWindowMs: CAPTION_LOOKUP_RETARGETED_CLICK_WINDOW_MS,
    captionLookupTouchSlopPx: CAPTION_LOOKUP_TOUCH_SLOP_PX,
    captionTextHighlightRanges: (...args) => lookupToolbar.captionTextHighlightRanges(...args),
    currentActionPolicy: (...args) => interactionTargets.currentActionPolicy(...args),
    disposeEphemeralHandle: (...args) => captionInteraction.disposeEphemeralHandle(...args),
    getActiveLookupHandle: () => activeLookupHandle,
    getActiveLookupSelectionSnapshot: () => activeLookupSelectionSnapshot,
    getActiveLookupTrigger: () => activeLookupTrigger,
    holdCaptionInteraction: (...args) => captionInteraction.holdCaptionInteraction(...args),
    interactionHandleIsCurrent: (...args) => interactionTargets.interactionHandleIsCurrent(...args),
    isCaptionHandle: (...args) => interactionTargets.isCaptionHandle(...args),
    isCaptionHistoryHandle: (...args) => interactionTargets.isCaptionHistoryHandle(...args),
    isFinitePoint: (...args) => interactionGeometry.isFinitePoint(...args),
    normalize,
    preferredTargetRect: (...args) => interactionTargets.preferredTargetRect(...args),
    recordLookupTimeline,
    releaseCaptionInteractionReasons: (...args) =>
      captionInteraction.releaseCaptionInteractionReasons(...args),
    releaseSelectedCaptionHandle: (handle) => {
      if (captionClickSelectionHandle === handle) {
        captionClickSelectionHandle = null;
        selectedCaptionHandles = [];
      }
    },
    scanGuard,
    startCaptionLookupOperation: (...args) => lookupPopup.startCaptionLookupOperation(...args),
    textSourceRuntime,
    textSourceTestBridge,
    trustedOperationAuthority
  });
  const {
    activateCaptionLookupFromClick,
    armCaptionLookupPointerOperation,
    bindSelectionSnapshot,
    beginCaptionLookupAttempt,
    cancelArmedCaptionLookupOperation,
    cancelCaptionLookupOperation,
    captionLookupAttemptForEvent,
    captionLookupMediaIdentityIsCurrent,
    captionLookupOperationPreferredRect,
    captionLookupOperationUsesVisualHandle,
    captureCaptionLookupMediaIdentity,
    completeCaptionLookupPointerOperation,
    consumeRetargetedCaptionLookupClick,
    createCaptionLookupSelectionSnapshot,
    currentCaptionLookupVisualHandle,
    ensureCaptionLookupOperationPlaybackHold,
    finishCaptionLookupAttempt,
    finishCaptionLookupOperation,
    frozenRect,
    lookupButtonMetadataFromEvent,
    reanchorCaptionLookupOperation,
    recordCaptionLookupInputEvent,
    recordCaptionLookupOperationEvent,
    registerLookupButton,
    selectionSnapshotForHandle,
    settleSuppressedCaptionLookupClickAfterPointer,
    suppressCaptionLookupClick,
    trackCaptionLookupPointerMotion
  } = captionLookup;
  captionInteraction = createCaptionInteractionController({
    actions: {
      activeCaptionSessionForFrame: (...args) => interactionTargets.activeCaptionSessionForFrame(...args),
      cancelHighlightActionsClose: (...args) => lookupToolbar.cancelHighlightActionsClose(...args),
      captionHandleAtPoint: (...args) => interactionTargets.captionHandleAtPoint(...args),
      captionLookupContextText: (...args) => interactionTargets.captionLookupContextText(...args),
      captionRangeBoundaryLocator: (...args) => interactionTargets.captionRangeBoundaryLocator(...args),
      captionTextHighlightRanges: (...args) => lookupToolbar.captionTextHighlightRanges(...args),
      closeLookupTrigger: (...args) => lookupToolbar.closeLookupTrigger(...args),
      closePopup: (...args) => lookupPopup.closePopup(...args),
      currentActionPolicy: (...args) => interactionTargets.currentActionPolicy(...args),
      interactionHandleIsCurrent: (...args) => interactionTargets.interactionHandleIsCurrent(...args),
      isCaptionHandle: (...args) => interactionTargets.isCaptionHandle(...args),
      isCaptionHistoryHandle: (...args) => interactionTargets.isCaptionHistoryHandle(...args),
      isCaptionScopedHandle: (...args) => interactionTargets.isCaptionScopedHandle(...args),
      isFinitePoint: (...args) => interactionGeometry.isFinitePoint(...args),
      normalize,
      normalizeSelectedText: (...args) => interactionGeometry.normalizeSelectedText(...args),
      pointerPositionChanged: (...args) => interactionTargets.pointerPositionChanged(...args),
      preferredTargetRect: (...args) => interactionTargets.preferredTargetRect(...args),
      remountCaptionLookupOperationView: (...args) =>
        lookupPopup.remountCaptionLookupOperationView(...args),
      repositionActiveInteractionUi: (...args) =>
        lookupToolbar.repositionActiveInteractionUi(...args),
      resolveRelatedInteractionTarget: (...args) =>
        interactionTargets.resolveRelatedInteractionTarget(...args),
      sameInteractionHandle: (...args) => interactionTargets.sameInteractionHandle(...args),
      scheduleHighlightActionsClose: (...args) => lookupToolbar.scheduleHighlightActionsClose(...args),
      showLookupTrigger: (...args) => lookupToolbar.showLookupTrigger(...args),
      syncCaptionTargetVisual: (...args) => lookupToolbar.syncCaptionTargetVisual(...args),
      syncYouTubeRuntimeDiagnostics: (...args) => syncYouTubeRuntimeDiagnostics(...args)
    },
    allCaptionHoldReasons: ALL_CAPTION_HOLD_REASONS,
    captionHistory,
    captionHoverIntentMs: CAPTION_HOVER_INTENT_MS,
    captionLookup,
    popupCaptionHoldReasons: POPUP_CAPTION_HOLD_REASONS,
    recordLookupTimeline,
    state: interactionEventState,
    textSourceRuntime
  });
  const {
    cancelCaptionHoverContinuationForPointerMotion,
    cancelCaptionInteractionState,
    cancelCaptionPointerInteraction,
    captureCaptionHoverContinuation,
    clearCaptionClickSelection,
    closeInvalidInteractionTargets,
    disposeEphemeralHandle,
    holdCaptionInteraction,
    installInteractionUiHolds,
    invalidateCaptionInteractions,
    releaseAllCaptionInteractionHolds,
    releaseCaptionInteraction,
    releaseCaptionInteractionReasons,
    releasePopupCaptionInteractionHolds,
    restoreCaptionHoverContinuation,
    restorePendingCaptionSelectionInteraction,
    shouldIgnoreBlockedCaptionHover,
    toggleCaptionClickSelection,
    transferCaptionHoldToUi,
    updateCaptionBlockHover
  } = captionInteraction;
  interactionTargets = createInteractionTargetController({
    actions: {
      closeLookupTrigger: (...args) => lookupToolbar.closeLookupTrigger(...args),
      closePopup: (...args) => lookupPopup.closePopup(...args),
      isFinitePoint: (...args) => interactionGeometry.isFinitePoint(...args),
      isLookupSelectionText: (...args) => interactionGeometry.isLookupSelectionText(...args),
      isSingleToken: (...args) => interactionGeometry.isSingleToken(...args),
      nearestSentence: (...args) => interactionGeometry.nearestSentence(...args),
      normalize,
      normalizeSelectedText: (...args) => interactionGeometry.normalizeSelectedText(...args),
      positionPopup: (...args) => interactionGeometry.positionPopup(...args),
      quickAddLearning: (...args) => lookupToolbar.quickAddLearning(...args),
      rangeFromPoint: (...args) => interactionGeometry.rangeFromPoint(...args),
      rectForSelectionRange: (...args) => interactionGeometry.rectForSelectionRange(...args),
      scheduleSelectionLookupTrigger: (...args) => interactionGeometry.scheduleSelectionLookupTrigger(...args),
      showLookupTrigger: (...args) => lookupToolbar.showLookupTrigger(...args),
      showPopup: (...args) => lookupPopup.showPopup(...args),
      syncCaptionTargetVisual: (...args) => lookupToolbar.syncCaptionTargetVisual(...args),
      textContextForNode: (...args) => interactionGeometry.textContextForNode(...args),
      textContextForSelection: (...args) => interactionGeometry.textContextForSelection(...args),
      tokenAtOffset: (...args) => interactionGeometry.tokenAtOffset(...args)
    },
    captionHistory,
    captionInteraction,
    captionLookup,
    core: CORE,
    fallbackFindTextMatches,
    highlighter: {
      legacyScanDecision: (...args) => domHighlighter.legacyScanDecision(...args),
      shouldSkipNode: (...args) => domHighlighter.shouldSkipNode(...args)
    },
    highlightClass: HIGHLIGHT_CLASS,
    isValidPhraseSurface,
    isGuidedSelectionTarget: practiceScenario === "lookup"
      ? (node) => node.matches("#practice-surface span[data-practice-select]")
      : undefined,
    legacyHandleByElement,
    legacyHandleUnregister,
    onCaptionHistoryHandleRegistered: (handle) => inlineGloss?.registerCaptionHistoryTarget(handle),
    onCaptionHistoryHandleDisposed: (handle) => inlineGloss?.unregisterCaptionHistoryTarget(handle),
    scanGuard,
    state: interactionEventState,
    textSourceRuntime,
    trustedOperationAuthority,
    wordbook
  });
  const {
    acceptCaptionHistoryFrame,
    activeCaptionSessionForFrame,
    captionHandleAtPoint,
    captionHistoryGeometry,
    captionLookupContextText,
    captionRangeBoundaryLocator,
    clearNativeCaptionSelection,
    createCaptionHistoryWordHandle,
    currentActionPolicy,
    eventTargetsNativeCaption,
    hasEligibleLookupSelection,
    highlightTargetFromEvent,
    installDoubleClickLookup,
    installPopupDismissHandlers,
    interactionHandleIsCurrent,
    interactionOriginForHandle,
    isCaptionHandle,
    isCaptionHistoryHandle,
    isCaptionScopedHandle,
    isLookupUiEvent,
    lookupTargetFromSelection,
    multiwordCaptionSelectionTarget,
    openHighlightPopup,
    pointerMovedFromStationaryExit,
    pointerPositionChanged,
    pointInsideExpandedRect,
    pointInsideRect,
    preferredTargetRect,
    prepareNativeCaptionSelection,
    refreshCaptionLookupContexts,
    registerLegacyHighlightTarget,
    resolveCaptionHistoryMatches,
    resolveRelatedInteractionTarget,
    sameInteractionHandle,
    scheduleCaptionHistoryWindowHide,
    showCaptionHistoryWindow,
    showHighlightLookupTrigger,
    updateCaptionHistoryGeometry,
    validateTargetAction
  } = interactionTargets;
  const lookupTransportPort = Object.freeze({
    cancelActiveLookup: (...args) => lookupTransport.cancelActiveLookup(...args),
    dropStaleLookupMessage: (...args) => lookupTransport.dropStaleLookupMessage(...args),
    lookupEnvelopeIsCurrent: (...args) => lookupTransport.lookupEnvelopeIsCurrent(...args),
    lookupMessage: (...args) => lookupTransport.lookupMessage(...args),
    startLookup: (...args) => lookupTransport.startLookup(...args),
    get activeIdentity() { return lookupTransport?.activeIdentity ?? null; }
  });
  lookupPopup = createLookupPopupController({
    accountContextForCaption,
    contextTitleKey: practice ? "lookup.context.title" : undefined,
    actions: {
      arrayOfStrings,
      closeLookupTrigger: (...args) => lookupToolbar.closeLookupTrigger(...args),
      freezeLookupIncident,
      interactionHandleIsCurrent,
      interactionOriginForHandle,
      isCaptionHandle,
      isCaptionScopedHandle,
      isFinitePoint: (...args) => interactionGeometry.isFinitePoint(...args),
      isLumoraWordbook,
      normalize,
      percentile,
      pointInsideRect,
      positionPopup: (...args) => interactionGeometry.positionPopup(...args),
      preferredTargetRect,
      refreshDiagnostics: (...args) => domHighlighter.refreshDiagnostics(...args),
      runLearningAction: (...args) => learning.runLearningAction(...args),
      sameInteractionHandle,
      scheduleCaptionHistoryWindowHide,
      sendMessage,
      syncCaptionTargetVisual: (...args) => lookupToolbar.syncCaptionTargetVisual(...args),
      validateTargetAction,
      wordbookActionPolicy: (...args) => wordbook.actionPolicy(...args),
      writeDiagnostics: (...args) => domHighlighter.writeDiagnostics(...args)
    },
    captionInteraction,
    captionLookup,
    diagnostics,
    recordLookupTimeline,
    runtimeConfigState,
    scanGuard,
    selectionLookupDebounceMs: SELECTION_LOOKUP_DEBOUNCE_MS,
    state: interactionEventState,
    textSourceRuntime,
    textSourceTestBridge,
    transport: lookupTransportPort,
    trustedOperationAuthority,
    view: {
      actionableProviderErrors,
      applyButtonStyle,
      applyPopupContentStyle,
      applyPopupSectionStyle,
      applyPopupStyle,
      applyPopupWordbookChoiceButtonStyle,
      applyPopupWordbookChoiceLabelStyle,
      applyPopupWordbookChoiceMenuStyle,
      applyPopupWordbookToggleIconStyle,
      applyPopupWordbookToggleStyle,
      contextExplanationNode,
      errorNode,
      expandedContextStageIds,
      providerErrorsNode,
      resultNode,
      singleProviderResultNode,
      syncProviderDictionaryAccordion
    }
  });
  const {
    appendLearningActionButtons,
    cancelScheduledContextProgress,
    captionLookupOperationIsActive,
    closePopup,
    closePopupIfTargetDetached,
    handlePopupViewDetached,
    learningActionsFor,
    learningContextForHandle,
    learningContextForPopup,
    nodeInsideReservedPlayer,
    refreshActiveLookupPopupTheme,
    remountCaptionLookupOperationView,
    setPopupWordbookTogglePending,
    setPopupWordbookToggleState,
    showPopup,
    startCaptionLookupOperation
  } = lookupPopup;
  learning = createLearningController({
    actions: {
      applyHighlightStateUpdate: (...args) => highlightState.applyHighlightStateUpdate(...args),
      arrayOfStrings,
      captureCaptionLearningSelection: (...args) =>
        lookupToolbar.captureCaptionLearningSelection(...args),
      forgetCaptionLearningSelection: (...args) =>
        lookupToolbar.forgetCaptionLearningSelection(...args),
      interactionHandleIsCurrent,
      interactionOriginForHandle,
      normalize,
      retainCaptionLearningSelection: (...args) =>
        lookupToolbar.retainCaptionLearningSelection(...args),
      sendMessage,
      validateTargetAction
    },
    captionInteraction,
    diagnostics,
    highlighter: {
      collectMatchingElements: (...args) => domHighlighter.collectMatchingElements(...args),
      rescanForCanonical: (...args) => domHighlighter.rescanForCanonical(...args)
    },
    highlightClass: HIGHLIGHT_CLASS,
    isHighlightingDisabled: () => highlightingDisabled,
    legacyHandleByElement,
    legacyHandleUnregister,
    lookupPopup,
    setHighlightingDisabled: (value) => { highlightingDisabled = value; },
    trustedOperationAuthority,
    view: { applyQuickActionLabelStyle, applyQuickMarkKnownStyle },
    wordbook
  });
  const { highlightCountForCanonical, runLearningAction } = learning;
  lookupToolbar = createLookupToolbarController({
    actions: {
      normalize,
      openAccountSettings: () => { void sendMessage({ type: "OWH_OPEN_ACCOUNT_SETTINGS" }).catch(() => {}); },
      positionLookupTrigger: (...args) => interactionGeometry.positionLookupTrigger(...args),
      positionPopup: (...args) => interactionGeometry.positionPopup(...args),
      rememberQuickMarkKnownUse,
      scheduleCaptionHistoryWindowHide
    },
    captionHoverHighlightName: CAPTION_HOVER_HIGHLIGHT_NAME,
    captionInteraction,
    captionLearningHighlightName: CAPTION_LEARNING_HIGHLIGHT_NAME,
    captionLookup,
    captionSelectionHighlightName: CAPTION_SELECTION_HIGHLIGHT_NAME,
    highlightActionsCloseDelayMs: HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS,
    interactionTargets,
    learning,
    lookupPopup,
    recordLookupTimeline,
    state: interactionEventState,
    surface: {
      ensureLiquidGlassFilter,
      lookupActionDivider,
      lookupSurfaceTone,
      lookupTriggerIcon,
      lookupTriggerSheen,
      lookupTriggerSignature,
      markKnownTriggerIcon
    },
    textSourceRuntime,
    trustedOperationAuthority,
    view: {
      applyLookupActionsStyle,
      applyLookupTriggerStyle,
      applyQuickActionLabelStyle,
      applyQuickMarkKnownStyle
    },
    wordbook
  });
  const {
    cancelHighlightActionsClose,
    captionTextHighlightRanges,
    captureCaptionLearningSelection,
    closeLookupTrigger,
    forgetCaptionLearningSelection,
    reconcileActiveInteractionPolicies,
    repositionActiveInteractionUi,
    retainCaptionLearningSelection,
    scheduleHighlightActionsClose,
    showLookupTrigger,
    syncCaptionLearningVisual,
    syncCaptionTargetVisual
  } = lookupToolbar;
  interactionGeometry = createInteractionGeometry({
    actions: {
      closeLookupTrigger,
      lookupTargetFromSelection,
      showLookupTrigger
    },
    maxSelectionLookupChars: MAX_SELECTION_LOOKUP_CHARS,
    popupAnchorRects,
    refreshPopupLiquidGlassFilter,
    selectionLookupDebounceMs: SELECTION_LOOKUP_DEBOUNCE_MS,
    state: interactionEventState,
    textSourceRuntime
  });
  const {
    interactionPositioningSpace,
    isFinitePoint,
    isLookupSelectionText,
    isSingleToken,
    nearestSentence,
    normalizeSelectedText,
    positionLookupTrigger,
    positionPopup,
    rangeFromPoint,
    rectForRange,
    rectForSelectionRange,
    scheduleSelectionLookupTrigger,
    textContextForNode,
    tokenAtOffset
  } = interactionGeometry;
  const interactionEvents = createInteractionEventRouter({
    actions: {
      cancelCaptionHoverContinuationForPointerMotion,
      cancelCaptionPointerInteraction,
      cancelHighlightActionsClose,
      clearCaptionClickSelection,
      clearNativeCaptionSelection,
      closePopup,
      eventTargetsNativeCaption,
      highlightTargetFromEvent,
      holdCaptionInteraction,
      isCaptionHandle,
      isCaptionScopedHandle,
      isLookupUiEvent,
      multiwordCaptionSelectionTarget,
      openHighlightPopup,
      pointerMovedFromStationaryExit,
      pointerPositionChanged,
      prepareNativeCaptionSelection,
      quickAddLearning: (...args) => lookupToolbar.quickAddLearning(...args),
      releaseCaptionInteraction,
      repositionActiveInteractionUi,
      resolveRelatedInteractionTarget,
      sameInteractionHandle,
      scheduleCaptionHistoryWindowHide,
      scheduleHighlightActionsClose,
      shouldIgnoreBlockedCaptionHover,
      showCaptionHistoryWindow,
      showHighlightLookupTrigger,
      showLookupTrigger,
      syncCaptionTargetVisual,
      toggleCaptionClickSelection,
      transferCaptionHoldToUi,
      updateCaptionBlockHover
    },
    captionClickDragThresholdPx: CAPTION_CLICK_DRAG_THRESHOLD_PX,
    captionHistory,
    captionHoverIntentMs: CAPTION_HOVER_INTENT_MS,
    captionLookup,
    recordLookupTimeline,
    scanGuard,
    state: interactionEventState,
    textSourceRuntime,
    trustedOperationAuthority
  });
  const installHighlightLookupHandlers = interactionEvents.install;
  const runtimeDiagnosticsState = Object.freeze({
    get captionActualHighlights() { return captionActualHighlights; },
    set captionActualHighlights(value) { captionActualHighlights = value; },
    get captionPauseIntentStartedAt() { return captionPauseIntentStartedAt; },
    set captionPauseIntentStartedAt(value) { captionPauseIntentStartedAt = value; },
    get captionResumeStartedAt() { return captionResumeStartedAt; },
    set captionResumeStartedAt(value) { captionResumeStartedAt = value; },
    get currentCaptionFrame() { return currentCaptionFrame; },
    set currentCaptionFrame(value) {
      captionPosition?.setFrame(value);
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
      inlineGloss?.setCaptionHandles(value);
      refreshCaptionLookupContexts();
      syncCaptionLearningVisual();
      ensureCaptionLookupOperationPlaybackHold("handles");
      restorePendingCaptionSelectionInteraction();
      syncCaptionTargetVisual();
    },
    get currentCaptionPortal() { return currentCaptionPortal; },
    set currentCaptionPortal(value) {
      currentCaptionPortal = value;
      captionPosition?.refresh();
      inlineGloss?.setCaptionPortal(value);
      captionHistory.setPortal(value);
      handleCaptionLookupPortalChange(value);
    },
    get diagnosticsEnabled() { return diagnosticsEnabled; },
    get highlightMatcher() { return wordbook.highlightMatcher; }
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
    recordActivitySnapshot: (...args) => runtimeDiagnosticClient.recordActivitySnapshot(...args),
    recordError: (phase, error) => runtimeDiagnosticClient.recordError("youtube-runtime", phase, error),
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
    get runtimeDiagnosticsEnabled() { return runtimeConfigState.runtimeDiagnosticsEnabled; },
    get highlightMatcher() { return wordbook.highlightMatcher; },
    get highlightingDisabled() { return highlightingDisabled; },
    get runtimeDiagnosticsSourceReady() { return runtimeDiagnostics.sourceReady; },
    get vocabulary() { return wordbook.vocabulary; }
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
    onHighlightInserted: (highlight) => inlineGloss?.registerLegacyTarget(highlight),
    onHighlightRemoved: (highlight) => inlineGloss?.unregisterLegacyTarget(highlight),
    onHighlightsChanged: () => inlineGloss?.refreshLegacyTargets(),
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
  inlineGloss = createInlineGlossController({
    applyHighlightStyle,
    collectLegacyHighlights: () => domHighlighter.collectMatchingElements(`.${HIGHLIGHT_CLASS}`),
    document,
    highlightClass: HIGHLIGHT_CLASS,
    getLookupToolbarRect: () => activeLookupTrigger?.getBoundingClientRect() ?? null,
    isPriorityTarget: (handle) => handle === activeLookupHandle || handle === activePopupHandle,
    resolveLegacyHandle: (element) =>
      legacyHandleByElement.get(element) ?? registerLegacyHighlightTarget(element),
    sendMessage,
    window
  });
  inlineGloss.setCaptionPortal(currentCaptionPortal);
  inlineGloss.setCaptionHandles(currentCaptionHandles);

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
  lookupTransport = createLookupTransport({
    cancelScheduledContextProgress,
    connectLookup: practice?.connectLookup,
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
  highlightState = createHighlightStateController({
    actions: {
      logLearningEvent,
      opaqueKeyFromPayload,
      sendMessage
    },
    captionHistory,
    captionLookup,
    configuration,
    diagnostics,
    diagnosticsId: DIAGNOSTICS_ID,
    highlighter: domHighlighter,
    highlightClass: HIGHLIGHT_CLASS,
    isDiagnosticsEnabled: () => diagnosticsEnabled,
    isHighlightingDisabled: () => highlightingDisabled,
    legacyHandleByElement,
    legacyHandleUnregister,
    lookupPopup,
    lookupToolbar,
    runtimeConfigState,
    setHighlightingDisabled: (value) => { highlightingDisabled = value; },
    wordbook
  });
  const {
    applyHighlightStateUpdate,
    disableHighlightingForCurrentPage,
    enableHighlightingForCurrentPage,
    loadAndApplyWordbook,
    unwrapHighlights
  } = highlightState;

  runtimeUiReady = true;
  for (const event of pendingRuntimeUiEvents.splice(0)) {
    enqueueRuntimeUiEvent(event.type, ...event.args);
  }

  if (!practice) {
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
      if (message?.type === "OWH_GET_REDACTED_RUNTIME_DIAGNOSTICS") {
        void runtimeDiagnosticClient.flush();
        sendResponse({ ok: true, snapshot: createRedactedRuntimeDiagnosticSnapshot() });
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
      if (changes.unknownWordList || changes.pendingWordbookSyncQueueV1 || changes.lumoraSession) {
        void lookupPopup.refreshPopupLocalWordbookActions();
      }
      const changedConfigKeys = Object.keys(changes).filter((key) => CONFIG_STORAGE_KEYS.has(key));
      const accountChanged = runtimeConfigState.inlineGlossSource === "account" && (
        changes.lumoraBackendOrigin || ["backendOrigin", "userId", "sessionVersion"].some((key) =>
          changes.lumoraSession?.oldValue?.[key] !== changes.lumoraSession?.newValue?.[key]
        )
      );
      if (accountChanged || changes.inlineGlossSource || changes.inlineGlossEnabled || changes.sendContext ||
        changes.llmProfiles || changes.activeLlmProfileId) {
        inlineGloss?.invalidateProvider({ schedule: false });
      }
      if (changedConfigKeys.length > 0) {
        // A local save does not require tearing down lookup on an already-disabled page.
        if (runtimeConfigState.initialized && !runtimeConfigState.siteEnabled &&
            changedConfigKeys.every((key) => key === "unknownWordList" || key === "wordbookRevision")) {
          return;
        }
        scheduleConfigReconcile("storage", {
          reloadWordbook: changedConfigKeys.some((key) => WORDBOOK_STORAGE_KEYS.has(key))
        });
      }
    });
  }

  for (const eventName of ["yt-navigate-start", "yt-navigate-finish", "popstate", "pagehide"]) {
    window.addEventListener(eventName, () => invalidateCaptionInteractions(eventName), true);
  }
  window.addEventListener("blur", (event) => {
    const operation = captionLookup.activeOperation;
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
  if (practiceScenario === "lookup") {
    return Object.freeze({ scheduleSelectionLookupTrigger });
  }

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
      runtimeDiagnosticClient.record("highlighter", "initialize-complete", {
        durationMs: performance.now() - totalStartedAt,
        highlightingDisabled,
        revisionPresent: Boolean(diagnostics.revision)
      });
    } catch (error) {
      diagnostics.errors.push({
        phase: "initialize",
        message: error instanceof Error ? error.message : String(error)
      });
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;
      runtimeDiagnosticClient.recordError("highlighter", "initialize", error);
      refreshDiagnostics();
      writeDiagnostics();
    }
  }

  async function loadQuickMarkKnownPreference() {
    if (practice) {
      return;
    }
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
    if (practice) {
      return;
    }
    void Promise.resolve(
      chrome.storage.local.set({ [QUICK_MARK_KNOWN_USED_KEY]: true })
    ).catch((error) => {
      console.warn("[LumoraLingo] Unable to save the quick Mark Known preference.", error);
    });
  }

  function enqueueRuntimeUiEvent(type, ...args) {
    if (!runtimeUiReady) {
      pendingRuntimeUiEvents.push({ type, args });
      return;
    }
    if (type === "playback") {
      captionPosition?.setPlayback(args[0]);
    }
    handleRuntimeUiEvent(type, ...args);
  }

  function getLookupTimelineContext() {
    const snapshot = textSourceRuntime?.snapshot ?? null;
    const operation = captionLookup.activeOperation;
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

  function createRedactedRuntimeDiagnosticSnapshot() {
    domHighlighter.refreshDiagnostics({ force: true });
    const correctness = diagnostics.correctness;
    return {
      capturedAt: Date.now(),
      buildId: BUILD_ID,
      extensionVersion: EXTENSION_VERSION,
      contentScriptInstanceId: CONTENT_SCRIPT_INSTANCE_ID,
      pageKind: location.hostname === "www.youtube.com"
        ? "youtube"
        : location.hostname === "127.0.0.1" || location.hostname === "localhost"
          ? "local-fixture"
          : "web",
      topFrame: TOP_FRAME,
      configuration: {
        diagnosticsEnabled,
        runtimeDiagnosticsEnabled: runtimeConfigState.runtimeDiagnosticsEnabled,
        signedIn: runtimeConfigState.lumoraSignedIn,
        siteEnabled: runtimeConfigState.siteEnabled,
        youtubeCaptionsEnabled: runtimeConfigState.youtubeCaptionsEnabled,
        youtubePlaybackTrackingEnabled: runtimeConfigState.youtubePlaybackTrackingEnabled,
        sendContext: runtimeConfigState.sendContext,
        inlineGlossEnabled: runtimeConfigState.inlineGlossEnabled
      },
      highlighter: {
        highlightingDisabled,
        revisionPresent: Boolean(diagnostics.revision),
        errorPhases: diagnostics.errors.map((error) => String(error?.phase ?? "unknown")),
        correctness: {
          expectedCount: Number(correctness.expected ?? 0),
          actualCount: Number(correctness.actual ?? 0),
          missingCount: correctness.missing.length,
          falsePositiveCount: correctness.falsePositive.length,
          wrongContainerCount: correctness.wrongContainer.length,
          duplicateWrapCount: correctness.duplicateWrap.length
        },
        timing: { ...diagnostics.timing },
        workload: { ...diagnostics.workload }
      },
      youtube: diagnostics.youtubeCaptions
    };
  }

  function handleLookupTransportEvent(event, detail = {}) {
    const identity = detail.identity ?? null;
    const operationId = identity?.lookupToken?.target?.source === "youtube-caption-operation"
      ? identity.lookupToken.target.operationId
      : captionLookup.activeOperation?.id ?? null;
    recordLookupTimeline(event, {
      reasonCode: detail.reason ?? detail.response?.status ?? null,
      attemptId: captionLookup.activeOperation?.id === operationId
        ? captionLookup.activeOperation.attemptId
        : null,
      operationId,
      requestId: identity?.transportRequestId ?? null,
      viewId: captionLookup.activeOperation?.id === operationId
        ? captionLookup.activeOperation.viewId
        : null
    });
  }

  function handleCaptionLookupPortalChange(portal) {
    const operation = captionLookup.activeOperation;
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

}

