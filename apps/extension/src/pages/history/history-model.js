import { extensionI18n } from "./i18n.js";

const HISTORY_TIME_BUCKETS = Object.freeze([
  { id: "today", labelKey: "history.today" },
  { id: "yesterday", labelKey: "history.yesterday" },
  { id: "last-7-days", labelKey: "history.last7Days" },
  { id: "last-30-days", labelKey: "history.last30Days" },
  { id: "earlier", labelKey: "history.earlier" }
]);

const STRUCTURED_CONTENT_TYPES = new Set([
  "audiobook",
  "epub",
  "plain_text",
  "podcast",
  "reading"
]);

const TRACKING_QUERY_KEYS = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src"
]);

const SOURCE_TYPE_LABEL_KEYS = Object.freeze({
  audiobook: "history.source.audiobook",
  browser_extension: "history.source.webPage",
  epub: "history.source.book",
  plain_text: "history.source.reading",
  podcast: "history.source.podcast",
  reading: "history.source.reading",
  rss: "history.source.article",
  sentence_study: "history.source.sentenceStudy",
  youtube: "history.source.youtube"
});

export function groupHistoryItems(items, options = {}) {
  const now = validDate(options.now) ?? new Date();
  const buckets = new Map(
    HISTORY_TIME_BUCKETS.map((definition) => [definition.id, {
      ...definition,
      label: extensionI18n.t(definition.labelKey),
      count: 0,
      groups: [],
      groupMap: new Map()
    }])
  );
  const sortedItems = (Array.isArray(items) ? items : [])
    .filter((item) => validDate(item?.createdAt))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  for (const item of sortedItems) {
    const bucketId = historyTimeBucketId(item.createdAt, now);
    const bucket = buckets.get(bucketId);
    const content = historyContentDescriptor(item);
    let group = bucket.groupMap.get(content.key);
    if (!group) {
      group = {
        ...content,
        latestAt: item.createdAt,
        count: 0,
        items: []
      };
      bucket.groupMap.set(content.key, group);
      bucket.groups.push(group);
    }
    const lookupCount = normalizedLookupCount(item?.lookupCount);
    group.items.push(item);
    group.count += lookupCount;
    bucket.count += lookupCount;
  }

  return HISTORY_TIME_BUCKETS
    .map(({ id }) => buckets.get(id))
    .filter((bucket) => bucket.count > 0)
    .map(({ groupMap: _groupMap, labelKey: _labelKey, ...bucket }) => ({
      ...bucket,
      groups: bucket.groups.sort(
        (left, right) => Date.parse(right.latestAt) - Date.parse(left.latestAt)
      )
    }));
}

export function historyTimeBucketId(value, nowValue = new Date()) {
  const date = validDate(value);
  const now = validDate(nowValue) ?? new Date();
  if (!date) {
    return "earlier";
  }

  const today = startOfLocalDay(now);
  const yesterday = addLocalDays(today, -1);
  const sevenDaysAgo = addLocalDays(today, -7);
  const thirtyDaysAgo = addLocalDays(today, -30);
  const timestamp = date.getTime();

  if (timestamp >= today.getTime()) {
    return "today";
  }
  if (timestamp >= yesterday.getTime()) {
    return "yesterday";
  }
  if (timestamp >= sevenDaysAgo.getTime()) {
    return "last-7-days";
  }
  if (timestamp >= thirtyDaysAgo.getTime()) {
    return "last-30-days";
  }
  return "earlier";
}

export function canonicalHistoryContentKey(item) {
  const sourceType = normalizedText(item?.sourceType).toLowerCase() || "unknown";
  const sourceId = normalizedText(item?.sourceId);
  const structuredKey = canonicalStructuredContentKey(sourceType, sourceId);
  if (structuredKey) {
    return structuredKey;
  }
  if (sourceType === "browser_extension" || looksLikeHttpUrl(sourceId)) {
    const normalizedUrl = canonicalWebContentUrl(sourceId);
    if (normalizedUrl) {
      return `web:${normalizedUrl}`;
    }
  }
  if (sourceId) {
    return `${sourceType}:${sourceId}`;
  }
  const title = normalizedText(item?.sourceTitle || item?.sourceLabel || item?.chapterTitle)
    .toLocaleLowerCase();
  return `${sourceType}:title:${title || "unknown"}`;
}

/**
 * Splits a context sentence into plain and query-hit segments so the page
 * can render the looked-up word or phrase in bold.
 *
 * Matching is case-insensitive and whole-word (Unicode letters, numbers, and
 * underscores count as word characters), so "run" does not light up inside
 * "running" or "rerun". Returns an empty array when there is no context.
 */
