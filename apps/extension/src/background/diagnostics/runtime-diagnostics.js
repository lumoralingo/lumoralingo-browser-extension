const JOURNAL_SCHEMA_VERSION = 1;
const EXPORT_SCHEMA_VERSION = 1;
const DEFAULT_EVENT_LIMIT = 2500;
const DEFAULT_BYTE_LIMIT = 1_500_000;
const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_LIMIT = 64;

export const RUNTIME_DIAGNOSTIC_STORAGE_KEY = "owhRuntimeDiagnosticJournalV1";
export const RUNTIME_DIAGNOSTIC_EXPORT_KIND = "lumoralingo-runtime-diagnostics";

const SOURCES = new Set(["service-worker", "content-script", "options", "history"]);
const CATEGORIES = new Set([
  "runtime",
  "configuration",
  "site-access",
  "session",
  "wordbook",
  "lookup",
  "provider",
  "learning",
  "history",
  "youtube-activity",
  "youtube-runtime",
  "highlighter",
  "diagnostics"
]);
const LEVELS = new Set(["debug", "info", "warning", "error"]);
const STRING_CONTEXT_KEYS = new Set([
  "messageType",
  "reasonCode",
  "statusCode",
  "invalidationClass",
  "inputModality",
  "pointerType",
  "targetSource",
  "providerCategory",
  "providerId",
  "phase",
  "state",
  "health",
  "leaseState",
  "overrideReason",
  "lastUploadResult",
  "lastRejectionReason",
  "activationKind",
  "boundaryState",
  "buildMode",
  "pageKind",
  "changeSource"
]);
const BOOLEAN_CONTEXT_KEYS = new Set([
  "ok",
  "topFrame",
  "isPrimary",
  "isTrusted",
  "insideFrozenRect",
  "snapshotAvailable",
  "targetConnected",
  "portalConnected",
  "popupConnected",
  "toolbarConnected",
  "playbackOwned",
  "videoPaused",
  "trackingEnabled",
  "signedIn",
  "sessionVersionPresent",
  "started",
  "routeEligible",
  "lifecycleSuspended",
  "scopeEligible",
  "playerBound",
  "videoBound",
  "observedPlaying",
  "adShowing",
  "countable",
  "siteEnabled",
  "featureEnabled",
  "syntheticBoundaryEligible",
  "diagnosticsEnabled",
  "runtimeDiagnosticsEnabled",
  "effectiveSourceDesired",
  "highlightingDisabled",
  "revisionPresent",
  "sendContext",
  "llmEnabled",
  "enableAllSites",
  "enableLocalhostByDefault",
  "youtubeCaptionsEnabled",
  "youtubePlaybackTrackingEnabled",
  "cacheHit",
  "notFound",
  "stale",
  "playerReserved",
  "geometryLoopActive",
  "owned",
  "nativeCaptionDomInvariantPassed"
]);
const NUMBER_CONTEXT_KEYS = new Set([
  "durationMs",
  "elapsedMs",
  "activeSecondsDelta",
  "pendingMilliseconds",
  "generation",
  "dispatchAttemptCount",
  "uploadSuccessCount",
  "uploadRejectedCount",
  "lastActiveSecondsDelta",
  "movementDistance",
  "pointerId",
  "button",
  "pageGeneration",
  "playerGeneration",
  "videoGeneration",
  "mediaEpoch",
  "sourceGeneration",
  "lastAcceptedSequence",
  "sequence",
  "eventCount",
  "errorCount",
  "providerCount",
  "dictionaryProviderCount",
  "translationProviderCount",
  "allowlistCount",
  "blocklistCount",
  "expectedCount",
  "actualCount",
  "missingCount",
  "falsePositiveCount",
  "wrongContainerCount",
  "duplicateWrapCount",
  "textNodesVisited",
  "charactersScanned",
  "matches",
  "domNodesInserted",
  "mutationBatches",
  "matchUnitCount",
  "textLength",
  "logicalHandleCount",
  "visualRectCount",
  "hitboxCount",
  "claimedRootCount",
  "reconcileCount",
  "reservedPlayerPruneCount",
  "staleLookupMessagesDropped",
  "sessionObservers",
  "sessionListeners",
  "pendingRaf",
  "reconcileP50Ms",
  "reconcileP95Ms",
  "geometryMeasureP95Ms",
  "pauseIntentP95Ms",
  "pauseEventLatencyP95Ms",
  "resumeLatencyP95Ms",
  "disposedSessionCount"
]);
const ARRAY_CONTEXT_KEYS = new Set(["holdReasons", "changedKeys"]);
const HASH_CONTEXT_KEYS = new Map([
  ["contentScriptInstanceId", "contentScriptInstanceHash"],
  ["attemptId", "attemptHash"],
  ["operationId", "operationHash"],
  ["requestId", "requestHash"],
  ["transportRequestId", "requestHash"],
  ["viewId", "viewHash"],
  ["selectionId", "selectionHash"],
  ["buttonId", "buttonHash"]
]);
const SAFE_PROVIDER_IDS = new Set([
  "free-dictionary-api",
  "datamuse",
  "custom-http",
  "mymemory-translate",
  "microsoft-translator",
  "google-translate",
  "deepl",
  "deeplx",
  "lumoralingo",
  "llm",
  "openai-compatible",
  "openai",
  "anthropic",
  "gemini",
  "deepseek"
]);
const SNAPSHOT_LIMIT = 16;

