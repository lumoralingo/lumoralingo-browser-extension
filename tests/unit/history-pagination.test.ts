import { describe, expect, test, vi } from "vitest";

// @ts-expect-error Extension worker helpers are shipped as browser-native JS modules.
const pagination = await import("../../apps/extension/src/background/wordbook/history-pagination.js");
const {
  isVocabularyHistoryPageBeforeCursor,
  loadVocabularyHistoryPage,
  vocabularyHistoryNextCursor
} = pagination;

const cursor = {
  beforeCreatedAt: "2026-07-24T12:00:00.000Z",
  beforeId: 100
};

describe("History keyset pagination", () => {
  test("accepts only rows strictly older than the timestamp/id cursor", () => {
    expect(isVocabularyHistoryPageBeforeCursor([
      { id: 99, createdAt: cursor.beforeCreatedAt },
      { id: 500, createdAt: "2026-07-24T11:59:59.999Z" }
    ], cursor)).toBe(true);

    expect(isVocabularyHistoryPageBeforeCursor([
      { id: 100, createdAt: cursor.beforeCreatedAt }
    ], cursor)).toBe(false);
    expect(isVocabularyHistoryPageBeforeCursor([
      { id: 101, createdAt: "2026-07-24T12:00:01.000Z" }
    ], cursor)).toBe(false);
  });

  test("derives the next cursor from the final full-page row", () => {
    const items = [
      { id: 12, createdAt: "2026-07-24T10:00:00.000Z" },
      { id: 11, createdAt: "2026-07-24T09:00:00.000Z" }
    ];

    expect(vocabularyHistoryNextCursor(items, true)).toEqual({
      beforeCreatedAt: "2026-07-24T09:00:00.000Z",
      beforeId: 11
    });
    expect(vocabularyHistoryNextCursor(items, false)).toBeNull();
    expect(vocabularyHistoryNextCursor([{ id: 0, createdAt: "invalid" }], true)).toBeNull();
  });

  test("keeps cursor mode when the backend returns a valid older page", async () => {
    const items = [
      { id: 99, createdAt: cursor.beforeCreatedAt },
      { id: 98, createdAt: "2026-07-24T11:00:00.000Z" }
    ];
    const requestPage = vi.fn().mockResolvedValue(items);

    await expect(loadVocabularyHistoryPage({
      limit: 2,
      offset: 2,
      cursor,
      requestPage
    })).resolves.toEqual({
      items,
      hasMore: true,
      paginationMode: "cursor",
      nextCursor: {
        beforeCreatedAt: "2026-07-24T11:00:00.000Z",
        beforeId: 98
      }
    });
    expect(requestPage).toHaveBeenCalledOnce();
    expect(requestPage).toHaveBeenCalledWith({ limit: 2, ...cursor });
  });

  test("falls back once when an older backend ignores cursor parameters", async () => {
    const ignoredCursorPage = [
      { id: 110, createdAt: "2026-07-24T13:00:00.000Z" }
    ];
    const offsetPage = [
      { id: 99, createdAt: cursor.beforeCreatedAt }
    ];
    const requestPage = vi.fn()
      .mockResolvedValueOnce(ignoredCursorPage)
      .mockResolvedValueOnce(offsetPage);

    await expect(loadVocabularyHistoryPage({
      limit: 2,
      offset: 2,
      cursor,
      requestPage
    })).resolves.toEqual({
      items: offsetPage,
      hasMore: false,
      paginationMode: "offset",
      nextCursor: null
    });
    expect(requestPage).toHaveBeenNthCalledWith(1, { limit: 2, ...cursor });
    expect(requestPage).toHaveBeenNthCalledWith(2, { limit: 2, offset: 2 });
  });

  test("falls back when a strict older backend rejects cursor parameters", async () => {
    const unsupported = Object.assign(new Error("unsupported query"), { status: 422 });
    const requestPage = vi.fn()
      .mockRejectedValueOnce(unsupported)
      .mockResolvedValueOnce([]);

    await expect(loadVocabularyHistoryPage({
      limit: 2,
      offset: 4,
      cursor,
      requestPage
    })).resolves.toMatchObject({
      items: [],
      paginationMode: "offset",
      nextCursor: null
    });
  });
});
