import type { HighlightMatcher, TextMatch } from "../../core-highlighter/src/index.js";

export type BuildMode = "prod" | "dev" | "test";

export interface PageLocationSnapshot {
  readonly href: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly search: string;
}

export interface PageContext {
  readonly window: Window;
  readonly document: Document;
  readonly location: PageLocationSnapshot;
  readonly isTopFrame: boolean;
  readonly buildMode: BuildMode;
  readonly pageGeneration: number;
  readonly siteEnabled: boolean;
  readonly features: { readonly youtubeCaptionsEnabled: boolean };
  readonly signal: AbortSignal;
}

export interface YouTubeRouteClassification {
  readonly protocol: string;
  readonly isHttps: boolean;
  readonly isTopFrame: boolean;
  readonly isWwwYouTube: boolean;
  readonly isExactWatchRoute: boolean;
  readonly routeKey: string;
}

export type SupportDecision =
  | { readonly supported: true; readonly activation: "live" | "synthetic-test" }
  | {
      readonly supported: false;
      readonly reason:
        | "not-top-frame"
        | "unsupported-protocol"
        | "unsupported-host"
        | "unsupported-path"
        | "site-disabled"
        | "feature-disabled";
    };

export type CaptionSourceHealth =
  | "idle"
  | "discovering-player"
  | "player-bound"
  | "discovering-video"
  | "active"
  | "captions-hidden"
  | "adapter-unhealthy"
  | "player-boundary-unresolved"
  | "legacy-wrap-awaiting-native-refresh"
  | "suspended-ad"
  | "suspended-pip"
  | "suspended-hidden"
  | "unsupported-transform"
  | "unsupported-fullscreen-host"
  | "disposed";

export type YouTubeCaptionToggleState = "enabled" | "disabled" | "unknown";

export interface SourceSessionToken {
  readonly sourceId: "youtube-captions";
  readonly sourceSessionId: string;
  readonly sourceGeneration: number;
}

export interface ReconcileTicket {
  readonly sourceGeneration: number;
  readonly sequence: number;
}

export interface MediaBinding {
  readonly video: HTMLVideoElement;
  readonly videoGeneration: number;
  readonly mediaEpoch: number;
}

export interface RawTextRun {
  readonly node: Text;
  readonly unitStart: number;
  readonly unitEnd: number;
  readonly nodeStart: number;
  readonly nodeEnd: number;
  readonly expectedNodeData: string;
}

export interface CaptionMatchUnit {
  readonly snapshotUnitId: string;
  readonly trackId?: string;
  readonly contentLanguage?: string;
  readonly contentRevision?: string;
  readonly startTime?: number;
  readonly endTime?: number;
  readonly windowOrdinal: number;
  readonly lineOrdinal: number;
  /** Exact line text joined by virtual newlines within one caption window. */
  readonly rawText: string;
  /** Real Text-node spans; gaps between runs represent virtual visual-line separators. */
  readonly runs: readonly RawTextRun[];
}

export interface CaptionSurfaceSnapshot {
  readonly playerRoot: HTMLElement;
  readonly captionRoots: readonly HTMLElement[];
  readonly textNodesInOrder: readonly Text[];
}

export interface CaptionFrameSnapshot {
  readonly segmentId: string;
  readonly revision: number;
  readonly surfaceEpoch: number;
  readonly frameFingerprint: string;
  readonly matchUnits: readonly CaptionMatchUnit[];
  readonly contextText: string;
  readonly surface: CaptionSurfaceSnapshot;
  readonly media: MediaBinding;
}

export interface ParsedCaptionFrame {
  readonly frameFingerprint: string;
  readonly matchUnits: readonly CaptionMatchUnit[];
  readonly contextText: string;
  readonly surface: CaptionSurfaceSnapshot;
}

interface DeltaBase {
  readonly session: SourceSessionToken;
  readonly sequence: number;
}

export type TextSourceDelta =
  | (DeltaBase & { readonly type: "upsert"; readonly frame: CaptionFrameSnapshot })
  | (DeltaBase & {
      readonly type: "remove";
      readonly segmentId: string;
      readonly lastRevision: number;
      readonly reason: "captions-hidden" | "surface-lost" | "video-replaced";
    })
  | (DeltaBase & {
      readonly type: "reset";
      readonly reason:
        | "route-change"
        | "feature-disabled"
        | "site-disabled"
        | "captions-disabled"
        | "page-hidden"
        | "ad-start"
        | "pip-start"
        | "media-error"
        | "page-dispose";
    })
  | (DeltaBase & { readonly type: "health"; readonly health: CaptionSourceHealth });

export interface TextSourceSession {
  readonly token: SourceSessionToken;
  readonly diagnostics?: TextSourceSessionDiagnostics;
  requestReconcile?(): void;
  dispose(reason: string): void;
}

