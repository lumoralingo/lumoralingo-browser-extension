import { describe, expect, test } from "vitest";
import {
  buildHighlightMatcher,
  findTextMatches
} from "../../packages/core-highlighter/src/index.js";
import {
  CaptionFrameRevisionController,
  mapRawMatchToBoundary,
  parseCaptionFrame,
  validateCaptionFrameSurface,
  type MediaBinding,
  type SourceSessionToken,
  type YouTubeLocator
} from "../../packages/text-source-adapters/src/index.js";

class FakeNode {
  readonly childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  isConnected = true;

  constructor(readonly nodeType: number) {}

  append(...children: FakeNode[]): this {
    for (const child of children) {
      child.parentNode = this;
      this.childNodes.push(child);
    }
    return this;
  }

  contains(node: Node): boolean {
    let current: FakeNode | null = node as unknown as FakeNode;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  }
}

class FakeText extends FakeNode {
  constructor(public data: string) {
    super(3);
  }
}

class FakeElement extends FakeNode {
  constructor(readonly name: string) {
    super(1);
  }
}

class FixtureLocator implements YouTubeLocator {
  constructor(
    private readonly player: FakeElement,
    private windows: Array<{ readonly root: FakeElement; readonly lines: FakeElement[] }>
  ) {}

  setWindows(windows: Array<{ readonly root: FakeElement; readonly lines: FakeElement[] }>): void {
    this.windows = windows;
  }

  findPrimaryPlayer(): HTMLElement | null {
    return this.player as unknown as HTMLElement;
  }

  findPrimaryVideo(): HTMLVideoElement | null {
    return null;
  }

  findVisibleCaptionWindows(): readonly HTMLElement[] {
    return this.windows.map((window) => window.root as unknown as HTMLElement);
  }

  findVisualLines(window: HTMLElement): readonly HTMLElement[] {
    return (
      this.windows.find((candidate) => candidate.root === (window as unknown as FakeElement))?.lines ?? []
    ) as unknown as HTMLElement[];
  }

  isAdShowing(): boolean {
    return false;
  }

  findFullscreenPortalHost(): HTMLElement | null {
    return null;
  }
}

function captionWindow(...lineParts: string[][]): {
  readonly root: FakeElement;
  readonly lines: FakeElement[];
  readonly textNodes: FakeText[][];
} {
  const root = new FakeElement("window");
  const textNodes: FakeText[][] = [];
  const lines = lineParts.map((parts, index) => {
    const line = new FakeElement(`line-${index}`);
    const nodes = parts.map((part) => new FakeText(part));
    textNodes.push(nodes);
    line.append(...nodes);
    root.append(line);
    return line;
  });
  return { root, lines, textNodes };
}

function mediaBinding(): MediaBinding {
  return {
    video: {} as HTMLVideoElement,
    videoGeneration: 2,
    mediaEpoch: 4
  };
}

