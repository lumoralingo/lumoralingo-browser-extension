export function createInteractionGeometry(options) {
  const state = options.state;
  const MAX_SELECTION_LOOKUP_CHARS = options.maxSelectionLookupChars;
  const SELECTION_LOOKUP_DEBOUNCE_MS = options.selectionLookupDebounceMs;
  const TOKEN_RE = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  const textSourceRuntime = options.textSourceRuntime;
  const popupAnchorRects = options.popupAnchorRects;
  const refreshPopupLiquidGlassFilter = options.refreshPopupLiquidGlassFilter;
  const { closeLookupTrigger, lookupTargetFromSelection, showLookupTrigger } = options.actions;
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
    const portal = captionPortalChild ? state.currentCaptionPortal : null;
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
    window.clearTimeout(state.selectionLookupTimer);
    state.selectionLookupTimer = window.setTimeout(() => {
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

  return Object.freeze({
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
  });
}
