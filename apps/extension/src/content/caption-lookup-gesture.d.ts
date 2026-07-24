export function captionLookupActivationTolerance(
  pointerType: string,
  mouseTolerance?: number,
  touchPenTolerance?: number
): number;

export function captionLookupPointerupRejection(input: {
  isTrusted: boolean;
  button: number;
  pointerType: string;
  movementDistance: number;
  touchPenSlop?: number;
  insideFrozenRect: boolean;
  mediaCurrent: boolean;
}): string | null;
