import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error The extension content controller is shipped as JavaScript.
import { createInteractionTargetController } from "../../apps/extension/src/content/interaction/interaction-target-controller.js";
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

afterEach(() => vi.unstubAllGlobals());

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

  test.each([
    { canonical: "improvise", selected: "improvise", modifier: "ctrlKey", wordState: "new", action: "add-learning" },
    { canonical: "take care", selected: "care", modifier: "metaKey", wordState: "learning", action: "mark-known" },
    { canonical: "improvise", selected: "improvise", modifier: "ctrlKey", wordState: "mastered", action: "mark-learning" }
  ])("clears native selection and uses $action for a $wordState term", ({ canonical, selected, modifier, wordState, action }) => {
    let selectedText = selected;
    const removeAllRanges = vi.fn(() => { selectedText = ""; });
    const range = { collapsed: false, commonAncestorContainer: {}, cloneRange: () => ({ commonAncestorContainer: {} }) };
    type MouseListener = (event: ReturnType<typeof mouseEvent>) => void;
    const listeners = new Map<string, MouseListener>();
    vi.stubGlobal("document", {
      addEventListener: (type: string, listener: MouseListener) => listeners.set(type, listener)
    });
    class FakeElement {}
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("window", {
      clearTimeout: vi.fn(),
      getSelection: () => ({
        rangeCount: selectedText ? 1 : 0,
        toString: () => selectedText,
        getRangeAt: () => range,
        removeAllRanges
      })
    });
    const quickAddLearning = vi.fn();
    const actionPolicy = () => ({ allowMarkLearning: wordState === "mastered" });
    const highlighted = wordState === "learning" ? { canonical, getActionPolicy: actionPolicy } : null;
    createInteractionTargetController({
      state: { interactionIndex: 0 },
      captionLookup: {}, captionInteraction: {}, trustedOperationAuthority: {},
      highlighter: { shouldSkipNode: () => false, legacyScanDecision: () => ({}) },
      textSourceRuntime: { targets: { resolvePath: () => highlighted } },
      wordbook: { containsCanonical: () => wordState === "learning", actionPolicy },
      actions: {
        closeLookupTrigger: vi.fn(), showLookupTrigger: vi.fn(), quickAddLearning,
        isFinitePoint: () => true, isLookupSelectionText: Boolean, isSingleToken: () => true,
        normalize: (value: string) => value, normalizeSelectedText: (value: string) => value,
        rectForSelectionRange: () => ({}), textContextForSelection: () => ""
      }
    }).installDoubleClickLookup();
    const dblclick = listeners.get("dblclick")!;
    const preventDefault = vi.fn();
    dblclick(mouseEvent({ preventDefault }));
    dblclick(mouseEvent({ ctrlKey: true, isTrusted: false, preventDefault }));
    expect(removeAllRanges).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(quickAddLearning).not.toHaveBeenCalled();

    const shortcut = mouseEvent({ [modifier]: true, preventDefault });
    dblclick(shortcut);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(removeAllRanges).toHaveBeenCalledOnce();
    expect(removeAllRanges).toHaveBeenCalledBefore(quickAddLearning);
    expect(quickAddLearning).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ canonical }), shortcut, { x: 10, y: 20 }, action
    );
  });
});