export function highlightContextSegments(context, query) {
  const sentence = normalizedText(context);
  const term = normalizedText(query);
  if (!sentence || !term) {
    return sentence ? [{ text: sentence, hit: false }] : [];
  }
  const segments = [];
  const lowerSentence = sentence.toLocaleLowerCase("en-US");
  const lowerTerm = term.toLocaleLowerCase("en-US");
  let cursor = 0;
  let searchFrom = 0;
  let index = lowerSentence.indexOf(lowerTerm, searchFrom);
  while (index !== -1) {
    const after = index + term.length;
    const boundaryBefore = index === 0 || !isWordCharacter(sentence[index - 1]);
    const boundaryAfter = after >= sentence.length || !isWordCharacter(sentence[after]);
    if (boundaryBefore && boundaryAfter) {
      if (index > cursor) {
        segments.push({ text: sentence.slice(cursor, index), hit: false });
      }
      segments.push({ text: sentence.slice(index, after), hit: true });
      cursor = after;
      searchFrom = after;
    } else {
      searchFrom = index + 1;
    }
    index = lowerSentence.indexOf(lowerTerm, searchFrom);
  }
  if (cursor < sentence.length) {
    segments.push({ text: sentence.slice(cursor), hit: false });
  }
  return segments;
}

export function historySourceTypeLabel(sourceType) {
  const normalized = normalizedText(sourceType).toLowerCase();
  if (SOURCE_TYPE_LABEL_KEYS[normalized]) {
    return extensionI18n.t(SOURCE_TYPE_LABEL_KEYS[normalized]);
  }
  if (!normalized || normalized === "unknown") {
    return extensionI18n.t("history.source.other");
  }
  return normalized
    .split(/[_-]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function historyContentDescriptor(item) {
  const recordedSourceType = normalizedText(item?.sourceType).toLowerCase() || "unknown";
  const sourceId = normalizedText(item?.sourceId);
  const sourceUrl = parseWebContentUrl(sourceId);
  const sourceType = ["browser_extension", "unknown"].includes(recordedSourceType) && sourceUrl && isYouTubeUrl(sourceUrl)
    ? "youtube"
    : recordedSourceType;
  const sourceTitle = normalizedText(item?.sourceTitle);
  const sourceLabel = normalizedText(item?.sourceLabel);
  const chapterTitle = normalizedText(item?.chapterTitle);
  const typeLabel = historySourceTypeLabel(sourceType);
  const webLabel = readableWebContentLabel(sourceId);
  const title = sourceTitle || sourceLabel || webLabel || chapterTitle || sourceId || typeLabel;
  const sourceHint = webLabel && title !== webLabel
    ? webLabel
    : chapterTitle && chapterTitle !== title
      ? chapterTitle
      : "";

  return {
    key: canonicalHistoryContentKey(item),
    title,
    sourceType,
    typeLabel,
    sourceHint,
    sourceUrl: sourceUrl?.href ?? ""
  };
}

function canonicalStructuredContentKey(sourceType, sourceId) {
  if (!sourceId || !STRUCTURED_CONTENT_TYPES.has(sourceType)) {
    return "";
  }
  const match = /^([a-z_]+):([^:]+?)(?:@u[1-9]\d*)?:(?:0|[1-9]\d*)$/iu.exec(sourceId);
  if (!match || match[1].toLowerCase() !== sourceType) {
    return "";
  }
  return `${sourceType}:${match[2]}`;
}

function canonicalWebContentUrl(value) {
  if (!looksLikeHttpUrl(value)) {
    return "";
  }
  try {
    const url = new URL(value);
    const youtubeId = youtubeVideoId(url);
    if (youtubeId) {
      return `youtube:${youtubeId}`;
    }
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith("utm_") || TRACKING_QUERY_KEYS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/u, "");
    }
    return url.href;
  } catch {
    return "";
  }
}

function youtubeVideoId(url) {
  const hostname = url.hostname.toLowerCase().replace(/^www\./u, "").replace(/^m\./u, "");
  if (hostname === "youtu.be") {
    return normalizedText(url.pathname.split("/").filter(Boolean)[0]);
  }
  if (hostname !== "youtube.com" && !hostname.endsWith(".youtube.com")) {
    return "";
  }
  const pathParts = url.pathname.split("/").filter(Boolean);
  if (url.pathname === "/watch") {
    return normalizedText(url.searchParams.get("v"));
  }
  if (["embed", "live", "shorts"].includes(pathParts[0])) {
    return normalizedText(pathParts[1]);
  }
  return "";
}

function readableWebContentLabel(value) {
  const url = parseWebContentUrl(value);
  if (!url) {
    return "";
  }
  // The video identity is in the query string on YouTube's /watch pages.
  if (isYouTubeUrl(url)) {
    return url.href;
  }
  try {
    const pathname = decodeURIComponent(url.pathname).replace(/\/+$/u, "");
    return `${url.hostname}${pathname && pathname !== "/" ? pathname : ""}`;
  } catch {
    return `${url.hostname}${url.pathname}`;
  }
}

function parseWebContentUrl(value) {
  if (!looksLikeHttpUrl(value)) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function isYouTubeUrl(url) {
  return url.hostname === "youtu.be" || url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com");
}

function looksLikeHttpUrl(value) {
  return /^https?:\/\//iu.test(normalizedText(value));
}

function normalizedText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
}

function isWordCharacter(character) {
  return /[\p{L}\p{N}_]/u.test(character);
}

function normalizedLookupCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 1 ? count : 1;
}

function validDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addLocalDays(date, days) {
  const result = new Date(date.getTime());
  result.setDate(result.getDate() + days);
  return result;
}
