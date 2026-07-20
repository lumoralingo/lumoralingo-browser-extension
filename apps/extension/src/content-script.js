(() => {
  const HIGHLIGHT_CLASS = "owh-highlight";
  const DIAGNOSTICS_ID = "__owh_diagnostics__";
  const EXPECTED_ID = "owh-expected";
  const SHADOW_STYLE_ID = "__owh_shadow_style__";
  const LIQUID_GLASS_FILTER_ID = "__owh_liquid_glass_filter__";
  const LIQUID_GLASS_POPUP_FILTER_ID = "__owh_liquid_glass_popup_filter__";
  const LIQUID_GLASS_SVG_ID = "__owh_liquid_glass_svg__";
  const QUICK_MARK_KNOWN_USED_KEY = "quickMarkKnownUsed";
  const CORE = globalThis.__OWH_CORE_HIGHLIGHTER__ ?? null;
  const TOKEN_RE = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);
  const MUTATION_DEBOUNCE_MS = 40;
  const SELECTION_LOOKUP_DEBOUNCE_MS = 80;
  const HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS = 140;
  const MAX_SELECTION_LOOKUP_CHARS = 500;
  const WRAP_CHUNK_TEXT_NODE_COUNT = 100;

  let diagnosticsEnabled = false;
  let vocabulary = new Map();
  let highlightMatcher = { words: vocabulary, phrases: new Map() };
  let entrySourceByCanonical = new Map();
  let masteredEntries = new Set();
  let wordbookSource = "local";
  let occurrenceIndex = 0;
  let mutationTimer = 0;
  let scanInProgress = false;
  let latestPopupRequestId = 0;
  let activePopupTarget = null;
  let activeLookupTrigger = null;
  let activeLookupTriggerSignature = "";
  let activeLookupHighlightTarget = null;
  let lookupTriggerCloseTimer = 0;
  let quickMarkKnownUsed = false;
  let highlightingDisabled = false;
  let highlightLookupHandlersInstalled = false;
  let doubleClickLookupInstalled = false;
  let popupDismissHandlersInstalled = false;
  let selectionLookupTimer = 0;
  let activeLookupCancel = null;
  let contextProgressFrame = 0;
  let pendingContextProgress = null;
  let contextExplanationInstance = 0;
  let suppressHoverLookupUntil = 0;
  let learningOperationIndex = 0;

  const pendingMutationRoots = new Set();
  const pendingLearningMutations = new Map();
  const scannedTextNodes = new WeakSet();
  const mutationScanDurations = [];
  const hoverLookupDurations = [];
  const popupRenderDurations = [];
  const observedMutationRoots = new WeakSet();
  const popupAnchorRects = new WeakMap();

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

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "OWH_SITE_HIGHLIGHTING_DISABLED") {
      disableHighlightingForCurrentPage();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "OWH_SITE_HIGHLIGHTING_ENABLED") {
      void enableHighlightingForCurrentPage();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "OWH_HIGHLIGHT_STATE_UPDATED") {
      void applyHighlightStateUpdate(message);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }
    if (changes[QUICK_MARK_KNOWN_USED_KEY]) {
      quickMarkKnownUsed = changes[QUICK_MARK_KNOWN_USED_KEY].newValue === true;
    }
    if (!changes.siteBlocklist) {
      return;
    }
    const blocklist = arrayOfStrings(changes.siteBlocklist.newValue);
    if (blocklist.includes(location.hostname)) {
      disableHighlightingForCurrentPage();
    } else if (highlightingDisabled) {
      void enableHighlightingForCurrentPage();
    }
  });

  void initialize();

  async function initialize() {
    const totalStartedAt = performance.now();
    try {
      await loadQuickMarkKnownPreference();
      installMutationObserver();
      installOpenShadowRootObservers(document.body);
      installHighlightLookupHandlers();
      installDoubleClickLookup();
      installPopupDismissHandlers();

      await loadAndApplyWordbook(totalStartedAt);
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

  async function loadQuickMarkKnownPreference() {
    try {
      const stored = await chrome.storage.local.get([QUICK_MARK_KNOWN_USED_KEY]);
      quickMarkKnownUsed = stored[QUICK_MARK_KNOWN_USED_KEY] === true;
    } catch (error) {
      console.warn("[LumoraLingo] Unable to read the quick Mark Known preference.", error);
    }
  }

  function rememberQuickMarkKnownUse() {
    if (quickMarkKnownUsed) {
      return;
    }
    quickMarkKnownUsed = true;
    void Promise.resolve(
      chrome.storage.local.set({ [QUICK_MARK_KNOWN_USED_KEY]: true })
    ).catch((error) => {
      console.warn("[LumoraLingo] Unable to save the quick Mark Known preference.", error);
    });
  }

  async function loadAndApplyWordbook(totalStartedAt = performance.now(), options = {}) {
    const wordbookResponse = await sendMessage({
      type: "OWH_GET_WORDBOOK",
      site: location.href
    });

    diagnosticsEnabled = Boolean(wordbookResponse.diagnosticsEnabled);
    diagnostics.timing.wordbookFetchMs = Number(wordbookResponse.wordbookFetchMs ?? 0);

    if (!wordbookResponse.ok) {
      if (wordbookResponse.disabled) {
        highlightingDisabled = true;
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

    highlightingDisabled = false;
    wordbookSource = String(wordbookResponse.source ?? wordbookResponse.wordbook?.source ?? "local");
    diagnostics.revision = wordbookResponse.wordbook.revision;
    const vocabStartedAt = performance.now();
    applyWordbookEntries(wordbookResponse.wordbook);
    diagnostics.timing.vocabBuildMs = performance.now() - vocabStartedAt;

    if (options.reconcile) {
      unwrapHighlights();
    }
    await scanRoot(document.body, "initial", { force: true });
    installMutationObserver();
    installOpenShadowRootObservers(document.body);
    diagnostics.timing.totalMs = performance.now() - totalStartedAt;

    refreshDiagnostics();
    writeDiagnostics();
  }

  async function applyHighlightStateUpdate(message) {
    logLearningEvent("state-update:start", {
      operationId: message?.operationId ?? null,
      incomingRevision: message?.revision ?? message?.wordbook?.revision ?? null,
      currentRevision: diagnostics.revision,
      reset: Boolean(message?.reset),
      hasInlineWordbook: Boolean(message?.wordbook)
    });
    if (message?.reset) {
      pendingLearningMutations.clear();
      diagnostics.revision = null;
      wordbookSource = "local";
      applyWordbookEntries({ words: [], phrases: [] });
      unwrapHighlights();
      await loadAndApplyWordbook(performance.now());
      return;
    }
    if (highlightingDisabled) {
      return;
    }
    const nextRevision = message?.revision ?? message?.wordbook?.revision ?? null;
    if (nextRevision && nextRevision === diagnostics.revision) {
      logLearningEvent("state-update:skipped", {
        operationId: message?.operationId ?? null,
        revision: nextRevision,
        reason: "revision-already-selected"
      });
      return;
    }
    if (message?.wordbook) {
      wordbookSource = String(message.source ?? message.wordbook.source ?? wordbookSource);
      diagnostics.revision = message.wordbook.revision ?? nextRevision;
      applyWordbookEntries(message.wordbook);
      unwrapHighlights();
      await scanRoot(document.body, "revision", { force: true });
      refreshDiagnostics();
      writeDiagnostics();
      logLearningEvent("state-update:complete", {
        operationId: message?.operationId ?? null,
        revision: diagnostics.revision,
        highlightCount: collectMatchingElements(`.${HIGHLIGHT_CLASS}`).length
      });
      return;
    }
    await loadAndApplyWordbook(performance.now(), { reconcile: true });
  }

  function applyWordbookEntries(wordbook) {
    const words = Array.isArray(wordbook?.words) ? wordbook.words : [];
    const phrases = Array.isArray(wordbook?.phrases) ? wordbook.phrases : [];
    if (CORE?.buildHighlightMatcher) {
      highlightMatcher = CORE.buildHighlightMatcher({ words, phrases });
      vocabulary = highlightMatcher.words;
    } else {
      vocabulary = buildVocabulary([...words, ...phrases]);
      highlightMatcher = { words: vocabulary, phrases: new Map() };
    }
    entrySourceByCanonical = buildEntrySources([...words, ...phrases]);
    masteredEntries = new Set([
      ...(Array.isArray(wordbook?.mastered?.words) ? wordbook.mastered.words : []),
      ...(Array.isArray(wordbook?.mastered?.phrases) ? wordbook.mastered.phrases : [])
    ].map(normalize).filter(Boolean));
    applyPendingLearningMutations(wordbook?.revision ?? null);
  }

  function applyPendingLearningMutations(revision) {
    for (const [canonical, pending] of pendingLearningMutations) {
      const inVocabulary = vocabulary.has(canonical) || highlightMatcher.phrases.has(canonical);
      const isMastered = masteredEntries.has(canonical);
      const confirmed = pending.state === "learning"
        ? inVocabulary && !isMastered
        : !inVocabulary && isMastered;
      if (confirmed) {
        pendingLearningMutations.delete(canonical);
        logLearningEvent("pending-state:confirmed", {
          operationId: pending.operationId,
          action: pending.state,
          canonical,
          revision
        });
        continue;
      }
      if (pending.state === "learning") {
        masteredEntries.delete(canonical);
        addVocabularyEntry(pending.entry);
      } else {
        removeVocabularyEntry(canonical);
        masteredEntries.add(canonical);
      }
      logLearningEvent("pending-state:overlaid", {
        operationId: pending.operationId,
        action: pending.state,
        canonical,
        revision
      });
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

  function lookupMessage(message, onProgress) {
    cancelActiveLookup();
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${latestPopupRequestId}`;
      let port;
      let settled = false;

      const finish = (response) => {
        if (settled) {
          return;
        }
        settled = true;
        if (activeLookupCancel === cancel) {
          activeLookupCancel = null;
        }
        try {
          port?.disconnect();
        } catch {
          // The service worker already closed the port.
        }
        resolve(response);
      };

      const cancel = () => {
        if (settled) {
          return;
        }
        try {
          port?.postMessage({
            type: "OWH_LOOKUP_STREAM_CANCEL",
            requestId
          });
        } catch {
          // The page or extension context already closed the port.
        }
        finish({
          ok: false,
          status: "cancelled",
          error: "Lookup cancelled."
        });
      };

      try {
        port = chrome.runtime.connect({ name: "owh-lookup-stream" });
        activeLookupCancel = cancel;
        port.onMessage.addListener((streamMessage) => {
          if (String(streamMessage?.requestId ?? "") !== requestId) {
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_START" && streamMessage.plan) {
            onProgress?.({ kind: "start", plan: streamMessage.plan });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_PROVIDER_RESULT" && streamMessage.providerResult) {
            onProgress?.({ kind: "provider", providerResult: streamMessage.providerResult });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_PROGRESS" && streamMessage.contextExplanation) {
            onProgress?.({ kind: "context-progress", contextExplanation: streamMessage.contextExplanation });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_CONTEXT_RESULT" && streamMessage.response) {
            onProgress?.({ kind: "context-result", response: streamMessage.response });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_COMPLETE") {
            finish(streamMessage.response ?? {
              ok: false,
              status: "runtime-error",
              error: "The lookup stream ended without a response."
            });
          }
        });
        port.onDisconnect.addListener(() => {
          if (settled) {
            return;
          }
          const messageText = chrome.runtime.lastError?.message ?? "The lookup stream disconnected.";
          finish({
            ok: false,
            status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
            error: messageText
          });
        });
        port.postMessage({
          ...message,
          type: "OWH_LOOKUP_STREAM",
          requestId
        });
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        finish({
          ok: false,
          status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
          error: messageText
        });
      }
    });
  }

  function cancelActiveLookup() {
    const cancel = activeLookupCancel;
    activeLookupCancel = null;
    cancel?.();
    cancelScheduledContextProgress();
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

  function buildEntrySources(words) {
    const sources = new Map();
    for (const word of words) {
      const canonical = normalize(word.surface ?? word.canonical);
      if (!canonical) {
        continue;
      }
      sources.set(canonical, word.source === "unfamiliar" ? "unfamiliar" : word.source === "wordbook" ? "wordbook" : "local");
    }
    return sources;
  }

  function isLumoraWordbook() {
    return wordbookSource === "lumoralingo";
  }

  function installMutationObserver(root = document.documentElement) {
    if (!root || observedMutationRoots.has(root)) {
      return;
    }

    const observer = new MutationObserver((mutations) => {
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
          if (
            activeLookupHighlightTarget &&
            (node === activeLookupHighlightTarget || node.contains?.(activeLookupHighlightTarget))
          ) {
            closeLookupTrigger();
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
    if (highlightingDisabled) {
      return;
    }
    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(async () => {
      if (highlightingDisabled) {
        return;
      }
      if (scanInProgress) {
        scheduleMutationScan();
        return;
      }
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

  async function scanRoot(root, phase, options = {}) {
    if (highlightingDisabled) {
      return;
    }
    const scanStartedAt = performance.now();
    const textNodes = collectTextNodes(root, { force: Boolean(options.force), observeShadowRoots: phase !== "initial" });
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
        element.hasAttribute("data-owh-quick-actions") ||
        element.hasAttribute("data-owh-lookup-trigger")
    );
  }

  async function highlightTextNodes(textNodes, onlyCanonical = null) {
    if (highlightingDisabled) {
      return 0;
    }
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
          highlight.tabIndex = 0;
          highlight.setAttribute("role", "button");
          highlight.setAttribute("aria-label", `Look up ${match.text}`);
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
    if (highlightingDisabled) {
      return [];
    }
    if (CORE?.findTextMatches) {
      return CORE.findTextMatches(text, highlightMatcher, { onlyCanonical }).map((match) => ({
        start: match.start,
        end: match.end,
        text: match.text,
        wordId: match.wordId,
        canonical: match.canonical
      }));
    }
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

  function installHighlightLookupHandlers() {
    if (highlightLookupHandlersInstalled) {
      return;
    }
    highlightLookupHandlersInstalled = true;
    document.addEventListener(
      "mouseover",
      (event) => {
        if (performance.now() < suppressHoverLookupUntil) {
          return;
        }
        const target = highlightTargetFromEvent(event);
        if (target) {
          cancelHighlightActionsClose();
          showHighlightLookupTrigger(target);
        }
      },
      true
    );

    document.addEventListener(
      "mouseout",
      (event) => {
        const target = highlightTargetFromEvent(event);
        if (!target || target !== activeLookupHighlightTarget) {
          return;
        }
        const relatedTarget = event.relatedTarget;
        if (
          relatedTarget instanceof Node &&
          (target.contains(relatedTarget) || activeLookupTrigger?.contains(relatedTarget))
        ) {
          return;
        }
        scheduleHighlightActionsClose();
      },
      true
    );

    document.addEventListener(
      "focusin",
      (event) => {
        const target = highlightTargetFromEvent(event);
        if (target) {
          cancelHighlightActionsClose();
          showHighlightLookupTrigger(target);
        }
      },
      true
    );

    document.addEventListener(
      "click",
      (event) => {
        const target = highlightTargetFromEvent(event);
        if (
          !target ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        showHighlightLookupTrigger(target);
      },
      true
    );

    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }
        const target = highlightTargetFromEvent(event);
        if (!target) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        openHighlightPopup(target);
      },
      true
    );
  }

  function highlightTargetFromEvent(event) {
    for (const node of event.composedPath?.() ?? []) {
      if (node instanceof Element && node.classList.contains(HIGHLIGHT_CLASS)) {
        return node;
      }
    }
    return event.target instanceof Element ? event.target.closest(`.${HIGHLIGHT_CLASS}`) : null;
  }

  function openHighlightPopup(target) {
    const popup = document.querySelector("[data-owh-popup]");
    if (activePopupTarget === target && popup) {
      positionPopup(popup, target.getBoundingClientRect());
      return;
    }
    void showPopup(target);
  }

  function showHighlightLookupTrigger(target) {
    showLookupTrigger({
      word: target.dataset.owhWord ?? target.textContent ?? "",
      canonical: target.dataset.owhCanonical ?? "",
      kind: "word",
      rect: target.getBoundingClientRect(),
      context: nearestSentence(target),
      allowAdd: false,
      highlightTarget: target
    });
  }

  function installDoubleClickLookup() {
    if (doubleClickLookupInstalled) {
      return;
    }
    doubleClickLookupInstalled = true;
    document.addEventListener(
      "dblclick",
      (event) => {
        window.clearTimeout(selectionLookupTimer);
        if (isLookupUiEvent(event)) {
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
        if (isLookupUiEvent(event)) {
          window.clearTimeout(selectionLookupTimer);
          return;
        }
        scheduleSelectionLookupTrigger({ x: event.clientX, y: event.clientY });
      },
      true
    );

    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          window.clearTimeout(selectionLookupTimer);
          closeLookupTrigger();
          closePopup();
        }
      },
      true
    );

    document.addEventListener(
      "keyup",
      (event) => {
        if (event.key === "Escape") {
          return;
        }
        if (isLookupUiEvent(event)) {
          window.clearTimeout(selectionLookupTimer);
          return;
        }
        scheduleSelectionLookupTrigger();
      },
      true
    );
  }

  function isLookupUiEvent(event) {
    return (event.composedPath?.() ?? []).some(
      (node) =>
        node instanceof Element &&
        (node.hasAttribute("data-owh-popup") || node.hasAttribute("data-owh-quick-actions"))
    );
  }

  function installPopupDismissHandlers() {
    if (popupDismissHandlersInstalled) {
      return;
    }
    popupDismissHandlersInstalled = true;
    document.addEventListener(
      "pointerdown",
      (event) => {
        const target = event.target;
        const popup = document.querySelector("[data-owh-popup]");
        if (!(target instanceof Element)) {
          return;
        }
        const lookupActionsTarget = target.closest?.("[data-owh-quick-actions]");
        if (!lookupActionsTarget) {
          window.clearTimeout(selectionLookupTimer);
          closeLookupTrigger();
        }
        if (!popup) {
          return;
        }
        if (
          popup.contains(target) ||
          target.closest?.(`.${HIGHLIGHT_CLASS}`) ||
          lookupActionsTarget
        ) {
          return;
        }
        closePopup();
      },
      true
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

    return {
      word: token.text,
      rect: rectForRange(range, event.clientX, event.clientY),
      context: textContextForNode(range.startContainer)
    };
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

    const rect = rectForSelectionRange(range, anchorPoint);
    if (!rect) {
      return null;
    }
    const isWord = isSingleToken(text);
    return {
      word: text,
      kind: isWord ? "word" : "selection",
      rect,
      context: isWord ? textContextForNode(range.commonAncestorContainer) : text,
      allowAdd: isWord
    };
  }

  function showLookupTrigger(target) {
    cancelHighlightActionsClose();
    const showMarkKnown = Boolean(
      target.highlightTarget &&
      learningActionsFor(target.canonical).some((action) => action.action === "mark-known")
    );
    const showMarkKnownLabel = showMarkKnown && !quickMarkKnownUsed;
    const signature = lookupTriggerSignature(target, { showMarkKnown, showMarkKnownLabel });
    if (activeLookupTrigger?.isConnected && activeLookupTriggerSignature === signature) {
      activeLookupHighlightTarget = target.highlightTarget ?? null;
      positionLookupTrigger(activeLookupTrigger, target.rect);
      return;
    }

    closeLookupTrigger();
    const glassWidth = showMarkKnown ? showMarkKnownLabel ? 149 : 69 : 36;
    const glassFilterId = ensureLiquidGlassFilter(glassWidth);
    const actions = document.createElement("div");
    actions.setAttribute("data-owh-quick-actions", "");
    actions.setAttribute("role", "toolbar");
    actions.setAttribute("aria-label", "Word actions");
    const glassTone = lookupSurfaceTone(target);
    actions.dataset.owhGlassTone = glassTone;
    actions.dataset.owhMarkKnownLabel = showMarkKnown
      ? showMarkKnownLabel ? "expanded" : "compact"
      : "none";
    applyLookupActionsStyle(actions, glassTone, glassFilterId, glassWidth);
    actions.append(lookupTriggerSheen(glassTone));

    const button = document.createElement("button");
    button.type = "button";
    button.replaceChildren(lookupTriggerIcon());
    button.setAttribute("data-owh-lookup-trigger", "");
    button.dataset.owhLookupKind = target.kind ?? "word";
    const label = target.kind === "selection" ? "Translate selection" : `Look up ${target.word}`;
    button.setAttribute("aria-label", label);
    button.title = label;
    applyLookupTriggerStyle(button);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      window.clearTimeout(selectionLookupTimer);
      suppressHoverLookupUntil = performance.now() + 400;
      closeLookupTrigger();
      if (target.highlightTarget?.isConnected) {
        void showPopup(target.highlightTarget);
      } else {
        void showManualLookupPopup(target);
      }
    });
    actions.append(button);

    if (showMarkKnown) {
      const markKnownButton = document.createElement("button");
      markKnownButton.type = "button";
      markKnownButton.setAttribute("data-owh-mark-known-trigger", "");
      markKnownButton.dataset.owhState = "ready";
      const markKnownLabel = document.createElement("span");
      markKnownLabel.setAttribute("data-owh-quick-action-label", "");
      markKnownLabel.textContent = "Mark Known";
      applyQuickActionLabelStyle(markKnownLabel, showMarkKnownLabel);
      markKnownButton.replaceChildren(markKnownTriggerIcon(), markKnownLabel);
      markKnownButton.setAttribute("aria-label", `Mark ${target.word} as known`);
      markKnownButton.title = `Mark ${target.word} as known`;
      applyQuickMarkKnownStyle(markKnownButton, showMarkKnownLabel);
      markKnownButton.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        rememberQuickMarkKnownUse();
        const succeeded = await runLearningAction("mark-known", {
          surface: target.word,
          canonical: target.canonical,
          button: markKnownButton,
          quickAction: true
        });
        if (succeeded && activeLookupTrigger === actions) {
          closeLookupTrigger();
        }
      });
      actions.append(lookupActionDivider(glassTone), markKnownButton);
    }

    if (target.highlightTarget) {
      actions.addEventListener("pointerenter", cancelHighlightActionsClose);
      actions.addEventListener("pointerleave", (event) => {
        if (
          event.relatedTarget instanceof Node &&
          target.highlightTarget?.contains(event.relatedTarget)
        ) {
          return;
        }
        scheduleHighlightActionsClose();
      });
    }

    document.documentElement.append(actions);
    activeLookupTrigger = actions;
    activeLookupTriggerSignature = signature;
    activeLookupHighlightTarget = target.highlightTarget ?? null;
    positionLookupTrigger(actions, target.rect);
  }

  function lookupTriggerSignature(target, options = {}) {
    const rect = target.rect ?? {};
    return [
      target.kind ?? "word",
      target.word,
      options.showMarkKnown ? "mark-known" : "lookup-only",
      options.showMarkKnownLabel ? "expanded" : "compact",
      Math.round(rect.left ?? 0),
      Math.round(rect.top ?? 0),
      Math.round(rect.width ?? 0),
      Math.round(rect.height ?? 0)
    ].join("|");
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

  function markKnownTriggerIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "8.5");
    const check = document.createElementNS("http://www.w3.org/2000/svg", "path");
    check.setAttribute("d", "m8 12.5 2.6 2.5 5.5-6");
    svg.append(circle, check);
    applyLookupTriggerIconStyle(svg);
    return svg;
  }

  function cancelHighlightActionsClose() {
    window.clearTimeout(lookupTriggerCloseTimer);
    lookupTriggerCloseTimer = 0;
  }

  function scheduleHighlightActionsClose() {
    if (!activeLookupHighlightTarget) {
      return;
    }
    cancelHighlightActionsClose();
    lookupTriggerCloseTimer = window.setTimeout(() => {
      if (
        activeLookupHighlightTarget?.matches(":hover") ||
        activeLookupTrigger?.matches(":hover")
      ) {
        return;
      }
      closeLookupTrigger();
    }, HIGHLIGHT_ACTIONS_CLOSE_DELAY_MS);
  }

  function lookupTriggerSheen(tone) {
    const sheen = document.createElement("span");
    sheen.setAttribute("aria-hidden", "true");
    applyLookupTriggerSheenStyle(sheen, tone);
    return sheen;
  }

  function lookupActionDivider(tone) {
    const divider = document.createElement("span");
    divider.setAttribute("aria-hidden", "true");
    divider.setAttribute("data-owh-quick-action-divider", "");
    applyLookupActionDividerStyle(divider, tone);
    return divider;
  }

  function lookupSurfaceTone(target) {
    const rect = target.rect ?? {};
    const x = Math.max(
      0,
      Math.min(window.innerWidth - 1, Number(rect.left ?? 0) + Number(rect.width ?? 0) / 2)
    );
    const y = Math.max(
      0,
      Math.min(window.innerHeight - 1, Number(rect.top ?? 0) + Number(rect.height ?? 0) / 2)
    );
    const pointTarget = document.elementFromPoint(x, y);
    let element = target.highlightTarget?.parentElement ?? (pointTarget instanceof Element ? pointTarget : null);
    let red = 0;
    let green = 0;
    let blue = 0;
    let opacity = 0;

    while (element && opacity < 0.98) {
      const color = parseCssRgb(getComputedStyle(element).backgroundColor);
      if (color && color.alpha > 0) {
        const contribution = color.alpha * (1 - opacity);
        red += color.red * contribution;
        green += color.green * contribution;
        blue += color.blue * contribution;
        opacity += contribution;
      }
      const root = element.getRootNode();
      element = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }

    const rootColorScheme = getComputedStyle(document.documentElement).colorScheme.toLowerCase();
    const supportedSchemes = rootColorScheme.split(/\s+/);
    const supportsDark = supportedSchemes.includes("dark");
    const supportsLight = supportedSchemes.includes("light");
    const darkFallback = supportsDark && (
      !supportsLight || window.matchMedia("(prefers-color-scheme: dark)").matches
    );
    const fallback = darkFallback ? 18 : 255;
    red += fallback * (1 - opacity);
    green += fallback * (1 - opacity);
    blue += fallback * (1 - opacity);

    return relativeLuminance(red, green, blue) < 0.24 ? "dark" : "light";
  }

  function parseCssRgb(value) {
    const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
    if (channels.length < 3 || channels.some((channel) => !Number.isFinite(channel))) {
      return null;
    }
    return {
      red: channels[0],
      green: channels[1],
      blue: channels[2],
      alpha: Math.max(0, Math.min(1, channels[3] ?? 1))
    };
  }

  function relativeLuminance(red, green, blue) {
    const [r, g, b] = [red, green, blue].map((channel) => {
      const value = Math.max(0, Math.min(255, channel)) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function ensureLiquidGlassFilter(width) {
    const height = 36;
    const filterId = `${LIQUID_GLASS_FILTER_ID}_${width}`;
    if (document.getElementById(filterId)) {
      return filterId;
    }
    const mapUrl = liquidGlassDisplacementMap(width, height, {
      radius: height / 2,
      edgeDepth: 5,
      resolution: 2
    });
    if (!mapUrl) {
      return "";
    }
    installLiquidGlassFilter(filterId, width, height, mapUrl, [9.2, 8.6, 8]);
    return filterId;
  }

  function refreshPopupLiquidGlassFilter(popup) {
    const width = Math.round(popup.offsetWidth);
    const height = Math.round(popup.offsetHeight);
    if (width <= 0 || height <= 0) {
      return;
    }
    const signature = `${width}x${height}`;
    if (popup.dataset.owhGlassFilterSize === signature) {
      return;
    }
    const mapUrl = liquidGlassDisplacementMap(width, height, {
      radius: Math.min(20, width / 2, height / 2),
      edgeDepth: 8,
      resolution: 1
    });
    if (!mapUrl) {
      return;
    }
    installLiquidGlassFilter(LIQUID_GLASS_POPUP_FILTER_ID, width, height, mapUrl, [14, 13, 12]);
    popup.dataset.owhGlassFilterSize = signature;
    const backdropFilter = `blur(0.5px) url(#${LIQUID_GLASS_POPUP_FILTER_ID}) blur(5px) saturate(1.16) brightness(1.02)`;
    popup.style.setProperty("backdrop-filter", backdropFilter, "important");
    popup.style.setProperty("-webkit-backdrop-filter", backdropFilter, "important");
  }

  function installLiquidGlassFilter(filterId, width, height, mapUrl, scales) {
    document.getElementById(filterId)?.remove();
    const svg = ensureLiquidGlassSvg();
    const filter = liquidGlassSvgElement("filter", {
      id: filterId,
      x: 0,
      y: 0,
      width,
      height,
      filterUnits: "userSpaceOnUse",
      primitiveUnits: "userSpaceOnUse",
      "color-interpolation-filters": "sRGB"
    });
    const map = liquidGlassSvgElement("feImage", {
      href: mapUrl,
      x: 0,
      y: 0,
      width,
      height,
      preserveAspectRatio: "none",
      result: "owh-glass-map"
    });
    const channel = (name, scale, values) => {
      const displaced = liquidGlassSvgElement("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "owh-glass-map",
        scale,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: `owh-glass-${name}-source`
      });
      const matrix = liquidGlassSvgElement("feColorMatrix", {
        in: `owh-glass-${name}-source`,
        type: "matrix",
        values,
        result: `owh-glass-${name}`
      });
      return [displaced, matrix];
    };
    const red = channel("red", scales[0], "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0");
    const green = channel("green", scales[1], "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0");
    const blue = channel("blue", scales[2], "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0");
    const redGreen = liquidGlassSvgElement("feBlend", {
      in: "owh-glass-red",
      in2: "owh-glass-green",
      mode: "screen",
      result: "owh-glass-red-green"
    });
    const output = liquidGlassSvgElement("feBlend", {
      in: "owh-glass-red-green",
      in2: "owh-glass-blue",
      mode: "screen"
    });

    filter.append(map, ...red, ...green, ...blue, redGreen, output);
    svg.querySelector("defs")?.append(filter);
  }

  function ensureLiquidGlassSvg() {
    let svg = document.getElementById(LIQUID_GLASS_SVG_ID);
    if (svg) {
      return svg;
    }
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.id = LIQUID_GLASS_SVG_ID;
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.style.setProperty("position", "fixed", "important");
    svg.style.setProperty("width", "0", "important");
    svg.style.setProperty("height", "0", "important");
    svg.style.setProperty("overflow", "hidden", "important");
    svg.style.setProperty("pointer-events", "none", "important");
    svg.append(document.createElementNS("http://www.w3.org/2000/svg", "defs"));
    document.documentElement.append(svg);
    return svg;
  }

  function liquidGlassSvgElement(name, attributes = {}) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) {
      node.setAttribute(key, String(value));
    }
    return node;
  }

  function liquidGlassDisplacementMap(width, height, options = {}) {
    const resolution = options.resolution ?? 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * resolution;
    canvas.height = height * resolution;
    const context = canvas.getContext("2d");
    if (!context) {
      return "";
    }

    const pixels = context.createImageData(canvas.width, canvas.height);
    const radius = Math.max(1, Math.min(options.radius ?? height / 2, width / 2, height / 2));
    const edgeDepth = Math.max(1, Math.min(options.edgeDepth ?? 5, radius));
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    for (let pixelY = 0; pixelY < canvas.height; pixelY += 1) {
      const y = (pixelY + 0.5) / resolution;
      for (let pixelX = 0; pixelX < canvas.width; pixelX += 1) {
        const x = (pixelX + 0.5) / resolution;
        const relativeX = x - halfWidth;
        const relativeY = y - halfHeight;
        const quadrantX = Math.abs(relativeX) - (halfWidth - radius);
        const quadrantY = Math.abs(relativeY) - (halfHeight - radius);
        const outsideX = Math.max(quadrantX, 0);
        const outsideY = Math.max(quadrantY, 0);
        const signedDistance = Math.hypot(outsideX, outsideY) + Math.min(Math.max(quadrantX, quadrantY), 0) - radius;
        const distanceFromEdge = -signedDistance;
        let normalX;
        let normalY;
        if (quadrantX > 0 && quadrantY > 0) {
          const length = Math.hypot(quadrantX, quadrantY) || 1;
          normalX = Math.sign(relativeX) * quadrantX / length;
          normalY = Math.sign(relativeY) * quadrantY / length;
        } else if (quadrantX > quadrantY) {
          normalX = Math.sign(relativeX) || 1;
          normalY = 0;
        } else {
          normalX = 0;
          normalY = Math.sign(relativeY) || 1;
        }

        const offset = (pixelY * canvas.width + pixelX) * 4;
        let red = 128;
        let green = 128;
        if (distanceFromEdge >= 0 && distanceFromEdge < edgeDepth) {
          const edgeFade = Math.min(1, distanceFromEdge / 0.75);
          const depthRatio = distanceFromEdge / edgeDepth;
          const refraction = edgeFade * (1 - depthRatio) ** 0.7;
          red += -normalX * refraction * 127;
          green += -normalY * refraction * 127;
        }
        pixels.data[offset] = Math.max(0, Math.min(255, Math.round(red)));
        pixels.data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
        pixels.data[offset + 2] = 128;
        pixels.data[offset + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png");
  }

  async function showManualLookupPopup(target) {
    const requestId = latestPopupRequestId + 1;
    latestPopupRequestId = requestId;
    activePopupTarget = null;
    const popup = getPopup(target);
    popup.dataset.state = "loading";
    popup.dataset.providerState = "loading";
    popup.dataset.contextState = "loading";
    popup.dataset.streamUpdates = "0";
    popup.replaceChildren(lookupProgressNode());
    positionPopup(popup, target.rect);

    const lookupStartedAt = performance.now();
    const canonical = normalize(target.canonical ?? target.word);
    const response = await lookupMessage({
      type: "OWH_LOOKUP",
      word: target.word,
      canonical,
      context: target.context,
      lookupKind: target.kind ?? "word"
    }, (update) => {
      handleLookupProgress({
        requestId,
        popup,
        update,
        rect: () => target.rect
      });
    });
    cancelScheduledContextProgress(requestId);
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
      }));
      positionPopup(popup, target.rect);
      popupRenderDurations.push(performance.now() - renderStartedAt);
      diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
      refreshDiagnostics();
      writeDiagnostics();
      return;
    }

    popup.dataset.state = "success";
    const surface = target.word;
    completeLookupPopup(popup, response.result, {
      learningActions: learningActionsFor(canonical, {
        allowAdd: Boolean(target.allowAdd ?? isSingleToken(target.word))
      }),
      onLearningAction: async (action, button) => {
        await runLearningAction(action, {
          surface,
          canonical,
          result: response.result,
          context: target.context,
          button
        });
      }
    });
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
    const popup = getPopup({
      rect: target.getBoundingClientRect(),
      highlightTarget: target
    });
    popup.dataset.state = "loading";
    popup.dataset.providerState = "loading";
    popup.dataset.contextState = "loading";
    popup.dataset.streamUpdates = "0";
    popup.replaceChildren(lookupProgressNode());
    positionPopup(popup, target.getBoundingClientRect());

    const lookupStartedAt = performance.now();
    const canonical = target.dataset.owhCanonical;
    const response = await lookupMessage({
      type: "OWH_LOOKUP",
      word: target.dataset.owhWord,
      canonical,
      context: nearestSentence(target)
    }, (update) => {
      handleLookupProgress({
        requestId,
        popup,
        update,
        rect: () => target.getBoundingClientRect()
      });
    });
    cancelScheduledContextProgress(requestId);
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
    const surface = target.dataset.owhWord;
    completeLookupPopup(popup, response.result, {
      learningActions: learningActionsFor(canonical, { allowAdd: false }),
      onLearningAction: async (action, button) => {
        await runLearningAction(action, {
          surface,
          canonical,
          result: response.result,
          context: nearestSentence(target),
          button
        });
      }
    });
    positionPopup(popup, target.getBoundingClientRect());
    popupRenderDurations.push(performance.now() - renderStartedAt);
    diagnostics.timing.popupRenderP95Ms = percentile(popupRenderDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
  }

  function learningActionsFor(canonical, options = {}) {
    const normalized = normalize(canonical);
    const inVocabulary = Boolean(
      normalized && (vocabulary.has(normalized) || highlightMatcher.phrases.has(normalized))
    );
    if (isLumoraWordbook()) {
      if (masteredEntries.has(normalized)) {
        return [{ action: "mark-learning", label: "Mark Learning" }];
      }
      if (inVocabulary) {
        return [{ action: "mark-known", label: "Mark Known" }];
      }
      if (options.allowAdd) {
        return [{ action: "add-learning", label: "Add to Learning" }];
      }
      return [];
    }
    if (options.allowAdd && !inVocabulary) {
      return [{ action: "add-learning", label: "Add to unknown words" }];
    }
    return [];
  }

  function lookupProgressNode() {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-owh-progressive-result", "");
    wrapper.setAttribute("aria-live", "polite");
    applyPopupContentStyle(wrapper);
    wrapper.append(
      lookupProgressSlot("context", "AI Context", "Loading context explanation…"),
      lookupProgressSlot("providers", "Dictionary", "Loading dictionary…")
    );
    return wrapper;
  }

  function lookupProgressSlot(kind, titleText, loadingText) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-lookup-slot", kind);
    section.dataset.state = "loading";
    const title = document.createElement("strong");
    title.setAttribute("data-owh-slot-title", "");
    title.textContent = titleText;
    const body = document.createElement("div");
    body.setAttribute("data-owh-slot-body", "");
    body.style.setProperty("display", "grid", "important");
    body.style.setProperty("gap", "6px", "important");
    const loading = document.createElement("p");
    loading.setAttribute("data-owh-slot-loading", "");
    loading.textContent = loadingText;
    body.append(loading);
    section.append(title, body);
    applyLookupProgressSlotStyle(section);
    return section;
  }

  function applyLookupProgressSlotStyle(section) {
    applyPopupSectionStyle(section);
    section.style.setProperty("position", "relative", "important");
    section.style.setProperty("padding", "0", "important");
    section.style.setProperty("border", "0", "important");
    section.style.setProperty("border-radius", "0", "important");
    section.style.setProperty("background", "transparent", "important");
    section.style.setProperty("box-shadow", "none", "important");
  }

  function handleLookupProgress(progress) {
    if (progress.requestId !== latestPopupRequestId || !progress.popup.isConnected) {
      return;
    }
    if (progress.update.kind === "start") {
      applyLookupPlan(progress.popup, progress.update.plan);
      positionPopup(progress.popup, progress.rect());
      return;
    }
    if (progress.update.kind === "provider") {
      renderProviderLookupResult(progress.popup, progress.update.providerResult);
      positionPopup(progress.popup, progress.rect());
      return;
    }
    if (progress.update.kind === "context-result") {
      renderContextLookupResult(progress.requestId, progress.popup, progress.update.response);
      positionPopup(progress.popup, progress.rect());
      return;
    }
    if (progress.update.kind === "context-progress") {
      queueContextExplanationProgress({
        requestId: progress.requestId,
        popup: progress.popup,
        contextExplanation: progress.update.contextExplanation,
        rect: progress.rect
      });
    }
  }

  function applyLookupPlan(popup, plan) {
    const dictionaryProviderIds = arrayOfStrings(plan.dictionaryProviderIds);
    const translationProviderIds = arrayOfStrings(plan.translationProviderIds);
    const providerCount = dictionaryProviderIds.length + translationProviderIds.length;
    const providerSlot = popup.querySelector("[data-owh-lookup-slot='providers']");
    if (providerSlot) {
      providerSlot.dataset.expected = String(providerCount);
      providerSlot.dataset.completed = "0";
      providerSlot.dataset.succeeded = "0";
      if (providerCount === 0) {
        hideLookupProgressSlot(providerSlot);
        popup.dataset.providerState = "skipped";
      } else {
        const title = providerSlot.querySelector("[data-owh-slot-title]");
        if (title) {
          title.textContent =
            dictionaryProviderIds.length > 0 && translationProviderIds.length > 0
              ? "Dictionary & Translation"
              : translationProviderIds.length > 0
                ? "Translation"
                : "Dictionary";
        }
        const loading = providerSlot.querySelector("[data-owh-slot-loading]");
        if (loading) {
          loading.textContent =
            translationProviderIds.length > 0 && dictionaryProviderIds.length === 0
              ? "Loading translation…"
              : "Loading dictionary…";
        }
      }
    }

    const contextSlot = popup.querySelector("[data-owh-lookup-slot='context']");
    if (contextSlot && !plan.includeContextExplanation) {
      hideLookupProgressSlot(contextSlot);
      popup.dataset.contextState = "skipped";
    }
    updatePopupProgressState(popup);
  }

  function hideLookupProgressSlot(slot) {
    slot.dataset.state = "skipped";
    slot.setAttribute("aria-hidden", "true");
    slot.style.setProperty("display", "none", "important");
  }

  function renderProviderLookupResult(popup, providerResult) {
    const slot = popup.querySelector("[data-owh-lookup-slot='providers']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    body.querySelector("[data-owh-slot-loading]")?.remove();

    const response = providerResult.response ?? {};
    if (response.ok && response.result) {
      const node = singleProviderResultNode(response.result);
      node.setAttribute("data-owh-provider-result", providerResult.providerId ?? "provider");
      body.insertBefore(node, body.querySelector("[data-owh-provider-errors]"));
      slot.dataset.succeeded = String(Number(slot.dataset.succeeded ?? 0) + 1);
    } else {
      const issue = providerErrorsNode([
        {
          source: providerResult.providerId ?? "provider",
          status: response.status,
          message: response.error ?? "Provider lookup failed."
        }
      ]);
      issue.setAttribute("data-owh-progress-error", "");
      body.append(issue);
    }

    const completed = Number(slot.dataset.completed ?? 0) + 1;
    const expected = Math.max(1, Number(slot.dataset.expected ?? 1));
    slot.dataset.completed = String(completed);
    const state =
      completed < expected ? "partial" : Number(slot.dataset.succeeded ?? 0) > 0 ? "success" : "error";
    slot.dataset.state = state;
    popup.dataset.providerState = state;
    updatePopupProgressState(popup);
  }

  function renderContextLookupResult(requestId, popup, response) {
    cancelScheduledContextProgress(requestId);
    const slot = popup.querySelector("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    if (response.ok && response.result) {
      body.replaceChildren(
        contextExplanationNode(response.result, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      slot.dataset.state = "success";
      popup.dataset.contextState = "success";
    } else if (response.partialResult) {
      body.replaceChildren(
        contextExplanationNode({
          ...response.partialResult,
          incomplete: true,
          errorStatus: response.status,
          errorMessage: response.error ?? "Context explanation did not finish."
        }, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      slot.dataset.state = "partial";
      popup.dataset.contextState = "partial";
    } else {
      const issue = providerErrorsNode([
        {
          source: "AI context",
          status: response.status,
          message: response.error ?? "Context explanation failed."
        }
      ]);
      issue.setAttribute("data-owh-progress-error", "");
      body.replaceChildren(issue);
      slot.dataset.state = "error";
      popup.dataset.contextState = "error";
    }
    updatePopupProgressState(popup);
  }

  function completeLookupPopup(popup, result, options = {}) {
    const popupOptions = { ...options, popup };
    const root = popup.querySelector("[data-owh-progressive-result]");
    if (!root) {
      popup.replaceChildren(resultNode(result, popupOptions));
      popup.dataset.state = "success";
      return;
    }

    completeProviderLookupSlot(popup, result);
    completeContextLookupSlot(popup, result);

    if (
      Array.isArray(result.errors) &&
      result.errors.length > 0 &&
      !root.querySelector("[data-owh-progress-error]") &&
      !root.querySelector("[data-owh-final-errors]")
    ) {
      const issues = providerErrorsNode(result.errors);
      issues.setAttribute("data-owh-final-errors", "");
      const providerBody = popup.querySelector("[data-owh-lookup-slot='providers'] [data-owh-slot-body]");
      (providerBody ?? root).append(issues);
    }

    appendLearningActionButtons(root, popupOptions);
    const hasCompletedProvider =
      Array.isArray(result.providerResults) && result.providerResults.length > 0;
    popup.dataset.state = result.contextExplanation?.incomplete && !hasCompletedProvider ? "partial" : "success";
  }

  function appendLearningActionButtons(root, options = {}) {
    const actions = Array.isArray(options.learningActions) ? options.learningActions : [];
    if (actions.length === 0) {
      return;
    }
    const popup = options.popup ?? root.closest("[data-owh-popup]");
    let row = root.querySelector("[data-owh-final-actions]");
    const rowAlreadyRendered = Boolean(row);
    for (const action of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.owhLearningAction = action.action;
      button.addEventListener("click", () => {
        const currentAction = button.dataset.owhLearningAction;
        if (currentAction) {
          void options.onLearningAction?.(currentAction, button);
        }
      });
      if (popup && isPopupWordbookAction(action.action)) {
        popup.querySelector("[data-owh-popup-wordbook-toggle]")?.remove();
        applyPopupWordbookToggleStyle(button);
        setPopupWordbookToggleState(button, action.action);
        placePopupWordbookToggle(root, popup, button);
        continue;
      }
      if (rowAlreadyRendered) {
        continue;
      }
      if (!row) {
        row = document.createElement("div");
        row.setAttribute("data-owh-final-actions", "");
        row.style.setProperty("margin-top", "2px", "important");
        row.style.setProperty("display", "flex", "important");
        row.style.setProperty("flex-wrap", "wrap", "important");
        row.style.setProperty("gap", "6px", "important");
      }
      button.textContent = action.label;
      applyButtonStyle(button);
      row.append(button);
    }
    if (row && !row.isConnected) {
      root.append(row);
    }
  }

  function isPopupWordbookAction(action) {
    return action === "mark-known" || action === "mark-learning" || (action === "add-learning" && isLumoraWordbook());
  }

  function setPopupWordbookToggleState(button, action) {
    const added = action === "mark-known";
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.dataset.owhState = "ready";
    button.setAttribute("aria-pressed", String(added));
    button.setAttribute("aria-label", added ? "Remove from wordbook" : "Add to wordbook");
    button.removeAttribute("title");
    button.replaceChildren(popupWordbookToggleIcon(added ? "added" : "add"));
  }

  function setPopupWordbookTogglePending(button) {
    const removing = button.dataset.owhLearningAction === "mark-known";
    button.disabled = true;
    button.dataset.owhState = "saving";
    button.setAttribute("aria-label", removing ? "Removing from wordbook" : "Adding to wordbook");
    button.removeAttribute("title");
    button.replaceChildren(popupWordbookToggleIcon("saving"));
  }

  function promotePopupWordbookToggle(button, action) {
    const popup = button.closest("[data-owh-popup]");
    if (!popup) {
      return false;
    }
    const row = button.closest("[data-owh-final-actions]");
    popup.querySelector("[data-owh-popup-wordbook-toggle]")?.remove();
    button.removeAttribute("data-owh-popup-action");
    applyPopupWordbookToggleStyle(button);
    setPopupWordbookToggleState(button, action);
    const root = popup.querySelector("[data-owh-popup-content]") ?? popup;
    placePopupWordbookToggle(root, popup, button);
    if (row && row.querySelector("button") === null) {
      row.remove();
    }
    return true;
  }

  function placePopupWordbookToggle(root, popup, button) {
    const slotTitle = Array.from(root.querySelectorAll("[data-owh-slot-title]")).find((title) => {
      const slot = title.closest("[data-owh-lookup-slot]");
      return slot?.dataset.state !== "skipped";
    });
    const entryTitle = root.querySelector("[data-owh-entry-title]");
    const title = slotTitle ?? root.querySelector("section > strong") ?? entryTitle;
    if (title) {
      title.setAttribute("data-owh-wordbook-heading", "");
      title.append(button);
      return;
    }
    popup.append(button);
  }

  function popupWordbookToggleIcon(state) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("data-owh-wordbook-icon", state);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
      "d",
      state === "saving"
        ? "M19.4 8.5A8 8 0 1 0 20 12"
        : state === "added"
          ? "m5.5 12.5 4 4 9-10"
          : "M12 5v14M5 12h14"
    );
    svg.append(path);
    applyPopupWordbookToggleIconStyle(svg);
    return svg;
  }

  function completeProviderLookupSlot(popup, result) {
    const slot = popup.querySelector("[data-owh-lookup-slot='providers']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    const providerResults = Array.isArray(result.providerResults) ? result.providerResults : [];
    const hasDirectResult =
      providerResults.length === 0 &&
      (Boolean(result.phonetic) ||
        (Array.isArray(result.definitions) && result.definitions.length > 0) ||
        (Array.isArray(result.translations) && result.translations.length > 0));
    const resultsToRender = providerResults.length > 0 ? providerResults : hasDirectResult ? [result] : [];

    if (resultsToRender.length === 0 && slot.dataset.expected === "0") {
      hideLookupProgressSlot(slot);
      popup.dataset.providerState = "skipped";
      return;
    }
    showLookupProgressSlot(slot);
    if (!body.querySelector("[data-owh-provider-result]") && resultsToRender.length > 0) {
      body.replaceChildren();
      for (const providerResult of resultsToRender) {
        const node = singleProviderResultNode(providerResult);
        node.setAttribute("data-owh-provider-result", providerResult.source ?? "provider");
        body.append(node);
      }
    }

    if (resultsToRender.length > 0 || body.querySelector("[data-owh-provider-result]")) {
      slot.dataset.state = "success";
      popup.dataset.providerState = "success";
    } else if (slot.dataset.state === "loading") {
      const message = document.createElement("p");
      message.textContent = "No dictionary or translation result returned.";
      body.replaceChildren(message);
      slot.dataset.state = "error";
      popup.dataset.providerState = "error";
    }
  }

  function completeContextLookupSlot(popup, result) {
    const slot = popup.querySelector("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    if (result.contextExplanation?.text) {
      showLookupProgressSlot(slot);
      body.replaceChildren(
        contextExplanationNode(result.contextExplanation, {
          showTitle: false,
          expandedStageIds: expandedContextStageIds(body)
        })
      );
      const state = result.contextExplanation.incomplete ? "partial" : "success";
      slot.dataset.state = state;
      popup.dataset.contextState = state;
      return;
    }
    if (slot.dataset.state === "loading") {
      hideLookupProgressSlot(slot);
      popup.dataset.contextState = "skipped";
    }
  }

  function showLookupProgressSlot(slot) {
    slot.removeAttribute("aria-hidden");
    applyLookupProgressSlotStyle(slot);
  }

  function updatePopupProgressState(popup) {
    const providerState = popup.dataset.providerState;
    const contextState = popup.dataset.contextState;
    if (contextState === "streaming") {
      popup.dataset.state = "streaming";
      return;
    }
    if ([providerState, contextState].some((state) => ["partial", "success", "error"].includes(state))) {
      popup.dataset.state = "partial";
      return;
    }
    popup.dataset.state = "loading";
  }

  function queueContextExplanationProgress(update) {
    if (update.requestId !== latestPopupRequestId || !update.popup.isConnected) {
      return;
    }
    pendingContextProgress = update;
    if (contextProgressFrame) {
      return;
    }
    contextProgressFrame = window.requestAnimationFrame(() => {
      contextProgressFrame = 0;
      const nextUpdate = pendingContextProgress;
      pendingContextProgress = null;
      if (
        !nextUpdate ||
        nextUpdate.requestId !== latestPopupRequestId ||
        !nextUpdate.popup.isConnected
      ) {
        return;
      }
      renderContextExplanationProgress(nextUpdate);
    });
  }

  function cancelScheduledContextProgress(requestId) {
    if (requestId !== undefined && pendingContextProgress?.requestId !== requestId) {
      return;
    }
    if (contextProgressFrame) {
      window.cancelAnimationFrame(contextProgressFrame);
      contextProgressFrame = 0;
    }
    pendingContextProgress = null;
  }

  function renderContextExplanationProgress(update) {
    const slot = update.popup.querySelector("[data-owh-lookup-slot='context']");
    const body = slot?.querySelector("[data-owh-slot-body]");
    if (!slot || !body) {
      return;
    }
    body.replaceChildren(
      contextExplanationNode(update.contextExplanation, {
        streaming: true,
        showTitle: false,
        expandedStageIds: expandedContextStageIds(body)
      })
    );
    slot.dataset.state = "streaming";
    update.popup.dataset.contextState = "streaming";
    update.popup.dataset.streamUpdates = String(Number(update.popup.dataset.streamUpdates ?? 0) + 1);
    updatePopupProgressState(update.popup);
    positionPopup(update.popup, update.rect());
  }

  function getPopup(target) {
    let popup = document.querySelector("[data-owh-popup]");
    if (!popup) {
      popup = document.createElement("div");
      popup.setAttribute("data-owh-popup", "");
      popup.className = "owh-popup";
      document.documentElement.append(popup);
    }
    const tone = target ? lookupSurfaceTone(target) : "light";
    popup.dataset.owhGlassTone = tone;
    applyPopupStyle(popup, tone);
    return popup;
  }

  function closePopupIfTargetDetached() {
    if (activePopupTarget && !activePopupTarget.isConnected) {
      closePopup();
    }
  }

  function closePopup() {
    latestPopupRequestId += 1;
    cancelActiveLookup();
    activePopupTarget = null;
    document.querySelector("[data-owh-popup]")?.remove();
  }

  function closeLookupTrigger() {
    cancelHighlightActionsClose();
    activeLookupTrigger?.remove();
    activeLookupTrigger = null;
    activeLookupTriggerSignature = "";
    activeLookupHighlightTarget = null;
  }

  function disableHighlightingForCurrentPage() {
    highlightingDisabled = true;
    vocabulary = new Map();
    highlightMatcher = { words: vocabulary, phrases: new Map() };
    entrySourceByCanonical = new Map();
    masteredEntries = new Set();
    pendingLearningMutations.clear();
    pendingMutationRoots.clear();
    window.clearTimeout(mutationTimer);
    closeLookupTrigger();
    closePopup();
    unwrapHighlights();
    document.getElementById(DIAGNOSTICS_ID)?.remove();
  }

  async function enableHighlightingForCurrentPage() {
    if (!highlightingDisabled) {
      return;
    }
    highlightingDisabled = false;
    await loadAndApplyWordbook(performance.now());
  }

  function unwrapHighlights() {
    const highlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`);
    const affectedParents = new Set();
    for (const highlight of highlights) {
      if (highlight.parentNode) {
        affectedParents.add(highlight.parentNode);
      }
      highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
    }
    for (const parent of affectedParents) {
      parent.normalize();
    }
  }

  async function runLearningAction(action, input) {
    if (action === "add-learning") {
      return addLookupResultToUnknown(input.surface, input.result, input.button, input.context);
    }
    if (action === "mark-known") {
      return markWordKnown(input.surface, input.canonical, input.button, {
        quickAction: Boolean(input.quickAction)
      });
    }
    if (action === "mark-learning") {
      return markWordLearning(input.surface, input.canonical, input.button);
    }
  }

  async function addLookupResultToUnknown(surface, result, button, context = "") {
    const operationId = nextLearningOperationId();
    const requestedCanonical = normalize(result.word ?? surface);
    logLearningEvent("add:start", {
      operationId,
      canonical: requestedCanonical,
      currentRevision: diagnostics.revision,
      wordbookSource,
      highlightingDisabled
    });
    const popupToggle = button.hasAttribute("data-owh-popup-wordbook-toggle");
    const previousAction = button.dataset.owhLearningAction ?? "add-learning";
    const previousLabel = button.textContent;
    if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = "Adding...";
    }
    const response = await sendMessage({
      type: "OWH_ADD_UNKNOWN_WORD",
      word: surface,
      canonical: normalize(result.word ?? surface),
      definition: result,
      context,
      contextSentence: context,
      pageUrl: location.href,
      pageTitle: document.title,
      sourceId: location.href,
      sourceTitle: document.title,
      operationId
    });

    logLearningEvent("add:response", {
      operationId,
      ok: Boolean(response?.ok),
      mode: response?.mode ?? null,
      status: response?.status ?? response?.category ?? null,
      responseRevision: response?.revision ?? null,
      stale: Boolean(response?.stale),
      refreshError: response?.refreshError ?? null,
      hasWordbook: Boolean(response?.wordbook)
    });

    if (!response.ok) {
      if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.disabled = false;
        button.textContent = previousLabel ? `Retry ${previousLabel}` : "Retry add";
      }
      button.title = response.error ?? "Unable to add this word to learning.";
      return;
    }

    if (response.mode === "lumoralingo") {
      wordbookSource = "lumoralingo";
      const siteHighlightingEnabled = await enableSiteHighlightingForLearning(operationId);
      const entry = response.entry ?? {
        id: `unfamiliar:word:${requestedCanonical}`,
        surface: surface || requestedCanonical,
        canonical: requestedCanonical,
        variants: [surface, requestedCanonical].filter(Boolean),
        source: "unfamiliar"
      };
      const canonical = normalize(entry.canonical ?? result.word ?? surface);
      pendingLearningMutations.set(canonical, {
        state: "learning",
        entry,
        operationId
      });
      if (response.wordbook && !response.stale && !response.refreshError) {
        await applyHighlightStateUpdate({
          source: "lumoralingo",
          wordbook: response.wordbook,
          operationId
        });
      }
      masteredEntries.delete(canonical);
      addVocabularyEntry(entry);
      await rescanForCanonical(canonical);
      setLearningActionButton(button, "mark-known", "Mark Known");
      if (response.refreshError) {
        button.title = response.refreshError;
      }
      const finalHighlightCount = highlightCountForCanonical(canonical);
      const completionDetails = {
        operationId,
        canonical,
        revision: diagnostics.revision,
        matcherHasCanonical: vocabulary.has(canonical) || highlightMatcher.phrases.has(canonical),
        highlightCount: finalHighlightCount,
        pendingSnapshotConfirmation: pendingLearningMutations.has(canonical),
        highlightingDisabled,
        siteHighlightingEnabled
      };
      logLearningEvent("add:complete", completionDetails);
      if (finalHighlightCount === 0) {
        console.warn("[LumoraLingo][learning] add:no-highlights", completionDetails);
      }
      return;
    }
    addVocabularyEntry(response.entry);
    await rescanForCanonical(response.entry.canonical);
    button.textContent = response.added ? "Added" : "Already added";
    button.removeAttribute("title");
    if (response.refreshError) {
      button.title = response.refreshError;
    }
    return true;
  }

  async function markWordKnown(surface, canonical, button, options = {}) {
    const operationId = nextLearningOperationId();
    const popupToggle = button.hasAttribute("data-owh-popup-wordbook-toggle");
    const previousAction = button.dataset.owhLearningAction ?? "mark-known";
    const previousLabel = button.querySelector("[data-owh-quick-action-label]")?.textContent ?? button.textContent;
    if (options.quickAction) {
      button.disabled = true;
      setQuickMarkKnownButtonState(button, "Saving...", "saving");
    } else if (popupToggle) {
      activePopupTarget = null;
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = "Saving...";
    }
    const response = await sendMessage({
      type: "OWH_MARK_KNOWN",
      word: surface,
      canonical: normalize(canonical ?? surface),
      operationId
    });
    if (!response.ok) {
      button.disabled = false;
      const retryLabel = previousLabel ? `Retry ${previousLabel}` : "Retry Mark Known";
      if (options.quickAction) {
        setQuickMarkKnownButtonState(button, retryLabel, "error");
      } else if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.textContent = retryLabel;
      }
      button.title = response.error ?? "Unable to mark this word as known.";
      return false;
    }
    if (response.mode === "lumoralingo") {
      const normalized = normalize(response.word || canonical || surface);
      pendingLearningMutations.set(normalized, {
        state: "mastered",
        operationId
      });
      if (response.wordbook && !response.stale && !response.refreshError) {
        await applyHighlightStateUpdate({
          source: "lumoralingo",
          wordbook: response.wordbook,
          operationId
        });
      }
      removeVocabularyEntry(normalized);
      masteredEntries.add(normalized);
      unwrapHighlightsForCanonical(normalized);
      if (!options.quickAction) {
        setLearningActionButton(button, "mark-learning", "Mark Learning");
      }
      if (response.refreshError) {
        button.title = response.refreshError;
      }
      return true;
    }
    removeVocabularyEntry(response.word || canonical || surface);
    unwrapHighlightsForCanonical(response.word || canonical || surface);
    if (!options.quickAction) {
      button.textContent = "Marked Known";
    }
    if (response.refreshError) {
      button.title = response.refreshError;
    }
    return true;
  }

  async function markWordLearning(surface, canonical, button) {
    const operationId = nextLearningOperationId();
    const popupToggle = button.hasAttribute("data-owh-popup-wordbook-toggle");
    const previousAction = button.dataset.owhLearningAction ?? "mark-learning";
    const previousLabel = button.textContent;
    if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = "Saving...";
    }
    const response = await sendMessage({
      type: "OWH_MARK_LEARNING",
      word: surface,
      canonical: normalize(canonical ?? surface),
      operationId
    });
    if (!response.ok) {
      if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.disabled = false;
        button.textContent = previousLabel ? `Retry ${previousLabel}` : "Retry Mark Learning";
      }
      button.title = response.error ?? "Unable to mark this word as learning.";
      return;
    }
    const normalized = normalize(response.word || canonical || surface);
    const entry = response.entry ?? {
      id: `unfamiliar:word:${normalized}`,
      surface: surface || normalized,
      canonical: normalized,
      variants: [surface, normalized].filter(Boolean),
      source: "unfamiliar"
    };
    pendingLearningMutations.set(normalized, {
      state: "learning",
      entry,
      operationId
    });
    if (response.wordbook && !response.stale && !response.refreshError) {
      await applyHighlightStateUpdate({
        source: "lumoralingo",
        wordbook: response.wordbook,
        operationId
      });
    }
    masteredEntries.delete(normalized);
    addVocabularyEntry(entry);
    await rescanForCanonical(normalized);
    setLearningActionButton(button, "mark-known", "Mark Known");
    if (response.refreshError) {
      button.title = response.refreshError;
    }
  }

  function setQuickMarkKnownButtonState(button, label, state) {
    const labelNode = button.querySelector("[data-owh-quick-action-label]");
    const expanded = button.parentElement?.dataset.owhMarkKnownLabel === "expanded";
    if (labelNode) {
      labelNode.textContent = label;
      applyQuickActionLabelStyle(labelNode, expanded);
    }
    button.dataset.owhState = state;
    button.setAttribute("aria-label", label);
    button.title = label;
    applyQuickMarkKnownStyle(button, expanded);
  }

  function setLearningActionButton(button, action, label) {
    if (button.hasAttribute("data-owh-popup-wordbook-toggle")) {
      setPopupWordbookToggleState(button, action);
      return;
    }
    if (isPopupWordbookAction(action) && promotePopupWordbookToggle(button, action)) {
      return;
    }
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.textContent = label;
    button.removeAttribute("title");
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
      if (highlightMatcher.words !== vocabulary) {
        highlightMatcher.words.set(normalized, {
          wordId: entry.id,
          canonical
        });
      }
    }
    if (canonical) {
      entrySourceByCanonical.set(canonical, entry.source === "unfamiliar" ? "unfamiliar" : entry.source === "wordbook" ? "wordbook" : "local");
    }
  }

  function removeVocabularyEntry(value) {
    const canonical = normalize(value);
    if (!canonical) {
      return;
    }
    for (const [key, match] of [...vocabulary.entries()]) {
      if (key === canonical || match.canonical === canonical) {
        vocabulary.delete(key);
      }
    }
    highlightMatcher.phrases.delete(canonical);
    entrySourceByCanonical.delete(canonical);
  }

  function unwrapHighlightsForCanonical(value) {
    const canonical = normalize(value);
    if (!canonical) {
      return;
    }
    const highlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`);
    for (const highlight of highlights) {
      const nodeCanonical = normalize(highlight.getAttribute("data-owh-canonical") ?? "");
      if (nodeCanonical === canonical) {
        highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
      }
    }
  }

  async function rescanForCanonical(canonical) {
    if (highlightingDisabled) {
      console.warn("[LumoraLingo][learning] rescan:skipped", {
        canonical: normalize(canonical),
        reason: "site-highlighting-disabled",
        revision: diagnostics.revision
      });
      return;
    }
    const normalized = normalize(canonical);
    if (!normalized) {
      return;
    }
    const startedAt = performance.now();
    const beforeCount = highlightCountForCanonical(normalized);
    logLearningEvent("rescan:start", {
      canonical: normalized,
      beforeCount,
      revision: diagnostics.revision
    });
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
    logLearningEvent("rescan:complete", {
      canonical: normalized,
      beforeCount,
      afterCount: highlightCountForCanonical(normalized),
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      revision: diagnostics.revision
    });
  }

  function highlightCountForCanonical(value) {
    const canonical = normalize(value);
    return collectMatchingElements(`.${HIGHLIGHT_CLASS}`).filter(
      (node) => normalize(node.getAttribute("data-owh-canonical") ?? "") === canonical
    ).length;
  }

  async function enableSiteHighlightingForLearning(operationId) {
    if (!highlightingDisabled) {
      return true;
    }
    const configResponse = await sendMessage({ type: "OWH_GET_CONFIG" });
    const blocked = arrayOfStrings(configResponse?.config?.siteBlocklist).includes(location.hostname);
    if (blocked) {
      console.warn("[LumoraLingo][learning] site-activation:blocked", {
        operationId,
        host: location.hostname,
        reason: "site-is-explicitly-blocked"
      });
      return false;
    }

    highlightingDisabled = false;
    const response = await sendMessage({
      type: "OWH_ENABLE_HIGHLIGHTING_FOR_SITE",
      site: location.href
    });
    if (!response?.ok) {
      highlightingDisabled = true;
      console.warn("[LumoraLingo][learning] site-activation:failed", {
        operationId,
        host: location.hostname,
        error: response?.error ?? "Unable to enable highlighting."
      });
      return false;
    }
    logLearningEvent("site-activation:enabled", {
      operationId,
      host: location.hostname,
      allowlisted: Boolean(response.siteAllowlist?.includes?.(location.hostname))
    });
    return true;
  }

  function nextLearningOperationId() {
    learningOperationIndex += 1;
    return `learning-${Date.now().toString(36)}-${learningOperationIndex.toString(36)}`;
  }

  function logLearningEvent(event, details = {}) {
    console.info(`[LumoraLingo][learning] ${event}`, details);
  }

  function resultNode(result, options = {}) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);

    if (result.contextExplanation?.text) {
      wrapper.append(contextExplanationNode(result.contextExplanation));
    }

    const providerResults = Array.isArray(result.providerResults) && result.providerResults.length > 0 ? result.providerResults : [result];
    for (const providerResult of providerResults) {
      wrapper.append(singleProviderResultNode(providerResult));
    }

    if (Array.isArray(result.errors) && result.errors.length > 0) {
      wrapper.append(providerErrorsNode(result.errors));
    }

    appendLearningActionButtons(wrapper, options);
    return wrapper;
  }

  function contextExplanationNode(explanation, options = {}) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-context-explanation", "");
    if (options.streaming) {
      section.setAttribute("data-owh-streaming", "");
    }
    const title = document.createElement("strong");
    title.textContent = "Context";
    if (options.showTitle !== false) {
      section.append(title);
    }
    const stages = Array.isArray(explanation.stages) && explanation.stages.length > 0 ? explanation.stages : null;
    const expandedStageIds = options.expandedStageIds instanceof Set ? options.expandedStageIds : new Set();
    const supplementalStages = [];
    if (stages) {
      for (const stage of stages) {
        const stageNode = document.createElement("div");
        stageNode.setAttribute("data-owh-context-stage", stage.id ?? "stage");
        const supplementalKind = supplementalContextStageKind(stage);
        const stageTitle = document.createElement("b");
        stageTitle.textContent = stage.label;
        const stageText = document.createElement("p");
        stageText.textContent = stage.text;
        stageNode.append(...(supplementalKind ? [stageText] : [stageTitle, stageText]));
        applyPopupStageStyle(stageNode);
        if (supplementalKind) {
          contextExplanationInstance += 1;
          stageNode.id = `owh-context-${supplementalKind}-${contextExplanationInstance}`;
          stageNode.setAttribute("data-owh-context-supplemental", supplementalKind);
          if (supplementalKind === "chinese") {
            stageNode.setAttribute("data-owh-context-chinese", "");
          }
          setContextStageExpanded(stageNode, expandedStageIds.has(supplementalKind));
          supplementalStages.push({ kind: supplementalKind, node: stageNode });
          continue;
        }
        section.append(stageNode);
      }
    } else {
      const text = document.createElement("p");
      text.textContent = explanation.text;
      section.append(text);
    }
    const source = document.createElement("small");
    source.setAttribute("data-owh-context-status", "");
    source.textContent = `source: ${explanation.source}${explanation.model ? ` / ${explanation.model}` : ""}${
      options.streaming ? " · generating…" : explanation.incomplete ? " · incomplete" : ""
    }`;
    if (explanation.incomplete) {
      const warning = document.createElement("p");
      warning.setAttribute("data-owh-context-incomplete", "");
      warning.setAttribute("data-owh-progress-error", "");
      warning.textContent = explanation.errorStatus === "timeout"
        ? `Response incomplete: no new stream data arrived before the timeout. ${explanation.errorMessage ?? ""}`.trim()
        : `Response incomplete. ${explanation.errorMessage ?? ""}`.trim();
      warning.style.setProperty("margin", "2px 0", "important");
      warning.style.setProperty("color", "var(--owh-popup-warning)", "important");
      section.append(warning);
    }
    section.append(source);
    if (supplementalStages.length > 0) {
      const controls = document.createElement("div");
      controls.setAttribute("data-owh-context-stage-actions", "");
      applyContextStageActionsStyle(controls);
      for (const stage of supplementalStages) {
        controls.append(contextStageToggleNode(stage.node, stage.kind, expandedStageIds.has(stage.kind)));
      }
      section.append(controls, ...supplementalStages.map((stage) => stage.node));
    }
    applyPopupSectionStyle(section);
    return section;
  }

  function supplementalContextStageKind(stage) {
    const id = String(stage?.id ?? "").toLowerCase();
    const lang = String(stage?.lang ?? "").toLowerCase();
    if (id === "simple-english" || id === "simple_english" || id === "simple") {
      return "simple-english";
    }
    if (id === "chinese" || lang === "zh" || lang.startsWith("zh-")) {
      return "chinese";
    }
    return null;
  }

  function expandedContextStageIds(container) {
    return new Set(
      Array.from(container.querySelectorAll("[data-owh-context-stage-toggle][aria-expanded='true']"))
        .map((button) => button.getAttribute("data-owh-context-stage-toggle"))
        .filter(Boolean)
    );
  }

  function setContextStageExpanded(stage, expanded) {
    stage.hidden = !expanded;
    if (expanded) {
      stage.removeAttribute("aria-hidden");
      applyPopupStageStyle(stage);
      stage.style.setProperty("margin-top", "8px", "important");
      return;
    }
    stage.setAttribute("aria-hidden", "true");
    stage.style.setProperty("display", "none", "important");
  }

  function contextStageToggleNode(stage, kind, expanded) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-context-stage-toggle", kind);
    if (kind === "chinese") {
      button.setAttribute("data-owh-context-chinese-toggle", "");
    } else {
      button.setAttribute("data-owh-context-simple-toggle", "");
    }
    button.setAttribute("aria-controls", stage.id);
    button.setAttribute("aria-expanded", String(expanded));

    const label = document.createElement("span");
    label.textContent = kind === "chinese" ? "中文解释" : "Simple English";
    const updateState = (nextExpanded) => {
      button.setAttribute("aria-expanded", String(nextExpanded));
      const name = kind === "chinese" ? "中文解释" : "Simple English";
      button.setAttribute("aria-label", `${nextExpanded ? "Hide" : "Show"} ${name}`);
      button.title = `${nextExpanded ? "Hide" : "Show"} ${name}`;
      setContextStageExpanded(stage, nextExpanded);
    };

    button.append(kind === "chinese" ? contextChineseToggleIcon() : contextSimpleEnglishToggleIcon(), label);
    applyContextStageToggleStyle(button);
    updateState(expanded);
    button.addEventListener("click", () => {
      updateState(button.getAttribute("aria-expanded") !== "true");
      const popup = button.closest("[data-owh-popup]");
      const anchorRect = popup ? popupAnchorRects.get(popup) : null;
      if (popup && anchorRect) {
        positionPopup(popup, anchorRect);
      }
    });
    return button;
  }

  function contextSimpleEnglishToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (const data of ["M4 19 9.5 5h2L17 19", "M6 14h9", "m18 5 .7 1.6L20.5 7l-1.8.5L18 9l-.7-1.5L15.5 7l1.8-.4Z"]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function contextChineseToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const paths = [
      "m5 8 6 6",
      "m4 14 6-6 2-3",
      "M2 5h12",
      "M7 2h1",
      "m22 22-5-10-5 10",
      "M14 18h6"
    ];
    for (const data of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function singleProviderResultNode(result) {
    const section = document.createElement("section");
    const title = document.createElement("strong");
    title.setAttribute("data-owh-entry-title", "");
    title.textContent = result.word ?? "lookup";
    if (result.phonetic) {
      title.textContent = `${title.textContent} ${result.phonetic}`;
    }
    const definition = document.createElement("p");
    const firstTranslation = result.translations?.[0];
    const firstDefinition = result.definitions?.find((item) => item.meaning !== "Translation") ?? result.definitions?.[0];
    if (firstTranslation) {
      definition.textContent = firstTranslation.text;
    } else if (firstDefinition) {
      definition.textContent = `${firstDefinition.pos ? `${firstDefinition.pos}: ` : ""}${firstDefinition.meaning}${
        firstDefinition.translation ? ` / ${firstDefinition.translation}` : ""
      }`;
    } else {
      definition.textContent = "No definition returned.";
    }
    const source = document.createElement("small");
    source.textContent = `source: ${result.source ?? "unknown"}`;
    section.append(title, definition, source);
    applyPopupSectionStyle(section);
    return section;
  }

  function providerErrorsNode(errors) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-provider-errors", "");
    const title = document.createElement("strong");
    title.textContent = "Provider issues";
    const list = document.createElement("ul");
    for (const error of errors.slice(0, 3)) {
      const item = document.createElement("li");
      item.textContent = `${error.source}: ${error.message}`;
      list.append(item);
    }
    section.append(title, list);
    applyPopupSectionStyle(section);
    applyProviderErrorsStyle(section);
    return section;
  }

  function applyProviderErrorsStyle(section) {
    const style = section.style;
    style.setProperty("gap", "4px", "important");
    style.setProperty("margin", "6px 0 0", "important");
    style.setProperty("padding", "8px 10px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-left", "2px solid var(--owh-popup-warning)", "important");
    style.setProperty("border-radius", "8px", "important");
    style.setProperty("background", "var(--owh-popup-warning-surface)", "important");
    style.setProperty("color", "var(--owh-popup-muted)", "important");
    const title = section.querySelector("strong");
    if (title) {
      title.style.setProperty("margin", "0", "important");
      title.style.setProperty("color", "var(--owh-popup-warning)", "important");
      title.style.setProperty("font", "600 11px/1.3 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    }
    const list = section.querySelector("ul");
    if (list) {
      list.style.setProperty("font", "12px/1.45 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    }
  }

  function errorNode(response, onRetry) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);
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

    const actions = document.createElement("div");
    actions.style.setProperty("display", "flex", "important");
    actions.style.setProperty("gap", "8px", "important");
    actions.append(retry);
    wrapper.append(message);
    if (Array.isArray(response.errors) && response.errors.length > 0) {
      wrapper.append(providerErrorsNode(response.errors));
    }
    wrapper.append(actions);
    return wrapper;
  }

  function applyHighlightStyle(highlight) {
    const style = highlight.style;
    style.setProperty("display", "inline", "important");
    style.setProperty("pointer-events", "auto", "important");
    style.setProperty("background", "#ffe66d", "important");
    style.setProperty("border-bottom", "2px solid #0f766e", "important");
    style.setProperty("border-radius", "2px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("padding", "0 1px", "important");
  }

  function applyPopupStyle(popup, tone) {
    const style = popup.style;
    const dark = tone === "dark";
    const palette = dark
      ? {
          "--owh-popup-text": "rgba(248, 252, 253, 0.96)",
          "--owh-popup-muted": "rgba(211, 226, 232, 0.70)",
          "--owh-popup-surface": "rgba(255, 255, 255, 0.07)",
          "--owh-popup-surface-hover": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-divider": "rgba(255, 255, 255, 0.14)",
          "--owh-popup-dictionary-accent": "#aab4b9",
          "--owh-popup-border": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-button-border": "rgba(255, 255, 255, 0.18)",
          "--owh-popup-highlight": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-accent": "#c5cdd1",
          "--owh-popup-warning": "#b8c0c4",
          "--owh-popup-warning-surface": "rgba(255, 255, 255, 0.055)"
        }
      : {
          "--owh-popup-text": "rgba(12, 24, 31, 0.94)",
          "--owh-popup-muted": "rgba(54, 75, 85, 0.72)",
          "--owh-popup-surface": "rgba(255, 255, 255, 0.46)",
          "--owh-popup-surface-hover": "rgba(255, 255, 255, 0.72)",
          "--owh-popup-divider": "rgba(54, 65, 72, 0.14)",
          "--owh-popup-dictionary-accent": "#7a858b",
          "--owh-popup-border": "rgba(46, 69, 79, 0.13)",
          "--owh-popup-button-border": "rgba(72, 82, 88, 0.22)",
          "--owh-popup-highlight": "rgba(255, 255, 255, 0.68)",
          "--owh-popup-accent": "#58646a",
          "--owh-popup-warning": "#687278",
          "--owh-popup-warning-surface": "rgba(80, 90, 96, 0.065)"
        };
    for (const [property, value] of Object.entries(palette)) {
      style.setProperty(property, value, "important");
    }
    style.setProperty("display", "grid", "important");
    style.setProperty("align-items", "start", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("isolation", "isolate", "important");
    style.setProperty("width", "min(420px, calc(100vw - 16px))", "important");
    style.setProperty("height", "auto", "important");
    style.setProperty("max-height", "calc(100vh - 16px)", "important");
    style.setProperty("overflow", "auto", "important");
    style.setProperty("overscroll-behavior", "contain", "important");
    style.setProperty("min-height", "66px", "important");
    style.setProperty("padding", "18px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-border)", "important");
    style.setProperty("border-radius", "20px", "important");
    style.setProperty("background", dark ? "rgba(18, 21, 24, 0.76)" : "rgba(236, 238, 240, 0.76)", "important");
    style.setProperty("backdrop-filter", "blur(16px) saturate(1.16) brightness(1.02)", "important");
    style.setProperty("-webkit-backdrop-filter", "blur(16px) saturate(1.16) brightness(1.02)", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "0 18px 48px rgba(0, 0, 0, 0.38), 0 3px 10px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.16)"
        : "0 18px 48px rgba(18, 37, 46, 0.20), 0 3px 10px rgba(18, 37, 46, 0.11), inset 0 1px 0 rgba(255, 255, 255, 0.82)",
      "important"
    );
    style.setProperty("color", "var(--owh-popup-text)", "important");
    style.setProperty("color-scheme", dark ? "dark" : "light", "important");
    style.setProperty("font", "13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("text-rendering", "optimizeLegibility", "important");
  }

  function applyPopupContentStyle(content) {
    const style = content.style;
    content.setAttribute("data-owh-popup-content", "");
    style.setProperty("display", "grid", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("gap", "14px", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "0", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("backdrop-filter", "none", "important");
    style.setProperty("-webkit-backdrop-filter", "none", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
  }

  function applyPopupSectionStyle(section) {
    const style = section.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "3px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
    for (const paragraph of section.querySelectorAll("p, ul")) {
      paragraph.style.setProperty("margin", "0", "important");
      paragraph.style.setProperty("padding", "0", "important");
    }
    for (const list of section.querySelectorAll("ul")) {
      list.style.setProperty("padding-left", "16px", "important");
    }
  }

  function applyPopupStageStyle(stage) {
    const style = stage.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "2px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    const title = stage.querySelector("b");
    if (title) {
      title.style.setProperty("font", "600 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
      title.style.setProperty("color", "var(--owh-popup-muted)", "important");
    }
  }

  function applyButtonStyle(button) {
    const style = button.style;
    button.setAttribute("data-owh-popup-action", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("min-height", "30px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "600 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("padding", "6px 11px", "important");
  }

  function applyContextStageActionsStyle(actions) {
    const style = actions.style;
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("gap", "8px", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("margin", "8px 0 0", "important");
    style.setProperty("padding", "0", "important");
  }

  function applyContextStageToggleStyle(button) {
    const style = button.style;
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("appearance", "none", "important");
    style.setProperty("flex", "1 1 0", "important");
    style.setProperty("gap", "6px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("min-height", "32px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "6px 10px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "var(--owh-popup-accent)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "600 11.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyContextStageToggleIconStyle(icon) {
    const style = icon.style;
    style.setProperty("display", "block", "important");
    style.setProperty("width", "14px", "important");
    style.setProperty("height", "14px", "important");
    style.setProperty("flex", "0 0 14px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "1.8", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
  }

  function applyPopupWordbookToggleStyle(button) {
    const style = button.style;
    button.setAttribute("data-owh-popup-wordbook-toggle", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("gap", "0", "important");
    style.setProperty("position", "static", "important");
    style.setProperty("z-index", "auto", "important");
    style.setProperty("top", "auto", "important");
    style.setProperty("right", "auto", "important");
    style.setProperty("bottom", "auto", "important");
    style.setProperty("left", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "24px", "important");
    style.setProperty("min-width", "24px", "important");
    style.setProperty("height", "24px", "important");
    style.setProperty("min-height", "24px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "0", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("color", "var(--owh-popup-accent)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("margin", "-3px 0 -3px auto", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("vertical-align", "middle", "important");
  }

  function applyPopupWordbookToggleIconStyle(icon) {
    const style = icon.style;
    style.setProperty("display", "block", "important");
    style.setProperty("width", "18px", "important");
    style.setProperty("height", "18px", "important");
    style.setProperty("flex", "0 0 18px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("pointer-events", "none", "important");
  }

  function applyLookupActionsStyle(actions, tone, filterId, width) {
    const style = actions.style;
    const dark = tone === "dark";
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("overflow", "hidden", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("isolation", "isolate", "important");
    style.setProperty(
      "border",
      dark ? "1px solid rgba(255, 255, 255, 0.28)" : "1px solid rgba(46, 69, 79, 0.16)",
      "important"
    );
    style.setProperty("border-radius", "999px", "important");
    style.setProperty(
      "background",
      dark
        ? "rgba(8, 14, 18, 0.46)"
        : "rgba(242, 248, 250, 0.56)",
      "important"
    );
    style.setProperty("background-clip", "padding-box", "important");
    const backdropFilter = filterId
      ? `blur(0.5px) url(#${filterId}) blur(3.5px) saturate(1.12) brightness(1.02)`
      : "blur(10px) saturate(1.18)";
    style.setProperty("backdrop-filter", backdropFilter, "important");
    style.setProperty("-webkit-backdrop-filter", backdropFilter, "important");
    style.setProperty("color", dark ? "rgba(248, 252, 253, 0.94)" : "rgba(12, 24, 31, 0.88)", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "0 5px 16px rgba(0, 0, 0, 0.28), 0 1px 2px rgba(0, 0, 0, 0.18)"
        : "0 5px 16px rgba(18, 37, 46, 0.14), 0 1px 2px rgba(18, 37, 46, 0.10)",
      "important"
    );
    style.setProperty("width", `${width}px`, "important");
    style.setProperty("height", "36px", "important");
    style.setProperty("padding", "1px", "important");
    style.setProperty("font", "600 12px/1 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyLookupTriggerStyle(button) {
    const style = button.style;
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("flex", "0 0 32px", "important");
    style.setProperty("width", "32px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("max-width", "none", "important");
    style.setProperty("height", "100%", "important");
    style.setProperty("min-height", "0", "important");
    style.setProperty("max-height", "none", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "inherit", "important");
  }

  function applyQuickMarkKnownStyle(button, expanded) {
    applyLookupTriggerStyle(button);
    const style = button.style;
    style.setProperty("justify-content", expanded ? "flex-start" : "center", "important");
    style.setProperty("gap", expanded ? "6px" : "0", "important");
    style.setProperty("flex-basis", expanded ? "112px" : "32px", "important");
    style.setProperty("width", expanded ? "112px" : "32px", "important");
    style.setProperty("padding", expanded ? "0 10px 0 9px" : "0", "important");
  }

  function applyQuickActionLabelStyle(label, visible) {
    const style = label.style;
    style.setProperty("display", visible ? "block" : "none", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("white-space", "nowrap", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("font", "inherit", "important");
  }

  function applyLookupTriggerIconStyle(svg) {
    const style = svg.style;
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("width", "17px", "important");
    style.setProperty("height", "17px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("filter", "drop-shadow(0 1px 1px rgba(0, 0, 0, 0.18))", "important");
  }

  function applyLookupActionDividerStyle(divider, tone) {
    const style = divider.style;
    const dark = tone === "dark";
    style.setProperty("display", "block", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "2", "important");
    style.setProperty("flex", "0 0 1px", "important");
    style.setProperty("width", "1px", "important");
    style.setProperty("height", "16px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty(
      "background",
      dark
        ? "rgba(255, 255, 255, 0.14)"
        : "rgba(12, 24, 31, 0.12)",
      "important"
    );
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("pointer-events", "none", "important");
  }

  function applyLookupTriggerSheenStyle(sheen, tone) {
    const style = sheen.style;
    const dark = tone === "dark";
    style.setProperty("position", "absolute", "important");
    style.setProperty("inset", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "inset 0 1px 0 rgba(255, 255, 255, 0.42), inset 0 -1px 0 rgba(0, 0, 0, 0.18)"
        : "inset 0 1px 0 rgba(255, 255, 255, 0.78), inset 0 -1px 0 rgba(14, 35, 44, 0.10)",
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
    popupAnchorRects.set(popup, rect);
    refreshPopupLiquidGlassFilter(popup);
    const margin = 8;
    const popupHeight = popup.getBoundingClientRect().height;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const preferredTop = popupHeight <= spaceBelow || spaceBelow >= spaceAbove
      ? rect.bottom + margin
      : rect.top - popupHeight - margin;
    const top = Math.max(margin, Math.min(window.innerHeight - popupHeight - margin, preferredTop));
    const left = Math.max(margin, Math.min(window.innerWidth - popup.offsetWidth - margin, rect.left));
    popup.style.setProperty("top", `${top}px`, "important");
    popup.style.setProperty("left", `${left}px`, "important");
  }

  function positionLookupTrigger(button, rect) {
    const margin = 8;
    const gap = 4;
    const spaceAbove = rect.top - margin;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const preferredTop =
      spaceAbove >= button.offsetHeight + gap || spaceAbove >= spaceBelow
        ? rect.top - button.offsetHeight - gap
        : rect.bottom + gap;
    const top = Math.max(
      margin,
      Math.min(window.innerHeight - button.offsetHeight - margin, preferredTop)
    );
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
    window.clearTimeout(selectionLookupTimer);
    selectionLookupTimer = window.setTimeout(() => {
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

  function percentile(values, p) {
    if (values.length === 0) {
      return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[index];
  }

  function normalize(value) {
    if (CORE?.normalizeSurface) {
      return CORE.normalizeSurface(value);
    }
    return String(value ?? "")
      .trim()
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/gu, " ")
      .toLocaleLowerCase("en-US");
  }

  function arrayOfStrings(value) {
    return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
  }
})();
