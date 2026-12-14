import { languageForHandle } from "../language-context.js";
import {
  captionLookupActivationTolerance,
  captionLookupPointerupRejection
} from "./caption-lookup-gesture.js";
import { hashDiagnosticIdentity } from "../lookup/lookup-timeline.js";
import { isExactTextSourceTestFixture } from "../state/runtime-diagnostics.js";

export function createCaptionLookupController(options) {
  const {
    allCaptionHoldReasons: ALL_CAPTION_HOLD_REASONS,
    captionHistory,
    captionLookupGestureDeadmanMs: CAPTION_LOOKUP_GESTURE_DEADMAN_MS,
    captionLookupPointerTolerancePx: CAPTION_LOOKUP_POINTER_TOLERANCE_PX,
    captionLookupRetargetedClickWindowMs: CAPTION_LOOKUP_RETARGETED_CLICK_WINDOW_MS,
    captionLookupTouchSlopPx: CAPTION_LOOKUP_TOUCH_SLOP_PX,
    captionTextHighlightRanges,
    currentActionPolicy,
    disposeEphemeralHandle,
    holdCaptionInteraction,
    interactionHandleIsCurrent,
    isCaptionHandle,
    isFinitePoint,
    isCaptionHistoryHandle,
    normalize,
    preferredTargetRect,
    recordLookupTimeline,
    releaseCaptionInteractionReasons,
    scanGuard,
    startCaptionLookupOperation,
    textSourceRuntime,
    textSourceTestBridge
  } = options;
  const issueTrustedOperationCapability = options.trustedOperationAuthority.issue;
  const isTrustedOperationCapability = options.trustedOperationAuthority.isValid;
  const consumeTrustedOperationCapability = options.trustedOperationAuthority.consume;
  let activeCaptionLookupOperation = null;
  let suppressedCaptionLookupClick = null;
  let committedCaptionLookupClickSuppression = null;
  let captionLookupSelectionIndex = 0;
  let captionLookupOperationIndex = 0;
  let captionLookupAttemptIndex = 0;
  let captionLookupButtonIndex = 0;
  const captionLookupSnapshotByHandle = new WeakMap();
  const lookupButtonMetadata = new WeakMap();
  const lookupAttemptByPointerId = new Map();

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
        languageContext: languageForHandle(handle),
        completeTokens: handle.completeTokens,
        wordId: handle.wordId ?? "",
        canonical: normalize(handle.canonical),
        matchedText: String(handle.matchedText ?? ""),
        matchKind: handle.matchKind ?? "word",
        contextText: String(handle.contextText ?? "").slice(0, 280),
        accountContext: String(options.accountContextForCaption?.(handle) ?? "").slice(0, 280)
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
      languageContext: operation.payload.languageContext,
      completeTokens: operation.payload.completeTokens,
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
      operationId: activeCaptionLookupOperation &&
        activeCaptionLookupOperation.attemptId === attempt?.id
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

  function releaseCaptionLookupPlaybackIntent(operation, reason, immediate = false) {
    if (!operation || operation.playbackIntentState === "RELEASED") {
      return;
    }
    textSourceRuntime?.releaseLookupPlaybackIntent?.(
      operation.id,
      operation.stableMediaKey,
      reason,
      immediate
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
      options.getActiveLookupTrigger() !== actions ||
      options.getActiveLookupSelectionSnapshot() !== selection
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
    releaseCaptionLookupPlaybackIntent(operation, reason, options.immediatePlayback === true);
    if (activeCaptionLookupOperation === operation) {
      activeCaptionLookupOperation = null;
    }
    recordCaptionLookupOperationEvent(options.closed === true ? "close" : "cancel", operation, {
      reason
    });
    if (
      options.restoreToolbarHold !== false &&
      options.getActiveLookupTrigger()?.isConnected &&
      interactionHandleIsCurrent(options.getActiveLookupHandle())
    ) {
      holdCaptionInteraction(options.getActiveLookupHandle(), "toolbar-focus", true);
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

  function finishCaptionLookupOperation(operation, reason, finishOptions = {}) {
    if (!operation || operation.intentState === "TERMINAL") {
      return;
    }
    const visualHandle = operation.visualHandle;
    options.releaseSelectedCaptionHandle(visualHandle);
    cancelCaptionLookupOperation(operation, reason, {
      closed: true,
      restoreToolbarHold: false,
      immediatePlayback: finishOptions.immediatePlayback === true
    });
    disposeEphemeralHandle(visualHandle, reason);
  }

  function bindSelectionSnapshot(handle, snapshot) {
    if (handle && snapshot) {
      captionLookupSnapshotByHandle.set(handle, snapshot);
    }
  }

  function selectionSnapshotForHandle(handle) {
    return captionLookupSnapshotByHandle.get(handle) ?? null;
  }

  function registerLookupButton(button, details) {
    const record = {
      button,
      actions: details.actions,
      buttonId: `caption-lookup-button:${++captionLookupButtonIndex}`,
      selectionSnapshot: details.selectionSnapshot
    };
    lookupButtonMetadata.set(button, record);
    return record;
  }

  return Object.freeze({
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
    trackCaptionLookupPointerMotion,
    get activeOperation() { return activeCaptionLookupOperation; }
  });
}
