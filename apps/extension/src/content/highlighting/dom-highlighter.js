import { DEFAULT_LEARNING_LANGUAGE, tokenize } from "@lumoralingo/language-core";
import { articleChanged, languageAtNode, invalidatePageLanguage } from "../language-context.js";
import { extensionI18n } from "../../i18n.js";
import { recordRuntimeMetric } from "../state/runtime-values.js";

const SCAN_WORK_BUDGET_MS = 8;

// A scan already traverses light DOM and open shadow roots, so nested mutation
// roots only repeat work. Keep the shallowest connected roots in stable order.
export function compactMutationScanRoots(roots) {
  const candidates = Array.from(new Set(roots))
    .filter((root) => root && root.isConnected !== false)
    .map((root, index) => ({ root, index, depth: scanTreeDepth(root) }))
    .sort((left, right) => left.depth - right.depth || left.index - right.index);

  const selected = [];
  const selectedRoots = new Set();
  for (const { root } of candidates) {
    let covered = false;
    for (let current = root; current; current = scanTreeParent(current)) {
      if (selectedRoots.has(current)) {
        covered = true;
        break;
      }
    }
    if (!covered) {
      selected.push(root);
      selectedRoots.add(root);
    }
  }
  return selected;
}

function scanTreeDepth(node) {
  let depth = 0;
  for (let current = node; current; current = scanTreeParent(current)) {
    depth += 1;
  }
  return depth;
}

function scanTreeParent(node) {
  return node?.parentNode ?? node?.host ?? null;
}

