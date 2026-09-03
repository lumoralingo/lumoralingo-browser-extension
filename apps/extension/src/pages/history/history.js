import { groupHistoryItems, highlightContextSegments } from "./history-model.js";
import {
  extensionI18n,
  localizeDocument,
  pluralKey,
  resolveSupportedLocale
} from "./i18n.js";

const PAGE_SIZE = 100;
const t = (key, values) => extensionI18n.t(key, values);
localizeDocument(document);
const historyCountNode = byId("history-count");
const summaryNoteNode = byId("history-summary-note");
const stateNode = byId("history-state");
const timelineNode = byId("history-timeline");
const refreshButton = byId("refresh-history");
const loadMoreButton = byId("load-more");
const loadMoreRow = byId("load-more-row");

let historyItems = [];
let nextOffset = 0;
let nextCursor = null;
let paginationMode = "cursor";
let loading = false;
let hasMore = false;

byId("open-settings").addEventListener("click", openSettings);
refreshButton.addEventListener("click", () => void loadHistory({ reset: true }));
loadMoreButton.addEventListener("click", () => void loadHistory());

void initializeHistory();
chrome.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.uiLocale) {
    return;
  }
  extensionI18n.setLocale(resolveSupportedLocale(changes.uiLocale.newValue, extensionI18n.locale));
  localizeDocument(document);
  renderHistory();
});

async function initializeHistory() {
  const stored = await chrome.storage.local.get(["uiLocale"]);
  extensionI18n.setLocale(resolveSupportedLocale(stored.uiLocale, extensionI18n.locale));
  localizeDocument(document);
  await loadHistory({ reset: true });
}

async function loadHistory(options = {}) {
  if (loading) {
    return;
  }
  loading = true;
  setControlsBusy(true);
  if (options.reset) {
    historyItems = [];
    nextOffset = 0;
    nextCursor = null;
    paginationMode = "cursor";
    hasMore = false;
    timelineNode.hidden = true;
    loadMoreRow.hidden = true;
    showState("loading", t("history.loadingTitle"), t("history.loadingMessage"));
    historyCountNode.textContent = "—";
    summaryNoteNode.textContent = t("history.loadingSummary");
  }

  try {
    const request = {
      type: "OWH_GET_LUMORA_HISTORY",
      limit: PAGE_SIZE,
      offset: nextOffset
    };
    if (paginationMode === "cursor" && nextCursor) {
      request.beforeCreatedAt = nextCursor.beforeCreatedAt;
      request.beforeId = nextCursor.beforeId;
    }
    const response = await chrome.runtime.sendMessage(request);
    if (!response?.ok) {
      renderLoadError(response);
      return;
    }

    const pageItems = Array.isArray(response.items) ? response.items : [];
    const byId = new Map(historyItems.map((item) => [String(item.id), item]));
    for (const item of pageItems) {
      byId.set(String(item.id), item);
    }
    historyItems = [...byId.values()];
    nextOffset += pageItems.length;
    if (response.paginationMode === "offset") {
      paginationMode = "offset";
      nextCursor = null;
    } else {
      nextCursor = normalizeHistoryCursor(response.nextCursor);
    }
    hasMore = response.hasMore === true && (
      paginationMode === "offset" || nextCursor !== null
    );
    renderHistory();
  } catch {
    renderLoadError();
  } finally {
    loading = false;
    setControlsBusy(false);
  }
}

function renderHistory() {
  const buckets = groupHistoryItems(historyItems);
  const totalLookups = buckets.reduce((total, bucket) => total + bucket.count, 0);
  historyCountNode.textContent = extensionI18n.number(totalLookups);
  summaryNoteNode.textContent = t(pluralKey("history.lookup", totalLookups), {
    count: extensionI18n.number(totalLookups),
    more: hasMore ? t("history.lookup.more") : ""
  });
  loadMoreRow.hidden = !hasMore;

  if (buckets.length === 0) {
    timelineNode.hidden = true;
    showState(
      "empty",
      t("history.emptyTitle"),
      t("history.emptyMessage")
    );
    return;
  }

  stateNode.hidden = true;
  timelineNode.hidden = false;
  timelineNode.replaceChildren();

  for (const bucket of buckets) {
    const section = document.createElement("section");
    section.className = "time-section";
    section.dataset.timeBucket = bucket.id;
    section.setAttribute("aria-labelledby", `time-heading-${bucket.id}`);

    const heading = document.createElement("h2");
    heading.className = "time-heading";
    heading.id = `time-heading-${bucket.id}`;
    const headingLabel = document.createElement("strong");
    headingLabel.textContent = bucket.label;
    const headingCount = document.createElement("span");
    headingCount.textContent = countLabel(bucket.count);
    heading.append(headingLabel, headingCount);

    const groups = document.createElement("div");
    groups.className = "content-groups";
    bucket.groups.forEach((group, index) => groups.append(renderContentGroup(group, index === 0)));
    section.append(heading, groups);
    timelineNode.append(section);
  }
}

