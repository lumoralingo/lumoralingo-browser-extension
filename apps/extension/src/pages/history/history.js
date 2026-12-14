import { DEFAULT_LEARNING_LANGUAGE, groupHistoryItems, highlightContextSegments } from "./history-model.js";
import {
  extensionI18n,
  localizeDocument,
  pluralKey,
  resolveSupportedLocale
} from "./i18n.js";

const PAGE_SIZE = 100;
const t = (key, values) => extensionI18n.t(key, values);
const historyCountNode = byId("history-count");
const summaryNode = byId("history-summary");
const summaryLabelNode = byId("history-activity-label");
const summaryNoteNode = byId("history-summary-note");
const subtitleNode = byId("history-subtitle");
const masteredMetric = byId("history-mastered-metric");
const stateNode = byId("history-state");
const timelineNode = byId("history-timeline");
const workspaceNode = byId("history-workspace");
const periodsNode = byId("history-periods");
const refreshButton = byId("refresh-history");
const loadMoreButton = byId("load-more");
const loadMoreRow = byId("load-more-row");

let historyItems = [];
let nextOffset = 0;
let nextCursor = null;
let paginationMode = "cursor";
let historyScope = null;
let loading = false;
let initialized = false;
let reloadRequested = false;
let hasMore = false;
let selectedBucket = "all";
let currentBuckets = [];
let hasRenderedHistory = false;
const expandedGroups = new Map();

byId("open-settings").addEventListener("click", openSettings);
refreshButton.addEventListener("click", () => void loadHistory({ reset: true }));
loadMoreButton.addEventListener("click", () => void loadHistory());
periodsNode.addEventListener("click", (event) => {
  const button = event.target.closest("[data-period]");
  if (!button || button.dataset.period === selectedBucket) return;
  selectedBucket = button.dataset.period;
  for (const item of periodsNode.querySelectorAll("[data-period]")) {
    item.setAttribute("aria-pressed", String(item.dataset.period === selectedBucket));
  }
  renderTimeline(currentBuckets);
});

chrome.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  if (changes.uiLocale) {
    extensionI18n.setLocale(resolveSupportedLocale(changes.uiLocale.newValue, extensionI18n.locale));
    localizeDocument(document);
    if (!loading && historyScope) renderHistory();
  }
  if (!initialized) {
    return;
  }
  const session = changes.lumoraSession;
  if (session && ["backendOrigin", "userId", "sessionVersion"].some(
    (key) => session.oldValue?.[key] !== session.newValue?.[key]
  )) {
    selectedBucket = "all";
    expandedGroups.clear();
    historyScope = null;
    if (loading) showLoadingHistory();
    void loadHistory({ reset: true });
  } else if ((!historyScope || historyScope === "local") &&
      (changes.unknownWordList || changes.pendingWordbookSyncQueueV1)) {
    void loadHistory({ reset: true });
  }
});
void initializeHistory();

async function initializeHistory() {
  const stored = await chrome.storage.local.get(["uiLocale"]).catch(() => ({}));
  // A locale change from storage may already have localized the page during startup.
  if (document.documentElement.hasAttribute("data-i18n-pending")) {
    extensionI18n.setLocale(stored.uiLocale);
    localizeDocument(document);
  }
  initialized = true;
  await loadHistory({ reset: true });
}

async function loadHistory(options = {}) {
  if (loading) {
    reloadRequested ||= Boolean(options.reset);
    return;
  }
  loading = true;
  reloadRequested = false;
  setControlsBusy(true);
  if (options.reset) {
    historyItems = [];
    nextOffset = 0;
    nextCursor = null;
    paginationMode = "cursor";
    hasMore = false;
    showLoadingHistory();
  }

  try {
    const request = {
      type: "OWH_GET_LUMORA_HISTORY", learningLanguage: DEFAULT_LEARNING_LANGUAGE,
      limit: PAGE_SIZE,
      offset: nextOffset
    };
    if (!options.reset) {
      request.opaqueWordbookKey = historyScope;
    }
    if (paginationMode === "cursor" && nextCursor) {
      request.beforeCreatedAt = nextCursor.beforeCreatedAt;
      request.beforeId = nextCursor.beforeId;
    }
    const response = await chrome.runtime.sendMessage(request);
    if (reloadRequested) {
      return;
    }
    if (!response?.ok) {
      if (response?.category === "history_scope_changed" && historyScope) {
        historyScope = null;
        showLoadingHistory();
        reloadRequested = true;
      } else {
        renderLoadError();
      }
      return;
    }

    historyScope = response.opaqueWordbookKey;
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
    if (!reloadRequested) renderLoadError();
  } finally {
    loading = false;
    if (reloadRequested) {
      void loadHistory({ reset: true });
    } else {
      setControlsBusy(false);
    }
  }
}

