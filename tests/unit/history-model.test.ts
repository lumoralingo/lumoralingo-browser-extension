import { describe, expect, test } from "vitest";

// @ts-expect-error The extension page model is intentionally shipped as a browser-native JS module.
const historyModel = await import("../../apps/extension/src/pages/history/history-model.js");
const {
  canonicalHistoryContentKey,
  groupHistoryItems,
  highlightContextSegments,
  historyTimeBucketId
} = historyModel;

interface TestHistoryItem {
  id: number;
  word: string;
  sourceType: string;
  sourceId: string;
  sourceTitle: string;
  chapterTitle: string | null;
  sourceLabel: string | null;
  contextSentence: string | null;
  createdAt: string;
  lookupCount: number;
  firstLookedUpAt: string;
  lastLookedUpAt: string;
  isMastered: boolean;
}

const now = new Date(2026, 6, 20, 12, 0, 0);

function at(dayOffset: number, hour = 9): string {
  return new Date(2026, 6, 20 + dayOffset, hour, 0, 0).toISOString();
}

function item(id: number, overrides: Partial<TestHistoryItem> = {}): TestHistoryItem {
  return {
    id,
    word: `word-${id}`,
    sourceType: "browser_extension",
    sourceId: `https://example.com/article-${id}`,
    sourceTitle: `Article ${id}`,
    chapterTitle: null,
    sourceLabel: null,
    contextSentence: null,
    createdAt: at(0),
    lookupCount: 1,
    firstLookedUpAt: at(0),
    lastLookedUpAt: at(0),
    isMastered: false,
    ...overrides
  };
}

describe("Context sentence highlighting", () => {
  test("highlights every whole-word occurrence case-insensitively", () => {
    expect(highlightContextSegments(
      "The Resilient Reader is resilient, and resilience builds resilience.",
      "Resilient"
    )).toEqual([
      { text: "The ", hit: false },
      { text: "Resilient", hit: true },
      { text: " Reader is ", hit: false },
      { text: "resilient", hit: true },
      { text: ", and resilience builds resilience.", hit: false }
    ]);
  });

  test("does not match inside longer words", () => {
    expect(highlightContextSegments("Running runners rerun the run.", "run")).toEqual([
      { text: "Running runners rerun the ", hit: false },
      { text: "run", hit: true },
      { text: ".", hit: false }
    ]);
  });

  test("supports multi-word phrases", () => {
    expect(highlightContextSegments(
      "Please take care of it and take care.",
      "take  care"
    )).toEqual([
      { text: "Please ", hit: false },
      { text: "take care", hit: true },
      { text: " of it and ", hit: false },
      { text: "take care", hit: true },
      { text: ".", hit: false }
    ]);
  });

  test("respects punctuation and apostrophe boundaries", () => {
    expect(highlightContextSegments("Don't stop, don't give up.", "don't")).toEqual([
      { text: "Don't", hit: true },
      { text: " stop, ", hit: false },
      { text: "don't", hit: true },
      { text: " give up.", hit: false }
    ]);
    expect(highlightContextSegments("She said don't, then did.", "do")).toEqual([
      { text: "She said don't, then did.", hit: false }
    ]);
  });

  test("handles empty context and query", () => {
    expect(highlightContextSegments("", "word")).toEqual([]);
    expect(highlightContextSegments(null, "word")).toEqual([]);
    expect(highlightContextSegments("Some context.", "  ")).toEqual([
      { text: "Some context.", hit: false }
    ]);
    expect(highlightContextSegments("No match here.", "absent")).toEqual([
      { text: "No match here.", hit: false }
    ]);
  });

  test("normalizes surrounding whitespace before matching", () => {
    expect(highlightContextSegments("  A   resilient   system. ", "resilient")).toEqual([
      { text: "A ", hit: false },
      { text: "resilient", hit: true },
      { text: " system.", hit: false }
    ]);
  });
});

describe("History time and content aggregation", () => {
  test("creates non-overlapping local-time buckets", () => {
    expect(historyTimeBucketId(at(0), now)).toBe("today");
    expect(historyTimeBucketId(at(-1), now)).toBe("yesterday");
    expect(historyTimeBucketId(at(-4), now)).toBe("last-7-days");
    expect(historyTimeBucketId(at(-14), now)).toBe("last-30-days");
    expect(historyTimeBucketId(at(-45), now)).toBe("earlier");
  });

  test("groups two chapters of the same book inside their time range", () => {
    const groups = groupHistoryItems([
      item(1, {
        word: "resilient",
        sourceType: "epub",
        sourceId: "epub:0123456789abcdef@u4:3",
        sourceTitle: "The Resilient Reader",
        chapterTitle: "Chapter Three",
        createdAt: at(0, 11)
      }),
      item(2, {
        word: "recover",
        sourceType: "epub",
        sourceId: "epub:0123456789abcdef@u3:1",
        sourceTitle: "The Resilient Reader",
        chapterTitle: "Chapter One",
        createdAt: at(0, 8)
      }),
      item(3, {
        sourceType: "podcast",
        sourceId: "podcast:42:0",
        sourceTitle: "Language Lab · Episode 42",
        createdAt: at(-1)
      }),
      item(4, { createdAt: at(-5) }),
      item(5, { createdAt: at(-40) })
    ], { now });

    expect(groups.map((group: { id: string; count: number }) => [group.id, group.count])).toEqual([
      ["today", 2],
      ["yesterday", 1],
      ["last-7-days", 1],
      ["earlier", 1]
    ]);
    expect(groups[0].groups).toHaveLength(1);
    expect(groups[0].groups[0]).toMatchObject({
      key: "epub:0123456789abcdef",
      title: "The Resilient Reader",
      typeLabel: "Book",
      count: 2
    });
    expect(groups[0].groups[0].items.map((entry: { word: string }) => entry.word)).toEqual([
      "resilient",
      "recover"
    ]);
  });

  test("keeps one history row while counting repeated lookups", () => {
    const groups = groupHistoryItems([
      item(6, {
        word: "resilient",
        lookupCount: 4,
        firstLookedUpAt: at(-2),
        lastLookedUpAt: at(0, 11),
        createdAt: at(0, 11)
      })
    ], { now });

    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(4);
    expect(groups[0].groups[0].count).toBe(4);
    expect(groups[0].groups[0].items).toHaveLength(1);
  });

  test("normalizes YouTube and tracking URLs without merging distinct content", () => {
    expect(canonicalHistoryContentKey(item(1, {
      sourceId: "https://www.youtube.com/watch?v=video-1&t=120&utm_source=test"
    }))).toBe("web:youtube:video-1");
    expect(canonicalHistoryContentKey(item(2, {
      sourceId: "https://youtu.be/video-1?si=fixture"
    }))).toBe("web:youtube:video-1");

    const tracked = canonicalHistoryContentKey(item(3, {
      sourceId: "https://example.com/lesson/?b=2&utm_source=test&a=1#part"
    }));
    expect(tracked).toBe("web:https://example.com/lesson?a=1&b=2");
    expect(canonicalHistoryContentKey(item(4, {
      sourceId: "https://example.com/other?a=1&b=2"
    }))).not.toBe(tracked);
  });
});
