import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createDomHighlighter } from "../../apps/extension/src/content/highlighting/dom-highlighter.js";

class FakeElement {
  nodeType = 1;
  tagName = "DIV";
  isConnected = true;
  isContentEditable = false;
  id = "";
  parentElement = null;
  lastChild: FakeElement | FakeText | null = null;
  lastElementChild: FakeElement | null = null;
  previousSibling: FakeElement | FakeText | null = null;
  previousElementSibling = null;
  shadowRoot: FakeShadowRoot | null = null;
  dataset = {};
  textContent = "";
  classList = { contains: () => false };
  hasAttribute = () => false;
  setAttribute() {}
  closest = () => null;
  querySelectorAll = vi.fn<(...args: unknown[]) => FakeElement[]>(() => []);
}

class FakeShadowRoot extends FakeElement {
  override nodeType = 11;
  constructor(readonly host: FakeElement) {
    super();
  }
}

class FakeText {
  nodeType = 3;
  isConnected = true;
  previousSibling: FakeElement | FakeText | null = null;
  replaceWith = vi.fn();
  constructor(public nodeValue: string, readonly parentElement = new FakeElement()) {}
  get parentNode() { return this.parentElement; }
}

function setup() {
  const document = {
    nodeType: 9,
    body: new FakeElement(),
    getElementById: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    createDocumentFragment: () => ({ append() {} }),
    createElement: () => new FakeElement(),
    createTextNode: (text: string) => new FakeText(text)
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("Node", { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("ShadowRoot", FakeShadowRoot);
  const state = {
    highlightingDisabled: false,
    diagnosticsEnabled: false,
    runtimeDiagnosticsEnabled: false,
    captionActualHighlights: [],
    vocabulary: new Map([["resilient", { canonical: "resilient", wordId: "1" }]])
  };
  const diagnostics = {
    caseId: null,
    expected: [],
    actualHighlights: [],
    correctness: { expected: 0, actual: 0, missing: [], falsePositive: [], wrongContainer: [], duplicateWrap: [] },
    errors: [],
    workload: { mutationBatches: 0, textNodesVisited: 0, charactersScanned: 0, matches: 0, domNodesInserted: 0 },
    timing: { initialScanMs: 0, wrapMs: 0, mutationScanP95Ms: 0 }
  };
  const percentile = vi.fn((values: number[]) => values.length);
  const legacyHandleByElement = new WeakMap();
  const legacyHandleUnregister = new WeakMap();
  const onHighlightRemoved = vi.fn();
  const onHighlightsChanged = vi.fn();
  const scanGuard = { shouldSkip: vi.fn((..._args: unknown[]) => ({ skip: false })) };
  const ensureShadowStyle = vi.fn();
  const highlighter = createDomHighlighter({
    state,
    diagnostics,
    percentile,
    legacyHandleByElement,
    legacyHandleUnregister,
    onHighlightRemoved,
    onHighlightsChanged,
    registerLegacyHighlightTarget: vi.fn(),
    applyHighlightStyle: vi.fn(),
    wrapChunkTextNodeCount: 100,
    expectedId: "owh-expected",
    diagnosticsId: "__owh_diagnostics__",
    highlightClass: "owh-highlight",
    skipTags: new Set(["SCRIPT", "STYLE"]),
    mutationDebounceMs: 40,
    scanGuard,
    ensureShadowStyle,
    normalize: (value: string) => value.toLowerCase(),
    nodeInsideReservedPlayer: () => false,
    getHighlightCountForCanonical: () => 0,
    logLearningEvent: () => {},
    closeInvalidInteractionTargets: () => {},
    closePopupIfTargetDetached: () => {}
  });
  return { document, state, diagnostics, percentile, highlighter, scanGuard, ensureShadowStyle, legacyHandleByElement, legacyHandleUnregister, onHighlightRemoved, onHighlightsChanged };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DOM highlighter performance invariants", () => {
  test("does not read or traverse the document for disabled diagnostics", () => {
    const { highlighter, document } = setup();
    highlighter.refreshDiagnostics();
    expect(document.getElementById).not.toHaveBeenCalled();
    expect(document.querySelectorAll).not.toHaveBeenCalled();
  });

  test.each(["diagnosticsEnabled", "runtimeDiagnosticsEnabled"] as const)(
    "still refreshes correctness when %s is enabled",
    (flag) => {
      const { highlighter, state, document, diagnostics } = setup();
      state[flag] = true;
      highlighter.refreshDiagnostics();
      expect(document.querySelectorAll).toHaveBeenCalledWith(".owh-highlight");
      expect(diagnostics.correctness.actual).toBe(0);
    }
  );

  test("supports an explicit on-demand snapshot without enabling background collection", () => {
    const { highlighter, document } = setup();
    highlighter.refreshDiagnostics({ force: true });
    expect(document.querySelectorAll).toHaveBeenCalledWith(".owh-highlight");
    document.querySelectorAll.mockClear();
    highlighter.refreshDiagnostics();
    expect(document.querySelectorAll).not.toHaveBeenCalled();
  });

  test("bounds mutation and canonical rescan samples on long-lived pages", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("scheduler", { yield: async () => {} });
    const { highlighter, document, percentile, diagnostics } = setup();
    for (let index = 0; index < 520; index += 1) {
      highlighter.requestDocumentRescan(document.body);
      await vi.advanceTimersByTimeAsync(40);
    }
    for (let index = 0; index < 20; index += 1) {
      await highlighter.rescanForCanonical("resilient");
    }
    expect(diagnostics.workload.mutationBatches).toBe(540);
    expect(percentile).toHaveBeenCalledTimes(540);
    // The percentile spy returns the sample count at call time, not a reference
    // to the subsequently mutated array. Match the other runtime metrics' cap.
    expect(Math.max(...percentile.mock.results.map((result) => result.value as number))).toBe(512);
    expect(diagnostics.timing.mutationScanP95Ms).toBe(512);
  });

  test.each(["11 votes", "resilient"])(
    "coalesces feed target discovery across many sibling updates: %s",
    async (text) => {
      vi.useFakeTimers();
      const { highlighter, document, diagnostics, onHighlightsChanged } = setup();
      let deliver: (records: unknown[]) => void = () => {};
      vi.stubGlobal("MutationObserver", class {
        constructor(callback: typeof deliver) { deliver = callback; }
        observe() {}
      });
      highlighter.installMutationObserver(document.body);
      deliver([{
        type: "childList", target: document.body, removedNodes: [],
        addedNodes: Array.from({ length: 80 }, () => new FakeText(text, document.body))
      }]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(diagnostics.workload.textNodesVisited).toBe(80);
      expect(diagnostics.workload.mutationBatches).toBe(1);
      expect(diagnostics.workload.domNodesInserted).toBe(text === "resilient" ? 80 : 0);
      // No new highlights: no whole-page rediscovery. New highlights: once per
      // batch, not once for each text node (including our own split fragments).
      expect(onHighlightsChanged).toHaveBeenCalledTimes(text === "resilient" ? 1 : 0);
    }
  );

  test("yields between small mutation roots rather than only within a large root", async () => {
    vi.useFakeTimers();
    const { highlighter, document, diagnostics, state } = setup();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(state.vocabulary, "get").mockImplementation(() => { now += 5; return undefined; });
    const yieldedAt: number[] = [];
    vi.stubGlobal("scheduler", { yield: async () => { yieldedAt.push(diagnostics.workload.textNodesVisited); } });
    let deliver: (records: unknown[]) => void = () => {};
    vi.stubGlobal("MutationObserver", class {
      constructor(callback: typeof deliver) { deliver = callback; }
      observe() {}
    });
    highlighter.installMutationObserver(document.body);
    deliver([{
      type: "childList", target: document.body, removedNodes: [],
      addedNodes: Array.from({ length: 20 }, () => new FakeText("counter", document.body))
    }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(yieldedAt.length).toBeGreaterThan(0);
    expect(yieldedAt[0]).toBeLessThan(20);
    expect(diagnostics.workload.textNodesVisited).toBe(20);
  });

  test.each(["scheduler", "timer"])(
    "yields before canonical discovery so saved feedback can render (%s)",
    async (mode) => {
      vi.useFakeTimers();
      const { highlighter, scanGuard } = setup();
      let resume: () => void = () => {};
      vi.stubGlobal("scheduler", mode === "scheduler" ? {
        yield: () => new Promise<void>((resolve) => { resume = resolve; })
      } : undefined);

      const pending = highlighter.rescanForCanonical("resilient");
      expect(scanGuard.shouldSkip).not.toHaveBeenCalled();
      if (mode === "scheduler") {
        resume();
      } else {
        await vi.runAllTimersAsync();
      }
      await pending;
      expect(scanGuard.shouldSkip).toHaveBeenCalled();
    }
  );

  test("leaves the animation-frame rendering turn before scanning a visible page", async () => {
    const { highlighter, document, scanGuard } = setup();
    const removeEventListener = vi.fn();
    Object.assign(document, { visibilityState: "visible", addEventListener: vi.fn(), removeEventListener });
    let renderFrame: FrameRequestCallback = () => {};
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => { renderFrame = callback; return 1; }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    let resume: () => void = () => {};
    const yieldTask = vi.fn(() => new Promise<void>((resolve) => { resume = resolve; }));
    vi.stubGlobal("scheduler", { yield: yieldTask });

    const pending = highlighter.rescanForCanonical("resilient");
    expect(scanGuard.shouldSkip).not.toHaveBeenCalled();
    expect(yieldTask).not.toHaveBeenCalled();
    renderFrame(0);
    await Promise.resolve();
    expect(yieldTask).toHaveBeenCalledOnce();
    expect(scanGuard.shouldSkip).not.toHaveBeenCalled();
    resume();
    await pending;
    expect(scanGuard.shouldSkip).toHaveBeenCalled();
    expect(removeEventListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });

  test("does not strand a canonical rescan if the page is hidden before its frame", async () => {
    const { highlighter, document } = setup();
    let hidePage = () => {};
    const pageState = Object.assign(document, {
      visibilityState: "visible",
      addEventListener: vi.fn((_event: string, callback: () => void) => { hidePage = callback; }),
      removeEventListener: vi.fn()
    });
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 7));
    const cancelFrame = vi.fn();
    vi.stubGlobal("cancelAnimationFrame", cancelFrame);
    vi.stubGlobal("scheduler", { yield: async () => {} });

    const pending = highlighter.rescanForCanonical("resilient");
    pageState.visibilityState = "hidden";
    hidePage();
    await pending;

    expect(cancelFrame).toHaveBeenCalledWith(7);
    expect(pageState.removeEventListener).toHaveBeenCalledWith("visibilitychange", hidePage);
  });

  test("yields during discovery even for an element-only page with nothing to wrap", async () => {
    const { highlighter, document, scanGuard } = setup();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let visited = 0;
    scanGuard.shouldSkip.mockImplementation(() => { now += 1; visited += 1; return { skip: false }; });
    const yieldedAt: number[] = [];
    vi.stubGlobal("scheduler", { yield: async () => { yieldedAt.push(visited); } });
    const children = Array.from({ length: 80 }, () => new FakeElement());
    for (let index = 1; index < children.length; index += 1) {
      children[index].previousSibling = children[index - 1];
    }
    document.body.lastChild = children.at(-1)!;

    await highlighter.scanRoot(document.body, "initial");

    expect(yieldedAt.length).toBeGreaterThan(0);
    expect(yieldedAt[0]).toBeLessThan(children.length);
    expect(visited).toBeGreaterThanOrEqual(children.length);
  });

  test("bounds wide sibling discovery and preserves text order", async () => {
    const { highlighter, document } = setup();
    let now = 0;
    let enumerated = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const yieldedAt: number[] = [];
    vi.stubGlobal("scheduler", { yield: async () => { yieldedAt.push(enumerated); } });
    const children = Array.from({ length: 80 }, (_, index) => new FakeText(`word ${index}`, document.body));
    for (const [index, child] of children.entries()) {
      Object.defineProperty(child, "previousSibling", { get: () => {
        now += 2;
        enumerated += 1;
        return children[index - 1] ?? null;
      } });
    }
    document.body.lastChild = children.at(-1)!;

    const collected = await highlighter.collectTextNodes(document.body);

    expect(yieldedAt.length).toBeGreaterThan(0);
    expect(yieldedAt[0]).toBeLessThan(children.length);
    expect(collected).toEqual(children);
  });

  test("keeps open-shadow discovery and skip zones intact across yields", async () => {
    const { highlighter, document, scanGuard, ensureShadowStyle } = setup();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    scanGuard.shouldSkip.mockImplementation(() => { now += 4; return { skip: false }; });
    const yieldTask = vi.fn(async () => {});
    vi.stubGlobal("scheduler", { yield: yieldTask });
    const host = new FakeElement();
    host.shadowRoot = new FakeShadowRoot(host);
    const lightText = new FakeText("light", host);
    const shadowText = new FakeText("shadow", host.shadowRoot);
    host.lastChild = lightText;
    host.shadowRoot.lastChild = shadowText;
    const skipped = new FakeElement();
    skipped.tagName = "SCRIPT";
    skipped.lastChild = new FakeText("never scan", skipped);
    skipped.previousSibling = host;
    document.body.lastChild = skipped;

    const collected = await highlighter.collectTextNodes(document.body, { observeShadowRoots: false });

    expect(yieldTask).toHaveBeenCalled();
    expect(collected).toEqual([lightText, shadowText]);
    expect(ensureShadowStyle).toHaveBeenCalledWith(host.shadowRoot);
  });

  test("stops text discovery if highlighting is disabled during a yield", async () => {
    const { highlighter, document, state, scanGuard } = setup();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    scanGuard.shouldSkip.mockImplementation(() => { now += 2; return { skip: false }; });
    vi.stubGlobal("scheduler", { yield: async () => { state.highlightingDisabled = true; } });
    const children = Array.from({ length: 80 }, () => new FakeText("resilient", document.body));
    for (let index = 1; index < children.length; index += 1) {
      children[index].previousSibling = children[index - 1];
    }
    document.body.lastChild = children.at(-1)!;

    await highlighter.scanRoot(document.body, "initial");

    expect(state.highlightingDisabled).toBe(true);
    expect(children.every((child) => child.replaceWith.mock.calls.length === 0)).toBe(true);
    expect(scanGuard.shouldSkip.mock.calls.length).toBeLessThan(children.length);
  });

  test("unregisters highlights inside nested open shadow roots when a host is removed", () => {
    const { highlighter, document, legacyHandleByElement, legacyHandleUnregister, onHighlightRemoved } = setup();
    let deliver: (records: unknown[]) => void = () => {};
    vi.stubGlobal("MutationObserver", class {
      constructor(callback: typeof deliver) { deliver = callback; }
      observe() {}
    });
    const host = new FakeElement();
    host.isConnected = false;
    const nestedHost = new FakeElement();
    host.shadowRoot = new FakeShadowRoot(host);
    host.shadowRoot.lastElementChild = nestedHost;
    nestedHost.shadowRoot = new FakeShadowRoot(nestedHost);
    const highlights = [new FakeElement(), new FakeElement(), new FakeElement()];
    host.querySelectorAll.mockReturnValue([highlights[0]]);
    host.shadowRoot.querySelectorAll.mockReturnValue([highlights[1]]);
    nestedHost.shadowRoot.querySelectorAll.mockReturnValue([highlights[2]]);
    const unregister = highlights.map((highlight) => {
      const release = vi.fn();
      legacyHandleByElement.set(highlight, {});
      legacyHandleUnregister.set(highlight, release);
      return release;
    });
    highlighter.installMutationObserver(document.body);
    deliver([{ type: "childList", target: document.body, removedNodes: [host], addedNodes: [] }]);
    for (const [index, highlight] of highlights.entries()) {
      expect(unregister[index]).toHaveBeenCalledOnce();
      expect(legacyHandleByElement.has(highlight)).toBe(false);
      expect(legacyHandleUnregister.has(highlight)).toBe(false);
      expect(onHighlightRemoved).toHaveBeenCalledWith(highlight);
    }
  });
});
