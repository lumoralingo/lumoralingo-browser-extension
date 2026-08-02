import { describe, expect, test } from "vitest";
import { isYouTubeCaptionMutationRelevant } from "../../packages/text-source-adapters/src/index.js";
import type { YouTubeLocator } from "../../packages/text-source-adapters/src/index.js";

class FakeNode {
  readonly childNodes: FakeNode[] = [];
  parentElement: FakeElement | null = null;

  constructor(readonly nodeType: number) {}

  append(child: FakeNode): this {
    child.parentElement = this as unknown as FakeElement;
    this.childNodes.push(child);
    return this;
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
}

class FakeElement extends FakeNode {
  constructor(
    readonly captionSurface = false,
    readonly captionToggle = false
  ) {
    super(1);
  }

  matches(selector: string): boolean {
    return selector === ".ytp-subtitles-button" ? this.captionToggle : this.captionSurface;
  }

  closest(selector: string): FakeElement | null {
    let current: FakeElement | null = this;
    while (current) {
      if (current.matches(selector)) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }
}

class FakeText extends FakeNode {
  constructor(readonly data: string) {
    super(3);
  }
}

function mutation(
  type: MutationRecordType,
  target: FakeNode,
  addedNodes: readonly FakeNode[] = [],
  removedNodes: readonly FakeNode[] = [],
  attributeName: string | null = null
): MutationRecord {
  return {
    type,
    target: target as unknown as Node,
    addedNodes: addedNodes as unknown as NodeList,
    removedNodes: removedNodes as unknown as NodeList,
    attributeName
  } as MutationRecord;
}

function locatorWithRoots(roots: () => readonly HTMLElement[]): YouTubeLocator {
  return {
    findPrimaryPlayer: () => null,
    findPrimaryVideo: () => null,
    findVisibleCaptionWindows: roots,
    findVisualLines: () => [],
    isAdShowing: () => false,
    findFullscreenPortalHost: () => null
  };
}

describe("YouTube caption source mutation filtering", () => {
  test("ignores unrelated controls mutations while preserving active caption hitboxes", () => {
    const player = new FakeElement();
    const captionRoot = new FakeElement(true);
    const controls = new FakeElement();
    player.append(captionRoot).append(controls);
    const addedControl = new FakeElement();
    controls.append(addedControl);

    let visibleCaptionLookupCount = 0;
    const relevant = isYouTubeCaptionMutationRelevant(
      [mutation("childList", controls, [addedControl])],
      player as unknown as HTMLElement,
      locatorWithRoots(() => {
        visibleCaptionLookupCount += 1;
        return [captionRoot as unknown as HTMLElement];
      }),
      [captionRoot as unknown as HTMLElement]
    );

    expect(relevant).toBe(false);
    expect(visibleCaptionLookupCount).toBe(0);
  });

  test("ignores unrelated document mutations before the initial caption roots are claimed", () => {
    const player = new FakeElement();
    const captionRoot = new FakeElement(true);
    const unrelated = new FakeElement();
    const unrelatedChild = new FakeElement();
    player.append(captionRoot).append(unrelated);
    unrelated.append(unrelatedChild);

    expect(
      isYouTubeCaptionMutationRelevant(
        [mutation("childList", unrelated, [unrelatedChild])],
        player as unknown as HTMLElement,
        locatorWithRoots(() => [captionRoot as unknown as HTMLElement]),
        []
      )
    ).toBe(false);
  });

  test("accepts native subtitles toggle mutations without scanning caption roots", () => {
    const player = new FakeElement();
    const toggle = new FakeElement(false, true);
    player.append(toggle);
    let visibleCaptionLookupCount = 0;

    expect(
      isYouTubeCaptionMutationRelevant(
        [mutation("attributes", toggle, [], [], "aria-pressed")],
        player as unknown as HTMLElement,
        locatorWithRoots(() => {
          visibleCaptionLookupCount += 1;
          return [];
        }),
        []
      )
    ).toBe(true);
    expect(visibleCaptionLookupCount).toBe(0);
  });

  test("accepts caption text mutations and caption-root replacement", () => {
    const player = new FakeElement();
    const captionRoot = new FakeElement(true);
    const segment = new FakeElement(true);
    const text = new FakeText("caption");
    segment.append(text);
    captionRoot.append(segment);
    player.append(captionRoot);
    let liveRoots: readonly HTMLElement[] = [captionRoot as unknown as HTMLElement];
    const locator = locatorWithRoots(() => liveRoots);

    expect(
      isYouTubeCaptionMutationRelevant(
        [mutation("characterData", text)],
        player as unknown as HTMLElement,
        locator,
        [captionRoot as unknown as HTMLElement]
      )
    ).toBe(true);

    const replacement = new FakeElement(true);
    liveRoots = [replacement as unknown as HTMLElement];
    expect(
      isYouTubeCaptionMutationRelevant(
        [mutation("childList", player, [replacement], [captionRoot])],
        player as unknown as HTMLElement,
        locator,
        [captionRoot as unknown as HTMLElement]
      )
    ).toBe(true);
  });
});
