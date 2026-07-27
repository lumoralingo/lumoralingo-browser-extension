const TOKEN_RE = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;
const WORD_SURFACE_RE = /^[A-Za-z]+(?:['’\-][A-Za-z]+)*$/;

export function createWordbookValueTools(options) {
  const normalize = options.normalize;

  function arrayOfStrings(value) {
    return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
  }

  function opaqueKeyFromPayload(payload, source) {
    return String(
      payload?.opaqueWordbookKey ??
      payload?.wordbook?.opaqueWordbookKey ??
      `${normalizedWordbookSource(source)}:default`
    );
  }

  function normalizedWordbookSource(source) {
    if (source === "lumoralingo" || source === "mock-backend") {
      return source;
    }
    return "local";
  }

  function cloneWordbookEntries(value) {
    return Array.isArray(value) ? value.map(cloneWordbookEntry).filter((entry) => entry !== null) : [];
  }

  function cloneWordbookEntry(entry) {
    if (typeof entry === "string") {
      return entry;
    }
    if (!entry || typeof entry !== "object") {
      return null;
    }
    return {
      ...entry,
      ...(Array.isArray(entry.variants) ? { variants: [...entry.variants] } : {})
    };
  }

  function entryCanonical(entry) {
    return normalize(typeof entry === "string" ? entry : entry?.canonical ?? entry?.surface ?? "");
  }

  function entryIsHighlightable(entry) {
    return typeof entry === "string" || Boolean(
      entry && entry.highlight !== false && entry.status !== "mastered" && entry.status !== "ignored"
    );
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
      const canonical = entryCanonical(word);
      if (!canonical) {
        continue;
      }
      sources.set(
        canonical,
        word?.source === "unfamiliar" ? "unfamiliar" : word?.source === "wordbook" ? "wordbook" : "local"
      );
    }
    return sources;
  }

  function matcherContentIdentity(effective, source, key, revision) {
    const serializeEntry = (entry) => typeof entry === "string"
      ? [normalize(entry), "", "", true, []]
      : [
          entryCanonical(entry),
          String(entry?.id ?? ""),
          String(entry?.status ?? ""),
          entry?.highlight !== false,
          arrayOfStrings(entry?.variants).map(normalize).sort()
        ];
    return JSON.stringify({
      source: normalizedWordbookSource(source),
      key,
      revision,
      words: effective.words.map(serializeEntry),
      phrases: effective.phrases.map(serializeEntry),
      mastered: Array.from(effective.mastered).sort()
    });
  }

  function fallbackBuildHighlightMatcher(input) {
    const words = buildVocabulary((input.words ?? []).filter((entry) => typeof entry !== "string"));
    const phrases = new Map();
    for (const entry of input.phrases ?? []) {
      const canonical = entryCanonical(entry);
      if (!canonical || !canonical.includes(" ") || !entryIsHighlightable(entry)) {
        continue;
      }
      phrases.set(canonical, {
        wordId: typeof entry === "string" ? `phrase:${canonical}` : entry.id,
        canonical,
        surface: canonical,
        kind: "phrase"
      });
    }
    return { words, phrases };
  }

  function fallbackFindTextMatches(text, matcher, options = {}) {
    const matches = [];
    const canonicalFilter = options.onlyCanonical ? normalize(options.onlyCanonical) : null;
    TOKEN_RE.lastIndex = 0;
    for (let match = TOKEN_RE.exec(text); match; match = TOKEN_RE.exec(text)) {
      const token = match[0];
      const vocabularyMatch = matcher?.words?.get(normalize(token));
      if (!vocabularyMatch || (canonicalFilter && normalize(vocabularyMatch.canonical) !== canonicalFilter)) {
        continue;
      }
      matches.push({
        start: match.index,
        end: match.index + token.length,
        text: token,
        lowerText: normalize(token),
        wordId: vocabularyMatch.wordId,
        canonical: vocabularyMatch.canonical,
        kind: vocabularyMatch.kind ?? "word"
      });
    }
    TOKEN_RE.lastIndex = 0;
    return matches;
  }

  function isValidPhraseSurface(value) {
    const words = String(value ?? "").trim().split(/\s+/u);
    return words.length > 1 && words.every((word) => WORD_SURFACE_RE.test(word));
  }

  function actionPolicyForState(canonical, origin, activeCanonicals, mastered, source) {
    const active = Boolean(canonical && activeCanonicals.has(canonical));
    const known = Boolean(canonical && mastered.has(canonical));
    const lumora = source === "lumoralingo";
    return Object.freeze({
      allowLookup: true,
      allowMarkKnown: lumora && active && !known,
      allowMarkLearning: lumora && known,
      allowAddLearning:
        ["manual-page", "youtube-caption", "reserved-player-selection"].includes(origin) &&
        !active &&
        !known,
      allowCaptionContextForLearning: true
    });
  }

  return Object.freeze({
    actionPolicyForState,
    arrayOfStrings,
    buildEntrySources,
    buildVocabulary,
    cloneWordbookEntries,
    cloneWordbookEntry,
    entryCanonical,
    entryIsHighlightable,
    fallbackBuildHighlightMatcher,
    fallbackFindTextMatches,
    isValidPhraseSurface,
    matcherContentIdentity,
    normalizedWordbookSource,
    opaqueKeyFromPayload
  });
}

export function firstBoolean(...values) {
  return values.find((value) => typeof value === "boolean");
}

export function firstLookupPopupTheme(...values) {
  return values.find((value) => value === "light" || value === "dark") ?? "light";
}
