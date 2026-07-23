import { describe, expect, test, vi } from "vitest";
import {
  buildHighlightMatcher,
  findTextMatches
} from "../../packages/core-highlighter/src/index.js";
import { RangeCaptionOverlayRenderer } from "../../apps/extension/runtime-src/caption.js";
import { InteractionTargetRegistryImpl } from "../../apps/extension/runtime-src/interaction.js";
import type {
  CaptionFrameSnapshot,
  CaptionUiPortal,
  ElementLookupTargetHandle,
  LocalQuad,
  UnitMatches
} from "../../packages/text-source-adapters/src/index.js";

class FakeNode {
  readonly childNodes: FakeNode[] = [];
  parentElement: FakeElement | null = null;
  isConnected = true;

  constructor(readonly nodeType: number) {}

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      node.parentElement = this as unknown as FakeElement;
      node.isConnected = true;
      this.childNodes.push(node);
    }
  }

  contains(node: Node): boolean {
    let current: FakeNode | null = node as unknown as FakeNode;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  remove(): void {
    this.isConnected = false;
    if (this.parentElement) {
      const siblings = this.parentElement.childNodes;
      const index = siblings.indexOf(this);
      if (index >= 0) {
        siblings.splice(index, 1);
      }
    }
    this.parentElement = null;
  }
}

class FakeText extends FakeNode {
  constructor(readonly data: string) {
    super(3);
  }
}

class FakeElement extends FakeNode {
  readonly attributes = new Map<string, string>();
  readonly styles = new Map<string, string>();
  readonly style: CSSStyleDeclaration;
  tabIndex = -1;
  type = "";
  styleWriteCount = 0;

  constructor() {
    super(1);
    this.style = new Proxy({} as CSSStyleDeclaration, {
      get: (_target, property) => {
        if (property === "setProperty") {
          return (name: string, value: string) => {
            this.styleWriteCount += 1;
            this.styles.set(name, value);
          };
        }
        return this.styles.get(String(property)) ?? "";
      },
      set: (_target, property, value) => {
        this.styleWriteCount += 1;
        this.styles.set(String(property), String(value));
        return true;
      }
    });
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  replaceChildren(...nodes: FakeNode[]): void {
    for (const child of this.childNodes.splice(0)) {
      child.parentElement = null;
      child.isConnected = false;
    }
    this.append(...nodes);
  }

  focus(): void {}
}

function findElement(
  root: FakeElement,
  attribute: string,
  value: string
): FakeElement | null {
  if (root.getAttribute(attribute) === value) {
    return root;
  }
  for (const child of root.childNodes) {
    if (child instanceof FakeElement) {
      const match = findElement(child, attribute, value);
      if (match) {
        return match;
      }
    }
  }
  return null;
}

function styleWriteCount(root: FakeElement): number {
  return root.styleWriteCount + root.childNodes.reduce(
    (count, child) => count + (child instanceof FakeElement ? styleWriteCount(child) : 0),
    0
  );
}

function rect(left: number, top: number, width = 20, height = 10): DOMRectReadOnly {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({})
  } as DOMRectReadOnly;
}

function identityQuad(value: DOMRectReadOnly): LocalQuad {
  return {
    p1: { x: value.left, y: value.top },
    p2: { x: value.right, y: value.top },
    p3: { x: value.right, y: value.bottom },
    p4: { x: value.left, y: value.bottom }
  };
}

function frame(): CaptionFrameSnapshot {
  const player = new FakeElement();
  const root = new FakeElement();
  const line = new FakeElement();
  const text = new FakeText("alpha beta");
  line.append(text);
  root.append(line);
  player.append(root);
  return {
    segmentId: "segment-1",
    revision: 1,
    surfaceEpoch: 1,
    frameFingerprint: "10:alpha beta",
    matchUnits: [{
      snapshotUnitId: "unit-1",
      windowOrdinal: 0,
      lineOrdinal: 0,
      rawText: text.data,
      runs: [{
        node: text as unknown as Text,
        unitStart: 0,
        unitEnd: text.data.length,
        nodeStart: 0,
        nodeEnd: text.data.length,
        expectedNodeData: text.data
      }]
    }],
    contextText: text.data,
    surface: {
      playerRoot: player as unknown as HTMLElement,
      captionRoots: [root as unknown as HTMLElement],
      textNodesInOrder: [text as unknown as Text]
    },
    media: { video: {} as HTMLVideoElement, videoGeneration: 1, mediaEpoch: 1 }
  };
}

