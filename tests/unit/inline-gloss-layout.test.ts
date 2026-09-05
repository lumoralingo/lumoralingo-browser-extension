import { describe, expect, test } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { layoutInlineGlossRow } from "../../apps/extension/src/content/gloss/inline-gloss-layout.js";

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
