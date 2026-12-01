import {
  ProductionYouTubeLocator,
  createYouTubeCaptionSource,
  decideYouTubeSupport,
  type AdapterRuntimeContext,
  type BuildMode,
  type CaptionFrameSnapshot,
  type CaptionOverlayRenderer,
  type CaptionSourceHealth,
  type CaptionUiPortal,
  type CoreHighlighterApi,
  type GeometrySnapshot,
  type MatcherSnapshot,
  type MediaBinding,
  type PageContext,
  type RendererUpdateResult,
  type SourceSessionToken,
  type TextSourceSession,
  type TextSourceSessionDiagnostics,
  type WordActionPolicy,
  type YouTubeCaptionSource,
  type YouTubeLocator
} from "../../../packages/text-source-adapters/src/index.js";
import {
  CaptionGeometryScheduler,
  RangeCaptionOverlayRenderer,
  SegmentCoordinatorImpl,
  createCaptionUiPortal
} from "./caption.js";
import { ImmutableMatcherController, InteractionTargetRegistryImpl } from "./interaction.js";
import { onboardingPracticeScenario } from "./onboarding-document.js";
import {
  PlaybackLeaseController,
  type HoldOwner,
  type InteractionHoldReason,
  type MediaLeaseProvenance,
  type PlaybackLeaseSnapshot
} from "./playback.js";
import {
  LegacyCaptionTakeoverController,
  SourceClaimRegistryImpl,
  YouTubeRouteBoundaryController,
  type BoundaryState
} from "./route.js";
import {
  MediaEpochController,
  ReconcileScheduler,
  type AnimationFrameClock,
  type MediaEpochTransition,
  type SemanticMediaTuple
} from "./scheduling.js";
import {
  YoutubePlaybackActivityTracker,
  type PlaybackActivityDelta,
  type YoutubePlaybackActivityTrackerSnapshot
} from "./activity.js";

export interface YouTubeRuntimeConfig {
  readonly siteEnabled: boolean;
  readonly youtubeCaptionsEnabled: boolean;
  readonly youtubePlaybackTrackingEnabled?: boolean;
  readonly lumoraSignedIn?: boolean;
  readonly lumoraSessionVersion?: string;
  readonly buildMode?: BuildMode;
}

export type YouTubePageSessionState =
  | "UNSUPPORTED"
  | "ELIGIBLE_DISABLED"
  | "DISCOVERING_PLAYER"
  | "PLAYER_BOUND"
  | "DISCOVERING_VIDEO"
  | "VIDEO_ACTIVE"
  | "SUSPENDED_AD"
  | "SUSPENDED_PIP"
  | "SUSPENDED_HIDDEN"
  | "DISPOSED";

export const PLAYER_LOSS_GRACE_MS = 250;
export const VIDEO_LOSS_GRACE_MS = 150;
const CAPTION_BLOCK_HOVER_ID = "caption-block-hover";

export type InvalidationClass =
  | "visual"
  | "infrastructure-pending"
  | "infrastructure-recovered"
  | "media-boundary"
  | "terminal";

export interface RuntimeInvalidationDetail {
  readonly classification: InvalidationClass;
}

export function classifyYouTubeInvalidation(reason: string): InvalidationClass {
  if ([
    "pagehide",
    "page-hidden",
    "document-hidden",
    "freeze",
    "page-dispose",
    "site-disabled",
    "feature-disabled",
    "media-error",
    "ended"
  ].includes(reason)) {
    return "terminal";
  }
  if ([
    "route-change",
    "route-key-changed",
    "yt-navigate-start",
    "popstate",
    "ad-start",
    "pip-start",
    "media-epoch-changed"
  ].includes(reason)) {
    return "media-boundary";
  }
  if (
    reason === "player-loss-pending" ||
    reason === "video-loss-pending" ||
    reason === "player-replaced" ||
    reason === "video-replaced" ||
    reason === "player-lost-after-grace" ||
    reason === "video-lost-after-grace" ||
    reason === "coordinator-disposed" ||
    reason.startsWith("source-")
  ) {
    return "infrastructure-pending";
  }
  if (reason === "binding-recovered" || reason.endsWith("-recovered")) {
    return "infrastructure-recovered";
  }
  return "visual";
}

function emitRuntimeInvalidation(ui: YouTubeRuntimeUiHooks, reason: string): void {
  ui.onInvalidate?.(reason, Object.freeze({
    classification: classifyYouTubeInvalidation(reason)
  }));
}

export interface YouTubeRuntimeUiHooks {
  readonly onPortalChange?: (portal: CaptionUiPortal | null) => void;
  readonly onFrame?: (frame: CaptionFrameSnapshot | null, result?: RendererUpdateResult) => void;
  readonly onGeometry?: (
    snapshot: GeometrySnapshot,
    durationMs: number,
    reasons: readonly string[]
  ) => void;
  readonly onBoundaryChange?: (previousState: BoundaryState, currentState: BoundaryState) => void;
  readonly onInvalidate?: (reason: string, detail?: RuntimeInvalidationDetail) => void;
  readonly onHealth?: (health: CaptionSourceHealth) => void;
  readonly onPlaybackChange?: (snapshot: PlaybackLeaseSnapshot) => void;
  readonly onActivityChange?: (snapshot: YoutubePlaybackActivityTrackerSnapshot) => void;
  readonly onSessionStateChange?: (state: YouTubePageSessionState) => void;
  readonly onError?: (error: unknown) => void;
}

export interface CaptionSourceCreationHooks {
  readonly onSurfaceMutation: (kind?: "content" | "geometry") => boolean | void;
}

export interface CreateTextSourceRuntimeOptions {
  readonly document: Document;
  readonly window?: Window;
  readonly config: YouTubeRuntimeConfig;
  readonly core: CoreHighlighterApi;
  readonly matcher?: MatcherSnapshot;
  readonly locator?: YouTubeLocator;
  readonly frames?: AnimationFrameClock;
  readonly now?: () => number;
  readonly isTopFrame?: boolean;
  readonly ui?: YouTubeRuntimeUiHooks;
  readonly sourceFactory?: (
    context: AdapterRuntimeContext,
    hooks: CaptionSourceCreationHooks
  ) => YouTubeCaptionSource;
  readonly recordYoutubeActivity?: (delta: PlaybackActivityDelta) => Promise<unknown> | unknown;
  readonly testBridge?: TextSourceRuntimeTestBridge;
}

export interface TextSourceRuntimeTestBridge {
  readonly activation: "synthetic-test";
  isFixture(document: Document): boolean;
  createPageContext(document: Document): PageContext;
  createLocator(document: Document): YouTubeLocator;
}

export interface StableMediaKey {
  readonly site: "youtube" | "synthetic-youtube" | "onboarding";
  readonly routeMediaKey: string;
  readonly contentEpoch: number;
  readonly key: string;
}

export interface InfrastructureIdentity {
  readonly pageGeneration: number;
  readonly playerGeneration: number;
  readonly videoGeneration: number;
  readonly sourceGeneration: number;
  readonly portalId: string | null;
  readonly surfaceEpoch: number | null;
}

export interface LookupPlaybackIntentSnapshot {
  readonly intentId: string;
  readonly stableMediaKey: StableMediaKey;
  readonly state: "HELD" | "HANDOFF_PENDING" | "OVERRIDDEN";
}

export interface YouTubeRuntimeSnapshot {
  readonly started: boolean;
  readonly routeEligible: boolean;
  readonly effectiveSourceDesired: boolean;
  readonly state: YouTubePageSessionState;
  readonly pageGeneration: number;
  readonly videoGeneration: number;
  readonly mediaEpoch: number;
  readonly sourceGeneration: number;
  readonly stableMediaKey: StableMediaKey;
  readonly infrastructureIdentity: InfrastructureIdentity;
  readonly lookupPlaybackIntent: LookupPlaybackIntentSnapshot | null;
  readonly playerReserved: boolean;
  readonly claimedRootCount: number;
  readonly lastAcceptedSequence: number;
  readonly activeFrame: {
    readonly segmentId: string;
    readonly revision: number;
    readonly surfaceEpoch: number;
  } | null;
  readonly playback: PlaybackLeaseSnapshot | null;
  readonly activity: YoutubePlaybackActivityTrackerSnapshot | null;
  readonly resources: RuntimeResourceDiagnostics;
  readonly counters: RuntimeCounterDiagnostics;
  readonly teardown: RuntimeTeardownDiagnostics;
}

export interface RuntimeResourceDiagnostics {
  readonly sessionObservers: number;
  readonly sourceObservers: number;
  readonly sessionListeners: number;
  readonly pendingTimers: number;
  readonly pendingRaf: number;
  readonly geometryLoopActive: boolean;
  readonly portalNodes: number;
  readonly overlayNodes: number;
  readonly activeLease: number;
}

export interface RuntimeCounterDiagnostics {
  readonly pageReconcileCount: number;
  readonly reconcileCount: number;
  readonly sourceMutationBatchCount: number;
  readonly sourceRelevantMutationBatchCount: number;
  readonly sourceIgnoredMutationBatchCount: number;
  readonly disposedSessionCount: number;
  readonly maxPendingRafPerScheduler: number;
  readonly reservedPlayerPruneCount: number;
}

export interface RuntimeTeardownResidue {
  readonly observers: number;
  readonly listeners: number;
  readonly timers: number;
  readonly raf: number;
  readonly overlayNodes: number;
  readonly activeLease: number;
}

export interface RuntimeTeardownDiagnostics {
  readonly lastDisposedSessionResidue: RuntimeTeardownResidue;
}

const EMPTY_TEARDOWN_RESIDUE: RuntimeTeardownResidue = Object.freeze({
  observers: 0,
  listeners: 0,
  timers: 0,
  raf: 0,
  overlayNodes: 0,
  activeLease: 0
});

