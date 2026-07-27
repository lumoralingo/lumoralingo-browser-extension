import { describe, expect, test, vi } from "vitest";
import { createRuntimeDiagnosticClient } from "../../apps/extension/src/content/state/runtime-diagnostic-client.js";

describe("runtime diagnostic content client", () => {
  test("batches structured events in development builds", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, accepted: 2 });
    const client = createRuntimeDiagnosticClient({
      buildConfig: { mode: "dev" },
      contentScriptInstanceId: "content-instance",
      location: { hostname: "www.youtube.com" },
      topFrame: true,
      recordingEnabled: true,
      sendMessage,
      flushDelayMs: 60_000,
      now: () => Date.parse("2026-04-01T12:00:00.000Z")
    });

    client.record("runtime", "content-start");
    client.recordLookupTimeline({
      event: "transport-start",
      requestId: "request-a",
      operationId: "operation-a"
    });
    await expect(client.flush()).resolves.toEqual({ ok: true, accepted: 2 });

    expect(sendMessage).toHaveBeenCalledWith({
      type: "OWH_RECORD_RUNTIME_DIAGNOSTIC_EVENTS",
      events: [
        expect.objectContaining({
          timestamp: Date.parse("2026-04-01T12:00:00.000Z"),
          source: "content-script",
          category: "runtime",
          event: "content-start",
          context: expect.objectContaining({
            contentScriptInstanceId: "content-instance",
            pageKind: "youtube",
            topFrame: true
          })
        }),
        expect.objectContaining({
          category: "lookup",
          event: "transport-start",
          context: expect.objectContaining({ requestId: "request-a", operationId: "operation-a" })
        })
      ]
    });
    expect(client.pendingEventCount).toBe(0);
  });

  test("reports bounded client-buffer overflow without page data", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, accepted: 3 });
    const client = createRuntimeDiagnosticClient({
      buildConfig: { mode: "test" },
      contentScriptInstanceId: "content-instance",
      location: { hostname: "example.com" },
      topFrame: false,
      recordingEnabled: true,
      queueLimit: 2,
      flushDelayMs: 60_000,
      sendMessage
    });

    client.record("runtime", "one", { reasonCode: "first" });
    client.record("runtime", "two", { reasonCode: "second" });
    client.record("runtime", "three", { reasonCode: "third" });
    await client.flush();

    const message = sendMessage.mock.calls[0][0];
    expect(message.events).toHaveLength(3);
    expect(message.events[0]).toMatchObject({
      category: "diagnostics",
      event: "client-buffer-overflow",
      context: { eventCount: 1, pageKind: "web", topFrame: false }
    });
    expect(message.events.map((event: { event: string }) => event.event)).toEqual([
      "client-buffer-overflow",
      "two",
      "three"
    ]);
  });

  test("defaults off in development until Diagnose is enabled", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, accepted: 1 });
    const client = createRuntimeDiagnosticClient({
      buildConfig: { mode: "dev" },
      sendMessage,
      flushDelayMs: 60_000
    });
    client.record("runtime", "ignored-before-opt-in");
    expect(client.available).toBe(true);
    expect(client.enabled).toBe(false);
    expect(client.pendingEventCount).toBe(0);

    expect(client.setEnabled(true)).toBe(true);
    await client.flush();
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "OWH_RECORD_RUNTIME_DIAGNOSTIC_EVENTS"
    }));
  });

  test("is a no-op in production", async () => {
    const sendMessage = vi.fn();
    const client = createRuntimeDiagnosticClient({
      buildConfig: { mode: "prod" },
      sendMessage
    });
    client.record("runtime", "ignored", { pageUrl: "https://private.example" });
    expect(client.enabled).toBe(false);
    expect(client.pendingEventCount).toBe(0);
    await expect(client.flush()).resolves.toEqual({ ok: false, accepted: 0 });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
