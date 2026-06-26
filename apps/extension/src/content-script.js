(() => {
  const HIGHLIGHT_CLASS = "owh-highlight";
  const DIAGNOSTICS_ID = "__owh_diagnostics__";
  const EXPECTED_ID = "owh-expected";
  const TOKEN_RE = /[A-Za-z]+(?:'[A-Za-z]+)?/g;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);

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
      totalMs: 0
    },
    workload: {
      textNodesVisited: 0,
      charactersScanned: 0,
      matches: 0,
      domNodesInserted: 0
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
        writeDiagnostics();
        return;
      }

      diagnostics.revision = wordbookResponse.wordbook.revision;
      const vocabStartedAt = performance.now();
      const vocabulary = buildVocabulary(wordbookResponse.wordbook.words ?? []);
      diagnostics.timing.vocabBuildMs = performance.now() - vocabStartedAt;

      const scanStartedAt = performance.now();
      const textNodes = collectTextNodes(document.body);
      diagnostics.timing.initialScanMs = performance.now() - scanStartedAt;

      const wrapStartedAt = performance.now();
      highlightTextNodes(textNodes, vocabulary);
      diagnostics.timing.wrapMs = performance.now() - wrapStartedAt;
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;

      diagnostics.expected = readExpected().expectedHighlights;
      diagnostics.correctness = computeCorrectness(readExpected(), diagnostics.actualHighlights);
      writeDiagnostics();
      installHoverHandlers();
    } catch (error) {
      diagnostics.errors.push({
        phase: "initialize",
        message: error instanceof Error ? error.message : String(error)
      });
      diagnostics.timing.totalMs = performance.now() - totalStartedAt;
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
    const vocabulary = new Map();
    for (const word of words) {
      if (word.highlight === false || word.status === "mastered" || word.status === "ignored") {
        continue;
      }

      const canonical = normalize(word.surface);
      const surfaces = new Set([word.surface, ...(word.variants ?? [])]);
      for (const surface of surfaces) {
        const normalized = normalize(surface);
        if (!normalized || vocabulary.has(normalized)) {
          continue;
        }
        vocabulary.set(normalized, {
          wordId: word.id,
          canonical
        });
      }
    }
    return vocabulary;
  }

  function collectTextNodes(root) {
    if (!root) {
      return [];
    }

    const textNodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue?.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        if (shouldSkipNode(node)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      textNodes.push(node);
      diagnostics.workload.textNodesVisited += 1;
      diagnostics.workload.charactersScanned += node.nodeValue.length;
    }

    return textNodes;
  }

  function shouldSkipNode(node) {
    let element = node.parentElement;
    while (element) {
      if (
        SKIP_TAGS.has(element.tagName) ||
        element.isContentEditable ||
        element.id === EXPECTED_ID ||
        element.id === DIAGNOSTICS_ID ||
        element.classList?.contains(HIGHLIGHT_CLASS) ||
        element.hasAttribute("data-owh-popup")
      ) {
        return true;
      }
      element = element.parentElement;
    }
    return false;
  }

  function highlightTextNodes(textNodes, vocabulary) {
    let occurrenceIndex = 0;

    for (const textNode of textNodes) {
      const text = textNode.nodeValue ?? "";
      const matches = findMatches(text, vocabulary);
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
        fragment.append(highlight);

        diagnostics.actualHighlights.push({
          canonical: match.canonical,
          text: match.text,
          containerTestId,
          occurrenceId,
          wordId: match.wordId
        });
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

  function findMatches(text, vocabulary) {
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
      duplicateWrap: Array.from(document.querySelectorAll(`.${HIGHLIGHT_CLASS} .${HIGHLIGHT_CLASS}`)).map((node) => ({
        canonical: node.getAttribute("data-owh-canonical") ?? "",
        text: node.textContent ?? "",
        containerTestId: node.getAttribute("data-owh-container") ?? "body"
      }))
    };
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
    const popup = getPopup();
    popup.dataset.state = "loading";
    popup.textContent = "Loading...";
    positionPopup(popup, target.getBoundingClientRect());

    const canonical = target.dataset.owhCanonical;
    const response = await sendMessage({
      type: "OWH_LOOKUP",
      word: target.dataset.owhWord,
      canonical,
      context: nearestSentence(target)
    });

    popup.dataset.cacheHit = String(Boolean(response.cacheHit));
    if (!response.ok) {
      popup.dataset.state = String(response.status ?? "error");
      popup.replaceChildren(errorNode(response, () => {
        void showPopup(target);
      }));
      positionPopup(popup, target.getBoundingClientRect());
      return;
    }

    popup.dataset.state = "success";
    popup.replaceChildren(resultNode(response.result));
    positionPopup(popup, target.getBoundingClientRect());
  }

  function getPopup() {
    let popup = document.querySelector("[data-owh-popup]");
    if (!popup) {
      popup = document.createElement("div");
      popup.setAttribute("data-owh-popup", "");
      popup.className = "owh-popup";
      document.documentElement.append(popup);
    }
    return popup;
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
    retry.addEventListener("click", onRetry);
    wrapper.append(message, retry);
    return wrapper;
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

  function normalize(value) {
    return String(value ?? "").toLocaleLowerCase("en-US");
  }
})();
