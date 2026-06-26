(() => {
  const HIGHLIGHT_CLASS = "owh-highlight";
  const DIAGNOSTICS_ID = "__owh_diagnostics__";
  const EXPECTED_ID = "owh-expected";
  const SHADOW_STYLE_ID = "__owh_shadow_style__";
  const LIQUID_GLASS_FILTER_ID = "__owh_liquid_glass_filter__";
  const LIQUID_GLASS_SVG_ID = "__owh_liquid_glass_svg__";
  const TOKEN_RE = /[A-Za-z]+(?:'[A-Za-z]+)?/g;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);
  const MUTATION_DEBOUNCE_MS = 40;
  const WRAP_CHUNK_TEXT_NODE_COUNT = 100;

  let diagnosticsEnabled = false;
  let vocabulary = new Map();
  let occurrenceIndex = 0;
  let mutationTimer = 0;
  let scanInProgress = false;
  let latestPopupRequestId = 0;
  let activePopupTarget = null;
  let activeLookupTrigger = null;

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

      await scanRoot(document.body, "initial");
      installMutationObserver();
      installOpenShadowRootObservers(document.body);
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;

      refreshDiagnostics();
      writeDiagnostics();
      installHoverHandlers();
      installDoubleClickLookup();
      installPopupDismissHandlers();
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

  async function lookupMessage(message) {
    try {
      return await sendMessage(message);
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
        error: messageText
      };
    }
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
          if (activeLookupTrigger && (node === activeLookupTrigger || node.contains?.(activeLookupTrigger))) {
            closeLookupTrigger();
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

  function installOpenShadowRootObservers(root) {
    for (const shadowRoot of collectOpenShadowRoots(root)) {
      ensureShadowStyle(shadowRoot);
      installMutationObserver(shadowRoot);
      installOpenShadowRootObservers(shadowRoot);
    }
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
    mutationTimer = window.setTimeout(async () => {
      const roots = Array.from(pendingMutationRoots);
      pendingMutationRoots.clear();
      const startedAt = performance.now();
      scanInProgress = true;
      try {
        for (const root of roots) {
          await scanRoot(root, "mutation");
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

  async function scanRoot(root, phase) {
    const scanStartedAt = performance.now();
    const textNodes = collectTextNodes(root, { observeShadowRoots: phase !== "initial" });
    const scanElapsedMs = performance.now() - scanStartedAt;
    if (phase === "initial") {
      diagnostics.timing.initialScanMs += scanElapsedMs;
    }

    diagnostics.timing.wrapMs += await highlightTextNodes(textNodes);
  }

  function collectTextNodes(root, options = {}) {
    if (!root || shouldSkipNode(root)) {
      return [];
    }

    if (root.nodeType === Node.TEXT_NODE) {
      if (acceptTextNode(root, options)) {
        return [root];
      }
      return [];
    }

    const textNodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return acceptTextNode(node, options) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      textNodes.push(node);
    }

    for (const shadowRoot of collectOpenShadowRoots(root)) {
      ensureShadowStyle(shadowRoot);
      if (options.observeShadowRoots !== false) {
        installMutationObserver(shadowRoot);
      }
      textNodes.push(...collectTextNodes(shadowRoot, options));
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

  function acceptTextNode(node, options = {}) {
    if ((!options.force && scannedTextNodes.has(node)) || !node.nodeValue?.trim() || shouldSkipNode(node)) {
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
        element.hasAttribute("data-owh-popup") ||
        element.hasAttribute("data-owh-lookup-trigger")
    );
  }

  async function highlightTextNodes(textNodes, onlyCanonical = null) {
    let elapsedMs = 0;
    let chunkStartedAt = performance.now();

    for (let index = 0; index < textNodes.length; index += 1) {
      const textNode = textNodes[index];
      const text = textNode.nodeValue ?? "";
      const matches = findMatches(text, onlyCanonical);
      if (matches.length > 0) {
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

      if ((index + 1) % WRAP_CHUNK_TEXT_NODE_COUNT === 0 && index < textNodes.length - 1) {
        elapsedMs += performance.now() - chunkStartedAt;
        await yieldToMainThread();
        chunkStartedAt = performance.now();
      }
    }

    return elapsedMs + performance.now() - chunkStartedAt;
  }

  function yieldToMainThread() {
    return new Promise((resolve) => window.setTimeout(resolve, 0));
  }

  function findMatches(text, onlyCanonical = null) {
    const matches = [];
    const canonicalFilter = onlyCanonical ? normalize(onlyCanonical) : null;
    TOKEN_RE.lastIndex = 0;
    for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
      const token = match[0];
      const vocabularyMatch = vocabulary.get(normalize(token));
      if (!vocabularyMatch) {
        continue;
      }
      if (canonicalFilter && vocabularyMatch.canonical !== canonicalFilter) {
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

  function installDoubleClickLookup() {
    document.addEventListener(
      "dblclick",
      (event) => {
        const target = readLookupTarget(event);
        if (!target) {
          return;
        }
        showLookupTrigger(target);
      },
      true
    );

    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          closeLookupTrigger();
          closePopup();
        }
      },
      true
    );
  }

  function installPopupDismissHandlers() {
    document.addEventListener(
      "pointerdown",
      (event) => {
        const target = event.target;
        const popup = document.querySelector("[data-owh-popup]");
        if (!(target instanceof Element)) {
          return;
        }
        if (
          activeLookupTrigger &&
          !target.closest?.("[data-owh-lookup-trigger]") &&
          !target.closest?.(`.${HIGHLIGHT_CLASS}`)
        ) {
          closeLookupTrigger();
        }
        if (!popup) {
          return;
        }
        if (
          popup.contains(target) ||
          target.closest?.(`.${HIGHLIGHT_CLASS}`) ||
          target.closest?.("[data-owh-lookup-trigger]")
        ) {
          return;
        }
        closePopup();
      },
      true
    );
  }

  function readLookupTarget(event) {
    const selectionTarget = lookupTargetFromSelection();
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

    return {
      word: token.text,
      rect: rectForRange(range, event.clientX, event.clientY),
      context: textContextForNode(range.startContainer)
    };
  }

  function lookupTargetFromSelection() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return null;
    }

    const text = selection.toString().trim();
    if (!isSingleToken(text)) {
      return null;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    return {
      word: text,
      rect,
      context: textContextForNode(range.commonAncestorContainer)
    };
  }

  function showLookupTrigger(target) {
    closeLookupTrigger();
    ensureLiquidGlassFilter();
    const button = document.createElement("button");
    button.type = "button";
    button.replaceChildren(lookupTriggerSheen(), lookupTriggerIcon());
    button.setAttribute("data-owh-lookup-trigger", "");
    button.setAttribute("aria-label", `Look up ${target.word}`);
    button.title = `Look up ${target.word}`;
    applyLookupTriggerStyle(button);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeLookupTrigger();
      void showManualLookupPopup(target);
    });
    document.documentElement.append(button);
    activeLookupTrigger = button;
    positionLookupTrigger(button, target.rect);
  }

  function lookupTriggerIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "10.5");
    circle.setAttribute("cy", "10.5");
    circle.setAttribute("r", "5.5");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", "15");
    line.setAttribute("y1", "15");
    line.setAttribute("x2", "20");
    line.setAttribute("y2", "20");
    svg.append(circle, line);
    applyLookupTriggerIconStyle(svg);
    return svg;
  }

  function lookupTriggerSheen() {
    const sheen = document.createElement("span");
    sheen.setAttribute("aria-hidden", "true");
    applyLookupTriggerSheenStyle(sheen);
    return sheen;
  }

  function ensureLiquidGlassFilter() {
    if (document.getElementById(LIQUID_GLASS_SVG_ID)) {
      return;
    }

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.id = LIQUID_GLASS_SVG_ID;
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.style.setProperty("position", "fixed", "important");
    svg.style.setProperty("width", "0", "important");
    svg.style.setProperty("height", "0", "important");
    svg.style.setProperty("overflow", "hidden", "important");
    svg.style.setProperty("pointer-events", "none", "important");

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const filter = document.createElementNS("http://www.w3.org/2000/svg", "filter");
    filter.id = LIQUID_GLASS_FILTER_ID;
    filter.setAttribute("x", "-20%");
    filter.setAttribute("y", "-20%");
    filter.setAttribute("width", "140%");
    filter.setAttribute("height", "140%");

    const turbulence = document.createElementNS("http://www.w3.org/2000/svg", "feTurbulence");
    turbulence.setAttribute("type", "fractalNoise");
    turbulence.setAttribute("baseFrequency", "0.025");
    turbulence.setAttribute("numOctaves", "2");
    turbulence.setAttribute("seed", "7");
    turbulence.setAttribute("result", "noise");

    const displacement = document.createElementNS("http://www.w3.org/2000/svg", "feDisplacementMap");
    displacement.setAttribute("in", "SourceGraphic");
    displacement.setAttribute("in2", "noise");
    displacement.setAttribute("scale", "9");
    displacement.setAttribute("xChannelSelector", "R");
    displacement.setAttribute("yChannelSelector", "G");

    filter.append(turbulence, displacement);
    defs.append(filter);
    svg.append(defs);
    document.documentElement.append(svg);
  }

  async function showManualLookupPopup(target) {
    const requestId = latestPopupRequestId + 1;
    latestPopupRequestId = requestId;
    activePopupTarget = null;
    const popup = getPopup();
    popup.dataset.state = "loading";
    popup.textContent = "Loading...";
    positionPopup(popup, target.rect);

    const lookupStartedAt = performance.now();
    const response = await lookupMessage({
      type: "OWH_LOOKUP",
      word: target.word,
      canonical: normalize(target.word),
      context: target.context
    });
    hoverLookupDurations.push(performance.now() - lookupStartedAt);
    diagnostics.timing.hoverLookupP95Ms = percentile(hoverLookupDurations, 95);

    if (requestId !== latestPopupRequestId) {
      return;
    }

    const renderStartedAt = performance.now();
    popup.dataset.cacheHit = String(Boolean(response.cacheHit));
    if (!response.ok) {
      popup.dataset.state = String(response.status ?? "error");
      popup.replaceChildren(errorNode(response, () => {
        void showManualLookupPopup(target);
      }, closePopup));
      positionPopup(popup, target.rect);
      popupRenderDurations.push(performance.now() - renderStartedAt);
      diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
      refreshDiagnostics();
      writeDiagnostics();
      return;
    }

    popup.dataset.state = "success";
    popup.replaceChildren(
      resultNode(response.result, {
        allowAdd: true,
        surface: target.word,
        onAdd: async (button) => {
          await addLookupResultToUnknown(target.word, response.result, button);
        }
      })
    );
    positionPopup(popup, target.rect);
    popupRenderDurations.push(performance.now() - renderStartedAt);
    diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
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
    const response = await lookupMessage({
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
      }, closePopup));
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

  function closeLookupTrigger() {
    activeLookupTrigger?.remove();
    activeLookupTrigger = null;
  }

  async function addLookupResultToUnknown(surface, result, button) {
    button.disabled = true;
    button.textContent = "Adding...";
    const response = await sendMessage({
      type: "OWH_ADD_UNKNOWN_WORD",
      word: surface,
      canonical: normalize(result.word ?? surface),
      definition: result
    });

    if (!response.ok) {
      button.disabled = false;
      button.textContent = "Add failed";
      return;
    }

    addVocabularyEntry(response.entry);
    await rescanForCanonical(response.entry.canonical);
    button.textContent = response.added ? "Added" : "Already added";
  }

  function addVocabularyEntry(entry) {
    if (!entry) {
      return;
    }
    const canonical = normalize(entry.canonical ?? entry.surface);
    const surfaces = new Set([entry.surface, entry.canonical, ...(entry.variants ?? [])]);
    for (const surface of surfaces) {
      const normalized = normalize(surface);
      if (!normalized) {
        continue;
      }
      vocabulary.set(normalized, {
        wordId: entry.id,
        canonical
      });
    }
  }

  async function rescanForCanonical(canonical) {
    const normalized = normalize(canonical);
    if (!normalized) {
      return;
    }
    const startedAt = performance.now();
    scanInProgress = true;
    try {
      const textNodes = collectTextNodes(document.body, { force: true });
      diagnostics.timing.wrapMs += await highlightTextNodes(textNodes, normalized);
    } catch (error) {
      diagnostics.errors.push({
        phase: "rescan",
        message: error instanceof Error ? error.message : String(error)
      });
    } finally {
      scanInProgress = false;
    }

    mutationScanDurations.push(performance.now() - startedAt);
    diagnostics.workload.mutationBatches += 1;
    diagnostics.timing.mutationScanP95Ms = percentile(mutationScanDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
  }

  function resultNode(result, options = {}) {
    const wrapper = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = result.word ?? "lookup";
    if (result.phonetic) {
      title.textContent = `${title.textContent} ${result.phonetic}`;
    }
    const definition = document.createElement("p");
    const firstDefinition = result.definitions?.[0];
    definition.textContent = firstDefinition
      ? `${firstDefinition.pos ? `${firstDefinition.pos}: ` : ""}${firstDefinition.meaning}${
          firstDefinition.translation ? ` / ${firstDefinition.translation}` : ""
        }`
      : "No definition returned.";
    const source = document.createElement("small");
    source.textContent = `source: ${result.source ?? "unknown"}`;
    wrapper.append(title, definition, source);
    if (options.allowAdd) {
      const row = document.createElement("div");
      row.style.setProperty("margin-top", "8px", "important");
      const addButton = document.createElement("button");
      addButton.type = "button";
      addButton.textContent = "Add to unknown words";
      applyButtonStyle(addButton);
      addButton.addEventListener("click", () => {
        void options.onAdd?.(addButton);
      });
      row.append(addButton);
      wrapper.append(row);
    }
    return wrapper;
  }

  function errorNode(response, onRetry, onClose) {
    const wrapper = document.createElement("div");
    const message = document.createElement("p");
    if (response.status === 401) {
      message.textContent = "Authentication required.";
    } else if (response.status === "timeout") {
      message.textContent = "Lookup timed out.";
    } else if (response.status === "extension-context") {
      message.textContent = "Extension was reloaded. Refresh this page.";
    } else {
      message.textContent = response.error ?? "Lookup failed.";
    }
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    applyButtonStyle(retry);
    retry.addEventListener("click", onRetry);

    const close = popupCloseButton(onClose);

    const actions = document.createElement("div");
    actions.style.setProperty("display", "flex", "important");
    actions.style.setProperty("gap", "8px", "important");
    actions.append(retry);
    wrapper.append(close);
    wrapper.append(message, actions);
    return wrapper;
  }

  function popupCloseButton(onClose) {
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "x";
    close.setAttribute("aria-label", "Close");
    applyPopupCloseButtonStyle(close);
    close.addEventListener("click", onClose);
    return close;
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
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("width", "min(320px, calc(100vw - 16px))", "important");
    style.setProperty("min-height", "44px", "important");
    style.setProperty("padding", "10px 34px 10px 12px", "important");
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

  function applyPopupCloseButtonStyle(button) {
    const style = button.style;
    style.setProperty("position", "absolute", "important");
    style.setProperty("top", "6px", "important");
    style.setProperty("right", "6px", "important");
    style.setProperty("width", "22px", "important");
    style.setProperty("height", "22px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("color", "#475569", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "16px/1 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("padding", "0", "important");
  }

  function applyLookupTriggerStyle(button) {
    const style = button.style;
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("overflow", "hidden", "important");
    style.setProperty("border", "1px solid rgba(255, 255, 255, 0.58)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty(
      "background",
      "rgba(255, 255, 255, 0.12)",
      "important"
    );
    style.setProperty("backdrop-filter", `url(#${LIQUID_GLASS_FILTER_ID}) blur(14px) saturate(1.85) contrast(1.06)`, "important");
    style.setProperty("-webkit-backdrop-filter", `url(#${LIQUID_GLASS_FILTER_ID}) blur(14px) saturate(1.85) contrast(1.06)`, "important");
    style.setProperty("color", "rgba(8, 47, 73, 0.88)", "important");
    style.setProperty(
      "box-shadow",
      "0 8px 24px rgba(15, 23, 42, 0.20), inset 0 1px 1px rgba(255, 255, 255, 0.86), inset 0 -10px 16px rgba(255, 255, 255, 0.10), inset 0 0 0 1px rgba(255, 255, 255, 0.24)",
      "important"
    );
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("width", "34px", "important");
    style.setProperty("height", "34px", "important");
    style.setProperty("padding", "0", "important");
  }

  function applyLookupTriggerIconStyle(svg) {
    const style = svg.style;
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("width", "17px", "important");
    style.setProperty("height", "17px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2.4", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("filter", "drop-shadow(0 1px 0 rgba(255, 255, 255, 0.46))", "important");
  }

  function applyLookupTriggerSheenStyle(sheen) {
    const style = sheen.style;
    style.setProperty("position", "absolute", "important");
    style.setProperty("inset", "1px", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty(
      "background",
      "radial-gradient(circle at 32% 24%, rgba(255, 255, 255, 0.78), rgba(255, 255, 255, 0.18) 34%, rgba(255, 255, 255, 0) 68%)",
      "important"
    );
    style.setProperty("pointer-events", "none", "important");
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
        color: #111827 !important;
        cursor: help !important;
        opacity: 1 !important;
        padding: 0 1px !important;
        text-shadow: none !important;
        -webkit-text-fill-color: #111827 !important;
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

  function positionLookupTrigger(button, rect) {
    const margin = 8;
    const top = Math.max(margin, Math.min(window.innerHeight - button.offsetHeight - margin, rect.top - button.offsetHeight - 4));
    const left = Math.max(margin, Math.min(window.innerWidth - button.offsetWidth - margin, rect.left));
    button.style.top = `${top}px`;
    button.style.left = `${left}px`;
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

  function textContextForNode(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const text = element?.closest?.("p, li, article, section, main")?.textContent ?? element?.textContent ?? "";
    return text.replace(/\s+/g, " ").trim().slice(0, 280);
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
