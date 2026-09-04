export const QUICK_ADD_DRAG_THRESHOLD_PX = 4;

export function hasQuickAddModifier(event) {
  // Shift changes the browser's native selection anchor, so use Ctrl/Command instead.
  return Boolean(event?.ctrlKey || event?.metaKey);
}

export function quickAddPressFromEvent(event) {
  if (
    event?.isTrusted !== true ||
    event.button !== 0 ||
    !hasQuickAddModifier(event)
  ) {
    return null;
  }
  return Object.freeze({
    x: Number(event.clientX),
    y: Number(event.clientY),
    ctrlKey: event.ctrlKey === true,
    metaKey: event.metaKey === true
  });
}

export function isQuickAddDrag(press, event, thresholdPx = QUICK_ADD_DRAG_THRESHOLD_PX) {
  if (
    !press ||
    event?.isTrusted !== true ||
    event.button !== 0 ||
    !hasQuickAddModifier(event) ||
    Boolean(press.ctrlKey) !== Boolean(event.ctrlKey) ||
    Boolean(press.metaKey) !== Boolean(event.metaKey)
  ) {
    return false;
  }
  const distance = Math.hypot(
    Number(event.clientX) - Number(press.x),
    Number(event.clientY) - Number(press.y)
  );
  return Number.isFinite(distance) && distance >= Math.max(0, Number(thresholdPx) || 0);
}