class RuntimeDiagnosticsAccumulator {
  pageReconcileCount = 0;
  reconcileCount = 0;
  sourceMutationBatchCount = 0;
  sourceRelevantMutationBatchCount = 0;
  sourceIgnoredMutationBatchCount = 0;
  disposedSessionCount = 0;
  maxPendingRafPerScheduler = 0;
  lastDisposedSessionResidue: RuntimeTeardownResidue = EMPTY_TEARDOWN_RESIDUE;
  private disposalSequence = 0;

  recordPageReconcile(): void {
    this.pageReconcileCount += 1;
  }

  recordSourceDisposed(
    diagnostics: TextSourceSessionDiagnostics | undefined,
    maxPendingRaf: number,
    residue: RuntimeTeardownResidue
  ): number {
    if (diagnostics) {
      this.reconcileCount += diagnostics.reconcileCount;
      this.sourceMutationBatchCount += diagnostics.mutationBatchCount;
      this.sourceRelevantMutationBatchCount += diagnostics.relevantMutationBatchCount;
      this.sourceIgnoredMutationBatchCount += diagnostics.ignoredMutationBatchCount;
    }
    this.maxPendingRafPerScheduler = Math.max(this.maxPendingRafPerScheduler, maxPendingRaf);
    this.disposedSessionCount += 1;
    this.lastDisposedSessionResidue = Object.freeze({ ...residue });
    return ++this.disposalSequence;
  }

  updateDisposedResidue(sequence: number, residue: RuntimeTeardownResidue): void {
    if (sequence === this.disposalSequence) {
      this.lastDisposedSessionResidue = Object.freeze({ ...residue });
    }
  }

  counters(
    currentSource: TextSourceSessionDiagnostics | undefined,
    currentMaxPendingRaf: number,
    reservedPlayerPruneCount: number
  ): RuntimeCounterDiagnostics {
    return Object.freeze({
      pageReconcileCount: this.pageReconcileCount,
      reconcileCount: this.reconcileCount + (currentSource?.reconcileCount ?? 0),
      sourceMutationBatchCount:
        this.sourceMutationBatchCount + (currentSource?.mutationBatchCount ?? 0),
      sourceRelevantMutationBatchCount:
        this.sourceRelevantMutationBatchCount + (currentSource?.relevantMutationBatchCount ?? 0),
      sourceIgnoredMutationBatchCount:
        this.sourceIgnoredMutationBatchCount + (currentSource?.ignoredMutationBatchCount ?? 0),
      disposedSessionCount: this.disposedSessionCount,
      maxPendingRafPerScheduler: Math.max(this.maxPendingRafPerScheduler, currentMaxPendingRaf),
      reservedPlayerPruneCount
    });
  }
}

function emptyResourceDiagnostics(): RuntimeResourceDiagnostics {
  return {
    sessionObservers: 0,
    sourceObservers: 0,
    sessionListeners: 0,
    pendingTimers: 0,
    pendingRaf: 0,
    geometryLoopActive: false,
    portalNodes: 0,
    overlayNodes: 0,
    activeLease: 0
  };
}

function addTeardownResidues(
  ...residues: readonly RuntimeTeardownResidue[]
): RuntimeTeardownResidue {
  return Object.freeze({
    observers: residues.reduce((sum, residue) => sum + residue.observers, 0),
    listeners: residues.reduce((sum, residue) => sum + residue.listeners, 0),
    timers: residues.reduce((sum, residue) => sum + residue.timers, 0),
    raf: residues.reduce((sum, residue) => sum + residue.raf, 0),
    overlayNodes: residues.reduce((sum, residue) => sum + residue.overlayNodes, 0),
    activeLease: residues.reduce((sum, residue) => sum + residue.activeLease, 0)
  });
}

const DENY_MUTATION_POLICY: WordActionPolicy = Object.freeze({
  allowLookup: true,
  allowMarkKnown: false,
  allowMarkLearning: false,
  allowAddLearning: false,
  allowCaptionContextForLearning: false
});

function defaultFrames(window: Window): AnimationFrameClock {
  return {
    request: (callback) => window.requestAnimationFrame(callback),
    cancel: (handle) => window.cancelAnimationFrame(handle)
  };
}

function snapshotLocation(document: Document) {
  const location = document.location;
  return Object.freeze({
    href: location.href,
    protocol: location.protocol,
    hostname: location.hostname,
    pathname: location.pathname,
    search: location.search
  });
}

