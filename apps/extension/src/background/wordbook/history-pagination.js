export function isVocabularyHistoryPageBeforeCursor(items, cursor) {
  const cursorTime = Date.parse(String(cursor?.beforeCreatedAt ?? ""));
  const cursorId = Number(cursor?.beforeId);
  if (!Array.isArray(items) || !Number.isFinite(cursorTime) || !Number.isSafeInteger(cursorId)) {
    return false;
  }
  return items.every((item) => {
    const itemTime = Date.parse(String(item?.createdAt ?? ""));
    const itemId = Number(item?.id);
    return Number.isFinite(itemTime) && Number.isSafeInteger(itemId) && (
      itemTime < cursorTime || (itemTime === cursorTime && itemId < cursorId)
    );
  });
}

export function vocabularyHistoryNextCursor(items, hasMore) {
  if (!hasMore || !Array.isArray(items) || items.length === 0) {
    return null;
  }
  const lastItem = items[items.length - 1];
  const beforeCreatedAt = String(lastItem?.createdAt ?? "").trim();
  const beforeId = Number(lastItem?.id);
  if (!Number.isFinite(Date.parse(beforeCreatedAt)) || !Number.isSafeInteger(beforeId) || beforeId < 1) {
    return null;
  }
  return { beforeCreatedAt, beforeId };
}

export async function loadVocabularyHistoryPage({
  limit,
  offset,
  cursor,
  requestPage
}) {
  let paginationMode = cursor || offset === 0 ? "cursor" : "offset";
  let items;
  try {
    items = await requestPage(cursor ? { limit, ...cursor } : { limit, offset });
  } catch (error) {
    if (!(cursor && Number(error?.status) === 422)) {
      throw error;
    }
    items = await requestPage({ limit, offset });
    paginationMode = "offset";
  }

  if (cursor && paginationMode === "cursor" && !isVocabularyHistoryPageBeforeCursor(items, cursor)) {
    items = await requestPage({ limit, offset });
    paginationMode = "offset";
  }
  const hasMore = items.length === limit;
  return {
    items,
    hasMore,
    paginationMode,
    nextCursor: paginationMode === "cursor"
      ? vocabularyHistoryNextCursor(items, hasMore)
      : null
  };
}
