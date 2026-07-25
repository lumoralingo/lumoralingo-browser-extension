import { describe, expect, test } from "vitest";
import {
  buildCaptionHistoryInteractions,
  mergeCaptionHistoryContext,
  normalizeCaptionHistoryText
} from "../../apps/extension/src/content/caption-history.js";

describe("YouTube caption history context", () => {
  test("normalizes caption lines without flattening their order", () => {
    expect(normalizeCaptionHistoryText("  Earlier   words  \n\n current   line ")).toBe(
      "Earlier words\ncurrent line"
    );
  });

  test("merges a one-line rollup without duplicating the shared line", () => {
    expect(mergeCaptionHistoryContext([
      "Earlier words remain.\nThe shared line.",
      "The shared line.\nThe current line arrives."
    ])).toBe(
      "Earlier words remain.\nThe shared line.\nThe current line arrives."
    );
  });

  test("uses an appended current caption as the complete context", () => {
    expect(mergeCaptionHistoryContext([
      "The context starts here.",
      "The context starts here.\nThen it continues."
    ])).toBe("The context starts here.\nThen it continues.");
  });

  test("bounds retained and current context to the lookup payload limit", () => {
    const result = mergeCaptionHistoryContext(["a".repeat(200), "b".repeat(200)], 280);
    expect(Array.from(result)).toHaveLength(280);
    expect(result.startsWith("a".repeat(200))).toBe(true);
  });

  test("preserves wordbook match metadata while keeping other words clickable", () => {
    expect(buildCaptionHistoryInteractions("The resilient context.", [{
      start: 4,
      end: 13,
      text: "resilient",
      wordId: "word-resilient",
      canonical: "resilient",
      kind: "word"
    }])).toEqual([
      expect.objectContaining({ text: "The", canonical: "the", highlighted: false }),
      expect.objectContaining({
        text: "resilient",
        wordId: "word-resilient",
        canonical: "resilient",
        kind: "word",
        highlighted: true
      }),
      expect.objectContaining({ text: "context", canonical: "context", highlighted: false })
    ]);
  });

  test("renders a matched phrase as one highlighted interaction", () => {
    expect(buildCaptionHistoryInteractions("An off rip example", [{
      start: 3,
      end: 10,
      text: "off rip",
      wordId: "phrase-off-rip",
      canonical: "off rip",
      kind: "phrase"
    }])).toEqual([
      expect.objectContaining({ text: "An", highlighted: false }),
      expect.objectContaining({
        text: "off rip",
        wordId: "phrase-off-rip",
        kind: "phrase",
        highlighted: true
      }),
      expect.objectContaining({ text: "example", highlighted: false })
    ]);
  });
});
