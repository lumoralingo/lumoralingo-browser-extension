import { describe, expect, test } from "vitest";
import {
  buildCaptionHistoryInteractions,
  mergeCaptionHistoryContext,
  normalizeCaptionHistoryText,
  resolveCaptionHistoryTransition
} from "../../apps/extension/src/content/captions/caption-history.js";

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

  test("keeps incremental rollup words in the current caption instead of echoing them as previous", () => {
    const current = [
      "An earlier line stays visible",
      "The current automatic caption"
    ].join("\n");
    const growing = [
      "An earlier line stays visible",
      "The current automatic caption keeps growing"
    ].join("\n");
    const withPendingLine = `${growing}\nword`;

    expect(resolveCaptionHistoryTransition(current, growing, { rollup: true })).toEqual({
      kind: "continued",
      retiredText: ""
    });
    expect(resolveCaptionHistoryTransition(growing, withPendingLine, { rollup: true })).toEqual({
      kind: "continued",
      retiredText: ""
    });
  });

  test("retires only the line that rolls out of an automatic caption window", () => {
    const current = [
      "An earlier line stays visible",
      "The current automatic caption keeps growing",
      "word"
    ].join("\n");
    const rolled = [
      "The current automatic caption keeps growing",
      "word by word"
    ].join("\n");

    expect(resolveCaptionHistoryTransition(current, rolled, { rollup: true })).toEqual({
      kind: "advanced",
      retiredText: "An earlier line stays visible"
    });
  });

  test("keeps atomic non-rollup replacement behavior", () => {
    expect(resolveCaptionHistoryTransition("Earlier cue", "Current cue")).toEqual({
      kind: "advanced",
      retiredText: "Earlier cue"
    });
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