export function createRuntimeDiagnosticJournal(options = {}) {
  const storage = options.storage ?? globalThis.chrome?.storage?.local;
  const buildConfig = options.buildConfig ?? globalThis.__OWH_BUILD_CONFIG__ ?? {};
  const buildMode = diagnosticBuildMode(buildConfig.mode);
  const buildId = boundedString(buildConfig.buildId, `${buildMode}-unknown`, 96);
  const extensionVersion = boundedString(
    options.extensionVersion ?? globalThis.chrome?.runtime?.getManifest?.().version,
    "unknown",
    32
  );
  const available = buildMode === "dev" || buildMode === "test";
  const eventLimit = positiveInteger(options.eventLimit, DEFAULT_EVENT_LIMIT);
  const byteLimit = positiveInteger(options.byteLimit, DEFAULT_BYTE_LIMIT);
  const retentionMs = positiveInteger(options.retentionMs, DEFAULT_RETENTION_MS);
  const batchLimit = positiveInteger(options.batchLimit, DEFAULT_BATCH_LIMIT);
  const now = typeof options.now === "function" ? options.now : Date.now;
  const createId = typeof options.createId === "function" ? options.createId : createCaptureId;
  let recordingEnabled = available && options.recordingEnabled === true;
  let mutation = Promise.resolve();

  const statusOptions = () => ({
    recordingEnabled,
    eventLimit,
    byteLimit,
    retentionMs
  });

  function runExclusive(operation) {
    const next = mutation.then(operation, operation);
    mutation = next.catch(() => undefined);
    return next;
  }

  async function readJournal() {
    if (!available || !storage) {
      return createEmptyJournal({ buildId, buildMode, extensionVersion, now: now(), createId });
    }
    const stored = (await storage.get(RUNTIME_DIAGNOSTIC_STORAGE_KEY))?.[
      RUNTIME_DIAGNOSTIC_STORAGE_KEY
    ];
    return normalizeJournal(stored, {
      buildId,
      buildMode,
      extensionVersion,
      now: now(),
      retentionMs,
      createId
    });
  }

  async function writeJournal(journal) {
    if (!available || !storage) {
      return;
    }
    await storage.set({ [RUNTIME_DIAGNOSTIC_STORAGE_KEY]: journal });
  }

  function setRecordingEnabled(value) {
    recordingEnabled = available && value === true;
    return recordingEnabled;
  }

  function record(input) {
    return recordBatch([input]);
  }

  function recordBatch(inputs) {
    if (!recordingEnabled || !storage || !Array.isArray(inputs) || inputs.length === 0) {
      return Promise.resolve({ accepted: 0, enabled: recordingEnabled });
    }
    return runExclusive(async () => {
      const journal = await readJournal();
      let accepted = 0;
      for (const input of inputs.slice(0, batchLimit)) {
        const recordedAt = now();
        const event = sanitizeRuntimeDiagnosticEvent(input, {
          sequence: journal.nextSequence,
          timestamp: diagnosticEventTimestamp(input?.timestamp, recordedAt, retentionMs)
        });
        if (!event) {
          continue;
        }
        journal.nextSequence += 1;
        journal.events.push(event);
        accepted += 1;
      }
      journal.updatedAt = now();
      enforceJournalBounds(journal, { eventLimit, byteLimit });
      await writeJournal(journal);
      return { accepted, enabled: true };
    });
  }

  function getStatus() {
    if (!available) {
      return Promise.resolve(disabledStatus(buildId, buildMode, extensionVersion, {
        eventLimit,
        byteLimit,
        retentionMs
      }));
    }
    return runExclusive(async () => journalStatus(await readJournal(), statusOptions()));
  }

  function clear() {
    if (!available || !storage) {
      return Promise.resolve(disabledStatus(buildId, buildMode, extensionVersion, {
        eventLimit,
        byteLimit,
        retentionMs
      }));
    }
    return runExclusive(async () => {
      const journal = createEmptyJournal({
        buildId,
        buildMode,
        extensionVersion,
        now: now(),
        createId
      });
      await writeJournal(journal);
      return journalStatus(journal, statusOptions());
    });
  }

  function exportBundle(input = {}) {
    if (!available) {
      return Promise.resolve({
        ok: false,
        status: "diagnostics-disabled-in-production",
        ...disabledStatus(buildId, buildMode, extensionVersion, {
          eventLimit,
          byteLimit,
          retentionMs
        })
      });
    }
    return runExclusive(async () => {
      const journal = await readJournal();
      const exportedAt = now();
      const bundle = {
        schemaVersion: EXPORT_SCHEMA_VERSION,
        kind: RUNTIME_DIAGNOSTIC_EXPORT_KIND,
        exportedAt: isoTimestamp(exportedAt),
        privacy: {
          redacted: true,
          containsPageText: false,
          containsUrls: false,
          containsTitles: false,
          containsCredentials: false,
          containsAccountIdentity: false,
          containsMediaIdentity: false
        },
        build: {
          mode: buildMode,
          id: buildId,
          extensionVersion
        },
        capture: {
          id: journal.captureId,
          recordingEnabled,
          createdAt: isoTimestamp(journal.createdAt),
          updatedAt: isoTimestamp(journal.updatedAt),
          eventCount: journal.events.length,
          droppedEventCount: journal.droppedEventCount,
          maxEventCount: eventLimit,
          maxBytes: byteLimit,
          retentionHours: Math.round((retentionMs / (60 * 60 * 1000)) * 10) / 10
        },
        configuration: sanitizeConfigurationSummary(input.configuration),
        events: journal.events.map((event) => cloneJson(event)),
        liveSnapshots: sanitizeLiveSnapshots(input.liveSnapshots)
      };
      return {
        ok: true,
        status: "ready",
        fileName: diagnosticExportFileName(exportedAt, buildId),
        bundle
      };
    });
  }

  return Object.freeze({
    get available() {
      return available;
    },
    get enabled() {
      return recordingEnabled;
    },
    clear,
    exportBundle,
    getStatus,
    record,
    recordBatch,
    sanitizeLiveSnapshot,
    setRecordingEnabled
  });
}

