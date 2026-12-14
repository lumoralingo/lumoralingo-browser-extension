import {
  canonicalizeText, identifyLexicalItem, isLearningLanguage, tokenize,
  DEFAULT_LEARNING_LANGUAGE, type LearningLanguage
} from "@lumoralingo/language-core";

// Free-form selections can be translated without being saveable. Only accept
// complete processor tokens with no omitted punctuation or intervening prose.
export function lexicalSelection(text: string, learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE) {
  if (!isLearningLanguage(learningLanguage) || !text || text.length > 200) return null;
  const value = canonicalizeText(text, learningLanguage);
  const tokens = tokenize(value, { learningLanguage });
  if (!tokens.length || !/\p{L}/u.test(value)) return null;
  let end = 0;
  for (const token of tokens) {
    if (value.slice(end, token.start).trim()) return null;
    end = token.end;
  }
  return end === value.length ? identifyLexicalItem(text, learningLanguage) : null;
}
