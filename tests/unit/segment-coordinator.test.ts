import { describe, expect, test, vi } from "vitest";
import {
  buildHighlightMatcher,
  findTextMatches
} from "../../packages/core-highlighter/src/index.js";
import {
  SegmentCoordinatorImpl
} from "../../apps/extension/runtime-src/caption.js";
import {
  ReconcileScheduler,
  type AnimationFrameClock
} from "../../apps/extension/runtime-src/scheduling.js";
import type {
  CaptionFrameSnapshot,
  CaptionOverlayRenderer,
  MatcherSnapshot,
  RebindResult,
  RendererUpdateResult,
  SourceSessionToken,
  UnitMatches
} from "../../packages/text-source-adapters/src/index.js";

const session: SourceSessionToken = {
  sourceId: "youtube-captions",
  sourceSessionId: "source-1",
  sourceGeneration: 4
};

function frame(
  revision = 1,
  surfaceEpoch = 1,
  texts: readonly string[] = ["high quality boundary", "bridge never cross"]
): CaptionFrameSnapshot {
  const rawText = texts.join("\n");
  return {
    segmentId: "segment-1",
    revision,
    surfaceEpoch,
    frameFingerprint: `${rawText.length}:${rawText}`,
    matchUnits: [{
      snapshotUnitId: "window-0",
      windowOrdinal: 0,
      lineOrdinal: 0,
      rawText,
      runs: []
    }],
    contextText: texts.join("\n"),
    surface: {
      playerRoot: {} as HTMLElement,
      captionRoots: [],
      textNodesInOrder: []
    },
    media: {
      video: {} as HTMLVideoElement,
      videoGeneration: 1,
      mediaEpoch: 1
    }
  };
}

function matcherSnapshot(generation = 1): MatcherSnapshot {
  return {
    matcherGeneration: generation,
    wordbookRevision: generation,
    opaqueWordbookKey: "local",
    matcher: buildHighlightMatcher({
      words: [
        { id: "in-line", surface: "high quality", kind: "phrase" },
        { id: "cross-line", surface: "boundary bridge", kind: "phrase" }
      ]
    }),
    learningState: {
      wordbookSource: "local",
      masteredCanonicals: new Set(),
      policyFor: () => ({
        allowLookup: true,
        allowMarkKnown: false,
        allowMarkLearning: false,
        allowAddLearning: false,
        allowCaptionContextForLearning: false
      })
    }
  };
}

class RecordingRenderer implements CaptionOverlayRenderer {
  readonly updates: Array<{ readonly frame: CaptionFrameSnapshot; readonly matches: readonly UnitMatches[] }> = [];
  readonly clears: string[] = [];
  rebindResult: RebindResult = { rebound: true, handles: [] };
  rebindCalls = 0;
  resumeCalls = 0;
  removedInteractionIds: readonly string[] = [];

  update(nextFrame: CaptionFrameSnapshot, matches: readonly UnitMatches[]): RendererUpdateResult {
    this.updates.push({ frame: nextFrame, matches });
    return {
      handles: [],
      visualRectCount: 0,
      hitboxCount: 0,
      removedInteractionIds: this.removedInteractionIds
    };
  }

  suspendSurface(_reason?: string): void {}

  resumeSurface(): boolean {
    this.resumeCalls += 1;
    return true;
  }

  rebind(): RebindResult {
    this.rebindCalls += 1;
    return this.rebindResult;
  }

  remount(): void {}

  clear(reason: string): void {
    this.clears.push(reason);
  }

  dispose(): void {}
}