export function sanitizeRuntimeDiagnosticEvent(input, metadata = {}) {
  if (!isRecord(input)) {
    return null;
  }
  const source = SOURCES.has(input.source) ? input.source : "service-worker";
  const category = CATEGORIES.has(input.category) ? input.category : "runtime";
  const event = diagnosticCode(input.event, "unknown-event", 80);
  const level = LEVELS.has(input.level) ? input.level : "info";
  const contextInput = isRecord(input.context) ? input.context : {};
  const context = {};

  for (const [inputKey, outputKey] of HASH_CONTEXT_KEYS) {
    const value = contextInput[inputKey];
    if (value !== undefined && value !== null && String(value).length > 0) {
      context[outputKey] = hashDiagnosticValue(value);
    }
  }
  for (const key of STRING_CONTEXT_KEYS) {
    if (contextInput[key] === undefined || contextInput[key] === null) {
      continue;
    }
    if (key === "providerId") {
      context[key] = safeProviderId(contextInput[key]);
    } else {
      context[key] = diagnosticCode(contextInput[key], "other", 80);
    }
  }
  for (const key of BOOLEAN_CONTEXT_KEYS) {
    if (typeof contextInput[key] === "boolean") {
      context[key] = contextInput[key];
    }
  }
  for (const key of NUMBER_CONTEXT_KEYS) {
    if (contextInput[key] === undefined || contextInput[key] === null || contextInput[key] === "") {
      continue;
    }
    const value = Number(contextInput[key]);
    if (Number.isFinite(value)) {
      context[key] = roundedNumber(value);
    }
  }
  for (const key of ARRAY_CONTEXT_KEYS) {
    if (Array.isArray(contextInput[key])) {
      context[key] = contextInput[key]
        .slice(0, 32)
        .map((value) => diagnosticCode(value, "other", 64));
    }
  }
  if (typeof contextInput.operationMediaKeyHash === "string") {
    context.operationMediaKeyHash = fixedHashOrHash(contextInput.operationMediaKeyHash);
  }
  if (typeof contextInput.currentMediaKeyHash === "string") {
    context.currentMediaKeyHash = fixedHashOrHash(contextInput.currentMediaKeyHash);
  }

  return {
    sequence: positiveInteger(metadata.sequence, 1),
    timestamp: isoTimestamp(Number(metadata.timestamp) || Date.now()),
    source,
    category,
    event,
    level,
    context
  };
}

