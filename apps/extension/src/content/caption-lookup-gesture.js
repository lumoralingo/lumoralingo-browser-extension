export function captionLookupActivationTolerance(pointerType, mouseTolerance = 8, touchPenTolerance = 24) {
  return pointerType === "mouse" ? mouseTolerance : touchPenTolerance;
}

export function captionLookupPointerupRejection(input) {
  if (input.isTrusted !== true) {
    return "pointerup-untrusted";
  }
  if (input.button !== 0) {
    return "pointerup-non-primary-button";
  }
  if (
    input.pointerType !== "mouse" &&
    Number(input.movementDistance ?? 0) > Number(input.touchPenSlop ?? 24)
  ) {
    return "pointerup-touch-slop-exceeded";
  }
  if (input.insideFrozenRect !== true) {
    return "pointerup-outside-activation-rect";
  }
  if (input.mediaCurrent !== true) {
    return "pointerup-media-key-changed";
  }
  return null;
}