describe("SegmentCoordinator", () => {
  test("matches phrases across visual lines and rejects stale delta sequences", () => {
    const renderer = new RecordingRenderer();
    const coordinator = new SegmentCoordinatorImpl({
      session,
      core: { findTextMatches },
      renderer
    });
    coordinator.setMatcher(matcherSnapshot());
    coordinator.accept({ type: "upsert", session, sequence: 2, frame: frame() });
    coordinator.accept({ type: "reset", session, sequence: 1, reason: "route-change" });

    const matchedIds = renderer.updates[0].matches.flatMap((unit) => unit.matches.map((match) => match.wordId));
    expect(matchedIds).toEqual(["in-line", "cross-line"]);
    expect(renderer.clears).toEqual([]);
    expect(coordinator.lastAcceptedSequence).toBe(2);
  });

  test("rebinds same-revision surfaces but invalidates semantic revisions", () => {
    const renderer = new RecordingRenderer();
    const invalidations: string[] = [];
    const coordinator = new SegmentCoordinatorImpl({
      session,
      core: { findTextMatches },
      renderer,
      onInvalidate: (reason) => invalidations.push(reason)
    });
    coordinator.setMatcher(matcherSnapshot());
    coordinator.accept({ type: "upsert", session, sequence: 1, frame: frame(1, 1) });
    coordinator.accept({ type: "upsert", session, sequence: 2, frame: frame(1, 2) });
    coordinator.accept({ type: "upsert", session, sequence: 3, frame: frame(2, 3, ["changed"]) });

    expect(renderer.rebindCalls).toBe(1);
    expect(renderer.updates).toHaveLength(2);
    expect(invalidations).toContain("caption-revision-changed");
  });

  test("reactivates hitboxes after a relevant mutation reconciles to the same surface", () => {
    const renderer = new RecordingRenderer();
    const onFrame = vi.fn();
    const coordinator = new SegmentCoordinatorImpl({
      session,
      core: { findTextMatches },
      renderer,
      onFrame
    });
    coordinator.setMatcher(matcherSnapshot());
    const unchanged = frame(1, 1);

    coordinator.accept({ type: "upsert", session, sequence: 1, frame: unchanged });
    renderer.suspendSurface("caption-mutation");
    coordinator.accept({ type: "upsert", session, sequence: 2, frame: unchanged });

    expect(renderer.resumeCalls).toBe(1);
    expect(onFrame).toHaveBeenCalledTimes(2);
  });

  test("keeps handles for policy-only updates and rerenders changed match sets", () => {
    const renderer = new RecordingRenderer();
    const policyChanges = vi.fn();
    const coordinator = new SegmentCoordinatorImpl({
      session,
      core: { findTextMatches },
      renderer,
      onMatcherPolicyChange: policyChanges
    });
    coordinator.setMatcher(matcherSnapshot(1));
    coordinator.accept({ type: "upsert", session, sequence: 1, frame: frame() });
    coordinator.setMatcher(matcherSnapshot(1));
    coordinator.setMatcher(matcherSnapshot(2));

    const changed = matcherSnapshot(3);
    changed.matcher.words.set("never", {
      wordId: "new-word",
      canonical: "never",
      surface: "never",
      kind: "word"
    });
    coordinator.setMatcher(changed);

    expect(renderer.updates).toHaveLength(2);
    expect(policyChanges).toHaveBeenCalledTimes(1);
  });

  test("does not invalidate an active interaction for an unrelated matcher update", () => {
    const renderer = new RecordingRenderer();
    const invalidations = vi.fn();
    const policyChanges = vi.fn();
    const coordinator = new SegmentCoordinatorImpl({
      session,
      core: { findTextMatches },
      renderer,
      onInvalidate: invalidations,
      onMatcherPolicyChange: policyChanges,
      getActiveInteractionId: () => "active-target"
    });
    coordinator.setMatcher(matcherSnapshot(1));
    coordinator.accept({ type: "upsert", session, sequence: 1, frame: frame() });
    const unrelated = matcherSnapshot(2);
    unrelated.matcher.words.set("absent", {
      wordId: "absent-word",
      canonical: "absent",
      surface: "absent",
      kind: "word"
    });

    coordinator.setMatcher(unrelated);

    expect(renderer.updates).toHaveLength(1);
    expect(policyChanges).toHaveBeenCalledTimes(1);
    expect(invalidations).not.toHaveBeenCalled();
  });

  test("invalidates only when a matcher update removes the active target", () => {
    const renderer = new RecordingRenderer();
    const invalidations = vi.fn();
    const coordinator = new SegmentCoordinatorImpl({
      session,
      core: { findTextMatches },
      renderer,
      onInvalidate: invalidations,
      getActiveInteractionId: () => "active-target"
    });
    coordinator.setMatcher(matcherSnapshot(1));
    coordinator.accept({ type: "upsert", session, sequence: 1, frame: frame() });
    renderer.removedInteractionIds = ["active-target"];

    coordinator.setMatcher({
      ...matcherSnapshot(2),
      matcher: buildHighlightMatcher({ words: [] })
    });

    expect(invalidations).toHaveBeenCalledWith("active-matcher-target-removed");
  });

  test("restores the same frame after an unavailable fullscreen surface", () => {
    const renderer = new RecordingRenderer();
    const coordinator = new SegmentCoordinatorImpl({ session, core: { findTextMatches }, renderer });
    coordinator.setMatcher(matcherSnapshot());
    const unchanged = frame(1, 1);

    coordinator.accept({ type: "upsert", session, sequence: 1, frame: unchanged });
    coordinator.invalidateSurface("fullscreen-remount-failed");
    coordinator.accept({ type: "upsert", session, sequence: 2, frame: unchanged });

    expect(coordinator.activeFrame).toBeNull();
    expect(renderer.updates).toHaveLength(1);

    coordinator.restoreSurface();
    expect(coordinator.activeFrame).toBe(unchanged);
    expect(renderer.updates).toHaveLength(2);
  });
});

describe("ReconcileScheduler", () => {
  test("keeps one pending animation frame and executes the newest queued ticket", () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextHandle = 0;
    const frames: AnimationFrameClock = {
      request: (callback) => {
        callbacks.set(++nextHandle, callback);
        return nextHandle;
      },
      cancel: (handle) => {
        callbacks.delete(handle);
      }
    };
    const scheduler = new ReconcileScheduler(3, frames);
    const work = vi.fn();
    const first = scheduler.allocateTicket();
    const second = scheduler.allocateTicket();

    scheduler.schedule(first, work);
    scheduler.schedule(second, work);
    expect(scheduler.pendingRafCount).toBe(1);
    expect(callbacks).toHaveLength(1);
    callbacks.values().next().value!(0);

    expect(work).toHaveBeenCalledTimes(1);
    expect(work).toHaveBeenCalledWith(second);
    expect(scheduler.pendingRafCount).toBe(0);
  });
});
