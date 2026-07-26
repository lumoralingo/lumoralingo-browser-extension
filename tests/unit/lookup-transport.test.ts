import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createLookupTransport,
  targetTokensEqual
} from "../../apps/extension/src/content/lookup/lookup-transport.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lookup transport operation identity", () => {
  test("compares caption operation tokens without a target registry", () => {
    const token = {
      source: "youtube-caption-operation",
      interactionId: "operation-1",
      matchId: "lookup-operation:1",
      operationId: "operation-1",
      mediaKeyHash: "a1b2c3d4"
    };
    expect(targetTokensEqual(token, { ...token })).toBe(true);
    expect(targetTokensEqual(token, { ...token, operationId: "operation-2" })).toBe(false);
    expect(targetTokensEqual(token, { ...token, mediaKeyHash: "different" })).toBe(false);
  });

  test("reports started only after posting an operation-native request", async () => {
    const messageListeners: Array<(message: unknown) => void> = [];
    const disconnectListeners: Array<() => void> = [];
    const posted: unknown[] = [];
    const port = {
      onMessage: { addListener: (listener: (message: unknown) => void) => messageListeners.push(listener) },
      onDisconnect: { addListener: (listener: () => void) => disconnectListeners.push(listener) },
      postMessage: (message: unknown) => posted.push(message),
      disconnect: vi.fn()
    };
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        connect: () => port
      }
    });
    const events: string[] = [];
    const diagnostics = {
      youtubeCaptions: { counters: { staleLookupMessagesDropped: 0 } }
    };
    const transport = createLookupTransport({
      cancelScheduledContextProgress() {},
      diagnostics,
      getLatestPopupRequestId: () => 1,
      interactionHandleIsCurrent: () => false,
      onTransportEvent: (event: string) => events.push(event),
      writeDiagnostics() {}
    });
    const identity = operationIdentity("request-1");
    const request = transport.startLookup(
      { word: "resilient", canonical: "resilient", lookupKind: "word" },
      identity,
      () => true
    );

    expect(request.started).toBe(true);
    expect(request.requestId).toBe("request-1");
    expect(posted).toEqual([
      expect.objectContaining({
        type: "OWH_LOOKUP_STREAM",
        transportRequestId: "request-1",
        lookupToken: identity.lookupToken
      })
    ]);
    expect(events).toContain("transport-start");

    messageListeners[0]?.({
      type: "OWH_LOOKUP_STREAM_COMPLETE",
      ...identity,
      response: { ok: true, result: { word: "resilient" } }
    });
    await expect(request.response).resolves.toMatchObject({ ok: true });
  });

  test("returns a failed start without claiming request in flight when connect throws", async () => {
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        connect: () => {
          throw new Error("Extension context invalidated");
        }
      }
    });
    const events: string[] = [];
    const transport = createLookupTransport({
      cancelScheduledContextProgress() {},
      diagnostics: { youtubeCaptions: { counters: { staleLookupMessagesDropped: 0 } } },
      getLatestPopupRequestId: () => 1,
      interactionHandleIsCurrent: () => false,
      onTransportEvent: (event: string) => events.push(event),
      writeDiagnostics() {}
    });
    const request = transport.startLookup(
      { word: "resilient", canonical: "resilient", lookupKind: "word" },
      operationIdentity("request-failed"),
      () => true
    );

    expect(request.started).toBe(false);
    await expect(request.response).resolves.toMatchObject({
      ok: false,
      status: "extension-context"
    });
    expect(events).toEqual(["transport-error"]);
  });
});

function operationIdentity(requestId: string) {
  return {
    transportRequestId: requestId,
    lookupToken: {
      popupGeneration: 1,
      target: {
        source: "youtube-caption-operation",
        interactionId: "operation-1",
        matchId: "lookup-operation:1",
        operationId: "operation-1",
        mediaKeyHash: "a1b2c3d4"
      }
    }
  };
}