function safeTopFrame(window: Window): boolean {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

export class YouTubeRuntimeController {
  readonly targets = new InteractionTargetRegistryImpl();
  readonly claims = new SourceClaimRegistryImpl();
  readonly matcher: ImmutableMatcherController;
  readonly scanGuard: YouTubeRouteBoundaryController;
  private readonly document: Document;
  private readonly window: Window;
  private readonly locator: YouTubeLocator;
  private readonly frames: AnimationFrameClock;
  private readonly ui: YouTubeRuntimeUiHooks;
  private readonly syntheticPage: PageContext | null;
  private readonly onboardingCaptionPractice: boolean;
  private readonly playbackActivity: YoutubePlaybackActivityTracker | null;
  private config: YouTubeRuntimeConfig;
  private pageAbort = new AbortController();
  private pageSession: YouTubePageSession | null = null;
  private started = false;
  private disposed = false;
  private pageGeneration = 1;
  private videoGeneration = 0;
  private sourceGeneration = 0;
  private lookupPlaybackIntent: LookupPlaybackIntentSnapshot | null = null;
  private toolbarNode: HTMLElement | null = null;
  private popupNode: HTMLElement | null = null;
  private unregisterToolbarUi: (() => void) | null = null;
  private unregisterPopupUi: (() => void) | null = null;
  private readonly runtimeDiagnostics = new RuntimeDiagnosticsAccumulator();
  private listenerCountValue = 0;

  constructor(private readonly options: CreateTextSourceRuntimeOptions) {
    this.document = options.document;
    const view = options.window ?? options.document.defaultView;
    if (!view) {
      throw new Error("Text source runtime requires a Window");
    }
    this.window = view;
    const syntheticActivation = resolveSyntheticActivation(options);
    this.syntheticPage = syntheticActivation?.page ?? null;
    this.locator = options.locator ?? syntheticActivation?.locator ?? new ProductionYouTubeLocator();
    this.frames = options.frames ?? defaultFrames(view);
    this.ui = options.ui ?? {};
    this.config = Object.freeze({ ...options.config });
    this.onboardingCaptionPractice = onboardingPracticeScenario(this.document.location) === "captions";
    this.playbackActivity = !this.onboardingCaptionPractice && options.recordYoutubeActivity
      ? new YoutubePlaybackActivityTracker({
          document: this.document,
          window: this.window,
          locator: this.locator,
          dispatch: options.recordYoutubeActivity,
          now: options.now,
          onChange: (snapshot) => this.ui.onActivityChange?.(snapshot)
        })
      : null;
    this.matcher = new ImmutableMatcherController(options.core);
    if (options.matcher) {
      this.matcher.setMatcher(options.matcher);
    }
    this.scanGuard = new YouTubeRouteBoundaryController({
      document: this.document,
      window: this.window,
      locator: this.locator,
      claims: this.claims,
      isTopFrame: options.isTopFrame,
      embeddedBoundaryEligible: this.syntheticPage !== null || this.onboardingCaptionPractice,
      onChange: () => queueMicrotask(() => this.refreshSession("route-change")),
      onBoundaryChange: (previousState, currentState) =>
        this.ui.onBoundaryChange?.(previousState, currentState),
      onPlayerChange: () => queueMicrotask(() => this.refreshSession("primary-player-change"))
    });
  }

  get snapshot(): YouTubeRuntimeSnapshot {
    const route = this.scanGuard.route;
    const decision = this.supportDecision(this.createPageContext());
    const video = this.pageSession?.videoSession ?? null;
    const frame = video?.coordinator?.activeFrame ?? null;
    const stableMediaKey = this.currentStableMediaKey();
    const sessionResources = this.pageSession?.resourceDiagnostics ?? emptyResourceDiagnostics();
    const sourceDiagnostics = video?.sourceDiagnostics;
    const resources: RuntimeResourceDiagnostics = Object.freeze({
      sessionObservers:
        this.scanGuard.observerCount +
        (this.playbackActivity?.observerCount ?? 0) +
        sessionResources.sessionObservers,
      sourceObservers: sessionResources.sourceObservers,
      sessionListeners:
        this.listenerCountValue +
        this.scanGuard.listenerCount +
        (this.playbackActivity?.listenerCount ?? 0) +
        sessionResources.sessionListeners,
      pendingTimers:
        this.scanGuard.timerCount +
        (this.playbackActivity?.timerCount ?? 0) +
        sessionResources.pendingTimers,
      pendingRaf: sessionResources.pendingRaf,
      geometryLoopActive: sessionResources.geometryLoopActive,
      portalNodes: sessionResources.portalNodes,
      overlayNodes: sessionResources.overlayNodes,
      activeLease: sessionResources.activeLease
    });
    return Object.freeze({
      started: this.started,
      routeEligible: route.isHttps && route.isTopFrame && route.isWwwYouTube && route.isExactWatchRoute,
      effectiveSourceDesired: decision.supported,
      state: this.pageSession?.state ?? (decision.supported ? "DISCOVERING_PLAYER" : "ELIGIBLE_DISABLED"),
      pageGeneration: this.pageGeneration,
      videoGeneration: video?.binding.videoGeneration ?? this.videoGeneration,
      mediaEpoch: video?.binding.mediaEpoch ?? 0,
      sourceGeneration: video?.sourceToken?.sourceGeneration ?? this.sourceGeneration,
      stableMediaKey,
      infrastructureIdentity: Object.freeze({
        pageGeneration: this.pageGeneration,
        playerGeneration: this.scanGuard.playerGeneration,
        videoGeneration: video?.binding.videoGeneration ?? this.videoGeneration,
        sourceGeneration: video?.sourceToken?.sourceGeneration ?? this.sourceGeneration,
        portalId: video?.portal?.id ?? null,
        surfaceEpoch: frame?.surfaceEpoch ?? null
      }),
      lookupPlaybackIntent: this.lookupPlaybackIntent,
      playerReserved: this.scanGuard.player !== null,
      claimedRootCount: this.claims.claimedRootCount,
      lastAcceptedSequence: video?.coordinator?.lastAcceptedSequence ?? 0,
      activeFrame: frame
        ? { segmentId: frame.segmentId, revision: frame.revision, surfaceEpoch: frame.surfaceEpoch }
        : null,
      playback: video?.playback?.snapshot ?? null,
      activity: this.playbackActivity?.snapshot ?? null,
      resources,
      counters: this.runtimeDiagnostics.counters(
        sourceDiagnostics,
        video?.maxPendingRafPerScheduler ?? 0,
        this.scanGuard.reservedPlayerPruneCount
      ),
      teardown: Object.freeze({
        lastDisposedSessionResidue: this.runtimeDiagnostics.lastDisposedSessionResidue
      })
    });
  }

  start(): this {
    if (this.started || this.disposed) {
      return this;
    }
    this.started = true;
    this.playbackActivity?.start();
    this.scanGuard.start();
    this.window.addEventListener("pagehide", this.handlePageHide, true);
    this.listenerCountValue += 1;
    this.window.addEventListener("pageshow", this.handlePageShow, true);
    this.listenerCountValue += 1;
    this.document.addEventListener("freeze", this.handleFreeze, true);
    this.listenerCountValue += 1;
    this.document.addEventListener("resume", this.handleResume, true);
    this.listenerCountValue += 1;
    this.refreshSession("start");
    return this;
  }

  updateConfig(config: YouTubeRuntimeConfig): void {
    if (this.disposed) {
      return;
    }
    const changed =
      config.siteEnabled !== this.config.siteEnabled ||
      config.youtubeCaptionsEnabled !== this.config.youtubeCaptionsEnabled ||
      config.youtubePlaybackTrackingEnabled !== this.config.youtubePlaybackTrackingEnabled ||
      config.lumoraSignedIn !== this.config.lumoraSignedIn ||
      config.lumoraSessionVersion !== this.config.lumoraSessionVersion ||
      config.buildMode !== this.config.buildMode;
    this.config = Object.freeze({ ...config });
    if (changed && this.started) {
      this.refreshSession(config.siteEnabled ? "feature-config-change" : "site-disabled");
    }
  }

  setMatcher(snapshot: MatcherSnapshot): boolean {
    return this.matcher.setMatcher(snapshot);
  }

  mountToolbar(node: HTMLElement): () => void {
    this.unregisterToolbarUi?.();
    this.toolbarNode = node;
    this.unregisterToolbarUi = this.targets.registerUiElement(node);
    this.pageSession?.videoSession?.portal?.mountToolbar(node);
    return () => {
      if (this.toolbarNode === node) {
        this.toolbarNode = null;
        this.unregisterToolbarUi?.();
        this.unregisterToolbarUi = null;
      }
    };
  }

  mountPopup(node: HTMLElement): () => void {
    this.unregisterPopupUi?.();
    this.popupNode = node;
    this.unregisterPopupUi = this.targets.registerUiElement(node);
    this.pageSession?.videoSession?.portal?.mountPopup(node);
    return () => {
      if (this.popupNode === node) {
        this.popupNode = null;
        this.unregisterPopupUi?.();
        this.unregisterPopupUi = null;
      }
    };
  }

  holdInteraction(
    interactionId: string,
    reason: InteractionHoldReason,
    immediate = reason !== "highlight-pointer"
  ): boolean {
    const video = this.pageSession?.videoSession;
    const handle = this.targets.get(interactionId);
    if (!video?.playback || !handle || handle.token.source !== "youtube-caption") {
      return false;
    }
    return video.playback.addHold(reason, video.holdOwner(interactionId), immediate);
  }

  pointerEnterInteraction(
    interactionId: string,
    point?: { readonly x: number; readonly y: number },
    elapsedIntentMs = 0
  ): boolean {
    const video = this.pageSession?.videoSession;
    const handle = this.targets.get(interactionId);
    if (!video?.playback || !handle || handle.token.source !== "youtube-caption") {
      return false;
    }
    return video.playback.pointerEnter(video.holdOwner(interactionId), point, elapsedIntentMs);
  }

  pointerEnterCaptionBlock(
    point: { readonly x: number; readonly y: number },
    elapsedIntentMs = 0
  ): boolean {
    const video = this.pageSession?.videoSession;
    const frame = video?.coordinator?.activeFrame;
    if (!video?.playback || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return false;
    }
    const hoverRegions = [
      ...(frame?.surface.captionRoots ?? []),
      ...Array.from(video.portal?.root.querySelectorAll<HTMLElement>("[data-owh-caption-history-window]") ?? [])
    ];
    const inside = hoverRegions.some((root) => {
      try {
        const rect = root.getBoundingClientRect();
        return root.isConnected && rect.width > 0 && rect.height > 0 &&
          point.x >= rect.left && point.x <= rect.right &&
          point.y >= rect.top && point.y <= rect.bottom;
      } catch {
        return false;
      }
    });
    if (!inside) {
      return false;
    }
    // Native captions and the complete history card share the same hover hold.
    // Labels and empty space must not restart the existing intent timer.
    const playback = video.playback.snapshot;
    if (
      playback.activeInteractionId === CAPTION_BLOCK_HOVER_ID &&
      playback.holdReasons.includes("highlight-pointer")
    ) {
      video.playback.pointerMove(point);
      return true;
    }
    return video.playback.pointerEnter(video.holdOwner(CAPTION_BLOCK_HOVER_ID), point, elapsedIntentMs);
  }

  pointerLeaveCaptionBlock(): void {
    this.pointerLeaveInteraction(CAPTION_BLOCK_HOVER_ID);
  }

  pointerMoveInteraction(point: { readonly x: number; readonly y: number }): boolean {
    return this.pageSession?.videoSession?.playback?.pointerMove(point) ?? false;
  }

  pointerLeaveInteraction(interactionId: string): void {
    const video = this.pageSession?.videoSession;
    if (video?.playback) {
      video.playback.pointerLeave(video.holdOwner(interactionId));
    }
  }

  releaseInteraction(interactionId: string, reason: InteractionHoldReason): void {
    const video = this.pageSession?.videoSession;
    if (video?.playback) {
      video.playback.removeHold(reason, video.holdOwner(interactionId));
    }
  }

  acquireLookupPlaybackIntent(intentId: string, expectedMediaKey: StableMediaKey): boolean {
    const currentMediaKey = this.currentStableMediaKey();
    if (!intentId || expectedMediaKey?.key !== currentMediaKey.key) {
      return false;
    }
    const accepted = this.pageSession?.videoSession?.acquireLookupPlaybackIntent(intentId) ?? false;
    this.lookupPlaybackIntent = Object.freeze({
      intentId,
      stableMediaKey: currentMediaKey,
      state: accepted ? "HELD" : "HANDOFF_PENDING"
    });
    return true;
  }

  releaseLookupPlaybackIntent(
    intentId: string,
    expectedMediaKey: StableMediaKey,
    reason = "lookup-intent-released",
    immediate = false
  ): boolean {
    const intent = this.lookupPlaybackIntent;
    if (
      !intent ||
      intent.intentId !== intentId ||
      intent.stableMediaKey.key !== expectedMediaKey?.key
    ) {
      return false;
    }
    this.pageSession?.videoSession?.releaseLookupPlaybackIntent(intentId, reason, immediate);
    this.lookupPlaybackIntent = null;
    return true;
  }

  releasePlaybackInteractionImmediately(
    interactionId: string,
    reason = "interaction-dismissed"
  ): boolean {
    const video = this.pageSession?.videoSession;
    const handle = this.targets.get(interactionId);
    if (
      !video?.playback ||
      !handle ||
      handle.token.source !== "youtube-caption" ||
      video.playback.snapshot.activeInteractionId !== interactionId
    ) {
      return false;
    }
    video.playback.release(reason, true);
    return true;
  }

  invalidateGeometry(reason: string): void {
    this.pageSession?.videoSession?.invalidateGeometry(reason);
  }

  dispose(reason = "runtime-disposed"): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.started = false;
    this.pageSession?.dispose(reason, "abandon");
    this.pageSession = null;
    this.pageAbort.abort(reason);
    this.playbackActivity?.dispose();
    this.scanGuard.dispose();
    this.targets.clear(reason);
    this.lookupPlaybackIntent = null;
    this.unregisterToolbarUi?.();
    this.unregisterPopupUi?.();
    this.window.removeEventListener("pagehide", this.handlePageHide, true);
    this.window.removeEventListener("pageshow", this.handlePageShow, true);
    this.document.removeEventListener("freeze", this.handleFreeze, true);
    this.document.removeEventListener("resume", this.handleResume, true);
    this.listenerCountValue = 0;
    this.ui.onPortalChange?.(null);
  }

  private readonly handlePageHide = (): void => {
    this.playbackActivity?.suspendAndFlush();
    this.pageSession?.dispose("pagehide", "abandon");
    this.pageSession = null;
  };

  private readonly handleFreeze = (): void => {
    this.playbackActivity?.suspendAndFlush();
    this.pageSession?.dispose("freeze", "abandon");
    this.pageSession = null;
    this.pageAbort.abort("freeze");
  };

  private readonly handleResume = (): void => {
    this.playbackActivity?.resume();
    if (this.pageAbort.signal.aborted) {
      this.pageGeneration += 1;
      this.pageAbort = new AbortController();
    }
    this.refreshSession("resume");
  };

  private readonly handlePageShow = (event: Event): void => {
    this.playbackActivity?.resume();
    if ((event as PageTransitionEvent).persisted) {
      this.pageGeneration += 1;
      this.pageAbort.abort("bfcache-restore");
      this.pageAbort = new AbortController();
      this.refreshSession("pageshow-persisted");
    }
  };

  private currentStableMediaKey(): StableMediaKey {
    const routeMediaKey = this.scanGuard.route.routeKey;
    const site = this.onboardingCaptionPractice ? "onboarding" : this.syntheticPage ? "synthetic-youtube" : "youtube";
    return Object.freeze({
      site,
      routeMediaKey,
      contentEpoch: this.pageGeneration,
      key: `${site}:${this.pageGeneration}:${routeMediaKey}`
    });
  }

  private createPageContext(): PageContext {
    const synthetic = this.syntheticPage;
    return Object.freeze({
      window: synthetic?.window ?? this.window,
      document: synthetic?.document ?? this.document,
      location: synthetic?.location ?? snapshotLocation(this.document),
      isTopFrame: synthetic?.isTopFrame ?? this.options.isTopFrame ?? safeTopFrame(this.window),
      buildMode: synthetic?.buildMode ?? this.config.buildMode ?? "prod",
      pageGeneration: this.pageGeneration,
      siteEnabled: this.config.siteEnabled,
      features: Object.freeze({ youtubeCaptionsEnabled: this.config.youtubeCaptionsEnabled }),
      signal: this.pageAbort.signal
    });
  }

  private refreshSession(reason: string): void {
    if (!this.started || this.disposed) {
      return;
    }
    this.scanGuard.refreshSynchronously();
    this.reconcilePlaybackActivity();
    const stableMediaKey = this.currentStableMediaKey();
    if (this.lookupPlaybackIntent?.stableMediaKey.key !== stableMediaKey.key) {
      this.lookupPlaybackIntent = null;
    }
    const page = this.createPageContext();
    const support = this.supportDecision(page);
    if (!support.supported) {
      if (this.pageSession) {
        const conditional = support.reason === "site-disabled" || support.reason === "feature-disabled";
        this.pageSession.dispose(support.reason, conditional ? "conditional" : "abandon");
        this.pageSession = null;
      }
      this.lookupPlaybackIntent = null;
      this.ui.onSessionStateChange?.("ELIGIBLE_DISABLED");
      return;
    }
    const routeKey = this.scanGuard.route.routeKey;
    if (this.pageSession?.routeKey === routeKey) {
      this.pageSession.reconcile();
      return;
    }
    this.pageSession?.dispose(reason, "abandon");
    this.pageSession = new YouTubePageSession({
      page,
      routeKey,
      locator: this.locator,
      boundary: this.scanGuard,
      claims: this.claims,
      targets: this.targets,
      matcher: this.matcher,
      core: this.options.core,
      frames: this.frames,
      now: this.options.now,
      ui: this.ui,
      runtimeDiagnostics: this.runtimeDiagnostics,
      allocateVideoGeneration: () => ++this.videoGeneration,
      allocateSourceGeneration: () => ++this.sourceGeneration,
      sourceFactory: this.options.sourceFactory,
      getLookupPlaybackIntent: () => this.lookupPlaybackIntent,
      onLookupPlaybackIntentBound: (intentId) => {
        if (this.lookupPlaybackIntent?.intentId === intentId) {
          this.lookupPlaybackIntent = Object.freeze({
            ...this.lookupPlaybackIntent,
            state: "HELD"
          });
        }
      },
      onLookupPlaybackHandoffPending: (intentId, _reason) => {
        if (this.lookupPlaybackIntent?.intentId === intentId) {
          this.lookupPlaybackIntent = Object.freeze({
            ...this.lookupPlaybackIntent,
            state: "HANDOFF_PENDING"
          });
        }
      },
      onLookupPlaybackOverride: (intentId, _reason) => {
        if (this.lookupPlaybackIntent?.intentId === intentId) {
          this.lookupPlaybackIntent = Object.freeze({
            ...this.lookupPlaybackIntent,
            state: "OVERRIDDEN"
          });
        }
      },
      onInvalidated: (invalidateReason) => {
        if (this.pageSession) {
          this.pageSession.dispose(invalidateReason, "abandon");
          this.pageSession = null;
        }
        queueMicrotask(() => this.refreshSession(invalidateReason));
      },
      onPortal: (portal) => this.handlePortal(portal)
    });
    this.pageSession.start();
  }

  private reconcilePlaybackActivity(): void {
    const route = this.scanGuard.route;
    this.playbackActivity?.reconcile({
      routeEligible: this.syntheticPage !== null || (
        route.isHttps &&
        route.isTopFrame &&
        route.isWwwYouTube &&
        route.isExactWatchRoute
      ),
      player: this.scanGuard.player,
      scope: {
        enabled: Boolean(this.config.youtubePlaybackTrackingEnabled),
        signedIn: Boolean(this.config.lumoraSignedIn),
        sessionVersion: String(this.config.lumoraSessionVersion ?? "")
      }
    });
  }

  private handlePortal(portal: CaptionUiPortal | null): void {
    if (portal) {
      if (this.toolbarNode) {
        portal.mountToolbar(this.toolbarNode);
      }
      if (this.popupNode) {
        portal.mountPopup(this.popupNode);
      }
    }
    this.ui.onPortalChange?.(portal);
  }

  private supportDecision(page: PageContext) {
    // The bundled practice frame uses the same caption session without posing as a live watch page.
    const embeddedActivation = this.onboardingCaptionPractice ? "onboarding" :
      typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__ && this.syntheticPage ? "synthetic-test" : null;
    if (embeddedActivation) {
      if (!page.siteEnabled) {
        return { supported: false as const, reason: "site-disabled" as const };
      }
      if (!page.features.youtubeCaptionsEnabled) {
        return { supported: false as const, reason: "feature-disabled" as const };
      }
      return { supported: true as const, activation: embeddedActivation };
    }
    return decideYouTubeSupport(page);
  }
}

