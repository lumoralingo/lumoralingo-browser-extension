import { describe, expect, it } from "vitest";
import { buildVocabulary, compareHighlights, findTextMatches } from "../../packages/core-highlighter/src/index.js";

describe("core highlighter", () => {
  it("matches English words case-insensitively and uses backend variants only", () => {
    const vocabulary = buildVocabulary([
      {
        id: "w_run",
        surface: "run",
        variants: ["ran"],
        status: "learning",
        highlight: true
      },
      {
        id: "w_art",
        surface: "art",
        variants: [],
        status: "learning",
        highlight: true
      },
      {
        id: "w_study",
        surface: "study",
        variants: ["studied"],
        status: "learning",
        highlight: true
      }
    ]);

    const matches = findTextMatches("Article art RUN running ran studied.", vocabulary);

    expect(matches.map((match) => [match.text, match.canonical])).toEqual([
      ["art", "art"],
      ["RUN", "run"],
      ["ran", "run"],
      ["studied", "study"]
    ]);
  });

  it("does not include mastered or disabled words in the vocabulary", () => {
    const vocabulary = buildVocabulary([
      {
        id: "w_mastered",
        surface: "mastered",
        status: "mastered",
        highlight: true
      },
      {
        id: "w_hidden",
        surface: "hidden",
        status: "learning",
        highlight: false
      }
    ]);

    expect(findTextMatches("mastered hidden", vocabulary)).toEqual([]);
  });

  it("diffs expected and actual highlights as multisets", () => {
    const diff = compareHighlights(
      [
        { canonical: "resilient", text: "resilient", containerTestId: "p1" },
        { canonical: "study", text: "studies", containerTestId: "p1" }
      ],
      [
        { canonical: "resilient", text: "resilient", containerTestId: "p1" },
        { canonical: "art", text: "art", containerTestId: "p1" }
      ]
    );

    expect(diff.missing).toEqual([{ canonical: "study", text: "studies", containerTestId: "p1" }]);
    expect(diff.falsePositive).toEqual([{ canonical: "art", text: "art", containerTestId: "p1" }]);
  });
});
