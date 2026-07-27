const DEFAULT_FLUSH_DELAY_MS = 250;
const DEFAULT_BATCH_LIMIT = 32;
const DEFAULT_QUEUE_LIMIT = 256;

export function createRuntimeDiagnosticClient(options = {}) {
  const buildConfig = options.buildConfig ?? globalThis.__OWH_BUILD_CONFIG__ ?? {};
  const buildMode = buildConfig.mode === "dev" || buildConfig.mode === "test" || buildConfig.mode === "prod"
    ? buildConfig.mode
    : "prod";
  const available = buildMode === "dev" || buildMode === "test";
  let enabled = available && options.recordingEnabled === true;
  const sendMessage = options.sendMessage;
  const contentScriptInstanceId = String(options.contentScriptInstanceId ?? "unknown");
  const pageKind = diagnosticPageKind(options.location ?? globalThis.location);
  const topFrame = options.topFrame === true;
  const flushDelayMs = positiveInteger(options.flushDelayMs, DEFAULT_FLUSH_DELAY_MS);
  const batchLimit = positiveInteger(options.batchLimit, DEFAULT_BATCH_LIMIT);
  const queueLimit = positiveInteger(options.queueLimit, DEFAULT_QUEUE_LIMIT);
  const setTimer = options.setTimeout ?? globalThis.setTimeout?.bind(globalThis);
  const clearTimer = options.clearTimeout ?? globalThis.clearTimeout?.bind(globalThis);
  const now = typeof options.now === "function" ? options.now : Date.now;
  const queue = [];
  let flushTimer = null;
  let flushPromise = null;
  let droppedEventCount = 0;

  function setEnabled(value) {
    const next = available && value === true;
    if (next === enabled) {
      return enabled;
    }
    if (!next) {
      void flush();
      enabled = false;
      queue.length = 0;
      droppedEventCount = 0;
      if (flushTimer !== null && typeof clearTimer === "function") {
        clearTimer(flushTimer);
        flushTimer = null;
      }
      return false;
    }
    enabled = true;
    record("diagnostics", "content-capture-enabled", { buildMode });
    return true;
  }

  function record(category, event, context = {}, level = "info") {
    if (!enabled) {
      return;
    }
    queue.push({
      timestamp: now(),
      source: "content-script",
      category,
      event,
      level,
      context: {
        ...context,
        contentScriptInstanceId,
        pageKind,
        topFrame
      }
    });
    if (queue.length > queueLimit) {
      const excess = queue.length - queueLimit;
      queue.splice(0, excess);
      droppedEventCount += excess;
    }
    scheduleFlush();
  }

  function recordLookupTimeline(entry) {
    if (!entry || typeof entry !== "object") {
      return;
    }
    record("lookup", String(entry.event ?? "timeline-event"), entry);
  }

  function recordActivitySnapshot(snapshot, event = "state-change") {
    if (!snapshot || typeof snapshot !== "object") {
      return;
    }
    record("youtube-activity", event, snapshot);
  }

  function recordConfiguration(configuration, changeSource = "reconcile") {
    record("configuration", "content-config-applied", {
      ...configuration,
      changeSource
    });
  }

  function recordError(category, phase, error) {
    record(category, "boundary-error", {
      phase,
      reasonCode: errorName(error)
    }, "error");
  }

  function scheduleFlush() {
    if (!enabled || flushTimer !== null || flushPromise || queue.length === 0 || typeof setTimer !== "function") {
      return;
    }
    flushTimer = setTimer(() => {
      flushTimer = null;
      void flush();
    }, flushDelayMs);
  }

  async function flush() {
    if (!enabled || typeof sendMessage !== "function" || queue.length === 0) {
      return { ok: enabled, accepted: 0 };
    }
    if (flushPromise) {
      return flushPromise;
    }
    if (flushTimer !== null && typeof clearTimer === "function") {
      clearTimer(flushTimer);
      flushTimer = null;
    }
    const events = queue.splice(0, batchLimit);
    if (droppedEventCount > 0) {
      events.unshift({
        timestamp: now(),
        source: "content-script",
        category: "diagnostics",
        event: "client-buffer-overflow",
        level: "warning",
        context: {
          eventCount: droppedEventCount,
          contentScriptInstanceId,
          pageKind,
          topFrame
        }
      });
      droppedEventCount = 0;
    }
    flushPromise = Promise.resolve(sendMessage({
      type: "OWH_RECORD_RUNTIME_DIAGNOSTIC_EVENTS",
      events
    }))
      .then((response) => ({
        ok: response?.ok === true,
        accepted: Number(response?.accepted ?? 0)
      }))
      .catch(() => ({ ok: false, accepted: 0 }))
      .finally(() => {
        flushPromise = null;
        if (queue.length > 0) {
          scheduleFlush();
        }
      });
    return flushPromise;
  }

  function installGlobalErrorBoundaries(windowObject = globalThis.window) {
    if (!available || !windowObject?.addEventListener) {
      return () => {};
    }
    const onError = (event) => {
      recordError("runtime", "window-error", event?.error ?? event);
    };
    const onUnhandledRejection = (event) => {
      recordError("runtime", "unhandled-rejection", event?.reason);
    };
    const onPageHide = () => {
      void flush();
    };
    windowObject.addEventListener("error", onError);
    windowObject.addEventListener("unhandledrejection", onUnhandledRejection);
    windowObject.addEventListener("pagehide", onPageHide);
    return () => {
      windowObject.removeEventListener("error", onError);
      windowObject.removeEventListener("unhandledrejection", onUnhandledRejection);
      windowObject.removeEventListener("pagehide", onPageHide);
    };
  }

  return Object.freeze({
    get available() {
      return available;
    },
    get enabled() {
      return enabled;
    },
    get pendingEventCount() {
      return queue.length;
    },
    flush,
    installGlobalErrorBoundaries,
    record,
    recordActivitySnapshot,
    recordConfiguration,
    recordError,
    recordLookupTimeline,
    setEnabled
  });
}

function diagnosticPageKind(locationObject) {
  const hostname = String(locationObject?.hostname ?? "");
  if (hostname === "www.youtube.com") {
    return "youtube";
  }
  if (hostname === "127.0.0.1" || hostname === "localhost") {
    return "local-fixture";
  }
  return "web";
}

function errorName(error) {
  if (error && typeof error === "object" && typeof error.name === "string" && error.name) {
    return error.name;
  }
  return "unknown-error";
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