declare const __OWH_TEST_BUILD__: boolean;

function resolveSyntheticActivation(
  options: CreateTextSourceRuntimeOptions
): { readonly page: PageContext; readonly locator: YouTubeLocator } | null {
  if (typeof __OWH_TEST_BUILD__ !== "undefined") {
    if (__OWH_TEST_BUILD__) {
      const bridge = options.testBridge;
      if (bridge?.activation === "synthetic-test" && bridge.isFixture(options.document)) {
        return {
          page: bridge.createPageContext(options.document),
          locator: bridge.createLocator(options.document)
        };
      }
    }
  }
  return null;
}

interface YouTubePageSessionOptions {
  readonly page: PageContext;
  readonly routeKey: string;
  readonly locator: YouTubeLocator;
  readonly boundary: YouTubeRouteBoundaryController;
  readonly claims: SourceClaimRegistryImpl;
  readonly targets: InteractionTargetRegistryImpl;
  readonly matcher: ImmutableMatcherController;
  readonly core: CoreHighlighterApi;
  readonly frames: AnimationFrameClock;
  readonly now?: () => number;
  readonly ui: YouTubeRuntimeUiHooks;
  readonly runtimeDiagnostics: RuntimeDiagnosticsAccumulator;
  readonly allocateVideoGeneration: () => number;
  readonly allocateSourceGeneration: () => number;
  readonly sourceFactory?: CreateTextSourceRuntimeOptions["sourceFactory"];
  readonly getLookupPlaybackIntent?: () => LookupPlaybackIntentSnapshot | null;
  readonly onLookupPlaybackIntentBound?: (intentId: string) => void;
  readonly onLookupPlaybackHandoffPending?: (intentId: string, reason: string) => void;
  readonly onLookupPlaybackOverride?: (intentId: string, reason: string) => void;
  readonly onInvalidated: (reason: string) => void;
  readonly onPortal: (portal: CaptionUiPortal | null) => void;
}

export class YouTubePageSession {
  readonly routeKey: string;
  state: YouTubePageSessionState = "DISCOVERING_PLAYER";
  videoSession: YouTubeVideoSession | null = null;
  private player: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private observedPlayerAttributes: HTMLElement | null = null;
  private safetyTimer: number | null = null;
  private reconcileQueued = false;
  private reconcileNeedsDiscovery = false;
  private geometryDirty = false;
  private disposed = false;
  private readonly legacyTakeover = new LegacyCaptionTakeoverController();
  private playerLossTimer: number | null = null;
  private videoLossTimer: number | null = null;
  private listenerCountValue = 0;

  constructor(private readonly options: YouTubePageSessionOptions) {
    this.routeKey = options.routeKey;
  }

  get resourceDiagnostics(): RuntimeResourceDiagnostics {
    const video = this.videoSession?.resourceDiagnostics ?? emptyResourceDiagnostics();
    return {
      sessionObservers: (this.observer ? 1 : 0) + video.sessionObservers,
      sourceObservers: video.sourceObservers,
      sessionListeners: this.listenerCountValue + video.sessionListeners,
      pendingTimers:
        (this.safetyTimer === null ? 0 : 1) +
        (this.playerLossTimer === null ? 0 : 1) +
        (this.videoLossTimer === null ? 0 : 1) +
        video.pendingTimers,
      pendingRaf: video.pendingRaf,
      geometryLoopActive: video.geometryLoopActive,
      portalNodes: video.portalNodes,
      overlayNodes: video.overlayNodes,
      activeLease: video.activeLease
    };
  }