function showLoadingHistory() {
  timelineNode.hidden = true;
  timelineNode.replaceChildren();
  workspaceNode.hidden = true;
  loadMoreRow.hidden = true;
  showState("loading", t("history.loadingTitle"));
  historyCountNode.textContent = "—";
  byId("history-today-count").textContent = "—";
  byId("history-mastered-count").textContent = "—";
  summaryNoteNode.textContent = t("history.loadingSummary");
}

function renderHistory() {
  const buckets = groupHistoryItems(historyItems);
  currentBuckets = buckets;
  const totalLookups = buckets.reduce((total, bucket) => total + bucket.count, 0);
  historyCountNode.textContent = extensionI18n.number(totalLookups);
  byId("history-today-count").textContent = extensionI18n.number(
    buckets.find((bucket) => bucket.id === "today")?.count ?? 0
  );
  byId("history-mastered-count").textContent = extensionI18n.number(new Set(
    historyItems.filter((item) => item.isMastered && cleanText(item.word))
      .map((item) => cleanText(item.word).toLocaleLowerCase(extensionI18n.locale))
  ).size);
  const local = historyScope === "local";
  summaryNode.classList.toggle("is-local", local);
  summaryLabelNode.textContent = local ? t("options.wordbooks.localWords") : t("history.activity");
  summaryNoteNode.hidden = local;
  subtitleNode.hidden = local;
  masteredMetric.hidden = local;
  if (!local) {
    summaryNoteNode.textContent = t(pluralKey("history.lookup", totalLookups), {
      count: extensionI18n.number(totalLookups),
      more: hasMore ? t("history.lookup.more") : ""
    });
  }
  loadMoreRow.hidden = !hasMore;

  if (buckets.length === 0) {
    timelineNode.hidden = true;
    timelineNode.replaceChildren();
    workspaceNode.hidden = true;
    showState(
      "empty",
      t("history.emptyTitle"),
      t("history.emptyMessage")
    );
    return;
  }

  stateNode.hidden = true;
  workspaceNode.hidden = false;
  if (!buckets.some((bucket) => bucket.id === selectedBucket)) {
    selectedBucket = "all";
  }
  renderPeriods(buckets, totalLookups);
  renderTimeline(buckets);
}

function renderPeriods(buckets, totalLookups) {
  const focusedPeriod = document.activeElement?.dataset.period;
  periodsNode.replaceChildren();
  for (const period of [{ id: "all", label: summaryLabelNode.textContent, count: totalLookups }, ...buckets]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "period-button";
    button.dataset.period = period.id;
    button.setAttribute("aria-pressed", String(period.id === selectedBucket));
    button.setAttribute("aria-controls", "history-timeline");
    const label = document.createElement("span");
    label.textContent = period.label;
    const count = document.createElement("span");
    count.textContent = extensionI18n.number(period.count);
    button.append(label, count);
    periodsNode.append(button);
    if (focusedPeriod === period.id) button.focus({ preventScroll: true });
  }
}

function renderTimeline(buckets) {
  timelineNode.hidden = false;
  timelineNode.classList.toggle("is-entering", !hasRenderedHistory);
  timelineNode.replaceChildren();
  const visibleBuckets = selectedBucket === "all" ? buckets : buckets.filter((bucket) => bucket.id === selectedBucket);
  for (const [bucketIndex, bucket] of visibleBuckets.entries()) {
    const section = document.createElement("section");
    section.className = "time-section";
    section.dataset.timeBucket = bucket.id;
    section.style.setProperty("--enter-delay", `${Math.min(bucketIndex * 30, 90)}ms`);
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
    bucket.groups.forEach((group, index) => groups.append(renderContentGroup(group, index === 0, bucket.id)));
    section.append(heading, groups);
    timelineNode.append(section);
  }
  hasRenderedHistory = true;
}

