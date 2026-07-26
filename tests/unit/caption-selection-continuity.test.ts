import { describe, expect, test } from "vitest";
import { captionSpanContinuationKind } from "../../apps/extension/src/content/captions/caption-selection-continuity.js";

function span(rawText: string, selectedText: string, occurrence = 0) {
  let start = -1;
  let fromIndex = 0;
  for (let index = 0; index <= occurrence; index += 1) {
    start = rawText.indexOf(selectedText, fromIndex);
    if (start < 0) {
      throw new Error(`Missing selected text: ${selectedText}`);
    }
    fromIndex = start + selectedText.length;
  }
  return { rawText, start, end: start + selectedText.length };
}

describe("caption click-selection continuity", () => {
  test("keeps an exact span when only the caption DOM is rebuilt", () => {
    const previous = span("The resilient answer stays visible.", "resilient");
    expect(captionSpanContinuationKind(previous, { ...previous })).toBe("same-unit");
  });

  test("maps an old second line to the new first line during a rollup", () => {
    const previous = span(
      "Earlier words remain above.\nThe resilient answer stays visible.",
      "resilient"
    );
    const current = span(
      "The resilient answer stays visible.\nA later line arrives below.",
      "resilient"
    );
    expect(captionSpanContinuationKind(previous, current)).toBe("line-rollup");
  });

  test("keeps a selected span when its visual line only appends text", () => {
    const previous = span("Earlier line.\nThe resilient answer", "resilient");
    const current = span("Earlier line.\nThe resilient answer continues", "resilient");
    expect(captionSpanContinuationKind(previous, current)).toBe("unit-appended");
  });

  test("keeps an exact line at the same ordinal when a neighboring line changes", () => {
    const previous = span("Old first line.\nThe resilient answer.", "resilient");
    const current = span("Rewritten first line.\nThe resilient answer.", "resilient");
    expect(captionSpanContinuationKind(previous, current)).toBe("same-line");
  });

  test("rejects the same word in an unrelated replacement caption", () => {
    const previous = span("The resilient answer stays visible.", "resilient");
    const current = span("A new speaker mentions resilient elsewhere.", "resilient");
    expect(captionSpanContinuationKind(previous, current)).toBeNull();
  });

  test("rejects a selected first line after that line rolls out", () => {
    const previous = span("Select resilient here.\nThe next line remains.", "resilient");
    const current = span("The next line remains.\nA later resilient line arrives.", "resilient");
    expect(captionSpanContinuationKind(previous, current)).toBeNull();
  });

  test("rejects a short coincidental suffix-prefix overlap", () => {
    const previous = span("Unrelated text resilient", "resilient");
    const current = span("resilient but newly spoken", "resilient");
    expect(captionSpanContinuationKind(previous, current)).toBeNull();
  });
});
