export interface CaptionTextSpan {
  readonly rawText: string;
  readonly start: number;
  readonly end: number;
}

export type CaptionSpanContinuationKind =
  | "same-unit"
  | "unit-appended"
  | "unit-truncated"
  | "same-line"
  | "line-rollup"
  | "unit-rollup";

export function captionSpanContinuationKind(
  previous: CaptionTextSpan,
  current: CaptionTextSpan
): CaptionSpanContinuationKind | null;
