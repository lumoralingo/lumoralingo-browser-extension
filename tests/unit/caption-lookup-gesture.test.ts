import { describe, expect, test } from "vitest";
import {
  captionLookupActivationTolerance,
  captionLookupPointerupRejection
} from "../../apps/extension/src/content/captions/caption-lookup-gesture.js";

describe("caption lookup gesture", () => {
  const accepted = {
    isTrusted: true,
    button: 0,
    pointerType: "mouse",
    movementDistance: 0,
    insideFrozenRect: true,
    mediaCurrent: true
  };

  test("mouse activation depends on release bounds rather than accumulated movement", () => {
    expect(captionLookupPointerupRejection({
      ...accepted,
      movementDistance: 40
    })).toBeNull();
    expect(captionLookupPointerupRejection({
      ...accepted,
      movementDistance: 2,
      insideFrozenRect: false
    })).toBe("pointerup-outside-activation-rect");
  });

  test("touch and pen use a wider tap slop and explicit cancellation reason", () => {
    expect(captionLookupActivationTolerance("mouse")).toBe(8);
    expect(captionLookupActivationTolerance("touch")).toBe(24);
    expect(captionLookupPointerupRejection({
      ...accepted,
      pointerType: "touch",
      movementDistance: 20
    })).toBeNull();
    expect(captionLookupPointerupRejection({
      ...accepted,
      pointerType: "pen",
      movementDistance: 25
    })).toBe("pointerup-touch-slop-exceeded");
  });

  test("rejects untrusted, non-primary-button and stale-media releases distinctly", () => {
    expect(captionLookupPointerupRejection({ ...accepted, isTrusted: false }))
      .toBe("pointerup-untrusted");
    expect(captionLookupPointerupRejection({ ...accepted, button: 2 }))
      .toBe("pointerup-non-primary-button");
    expect(captionLookupPointerupRejection({ ...accepted, mediaCurrent: false }))
      .toBe("pointerup-media-key-changed");
  });
});
