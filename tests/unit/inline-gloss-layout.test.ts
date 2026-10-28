import { describe, expect, test } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { layoutHoverGloss, layoutInlineGlossRow } from "../../apps/extension/src/content/gloss/inline-gloss-layout.js";

describe("inline gloss row layout", () => {
  test("lets an isolated meaning overhang its word without reserving prose width", () => {
    expect(layoutInlineGlossRow([{ center: 200, width: 180 }], 0, 500)).toEqual([
      { index: 0, left: 110, width: 180, clipped: false }
    ]);
  });

  test("keeps sparse meanings centered and complete", () => {
    expect(layoutInlineGlossRow([
      { center: 100, width: 180 }, { center: 400, width: 160 }
    ], 0, 600)).toEqual([
      { index: 0, left: 10, width: 180, clipped: false },
      { index: 1, left: 320, width: 160, clipped: false }
    ]);
  });

  test("moves edge labels inward instead of clipping them at the paragraph edge", () => {
    expect(layoutInlineGlossRow([{ center: 15, width: 150 }], 10, 210)).toEqual([
      { index: 0, left: 10, width: 150, clipped: false }
    ]);
    expect(layoutInlineGlossRow([{ center: 205, width: 150 }], 10, 210)).toEqual([
      { index: 0, left: 60, width: 150, clipped: false }
    ]);
  });

  test("shares crowded space without overlapping or moving the source anchors", () => {
    const items = [{ center: 100, width: 150 }, { center: 130, width: 150 }];
    expect(layoutInlineGlossRow(items, 0, 400)).toEqual([
      { index: 0, left: 0, width: 112, clipped: true },
      { index: 1, left: 118, width: 150, clipped: false }
    ]);
    expect(items).toEqual([{ center: 100, width: 150 }, { center: 130, width: 150 }]);
  });

  test.each([0, 1])("expands active label %s over its neighbor without moving the neighbor's slot", (activeIndex) => {
    const items = [{ center: 100, width: 150 }, { center: 130, width: 150 }];
    const resting = layoutInlineGlossRow(items, 0, 400);
    const active = layoutInlineGlossRow(items.map((item, index) => ({
      ...item, active: index === activeIndex
    })), 0, 400);
    expect(active[activeIndex]).toEqual({
      index: activeIndex,
      left: items[activeIndex].center - 75,
      width: 150,
      clipped: false
    });
    expect(active[1 - activeIndex]).toEqual(resting[1 - activeIndex]);
    expect(active[0].left + active[0].width).toBeGreaterThan(active[1].left);
  });

  test("keeps an oversized active meaning inside the paragraph with a full-text fallback", () => {
    expect(layoutInlineGlossRow([
      { center: 15, width: 180, active: true }, { center: 60, width: 60 }
    ], 10, 110)[0]).toEqual({ index: 0, left: 10, width: 100, clipped: true });
  });

  test("uses physical order rather than DOM order", () => {
    expect(layoutInlineGlossRow([
      { center: 400, width: 160 }, { center: 100, width: 180 }
    ], 0, 600).map((item: { index: number }) => item.index)).toEqual([1, 0]);
  });

  test.each([20, 80, 160, 600])("stays bounded and non-overlapping in a %spx line", (width) => {
    const items = Array.from({ length: 5 }, (_, index) => ({ center: (index + 0.5) * width / 5, width: 120 }));
    const result = layoutInlineGlossRow(items, 0, width);
    let previousRight = 0;
    for (const label of result) {
      expect(label.width).toBeGreaterThanOrEqual(0);
      expect(label.left).toBeGreaterThanOrEqual(previousRight);
      expect(label.left + label.width).toBeLessThanOrEqual(width);
      previousRight = label.left + label.width;
    }
  });
});

describe("hover gloss tooltip layout", () => {
  const input = {
    anchor: { left: 100, right: 180, top: 100, bottom: 120 },
    pointer: { x: 120, y: 110 },
    width: 140,
    height: 32,
    viewportWidth: 800,
    viewportHeight: 600,
    avoid: null
  };

  test("uses a small cursor offset, independent of the word's width", () => {
    expect(layoutHoverGloss(input)).toEqual({ left: 130, top: 134 });
    expect(layoutHoverGloss({ ...input, anchor: { ...input.anchor, right: 650 } }))
      .toEqual({ left: 130, top: 134 });
  });

  test("flips above at the bottom and clamps to the right edge", () => {
    expect(layoutHoverGloss({ ...input, pointer: { x: 795, y: 580 } }))
      .toEqual({ left: 652, top: 540 });
  });

  test("anchors below the word when there is no mouse cursor", () => {
    expect(layoutHoverGloss({ ...input, pointer: null })).toEqual({ left: 100, top: 124 });
  });

  test("avoids the existing toolbar without moving it", () => {
    const avoid = { left: 130, right: 200, top: 134, bottom: 170 };
    expect(layoutHoverGloss({ ...input, avoid })).toEqual({ left: 206, top: 134 });
    expect(avoid).toEqual({ left: 130, right: 200, top: 134, bottom: 170 });
    expect(layoutHoverGloss({ ...input, viewportWidth: 280, avoid }))
      .toEqual({ left: 130, top: 174 });
  });
});