  start(): void {
    if (this.disposed) {
      return;
    }
    this.options.page.document.addEventListener("visibilitychange", this.handleLifecycle, true);
    this.listenerCountValue += 1;
    this.options.page.document.addEventListener("fullscreenchange", this.handleFullscreen, true);
    this.listenerCountValue += 1;
    this.options.page.document.addEventListener("enterpictureinpicture", this.handleLifecycle, true);
    this.listenerCountValue += 1;
    this.options.page.document.addEventListener("leavepictureinpicture", this.handleLifecycle, true);
    this.listenerCountValue += 1;
    const Observer = (this.options.page.window as Window & { MutationObserver?: typeof MutationObserver })
      .MutationObserver;
    if (typeof Observer === "function" && this.options.page.document.documentElement) {
      const observer = new Observer((records) => {
        let needsReconcile = false;
        let needsDiscovery = false;
        for (const record of records) {
          if (!mutationCanAffectPageSession(record, this.player, this.videoSession?.video ?? null)) {
            continue;
          }
          needsReconcile = true;
          needsDiscovery ||= record.type === "childList";
        }
        if (needsReconcile) {
          this.geometryDirty = true;
          this.queueReconcile(needsDiscovery);
        }
      });
      observer.observe(this.options.page.document.documentElement, {
        childList: true,
        subtree: true
      });
      this.observer = observer;
    }
    this.safetyTimer = this.options.page.window.setInterval(() => this.reconcile(false), 1000);
    this.reconcile();
  }

  reconcile(forceDiscovery = true): void {
    if (this.disposed) {
      return;
    }
    const geometryDirty = this.geometryDirty;
    this.geometryDirty = false;
    this.options.runtimeDiagnostics?.recordPageReconcile();
    if (this.options.boundary.route.routeKey !== this.routeKey) {
      this.options.onInvalidated("route-key-changed");
      return;
    }
    const boundaryPlayer = this.options.boundary.player;
    const player = !forceDiscovery && this.player && this.player.isConnected !== false
      ? this.player
      : boundaryPlayer && boundaryPlayer !== this.player && boundaryPlayer.isConnected !== false
        ? boundaryPlayer
        : this.options.locator.findPrimaryPlayer(this.options.page.document);
    if (!player || player.isConnected === false) {
      if (this.player || this.videoSession) {
        this.beginPlayerLossGrace();
      }
      this.setState("DISCOVERING_PLAYER");
      return;
    }
    const recoveredPlayer = this.cancelPlayerLossGrace();
    const samePlayer = this.player === player;
    if (this.player && this.player !== player) {
      this.options.onInvalidated("player-replaced");
      return;
    }
    this.player = player;
    this.observePlayerAttributeChanges(player);
    this.options.boundary.reservePlayer(player);
    if (!this.legacyTakeover.prepare(player, this.options.locator)) {
      this.videoSession?.dispose("legacy-wrap-takeover", "conditional");
      this.videoSession = null;
      this.setState("PLAYER_BOUND");
      this.options.ui.onHealth?.("legacy-wrap-awaiting-native-refresh");
      return;
    }
    const currentVideo = this.videoSession?.video ?? null;
    const video = this.selectPrimaryVideo(player, forceDiscovery);
    if (!video || video.isConnected === false) {
      if (this.videoSession) {
        this.beginVideoLossGrace();
      }
      this.setState("DISCOVERING_VIDEO");
      return;
    }
    const recoveredVideo = this.cancelVideoLossGrace();
    const sameVideo = samePlayer && this.videoSession?.video === video;
    if (this.videoSession && this.videoSession.video !== video) {
      this.videoSession.dispose("video-replaced", "abandon");
      this.videoSession = null;
    }
    if (!this.videoSession) {
      this.videoSession = new YouTubeVideoSession({
        ...this.options,
        player,
        video,
        videoGeneration: this.options.allocateVideoGeneration()
      });
      this.videoSession.start();
    }
    if (geometryDirty && sameVideo) {
      this.videoSession.invalidateGeometry("page-mutation");
    }
    if (recoveredPlayer || recoveredVideo) {
      this.videoSession.restoreSurface("binding-recovered");
    }

    if (this.options.page.document.hidden) {
      this.videoSession.suspend("hidden");
      this.setState("SUSPENDED_HIDDEN");
      return;
    }
    if (this.pictureInPictureVideo() === video) {
      this.videoSession.suspend("pip");
      this.setState("SUSPENDED_PIP");
      return;
    }
    const adShowing = this.options.locator.isAdShowing(player);
    this.videoSession.setAdPhase(adShowing);
    if (adShowing) {
      this.setState("SUSPENDED_AD");
      return;
    }
    this.videoSession.resume();
    this.setState("VIDEO_ACTIVE");
  }

  dispose(reason: string, mode: "conditional" | "abandon"): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    this.observedPlayerAttributes = null;
    if (this.safetyTimer !== null) {
      this.options.page.window.clearInterval(this.safetyTimer);
      this.safetyTimer = null;
    }
    this.cancelPlayerLossGrace();
    this.cancelVideoLossGrace();
    this.options.page.document.removeEventListener("visibilitychange", this.handleLifecycle, true);
    this.options.page.document.removeEventListener("fullscreenchange", this.handleFullscreen, true);
    this.options.page.document.removeEventListener("enterpictureinpicture", this.handleLifecycle, true);
    this.options.page.document.removeEventListener("leavepictureinpicture", this.handleLifecycle, true);
    this.listenerCountValue = 0;
    const videoSession = this.videoSession;
    videoSession?.dispose(reason, mode);
    videoSession?.updateTeardownResidue(this.ownedTeardownResidue());
    this.videoSession = null;
    this.options.onPortal(null);
    this.legacyTakeover.reset();
    this.setState("DISPOSED");
  }

  private readonly handleLifecycle = (): void => this.queueReconcile(false);

  private readonly handleFullscreen = (): void => {
    this.videoSession?.remountPortal();
  };

  private queueReconcile(needsDiscovery = false): void {
    this.reconcileNeedsDiscovery ||= needsDiscovery;
    if (this.reconcileQueued || this.disposed) {
      return;
    }
    this.reconcileQueued = true;
    queueMicrotask(() => {
      this.reconcileQueued = false;
      const forceDiscovery = this.reconcileNeedsDiscovery;
      this.reconcileNeedsDiscovery = false;
      this.reconcile(forceDiscovery);
    });
  }

  private observePlayerAttributeChanges(player: HTMLElement): void {
    if (!this.observer || this.observedPlayerAttributes === player) {
      return;
    }
    this.observer.observe(player, {
      attributes: true,
      attributeFilter: ["class", "style"]
    });
    this.observedPlayerAttributes = player;
  }

  private beginPlayerLossGrace(): void {
    if (this.playerLossTimer !== null) {
      return;
    }
    this.videoSession?.detachSurface("player-loss-pending");
    this.playerLossTimer = this.options.page.window.setTimeout(() => {
      this.playerLossTimer = null;
      if (this.disposed) {
        return;
      }
      const player = this.options.locator.findPrimaryPlayer(this.options.page.document);
      if (player && player.isConnected !== false) {
        this.reconcile();
        return;
      }
      this.options.onInvalidated("player-lost-after-grace");
    }, PLAYER_LOSS_GRACE_MS);
  }

  private beginVideoLossGrace(): void {
    if (this.videoLossTimer !== null) {
      return;
    }
    this.videoSession?.detachSurface("video-loss-pending");
    this.videoLossTimer = this.options.page.window.setTimeout(() => {
      this.videoLossTimer = null;
      if (this.disposed) {
        return;
      }
      const player = this.options.locator.findPrimaryPlayer(this.options.page.document);
      const video = player ? this.options.locator.findPrimaryVideo(player) : null;
      if (player && player.isConnected !== false && video && video.isConnected !== false) {
        this.reconcile();
        return;
      }
      this.videoSession?.dispose("video-lost-after-grace", "abandon");
      this.videoSession = null;
      this.setState("DISCOVERING_VIDEO");
    }, VIDEO_LOSS_GRACE_MS);
  }

  private cancelPlayerLossGrace(): boolean {
    if (this.playerLossTimer === null) {
      return false;
    }
    this.options.page.window.clearTimeout(this.playerLossTimer);
    this.playerLossTimer = null;
    return true;
  }

  private cancelVideoLossGrace(): boolean {
    if (this.videoLossTimer === null) {
      return false;
    }
    this.options.page.window.clearTimeout(this.videoLossTimer);
    this.videoLossTimer = null;
    return true;
  }

  private selectPrimaryVideo(player: HTMLElement, forceDiscovery: boolean): HTMLVideoElement | null {
    const currentVideo = this.videoSession?.video ?? null;
    if (forceDiscovery || !currentVideo || currentVideo.isConnected === false) {
      return this.options.locator.findPrimaryVideo(player);
    }
    const candidate = this.options.locator.findPrimaryVideo(player);
    if (
      candidate &&
      candidate !== currentVideo &&
      mediaIsActivelyPlaying(candidate) &&
      !mediaIsActivelyPlaying(currentVideo) &&
      !playbackPinsBoundMedia(this.videoSession?.playback?.snapshot ?? null)
    ) {
      return candidate;
    }
    return currentVideo;
  }

  private pictureInPictureVideo(): Element | null {
    return (this.options.page.document as Document & { pictureInPictureElement?: Element | null }).pictureInPictureElement ?? null;
  }

  private setState(state: YouTubePageSessionState): void {
    if (this.state === state) {
      return;
    }
    this.state = state;
    this.options.ui.onSessionStateChange?.(state);
  }

  private ownedTeardownResidue(): RuntimeTeardownResidue {
    return {
      observers: this.observer ? 1 : 0,
      listeners: this.listenerCountValue,
      timers:
        Number(this.safetyTimer !== null) +
        Number(this.playerLossTimer !== null) +
        Number(this.videoLossTimer !== null),
      raf: 0,
      overlayNodes: 0,
      activeLease: 0
    };
  }
}

function mediaIsActivelyPlaying(video: HTMLVideoElement): boolean {
  try {
    return video.paused === false && video.ended !== true;
  } catch {
    return false;
  }
}

