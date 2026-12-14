import { extensionI18n } from "../../i18n.js";
import { normalizeYouTubeCaptionHistoryCount } from "../../../../../packages/extension-config/src/index.js";

const t = (key, values) => extensionI18n.t(key, values);
import { canonicalizeText, tokenize } from "@lumoralingo/language-core";
const DEFAULT_CONTEXT_LIMIT = 280;
const DEFAULT_HIDE_DELAY_MS = 180;

export function normalizeCaptionHistoryText(value, maximumCodePoints = 500) {
  const normalized = String(value ?? "")
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join("\n");
  return Array.from(normalized).slice(0, maximumCodePoints).join("");
}

export function resolveCaptionHistoryTransition(currentValue, nextValue, options = {}) {
  const currentText = normalizeCaptionHistoryText(currentValue);
  const nextText = normalizeCaptionHistoryText(nextValue);
  if (!currentText || !nextText || currentText === nextText) {
    return Object.freeze({ kind: "unchanged", retiredText: "" });
  }
  if (options.rollup !== true) {
    return Object.freeze({ kind: "advanced", retiredText: currentText });
  }

  const currentSurface = flattenCaptionHistoryText(currentText);
  const nextSurface = flattenCaptionHistoryText(nextText);
  if (
    currentSurface === nextSurface ||
    captionTextContinues(currentSurface, nextSurface) ||
    captionTextContinues(nextSurface, currentSurface)
  ) {
    return Object.freeze({ kind: "continued", retiredText: "" });
  }

  const currentLines = currentText.split("\n");
  const nextLines = nextText.split("\n");
  const overlap = captionRollupLineOverlap(currentLines, nextLines);
  if (overlap > 0) {
    const retiredText = currentLines.slice(0, currentLines.length - overlap).join("\n");
    return retiredText
      ? Object.freeze({ kind: "advanced", retiredText })
      : Object.freeze({ kind: "continued", retiredText: "" });
  }
  return Object.freeze({ kind: "advanced", retiredText: currentText });
}

export function mergeCaptionHistoryContext(values, maximumCodePoints = DEFAULT_CONTEXT_LIMIT) {
  const parts = Array.from(values ?? [], (value) => normalizeCaptionHistoryText(value))
    .filter(Boolean);
  let merged = "";
  for (const part of parts) {
    if (!merged) {
      merged = part;
      continue;
    }
    if (part === merged || merged.endsWith(part)) {
      continue;
    }
    if (part.startsWith(merged)) {
      merged = part;
      continue;
    }
    const previousLines = merged.split("\n");
    const nextLines = part.split("\n");
    let overlap = 0;
    for (let size = Math.min(previousLines.length, nextLines.length); size > 0; size -= 1) {
      if (
        previousLines.slice(previousLines.length - size).join("\n") ===
        nextLines.slice(0, size).join("\n")
      ) {
        overlap = size;
        break;
      }
    }
    merged = [...previousLines, ...nextLines.slice(overlap)].join("\n");
  }
  return Array.from(merged).slice(0, maximumCodePoints).join("");
}

export function buildCaptionHistoryInteractions(value, highlightedMatches = []) {
  const text = String(value ?? "");
  const candidates = Array.from(highlightedMatches ?? [], (match) => {
    const start = Number(match?.start);
    const end = Number(match?.end);
    const surface = text.slice(start, end);
    const canonical = normalizeHistoryCanonical(match?.canonical ?? surface);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length ||
      !surface ||
      (match?.text != null && String(match.text) !== surface) ||
      !canonical
    ) {
      return null;
    }
    return {
      start,
      end,
      text: surface,
      wordId: String(match?.wordId ?? `caption-history-highlight:${canonical}`),
      canonical,
      kind: match?.kind === "phrase" ? "phrase" : "word",
      highlighted: true
    };
  }).filter(Boolean).sort((left, right) => left.start - right.start || right.end - left.end);

  const highlights = [];
  let occupiedUntil = 0;
  for (const candidate of candidates) {
    if (candidate.start < occupiedUntil) {
      continue;
    }
    highlights.push(Object.freeze(candidate));
    occupiedUntil = candidate.end;
  }

  const interactions = [...highlights];
  for (const match of tokenize(text)) {
    const { start, end } = match;
    if (highlights.some((highlight) => start < highlight.end && end > highlight.start)) {
      continue;
    }
    const canonical = match.canonicalText;
    if (!canonical) {
      continue;
    }
    interactions.push(Object.freeze({
      start,
      end,
      text: match.text,
      wordId: `caption-token:${canonical}`,
      canonical,
      kind: "word",
      highlighted: false
    }));
  }

  return Object.freeze(
    interactions.sort((left, right) => left.start - right.start || right.end - left.end)
  );
}

