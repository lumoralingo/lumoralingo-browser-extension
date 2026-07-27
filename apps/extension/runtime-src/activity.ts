import type { YouTubeLocator } from "../../../packages/text-source-adapters/src/index.js";

export const YOUTUBE_ACTIVITY_HEARTBEAT_MS = 60_000;
export const YOUTUBE_ACTIVITY_MAX_TRUSTED_GAP_MS = 90_000;
export const YOUTUBE_ACTIVITY_MAX_DELTA_SECONDS = 300;

export interface PlaybackActivityScope {
  readonly enabled: boolean;
  readonly signedIn: boolean;
  readonly sessionVersion: string;
}

export interface PlaybackActivityDelta {
  readonly localDate: string;
  readonly activeSecondsDelta: number;
  readonly sessionVersion: string;
}

export interface PlaybackTimeAccumulatorOptions {
  readonly dispatch: (delta: PlaybackActivityDelta) => Promise<unknown> | unknown;
  readonly now?: () => number;
  readonly localDate?: () => string;
  readonly maxTrustedGapMs?: number;
}

export interface PlaybackTimeAccumulatorSnapshot {
  readonly scopeEligible: boolean;
  readonly sessionVersion: string;
  readonly countable: boolean;
  readonly pendingMilliseconds: number;
  readonly pendingLocalDate: string;
  readonly generation: number;
}

export class PlaybackTimeAccumulator {
  private readonly dispatch: PlaybackTimeAccumulatorOptions["dispatch"];
  private readonly now: () => number;
  private readonly localDate: () => string;
  private readonly maxTrustedGapMs: number;
  private scopeEligibleValue = false;
  private sessionVersionValue = "";
  private countableValue = false;
  private lastObservedAt: number | null = null;
  private pendingMilliseconds = 0;
  private pendingLocalDate = "";
  private generation = 0;
  private dispatchQueue: Promise<void> = Promise.resolve();

  constructor(options: PlaybackTimeAccumulatorOptions) {
    this.dispatch = options.dispatch;
    this.now = options.now ?? (() => performance.now());
    this.localDate = options.localDate ?? currentLocalDate;
    this.maxTrustedGapMs = options.maxTrustedGapMs ?? YOUTUBE_ACTIVITY_MAX_TRUSTED_GAP_MS;
  }

  get snapshot(): PlaybackTimeAccumulatorSnapshot {
    return Object.freeze({
      scopeEligible: this.scopeEligibleValue,
      sessionVersion: this.sessionVersionValue,
      countable: this.countableValue,
      pendingMilliseconds: this.pendingMilliseconds,
      pendingLocalDate: this.pendingLocalDate,
      generation: this.generation
    });
  }

  setScope(scope: PlaybackActivityScope): void {
    const sessionVersion = String(scope.sessionVersion ?? "").trim();
    const eligible = Boolean(scope.enabled && scope.signedIn && sessionVersion);
    if (
      eligible === this.scopeEligibleValue &&
      (eligible ? sessionVersion === this.sessionVersionValue : this.sessionVersionValue === "")
    ) {
      return;
    }

    // Setting disable, sign-out, and session changes are privacy boundaries: never final-flush.
    this.generation += 1;
    this.scopeEligibleValue = eligible;
    this.sessionVersionValue = eligible ? sessionVersion : "";
    this.countableValue = false;
    this.lastObservedAt = null;
    this.pendingMilliseconds = 0;
    this.pendingLocalDate = "";
  }

  setCountable(nextCountable: boolean): void {
    const next = Boolean(nextCountable && this.scopeEligibleValue);
    if (next === this.countableValue) {
      return;
    }

    const observedAt = this.now();
    if (this.countableValue) {
      this.capture(observedAt);
      this.countableValue = false;
      this.lastObservedAt = null;
      this.flushPending();
      return;
    }

    this.countableValue = true;
    this.lastObservedAt = observedAt;
    this.pendingLocalDate ||= this.localDate();
  }

  heartbeat(): void {
    if (!this.countableValue) {
      return;
    }
    this.capture(this.now());
    this.flushPending();
  }

  suspendAndFlush(): void {
    if (this.countableValue) {
      this.capture(this.now());
      this.countableValue = false;
      this.lastObservedAt = null;
    }
    if (this.scopeEligibleValue) {
      this.flushPending();
    }
  }

  whenIdle(): Promise<void> {
    return this.dispatchQueue;
  }