export function sanitizeLiveSnapshot(input) {
  if (!isRecord(input)) {
    return null;
  }
  const highlighter = isRecord(input.highlighter) ? input.highlighter : {};
  const youtube = isRecord(input.youtube) ? input.youtube : {};
  const activation = isRecord(youtube.activation) ? youtube.activation : {};
  const source = isRecord(youtube.source) ? youtube.source : {};
  const sessions = isRecord(youtube.sessions) ? youtube.sessions : {};
  const guard = isRecord(youtube.guard) ? youtube.guard : {};
  const frame = isRecord(youtube.frame) ? youtube.frame : {};
  const overlay = isRecord(youtube.overlay) ? youtube.overlay : {};
  const playback = isRecord(youtube.playback) ? youtube.playback : {};
  const activity = isRecord(youtube.activity) ? youtube.activity : {};
  const resources = isRecord(youtube.resources) ? youtube.resources : {};
  const counters = isRecord(youtube.counters) ? youtube.counters : {};
  const metrics = isRecord(youtube.metrics) ? youtube.metrics : {};
  const snapshot = {
    schemaVersion: 1,
    capturedAt: isoTimestamp(parseTimestamp(input.capturedAt)),
    buildId: boundedString(input.buildId, "unknown", 96),
    extensionVersion: boundedString(input.extensionVersion, "unknown", 32),
    contentScriptInstanceHash: hashDiagnosticValue(input.contentScriptInstanceId ?? "unknown"),
    pageKind: diagnosticPageKind(input.pageKind),
    topFrame: input.topFrame === true,
    configuration: sanitizeConfigurationSummary(input.configuration),
    highlighter: {
      highlightingDisabled: highlighter.highlightingDisabled === true,
      revisionPresent: highlighter.revisionPresent === true,
      errorPhases: arrayOfCodes(highlighter.errorPhases, 32),
      correctness: sanitizeNumericRecord(highlighter.correctness, [
        "expectedCount",
        "actualCount",
        "missingCount",
        "falsePositiveCount",
        "wrongContainerCount",
        "duplicateWrapCount"
      ]),
      timing: sanitizeNumericRecord(highlighter.timing, [
        "wordbookFetchMs",
        "vocabBuildMs",
        "initialScanMs",
        "wrapMs",
        "mutationScanP95Ms",
        "hoverLookupP95Ms",
        "popupRenderP95Ms",
        "totalMs"
      ]),
      workload: sanitizeNumericRecord(highlighter.workload, [
        "textNodesVisited",
        "charactersScanned",
        "matches",
        "domNodesInserted",
        "mutationBatches"
      ])
    },
    youtube: {
      activation: sanitizeMixedRecord(activation, {
        strings: ["activationKind", "reason"],
        booleans: [
          "routeEligible",
          "syntheticBoundaryEligible",
          "siteEnabled",
          "featureEnabled",
          "effectiveSourceDesired"
        ]
      }),
      source: sanitizeMixedRecord(source, { strings: ["health"] }),
      sessions: sanitizeNumericRecord(sessions, [
        "pageGeneration",
        "videoGeneration",
        "mediaEpoch",
        "sourceGeneration",
        "lastAcceptedSequence"
      ]),
      guard: sanitizeMixedRecord(guard, {
        strings: ["boundaryState"],
        booleans: ["playerReserved"],
        numbers: ["claimedRootCount"]
      }),
      frame: sanitizeNumericRecord(frame, ["revision", "surfaceEpoch", "matchUnitCount", "textLength"]),
      overlay: sanitizeNumericRecord(overlay, ["logicalHandleCount", "visualRectCount", "hitboxCount"]),
      playback: sanitizeMixedRecord(playback, {
        strings: ["leaseState", "overrideReason"],
        booleans: ["owned"],
        arrays: ["holdReasons"]
      }),
      activity: sanitizeMixedRecord(activity, {
        strings: ["lastUploadResult", "lastRejectionReason"],
        booleans: [
          "trackingEnabled",
          "signedIn",
          "sessionVersionPresent",
          "started",
          "routeEligible",
          "lifecycleSuspended",
          "scopeEligible",
          "playerBound",
          "videoBound",
          "observedPlaying",
          "adShowing",
          "countable"
        ],
        numbers: [
          "pendingMilliseconds",
          "generation",
          "dispatchAttemptCount",
          "uploadSuccessCount",
          "uploadRejectedCount",
          "lastActiveSecondsDelta"
        ]
      }),
      lookupTimeline: sanitizeLookupTimeline(youtube.lookupTimeline),
      resources: sanitizeMixedRecord(resources, {
        booleans: ["geometryLoopActive"],
        numbers: ["sessionObservers", "sessionListeners", "pendingRaf"]
      }),
      counters: sanitizeNumericRecord(counters, [
        "reconcileCount",
        "reservedPlayerPruneCount",
        "reservedPlayerLegacyTextNodesVisited",
        "reservedPlayerLegacyWrapCount",
        "staleLookupMessagesDropped"
      ]),
      metrics: sanitizeMixedRecord(metrics, {
        booleans: ["nativeCaptionDomInvariantPassed"],
        numbers: [
          "reconcileSampleCount",
          "reconcileP50Ms",
          "reconcileP95Ms",
          "geometrySampleCount",
          "geometryMeasureP95Ms",
          "pauseIntentSampleCount",
          "pauseIntentP95Ms",
          "pauseEventSampleCount",
          "pauseEventLatencyP95Ms",
          "resumeSampleCount",
          "resumeLatencyP95Ms",
          "maxLogicalHandles",
          "maxHitboxes",
          "maxPendingRafPerScheduler",
          "disposedSessionCount"
        ]
      })
    }
  };
  return snapshot;
}

