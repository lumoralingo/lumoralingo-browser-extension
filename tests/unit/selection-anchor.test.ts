import { describe, expect, test } from "vitest";
import {
  captureClientRectAnchor,
  resolveClientRectAnchor
} from "../../apps/extension/src/content/interaction/selection-anchor.js";

function rect(left: number, top: number, width = 80, height = 24) {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height
  };
}

describe("selection client-rect anchors", () => {
  test("keeps a first-line endpoint after the selection moves away from the pointer", () => {
    const initial = [rect(640, 420), rect(120, 452, 240)];
    const anchor = captureClientRectAnchor(initial, { x: 700, y: 432 });
    const shifted = [rect(640, 340), rect(120, 372, 240)];

    expect(anchor).toEqual({ edge: "start", offset: 0 });
    expect(resolveClientRectAnchor(shifted, anchor)).toBe(shifted[0]);
  });

  test("keeps a last-line endpoint after the selection moves away from the pointer", () => {
    const initial = [rect(640, 420), rect(120, 452, 240)];
    const anchor = captureClientRectAnchor(initial, { x: 180, y: 464 });
    const shifted = [rect(640, 340), rect(120, 372, 240)];

    expect(anchor).toEqual({ edge: "end", offset: 0 });
    expect(resolveClientRectAnchor(shifted, anchor)).toBe(shifted[1]);
  });

  test("falls back to the requested edge when no pointer rect is available", () => {
    const rects = [rect(10, 10), rect(10, 42), rect(10, 74)];

    expect(resolveClientRectAnchor(rects, captureClientRectAnchor(rects, null))).toBe(rects[2]);
    expect(resolveClientRectAnchor(
      rects,
      captureClientRectAnchor(rects, null, "start")
    )).toBe(rects[0]);
  });

  test("preserves an interior rect's nearest-edge offset across geometry refreshes", () => {
    const initial = [rect(10, 10), rect(10, 42), rect(10, 74), rect(10, 106)];
    const anchor = captureClientRectAnchor(initial, { x: 40, y: 54 });
    const reflowed = [rect(10, 10), rect(10, 42), rect(10, 74), rect(10, 106), rect(10, 138)];

    expect(anchor).toEqual({ edge: "start", offset: 1 });
    expect(resolveClientRectAnchor(reflowed, anchor)).toBe(reflowed[1]);
  });
});
