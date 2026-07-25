function finitePoint(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y);
}

function pointInsideRect(point, rect) {
  return Boolean(
    finitePoint(point) &&
    rect &&
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

export function captureClientRectAnchor(rects, point, fallback = "end") {
  const list = Array.from(rects ?? []);
  if (list.length === 0) {
    return null;
  }
  const pointedIndex = finitePoint(point)
    ? list.findIndex((rect) => pointInsideRect(point, rect))
    : -1;
  const index = pointedIndex >= 0
    ? pointedIndex
    : fallback === "start"
      ? 0
      : list.length - 1;
  const distanceFromStart = index;
  const distanceFromEnd = list.length - index - 1;
  return Object.freeze(
    distanceFromStart <= distanceFromEnd
      ? { edge: "start", offset: distanceFromStart }
      : { edge: "end", offset: distanceFromEnd }
  );
}

export function resolveClientRectAnchor(rects, anchor) {
  const list = Array.from(rects ?? []);
  if (list.length === 0 || !anchor) {
    return null;
  }
  const offset = Number.isSafeInteger(anchor.offset) && anchor.offset >= 0
    ? anchor.offset
    : 0;
  const index = anchor.edge === "start"
    ? Math.min(offset, list.length - 1)
    : Math.max(0, list.length - offset - 1);
  return list[index] ?? null;
}
