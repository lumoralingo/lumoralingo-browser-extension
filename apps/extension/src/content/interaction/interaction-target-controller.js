import { resolveLanguageContext } from "@lumoralingo/language-core";
import { completeTokenBoundaries, languageAtNode, languageForHandle, languageForRange, lexicalSelection } from "../language-context.js";
import { captureClientRectAnchor, resolveClientRectAnchor } from "./selection-anchor.js";
import {
  hasQuickAddModifier,
  isQuickAddDrag,
  quickAddPressFromEvent
} from "./quick-add-gesture.js";
import { targetTokensEqual } from "../lookup/lookup-transport.js";

export function createInteractionTargetController(options) {
  const state = options.state;
  const {
    captionHistory,
    captionLookup,
    core: CORE,
    fallbackFindTextMatches,
    isValidPhraseSurface,
    scanGuard,
    textSourceRuntime,
    wordbook
  } = options;
  const HIGHLIGHT_CLASS = options.highlightClass;
  const captionHistoryHandles = new Set();
  const { legacyHandleByElement, legacyHandleUnregister } = options;
  const {
    cancelArmedCaptionLookupOperation,
    captureCaptionLookupMediaIdentity,
    frozenRect
  } = captionLookup;
  const {
    disposeEphemeralHandle,
    holdCaptionInteraction,
    releaseAllCaptionInteractionHolds
  } = options.captionInteraction;
  const isTrustedOperationCapability = options.trustedOperationAuthority.isValid;
  const { legacyScanDecision, shouldSkipNode } = options.highlighter;
  const {
    closeLookupTrigger,
    closePopup,
    isFinitePoint,
    isLookupSelectionText,
    isSingleToken,
    nearestSentence,
    normalize,
    normalizeSelectedText,
    positionPopup,
    quickAddLearning,
    rangeFromPoint,
    rectForSelectionRange,
    scheduleSelectionLookupTrigger,
    showLookupTrigger,
    showPopup,
    syncCaptionTargetVisual,
    textContextForNode,
    textContextForSelection,
    tokenAtOffset
  } = options.actions;
  let doubleClickInstalled = false;
  let popupDismissInstalled = false;
  let nativeCaptionHoverHandle = null;
  let quickAddPress = null;
  let quickAddDragReleased = false;
  let quickAddLookupSuppressedUntil = 0;
  function registerLegacyHighlightTarget(element) {
    if (!(element instanceof HTMLElement) || legacyHandleByElement.has(element)) {
      return legacyHandleByElement.get(element) ?? null;
    }
    const occurrenceId = element.dataset.owhOccurrence || `legacy-${++state.interactionIndex}`;
    let disposed = false;
    const handle = {
      languageContext: languageAtNode(element),
      targetKind: "element",
      token: Object.freeze({
        source: "legacy-dom",
        interactionId: `legacy:${occurrenceId}`,
        matchId: occurrenceId
      }),
      get wordId() {
        return element.dataset.owhWordId ?? "";
      },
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
      const activeCaptionHandle = [state.activeLookupHandle, state.activePopupHandle].find(isCaptionHandle);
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
    for (const handle of state.currentCaptionHandles) {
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
    const units = frame.matchUnits ?? [];
    const first = units[0];
    const languageContext = units.some((unit) => unit.contentLanguage !== first?.contentLanguage)
      ? { learningLanguage: null, contentLanguage: "und" }
      : { ...resolveLanguageContext({ contentLanguage: first?.contentLanguage }), contentRevision: first?.contentRevision };
    captionHistory.acceptFrame({
      text: frame.contextText, languageContext,
      mediaKey: mediaIdentity.stableMediaKey.key,
      trackId: first?.trackId,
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

  function captionHistoryGeometry(frame = state.currentCaptionFrame) {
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
    if (state.currentCaptionFrame) {
      captionHistory.updateGeometry(captionHistoryGeometry(state.currentCaptionFrame));
    }
  }

  function captionLookupContextText(fallback = "") {
    return String(captionHistory.contextText() || fallback).slice(0, 280);
  }

  function refreshCaptionLookupContexts(context = captionLookupContextText(state.currentCaptionFrame?.contextText)) {
    for (const handle of [
      ...state.currentCaptionHandles,
      ...captionHistoryHandles,
      nativeCaptionHoverHandle,
      state.captionClickSelectionHandle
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
      [state.pointerCaptionHandle, state.activeLookupHandle, state.activePopupHandle, state.captionClickSelectionHandle]
        .some((handle) => isCaptionHistoryHandle(handle)) ||
      (
        captionLookup.activeOperation?.retainedCaptionOrigin === true &&
        captionLookup.activeOperation.intentState !== "TERMINAL"
      ) ||
      isCaptionHandle(state.pointerCaptionHandle) ||
      state.pointerCaptionBlock ||
      captionHistory.canRevealAt(state.lastTrustedPointer)
    );
  }

  function isCaptionHistoryHandle(handle) {
    return isCaptionHandle(handle) && handle.captionHistory === true;
  }

  function resolveCaptionHistoryMatches(text) {
    try {
      return CORE?.findTextMatches
        ? CORE.findTextMatches(text, wordbook.highlightMatcher)
        : fallbackFindTextMatches(text, wordbook.highlightMatcher);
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
      languageContext: entry.languageContext,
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
      captionHistoryEntryText: entry.text,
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
        options.onCaptionHistoryHandleDisposed?.(handle);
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
    options.onCaptionHistoryHandleRegistered?.(handle);
    const unregister = textSourceRuntime?.targets?.register?.(handle) ?? null;
    return () => {
      captionHistoryHandles.delete(handle);
      unregister?.();
      handle.dispose();
    };
  }

  function releaseCaptionHistoryHandleInteraction(handle) {
    const wasPointerTarget = sameInteractionHandle(state.pointerCaptionHandle, handle);
    if (wasPointerTarget) {
      state.pointerCaptionHandle = null;
      state.stationaryCaptionExit = null;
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
    if (!textSourceRuntime?.snapshot?.effectiveSourceDesired || !state.currentCaptionFrame) {
      return null;
    }
    const point = { x: event.clientX, y: event.clientY };
    const captionWindow = path.reduce((found, node) => {
      if (found || !(node instanceof Element)) {
        return found;
      }
      return node.matches(".caption-window") ? node : node.closest(".caption-window");
    }, null) ?? Array.from(state.currentCaptionFrame.surface?.captionRoots ?? []).find((root) => {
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
        pointInsideRect(point, rect)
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
      // Caret hit testing returns the nearest text even in empty caption space.
      // Only arm hover intent when the pointer actually intersects the word.
      if (!Array.from(range.getClientRects()).some((rect) => pointInsideRect(point, rect))) {
        return null;
      }
    } catch {
      return null;
    }
    const previous = nativeCaptionHoverHandle;
    const handle = createRangeLookupTarget(range, token.text, "word", {
      anchorPoint: point,
      contextText: captionLookupContextText(
        state.currentCaptionFrame?.contextText ?? captionWindow.textContent ?? token.text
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
      !state.currentCaptionFrame ||
      !rangeBoundaryBelongsToCaptionFrame(selection.getRangeAt(0), state.currentCaptionFrame)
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
    return Boolean(state.stationaryCaptionExit && pointerPositionChanged(state.stationaryCaptionExit.point, event));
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
    if (sameInteractionHandle(state.activePopupHandle, handle) && popup) {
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
      state.captionClickSelectionHandle?.isValid?.() &&
      handle !== state.captionClickSelectionHandle
    ) {
      syncCaptionTargetVisual();
      return;
    }
    showLookupTrigger(handle, pointer);
  }

  function installDoubleClickLookup() {
    if (doubleClickInstalled) {
      return;
    }
    doubleClickInstalled = true;
    document.addEventListener(
      "mousedown",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        quickAddPress = null;
        quickAddDragReleased = false;
        if (isLookupUiEvent(event) || eventTargetsNativeQuickAddControl(event)) {
          return;
        }
        quickAddPress = quickAddPressFromEvent(event);
      },
      true
    );

    document.addEventListener(
      "dblclick",
      (event) => {
        if (!event.isTrusted || event.button !== 0) {
          return;
        }
        window.clearTimeout(state.selectionLookupTimer);
        quickAddPress = null;
        if (isLookupUiEvent(event)) {
          return;
        }
        if (hasQuickAddModifier(event)) {
          quickAddLookupSuppressedUntil = performance.now() + 500;
          // The release can already have handled a drag, even if a dblclick follows it.
          if (quickAddDragReleased || eventTargetsNativeQuickAddControl(event)) {
            return;
          }
          // Resolve the rendered target before the browser's word selection:
          // double-clicking inside a highlighted phrase acts on the whole phrase.
          const highlighted = highlightTargetFromEvent(event);
          const target = highlighted ?? readLookupTarget(event);
          if (!target) {
            return;
          }
          // Mastered words have no highlight, so use the wordbook policy to recognize them.
          const action = target.getActionPolicy?.()?.allowMarkLearning
            ? "mark-learning"
            : highlighted && wordbook.containsCanonical(target.canonical)
              ? "mark-known"
              : "add-learning";
          // The target now owns its range. Clear the native selection before the wordbook rewrites the text.
          event.preventDefault();
          window.getSelection()?.removeAllRanges();
          closeLookupTrigger({ reason: "quick-add-double-click" });
          void quickAddLearning(target, event, { x: event.clientX, y: event.clientY }, action);
          return;
        }
        if (highlightTargetFromEvent(event)) {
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
        quickAddDragReleased = isQuickAddDrag(quickAddPress, event);
        quickAddPress = null;
        if (isLookupUiEvent(event)) {
          window.clearTimeout(state.selectionLookupTimer);
          return;
        }
        if (quickAddDragReleased) {
          const target = lookupTargetFromSelection({ x: event.clientX, y: event.clientY });
          if (target) {
            window.clearTimeout(state.selectionLookupTimer);
            quickAddLookupSuppressedUntil = performance.now() + 500;
            // The cloned range stays available while the wordbook rewrites the text.
            window.getSelection()?.removeAllRanges();
            closeLookupTrigger({ reason: "quick-add-drag-selection" });
            void quickAddLearning(target, event, { x: event.clientX, y: event.clientY });
            return;
          }
        }
        if (hasQuickAddModifier(event)) {
          window.clearTimeout(state.selectionLookupTimer);
          quickAddLookupSuppressedUntil = performance.now() + 500;
          return;
        }
        if (hasEligibleLookupSelection()) {
          scheduleSelectionLookupTrigger({ x: event.clientX, y: event.clientY });
          return;
        }
        if (highlightTargetFromEvent(event)) {
          window.clearTimeout(state.selectionLookupTimer);
          return;
        }
        scheduleSelectionLookupTrigger({ x: event.clientX, y: event.clientY });
      },
      true
    );

    document.addEventListener(
      "click",
      (event) => {
        if (!event.isTrusted || event.detail < 3 || hasQuickAddModifier(event)) {
          return;
        }
        if (isLookupUiEvent(event)) {
          window.clearTimeout(state.selectionLookupTimer);
          return;
        }
        // Some pages and Chromium builds finalize a triple-click selection only
        // after mouseup. Re-read it from the settled click event so a stale
        // double-click word trigger cannot mask the paragraph selection.
        scheduleSelectionLookupTrigger({ x: event.clientX, y: event.clientY });
      },
      true
    );

    document.addEventListener("keydown", dismissLookupOnEscape, true);

    document.addEventListener(
      "keyup",
      (event) => {
        if (!event.isTrusted) {
          return;
        }
        if (event.key === "Escape") {
          return;
        }
        if (
          (event.key === "Control" || event.key === "Meta") &&
          performance.now() < quickAddLookupSuppressedUntil
        ) {
          window.clearTimeout(state.selectionLookupTimer);
          return;
        }
        if (isLookupUiEvent(event)) {
          window.clearTimeout(state.selectionLookupTimer);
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

  function eventTargetsNativeQuickAddControl(event) {
    const path = event.composedPath?.() ?? [event.target].filter(Boolean);
    return path.some((node) => node instanceof Element &&
      // Highlights and the bundled guide's selectable spans are not website controls.
      // Still reject a real link/control anywhere above them.
      !(node.classList.contains(HIGHLIGHT_CLASS) && node.hasAttribute("data-owh-canonical")) &&
      !options.isGuidedSelectionTarget?.(node) &&
      node.matches(
        "a[href], button, input, textarea, select, option, [contenteditable]:not([contenteditable='false']), " +
        "[role='button'], [role='link'], [role='textbox']"
      ));
  }

  function dismissLookupOnEscape(event) {
    if (!event.isTrusted || event.key !== "Escape") {
      return;
    }
    window.clearTimeout(state.selectionLookupTimer);
    cancelArmedCaptionLookupOperation("user-escape");
    closeLookupTrigger({ reason: "user-escape" });
    closePopup({ reason: "user-escape", terminateOperation: true });
  }

  function installPopupDismissHandlers(guideInputSignal) {
    if (popupDismissInstalled) {
      return;
    }
    popupDismissInstalled = true;
    if (guideInputSignal) {
      const listenerOptions = { capture: true, signal: guideInputSignal };
      // Clicks in the guide outside the practice iframe do not reach this document.
      window.parent.addEventListener("pointerdown", (event) => {
        if (!event.isTrusted) {
          return;
        }
        window.clearTimeout(state.selectionLookupTimer);
        cancelArmedCaptionLookupOperation("user-outside-dismiss");
        closeLookupTrigger({ reason: "outside-pointerdown" });
        if (state.activePopupElement) {
          closePopup({
            resumePlaybackImmediately: true,
            reason: "user-outside-dismiss",
            terminateOperation: true
          });
        }
      }, listenerOptions);
      window.parent.addEventListener("keydown", dismissLookupOnEscape, listenerOptions);
    }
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
          window.clearTimeout(state.selectionLookupTimer);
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
            isCaptionHandle(state.activePopupHandle) ||
            captionLookup.activeOperation?.popup === popup
          ) &&
          textSourceRuntime?.snapshot?.playback?.owned
        );
        const consumePlayerToggle = extensionOwnsPause && isPlayerPlaybackToggleSurface(target);
        const resumeImmediately = extensionOwnsPause && (
          consumePlayerToggle || !scanGuard.player?.contains?.(target)
        );
        if (consumePlayerToggle) {
          state.suppressPlayerToggleUntil = performance.now() + 750;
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
          performance.now() >= state.suppressPlayerToggleUntil ||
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
      contextText: textContextForSelection(range, token.text, { includeAdjacentBlocks: false })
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
      contextText: textContextForSelection(range, text, { includeAdjacentBlocks: !isWord })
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
    const ordinal = ++state.interactionIndex;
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
      ? captureCaptionRangeLocator(ownedRange, state.currentCaptionFrame)
      : null;
    let disposed = false;
    let preferredRectAnchor = null;
    let highlightMutationAnchor = null;

    function ownedRangeMatchesText() {
      try {
        return rangeBoundaryIsConnected(ownedRange) &&
          normalizeSelectedText(ownedRange.toString()) === normalizedText;
      } catch {
        return false;
      }
    }

    function replaceOwnedRange(rebound) {
      const previousRange = ownedRange;
      ownedRange = rebound;
      try {
        previousRange.detach();
      } catch {
        // Range.detach is optional.
      }
    }

    function captureHighlightMutationAnchor() {
      if (!ownedRangeMatchesText()) {
        return null;
      }
      let root = ownedRange.commonAncestorContainer;
      if (root.nodeType === Node.TEXT_NODE) {
        root = root.parentNode;
      }
      while (root instanceof HTMLElement && root.classList.contains(HIGHLIGHT_CLASS)) {
        root = root.parentNode;
      }
      if (!(root instanceof Element || root instanceof ShadowRoot) || !root.isConnected) {
        return null;
      }
      const startPrefix = document.createRange();
      const endPrefix = document.createRange();
      try {
        startPrefix.selectNodeContents(root);
        startPrefix.setEnd(ownedRange.startContainer, ownedRange.startOffset);
        endPrefix.selectNodeContents(root);
        endPrefix.setEnd(ownedRange.endContainer, ownedRange.endOffset);
        return {
          root,
          startOffset: startPrefix.toString().length,
          endOffset: endPrefix.toString().length
        };
      } catch {
        return null;
      } finally {
        startPrefix.detach?.();
        endPrefix.detach?.();
      }
    }

    function textPointAtOffset(root, targetOffset) {
      if (!Number.isInteger(targetOffset) || targetOffset < 0) {
        return null;
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let consumed = 0;
      let lastText = null;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const length = text.nodeValue?.length ?? 0;
        if (targetOffset <= consumed + length) {
          return { node: text, offset: targetOffset - consumed };
        }
        consumed += length;
        lastText = text;
      }
      if (lastText && targetOffset === consumed) {
        return { node: lastText, offset: lastText.nodeValue?.length ?? 0 };
      }
      return null;
    }

    function rebindManualRangeAcrossHighlightMutation() {
      if (!highlightMutationAnchor?.root?.isConnected) {
        return false;
      }
      const start = textPointAtOffset(
        highlightMutationAnchor.root,
        highlightMutationAnchor.startOffset
      );
      const end = textPointAtOffset(
        highlightMutationAnchor.root,
        highlightMutationAnchor.endOffset
      );
      if (!start || !end) {
        return false;
      }
      const rebound = document.createRange();
      try {
        rebound.setStart(start.node, start.offset);
        rebound.setEnd(end.node, end.offset);
      } catch {
        rebound.detach?.();
        return false;
      }
      if (normalizeSelectedText(rebound.toString()) !== normalizedText) {
        rebound.detach?.();
        return false;
      }
      replaceOwnedRange(rebound);
      highlightMutationAnchor = captureHighlightMutationAnchor() ?? highlightMutationAnchor;
      return true;
    }

    function retainAcrossHighlightMutation() {
      if (disposed || token.source !== "manual-page") {
        return () => {};
      }
      const nextAnchor = captureHighlightMutationAnchor();
      if (!nextAnchor) {
        return () => {};
      }
      highlightMutationAnchor = nextAnchor;
      let retained = true;
      return () => {
        if (!retained) {
          return;
        }
        retained = false;
        ensureOwnedRangeCurrent();
        // Delayed matcher broadcasts may rewrite this selection after the add response returns,
        // so the last anchor remains available until the interaction handle is disposed.
      };
    }

    function ensureOwnedRangeCurrent() {
      if (disposed) {
        return false;
      }
      if (token.source !== "youtube-caption") {
        if (ownedRangeMatchesText()) {
          return true;
        }
        return token.source === "manual-page" &&
          Boolean(highlightMutationAnchor) &&
          rebindManualRangeAcrossHighlightMutation();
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
        state.currentCaptionFrame,
        normalizedText
      );
      if (!rebound) {
        return false;
      }
      replaceOwnedRange(rebound);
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
      languageContext: languageForRange(ownedRange, captionSession ? state.currentCaptionFrame : null),
      completeTokens: completeTokenBoundaries(ownedRange),
      targetKind: "range",
      token,
      canonical: normalize(normalizedText),
      matchedText: normalizedText,
      matchKind,
      contextText: captionSession
        ? captionLookupContextText(state.currentCaptionFrame?.contextText ?? normalizedText)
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
      retainAcrossHighlightMutation,
      isValid() {
        if (!ensureOwnedRangeCurrent() || !anchor.isValid()) {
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
        highlightMutationAnchor = null;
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
    const frame = state.currentCaptionFrame;
    if (!frame || !rangeBoundaryBelongsToCaptionFrame(range, frame)) {
      return null;
    }
    return activeCaptionSessionForFrame(frame);
  }

  function activeCaptionSessionForFrame(frame = state.currentCaptionFrame) {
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
    const activeHandle = state.currentCaptionHandles.find(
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
    const policy = runtimePolicy ?? wordbook.actionPolicy(handle?.canonical, origin);
    const { learningLanguage } = languageForHandle(handle);
    const selection = lexicalSelection(handle?.matchedText, learningLanguage);
    return !selection || handle?.completeTokens === false
      ? Object.freeze({ ...policy, allowAddLearning: false, allowMarkKnown: false, allowMarkLearning: false })
      : policy;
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

  return Object.freeze({
    acceptCaptionHistoryFrame,
    activeCaptionSessionForFrame,
    captionHandleAtPoint,
    captionHistoryGeometry,
    captionLookupContextText,
    createCaptionHistoryWordHandle,
    captionRangeBoundaryLocator,
    clearNativeCaptionSelection,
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
  });
}
