import { describe, expect, test, vi } from "vitest";
import {
  PlaybackTimeAccumulator,
  YoutubePlaybackActivityTracker
} from "../../apps/extension/runtime-src/activity.js";
import type { YouTubeLocator } from "../../packages/text-source-adapters/src/index.js";

describe("PlaybackTimeAccumulator", () => {
  test("keeps sub-second remainder and never rounds transitions upward", async () => {
    let now = 0;
    const deltas: Array<{ localDate: string; activeSecondsDelta: number; sessionVersion: string }> = [];
    const accumulator = new PlaybackTimeAccumulator({
      now: () => now,
      localDate: () => "2026-07-25",
      dispatch: async (delta) => deltas.push(delta)
    });
    accumulator.setScope(enabledScope());

    accumulator.setCountable(true);
    now = 500;
    accumulator.setCountable(false);
    accumulator.setCountable(true);
    now = 1_000;
    accumulator.setCountable(false);
    await accumulator.whenIdle();

    expect(deltas).toEqual([{
      localDate: "2026-07-25",
      activeSecondsDelta: 1,
      sessionVersion: "session-v1"
    }]);
    expect(accumulator.snapshot.pendingMilliseconds).toBe(0);
  });

  test("drops a single observation gap above 90 seconds", async () => {
    let now = 0;
    const seconds: number[] = [];
    const accumulator = new PlaybackTimeAccumulator({
      now: () => now,
      localDate: () => "2026-07-25",
      dispatch: async (delta) => seconds.push(delta.activeSecondsDelta)
    });
    accumulator.setScope(enabledScope());
    accumulator.setCountable(true);

    now = 90_000;
    accumulator.heartbeat();
    now = 180_001;
    accumulator.heartbeat();
    now = 240_001;
    accumulator.heartbeat();
    await accumulator.whenIdle();

    expect(seconds).toEqual([90, 60]);
  });

  test("splits legitimate pending time into bounded serialized chunks", async () => {
    let now = 0;
    let inflight = 0;
    let maxInflight = 0;
    const seconds: number[] = [];
    const accumulator = new PlaybackTimeAccumulator({
      now: () => now,
      localDate: () => "2026-07-25",
      maxTrustedGapMs: 400_000,
      dispatch: async (delta) => {
        inflight += 1;
        maxInflight = Math.max(maxInflight, inflight);
        await Promise.resolve();
        seconds.push(delta.activeSecondsDelta);
        inflight -= 1;
      }
    });
    accumulator.setScope(enabledScope());
    accumulator.setCountable(true);
    now = 350_000;
    accumulator.setCountable(false);
    await accumulator.whenIdle();

    expect(seconds).toEqual([300, 50]);
    expect(maxInflight).toBe(1);
  });

  test("discards undispatched time on disable or session change", async () => {
    let now = 0;
    const dispatch = vi.fn(async () => undefined);
    const accumulator = new PlaybackTimeAccumulator({
      now: () => now,
      localDate: () => "2026-07-25",
      dispatch
    });
    accumulator.setScope(enabledScope());
    accumulator.setCountable(true);
    now = 60_000;
    accumulator.setCountable(false);
    accumulator.setScope({ enabled: false, signedIn: true, sessionVersion: "session-v1" });
    await accumulator.whenIdle();
    expect(dispatch).not.toHaveBeenCalled();

    accumulator.setScope(enabledScope());
    accumulator.setCountable(true);
    now = 120_000;
    accumulator.setCountable(false);
    accumulator.setScope({ enabled: true, signedIn: true, sessionVersion: "session-v2" });
    await accumulator.whenIdle();
    expect(dispatch).not.toHaveBeenCalled();
    expect(accumulator.snapshot.pendingMilliseconds).toBe(0);
  });

  test("attributes a rollover capture to the previous local date", async () => {
    let now = 0;
    let localDate = "2026-07-25";
    const deltas: Array<{ localDate: string; activeSecondsDelta: number }> = [];
    const accumulator = new PlaybackTimeAccumulator({
      now: () => now,
      localDate: () => localDate,
      dispatch: async (delta) => deltas.push(delta)
    });
    accumulator.setScope(enabledScope());
    accumulator.setCountable(true);

    now = 60_000;
    localDate = "2026-07-26";
    accumulator.heartbeat();
    now = 120_000;
    accumulator.heartbeat();
    await accumulator.whenIdle();

    expect(deltas).toEqual([
      { localDate: "2026-07-25", activeSecondsDelta: 60, sessionVersion: "session-v1" },
      { localDate: "2026-07-26", activeSecondsDelta: 60, sessionVersion: "session-v1" }
    ]);
  });

  test("does not retry or re-add a failed detached chunk", async () => {
    let now = 0;
    const dispatch = vi.fn(async () => {
      throw new Error("ambiguous network failure");
    });
    const accumulator = new PlaybackTimeAccumulator({
      now: () => now,
      localDate: () => "2026-07-25",
      dispatch
    });
    accumulator.setScope(enabledScope());
    accumulator.setCountable(true);
    now = 60_000;
    accumulator.heartbeat();
    await accumulator.whenIdle();
    accumulator.heartbeat();
    await accumulator.whenIdle();

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(accumulator.snapshot.pendingMilliseconds).toBe(0);
  });
});

