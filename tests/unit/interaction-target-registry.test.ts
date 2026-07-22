import { describe, expect, test } from "vitest";
import {
  buildHighlightMatcher,
  findTextMatches
} from "../../packages/core-highlighter/src/index.js";
import {
  ImmutableMatcherController,
  InteractionTargetRegistryImpl,
  captionActionPolicy,
  isCurrentLookupEnvelope,
  validateTargetAction
} from "../../apps/extension/runtime-src/interaction.js";
import type {
  CaptionHandleBinding,
  ElementLookupTargetHandle,
  MatcherSnapshot,
  UiAnchor,
  WordActionPolicy
} from "../../packages/text-source-adapters/src/index.js";

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  parentNode: FakeElement | null = null;
  tabIndex = 0;

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

const anchor: UiAnchor = {
  getClientRects: () => [],
  getPreferredRect: () => null,
  isValid: () => true
};

const allowAll: WordActionPolicy = {
  allowLookup: true,
  allowMarkKnown: true,
  allowMarkLearning: true,
  allowAddLearning: true,
  allowCaptionContextForLearning: true
};

class MutableHandle implements ElementLookupTargetHandle {
  readonly targetKind = "element" as const;
  readonly token = {
    source: "youtube-caption" as const,
    interactionId: "interaction-1",
    matchId: "match-1",
    sourceSessionId: "source-1",
    sourceGeneration: 1,
    segmentId: "segment-1",
    segmentRevision: 1
  };
  readonly wordId = "word-1";
  readonly canonical = "resilient";
  readonly matchedText = "resilient";
  readonly matchKind = "word" as const;
  readonly contextText = "A resilient caption";
  disposedReason: string | null = null;

  constructor(
    public primaryElement: HTMLElement,
    public hitboxElements: readonly HTMLElement[]
  ) {}

  get anchor(): UiAnchor {
    return anchor;
  }

  getActionPolicy(): WordActionPolicy {
    return captionActionPolicy(allowAll);
  }

  isValid(): boolean {
    return this.disposedReason === null;
  }

  replaceBinding(binding: CaptionHandleBinding): boolean {
    this.primaryElement = binding.primaryElement;
    this.hitboxElements = binding.hitboxElements;
    return true;
  }

  dispose(reason: string): void {
    this.disposedReason = reason;
  }
}

function fakeBinding(element: FakeElement): CaptionHandleBinding {
  return {
    frame: {} as CaptionHandleBinding["frame"],
    match: {} as CaptionHandleBinding["match"],
    anchor,
    primaryElement: element as unknown as HTMLElement,
    hitboxElements: [element as unknown as HTMLElement]
  };
}

function matcherSnapshot(generation: number, matcher = buildHighlightMatcher({ words: [] })): MatcherSnapshot {
  return {
    matcherGeneration: generation,
    wordbookRevision: generation,
    opaqueWordbookKey: "local",
    matcher,
    learningState: {
      wordbookSource: "local",
      masteredCanonicals: new Set(),
      policyFor: () => allowAll
    }
  };
}

