export type WordStatus = "learning" | "mastered" | "ignored";

export interface WordbookEntry {
  id: string;
  surface: string;
  variants?: string[];
  status?: WordStatus;
  priority?: number;
  highlight?: boolean;
  kind?: "word" | "phrase";
  source?: string;
}

export interface VocabularyMatch {
  wordId: string;
  canonical: string;
  surface: string;
  kind: "word" | "phrase";
}

export interface TextMatch {
  start: number;
  end: number;
  text: string;
  lowerText: string;
  wordId: string;
  canonical: string;
  kind: "word" | "phrase";
}

export interface ExpectedHighlight {
  canonical: string;
  text: string;
  containerTestId: string;
}

export interface ActualHighlight extends ExpectedHighlight {
  occurrenceId?: string;
  wordId?: string;
}

export interface HighlightDiff {
  missing: ExpectedHighlight[];
  falsePositive: ActualHighlight[];
  wrongContainer: ActualHighlight[];
  duplicateWrap: ActualHighlight[];
}

export interface HighlightMatcher {
  words: Map<string, VocabularyMatch>;
  phrases: Map<string, VocabularyMatch>;
}

export interface TokenSpan {
  start: number;
  end: number;
  text: string;
  canonical: string;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  match?: VocabularyMatch;
}

const ENGLISH_TOKEN_RE = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;
const PHRASE_TRIE_CACHE = new WeakMap<HighlightMatcher, TrieNode>();

export function normalizeSurface(value: string): string {
  return String(value ?? "")
    .trim()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/gu, " ")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function buildVocabulary(words: WordbookEntry[]): Map<string, VocabularyMatch> {
  return buildHighlightMatcher({ words }).words;
}

export function buildHighlightMatcher(input: {
  words?: WordbookEntry[];
  phrases?: WordbookEntry[] | string[];
}): HighlightMatcher {
  const words = new Map<string, VocabularyMatch>();
  const phrases = new Map<string, VocabularyMatch>();

  for (const word of input.words ?? []) {
    if (word.highlight === false || word.status === "mastered" || word.status === "ignored") {
      continue;
    }
    const canonical = normalizeSurface(word.surface);
    if (!canonical) {
      continue;
    }
    const kind = word.kind ?? (canonical.includes(" ") ? "phrase" : "word");
    const match: VocabularyMatch = {
      wordId: word.id,
      canonical,
      surface: canonical,
      kind
    };
    if (kind === "phrase") {
      if (!phrases.has(canonical)) {
        phrases.set(canonical, match);
      }
      continue;
    }
    const surfaces = new Set([word.surface, ...(word.variants ?? [])]);
    for (const surface of surfaces) {
      const normalized = normalizeSurface(surface);
      if (!normalized || words.has(normalized)) {
        continue;
      }
      words.set(normalized, {
        wordId: word.id,
        canonical,
        surface: normalized,
        kind: "word"
      });
    }
  }

  for (const phrase of input.phrases ?? []) {
    if (typeof phrase === "string") {
      const canonical = normalizeSurface(phrase);
      if (!canonical.includes(" ") || phrases.has(canonical)) {
        continue;
      }
      phrases.set(canonical, {
        wordId: `phrase:${canonical}`,
        canonical,
        surface: canonical,
        kind: "phrase"
      });
      continue;
    }
    if (phrase.highlight === false || phrase.status === "mastered" || phrase.status === "ignored") {
      continue;
    }
    const canonical = normalizeSurface(phrase.surface);
    if (!canonical.includes(" ") || phrases.has(canonical)) {
      continue;
    }
    phrases.set(canonical, {
      wordId: phrase.id,
      canonical,
      surface: canonical,
      kind: "phrase"
    });
  }

  const matcher = { words, phrases };
  PHRASE_TRIE_CACHE.set(matcher, buildPhraseTrie(phrases));
  return matcher;
}

