import { languageForHandle } from "../language-context.js";
import { extensionI18n } from "../../i18n.js";
import { lookupTokensEqual } from "./lookup-transport.js";
import { resolveDictionaryWordChoice } from "./lookup-word-choice.js";
import { isExactTextSourceTestFixture } from "../state/runtime-diagnostics.js";

const t = (key, values) => extensionI18n.t(key, values);

export function createLookupPopupController(options) {
  const state = options.state;
  const {
    contextTitleKey = "lookup.context.ai",
    diagnostics,
    recordLookupTimeline,
    runtimeConfigState,
    scanGuard,
    textSourceRuntime,
    textSourceTestBridge
  } = options;
  const SELECTION_LOOKUP_DEBOUNCE_MS = options.selectionLookupDebounceMs;
  const hoverLookupDurations = [];
  const popupRenderDurations = [];
  const popupInteractionHoldRoots = new WeakSet();
  const popupLearningContexts = new WeakMap();
  const popupWordbookChoiceGroups = new WeakMap();
  const popupWordbookChoiceTargets = new WeakMap();
  const popupWordbookChoiceGroupByButton = new WeakMap();
  let removableLocalCanonicals = new Set();
  let localWordbookRequestId = 0;
  const lookupTransport = options.transport;
  const {
    cancelActiveLookup,
    dropStaleLookupMessage,
    lookupEnvelopeIsCurrent,
    lookupMessage,
    startLookup
  } = lookupTransport;
  const captionLookup = options.captionLookup;
  const {
    captionLookupMediaIdentityIsCurrent,
    captionLookupOperationPreferredRect,
    currentCaptionLookupVisualHandle,
    finishCaptionLookupOperation,
    recordCaptionLookupOperationEvent
  } = captionLookup;
  const {
    cancelCaptionInteractionState,
    cancelCaptionPointerInteraction,
    disposeEphemeralHandle,
    holdCaptionInteraction,
    releaseCaptionInteraction,
    releasePopupCaptionInteractionHolds,
    transferCaptionHoldToUi
  } = options.captionInteraction;
  const consumeTrustedOperationCapability = options.trustedOperationAuthority.consume;
  const issueTrustedOperationCapability = options.trustedOperationAuthority.issue;
  const {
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
  } = options.view;
  const {
    arrayOfStrings,
    closeLookupTrigger,
    freezeLookupIncident,
    interactionHandleIsCurrent,
    interactionOriginForHandle,
    isCaptionHandle,
    isCaptionScopedHandle,
    isFinitePoint,
    isLumoraWordbook,
    normalize,
    percentile,
    pointInsideRect,
    positionPopup,
    preferredTargetRect,
    refreshDiagnostics,
    runLearningAction,
    sameInteractionHandle,
    scheduleCaptionHistoryWindowHide,
    sendMessage,
    syncCaptionTargetVisual,
    validateTargetAction,
    wordbookActionPolicy,
    writeDiagnostics
  } = options.actions;
  function captionLookupOperationIsActive(operation) {
    return Boolean(
      operation &&
      captionLookup.activeOperation === operation &&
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
    state.activePopupUnmount?.();
    state.activePopupUnmount = null;
    state.activePopupElement = popup;
    operation.popup = popup;
    operation.viewState = reason === "initial" ? "MOUNTING" : "REMOUNTING";
    popup.dataset.owhLookupOperationId = operation.id;
    popup.dataset.owhLookupViewId = operation.viewId;
    let mountedToRuntimePortal = false;
    try {
      state.activePopupUnmount = textSourceRuntime?.mountPopup(popup) ?? null;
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
      if (state.activePopupElement && state.activePopupElement !== popup) {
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
    const learningActionOptions = {
      popup,
      learningActions: learningActionsFor(subject),
      onLearningAction: async (action, button, learningCapability, wordChoice) => {
        const target = learningTargetForChoice(learningContext, wordChoice);
        await runLearningAction(action, {
          surface: target.surface,
          canonical: target.canonical,
          result: target.result,
          learningTarget: target.learningTarget,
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
    learningContext.learningActionOptions = learningActionOptions;
    return learningActionOptions;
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
    if (!runtimeConfigState.lumoraSignedIn) {
      void refreshPopupLocalWordbookActions(popup);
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
      removePopupWordbookChoices(popup);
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
    const popupGeneration = ++state.latestPopupRequestId;
    const identity = Object.freeze({
      transportRequestId: `lookup-${Date.now().toString(36)}-${(++state.transportRequestIndex).toString(36)}`,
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
          ...operation.payload.languageContext,
          word: operation.payload.matchedText,
          canonical: operation.payload.canonical,
          context: runtimeConfigState.sendContext ? operation.payload.contextText : "",
          accountContext: runtimeConfigState.sendContext ? operation.payload.accountContext : "",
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
    if (state.activePopupHandle && !sameInteractionHandle(state.activePopupHandle, handle)) {
      closePopup({ restorePointerHold: false });
    }
    const requestId = state.latestPopupRequestId + 1;
    state.latestPopupRequestId = requestId;
    state.activePopupHandle = handle;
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
      onLearningAction: async (action, button, learningCapability, wordChoice) => {
        const target = learningTargetForChoice(learningContext, wordChoice);
        await runLearningAction(action, {
          surface: target.surface,
          canonical: target.canonical,
          result: target.result,
          learningTarget: target.learningTarget,
          context: learningContextForHandle(handle),
          button,
          handle,
          interactionOrigin: interactionOriginForHandle(handle),
          capability: learningCapability
        });
      }
    };
    learningContext.learningActionOptions = learningActionOptions;
    const progressRoot = lookupProgressNode();
    popup.replaceChildren(progressRoot);
    if (learningActionOptions.learningActions.some((action) => isPopupWordbookAction(action.action))) {
      appendLearningActionButtons(progressRoot, learningActionOptions);
    }
    if (!runtimeConfigState.lumoraSignedIn) {
      void refreshPopupLocalWordbookActions(popup);
    }
    positionPopup(popup, initialRect);
    window.requestAnimationFrame(() => {
      if (popup.isConnected) {
        recordLookupTimeline("popup-visible", {
          operationId: captionLookup.activeOperation?.id ?? null,
          requestId: captionLookup.activeOperation?.requestId ?? null,
          viewId: captionLookup.activeOperation?.viewId ?? null,
          targetConnected: true
        });
      }
    });

    const lookupStartedAt = performance.now();
    const identity = Object.freeze({
      transportRequestId: `lookup-${Date.now().toString(36)}-${(++state.transportRequestIndex).toString(36)}`,
      lookupToken: Object.freeze({
        popupGeneration: requestId,
        target: handle.token
      })
    });
    const responsePromise = lookupMessage({
      ...languageForHandle(handle),
      word: handle.matchedText,
      canonical,
      context: lookupContextForHandle(handle),
      ...(isCaptionHandle(handle) ? {
        accountContext: runtimeConfigState.sendContext ? options.accountContextForCaption?.(handle) : ""
      } : {}),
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
      operationId: captionLookup.activeOperation?.id ?? null,
      requestId: identity.transportRequestId,
      viewId: captionLookup.activeOperation?.viewId ?? null
    });
    const response = await responsePromise;
    recordLookupTimeline(response?.ok ? "transport-response" : "transport-error", {
      reasonCode: response?.ok ? null : response?.status ?? "lookup-failed",
      operationId: captionLookup.activeOperation?.id ?? null,
      requestId: identity.transportRequestId,
      viewId: captionLookup.activeOperation?.viewId ?? null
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
      removePopupWordbookChoices(popup);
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

  async function refreshPopupLocalWordbookActions(popup = document.querySelector("[data-owh-popup]")) {
    const requestId = ++localWordbookRequestId;
    const context = popupLearningContexts.get(popup);
    if (!context || !languageForHandle(context.handle).learningLanguage) {
      removableLocalCanonicals.clear();
      return;
    }
    const response = await sendMessage({
      type: "OWH_GET_REMOVABLE_LOCAL_WORDS", learningLanguage: languageForHandle(context.handle).learningLanguage
    }).catch(() => null);
    if (!popup.isConnected || requestId !== localWordbookRequestId || !Array.isArray(response?.canonicals)) {
      return;
    }
    removableLocalCanonicals = new Set(response.canonicals);
    reconcilePopupLearningActions(popup, learningActionsFor(context.handle));
  }

  function canRemoveLocalWord(canonical) {
    return !runtimeConfigState.lumoraSignedIn && removableLocalCanonicals.has(normalize(canonical));
  }

  function learningActionsFor(handle) {
    if (!languageForHandle(handle).learningLanguage || handle?.completeTokens === false) return [];
    return learningActionsForPolicy(handle?.getActionPolicy?.() ?? {}, handle?.canonical ?? handle?.matchedText);
  }

  function learningActionsForPolicy(policy, canonical) {
    if (policy.allowLookup !== false && canRemoveLocalWord(canonical)) {
      return [{ action: "remove-local-learning", label: t("lookup.wordbook.remove") }];
    }
    if (policy.allowMarkLearning) {
      return [{ action: "mark-learning", label: t("lookup.markLearning") }];
    }
    if (policy.allowMarkKnown) {
      return [{ action: "mark-known", label: t("lookup.markKnown") }];
    }
    if (policy.allowAddLearning) {
      return [{
        action: "add-learning",
        label: isLumoraWordbook() ? t("lookup.addLearning") : t("lookup.addUnknown")
      }];
    }
    return [];
  }

  function learningActionForCanonical(handle, canonical) {
    const policy = wordbookActionPolicy(canonical, interactionOriginForHandle(handle));
    return learningActionsForPolicy(policy, canonical)[0] ?? null;
  }

  function learningTargetForChoice(context, wordChoice) {
    if (!wordChoice) {
      return {
        surface: context.surface,
        canonical: context.canonical,
        result: context.result,
        learningTarget: null
      };
    }
    const dictionaryChoice = wordChoice.kind === "dictionary";
    return {
      surface: wordChoice.surface,
      canonical: dictionaryChoice ? wordChoice.canonical : context.canonical,
      result: {
        ...context.result,
        word: wordChoice.surface
      },
      learningTarget: dictionaryChoice
        ? Object.freeze({ kind: "dictionary", canonical: wordChoice.canonical })
        : null
    };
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
      lookupProgressSlot("context", t(contextTitleKey), t("lookup.context.loading")),
      lookupProgressSlot("providers", t("lookup.dictionary"), t("lookup.dictionary.loading"))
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
              ? t("lookup.dictionaryAndTranslation")
              : translationProviderIds.length > 0
                ? t("lookup.translation")
                : t("lookup.dictionary");
        }
        const loading = providerSlot.querySelector("[data-owh-slot-loading]");
        if (loading) {
          loading.textContent =
            translationProviderIds.length > 0 && dictionaryProviderIds.length === 0
              ? t("lookup.translation.loading")
              : t("lookup.dictionary.loading");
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

    const response = providerResult.response ?? {};
    if (response.ok && response.result) {
      const node = singleProviderResultNode(response.result, {
        providerId: providerResult.providerId
      });
      if (node) {
        body.querySelector("[data-owh-slot-loading]")?.remove();
        const learningContext = popupLearningContexts.get(popup);
        if (learningContext) {
          learningContext.result = response.result;
          syncPopupWordbookChoices(
            popup,
            response.result,
            learningContext.learningActionOptions,
            { preserveExistingOnNoChoice: true }
          );
        }
        node.setAttribute("data-owh-provider-result", providerResult.providerId ?? "provider");
        body.insertBefore(node, body.querySelector("[data-owh-provider-errors]"));
        slot.dataset.succeeded = String(Number(slot.dataset.succeeded ?? 0) + 1);
      }
    } else {
      const issues = actionableProviderErrors([
        {
          source: providerResult.providerId ?? "provider",
          status: response.status,
          message: response.error ?? "Provider lookup failed.",
          notFound: response.notFound === true
        }
      ]);
      if (issues.length > 0) {
        body.querySelector("[data-owh-slot-loading]")?.remove();
        const issue = providerErrorsNode(issues);
        issue.setAttribute("data-owh-progress-error", "");
        body.append(issue);
      }
    }
    syncProviderDictionaryAccordion(body);
    syncRichDictionarySlotHeading(slot);

    const completed = Number(slot.dataset.completed ?? 0) + 1;
    const expected = Math.max(1, Number(slot.dataset.expected ?? 1));
    const succeeded = Number(slot.dataset.succeeded ?? 0);
    slot.dataset.completed = String(completed);
    if (completed >= expected && succeeded === 0 && !body.querySelector("[data-owh-progress-error]")) {
      body.querySelector("[data-owh-slot-loading]")?.remove();
      hideLookupProgressSlot(slot);
      popup.dataset.providerState = "skipped";
      updatePopupProgressState(popup);
      return;
    }
    const state = completed < expected ? "partial" : succeeded > 0 ? "success" : "error";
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
          errorMessage: t("lookup.context.didNotFinish")
        }, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      slot.dataset.state = "partial";
      popup.dataset.contextState = "partial";
    } else {
      const issue = response.status === "ai-consent-required"
        ? document.createElement("p")
        : providerErrorsNode([{ source: t("lookup.context.ai"), status: response.status }]);
      if (response.status === "ai-consent-required") {
        issue.textContent = t("lookup.context.consentRequired");
      }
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
      syncPopupWordbookChoices(popup, result, popupOptions);
      return;
    }

    completeProviderLookupSlot(popup, result);
    completeContextLookupSlot(popup, result);

    const providerIssues = actionableProviderErrors(result.errors);
    if (
      providerIssues.length > 0 &&
      !root.querySelector("[data-owh-progress-error]") &&
      !root.querySelector("[data-owh-final-errors]")
    ) {
      const issues = providerErrorsNode(providerIssues);
      issues.setAttribute("data-owh-final-errors", "");
      const providerBody = popup.querySelector("[data-owh-lookup-slot='providers'] [data-owh-slot-body]");
      (providerBody ?? root).append(issues);
    }

    appendLearningActionButtons(root, popupOptions);
    syncPopupWordbookChoices(popup, result, popupOptions);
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
          void options.onLearningAction?.(
            currentAction,
            button,
            capability,
            popupWordbookChoiceTargets.get(button) ?? null
          );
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
      sameInteractionHandle(state.activePopupHandle, handle) &&
      lookupTransport.activeIdentity?.transportRequestId === identity?.transportRequestId &&
      lookupTokensEqual(lookupTransport.activeIdentity?.lookupToken, identity?.lookupToken) &&
      identity?.lookupToken?.popupGeneration === state.latestPopupRequestId &&
      interactionHandleIsCurrent(handle, identity?.lookupToken?.target)
    );
  }

  function isPopupWordbookAction(action) {
    return isWordbookRemovalAction(action) || action === "mark-learning" || action === "add-learning";
  }

  function isWordbookRemovalAction(action) {
    return action === "mark-known" || action === "remove-local-learning";
  }

  function syncPopupWordbookChoices(popup, result, options = {}, settings = {}) {
    const learningContext = popupLearningContexts.get(popup);
    const mainButton = popup.querySelector(":scope > [data-owh-popup-wordbook-toggle]");
    if (!learningContext || !mainButton) {
      return;
    }
    const dictionaryChoice = resolveDictionaryWordChoice(
      result,
      learningContext.surface,
      normalize
    );
    const dictionaryAction = dictionaryChoice
      ? learningActionForCanonical(learningContext.handle, dictionaryChoice.canonical)
      : null;
    if (!dictionaryChoice || !dictionaryAction || !isPopupWordbookAction(dictionaryAction.action)) {
      if (!settings.preserveExistingOnNoChoice) {
        removePopupWordbookChoices(popup);
      }
      return;
    }

    let group = popupWordbookChoiceGroups.get(popup);
    if (group && (group.mainButton !== mainButton || !group.menu.isConnected)) {
      removePopupWordbookChoices(popup);
      group = null;
    }
    const createdGroup = !group;
    if (!group) {
      group = createPopupWordbookChoiceGroup(popup, mainButton, options);
    }
    group.options = options;
    const originalSurface = String(learningContext.surface ?? "").trim() || learningContext.canonical;
    popupWordbookChoiceTargets.set(mainButton, Object.freeze({
      kind: "original",
      surface: originalSurface,
      canonical: normalize(originalSurface)
    }));
    popupWordbookChoiceTargets.set(group.dictionaryButton, Object.freeze({
      kind: "dictionary",
      surface: dictionaryChoice.surface,
      canonical: dictionaryChoice.canonical
    }));
    mainButton.dataset.owhWordbookChoice = "original";
    group.dictionaryButton.dataset.owhWordbookChoice = "dictionary";

    if (group.busyButton) {
      return;
    }
    const originalAction = mainButton.dataset.owhLearningAction;
    if (originalAction) {
      setPopupWordbookToggleState(mainButton, originalAction);
    }
    setPopupWordbookToggleState(group.dictionaryButton, dictionaryAction.action);
    if (createdGroup) {
      setPopupWordbookChoiceExpanded(group, false);
    }
  }

  function reconcilePopupLearningActions(popup, learningActions) {
    const context = popupLearningContexts.get(popup);
    if (!context || !popup?.isConnected || !context.learningActionOptions) {
      return;
    }
    const currentToggle = popup.querySelector(":scope > [data-owh-popup-wordbook-toggle]");
    const existingGroup = popupWordbookChoiceGroups.get(popup);
    if (
      existingGroup?.busyButton ||
      currentToggle?.dataset.owhState === "saving" ||
      (learningActions.length === 0 && currentToggle?.dataset.owhState === "pending-sync")
    ) {
      return;
    }
    const learningActionOptions = context.learningActionOptions;
    learningActionOptions.learningActions = learningActions;
    const nextAction = learningActions[0]?.action;
    if (nextAction && currentToggle?.dataset.owhLearningAction === nextAction) {
      if (context.result) {
        syncPopupWordbookChoices(popup, context.result, learningActionOptions);
      }
      return;
    }
    const wasExpanded = existingGroup?.expanded === true;
    const previousMainButton = existingGroup?.mainButton ?? null;
    removePopupWordbookChoices(popup);
    previousMainButton?.remove();
    popup.querySelector("[data-owh-popup-wordbook-toggle]")?.remove();
    popup.querySelector("[data-owh-final-actions]")?.remove();
    const root = popup.querySelector("[data-owh-progressive-result]") ??
      popup.querySelector("[data-owh-popup-content]") ?? popup;
    appendLearningActionButtons(root, learningActionOptions);
    if (context.result) {
      syncPopupWordbookChoices(popup, context.result, learningActionOptions, {
        preserveExistingOnNoChoice: true
      });
      const group = popupWordbookChoiceGroups.get(popup);
      if (wasExpanded && group) {
        setPopupWordbookChoiceExpanded(group, true);
      }
    }
  }

  function createPopupWordbookChoiceGroup(popup, mainButton, options) {
    const menu = document.createElement("div");
    menu.setAttribute("data-owh-wordbook-choice-menu", "");
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", t("lookup.chooseWordbookTerm"));
    const dictionaryButton = document.createElement("button");
    dictionaryButton.type = "button";
    dictionaryButton.setAttribute("data-owh-wordbook-choice-toggle", "");
    dictionaryButton.addEventListener("click", (event) => {
      const capability = issueTrustedOperationCapability(event, "learning");
      if (!capability) {
        return;
      }
      const action = dictionaryButton.dataset.owhLearningAction;
      const activeGroup = popupWordbookChoiceGroupByButton.get(dictionaryButton);
      if (action && activeGroup) {
        void activeGroup.options?.onLearningAction?.(
          action,
          dictionaryButton,
          capability,
          popupWordbookChoiceTargets.get(dictionaryButton) ?? null
        );
      }
    });
    applyPopupWordbookChoiceButtonStyle(dictionaryButton);
    menu.append(dictionaryButton);
    popup.append(menu);

    const group = {
      popup,
      mainButton,
      menu,
      dictionaryButton,
      options,
      busyButton: null,
      collapseTimer: 0,
      expanded: false
    };
    popupWordbookChoiceGroups.set(popup, group);
    popupWordbookChoiceGroupByButton.set(mainButton, group);
    popupWordbookChoiceGroupByButton.set(dictionaryButton, group);
    mainButton.setAttribute("aria-haspopup", "true");
    installPopupWordbookChoiceInteractions(group);
    return group;
  }

  function installPopupWordbookChoiceInteractions(group) {
    const enter = () => {
      cancelPopupWordbookChoiceCollapse(group);
      setPopupWordbookChoiceExpanded(group, true);
    };
    const leave = (event) => {
      if (
        !popupWordbookChoiceContains(group, event.relatedTarget) &&
        !popupWordbookChoiceBridgeContainsPointer(group, event)
      ) {
        schedulePopupWordbookChoiceCollapse(group);
      }
    };
    group.mainButton.addEventListener("pointerenter", enter);
    group.mainButton.addEventListener("pointerleave", leave);
    group.menu.addEventListener("pointerenter", enter);
    group.menu.addEventListener("pointerleave", leave);
    group.mainButton.addEventListener("focus", enter);
    group.menu.addEventListener("focusin", enter);
    const focusOut = () => schedulePopupWordbookChoiceCollapse(group, 0);
    group.mainButton.addEventListener("blur", focusOut);
    group.menu.addEventListener("focusout", focusOut);
    const collapseFromExternalPointerMove = (event) => {
      if (!group.expanded) {
        return;
      }
      if (
        popupWordbookChoiceContains(group, event.target) ||
        popupWordbookChoiceBridgeContainsPointer(group, event)
      ) {
        cancelPopupWordbookChoiceCollapse(group);
        return;
      }
      cancelPopupWordbookChoiceCollapse(group);
      setPopupWordbookChoiceExpanded(group, false);
    };
    window.addEventListener("pointermove", collapseFromExternalPointerMove, true);
    group.removeExternalPointerMoveListener = () => {
      window.removeEventListener("pointermove", collapseFromExternalPointerMove, true);
    };
  }

  function popupWordbookChoiceContains(group, node) {
    if (!(node instanceof Node)) {
      return false;
    }
    return (
      node === group.mainButton ||
      node === group.menu ||
      group.mainButton.contains(node) ||
      group.menu.contains(node)
    );
  }

  function popupWordbookChoiceBridgeContainsPointer(group, event) {
    if (
      !group.expanded ||
      !Number.isFinite(event?.clientX) ||
      !Number.isFinite(event?.clientY)
    ) {
      return false;
    }
    const mainRect = group.mainButton.getBoundingClientRect();
    const menuRect = group.menu.getBoundingClientRect();
    const bridgeTop = mainRect.bottom;
    const bridgeBottom = menuRect.top;
    if (bridgeBottom < bridgeTop) {
      return false;
    }
    return (
      event.clientX >= Math.min(mainRect.left, menuRect.left) &&
      event.clientX <= Math.max(mainRect.right, menuRect.right) &&
      event.clientY >= bridgeTop &&
      event.clientY <= bridgeBottom
    );
  }

  function schedulePopupWordbookChoiceCollapse(group, delay = 90) {
    cancelPopupWordbookChoiceCollapse(group);
    group.collapseTimer = window.setTimeout(() => {
      group.collapseTimer = 0;
      if (!popupWordbookChoiceContains(group, document.activeElement)) {
        setPopupWordbookChoiceExpanded(group, false);
      }
    }, delay);
  }

  function cancelPopupWordbookChoiceCollapse(group) {
    if (!group.collapseTimer) {
      return;
    }
    window.clearTimeout(group.collapseTimer);
    group.collapseTimer = 0;
  }

  function setPopupWordbookChoiceExpanded(group, expanded) {
    group.expanded = Boolean(expanded);
    group.mainButton.dataset.owhWordbookChoiceExpanded = String(group.expanded);
    group.mainButton.setAttribute("aria-expanded", String(group.expanded));
    applyPopupWordbookToggleStyle(group.mainButton);
    const label = group.mainButton.querySelector("[data-owh-wordbook-choice-label]");
    if (label) {
      applyPopupWordbookChoiceLabelStyle(label, group.expanded);
    }
    applyPopupWordbookChoiceMenuStyle(group.menu, group.expanded);
  }

  function removePopupWordbookChoices(popup) {
    const group = popupWordbookChoiceGroups.get(popup);
    if (!group) {
      return;
    }
    cancelPopupWordbookChoiceCollapse(group);
    group.removeExternalPointerMoveListener?.();
    popupWordbookChoiceGroups.delete(popup);
    popupWordbookChoiceGroupByButton.delete(group.mainButton);
    popupWordbookChoiceGroupByButton.delete(group.dictionaryButton);
    popupWordbookChoiceTargets.delete(group.mainButton);
    popupWordbookChoiceTargets.delete(group.dictionaryButton);
    group.menu.remove();
    group.mainButton.removeAttribute("data-owh-wordbook-choice");
    group.mainButton.removeAttribute("data-owh-wordbook-choice-expanded");
    group.mainButton.removeAttribute("aria-expanded");
    group.mainButton.removeAttribute("aria-haspopup");
    const action = group.mainButton.dataset.owhLearningAction;
    if (action) {
      setPopupWordbookToggleState(group.mainButton, action);
    }
    applyPopupWordbookToggleStyle(group.mainButton);
  }

  function popupWordbookActionLabel(button, removing, pending = false) {
    const target = popupWordbookChoiceTargets.get(button);
    if (!target) {
      if (pending) {
        return t(removing ? "lookup.wordbook.removing" : "lookup.wordbook.adding");
      }
      return t(removing ? "lookup.wordbook.remove" : "lookup.wordbook.add");
    }
    if (pending) {
      return t(
        removing ? "lookup.wordbook.removingTerm" : "lookup.wordbook.addingTerm",
        { term: target.surface }
      );
    }
    return t(
      removing ? "lookup.wordbook.removeTerm" : "lookup.wordbook.addTerm",
      { term: target.surface }
    );
  }

  function renderPopupWordbookToggle(button, iconState) {
    const target = popupWordbookChoiceTargets.get(button);
    const children = [];
    if (target) {
      const label = document.createElement("span");
      label.setAttribute("data-owh-wordbook-choice-label", "");
      label.textContent = target.surface;
      const group = popupWordbookChoiceGroupByButton.get(button);
      applyPopupWordbookChoiceLabelStyle(
        label,
        button.hasAttribute("data-owh-wordbook-choice-toggle") || Boolean(group?.expanded)
      );
      children.push(label);
    }
    children.push(popupWordbookToggleIcon(iconState));
    button.replaceChildren(...children);
    if (button.hasAttribute("data-owh-popup-wordbook-toggle")) {
      applyPopupWordbookToggleStyle(button);
    }
  }

  function setPopupWordbookToggleState(button, action) {
    const added = isWordbookRemovalAction(action);
    if (action !== "remove-local-learning") {
      button.removeAttribute("aria-description");
    }
    const label = popupWordbookActionLabel(button, added);
    const group = popupWordbookChoiceGroupByButton.get(button);
    if (group?.busyButton === button) {
      group.busyButton = null;
      group.mainButton.disabled = false;
      group.dictionaryButton.disabled = false;
    }
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.dataset.owhState = "ready";
    button.removeAttribute("aria-live");
    button.setAttribute("aria-pressed", String(added));
    button.setAttribute("aria-label", label);
    button.title = [label, button.getAttribute("aria-description")].filter(Boolean).join("\n");
    button.style.setProperty(
      "color",
      added ? "var(--owh-popup-accent)" : "var(--owh-popup-muted)",
      "important"
    );
    renderPopupWordbookToggle(button, added ? "added" : "add");
  }

  function setPopupWordbookTogglePending(button) {
    const removing = isWordbookRemovalAction(button.dataset.owhLearningAction);
    const label = popupWordbookActionLabel(button, removing, true);
    const group = popupWordbookChoiceGroupByButton.get(button);
    if (group) {
      group.busyButton = button;
      group.mainButton.disabled = true;
      group.dictionaryButton.disabled = true;
    } else {
      button.disabled = true;
    }
    button.dataset.owhState = "saving";
    button.removeAttribute("aria-live");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.style.setProperty("color", "var(--owh-popup-muted)", "important");
    renderPopupWordbookToggle(button, "saving");
  }

  function setPopupWordbookToggleSaved(button, syncStatus, canonical) {
    if (syncStatus === "waiting-for-sign-in") {
      removableLocalCanonicals.add(normalize(canonical));
      button.setAttribute("aria-description", t("lookup.wordbook.savedSignIn"));
      setPopupWordbookToggleState(button, "remove-local-learning");
      return;
    }
    const group = popupWordbookChoiceGroupByButton.get(button);
    if (group?.busyButton === button) {
      group.busyButton = null;
      group.mainButton.disabled = false;
      group.dictionaryButton.disabled = false;
    }
    const label = t("lookup.wordbook.savedPending");
    button.disabled = false;
    delete button.dataset.owhLearningAction;
    button.dataset.owhState = "pending-sync";
    button.setAttribute("aria-live", "polite");
    button.setAttribute("aria-pressed", "true");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.style.setProperty("color", "var(--owh-popup-accent)", "important");
    renderPopupWordbookToggle(button, "added");
  }

  function setPopupWordbookToggleError(button, action, _errorMessage) {
    const removing = isWordbookRemovalAction(action);
    const target = popupWordbookChoiceTargets.get(button);
    const retryLabel = target
      ? t(
        removing ? "lookup.wordbook.retryRemoveTerm" : "lookup.wordbook.retryAddTerm",
        { term: target.surface }
      )
      : t(removing ? "lookup.wordbook.retryRemove" : "lookup.wordbook.retryAdd");
    const group = popupWordbookChoiceGroupByButton.get(button);
    if (group?.busyButton === button) {
      group.busyButton = null;
      group.mainButton.disabled = false;
      group.dictionaryButton.disabled = false;
    }
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.dataset.owhState = "error";
    button.setAttribute("aria-live", "polite");
    button.setAttribute("aria-pressed", String(removing));
    button.setAttribute("aria-label", retryLabel);
    button.title = retryLabel;
    button.style.setProperty("color", "var(--owh-popup-error)", "important");
    renderPopupWordbookToggle(button, "error");
  }

  function promotePopupWordbookToggle(button, action) {
    const popup = button.closest("[data-owh-popup]");
    if (!popup) {
      return false;
    }
    const row = button.closest("[data-owh-final-actions]");
    removePopupWordbookChoices(popup);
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
          : state === "error"
            ? "M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0"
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
        (Array.isArray(result.examples) && result.examples.length > 0) ||
        (Array.isArray(result.translations) && result.translations.length > 0) ||
        (Array.isArray(result.dictionarySources) && result.dictionarySources.length > 0));
    const resultsToRender = providerResults.length > 0 ? providerResults : hasDirectResult ? [result] : [];

    if (!body.querySelector("[data-owh-provider-result]") && resultsToRender.length > 0) {
      body.querySelector("[data-owh-slot-loading]")?.remove();
      for (const providerResult of resultsToRender) {
        const node = singleProviderResultNode(providerResult);
        if (!node) {
          continue;
        }
        node.setAttribute(
          "data-owh-provider-result",
          providerResult.providerId ?? providerResult.source ?? "provider"
        );
        body.append(node);
      }
    }

    const hasRenderedResult = Boolean(body.querySelector("[data-owh-provider-result]"));
    const hasProviderIssue = Boolean(body.querySelector("[data-owh-progress-error]")) ||
      actionableProviderErrors(result.errors).length > 0;
    if (
      !hasRenderedResult &&
      !hasProviderIssue &&
      (slot.dataset.expected === "0" || result.contextExplanation?.text)
    ) {
      hideLookupProgressSlot(slot);
      popup.dataset.providerState = "skipped";
      return;
    }

    showLookupProgressSlot(slot);
    if (hasRenderedResult) {
      slot.dataset.state = "success";
      popup.dataset.providerState = "success";
    } else if (hasProviderIssue) {
      slot.dataset.state = "error";
      popup.dataset.providerState = "error";
    } else {
      const message = document.createElement("p");
      message.textContent = t("lookup.noDefinition");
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
    const hidden = Boolean(
      slot.querySelector("[data-owh-rich-dictionary], [data-owh-rich-translation]")
    );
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
    state.pendingContextProgress = update;
    if (state.contextProgressFrame) {
      return;
    }
    state.contextProgressFrame = window.requestAnimationFrame(() => {
      state.contextProgressFrame = 0;
      const nextUpdate = state.pendingContextProgress;
      state.pendingContextProgress = null;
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
    if (requestId !== undefined && state.pendingContextProgress?.requestId !== requestId) {
      return;
    }
    if (state.contextProgressFrame) {
      window.cancelAnimationFrame(state.contextProgressFrame);
      state.contextProgressFrame = 0;
    }
    state.pendingContextProgress = null;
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
        operationId: captionLookup.activeOperation?.id ?? null,
        viewId: captionLookup.activeOperation?.viewId ?? null,
        targetConnected: popup.isConnected
      });
    }
    popup.setAttribute("dir", extensionI18n.direction);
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
    if (state.activePopupElement?.isConnected) {
      applyConfiguredLookupPopupTheme(state.activePopupElement);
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
      holdCaptionInteraction(state.activePopupHandle, "popup-pointer", true);
    });
    popup.addEventListener("pointerleave", (event) => {
      if (!event.isTrusted) {
        return;
      }
      transferCaptionHoldToUi(state.activePopupHandle, event.relatedTarget);
      releaseCaptionInteraction(state.activePopupHandle, "popup-pointer");
    });
    popup.addEventListener("focusin", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (state.lastInputModality === "keyboard") {
        holdCaptionInteraction(state.activePopupHandle, "popup-focus", true);
      }
    });
    popup.addEventListener("focusout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      transferCaptionHoldToUi(state.activePopupHandle, event.relatedTarget, true);
      releaseCaptionInteraction(state.activePopupHandle, "popup-focus");
    });
  }

  function mountPopupForHandle(popup, handle) {
    state.activePopupUnmount?.();
    state.activePopupUnmount = null;
    state.activePopupElement = popup;
    if (isCaptionScopedHandle(handle)) {
      state.activePopupUnmount = textSourceRuntime?.mountPopup(popup) ?? null;
      recordLookupTimeline("popup-mounted", {
        operationId: captionLookup.activeOperation?.id ?? null,
        viewId: captionLookup.activeOperation?.viewId ?? null,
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
    const operation = captionLookup.activeOperation?.popup === popup
      ? captionLookup.activeOperation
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
    if (state.activePopupHandle && !interactionHandleIsCurrent(state.activePopupHandle)) {
      if (isCaptionHandle(state.activePopupHandle)) {
        cancelCaptionInteractionState([state.activePopupHandle]);
      }
      closePopup({ restorePointerHold: false });
    }
  }

  function closePopup(options = {}) {
    const handle = state.activePopupHandle;
    const popup = state.activePopupElement ?? document.querySelector("[data-owh-popup]");
    const lookupOperation = captionLookup.activeOperation?.popup === popup
      ? captionLookup.activeOperation
      : null;
    const pointerRestoreHandle = lookupOperation ? null : handle;
    recordLookupTimeline("popup-close", {
      reasonCode: options.reason ?? "popup-close-unspecified",
      operationId: lookupOperation?.id ?? null,
      requestId: lookupOperation?.requestId ?? null,
      viewId: lookupOperation?.viewId ?? null,
      targetConnected: popup?.isConnected ?? false
    });
    state.latestPopupRequestId += 1;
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
    if (lookupOperation && isFinitePoint(state.lastTrustedPointer)) {
      // Removing an operation popup can expose a rebuilt caption under an unmoved
      // pointer. Do not treat that DOM retarget as fresh hover intent.
      cancelCaptionPointerInteraction({ preserveLookupTrigger: true });
      state.blockedCaptionHoverPoint = { ...state.lastTrustedPointer };
    }
    releasePopupCaptionInteractionHolds(handle);
    state.activePopupHandle = null;
    state.activePopupElement = null;
    const selectedVisualHandle = lookupOperation?.visualHandle ?? handle;
    if (
      selectedVisualHandle === state.captionClickSelectionHandle &&
      options.preserveCaptionSelection !== true
    ) {
      state.captionClickSelectionHandle = null;
      state.selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    state.activePopupUnmount?.();
    state.activePopupUnmount = null;
    if (popup) {
      removePopupWordbookChoices(popup);
      state.suppressHoverLookupUntil = Math.max(
        state.suppressHoverLookupUntil,
        performance.now() + SELECTION_LOOKUP_DEBOUNCE_MS
      );
      popupLearningContexts.delete(popup);
      popup.remove();
    }
    if (lookupOperation && options.terminateOperation !== false) {
      finishCaptionLookupOperation(
        lookupOperation,
        options.reason ?? "popup-closed-unspecified",
        { immediatePlayback: options.resumePlaybackImmediately === true }
      );
    }
    disposeEphemeralHandle(handle, options.reason ?? "popup-closed");
    scheduleCaptionHistoryWindowHide();
  }

  function pointerIsInsideCaptionHandle(handle) {
    if (!isCaptionHandle(handle) || !state.lastTrustedPointer || !interactionHandleIsCurrent(handle)) {
      return false;
    }
    try {
      return Array.from(handle.anchor?.getClientRects?.() ?? []).some((rect) =>
        pointInsideRect(state.lastTrustedPointer, rect)
      );
    } catch {
      return false;
    }
  }

  function learningContextForPopup(popup) {
    return popupLearningContexts.get(popup) ?? null;
  }

  return Object.freeze({
    appendLearningActionButtons,
    canRemoveLocalWord,
    cancelScheduledContextProgress,
    captionLookupOperationIsActive,
    closePopup,
    closePopupIfTargetDetached,
    handlePopupViewDetached,
    isPopupWordbookAction,
    learningActionsFor,
    learningContextForHandle,
    learningContextForPopup,
    nodeInsideReservedPlayer,
    reconcilePopupLearningActions,
    promotePopupWordbookToggle,
    refreshActiveLookupPopupTheme,
    refreshPopupLocalWordbookActions,
    remountCaptionLookupOperationView,
    setPopupWordbookToggleError,
    setPopupWordbookTogglePending,
    setPopupWordbookToggleSaved,
    setPopupWordbookToggleState,
    showPopup,
    startCaptionLookupOperation
  });
}
