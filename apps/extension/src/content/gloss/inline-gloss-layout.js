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