describe("YouTube caption parser", () => {
  test("keeps raw offsets exact across Text nodes and creates hard line barriers", () => {
    const player = new FakeElement("player");
    const first = captionWindow(["High\u00a0", "quality!"], ["Never ", "cross lines"]);
    player.append(first.root);
    const locator = new FixtureLocator(player, [first]);
    const parsed = parseCaptionFrame(player as unknown as HTMLElement, locator);

    expect(parsed?.matchUnits.map((unit) => unit.rawText)).toEqual([
      "High\u00a0quality!",
      "Never cross lines"
    ]);
    expect(parsed?.contextText).toBe("High quality!\nNever cross lines");

    const matcher = buildHighlightMatcher({
      words: [
        { id: "phrase-in-line", surface: "high quality", kind: "phrase" },
        { id: "phrase-across-lines", surface: "quality never", kind: "phrase" }
      ]
    });
    const unitMatches = parsed!.matchUnits.flatMap((unit) => findTextMatches(unit.rawText, matcher));
    expect(unitMatches.map((match) => match.wordId)).toEqual(["phrase-in-line"]);

    const match = unitMatches[0];
    const boundary = mapRawMatchToBoundary(parsed!.matchUnits[0], match);
    expect(boundary).toEqual({
      startNode: first.textNodes[0][0],
      startOffset: 0,
      endNode: first.textNodes[0][1],
      endOffset: 7
    });
  });

  test("uses line and window separators only for context, never raw matching", () => {
    const player = new FakeElement("player");
    const first = captionWindow(["  One\t line  "]);
    const second = captionWindow(["Second   line"]);
    player.append(first.root, second.root);
    const parsed = parseCaptionFrame(
      player as unknown as HTMLElement,
      new FixtureLocator(player, [first, second])
    );

    expect(parsed?.matchUnits.map((unit) => unit.rawText)).toEqual(["  One\t line  ", "Second   line"]);
    expect(parsed?.contextText).toBe("One line\n\nSecond line");
  });

  test("invalidates a snapshot before Range work when live Text data changes", () => {
    const player = new FakeElement("player");
    const caption = captionWindow(["Stable text"]);
    player.append(caption.root);
    const locator = new FixtureLocator(player, [caption]);
    const revision = new CaptionFrameRevisionController({
      session: {
        sourceId: "youtube-captions",
        sourceSessionId: "surface-validation",
        sourceGeneration: 1
      }
    });
    const snapshot = revision.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, mediaBinding());

    expect(validateCaptionFrameSurface(snapshot)).toBe(true);
    caption.textNodes[0][0].data = "Mutated text";
    expect(validateCaptionFrameSurface(snapshot)).toBe(false);
  });
});

describe("CaptionFrameRevisionController", () => {
  test("separates semantic revision from same-text surface replacement", () => {
    const player = new FakeElement("player");
    const first = captionWindow(["Alpha"]);
    player.append(first.root);
    const locator = new FixtureLocator(player, [first]);
    const session: SourceSessionToken = {
      sourceId: "youtube-captions",
      sourceSessionId: "source-1",
      sourceGeneration: 1
    };
    const revisions = new CaptionFrameRevisionController({ session });
    const media = mediaBinding();

    const initialParsed = parseCaptionFrame(player as unknown as HTMLElement, locator)!;
    const initial = revisions.accept(initialParsed, media);
    const unchanged = revisions.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, media);

    const rebuilt = captionWindow(["Alpha"]);
    locator.setWindows([rebuilt]);
    const sameTextRebuild = revisions.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, media);

    const beta = captionWindow(["Beta"]);
    locator.setWindows([beta]);
    const changed = revisions.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, media);
    locator.setWindows([rebuilt]);
    const changedBack = revisions.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, media);

    expect(initial).toMatchObject({ revision: 1, surfaceEpoch: 1 });
    expect(unchanged).toMatchObject({ segmentId: initial.segmentId, revision: 1, surfaceEpoch: 1 });
    expect(sameTextRebuild).toMatchObject({ segmentId: initial.segmentId, revision: 1, surfaceEpoch: 2 });
    expect(changed).toMatchObject({ segmentId: initial.segmentId, revision: 2, surfaceEpoch: 3 });
    expect(changedBack).toMatchObject({ segmentId: initial.segmentId, revision: 3, surfaceEpoch: 4 });
  });

  test("starts a new segment after captions disappear", () => {
    const player = new FakeElement("player");
    const caption = captionWindow(["Alpha"]);
    const locator = new FixtureLocator(player, [caption]);
    const revisions = new CaptionFrameRevisionController({
      session: {
        sourceId: "youtube-captions",
        sourceSessionId: "source-2",
        sourceGeneration: 2
      }
    });
    const first = revisions.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, mediaBinding());
    revisions.clear();
    const next = revisions.accept(parseCaptionFrame(player as unknown as HTMLElement, locator)!, mediaBinding());

    expect(next.segmentId).not.toBe(first.segmentId);
    expect(next).toMatchObject({ revision: 1, surfaceEpoch: 1 });
  });
});
