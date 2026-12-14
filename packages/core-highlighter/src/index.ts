import * as languageCore from "@lumoralingo/language-core";
import {
  canonicalizeText, createMatcher, identifyLexicalItem, tokenize, visibleMatches,
  type LearningLanguage
} from "@lumoralingo/language-core";
export { languageCore };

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
  learningLanguage?: LearningLanguage;
  words: Map<string, VocabularyMatch>;
  phrases: Map<string, VocabularyMatch>;
}

export interface TokenSpan {
  start: number;
  end: number;
  text: string;
  canonical: string;
}

const compiled = new WeakMap<HighlightMatcher, ReturnType<typeof createMatcher>>();

export function normalizeSurface(value: string): string {
  return canonicalizeText(String(value ?? ""));
}

export function buildVocabulary(words: WordbookEntry[]): Map<string, VocabularyMatch> {
  return buildHighlightMatcher({ words }).words;
}

export function buildHighlightMatcher(input: {
  learningLanguage?: LearningLanguage;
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
    const kind = word.kind ?? identifyLexicalItem(canonical, input.learningLanguage).itemType;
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
    if (typeof phrase !== "string" &&
        (phrase.highlight === false || phrase.status === "mastered" || phrase.status === "ignored")) continue;
    const canonical = normalizeSurface(typeof phrase === "string" ? phrase : phrase.surface);
    if (!canonical || phrases.has(canonical) ||
        identifyLexicalItem(canonical, input.learningLanguage).itemType !== "phrase") continue;
    phrases.set(canonical, {
      wordId: typeof phrase === "string" ? `phrase:${canonical}` : phrase.id,
      canonical, surface: canonical, kind: "phrase"
    });
  }
  return { words, phrases, learningLanguage: input.learningLanguage };
}

export function findTextMatches(
  text: string,
  vocabulary: Map<string, VocabularyMatch> | HighlightMatcher,
  options: { onlyCanonical?: string | null } = {}
): TextMatch[] {
  const matcher: HighlightMatcher = vocabulary instanceof Map ? { words: vocabulary, phrases: new Map() } : vocabulary;
  if (!matcher.words.size && !matcher.phrases.size) return [];
  let scan = compiled.get(matcher);
  if (!scan) {
    scan = createMatcher({ words: matcher.words.keys(), phrases: matcher.phrases.keys() }, matcher.learningLanguage);
    compiled.set(matcher, scan);
  }
  const only = options.onlyCanonical ? normalizeSurface(options.onlyCanonical) : null;
  const matches: TextMatch[] = [];
  for (const hit of visibleMatches(scan(text))) {
    const match = (hit.itemType === "phrase" ? matcher.phrases : matcher.words).get(hit.canonicalText);
    if (!match || (only && match.canonical !== only)) continue;
    matches.push({
      start: hit.start, end: hit.end, text: hit.text, lowerText: hit.canonicalText,
      wordId: match.wordId, canonical: match.canonical, kind: hit.itemType
    });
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

export function tokenizeWithSpans(text: string, learningLanguage?: LearningLanguage): TokenSpan[] {
  return tokenize(text, { learningLanguage }).map(({ start, end, text, canonicalText }) =>
    ({ start, end, text, canonical: canonicalText }));
}
