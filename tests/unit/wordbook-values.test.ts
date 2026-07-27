import { describe, expect, test } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createWordbookValueTools } from "../../apps/extension/src/content/wordbook/wordbook-values.js";

const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase();

describe("content wordbook values", () => {
  const values = createWordbookValueTools({ normalize });

  test("clones entries without sharing variant arrays", () => {
    const source = { surface: "Run", variants: ["ran"] };
    const clone = values.cloneWordbookEntry(source);
    expect(clone).toEqual(source);
    expect(clone).not.toBe(source);
    expect(clone.variants).not.toBe(source.variants);
  });

  test("builds fallback word and phrase matchers", () => {
    const matcher = values.fallbackBuildHighlightMatcher({
      words: [{ id: "word-run", surface: "Run", variants: ["ran"] }],
      phrases: [{ id: "phrase-off-rip", canonical: "off rip", kind: "phrase" }]
    });
    expect(matcher.words.get("ran")).toMatchObject({ canonical: "run", wordId: "word-run" });
    expect(matcher.phrases.get("off rip")).toMatchObject({ kind: "phrase" });
    expect(values.fallbackFindTextMatches("I ran.", matcher)).toEqual([
      expect.objectContaining({ text: "ran", canonical: "run" })
    ]);
  });

  test("accepts clean multi-word selections as learnable phrases", () => {
    expect(values.isValidPhraseSurface("look beyond limits")).toBe(true);
    expect(values.isValidPhraseSurface("state-of-the-art methods")).toBe(true);
    expect(values.isValidPhraseSurface("look beyond limits.")).toBe(false);
    expect(values.isValidPhraseSurface("single")).toBe(false);
  });

  test("derives learning policy from source and state", () => {
    const active = new Set(["resilient"]);
    const mastered = new Set(["known"]);
    expect(values.actionPolicyForState(
      "resilient",
      "youtube-caption",
      active,
      mastered,
      "lumoralingo"
    )).toMatchObject({ allowLookup: true, allowMarkKnown: true, allowAddLearning: false });
    expect(values.actionPolicyForState(
      "new word",
      "manual-page",
      active,
      mastered,
      "local"
    )).toMatchObject({ allowAddLearning: true, allowMarkKnown: false });
  });
});