  private capture(observedAt: number): void {
    if (!this.countableValue || this.lastObservedAt === null) {
      return;
    }

    const previousLocalDate = this.pendingLocalDate || this.localDate();
    const observedLocalDate = this.localDate();
    const elapsed = observedAt - this.lastObservedAt;
    this.lastObservedAt = observedAt;
    this.pendingLocalDate = previousLocalDate;

    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= this.maxTrustedGapMs) {
      this.pendingMilliseconds += elapsed;
    }

    if (observedLocalDate !== previousLocalDate) {
      this.flushPending();
      // Carry at most the sub-second remainder into the new local day.
      this.pendingLocalDate = observedLocalDate;
    }
  }

  private flushPending(): void {
    if (!this.scopeEligibleValue || !this.pendingLocalDate) {
      return;
    }
    let seconds = Math.floor(this.pendingMilliseconds / 1000);
    if (seconds < 1) {
      return;
    }
    this.pendingMilliseconds -= seconds * 1000;

    const generation = this.generation;
    const sessionVersion = this.sessionVersionValue;
    const localDate = this.pendingLocalDate;
    while (seconds > 0) {
      const activeSecondsDelta = Math.min(seconds, YOUTUBE_ACTIVITY_MAX_DELTA_SECONDS);
      seconds -= activeSecondsDelta;
      this.dispatchQueue = this.dispatchQueue.then(async () => {
        if (
          generation !== this.generation ||
          !this.scopeEligibleValue ||
          sessionVersion !== this.sessionVersionValue
        ) {
          return;
        }
        try {
          await this.dispatch({ localDate, activeSecondsDelta, sessionVersion });
        } catch {
          // The additive endpoint has no idempotency key. Never retry an ambiguous failure.
        }
      });
    }
  }
}

export interface YoutubePlaybackActivityTrackerOptions extends PlaybackTimeAccumulatorOptions {
  readonly document: Document;
  readonly window: Window;
  readonly locator: YouTubeLocator;
  readonly heartbeatMs?: number;
  readonly onChange?: (snapshot: YoutubePlaybackActivityTrackerSnapshot) => void;
}

export interface YoutubePlaybackActivityReconcileInput {
  readonly routeEligible: boolean;
  readonly player: HTMLElement | null;
  readonly scope: PlaybackActivityScope;
}

export interface YoutubePlaybackActivityTrackerSnapshot {
  readonly started: boolean;
  readonly routeEligible: boolean;
  readonly lifecycleSuspended: boolean;
  readonly scopeEligible: boolean;
  readonly playerBound: boolean;
  readonly videoBound: boolean;
  readonly observedPlaying: boolean;
  readonly adShowing: boolean;
  readonly countable: boolean;
  readonly pendingMilliseconds: number;
  readonly generation: number;
}

export class YoutubePlaybackActivityTracker {
  readonly accumulator: PlaybackTimeAccumulator;
  private readonly document: Document;
  private readonly window: Window;
  private readonly locator: YouTubeLocator;
  private readonly heartbeatMs: number;
  private readonly onChange?: (snapshot: YoutubePlaybackActivityTrackerSnapshot) => void;
  private lastPublishedSignature = "";
  private routeEligible = false;
  private lifecycleSuspended = false;
  private player: HTMLElement | null = null;
  private video: HTMLVideoElement | null = null;
  private playerObserver: MutationObserver | null = null;
  private heartbeatTimer: number | null = null;
  private observedPlaying = false;
  private adShowing = false;
  private started = false;
  private disposed = false;

  constructor(options: YoutubePlaybackActivityTrackerOptions) {
    this.document = options.document;
    this.window = options.window;
    this.locator = options.locator;
    this.heartbeatMs = options.heartbeatMs ?? YOUTUBE_ACTIVITY_HEARTBEAT_MS;
    this.onChange = options.onChange;
    this.accumulator = new PlaybackTimeAccumulator(options);
  }

  get snapshot(): YoutubePlaybackActivityTrackerSnapshot {
    const accumulator = this.accumulator.snapshot;
    return Object.freeze({
      started: this.started,
      routeEligible: this.routeEligible,
      lifecycleSuspended: this.lifecycleSuspended,
      scopeEligible: accumulator.scopeEligible,
      playerBound: Boolean(this.player && this.player.isConnected !== false),
      videoBound: Boolean(this.video && this.video.isConnected !== false),
      observedPlaying: this.observedPlaying,
      adShowing: this.adShowing,
      countable: accumulator.countable,
      pendingMilliseconds: accumulator.pendingMilliseconds,
      generation: accumulator.generation
    });
  }