describe("YoutubePlaybackActivityTracker", () => {
  test("publishes redacted state when a YouTube SPA route becomes countable", () => {
    const environment = trackerEnvironment();
    environment.video.paused = false;
    const snapshots: Array<Record<string, unknown>> = [];
    const tracker = new YoutubePlaybackActivityTracker({
      document: environment.document as unknown as Document,
      window: environment.window,
      locator: environment.locator,
      now: () => environment.now,
      localDate: () => "2026-07-25",
      dispatch: async () => undefined,
      onChange: (snapshot) => snapshots.push(snapshot as unknown as Record<string, unknown>)
    });

    tracker.start();
    tracker.reconcile({ routeEligible: false, player: environment.player, scope: enabledScope() });
    expect(snapshots.at(-1)).toMatchObject({
      routeEligible: false,
      scopeEligible: true,
      playerBound: false,
      videoBound: false,
      countable: false
    });

    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });
    expect(snapshots.at(-1)).toMatchObject({
      routeEligible: true,
      scopeEligible: true,
      playerBound: true,
      videoBound: true,
      observedPlaying: true,
      countable: true
    });
    expect(Object.keys(snapshots.at(-1) ?? {})).not.toContain("sessionVersion");
    tracker.dispose();
  });

  test("counts playing intervals but suspends for buffering, seeking, and ads", async () => {
    const environment = trackerEnvironment();
    const deltas: number[] = [];
    const tracker = new YoutubePlaybackActivityTracker({
      document: environment.document as unknown as Document,
      window: environment.window,
      locator: environment.locator,
      now: () => environment.now,
      localDate: () => "2026-07-25",
      dispatch: async (delta) => deltas.push(delta.activeSecondsDelta)
    });
    tracker.start();
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });

    environment.video.paused = false;
    environment.video.emit("playing");
    environment.now = 10_000;
    environment.video.emit("waiting");

    environment.video.emit("playing");
    environment.now = 20_000;
    environment.video.seeking = true;
    environment.video.emit("seeking");
    environment.video.seeking = false;
    environment.video.emit("seeked");
    environment.now = 30_000;
    environment.video.emit("pause");

    environment.video.paused = false;
    environment.video.emit("playing");
    environment.now = 40_000;
    environment.adShowing = true;
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });
    environment.adShowing = false;
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });
    environment.now = 50_000;
    environment.video.paused = true;
    environment.video.emit("pause");

    environment.video.paused = false;
    environment.video.emit("playing");
    environment.now = 60_000;
    environment.video.paused = true;
    environment.video.emit("pause");
    await tracker.accumulator.whenIdle();

    expect(deltas).toEqual([10, 10, 10, 10]);
    tracker.dispose();
  });

  test("counts a hidden document only for the exact bound PiP video", async () => {
    const environment = trackerEnvironment();
    environment.document.visibilityState = "hidden";
    environment.video.paused = false;
    const deltas: number[] = [];
    const tracker = new YoutubePlaybackActivityTracker({
      document: environment.document as unknown as Document,
      window: environment.window,
      locator: environment.locator,
      now: () => environment.now,
      localDate: () => "2026-07-25",
      dispatch: async (delta) => deltas.push(delta.activeSecondsDelta)
    });
    tracker.start();
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });

    environment.document.pictureInPictureElement = {} as Element;
    environment.document.emit("enterpictureinpicture");
    environment.now = 10_000;
    expect(deltas).toEqual([]);

    environment.document.pictureInPictureElement = environment.video as unknown as Element;
    environment.document.emit("enterpictureinpicture");
    environment.now = 20_000;
    environment.document.pictureInPictureElement = null;
    environment.document.emit("leavepictureinpicture");

    environment.document.visibilityState = "visible";
    environment.document.emit("visibilitychange");
    environment.now = 30_000;
    environment.document.visibilityState = "hidden";
    environment.document.emit("visibilitychange");
    await tracker.accumulator.whenIdle();

    expect(deltas).toEqual([10, 10]);
    tracker.dispose();
  });

  test("flushes once and rebinds when the existing runtime observes a replacement video", async () => {
    const environment = trackerEnvironment();
    environment.video.paused = false;
    const deltas: number[] = [];
    const tracker = new YoutubePlaybackActivityTracker({
      document: environment.document as unknown as Document,
      window: environment.window,
      locator: environment.locator,
      now: () => environment.now,
      localDate: () => "2026-07-25",
      dispatch: async (delta) => deltas.push(delta.activeSecondsDelta)
    });
    tracker.start();
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });

    environment.now = 10_000;
    const replacement = new FakeVideo();
    replacement.paused = false;
    environment.setCurrentVideo(replacement);
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });
    environment.video.emit("pause");
    environment.now = 20_000;
    replacement.paused = true;
    replacement.emit("pause");
    await tracker.accumulator.whenIdle();

    expect(deltas).toEqual([10, 10]);
    tracker.dispose();
  });

  test("flushes on route loss but discards on account-scope invalidation", async () => {
    const environment = trackerEnvironment();
    environment.video.paused = false;
    const dispatch = vi.fn(async () => undefined);
    const tracker = new YoutubePlaybackActivityTracker({
      document: environment.document as unknown as Document,
      window: environment.window,
      locator: environment.locator,
      now: () => environment.now,
      localDate: () => "2026-07-25",
      dispatch
    });
    tracker.start();
    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });
    environment.now = 10_000;
    tracker.reconcile({ routeEligible: false, player: environment.player, scope: enabledScope() });
    await tracker.accumulator.whenIdle();
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ activeSecondsDelta: 10 }));

    tracker.reconcile({ routeEligible: true, player: environment.player, scope: enabledScope() });
    environment.now = 20_000;
    tracker.reconcile({
      routeEligible: true,
      player: environment.player,
      scope: { enabled: true, signedIn: true, sessionVersion: "session-v2" }
    });
    await tracker.accumulator.whenIdle();
    expect(dispatch).toHaveBeenCalledTimes(1);
    tracker.dispose();
  });
});