export function sanitizeConfigurationSummary(input) {
  const value = isRecord(input) ? input : {};
  return {
    diagnosticsEnabled: value.diagnosticsEnabled === true,
    runtimeDiagnosticsEnabled: value.runtimeDiagnosticsEnabled === true,
    signedIn: value.signedIn === true,
    siteEnabled: value.siteEnabled === true,
    enableAllSites: value.enableAllSites === true,
    enableLocalhostByDefault: value.enableLocalhostByDefault === true,
    allowlistCount: safeCount(value.allowlistCount),
    blocklistCount: safeCount(value.blocklistCount),
    youtubeCaptionsEnabled: value.youtubeCaptionsEnabled === true,
    youtubePlaybackTrackingEnabled: value.youtubePlaybackTrackingEnabled === true,
    sendContext: value.sendContext === true,
    dictionaryProviderCount: safeCount(value.dictionaryProviderCount),
    translationProviderCount: safeCount(value.translationProviderCount),
    llmEnabled: value.llmEnabled === true,
    inlineGlossEnabled: value.inlineGlossEnabled === true
  };
}

export function diagnosticMessageCategory(messageType) {
  const type = String(messageType ?? "");
  if (type.includes("YOUTUBE_ACTIVITY")) return "youtube-activity";
  if (type.includes("DICTIONARY_SOURCES")) return "provider";
  if (type.includes("LOOKUP") || type.includes("LLM_PROVIDER")) return "lookup";
  if (type.includes("WORDLIST") || type.includes("WORDBOOK") || type.includes("HIGHLIGHT_STATE")) return "wordbook";
  if (type.includes("UNKNOWN_WORD") || type.includes("MARK_KNOWN") || type.includes("MARK_LEARNING")) return "learning";
  if (type.includes("LUMORA_LOGIN") || type.includes("LUMORA_LOGOUT") || type.includes("LUMORA_SESSION")) return "session";
  if (type.includes("HISTORY")) return "history";
  if (type.includes("HIGHLIGHTING_FOR_SITE")) return "site-access";
  if (type.includes("CONFIG")) return "configuration";
  return "runtime";
}

