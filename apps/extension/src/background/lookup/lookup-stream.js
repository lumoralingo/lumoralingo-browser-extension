export function handleLookupStreamPort(port, lookupWord, options = {}) {
  const requests = new Map();
  const emit = (event, context = {}, level = "info") => {
    try {
      options.onEvent?.(event, context, level);
    } catch {
      // Diagnostics must never affect lookup behavior.
    }
  };
  emit("stream-port-connected");

  port.onMessage.addListener((message) => {
    const envelope = readLookupEnvelope(message);
    if (!envelope) {
      emit("stream-message-rejected", { statusCode: "invalid-envelope" }, "warning");
      return;
    }
    if (message?.type === "OWH_LOOKUP_STREAM_CANCEL") {
      const activeRequest = requests.get(envelope.transportRequestId);
      const accepted = Boolean(
        activeRequest && lookupTokensEqual(activeRequest.envelope.lookupToken, envelope.lookupToken)
      );
      if (accepted) {
        activeRequest.controller.abort();
        requests.delete(envelope.transportRequestId);
      }
      emit("stream-request-cancel", {
        transportRequestId: envelope.transportRequestId,
        targetSource: envelope.lookupToken.target.source,
        ok: accepted,
        statusCode: accepted ? "cancelled" : "request-not-active"
      }, accepted ? "info" : "warning");
      return;
    }
    if (message?.type !== "OWH_LOOKUP_STREAM") {
      return;
    }

    requests.get(envelope.transportRequestId)?.controller.abort();
    const controller = new AbortController();
    const requestState = { controller, envelope };
    const progressReporter = createPortProgressReporter(port, envelope, controller.signal);
    requests.set(envelope.transportRequestId, requestState);
    const diagnosticContext = {
      transportRequestId: envelope.transportRequestId,
      operationId: envelope.lookupToken.target.operationId ?? null,
      targetSource: envelope.lookupToken.target.source
    };
    emit("stream-request-start", diagnosticContext);
    void lookupWord(message, {
      signal: controller.signal,
      onLookupStart(plan) {
        if (!controller.signal.aborted) {
          emit("lookup-plan-ready", {
            ...diagnosticContext,
            providerCount: lookupPlanProviderCount(plan)
          });
          safePostPortMessage(port, { type: "OWH_LOOKUP_STREAM_START", ...envelope, plan });
        }
      },
      onProviderResult(providerResult) {
        if (!controller.signal.aborted) {
          emit("provider-result", {
            ...diagnosticContext,
            providerCategory: providerResult?.category,
            providerId: providerResult?.providerId,
            ok: providerResult?.response?.ok === true,
            statusCode: providerResult?.response?.status ??
              (providerResult?.response?.ok === true ? "ok" : "provider-error"),
            elapsedMs: providerResult?.response?.elapsedMs,
            cacheHit: providerResult?.response?.cacheHit === true,
            notFound: providerResult?.response?.notFound === true
          }, providerResult?.response?.ok === true ? "info" : "warning");
          safePostPortMessage(port, {
            type: "OWH_LOOKUP_PROVIDER_RESULT",
            ...envelope,
            providerResult
          });
        }
      },
      onContextProgress: progressReporter.push,
      onContextResult(response) {
        if (!controller.signal.aborted) {
          emit("provider-context-result", {
            ...diagnosticContext,
            providerCategory: "llm",
            providerId: "llm",
            ok: response?.ok === true,
            statusCode: response?.status ?? (response?.ok === true ? "ok" : "provider-error")
          }, response?.ok === true ? "info" : "warning");
          progressReporter.flush();
          safePostPortMessage(port, { type: "OWH_LOOKUP_CONTEXT_RESULT", ...envelope, response });
        }
      }
    })
      .then((response) => {
        if (!controller.signal.aborted) {
          emit("stream-request-complete", {
            ...diagnosticContext,
            ok: response?.ok === true,
            statusCode: response?.status ?? (response?.ok === true ? "ok" : "lookup-error"),
            cacheHit: response?.cacheHit === true
          }, response?.ok === true ? "info" : "warning");
          progressReporter.flush();
          safePostPortMessage(port, { type: "OWH_LOOKUP_STREAM_COMPLETE", ...envelope, response });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          emit("stream-request-error", {
            ...diagnosticContext,
            ok: false,
            statusCode: error?.name === "AbortError" ? "timeout" : "runtime-error",
            reasonCode: error instanceof Error ? error.name : "unknown-error"
          }, "error");
          progressReporter.cancel();
          safePostPortMessage(port, {
            type: "OWH_LOOKUP_STREAM_COMPLETE",
            ...envelope,
            response: {
              ok: false,
              status: error?.name === "AbortError" ? "timeout" : "runtime-error",
              error: error instanceof Error ? error.message : String(error)
            }
          });
        }
      })
      .finally(() => {
        progressReporter.cancel();
        if (requests.get(envelope.transportRequestId) === requestState) {
          requests.delete(envelope.transportRequestId);
        }
      });
  });

  port.onDisconnect.addListener(() => {
    const activeRequestCount = requests.size;
    for (const request of requests.values()) {
      request.controller.abort();
    }
    requests.clear();
    emit("stream-port-disconnected", {
      eventCount: activeRequestCount,
      statusCode: activeRequestCount > 0 ? "active-requests-aborted" : "idle"
    }, activeRequestCount > 0 ? "warning" : "info");
  });
}