function enabledScope() {
  return { enabled: true, signedIn: true, sessionVersion: "session-v1" };
}

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  pictureInPictureElement: Element | null = null;

  emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

class FakeVideo extends EventTarget {
  paused = true;
  ended = false;
  seeking = false;
  readyState = 4;
  isConnected = true;

  emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

function trackerEnvironment() {
  const document = new FakeDocument();
  const video = new FakeVideo();
  let currentVideo = video;
  const player = { isConnected: true } as HTMLElement;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const window = {
    MutationObserver: undefined,
    setInterval(callback: () => void) {
      const id = ++timerId;
      timers.set(id, callback);
      return id;
    },
    clearInterval(id: number) {
      timers.delete(id);
    }
  } as unknown as Window;
  let adShowing = false;
  const locator: YouTubeLocator = {
    findPrimaryPlayer: () => player,
    findPrimaryVideo: () => currentVideo as unknown as HTMLVideoElement,
    findVisibleCaptionWindows: () => [],
    findVisualLines: () => [],
    isAdShowing: () => adShowing,
    findFullscreenPortalHost: () => null
  };
  const environment = {
    document,
    window,
    player,
    video,
    locator,
    now: 0,
    setCurrentVideo(nextVideo: FakeVideo) { currentVideo = nextVideo; },
    get adShowing() { return adShowing; },
    set adShowing(value: boolean) { adShowing = value; }
  };
  return environment;
}
