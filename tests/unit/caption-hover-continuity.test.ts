import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error Extension content controllers are shipped as browser-native JS modules.
import { createCaptionInteractionController } from "../../apps/extension/src/content/captions/caption-interaction-controller.js";
import {
  PAUSE_HOVER_INTENT_MS,
  PlaybackLeaseController,
  type InteractionHoldReason,
  type PlaybackMedia
} from "../../apps/extension/runtime-src/playback.js";

class Media extends EventTarget implements PlaybackMedia {
  paused = false;
  ended = false;
  seeking = false;
  pause = vi.fn(() => {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  });
  play = vi.fn(() => {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
}

function captionHandle(interactionId: string, canonical = "resilient") {
  return {
    token: { source: "youtube-caption", interactionId },
    canonical,
    isValid: vi.fn(() => true)
  };
}

type Handle = ReturnType<typeof captionHandle>;

function setup(captionBlock = false) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("document", { hidden: false });
  vi.advanceTimersByTime(1);
  const media = new Media();
  const provenance = { sourceSessionId: "source", videoGeneration: 1, mediaEpoch: 1 };
  const owner = (interactionId: string) => ({ ...provenance, interactionId });
  const playback = new PlaybackLeaseController({ media, provenance });
  const handle = captionHandle("old-surface");
  const blockContainsPoint = vi.fn(() => true);
  const state = {
    currentCaptionFrame: {},
    currentCaptionHandles: [handle],
    pointerCaptionHandle: (captionBlock ? null : handle) as Handle | null,
    pointerCaptionBlock: captionBlock,
    captionPauseIntentStartedAt: performance.now(),
    lastTrustedPointer: { x: 40, y: 20 },
    selectedCaptionHandles: [],
    activeLookupHandle: null,
    activePopupHandle: null
  };
  const isCaptionHandle = (value: Handle | null) => value?.token.source === "youtube-caption";
  const controller = createCaptionInteractionController({
    state,
    captionLookup: {},
    captionHistory: {},
    allCaptionHoldReasons: ["highlight-pointer"],
    captionHoverIntentMs: PAUSE_HOVER_INTENT_MS,
    textSourceRuntime: {
      get snapshot() { return { playback: playback.snapshot }; },
      pointerEnterInteraction: (id: string, point: { x: number; y: number }, elapsed = 0) =>
        playback.pointerEnter(owner(id), point, elapsed),
      pointerLeaveInteraction: (id: string) => playback.pointerLeave(owner(id)),
      pointerEnterCaptionBlock: (point: { x: number; y: number }, elapsed = 0) =>
        blockContainsPoint() && playback.pointerEnter(owner("caption-block-hover"), point, elapsed),
      pointerLeaveCaptionBlock: () => playback.pointerLeave(owner("caption-block-hover")),
      releaseInteraction: (id: string, reason: InteractionHoldReason) => playback.removeHold(reason, owner(id))
    },
    actions: {
      isCaptionHandle,
      isCaptionScopedHandle: isCaptionHandle,
      isFinitePoint: (point: { x: number; y: number } | null) =>
        point && Number.isFinite(point.x) && Number.isFinite(point.y),
      captionHandleAtPoint: () => state.currentCaptionHandles.find((candidate) => candidate.isValid()) ?? null,
      syncCaptionTargetVisual() {},
      syncYouTubeRuntimeDiagnostics() {}
    }
  });
  playback.pointerEnter(owner(captionBlock ? "caption-block-hover" : handle.token.interactionId), state.lastTrustedPointer);

  const replaceSurface = (canonical = handle.canonical) => {
    // Match runtime ordering: the native DOM is already detached when its
    // observer releases the old lease and notifies the interaction controller.
    handle.isValid.mockReturnValue(false);
    playback.release("caption-mutation", false);
    controller.invalidateCaptionInteractions("caption-mutation");
    const replacement = captionHandle("new-surface", canonical);
    state.currentCaptionHandles = [replacement];
    controller.restoreCaptionHoverContinuation();
    return replacement;
  };
  return { media, playback, state, handle, controller, replaceSurface, blockContainsPoint };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("caption hover continuation across surface replacement", () => {
  test("preserves blank-block hover dwell across a surface replacement", () => {
    const app = setup(true);
    vi.advanceTimersByTime(70);
    app.replaceSurface("context");
    vi.advanceTimersByTime(29);
    expect(app.media.pause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(app.media.pause).toHaveBeenCalledTimes(1);
    expect(app.playback.snapshot.activeInteractionId).toBe("caption-block-hover");
    expect(app.state.pointerCaptionHandle).toBeNull();
  });

  test("keeps a blank-block pause across changed text without selecting a word", () => {
    const app = setup(true);
    vi.advanceTimersByTime(100);
    app.replaceSurface("context");
    vi.advanceTimersByTime(300);
    expect(app.media.paused).toBe(true);
    expect(app.media.pause).toHaveBeenCalledTimes(1);
    expect(app.media.play).not.toHaveBeenCalled();
    expect(app.state.pointerCaptionBlock).toBe(true);
    expect(app.state.pointerCaptionHandle).toBeNull();
  });

  test("releases a blank-block hover on pointer cancellation", () => {
    const app = setup(true);
    vi.advanceTimersByTime(100);
    app.controller.cancelCaptionPointerInteraction();
    vi.advanceTimersByTime(220);
    expect(app.media.play).toHaveBeenCalledTimes(1);
    expect(app.state.pointerCaptionBlock).toBe(false);
    expect(app.playback.state).toBe("IDLE");
  });

  test("does not retain a blank-block pause outside the replacement caption", () => {
    const app = setup(true);
    vi.advanceTimersByTime(100);
    app.blockContainsPoint.mockReturnValue(false);
    app.replaceSurface();
    vi.advanceTimersByTime(220);
    expect(app.media.play).toHaveBeenCalledTimes(1);
    expect(app.state.pointerCaptionBlock).toBe(false);
    expect(app.playback.state).toBe("IDLE");
  });

  test.each(["resilient", "context"])(
    "preserves elapsed intent when the detached surface rebinds to %s",
    (canonical) => {
      const app = setup();
      vi.advanceTimersByTime(70);
      app.replaceSurface(canonical);
      vi.advanceTimersByTime(29);
      expect(app.media.pause).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(app.media.pause).toHaveBeenCalledTimes(1);
      expect(app.playback.snapshot).toMatchObject({
        state: "HELD_OWNED", activeInteractionId: "new-surface"
      });
    }
  );

  test("keeps an owned pause through a same-text surface replacement without playing", () => {
    const app = setup();
    vi.advanceTimersByTime(100);
    app.replaceSurface();
    vi.advanceTimersByTime(300);
    expect(app.media.paused).toBe(true);
    expect(app.media.pause).toHaveBeenCalledTimes(1);
    expect(app.media.play).not.toHaveBeenCalled();
    expect(app.playback.snapshot.activeInteractionId).toBe("new-surface");
  });

  test("does not pin a different word when an already-held caption disappears", () => {
    const app = setup();
    vi.advanceTimersByTime(100);
    app.replaceSurface("context");
    vi.advanceTimersByTime(220);
    expect(app.media.play).toHaveBeenCalledTimes(1);
    expect(app.media.pause).toHaveBeenCalledTimes(1);
    expect(app.playback.state).toBe("IDLE");
  });

  test("does not restore stale intent after the pointer moves during the rebuild", () => {
    const app = setup();
    vi.advanceTimersByTime(70);
    app.playback.release("caption-mutation", false);
    app.controller.invalidateCaptionInteractions("caption-mutation");
    app.state.lastTrustedPointer = { x: 80, y: 20 };
    app.state.currentCaptionHandles = [captionHandle("new-surface")];
    app.controller.restoreCaptionHoverContinuation();
    vi.advanceTimersByTime(300);
    expect(app.media.pause).not.toHaveBeenCalled();
    expect(app.playback.state).toBe("IDLE");
  });
});
