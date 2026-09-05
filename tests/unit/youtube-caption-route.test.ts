import { describe, expect, test } from "vitest";
import {
  LegacyCaptionTakeoverController,
  SourceClaimRegistryImpl,
  YouTubeRouteBoundaryController
} from "../../apps/extension/runtime-src/route.js";
import { classifyYouTubeRoute, type YouTubeLocator } from "../../packages/text-source-adapters/src/index.js";

class FakeNode {
  readonly children: FakeNode[] = [];
  readonly nodeType: number = 1;
  parent: FakeNode | null = null;
  isConnected = true;

  get parentElement(): FakeNode | null {
    return this.parent?.nodeType === 1 ? this.parent : null;
  }

  append(child: FakeNode): this {
    child.parent = this;
    this.children.push(child);
    return this;
  }

  contains(node: Node): boolean {
    let current: FakeNode | null = node as unknown as FakeNode;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parent;
    }
    return false;
  }

  matches(_selector: string): boolean {
    return false;
  }

  closest(selector: string): FakeNode | null {
    let current: FakeNode | null = this;
    while (current) {
      if (current.matches(selector)) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }
}

class FakeYouTubePlayer extends FakeNode {
  matches(selector: string): boolean {
    return selector === "#movie_player, .html5-video-player";
  }
}

class FakeCaptionText extends FakeNode {
  readonly nodeType: number = 3;
  readonly childNodes: FakeNode[] = [];

  constructor(public data: string) {
    super();
  }
}

class FakeCaptionElement extends FakeNode {
  readonly nodeType = 1;
  readonly childNodes: FakeNode[] = [];

  appendCaption(child: FakeNode): this {
    child.parent = this;
    this.childNodes.push(child);
    return this;
  }
}

class FakeLegacyHighlight extends FakeCaptionElement {
  replaced = false;

  replaceWith(...nodes: Node[]): void {
    this.replaced = true;
    if (!this.parent) {
      return;
    }
    const siblings = (this.parent as FakeCaptionElement).childNodes;
    const index = siblings.indexOf(this);
    siblings.splice(index, 1, ...(nodes as unknown as FakeNode[]));
  }
}

class FakeTakeoverPlayer extends FakeCaptionElement {
  constructor(private readonly highlight: FakeLegacyHighlight) {
    super();
  }

  querySelectorAll(): HTMLElement[] {
    return this.highlight.replaced ? [] : [this.highlight as unknown as HTMLElement];
  }
}

class MutableLocator implements YouTubeLocator {
  player: HTMLElement | null = null;
  playerLookupCount = 0;
  readonly videos = new Map<HTMLElement, HTMLVideoElement>();

  findPrimaryPlayer(): HTMLElement | null {
    this.playerLookupCount += 1;
    return this.player;
  }

  findPrimaryVideo(player: HTMLElement): HTMLVideoElement | null {
    return this.videos.get(player) ?? null;
  }

  findVisibleCaptionWindows(): readonly HTMLElement[] {
    return [];
  }

  findVisualLines(): readonly HTMLElement[] {
    return [];
  }

  isAdShowing(): boolean {
    return false;
  }

  findFullscreenPortalHost(): HTMLElement | null {
    return null;
  }
}

function fakeWindow(): Window {
  return {
    top: null,
    addEventListener() {},
    removeEventListener() {},
    setInterval: () => 1,
    clearInterval() {}
  } as unknown as Window;
}

