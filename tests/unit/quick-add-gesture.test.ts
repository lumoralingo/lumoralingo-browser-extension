import { describe, expect, test } from "vitest";
import {
  hasQuickAddModifier,
  isQuickAddDrag,
  quickAddPressFromEvent
} from "../../apps/extension/src/content/interaction/quick-add-gesture.js";

function mouseEvent(overrides: Record<string, unknown> = {}) {
  return {
    isTrusted: true,
    button: 0,
    clientX: 10,
    clientY: 20,
    ctrlKey: false,
    metaKey: false,
    ...overrides
  };
}

describe("quick-add gesture", () => {
  test("accepts Ctrl and Command as the cross-platform modifier", () => {
    expect(hasQuickAddModifier(mouseEvent({ ctrlKey: true }))).toBe(true);
    expect(hasQuickAddModifier(mouseEvent({ metaKey: true }))).toBe(true);
    expect(hasQuickAddModifier(mouseEvent({ shiftKey: true }))).toBe(false);
    expect(hasQuickAddModifier(mouseEvent())).toBe(false);
  });

  test("creates a press only for trusted primary-button modifier input", () => {
    expect(quickAddPressFromEvent(mouseEvent({ ctrlKey: true }))).toMatchObject({
      x: 10,
      y: 20,
      ctrlKey: true,
      metaKey: false
    });
    expect(quickAddPressFromEvent(mouseEvent({ ctrlKey: true, isTrusted: false }))).toBeNull();
    expect(quickAddPressFromEvent(mouseEvent({ ctrlKey: true, button: 1 }))).toBeNull();
    expect(quickAddPressFromEvent(mouseEvent())).toBeNull();
  });

  test("requires a held matching modifier and enough movement for drag-add", () => {
    const press = quickAddPressFromEvent(mouseEvent({ ctrlKey: true }));

    expect(isQuickAddDrag(press, mouseEvent({ ctrlKey: true, clientX: 14, clientY: 20 }))).toBe(true);
    expect(isQuickAddDrag(press, mouseEvent({ ctrlKey: true, clientX: 13, clientY: 20 }))).toBe(false);
    expect(isQuickAddDrag(press, mouseEvent({ clientX: 20, clientY: 20 }))).toBe(false);
    expect(isQuickAddDrag(press, mouseEvent({ metaKey: true, clientX: 20, clientY: 20 }))).toBe(false);
  });
});
