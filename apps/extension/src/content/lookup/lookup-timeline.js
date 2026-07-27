const DEFAULT_EVENT_LIMIT = 256;
const DEFAULT_INCIDENT_EVENT_LIMIT = 96;

export function hashDiagnosticIdentity(value) {
  const input = String(value ?? "");
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function createLookupTimeline(options) {
  const eventLimit = positiveInteger(options.eventLimit, DEFAULT_EVENT_LIMIT);
  const incidentEventLimit = positiveInteger(options.incidentEventLimit, DEFAULT_INCIDENT_EVENT_LIMIT);
  const state = options.diagnostics.youtubeCaptions.lookupTimeline ??= {
    schemaVersion: 1,
    buildId: String(options.buildId ?? "unknown"),
    extensionVersion: String(options.extensionVersion ?? "unknown"),
    contentScriptInstanceId: String(options.contentScriptInstanceId ?? "unknown"),
    lastSequence: 0,
    events: [],
    lastLookupIncident: null
  };
  state.schemaVersion = 1;
  state.buildId = String(options.buildId ?? state.buildId ?? "unknown");
  state.extensionVersion = String(options.extensionVersion ?? state.extensionVersion ?? "unknown");
  state.contentScriptInstanceId = String(
    options.contentScriptInstanceId ?? state.contentScriptInstanceId ?? "unknown"
  );
  let sequence = Number(state.lastSequence ?? 0);

  function record(event, detail = {}) {
    const context = options.getContext?.() ?? {};
    const entry = {
      sequence: ++sequence,
      performanceNow: now(),
      buildId: state.buildId,
      extensionVersion: state.extensionVersion,
      contentScriptInstanceId: state.contentScriptInstanceId,
      event: String(event),
      reasonCode: nullableString(detail.reasonCode ?? detail.reason),
      invalidationClass: nullableString(detail.invalidationClass),
      attemptId: nullableString(detail.attemptId ?? context.attemptId),
      operationId: nullableString(detail.operationId ?? context.operationId),
      requestId: nullableString(detail.requestId ?? context.requestId),
      viewId: nullableString(detail.viewId ?? context.viewId),
      selectionId: nullableString(detail.selectionId),
      buttonId: nullableString(detail.buttonId),
      pointerId: finiteNumberOrNull(detail.pointerId),
      pointerType: nullableString(detail.pointerType),
      button: finiteNumberOrNull(detail.button),
      isPrimary: booleanOrNull(detail.isPrimary),
      isTrusted: booleanOrNull(detail.isTrusted),
      movementDistance: finiteNumberOrNull(detail.movementDistance),
      insideFrozenRect: booleanOrNull(detail.insideFrozenRect),
      snapshotAvailable: booleanOrNull(detail.snapshotAvailable),
      targetConnected: booleanOrNull(detail.targetConnected),
      operationMediaKeyHash: nullableString(
        detail.operationMediaKeyHash ?? context.operationMediaKeyHash
      ),
      currentMediaKeyHash: nullableString(
        detail.currentMediaKeyHash ?? context.currentMediaKeyHash
      ),
      pageGeneration: finiteNumberOrNull(context.pageGeneration),
      playerGeneration: finiteNumberOrNull(context.playerGeneration),
      videoGeneration: finiteNumberOrNull(context.videoGeneration),
      mediaEpoch: finiteNumberOrNull(context.mediaEpoch),
      sourceGeneration: finiteNumberOrNull(context.sourceGeneration),
      portalId: nullableString(context.portalId),
      portalConnected: booleanOrNull(context.portalConnected),
      popupConnected: booleanOrNull(context.popupConnected),
      toolbarConnected: booleanOrNull(context.toolbarConnected),
      intentState: nullableString(detail.intentState ?? context.intentState),
      requestState: nullableString(detail.requestState ?? context.requestState),
      viewState: nullableString(detail.viewState ?? context.viewState),
      visualState: nullableString(detail.visualState ?? context.visualState),
      playbackIntentState: nullableString(
        detail.playbackIntentState ?? context.playbackIntentState
      ),
      playbackState: nullableString(context.playbackState),
      playbackOwned: booleanOrNull(context.playbackOwned),
      holdReasons: arrayOfStrings(context.holdReasons),
      videoPaused: booleanOrNull(context.videoPaused)
    };
    state.lastSequence = sequence;
    state.events.push(entry);
    if (state.events.length > eventLimit) {
      state.events.splice(0, state.events.length - eventLimit);
    }
    options.onRecord?.(entry);
    options.writeDiagnostics?.();
    return entry;
  }

  function freezeIncident(reasonCode, identity = {}) {
    const attemptId = nullableString(identity.attemptId);
    const operationId = nullableString(identity.operationId);
    const requestId = nullableString(identity.requestId);
    const related = state.events.filter((event) =>
      (attemptId && event.attemptId === attemptId) ||
      (operationId && event.operationId === operationId) ||
      (requestId && event.requestId === requestId)
    );
    const source = related.length > 0 ? related : state.events;
    state.lastLookupIncident = {
      reasonCode: String(reasonCode),
      frozenAtSequence: sequence,
      attemptId,
      operationId,
      requestId,
      events: source.slice(-incidentEventLimit).map((event) => ({ ...event }))
    };
    options.onIncident?.(state.lastLookupIncident);
    options.writeDiagnostics?.();
  }

  return Object.freeze({
    get state() {
      return state;
    },
    freezeIncident,
    record
  });
}

function now() {
  try {
    return performance.now();
  } catch {
    return Date.now();
  }
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function nullableString(value) {
  return value === undefined || value === null || value === "" ? null : String(value);
}

function finiteNumberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function booleanOrNull(value) {
  return typeof value === "boolean" ? value : null;
}

function arrayOfStrings(value) {
  return Array.isArray(value) ? value.map(String) : [];
}