describe("YouTubeRouteBoundaryController", () => {
  test("reuses route classification per document location without missing synchronous SPA changes", () => {
    const window = fakeWindow();
    const location = { protocol: "https:", hostname: "www.reddit.com", pathname: "/", search: "" };
    const boundary = new YouTubeRouteBoundaryController({
      document: { defaultView: window, documentElement: {} } as unknown as Document,
      window,
      isTopFrame: true,
      getLocation: () => location
    });
    let previous = boundary.route;
    for (let index = 0; index < 1000; index += 1) {
      expect(boundary.shouldSkip(new FakeNode() as unknown as Node)).toEqual({ skip: false });
      expect(boundary.route).toBe(previous);
    }
    for (const update of [
      { hostname: "www.youtube.com" },
      { pathname: "/watch" },
      { search: "?v=one" },
      { search: "?v=two" },
      { protocol: "http:" },
      { pathname: "/shorts/two" }
    ]) {
      // Location is a mutable browser object, not an immutable URL snapshot.
      Object.assign(location, update);
      const next = boundary.route;
      expect(next).not.toBe(previous);
      expect(next).toEqual(classifyYouTubeRoute({ location, isTopFrame: true }));
      expect(boundary.route).toBe(next);
      previous = next;
    }
  });

  test("suppresses watch scans synchronously until lifecycle discovery reserves a player", () => {
    const locator = new MutableLocator();
    const window = fakeWindow();
    const document = { defaultView: window, documentElement: {} } as unknown as Document;
    const location = {
      protocol: "https:",
      hostname: "www.youtube.com",
      pathname: "/watch",
      search: "?v=one"
    };
    const boundary = new YouTubeRouteBoundaryController({
      document,
      window,
      locator,
      isTopFrame: true,
      getLocation: () => location
    });
    const outside = new FakeNode();

    expect(boundary.shouldSkip(outside as unknown as Node)).toEqual({
      skip: true,
      reason: "watch-boundary-pending"
    });
    const lookupCountWhilePending = locator.playerLookupCount;
    boundary.shouldSkip(outside as unknown as Node);
    boundary.shouldSkip(outside as unknown as Node);
    expect(locator.playerLookupCount).toBe(lookupCountWhilePending);

    const player = new FakeNode();
    const caption = new FakeNode();
    player.append(caption);
    locator.player = player as unknown as HTMLElement;
    boundary.refreshSynchronously();

    expect(boundary.shouldSkip(caption as unknown as Node)).toEqual({
      skip: true,
      reason: "reserved-player"
    });
    expect(boundary.shouldSkip(outside as unknown as Node)).toEqual({ skip: false });
    const lookupCountAfterReservation = locator.playerLookupCount;
    boundary.shouldSkip(outside as unknown as Node);
    boundary.shouldSkip(caption as unknown as Node);
    expect(locator.playerLookupCount).toBe(lookupCountAfterReservation);
    expect(boundary.boundaryState).toBe("reserved");
  });

  test("does not discover players while scanning non-watch YouTube routes", () => {
    const locator = new MutableLocator();
    const window = fakeWindow();
    const boundary = new YouTubeRouteBoundaryController({
      document: { defaultView: window, documentElement: {} } as unknown as Document,
      window,
      locator,
      isTopFrame: true,
      getLocation: () => ({
        protocol: "https:",
        hostname: "www.youtube.com",
        pathname: "/playlist",
        search: "?list=WL"
      })
    });
    const outside = new FakeNode() as unknown as Node;

    expect(locator.playerLookupCount).toBe(0);
    for (let index = 0; index < 1_000; index += 1) {
      expect(boundary.shouldSkip(outside)).toEqual({ skip: false });
    }
    expect(locator.playerLookupCount).toBe(0);
  });

  test("protects a hidden player subtree during the pre-watch SPA transition", () => {
    const locator = new MutableLocator();
    const player = new FakeYouTubePlayer();
    const caption = new FakeCaptionText("transition caption");
    player.append(caption);
    const window = fakeWindow();
    const boundary = new YouTubeRouteBoundaryController({
      document: { defaultView: window, documentElement: {} } as unknown as Document,
      window,
      locator,
      isTopFrame: true,
      getLocation: () => ({
        protocol: "https:",
        hostname: "www.youtube.com",
        pathname: "/",
        search: ""
      })
    });

    expect(boundary.player).toBeNull();
    expect(boundary.shouldSkip(caption as unknown as Node)).toEqual({
      skip: true,
      reason: "reserved-player"
    });
    expect(boundary.player).toBeNull();
    expect(boundary.boundaryState).toBe("reserved");
  });

  test("keeps passive player reservation outside the live /watch route", () => {
    const locator = new MutableLocator();
    const player = new FakeYouTubePlayer();
    const child = new FakeNode();
    player.append(child);
    locator.player = player as unknown as HTMLElement;
    const window = fakeWindow();
    const boundary = new YouTubeRouteBoundaryController({
      document: { defaultView: window, documentElement: {} } as unknown as Document,
      window,
      locator,
      isTopFrame: false,
      getLocation: () => ({
        protocol: "https:",
        hostname: "www.youtube.com",
        pathname: "/embed/one",
        search: ""
      })
    });

    expect(boundary.shouldSkip(child as unknown as Node).reason).toBe("reserved-player");
  });

  test("publishes one active-player handoff and does not oscillate back to a paused retained player", () => {
    const locator = new MutableLocator();
    const retainedPlayer = new FakeYouTubePlayer() as unknown as HTMLElement;
    const activePlayer = new FakeYouTubePlayer() as unknown as HTMLElement;
    locator.player = retainedPlayer;
    locator.videos.set(retainedPlayer, { paused: true, ended: false } as HTMLVideoElement);
    locator.videos.set(activePlayer, { paused: false, ended: false } as HTMLVideoElement);
    const window = fakeWindow();
    const changes: Array<readonly [HTMLElement | null, HTMLElement | null]> = [];
    const boundary = new YouTubeRouteBoundaryController({
      document: { defaultView: window, documentElement: {} } as unknown as Document,
      window,
      locator,
      isTopFrame: true,
      getLocation: () => ({
        protocol: "https:",
        hostname: "www.youtube.com",
        pathname: "/watch",
        search: "?v=one"
      }),
      onPlayerChange: (previous, current) => changes.push([previous, current])
    });
    changes.length = 0;

    locator.player = activePlayer;
    boundary.refreshSynchronously();
    expect(boundary.player).toBe(activePlayer);
    expect(changes).toEqual([[retainedPlayer, activePlayer]]);

    locator.player = retainedPlayer;
    boundary.refreshSynchronously();
    expect(boundary.player).toBe(activePlayer);
    expect(changes).toHaveLength(1);
  });

  test("publishes pending-to-reserved boundary transitions", () => {
    const locator = new MutableLocator();
    const window = fakeWindow();
    const transitions: Array<readonly [string, string]> = [];
    const boundary = new YouTubeRouteBoundaryController({
      document: { defaultView: window, documentElement: {} } as unknown as Document,
      window,
      locator,
      isTopFrame: true,
      getLocation: () => ({
        protocol: "https:",
        hostname: "www.youtube.com",
        pathname: "/watch",
        search: "?v=one"
      }),
      onBoundaryChange: (previous, current) => transitions.push([previous, current])
    });
    expect(boundary.boundaryState).toBe("pending");

    locator.player = new FakeNode() as unknown as HTMLElement;
    boundary.refreshSynchronously();

    expect(transitions).toEqual([["pending", "reserved"]]);
  });
});