  get observerCount(): number {
    return this.playerObserver ? 1 : 0;
  }

  get listenerCount(): number {
    return this.started ? 3 + (this.video ? VIDEO_ACTIVITY_EVENTS.length : 0) : 0;
  }

  get timerCount(): number {
    return this.heartbeatTimer === null ? 0 : 1;
  }

  start(): void {
    if (this.started || this.disposed) {
      return;
    }
    this.started = true;
    this.document.addEventListener("visibilitychange", this.handlePageVisibility, true);
    this.document.addEventListener("enterpictureinpicture", this.handlePageVisibility, true);
    this.document.addEventListener("leavepictureinpicture", this.handlePageVisibility, true);
    this.publishSnapshot();
  }

  reconcile(input: YoutubePlaybackActivityReconcileInput): void {
    if (this.disposed) {
      return;
    }
    this.accumulator.setScope(input.scope);
    this.routeEligible = input.routeEligible;
    const desiredPlayer =
      this.routeEligible && this.accumulator.snapshot.scopeEligible ? input.player : null;
    this.bindPlayer(desiredPlayer);
    this.refreshAdPhase();
    this.reconcileCountable();
  }

  suspendAndFlush(): void {
    if (this.disposed) {
      return;
    }
    this.lifecycleSuspended = true;
    this.reconcileCountable();
    this.accumulator.suspendAndFlush();
    this.stopHeartbeat();
    this.publishSnapshot();
  }

  resume(): void {
    if (this.disposed) {
      return;
    }
    this.lifecycleSuspended = false;
    this.refreshVideoBinding();
    this.refreshAdPhase();
    this.reconcileCountable();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.suspendAndFlush();
    this.disposed = true;
    this.started = false;
    this.stopHeartbeat();
    this.bindPlayer(null);
    this.document.removeEventListener("visibilitychange", this.handlePageVisibility, true);
    this.document.removeEventListener("enterpictureinpicture", this.handlePageVisibility, true);
    this.document.removeEventListener("leavepictureinpicture", this.handlePageVisibility, true);
    this.publishSnapshot();
  }

  private bindPlayer(nextPlayer: HTMLElement | null): void {
    if (this.player === nextPlayer) {
      this.refreshVideoBinding();
      return;
    }

    this.bindVideo(null);
    this.playerObserver?.disconnect();
    this.playerObserver = null;
    this.player = nextPlayer;
    this.adShowing = false;

    if (!nextPlayer) {
      return;
    }
    const Observer = (this.window as Window & { MutationObserver?: typeof MutationObserver })
      .MutationObserver;
    if (typeof Observer === "function") {
      this.playerObserver = new Observer((records) => this.handlePlayerMutations(records));
      this.playerObserver.observe(nextPlayer, {
        attributes: true,
        attributeFilter: ["class"],
        childList: true,
        subtree: true
      });
    }
    this.refreshAdPhase();
    this.refreshVideoBinding();
  }

  private refreshVideoBinding(): void {
    const nextVideo = this.player && this.player.isConnected !== false
      ? this.locator.findPrimaryVideo(this.player)
      : null;
    if (nextVideo === this.video) {
      return;
    }
    this.bindVideo(nextVideo && nextVideo.isConnected !== false ? nextVideo : null);
  }

  private bindVideo(nextVideo: HTMLVideoElement | null): void {
    if (this.video === nextVideo) {
      return;
    }
    if (this.video) {
      for (const eventName of VIDEO_ACTIVITY_EVENTS) {
        this.video.removeEventListener(eventName, this.handleVideoEvent, true);
      }
    }
    this.accumulator.setCountable(false);
    this.video = nextVideo;
    this.observedPlaying = false;
    if (!nextVideo) {
      this.stopHeartbeat();
      return;
    }
    for (const eventName of VIDEO_ACTIVITY_EVENTS) {
      nextVideo.addEventListener(eventName, this.handleVideoEvent, true);
    }
    if (!this.adShowing && mediaIsAlreadyPlaying(nextVideo)) {
      this.observedPlaying = true;
    }
  }

  private readonly handleVideoEvent = (event: Event): void => {
    if (event.currentTarget !== this.video) {
      return;
    }
    if (event.type === "playing") {
      this.refreshAdPhase();
      this.observedPlaying = !this.adShowing;
    } else if (VIDEO_INTERRUPTION_EVENTS.has(event.type)) {
      this.observedPlaying = false;
    }
    this.reconcileCountable();
  };