function renderContentGroup(group, initiallyOpen, bucketId) {
  const details = document.createElement("details");
  details.className = "content-group";
  details.dataset.contentKey = group.key;
  const expansionKey = `${bucketId}:${group.key}`;
  details.open = expandedGroups.get(expansionKey) ?? initiallyOpen;
  details.addEventListener("toggle", () => {
    if (details.isConnected) expandedGroups.set(expansionKey, details.open);
  });

  const summary = document.createElement("summary");
  const icon = document.createElement("span");
  icon.className = "content-icon";
  icon.append(createSourceIcon(group.sourceType));
  icon.setAttribute("aria-hidden", "true");

  const copy = document.createElement("span");
  copy.className = "content-copy";
  const title = document.createElement("span");
  title.className = "content-title";
  title.textContent = group.title;
  title.title = group.title;
  const meta = document.createElement("span");
  meta.className = "content-meta";
  meta.textContent = [group.typeLabel, group.sourceHint].filter(Boolean).join(" · ");
  meta.title = group.sourceUrl || meta.textContent;
  const preview = document.createElement("span");
  preview.className = "content-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.textContent = [...new Set(group.items.map((item) => cleanText(item.word)).filter(Boolean))].slice(0, 4).join(" · ");
  copy.append(title, meta, preview);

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
  details.append(summary);
  if (group.sourceUrl) {
    const source = document.createElement("div");
    source.className = "content-source";
    const link = document.createElement("a");
    link.href = group.sourceUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = group.sourceUrl;
    source.append(link);
    details.append(source);
  }
  details.append(list);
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
    for (const segment of highlightContextSegments(context, item.word, item.learningLanguage)) {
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

function renderLoadError() {
  summaryNoteNode.hidden = false;
  timelineNode.hidden = true;
  workspaceNode.hidden = true;
  loadMoreRow.hidden = true;
  historyCountNode.textContent = historyItems.length
    ? extensionI18n.number(historyItems.reduce(
      (total, item) => total + normalizedLookupCount(item.lookupCount),
      0
    ))
    : "—";
  summaryNoteNode.textContent = t("history.unavailableSummary");
  showState("error", t("history.unavailableTitle"), t("history.unavailableMessage"), "retry");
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
  } else {
    const icon = document.createElement("span");
    icon.className = "state-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.append(createSourceIcon("reading"));
    stateNode.append(icon);
  }
  const copy = document.createElement("div");
  const heading = document.createElement("h2");
  heading.textContent = title;
  copy.append(heading);
  if (message) {
    const description = document.createElement("p");
    description.textContent = message;
    copy.append(description);
  }
  if (action) {
    const actions = document.createElement("div");
    actions.className = "state-actions";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary compact";
    button.textContent = t("history.tryAgain");
    button.addEventListener("click", () => void loadHistory({ reset: true }));
    actions.append(button);
    copy.append(actions);
  }
  stateNode.append(copy);
}

function setControlsBusy(busy) {
  refreshButton.disabled = busy;
  byId("history-content").setAttribute("aria-busy", String(busy));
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
  const key = historyScope === "local" ? "options.status.entriesCount" : pluralKey("history.count", count);
  return t(key, { count: extensionI18n.number(count) });
}

function normalizedLookupCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 1 ? count : 1;
}

function createSourceIcon(sourceType) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "1.5");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(namespace, "path");
  let drawing = "M3 4.5h6l3 2 3-2h6v15h-6l-3 2-3-2H3zM12 6.5v15";
  if (sourceType === "youtube") {
    drawing = "M3 5h18v14H3zM10 9l5 3-5 3z";
  } else if (sourceType === "podcast" || sourceType === "audiobook") {
    drawing = "M4 14v-3a8 8 0 0 1 16 0v3M4 12h3v8H4zM17 12h3v8h-3z";
  } else if (sourceType === "browser_extension" || sourceType === "rss") {
    drawing = "M3 4h18v16H3zM3 9h18M7 6.5h.01M10 6.5h.01M7 13h10M7 16h7";
  }
  path.setAttribute("d", drawing);
  icon.append(path);
  return icon;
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
