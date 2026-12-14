import { DEFAULT_LEARNING_LANGUAGE, identifyLexicalItem } from "@lumoralingo/language-core";

export function createWordbookController(options) {
  const {
    core,
    diagnostics,
    getTextSourceRuntime,
    logLearningEvent,
    normalize,
    onMatcherPublished,
    values
  } = options;
  const {
    actionPolicyForState,
    arrayOfStrings,
    buildEntrySources,
    cloneWordbookEntries,
    cloneWordbookEntry,
    entryCanonical,
    entryIsHighlightable,
    fallbackBuildHighlightMatcher,
    matcherContentIdentity,
    normalizedWordbookSource
  } = values;

  let vocabulary = new Map();
  let highlightMatcher = { words: vocabulary, phrases: new Map() };
  let entrySourceByCanonical = new Map();
  let masteredEntries = new Set();
  let selectedWordbook = { words: [], phrases: [], mastered: { words: [], phrases: [] }, revision: null };
  let wordbookSource = "local";
  let opaqueWordbookKey = "bootstrap";
  let publishedMatcherIdentity = "";
  let matcherGeneration = 0;
  let matcherRequestEpoch = 0;
  let activeMatcherRequest = null;
  const pendingLearningMutations = new Map();

  function applyWordbookEntries(wordbook, applyOptions = {}) {
    const nextOpaqueKey = String(applyOptions.opaqueWordbookKey || opaqueWordbookKey || "local:default");
    if (opaqueWordbookKey !== "bootstrap" && nextOpaqueKey !== opaqueWordbookKey) {
      pendingLearningMutations.clear();
    }
    opaqueWordbookKey = nextOpaqueKey;
    selectedWordbook = {
      lang: wordbook?.lang ?? DEFAULT_LEARNING_LANGUAGE,
      words: cloneWordbookEntries(wordbook?.words),
      phrases: cloneWordbookEntries(wordbook?.phrases),
      mastered: {
        words: arrayOfStrings(wordbook?.mastered?.words),
        phrases: arrayOfStrings(wordbook?.mastered?.phrases)
      },
      revision: wordbook?.revision ?? null
    };
    diagnostics.revision = selectedWordbook.revision;
    return publishSelectedWordbook(applyOptions.reason ?? "remote-refresh", {
      force: Boolean(applyOptions.force)
    });
  }

  function publishSelectedWordbook(reason, publishOptions = {}) {
    const effective = effectiveWordbookWithPending(selectedWordbook, opaqueWordbookKey);
    const nextMatcher = core?.buildHighlightMatcher
      ? core.buildHighlightMatcher({ learningLanguage: selectedWordbook.lang, words: effective.words, phrases: effective.phrases })
      : fallbackBuildHighlightMatcher({ words: effective.words, phrases: effective.phrases });
    const identity = matcherContentIdentity(
      effective,
      wordbookSource,
      opaqueWordbookKey,
      selectedWordbook.revision
    );
    if (!publishOptions.force && identity === publishedMatcherIdentity) {
      return false;
    }

    const nextGeneration = matcherGeneration + 1;
    const activeCanonicals = new Set([
      ...Array.from(nextMatcher.words.values(), (match) => normalize(match.canonical)),
      ...Array.from(nextMatcher.phrases.values(), (match) => normalize(match.canonical))
    ].filter(Boolean));
    const masteredSnapshot = new Set(effective.mastered);
    const sourceSnapshot = normalizedWordbookSource(wordbookSource);
    const snapshot = {
      matcherGeneration: nextGeneration,
      wordbookRevision: selectedWordbook.revision,
      opaqueWordbookKey,
      matcher: nextMatcher,
      learningState: {
        wordbookSource: sourceSnapshot,
        masteredCanonicals: masteredSnapshot,
        policyFor: (canonical, origin) => actionPolicyForState(
          normalize(canonical),
          origin,
          activeCanonicals,
          masteredSnapshot,
          sourceSnapshot
        )
      }
    };
    const previousLocalMatcher = {
      highlightMatcher,
      vocabulary,
      masteredEntries,
      entrySourceByCanonical
    };
    highlightMatcher = nextMatcher;
    vocabulary = nextMatcher.words;
    masteredEntries = masteredSnapshot;
    entrySourceByCanonical = buildEntrySources([...effective.words, ...effective.phrases]);
    try {
      const textSourceRuntime = getTextSourceRuntime();
      if (textSourceRuntime && !textSourceRuntime.setMatcher(snapshot)) {
        restoreLocalMatcher(previousLocalMatcher);
        return false;
      }
    } catch (error) {
      restoreLocalMatcher(previousLocalMatcher);
      throw error;
    }

    matcherGeneration = nextGeneration;
    publishedMatcherIdentity = identity;
    onMatcherPublished(reason);
    return true;
  }

  function restoreLocalMatcher(previous) {
    highlightMatcher = previous.highlightMatcher;
    vocabulary = previous.vocabulary;
    masteredEntries = previous.masteredEntries;
    entrySourceByCanonical = previous.entrySourceByCanonical;
  }

  function effectiveWordbookWithPending(wordbook, key) {
    let words = cloneWordbookEntries(wordbook.words);
    let phrases = cloneWordbookEntries(wordbook.phrases);
    const mastered = new Set([
      ...arrayOfStrings(wordbook.mastered?.words),
      ...arrayOfStrings(wordbook.mastered?.phrases)
    ].map(normalize).filter(Boolean));
    const activeCanonicals = () => new Set([...words, ...phrases]
      .filter((entry) => entryIsHighlightable(entry))
      .map(entryCanonical)
      .filter(Boolean));

    for (const [canonical, pending] of pendingLearningMutations) {
      if (pending.opaqueWordbookKey !== key) {
        continue;
      }
      const active = activeCanonicals();
      const confirmed = pending.state === "learning"
        ? active.has(canonical) && !mastered.has(canonical)
        : pending.state === "mastered"
          ? !active.has(canonical) && mastered.has(canonical)
          : !mastered.has(canonical);
      if (confirmed) {
        pendingLearningMutations.delete(canonical);
        logLearningEvent("pending-state:confirmed", {
          operationId: pending.operationId,
          action: pending.state,
          canonical,
          revision: wordbook.revision
        });
        continue;
      }

      if (pending.state === "learning" && pending.entry) {
        words = words.filter((entry) => entryCanonical(entry) !== canonical);
        phrases = phrases.filter((entry) => entryCanonical(entry) !== canonical);
        const entry = cloneWordbookEntry(pending.entry);
        if (entry?.kind === "phrase" || identifyLexicalItem(canonical, wordbook.lang).itemType === "phrase") {
          phrases.push(entry);
        } else {
          words.push(entry);
        }
        mastered.delete(canonical);
      } else if (pending.state === "mastered") {
        words = words.filter((entry) => entryCanonical(entry) !== canonical);
        phrases = phrases.filter((entry) => entryCanonical(entry) !== canonical);
        mastered.add(canonical);
      } else {
        // Clearing mastery may reveal server-projected evidence, but must not
        // synthesize an unfamiliar entry when no evidence exists.
        mastered.delete(canonical);
      }
      logLearningEvent("pending-state:overlaid", {
        operationId: pending.operationId,
        action: pending.state,
        canonical,
        revision: wordbook.revision
      });
    }
    return { words, phrases, mastered };
  }

  function beginMatcherRequest(configGeneration, runtimeOpaqueWordbookKey) {
    const token = {
      requestEpoch: ++matcherRequestEpoch,
      configGeneration,
      opaqueWordbookKey: runtimeOpaqueWordbookKey || null
    };
    activeMatcherRequest = token;
    return token;
  }

  function invalidateMatcherRequests() {
    matcherRequestEpoch += 1;
    activeMatcherRequest = null;
    getTextSourceRuntime()?.matcher?.invalidateRequests?.();
  }

  function isMatcherRequestCurrent(token, responseOpaqueKey, configGeneration, runtimeOpaqueWordbookKey) {
    if (!token.opaqueWordbookKey) {
      token.opaqueWordbookKey = responseOpaqueKey;
    }
    return Boolean(
      activeMatcherRequest === token &&
      token.requestEpoch === matcherRequestEpoch &&
      token.configGeneration === configGeneration &&
      token.opaqueWordbookKey === responseOpaqueKey &&
      (!runtimeOpaqueWordbookKey || token.opaqueWordbookKey === runtimeOpaqueWordbookKey)
    );
  }

  function clearActiveMatcherRequest() {
    activeMatcherRequest = null;
  }

  function addVocabularyEntry(entry, operationId) {
    if (!entry) {
      return false;
    }
    const canonical = normalize(entry.canonical ?? entry.surface);
    if (!canonical) {
      return false;
    }
    const alreadyActive = Array.from(highlightMatcher.words.values()).some(
      (match) => normalize(match.canonical) === canonical
    ) || highlightMatcher.phrases.has(canonical);
    if (alreadyActive && !masteredEntries.has(canonical)) {
      return false;
    }
    pendingLearningMutations.set(canonical, {
      state: "learning",
      entry: cloneWordbookEntry(entry),
      operationId,
      opaqueWordbookKey
    });
    invalidateMatcherRequests();
    return publishSelectedWordbook("add-learning", { force: true });
  }

  function removeVocabularyEntry(value, operationId) {
    const canonical = normalize(value);
    if (!canonical) {
      return false;
    }
    const alreadyRemoved = !Array.from(highlightMatcher.words.values()).some(
      (match) => normalize(match.canonical) === canonical
    ) && !highlightMatcher.phrases.has(canonical);
    if (alreadyRemoved && masteredEntries.has(canonical)) {
      return false;
    }
    pendingLearningMutations.set(canonical, {
      state: "mastered",
      operationId,
      opaqueWordbookKey
    });
    invalidateMatcherRequests();
    return publishSelectedWordbook("mark-known", { force: true });
  }

  function clearMasteryOverride(value, operationId) {
    const canonical = normalize(value);
    if (!canonical || !masteredEntries.has(canonical)) {
      return false;
    }
    pendingLearningMutations.set(canonical, {
      state: "unmastered",
      operationId,
      opaqueWordbookKey
    });
    invalidateMatcherRequests();
    return publishSelectedWordbook("clear-mastered", { force: true });
  }

  function actionPolicy(canonical, origin) {
    const normalized = normalize(canonical);
    const activeCanonicals = new Set([
      ...Array.from(highlightMatcher.words.values(), (match) => normalize(match.canonical)),
      ...Array.from(highlightMatcher.phrases.values(), (match) => normalize(match.canonical))
    ].filter(Boolean));
    return actionPolicyForState(
      normalized,
      origin,
      activeCanonicals,
      masteredEntries,
      normalizedWordbookSource(wordbookSource)
    );
  }

  function containsCanonical(value) {
    const canonical = normalize(value);
    return Boolean(
      canonical && (
        highlightMatcher.phrases.has(canonical) ||
        Array.from(highlightMatcher.words.values()).some(
          (match) => normalize(match.canonical) === canonical
        )
      )
    );
  }

  return Object.freeze({
    actionPolicy,
    addVocabularyEntry,
    applyWordbookEntries,
    clearMasteryOverride,
    beginMatcherRequest,
    clearActiveMatcherRequest,
    clearPendingLearningMutations: () => pendingLearningMutations.clear(),
    containsCanonical,
    invalidateMatcherRequests,
    isMatcherRequestCurrent,
    isLumoraWordbook: () => wordbookSource === "lumoralingo",
    publishSelectedWordbook,
    removeVocabularyEntry,
    setSource: (source) => { wordbookSource = String(source ?? "local"); },
    get activeMatcherRequest() { return activeMatcherRequest; },
    get entrySourceByCanonical() { return entrySourceByCanonical; },
    get highlightMatcher() { return highlightMatcher; },
    get masteredEntries() { return masteredEntries; },
    get matcherGeneration() { return matcherGeneration; },
    get opaqueWordbookKey() { return opaqueWordbookKey; },
    get pendingLearningMutations() { return pendingLearningMutations; },
    get selectedWordbook() { return selectedWordbook; },
    get vocabulary() { return vocabulary; },
    get wordbookSource() { return wordbookSource; }
  });
}