// Learning logs also contain selected text, revisions and raw error messages.
// Only forward explicitly non-secret progress fields to the persisted journal.
export function diagnosticLearningContext(details = {}) {
  return {
    operationId: details.operationId,
    ok: details.ok,
    stale: details.stale,
    durationMs: details.durationMs,
    actualCount: details.actualCount,
    reasonCode: details.category,
    state: typeof details.mastered === "boolean"
      ? details.mastered ? "mastered" : "learning"
      : undefined,
    revisionPresent: details.revision == null ? undefined : true
  };
}

export function diagnosticResponseContext(response) {
  const value = isRecord(response) ? response : {};
  return {
    ok: value.ok === true,
    statusCode: responseStatusCode(value),
    cacheHit: value.cacheHit === true,
    stale: value.stale === true
  };
}

export function runtimeDiagnosticSenderContext(sender, runtimeId) {
  const senderUrl = safeUrl(sender?.url);
  const tabUrl = safeUrl(sender?.tab?.url);
  const url = senderUrl ?? tabUrl;
  let pageKind = "web";
  if (url?.protocol === "chrome-extension:" && url.host === runtimeId) {
    pageKind = url.pathname.endsWith("/options.html") ? "options" :
      url.pathname.endsWith("/history.html") ? "history" : "extension";
  } else if (url?.hostname === "www.youtube.com") {
    pageKind = "youtube";
  } else if (url && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) {
    pageKind = "local-fixture";
  }
  return {
    pageKind,
    topFrame: sender?.frameId === undefined || sender.frameId === 0
  };
}

export function isAllowedDiagnosticContentSender(sender, runtimeId) {
  if (!runtimeId || sender?.id !== runtimeId) {
    return false;
  }
  const url = safeUrl(sender?.url);
  return Boolean(url && (url.protocol === "http:" || url.protocol === "https:"));
}

function normalizeJournal(stored, options) {
  if (
    !isRecord(stored) ||
    stored.schemaVersion !== JOURNAL_SCHEMA_VERSION ||
    stored.buildId !== options.buildId ||
    stored.buildMode !== options.buildMode
  ) {
    return createEmptyJournal(options);
  }
  const threshold = options.now - options.retentionMs;
  const events = Array.isArray(stored.events)
    ? stored.events.filter((event) => isRecord(event) && parseTimestamp(event.timestamp) >= threshold)
    : [];
  const expiredCount = Math.max(0, (Array.isArray(stored.events) ? stored.events.length : 0) - events.length);
  return {
    schemaVersion: JOURNAL_SCHEMA_VERSION,
    buildId: options.buildId,
    buildMode: options.buildMode,
    extensionVersion: options.extensionVersion,
    captureId: boundedString(stored.captureId, options.createId(), 96),
    createdAt: finiteTimestamp(stored.createdAt, options.now),
    updatedAt: finiteTimestamp(stored.updatedAt, options.now),
    nextSequence: positiveInteger(stored.nextSequence, nextSequenceFor(events)),
    droppedEventCount: safeCount(stored.droppedEventCount) + expiredCount,
    events
  };
}

