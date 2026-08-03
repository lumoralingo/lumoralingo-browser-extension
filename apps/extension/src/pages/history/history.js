import { groupHistoryItems, highlightContextSegments } from "./history-model.js";

const PAGE_SIZE = 100;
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

void loadHistory({ reset: true });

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
    showState("loading", "Loading history", "Connecting to your LumoraLingo account.");
    historyCountNode.textContent = "—";
    summaryNoteNode.textContent = "Loading your learning activity…";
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
  } catch (error) {
    renderLoadError({
      error: error instanceof Error ? error.message : "Unable to load learning history."
    });
  } finally {
    loading = false;
    setControlsBusy(false);
  }
}

function renderHistory() {
  const buckets = groupHistoryItems(historyItems);
  const totalLookups = buckets.reduce((total, bucket) => total + bucket.count, 0);
  historyCountNode.textContent = String(totalLookups);
  summaryNoteNode.textContent = totalLookups === 1
    ? "1 learning lookup loaded."
    : `${totalLookups} learning lookups loaded${hasMore ? "; more are available" : ""}.`;
  loadMoreRow.hidden = !hasMore;

  if (buckets.length === 0) {
    timelineNode.hidden = true;
    showState(
      "empty",
      "No learning history yet",
      "Words and phrases you add to Learning will appear here."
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
    mastered.textContent = "Mastered";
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
    ? String(historyItems.reduce(
      (total, item) => total + normalizedLookupCount(item.lookupCount),
      0
    ))
    : "—";
  const signedOut = response.category === "signed_out";
  summaryNoteNode.textContent = signedOut
    ? "Sign in from Settings to sync account history."
    : "History could not be loaded.";
  showState(
    "error",
    signedOut ? "Sign in to view History" : "History is unavailable",
    response.error || (signedOut
      ? "Connect your LumoraLingo account in Settings, then return to this page."
      : "Check your backend connection and try again."),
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
    button.textContent = action === "settings" ? "Open Settings" : "Try again";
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
  loadMoreButton.textContent = busy && hasMore ? "Loading…" : "Load more";
}

async function openSettings() {
  try {
    await chrome.runtime.openOptionsPage();
  } catch (error) {
    showState(
      "error",
      "Settings could not be opened",
      error instanceof Error ? error.message : "Open the extension options from your browser."
    );
  }
}

function formatActivityTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(date);
}

function countLabel(count) {
  return `${count} ${count === 1 ? "lookup" : "lookups"}`;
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