function playbackPinsBoundMedia(snapshot: PlaybackLeaseSnapshot | null): boolean {
  return snapshot?.owned === true || snapshot?.state === "ACQUIRING_PAUSE";
}

function mutationCanAffectPageSession(
  record: MutationRecord,
  player: HTMLElement | null,
  video: HTMLVideoElement | null
): boolean {
  if (isRuntimePortalNode(record.target)) {
    return false;
  }
  if (record.type === "attributes") {
    return record.target === player;
  }
  const changedNodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
  if (!player || player.isConnected === false) {
    return changedNodes.length === 0 || changedNodes.some((node) => !isRuntimePortalNode(node));
  }
  if (changedNodes.some((node) => nodeContains(node, player) || (video ? nodeContains(node, video) : false))) {
    return true;
  }
  if (changedNodes.some((node) => nodeMatchesOrContains(node, "#movie_player, .html5-video-player"))) {
    return true;
  }
  return Boolean(
    record.target === player &&
    changedNodes.some((node) => nodeMatchesOrContains(node, "video"))
  );
}

function nodeContains(container: Node, node: Node): boolean {
  try {
    return container === node || container.contains(node);
  } catch {
    return false;
  }
}

function nodeMatchesOrContains(node: Node, selector: string): boolean {
  if (node.nodeType !== 1) {
    return false;
  }
  const element = node as Element;
  try {
    return element.matches(selector) || Boolean(element.querySelector(selector));
  } catch {
    return false;
  }
}

function isRuntimePortalNode(node: Node): boolean {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  try {
    return Boolean(
      element?.matches("[data-owh-caption-portal]") ||
        element?.closest("[data-owh-caption-portal]") ||
        element?.matches("#__owh_diagnostics__") ||
        element?.closest("#__owh_diagnostics__")
    );
  } catch {
    return false;
  }
}

interface YouTubeVideoSessionOptions extends YouTubePageSessionOptions {
  readonly player: HTMLElement;
  readonly video: HTMLVideoElement;
  readonly videoGeneration: number;
}

type SuspensionReason = "ad" | "pip" | "hidden" | null;

export class YouTubeVideoSession {
  readonly video: HTMLVideoElement;
  readonly videoGeneration: number;
  coordinator: SegmentCoordinatorImpl | null = null;
  playback: PlaybackLeaseController | null = null;
  portal: CaptionUiPortal | null = null;
  sourceToken: SourceSessionToken | null = null;
  private sourceSession: TextSourceSession | null = null;
  private sourceAbort: AbortController | null = null;
  private scheduler: ReconcileScheduler | null = null;
  private renderer: RangeCaptionOverlayRenderer | null = null;
  private geometry: CaptionGeometryScheduler | null = null;
  private retiringPlayback: PlaybackLeaseController | null = null;
  private matcherUnsubscribe: (() => void) | null = null;
  private mediaEpochs: MediaEpochController;
  private activeMediaEpoch = 0;
  private metadataCycle = 0;
  private mediaCycleOpen = false;
  private lastImmediatelySuspendedCycle = -1;
  private mediaTransitionPending = false;
  private suspension: SuspensionReason = null;
  private adPhase = false;
  private started = false;
  private disposed = false;
  private lastRenderResult: RendererUpdateResult | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private portalUnavailable = false;
  private listenerCountValue = 0;
  private lastDisposalSequence: number | null = null;
  private lastGenerationResidue: (() => RuntimeTeardownResidue) | null = null;

  constructor(private readonly options: YouTubeVideoSessionOptions) {
    this.video = options.video;
    this.videoGeneration = options.videoGeneration;
    this.mediaEpochs = new MediaEpochController({
      schedule: (callback) => options.frames.request(() => callback()),
      cancelScheduled: (handle) => options.frames.cancel(handle as number),
      onTransition: (transition) => this.handleMediaTransition(transition)
    });
  }

  get binding(): MediaBinding {
    return Object.freeze({
      video: this.video,
      videoGeneration: this.videoGeneration,
      mediaEpoch: this.activeMediaEpoch
    });
  }

  get sourceDiagnostics(): TextSourceSessionDiagnostics | undefined {
    return this.sourceSession?.diagnostics;
  }

  get maxPendingRafPerScheduler(): number {
    return Math.max(
      this.scheduler?.maxPendingRafCount ?? 0,
      this.geometry?.maxPendingRafCount ?? 0,
      this.mediaEpochs.maxPendingScheduledCount
    );
  }

  get resourceDiagnostics(): RuntimeResourceDiagnostics {
    const source = this.sourceDiagnostics;
    const retiringPlayback = this.retiringPlayback === this.playback ? null : this.retiringPlayback;
    const playbackListeners =
      (this.playback?.listenerCount ?? 0) + (retiringPlayback?.listenerCount ?? 0);
    const playbackTimers =
      (this.playback?.pendingTimerCount ?? 0) + (retiringPlayback?.pendingTimerCount ?? 0);
    const activeLeases =
      (this.playback?.activeLeaseCount ?? 0) + (retiringPlayback?.activeLeaseCount ?? 0);
    return {
      sessionObservers: (this.resizeObserver ? 1 : 0) + (source?.observers ?? 0),
      sourceObservers: source?.observers ?? 0,
      sessionListeners:
        this.listenerCountValue +
        (source?.listeners ?? 0) +
        playbackListeners,
      pendingTimers: (source?.pendingTimers ?? 0) + playbackTimers,
      pendingRaf:
        (this.scheduler?.pendingRafCount ?? 0) +
        (this.geometry?.pendingRafCount ?? 0) +
        this.mediaEpochs.pendingScheduledCount,
      geometryLoopActive: this.geometry?.trackingActive ?? false,
      portalNodes: this.portal?.root.isConnected ? 1 : 0,
      overlayNodes: this.renderer?.mountedNodeCount ?? 0,
      activeLease: activeLeases
    };
  }

  updateTeardownResidue(extra: RuntimeTeardownResidue = EMPTY_TEARDOWN_RESIDUE): void {
    if (this.lastDisposalSequence === null || !this.lastGenerationResidue) {
      return;
    }
    this.options.runtimeDiagnostics?.updateDisposedResidue(
      this.lastDisposalSequence,
      addTeardownResidues(this.lastGenerationResidue(), this.ownedTeardownResidue(), extra)
    );
  }

  start(): void {
    if (this.started || this.disposed) {
      return;
    }
    this.started = true;
    const initial = this.semanticTuple();
    this.mediaEpochs.accept(initial);
    this.video.addEventListener("emptied", this.handleEmptied);
    this.listenerCountValue += 1;
    this.video.addEventListener("loadedmetadata", this.handleLoadedMetadata);
    this.listenerCountValue += 1;
    this.video.addEventListener("loadstart", this.handleLoadStart);
    this.listenerCountValue += 1;
    this.video.addEventListener("durationchange", this.handleSourceHint);
    this.listenerCountValue += 1;
    this.video.addEventListener("play", this.handleGeometrySignal);
    this.listenerCountValue += 1;
    this.video.addEventListener("pause", this.handleGeometrySignal);
    this.listenerCountValue += 1;
    this.video.addEventListener("ended", this.handleTerminalVideo);
    this.listenerCountValue += 1;
    this.video.addEventListener("error", this.handleTerminalVideo);
    this.listenerCountValue += 1;
    this.options.page.window.addEventListener("resize", this.handleGeometryEnvironment, true);
    this.listenerCountValue += 1;
    this.options.page.window.addEventListener("scroll", this.handleGeometryEnvironment, true);
    this.listenerCountValue += 1;
    this.options.page.window.addEventListener("blur", this.handleWindowBlur, true);
    this.listenerCountValue += 1;
    this.options.page.window.visualViewport?.addEventListener("resize", this.handleGeometryEnvironment);
    this.options.page.window.visualViewport?.addEventListener("scroll", this.handleGeometryEnvironment);
    if (this.options.page.window.visualViewport) {
      this.listenerCountValue += 2;
    }
    const ResizeObserverConstructor = (
      this.options.page.window as Window & { ResizeObserver?: typeof ResizeObserver }
    ).ResizeObserver;
    if (typeof ResizeObserverConstructor === "function") {
      this.resizeObserver = new ResizeObserverConstructor(() => this.invalidateGeometry("resize-observer"));
      this.resizeObserver.observe(this.options.player);
      this.resizeObserver.observe(this.video);
    }
  }

  holdOwner(interactionId: string): HoldOwner {
    return Object.freeze({
      interactionId,
      sourceSessionId: this.sourceToken?.sourceSessionId ?? "",
      videoGeneration: this.videoGeneration,
      mediaEpoch: this.activeMediaEpoch
    });
  }

  acquireLookupPlaybackIntent(intentId: string): boolean {
    const accepted = this.playback?.addHold(
      "lookup-operation",
      this.holdOwner(intentId),
      true
    ) ?? false;
    if (accepted) {
      this.options.onLookupPlaybackIntentBound?.(intentId);
    }
    return accepted;
  }

  releaseLookupPlaybackIntent(intentId: string, reason: string, immediate = false): void {
    const playback = this.playback;
    if (!playback || playback.snapshot.activeInteractionId !== intentId) {
      return;
    }
    playback.release(reason, immediate);
  }

  invalidateGeometry(reason: string): void {
    this.geometry?.invalidate(reason);
  }

  suspendSurface(reason: string): void {
    this.renderer?.suspendSurface(reason);
    this.geometry?.setTracking(false);
  }

  detachSurface(reason: string): void {
    this.suspendSurface(reason);
    const lookupIntent = this.options.getLookupPlaybackIntent?.() ?? null;
    if (lookupIntent) {
      this.options.onLookupPlaybackHandoffPending?.(lookupIntent.intentId, reason);
    } else {
      this.playback?.abandon(reason);
    }
    emitRuntimeInvalidation(this.options.ui, reason);
  }