export function createDomHighlighter(options) {
  const {
    applyHighlightStyle,
    closeInvalidInteractionTargets,
    closeLookupTrigger,
    closePopup,
    closePopupIfTargetDetached,
    diagnostics,
    ensureShadowStyle,
    getHighlightCountForCanonical,
    legacyHandleByElement,
    legacyHandleUnregister,
    logLearningEvent,
    nodeInsideReservedPlayer,
    normalize,
    onHighlightInserted,
    onHighlightRemoved,
    onHighlightsChanged,
    onPopupDetached,
    percentile,
    registerLegacyHighlightTarget,
    scanGuard,
    state,
    syncRuntimeDiagnosticsPublicationGeneration,
    textSourceRuntime
  } = options;
  const CORE = options.core;
  const DIAGNOSTICS_ID = options.diagnosticsId;
  const EXPECTED_ID = options.expectedId;
  const HIGHLIGHT_CLASS = options.highlightClass;
  const MUTATION_DEBOUNCE_MS = options.mutationDebounceMs;
  const SKIP_TAGS = options.skipTags;

  const WRAP_CHUNK_TEXT_NODE_COUNT = options.wrapChunkTextNodeCount;
  let occurrenceIndex = 0;
  let mutationTimer = 0;
  let scanInProgress = false;
  let forceDocumentRescanPending = false;
  const pendingMutationRoots = new Set();
  const scannedTextNodes = new WeakSet();
  const mutationScanDurations = [];
  const observedMutationRoots = new WeakSet();

  function installMutationObserver(root = document.documentElement) {
    if (!root || observedMutationRoots.has(root)) {
      return;
    }

    const observer = new MutationObserver((mutations) => {
      const popup = state.activePopupElement;
      if (
        popup &&
        !popup.isConnected &&
        mutations.some((mutation) => Array.from(mutation.removedNodes).some(
          (node) => node === popup || node.contains?.(popup)
        ))
      ) {
        if (typeof onPopupDetached === "function") {
          onPopupDetached(popup, { reason: "host-ancestor-detached" });
        } else {
          closePopup({ restorePointerHold: false });
        }
      }
      if (state.highlightingDisabled) {
        if (mutations.some((mutation) => !shouldIgnoreMutation(mutation))) {
          pendingMutationRoots.clear();
          pendingMutationRoots.add(document.body ?? document.documentElement);
        }
        return;
      }
      const changedArticle = articleChanged();
      if (changedArticle) {
        invalidatePageLanguage();
        resetLanguageScope(document.body ?? document.documentElement);
      }
      for (const mutation of mutations) {
        if (shouldIgnoreMutation(mutation)) {
          continue;
        }
        if (mutation.type === "attributes") {
          if (mutation.target === document.documentElement) invalidatePageLanguage();
          if (!changedArticle) resetLanguageScope(mutation.target);
          continue;
        }
        if (mutation.type === "characterData") {
          scannedTextNodes.delete(mutation.target);
          pendingMutationRoots.add(mutation.target);
          continue;
        }

        for (const node of mutation.removedNodes) {
          unregisterLegacyTargetsInSubtree(node);
          if (
            state.activeLookupTrigger &&
            !state.activeLookupTrigger.isConnected &&
            (node === state.activeLookupTrigger || node.contains?.(state.activeLookupTrigger))
          ) {
            closeLookupTrigger();
          }
        }

        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            if (legacyScanDecision(node).skip) {
              continue;
            }
            scannedTextNodes.delete(node);
            pendingMutationRoots.add(node);
          } else if (node.nodeType === Node.ELEMENT_NODE && !shouldPruneLegacyElement(node, true)) {
            if (node.shadowRoot) {
              ensureShadowStyle(node.shadowRoot);
              installMutationObserver(node.shadowRoot);
            }
            pendingMutationRoots.add(node);
          }
        }
      }

      if (changedArticle || mutations.some((record) =>
        record.type === "attributes" || (record.type === "childList" && record.addedNodes.length)
      )) options.onSourceLanguageChanged?.();
      closeInvalidInteractionTargets("dom-mutation");

      if (pendingMutationRoots.size > 0) {
        scheduleMutationScan();
      }
    });

    observer.observe(root, {
      childList: true,
      attributes: true, attributeFilter: ["lang"],
      characterData: true,
      subtree: true
    });
    observedMutationRoots.add(root);
  }

  function resetLanguageScope(root) {
    closeLookupTrigger();
    closePopup({ restorePointerHold: false });
    const parents = new Set();
    for (const highlight of collectMatchingElements(`.${HIGHLIGHT_CLASS}`, root)) {
      legacyHandleUnregister.get(highlight)?.();
      legacyHandleUnregister.delete(highlight);
      legacyHandleByElement.delete(highlight);
      onHighlightRemoved?.(highlight);
      parents.add(highlight.parentNode);
      highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
    }
    for (const parent of parents) parent?.normalize?.();
    forceDocumentRescanPending = true;
    pendingMutationRoots.add(root);
  }

  function installOpenShadowRootObservers(root) {
    for (const shadowRoot of collectOpenShadowRoots(root, { recordPrune: true })) {
      ensureShadowStyle(shadowRoot);
      installMutationObserver(shadowRoot);
    }
  }

  function unregisterLegacyTargetsInSubtree(root) {
    const highlights = [];
    if (root instanceof Element && root.classList.contains(HIGHLIGHT_CLASS)) {
      highlights.push(root);
    }
    if (typeof root?.querySelectorAll === "function") {
      // Removing a host does not emit removal records inside its shadow tree.
      // Release those handles too: the interaction registry holds strong refs.
      highlights.push(...collectMatchingElements(`.${HIGHLIGHT_CLASS}`, root));
    }
    for (const highlight of highlights) {
      legacyHandleUnregister.get(highlight)?.();
      legacyHandleUnregister.delete(highlight);
      legacyHandleByElement.delete(highlight);
      onHighlightRemoved?.(highlight);
    }
  }

  function shouldIgnoreMutation(mutation) {
    const target = mutation.target;
    if (target.nodeType === Node.ELEMENT_NODE && shouldPruneLegacyElement(target, false)) {
      return true;
    }
    if (target.nodeType === Node.TEXT_NODE && shouldSkipLegacyScanNode(target)) {
      return true;
    }
    return false;
  }

  function scheduleMutationScan() {
    if (state.highlightingDisabled) {
      return;
    }
    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(async () => {
      if (state.highlightingDisabled) {
        return;
      }
      if (scanInProgress) {
        scheduleMutationScan();
        return;
      }
      const roots = compactMutationScanRoots(pendingMutationRoots);
      pendingMutationRoots.clear();
      const force = forceDocumentRescanPending;
      forceDocumentRescanPending = false;
      const startedAt = performance.now();
      const insertedBefore = diagnostics.workload.domNodesInserted;
      let sliceStartedAt = startedAt;
      scanInProgress = true;
      try {
        for (let index = 0; index < roots.length; index += 1) {
          if (state.highlightingDisabled) {
            break;
          }
          await scanRoot(roots[index], force ? "boundary-reserved" : "mutation", { force, notify: false });
          // Many tiny roots otherwise chain microtasks without ever yielding to
          // input. A node-count limit inside each root cannot bound this batch.
          if (index < roots.length - 1 && performance.now() - sliceStartedAt >= SCAN_WORK_BUDGET_MS) {
            await yieldToMainThread();
            sliceStartedAt = performance.now();
          }
        }
      } catch (error) {
        diagnostics.errors.push({
          phase: "mutation",
          message: error instanceof Error ? error.message : String(error)
        });
      } finally {
        scanInProgress = false;
      }

      // Discovery walks the whole page (including shadows). Run it at most
      // once per batch, and never for counters or our unmatched split text.
      if (!state.highlightingDisabled && diagnostics.workload.domNodesInserted > insertedBefore) {
        onHighlightsChanged?.(force ? "boundary-reserved" : "mutation");
      }
      recordRuntimeMetric(mutationScanDurations, performance.now() - startedAt);
      diagnostics.workload.mutationBatches += 1;
      diagnostics.timing.mutationScanP95Ms = percentile(mutationScanDurations, 95);
      closePopupIfTargetDetached();
      refreshDiagnostics();
      writeDiagnostics();
    }, MUTATION_DEBOUNCE_MS);
  }

  async function scanRoot(root, phase, options = {}) {
    if (state.highlightingDisabled || !root || shouldSkipLegacyScanNode(root, { recordPrune: true })) {
      return;
    }
    const scanStartedAt = performance.now();
    const textNodes = await collectTextNodes(root, { force: Boolean(options.force), observeShadowRoots: phase !== "initial" });
    const scanElapsedMs = performance.now() - scanStartedAt;
    if (phase === "initial") {
      diagnostics.timing.initialScanMs += scanElapsedMs;
    }

    const insertedBefore = diagnostics.workload.domNodesInserted;
    diagnostics.timing.wrapMs += await highlightTextNodes(textNodes);
    if (options.notify !== false && !state.highlightingDisabled && diagnostics.workload.domNodesInserted > insertedBefore) {
      onHighlightsChanged?.(phase);
    }
  }

  async function collectTextNodes(root, options = {}) {
    if (!root || state.highlightingDisabled || shouldSkipLegacyScanNode(root, { recordPrune: true })) {
      return [];
    }
    const textNodes = [];
    const stack = [root];
    let sliceStartedAt = performance.now();
    while (stack.length > 0) {
      // Discovery itself can dominate a large page, even when there are no
      // matches. Wrapping's work budget cannot bound this earlier DOM walk.
      if (performance.now() - sliceStartedAt >= SCAN_WORK_BUDGET_MS) {
        await yieldToMainThread();
        sliceStartedAt = performance.now();
      }
      if (state.highlightingDisabled) {
        return [];
      }
      const node = stack.pop();
      if (!node) {
        continue;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        if (acceptTextNode(node, options)) {
          textNodes.push(node);
        }
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && shouldPruneLegacyElement(node, true)) {
        continue;
      }
      if (node instanceof ShadowRoot && shouldSkipLegacyScanNode(node.host, { recordPrune: true })) {
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && node.shadowRoot) {
        ensureShadowStyle(node.shadowRoot);
        if (options.observeShadowRoots !== false) {
          installMutationObserver(node.shadowRoot);
        }
        stack.push(node.shadowRoot);
      }
      for (let child = node.lastChild; child;) {
        const previousSibling = child.previousSibling;
        stack.push(child);
        child = previousSibling;
        // A very wide subtree must not spend an entire task just queueing its
        // children before the outer traversal gets a chance to yield.
        if (performance.now() - sliceStartedAt >= SCAN_WORK_BUDGET_MS) {
          await yieldToMainThread();
          sliceStartedAt = performance.now();
          if (state.highlightingDisabled) {
            return [];
          }
        }
      }
    }
    return textNodes;
  }

  function collectOpenShadowRoots(root, options = {}) {
    const roots = [];
    const stack = root ? [root] : [];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && shouldPruneLegacyElement(node, Boolean(options.recordPrune))) {
        continue;
      }
      if (node instanceof ShadowRoot && shouldSkipLegacyScanNode(node.host, {
        recordPrune: Boolean(options.recordPrune)
      })) {
        continue;
      }
      if (node.nodeType === Node.ELEMENT_NODE && node.shadowRoot) {
        roots.push(node.shadowRoot);
        stack.push(node.shadowRoot);
      }
      for (let child = node.lastElementChild; child; child = child.previousElementSibling) {
        stack.push(child);
      }
    }
    return roots;
  }

  function acceptTextNode(node, options = {}) {
    if (nodeInsideReservedPlayer(node)) {
      diagnostics.youtubeCaptions.counters.reservedPlayerLegacyTextNodesVisited += 1;
      return false;
    }
    if (
      (!options.force && scannedTextNodes.has(node)) ||
      !node.nodeValue?.trim() ||
      shouldSkipLegacyScanNode(node)
    ) {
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

  function shouldSkipLegacyScanNode(node, options = {}) {
    if (!node || shouldSkipNode(node)) {
      return true;
    }
    const guardedNode = node instanceof ShadowRoot ? node.host : node;
    const decision = legacyScanDecision(guardedNode);
    if (decision.skip && options.recordPrune && guardedNode.nodeType === Node.ELEMENT_NODE) {
      recordReservedPlayerPrune(guardedNode, decision);
    }
    return decision.skip;
  }

  function shouldPruneLegacyElement(element, recordPrune) {
    if (shouldSkipElement(element)) {
      return true;
    }
    const decision = legacyScanDecision(element);
    if (decision.skip && recordPrune) {
      recordReservedPlayerPrune(element, decision);
    }
    return decision.skip;
  }

  function legacyScanDecision(node) {
    try {
      return scanGuard.shouldSkip(node) ?? { skip: false };
    } catch (error) {
      diagnostics.errors.push({
        phase: "scan-guard",
        message: error instanceof Error ? error.message : String(error)
      });
      return { skip: true, reason: "guard-error" };
    }
  }

  function recordReservedPlayerPrune(node, decision) {
    if (decision.reason !== "reserved-player") {
      return;
    }
    scanGuard.recordReservedPlayerPrune?.(node);
    diagnostics.youtubeCaptions.counters.reservedPlayerPruneCount =
      Number(scanGuard.reservedPlayerPruneCount ?? diagnostics.youtubeCaptions.counters.reservedPlayerPruneCount);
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
        element.hasAttribute("data-owh-lookup-trigger") ||
        element.hasAttribute("data-owh-inline-gloss-layer") ||
        element.hasAttribute("data-owh-inline-gloss") ||
        element.hasAttribute("data-owh-caption-portal") ||
        element.hasAttribute("data-owh-caption-overlay") ||
        element.hasAttribute("data-owh-caption-visual") ||
        element.hasAttribute("data-owh-interaction-target")
    );
  }

  async function highlightTextNodes(textNodes, onlyCanonical = null) {
    if (state.highlightingDisabled) {
      return 0;
    }
    let elapsedMs = 0;
    let chunkStartedAt = performance.now();

    for (let index = 0; index < textNodes.length; index += 1) {
      if (state.highlightingDisabled) {
        break;
      }
      const textNode = textNodes[index];
      if (!textNode.isConnected || shouldSkipLegacyScanNode(textNode)) {
        continue;
      }
      const text = textNode.nodeValue ?? "";
      const matches = findMatches(text, onlyCanonical);
      if (matches.length && languageAtNode(textNode).learningLanguage !==
          (state.highlightMatcher?.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE)) continue;
      if (matches.length > 0) {
        const wrapDecision = legacyScanDecision(textNode);
        if (wrapDecision.skip) {
          if (wrapDecision.reason === "reserved-player" || nodeInsideReservedPlayer(textNode)) {
            diagnostics.youtubeCaptions.counters.reservedPlayerLegacyWrapCount += 1;
          }
          scannedTextNodes.delete(textNode);
          continue;
        }
        diagnostics.workload.matches += matches.length;
        const fragment = document.createDocumentFragment();
        const insertedHighlights = [];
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
          highlight.dataset.owhMatchKind = match.kind ?? "word";
          highlight.tabIndex = 0;
          highlight.setAttribute("role", "button");
          highlight.setAttribute("aria-label", extensionI18n.t("lookup.lookUp", { term: match.text }));
          applyHighlightStyle(highlight);
          fragment.append(highlight);
          insertedHighlights.push(highlight);

          diagnostics.workload.domNodesInserted += 1;
          occurrenceIndex += 1;
          cursor = match.end;
        }

        if (cursor < text.length) {
          fragment.append(document.createTextNode(text.slice(cursor)));
        }

        textNode.replaceWith(fragment);
        for (const highlight of insertedHighlights) {
          registerLegacyHighlightTarget(highlight);
          onHighlightInserted?.(highlight);
        }
      }

      if (index < textNodes.length - 1 && (
        (index + 1) % WRAP_CHUNK_TEXT_NODE_COUNT === 0 ||
        performance.now() - chunkStartedAt >= SCAN_WORK_BUDGET_MS
      )) {
        elapsedMs += performance.now() - chunkStartedAt;
        await yieldToMainThread();
        chunkStartedAt = performance.now();
      }
    }

    return elapsedMs + performance.now() - chunkStartedAt;
  }

  function yieldToMainThread() {
    if (typeof window.scheduler?.yield === "function") {
      return window.scheduler.yield();
    }
    return new Promise((resolve) => window.setTimeout(resolve, 0));
  }

  async function yieldAfterPendingPaint() {
    if (document.visibilityState === "visible") {
      await new Promise((resolve) => {
        const finish = () => {
          window.cancelAnimationFrame(frame);
          document.removeEventListener("visibilitychange", onVisibilityChange);
          resolve();
        };
        const onVisibilityChange = () => {
          if (document.visibilityState !== "visible") {
            finish();
          }
        };
        document.addEventListener("visibilitychange", onVisibilityChange);
        const frame = window.requestAnimationFrame(finish);
      });
    }
    // An animation-frame callback runs before paint; its promise continuation
    // must also leave that rendering turn before starting a document walk.
    // Hidden tabs skip the frame wait (including a tab hidden while waiting).
    await yieldToMainThread();
  }

  function findMatches(text, onlyCanonical = null) {
    if (state.highlightingDisabled) {
      return [];
    }
    if (CORE?.findTextMatches) {
      return CORE.findTextMatches(text, state.highlightMatcher, { onlyCanonical }).map((match) => ({
        start: match.start,
        end: match.end,
        text: match.text,
        wordId: match.wordId,
        canonical: match.canonical,
        kind: match.kind
      }));
    }
    const canonical = onlyCanonical && normalize(onlyCanonical);
    return tokenize(text).flatMap((token) => {
      const match = state.vocabulary.get(token.canonicalText);
      return match && (!canonical || match.canonical === canonical)
        ? [{ ...token, wordId: match.wordId, canonical: match.canonical, kind: "word" }] : [];
    });
  }

  async function reconcileHighlightsForMatcherChange(previousMatcher, phase = "revision") {
    if (state.highlightingDisabled) {
      return {
        changedCanonicalCount: 0,
        preservedHighlightCount: 0,
        replacedHighlightCount: 0
      };
    }

    const matcherChange = describeMatcherChange(previousMatcher, state.highlightMatcher);
    if (matcherChange.changedCanonicals.size === 0) {
      return {
        changedCanonicalCount: 0,
        preservedHighlightCount: collectMatchingElements(`.${HIGHLIGHT_CLASS}`).length,
        replacedHighlightCount: 0
      };
    }

    const highlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`);
    const validity = new Map();
    const highlightsToUnwrap = new Set();
    for (const highlight of highlights) {
      const match = currentMatchForHighlight(highlight);
      validity.set(highlight, Boolean(match));
      if (!match) {
        highlightsToUnwrap.add(highlight);
      } else {
        // Sync can replace a local entry id without changing the matched word.
        // Update metadata in place so its tip, focus, and interaction survive.
        const wordId = String(match.wordId ?? "");
        if (highlight.getAttribute("data-owh-word-id") !== wordId) {
          highlight.setAttribute("data-owh-word-id", wordId);
        }
      }
    }

    markHighlightsOverlappedByChangedPhrases(
      highlights,
      validity,
      matcherChange.currentChangedPhrases,
      highlightsToUnwrap
    );

    const affectedParents = new Set();
    for (const highlight of highlightsToUnwrap) {
      legacyHandleUnregister.get(highlight)?.();
      legacyHandleUnregister.delete(highlight);
      legacyHandleByElement.delete(highlight);
      onHighlightRemoved?.(highlight);
      if (highlight.parentNode) {
        affectedParents.add(highlight.parentNode);
        highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
      }
    }
    for (const parent of affectedParents) {
      parent.normalize?.();
    }
    if (highlightsToUnwrap.size > 0) {
      closeInvalidInteractionTargets("matcher-reconciled");
    }

    await scanRoot(document.body ?? document.documentElement, phase, { force: true });
    return {
      changedCanonicalCount: matcherChange.changedCanonicals.size,
      preservedHighlightCount: highlights.length - highlightsToUnwrap.size,
      replacedHighlightCount: highlightsToUnwrap.size
    };
  }

  function describeMatcherChange(previousMatcher, currentMatcher) {
    const previous = matcherCanonicalSignatures(previousMatcher);
    const current = matcherCanonicalSignatures(currentMatcher);
    const changedCanonicals = new Set();
    for (const canonical of new Set([...previous.signatures.keys(), ...current.signatures.keys()])) {
      if (previous.signatures.get(canonical) !== current.signatures.get(canonical)) {
        changedCanonicals.add(canonical);
      }
    }
    return {
      changedCanonicals,
      currentChangedPhrases: new Set(
        Array.from(changedCanonicals).filter((canonical) => current.phraseCanonicals.has(canonical))
      )
    };
  }

  function matcherCanonicalSignatures(matcher) {
    const entriesByCanonical = new Map();
    const phraseCanonicals = new Set();
    const addEntries = (entries, fallbackKind) => {
      if (!entries || typeof entries[Symbol.iterator] !== "function") {
        return;
      }
      for (const [surface, match] of entries) {
        const canonical = normalize(match?.canonical ?? surface);
        if (!canonical) {
          continue;
        }
        const kind = match?.kind ?? fallbackKind;
        if (kind === "phrase") {
          phraseCanonicals.add(canonical);
        }
        const signatures = entriesByCanonical.get(canonical) ?? [];
        signatures.push([
          kind,
          normalize(surface),
          normalize(match?.surface ?? surface),
          String(match?.wordId ?? "")
        ].join("|"));
        entriesByCanonical.set(canonical, signatures);
      }
    };
    addEntries(matcher?.words, "word");
    addEntries(matcher?.phrases, "phrase");
    return {
      phraseCanonicals,
      signatures: new Map(
        Array.from(entriesByCanonical, ([canonical, signatures]) => [
          canonical,
          signatures.sort().join("\n")
        ])
      )
    };
  }

  function currentMatchForHighlight(highlight) {
    if (languageAtNode(highlight).learningLanguage !== (state.highlightMatcher?.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE)) return null;
    const text = highlight.textContent ?? "";
    const canonical = normalize(highlight.getAttribute("data-owh-canonical") ?? "");
    const kind = highlight.getAttribute("data-owh-match-kind") ?? "word";
    return findMatches(text).find((match) =>
      match.start === 0 &&
      match.end === text.length &&
      normalize(match.canonical) === canonical &&
      (match.kind ?? "word") === kind
    );
  }

  function markHighlightsOverlappedByChangedPhrases(
    highlights,
    validity,
    changedPhraseCanonicals,
    highlightsToUnwrap
  ) {
    if (changedPhraseCanonicals.size === 0) {
      return;
    }
    const highlightsByParent = new Map();
    for (const highlight of highlights) {
      if (!highlight.parentNode) {
        continue;
      }
      const siblings = highlightsByParent.get(highlight.parentNode) ?? [];
      siblings.push(highlight);
      highlightsByParent.set(highlight.parentNode, siblings);
    }

    for (const [parent, siblings] of highlightsByParent) {
      const text = parent.textContent ?? "";
      const phraseMatches = findMatches(text).filter(
        (match) => match.kind === "phrase" && changedPhraseCanonicals.has(normalize(match.canonical))
      );
      if (phraseMatches.length === 0) {
        continue;
      }
      const ranges = siblings.map((highlight) => {
        let start = 0;
        for (let sibling = highlight.previousSibling; sibling; sibling = sibling.previousSibling) {
          start += (sibling.textContent ?? "").length;
        }
        return {
          highlight,
          start,
          end: start + (highlight.textContent ?? "").length
        };
      });
      for (const match of phraseMatches) {
        const overlapping = ranges.filter((range) => range.start < match.end && range.end > match.start);
        if (
          overlapping.length === 1 &&
          overlapping[0].start === match.start &&
          overlapping[0].end === match.end &&
          validity.get(overlapping[0].highlight)
        ) {
          continue;
        }
        for (const range of overlapping) {
          highlightsToUnwrap.add(range.highlight);
        }
      }
    }
  }

  function refreshDiagnostics(options = {}) {
    // Correctness collection traverses the whole document and all open shadows.
    // Keep it off the production mutation/interaction path unless requested.
    if (!state.diagnosticsEnabled && !state.runtimeDiagnosticsEnabled && !options.force) {
      return;
    }
    const expected = readExpected();
    diagnostics.expected = expected.expectedHighlights;
    diagnostics.actualHighlights = collectActualHighlights();
    diagnostics.correctness = computeCorrectness(expected, diagnostics.actualHighlights);
  }

  function collectActualHighlights() {
    const legacyHighlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`).map((node) => ({
      sourceId: "legacy-dom",
      rendererId: "dom-span",
      canonical: node.getAttribute("data-owh-canonical") ?? "",
      text: node.textContent ?? "",
      matchedText: node.textContent ?? "",
      matchKind: node.getAttribute("data-owh-match-kind") ?? "word",
      containerTestId: node.getAttribute("data-owh-container") ?? "body",
      occurrenceId: node.getAttribute("data-owh-occurrence") ?? "",
      wordId: node.getAttribute("data-owh-word-id") ?? "",
      start: 0,
      end: (node.textContent ?? "").length
    }));
    return [...legacyHighlights, ...state.captionActualHighlights];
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
      nodes.push(...shadowRoot.querySelectorAll(selector));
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
    if (!state.diagnosticsEnabled) {
      return;
    }
    const runtimeSnapshot = syncRuntimeDiagnosticsPublicationGeneration();
    if (runtimeSnapshot?.effectiveSourceDesired && !state.runtimeDiagnosticsSourceReady) {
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

  async function rescanForCanonical(canonical) {
    if (state.highlightingDisabled) {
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
    let beforeCount = 0;
    scanInProgress = true;
    try {
      // The local-save response has just updated the popup's checkmark. Let
      // that feedback paint before discovery, counting, or wrapping the page.
      await yieldAfterPendingPaint();
      if (state.highlightingDisabled) {
        return;
      }
      beforeCount = getHighlightCountForCanonical(normalized);
      logLearningEvent("rescan:start", {
        canonical: normalized,
        beforeCount,
        revision: diagnostics.revision
      });
      const textNodes = await collectTextNodes(document.body, { force: true });
      diagnostics.timing.wrapMs += await highlightTextNodes(textNodes, normalized);
    } catch (error) {
      diagnostics.errors.push({
        phase: "rescan",
        message: error instanceof Error ? error.message : String(error)
      });
    } finally {
      scanInProgress = false;
    }

    recordRuntimeMetric(mutationScanDurations, performance.now() - startedAt);
    diagnostics.workload.mutationBatches += 1;
    diagnostics.timing.mutationScanP95Ms = percentile(mutationScanDurations, 95);
    refreshDiagnostics();
    writeDiagnostics();
    logLearningEvent("rescan:complete", {
      canonical: normalized,
      beforeCount,
      afterCount: getHighlightCountForCanonical(normalized),
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      revision: diagnostics.revision
    });
  }

  function clearPendingRoots() {
    pendingMutationRoots.clear();
    forceDocumentRescanPending = false;
  }

  function requestDocumentRescan(root = document.body) {
    if (!root) {
      return;
    }
    forceDocumentRescanPending = true;
    pendingMutationRoots.clear();
    pendingMutationRoots.add(root);
    scheduleMutationScan();
  }

  function resetPendingScan() {
    clearPendingRoots();
    window.clearTimeout(mutationTimer);
    mutationTimer = 0;
  }

  return Object.freeze({
    collectMatchingElements,
    collectTextNodes,
    highlightTextNodes,
    installMutationObserver,
    installOpenShadowRootObservers,
    legacyScanDecision,
    refreshDiagnostics,
    reconcileHighlightsForMatcherChange,
    rescanForCanonical,
    scanRoot,
    scheduleMutationScan,
    shouldSkipNode,
    writeDiagnostics,
    clearPendingRoots,
    requestDocumentRescan,
    resetPendingScan
  });
}
