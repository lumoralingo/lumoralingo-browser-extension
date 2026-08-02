import { describe, expect, test, vi } from "vitest";
import { YouTubePageSession } from "../../apps/extension/runtime-src/runtime.js";
import { ProductionYouTubeLocator } from "../../packages/text-source-adapters/src/index.js";

class FakeDomElement {
  readonly selectors = new Map<string, FakeDomElement[]>();
  readonly attributes = new Map<string, string>();
  readonly ownerDocument: Document;
  parent: FakeDomElement | null = null;
  tagName = "DIV";
  isConnected = true;
  paused = true;
  ended = false;

  constructor(
    readonly name: string,
    private readonly width = 100,
    private readonly height = 100
  ) {
    this.ownerDocument = {
      defaultView: {
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" })
      }
    } as unknown as Document;
  }

  querySelectorAll(selector: string): FakeDomElement[] {
    return this.selectors.get(selector) ?? [];
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getBoundingClientRect(): DOMRectReadOnly {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: this.width,
      bottom: this.height,
      width: this.width,
      height: this.height,
      toJSON: () => ({})
    } as DOMRectReadOnly;
  }

  contains(node: Node): boolean {
    let current = node as unknown as FakeDomElement | null;
    while (current) {
      if (current === this) {
        return true;
      }
      current = current.parent;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector === ".ad-showing" && this.name === "ad-player";
  }
}

describe("ProductionYouTubeLocator", () => {
  test("prefers #movie_player and a visible main video inside it", () => {
    const locator = new ProductionYouTubeLocator();
    const preferredPlayer = new FakeDomElement("preferred", 200, 100);
    const fallbackPlayer = new FakeDomElement("fallback", 500, 300);
    const mainVideo = new FakeDomElement("main-video", 160, 90);
    const preloadVideo = new FakeDomElement("preload-video", 300, 200);
    mainVideo.parent = preferredPlayer;
    preloadVideo.parent = preferredPlayer;
    preferredPlayer.selectors.set("video", [mainVideo, preloadVideo]);
    preferredPlayer.selectors.set("video.html5-main-video", [mainVideo]);
    fallbackPlayer.selectors.set("video", [new FakeDomElement("fallback-video")]);
    const document = {
      querySelectorAll(selector: string) {
        if (selector === "#movie_player") {
          return [preferredPlayer];
        }
        if (selector === ".html5-video-player") {
          return [fallbackPlayer];
        }
        return [];
      }
    } as unknown as Document;

    const player = locator.findPrimaryPlayer(document);
    expect(player).toBe(preferredPlayer);
    expect(locator.findPrimaryVideo(player!)).toBe(mainVideo);
  });

  test("prefers an actively playing video over a larger paused preload after SPA navigation", () => {
    const locator = new ProductionYouTubeLocator();
    const player = new FakeDomElement("player", 640, 360);
    const pausedPreload = new FakeDomElement("paused-preload", 800, 450);
    const activeVideo = new FakeDomElement("active-video", 640, 360);
    pausedPreload.tagName = "VIDEO";
    activeVideo.tagName = "VIDEO";
    activeVideo.paused = false;
    pausedPreload.parent = player;
    activeVideo.parent = player;
    player.selectors.set("video", [pausedPreload, activeVideo]);
    player.selectors.set("video.html5-main-video", [pausedPreload, activeVideo]);

    expect(locator.findPrimaryVideo(player as unknown as HTMLElement)).toBe(activeVideo);
  });

  test("falls back to the caption window container and rejects replaced fullscreen hosts", () => {
    const locator = new ProductionYouTubeLocator();
    const player = new FakeDomElement("player");
    const container = new FakeDomElement("caption-container");
    container.parent = player;
    player.selectors.set(".caption-window", []);
    player.selectors.set(".ytp-caption-window-container", [container]);

    expect(locator.findVisibleCaptionWindows(player as unknown as HTMLElement)).toEqual([container]);

    const visualLine = new FakeDomElement("visual-line");
    const segment = new FakeDomElement("segment");
    container.selectors.set(".caption-visual-line", [visualLine]);
    container.selectors.set(".ytp-caption-segment", [segment]);
    expect(locator.findVisualLines(container as unknown as HTMLElement)).toEqual([visualLine]);
    container.selectors.set(".caption-visual-line", []);
    expect(locator.findVisualLines(container as unknown as HTMLElement)).toEqual([container]);

    const videoHost = new FakeDomElement("video-host");
    videoHost.tagName = "VIDEO";
    videoHost.parent = player;
    expect(
      locator.findFullscreenPortalHost(videoHost as unknown as Element, player as unknown as HTMLElement)
    ).toBeNull();
  });

  test("reads the native subtitles control as enabled, disabled, or unavailable", () => {
    const locator = new ProductionYouTubeLocator();
    const player = new FakeDomElement("player");
    const toggle = new FakeDomElement("subtitles-toggle");

    expect(locator.getCaptionToggleState(player as unknown as HTMLElement)).toBe("unknown");

    player.selectors.set(".ytp-subtitles-button", [toggle]);
    toggle.setAttribute("aria-pressed", "false");
    expect(locator.getCaptionToggleState(player as unknown as HTMLElement)).toBe("disabled");

    toggle.setAttribute("aria-pressed", "true");
    expect(locator.getCaptionToggleState(player as unknown as HTMLElement)).toBe("enabled");
  });

  test("keeps a visible retained player discoverable after its video detaches", () => {
    const locator = new ProductionYouTubeLocator();
    const retainedPlayer = new FakeDomElement("retained-player", 640, 360);
    const visibleVideo = new FakeDomElement("main-video", 640, 360);
    retainedPlayer.selectors.set("video", [visibleVideo]);
    retainedPlayer.selectors.set("video.html5-main-video", [visibleVideo]);
    const document = {
      querySelectorAll(selector: string) {
        return selector === "#movie_player" ? [retainedPlayer] : [];
      }
    } as unknown as Document;

    expect(locator.findPrimaryPlayer(document)).toBe(retainedPlayer);
    expect(locator.findPrimaryVideo(retainedPlayer as unknown as HTMLElement)).toBe(visibleVideo);

    retainedPlayer.selectors.set("video", []);
    retainedPlayer.selectors.set("video.html5-main-video", []);
    expect(locator.findPrimaryPlayer(document)).toBe(retainedPlayer);
    expect(locator.findPrimaryVideo(retainedPlayer as unknown as HTMLElement)).toBeNull();
  });

  test("routes a Production locator video detach through only the 150ms video grace", () => {
    vi.useFakeTimers();
    try {
      const locator = new ProductionYouTubeLocator();
      const retainedPlayer = new FakeDomElement("retained-player", 640, 360);
      const video = new FakeDomElement("main-video", 640, 360);
      video.parent = retainedPlayer;
      retainedPlayer.selectors.set("video", [video]);
      retainedPlayer.selectors.set("video.html5-main-video", [video]);
      const window = {
        setTimeout: (callback: () => void, delay: number) => globalThis.setTimeout(callback, delay),
        clearTimeout: (handle: number) => globalThis.clearTimeout(handle),
        clearInterval() {}
      } as unknown as Window;
      const document = {
        hidden: false,
        querySelectorAll(selector: string) {
          return selector === "#movie_player" ? [retainedPlayer] : [];
        },
        removeEventListener() {}
      } as unknown as Document;
      const detachSurface = vi.fn();
      const dispose = vi.fn();
      const pageSession = new YouTubePageSession({
        page: { window, document, signal: new AbortController().signal },
        routeKey: "fixture-route",
        locator,
        boundary: { route: { routeKey: "fixture-route" }, reservePlayer() {} },
        ui: {},
        onInvalidated: vi.fn(),
        onPortal() {}
      } as never);
      pageSession.videoSession = {
        video,
        detachSurface,
        restoreSurface() {},
        setAdPhase() {},
        resume() {},
        dispose,
        updateTeardownResidue() {}
      } as unknown as typeof pageSession.videoSession;
      pageSession.reconcile();

      retainedPlayer.selectors.set("video", []);
      retainedPlayer.selectors.set("video.html5-main-video", []);
      pageSession.reconcile();

      expect(detachSurface).toHaveBeenCalledWith("video-loss-pending");
      vi.advanceTimersByTime(149);
      expect(dispose).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(dispose).toHaveBeenCalledWith("video-lost-after-grace", "abandon");
      expect(pageSession.videoSession).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