describe("SourceClaimRegistry", () => {
  test("ref-counts same-owner claims and rejects cross-owner overlap", () => {
    const claims = new SourceClaimRegistryImpl();
    const root = new FakeNode();
    const child = new FakeNode();
    root.append(child);
    const owner = { sourceId: "youtube-captions", sourceSessionId: "one" };
    const other = { sourceId: "other", sourceSessionId: "two" };

    const first = claims.claim(root as unknown as Element, owner);
    const second = claims.claim(root as unknown as Element, owner);
    const rejected = claims.claim(child as unknown as Element, other);

    expect(first.acquired).toBe(true);
    expect(second.acquired).toBe(true);
    expect(rejected).toEqual({ acquired: false, owner });
    if (first.acquired && second.acquired) {
      first.release();
      expect(claims.getOwner(child as unknown as Node)).toEqual(owner);
      second.release();
      second.release();
    }
    expect(claims.getOwner(child as unknown as Node)).toBeNull();
  });
});

describe("legacy caption takeover", () => {
  test("unwraps only extension highlights and waits for a native surface refresh", () => {
    const highlight = new FakeLegacyHighlight().appendCaption(new FakeCaptionText("wrapped")) as FakeLegacyHighlight;
    const line = new FakeCaptionElement().appendCaption(highlight);
    const player = new FakeTakeoverPlayer(highlight);
    const locator = new MutableLocator();
    const takeover = new LegacyCaptionTakeoverController();

    expect(takeover.prepare(player as unknown as HTMLElement, locator)).toBe(false);
    expect(highlight.replaced).toBe(true);
    expect(takeover.prepare(player as unknown as HTMLElement, locator)).toBe(false);

    const nativeLine = new FakeCaptionElement().appendCaption(new FakeCaptionText("native refresh"));
    const nativeWindow = new FakeCaptionElement().appendCaption(nativeLine);
    locator.findVisibleCaptionWindows = () => [nativeWindow as unknown as HTMLElement];
    locator.findVisualLines = () => [nativeLine as unknown as HTMLElement];

    expect(takeover.prepare(player as unknown as HTMLElement, locator)).toBe(true);
    expect(line.childNodes).toHaveLength(1);
  });
});
