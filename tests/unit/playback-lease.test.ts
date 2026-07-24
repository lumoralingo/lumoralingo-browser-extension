import { describe, expect, test } from "vitest";
import {
  PlaybackLeaseController,
  type HoldOwner,
  type PlaybackClock,
  type PlaybackMedia
} from "../../apps/extension/runtime-src/playback.js";

class FakeClock implements PlaybackClock {
  private time = 0;
  private nextId = 0;
  private readonly tasks = new Map<number, { readonly at: number; readonly callback: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, delayMs: number): number {
    const id = ++this.nextId;
    this.tasks.set(id, { at: this.time + delayMs, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }

  advance(milliseconds: number): void {
    const target = this.time + milliseconds;
    while (true) {
      const due = Array.from(this.tasks.entries())
        .filter(([, task]) => task.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) {
        break;
      }
      this.tasks.delete(due[0]);
      this.time = due[1].at;
      due[1].callback();
    }
    this.time = target;
  }
}

class FakeMedia implements PlaybackMedia {
  paused: boolean;
  ended = false;
  seeking = false;
  pauseCalls = 0;
  playCalls = 0;
  autoPauseEvent = true;
  autoPlayEvent = true;
  rejectPlay = false;
  settlePlayPromise = true;
  private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  constructor(paused = false) {
    this.paused = paused;
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    if (this.autoPauseEvent) {
      this.emit("pause");
    }
  }

  play(): Promise<void> {
    this.playCalls += 1;
    if (this.rejectPlay) {
      return Promise.reject(new Error("blocked"));
    }
    this.paused = false;
    if (this.autoPlayEvent) {
      this.emit("play");
    }
    return this.settlePlayPromise ? Promise.resolve() : new Promise(() => undefined);
  }

  externalPlay(): void {
    this.paused = false;
    this.emit("play");
  }

  externalPause(): void {
    this.paused = true;
    this.emit("pause");
  }

  beginSeeking(): void {
    this.seeking = true;
    this.emit("seeking");
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.get(type)?.delete(listener);
  }

  private emit(type: string): void {
    const event = { type, target: this } as unknown as Event;
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
  }
}

const provenance = Object.freeze({ sourceSessionId: "source-1", videoGeneration: 3, mediaEpoch: 7 });

function owner(interactionId = "target-1"): HoldOwner {
  return { interactionId, ...provenance };
}

function controller(media: FakeMedia, clock: FakeClock): PlaybackLeaseController {
  return new PlaybackLeaseController({ media, clock, provenance });
}

describe("PlaybackLeaseController", () => {
  test("waits for hover intent, owns its pause, and resumes after all holds leave", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    expect(lease.pointerEnter(owner(), { x: 10, y: 10 })).toBe(true);
    expect(lease.pendingTimerCount).toBe(1);
    clock.advance(149);
    expect(media.pauseCalls).toBe(0);
    expect(lease.state).toBe("ARMING");

    clock.advance(1);
    expect(media.pauseCalls).toBe(1);
    expect(lease.snapshot).toMatchObject({ state: "HELD_OWNED", owned: true });
    expect(lease.pendingTimerCount).toBe(0);

    lease.pointerLeave(owner());
    expect(lease.state).toBe("RELEASE_PENDING");
    expect(lease.pendingTimerCount).toBe(1);
    clock.advance(219);
    expect(media.playCalls).toBe(0);
    clock.advance(1);
    expect(media.playCalls).toBe(1);
    expect(lease.snapshot).toMatchObject({
      state: "IDLE",
      activeInteractionId: null,
      lastReleaseOutcome: "resumed"
    });
    expect(lease.pendingTimerCount).toBe(0);
  });

  test("continues elapsed hover intent after a caption target rebind", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.pointerEnter(owner(), { x: 10, y: 10 }, 100);
    clock.advance(49);
    expect(media.pauseCalls).toBe(0);

    clock.advance(1);
    expect(media.pauseCalls).toBe(1);
    expect(lease.state).toBe("HELD_OWNED");
  });

  test("restarts hover intent after natural pointer drift instead of getting stuck idle", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.pointerEnter(owner(), { x: 0, y: 0 });
    clock.advance(75);
    expect(lease.pointerMove({ x: 10, y: 0 })).toBe(true);

    expect(lease.state).toBe("ARMING");
    expect(lease.snapshot.holdReasons).toEqual(["highlight-pointer"]);
    clock.advance(149);
    expect(media.pauseCalls).toBe(0);
    clock.advance(1);
    expect(media.pauseCalls).toBe(1);
    expect(lease.state).toBe("HELD_OWNED");
  });

