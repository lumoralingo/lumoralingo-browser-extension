import { extensionI18n } from "../../i18n.js";

const t = (key, values) => extensionI18n.t(key, values);
const QUICK_LEARNING_MESSAGES = {
  "add-learning": { failure: "learning.addFailed", retry: "learning.retryAdd" },
  "mark-known": { failure: "learning.markKnownFailed", retry: "learning.retryMarkKnown" },
  "mark-learning": { failure: "learning.markLearningFailed", retry: "learning.retryMarkLearning" }
};

export function createLookupToolbarController(options) {
  const state = options.state;
  const { captionLookup, recordLookupTimeline, textSourceRuntime, wordbook } = options;
  const CAPTION_HOVER_HIGHLIGHT_NAME = options.captionHoverHighlightName;
  const CAPTION_LEARNING_HIGHLIGHT_NAME = options.captionLearningHighlightName;
  const CAPTION_SELECTION_HIGHLIGHT_NAME = options.captionSelectionHighlightName;
  const HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS = options.highlightActionsCloseDelayMs;
  const issueTrustedOperationCapability = options.trustedOperationAuthority.issue;
  const {
    activateCaptionLookupFromClick,
    captionLookupOperationPreferredRect,
    createCaptionLookupSelectionSnapshot,
    currentCaptionLookupVisualHandle,
    recordCaptionLookupInputEvent,
    registerLookupButton,
    selectionSnapshotForHandle
  } = captionLookup;
  const {
    disposeEphemeralHandle,
    holdCaptionInteraction,
    installInteractionUiHolds,
    releaseCaptionInteraction
  } = options.captionInteraction;
  const {
    interactionHandleIsCurrent,
    interactionOriginForHandle,
    isCaptionHandle,
    isCaptionScopedHandle,
    preferredTargetRect,
    sameInteractionHandle,
    updateCaptionHistoryGeometry,
    validateTargetAction
  } = options.interactionTargets;
  const {
    closePopup,
    learningActionsFor,
    learningContextForPopup,
    reconcilePopupLearningActions,
    showPopup
  } = options.lookupPopup;
  const { runLearningAction } = options.learning;
  const {
    ensureLiquidGlassFilter,
    lookupActionDivider,
    lookupSurfaceTone,
    lookupTriggerIcon,
    lookupTriggerSheen,
    lookupTriggerSignature,
    markKnownTriggerIcon
  } = options.surface;
  const {
    applyLookupActionsStyle,
    applyLookupTriggerStyle,
    applyQuickActionLabelStyle,
    applyQuickMarkKnownStyle
  } = options.view;
  const {
    normalize,
    openAccountSettings,
    positionLookupTrigger,
    positionPopup,
    rememberQuickMarkKnownUse,
    scheduleCaptionHistoryWindowHide
  } = options.actions;
  let activeToolbarUnmount = null;
  let lookupTriggerCloseTimer = 0;
  const quickAddInFlight = new Map();
  const quickAddStatuses = new Set();
  const retainedCaptionLearningSelections = new Map();
  function repositionActiveInteractionUi() {
    updateCaptionHistoryGeometry();
    if (!state.activeLookupTrigger && !state.activePopupElement) {
      return;
    }
    const toolbarRect = preferredTargetRect(state.activeLookupHandle);
    if (
      state.activeLookupTrigger &&
      toolbarRect &&
      state.activeLookupPointerPress?.actions !== state.activeLookupTrigger
    ) {
      positionLookupTrigger(state.activeLookupTrigger, toolbarRect);
    }
    const popup = document.querySelector("[data-owh-popup]");
    const popupRect = captionLookup.activeOperation?.popup === popup
      ? captionLookupOperationPreferredRect(captionLookup.activeOperation)
      : preferredTargetRect(state.activePopupHandle);
    if (popup && popupRect) {
      positionPopup(popup, popupRect);
    }
  }

  function reconcileActiveInteractionPolicies(_reason) {
    if (state.activeLookupHandle && !validateTargetAction(state.activeLookupHandle, "lookup")) {
      closeLookupTrigger();
    }
    if (state.activePopupHandle && !validateTargetAction(state.activePopupHandle, "lookup")) {
      closePopup();
      return;
    }
    const quickMarkButton = state.activeLookupTrigger?.querySelector("[data-owh-mark-known-trigger]");
    if (quickMarkButton && !validateTargetAction(state.activeLookupHandle, "mark-known")) {
      quickMarkButton.previousElementSibling?.matches?.("[data-owh-quick-action-divider]") &&
        quickMarkButton.previousElementSibling.remove();
      quickMarkButton.remove();
    }
    const popup = document.querySelector("[data-owh-popup]");
    const popupSubject = captionLookup.activeOperation?.popup === popup
      ? captionLookup.activeOperation.actionSubject
      : state.activePopupHandle;
    if (!popup || !popupSubject) {
      return;
    }
    const context = learningContextForPopup(popup);
    if (!context) {
      return;
    }
    reconcilePopupLearningActions(popup, learningActionsFor(context.handle));
  }

  function quickAddLearning(handle, event, pointer, action = "add-learning") {
    const adding = action === "add-learning";
    const messages = QUICK_LEARNING_MESSAGES[action];
    state.suppressHoverLookupUntil = Math.max(
      state.suppressHoverLookupUntil,
      performance.now() + 1000
    );
    closeLookupTrigger({ reason: "quick-add-start" });
    closePopup({ reason: "quick-add-start", terminateOperation: true });
    const canonical = normalize(handle?.canonical ?? handle?.matchedText);
    const existingOperation = quickAddInFlight.get(canonical);
    if (existingOperation) {
      disposeEphemeralHandle(handle, "quick-add-duplicate");
      return existingOperation;
    }
    const rect = preferredTargetRect(handle, pointer);
    if (!canonical || !rect) {
      disposeEphemeralHandle(handle, "quick-add-invalid-target");
      return Promise.resolve(false);
    }
    if (adding && wordbook.containsCanonical(canonical)) {
      disposeEphemeralHandle(handle, "quick-add-already-added");
      return Promise.resolve(true);
    }
    if (!adding && !wordbook.isLumoraWordbook()) {
      const status = showQuickAddStatus(handle, pointer, t("options.account.signIn"), "error", action);
      if (status) {
        status.button.dataset.signInRequired = "true";
        status.button.title = t("history.signInSummary");
      }
      return Promise.resolve(false);
    }
    if (!validateTargetAction(handle, action)) {
      const status = showQuickAddStatus(handle, pointer, t(messages.failure), "error", action);
      scheduleQuickAddStatusClose(status, 3200);
      return Promise.resolve(false);
    }
    const capability = issueTrustedOperationCapability(event, "learning");
    if (!capability) {
      disposeEphemeralHandle(handle, "quick-add-untrusted");
      return Promise.resolve(false);
    }

    const status = showQuickAddStatus(handle, pointer, t(adding ? "learning.adding" : "learning.saving"), "pending", action);
    if (!status) {
      disposeEphemeralHandle(handle, "quick-add-status-unavailable");
      return Promise.resolve(false);
    }
    const operation = (async () => {
      let succeeded = false;
      try {
        succeeded = await runLearningAction(action, {
          surface: handle.matchedText,
          canonical,
          button: status.button,
          context: handle.contextText,
          handle,
          interactionOrigin: interactionOriginForHandle(handle),
          capability
        }) === true;
      } catch {
        succeeded = false;
      }
      if (normalize(state.activeLookupHandle?.canonical) === canonical) {
        closeLookupTrigger({ reason: "quick-add-complete" });
      }
      if (status.actions.isConnected && succeeded) {
        removeQuickAddStatus(status);
      } else if (status.actions.isConnected) {
        status.actions.dataset.state = "error";
        status.actions.removeAttribute("aria-hidden");
        status.actions.style.setProperty("visibility", "visible", "important");
        status.button.disabled = false;
        status.button.tabIndex = 0;
        status.button.style.setProperty("cursor", "pointer", "important");
        if (status.button.dataset.signInRequired !== "true") {
          status.button.textContent = t(messages.retry);
          status.button.title = t(messages.failure);
        }
        if (adding) scheduleQuickAddStatusClose(status, 6000);
      } else {
        disposeEphemeralHandle(handle, "quick-add-status-detached");
      }
      return succeeded;
    })();
    quickAddInFlight.set(canonical, operation);
    void operation.finally(() => {
      if (quickAddInFlight.get(canonical) === operation) {
        quickAddInFlight.delete(canonical);
      }
    });
    return operation;
  }

  function showQuickAddStatus(handle, pointer, label, stateName, action = "add-learning") {
    const rect = preferredTargetRect(handle, pointer);
    if (!rect) {
      return null;
    }
    const width = 168;
    const tone = lookupSurfaceTone(handle, rect);
    const actions = document.createElement("div");
    actions.setAttribute("data-owh-quick-actions", "");
    actions.setAttribute("data-owh-quick-add-status", "");
    actions.setAttribute("dir", extensionI18n.direction);
    actions.setAttribute("role", "status");
    actions.setAttribute("aria-live", "polite");
    actions.dataset.state = stateName;
    actions.dataset.owhGlassTone = tone;
    applyLookupActionsStyle(actions, tone, ensureLiquidGlassFilter(width), width);
    if (stateName === "pending") {
      actions.setAttribute("aria-hidden", "true");
      actions.style.setProperty("visibility", "hidden", "important");
    }
    actions.append(lookupTriggerSheen(tone));

    const button = document.createElement("button");
    button.type = "button";
    button.disabled = stateName !== "error";
    button.tabIndex = stateName === "error" ? 0 : -1;
    button.setAttribute("data-owh-quick-add-status-button", "");
    button.textContent = label;
    button.title = label;
    applyQuickAddStatusButtonStyle(button, stateName);
    actions.append(button);

    const status = {
      actions,
      button,
      closeTimer: 0,
      handle,
      pointer,
      unmount: null
    };
    button.addEventListener("click", (retryEvent) => {
      if (!retryEvent.isTrusted || button.disabled) {
        return;
      }
      retryEvent.preventDefault();
      retryEvent.stopPropagation();
      if (button.dataset.signInRequired === "true") {
        openAccountSettings();
        return;
      }
      removeQuickAddStatus(status, { disposeHandle: false });
      void quickAddLearning(handle, retryEvent, pointer, action);
    });
    document.documentElement.append(actions);
    if (isCaptionScopedHandle(handle)) {
      status.unmount = textSourceRuntime?.mountToolbar(actions) ?? null;
    }
    quickAddStatuses.add(status);
    positionLookupTrigger(actions, rect);
    return status;
  }

  function applyQuickAddStatusButtonStyle(button, stateName) {
    const style = button.style;
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("height", "100%", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0 12px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("white-space", "nowrap", "important");
    style.setProperty("cursor", stateName === "error" ? "pointer" : stateName === "pending" ? "wait" : "default", "important");
  }

  function scheduleQuickAddStatusClose(status, delayMs) {
    window.clearTimeout(status?.closeTimer);
    if (!status) {
      return;
    }
    status.closeTimer = window.setTimeout(() => removeQuickAddStatus(status), delayMs);
  }

  function removeQuickAddStatus(status, options = {}) {
    if (!status || !quickAddStatuses.has(status)) {
      return;
    }
    window.clearTimeout(status.closeTimer);
    status.unmount?.();
    status.actions.remove();
    quickAddStatuses.delete(status);
    if (options.disposeHandle !== false) {
      disposeEphemeralHandle(status.handle, "quick-add-status-closed");
    }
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
    const showMarkKnownLabel = showMarkKnown && !state.quickMarkKnownUsed;
    const signature = lookupTriggerSignature(handle, rect, { showMarkKnown, showMarkKnownLabel });
    if (
      state.activeLookupTrigger?.isConnected &&
      state.activeLookupTriggerSignature === signature &&
      sameInteractionHandle(state.activeLookupHandle, handle)
    ) {
      positionLookupTrigger(state.activeLookupTrigger, rect);
      return;
    }

    const captionTarget = isCaptionHandle(handle);
    const existingCaptionSnapshot = captionTarget
      ? selectionSnapshotForHandle(handle)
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
    actions.setAttribute("dir", extensionI18n.direction);
    actions.setAttribute("role", "toolbar");
    actions.setAttribute("aria-label", t("lookup.actions"));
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
      state.activeLookupTrigger === actions && state.activeLookupHandle ? state.activeLookupHandle : handle;

    const button = document.createElement("button");
    button.type = "button";
    button.replaceChildren(lookupTriggerIcon());
    button.setAttribute("data-owh-lookup-trigger", "");
    button.dataset.owhLookupKind = handle.matchKind ?? "word";
    const label = handle.matchKind === "selection"
      ? t("lookup.translateSelection")
      : t("lookup.lookUp", { term: handle.matchedText });
    button.setAttribute("aria-label", label);
    button.title = label;
    applyLookupTriggerStyle(button);
    const lookupButtonRecord = isCaptionHandle(handle)
      ? registerLookupButton(button, { actions, selectionSnapshot: captionSelectionSnapshot })
      : null;
    button.addEventListener("pointerdown", (event) => {
      if (lookupButtonRecord) {
        recordCaptionLookupInputEvent("input-pointerdown-button-target", event);
      }
      if (!event.isTrusted || event.button !== 0) {
        return;
      }
      if (!state.activeLookupPointerPress || state.activeLookupPointerPress.pointerId !== event.pointerId) {
        state.activeLookupPointerPress = {
          actions,
          pointerId: event.pointerId
        };
      }
    });
    button.addEventListener("click", (event) => {
      if (lookupButtonRecord) {
        recordLookupTimeline("input-click-button-target", {
          attemptId: captionLookup.activeOperation?.attemptId ?? null,
          operationId: captionLookup.activeOperation?.id ?? null,
          selectionId: captionSelectionSnapshot?.id ?? null,
          buttonId: lookupButtonRecord.buttonId,
          button: event.button,
          isTrusted: event.isTrusted,
          snapshotAvailable: Boolean(captionSelectionSnapshot),
          targetConnected: button.isConnected
        });
      }
      if (state.activeLookupPointerPress?.actions === actions) {
        state.activeLookupPointerPress = null;
      }
      if (event.detail > 1) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      window.clearTimeout(state.selectionLookupTimer);
      state.suppressHoverLookupUntil = performance.now() + 400;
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
      markKnownLabel.textContent = t("lookup.markKnown");
      applyQuickActionLabelStyle(markKnownLabel, showMarkKnownLabel);
      markKnownButton.replaceChildren(markKnownTriggerIcon(), markKnownLabel);
      const markKnownAriaLabel = t("lookup.markKnownTerm", { term: handle.matchedText });
      markKnownButton.setAttribute("aria-label", markKnownAriaLabel);
      markKnownButton.title = markKnownAriaLabel;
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
        if (succeeded && state.activeLookupTrigger === actions) {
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
    state.activeLookupTrigger = actions;
    state.activeLookupTriggerSignature = signature;
    state.activeLookupHandle = handle;
    state.activeLookupSelectionSnapshot = captionSelectionSnapshot;
    syncCaptionTargetVisual();
    positionLookupTrigger(actions, rect);
  }

  function syncCaptionTargetVisual() {
    const registry = captionHighlightRegistry();
    registry?.delete?.(CAPTION_HOVER_HIGHLIGHT_NAME);
    registry?.delete?.(CAPTION_SELECTION_HIGHLIGHT_NAME);

    const operationVisualHandle = captionLookup.activeOperation?.intentState !== "TERMINAL"
      ? currentCaptionLookupVisualHandle(captionLookup.activeOperation)
      : null;
    const selectedHandle = [
      state.activePopupHandle,
      state.activeLookupHandle,
      operationVisualHandle,
      state.captionClickSelectionHandle
    ].find(isCaptionScopedHandle) ?? null;
    const selectedHandles = Array.from(selectedHandle?.selectedHandles ?? []);
    const visualSelection = selectedHandle
      ? selectedHandles.length > 0 ? selectedHandles : [selectedHandle]
      : [];
    if (visualSelection.length > 0) {
      setCaptionTextHighlight(registry, CAPTION_SELECTION_HIGHLIGHT_NAME, visualSelection);
    } else if (captionLookup.activeOperation && captionLookup.activeOperation.intentState !== "TERMINAL") {
      setCaptionRangesHighlight(
        registry,
        CAPTION_SELECTION_HIGHLIGHT_NAME,
        captionLookup.activeOperation.visualRanges
      );
    }
    if (
      isCaptionHandle(state.pointerCaptionHandle) &&
      !visualSelection.some((handle) => sameInteractionHandle(handle, state.pointerCaptionHandle))
    ) {
      setCaptionTextHighlight(registry, CAPTION_HOVER_HIGHLIGHT_NAME, [state.pointerCaptionHandle]);
    }
  }

  function syncCaptionLearningVisual() {
    const registry = captionHighlightRegistry();
    const HighlightConstructor = globalThis.Highlight;
    if (!registry || typeof HighlightConstructor !== "function") {
      return;
    }
    const ranges = [
      ...captionTextHighlightRanges(state.currentCaptionHandles.filter(isCaptionLearningHandle), true),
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
    const frame = state.currentCaptionFrame;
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
      matcherGeneration: wordbook.matcherGeneration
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
    const frame = state.currentCaptionFrame;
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
        wordbook.pendingLearningMutations.get(canonical)?.state === "learning" ||
        wordbook.matcherGeneration <= retainedSelection.matcherGeneration;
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
      state.currentCaptionHandles.find((handle) =>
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
    const handles = state.currentCaptionHandles.filter((handle) =>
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
    return state.currentCaptionHandles.some((handle) =>
      isCaptionLearningHandle(handle) && normalize(handle.canonical) === canonical
    );
  }

  function matcherContainsCanonical(canonical) {
    return wordbook.containsCanonical(canonical);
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
      !state.activeLookupHandle ||
      (state.captionClickSelectionHandle && sameInteractionHandle(state.activeLookupHandle, state.captionClickSelectionHandle))
    ) {
      return;
    }
    cancelHighlightActionsClose();
    lookupTriggerCloseTimer = window.setTimeout(() => {
      if (
        state.activeLookupHandle?.hitboxElements?.some?.((element) => element.matches?.(":hover")) ||
        state.activeLookupTrigger?.matches(":hover")
      ) {
        return;
      }
      closeLookupTrigger();
    }, HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS);
  }

  function closeLookupTrigger(options = {}) {
    const handle = state.activeLookupHandle;
    if (state.activeLookupTrigger || handle) {
      recordLookupTimeline("toolbar-close", {
        reasonCode: options.reason ?? "toolbar-close-unspecified",
        operationId: captionLookup.activeOperation?.id ?? null,
        requestId: captionLookup.activeOperation?.requestId ?? null,
        viewId: captionLookup.activeOperation?.viewId ?? null,
        targetConnected: state.activeLookupTrigger?.isConnected ?? false
      });
    }
    if (state.pendingCaptionSelectionRebindHandle === handle) {
      state.pendingCaptionSelectionRebindHandle = null;
    }
    if (state.pendingCaptionSelectionMigration?.handle === handle) {
      state.pendingCaptionSelectionMigration = null;
    }
    const preserveCaptionSelection = options.preserveCaptionSelection === true ||
      options.preserveHandle === handle ||
      sameInteractionHandle(state.activePopupHandle, handle);
    cancelHighlightActionsClose();
    if (state.activeLookupPointerPress?.actions === state.activeLookupTrigger) {
      state.activeLookupPointerPress = null;
    }
    releaseCaptionInteraction(handle, "toolbar-pointer");
    releaseCaptionInteraction(handle, "toolbar-focus");
    activeToolbarUnmount?.();
    activeToolbarUnmount = null;
    state.activeLookupTrigger?.remove();
    state.activeLookupTrigger = null;
    state.activeLookupTriggerSignature = "";
    state.activeLookupHandle = null;
    state.activeLookupSelectionSnapshot = null;
    if (handle === state.captionClickSelectionHandle && !preserveCaptionSelection) {
      state.captionClickSelectionHandle = null;
      state.selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    disposeEphemeralHandle(handle, "toolbar-closed", options.preserveHandle ?? null);
    scheduleCaptionHistoryWindowHide();
  }

  return Object.freeze({
    cancelHighlightActionsClose,
    captionTextHighlightRanges,
    captureCaptionLearningSelection,
    closeLookupTrigger,
    forgetCaptionLearningSelection,
    quickAddLearning,
    reconcileActiveInteractionPolicies,
    repositionActiveInteractionUi,
    retainCaptionLearningSelection,
    scheduleHighlightActionsClose,
    showLookupTrigger,
    syncCaptionLearningVisual,
    syncCaptionTargetVisual
  });
}
