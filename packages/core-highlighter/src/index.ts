export type WordStatus = "learning" | "mastered" | "ignored";

export interface WordbookEntry {
  id: string;
  surface: string;
  variants?: string[];
  status?: WordStatus;
  priority?: number;
  highlight?: boolean;
}

export interface VocabularyMatch {
  wordId: string;
  canonical: string;
  surface: string;
}

export interface TextMatch {
  start: number;
  end: number;
  text: string;
  lowerText: string;
  wordId: string;
  canonical: string;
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

const ENGLISH_TOKEN_RE = /[A-Za-z]+(?:'[A-Za-z]+)?/g;

export function normalizeSurface(value: string): string {
  return value.toLocaleLowerCase("en-US");
}

export function buildVocabulary(words: WordbookEntry[]): Map<string, VocabularyMatch> {
  const vocabulary = new Map<string, VocabularyMatch>();

  for (const word of words) {
    if (word.highlight === false || word.status === "mastered" || word.status === "ignored") {
      continue;
    }

    const canonical = normalizeSurface(word.surface);
    const surfaces = new Set([word.surface, ...(word.variants ?? [])]);

    for (const surface of surfaces) {
      const normalized = normalizeSurface(surface);
      if (!normalized || vocabulary.has(normalized)) {
        continue;
      }

      vocabulary.set(normalized, {
        wordId: word.id,
        canonical,
        surface: normalized
      });
    }
  }

  return vocabulary;
}

export function findTextMatches(text: string, vocabulary: Map<string, VocabularyMatch>): TextMatch[] {
  const matches: TextMatch[] = [];
  ENGLISH_TOKEN_RE.lastIndex = 0;

  for (let match = ENGLISH_TOKEN_RE.exec(text); match; match = ENGLISH_TOKEN_RE.exec(text)) {
    const token = match[0];
    const lowerText = normalizeSurface(token);
    const vocabularyMatch = vocabulary.get(lowerText);

    if (!vocabularyMatch) {
      continue;
    }

    matches.push({
      start: match.index,
      end: match.index + token.length,
      text: token,
      lowerText,
      wordId: vocabularyMatch.wordId,
      canonical: vocabularyMatch.canonical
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
  return [
    normalizeSurface(item.canonical),
    normalizeSurface(item.text),
    item.containerTestId
  ].join("|");
}