  restoreSurface(reason: string): void {
    if (this.portalUnavailable) {
      return;
    }
    this.renderer?.resumeSurface(reason);
    this.sourceSession?.requestReconcile?.();
    this.geometry?.invalidate(reason);
    const lookupIntent = this.options.getLookupPlaybackIntent?.() ?? null;
    if (lookupIntent) {
      this.acquireLookupPlaybackIntent(lookupIntent.intentId);
    }
    emitRuntimeInvalidation(this.options.ui, reason);
    this.updateGeometryTracking();
  }

  setAdPhase(showing: boolean): void {
    if (this.disposed || this.adPhase === showing) {
      return;
    }
    this.adPhase = showing;
    this.mediaTransitionPending = true;
    this.metadataCycle += 1;
    if (showing) {
      this.suspend("ad");
    }
    this.mediaEpochs.signal({
      adPhase: showing ? "ad" : "content",
      metadataCycle: this.metadataCycle,
      currentSrcHint: this.video.currentSrc
    });
  }

  suspend(reason: Exclude<SuspensionReason, null>): void {
    if (this.disposed || this.suspension === reason) {
      return;
    }
    this.suspension = reason;
    this.stopGeneration(reason, "abandon");
    this.options.ui.onHealth?.(
      reason === "ad" ? "suspended-ad" : reason === "pip" ? "suspended-pip" : "suspended-hidden"
    );
  }

  resume(): void {
    if (
      this.disposed ||
      this.adPhase ||
      this.mediaTransitionPending ||
      this.portalUnavailable ||
      this.video.ended ||
      this.video.error
    ) {
      return;
    }
    if (this.suspension === "ad") {
      return;
    }
    if (this.suspension) {
      this.suspension = null;
    }
    if (!this.sourceSession && this.activeMediaEpoch > 0) {
      this.startGeneration();
    }
  }

  remountPortal(): void {
    if (this.disposed) {
      return;
    }
    if (!this.renderer || !this.sourceSession) {
      this.portalUnavailable = false;
      this.startGeneration();
      return;
    }
    const activeInteractionId = this.playback?.snapshot.activeInteractionId ?? null;
    const remountOwner = activeInteractionId ? this.holdOwner(activeInteractionId) : null;
    if (remountOwner) {
      this.playback?.addHold("portal-remount", remountOwner, true);
    }
    this.renderer.suspendSurface("portal-remount");
    let next: CaptionUiPortal;
    try {
      next = createCaptionUiPortal({
        document: this.options.page.document,
        player: this.options.player,
        locator: this.options.locator
      });
    } catch (error) {
      this.portalUnavailable = true;
      this.coordinator?.invalidateSurface("fullscreen-remount-failed");
      const previous = this.portal;
      this.portal = null;
      this.options.onPortal(null);
      previous?.dispose();
      if (remountOwner) {
        this.playback?.removeHold("portal-remount", remountOwner);
      }
      this.playback?.release("fullscreen-remount-failed", true);
      this.options.ui.onHealth?.(
        error instanceof Error && error.message.toLowerCase().includes("transform")
          ? "unsupported-transform"
          : "unsupported-fullscreen-host"
      );
      this.options.ui.onError?.(error);
      return;
    }
    const previous = this.portal;
    this.portalUnavailable = false;
    this.portal = next;
    this.renderer.remount(next);
    this.options.onPortal(next);
    previous?.dispose();
    this.coordinator?.restoreSurface();
    this.renderer.resumeSurface("portal-remount-complete");
    this.sourceSession.requestReconcile?.();
    this.geometry?.invalidate("fullscreenchange");
    if (remountOwner) {
      this.playback?.removeHold("portal-remount", remountOwner);
    }
  }