export function createCaptionHistoryWindow(options) {
  const document = options.document;
  const window = options.window ?? document.defaultView;
  if (!window) {
    throw new Error("Caption history requires a Window");
  }
  const contextLimit = Number.isSafeInteger(options.contextLimit) && options.contextLimit > 0
    ? options.contextLimit
    : DEFAULT_CONTEXT_LIMIT;
  const hideDelayMs = Number.isFinite(options.hideDelayMs) && options.hideDelayMs >= 0
    ? options.hideDelayMs
    : DEFAULT_HIDE_DELAY_MS;

  let previousCaptionCount = normalizeYouTubeCaptionHistoryCount(options.previousCaptionCount);
  let portal = null;
  let panel = null;
  let label = null;
  let lines = null;
  let current = null;
  let previousEntries = [];
  let mediaKey = "";
  let frameAvailable = false;
  let visible = false;
  let disposed = false;
  let entryOrdinal = 0;
  let renderOrdinal = 0;
  let renderedEntryId = null;
  let renderedInteractionSignature = "";
  let anchorRect = null;
  let playerRect = null;
  let hideTimer = 0;
  let handleReleases = [];

  function acceptFrame(input) {
    if (disposed) {
      return snapshot();
    }
    const text = normalizeCaptionHistoryText(input?.text);
    const nextMediaKey = String(input?.mediaKey ?? "");
    if (!text || !nextMediaKey || !input?.token) {
      return snapshot();
    }
    if (mediaKey && (mediaKey !== nextMediaKey || current?.trackId !== input.trackId ||
        current?.languageContext?.contentLanguage !== input.languageContext?.contentLanguage)) {
      clearEntries();
    }
    mediaKey = nextMediaKey;
    const geometry = normalizedGeometry(input);
    if (geometry.anchorRect) {
      anchorRect = geometry.anchorRect;
    }
    if (geometry.playerRect) {
      playerRect = geometry.playerRect;
    }
    const rollup = input?.rollup === true;
    const transition = current
      ? resolveCaptionHistoryTransition(current.text, text, {
          rollup: current.rollup || rollup
        })
      : null;
    if (current && transition?.kind !== "advanced") {
      current = Object.freeze({
        ...current,
        text, languageContext: input.languageContext,
        rollup: current.rollup || rollup,
        token: Object.freeze({ ...input.token }),
        anchorRect: geometry.anchorRect ?? current.anchorRect,
        playerRect: geometry.playerRect ?? current.playerRect
      });
    } else {
      if (current && transition?.retiredText) {
        const retiredEntry = transition.retiredText === current.text
          ? current
          : Object.freeze({
              ...current,
              id: `caption-history-entry:${++entryOrdinal}`,
              text: transition.retiredText
            });
        previousEntries = previousCaptionCount > 0
          ? [...previousEntries, retiredEntry].slice(-previousCaptionCount)
          : [];
      }
      current = Object.freeze({
        id: `caption-history-entry:${++entryOrdinal}`,
        text, languageContext: input.languageContext,
        mediaKey, trackId: input.trackId,
        rollup,
        token: Object.freeze({ ...input.token }),
        anchorRect: geometry.anchorRect,
        playerRect: geometry.playerRect
      });
    }
    frameAvailable = true;
    if (visible) {
      render();
    }
    return snapshot();
  }

  function markFrameUnavailable(input = {}) {
    if (disposed) {
      return snapshot();
    }
    frameAvailable = false;
    const geometry = normalizedGeometry(input);
    if (geometry.anchorRect) {
      anchorRect = geometry.anchorRect;
    }
    if (geometry.playerRect) {
      playerRect = geometry.playerRect;
    }
    if (visible) {
      render();
    }
    return snapshot();
  }

  function updateGeometry(input = {}) {
    if (disposed) {
      return;
    }
    const geometry = normalizedGeometry(input);
    if (geometry.anchorRect) {
      anchorRect = geometry.anchorRect;
    }
    if (geometry.playerRect) {
      playerRect = geometry.playerRect;
    }
    if (visible) {
      positionPanel();
    }
  }

  function setPreviousCaptionCount(value) {
    const next = normalizeYouTubeCaptionHistoryCount(value);
    if (disposed || previousCaptionCount === next) {
      return;
    }
    previousCaptionCount = next;
    previousEntries = next > 0 ? previousEntries.slice(-next) : [];
    if (next === 0) {
      hide();
    } else if (visible) {
      render();
    }
    refreshHandleContexts();
  }

  function refreshLocale() {
    if (!disposed && visible) {
      renderedEntryId = null;
      render();
    }
  }

  function setPortal(nextPortal) {
    if (disposed || portal === nextPortal) {
      return;
    }
    portal = nextPortal ?? null;
    if (panel?.isConnected) {
      panel.remove();
    }
    releaseHandles();
    renderedEntryId = null;
    renderedInteractionSignature = "";
    if (visible) {
      render();
    }
  }

  function show() {
    if (disposed || !displayEntry() || !portal?.root?.isConnected) {
      return false;
    }
    cancelScheduledHide();
    visible = true;
    render();
    return Boolean(panel?.isConnected);
  }

  function hide() {
    cancelScheduledHide();
    visible = false;
    renderedEntryId = null;
    renderedInteractionSignature = "";
    releaseHandles();
    if (panel) {
      panel.style.setProperty("display", "none", "important");
    }
  }

  function scheduleHide(shouldKeepVisible) {
    if (!visible || hideTimer) {
      return;
    }
    hideTimer = window.setTimeout(() => {
      hideTimer = 0;
      if (typeof shouldKeepVisible === "function" && shouldKeepVisible()) {
        return;
      }
      hide();
    }, hideDelayMs);
  }

  function cancelScheduledHide() {
    if (!hideTimer) {
      return;
    }
    window.clearTimeout(hideTimer);
    hideTimer = 0;
  }

  function reset() {
    clearEntries();
    hide();
  }

  function dispose() {
    if (disposed) {
      return;
    }
    reset();
    disposed = true;
    panel?.remove();
    panel = null;
    label = null;
    lines = null;
    portal = null;
  }

  function contextText() {
    return mergeCaptionHistoryContext(
      [...previousEntries.map((entry) => entry.text), current?.text],
      contextLimit
    );
  }

  function canRevealAt(point, horizontalPadding = 14, verticalPadding = 10) {
    const entry = displayEntry();
    const rect = anchorRect ?? entry?.anchorRect ?? null;
    return Boolean(
      entry &&
      rect &&
      Number.isFinite(point?.x) &&
      Number.isFinite(point?.y) &&
      point.x >= rect.left - horizontalPadding &&
      point.x <= rect.right + horizontalPadding &&
      point.y >= rect.top - verticalPadding &&
      point.y <= rect.bottom + verticalPadding
    );
  }

  function containsNode(node) {
    try {
      return Boolean(panel && node && (panel === node || panel.contains(node)));
    } catch {
      return false;
    }
  }

  function snapshot() {
    return Object.freeze({
      retainedSentenceCount: previousEntries.length,
      visible,
      frameAvailable,
      displayText: displayEntries().map((entry) => entry.text).join("\n"),
      contextText: contextText(),
      wordHandleCount: handleReleases.length
    });
  }

  function displayEntries() {
    if (previousCaptionCount === 0) {
      return [];
    }
    return frameAvailable
      ? previousEntries
      : [...previousEntries, current].filter(Boolean).slice(-previousCaptionCount);
  }

  function displayEntry() {
    return displayEntries().at(-1) ?? null;
  }

  function clearEntries() {
    current = null;
    previousEntries = [];
    mediaKey = "";
    frameAvailable = false;
    anchorRect = null;
    playerRect = null;
    renderedEntryId = null;
    renderedInteractionSignature = "";
    releaseHandles();
  }

  function render() {
    const entry = displayEntry();
    if (!visible || !entry || !portal?.root?.isConnected) {
      if (panel) {
        panel.style.setProperty("display", "none", "important");
      }
      releaseHandles();
      renderedEntryId = null;
      renderedInteractionSignature = "";
      return;
    }
    ensurePanel();
    ensurePanelMounted();
    panel.style.setProperty("display", "block", "important");
    panel.dataset.owhCaptionHistoryState = frameAvailable ? "previous" : "retained";
    panel.setAttribute("dir", extensionI18n.direction);
    panel.setAttribute(
      "aria-label",
      t(frameAvailable ? "captionHistory.previousCaption" : "captionHistory.lastCaption")
    );
    label.textContent = t(frameAvailable ? "captionHistory.previous" : "captionHistory.last");
    const entries = displayEntries();
    const entryId = JSON.stringify(entries.map((item) => [item.id, item.text]));
    const interactionsByEntry = entries.map((item) => resolveInteractions(item.text, item.languageContext));
    const interactionSignature = JSON.stringify(interactionsByEntry.map((interactions) =>
      interactions.map((interaction) => [
        interaction.start,
        interaction.end,
        interaction.wordId,
        interaction.canonical,
        interaction.kind,
        interaction.highlighted
      ])
    ));
    if (
      renderedEntryId !== entryId ||
      renderedInteractionSignature !== interactionSignature
    ) {
      renderEntries(entries, interactionsByEntry, entryId, interactionSignature);
    } else {
      refreshHandleContexts();
    }
    positionPanel();
  }

  function resolveInteractions(text, languageContext) {
    let matches = [];
    try {
      matches = languageContext?.learningLanguage === null ? [] : options.resolveMatches?.(text) ?? [];
    } catch {
      // A matcher refresh must not make the retained caption unavailable.
    }
    return buildCaptionHistoryInteractions(text, matches);
  }

  function ensurePanel() {
    if (panel) {
      return;
    }
    panel = document.createElement("section");
    panel.setAttribute("data-owh-caption-history-window", "");
    panel.setAttribute("data-owh-caption-portal-child", "history");
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-live", "off");
    setImportantStyles(panel, {
      all: "initial",
      display: "none",
      position: "absolute",
      margin: "0",
      padding: "8px 12px 9px",
      border: "1px solid rgba(255, 255, 255, 0.14)",
      "border-radius": "10px",
      background: "rgba(8, 8, 8, 0.82)",
      "box-shadow": "0 8px 26px rgba(0, 0, 0, 0.38)",
      "backdrop-filter": "blur(8px)",
      "-webkit-backdrop-filter": "blur(8px)",
      color: "rgba(255, 255, 255, 0.68)",
      "font-family": "Arial, Helvetica, sans-serif",
      "font-size": "clamp(14px, 1.65vw, 20px)",
      "font-weight": "500",
      "line-height": "1.35",
      "letter-spacing": "0",
      "text-align": "center",
      "text-shadow": "0 1px 2px rgba(0, 0, 0, 0.9)",
      "white-space": "pre-wrap",
      "overflow-wrap": "anywhere",
      "pointer-events": "auto",
      "z-index": "3",
      opacity: "1",
      visibility: "visible",
      "box-sizing": "border-box"
    });

    label = document.createElement("span");
    label.setAttribute("data-owh-caption-history-label", "");
    label.setAttribute("aria-hidden", "true");
    label.textContent = t("captionHistory.previous");
    setImportantStyles(label, {
      all: "initial",
      display: "block",
      margin: "0 0 3px",
      color: "rgba(255, 255, 255, 0.42)",
      "font-family": "Arial, Helvetica, sans-serif",
      "font-size": "9px",
      "font-weight": "700",
      "line-height": "1.2",
      "letter-spacing": "0.12em",
      "text-align": "center",
      "text-transform": "uppercase",
      "pointer-events": "none"
    });

    lines = document.createElement("div");
    setImportantStyles(lines, {
      all: "unset",
      display: "block",
      "pointer-events": "none"
    });
    panel.append(label, lines);
  }

  function ensurePanelMounted() {
    if (!panel || !portal?.root?.isConnected || panel.parentNode === portal.root) {
      return;
    }
    panel.remove();
    if (typeof portal.mountOverlay === "function") {
      portal.mountOverlay(panel);
    } else {
      portal.root.append(panel);
    }
  }

  function renderEntries(entries, interactionsByEntry, entryId, interactionSignature) {
    releaseHandles();
    renderedEntryId = entryId;
    renderedInteractionSignature = interactionSignature;
    const generation = ++renderOrdinal;
    const fragment = document.createDocumentFragment();
    for (const [index, entry] of entries.entries()) {
      fragment.append(renderEntry(entry, interactionsByEntry[index], generation, index));
    }
    lines.replaceChildren(fragment);
  }

  function renderEntry(entry, interactions, generation, index) {
    const line = document.createElement("div");
    line.setAttribute("data-owh-caption-history-line", "");
    setImportantStyles(line, {
      all: "initial",
      display: "block",
      margin: index > 0 ? "4px 0 0" : "0",
      padding: "0",
      color: "rgba(255, 255, 255, 0.68)",
      "font-family": "Arial, Helvetica, sans-serif",
      "font-size": "inherit",
      "font-weight": "500",
      "line-height": "1.35",
      "letter-spacing": "0",
      "text-align": "center",
      "text-shadow": "0 1px 2px rgba(0, 0, 0, 0.9)",
      "white-space": "pre-wrap",
      "overflow-wrap": "anywhere",
      "pointer-events": "none"
    });
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (const [wordIndex, interaction] of interactions.entries()) {
      if (interaction.start > offset) {
        fragment.append(document.createTextNode(entry.text.slice(offset, interaction.start)));
      }
      const word = interaction.text.replace(/\s+/gu, " ").trim();
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = interaction.text;
      button.setAttribute("data-owh-caption-history-word", "");
      button.setAttribute(
        "data-owh-interaction-target",
        interaction.highlighted ? "caption-history-highlight" : "caption-history-word"
      );
      button.setAttribute(
        "data-owh-caption-history-highlighted",
        String(interaction.highlighted)
      );
      button.setAttribute(
        "aria-label",
        t("captionHistory.lookUpPrevious", { term: word })
      );
      // Native title tooltips overlap Word Wise; the aria-label describes lookup.
      button.tabIndex = 0;
      applyHistoryWordStyle(button, false, false, interaction.highlighted);
      button.addEventListener("pointerenter", () =>
        applyHistoryWordStyle(button, true, false, interaction.highlighted)
      );
      button.addEventListener("pointerleave", () =>
        applyHistoryWordStyle(button, false, false, interaction.highlighted)
      );
      button.addEventListener("focus", () =>
        applyHistoryWordStyle(button, true, true, interaction.highlighted)
      );
      button.addEventListener("blur", () =>
        applyHistoryWordStyle(button, false, false, interaction.highlighted)
      );
      fragment.append(button);
      const isActive = () => Boolean(
        visible &&
        generation === renderOrdinal &&
        button.isConnected
      );
      const release = options.createWordHandle?.({
        button,
        word,
        wordIndex,
        highlighted: interaction.highlighted,
        match: interaction,
        entry,
        contextText: contextText(),
        renderGeneration: generation,
        isActive
      });
      if (typeof release === "function") {
        handleReleases.push(release);
      }
      offset = interaction.end;
    }
    if (offset < entry.text.length) {
      fragment.append(document.createTextNode(entry.text.slice(offset)));
    }
    line.replaceChildren(fragment);
    return line;
  }

  function refreshHandleContexts() {
    options.onContextChange?.(contextText());
  }

  function releaseHandles() {
    renderOrdinal += 1;
    for (const release of handleReleases.splice(0)) {
      try {
        release();
      } catch {
        // Registry teardown must not strand the retained-caption panel.
      }
    }
  }

  function positionPanel() {
    if (!panel?.isConnected || panel.style.display === "none") {
      return;
    }
    const entry = displayEntry();
    const viewportAnchor = anchorRect ?? entry?.anchorRect ?? null;
    if (!viewportAnchor) {
      return;
    }
    const viewportPlayer = playerRect ?? entry?.playerRect ?? null;
    const localAnchor = localBounds(viewportAnchor);
    const localPlayer = localBounds(viewportPlayer) ?? {
      left: 8,
      top: 8,
      right: Math.max(8, window.innerWidth - 8),
      bottom: Math.max(8, window.innerHeight - 8)
    };
    if (!localAnchor) {
      return;
    }
    const maximumWidth = Math.max(220, Math.min(720, localPlayer.right - localPlayer.left - 24));
    panel.style.setProperty("max-width", `${maximumWidth}px`, "important");
    const width = Math.min(maximumWidth, panel.offsetWidth || panel.getBoundingClientRect().width || maximumWidth);
    const height = panel.offsetHeight || panel.getBoundingClientRect().height || 48;
    const center = (localPlayer.left + localPlayer.right) / 2;
    const minimumLeft = localPlayer.left + 12;
    const maximumLeft = Math.max(minimumLeft, localPlayer.right - width - 12);
    const left = clamp(center - width / 2, minimumLeft, maximumLeft);
    let top = localAnchor.top - height - 10;
    if (top < localPlayer.top + 12) {
      top = localAnchor.bottom + 10;
    }
    top = clamp(top, localPlayer.top + 12, Math.max(localPlayer.top + 12, localPlayer.bottom - height - 12));
    panel.style.setProperty("left", `${left}px`, "important");
    panel.style.setProperty("top", `${top}px`, "important");
  }

  function localBounds(rect) {
    if (!rect) {
      return null;
    }
    try {
      const quad = portal?.viewportToLocal?.(rect);
      if (!quad) {
        return null;
      }
      const xs = [quad.p1.x, quad.p2.x, quad.p3.x, quad.p4.x];
      const ys = [quad.p1.y, quad.p2.y, quad.p3.y, quad.p4.y];
      if (![...xs, ...ys].every(Number.isFinite)) {
        return null;
      }
      return {
        left: Math.min(...xs),
        top: Math.min(...ys),
        right: Math.max(...xs),
        bottom: Math.max(...ys)
      };
    } catch {
      return null;
    }
  }

  function normalizedGeometry(input) {
    return {
      anchorRect: freezeRect(input?.anchorRect),
      playerRect: freezeRect(input?.playerRect)
    };
  }

  return Object.freeze({
    acceptFrame,
    canRevealAt,
    cancelScheduledHide,
    containsNode,
    contextText,
    dispose,
    hide,
    markFrameUnavailable,
    refreshLocale,
    reset,
    scheduleHide,
    setPortal,
    setPreviousCaptionCount,
    show,
    snapshot,
    updateGeometry,
    get isVisible() {
      return visible;
    }
  });
}