export function findTextMatches(
  text: string,
  vocabulary: Map<string, VocabularyMatch> | HighlightMatcher,
  options: { onlyCanonical?: string | null } = {}
): TextMatch[] {
  const matcher = vocabulary instanceof Map ? { words: vocabulary, phrases: new Map<string, VocabularyMatch>() } : vocabulary;
  const tokens = tokenizeWithSpans(text);
  if (tokens.length === 0) {
    return [];
  }

  let phraseTrie = PHRASE_TRIE_CACHE.get(matcher);
  if (!phraseTrie) {
    phraseTrie = buildPhraseTrie(matcher.phrases);
    PHRASE_TRIE_CACHE.set(matcher, phraseTrie);
  }
  const onlyCanonical = options.onlyCanonical ? normalizeSurface(options.onlyCanonical) : null;
  const matches: TextMatch[] = [];
  let index = 0;

  while (index < tokens.length) {
    const phraseMatch = longestPhraseFrom(tokens, index, phraseTrie);
    if (phraseMatch) {
      if (!onlyCanonical || phraseMatch.match.canonical === onlyCanonical) {
        matches.push({
          start: phraseMatch.start,
          end: phraseMatch.end,
          text: text.slice(phraseMatch.start, phraseMatch.end),
          lowerText: phraseMatch.match.canonical,
          wordId: phraseMatch.match.wordId,
          canonical: phraseMatch.match.canonical,
          kind: "phrase"
        });
      }
      index = phraseMatch.tokenEnd;
      continue;
    }

    const token = tokens[index];
    const wordMatch = matcher.words.get(token.canonical);
    if (wordMatch && (!onlyCanonical || wordMatch.canonical === onlyCanonical)) {
      matches.push({
        start: token.start,
        end: token.end,
        text: token.text,
        lowerText: token.canonical,
        wordId: wordMatch.wordId,
        canonical: wordMatch.canonical,
        kind: "word"
      });
    }
    index += 1;
  }

  return matches;
}

export function compareHighlights(expected: ExpectedHighlight[], actual: ActualHighlight[]): HighlightDiff {
  const expectedCounts = new Map<string, number>();
  for (const item of expected) {
    const key = highlightKey(item);
    expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1);
  }

  const missing: ExpectedHighlight[] = [];
  for (const item of expected) {
    const key = highlightKey(item);
    const count = actual.filter((actualItem) => highlightKey(actualItem) === key).length;
    const wantedCount = expected.filter((expectedItem) => highlightKey(expectedItem) === key).length;
    if (count < wantedCount && !missing.some((missingItem) => highlightKey(missingItem) === key)) {
      for (let index = count; index < wantedCount; index += 1) {
        missing.push(item);
      }
    }
  }

  const falsePositive: ActualHighlight[] = [];
  const remainingExpectedCounts = new Map(expectedCounts);
  for (const item of actual) {
    const key = highlightKey(item);
    const remaining = remainingExpectedCounts.get(key) ?? 0;
    if (remaining > 0) {
      remainingExpectedCounts.set(key, remaining - 1);
    } else {
      falsePositive.push(item);
    }
  }

  return {
    missing,
    falsePositive,
    wrongContainer: [],
    duplicateWrap: []
  };
}

export function highlightKey(item: ExpectedHighlight): string {
  return [normalizeSurface(item.canonical), normalizeSurface(item.text), item.containerTestId].join("|");
}

export function tokenizeWithSpans(text: string): TokenSpan[] {
  const tokens: TokenSpan[] = [];
  ENGLISH_TOKEN_RE.lastIndex = 0;
  for (let match = ENGLISH_TOKEN_RE.exec(text); match; match = ENGLISH_TOKEN_RE.exec(text)) {
    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      canonical: normalizeSurface(match[0])
    });
  }
  return tokens;
}

function buildPhraseTrie(phrases: Map<string, VocabularyMatch>): TrieNode {
  const root: TrieNode = { children: new Map() };
  for (const [phrase, match] of phrases.entries()) {
    const tokens = phrase.split(" ").filter(Boolean);
    if (tokens.length < 2) {
      continue;
    }
    let node = root;
    for (const token of tokens) {
      let child = node.children.get(token);
      if (!child) {
        child = { children: new Map() };
        node.children.set(token, child);
      }
      node = child;
    }
    node.match = match;
  }
  return root;
}

function longestPhraseFrom(
  tokens: TokenSpan[],
  startIndex: number,
  root: TrieNode
): { start: number; end: number; tokenEnd: number; match: VocabularyMatch } | null {
  let node: TrieNode | undefined = root;
  let best: { start: number; end: number; tokenEnd: number; match: VocabularyMatch } | null = null;
  for (let index = startIndex; index < tokens.length; index += 1) {
    node = node.children.get(tokens[index].canonical);
    if (!node) {
      break;
    }
    if (node.match) {
      best = {
        start: tokens[startIndex].start,
        end: tokens[index].end,
        tokenEnd: index + 1,
        match: node.match
      };
    }
  }
  return best;
}