function lookupPlanProviderCount(plan) {
  const dictionaryCount = Array.isArray(plan?.dictionaryProviderIds)
    ? plan.dictionaryProviderIds.length
    : 0;
  const translationCount = Array.isArray(plan?.translationProviderIds)
    ? plan.translationProviderIds.length
    : 0;
  return dictionaryCount + translationCount + (plan?.includeContextExplanation === true ? 1 : 0);
}

function readLookupEnvelope(message) {
  if (
    typeof message?.transportRequestId !== "string" ||
    message.transportRequestId.trim().length === 0 ||
    !isValidLookupToken(message.lookupToken)
  ) {
    return null;
  }
  return Object.freeze({
    transportRequestId: message.transportRequestId,
    lookupToken: deepFreeze(message.lookupToken)
  });
}

function isValidLookupToken(value) {
  if (!isPlainRecord(value) || !isNonNegativeSafeInteger(value.popupGeneration)) {
    return false;
  }
  const target = value.target;
  if (!isPlainRecord(target) || !nonEmptyString(target.interactionId) || !nonEmptyString(target.matchId)) {
    return false;
  }
  if (target.source === "legacy-dom" || target.source === "manual-page") {
    return true;
  }
  if (target.source === "youtube-caption") {
    return (
      nonEmptyString(target.sourceSessionId) &&
      isNonNegativeSafeInteger(target.sourceGeneration) &&
      nonEmptyString(target.segmentId) &&
      isNonNegativeSafeInteger(target.segmentRevision)
    );
  }
  if (target.source === "reserved-player-selection") {
    return (
      isNonNegativeSafeInteger(target.playerGeneration) &&
      isNonNegativeSafeInteger(target.selectionSurfaceEpoch)
    );
  }
  if (target.source === "youtube-caption-operation") {
    return nonEmptyString(target.operationId) && nonEmptyString(target.mediaKeyHash);
  }
  return false;
}

function lookupTokensEqual(left, right) {
  const leftTarget = left.target;
  const rightTarget = right.target;
  if (
    left.popupGeneration !== right.popupGeneration ||
    leftTarget.source !== rightTarget.source ||
    leftTarget.interactionId !== rightTarget.interactionId ||
    leftTarget.matchId !== rightTarget.matchId
  ) {
    return false;
  }
  if (leftTarget.source === "youtube-caption") {
    return (
      leftTarget.sourceSessionId === rightTarget.sourceSessionId &&
      leftTarget.sourceGeneration === rightTarget.sourceGeneration &&
      leftTarget.segmentId === rightTarget.segmentId &&
      leftTarget.segmentRevision === rightTarget.segmentRevision
    );
  }
  if (leftTarget.source === "reserved-player-selection") {
    return (
      leftTarget.playerGeneration === rightTarget.playerGeneration &&
      leftTarget.selectionSurfaceEpoch === rightTarget.selectionSurfaceEpoch
    );
  }
  if (leftTarget.source === "youtube-caption-operation") {
    return leftTarget.operationId === rightTarget.operationId &&
      leftTarget.mediaKeyHash === rightTarget.mediaKeyHash;
  }
  return true;
}

function isNonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) {
    return value;
  }
  seen.add(value);
  for (const nested of Object.values(value)) {
    deepFreeze(nested, seen);
  }
  return Object.freeze(value);
}

function safePostPortMessage(port, message) {
  try {
    port.postMessage(message);
  } catch {
    // The page closed or navigated while the provider was still finishing.
  }
}

function createPortProgressReporter(port, envelope, signal) {
  const intervalMs = 32;
  let lastSentAt = 0;
  let pending = null;
  let timer = null;

  const send = (contextExplanation) => {
    if (signal.aborted || !contextExplanation) {
      return;
    }
    lastSentAt = performance.now();
    safePostPortMessage(port, {
      type: "OWH_LOOKUP_STREAM_PROGRESS",
      ...envelope,
      contextExplanation
    });
  };
  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const contextExplanation = pending;
    pending = null;
    send(contextExplanation);
  };
  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
  };
  const push = (contextExplanation) => {
    if (signal.aborted) {
      return;
    }
    const elapsedMs = performance.now() - lastSentAt;
    if (lastSentAt === 0 || elapsedMs >= intervalMs) {
      pending = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      send(contextExplanation);
      return;
    }
    pending = contextExplanation;
    if (timer === null) {
      timer = setTimeout(flush, Math.max(0, intervalMs - elapsedMs));
    }
  };

  signal.addEventListener("abort", cancel, { once: true });
  return { push, flush, cancel };
}
