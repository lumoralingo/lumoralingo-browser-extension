import { describe, expect, test, vi } from "vitest";
import {
  MediaEpochController,
  type SemanticMediaTuple
} from "../../apps/extension/runtime-src/scheduling.js";
import { YouTubeVideoSession } from "../../apps/extension/runtime-src/runtime.js";

function tuple(overrides: Partial<SemanticMediaTuple> = {}): SemanticMediaTuple {
  return {
    routeKey: "https://www.youtube.com/watch?v=one",
    playerIdentity: {},
    videoIdentity: {},
    adPhase: "content",
    metadataCycle: 0,
    currentSrcHint: "blob:one",
    ...overrides
  };
}

describe("MediaEpochController", () => {
  test("coalesces raw media signals into one semantic transition", () => {
    const scheduled: Array<() => void> = [];
    const onTransition = vi.fn();
    const player = {};
    const video = {};
    const epochs = new MediaEpochController({
      schedule: (callback) => scheduled.push(callback),
      onTransition
    });

    epochs.signal({ routeKey: "route-1", playerIdentity: player });
    epochs.signal({ videoIdentity: video, currentSrcHint: "blob:one" });
    epochs.markMetadataSignal();

    expect(scheduled).toHaveLength(1);
    scheduled.shift()!();
    expect(epochs.mediaEpoch).toBe(1);
    expect(onTransition).toHaveBeenCalledTimes(1);
    expect(epochs.currentTuple).toMatchObject({
      routeKey: "route-1",
      playerIdentity: player,
      videoIdentity: video,
      metadataCycle: 1,
      currentSrcHint: "blob:one"
    });
  });

  test("does not advance for duplicate tuples and treats ad phase as an independent dimension", () => {
    const player = {};
    const video = {};
    const epochs = new MediaEpochController();
    const content = tuple({ playerIdentity: player, videoIdentity: video });

    expect(epochs.accept(content)).toMatchObject({ changed: true, mediaEpoch: 1 });
    expect(epochs.accept(content)).toMatchObject({ changed: false, mediaEpoch: 1 });
    expect(epochs.accept({ ...content, adPhase: "ad" })).toMatchObject({ changed: true, mediaEpoch: 2 });
    expect(epochs.accept({ ...content, adPhase: "content" })).toMatchObject({ changed: true, mediaEpoch: 3 });
  });

  test("distinguishes identity changes even when currentSrc is reused", () => {
    const firstVideo = {};
    const secondVideo = {};
    const epochs = new MediaEpochController();
    const first = tuple({ videoIdentity: firstVideo, currentSrcHint: "blob:shared" });
    const second = { ...first, videoIdentity: secondVideo };

    epochs.accept(first);
    const transition = epochs.accept(second);

    expect(transition).toMatchObject({ changed: true, mediaEpoch: 2 });
    expect(transition.tuple.videoIdentity).toBe(secondVideo);
  });
});

describe("YouTubeVideoSession media signals", () => {
  test("abandons the old generation immediately while coalescing one epoch transition", () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let frameHandle = 0;
    const video = {
      currentSrc: "blob:media-one",
      paused: false,
      ended: false,
      error: null
    } as unknown as HTMLVideoElement;
    const session = new YouTubeVideoSession({
      video,
      player: {} as HTMLElement,
      videoGeneration: 1,
      routeKey: "route-one",
      frames: {
        request(callback: FrameRequestCallback) {
          callbacks.set(++frameHandle, callback);
          return frameHandle;
        },
        cancel(handle: number) {
          callbacks.delete(handle);
        }
      },
      page: { document: {}, window: {} },
      onPortal() {}
    } as never);
    const internals = session as unknown as {
      mediaEpochs: MediaEpochController;
      activeMediaEpoch: number;
      suspension: "hidden";
      sourceToken: object | null;
      sourceAbort: AbortController | null;
      sourceSession: { dispose(reason: string): void } | null;
      coordinator: { dispose(): void } | null;
      renderer: { mountedNodeCount: number; dispose(): void } | null;
      playback: {
        abandon(reason: string): void;
        dispose(reason: string): void;
        readonly listenerCount: number;
        readonly activeLeaseCount: number;
      } | null;
      portal: { root: { isConnected: boolean }; dispose(): void } | null;
      handleEmptied(): void;
      handleLoadStart(): void;
      metadataCycle: number;
    };
    internals.suspension = "hidden";
    internals.mediaEpochs.accept(tuple({
      routeKey: "route-one",
      playerIdentity: {},
      videoIdentity: video,
      currentSrcHint: video.currentSrc
    }));

    const abandon = vi.fn();
    const disposePlayback = vi.fn();
    const disposeSource = vi.fn();
    const disposeCoordinator = vi.fn();
    internals.sourceToken = {};
    internals.sourceAbort = new AbortController();
    internals.sourceSession = { dispose: disposeSource };
    internals.coordinator = { dispose: disposeCoordinator };
    internals.renderer = { mountedNodeCount: 1, dispose() {} };
    internals.playback = {
      abandon,
      dispose: disposePlayback,
      listenerCount: 5,
      activeLeaseCount: 1
    };
    internals.portal = { root: { isConnected: true }, dispose() {} };

    internals.handleEmptied();
    internals.handleLoadStart();

    expect(abandon).toHaveBeenCalledTimes(1);
    expect(disposePlayback).toHaveBeenCalledTimes(1);
    expect(disposeSource).toHaveBeenCalledTimes(1);
    expect(disposeCoordinator).toHaveBeenCalledTimes(1);
    expect(internals.metadataCycle).toBe(1);
    expect(callbacks.size).toBe(1);

    const callback = callbacks.values().next().value!;
    callbacks.clear();
    callback(0);
    expect(internals.activeMediaEpoch).toBe(2);
  });
});
