import { afterEach, describe, expect, test, vi } from "vitest";
import { buildHighlightMatcher, findTextMatches, type WordbookEntry } from "../../packages/core-highlighter/src/index.js";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createDomHighlighter } from "../../apps/extension/src/content/highlighting/dom-highlighter.js";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createInteractionTargetController } from "../../apps/extension/src/content/interaction/interaction-target-controller.js";

class FakeElement {
  nodeType = 1;
  tagName = "SPAN";
  isConnected = true;
  lastChild = null;
  lastElementChild = null;
  previousSibling: FakeElement | null = null;
  parentNode: FakeElement | null = null;
  dataset: Record<string, string> = {};
  classList = { contains: () => Boolean(this.dataset.owhCanonical) };
  normalize = vi.fn();
  replaceWith = vi.fn(() => { this.isConnected = false; });
  constructor(public textContent = "") {}
  get parentElement() { return this.parentNode; }
  getAttribute(name: string) { return this.dataset[this.datasetKey(name)] ?? null; }
  setAttribute(name: string, value: string) { this.dataset[this.datasetKey(name)] = value; }
  hasAttribute(name: string) { return this.getAttribute(name) !== null; }
  private datasetKey(name: string) {
    return name.replace(/^data-/, "").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  }
}

const matcher = (entry: WordbookEntry | null, phrase = false) => buildHighlightMatcher({
  words: entry && !phrase ? [entry] : [],
  phrases: entry && phrase ? [entry] : []
});

function setup(text = "resilient", phrase = false) {
  const body = new FakeElement(text);
  const highlight = new FakeElement(text);
  highlight.parentNode = body;
  highlight.dataset = {
    owhCanonical: text,
    owhMatchKind: phrase ? "phrase" : "word",
    owhWord: text,
    owhWordId: "local-entry",
    owhOccurrence: "occurrence-1"
  };
  const document = {
    body,
    querySelectorAll: () => highlight.isConnected ? [highlight] : [],
    createTextNode: (value: string) => ({ textContent: value })
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("Node", { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("ShadowRoot", class {});
  const previous = matcher({ id: "local-entry", surface: text }, phrase);
  const state = { highlightingDisabled: false, highlightMatcher: previous, interactionIndex: 0 };
  const legacyHandleByElement = new WeakMap();
  const legacyHandleUnregister = new WeakMap();
  const onHighlightRemoved = vi.fn();
  const targets = createInteractionTargetController({
    state, legacyHandleByElement, legacyHandleUnregister,
    highlightClass: "owh-highlight",
    captionLookup: {}, captionInteraction: {}, highlighter: {}, trustedOperationAuthority: {},
    actions: { normalize: (value: string) => value.toLowerCase() }
  });
  const handle = targets.registerLegacyHighlightTarget(highlight);
  const unregister = vi.fn(() => handle.dispose());
  legacyHandleUnregister.set(highlight, unregister);
  const highlighter = createDomHighlighter({
    state, legacyHandleByElement, legacyHandleUnregister, onHighlightRemoved,
    core: { findTextMatches },
    highlightClass: "owh-highlight",
    skipTags: new Set(),
    expectedId: "owh-expected",
    diagnosticsId: "__owh_diagnostics__",
    scanGuard: { shouldSkip: () => ({ skip: false }) },
    normalize: (value: string) => value.toLowerCase(),
    diagnostics: { workload: { domNodesInserted: 0 }, timing: { wrapMs: 0 } },
    closeInvalidInteractionTargets: vi.fn()
  });
  return { body, highlight, handle, targets, previous, state, highlighter, unregister, onHighlightRemoved };
}

afterEach(() => vi.unstubAllGlobals());

describe("highlight reconciliation identity", () => {
  test.each([["resilient", false], ["take care", true]] as const)(
    "updates %s entry metadata without replacing its DOM or interaction",
    async (text, phrase) => {
      const app = setup(text, phrase);
      const token = app.handle.token;
      app.highlight.setAttribute("data-owh-inline-gloss-text", "cached meaning");
      app.state.highlightMatcher = matcher({ id: "cloud-entry", surface: text }, phrase);

      const result = await app.highlighter.reconcileHighlightsForMatcherChange(app.previous);

      expect(result).toMatchObject({ preservedHighlightCount: 1, replacedHighlightCount: 0 });
      expect(app.highlight.dataset.owhWordId).toBe("cloud-entry");
      expect(app.highlight.getAttribute("data-owh-inline-gloss-text")).toBe("cached meaning");
      expect(app.highlight.replaceWith).not.toHaveBeenCalled();
      expect(app.unregister).not.toHaveBeenCalled();
      expect(app.onHighlightRemoved).not.toHaveBeenCalled();
      expect(app.targets.registerLegacyHighlightTarget(app.highlight)).toBe(app.handle);
      expect(app.handle.wordId).toBe("cloud-entry");
      expect(app.handle.token).toBe(token);
      expect(app.handle.isValid()).toBe(true);
    }
  );

  test.each(["removed", "canonical-changed", "kind-mismatch", "partial-match"])(
    "still unwraps a highlight when its match is %s",
    async (change) => {
      const app = setup(change === "canonical-changed" ? "studies" : "take care", change !== "canonical-changed");
      if (change === "kind-mismatch") {
        app.highlight.dataset.owhMatchKind = "word";
      }
      app.state.highlightMatcher = change === "removed"
        ? matcher(null)
        : matcher({
          id: "cloud-entry",
          surface: change === "partial-match" ? "take" : change === "canonical-changed" ? "study" : "take care",
          variants: change === "canonical-changed" ? ["studies"] : undefined
        }, change === "kind-mismatch");

      const result = await app.highlighter.reconcileHighlightsForMatcherChange(app.previous);

      expect(result).toMatchObject({ preservedHighlightCount: 0, replacedHighlightCount: 1 });
      expect(app.highlight.replaceWith).toHaveBeenCalledOnce();
      expect(app.unregister).toHaveBeenCalledOnce();
      expect(app.onHighlightRemoved).toHaveBeenCalledOnce();
      expect(app.onHighlightRemoved.mock.calls[0][0]).toBe(app.highlight);
      expect(app.handle.isValid()).toBe(false);
    }
  );

  test("still unwraps a preserved word when a new longer phrase overlaps it", async () => {
    const app = setup("care");
    app.body.textContent = "take care";
    app.highlight.previousSibling = new FakeElement("take ");
    app.state.highlightMatcher = buildHighlightMatcher({
      words: [{ id: "cloud-entry", surface: "care" }],
      phrases: [{ id: "phrase-entry", surface: "take care" }]
    });

    const result = await app.highlighter.reconcileHighlightsForMatcherChange(app.previous);

    expect(result).toMatchObject({ preservedHighlightCount: 0, replacedHighlightCount: 1 });
    expect(app.highlight.replaceWith).toHaveBeenCalledOnce();
    expect(app.unregister).toHaveBeenCalledOnce();
  });
});
