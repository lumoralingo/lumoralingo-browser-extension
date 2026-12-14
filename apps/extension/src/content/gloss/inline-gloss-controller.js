import { canonicalizeText } from "@lumoralingo/language-core";
import { languageForHandle, lexicalSelection } from "../language-context.js";
import { layoutHoverGloss, layoutInlineGlossRow } from "./inline-gloss-layout.js";

const GLOSS_BATCH_SIZE = 8;
const GLOSS_REQUEST_DEBOUNCE_MS = 180;
const MODIFIER_DOUBLE_TAP_WINDOW_MS = 360;
const MODIFIER_TAP_MAX_MS = 260;
const MAX_GLOSS_REQUESTS_PER_PAGE = 50;
const MAX_VISIBLE_CAPTION_GLOSSES = 20;
const MAX_GLOSS_ATTEMPTS = 2;
const GLOSS_RETRY_DELAY_MS = 1_200;
const MAX_TERM_LENGTH = 160;
const MAX_CONTEXT_LENGTH = 280;
const MAX_GLOSS_LENGTH = 80;

export function createInlineGlossController(options) {
  const records = new Set();
  const legacyRecords = new Map();
  const interactionRecords = new WeakMap();
  const interactionRoots = new WeakSet();
  const hoveredRecords = new Set();
  const outcomesByKey = new Map();
  const requestedKeys = new Set();
  const attemptsByKey = new Map();
  const retryAfterByKey = new Map();
  const inFlightKeys = new Set();
  const captionHistoryHandles = new Set();
  let captionRecords = [];
  let latestCaptionHandles = [];
  let captionPortal = null;
  let captionLayer = null;
  let intersectionObserver = null;
  let resizeObserver = null;
  let textMeasure = null;
  let enabled = false;
  let providerSignature = "";
  let providerScope = { source: "custom" };
  let generation = 0;
  let requestOrdinal = 0;
  let activeRequestToken = null;
  let requestTimer = 0;
  let positionFrame = 0;
  let modifierTapTimer = 0;
  let controlPressed = false;
  let metaPressed = false;
  let modifierDownKey = "";
  let modifierDownAt = 0;
  let modifierGestureBlocked = false;
  let lastModifierTapKey = "";
  let lastModifierTapAt = 0;
  let revealAllActive = false;
  let foregroundRecord = null;

  function recordShouldPresent(record) {
    // The user's presentation choice survives occlusion/minimization. Visibility
    // gates background work, not the DOM that reserves the annotation line height.
    return enabled && (revealAllActive || record.hovered);
  }

  function presentationIsActive() {
    if (!enabled || document.hidden) {
      return false;
    }
    return revealAllActive || hoveredRecords.size > 0;
  }

  function applyConfiguration(config) {
    const accountSource = config?.inlineGlossSource === "account";
    const nextScope = accountSource
      ? { source: "account", lumoraSessionVersion: config.lumoraSessionVersion }
      : { source: "custom" };
    if (nextScope.source !== providerScope.source || nextScope.lumoraSessionVersion !== providerScope.lumoraSessionVersion) {
      // An old hover or show-all gesture cannot authorize sending to a new source or account.
      resetPageMode();
    }
    providerScope = nextScope;
    const nextEnabled = Boolean(
      config?.siteEnabled && config?.inlineGlossEnabled && config?.sendContext &&
      (!accountSource || (config.lumoraSignedIn && config.lumoraSessionVersion))
    );
    const nextSignature = JSON.stringify(accountSource
      ? ["account", config.lumoraSignedIn, config.lumoraSessionVersion]
      : ["custom", config?.activeLlmProfileId, config?.activeLlmProfileRevision,
        config?.llmProviderType, config?.llmBaseUrl, config?.llmModel]);
    const providerChanged = nextSignature !== providerSignature;
    providerSignature = nextSignature;

    if (providerChanged) {
      invalidateProvider({ schedule: false });
    }
    if (!nextEnabled) {
      if (enabled || records.size > 0) {
        generation += 1;
      }
      enabled = false;
      revealAllActive = false;
      releaseModifiers();
      clearTargets();
      return;
    }

    enabled = true;
    ensureObservers();
    refreshLegacyTargets();
    rebuildCaptionTargets();
    if (presentationIsActive()) {
      activatePresentations();
    }
  }

  function invalidateProvider(invalidateOptions = {}) {
    generation += 1;
    window.clearTimeout(requestTimer);
    requestTimer = 0;
    outcomesByKey.clear();
    requestedKeys.clear();
    attemptsByKey.clear();
    retryAfterByKey.clear();
    inFlightKeys.clear();
    activeRequestToken = null;
    resetRecordResults();
    if (presentationIsActive() && invalidateOptions.schedule !== false) {
      scheduleRequest(0);
      schedulePosition();
    }
  }

  function activatePresentations() {
    if (!presentationIsActive()) {
      return;
    }
    ensureObservers();
    refreshLegacyTargets();
    rebuildCaptionTargets();
    if (captionRecords.some(recordShouldPresent)) {
      ensureCaptionLayer();
    }
    window.clearTimeout(requestTimer);
    requestTimer = 0;
    for (const record of records) {
      if (recordShouldPresent(record) && record.gloss) {
        showGloss(record, record.gloss);
      }
    }
    scheduleRequest(0);
    schedulePosition();
  }

  function activateRecord(record) {
    if (!recordShouldPresent(record)) {
      return;
    }
    if (record.kind === "caption") {
      ensureCaptionLayer();
    }
    if (record.gloss) {
      showGloss(record, record.gloss);
    }
    scheduleRequest(0);
    schedulePosition();
  }

  function deactivateRecord(record) {
    if (recordShouldPresent(record)) {
      return;
    }
    clearRecordPresentation(record);
    if (!captionRecords.some(recordShouldPresent)) {
      captionLayer?.remove();
      captionLayer = null;
    }
    if (!presentationIsActive()) {
      window.clearTimeout(requestTimer);
      requestTimer = 0;
      if (positionFrame) {
        window.cancelAnimationFrame(positionFrame);
        positionFrame = 0;
      }
    }
  }

  function pauseWork() {
    window.clearTimeout(requestTimer);
    requestTimer = 0;
    if (positionFrame) {
      window.cancelAnimationFrame(positionFrame);
      positionFrame = 0;
    }
  }

  function deactivatePresentations() {
    pauseWork();
    for (const record of records) {
      clearRecordPresentation(record);
    }
    captionLayer?.remove();
    captionLayer = null;
  }

  function resumePresentations() {
    if (!presentationIsActive()) {
      return;
    }
    refreshDisconnectedTargets();
    let restored = false;
    for (const record of records) {
      if (!record.gloss || !recordShouldPresent(record)) {
        continue;
      }
      // Occlusion can deliver a stale non-intersecting observer entry. Refresh
      // cached targets before queued work can mistake them for offscreen content.
      if (record.kind === "legacy") {
        record.visible = recordIntersectsViewport(record);
      }
      if (!recordIsVisible(record)) {
        continue;
      }
      const presentedGloss = record.kind === "legacy" && revealAllActive
        ? record.element?.getAttribute("data-owh-inline-gloss-text")
        : record.label?.isConnected ? record.label.getAttribute("data-owh-inline-gloss-text") : null;
      if (presentedGloss !== record.gloss) {
        showGloss(record, record.gloss);
        restored = true;
      }
    }
    // Results that arrived while hidden are ready before the first foreground
    // paint, rather than after the viewport request debounce and another frame.
    if (restored) {
      reposition();
    }
  }

  function setRevealAllActive(nextActive) {
    const next = enabled && Boolean(nextActive);
    if (revealAllActive === next) {
      return;
    }
    revealAllActive = next;
    if (revealAllActive) {
      for (const record of hoveredRecords) {
        if (record.label?.getAttribute("data-owh-inline-gloss-state") === "loading") {
          clearRecordPresentation(record);
        }
        promoteInlineGloss(record);
      }
      activatePresentations();
      return;
    }
    foregroundRecord = null;
    for (const record of records) {
      if (record.hovered) {
        activateRecord(record);
      } else {
        clearRecordPresentation(record);
      }
    }
    if (!captionRecords.some(recordShouldPresent)) {
      captionLayer?.remove();
      captionLayer = null;
    }
    if (!presentationIsActive()) {
      window.clearTimeout(requestTimer);
      requestTimer = 0;
      if (positionFrame) {
        window.cancelAnimationFrame(positionFrame);
        positionFrame = 0;
      }
    }
  }

  function clearModifierTapSequence() {
    window.clearTimeout(modifierTapTimer);
    modifierTapTimer = 0;
    lastModifierTapKey = "";
    lastModifierTapAt = 0;
  }

  function blockModifierGesture() {
    if (modifierDownKey) {
      modifierGestureBlocked = true;
    }
    clearModifierTapSequence();
  }

  function beginModifierPress(key) {
    if (key !== "Control" && key !== "Meta") {
      return;
    }
    if ((key === "Control" && controlPressed) || (key === "Meta" && metaPressed)) {
      return;
    }
    const anotherModifierIsPressed = controlPressed || metaPressed;
    if (key === "Control") {
      controlPressed = true;
    } else {
      metaPressed = true;
    }
    if (anotherModifierIsPressed || modifierDownKey) {
      blockModifierGesture();
      return;
    }
    modifierDownKey = key;
    modifierDownAt = performance.now();
    modifierGestureBlocked = false;
  }

  function finishModifierPress(key) {
    if (key === "Control") {
      controlPressed = false;
    } else if (key === "Meta") {
      metaPressed = false;
    } else {
      return;
    }
    if (modifierDownKey !== key) {
      return;
    }
    const now = performance.now();
    const duration = now - modifierDownAt;
    const blocked = modifierGestureBlocked || controlPressed || metaPressed;
    modifierDownKey = "";
    modifierDownAt = 0;
    modifierGestureBlocked = false;
    if (!enabled || blocked || duration > MODIFIER_TAP_MAX_MS) {
      clearModifierTapSequence();
      return;
    }
    if (
      lastModifierTapKey === key &&
      now - lastModifierTapAt <= MODIFIER_DOUBLE_TAP_WINDOW_MS
    ) {
      clearModifierTapSequence();
      setRevealAllActive(!revealAllActive);
      return;
    }
    clearModifierTapSequence();
    lastModifierTapKey = key;
    lastModifierTapAt = now;
    modifierTapTimer = window.setTimeout(
      clearModifierTapSequence,
      MODIFIER_DOUBLE_TAP_WINDOW_MS
    );
  }

  function releaseModifiers() {
    controlPressed = false;
    metaPressed = false;
    modifierDownKey = "";
    modifierDownAt = 0;
    modifierGestureBlocked = false;
    clearModifierTapSequence();
  }

  function releaseTransientInteractions() {
    releaseModifiers();
    for (const record of [...hoveredRecords]) {
      setRecordHovered(record, false);
    }
  }

  function resetPageMode() {
    revealAllActive = false;
    releaseTransientInteractions();
    deactivatePresentations();
  }

  function registerLegacyTarget(element) {
    if (!enabled || !(element instanceof HTMLElement) || legacyRecords.has(element)) {
      return;
    }
    const handle = options.resolveLegacyHandle(element);
    if (!handle?.isValid?.()) {
      return;
    }
    const record = createRecord(handle, "legacy", element);
    const root = element.getRootNode?.();
    if (root?.host && !interactionRoots.has(root)) {
      // Pointer over/out between siblings in one shadow root are retargeted
      // away before reaching window. Observe them locally as well.
      interactionRoots.add(root);
      root.addEventListener("pointerover", handlePointerOver, true);
      root.addEventListener("pointerout", handlePointerOut, true);
      root.addEventListener("pointermove", handlePointerMove, true);
    }
    legacyRecords.set(element, record);
    records.add(record);
    intersectionObserver?.observe(element);
  }

  function unregisterLegacyTarget(element) {
    const record = legacyRecords.get(element);
    if (!record) {
      return;
    }
    intersectionObserver?.unobserve(element);
    legacyRecords.delete(element);
    removeRecord(record);
  }

  function refreshLegacyTargets() {
    if (!enabled) {
      return;
    }
    const current = new Set(options.collectLegacyHighlights());
    for (const element of current) {
      registerLegacyTarget(element);
    }
    for (const [element] of legacyRecords) {
      if (!current.has(element) || !element.isConnected) {
        unregisterLegacyTarget(element);
      }
    }
    scheduleRequest();
    schedulePosition();
  }

  function setCaptionHandles(handles) {
    latestCaptionHandles = Array.isArray(handles) ? handles : [];
    if (!enabled) {
      return;
    }
    rebuildCaptionTargets();
    scheduleRequest();
    schedulePosition();
  }

  function registerCaptionHistoryTarget(handle) {
    if (handle?.primaryElement?.getAttribute?.("data-owh-interaction-target") !== "caption-history-highlight" ||
      captionHistoryHandles.has(handle)) {
      return;
    }
    captionHistoryHandles.add(handle);
    if (enabled) {
      // History registers its buttons while assembling a fragment. Geometry and
      // validity are checked after mounting, when hover or scheduled work runs.
      const record = createRecord(handle, "caption", null);
      captionRecords.push(record);
      records.add(record);
      scheduleRequest();
      schedulePosition();
    }
  }

  function unregisterCaptionHistoryTarget(handle) {
    captionHistoryHandles.delete(handle);
    const record = captionRecords.find((candidate) => candidate.handle === handle);
    if (record) {
      captionRecords = captionRecords.filter((candidate) => candidate !== record);
      removeRecord(record);
    }
    if (!captionRecords.some(recordShouldPresent)) {
      captionLayer?.remove();
      captionLayer = null;
    }
  }

  function setCaptionPortal(portal) {
    captionPortal = portal?.root?.isConnected ? portal : null;
    captionLayer?.remove();
    captionLayer = null;
    if (captionPortal && enabled) {
      rebuildCaptionTargets();
      if (captionRecords.some(recordShouldPresent)) {
        ensureCaptionLayer();
      }
      scheduleRequest();
    }
    schedulePosition();
  }

  function rebuildCaptionTargets() {
    const previous = new Map(captionRecords.map((record) => [record.handle, record]));
    captionRecords = [];
    if (enabled && captionPortal) {
      for (const handle of [...latestCaptionHandles, ...captionHistoryHandles]) {
        const isLearningHighlight = ["caption-highlight", "caption-history-highlight"].includes(
          handle?.primaryElement?.getAttribute?.("data-owh-interaction-target")
        );
        if (!handle?.isValid?.() || !isLearningHighlight) {
          continue;
        }
        // Preserve hover across mode switches and portal remounts, but release
        // it when a live handle has been rebound to a different hitbox element.
        const previousRecord = previous.get(handle);
        const record = previousRecord?.interactionElement === handle.primaryElement
          ? previousRecord
          : createRecord(handle, "caption", null);
        if (previousRecord && record !== previousRecord) {
          removeRecord(previousRecord);
        }
        previous.delete(handle);
        record.visible = true;
        captionRecords.push(record);
        records.add(record);
      }
    }
    for (const record of previous.values()) {
      removeRecord(record);
    }
  }

  function createRecord(handle, kind, element) {
    const interactionElement = element ?? handle?.primaryElement ?? null;
    const record = {
      accessibilityElement: interactionElement,
      element,
      gloss: "",
      handle,
      hovered: false,
      interactionElement,
      key: "",
      kind,
      label: null,
      pointer: null,
      state: "idle",
      visible: kind === "caption"
    };
    if (interactionElement instanceof HTMLElement) {
      interactionRecords.set(interactionElement, record);
    }
    return record;
  }

  function ensureObservers() {
    if (!intersectionObserver && typeof IntersectionObserver === "function") {
      intersectionObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const record = legacyRecords.get(entry.target);
          if (!record) {
            continue;
          }
          record.visible = entry.isIntersecting && entry.intersectionRatio > 0;
          if (!record.visible && !document.hidden) {
            hideRecord(record);
          }
        }
        scheduleRequest();
        schedulePosition();
      }, { rootMargin: "0px" });
    }
    if (!resizeObserver && typeof ResizeObserver === "function" && document.documentElement) {
      resizeObserver = new ResizeObserver(() => schedulePosition());
      resizeObserver.observe(document.documentElement);
    }
  }

  function scheduleRequest(delay = GLOSS_REQUEST_DEBOUNCE_MS) {
    if (!presentationIsActive() || activeRequestToken || requestTimer) {
      return;
    }
    requestTimer = window.setTimeout(() => {
      requestTimer = 0;
      void flushRequestQueue();
    }, delay);
  }

  async function flushRequestQueue() {
    if (!presentationIsActive() || activeRequestToken) {
      return;
    }
    refreshDisconnectedTargets();
    const candidates = new Map();
    const now = Date.now();
    let nextRetryDelay = Number.POSITIVE_INFINITY;
    for (const record of records) {
      if (!recordIsVisible(record)) {
        hideRecord(record, { preserveState: true });
        continue;
      }
      const request = requestForRecord(record);
      if (!request) {
        hideRecord(record);
        continue;
      }
      if (record.key !== request.key) {
        resetRecord(record);
        record.key = request.key;
      }
      const outcome = outcomesByKey.get(request.key);
      if (outcome) {
        showGloss(record, outcome.gloss);
        continue;
      }
      if (inFlightKeys.has(request.key)) {
        showLoading(record);
        continue;
      }
      if ((attemptsByKey.get(request.key) ?? 0) >= MAX_GLOSS_ATTEMPTS) {
        hideRecord(record);
        record.state = "unavailable";
        continue;
      }
      const retryAfter = retryAfterByKey.get(request.key) ?? 0;
      if (retryAfter > now) {
        hideRecord(record);
        record.state = "retrying";
        nextRetryDelay = Math.min(nextRetryDelay, retryAfter - now);
        continue;
      }
      if (!requestedKeys.has(request.key) && requestedKeys.size >= MAX_GLOSS_REQUESTS_PER_PAGE) {
        hideRecord(record);
        record.state = "unavailable";
        continue;
      }
      if (!candidates.has(request.key)) {
        candidates.set(request.key, request);
      }
      if (candidates.size >= GLOSS_BATCH_SIZE) {
        break;
      }
    }
    if (candidates.size === 0) {
      schedulePosition();
      if (Number.isFinite(nextRetryDelay)) {
        scheduleRequest(Math.max(0, nextRetryDelay));
      }
      return;
    }

    const requestGeneration = generation;
    const token = Object.freeze({ generation: requestGeneration, ordinal: ++requestOrdinal });
    activeRequestToken = token;
    const requestById = new Map();
    const items = [];
    const { learningLanguage } = candidates.values().next().value;
    for (const request of candidates.values()) {
      if (request.learningLanguage !== learningLanguage) continue;
      const id = `gloss-${token.ordinal}-${items.length + 1}`;
      requestById.set(id, request);
      requestedKeys.add(request.key);
      attemptsByKey.set(request.key, (attemptsByKey.get(request.key) ?? 0) + 1);
      retryAfterByKey.delete(request.key);
      inFlightKeys.add(request.key);
      items.push({
        id,
        term: request.term,
        context: request.context,
        lookupKind: request.lookupKind
      });
      forEachRecordWithKey(request.key, showLoading);
    }
    schedulePosition();

    try {
      const response = await options.sendMessage({
        type: "OWH_GENERATE_INLINE_GLOSSES", learningLanguage,
        ...providerScope,
        items
      });
      if (!enabled || generation !== requestGeneration || activeRequestToken !== token) {
        return;
      }
      const resolvedKeys = new Set();
      const unavailableKeys = new Set();
      for (const result of Array.isArray(response?.results) ? response.results : []) {
        const request = requestById.get(String(result?.id ?? ""));
        if (!request) continue;
        if (result?.status === "unavailable") unavailableKeys.add(request.key);
        const gloss = normalizeGloss(result?.gloss);
        if (!gloss) continue;
        resolvedKeys.add(request.key);
        retryAfterByKey.delete(request.key);
        outcomesByKey.set(request.key, { gloss });
        forEachRecordWithKey(request.key, (record) => showGloss(record, gloss));
      }
      for (const request of candidates.values()) {
        if (!resolvedKeys.has(request.key)) {
          markRequestFailure(request, unavailableKeys.has(request.key) ? "unavailable" : response?.status);
        }
      }
    } catch {
      if (enabled && generation === requestGeneration && activeRequestToken === token) {
        for (const request of candidates.values()) {
          markRequestFailure(request, "network-error");
        }
      }
    } finally {
      if (activeRequestToken === token) {
        for (const request of candidates.values()) {
          inFlightKeys.delete(request.key);
        }
        activeRequestToken = null;
      }
      if (enabled && generation === requestGeneration) {
        schedulePosition();
        scheduleRequest(0);
      }
    }
  }

  function markRequestFailure(request, status) {
    const attempts = attemptsByKey.get(request.key) ?? 0;
    const retryable = ![
      "account-unavailable",
      "ai-consent-required",
      "context-disabled",
      "disabled",
      "invalid-config",
      "invalid-request",
      "not-signed-in",
      "unavailable",
      "unsupported-provider"
    ].includes(String(status ?? ""));
    if (retryable && attempts < MAX_GLOSS_ATTEMPTS) {
      retryAfterByKey.set(request.key, Date.now() + GLOSS_RETRY_DELAY_MS);
      forEachRecordWithKey(request.key, (record) => {
        hideRecord(record);
        record.state = "retrying";
      });
      return;
    }
    attemptsByKey.set(request.key, MAX_GLOSS_ATTEMPTS);
    retryAfterByKey.delete(request.key);
    forEachRecordWithKey(request.key, (record) => {
      hideRecord(record);
      record.state = "unavailable";
    });
  }

  function requestForRecord(record) {
    if (!record.handle?.isValid?.()) {
      return null;
    }
    const term = singleLine(record.handle.matchedText ?? record.handle.canonical, MAX_TERM_LENGTH);
    const context = singleLine(record.handle.contextText, MAX_CONTEXT_LENGTH);
    const { learningLanguage } = languageForHandle(record.handle);
    if (!learningLanguage || !term || !context) {
      return null;
    }
    const lookupKind = record.handle.matchKind === "phrase" ? "phrase" : "word";
    return {
      learningLanguage, key: JSON.stringify([learningLanguage, canonicalizeText(term, learningLanguage), lookupKind, context]),
      term,
      context,
      lookupKind
    };
  }

  function forEachRecordWithKey(key, callback) {
    for (const record of records) {
      if (record.key === key) {
        callback(record);
      }
    }
  }

  function showLoading(record) {
    record.state = "loading";
    record.gloss = "";
  }

  function showGloss(record, gloss) {
    record.state = "ready";
    record.gloss = gloss;
    if (!recordShouldPresent(record)) {
      clearRecordPresentation(record);
      return;
    }
    if (document.hidden) {
      return;
    }
    if (!revealAllActive) {
      clearAnchoredGloss(record);
      const label = ensureHoverLabel(record);
      if (label) {
        label.textContent = gloss;
        label.setAttribute("data-owh-inline-gloss-text", gloss);
        label.setAttribute("data-owh-inline-gloss-state", "ready");
        label.style.setProperty("display", "block", "important");
        positionHoverGloss(record);
      }
    } else if (record.kind === "legacy" && record.element) {
      record.label?.remove();
      record.label = null;
      renderAnchoredGloss(record, gloss);
    } else {
      const label = ensureCaptionLabel(record);
      if (label) {
        label.textContent = gloss;
        label.dataset.owhInlineGlossText = gloss;
        label.dataset.owhInlineGlossState = "ready";
        label.style.setProperty("display", "block", "important");
      }
    }
    record.accessibilityElement?.setAttribute?.("aria-description", `Short meaning: ${gloss}`);
  }

  function renderAnchoredGloss(record, gloss) {
    const element = record.element;
    const base = ensureInlineGlossBase(element);
    element.setAttribute("data-owh-inline-gloss", "");
    element.setAttribute("data-owh-inline-gloss-state", "ready");
    element.setAttribute("data-owh-inline-gloss-text", gloss);
    element.setAttribute("data-owh-inline-gloss-layout", "page");
    if (revealAllActive && record === foregroundRecord) {
      element.setAttribute("data-owh-inline-gloss-foreground", "");
    } else {
      element.removeAttribute("data-owh-inline-gloss-foreground");
    }
    element.setAttribute(
      "data-owh-gloss-term",
      singleLine(record.handle?.matchedText, MAX_TERM_LENGTH)
    );
    // Only explicit page-wide mode changes text flow to reserve a meaning row.
    // Ordinary hover uses an external tooltip and never rewrites the source.
    setImportantStyles(element, {
      display: "inline-grid",
      position: "relative",
      "box-sizing": "border-box",
      "grid-template-columns": "minmax(0, max-content)",
      "grid-template-rows": "auto auto",
      "justify-items": "center",
      "align-items": "baseline",
      "vertical-align": "baseline",
      "max-width": "100%",
      margin: "0",
      padding: "0 0 2px",
      border: "0",
      "border-bottom": "0",
      "border-radius": "0",
      background: "transparent",
      overflow: "visible",
      // Paragraph indentation must not become padding inside either grid row.
      "text-indent": "0",
      "white-space": "nowrap"
    });
    setImportantStyles(base, {
      display: "block",
      position: "relative",
      "box-sizing": "border-box",
      "grid-column": "1",
      "grid-row": "1",
      "justify-self": "center",
      width: "max-content",
      "max-width": "none",
      margin: "0",
      padding: "0 1px",
      "border-bottom": "2px solid #0f766e",
      color: "inherit",
      font: "inherit",
      "line-height": "inherit",
      opacity: "1",
      "pointer-events": "none",
      "text-align": "inherit",
      "text-indent": "0",
      "text-shadow": "none",
      "text-transform": "inherit",
      "white-space": "inherit",
      "-webkit-text-fill-color": "currentColor"
    });
  }

  function ensureInlineGlossBase(element) {
    const existing = Array.from(element.children).find((child) =>
      child.hasAttribute("data-owh-inline-gloss-base")
    );
    if (existing) {
      return existing;
    }
    const base = element.ownerDocument.createElement("span");
    base.setAttribute("data-owh-inline-gloss-base", "");
    while (element.firstChild) {
      base.append(element.firstChild);
    }
    element.append(base);
    return base;
  }

  function clearAnchoredGloss(record) {
    const element = record.element;
    // Most records never had a visible gloss. Restoring their styles on every
    // visibility/hover pass needlessly invalidates layout across the whole page.
    if (!element || !element.hasAttribute("data-owh-inline-gloss")) {
      return;
    }
    element.removeAttribute("data-owh-inline-gloss");
    element.removeAttribute("data-owh-inline-gloss-state");
    element.removeAttribute("data-owh-inline-gloss-text");
    element.removeAttribute("data-owh-inline-gloss-layout");
    element.removeAttribute("data-owh-inline-gloss-foreground");
    element.removeAttribute("data-owh-gloss-term");
    element.removeAttribute("title");
    const base = Array.from(element.children).find((child) =>
      child.hasAttribute("data-owh-inline-gloss-base")
    );
    if (base) {
      base.replaceWith(...Array.from(base.childNodes));
    }
    for (const property of [
      "--owh-inline-gloss-width",
      "--owh-inline-gloss-offset",
      "--owh-inline-gloss-visibility",
      "align-items",
      "background",
      "border",
      "border-radius",
      "box-sizing",
      "display",
      "grid-template-columns",
      "grid-template-rows",
      "justify-items",
      "margin",
      "max-width",
      "overflow",
      "padding",
      "position",
      "text-indent",
      "vertical-align",
      "white-space"
    ]) {
      element.style.removeProperty(property);
    }
    options.applyHighlightStyle?.(element);
  }

  function ensureHoverLabel(record) {
    const parent = record.kind === "caption" ? ensureCaptionLayer() : document.documentElement;
    if (!parent) {
      return null;
    }
    if (record.label?.getAttribute("data-owh-inline-gloss-layout") !== "hover") {
      record.label?.remove();
      record.label = null;
    }
    if (!record.label) {
      const label = document.createElement("div");
      if (record.kind === "legacy") {
        label.setAttribute("data-owh-inline-gloss-layer", "document");
      }
      label.setAttribute("data-owh-inline-gloss", "");
      label.setAttribute("data-owh-inline-gloss-layout", "hover");
      label.setAttribute("data-owh-gloss-term", singleLine(record.handle.matchedText, MAX_TERM_LENGTH));
      if (record.kind === "caption") {
        label.setAttribute("data-owh-gloss-source", record.handle.captionHistory ? "caption-history" : "caption");
      }
      label.setAttribute("role", "tooltip");
      // The source carries aria-description, without duplicating the gloss in AT.
      label.setAttribute("aria-hidden", "true");
      setImportantStyles(label, {
        all: "initial",
        display: "block",
        position: record.kind === "caption" ? "absolute" : "fixed",
        "box-sizing": "border-box",
        width: "max-content",
        "max-width": "min(320px, calc(100vw - 16px))",
        margin: "0",
        padding: "6px 9px",
        border: "1px solid #c8c8c8",
        "border-radius": "4px",
        background: "#fafafa",
        color: "#171717",
        font: "400 13px/1.4 'Segoe UI', system-ui, sans-serif",
        direction: "ltr",
        "text-align": "left",
        "text-indent": "0",
        "text-transform": "none",
        "text-shadow": "none",
        "white-space": "normal",
        "overflow-wrap": "anywhere",
        "box-shadow": "0 2px 8px rgba(0, 0, 0, 0.15)",
        "pointer-events": "none",
        "user-select": "none",
        "-webkit-text-fill-color": "currentColor",
        "z-index": "2147483201"
      });
      record.label = label;
    }
    // Mount outside line-clamped titles and comment expanders. No source-node
    // children, styles, title attribute, or scrollable overflow change on hover.
    if (record.label.parentNode !== parent) {
      parent.append(record.label);
    }
    return record.label;
  }

  function positionHoverGloss(record) {
    // Paint the cue only if the request is still in flight at the next frame.
    const loading = !record.gloss && inFlightKeys.has(record.key);
    if (!record.label && !loading) {
      return;
    }
    if (!recordIsVisible(record)) {
      hideRecord(record, { preserveState: true });
      return;
    }
    const rects = Array.from(record.handle.anchor.getClientRects()).filter(rectIntersectsViewport);
    const pointer = record.pointer;
    const anchor = rects.find((rect) => pointer && pointer.x >= rect.left && pointer.x <= rect.right &&
      pointer.y >= rect.top && pointer.y <= rect.bottom) ?? rects[0];
    if (!anchor) {
      hideRecord(record, { preserveState: true });
      return;
    }
    const label = ensureHoverLabel(record);
    if (!label) {
      return;
    }
    if (loading && label.getAttribute("data-owh-inline-gloss-state") !== "loading") {
      label.setAttribute("data-owh-inline-gloss-state", "loading");
      for (let i = 0; i < 3; i += 1) {
        label.append(document.createElement("span"));
      }
    }
    const { width, height } = label.getBoundingClientRect();
    let position = layoutHoverGloss({
      anchor,
      pointer,
      width,
      height,
      viewportWidth: document.documentElement.clientWidth || window.innerWidth,
      viewportHeight: window.innerHeight,
      avoid: options.getLookupToolbarRect?.()
    });
    if (record.kind === "caption") {
      // Pointer, anchor, tooltip size and toolbar use viewport pixels. Convert
      // only the final position for the portal, including scaled fullscreen hosts.
      try {
        const { p1 } = captionPortal.viewportToLocal({
          left: position.left,
          top: position.top,
          right: position.left + width,
          bottom: position.top + height
        });
        position = { left: p1.x, top: p1.y };
      } catch {
        hideRecord(record, { preserveState: true });
        return;
      }
    }
    for (const [property, value] of Object.entries(position)) {
      label.style.setProperty(property, `${value}px`, "important");
    }
  }

  function ensureCaptionLabel(record) {
    const expectedLayer = ensureCaptionLayer();
    if (record.label?.parentNode !== expectedLayer ||
      record.label?.getAttribute("data-owh-inline-gloss-layout") !== "page") {
      record.label?.remove();
      record.label = null;
    }
    if (!record.label && expectedLayer) {
      const label = document.createElement("span");
      label.setAttribute("data-owh-inline-gloss", "");
      label.setAttribute("data-owh-inline-gloss-layout", "page");
      label.setAttribute("data-owh-gloss-source", record.handle.captionHistory ? "caption-history" : "caption");
      label.setAttribute("aria-hidden", "true");
      applyCaptionLabelStyles(label);
      expectedLayer.append(label);
      record.label = label;
    }
    if (record.label) {
      record.label.dataset.owhGlossTerm = singleLine(record.handle?.matchedText, MAX_TERM_LENGTH);
    }
    return record.label;
  }

  function ensureCaptionLayer() {
    if (!captionPortal || !captionRecords.some(recordShouldPresent)) {
      return null;
    }
    if (captionLayer?.isConnected && captionLayer.parentNode === captionPortal.root) {
      return captionLayer;
    }
    captionLayer?.remove();
    captionLayer = createCaptionLayer();
    captionPortal.mountOverlay(captionLayer);
    return captionLayer;
  }

  function createCaptionLayer() {
    const layer = document.createElement("div");
    layer.setAttribute("data-owh-inline-gloss-layer", "caption");
    layer.setAttribute("aria-hidden", "true");
    setImportantStyles(layer, {
      all: "initial",
      display: "block",
      position: "absolute",
      inset: "0",
      width: "auto",
      height: "auto",
      margin: "0",
      padding: "0",
      border: "0",
      overflow: "visible",
      "pointer-events": "none",
      "z-index": "2147483200"
    });
    return layer;
  }

  function applyCaptionLabelStyles(label) {
    setImportantStyles(label, {
      all: "initial",
      display: "none",
      position: "absolute",
      "box-sizing": "border-box",
      "max-width": "168px",
      overflow: "hidden",
      padding: "1px 2px",
      border: "0",
      "border-radius": "0",
      background: "transparent",
      color: "rgba(255, 255, 255, 0.92)",
      "box-shadow": "none",
      direction: "ltr",
      font: "500 10px/1.1 system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      "letter-spacing": "0",
      "text-align": "center",
      "text-overflow": "ellipsis",
      "text-shadow": "0 1px 2px rgba(0, 0, 0, 0.95), 0 0 3px rgba(0, 0, 0, 0.72)",
      "text-transform": "none",
      "white-space": "nowrap",
      "pointer-events": "none",
      "user-select": "none",
      "z-index": "2147483201"
    });
  }

  function schedulePosition() {
    if (!presentationIsActive() || positionFrame) {
      return;
    }
    positionFrame = window.requestAnimationFrame(() => {
      positionFrame = 0;
      reposition();
    });
  }

  function positionInlineGlosses() {
    const containers = new Map();
    // Read geometry first, then write only changed layout variables. Annotation
    // widths never participate in inline sizing, so this cannot rewrap the prose.
    for (const record of legacyRecords.values()) {
      const element = record.element;
      if (!record.gloss || !recordIsVisible(record) || !element.hasAttribute("data-owh-inline-gloss")) {
        continue;
      }
      const rect = element.getBoundingClientRect?.();
      if (!rect?.width) {
        continue;
      }
      let container = element.parentElement ?? element.getRootNode()?.host;
      while (container && ["inline", "contents"].includes(getComputedStyle(container).display)) {
        container = container.parentElement ?? container.getRootNode()?.host;
      }
      container ??= document.documentElement;
      let group = containers.get(container);
      if (!group) {
        const bounds = container.getBoundingClientRect();
        const style = getComputedStyle(container);
        group = {
          left: Math.max(0, bounds.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)),
          right: Math.min(window.innerWidth, bounds.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)),
          rows: []
        };
        containers.set(container, group);
      }
      if (group.right <= group.left) {
        continue;
      }
      const pseudo = getComputedStyle(element, "::after");
      textMeasure ??= document.createElement("canvas").getContext("2d");
      if (!textMeasure) {
        continue;
      }
      textMeasure.font = `${pseudo.fontStyle} ${pseudo.fontWeight} ${pseudo.fontSize} ${pseudo.fontFamily}`;
      const width = Math.ceil(textMeasure.measureText(record.gloss).width +
        parseFloat(pseudo.paddingLeft) + parseFloat(pseudo.paddingRight));
      const style = getComputedStyle(element);
      const height = parseFloat(pseudo.lineHeight);
      const top = revealAllActive
        ? rect.bottom - parseFloat(style.paddingBottom) - height
        : rect.bottom - parseFloat(style.borderBottomWidth) + parseFloat(pseudo.marginTop);
      const bottom = top + height;
      let row = group.rows.find((candidate) => top < candidate.bottom && bottom > candidate.top);
      if (!row) {
        row = { top, bottom, items: [] };
        group.rows.push(row);
      }
      row.items.push({
        record,
        center: (rect.left + rect.right) / 2,
        width,
        active: revealAllActive && record === foregroundRecord
      });
    }
    for (const group of containers.values()) {
      for (const row of group.rows) {
        for (const layout of layoutInlineGlossRow(row.items, group.left, group.right)) {
          const { record, center } = row.items[layout.index];
          const element = record.element;
          const styles = {
            "--owh-inline-gloss-width": `${layout.width}px`,
            "--owh-inline-gloss-offset": `${layout.left + layout.width / 2 - center}px`,
            "--owh-inline-gloss-visibility": layout.width > 2 ? "visible" : "hidden"
          };
          for (const [property, value] of Object.entries(styles)) {
            if (element.style.getPropertyValue(property) !== value) {
              element.style.setProperty(property, value, "important");
            }
          }
          // Keep the complete meaning available even when a crowded slot clips it.
          if (layout.clipped) {
            if (element.getAttribute("title") !== record.gloss) {
              element.setAttribute("title", record.gloss);
            }
          } else {
            element.removeAttribute("title");
          }
        }
      }
    }
  }

  function reposition() {
    refreshDisconnectedTargets();
    if (revealAllActive) {
      positionInlineGlosses();
    } else {
      for (const record of hoveredRecords) {
        positionHoverGloss(record);
      }
      return;
    }
    const visible = [];
    for (const record of captionRecords) {
      if (!record.label || !recordIsVisible(record)) {
        hideRecord(record, { preserveState: true });
        continue;
      }
      const geometry = recordGeometry(record);
      if (!geometry) {
        hideRecord(record, { preserveState: true });
        continue;
      }
      visible.push({ record, geometry, priority: options.isPriorityTarget?.(record.handle) ? 1 : 0 });
    }
    visible.sort((left, right) =>
      right.priority - left.priority ||
      left.geometry.top - right.geometry.top ||
      left.geometry.left - right.geometry.left
    );

    const occupied = [];
    for (let index = 0; index < visible.length; index += 1) {
      const { record, geometry } = visible[index];
      if (index >= MAX_VISIBLE_CAPTION_GLOSSES) {
        hideRecord(record, { preserveState: true });
        continue;
      }
      const label = record.label;
      if (!label || !captionLayer) {
        continue;
      }
      label.style.setProperty("display", "block", "important");
      label.style.setProperty("visibility", "hidden", "important");
      const width = Math.max(1, label.offsetWidth);
      const height = Math.max(1, label.offsetHeight);
      const bounds = layerBounds("caption", captionLayer);
      const left = clamp(geometry.centerX - width / 2, 4, Math.max(4, bounds.width - width - 4));
      const above = geometry.top - height - 2;
      const below = geometry.bottom + 2;
      const candidates = [above, below].filter((top) => top >= 2 && top + height <= bounds.height - 2);
      const top = candidates.find((candidate) => !occupied.some((rect) => rectanglesOverlap(
        { left, top: candidate, right: left + width, bottom: candidate + height },
        rect
      )));
      if (top === undefined) {
        hideRecord(record, { preserveState: true });
        continue;
      }
      label.style.setProperty("left", `${Math.round(left)}px`, "important");
      label.style.setProperty("top", `${Math.round(top)}px`, "important");
      label.style.setProperty("visibility", "visible", "important");
      occupied.push({ left, top, right: left + width, bottom: top + height });
    }
  }

  function recordGeometry(record) {
    let rects;
    try {
      rects = Array.from(record.handle.anchor?.getClientRects?.() ?? []);
    } catch {
      return null;
    }
    const visibleRects = rects.filter(rectIntersectsViewport);
    if (visibleRects.length === 0) {
      return null;
    }
    const rect = visibleRects.reduce((current, candidate) =>
      candidate.bottom > current.bottom ||
      (candidate.bottom === current.bottom && candidate.right > current.right)
        ? candidate
        : current
    );
    if (record.kind !== "caption") {
      return {
        left: rect.left,
        top: rect.top,
        bottom: rect.bottom,
        centerX: (rect.left + rect.right) / 2
      };
    }
    if (!captionPortal) {
      return null;
    }
    try {
      const quad = captionPortal.viewportToLocal(rect);
      return {
        left: Math.min(quad.p1.x, quad.p4.x),
        top: Math.min(quad.p1.y, quad.p2.y),
        bottom: Math.max(quad.p3.y, quad.p4.y),
        centerX: (quad.p1.x + quad.p2.x) / 2
      };
    } catch {
      return null;
    }
  }

  function layerBounds(kind, layer) {
    if (kind === "caption") {
      return {
        width: layer.clientWidth || captionPortal?.root?.clientWidth || window.innerWidth,
        height: layer.clientHeight || captionPortal?.root?.clientHeight || window.innerHeight
      };
    }
    return { width: window.innerWidth, height: window.innerHeight };
  }

  function recordIsVisible(record) {
    return recordShouldPresent(record) && !document.hidden && record.visible &&
      record.handle?.isValid?.() && recordIntersectsViewport(record);
  }

  function recordIntersectsViewport(record) {
    try {
      return Array.from(record.handle.anchor?.getClientRects?.() ?? []).some(rectIntersectsViewport);
    } catch {
      return false;
    }
  }

  function rectIntersectsViewport(rect) {
    return Number(rect?.width) > 0 && Number(rect?.height) > 0 &&
      rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
  }

  function refreshDisconnectedTargets() {
    for (const [element] of legacyRecords) {
      if (!element.isConnected || !element.classList.contains(options.highlightClass)) {
        unregisterLegacyTarget(element);
      }
    }
    for (const record of [...captionRecords]) {
      if (!record.handle?.isValid?.()) {
        captionRecords = captionRecords.filter((candidate) => candidate !== record);
        removeRecord(record);
      }
    }
  }

  function hideRecord(record, hideOptions = {}) {
    if (record.kind === "legacy" || record.label?.getAttribute("data-owh-inline-gloss-state") === "loading") {
      clearRecordPresentation(record);
    } else if (record.label) {
      record.label.style.setProperty("display", "none", "important");
    }
    if (!hideOptions.preserveState && record.state !== "unavailable") {
      record.state = "idle";
    }
  }

  function clearRecordPresentation(record) {
    record.label?.remove();
    record.label = null;
    clearAnchoredGloss(record);
    record.accessibilityElement?.removeAttribute?.("aria-description");
  }

  function resetRecord(record) {
    clearRecordPresentation(record);
    record.gloss = "";
    record.state = "idle";
  }

  function resetRecordResults() {
    for (const record of records) {
      record.key = "";
      resetRecord(record);
    }
  }

  function removeRecord(record) {
    if (foregroundRecord === record) {
      foregroundRecord = null;
    }
    resetRecord(record);
    record.hovered = false;
    hoveredRecords.delete(record);
    if (record.interactionElement instanceof HTMLElement && interactionRecords.get(record.interactionElement) === record) {
      interactionRecords.delete(record.interactionElement);
    }
    records.delete(record);
  }

  function clearTargets() {
    releaseModifiers();
    window.clearTimeout(requestTimer);
    requestTimer = 0;
    if (positionFrame) {
      window.cancelAnimationFrame(positionFrame);
      positionFrame = 0;
    }
    activeRequestToken = null;
    requestedKeys.clear();
    attemptsByKey.clear();
    retryAfterByKey.clear();
    inFlightKeys.clear();
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    for (const record of [...records]) {
      removeRecord(record);
    }
    hoveredRecords.clear();
    legacyRecords.clear();
    captionRecords = [];
    captionLayer?.remove();
    captionLayer = null;
  }

  function recordFromPointerEvent(event) {
    for (const target of event.composedPath?.() ?? []) {
      if (target instanceof HTMLElement) {
        const record = interactionRecords.get(target);
        if (record) {
          return record;
        }
      }
    }
    return null;
  }

  function promoteInlineGloss(record) {
    if (!enabled || !revealAllActive || record?.kind !== "legacy" || !records.has(record) || foregroundRecord === record) {
      return;
    }
    foregroundRecord?.element?.removeAttribute("data-owh-inline-gloss-foreground");
    // In page-wide mode the latest interaction wins, regardless of DOM order.
    // Keep it readable until another word is chosen or the mode is dismissed.
    foregroundRecord = record;
    if (revealAllActive && record.element.hasAttribute("data-owh-inline-gloss")) {
      record.element.setAttribute("data-owh-inline-gloss-foreground", "");
    }
    schedulePosition();
  }

  function setRecordHovered(record, hovered) {
    if (!enabled || !records.has(record) || record.hovered === hovered) {
      return;
    }
    record.hovered = hovered;
    if (hovered) {
      hoveredRecords.add(record);
      promoteInlineGloss(record);
      activateRecord(record);
    } else {
      hoveredRecords.delete(record);
      deactivateRecord(record);
    }
  }

  function reconcileHoveredRecords() {
    for (const record of [...hoveredRecords]) {
      const element = record.interactionElement;
      if (!(element instanceof HTMLElement) || !element.isConnected || !element.matches(":hover")) {
        setRecordHovered(record, false);
      }
    }
  }

  const handleViewportChange = () => {
    reconcileHoveredRecords();
    schedulePosition();
    scheduleRequest(60);
  };
  function listenForShortcutInput(target, signal) {
    const listenerOptions = { capture: true, signal };
    target.addEventListener("keydown", (event) => {
      if (!event.isTrusted) {
        return;
      }
      if (event.key === "Escape") {
        clearModifierTapSequence();
        setRevealAllActive(false);
        for (const record of [...hoveredRecords]) {
          setRecordHovered(record, false);
        }
        return;
      }
      if (event.key === "Control" || event.key === "Meta") {
        beginModifierPress(event.key);
        return;
      }
      blockModifierGesture();
    }, listenerOptions);
    target.addEventListener("keyup", (event) => {
      if (event.isTrusted) {
        finishModifierPress(event.key);
      }
    }, listenerOptions);
    target.addEventListener("pointerdown", (event) => {
      if (event.isTrusted) {
        blockModifierGesture();
        promoteInlineGloss(recordFromPointerEvent(event));
      }
    }, listenerOptions);
    target.addEventListener("blur", (event) => {
      // Capture also sees element blur during pointerdown. Changing the gloss
      // layout there can move a word before Ctrl/Command-double-click completes.
      if (event.isTrusted && event.target === target) {
        releaseTransientInteractions();
      }
    }, listenerOptions);
  }

  function handlePointerOver(event) {
    if (!event.isTrusted) {
      return;
    }
    const record = recordFromPointerEvent(event);
    if (record) {
      updatePointer(record, event);
      setRecordHovered(record, true);
    }
  }

  function updatePointer(record, event) {
    record.pointer = event.pointerType !== "touch" &&
      Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? { x: event.clientX, y: event.clientY }
      : null;
  }

  function handlePointerMove(event) {
    if (!enabled || !event.isTrusted) {
      return;
    }
    const record = recordFromPointerEvent(event);
    if (record?.hovered) {
      updatePointer(record, event);
      if (!revealAllActive && record.label) {
        schedulePosition();
      }
    }
  }

  function handlePointerOut(event) {
    if (!event.isTrusted) {
      return;
    }
    const record = recordFromPointerEvent(event);
    const interactionElement = record?.interactionElement;
    if (
      record &&
      (!(event.relatedTarget instanceof Node) || !interactionElement?.contains(event.relatedTarget))
    ) {
      setRecordHovered(record, false);
    }
  }

  listenForShortcutInput(window);
  window.addEventListener("pointerover", handlePointerOver, true);
  window.addEventListener("pointerout", handlePointerOut, true);
  window.addEventListener("pointermove", handlePointerMove, true);
  window.addEventListener("click", (event) => {
    if (event.isTrusted) {
      // Also support trusted activation without a preceding pointerover/down.
      promoteInlineGloss(recordFromPointerEvent(event));
    }
  }, true);
  window.addEventListener("focus", (event) => {
    if (event.isTrusted && event.target === window) {
      handleViewportChange();
    }
  }, true);
  window.addEventListener("pagehide", (event) => {
    if (event.isTrusted) {
      resetPageMode();
    }
  }, true);
  window.addEventListener("scroll", handleViewportChange, { capture: true, passive: true });
  window.addEventListener("resize", handleViewportChange, { passive: true });
  document.addEventListener("visibilitychange", (event) => {
    if (!event.isTrusted) {
      return;
    }
    if (document.hidden) {
      // Preserve page-wide DOM and line height. Tearing it down here creates
      // an unannotated frame and scroll/layout jump when the window returns.
      releaseTransientInteractions();
      pauseWork();
    } else {
      resumePresentations();
      handleViewportChange();
    }
  }, true);

  return Object.freeze({
    applyConfiguration,
    invalidateProvider,
    listenForShortcutInput,
    refreshLegacyTargets,
    registerLegacyTarget,
    registerCaptionHistoryTarget,
    setCaptionHandles,
    setCaptionPortal,
    unregisterCaptionHistoryTarget,
    unregisterLegacyTarget
  });
}

function normalizeGloss(value) {
  if (typeof value !== "string") {
    return "";
  }
  const gloss = value.replace(/\s+/gu, " ").trim();
  return gloss &&
    gloss.length <= MAX_GLOSS_LENGTH &&
    lexicalSelection(gloss)
    ? gloss
    : "";
}

function singleLine(value, maxLength) {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, maxLength) : "";
}

function rectanglesOverlap(left, right) {
  return left.left < right.right + 2 && left.right + 2 > right.left &&
    left.top < right.bottom + 2 && left.bottom + 2 > right.top;
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function setImportantStyles(element, styles) {
  for (const [property, value] of Object.entries(styles)) {
    element.style.setProperty(property, value, "important");
  }
}