export interface TextSourceSessionDiagnostics {
  readonly observers: number;
  readonly listeners: number;
  readonly pendingTimers: number;
  readonly reconcileCount: number;
  readonly mutationBatchCount: number;
  readonly relevantMutationBatchCount: number;
  readonly ignoredMutationBatchCount: number;
}

export interface YouTubeCaptionSource {
  start(emit: (delta: TextSourceDelta) => void): TextSourceSession;
}

export interface TextSourceAdapter {
  readonly id: "youtube-captions";
  canHandle(context: PageContext): SupportDecision;
  create(context: AdapterRuntimeContext): YouTubeCaptionSource;
}

export interface YouTubeLocator {
  findPrimaryPlayer(document: Document): HTMLElement | null;
  findPrimaryVideo(player: HTMLElement): HTMLVideoElement | null;
  findVisibleCaptionWindows(player: HTMLElement): readonly HTMLElement[];
  findVisualLines(window: HTMLElement): readonly HTMLElement[];
  getCaptionToggleState?(player: HTMLElement): YouTubeCaptionToggleState;
  isAdShowing(player: HTMLElement): boolean;
  findFullscreenPortalHost(fullscreenElement: Element, player: HTMLElement): HTMLElement | null;
}

export interface LegacyScanDecision {
  readonly skip: boolean;
  readonly reason?: "watch-boundary-pending" | "reserved-player" | "claimed-caption";
}

export interface LegacyScanGuard {
  shouldSkip(node: Node): LegacyScanDecision;
}

export interface ClaimOwner {
  readonly sourceId: string;
  readonly sourceSessionId: string;
}

export type ClaimResult =
  | { readonly acquired: true; release(): void }
  | { readonly acquired: false; readonly owner: ClaimOwner };

export interface SourceClaimRegistry {
  claim(root: Element, owner: ClaimOwner): ClaimResult;
  getOwner(node: Node): ClaimOwner | null;
}

export interface CaptionDiagnosticsSink {
  update(mutator: (state: unknown) => void): void;
  increment(counter: string): void;
}

export interface AdapterRuntimeContext {
  readonly page: PageContext;
  readonly session: SourceSessionToken;
  readonly media: MediaBinding;
  readonly locator: YouTubeLocator;
  readonly scanGuard: LegacyScanGuard;
  readonly claims: SourceClaimRegistry;
  readonly allocateTicket: () => ReconcileTicket;
  readonly scheduleReconcile: (ticket: ReconcileTicket, work: (ticket: ReconcileTicket) => void) => void;
  readonly now: () => number;
  readonly signal: AbortSignal;
  readonly diagnostics?: CaptionDiagnosticsSink;
}

export interface CoreHighlighterApi {
  findTextMatches(
    text: string,
    matcher: HighlightMatcher,
    options?: { readonly onlyCanonical?: string | null }
  ): TextMatch[];
}

export interface WordActionPolicy {
  readonly allowLookup: boolean;
  readonly allowMarkKnown: boolean;
  readonly allowMarkLearning: boolean;
  readonly allowAddLearning: boolean;
  readonly allowCaptionContextForLearning: boolean;
}

export type InteractionOrigin =
  | "legacy-dom"
  | "manual-page"
  | "youtube-caption"
  | "reserved-player-selection";

export interface LearningStateSnapshot {
  readonly wordbookSource: "local" | "lumoralingo" | "mock-backend";
  readonly masteredCanonicals: ReadonlySet<string>;
  policyFor(canonical: string, origin: InteractionOrigin): WordActionPolicy;
}

export interface MatcherSnapshot {
  readonly matcherGeneration: number;
  readonly wordbookRevision: string | number | null;
  readonly opaqueWordbookKey: string;
  readonly matcher: HighlightMatcher;
  readonly learningState: LearningStateSnapshot;
}

export interface UnitMatches {
  readonly unitId: string;
  readonly matches: readonly TextMatch[];
}

export interface LocalPoint {
  readonly x: number;
  readonly y: number;
}

export interface LocalQuad {
  readonly p1: LocalPoint;
  readonly p2: LocalPoint;
  readonly p3: LocalPoint;
  readonly p4: LocalPoint;
}

export interface UiAnchor {
  getClientRects(): readonly DOMRectReadOnly[];
  getPreferredRect(pointer?: { readonly x: number; readonly y: number }): DOMRectReadOnly | null;
  isValid(): boolean;
}