function createEmptyJournal(options) {
  return {
    schemaVersion: JOURNAL_SCHEMA_VERSION,
    buildId: options.buildId,
    buildMode: options.buildMode,
    extensionVersion: options.extensionVersion,
    captureId: options.createId(),
    createdAt: options.now,
    updatedAt: options.now,
    nextSequence: 1,
    droppedEventCount: 0,
    events: []
  };
}

function enforceJournalBounds(journal, options) {
  if (journal.events.length > options.eventLimit) {
    const excess = journal.events.length - options.eventLimit;
    journal.events.splice(0, excess);
    journal.droppedEventCount += excess;
  }
  let serializedBytes = jsonByteLength(journal);
  while (journal.events.length > 1 && serializedBytes > options.byteLimit) {
    const removeCount = Math.max(1, Math.ceil(journal.events.length * 0.1));
    journal.events.splice(0, removeCount);
    journal.droppedEventCount += removeCount;
    serializedBytes = jsonByteLength(journal);
  }
}

function journalStatus(journal, options) {
  return {
    available: true,
    enabled: options.recordingEnabled === true,
    buildMode: journal.buildMode,
    buildId: journal.buildId,
    extensionVersion: journal.extensionVersion,
    captureId: journal.captureId,
    createdAt: isoTimestamp(journal.createdAt),
    updatedAt: isoTimestamp(journal.updatedAt),
    eventCount: journal.events.length,
    droppedEventCount: journal.droppedEventCount,
    approximateBytes: jsonByteLength(journal),
    maxEventCount: options.eventLimit,
    maxBytes: options.byteLimit,
    retentionHours: Math.round((options.retentionMs / (60 * 60 * 1000)) * 10) / 10
  };
}

function disabledStatus(buildId, buildMode, extensionVersion, options) {
  return {
    available: false,
    enabled: false,
    buildMode,
    buildId,
    extensionVersion,
    captureId: null,
    createdAt: null,
    updatedAt: null,
    eventCount: 0,
    droppedEventCount: 0,
    approximateBytes: 0,
    maxEventCount: options.eventLimit,
    maxBytes: options.byteLimit,
    retentionHours: Math.round((options.retentionMs / (60 * 60 * 1000)) * 10) / 10
  };
}

function sanitizeLiveSnapshots(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.slice(0, SNAPSHOT_LIMIT).map(sanitizeLiveSnapshot).filter(Boolean);
}

function sanitizeLookupTimeline(value) {
  if (!isRecord(value)) {
    return { lastSequence: 0, events: [], lastLookupIncident: null };
  }
  const events = Array.isArray(value.events)
    ? value.events.slice(-64).map(sanitizeLookupTimelineEvent).filter(Boolean)
    : [];
  const incident = isRecord(value.lastLookupIncident)
    ? {
        reasonCode: diagnosticCode(value.lastLookupIncident.reasonCode, "unknown", 80),
        frozenAtSequence: safeCount(value.lastLookupIncident.frozenAtSequence),
        attemptHash: nullableHash(value.lastLookupIncident.attemptId),
        operationHash: nullableHash(value.lastLookupIncident.operationId),
        requestHash: nullableHash(value.lastLookupIncident.requestId),
        events: Array.isArray(value.lastLookupIncident.events)
          ? value.lastLookupIncident.events.slice(-48).map(sanitizeLookupTimelineEvent).filter(Boolean)
          : []
      }
    : null;
  return {
    lastSequence: safeCount(value.lastSequence),
    events,
    lastLookupIncident: incident
  };
}

function sanitizeLookupTimelineEvent(value) {
  if (!isRecord(value)) {
    return null;
  }
  return sanitizeRuntimeDiagnosticEvent(
    {
      source: "content-script",
      category: "lookup",
      event: value.event,
      context: value
    },
    {
      sequence: value.sequence,
      timestamp: Date.now()
    }
  );
}

