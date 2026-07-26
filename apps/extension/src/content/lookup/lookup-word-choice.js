function normalizedSurface(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
}

function dictionaryEntryWords(result) {
  if (!result || typeof result !== "object" || !Array.isArray(result.dictionarySources)) {
    return [];
  }
  const words = [];
  for (const source of result.dictionarySources) {
    if (!source || typeof source !== "object" || !Array.isArray(source.entries)) {
      continue;
    }
    for (const entry of source.entries) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      words.push(entry.headword, entry.word);
    }
  }
  return words;
}

export function resolveDictionaryWordChoice(result, originalWord, normalize) {
  if (typeof normalize !== "function") {
    throw new TypeError("resolveDictionaryWordChoice requires a normalize function.");
  }
  const originalCanonical = normalize(normalizedSurface(originalWord));
  if (!originalCanonical || !result || typeof result !== "object") {
    return null;
  }

  const providerResults = Array.isArray(result.providerResults)
    ? result.providerResults.filter((providerResult) => providerResult && typeof providerResult === "object")
    : [];
  const candidates = [
    result.word,
    ...dictionaryEntryWords(result),
    ...providerResults.flatMap((providerResult) => [
      providerResult.word,
      ...dictionaryEntryWords(providerResult)
    ])
  ];
  const seen = new Set([originalCanonical]);

  for (const value of candidates) {
    const surface = normalizedSurface(value);
    if (!surface || surface.length > 160 || !/[A-Za-z]/u.test(surface)) {
      continue;
    }
    const canonical = normalize(surface);
    if (!canonical || seen.has(canonical)) {
      continue;
    }
    seen.add(canonical);
    return Object.freeze({ surface, canonical });
  }
  return null;
}
