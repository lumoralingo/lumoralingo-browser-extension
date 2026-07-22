import { describe, expect, test, vi } from "vitest";
import {
  CaptionGeometryScheduler,
  LightDomCaptionUiPortal,
  calibrationFromProbes,
  viewportRectToLocalQuad
} from "../../apps/extension/runtime-src/caption.js";
import type { AnimationFrameClock } from "../../apps/extension/runtime-src/scheduling.js";

function rect(left: number, top: number, right: number, bottom: number): DOMRectReadOnly {
  return {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({})
  } as DOMRectReadOnly;
}

class ProbeElement {
  readonly children: ProbeElement[] = [];
  readonly style: CSSStyleDeclaration;
  isConnected = true;

  constructor(private readonly transform: () => (x: number, y: number) => { x: number; y: number }) {
    const values: Record<string, string> = {};
    this.style = new Proxy(values, {
      get(target, property) {
        if (property === "setProperty") {
          return (name: string, value: string) => {
            target[name] = value;
          };
        }
        return target[String(property)] ?? "";
      },
      set(target, property, value) {
        target[String(property)] = String(value);
        return true;
      }
    }) as unknown as CSSStyleDeclaration;
  }

  setAttribute(): void {}

  append(...nodes: ProbeElement[]): void {
    this.children.push(...nodes);
  }

  remove(): void {
    this.isConnected = false;
  }

  getBoundingClientRect(): DOMRectReadOnly {
    const left = Number.parseFloat(this.style.left || "0");
    const top = Number.parseFloat(this.style.top || "0");
    const point = this.transform()(left, top);
    return rect(point.x, point.y, point.x + 1, point.y + 1);
  }
}

function fakeFrames(): {
  readonly clock: AnimationFrameClock;
  readonly callbacks: Map<number, FrameRequestCallback>;
  runNext(timestamp?: number): void;
} {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextHandle = 0;
  return {
    callbacks,
    clock: {
      request: (callback) => {
        callbacks.set(++nextHandle, callback);
        return nextHandle;
      },
      cancel: (handle) => {
        callbacks.delete(handle);
      }
    },
    runNext(timestamp = 0): void {
      const entry = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
      if (!entry) {
        throw new Error("No animation frame is pending");
      }
      callbacks.delete(entry[0]);
      entry[1](timestamp);
    }
  };
}

describe("caption portal geometry", () => {
  test("inverts translated and scaled calibration probes", () => {
    const calibration = calibrationFromProbes(
      { x: 10, y: 20 },
      { x: 210, y: 20 },
      { x: 10, y: 320 }
    );
    expect(calibration).toMatchObject({ a: 2, b: 0, c: 0, d: 3, axisAligned: true });

    const quad = viewportRectToLocalQuad(calibration!, rect(30, 50, 70, 110));
    expect(quad).toEqual({
      p1: { x: 10, y: 10 },
      p2: { x: 30, y: 10 },
      p3: { x: 30, y: 30 },
      p4: { x: 10, y: 30 }
    });
  });

  test("detects skew instead of silently applying axis-aligned hitboxes", () => {
    const calibration = calibrationFromProbes(
      { x: 0, y: 0 },
      { x: 100, y: 10 },
      { x: 20, y: 100 }
    );

    expect(calibration?.axisAligned).toBe(false);
  });

  test("rejects singular fullscreen calibration", () => {
    expect(
      calibrationFromProbes(
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 200, y: 0 }
      )
    ).toBeNull();
  });

  test("fullscreen portal recalibration fails closed after transform skew", () => {
    let transform = (x: number, y: number) => ({ x, y });
    const host = new ProbeElement(() => transform);
    const player = {} as HTMLElement;
    const document = {
      fullscreenElement: {},
      createElement: () => new ProbeElement(() => transform)
    } as unknown as Document;
    const portal = new LightDomCaptionUiPortal({
      document,
      player,
      locator: {
        findFullscreenPortalHost: () => host as unknown as HTMLElement
      } as never
    });

    expect(portal.recalibrate()).toBe(true);
    transform = (x, y) => ({ x: x + y * 0.2, y: y + x * 0.1 });

    expect(portal.recalibrate()).toBe(false);
    expect(() => portal.viewportToLocal(rect(1, 1, 2, 2))).toThrow(/transform is invalid/i);
  });
});

describe("CaptionGeometryScheduler", () => {
  test("coalesces invalidations into one pending animation frame", () => {
    const frames = fakeFrames();
    let now = 100;
    const measure = vi.fn(() => ({ valid: true, measuredAt: now, rectCount: 2, positionSignature: "stable" }));
    const scheduler = new CaptionGeometryScheduler({
      frames: frames.clock,
      now: () => now,
      isPlaying: () => true,
      measure
    });

    scheduler.invalidate("caption-mutation");
    scheduler.invalidate("resize");
    expect(scheduler.pendingRafCount).toBe(1);
    expect(frames.callbacks.size).toBe(1);
    frames.runNext();

    expect(measure).toHaveBeenCalledTimes(1);
    expect(scheduler.pendingRafCount).toBe(0);
  });

  test("stops paused tracking after two stable measurements", () => {
    const frames = fakeFrames();
    let now = 100;
    const scheduler = new CaptionGeometryScheduler({
      frames: frames.clock,
      now: () => now,
      isPlaying: () => false,
      measure: () => ({ valid: true, measuredAt: now, rectCount: 1, positionSignature: "stable" })
    });

    scheduler.setTracking(true);
    frames.runNext();
    now += 34;
    frames.runNext();
    now += 34;
    frames.runNext();

    expect(frames.callbacks.size).toBe(0);
    expect(scheduler.pendingRafCount).toBe(0);
  });

  test("keeps measuring paused geometry until position is stable twice", () => {
    const frames = fakeFrames();
    let now = 100;
    const signatures = ["left:10", "left:20", "left:20", "left:20"];
    const scheduler = new CaptionGeometryScheduler({
      frames: frames.clock,
      now: () => now,
      isPlaying: () => false,
      measure: () => ({
        valid: true,
        measuredAt: now,
        rectCount: 1,
        positionSignature: signatures.shift() ?? "left:20"
      })
    });

    scheduler.setTracking(true);
    for (let index = 0; index < 3; index += 1) {
      frames.runNext();
      now += 34;
      expect(frames.callbacks.size).toBe(1);
    }
    frames.runNext();

    expect(frames.callbacks.size).toBe(0);
  });

  test("reports real measure duration and coalesced reasons", () => {
    const frames = fakeFrames();
    let now = 50;
    const onMeasure = vi.fn();
    const scheduler = new CaptionGeometryScheduler({
      frames: frames.clock,
      now: () => now,
      isPlaying: () => true,
      measure: () => {
        now += 7;
        return { valid: true, measuredAt: now, rectCount: 1, positionSignature: "left:1" };
      },
      onMeasure
    });

    scheduler.invalidate("resize");
    scheduler.invalidate("scroll");
    frames.runNext();

    expect(onMeasure).toHaveBeenCalledWith(
      expect.objectContaining({ positionSignature: "left:1" }),
      7,
      ["resize", "scroll"]
    );
  });
});