function renderContentGroup(group, initiallyOpen) {
  const details = document.createElement("details");
  details.className = "content-group";
  details.dataset.contentKey = group.key;
  details.open = initiallyOpen;

  const summary = document.createElement("summary");
  const icon = document.createElement("span");
  icon.className = "content-icon";
  icon.textContent = contentInitial(group.typeLabel);
  icon.setAttribute("aria-hidden", "true");

  const copy = document.createElement("span");
  copy.className = "content-copy";
  const title = document.createElement("span");
  title.className = "content-title";
  title.textContent = group.title;
  const meta = document.createElement("span");
  meta.className = "content-meta";
  meta.textContent = [group.typeLabel, group.sourceHint].filter(Boolean).join(" · ");
  copy.append(title, meta);

  const count = document.createElement("span");
  count.className = "content-count";
  count.textContent = countLabel(group.count);
  const chevron = document.createElement("span");
  chevron.className = "content-chevron";
  chevron.setAttribute("aria-hidden", "true");
  summary.append(icon, copy, count, chevron);

  const list = document.createElement("ul");
  list.className = "activity-list";
  for (const item of group.items) {
    list.append(renderActivityItem(item, group.title));
  }
  details.append(summary, list);
  return details;
}

function renderActivityItem(item, groupTitle) {
  const row = document.createElement("li");
  row.className = "activity-item";
  row.dataset.historyId = String(item.id);

  const heading = document.createElement("div");
  heading.className = "activity-heading";
  const word = document.createElement("span");
  word.className = "activity-word";
  word.textContent = item.word;
  heading.append(word);
  const lookupCount = normalizedLookupCount(item.lookupCount);
  if (lookupCount > 1) {
    const repeatCount = document.createElement("span");
    repeatCount.className = "lookup-count-badge";
    repeatCount.textContent = countLabel(lookupCount);
    heading.append(repeatCount);
  }
  if (item.isMastered) {
    const mastered = document.createElement("span");
    mastered.className = "mastered-badge";
    mastered.textContent = t("history.mastered");
    heading.append(mastered);
  }

  const time = document.createElement("time");
  time.className = "activity-time";
  time.dateTime = item.createdAt;
  time.textContent = formatActivityTime(item.createdAt);
  row.append(heading, time);

  const chapterTitle = cleanText(item.chapterTitle);
  if (chapterTitle && chapterTitle !== groupTitle) {
    const chapter = document.createElement("p");
    chapter.className = "activity-chapter";
    chapter.textContent = chapterTitle;
    row.append(chapter);
  }

  const context = cleanText(item.contextSentence);
  if (context) {
    const contextNode = document.createElement("p");
    contextNode.className = "activity-context";
    for (const segment of highlightContextSegments(context, item.word)) {
      if (segment.hit) {
        const mark = document.createElement("mark");
        mark.className = "activity-context-hit";
        mark.textContent = segment.text;
        contextNode.append(mark);
      } else {
        contextNode.append(segment.text);
      }
    }
    row.append(contextNode);
  }
  return row;
}

function renderLoadError(response = {}) {
  timelineNode.hidden = true;
  loadMoreRow.hidden = true;
  historyCountNode.textContent = historyItems.length
    ? extensionI18n.number(historyItems.reduce(
      (total, item) => total + normalizedLookupCount(item.lookupCount),
      0
    ))
    : "—";
  const signedOut = response.category === "signed_out";
  summaryNoteNode.textContent = signedOut
    ? t("history.signInSummary")
    : t("history.unavailableSummary");
  showState(
    "error",
    signedOut ? t("history.signInTitle") : t("history.unavailableTitle"),
    signedOut ? t("history.signInMessage") : t("history.unavailableMessage"),
    signedOut ? "settings" : "retry"
  );
}

function showState(state, title, message, action) {
  stateNode.hidden = false;
  stateNode.dataset.state = state;
  stateNode.replaceChildren();
  if (state === "loading") {
    const spinner = document.createElement("span");
    spinner.className = "state-spinner";
    spinner.setAttribute("aria-hidden", "true");
    stateNode.append(spinner);
  }
  const copy = document.createElement("div");
  const heading = document.createElement("h2");
  heading.textContent = title;
  const description = document.createElement("p");
  description.textContent = message;
  copy.append(heading, description);
  if (action) {
    const actions = document.createElement("div");
    actions.className = "state-actions";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary compact";
    button.textContent = action === "settings" ? t("history.openSettings") : t("history.tryAgain");
    button.addEventListener("click", action === "settings"
      ? openSettings
      : () => void loadHistory({ reset: true }));
    actions.append(button);
    copy.append(actions);
  }
  stateNode.append(copy);
}

function setControlsBusy(busy) {
  refreshButton.disabled = busy;
  loadMoreButton.disabled = busy;
  loadMoreButton.textContent = busy && hasMore ? t("common.loading") : t("history.loadMore");
}

async function openSettings() {
  try {
    await chrome.runtime.openOptionsPage();
  } catch {
    showState(
      "error",
      t("history.settingsOpenFailed"),
      t("history.settingsOpenFallback")
    );
  }
}

function formatActivityTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }
  return extensionI18n.date(date, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function countLabel(count) {
  return t(pluralKey("history.count", count), { count: extensionI18n.number(count) });
}

function normalizedLookupCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 1 ? count : 1;
}

function contentInitial(label) {
  const words = cleanText(label).split(/\s+/u).filter(Boolean);
  return words.slice(0, 2).map((word) => word[0]).join("") || "•";
}

function cleanText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
}

function normalizeHistoryCursor(value) {
  const beforeCreatedAt = cleanText(value?.beforeCreatedAt);
  const beforeId = Number(value?.beforeId);
  if (!Number.isFinite(Date.parse(beforeCreatedAt)) || !Number.isSafeInteger(beforeId) || beforeId < 1) {
    return null;
  }
  return { beforeCreatedAt, beforeId };
}

function byId(id) {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing history element: ${id}`);
  }
  return element;
}