  private handlePlayerMutations(records: readonly MutationRecord[]): void {
    const player = this.player;
    if (!player) {
      return;
    }
    const adMayHaveChanged = records.some(
      (record) => record.type === "attributes" && record.target === player
    );
    const videoMayHaveChanged = records.some(
      (record) => mutationCanReplaceVideo(record, player, this.video)
    );
    if (!adMayHaveChanged && !videoMayHaveChanged) {
      return;
    }
    if (adMayHaveChanged) {
      this.refreshAdPhase();
    }
    if (videoMayHaveChanged) {
      this.refreshVideoBinding();
    }
    this.reconcileCountable();
  }

  private refreshAdPhase(): void {
    const previousAdPhase = this.adShowing;
    this.adShowing = Boolean(this.player && this.locator.isAdShowing(this.player));
    if (!previousAdPhase && this.adShowing) {
      this.observedPlaying = false;
    }
  }

  private reconcileCountable(): void {
    const countable = this.isCountable();
    this.accumulator.setCountable(countable);
    if (countable) {
      this.startHeartbeat();
    } else {
      this.stopHeartbeat();
    }
    this.publishSnapshot();
  }

  private isCountable(): boolean {
    const video = this.video;
    if (
      !this.started ||
      this.disposed ||
      this.lifecycleSuspended ||
      !this.routeEligible ||
      !this.accumulator.snapshot.scopeEligible ||
      !video ||
      !this.observedPlaying ||
      this.adShowing
    ) {
      return false;
    }
    const observable =
      this.document.visibilityState === "visible" ||
      pictureInPictureElement(this.document) === video;
    return Boolean(
      observable &&
      video.paused === false &&
      video.ended !== true &&
      video.seeking !== true &&
      video.readyState >= 3
    );
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      return;
    }
    this.heartbeatTimer = this.window.setInterval(() => {
      this.refreshVideoBinding();
      this.refreshAdPhase();
      this.reconcileCountable();
      this.accumulator.heartbeat();
      this.publishSnapshot();
    }, this.heartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer === null) {
      return;
    }
    this.window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private publishSnapshot(): void {
    if (!this.onChange) {
      return;
    }
    const snapshot = this.snapshot;
    const signature = [
      snapshot.started,
      snapshot.routeEligible,
      snapshot.lifecycleSuspended,
      snapshot.scopeEligible,
      snapshot.playerBound,
      snapshot.videoBound,
      snapshot.observedPlaying,
      snapshot.adShowing,
      snapshot.countable,
      snapshot.pendingMilliseconds,
      snapshot.generation
    ].join(":");
    if (signature === this.lastPublishedSignature) {
      return;
    }
    this.lastPublishedSignature = signature;
    this.onChange(snapshot);
  }

  private readonly handlePageVisibility = (): void => {
    this.reconcileCountable();
  };
}

const VIDEO_ACTIVITY_EVENTS = [
  "playing",
  "pause",
  "waiting",
  "stalled",
  "seeking",
  "seeked",
  "ended",
  "error",
  "emptied"
] as const;
const VIDEO_INTERRUPTION_EVENTS = new Set<string>([
  "pause",
  "waiting",
  "stalled",
  "seeking",
  "ended",
  "error",
  "emptied"
]);

function mediaIsAlreadyPlaying(video: HTMLVideoElement): boolean {
  try {
    return (
      video.paused === false &&
      video.ended !== true &&
      video.seeking !== true &&
      video.readyState >= 3
    );
  } catch {
    return false;
  }
}

function pictureInPictureElement(document: Document): Element | null {
  return (document as Document & { pictureInPictureElement?: Element | null })
    .pictureInPictureElement ?? null;
}

function mutationCanReplaceVideo(
  record: MutationRecord,
  player: HTMLElement,
  video: HTMLVideoElement | null
): boolean {
  if (record.type !== "childList") {
    return false;
  }
  if (video && video.isConnected === false) {
    return true;
  }
  const changedNodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
  return changedNodes.some((node) => {
    if (node === video || node === player) {
      return true;
    }
    if (node.nodeType !== 1) {
      return false;
    }
    const element = node as Element;
    try {
      return element.matches("video") || Boolean(element.querySelector("video"));
    } catch {
      return false;
    }
  });
}

function currentLocalDate(): string {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
