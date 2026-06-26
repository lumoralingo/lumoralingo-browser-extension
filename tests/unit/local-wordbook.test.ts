import { describe, expect, test } from "vitest";
import {
  addUnknownWordToList,
  exportUnknownWordsJson,
  exportUnknownWordsTxt,
  mergeWordbooks,
  parseWordListText
} from "../../packages/local-wordbook/src/index.js";

const NOW = "2026-06-26T10:00:00.000Z";

describe("local wordbook parser", () => {
  test("parses txt as one word per line with canonical dedupe", () => {
    const result = parseWordListText({
      text: " Resilient \ncontext\nresilient\nbad-token!\n\ncan't\n",
      format: "txt",
      name: "words.txt",
      now: NOW
    });

    expect(result.importedCount).toBe(3);
    expect(result.ignoredCount).toBe(1);
    expect(result.duplicateCount).toBe(1);
    expect(result.list).toMatchObject({
      id: "imported-default",
      name: "words.txt",
      importedAt: NOW,
      revision: `imported-${NOW}`
    });
    expect(result.list.words.map((word) => [word.surface, word.canonical, word.source])).toEqual([
      ["Resilient", "resilient", "imported"],
      ["context", "context", "imported"],
      ["can't", "can't", "imported"]
    ]);
  });

  test("parses csv first column and skips a word header", () => {
    const result = parseWordListText({
      text: 'word,notes\nStudy,verb\n"context",ignored\n42\nstudy,duplicate\n',
      format: "csv",
      now: NOW
    });

    expect(result.importedCount).toBe(2);
    expect(result.ignoredCount).toBe(1);
    expect(result.duplicateCount).toBe(1);
    expect(result.list.words.map((word) => word.canonical)).toEqual(["study", "context"]);
  });
});

describe("local wordbook operations", () => {
  test("merges imported and unknown word lists with unknown entries winning duplicates", () => {
    const imported = parseWordListText({
      text: "resilient\ncontext\n",
      format: "txt",
      now: NOW
    }).list;
    const { list: unknown } = addUnknownWordToList({
      surface: "Context",
      definition: lookupResult("context"),
      now: "2026-06-26T10:01:00.000Z"
    });

    const wordbook = mergeWordbooks({ importedWordList: imported, unknownWordList: unknown });

    expect(wordbook.lang).toBe("en");
    expect(wordbook.revision).toBe("unknown-2026-06-26T10:01:00.000Z");
    expect(wordbook.words.map((word) => [word.canonical, word.source])).toEqual([
      ["resilient", "imported"],
      ["context", "unknown"]
    ]);
  });

  test("exports unknown words as txt and json with definitions", () => {
    const { list } = addUnknownWordToList({
      surface: "Resilient",
      definition: lookupResult("resilient"),
      now: NOW
    });

    expect(exportUnknownWordsTxt(list)).toBe("resilient");
    const exported = JSON.parse(exportUnknownWordsJson(list)) as {
      revision: string;
      words: Array<{ canonical: string; definition?: { source: string } }>;
    };
    expect(exported.revision).toBe(`unknown-${NOW}`);
    expect(exported.words).toEqual([
      expect.objectContaining({
        canonical: "resilient",
        definition: expect.objectContaining({ source: "free-dictionary-api" })
      })
    ]);
  });
});

function lookupResult(word: string) {
  return {
    word,
    phonetic: "/fixture/",
    definitions: [{ pos: "adjective", meaning: `definition for ${word}` }],
    examples: [`${word} example.`],
    source: "free-dictionary-api",
    fetchedAt: NOW
  };
}
