export interface ClientRectAnchorPoint {
  readonly x: number;
  readonly y: number;
}

export interface ClientRectAnchorRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ClientRectAnchor {
  readonly edge: "start" | "end";
  readonly offset: number;
}

export function captureClientRectAnchor<T extends ClientRectAnchorRect>(
  rects: Iterable<T> | ArrayLike<T> | null | undefined,
  point?: ClientRectAnchorPoint | null,
  fallback?: "start" | "end"
): ClientRectAnchor | null;

export function resolveClientRectAnchor<T extends ClientRectAnchorRect>(
  rects: Iterable<T> | ArrayLike<T> | null | undefined,
  anchor: ClientRectAnchor | null | undefined
): T | null;