describe("InteractionTargetRegistry", () => {
  test("resolves event paths through the current binding", () => {
    const registry = new InteractionTargetRegistryImpl();
    const first = new FakeElement();
    const handle = new MutableHandle(first as unknown as HTMLElement, [first as unknown as HTMLElement]);
    registry.register(handle);

    expect(registry.resolvePath([first as unknown as EventTarget])).toBe(handle);
    expect(registry.get("interaction-1")).toBe(handle);
  });

  test("makes stale unregister closures harmless after an atomic binding replacement", () => {
    const registry = new InteractionTargetRegistryImpl();
    const first = new FakeElement();
    const next = new FakeElement();
    const handle = new MutableHandle(first as unknown as HTMLElement, [first as unknown as HTMLElement]);
    const unregisterOldBinding = registry.register(handle);
    const initialGeneration = registry.getBindingGeneration("interaction-1")!;

    expect(registry.replaceBinding("interaction-1", initialGeneration, fakeBinding(next))).toEqual({
      replaced: true,
      bindingGeneration: initialGeneration + 1
    });
    unregisterOldBinding();

    expect(registry.resolvePath([first as unknown as EventTarget])).toBeNull();
    expect(registry.resolvePath([next as unknown as EventTarget])).toBe(handle);
    expect(handle.disposedReason).toBeNull();
    expect(registry.trackedGenerationCount).toBe(1);
    registry.invalidate(handle.token.interactionId, "finished");
    expect(registry.trackedGenerationCount).toBe(0);
  });

  test("can reuse an interaction id without letting an old unregister remove the new record", () => {
    const registry = new InteractionTargetRegistryImpl();
    const oldElement = new FakeElement();
    const oldHandle = new MutableHandle(
      oldElement as unknown as HTMLElement,
      [oldElement as unknown as HTMLElement]
    );
    const staleUnregister = registry.register(oldHandle);
    registry.invalidate(oldHandle.token.interactionId, "old-record-finished");

    const nextElement = new FakeElement();
    const nextHandle = new MutableHandle(
      nextElement as unknown as HTMLElement,
      [nextElement as unknown as HTMLElement]
    );
    registry.register(nextHandle);
    staleUnregister();

    expect(registry.get(nextHandle.token.interactionId)).toBe(nextHandle);
    expect(registry.getBindingGeneration(nextHandle.token.interactionId)).toBe(1);
    registry.invalidate(nextHandle.token.interactionId, "done");
    expect(registry.trackedGenerationCount).toBe(0);
  });

  test("recognizes related lookup UI without treating it as a caption target", () => {
    const registry = new InteractionTargetRegistryImpl();
    const root = new FakeElement();
    const child = new FakeElement();
    child.parentNode = root;
    registry.registerUiElement(root as unknown as EventTarget);

    expect(registry.isUiPath([child as unknown as EventTarget, root as unknown as EventTarget])).toBe(true);
    expect(registry.resolveRelatedTarget(child as unknown as EventTarget)).toBe("ui");
  });

  test("rechecks caption action policy at action time", () => {
    const registry = new InteractionTargetRegistryImpl();
    const element = new FakeElement();
    const handle = new MutableHandle(element as unknown as HTMLElement, [element as unknown as HTMLElement]);
    registry.register(handle);

    expect(validateTargetAction(registry, handle.token, "lookup")).toBe(handle);
    expect(validateTargetAction(registry, handle.token, "add-learning")).toBe(handle);
    expect(handle.getActionPolicy().allowCaptionContextForLearning).toBe(true);
  });

  test("validates transport, popup, and immutable target identity on every lookup message", () => {
    const registry = new InteractionTargetRegistryImpl();
    const element = new FakeElement();
    const handle = new MutableHandle(element as unknown as HTMLElement, [element as unknown as HTMLElement]);
    registry.register(handle);
    const active = {
      transportRequestId: "request-1",
      lookupToken: { popupGeneration: 2, target: handle.token }
    };

    expect(isCurrentLookupEnvelope(active, active, registry)).toBe(true);
    expect(
      isCurrentLookupEnvelope({ ...active, transportRequestId: "request-old" }, active, registry)
    ).toBe(false);
    expect(
      isCurrentLookupEnvelope(
        { ...active, lookupToken: { ...active.lookupToken, popupGeneration: 1 } },
        active,
        registry
      )
    ).toBe(false);
    registry.invalidate(handle.token.interactionId, "caption-revision");
    expect(isCurrentLookupEnvelope(active, active, registry)).toBe(false);
  });
});

describe("ImmutableMatcherController", () => {
  test("publishes fresh immutable maps and ignores stale generations", () => {
    const sourceMatcher = buildHighlightMatcher({ words: [{ id: "word-1", surface: "resilient" }] });
    const controller = new ImmutableMatcherController({ findTextMatches });

    expect(controller.setMatcher(matcherSnapshot(1, sourceMatcher))).toBe(true);
    sourceMatcher.words.clear();

    expect(controller.match("Resilient")).toHaveLength(1);
    expect(() => controller.current!.matcher.words.set("late", {} as never)).toThrow(/immutable/i);
    const mastered = controller.current!.learningState.masteredCanonicals as Set<string>;
    expect(() => mastered.add("late")).toThrow(/immutable/i);
    expect(() => mastered.delete("resilient")).toThrow(/immutable/i);
    expect(() => mastered.clear()).toThrow(/immutable/i);
    expect(controller.setMatcher(matcherSnapshot(1))).toBe(false);
  });

  test("rejects wordbook responses from obsolete request epochs or scopes", () => {
    const controller = new ImmutableMatcherController({ findTextMatches });
    const obsolete = controller.beginRequest(1, "account-a");
    const current = controller.beginRequest(2, "account-b");

    expect(controller.acceptRequest(obsolete, matcherSnapshot(1))).toBe(false);
    expect(
      controller.acceptRequest(current, { ...matcherSnapshot(1), opaqueWordbookKey: "account-b" })
    ).toBe(true);
  });
});