describe("RangeCaptionOverlayRenderer", () => {
  test("preserves target identity while a caption word enters and leaves the learning set", () => {
    const document = {
      activeElement: null,
      createElement: () => new FakeElement()
    } as unknown as Document;
    const portalRoot = new FakeElement();
    let calibrationValid = true;
    const recalibrate = vi.fn(() => calibrationValid);
    const portal: CaptionUiPortal = {
      mode: "document",
      host: portalRoot as unknown as HTMLElement,
      root: portalRoot as unknown as HTMLElement,
      recalibrate,
      viewportToLocal: identityQuad,
      mountOverlay: (node) => portalRoot.append(node as unknown as FakeNode),
      mountToolbar() {},
      mountPopup() {},
      dispose() {}
    };
    const registry = new InteractionTargetRegistryImpl();
    const invalidSurface = vi.fn();
    const renderer = new RangeCaptionOverlayRenderer({
      document,
      portal,
      registry,
      session: {
        sourceId: "youtube-captions",
        sourceSessionId: "source-1",
        sourceGeneration: 1
      },
      getActionPolicy: () => ({
        allowLookup: true,
        allowMarkKnown: false,
        allowMarkLearning: false,
        allowAddLearning: false,
        allowCaptionContextForLearning: false
      }),
      onInvalidSurface: invalidSurface,
      measureRects: (_document, _frame, _unit, match) => [rect(10 + match.start * 5, 20)]
    });
    const currentFrame = frame();
    const matcher = buildHighlightMatcher({
      words: [
        { id: "alpha", surface: "alpha" },
        { id: "beta", surface: "beta" }
      ]
    });
    const allMatches: UnitMatches[] = [{
      unitId: "unit-1",
      matches: findTextMatches("alpha beta", matcher)
    }];
    const alphaOnlyMatches: UnitMatches[] = [{
      unitId: "unit-1",
      matches: allMatches[0].matches.filter((match) => match.canonical === "alpha")
    }];
    const first = renderer.update(currentFrame, alphaOnlyMatches);
    const alpha = first.handles.find(
      (handle) => handle.canonical === "alpha"
    ) as ElementLookupTargetHandle;
    const beta = first.handles.find(
      (handle) => handle.canonical === "beta"
    ) as ElementLookupTargetHandle;
    const alphaElement = alpha.primaryElement;
    const alphaGeneration = registry.getBindingGeneration(alpha.token.interactionId);
    const writesAfterInitialRender = styleWriteCount(portalRoot);
    expect(beta.wordId).toBe("caption-token:beta");
    expect(beta.primaryElement.getAttribute("data-owh-interaction-target")).toBe("caption-word");
    expect((beta.primaryElement as unknown as FakeElement).styles.get("cursor")).toBe("pointer");

    expect(renderer.refreshGeometry().valid).toBe(true);
    expect(styleWriteCount(portalRoot)).toBe(writesAfterInitialRender);

    const second = renderer.update(currentFrame, allMatches);
    const learnedBeta = second.handles.find(
      (handle) => handle.canonical === "beta"
    ) as ElementLookupTargetHandle;
    expect(learnedBeta).toBe(beta);
    expect(learnedBeta.wordId).toBe("beta");
    expect(learnedBeta.primaryElement.getAttribute("data-owh-interaction-target")).toBe(
      "caption-highlight"
    );
    expect(second.visualRectCount).toBe(2);
    expect(second.removedInteractionIds).toEqual([]);
    expect(findElement(portalRoot, "data-owh-caption-visual", "beta")!.styles.get("background"))
      .toBe("transparent");

    const third = renderer.update(currentFrame, alphaOnlyMatches);
    const unhighlightedBeta = third.handles.find(
      (handle) => handle.wordId === "caption-token:beta"
    ) as ElementLookupTargetHandle;
    expect(unhighlightedBeta).toBe(beta);
    expect(third.handles).toEqual([alpha, unhighlightedBeta]);
    expect(unhighlightedBeta.primaryElement.getAttribute("data-owh-interaction-target")).toBe(
      "caption-word"
    );
    expect(third.visualRectCount).toBe(1);
    expect(third.hitboxCount).toBe(2);
    expect(third.handles[0].primaryElement).toBe(alphaElement);
    expect(registry.getBindingGeneration(alpha.token.interactionId)).toBe(alphaGeneration);
    expect(third.removedInteractionIds).toEqual([]);
    expect(recalibrate).toHaveBeenCalledTimes(4);

    const overlay = findElement(portalRoot, "data-owh-caption-overlay", "range-overlay")!;
    let alphaVisual = findElement(overlay, "data-owh-caption-visual", "alpha")!;
    renderer.suspendSurface("caption-mutation");
    expect(overlay.styles.get("visibility")).toBe("hidden");
    expect(alphaVisual.styles.get("visibility")).toBe("hidden");
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("visibility")).toBe("hidden");
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("pointer-events")).toBe("none");
    expect(alpha.primaryElement.tabIndex).toBe(-1);

    expect(renderer.refreshGeometry().valid).toBe(true);
    expect(overlay.styles.get("visibility")).toBe("hidden");
    expect(alpha.primaryElement.tabIndex).toBe(-1);
    expect(renderer.resumeSurface("caption-reconciled")).toBe(true);
    expect(overlay.styles.get("visibility")).toBe("visible");
    expect(alphaVisual.styles.get("visibility")).toBe("visible");
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("pointer-events")).toBe("auto");
    expect(alpha.primaryElement.tabIndex).toBe(0);

    const reordered = {
      ...currentFrame,
      surfaceEpoch: 2,
      matchUnits: [{
        snapshotUnitId: "empty-unit",
        windowOrdinal: 0,
        lineOrdinal: 0,
        rawText: "",
        runs: []
      }, currentFrame.matchUnits[0]]
    };
    const rebound = renderer.rebind(reordered);
    expect(rebound.rebound).toBe(true);
    if (rebound.rebound) {
      expect(rebound.handles).toEqual([alpha, unhighlightedBeta]);
    }

    calibrationValid = false;
    expect(renderer.refreshGeometry()).toMatchObject({
      valid: false,
      positionSignature: ""
    });
    alphaVisual = findElement(overlay, "data-owh-caption-visual", "alpha")!;
    expect(overlay.styles.get("visibility")).toBe("hidden");
    expect(alphaVisual.styles.get("visibility")).toBe("hidden");
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("visibility")).toBe("hidden");
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("pointer-events")).toBe("none");
    expect(alpha.primaryElement.tabIndex).toBe(-1);
    expect(invalidSurface).toHaveBeenCalledWith("unsupported-transform");

    calibrationValid = true;
    expect(renderer.refreshGeometry().valid).toBe(true);
    expect(overlay.styles.get("visibility")).toBe("hidden");
    renderer.update(reordered, [{
      unitId: "unit-1",
      matches: allMatches[0].matches.filter((match) => match.canonical === "alpha")
    }]);
    expect(overlay.styles.get("visibility")).toBe("visible");
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("pointer-events")).toBe("auto");
    expect(alpha.primaryElement.tabIndex).toBe(0);

    renderer.suspendSurface("video-loss-pending");
    expect(overlay.styles.get("visibility")).toBe("hidden");
    expect(findElement(overlay, "data-owh-caption-visual", "alpha")!.styles.get("visibility")).toBe(
      "hidden"
    );
    expect((alpha.primaryElement as unknown as FakeElement).styles.get("visibility")).toBe("hidden");
    expect(renderer.resumeSurface("binding-recovered")).toBe(true);

    const repeatedUnit = {
      ...currentFrame.matchUnits[0],
      snapshotUnitId: "unit-2",
      lineOrdinal: 1
    };
    expect(
      renderer.rebind({
        ...reordered,
        surfaceEpoch: 3,
        matchUnits: [currentFrame.matchUnits[0], repeatedUnit]
      })
    ).toEqual({ rebound: false, reason: "ambiguous" });
  });
});