export type TargetToken =
  | { readonly source: "legacy-dom"; readonly interactionId: string; readonly matchId: string }
  | {
      readonly source: "youtube-caption";
      readonly interactionId: string;
      readonly matchId: string;
      readonly sourceSessionId: string;
      readonly sourceGeneration: number;
      readonly segmentId: string;
      readonly segmentRevision: number;
    }
  | { readonly source: "manual-page"; readonly interactionId: string; readonly matchId: string }
  | {
      readonly source: "reserved-player-selection";
      readonly interactionId: string;
      readonly matchId: string;
      readonly playerGeneration: number;
      readonly selectionSurfaceEpoch: number;
    }
  | {
      readonly source: "youtube-caption-operation";
      readonly interactionId: string;
      readonly matchId: string;
      readonly operationId: string;
      readonly mediaKeyHash: string;
    };

export interface LookupToken {
  readonly popupGeneration: number;
  readonly target: TargetToken;
}

export interface LookupEnvelope {
  readonly transportRequestId: string;
  readonly lookupToken: LookupToken;
}

export interface LookupStreamRequest extends LookupEnvelope {
  readonly type: "OWH_LOOKUP_STREAM";
  readonly word: string;
  readonly canonical: string;
  readonly context?: string;
}

export interface LookupStreamCancel extends LookupEnvelope {
  readonly type: "OWH_LOOKUP_STREAM_CANCEL";
}

export interface CaptionHandleBinding {
  readonly frame: CaptionFrameSnapshot;
  readonly match: TextMatch;
  readonly anchor: UiAnchor;
  readonly primaryElement: HTMLElement;
  readonly hitboxElements: readonly HTMLElement[];
}

export interface LookupTargetBase {
  readonly token: TargetToken;
  readonly wordId?: string;
  readonly canonical: string;
  readonly matchedText: string;
  readonly matchKind: "word" | "phrase" | "selection";
  readonly contextText?: string;
  readonly anchor: UiAnchor;
  getActionPolicy(): WordActionPolicy;
  isValid(): boolean;
  dispose(reason: string): void;
}

export interface ElementLookupTargetHandle extends LookupTargetBase {
  readonly targetKind: "element";
  readonly primaryElement: HTMLElement;
  readonly hitboxElements: readonly HTMLElement[];
}

export interface RangeLookupTargetHandle extends LookupTargetBase {
  readonly targetKind: "range";
  readonly primaryElement: null;
  readonly hitboxElements: readonly [];
}

export type LookupTargetHandle = ElementLookupTargetHandle | RangeLookupTargetHandle;

export interface InteractionTargetRegistry {
  register(handle: LookupTargetHandle): () => void;
  replaceBinding(
    interactionId: string,
    expectedBindingGeneration: number,
    binding: CaptionHandleBinding
  ): { readonly replaced: true; readonly bindingGeneration: number } | { readonly replaced: false };
  resolvePath(path: readonly EventTarget[]): LookupTargetHandle | null;
  resolveRelatedTarget(target: EventTarget | null): LookupTargetHandle | "ui" | null;
  isUiPath(path: readonly EventTarget[]): boolean;
  invalidate(interactionId: string, reason: string): void;
  get(interactionId: string): LookupTargetHandle | null;
}

export type RebindResult =
  | { readonly rebound: true; readonly handles: readonly LookupTargetHandle[] }
  | { readonly rebound: false; readonly reason: "surface-changed" | "ambiguous" | "invalid" };

export interface RendererUpdateResult {
  readonly handles: readonly LookupTargetHandle[];
  readonly visualRectCount: number;
  readonly hitboxCount: number;
  readonly removedInteractionIds?: readonly string[];
}

export interface CaptionOverlayRenderer {
  update(frame: CaptionFrameSnapshot, matches: readonly UnitMatches[]): RendererUpdateResult;
  suspendSurface(reason: string): void;
  resumeSurface(reason: string): boolean;
  rebind(frame: CaptionFrameSnapshot): RebindResult;
  remount(portal: CaptionUiPortal): void;
  clear(reason: string): void;
  dispose(): void;
}

export interface CaptionUiPortal {
  readonly id: string;
  readonly mode: "document" | "fullscreen";
  readonly host: HTMLElement;
  readonly root: HTMLElement;
  recalibrate(): boolean;
  viewportToLocal(rect: DOMRectReadOnly): LocalQuad;
  mountOverlay(node: HTMLElement): void;
  mountToolbar(node: HTMLElement): void;
  mountPopup(node: HTMLElement): void;
  dispose(): void;
}

export interface GeometrySnapshot {
  readonly valid: boolean;
  readonly measuredAt: number;
  readonly rectCount: number;
  readonly positionSignature: string;
}

export interface GeometryController {
  invalidate(reason: string): void;
  setTracking(active: boolean): void;
  measureNow(): GeometrySnapshot;
  dispose(): void;
}

export interface SegmentCoordinator {
  setMatcher(snapshot: MatcherSnapshot): void;
  accept(delta: TextSourceDelta): void;
  getActiveHandle(interactionId: string): LookupTargetHandle | null;
  invalidateSurface(reason: string): void;
  restoreSurface(): void;
  dispose(): void;
}
