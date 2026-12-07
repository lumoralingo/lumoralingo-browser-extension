import { describe, expect, test, vi } from "vitest";
import {
  TEXT_SOURCE_RUNTIME_VERSION,
  YouTubePageSession,
  YouTubeVideoSession,
  classifyYouTubeInvalidation,
  createTextSourceRuntime,
  textSourceRuntimeApi
} from "../../apps/extension/runtime-src/index.js";
import type { YouTubeLocator } from "../../packages/text-source-adapters/src/index.js";

class EmptyLocator implements YouTubeLocator {
  findPrimaryPlayer(): HTMLElement | null {
    return null;
  }

  findPrimaryVideo(): HTMLVideoElement | null {
    return null;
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

function runtimeEnvironment(): { readonly window: Window; readonly document: Document } {
  const window = {
    top: null,
    addEventListener() {},
    removeEventListener() {},
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (callback: () => void, delay: number) => globalThis.setTimeout(callback, delay),
    clearTimeout: (handle: number) => globalThis.clearTimeout(handle),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {}
  } as unknown as Window;
  const document = {
    defaultView: window,
    documentElement: {},
    hidden: false,
    fullscreenElement: null,
    location: {
      href: "https://www.youtube.com/watch?v=fixture",
      protocol: "https:",
      hostname: "www.youtube.com",
      pathname: "/watch",
      search: "?v=fixture"
    },
    addEventListener() {},
    removeEventListener() {}
  } as unknown as Document;
  return { window, document };
}

class RuntimeElement {
  readonly childNodes: RuntimeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: CSSStyleDeclaration;
  parentElement: RuntimeElement | null = null;
  isConnected = true;

  constructor() {
    const styles = new Map<string, string>();
    this.style = new Proxy({} as CSSStyleDeclaration, {
      get: (_target, property) => {
        if (property === "setProperty") {
          return (name: string, value: string) => styles.set(name, value);
        }
        return styles.get(String(property)) ?? "";
      },
      set: (_target, property, value) => {
        styles.set(String(property), String(value));
        return true;
      }
    });
  }

  append(...nodes: RuntimeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      node.isConnected = true;
      this.childNodes.push(node);
    }
  }

  remove(): void {
    this.isConnected = false;
    if (this.parentElement) {
      const index = this.parentElement.childNodes.indexOf(this);
      if (index >= 0) {
        this.parentElement.childNodes.splice(index, 1);
      }
    }
    this.parentElement = null;
  }

  replaceChildren(...nodes: RuntimeElement[]): void {
    for (const child of this.childNodes.splice(0)) {
      child.parentElement = null;
      child.isConnected = false;
    }
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  querySelectorAll<T extends Element>(): T[] {
    return [];
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

class DeferredPauseVideo {
  paused = false;
  ended = false;
  seeking = false;
  error: MediaError | null = null;
  currentSrc = "fixture";
  isConnected = true;
  pauseCalls = 0;
  playCalls = 0;
  private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  constructor(
    private readonly window: Window,
    private readonly pauseEventDelayMs = 10
  ) {}

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    this.window.setTimeout(() => this.emit("pause"), this.pauseEventDelayMs);
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    this.emit("play");
    return Promise.resolve();
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListenerOrEventListenerObject>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.get(type)?.delete(listener);
  }

  private emit(type: string): void {
    const event = { type, target: this } as unknown as Event;
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
  }
}

function generationHarness(): {
  readonly runtime: ReturnType<typeof createTextSourceRuntime>;
  readonly session: YouTubeVideoSession;
  readonly video: DeferredPauseVideo;
  readonly window: Window;
  readonly document: Document;
  readonly hooks: { onSurfaceMutation(): void };
  readonly sourceStartCount: () => number;
} {
  const environment = runtimeEnvironment();
  const documentRoot = new RuntimeElement();
  const document = {
    ...environment.document,
    defaultView: environment.window,
    documentElement: documentRoot,
    activeElement: null,
    createElement: () => new RuntimeElement()
  } as unknown as Document;
  const runtime = createTextSourceRuntime({
    window: environment.window,
    document,
    config: { siteEnabled: true, youtubeCaptionsEnabled: true, buildMode: "test" },
    core: { findTextMatches: () => [] },
    locator: new EmptyLocator(),
    isTopFrame: true
  });
  const runtimeDiagnostics = (runtime as unknown as { runtimeDiagnostics: unknown }).runtimeDiagnostics;
  const video = new DeferredPauseVideo(environment.window);
  const player = new RuntimeElement();
  let hooks: { onSurfaceMutation(): void } | null = null;
  let sourceStartCount = 0;
  let sourceGeneration = 0;
  const session = new YouTubeVideoSession({
    video,
    player,
    videoGeneration: 1,
    routeKey: "fixture-route",
    page: {
      window: environment.window,
      document,
      location: {} as never,
      isTopFrame: true,
      buildMode: "test",
      pageGeneration: 1,
      siteEnabled: true,
      features: { youtubeCaptionsEnabled: true },
      signal: new AbortController().signal
    },
    locator: new EmptyLocator(),
    boundary: { route: { routeKey: "fixture-route" } },
    claims: {},
    targets: {},
    matcher: { current: null, subscribe: () => () => undefined },
    core: { findTextMatches: () => [] },
    frames: { request: () => 1, cancel() {} },
    runtimeDiagnostics,
    allocateSourceGeneration: () => ++sourceGeneration,
    sourceFactory: (context: { session: object }, creationHooks: { onSurfaceMutation(): void }) => {
      hooks = creationHooks;
      sourceStartCount += 1;
      return {
        start: () => ({
          token: context.session,
          diagnostics: {
            observers: 0,
            listeners: 0,
            pendingTimers: 0,
            reconcileCount: 0,
            mutationBatchCount: 0,
            relevantMutationBatchCount: 0,
            ignoredMutationBatchCount: 0
          },
          dispose() {}
        })
      };
    },
    ui: {},
    onPortal() {}
  } as never);
  const internals = session as unknown as {
    activeMediaEpoch: number;
    startGeneration(): void;
  };
  internals.activeMediaEpoch = 1;
  internals.startGeneration();
  if (!hooks) {
    throw new Error("The source mutation hook was not installed");
  }
  return {
    runtime,
    session,
    video,
    window: environment.window,
    document,
    hooks,
    sourceStartCount: () => sourceStartCount
  };
}

describe("text source runtime API", () => {
  test("publishes only the route classifier and runtime factory globally", () => {
    expect(TEXT_SOURCE_RUNTIME_VERSION).toBe("1.0.0");
    expect(Object.keys(textSourceRuntimeApi).sort()).toEqual([
      "classifyYouTubeRoute",
      "createTextSourceRuntime"
    ]);
    expect(globalThis.__OWH_TEXT_SOURCE_RUNTIME__).toBe(textSourceRuntimeApi);
  });

  test("classifies visual, recoverable infrastructure, media and terminal invalidations", () => {
    expect(classifyYouTubeInvalidation("caption-revision-changed")).toBe("visual");
    expect(classifyYouTubeInvalidation("video-loss-pending")).toBe("infrastructure-pending");
    expect(classifyYouTubeInvalidation("binding-recovered")).toBe("infrastructure-recovered");
    expect(classifyYouTubeInvalidation("route-key-changed")).toBe("media-boundary");
    expect(classifyYouTubeInvalidation("page-dispose")).toBe("terminal");
  });

  test("starts from injected document/config/core/UI dependencies without a content-script import", () => {
    const environment = runtimeEnvironment();
    const onSessionStateChange = vi.fn();
    const runtime = createTextSourceRuntime({
      ...environment,
      config: { siteEnabled: true, youtubeCaptionsEnabled: true, buildMode: "test" },
      core: { findTextMatches: () => [] },
      locator: new EmptyLocator(),
      isTopFrame: true,
      ui: { onSessionStateChange }
    });

    runtime.start();
    const activeSnapshot = runtime.snapshot;
    expect(activeSnapshot).toMatchObject({
      started: true,
      routeEligible: true,
      effectiveSourceDesired: true,
      state: "DISCOVERING_PLAYER",
      playerReserved: false
    });
    expect(activeSnapshot.resources).toMatchObject({
      sessionObservers: 0,
      sourceObservers: 0,
      sessionListeners: 12,
      pendingTimers: 2,
      pendingRaf: 0,
      geometryLoopActive: false,
      portalNodes: 0,
      overlayNodes: 0,
      activeLease: 0
    });
    expect(activeSnapshot.counters).toMatchObject({
      pageReconcileCount: 1,
      disposedSessionCount: 0,
      maxPendingRafPerScheduler: 0
    });
    expect(activeSnapshot.stableMediaKey).toMatchObject({
      site: "youtube",
      routeMediaKey: "https://www.youtube.com/watch?v=fixture",
      contentEpoch: 1
    });
    expect(activeSnapshot.infrastructureIdentity).toMatchObject({
      pageGeneration: 1,
      playerGeneration: expect.any(Number),
      portalId: null
    });
    expect(runtime.acquireLookupPlaybackIntent("lookup-intent-1", activeSnapshot.stableMediaKey)).toBe(true);
    expect(runtime.snapshot.lookupPlaybackIntent).toMatchObject({
      intentId: "lookup-intent-1",
      state: "HANDOFF_PENDING"
    });
    expect(runtime.releaseLookupPlaybackIntent(
      "lookup-intent-1",
      activeSnapshot.stableMediaKey,
      "test-release"
    )).toBe(true);
    expect(runtime.snapshot.lookupPlaybackIntent).toBeNull();
    expect(runtime.scanGuard.shouldSkip({} as Node).reason).toBe("watch-boundary-pending");

    runtime.updateConfig({ siteEnabled: true, youtubeCaptionsEnabled: false, buildMode: "test" });
    expect(runtime.snapshot.effectiveSourceDesired).toBe(false);
    expect(onSessionStateChange).toHaveBeenCalledWith("ELIGIBLE_DISABLED");
    runtime.dispose();
    expect(runtime.snapshot.resources).toEqual({
      sessionObservers: 0,
      sourceObservers: 0,
      sessionListeners: 0,
      pendingTimers: 0,
      pendingRaf: 0,
      geometryLoopActive: false,
      portalNodes: 0,
      overlayNodes: 0,
      activeLease: 0
    });
  });

  test("reconciles the page session when the route boundary hands off to the active SPA player", async () => {
    const environment = runtimeEnvironment();
    const retainedPlayer = {
      isConnected: true,
      querySelectorAll: () => []
    } as unknown as HTMLElement;
    const activePlayer = {
      isConnected: true,
      querySelectorAll: () => []
    } as unknown as HTMLElement;
    const activeVideo = { paused: false, ended: false } as HTMLVideoElement;
    let locatedPlayer = retainedPlayer;
    let exposeActiveVideo = false;
    const locator: YouTubeLocator = {
      findPrimaryPlayer: () => locatedPlayer,
      findPrimaryVideo: (player) =>
        player === activePlayer && exposeActiveVideo ? activeVideo : null,
      findVisibleCaptionWindows: () => [],
      findVisualLines: () => [],
      isAdShowing: () => false,
      findFullscreenPortalHost: () => null
    };
    const runtime = createTextSourceRuntime({
      ...environment,
      config: { siteEnabled: true, youtubeCaptionsEnabled: true, buildMode: "test" },
      core: { findTextMatches: () => [] },
      locator,
      isTopFrame: true
    });
    runtime.start();
    await Promise.resolve();
    const reconcileCount = runtime.snapshot.counters.pageReconcileCount;
    const pageSessionBefore = (runtime as unknown as { pageSession: unknown }).pageSession;

    locatedPlayer = activePlayer;
    exposeActiveVideo = true;
    runtime.scanGuard.refreshSynchronously();
    exposeActiveVideo = false;
    locatedPlayer = retainedPlayer;
    await Promise.resolve();
    await Promise.resolve();

    expect(runtime.scanGuard.player).toBe(activePlayer);
    expect((runtime as unknown as { pageSession: unknown }).pageSession).not.toBe(pageSessionBefore);
    expect(runtime.snapshot.counters.pageReconcileCount).toBeGreaterThan(reconcileCount);
    runtime.dispose();
  });

  test("does not publish transient PLAYER_BOUND states on active reconciles", () => {
    const environment = runtimeEnvironment();
    const player = {
      isConnected: true,
      querySelectorAll: () => []
    } as unknown as HTMLElement;
    const video = {} as HTMLVideoElement;
    const states: string[] = [];
    const pageSession = new YouTubePageSession({
      page: {
        window: environment.window,
        document: environment.document,
        location: {
          href: "http://127.0.0.1/cases/youtube-captions.html",
          protocol: "http:",
          hostname: "127.0.0.1",
          pathname: "/cases/youtube-captions.html",
          search: ""
        },
        isTopFrame: true,
        buildMode: "test",
        pageGeneration: 1,
        siteEnabled: true,
        features: { youtubeCaptionsEnabled: true },
        signal: new AbortController().signal
      },
      routeKey: "fixture-route",
      locator: {
        findPrimaryPlayer: () => player,
        findPrimaryVideo: () => video,
        findVisibleCaptionWindows: () => [],
        findVisualLines: () => [],
        isAdShowing: () => false,
        findFullscreenPortalHost: () => null
      },
      boundary: {
        route: { routeKey: "fixture-route" },
        reservePlayer() {}
      },
      ui: { onSessionStateChange: (state: string) => states.push(state) },
      onInvalidated() {},
      onPortal() {}
    } as never);
    pageSession.videoSession = {
      video,
      setAdPhase() {},
      resume() {}
    } as unknown as typeof pageSession.videoSession;

    pageSession.reconcile();
    pageSession.reconcile();

    expect(pageSession.state).toBe("VIDEO_ACTIVE");
    expect(states).toEqual(["VIDEO_ACTIVE"]);
  });

  test("hands a passive stale video binding to the newly playing primary video", () => {
    const environment = runtimeEnvironment();
    const player = { isConnected: true } as HTMLElement;
    const retainedVideo = {
      isConnected: true,
      paused: true,
      ended: false
    } as HTMLVideoElement;
    const activeVideo = {
      isConnected: true,
      paused: false,
      ended: false
    } as HTMLVideoElement;
    const pageSession = new YouTubePageSession({
      page: {
        window: environment.window,
        document: environment.document,
        signal: new AbortController().signal
      },
      routeKey: "fixture-route",
      locator: {
        findPrimaryPlayer: () => player,
        findPrimaryVideo: () => activeVideo,
        findVisibleCaptionWindows: () => [],
        findVisualLines: () => [],
        isAdShowing: () => false,
        findFullscreenPortalHost: () => null
      },
      boundary: { route: { routeKey: "fixture-route" }, reservePlayer() {} },
      ui: {},
      onInvalidated() {},
      onPortal() {}
    } as never);
    const selectPrimaryVideo = (
      pageSession as unknown as {
        selectPrimaryVideo(player: HTMLElement, forceDiscovery: boolean): HTMLVideoElement | null;
      }
    ).selectPrimaryVideo.bind(pageSession);
    pageSession.videoSession = {
      video: retainedVideo,
      playback: { snapshot: { state: "HELD_PASSIVE", owned: false } }
    } as unknown as typeof pageSession.videoSession;

    expect(selectPrimaryVideo(player, false)).toBe(activeVideo);

    pageSession.videoSession = {
      video: retainedVideo,
      playback: { snapshot: { state: "HELD_OWNED", owned: true } }
    } as unknown as typeof pageSession.videoSession;
    expect(selectPrimaryVideo(player, false)).toBe(retainedVideo);
  });

  test("page mutations dirty paused geometry without making safety reconciles dirty", async () => {
    const environment = runtimeEnvironment();
    let notifyMutation: MutationCallback = () => undefined;
    class FakeMutationObserver {
      constructor(callback: MutationCallback) {
        notifyMutation = callback;
      }

      observe(): void {}
      disconnect(): void {}
      takeRecords(): MutationRecord[] {
        return [];
      }
    }
    (environment.window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver =
      FakeMutationObserver as unknown as typeof MutationObserver;
    const player = {
      nodeType: 1,
      isConnected: true,
      querySelectorAll: () => [],
      matches: () => false,
      closest: () => null
    } as unknown as HTMLElement;
    const video = { isConnected: true, paused: true } as HTMLVideoElement;
    const invalidateGeometry = vi.fn();
    const dispose = vi.fn();
    const findPrimaryPlayer = vi.fn(() => player);
    const pageSession = new YouTubePageSession({
      page: {
        window: environment.window,
        document: environment.document,
        location: {} as never,
        isTopFrame: true,
        buildMode: "test",
        pageGeneration: 1,
        siteEnabled: true,
        features: { youtubeCaptionsEnabled: true },
        signal: new AbortController().signal
      },
      routeKey: "fixture-route",
      locator: {
        findPrimaryPlayer,
        findPrimaryVideo: () => video,
        findVisibleCaptionWindows: () => [],
        findVisualLines: () => [],
        isAdShowing: () => false,
        findFullscreenPortalHost: () => null
      },
      boundary: { route: { routeKey: "fixture-route" }, reservePlayer() {} },
      ui: {},
      onInvalidated() {},
      onPortal() {}
    } as never);
    pageSession.videoSession = {
      video,
      invalidateGeometry,
      setAdPhase() {},
      resume() {},
      dispose,
      updateTeardownResidue() {}
    } as unknown as typeof pageSession.videoSession;
    pageSession.start();
    const discoveryCountAfterStart = findPrimaryPlayer.mock.calls.length;

    const controls = {
      nodeType: 1,
      matches: () => false,
      closest: () => null,
      querySelector: () => null
    } as unknown as HTMLElement;
    notifyMutation(
      [{ type: "attributes", attributeName: "style", target: controls } as unknown as MutationRecord],
      {} as MutationObserver
    );
    await Promise.resolve();
    expect(invalidateGeometry).not.toHaveBeenCalled();
    expect(findPrimaryPlayer).toHaveBeenCalledTimes(discoveryCountAfterStart);

    notifyMutation(
      [{ type: "attributes", attributeName: "style", target: player } as unknown as MutationRecord],
      {} as MutationObserver
    );
    await Promise.resolve();
    expect(invalidateGeometry).toHaveBeenCalledTimes(1);
    expect(invalidateGeometry).toHaveBeenCalledWith("page-mutation");
    expect(findPrimaryPlayer).toHaveBeenCalledTimes(discoveryCountAfterStart);

    pageSession.reconcile();
    expect(invalidateGeometry).toHaveBeenCalledTimes(1);

    const portal = {
      nodeType: 1,
      parentElement: null,
      matches: (selector: string) => selector === "[data-owh-caption-portal]",
      closest: () => null
    } as unknown as Node;
    notifyMutation(
      [{
        type: "childList",
        target: player,
        addedNodes: [portal],
        removedNodes: []
      } as unknown as MutationRecord],
      {} as MutationObserver
    );
    await Promise.resolve();
    expect(invalidateGeometry).toHaveBeenCalledTimes(1);

    pageSession.dispose("test-complete", "abandon");
    expect(dispose).toHaveBeenCalledWith("test-complete", "abandon");
  });

  test("expires a missing player after a bounded grace and invalidates the page session", () => {
    vi.useFakeTimers();
    try {
      const environment = runtimeEnvironment();
      const player = { isConnected: true, querySelectorAll: () => [] } as unknown as HTMLElement;
      const video = { isConnected: true } as HTMLVideoElement;
      let locatedPlayer: HTMLElement | null = player;
      const onInvalidated = vi.fn();
      const detachSurface = vi.fn();
      const pageSession = new YouTubePageSession({
        page: {
          window: environment.window,
          document: environment.document,
          location: {} as never,
          isTopFrame: true,
          buildMode: "test",
          pageGeneration: 1,
          siteEnabled: true,
          features: { youtubeCaptionsEnabled: true },
          signal: new AbortController().signal
        },
        routeKey: "fixture-route",
        locator: {
          findPrimaryPlayer: () => locatedPlayer,
          findPrimaryVideo: () => video,
          findVisibleCaptionWindows: () => [],
          findVisualLines: () => [],
          isAdShowing: () => false,
          findFullscreenPortalHost: () => null
        },
        boundary: { route: { routeKey: "fixture-route" }, reservePlayer() {} },
        ui: {},
        onInvalidated,
        onPortal() {}
      } as never);
      pageSession.videoSession = {
        video,
        detachSurface,
        restoreSurface() {},
        setAdPhase() {},
        resume() {}
      } as unknown as typeof pageSession.videoSession;

      pageSession.reconcile();
      locatedPlayer = null;
      pageSession.reconcile();
      pageSession.reconcile();
      expect(detachSurface).toHaveBeenCalledTimes(1);
      expect(detachSurface).toHaveBeenCalledWith("player-loss-pending");
      vi.advanceTimersByTime(249);
      expect(onInvalidated).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onInvalidated).toHaveBeenCalledWith("player-lost-after-grace");
    } finally {
      vi.useRealTimers();
    }
  });

  test("disposes only the video session after bounded video loss", () => {
    vi.useFakeTimers();
    try {
      const environment = runtimeEnvironment();
      const player = { isConnected: true, querySelectorAll: () => [] } as unknown as HTMLElement;
      const video = { isConnected: true } as HTMLVideoElement;
      let locatedVideo: HTMLVideoElement | null = video;
      const dispose = vi.fn();
      const detachSurface = vi.fn();
      const pageSession = new YouTubePageSession({
        page: {
          window: environment.window,
          document: environment.document,
          location: {} as never,
          isTopFrame: true,
          buildMode: "test",
          pageGeneration: 1,
          siteEnabled: true,
          features: { youtubeCaptionsEnabled: true },
          signal: new AbortController().signal
        },
        routeKey: "fixture-route",
        locator: {
          findPrimaryPlayer: () => player,
          findPrimaryVideo: () => locatedVideo,
          findVisibleCaptionWindows: () => [],
          findVisualLines: () => [],
          isAdShowing: () => false,
          findFullscreenPortalHost: () => null
        },
        boundary: { route: { routeKey: "fixture-route" }, reservePlayer() {} },
        ui: {},
        onInvalidated() {},
        onPortal() {}
      } as never);
      pageSession.videoSession = {
        video,
        detachSurface,
        restoreSurface() {},
        dispose,
        setAdPhase() {},
        resume() {}
      } as unknown as typeof pageSession.videoSession;

      pageSession.reconcile();
      locatedVideo = null;
      pageSession.reconcile();
      pageSession.reconcile();
      expect(detachSurface).toHaveBeenCalledTimes(1);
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

  test("detach immediately suspends geometry, abandons playback, and invalidates UI", () => {
    const environment = runtimeEnvironment();
    const onInvalidate = vi.fn();
    const suspendSurface = vi.fn();
    const setTracking = vi.fn();
    const abandon = vi.fn();
    const videoSession = new YouTubeVideoSession({
      video: { paused: false, ended: false, error: null, currentSrc: "fixture" },
      player: {},
      videoGeneration: 1,
      routeKey: "fixture-route",
      page: { window: environment.window, document: environment.document },
      frames: { request: () => 1, cancel() {} },
      ui: { onInvalidate },
      onPortal() {}
    } as never);
    const internals = videoSession as unknown as {
      renderer: { suspendSurface(reason: string): void } | null;
      geometry: { setTracking(active: boolean): void } | null;
      playback: { abandon(reason: string): void } | null;
    };
    internals.renderer = { suspendSurface };
    internals.geometry = { setTracking };
    internals.playback = { abandon };

    videoSession.detachSurface("video-loss-pending");

    expect(suspendSurface).toHaveBeenCalledWith("video-loss-pending");
    expect(setTracking).toHaveBeenCalledWith(false);
    expect(abandon).toHaveBeenCalledWith("video-loss-pending");
    expect(onInvalidate).toHaveBeenCalledWith("video-loss-pending", {
      classification: "infrastructure-pending"
    });
  });

  test("pending video loss preserves a lookup pause pin and rebinds it on recovery", () => {
    const environment = runtimeEnvironment();
    const onInvalidate = vi.fn();
    const onHandoffPending = vi.fn();
    const onBound = vi.fn();
    const abandon = vi.fn();
    const addHold = vi.fn(() => true);
    const resumeSurface = vi.fn();
    const requestReconcile = vi.fn();
    const invalidate = vi.fn();
    const videoSession = new YouTubeVideoSession({
      video: { paused: true, ended: false, error: null, currentSrc: "fixture" },
      player: {},
      videoGeneration: 1,
      routeKey: "fixture-route",
      page: { window: environment.window, document: environment.document },
      frames: { request: () => 1, cancel() {} },
      getLookupPlaybackIntent: () => ({
        intentId: "lookup-intent-1",
        stableMediaKey: {
          site: "youtube",
          routeMediaKey: "fixture-route",
          contentEpoch: 1,
          key: "youtube:1:fixture-route"
        },
        state: "HELD"
      }),
      onLookupPlaybackHandoffPending: onHandoffPending,
      onLookupPlaybackIntentBound: onBound,
      ui: { onInvalidate },
      onPortal() {}
    } as never);
    const internals = videoSession as unknown as {
      renderer: { suspendSurface(reason: string): void; resumeSurface(reason: string): void };
      geometry: { setTracking(active: boolean): void; invalidate(reason: string): void };
      sourceSession: { requestReconcile(): void };
      playback: { abandon(reason: string): void; addHold: typeof addHold };
    };
    internals.renderer = { suspendSurface: vi.fn(), resumeSurface };
    internals.geometry = { setTracking: vi.fn(), invalidate };
    internals.sourceSession = { requestReconcile };
    internals.playback = { abandon, addHold };

    videoSession.detachSurface("video-loss-pending");
    expect(abandon).not.toHaveBeenCalled();
    expect(onHandoffPending).toHaveBeenCalledWith("lookup-intent-1", "video-loss-pending");
    expect(onInvalidate).toHaveBeenCalledWith("video-loss-pending", {
      classification: "infrastructure-pending"
    });

    videoSession.restoreSurface("binding-recovered");
    expect(resumeSurface).toHaveBeenCalledWith("binding-recovered");
    expect(requestReconcile).toHaveBeenCalled();
    expect(addHold).toHaveBeenCalledWith(
      "lookup-operation",
      expect.objectContaining({ interactionId: "lookup-intent-1" }),
      true
    );
    expect(onBound).toHaveBeenCalledWith("lookup-intent-1");
    expect(onInvalidate).toHaveBeenLastCalledWith("binding-recovered", {
      classification: "infrastructure-recovered"
    });
  });

  test("coordinator invalidation cancels arming even without an active lease", () => {
    const environment = runtimeEnvironment();
    const release = vi.fn();
    const abandon = vi.fn();
    const onInvalidate = vi.fn();
    const videoSession = new YouTubeVideoSession({
      video: { paused: false, ended: false, error: null, currentSrc: "fixture" },
      player: {},
      videoGeneration: 1,
      routeKey: "fixture-route",
      page: { window: environment.window, document: environment.document },
      frames: { request: () => 1, cancel() {} },
      ui: { onInvalidate },
      onPortal() {}
    } as never);
    const internals = videoSession as unknown as {
      playback: { activeLease: null; release(reason: string, immediate: boolean): void; abandon(reason: string): void };
      handleCoordinatorInvalidation(reason: string): void;
    };
    internals.playback = { activeLease: null, release, abandon };

    internals.handleCoordinatorInvalidation("active-matcher-target-removed");
    expect(release).toHaveBeenCalledWith("active-matcher-target-removed", true);
    expect(onInvalidate).toHaveBeenCalledWith("active-matcher-target-removed", {
      classification: "visual"
    });

    internals.handleCoordinatorInvalidation("caption-mutation");
    expect(release).toHaveBeenCalledWith("caption-mutation", false);

    internals.handleCoordinatorInvalidation("route-change");
    expect(abandon).toHaveBeenCalledWith("route-change");
  });

  test("coordinator invalidation preserves a lookup-operation hold until a hard boundary", () => {
    const environment = runtimeEnvironment();
    const release = vi.fn();
    const abandon = vi.fn();
    const onInvalidate = vi.fn();
    const onHandoffPending = vi.fn();
    const videoSession = new YouTubeVideoSession({
      video: { paused: true, ended: false, error: null, currentSrc: "fixture" },
      player: {},
      videoGeneration: 1,
      routeKey: "fixture-route",
      page: { window: environment.window, document: environment.document },
      frames: { request: () => 1, cancel() {} },
      getLookupPlaybackIntent: () => ({
        intentId: "lookup-intent-1",
        stableMediaKey: {
          site: "youtube",
          routeMediaKey: "fixture-route",
          contentEpoch: 1,
          key: "youtube:1:fixture-route"
        },
        state: "HELD"
      }),
      onLookupPlaybackHandoffPending: onHandoffPending,
      ui: { onInvalidate },
      onPortal() {}
    } as never);
    const internals = videoSession as unknown as {
      playback: {
        snapshot: { holdReasons: string[] };
        release(reason: string, immediate: boolean): void;
        abandon(reason: string): void;
      };
      handleCoordinatorInvalidation(reason: string): void;
    };
    internals.playback = {
      snapshot: { holdReasons: ["lookup-operation"] },
      release,
      abandon
    };

    internals.handleCoordinatorInvalidation("caption-mutation");
    internals.handleCoordinatorInvalidation("caption-revision-changed");
    internals.handleCoordinatorInvalidation("active-matcher-target-removed");
    expect(release).not.toHaveBeenCalled();
    expect(onInvalidate).toHaveBeenCalledTimes(3);

    internals.handleCoordinatorInvalidation("video-loss-pending");
    expect(onHandoffPending).toHaveBeenCalledWith("lookup-intent-1", "video-loss-pending");
    expect(abandon).not.toHaveBeenCalled();

    internals.handleCoordinatorInvalidation("route-change");
    expect(abandon).toHaveBeenCalledWith("route-change");
  });

  test("a caption mutation before the 100ms hover intent cancels arming", () => {
    vi.useFakeTimers();
    const harness = generationHarness();
    try {
      const playback = harness.session.playback!;
      playback.pointerEnter(harness.session.holdOwner("target-1"));
      vi.advanceTimersByTime(99);

      harness.hooks.onSurfaceMutation();
      vi.advanceTimersByTime(1);

      expect(harness.video.pauseCalls).toBe(0);
      expect(playback.state).toBe("IDLE");
      expect(playback.pendingTimerCount).toBe(0);
    } finally {
      harness.session.dispose("test-complete", "abandon");
      harness.runtime.dispose();
      vi.useRealTimers();
    }
  });

  test("immediate lookup release resumes without the leave grace", async () => {
    vi.useFakeTimers();
    const harness = generationHarness();
    try {
      expect(harness.session.acquireLookupPlaybackIntent("lookup-immediate")).toBe(true);
      expect(harness.video.pauseCalls).toBe(1);

      expect(harness.session.releaseLookupPlaybackIntent(
        "lookup-immediate",
        "outside-dismiss",
        true
      )).toBeUndefined();
      expect(harness.video.playCalls).toBe(0);

      await vi.advanceTimersByTimeAsync(10);
      expect(harness.video.playCalls).toBe(1);
      expect(harness.session.playback?.state).toBe("IDLE");
    } finally {
      harness.session.dispose("test-complete", "abandon");
      harness.runtime.dispose();
      vi.useRealTimers();
    }
  });

  test("same-media source generation restart rebinds a lookup pin without calling play", () => {
    const harness = generationHarness();
    const onBound = vi.fn();
    const onHandoffPending = vi.fn();
    const intent = {
      intentId: "lookup-intent-source-restart",
      stableMediaKey: {
        site: "youtube" as const,
        routeMediaKey: "fixture-route",
        contentEpoch: 1,
        key: "youtube:1:fixture-route"
      },
      state: "HELD" as const
    };
    const internals = harness.session as unknown as {
      options: {
        getLookupPlaybackIntent?: () => typeof intent;
        onLookupPlaybackIntentBound?: (intentId: string) => void;
        onLookupPlaybackHandoffPending?: (intentId: string, reason: string) => void;
      };
      stopGeneration(reason: string, mode: "conditional" | "abandon"): void;
      startGeneration(): void;
    };
    internals.options.getLookupPlaybackIntent = () => intent;
    internals.options.onLookupPlaybackIntentBound = onBound;
    internals.options.onLookupPlaybackHandoffPending = onHandoffPending;

    expect(harness.session.acquireLookupPlaybackIntent(intent.intentId)).toBe(true);
    expect(harness.video.pauseCalls).toBe(1);
    internals.stopGeneration("source-restart", "abandon");
    expect(onHandoffPending).toHaveBeenCalledWith(intent.intentId, "source-restart");
    expect(harness.video.playCalls).toBe(0);

    internals.startGeneration();
    expect(harness.sourceStartCount()).toBe(2);
    expect(onBound).toHaveBeenLastCalledWith(intent.intentId);
    expect(harness.video.playCalls).toBe(0);
    harness.session.dispose("test-complete", "abandon");
    harness.runtime.dispose();
  });

  test("conditional page disposal settles an asynchronous pause with one resume and no residue", async () => {
    vi.useFakeTimers();
    const harness = generationHarness();
    try {
      const playback = harness.session.playback!;
      playback.addHold("highlight-focus", harness.session.holdOwner("target-1"));
      expect(harness.video.pauseCalls).toBe(1);
      expect(playback.pendingOperation?.type).toBe("pause");

      const pageSession = new YouTubePageSession({
        page: {
          window: harness.window,
          document: harness.document,
          signal: new AbortController().signal
        },
        routeKey: "fixture-route",
        ui: {},
        onPortal() {}
      } as never);
      pageSession.videoSession = harness.session;
      pageSession.dispose("feature-disabled", "conditional");
      expect(harness.video.playCalls).toBe(0);

      await vi.advanceTimersByTimeAsync(10);
      await Promise.resolve();

      expect(harness.video.playCalls).toBe(1);
      expect(harness.runtime.snapshot.teardown.lastDisposedSessionResidue).toEqual({
        observers: 0,
        listeners: 0,
        timers: 0,
        raf: 0,
        overlayNodes: 0,
        activeLease: 0
      });
    } finally {
      harness.runtime.dispose();
      vi.useRealTimers();
    }
  });

  test.each(["media epoch", "video"] as const)(
    "does not resume a conditional pause after the %s identity changes",
    async (changedIdentity) => {
      vi.useFakeTimers();
      const harness = generationHarness();
      try {
        harness.session.playback!.addHold(
          "highlight-focus",
          harness.session.holdOwner("target-1")
        );
        harness.session.dispose("feature-disabled", "conditional");
        if (changedIdentity === "media epoch") {
          (harness.session as unknown as { activeMediaEpoch: number }).activeMediaEpoch += 1;
        } else {
          (harness.session as unknown as { video: HTMLVideoElement }).video =
            {} as HTMLVideoElement;
        }

        await vi.advanceTimersByTimeAsync(10);
        await Promise.resolve();

        expect(harness.video.playCalls).toBe(0);
        expect(harness.runtime.snapshot.teardown.lastDisposedSessionResidue).toEqual({
          observers: 0,
          listeners: 0,
          timers: 0,
          raf: 0,
          overlayNodes: 0,
          activeLease: 0
        });
      } finally {
        harness.runtime.dispose();
        vi.useRealTimers();
      }
    }
  );

  test("does not overlap a new generation with a retiring pause controller", async () => {
    vi.useFakeTimers();
    const harness = generationHarness();
    try {
      harness.session.playback!.addHold(
        "highlight-focus",
        harness.session.holdOwner("target-1")
      );
      const internals = harness.session as unknown as {
        startGeneration(): void;
        stopGeneration(reason: string, mode: "conditional" | "abandon"): void;
      };
      internals.stopGeneration("feature-disabled", "conditional");
      internals.startGeneration();
      expect(harness.sourceStartCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(10);
      await Promise.resolve();

      expect(harness.video.playCalls).toBe(1);
      expect(harness.sourceStartCount()).toBe(2);
    } finally {
      harness.session.dispose("test-complete", "abandon");
      harness.runtime.dispose();
      vi.useRealTimers();
    }
  });

  test("feature-off disposal clears PageSession and VideoSession resource residue", async () => {
    const environment = runtimeEnvironment();
    const runtime = createTextSourceRuntime({
      ...environment,
      config: { siteEnabled: true, youtubeCaptionsEnabled: true, buildMode: "test" },
      core: { findTextMatches: () => [] },
      locator: new EmptyLocator(),
      isTopFrame: true
    });
    const runtimeDiagnostics = (runtime as unknown as { runtimeDiagnostics: unknown }).runtimeDiagnostics;
    const callbacks = new Map<number, FrameRequestCallback>();
    let frameHandle = 0;
    const video = {
      currentSrc: "fixture",
      paused: false,
      ended: false,
      error: null,
      addEventListener() {},
      removeEventListener() {}
    } as unknown as HTMLVideoElement;
    const videoSession = new YouTubeVideoSession({
      video,
      player: { addEventListener() {}, removeEventListener() {} },
      videoGeneration: 1,
      routeKey: "fixture-route",
      page: { window: environment.window, document: environment.document },
      frames: {
        request(callback: FrameRequestCallback) {
          callbacks.set(++frameHandle, callback);
          return frameHandle;
        },
        cancel(handle: number) {
          callbacks.delete(handle);
        }
      },
      runtimeDiagnostics,
      ui: {},
      onPortal() {}
    } as never);
    let sourceLive = true;
    let schedulerRaf = 1;
    let geometryRaf = 1;
    let overlayNodes = 3;
    let playbackListeners = 5;
    let playbackTimers = 1;
    let activeLease = 1;
    let portalConnected = true;
    const sourceToken = {
      sourceId: "youtube-captions" as const,
      sourceSessionId: "source-1",
      sourceGeneration: 1
    };
    const sourceSession = {
      token: sourceToken,
      get diagnostics() {
        return sourceLive
          ? {
              observers: 1,
              listeners: 2,
              pendingTimers: 1,
              reconcileCount: 3,
              mutationBatchCount: 2,
              relevantMutationBatchCount: 1,
              ignoredMutationBatchCount: 1
            }
          : {
              observers: 0,
              listeners: 0,
              pendingTimers: 0,
              reconcileCount: 3,
              mutationBatchCount: 2,
              relevantMutationBatchCount: 1,
              ignoredMutationBatchCount: 1
            };
      },
      dispose() {
        sourceLive = false;
      }
    };
    const internals = videoSession as unknown as {
      sourceToken: typeof sourceToken | null;
      sourceAbort: AbortController | null;
      sourceSession: typeof sourceSession | null;
      scheduler: object | null;
      geometry: object | null;
      renderer: object | null;
      playback: object | null;
      portal: object | null;
      resizeObserver: object | null;
      listenerCountValue: number;
      mediaEpochs: { signal(change: object): void };
    };
    internals.sourceToken = sourceToken;
    internals.sourceAbort = new AbortController();
    internals.sourceSession = sourceSession;
    internals.scheduler = {
      get pendingRafCount() {
        return schedulerRaf;
      },
      maxPendingRafCount: 1,
      dispose() {
        schedulerRaf = 0;
      }
    };
    internals.geometry = {
      get pendingRafCount() {
        return geometryRaf;
      },
      maxPendingRafCount: 1,
      trackingActive: true,
      dispose() {
        geometryRaf = 0;
      }
    };
    internals.renderer = {
      get mountedNodeCount() {
        return overlayNodes;
      },
      dispose() {
        overlayNodes = 0;
      }
    };
    internals.playback = {
      get listenerCount() {
        return playbackListeners;
      },
      get pendingTimerCount() {
        return playbackTimers;
      },
      get activeLeaseCount() {
        return activeLease;
      },
      release() {
        playbackTimers = 0;
        activeLease = 0;
      },
      whenSettled: () => Promise.resolve(),
      dispose() {
        playbackListeners = 0;
      }
    };
    internals.portal = {
      root: {
        get isConnected() {
          return portalConnected;
        }
      },
      dispose() {
        portalConnected = false;
      }
    };
    internals.resizeObserver = { disconnect() {} };
    internals.listenerCountValue = 12;
    internals.mediaEpochs.signal({ currentSrcHint: "next" });

    const pageSession = new YouTubePageSession({
      page: {
        window: environment.window,
        document: environment.document,
        signal: new AbortController().signal
      },
      routeKey: "fixture-route",
      runtimeDiagnostics,
      ui: {},
      onPortal() {}
    } as never);
    const pageInternals = pageSession as unknown as {
      observer: { disconnect(): void } | null;
      safetyTimer: number | null;
      playerLossTimer: number | null;
      videoLossTimer: number | null;
      listenerCountValue: number;
    };
    pageInternals.observer = { disconnect() {} };
    pageInternals.safetyTimer = 1;
    pageInternals.playerLossTimer = 2;
    pageInternals.videoLossTimer = 3;
    pageInternals.listenerCountValue = 4;
    pageSession.videoSession = videoSession;

    expect(pageSession.resourceDiagnostics).toMatchObject({
      sessionObservers: 3,
      sourceObservers: 1,
      sessionListeners: 23,
      pendingTimers: 5,
      pendingRaf: 3,
      geometryLoopActive: true,
      portalNodes: 1,
      overlayNodes: 3,
      activeLease: 1
    });

    pageSession.dispose("feature-disabled", "conditional");
    expect(runtime.snapshot.teardown.lastDisposedSessionResidue.listeners).toBe(5);
    await Promise.resolve();

    expect(runtime.snapshot.teardown.lastDisposedSessionResidue).toEqual({
      observers: 0,
      listeners: 0,
      timers: 0,
      raf: 0,
      overlayNodes: 0,
      activeLease: 0
    });
  });
});
