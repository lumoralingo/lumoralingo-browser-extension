import { captionSpanContinuationKind } from "./caption-selection-continuity.js";
import { captureClientRectAnchor, resolveClientRectAnchor } from "../interaction/selection-anchor.js";
import { extensionI18n } from "../../i18n.js";

const t = (key, values) => extensionI18n.t(key, values);

export function createCaptionInteractionController(options) {
  const state = options.state;
  const {
    captionHistory,
    captionLookup,
    recordLookupTimeline,
    textSourceRuntime
  } = options;
  const ALL_CAPTION_HOLD_REASONS = options.allCaptionHoldReasons;
  const CAPTION_HOVER_INTENT_MS = options.captionHoverIntentMs;
  const POPUP_CAPTION_HOLD_REASONS = options.popupCaptionHoldReasons;
  const {
    bindSelectionSnapshot,
    cancelCaptionLookupOperation,
    captionLookupMediaIdentityIsCurrent,
    captionLookupOperationUsesVisualHandle,
    createCaptionLookupSelectionSnapshot,
    ensureCaptionLookupOperationPlaybackHold,
    frozenRect,
    reanchorCaptionLookupOperation,
    recordCaptionLookupOperationEvent
  } = captionLookup;
  const {
    activeCaptionSessionForFrame,
    cancelHighlightActionsClose,
    captionHandleAtPoint,
    captionLookupContextText,
    captionRangeBoundaryLocator,
    captionTextHighlightRanges,
    closeLookupTrigger,
    closePopup,
    currentActionPolicy,
    interactionHandleIsCurrent,
    isCaptionHandle,
    isCaptionHistoryHandle,
    isCaptionScopedHandle,
    isFinitePoint,
    normalize,
    normalizeSelectedText,
    pointerPositionChanged,
    preferredTargetRect,
    remountCaptionLookupOperationView,
    repositionActiveInteractionUi,
    resolveRelatedInteractionTarget,
    sameInteractionHandle,
    scheduleHighlightActionsClose,
    showLookupTrigger,
    syncCaptionTargetVisual,
    syncYouTubeRuntimeDiagnostics
  } = options.actions;
  function toggleCaptionClickSelection(handle, pointer) {
    if (!isCaptionHandle(handle) || !interactionHandleIsCurrent(handle)) {
      return;
    }
    if (state.activePopupHandle || captionLookup.activeOperation?.popup?.isConnected) {
      closePopup({
        restorePointerHold: false,
        reason: "superseded-by-caption-selection",
        terminateOperation: true
      });
    }
    const previousSelection = state.captionClickSelectionHandle;
    if (previousSelection && sameInteractionHandle(state.activeLookupHandle, previousSelection)) {
      closeLookupTrigger({ preserveCaptionSelection: true });
    } else if (previousSelection) {
      textSourceRuntime?.targets?.invalidate?.(
        previousSelection.token.interactionId,
        "caption-click-selection-rebuilt"
      );
    }
    state.captionClickSelectionHandle = null;
    state.selectedCaptionHandles = state.selectedCaptionHandles.filter(
      (candidate) => isCaptionHandle(candidate) && candidate.isValid?.()
    );
    const selectedIndex = state.selectedCaptionHandles.findIndex((candidate) =>
      sameInteractionHandle(candidate, handle)
    );
    if (selectedIndex >= 0) {
      state.selectedCaptionHandles.splice(selectedIndex, 1);
    } else {
      state.selectedCaptionHandles.push(handle);
    }
    if (state.selectedCaptionHandles.length === 0) {
      state.pointerCaptionHandle = handle;
      state.captionPauseIntentStartedAt = performance.now();
      textSourceRuntime?.pointerEnterInteraction(handle.token.interactionId, pointer);
      syncCaptionTargetVisual();
      return;
    }
    const selectionHandle = createCaptionClickSelectionHandle(state.selectedCaptionHandles, pointer);
    if (!selectionHandle) {
      state.selectedCaptionHandles = [];
      syncCaptionTargetVisual();
      return;
    }
    state.captionClickSelectionHandle = selectionHandle;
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
    state.selectedCaptionHandles = orderedHandles;
    const text = normalizeSelectedText(orderedHandles.map((handle) => handle.matchedText).join(" "));
    const ordinal = ++state.interactionIndex;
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
      captureCaptionClickSelectionLocator(handle, state.currentCaptionFrame)
    );
    const selectionHandle = {
      targetKind: "range",
      token,
      wordId: orderedHandles.length === 1 ? reference.wordId : undefined,
      canonical: normalize(text),
      matchedText: text,
      matchKind,
      contextText: captionLookupContextText(state.currentCaptionFrame?.contextText ?? text),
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
      !state.currentCaptionFrame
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
      pointer: isFinitePoint(state.lastTrustedPointer) ? Object.freeze({ ...state.lastTrustedPointer }) : null,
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
      const candidates = state.currentCaptionHandles.filter((handle) => {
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
    const handle = state.captionClickSelectionHandle;
    if (state.pendingCaptionSelectionRebindHandle === handle) {
      state.pendingCaptionSelectionRebindHandle = null;
    }
    if (state.pendingCaptionSelectionMigration?.handle === handle) {
      state.pendingCaptionSelectionMigration = null;
    }
    state.captionClickSelectionHandle = null;
    state.selectedCaptionHandles = [];
    if (!handle) {
      syncCaptionTargetVisual();
      return;
    }
    if (sameInteractionHandle(state.activeLookupHandle, handle)) {
      closeLookupTrigger({ preserveCaptionSelection: true });
    }
    if (sameInteractionHandle(state.activePopupHandle, handle)) {
      closePopup({ restorePointerHold: false, preserveCaptionSelection: true });
    }
    textSourceRuntime?.targets?.invalidate?.(handle.token.interactionId, reason);
    syncCaptionTargetVisual();
  }

  function holdCaptionInteraction(handle, reason, immediate = reason !== "highlight-pointer") {
    if (!isCaptionHandle(handle) || !interactionHandleIsCurrent(handle)) {
      return false;
    }
    if (immediate && !state.captionPauseIntentStartedAt) {
      state.captionPauseIntentStartedAt = performance.now();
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
      if (state.lastInputModality === "keyboard") {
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

  function updateCaptionBlockHover(point) {
    if (point && !state.captionClickSelectionHandle?.isValid?.()) {
      const intentStartedAt = state.captionPauseIntentStartedAt || performance.now();
      if (textSourceRuntime?.pointerEnterCaptionBlock?.(
        point,
        Math.max(0, performance.now() - intentStartedAt)
      )) {
        state.pointerCaptionBlock = true;
        state.pointerCaptionHandle = null;
        state.stationaryCaptionExit = null;
        state.captionPauseIntentStartedAt = intentStartedAt;
        syncCaptionTargetVisual();
        return true;
      }
    }
    if (state.pointerCaptionBlock) {
      textSourceRuntime?.pointerLeaveCaptionBlock?.();
      state.pointerCaptionBlock = false;
    }
    if (point) {
      state.captionPauseIntentStartedAt = 0;
    }
    return false;
  }

  function cancelCaptionInteractionState(handles = [], options = {}) {
    state.pointerCaptionBlock = false;
    state.pointerCaptionHandle = null;
    state.stationaryCaptionExit = null;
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
      state.captionClickSelectionHandle = null;
      state.selectedCaptionHandles = [];
    }
    syncCaptionTargetVisual();
    state.captionPauseIntentStartedAt = 0;
    state.captionResumeStartedAt = 0;
  }

  function cancelCaptionPointerInteraction(options = {}) {
    if (state.pointerCaptionBlock) {
      textSourceRuntime?.pointerLeaveCaptionBlock?.();
      state.pointerCaptionBlock = false;
    }
    const handle = state.pointerCaptionHandle;
    state.pointerCaptionHandle = null;
    state.stationaryCaptionExit = null;
    state.pendingCaptionHoverContinuation = null;
    state.blockedCaptionHoverPoint = null;
    state.captionPauseIntentStartedAt = 0;
    if (isCaptionHandle(handle)) {
      textSourceRuntime?.pointerLeaveInteraction(handle.token.interactionId);
    }
    if (
      options.preserveLookupTrigger !== true &&
      isCaptionScopedHandle(state.activeLookupHandle) &&
      !state.activePopupElement
    ) {
      closeLookupTrigger();
    }
    syncCaptionTargetVisual();
  }

  function cancelCaptionHoverContinuationForPointerMotion(event) {
    if (
      state.pendingCaptionHoverContinuation &&
      pointerPositionChanged(state.pendingCaptionHoverContinuation.point, event, 0)
    ) {
      state.pendingCaptionHoverContinuation = null;
    }
  }

  function shouldIgnoreBlockedCaptionHover(event) {
    if (!state.blockedCaptionHoverPoint) {
      return false;
    }
    if (pointerPositionChanged(state.blockedCaptionHoverPoint, event, 0)) {
      if (textSourceRuntime?.snapshot?.playback?.activeInteractionId) {
        state.blockedCaptionHoverPoint = { x: event.clientX, y: event.clientY };
        return true;
      }
      state.blockedCaptionHoverPoint = null;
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
    if (state.pendingCaptionHoverContinuation) {
      return state.pendingCaptionHoverContinuation;
    }
    // A content mutation may already have detached the old caption roots.
    // Capture the trusted hover state; restore validates the replacement target.
    if (
      (state.pointerCaptionBlock || isCaptionHandle(state.pointerCaptionHandle)) &&
      isFinitePoint(state.lastTrustedPointer)
    ) {
      const playback = textSourceRuntime?.snapshot?.playback;
      const wasHeld = (state.pointerCaptionBlock ||
        playback?.activeInteractionId === state.pointerCaptionHandle?.token.interactionId) &&
        ["HELD_OWNED", "HELD_PASSIVE", "RELEASE_PENDING", "RESUMING"].includes(playback?.state);
      if (state.captionPauseIntentStartedAt || wasHeld) {
        return {
          point: { ...state.lastTrustedPointer },
          intentStartedAt: state.captionPauseIntentStartedAt,
          wasHeld,
          captionBlock: state.pointerCaptionBlock === true,
          canonical: state.pointerCaptionHandle?.canonical
        };
      }
    }
    return null;
  }

  function restoreCaptionHoverContinuation() {
    const continuation = state.pendingCaptionHoverContinuation;
    if (!continuation) {
      return;
    }
    state.pendingCaptionHoverContinuation = null;
    if (
      document.hidden ||
      !isFinitePoint(state.lastTrustedPointer) ||
      Math.hypot(
        continuation.point.x - state.lastTrustedPointer.x,
        continuation.point.y - state.lastTrustedPointer.y
      ) > 0
    ) {
      return;
    }
    if (continuation.captionBlock) {
      const intentStartedAt = continuation.intentStartedAt ?? performance.now();
      const elapsedIntentMs = continuation.wasHeld
        ? CAPTION_HOVER_INTENT_MS
        : Math.max(0, performance.now() - intentStartedAt);
      if (textSourceRuntime?.pointerEnterCaptionBlock?.(continuation.point, elapsedIntentMs)) {
        state.pointerCaptionBlock = true;
        state.captionPauseIntentStartedAt = continuation.wasHeld ? 0 : intentStartedAt;
        syncCaptionTargetVisual();
      }
      return;
    }
    const handle = captionHandleAtPoint(continuation.point);
    if (!isCaptionHandle(handle)) {
      return;
    }
    const sameWord = handle.canonical === continuation.canonical;
    if (continuation.wasHeld && !sameWord) {
      state.blockedCaptionHoverPoint = continuation.point;
      return;
    }
    // Keep the dwell time accumulated before a caption surface rebuild. The
    // pointer is still stationary, so replacing the word under it should not
    // make the user wait for a brand-new hover intent.
    const intentStartedAt = continuation.intentStartedAt ?? performance.now();
    const elapsedIntentMs = continuation.wasHeld
      ? CAPTION_HOVER_INTENT_MS
      : Math.max(0, performance.now() - intentStartedAt);
    state.captionPauseIntentStartedAt = continuation.wasHeld ? 0 : intentStartedAt;
    if (!textSourceRuntime?.pointerEnterInteraction(
      handle.token.interactionId,
      continuation.point,
      elapsedIntentMs
    )) {
      state.captionPauseIntentStartedAt = 0;
      return;
    }
    state.pointerCaptionHandle = handle;
    syncCaptionTargetVisual();
  }

  function disposeEphemeralHandle(handle, reason, preserveHandle = null) {
    const isCurrentCaptionFrameHandle = state.currentCaptionHandles?.includes?.(handle) === true;
    const ephemeral = ["manual-page", "reserved-player-selection"].includes(handle?.token?.source) ||
      (
        handle?.targetKind === "range" &&
        handle?.token?.source === "youtube-caption" &&
        !isCurrentCaptionFrameHandle
      );
    if (!handle || handle === preserveHandle || !ephemeral) {
      return;
    }
    if (sameInteractionHandle(handle, state.activePopupHandle) || sameInteractionHandle(handle, state.activeLookupHandle)) {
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
    let invalidLookupHandle = state.activeLookupHandle &&
      state.activeLookupHandle !== state.pendingCaptionSelectionRebindHandle &&
      !interactionHandleIsCurrent(state.activeLookupHandle)
      ? state.activeLookupHandle
      : null;
    if (
      // The document observer runs before the caption runtime can classify a same-text surface rebuild.
      reason === "dom-mutation" &&
      captionSelectionCanRebindSurface(invalidLookupHandle) &&
      state.activeLookupTrigger?.isConnected
    ) {
      state.pendingCaptionSelectionRebindHandle = invalidLookupHandle;
      invalidLookupHandle = null;
    }
    const invalidPopupHandle = state.activePopupHandle && !interactionHandleIsCurrent(state.activePopupHandle)
      ? state.activePopupHandle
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
      state.blockedCaptionHoverPoint = null;
    }
    const operation = captionLookup.activeOperation;
    const invalidationClass = captionInvalidationClass(reason, detail);
    if (
      invalidationClass === "terminal" ||
      invalidationClass === "media-boundary" ||
      reason === "captions-disabled"
    ) {
      captionHistory.reset();
    }
    const preserveOperation = captionLookupOperationSurvivesInvalidation(operation, reason, detail);
    if (operation && !preserveOperation) {
      if (state.activePopupElement && operation.popup === state.activePopupElement) {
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
    const activeSelectionHandle = captionSelectionCanRebindSurface(state.activeLookupHandle) &&
      state.activeLookupTrigger?.isConnected
      ? state.activeLookupHandle
      : null;
    const transientCaptionSurface = reason === "caption-mutation" ||
      reason === "caption-revision-changed";
    const selectionHandleToRebind = transientCaptionSurface ? activeSelectionHandle : null;
    if (transientCaptionSurface && activeSelectionHandle?.captionClickSelection === true) {
      state.pendingCaptionSelectionMigration =
        state.pendingCaptionSelectionMigration?.handle === activeSelectionHandle
          ? state.pendingCaptionSelectionMigration
          : captionSelectionMigrationForHandle(activeSelectionHandle);
    } else if (!selectionHandleToRebind) {
      state.pendingCaptionSelectionMigration = null;
    }
    state.pendingCaptionSelectionRebindHandle = selectionHandleToRebind;
    cancelCaptionInteractionState([
      state.activeLookupHandle,
      state.activePopupHandle,
      ...state.currentCaptionHandles
    ], {
      preserveCaptionClickSelection: selectionHandleToRebind?.captionClickSelection === true,
      preserveInteractionIds: []
    });
    state.pendingCaptionHoverContinuation = hoverContinuation;
    if (
      isCaptionScopedHandle(state.activeLookupHandle) &&
      state.activeLookupHandle !== selectionHandleToRebind
    ) {
      closeLookupTrigger();
    }
    if (
      isCaptionScopedHandle(state.activePopupHandle) &&
      !(preserveOperation && operation?.popup === state.activePopupElement)
    ) {
      closePopup({ restorePointerHold: false });
    }
    state.currentCaptionHandles = state.currentCaptionHandles.filter((handle) => handle?.isValid?.());
    if (!state.currentCaptionFrame) {
      state.captionActualHighlights = [];
    }
    syncYouTubeRuntimeDiagnostics(reason);
  }

  function restorePendingCaptionSelectionInteraction() {
    const handle = state.pendingCaptionSelectionRebindHandle;
    if (!handle) {
      return;
    }
    const sameHandle = state.activeLookupHandle === handle;
    const triggerConnected = Boolean(state.activeLookupTrigger?.isConnected);
    if (sameHandle && triggerConnected && interactionHandleIsCurrent(handle)) {
      const operationOwnsHandle = captionLookupOperationUsesVisualHandle(handle);
      state.pendingCaptionSelectionRebindHandle = null;
      state.pendingCaptionSelectionMigration = null;
      if (!operationOwnsHandle) {
        holdCaptionInteraction(handle, "toolbar-focus", true);
      }
      if (state.activeLookupSelectionSnapshot?.visualHandle === handle) {
        const rect = preferredTargetRect(handle);
        state.activeLookupSelectionSnapshot.anchorRect = frozenRect(rect) ??
          state.activeLookupSelectionSnapshot.anchorRect;
      }
      reanchorCaptionLookupOperation(handle, handle);
      syncCaptionTargetVisual();
      repositionActiveInteractionUi();
      return;
    }

    const migration = state.pendingCaptionSelectionMigration?.handle === handle
      ? state.pendingCaptionSelectionMigration
      : null;
    const migratedHandles = sameHandle && triggerConnected && state.currentCaptionFrame
      ? findMigratedCaptionSelectionHandles(migration, state.currentCaptionFrame)
      : [];
    const migratedSelection = migratedHandles.length > 0
      ? createCaptionClickSelectionHandle(migratedHandles, migration?.pointer, {
          preferredRectAnchor: migration?.preferredRectAnchor
        })
      : null;
    state.pendingCaptionSelectionRebindHandle = null;
    state.pendingCaptionSelectionMigration = null;
    if (!migratedSelection) {
      if (sameHandle && triggerConnected && captionLookupOperationUsesVisualHandle(handle)) {
        captionLookup.activeOperation.visualHandle = null;
        captionLookup.activeOperation.visualState = "DETACHED";
        if (state.activeLookupSelectionSnapshot?.visualHandle === handle) {
          state.activeLookupSelectionSnapshot.visualHandle = null;
        }
        recordCaptionLookupOperationEvent("visual-detached", captionLookup.activeOperation, {
          reason: "selection-migration-failed"
        });
        syncCaptionTargetVisual();
        return;
      }
      if (state.activeLookupHandle === handle) {
        closeLookupTrigger();
      }
      return;
    }

    const operationOwnsHandle = captionLookupOperationUsesVisualHandle(handle);
    reanchorCaptionLookupOperation(handle, migratedSelection);
    if (state.activeLookupSelectionSnapshot?.visualHandle === handle) {
      state.activeLookupSelectionSnapshot.visualHandle = migratedSelection;
      const rect = preferredTargetRect(migratedSelection);
      state.activeLookupSelectionSnapshot.anchorRect = frozenRect(rect) ??
        state.activeLookupSelectionSnapshot.anchorRect;
      bindSelectionSnapshot(migratedSelection, state.activeLookupSelectionSnapshot);
    }
    state.captionClickSelectionHandle = migratedSelection;
    state.activeLookupHandle = migratedSelection;
    state.activeLookupTriggerSignature = "";
    const button = state.activeLookupTrigger?.querySelector?.("[data-owh-lookup-trigger]");
    if (button) {
      const label = migratedSelection.matchKind === "selection"
        ? t("lookup.translateSelection")
        : t("lookup.lookUp", { term: migratedSelection.matchedText });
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

  return Object.freeze({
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
  });
}
