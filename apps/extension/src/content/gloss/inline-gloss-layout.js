// Labels share the free space below a text line, not the word's inline advance.
// Keep each label in its anchor's slot so a shifted meaning cannot appear to
// belong to a neighboring highlighted word. Crowded slots use CSS ellipsis;
// the active label may cover its neighbors without changing their slots.
export function layoutInlineGlossRow(items, left, right, gap = 6) {
  const ordered = items.map((item, index) => ({ ...item, index }))
    .sort((a, b) => a.center - b.center);
  const clamp = (value) => Math.max(left, Math.min(right, value));
  return ordered.map((item, index) => {
    const start = item.active || index === 0
      ? left
      : clamp((ordered[index - 1].center + item.center + gap) / 2);
    const end = item.active || index === ordered.length - 1
      ? right
      : clamp((item.center + ordered[index + 1].center - gap) / 2);
    const width = Math.max(0, Math.min(item.width, end - start));
    return {
      index: item.index,
      left: Math.max(start, Math.min(end - width, item.center - width / 2)),
      width,
      clipped: width < item.width
    };
  });
}

// Pointer coordinates describe the hot spot, not the bottom of the OS cursor.
// A small native-tooltip offset leaves room for a normal cursor without adding
// a second gap below the word. Page-wide annotation layout is independent.
export function layoutHoverGloss({ anchor, pointer, width, height, viewportWidth, viewportHeight, avoid }) {
  const edge = 8;
  const clampX = (x) => Math.max(edge, Math.min(viewportWidth - width - edge, x));
  const clampY = (y) => Math.max(edge, Math.min(viewportHeight - height - edge, y));
  let left = clampX(pointer ? pointer.x + 10 : anchor.left);
  let top = pointer ? pointer.y + 24 : anchor.bottom + 4;
  if (top + height > viewportHeight - edge) {
    top = (pointer ? pointer.y - 8 : anchor.top - 4) - height;
  }
  top = clampY(top);
  if (avoid && left < avoid.right && left + width > avoid.left &&
    top < avoid.bottom && top + height > avoid.top) {
    if (avoid.right + 6 + width <= viewportWidth - edge) {
      left = avoid.right + 6;
    } else if (avoid.left - width - 6 >= edge) {
      left = avoid.left - width - 6;
    } else if (avoid.bottom + 4 + height <= viewportHeight - edge) {
      top = avoid.bottom + 4;
    } else {
      top = clampY(avoid.top - height - 4);
    }
  }
  return { left: Math.round(left), top: Math.round(top) };
}
