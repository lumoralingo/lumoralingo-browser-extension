import type { PageContext, YouTubeLocator } from "../../../packages/text-source-adapters/src/contracts.js";

export type { PageContext, YouTubeLocator } from "../../../packages/text-source-adapters/src/contracts.js";

export const YOUTUBE_TEST_FIXTURE_ATTRIBUTE = "data-owh-youtube-test-fixture";
export const YOUTUBE_TEST_FIXTURE_VALUE = "v0.3.0";
export const TEXT_SOURCE_TEST_BRIDGE_GLOBAL = "__OWH_TEXT_SOURCE_TEST_BRIDGE__";

export interface PlaybackFixtureBinding {
  readonly video: HTMLVideoElement;
  readonly interactionElement: HTMLElement;
}

export interface TextSourceTestBridge {
  readonly activation: "synthetic-test";
  isFixture(document: Document): boolean;
  createPageContext(document: Document): PageContext;
  createLocator(document: Document): YouTubeLocator;
  createPlaybackBinding(document: Document): PlaybackFixtureBinding | null;
  registerPlaybackFixture(fixture: PlaybackFixtureBinding): void;
}

const pageContexts = new WeakMap<Document, PageContext>();
const registeredPlaybackFixtures = new WeakMap<Document, PlaybackFixtureBinding>();

function isFixture(document: Document): boolean {
  return document.body?.getAttribute(YOUTUBE_TEST_FIXTURE_ATTRIBUTE) === YOUTUBE_TEST_FIXTURE_VALUE;
}

function requireFixture(document: Document): void {
  if (!isFixture(document)) {
    throw new Error("YouTube test bridge requires the exact fixture marker.");
  }
}

function createPageContext(document: Document): PageContext {
  requireFixture(document);
  const existing = pageContexts.get(document);
  if (existing) {
    return existing;
  }

  const view = document.defaultView;
  if (!view) {
    throw new Error("YouTube test fixture has no associated window.");
  }

  const abortController = new AbortController();
  view.addEventListener("pagehide", () => abortController.abort("pagehide"), { once: true });
  const context: PageContext = {
    window: view,
    document,
    location: {
      href: view.location.href,
      protocol: view.location.protocol,
      hostname: view.location.hostname,
      pathname: view.location.pathname,
      search: view.location.search
    },
    isTopFrame: view.top === view,
    buildMode: "test",
    pageGeneration: 1,
    siteEnabled: true,
    features: { youtubeCaptionsEnabled: true },
    signal: abortController.signal
  };
  pageContexts.set(document, context);
  return context;
}

function createLocator(document: Document): YouTubeLocator {
  requireFixture(document);

  return {
    findPrimaryPlayer(candidateDocument) {
      if (candidateDocument !== document) {
        return null;
      }
      const player = document.getElementById("movie_player");
      return player instanceof HTMLElement ? player : null;
    },
    findPrimaryVideo(player) {
      if (player !== document.getElementById("movie_player")) {
        return null;
      }
      const video = document.getElementById("fixture-video");
      return video instanceof HTMLVideoElement && player.contains(video) ? video : null;
    },
    findVisibleCaptionWindows(player) {
      if (player !== document.getElementById("movie_player")) {
        return [];
      }
      return Array.from(player.querySelectorAll<HTMLElement>("#caption-layer > .caption-window"));
    },
    findVisualLines(captionWindow) {
      return Array.from(captionWindow.querySelectorAll<HTMLElement>(":scope .caption-visual-line"));
    },
    getCaptionToggleState(player) {
      if (player !== document.getElementById("movie_player")) {
        return "unknown";
      }
      const button = player.querySelector<HTMLElement>(".ytp-subtitles-button");
      const pressed = button?.getAttribute("aria-pressed");
      return pressed === "true" ? "enabled" : pressed === "false" ? "disabled" : "unknown";
    },
    isAdShowing() {
      return false;
    },
    findFullscreenPortalHost(fullscreenElement, player) {
      return fullscreenElement instanceof HTMLElement &&
        (fullscreenElement === player || fullscreenElement.contains(player))
        ? fullscreenElement
        : null;
    }
  };
}

function createPlaybackBinding(document: Document): PlaybackFixtureBinding | null {
  requireFixture(document);
  const registered = registeredPlaybackFixtures.get(document);
  if (registered?.video.isConnected && registered.interactionElement.isConnected) {
    return registered;
  }

  const player = document.getElementById("movie_player");
  const video = document.getElementById("fixture-video");
  const interactionElement = document.getElementById("fixture-playback-target");
  if (!(player instanceof HTMLElement) || !(video instanceof HTMLVideoElement) || !interactionElement) {
    return null;
  }
  if (!player.contains(video) || !player.contains(interactionElement)) {
    return null;
  }
  return { video, interactionElement };
}

function registerPlaybackFixture(fixture: PlaybackFixtureBinding): void {
  const document = fixture.video.ownerDocument;
  requireFixture(document);
  if (fixture.interactionElement.ownerDocument !== document) {
    throw new Error("Playback fixture nodes must belong to the same document.");
  }
  registeredPlaybackFixtures.set(document, fixture);
}

export const textSourceTestBridge: TextSourceTestBridge = {
  activation: "synthetic-test",
  isFixture,
  createPageContext,
  createLocator,
  createPlaybackBinding,
  registerPlaybackFixture
};

type TestBridgeGlobal = typeof globalThis & {
  __OWH_TEXT_SOURCE_TEST_BRIDGE__?: TextSourceTestBridge;
};

(globalThis as TestBridgeGlobal).__OWH_TEXT_SOURCE_TEST_BRIDGE__ = textSourceTestBridge;