  dispose(reason: string, mode: "conditional" | "abandon"): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopGeneration(reason, mode);
    this.video.removeEventListener("emptied", this.handleEmptied);
    this.video.removeEventListener("loadedmetadata", this.handleLoadedMetadata);
    this.video.removeEventListener("loadstart", this.handleLoadStart);
    this.video.removeEventListener("durationchange", this.handleSourceHint);
    this.video.removeEventListener("play", this.handleGeometrySignal);
    this.video.removeEventListener("pause", this.handleGeometrySignal);
    this.video.removeEventListener("ended", this.handleTerminalVideo);
    this.video.removeEventListener("error", this.handleTerminalVideo);
    this.options.page.window.removeEventListener("resize", this.handleGeometryEnvironment, true);
    this.options.page.window.removeEventListener("scroll", this.handleGeometryEnvironment, true);
    this.options.page.window.removeEventListener("blur", this.handleWindowBlur, true);
    this.options.page.window.visualViewport?.removeEventListener("resize", this.handleGeometryEnvironment);
    this.options.page.window.visualViewport?.removeEventListener("scroll", this.handleGeometryEnvironment);
    this.listenerCountValue = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mediaEpochs.dispose();
    this.updateTeardownResidue();
  }

  private readonly handleEmptied = (): void => {
    this.beginDefinitiveMediaTransition("media-emptied");
  };

  private readonly handleLoadedMetadata = (): void => {
    if (!this.mediaCycleOpen) {
      this.beginDefinitiveMediaTransition("media-loadedmetadata");
      this.mediaCycleOpen = false;
      return;
    }
    this.mediaCycleOpen = false;
    this.signalMedia();
  };

  private readonly handleLoadStart = (): void => {
    this.beginDefinitiveMediaTransition("media-loadstart");
  };

  private readonly handleSourceHint = (): void => this.signalMedia();

  private readonly handleGeometrySignal = (): void => {
    this.geometry?.invalidate("playback-state");
    this.updateGeometryTracking();
  };

  private readonly handleGeometryEnvironment = (): void => {
    this.invalidateGeometry("viewport-or-player-motion");
  };

  private readonly handleWindowBlur = (): void => {
    this.playback?.handleWindowBlur();
  };

  private readonly handleTerminalVideo = (event: Event): void => {
    this.stopGeneration(event.type === "ended" ? "ended" : "media-error", "abandon");
  };

  private semanticTuple(): SemanticMediaTuple {
    return Object.freeze({
      routeKey: this.options.routeKey,
      playerIdentity: this.options.player,
      videoIdentity: this.video,
      adPhase: this.adPhase ? "ad" : "content",
      metadataCycle: this.metadataCycle,
      currentSrcHint: this.video.currentSrc
    });
  }

  private signalMedia(): void {
    this.mediaEpochs.signal(this.semanticTuple());
  }

  private beginDefinitiveMediaTransition(reason: string): void {
    if (!this.mediaCycleOpen) {
      this.metadataCycle += 1;
      this.mediaCycleOpen = true;
    }
    this.mediaTransitionPending = true;
    if (this.lastImmediatelySuspendedCycle !== this.metadataCycle) {
      this.lastImmediatelySuspendedCycle = this.metadataCycle;
      this.stopGeneration(reason, "abandon");
    }
    this.signalMedia();
  }

  private handleMediaTransition(transition: MediaEpochTransition): void {
    if (this.disposed) {
      return;
    }
    this.mediaTransitionPending = false;
    if (!transition.changed) {
      return;
    }
    const previousEpoch = this.activeMediaEpoch;
    this.activeMediaEpoch = transition.mediaEpoch;
    if (previousEpoch > 0) {
      this.stopGeneration("media-epoch-changed", "abandon");
    }
    this.refreshGenerationResidue();
    if (!this.adPhase && this.suspension === "ad") {
      this.suspension = null;
    }
    if (!this.adPhase && !this.suspension) {
      this.startGeneration();
    }
  }

  private startGeneration(): void {
    if (
      this.disposed ||
      this.sourceSession ||
      this.retiringPlayback ||
      this.activeMediaEpoch === 0 ||
      this.mediaTransitionPending ||
      this.suspension ||
      this.adPhase ||
      this.portalUnavailable ||
      this.video.ended ||
      this.video.error
    ) {
      return;
    }
    const sourceGeneration = this.options.allocateSourceGeneration();
    const sourceSessionId = `youtube:${this.options.page.pageGeneration}:${this.videoGeneration}:${this.activeMediaEpoch}:${sourceGeneration}`;
    const token: SourceSessionToken = Object.freeze({
      sourceId: "youtube-captions",
      sourceSessionId,
      sourceGeneration
    });
    this.sourceToken = token;
    this.sourceAbort = new AbortController();
    this.scheduler = new ReconcileScheduler(sourceGeneration, this.options.frames);

    try {
      this.portal = createCaptionUiPortal({
        document: this.options.page.document,
        player: this.options.player,
        locator: this.options.locator
      });
    } catch (error) {
      this.portalUnavailable = true;
      this.options.ui.onHealth?.("unsupported-fullscreen-host");
      this.options.ui.onError?.(error);
      this.scheduler.dispose();
      this.scheduler = null;
      this.sourceAbort.abort("portal-unavailable");
      this.sourceAbort = null;
      this.sourceToken = null;
      this.options.onPortal(null);
      return;
    }
    this.options.onPortal(this.portal);

    const renderer = new RangeCaptionOverlayRenderer({
      document: this.options.page.document,
      portal: this.portal,
      registry: this.options.targets,
      session: token,
      getActionPolicy: (canonical) =>
        this.options.matcher.current?.learningState.policyFor(canonical, "youtube-caption") ?? DENY_MUTATION_POLICY,
      onInvalidSurface: (reason) => {
        emitRuntimeInvalidation(this.options.ui, reason);
        this.sourceSession?.requestReconcile?.();
      }
    });
    this.renderer = renderer;
    const playbackMedia = this.video;
    const playbackProvenance: MediaLeaseProvenance = Object.freeze({
      sourceSessionId,
      videoGeneration: this.videoGeneration,
      mediaEpoch: this.activeMediaEpoch
    });
    this.playback = new PlaybackLeaseController({
      media: playbackMedia,
      provenance: playbackProvenance,
      isDocumentVisible: () => !this.options.page.document.hidden,
      getCurrentBinding: () =>
        this.video === playbackMedia && this.activeMediaEpoch === playbackProvenance.mediaEpoch
          ? { media: playbackMedia, provenance: playbackProvenance }
          : null,
      onStateChange: this.options.ui.onPlaybackChange,
      onOverride: (reason) => {
        const intent = this.options.getLookupPlaybackIntent?.() ?? null;
        if (intent) {
          this.options.onLookupPlaybackOverride?.(intent.intentId, reason);
        }
        emitRuntimeInvalidation(this.options.ui, reason);
      }
    });
    const lookupPlaybackIntent = this.options.getLookupPlaybackIntent?.() ?? null;
    if (lookupPlaybackIntent) {
      this.acquireLookupPlaybackIntent(lookupPlaybackIntent.intentId);
    }
    const coordinator = new SegmentCoordinatorImpl({
      session: token,
      core: this.options.core,
      renderer,
      onHealth: this.options.ui.onHealth,
      onFrame: (frame, result) => {
        this.lastRenderResult = frame ? (result ?? this.lastRenderResult) : null;
        this.updateGeometryTracking();
        if (frame && (result?.hitboxCount ?? 0) > 0) {
          this.geometry?.invalidate("caption-frame");
        }
        this.options.ui.onFrame?.(frame, result);
      },
      onInvalidate: (reason) => {
        this.handleCoordinatorInvalidation(reason);
      },
      onMatcherPolicyChange: (frame) => this.options.ui.onFrame?.(frame),
      getActiveInteractionId: () => this.playback?.snapshot.activeInteractionId ?? null
    });
    const currentMatcher = this.options.matcher.current;
    if (currentMatcher) {
      coordinator.setMatcher(currentMatcher);
    }
    this.matcherUnsubscribe = this.options.matcher.subscribe((snapshot) => coordinator.setMatcher(snapshot));
    this.geometry = new CaptionGeometryScheduler({
      frames: this.options.frames,
      now: this.options.now,
      isPlaying: () => !this.video.paused,
      measure: () => {
        const snapshot = renderer.refreshGeometry();
        if (this.lastRenderResult && snapshot.valid) {
          this.lastRenderResult = {
            ...this.lastRenderResult,
            hitboxCount: snapshot.rectCount
          };
        }
        return snapshot;
      },
      onMeasure: (snapshot, durationMs, reasons) =>
        this.options.ui.onGeometry?.(snapshot, durationMs, reasons)
    });
    this.updateGeometryTracking();

    const context: AdapterRuntimeContext = {
      page: this.options.page,
      session: token,
      media: this.binding,
      locator: this.options.locator,
      scanGuard: this.options.boundary,
      claims: this.options.claims,
      allocateTicket: () => this.scheduler!.allocateTicket(),
      scheduleReconcile: (ticket, work) => this.scheduler!.schedule(ticket, work),
      now: this.options.now ?? (() => performance.now()),
      signal: this.sourceAbort.signal
    };
    const hooks: CaptionSourceCreationHooks = {
      onSurfaceMutation: (kind = "content") => {
        if (kind === "geometry") {
          this.geometry?.invalidate("caption-geometry-mutation");
          return false;
        }
        const interactionActive = Boolean(this.playback?.snapshot.activeInteractionId);
        renderer.suspendForContentMutation("caption-mutation");
        this.handleCoordinatorInvalidation("caption-mutation");
        this.geometry?.setTracking(false);
        this.geometry?.invalidate("caption-mutation");
        return interactionActive;
      }
    };
    const source =
      this.options.sourceFactory?.(context, hooks) ??
      createYouTubeCaptionSource(context, { onSurfaceMutation: hooks.onSurfaceMutation });
    this.coordinator = coordinator;
    this.sourceSession = source.start((delta) => coordinator.accept(delta));
  }

  private stopGeneration(reason: string, mode: "conditional" | "abandon"): void {
    if (mode === "abandon" && this.retiringPlayback) {
      const retiringPlayback = this.retiringPlayback;
      this.retiringPlayback = null;
      retiringPlayback.dispose(reason);
    }
    const sourceSession = this.sourceSession;
    const scheduler = this.scheduler;
    const coordinator = this.coordinator;
    const renderer = this.renderer;
    const geometry = this.geometry;
    const playback = this.playback;
    const portal = this.portal;
    const lookupPlaybackIntent = this.options.getLookupPlaybackIntent?.() ?? null;
    if (lookupPlaybackIntent && playback) {
      this.options.onLookupPlaybackHandoffPending?.(lookupPlaybackIntent.intentId, reason);
    }
    const hadGeneration = Boolean(
      this.sourceToken || sourceSession || scheduler || coordinator || renderer || geometry || playback || portal
    );
    const sourceDiagnostics = sourceSession?.diagnostics;
    const maxPendingRaf = this.maxPendingRafPerScheduler;
    if (mode === "abandon") {
      playback?.abandon(reason);
    } else if (playback) {
      this.retiringPlayback = playback;
    }
    this.sourceAbort?.abort(reason);
    this.sourceAbort = null;
    sourceSession?.dispose(reason);
    this.sourceSession = null;
    this.matcherUnsubscribe?.();
    this.matcherUnsubscribe = null;
    coordinator?.dispose();
    this.coordinator = null;
    if (!coordinator) {
      renderer?.dispose();
    }
    this.renderer = null;
    scheduler?.dispose();
    this.scheduler = null;
    geometry?.dispose();
    this.geometry = null;
    this.playback = null;
    if (playback) {
      if (mode === "conditional") {
        playback.release(reason, true);
      } else {
        playback.dispose(reason);
      }
    }
    portal?.dispose();
    this.portal = null;
    this.sourceToken = null;
    this.lastRenderResult = null;
    this.options.onPortal(null);
    if (!hadGeneration) {
      return;
    }
    const generationResidue = (): RuntimeTeardownResidue => ({
      observers: sourceSession?.diagnostics?.observers ?? 0,
      listeners:
        (sourceSession?.diagnostics?.listeners ?? 0) + (playback?.listenerCount ?? 0),
      timers:
        (sourceSession?.diagnostics?.pendingTimers ?? 0) + (playback?.pendingTimerCount ?? 0),
      raf: (scheduler?.pendingRafCount ?? 0) + (geometry?.pendingRafCount ?? 0),
      overlayNodes:
        (renderer?.mountedNodeCount ?? 0) + (portal?.root.isConnected ? 1 : 0),
      activeLease: playback?.activeLeaseCount ?? 0
    });
    const residue = (): RuntimeTeardownResidue =>
      addTeardownResidues(generationResidue(), {
        ...EMPTY_TEARDOWN_RESIDUE,
        raf: this.mediaEpochs.pendingScheduledCount
      });
    const disposalSequence = this.options.runtimeDiagnostics?.recordSourceDisposed(
      sourceDiagnostics,
      maxPendingRaf,
      residue()
    );
    if (disposalSequence !== undefined) {
      this.lastDisposalSequence = disposalSequence;
      this.lastGenerationResidue = generationResidue;
    }
    if (playback && mode === "conditional") {
      void playback.whenSettled().then(() => {
        playback.dispose(reason);
        const wasRetiring = this.retiringPlayback === playback;
        if (wasRetiring) {
          this.retiringPlayback = null;
        }
        if (disposalSequence !== undefined) {
          this.options.runtimeDiagnostics?.updateDisposedResidue(
            disposalSequence,
            addTeardownResidues(generationResidue(), this.ownedTeardownResidue())
          );
        }
        if (wasRetiring) {
          this.startGeneration();
        }
      });
    }
  }

  private handleCoordinatorInvalidation(reason: string): void {
    const invalidationClass = classifyYouTubeInvalidation(reason);
    const lookupIntent = this.options.getLookupPlaybackIntent?.() ?? null;
    if (invalidationClass === "infrastructure-pending" && lookupIntent) {
      this.options.onLookupPlaybackHandoffPending?.(lookupIntent.intentId, reason);
    } else if (
      [
        "route-change",
        "ad-start",
        "pip-start",
        "page-hidden",
        "media-error",
        "page-dispose",
        "player-loss-pending",
        "video-loss-pending"
      ].includes(reason)
    ) {
      this.playback?.abandon(reason);
    } else {
      const lookupOperationHeld = this.playback?.snapshot?.holdReasons?.includes("lookup-operation") === true;
      if (!lookupOperationHeld) {
        const transientCaptionSurface = reason === "caption-mutation" ||
          reason === "caption-revision-changed" ||
          reason.startsWith("rebind-");
        this.playback?.release(reason, !transientCaptionSurface);
      }
    }
    emitRuntimeInvalidation(this.options.ui, reason);
  }

  private updateGeometryTracking(): void {
    this.geometry?.setTracking(
      !this.video.paused &&
      !this.suspension &&
      !this.adPhase &&
      (this.lastRenderResult?.hitboxCount ?? 0) > 0
    );
  }

  private refreshGenerationResidue(): void {
    if (this.lastDisposalSequence !== null && this.lastGenerationResidue) {
      this.options.runtimeDiagnostics?.updateDisposedResidue(
        this.lastDisposalSequence,
        addTeardownResidues(this.lastGenerationResidue(), {
          ...EMPTY_TEARDOWN_RESIDUE,
          raf: this.mediaEpochs.pendingScheduledCount
        })
      );
    }
  }

  private ownedTeardownResidue(): RuntimeTeardownResidue {
    return {
      observers: this.resizeObserver ? 1 : 0,
      listeners: this.listenerCountValue,
      timers: 0,
      raf: this.mediaEpochs.pendingScheduledCount,
      overlayNodes: 0,
      activeLease: 0
    };
  }
}

export function createTextSourceRuntime(options: CreateTextSourceRuntimeOptions): YouTubeRuntimeController {
  return new YouTubeRuntimeController(options);
}
