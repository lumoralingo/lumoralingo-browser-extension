export function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(response);
    });
  });
}

export function lookupTokensEqual(left, right) {
  return Boolean(
    left &&
    right &&
    left.popupGeneration === right.popupGeneration &&
    targetTokensEqual(left.target, right.target)
  );
}

export function targetTokensEqual(left, right) {
  if (!left || !right ||
      left.source !== right.source ||
      left.interactionId !== right.interactionId ||
      left.matchId !== right.matchId) {
    return false;
  }
  if (left.source === "youtube-caption") {
    return left.sourceSessionId === right.sourceSessionId &&
      left.sourceGeneration === right.sourceGeneration &&
      left.segmentId === right.segmentId &&
      left.segmentRevision === right.segmentRevision;
  }
  if (left.source === "reserved-player-selection") {
    return left.playerGeneration === right.playerGeneration &&
      left.selectionSurfaceEpoch === right.selectionSurfaceEpoch;
  }
  if (left.source === "youtube-caption-operation") {
    return left.operationId === right.operationId &&
      left.mediaKeyHash === right.mediaKeyHash;
  }
  return true;
}

export function createLookupTransport(options) {
  const {
    cancelScheduledContextProgress,
    connectLookup = () => chrome.runtime.connect({ name: "owh-lookup-stream" }),
    diagnostics,
    getLatestPopupRequestId,
    interactionHandleIsCurrent,
    writeDiagnostics
  } = options;
  let activeLookupCancel = null;
  let activeLookupIdentity = null;
  let activeFreshness = null;

  function startLookup(message, identity, freshness, onProgress) {
    cancelActiveLookup("superseded");
    activeLookupIdentity = identity;
    activeFreshness = freshness;
    let port;
    let settled = false;
    let started = false;
    let cancelRequest = () => {};

    const response = new Promise((resolve) => {
      const finish = (value, event = "transport-response") => {
        if (settled) {
          return;
        }
        settled = true;
        if (activeLookupCancel === cancel) {
          activeLookupCancel = null;
          activeFreshness = null;
        }
        try {
          port?.disconnect();
        } catch {
          // The service worker already closed the port.
        }
        options.onTransportEvent?.(event, { identity, response: value });
        resolve(value);
      };

      const cancel = (reason = "cancelled") => {
        if (settled) {
          return;
        }
        try {
          port?.postMessage({
            type: "OWH_LOOKUP_STREAM_CANCEL",
            transportRequestId: identity.transportRequestId,
            lookupToken: identity.lookupToken
          });
        } catch {
          // The page or extension context already closed the port.
        }
        finish({
          ok: false,
          status: "cancelled",
          error: "Lookup cancelled."
        }, "transport-cancel");
        options.onTransportEvent?.("transport-cancel-reason", { identity, reason });
      };
      cancelRequest = cancel;

      try {
        port = connectLookup();
        activeLookupCancel = cancel;
        port.onMessage.addListener((streamMessage) => {
          const envelope = lookupEnvelopeFromMessage(streamMessage);
          if (!lookupEnvelopeIsCurrent(envelope, identity, freshness)) {
            dropStaleLookupMessage();
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_START" && streamMessage.plan) {
            onProgress?.({ kind: "start", plan: streamMessage.plan, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_PROVIDER_RESULT" && streamMessage.providerResult) {
            onProgress?.({ kind: "provider", providerResult: streamMessage.providerResult, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_PROGRESS" && streamMessage.contextExplanation) {
            onProgress?.({ kind: "context-progress", contextExplanation: streamMessage.contextExplanation, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_CONTEXT_RESULT" && streamMessage.response) {
            onProgress?.({ kind: "context-result", response: streamMessage.response, envelope });
            return;
          }
          if (streamMessage.type === "OWH_LOOKUP_STREAM_COMPLETE") {
            finish(streamMessage.response ?? {
              ok: false,
              status: "runtime-error",
              error: "The lookup stream ended without a response."
            });
          }
        });
        port.onDisconnect.addListener(() => {
          if (settled) {
            return;
          }
          const messageText = chrome.runtime.lastError?.message ?? "The lookup stream disconnected.";
          finish({
            ok: false,
            status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
            error: messageText
          }, "transport-error");
        });
        port.postMessage({
          ...message,
          type: "OWH_LOOKUP_STREAM",
          transportRequestId: identity.transportRequestId,
          lookupToken: identity.lookupToken
        });
        started = true;
        options.onTransportEvent?.("transport-start", { identity });
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        finish({
          ok: false,
          status: messageText.includes("Extension context invalidated") ? "extension-context" : "runtime-error",
          error: messageText
        }, "transport-error");
      }
    });

    return Object.freeze({
      requestId: identity.transportRequestId,
      get started() {
        return started;
      },
      response,
      cancel: (reason) => cancelRequest(reason)
    });
  }

  function lookupMessage(message, identity, freshness, onProgress) {
    return startLookup(message, identity, freshness, onProgress).response;
  }

  function cancelActiveLookup(reason = "cancelled") {
    const cancel = activeLookupCancel;
    activeLookupCancel = null;
    activeLookupIdentity = null;
    activeFreshness = null;
    cancel?.(reason);
    cancelScheduledContextProgress();
  }

  function lookupEnvelopeFromMessage(message) {
    return {
      transportRequestId: String(message?.transportRequestId ?? ""),
      lookupToken: message?.lookupToken ?? null
    };
  }

  function lookupEnvelopeIsCurrent(envelope, expected, freshness = activeFreshness) {
    return Boolean(
      envelope?.transportRequestId &&
      envelope.transportRequestId === expected.transportRequestId &&
      lookupTokensEqual(envelope.lookupToken, expected.lookupToken) &&
      activeLookupIdentity?.transportRequestId === expected.transportRequestId &&
      lookupTokensEqual(activeLookupIdentity.lookupToken, expected.lookupToken) &&
      freshnessIsCurrent(freshness, expected)
    );
  }

  function freshnessIsCurrent(freshness, expected) {
    if (typeof freshness === "function") {
      return freshness(expected);
    }
    if (typeof freshness?.isCurrent === "function") {
      return freshness.isCurrent(expected);
    }
    const handle = freshness;
    return Boolean(
      expected.lookupToken.popupGeneration === getLatestPopupRequestId() &&
      interactionHandleIsCurrent(handle, expected.lookupToken.target)
    );
  }

  function dropStaleLookupMessage() {
    diagnostics.youtubeCaptions.counters.staleLookupMessagesDropped += 1;
    writeDiagnostics();
  }

  return Object.freeze({
    get activeIdentity() {
      return activeLookupIdentity;
    },
    cancelActiveLookup,
    dropStaleLookupMessage,
    lookupEnvelopeIsCurrent,
    lookupMessage,
    startLookup
  });
}