  test("never plays media that was already paused", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(true);
    const lease = controller(media, clock);

    lease.addHold("highlight-focus", owner());
    expect(lease.snapshot).toMatchObject({ state: "HELD_PASSIVE", owned: false });
    lease.removeHold("highlight-focus", owner());
    clock.advance(220);

    expect(media.pauseCalls).toBe(0);
    expect(media.playCalls).toBe(0);
    expect(lease.state).toBe("IDLE");
  });

  test("treats external play and seeking as user overrides", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.pointerEnter(owner());
    clock.advance(150);
    media.externalPlay();
    expect(lease.snapshot).toMatchObject({ state: "OVERRIDDEN", overrideReason: "external-play" });

    lease.pointerLeave(owner());
    expect(lease.state).toBe("IDLE");
    expect(media.playCalls).toBe(0);

    lease.addHold("highlight-focus", owner());
    media.beginSeeking();
    expect(lease.snapshot.overrideReason).toBe("seeking");
  });

  test("queues release until an expected pause operation reaches a terminal state", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    media.autoPauseEvent = false;
    const lease = controller(media, clock);

    lease.addHold("highlight-focus", owner());
    expect(lease.pendingOperation?.type).toBe("pause");
    lease.removeHold("highlight-focus", owner());
    clock.advance(999);
    expect(media.playCalls).toBe(0);
    clock.advance(1);

    expect(media.playCalls).toBe(1);
    expect(lease.state).toBe("IDLE");
  });

  test("keeps deferred release grace while a pause operation settles", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    media.autoPauseEvent = false;
    const lease = controller(media, clock);

    lease.addHold("highlight-focus", owner());
    lease.release("caption-mutation", false);
    clock.advance(100);
    media.externalPause();
    expect(media.playCalls).toBe(0);

    clock.advance(119);
    expect(media.playCalls).toBe(0);
    clock.advance(1);
    expect(media.playCalls).toBe(1);
    expect(lease.state).toBe("IDLE");
  });

  test("terminates an expected resume when an external pause wins the race", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    media.autoPlayEvent = false;
    const lease = controller(media, clock);

    lease.addHold("highlight-focus", owner());
    lease.removeHold("highlight-focus", owner());
    clock.advance(220);
    expect(lease.state).toBe("RESUMING");

    media.externalPause();
    expect(lease.snapshot).toMatchObject({
      state: "IDLE",
      overrideReason: "external-pause",
      lastReleaseOutcome: "paused"
    });
  });

  test("rejects foreign provenance and abandons without playing", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);
    const foreign = { ...owner(), mediaEpoch: 8 };

    expect(lease.addHold("highlight-focus", foreign)).toBe(false);
    lease.addHold("highlight-focus", owner());
    lease.abandon("route-changed");

    expect(media.pauseCalls).toBe(1);
    expect(media.playCalls).toBe(0);
    expect(lease.snapshot.lastReleaseOutcome).toBe("abandoned");
  });

  test("window blur cancels pointer intent but preserves an explicit popup-open hold", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.pointerEnter(owner());
    lease.handleWindowBlur();
    clock.advance(150);
    expect(media.pauseCalls).toBe(0);

    lease.addHold("popup-open", owner());
    lease.addHold("highlight-pointer", owner(), false);
    lease.handleWindowBlur();
    expect(lease.snapshot.holdReasons).toEqual(["popup-open"]);
    expect(lease.state).toBe("HELD_OWNED");
  });

  test("keeps lookup-operation ownership across visual hover and popup holds", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);
    const visual = owner("caption-visual");
    const operation = owner("lookup-operation-1");

    lease.addHold("toolbar-focus", visual);
    lease.addHold("lookup-operation", operation);
    expect(lease.snapshot).toMatchObject({
      state: "HELD_OWNED",
      activeInteractionId: "lookup-operation-1",
      holdReasons: ["lookup-operation"]
    });

    lease.pointerEnter(visual, { x: 10, y: 10 });
    lease.addHold("popup-pointer", visual);
    expect(lease.snapshot.activeInteractionId).toBe("lookup-operation-1");
    expect(lease.snapshot.holdReasons).toEqual([
      "highlight-pointer",
      "lookup-operation",
      "popup-pointer"
    ]);

    lease.removeHold("popup-pointer", visual);
    lease.pointerLeave(visual);
    expect(lease.snapshot.holdReasons).toEqual(["lookup-operation"]);
    lease.removeHold("lookup-operation", operation);
    clock.advance(220);
    expect(media.playCalls).toBe(1);
    expect(lease.state).toBe("IDLE");
  });

  test("does not transfer a popup-open hold to a different interaction", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);
    const first = owner("target-a");
    const next = owner("target-b");

    lease.addHold("popup-open", first);
    lease.addHold("highlight-pointer", first, false);
    expect(lease.transferInteraction(next)).toBe(true);

    expect(lease.snapshot).toMatchObject({
      state: "HELD_OWNED",
      activeInteractionId: "target-b",
      holdReasons: []
    });
    lease.addHold("highlight-pointer", next, false);
    expect(lease.snapshot.holdReasons).toEqual(["highlight-pointer"]);
  });

  test("target removal during hover intent cancels arming before 150ms", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.pointerEnter(owner());
    clock.advance(149);
    lease.release("target-removed", true);
    clock.advance(1);

    expect(media.pauseCalls).toBe(0);
    expect(lease.state).toBe("IDLE");
    expect(lease.pendingTimerCount).toBe(0);
  });

  test("detach from RELEASE_PENDING abandons without playing", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.pointerEnter(owner());
    clock.advance(150);
    lease.pointerLeave(owner());
    expect(lease.state).toBe("RELEASE_PENDING");

    lease.abandon("video-loss-pending");
    clock.advance(220);

    expect(media.playCalls).toBe(0);
    expect(lease.state).toBe("IDLE");
  });

  test("a rejected conditional resume remains paused and settles", async () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.addHold("highlight-focus", owner());
    media.rejectPlay = true;
    lease.removeHold("highlight-focus", owner());
    clock.advance(220);
    await Promise.resolve();

    expect(media.playCalls).toBe(1);
    expect(media.paused).toBe(true);
    expect(lease.state).toBe("IDLE");
    expect(lease.snapshot.lastReleaseOutcome).toBe("paused");
  });

  test("a timed-out conditional resume never retries play", () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);

    lease.addHold("highlight-focus", owner());
    media.autoPlayEvent = false;
    media.settlePlayPromise = false;
    lease.removeHold("highlight-focus", owner());
    clock.advance(220);
    expect(lease.state).toBe("RESUMING");
    clock.advance(1000);

    expect(media.playCalls).toBe(1);
    expect(lease.state).toBe("IDLE");
    expect(lease.snapshot.lastReleaseOutcome).toBe("paused");
  });

  test("a new hold during RESUMING reacquires only after resume settles", async () => {
    const clock = new FakeClock();
    const media = new FakeMedia(false);
    const lease = controller(media, clock);
    const next = owner("target-b");

    lease.addHold("highlight-focus", owner("target-a"));
    media.autoPlayEvent = false;
    lease.removeHold("highlight-focus", owner("target-a"));
    clock.advance(220);
    expect(lease.state).toBe("RESUMING");

    lease.addHold("highlight-focus", next);
    expect(media.pauseCalls).toBe(1);
    await Promise.resolve();

    expect(media.pauseCalls).toBe(2);
    expect(lease.snapshot).toMatchObject({
      state: "HELD_OWNED",
      activeInteractionId: "target-b",
      holdReasons: ["highlight-focus"]
    });
  });
});
