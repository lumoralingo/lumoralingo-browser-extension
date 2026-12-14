import { describe, expect, it } from "vitest";
import fixtures from "@lumoralingo/language-core/fixtures" with { type: "json" };
import {
  buildHighlightMatcher,
  buildVocabulary,
  compareHighlights,
  findTextMatches, normalizeSurface
} from "../../packages/core-highlighter/src/index.js";

describe("core highlighter", () => {
  it("matches the packaged canonical and original UTF-16 range fixtures", () => {
    for (const [surface, canonical] of fixtures.canonical) expect(normalizeSurface(surface)).toBe(canonical);
    for (const [text, canonical, start, end] of fixtures.ranges) {
      const matcher = buildHighlightMatcher({ words: [{ id: "id", surface: String(canonical) }] });
      expect(findTextMatches(String(text), matcher)).toMatchObject([{
        start, end, canonical, text: String(text).slice(Number(start), Number(end))
      }]);
    }
  });

  it("does not match token prefixes or phrases through punctuation", () => {
    const matcher = buildHighlightMatcher({ words: [{ id: "ni", surface: "ni" }], phrases: ["quality never"] });
    expect(findTextMatches("niño quality!\nNever", matcher)).toEqual([]);
  });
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

  it("matches hyphen and curly apostrophe tokens", () => {
    const matcher = buildHighlightMatcher({
      words: [
        { id: "w1", surface: "well-known", status: "learning", highlight: true },
        { id: "w2", surface: "can't", status: "learning", highlight: true }
      ]
    });
    const matches = findTextMatches("A well-known idea that can’t wait.", matcher);
    expect(matches.map((match) => match.canonical)).toEqual(["well-known", "can't"]);
  });

  it("prefers longest phrase over shorter phrase and words", () => {
    const matcher = buildHighlightMatcher({
      words: [
        { id: "w_take", surface: "take", status: "learning", highlight: true },
        { id: "w_care", surface: "care", status: "learning", highlight: true }
      ],
      phrases: [
        { id: "p1", surface: "take care", status: "learning", highlight: true },
        { id: "p2", surface: "take care of", status: "learning", highlight: true }
      ]
    });

    const matches = findTextMatches("Please take care of the details carefully.", matcher);
    expect(matches.map((match) => [match.canonical, match.kind])).toEqual([
      ["take care of", "phrase"]
    ]);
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
