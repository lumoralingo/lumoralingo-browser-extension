import { describe, expect, test } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { isTopFrame, normalizeContentValue, percentile, recordRuntimeMetric } from "../../apps/extension/src/content/state/runtime-values.js";

describe("content runtime values", () => {
  test("normalizes without the shared core fallback", () => {
    expect(normalizeContentValue(null, "  It’s   Resilient ")).toBe("it's resilient");
  });

  test("delegates normalization to the shared core when available", () => {
    const core = { normalizeSurface: (value: unknown) => `core:${String(value)}` };
    expect(normalizeContentValue(core, "Word")).toBe("core:Word");
  });

  test("computes percentiles and bounds metric samples", () => {
    expect(percentile([4, 1, 3, 2], 95)).toBe(4);
    const samples: number[] = [];
    for (let value = 0; value < 6; value += 1) {
      recordRuntimeMetric(samples, value, 3);
    }
    expect(samples).toEqual([3, 4, 5]);
  });

  test("handles inaccessible top-frame checks", () => {
    const same = {} as { top?: unknown };
    same.top = same;
    expect(isTopFrame(same)).toBe(true);
    expect(isTopFrame({ get top() { throw new Error("cross-origin"); } })).toBe(false);
  });
});
