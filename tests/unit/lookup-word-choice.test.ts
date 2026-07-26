import { describe, expect, test } from "vitest";
import { resolveDictionaryWordChoice } from "../../apps/extension/src/content/lookup/lookup-word-choice.js";

const normalize = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");

describe("dictionary word choice", () => {
  test("uses a provider fallback that removes an inflection", () => {
    expect(
      resolveDictionaryWordChoice(
        {
          word: "tests",
          providerResults: [{ word: "test", definitions: [{ meaning: "an examination" }] }]
        },
        "tests",
        normalize
      )
    ).toEqual({ surface: "test", canonical: "test" });
  });

  test("uses the returned dictionary headword when punctuation differs", () => {
    expect(
      resolveDictionaryWordChoice(
        {
          word: "preempt",
          providerResults: [
            {
              word: "preempt",
              dictionarySources: [
                {
                  sourceId: "free_ecdict",
                  entries: [{ word: "preempt", headword: "pre-empt" }]
                }
              ]
            }
          ]
        },
        "preempt",
        normalize
      )
    ).toEqual({ surface: "pre-empt", canonical: "pre-empt" });
  });

  test("does not offer an equivalent or malformed returned term", () => {
    expect(
      resolveDictionaryWordChoice(
        { word: "  Preempt  ", providerResults: [{ word: "---" }] },
        "preempt",
        normalize
      )
    ).toBeNull();
  });

  test("chooses the first distinct provider result deterministically", () => {
    expect(
      resolveDictionaryWordChoice(
        {
          word: "axes",
          providerResults: [
            {
              word: "axes",
              dictionarySources: [{ sourceId: "primary", entries: [{ headword: "axe" }] }]
            },
            { word: "axis" }
          ]
        },
        "axes",
        normalize
      )
    ).toEqual({ surface: "axe", canonical: "axe" });
  });
});
