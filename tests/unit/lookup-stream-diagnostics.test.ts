import { describe, expect, test, vi } from "vitest";
import { handleLookupStreamPort } from "../../apps/extension/src/background/lookup/lookup-stream.js";

class Listener<T extends (...args: any[]) => void> {
  listeners: T[] = [];
  addListener = (listener: T) => {
    this.listeners.push(listener);
  };
  emit(...args: Parameters<T>) {
    for (const listener of this.listeners) listener(...args);
  }
}

function lookupMessage(type = "OWH_LOOKUP_STREAM") {
  return {
    type,
    word: "private-word",
    context: "private sentence",
    transportRequestId: "lookup-request:1",
    lookupToken: {
      popupGeneration: 1,
      target: {
        source: "legacy-dom",
        interactionId: "interaction:1",
        matchId: "match:1"
      }
    }
  };
}

describe("lookup stream diagnostics", () => {
  test("records request, provider, context, and completion boundaries without lookup payloads", async () => {
    const onMessage = new Listener<(message: any) => void>();
    const onDisconnect = new Listener<() => void>();
    const postMessage = vi.fn();
    const onEvent = vi.fn();
    const port = { onMessage, onDisconnect, postMessage };
    const lookupWord = vi.fn(async (_message: unknown, options: any) => {
      options.onLookupStart({
        dictionaryProviderIds: ["free-dictionary-api"],
        translationProviderIds: ["deepl"],
        includeContextExplanation: true
      });
      options.onProviderResult({
        category: "dictionary",
        providerId: "free-dictionary-api",
        response: { ok: true, elapsedMs: 12, result: { definitions: ["private definition"] } }
      });
      options.onContextResult({ ok: false, status: "timeout", error: "private provider error" });
      return { ok: true, cacheHit: false, result: { word: "private-word" } };
    });

    handleLookupStreamPort(port, lookupWord, { onEvent });
    onMessage.emit(lookupMessage());

    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "OWH_LOOKUP_STREAM_COMPLETE"
      }));
    });

    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
      "stream-port-connected",
      "stream-request-start",
      "lookup-plan-ready",
      "provider-result",
      "provider-context-result",
      "stream-request-complete"
    ]);
    expect(onEvent).toHaveBeenCalledWith("lookup-plan-ready", expect.objectContaining({
      transportRequestId: "lookup-request:1",
      targetSource: "legacy-dom",
      providerCount: 3
    }), "info");
    expect(onEvent).toHaveBeenCalledWith("provider-result", expect.objectContaining({
      providerCategory: "dictionary",
      providerId: "free-dictionary-api",
      ok: true,
      elapsedMs: 12
    }), "info");
    expect(onEvent).toHaveBeenCalledWith("provider-context-result", expect.objectContaining({
      providerId: "llm",
      ok: false,
      statusCode: "timeout"
    }), "warning");

    const serialized = JSON.stringify(onEvent.mock.calls);
    expect(serialized).not.toContain("private-word");
    expect(serialized).not.toContain("private sentence");
    expect(serialized).not.toContain("private definition");
    expect(serialized).not.toContain("private provider error");
  });

  test("records rejected envelopes and active cancellation", () => {
    const onMessage = new Listener<(message: any) => void>();
    const onDisconnect = new Listener<() => void>();
    const onEvent = vi.fn();
    const port = { onMessage, onDisconnect, postMessage: vi.fn() };
    const lookupWord = vi.fn(() => new Promise(() => {}));

    handleLookupStreamPort(port, lookupWord, { onEvent });
    onMessage.emit({ type: "OWH_LOOKUP_STREAM", word: "private" });
    onMessage.emit(lookupMessage());
    onMessage.emit(lookupMessage("OWH_LOOKUP_STREAM_CANCEL"));
    onDisconnect.emit();

    expect(onEvent).toHaveBeenCalledWith(
      "stream-message-rejected",
      { statusCode: "invalid-envelope" },
      "warning"
    );
    expect(onEvent).toHaveBeenCalledWith(
      "stream-request-cancel",
      expect.objectContaining({ ok: true, statusCode: "cancelled" }),
      "info"
    );
    expect(onEvent).toHaveBeenLastCalledWith(
      "stream-port-disconnected",
      { eventCount: 0, statusCode: "idle" },
      "info"
    );
  });
});
