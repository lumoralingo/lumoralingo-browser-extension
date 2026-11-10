import { hasQuickAddModifier } from "./quick-add-gesture.js";

export function createInteractionEventRouter(options) {
  const state = options.state;
  let installed = false;
  const {
    captionHistory,
    captionLookup,
    recordLookupTimeline,
    scanGuard,
    textSourceRuntime
  } = options;
  const CAPTION_CLICK_DRAG_THRESHOLD_PX = options.captionClickDragThresholdPx;
  const CAPTION_HOVER_INTENT_MS = options.captionHoverIntentMs;
  const issueTrustedOperationCapability = options.trustedOperationAuthority.issue;
  const {
    armCaptionLookupPointerOperation,
    beginCaptionLookupAttempt,
    cancelArmedCaptionLookupOperation,
    cancelCaptionLookupOperation,
    captionLookupAttemptForEvent,
    completeCaptionLookupPointerOperation,
    consumeRetargetedCaptionLookupClick,
    finishCaptionLookupAttempt,
    lookupButtonMetadataFromEvent,
    recordCaptionLookupInputEvent,
    settleSuppressedCaptionLookupClickAfterPointer,
    suppressCaptionLookupClick,
    trackCaptionLookupPointerMotion
  } = captionLookup;
  const {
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
    quickAddLearning,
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
  } = options.actions;
  function installHighlightLookupHandlers() {
    if (installed) {
      return;
    }
    installed = true;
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
      state.activeLookupPointerPress = {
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
          operationId: captionLookup.activeOperation?.id ?? null,
          pointerId: event.pointerId,
          pointerType: event.pointerType
        });
      } catch {
        recordLookupTimeline("pointer-capture-unavailable", {
          reasonCode: "stable-root-pointer-capture-failed",
          attemptId: attempt.id,
          operationId: captionLookup.activeOperation?.id ?? null,
          pointerId: event.pointerId,
          pointerType: event.pointerType
        });
      }
    }, true);
    window.addEventListener("pointermove", (event) => {
      if (captionLookup.activeOperation?.pointerId === event.pointerId) {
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
      state.lastInputModality = "pointer";
      state.lastTrustedPointer = { x: event.clientX, y: event.clientY };
      prepareNativeCaptionSelection(event);
      const handle = highlightTargetFromEvent(event);
      state.captionPointerGesture = null;
      if (isCaptionHandle(handle)) {
        showCaptionHistoryWindow();
        state.captionPointerGesture = {
          pointerId: event.pointerId,
          start: { x: event.clientX, y: event.clientY },
          dragged: false
        };
        event.preventDefault();
        clearNativeCaptionSelection();
        state.captionPauseIntentStartedAt = performance.now();
        if (textSourceRuntime?.pointerEnterInteraction(
          handle.token.interactionId,
          { x: event.clientX, y: event.clientY },
          CAPTION_HOVER_INTENT_MS
        )) {
          state.pointerCaptionHandle = handle;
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
      if (!event.isTrusted || performance.now() < state.suppressHoverLookupUntil) {
        return;
      }
      if (shouldIgnoreBlockedCaptionHover(event)) {
        return;
      }
      cancelCaptionHoverContinuationForPointerMotion(event);
      if (state.lastTrustedPointer && pointerPositionChanged(state.lastTrustedPointer, event)) {
        state.lastPointerMotionAt = performance.now();
      }
      if (state.stationaryCaptionExit && !pointerMovedFromStationaryExit(event)) {
        return;
      }
      state.lastTrustedPointer = { x: event.clientX, y: event.clientY };
      const handle = highlightTargetFromEvent(event);
      const blockHovered = updateCaptionBlockHover(
        !handle && !isLookupUiEvent(event) ? state.lastTrustedPointer : null
      );
      if (!handle) {
        if (blockHovered || captionHistory.canRevealAt(state.lastTrustedPointer)) {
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
        if (state.captionClickSelectionHandle?.isValid?.()) {
          state.pointerCaptionHandle = handle;
          syncCaptionTargetVisual();
          return;
        }
        if (sameInteractionHandle(state.pointerCaptionHandle, handle)) {
          return;
        }
        if (state.activePopupHandle && !sameInteractionHandle(state.activePopupHandle, handle)) {
          closePopup({ restorePointerHold: false });
        }
        state.captionPauseIntentStartedAt = performance.now();
        textSourceRuntime?.pointerEnterInteraction(
          handle.token.interactionId,
          { x: event.clientX, y: event.clientY }
        );
        state.pointerCaptionHandle = handle;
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
      if (state.lastTrustedPointer && pointerPositionChanged(state.lastTrustedPointer, event, 0)) {
        state.lastPointerMotionAt = performance.now();
      }
      state.lastTrustedPointer = { x: event.clientX, y: event.clientY };
      trackCaptionLookupPointerMotion(event);
      if (event.buttons & 1) {
        if (
          state.captionPointerGesture &&
          state.captionPointerGesture.pointerId === event.pointerId &&
          Math.hypot(
            event.clientX - state.captionPointerGesture.start.x,
            event.clientY - state.captionPointerGesture.start.y
          ) >= CAPTION_CLICK_DRAG_THRESHOLD_PX
        ) {
          state.captionPointerGesture.dragged = true;
        }
        return;
      }
      const handle = highlightTargetFromEvent(event);
      const blockHovered = updateCaptionBlockHover(
        !handle && !isLookupUiEvent(event) ? state.lastTrustedPointer : null
      );
      if (blockHovered || isCaptionHandle(handle) || captionHistory.canRevealAt(state.lastTrustedPointer)) {
        showCaptionHistoryWindow();
      } else {
        scheduleCaptionHistoryWindowHide();
      }
      if (state.stationaryCaptionExit && pointerMovedFromStationaryExit(event)) {
        const retainedHandle = state.stationaryCaptionExit.handle;
        state.stationaryCaptionExit = null;
        if (!sameInteractionHandle(retainedHandle, handle)) {
          textSourceRuntime?.pointerLeaveInteraction(retainedHandle.token.interactionId);
          if (sameInteractionHandle(state.pointerCaptionHandle, retainedHandle)) {
            state.pointerCaptionHandle = null;
          }
          if (!isCaptionHandle(handle)) {
            scheduleHighlightActionsClose();
          }
        }
      }
      if (state.stationaryCaptionExit) {
        return;
      }
      if (state.captionClickSelectionHandle?.isValid?.()) {
        state.pointerCaptionHandle = isCaptionHandle(handle) ? handle : null;
        syncCaptionTargetVisual();
        return;
      }
      if (isCaptionHandle(handle)) {
        if (!sameInteractionHandle(handle, state.pointerCaptionHandle)) {
          if (isCaptionHandle(state.pointerCaptionHandle)) {
            textSourceRuntime?.pointerLeaveInteraction(state.pointerCaptionHandle.token.interactionId);
          }
          state.captionPauseIntentStartedAt = performance.now();
          textSourceRuntime?.pointerEnterInteraction(
            handle.token.interactionId,
            { x: event.clientX, y: event.clientY }
          );
          state.pointerCaptionHandle = handle;
          syncCaptionTargetVisual();
          return;
        }
        textSourceRuntime?.pointerMoveInteraction({ x: event.clientX, y: event.clientY });
        return;
      }
      if (isCaptionHandle(state.pointerCaptionHandle)) {
        textSourceRuntime?.pointerLeaveInteraction(state.pointerCaptionHandle.token.interactionId);
        state.pointerCaptionHandle = null;
        syncCaptionTargetVisual();
        scheduleHighlightActionsClose();
      }
    }, true);
    document.addEventListener("pointerout", (event) => {
      if (!event.isTrusted) {
        return;
      }
      cancelCaptionHoverContinuationForPointerMotion(event);
      const previousPointer = state.lastTrustedPointer;
      state.lastTrustedPointer = { x: event.clientX, y: event.clientY };
      const handle = highlightTargetFromEvent(event);
      if (!handle) {
        return;
      }
      const isActiveUiHandle = sameInteractionHandle(handle, state.activeLookupHandle) ||
        sameInteractionHandle(handle, state.activePopupHandle);
      if (!isCaptionHandle(handle) && !isActiveUiHandle) {
        return;
      }
      const related = resolveRelatedInteractionTarget(event.relatedTarget);
      if (sameInteractionHandle(handle, related)) {
        return;
      }
      if (state.captionClickSelectionHandle?.isValid?.()) {
        state.pointerCaptionHandle = null;
        state.stationaryCaptionExit = null;
        syncCaptionTargetVisual();
        return;
      }
      if (isCaptionHandle(handle)) {
        if (
          related !== "ui" &&
          previousPointer &&
          !pointerPositionChanged(previousPointer, event) &&
          performance.now() - state.lastPointerMotionAt > 64
        ) {
          state.stationaryCaptionExit = {
            handle,
            point: { x: event.clientX, y: event.clientY }
          };
          return;
        }
        state.stationaryCaptionExit = null;
        if (sameInteractionHandle(state.pointerCaptionHandle, handle)) {
          state.pointerCaptionHandle = null;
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
        state.activeLookupPointerPress?.pointerId === event.pointerId
      ) {
        const press = state.activeLookupPointerPress;
        window.setTimeout(() => {
          if (state.activeLookupPointerPress === press) {
            state.activeLookupPointerPress = null;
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
          captionLookup.activeOperation?.status === "ARMED_POINTER" &&
          captionLookup.activeOperation.pointerId === event.pointerId
        ) {
          suppressCaptionLookupClick(captionLookup.activeOperation.selection.id);
          cancelCaptionLookupOperation(captionLookup.activeOperation, "pointercancel");
        }
        if (state.activeLookupPointerPress?.pointerId === event.pointerId) {
          state.activeLookupPointerPress = null;
          repositionActiveInteractionUi();
        }
        state.captionPointerGesture = null;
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
      if (isCaptionHandle(handle) && state.lastInputModality === "keyboard") {
        showCaptionHistoryWindow();
        if (state.activePopupHandle && !sameInteractionHandle(state.activePopupHandle, handle)) {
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
        if (sameInteractionHandle(handle, state.activeLookupHandle) && related !== "ui") {
          scheduleHighlightActionsClose();
        }
        return;
      }
      transferCaptionHoldToUi(handle, event.relatedTarget, true);
      releaseCaptionInteraction(handle, "highlight-focus");
    }, true);
    document.addEventListener("dblclick", (event) => {
      if (
        !event.isTrusted ||
        event.button !== 0 ||
        !hasQuickAddModifier(event)
      ) {
        return;
      }
      const handle = highlightTargetFromEvent(event);
      if (!isCaptionHandle(handle)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      state.captionPointerGesture = null;
      window.clearTimeout(state.selectionLookupTimer);
      clearNativeCaptionSelection();
      clearCaptionClickSelection("caption-quick-add");
      void quickAddLearning(handle, event, { x: event.clientX, y: event.clientY });
    }, true);
    document.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (consumeRetargetedCaptionLookupClick(event) || isLookupUiEvent(event)) {
        return;
      }
      const draggedCaptionGesture = state.captionPointerGesture?.dragged === true;
      state.captionPointerGesture = null;
      if (draggedCaptionGesture && isCaptionHandle(highlightTargetFromEvent(event))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        performance.now() < state.suppressPlayerToggleUntil &&
        event.target instanceof Node &&
        scanGuard.player?.contains?.(event.target)
      ) {
        state.suppressPlayerToggleUntil = 0;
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
        window.clearTimeout(state.selectionLookupTimer);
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
      state.lastInputModality = "keyboard";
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

  return Object.freeze({ install: installHighlightLookupHandlers });
}
