export interface DictionaryWordChoice {
  readonly surface: string;
  readonly canonical: string;
}

export function resolveDictionaryWordChoice(
  result: unknown,
  originalWord: string,
  normalize: (value: string) => string
): DictionaryWordChoice | null;
