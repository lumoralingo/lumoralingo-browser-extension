import { describe, expect, test, vi } from "vitest";
import {
  createLookupTimeline,
  hashDiagnosticIdentity
} from "../../apps/extension/src/content/lookup/lookup-timeline.js";

describe("lookup timeline", () => {
  test("records build identity and bounded structured context", () => {
    const writeDiagnostics = vi.fn();
    const diagnostics = { youtubeCaptions: {} } as never;
    const timeline = createLookupTimeline({
      diagnostics,
      buildId: "test-build",
      extensionVersion: "1.2.3",
      contentScriptInstanceId: "content-1",
      eventLimit: 2,
      getContext: () => ({
        operationId: "operation-1",
        currentMediaKeyHash: "media-hash",
        playbackState: "HELD_OWNED",
        holdReasons: ["lookup-operation"],
        popupConnected: false
      }),
      writeDiagnostics
    });

    timeline.record("arm-attempt", { attemptId: "attempt-1", isTrusted: true });
    timeline.record("arm-success", { attemptId: "attempt-1" });
    timeline.record("commit", { attemptId: "attempt-1" });

    expect(timeline.state.events).toHaveLength(2);
    expect(timeline.state.events[0]).toMatchObject({
      sequence: 2,
      buildId: "test-build",
      extensionVersion: "1.2.3",
      contentScriptInstanceId: "content-1",
      event: "arm-success",
      operationId: "operation-1",
      currentMediaKeyHash: "media-hash",
      playbackState: "HELD_OWNED",
      holdReasons: ["lookup-operation"]
    });
    expect(writeDiagnostics).toHaveBeenCalledTimes(3);
  });

  test("freezes the related incident before later attempts overwrite the ring", () => {
    const diagnostics = { youtubeCaptions: {} } as never;
    const timeline = createLookupTimeline({
      diagnostics,
      buildId: "build",
      extensionVersion: "1",
      contentScriptInstanceId: "content",
      eventLimit: 4,
      incidentEventLimit: 3
    });

    timeline.record("input-pointerdown-window-capture", { attemptId: "attempt-7" });
    timeline.record("arm-rejected", { attemptId: "attempt-7", reasonCode: "snapshot-missing" });
    timeline.freezeIncident("no-visible-view", { attemptId: "attempt-7" });
    timeline.record("input-pointerdown-window-capture", { attemptId: "attempt-8" });

    const incident = timeline.state.lastLookupIncident;
    expect(incident).not.toBeNull();
    expect(incident).toMatchObject({
      reasonCode: "no-visible-view",
      attemptId: "attempt-7"
    });
    expect(incident!.events.map((event) => event.event)).toEqual([
      "input-pointerdown-window-capture",
      "arm-rejected"
    ]);
  });

  test("hashes media identities deterministically without exposing the input", () => {
    const value = "https://www.youtube.com/watch?v=private-video-id";
    const hash = hashDiagnosticIdentity(value);
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
    expect(hash).toBe(hashDiagnosticIdentity(value));
    expect(hash).not.toContain("private-video-id");
  });
});