function sanitizeMixedRecord(value, schema) {
  const input = isRecord(value) ? value : {};
  const output = {};
  for (const key of schema.strings ?? []) {
    if (input[key] !== undefined && input[key] !== null) {
      output[key] = diagnosticCode(input[key], "other", 80);
    }
  }
  for (const key of schema.booleans ?? []) {
    if (typeof input[key] === "boolean") {
      output[key] = input[key];
    }
  }
  for (const key of schema.numbers ?? []) {
    if (input[key] === undefined || input[key] === null || input[key] === "") {
      continue;
    }
    const number = Number(input[key]);
    if (Number.isFinite(number)) {
      output[key] = roundedNumber(number);
    }
  }
  for (const key of schema.arrays ?? []) {
    output[key] = arrayOfCodes(input[key], 32);
  }
  return output;
}

function sanitizeNumericRecord(value, keys) {
  const input = isRecord(value) ? value : {};
  const output = {};
  for (const key of keys) {
    if (input[key] === undefined || input[key] === null || input[key] === "") {
      continue;
    }
    const number = Number(input[key]);
    if (Number.isFinite(number)) {
      output[key] = roundedNumber(number);
    }
  }
  return output;
}

function safeProviderId(value) {
  const normalized = diagnosticCode(value, "other", 64);
  return SAFE_PROVIDER_IDS.has(normalized) ? normalized : "custom";
}

function responseStatusCode(value) {
  const candidate = value.status ?? value.category ?? value.reason;
  if (typeof candidate === "number" && Number.isFinite(candidate)) {
    return String(Math.trunc(candidate));
  }
  return diagnosticCode(candidate, value.ok === true ? "ok" : "unspecified", 80);
}

function diagnosticBuildMode(value) {
  return value === "dev" || value === "test" || value === "prod" ? value : "prod";
}

function diagnosticPageKind(value) {
  return ["youtube", "web", "local-fixture", "options", "history", "extension"].includes(value)
    ? value
    : "web";
}

function safeUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function fixedHashOrHash(value) {
  return /^[0-9a-f]{8}$/i.test(value) ? value.toLowerCase() : hashDiagnosticValue(value);
}

function nullableHash(value) {
  return value === undefined || value === null || value === "" ? null : hashDiagnosticValue(value);
}

function hashDiagnosticValue(value) {
  const input = String(value ?? "");
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function diagnosticCode(value, fallback, maxLength) {
  const normalized = String(value ?? "").trim();
  if (!normalized || normalized.length > maxLength || !/^[A-Za-z0-9_.:-]+$/.test(normalized)) {
    return fallback;
  }
  return normalized;
}

function arrayOfCodes(value, limit) {
  return Array.isArray(value)
    ? value.slice(0, limit).map((item) => diagnosticCode(item, "other", 64))
    : [];
}

function roundedNumber(value) {
  return Math.round(value * 1000) / 1000;
}

function safeCount(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function finiteTimestamp(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function diagnosticEventTimestamp(value, receivedAt, retentionMs) {
  const timestamp = Number(value);
  if (
    Number.isFinite(timestamp) &&
    timestamp >= receivedAt - retentionMs &&
    timestamp <= receivedAt + 60_000
  ) {
    return timestamp;
  }
  return receivedAt;
}

function parseTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function nextSequenceFor(events) {
  const last = events.at(-1);
  return positiveInteger(Number(last?.sequence) + 1, 1);
}

function boundedString(value, fallback, maxLength) {
  const string = String(value ?? "").trim();
  return string && string.length <= maxLength ? string : fallback;
}

function isoTimestamp(value) {
  try {
    return new Date(value).toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function diagnosticExportFileName(timestamp, buildId) {
  const compact = isoTimestamp(timestamp).replace(/[:.]/g, "-");
  const safeBuildId = String(buildId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  return `lumoralingo-diagnostics-${compact}-${safeBuildId}.json`;
}

function createCaptureId() {
  return globalThis.crypto?.randomUUID?.() ??
    `capture-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function jsonByteLength(value) {
  const json = JSON.stringify(value);
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(json).byteLength;
  }
  return json.length * 2;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
