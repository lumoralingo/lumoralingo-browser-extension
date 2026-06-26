(() => {
  const HIGHLIGHT_CLASS = "owh-highlight";
  const DIAGNOSTICS_ID = "__owh_diagnostics__";
  const EXPECTED_ID = "owh-expected";
  const SHADOW_STYLE_ID = "__owh_shadow_style__";
  const TOKEN_RE = /[A-Za-z]+(?:'[A-Za-z]+)?/g;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);
  const MUTATION_DEBOUNCE_MS = 40;

  let diagnosticsEnabled = false;
  let vocabulary = new Map();
  let occurrenceIndex = 0;
  let mutationTimer = 0;
  let scanInProgress = false;
  let latestPopupRequestId = 0;
  let activePopupTarget = null;

  const pendingMutationRoots = new Set();
  const scannedTextNodes = new WeakSet();
  const mutationScanDurations = [];
  const hoverLookupDurations = [];
  const popupRenderDurations = [];
  const observedMutationRoots = new WeakSet();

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
    errors: []
  };

  void initialize();

  async function initialize() {
    const totalStartedAt = performance.now();
    try {
      const wordbookResponse = await sendMessage({
        type: "OWH_GET_WORDBOOK",
        site: location.href
      });

      diagnosticsEnabled = Boolean(wordbookResponse.diagnosticsEnabled);
      diagnostics.timing.wordbookFetchMs = Number(wordbookResponse.wordbookFetchMs ?? 0);

      if (!wordbookResponse.ok) {
        if (wordbookResponse.disabled) {
          return;
        }
        diagnostics.errors.push({
          phase: "wordbook",
          message: wordbookResponse.error ?? "Unable to fetch wordbook.",
          status: wordbookResponse.status ?? null
        });
        refreshDiagnostics();
        writeDiagnostics();
        return;
      }

      diagnostics.revision = wordbookResponse.wordbook.revision;
      const vocabStartedAt = performance.now();
      vocabulary = buildVocabulary(wordbookResponse.wordbook.words ?? []);
      diagnostics.timing.vocabBuildMs = performance.now() - vocabStartedAt;

      installMutationObserver();
      scanRoot(document.body, "initial");
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;

      refreshDiagnostics();
      writeDiagnostics();
      installHoverHandlers();
    } catch (error) {
      diagnostics.errors.push({
        phase: "initialize",
        message: error instanceof Error ? error.message : String(error)
      });
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;
      refreshDiagnostics();
      writeDiagnostics();
    }
  }

  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve(response);
      });
    });
  }

  function buildVocabulary(words) {
    const nextVocabulary = new Map();
    for (const word of words) {
      if (word.highlight === false || word.status === "mastered" || word.status === "ignored") {
        continue;
      }

      const canonical = normalize(word.surface);
      const surfaces = new Set([word.surface, ...(word.variants ?? [])]);
      for (const surface of surfaces) {
        const normalized = normalize(surface);
        if (!normalized || nextVocabulary.has(normalized)) {
          continue;
        }
        nextVocabulary.set(normalized, {
          wordId: word.id,
          canonical
        });
      }
    }
    return nextVocabulary;
  }

  function installMutationObserver(root = document.documentElement) {
    if (!root || observedMutationRoots.has(root)) {
      return;
    }

    const observer = new MutationObserver((mutations) => {
      if (scanInProgress) {
        return;
      }

      for (const mutation of mutations) {
        if (shouldIgnoreMutation(mutation)) {
          continue;
        }

        if (mutation.type === "characterData") {
          scannedTextNodes.delete(mutation.target);
          pendingMutationRoots.add(mutation.target);
          continue;
        }

        for (const node of mutation.removedNodes) {
          if (activePopupTarget && (node === activePopupTarget || node.contains?.(activePopupTarget))) {
            closePopup();
          }
        }

        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            scannedTextNodes.delete(node);
            pendingMutationRoots.add(node);
          } else if (node.nodeType === Node.ELEMENT_NODE && !shouldSkipElement(node)) {
            if (node.shadowRoot) {
              ensureShadowStyle(node.shadowRoot);
              installMutationObserver(node.shadowRoot);
            }
            pendingMutationRoots.add(node);
          }
        }
      }

      if (pendingMutationRoots.size > 0) {
        scheduleMutationScan();
      }
    });

    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true
    });
    observedMutationRoots.add(root);
  }

  function shouldIgnoreMutation(mutation) {
    const target = mutation.target;
    if (target.nodeType === Node.ELEMENT_NODE && shouldSkipElement(target)) {
      return true;
    }
    if (target.nodeType === Node.TEXT_NODE && shouldSkipNode(target)) {
      return true;
    }
    return false;
  }

  function scheduleMutationScan() {
    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(() => {
      const roots = Array.from(pendingMutationRoots);
      pendingMutationRoots.clear();
      const startedAt = performance.now();
      scanInProgress = true;
      try {
        for (const root of roots) {
          scanRoot(root, "mutation");
        }
      } catch (error) {
        diagnostics.errors.push({
          phase: "mutation",
          message: error instanceof Error ? error.message : String(error)
        });
      } finally {
        scanInProgress = false;
      }

      mutationScanDurations.push(performance.now() - startedAt);
      diagnostics.workload.mutationBatches += 1;
      diagnostics.timing.mutationScanP95Ms = percentile(mutationScanDurations, 95);
      closePopupIfTargetDetached();
      refreshDiagnostics();
      writeDiagnostics();
    }, MUTATION_DEBOUNCE_MS);
  }

  function scanRoot(root, phase) {
    const scanStartedAt = performance.now();
    const textNodes = collectTextNodes(root);
    const scanElapsedMs = performance.now() - scanStartedAt;
    if (phase === "initial") {
      diagnostics.timing.initialScanMs += scanElapsedMs;
    }

    const wrapStartedAt = performance.now();
    highlightTextNodes(textNodes);
    diagnostics.timing.wrapMs += performance.now() - wrapStartedAt;
  }

  function collectTextNodes(root) {
    if (!root || shouldSkipNode(root)) {
      return [];
    }

    if (root.nodeType === Node.TEXT_NODE) {
      if (acceptTextNode(root)) {
        return [root];
      }
      return [];
    }

    const textNodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return acceptTextNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      textNodes.push(node);
    }

    for (const shadowRoot of collectOpenShadowRoots(root)) {
      ensureShadowStyle(shadowRoot);
      installMutationObserver(shadowRoot);
      textNodes.push(...collectTextNodes(shadowRoot));
    }

    return textNodes;
  }

  function collectOpenShadowRoots(root) {
    const roots = [];
    if (root.nodeType === Node.ELEMENT_NODE && root.shadowRoot) {
      roots.push(root.shadowRoot);
    }
    if (typeof root.querySelectorAll !== "function") {
      return roots;
    }
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        roots.push(element.shadowRoot);
      }
    }
    return roots;
  }

  function acceptTextNode(node) {
    if (scannedTextNodes.has(node) || !node.nodeValue?.trim() || shouldSkipNode(node)) {
      return false;
    }

    diagnostics.workload.textNodesVisited += 1;
    diagnostics.workload.charactersScanned += node.nodeValue.length;
    scannedTextNodes.add(node);
    return true;
  }

  function shouldSkipNode(node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      return shouldSkipElement(node);
    }

    let element = node.parentElement;
    while (element) {
      if (shouldSkipElement(element)) {
        return true;
      }
      element = element.parentElement;
    }
    return false;
  }

  function shouldSkipElement(element) {
    return Boolean(
      SKIP_TAGS.has(element.tagName) ||
        element.isContentEditable ||
        element.id === EXPECTED_ID ||
        element.id === DIAGNOSTICS_ID ||
        element.classList?.contains(HIGHLIGHT_CLASS) ||
        element.hasAttribute("data-owh-popup")
    );
  }

  function highlightTextNodes(textNodes) {
    for (const textNode of textNodes) {
      const text = textNode.nodeValue ?? "";
      const matches = findMatches(text);
      if (matches.length === 0) {
        continue;
      }

      diagnostics.workload.matches += matches.length;
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      const parent = textNode.parentElement;
      const containerTestId = parent?.closest("[data-owh-container-id]")?.getAttribute("data-owh-container-id") ?? "body";

      for (const match of matches) {
        if (match.start > cursor) {
          fragment.append(document.createTextNode(text.slice(cursor, match.start)));
        }

        const highlight = document.createElement("span");
        const occurrenceId = `${diagnostics.caseId ?? "case"}-${occurrenceIndex}`;
        highlight.className = HIGHLIGHT_CLASS;
        highlight.textContent = match.text;
        highlight.dataset.owhWordId = match.wordId;
        highlight.dataset.owhWord = match.text;
        highlight.dataset.owhCanonical = match.canonical;
        highlight.dataset.owhOccurrence = occurrenceId;
        highlight.dataset.owhContainer = containerTestId;
        applyHighlightStyle(highlight);
        fragment.append(highlight);

        diagnostics.workload.domNodesInserted += 1;
        occurrenceIndex += 1;
        cursor = match.end;
      }

      if (cursor < text.length) {
        fragment.append(document.createTextNode(text.slice(cursor)));
      }

      textNode.replaceWith(fragment);
    }
  }

  function findMatches(text) {
    const matches = [];
    TOKEN_RE.lastIndex = 0;
    for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
      const token = match[0];
      const vocabularyMatch = vocabulary.get(normalize(token));
      if (!vocabularyMatch) {
        continue;
      }

      matches.push({
        start: match.index,
        end: match.index + token.length,
        text: token,
        wordId: vocabularyMatch.wordId,
        canonical: vocabularyMatch.canonical
      });
    }
    return matches;
  }

  function refreshDiagnostics() {
    const expected = readExpected();
    diagnostics.expected = expected.expectedHighlights;
    diagnostics.actualHighlights = collectActualHighlights();
    diagnostics.correctness = computeCorrectness(expected, diagnostics.actualHighlights);
  }

  function collectActualHighlights() {
    return collectMatchingElements(`.${HIGHLIGHT_CLASS}`).map((node) => ({
      canonical: node.getAttribute("data-owh-canonical") ?? "",
      text: node.textContent ?? "",
      containerTestId: node.getAttribute("data-owh-container") ?? "body",
      occurrenceId: node.getAttribute("data-owh-occurrence") ?? "",
      wordId: node.getAttribute("data-owh-word-id") ?? ""
    }));
  }

  function readExpected() {
    const fallback = {
      caseId: diagnostics.caseId,
      expectedHighlights: [],
      mustNotHighlight: []
    };
    const expectedNode = document.getElementById(EXPECTED_ID);
    if (!expectedNode?.textContent) {
      return fallback;
    }

    try {
      return {
        ...fallback,
        ...JSON.parse(expectedNode.textContent)
      };
    } catch (error) {
      diagnostics.errors.push({
        phase: "expected",
        message: error instanceof Error ? error.message : String(error)
      });
      return fallback;
    }
  }

  function computeCorrectness(expected, actual) {
    const expectedHighlights = expected.expectedHighlights ?? [];
    const missing = [];
    const falsePositive = [];
    const wrongContainer = [];
    const expectedCounts = countByKey(expectedHighlights);

    for (const item of actual) {
      const key = highlightKey(item);
      const remaining = expectedCounts.get(key) ?? 0;
      if (remaining > 0) {
        expectedCounts.set(key, remaining - 1);
      } else {
        falsePositive.push(item);
      }
    }

    for (const item of expectedHighlights) {
      const key = highlightKey(item);
      const remaining = expectedCounts.get(key) ?? 0;
      if (remaining > 0) {
        missing.push(item);
        expectedCounts.set(key, remaining - 1);
      }
    }

    for (const blocked of expected.mustNotHighlight ?? []) {
      const blockedWord = normalize(blocked.canonical ?? blocked.word ?? blocked.text ?? "");
      for (const item of actual) {
        if (
          item.containerTestId === blocked.containerTestId &&
          (normalize(item.canonical) === blockedWord || normalize(item.text) === blockedWord)
        ) {
          wrongContainer.push(item);
        }
      }
    }

    return {
      expected: expectedHighlights.length,
      actual: actual.length,
      missing,
      falsePositive,
      wrongContainer,
      duplicateWrap: collectMatchingElements(`.${HIGHLIGHT_CLASS} .${HIGHLIGHT_CLASS}`).map((node) => ({
        canonical: node.getAttribute("data-owh-canonical") ?? "",
        text: node.textContent ?? "",
        containerTestId: node.getAttribute("data-owh-container") ?? "body"
      }))
    };
  }

  function collectMatchingElements(selector, root = document) {
    const nodes = [];
    if (typeof root.querySelectorAll === "function") {
      nodes.push(...root.querySelectorAll(selector));
    }
    for (const shadowRoot of collectOpenShadowRoots(root)) {
      nodes.push(...collectMatchingElements(selector, shadowRoot));
    }
    return nodes;
  }

  function countByKey(items) {
    const counts = new Map();
    for (const item of items) {
      const key = highlightKey(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  function highlightKey(item) {
    return [normalize(item.canonical), normalize(item.text), item.containerTestId].join("|");
  }

  function writeDiagnostics() {
    if (!diagnosticsEnabled) {
      return;
    }

    let node = document.getElementById(DIAGNOSTICS_ID);
    if (!node) {
      node = document.createElement("script");
      node.id = DIAGNOSTICS_ID;
      node.type = "application/json";
      document.documentElement.append(node);
    }
    node.textContent = JSON.stringify(diagnostics);
  }

  function installHoverHandlers() {
    document.addEventListener(
      "mouseover",
      (event) => {
        const target = event.target?.closest?.(`.${HIGHLIGHT_CLASS}`);
        if (target) {
          void showPopup(target);
        }
      },
      true
    );

    document.addEventListener(
      "focusin",
      (event) => {
        const target = event.target?.closest?.(`.${HIGHLIGHT_CLASS}`);
        if (target) {
          void showPopup(target);
        }
      },
      true
    );
  }

  async function showPopup(target) {
    const requestId = latestPopupRequestId + 1;
    latestPopupRequestId = requestId;
    activePopupTarget = target;
    const popup = getPopup();
    popup.dataset.state = "loading";
    popup.textContent = "Loading...";
    positionPopup(popup, target.getBoundingClientRect());

    const lookupStartedAt = performance.now();
    const canonical = target.dataset.owhCanonical;
    const response = await sendMessage({
      type: "OWH_LOOKUP",
      word: target.dataset.owhWord,
      canonical,
      context: nearestSentence(target)
    });
    hoverLookupDurations.push(performance.now() - lookupStartedAt);
    diagnostics.timing.hoverLookupP95Ms = percentile(hoverLookupDurations, 95);

    if (requestId !== latestPopupRequestId) {
      return;
    }
    if (!target.isConnected) {
      closePopup();
      return;
    }

    const renderStartedAt = performance.now();
    popup.dataset.cacheHit = String(Boolean(response.cacheHit));
    if (!response.ok) {
      popup.dataset.state = String(response.status ?? "error");
      popup.replaceChildren(errorNode(response, () => {
        void showPopup(target);
      }));
      positionPopup(popup, target.getBoundingClientRect());
      popupRenderDurations.push(performance.now() - renderStartedAt);
      diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
      refreshDiagnostics();
      writeDiagnostics();
      return;
    }

    popup.dataset.state = "success";
    popup.replaceChildren(resultNode(response.result));
    positionPopup(popup, target.getBoundingClientRect());
    popupRenderDurations.push(performance.now() - renderStartedAt);
    diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
  }

  function getPopup() {
    let popup = document.querySelector("[data-owh-popup]");
    if (!popup) {
      popup = document.createElement("div");
      popup.setAttribute("data-owh-popup", "");
      popup.className = "owh-popup";
      document.documentElement.append(popup);
    }
    applyPopupStyle(popup);
    return popup;
  }

  function closePopupIfTargetDetached() {
    if (activePopupTarget && !activePopupTarget.isConnected) {
      closePopup();
    }
  }

  function closePopup() {
    latestPopupRequestId += 1;
    activePopupTarget = null;
    document.querySelector("[data-owh-popup]")?.remove();
  }

  function resultNode(result) {
    const wrapper = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = result.word ?? "lookup";
    const definition = document.createElement("p");
    const firstDefinition = result.definitions?.[0];
    definition.textContent = firstDefinition
      ? `${firstDefinition.meaning}${firstDefinition.translation ? ` / ${firstDefinition.translation}` : ""}`
      : "No definition returned.";
    const source = document.createElement("small");
    source.textContent = `source: ${result.source ?? "unknown"}`;
    wrapper.append(title, definition, source);
    return wrapper;
  }

  function errorNode(response, onRetry) {
    const wrapper = document.createElement("div");
    const message = document.createElement("p");
    if (response.status === 401) {
      message.textContent = "Authentication required.";
    } else if (response.status === "timeout") {
      message.textContent = "Lookup timed out.";
    } else {
      message.textContent = response.error ?? "Lookup failed.";
    }
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    applyButtonStyle(retry);
    retry.addEventListener("click", onRetry);
    wrapper.append(message, retry);
    return wrapper;
  }

  function applyHighlightStyle(highlight) {
    const style = highlight.style;
    style.setProperty("display", "inline", "important");
    style.setProperty("background", "#ffe66d", "important");
    style.setProperty("border-bottom", "2px solid #0f766e", "important");
    style.setProperty("border-radius", "2px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "help", "important");
    style.setProperty("padding", "0 1px", "important");
  }

  function applyPopupStyle(popup) {
    const style = popup.style;
    style.setProperty("display", "block", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("width", "min(320px, calc(100vw - 16px))", "important");
    style.setProperty("min-height", "44px", "important");
    style.setProperty("padding", "10px 12px", "important");
    style.setProperty("border", "1px solid #0f172a", "important");
    style.setProperty("border-radius", "6px", "important");
    style.setProperty("background", "#ffffff", "important");
    style.setProperty("box-shadow", "0 10px 28px rgba(15, 23, 42, 0.24)", "important");
    style.setProperty("color", "#0f172a", "important");
    style.setProperty("font", "13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyButtonStyle(button) {
    const style = button.style;
    style.setProperty("display", "inline-block", "important");
    style.setProperty("border", "1px solid #0f766e", "important");
    style.setProperty("border-radius", "4px", "important");
    style.setProperty("background", "#f0fdfa", "important");
    style.setProperty("color", "#0f172a", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("padding", "4px 8px", "important");
  }

  function ensureShadowStyle(root) {
    if (root.getElementById?.(SHADOW_STYLE_ID)) {
      return;
    }
    const style = document.createElement("style");
    style.id = SHADOW_STYLE_ID;
    style.textContent = `
      .${HIGHLIGHT_CLASS} {
        display: inline !important;
        background: #ffe66d !important;
        border-bottom: 2px solid #0f766e !important;
        border-radius: 2px !important;
        color: inherit !important;
        cursor: help !important;
        padding: 0 1px !important;
      }
    `;
    root.append(style);
  }

  function positionPopup(popup, rect) {
    const margin = 8;
    const top = Math.max(margin, Math.min(window.innerHeight - popup.offsetHeight - margin, rect.bottom + margin));
    const left = Math.max(margin, Math.min(window.innerWidth - popup.offsetWidth - margin, rect.left));
    popup.style.top = `${top}px`;
    popup.style.left = `${left}px`;
  }

  function nearestSentence(target) {
    const text = target.closest("p, li, article, section, main")?.textContent ?? target.textContent ?? "";
    return text.replace(/\s+/g, " ").trim().slice(0, 280);
  }

  function percentile(values, p) {
    if (values.length === 0) {
      return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[index];
  }

  function normalize(value) {
    return String(value ?? "").toLocaleLowerCase("en-US");
  }
})();