function applyHistoryWordStyle(button, active, focused = false, highlighted = false) {
  setImportantStyles(button, {
    all: "unset",
    display: "inline",
    margin: "0",
    padding: "1px 1px",
    border: "0",
    "border-radius": "4px",
    background: active
      ? highlighted ? "rgba(250, 204, 21, 0.14)" : "rgba(255, 255, 255, 0.14)"
      : "transparent",
    color: highlighted
      ? active ? "rgba(254, 240, 138, 0.96)" : "rgba(253, 224, 71, 0.78)"
      : active ? "rgba(255, 255, 255, 0.94)" : "inherit",
    "font-family": "inherit",
    "font-size": "inherit",
    "font-weight": highlighted ? "600" : "inherit",
    "line-height": "inherit",
    "letter-spacing": "inherit",
    "text-align": "inherit",
    "text-shadow": highlighted
      ? "0 1px 2px rgba(0, 0, 0, 0.9), 0 0 5px rgba(250, 204, 21, 0.32)"
      : "inherit",
    "text-decoration": highlighted || active ? "underline" : "none",
    "text-decoration-color": highlighted ? "rgba(250, 204, 21, 0.72)" : "currentcolor",
    "text-decoration-thickness": highlighted ? "2px" : "1px",
    "text-underline-offset": "2px",
    cursor: "pointer",
    "pointer-events": "auto",
    "user-select": "none",
    "-webkit-user-select": "none",
    outline: focused ? "2px solid rgba(62, 166, 255, 0.95)" : "none",
    "outline-offset": "2px",
    "box-shadow": "none",
    opacity: "1",
    visibility: "visible"
  });
}

function flattenCaptionHistoryText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function captionTextContinues(prefix, value) {
  return Boolean(prefix && value && value.startsWith(prefix));
}

function captionRollupLineOverlap(currentLines, nextLines) {
  for (let size = Math.min(currentLines.length, nextLines.length); size > 0; size -= 1) {
    const currentStart = currentLines.length - size;
    const matches = nextLines.slice(0, size).every((nextLine, index) => {
      const currentLine = currentLines[currentStart + index];
      return captionTextContinues(currentLine, nextLine) || captionTextContinues(nextLine, currentLine);
    });
    if (matches) {
      return size;
    }
  }
  return 0;
}

function normalizeHistoryCanonical(value) {
  return canonicalizeText(String(value ?? ""));
}

function setImportantStyles(element, styles) {
  for (const [property, value] of Object.entries(styles)) {
    element.style.setProperty(property, value, "important");
  }
}

function freezeRect(rect) {
  if (!rect) {
    return null;
  }
  const left = Number(rect.left);
  const top = Number(rect.top);
  const right = Number(rect.right);
  const bottom = Number(rect.bottom);
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    return null;
  }
  return Object.freeze({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top
  });
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}
