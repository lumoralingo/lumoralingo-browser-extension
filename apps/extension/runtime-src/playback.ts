export const PAUSE_HOVER_INTENT_MS = 100;
export const INTERACTION_LEAVE_GRACE_MS = 220;
export const MAX_POINTER_DRIFT_PX = 6;
export const MEDIA_OPERATION_EVENT_TIMEOUT_MS = 1000;

export type InteractionHoldReason =
  | "highlight-pointer"
  | "highlight-focus"
  | "toolbar-pointer"
  | "toolbar-focus"
  | "popup-open"
  | "popup-pointer"
  | "popup-focus"
  | "portal-remount"
  | "lookup-operation";

export interface MediaLeaseProvenance {
  readonly sourceSessionId: string;
  readonly videoGeneration: number;
  readonly mediaEpoch: number;
}

export interface HoldOwner extends MediaLeaseProvenance {
  readonly interactionId: string;
}

export interface InteractionHold {
  readonly reason: InteractionHoldReason;
  readonly owner: HoldOwner;
}

export interface PlaybackMedia {
  readonly paused: boolean;
  readonly ended: boolean;
  readonly seeking: boolean;
  pause(): void;
  play(): Promise<void> | void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface PlaybackClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type PlaybackLeaseState =
  | "IDLE"
  | "ARMING"
  | "ACQUIRING_PAUSE"
  | "HELD_PASSIVE"
  | "HELD_OWNED"
  | "RELEASE_PENDING"
  | "RESUMING"
  | "RELEASED_PAUSED"
  | "OVERRIDDEN"
  | "DISPOSED";

export interface PauseLease {
  readonly leaseId: string;
  readonly provenance: MediaLeaseProvenance;
  readonly video: PlaybackMedia;
  readonly wasPlayingBeforeAcquire: boolean;
  activeInteractionId: string;
  pausedByExtension: boolean;
  userOverrodePlayback: boolean;
  releaseRequested: boolean;
  released: boolean;
}

export interface ExpectedMediaOperation {
  readonly operationId: number;
  readonly type: "pause" | "play";
  readonly leaseId: string;
  readonly video: PlaybackMedia;
  readonly videoGeneration: number;
  readonly mediaEpoch: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  state: "pending" | "consumed" | "rejected" | "expired";
}

export interface PlaybackLeaseSnapshot {
  readonly state: PlaybackLeaseState;
  readonly owned: boolean;
  readonly activeInteractionId: string | null;
  readonly holdReasons: readonly InteractionHoldReason[];
  readonly overrideReason: string | null;
  readonly pendingOperation: Readonly<ExpectedMediaOperation> | null;
  readonly lastReleaseOutcome: "resumed" | "paused" | "abandoned" | null;
}

export interface PlaybackLeaseControllerOptions {
  readonly media: PlaybackMedia;
  readonly provenance: MediaLeaseProvenance;
  readonly clock?: PlaybackClock;
  readonly hoverIntentMs?: number;
  readonly leaveGraceMs?: number;
  readonly maxPointerDriftPx?: number;
  readonly operationTimeoutMs?: number;
  readonly isDocumentVisible?: () => boolean;
  readonly getCurrentBinding?: () => {
    readonly media: PlaybackMedia;
    readonly provenance: MediaLeaseProvenance;
  } | null;
  readonly createLeaseId?: (ordinal: number) => string;
  readonly onStateChange?: (snapshot: PlaybackLeaseSnapshot) => void;
  readonly onOverride?: (reason: string) => void;
}

const browserClock: PlaybackClock = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>)
};

function sameProvenance(a: MediaLeaseProvenance, b: MediaLeaseProvenance): boolean {
  return (
    a.sourceSessionId === b.sourceSessionId &&
    a.videoGeneration === b.videoGeneration &&
    a.mediaEpoch === b.mediaEpoch
  );
}

function sameOwner(a: HoldOwner, b: HoldOwner): boolean {
  return a.interactionId === b.interactionId && sameProvenance(a, b);
}

export class PlaybackLeaseController {
  private readonly media: PlaybackMedia;
  private readonly provenance: MediaLeaseProvenance;
  private readonly clock: PlaybackClock;
  private readonly holds = new Map<InteractionHoldReason, HoldOwner>();
  private stateValue: PlaybackLeaseState = "IDLE";
  private lease: PauseLease | null = null;
  private expectedOperation: ExpectedMediaOperation | null = null;
  private expectedOperationTimer: unknown = null;
  private armTimer: unknown = null;
  private releaseTimer: unknown = null;
  private armOwner: HoldOwner | null = null;
  private armPoint: { readonly x: number; readonly y: number } | null = null;
  private queuedReacquire: HoldOwner | null = null;
  private operationOrdinal = 0;
  private leaseOrdinal = 0;
  private armOrdinal = 0;
  private overrideReasonValue: string | null = null;
  private lastReleaseOutcomeValue: "resumed" | "paused" | "abandoned" | null = null;
  private readonly settleWaiters = new Set<() => void>();
  private disposed = false;

  constructor(private readonly options: PlaybackLeaseControllerOptions) {
    this.media = options.media;
    this.provenance = Object.freeze({ ...options.provenance });
    this.clock = options.clock ?? browserClock;
    this.media.addEventListener("pause", this.handlePause);
    this.media.addEventListener("play", this.handlePlay);
    this.media.addEventListener("seeking", this.handleSeeking);
    this.media.addEventListener("ended", this.handleTerminalMedia);
    this.media.addEventListener("error", this.handleTerminalMedia);
  }

  get state(): PlaybackLeaseState {
    return this.stateValue;
  }

  get activeLease(): Readonly<PauseLease> | null {
    return this.lease;
  }

  get pendingOperation(): Readonly<ExpectedMediaOperation> | null {
    return this.expectedOperation;
  }

  get listenerCount(): number {
    return this.disposed ? 0 : 5;
  }

  get activeLeaseCount(): number {
    return this.lease ? 1 : 0;
  }

  get pendingTimerCount(): number {
    return Number(this.expectedOperationTimer !== null) +
      Number(this.armTimer !== null) +
      Number(this.releaseTimer !== null);
  }

  get snapshot(): PlaybackLeaseSnapshot {
    return Object.freeze({
      state: this.stateValue,
      owned: this.lease?.pausedByExtension === true,
      activeInteractionId: this.lease?.activeInteractionId ?? this.armOwner?.interactionId ?? null,
      holdReasons: Object.freeze(Array.from(this.holds.keys()).sort()),
      overrideReason: this.overrideReasonValue,
      pendingOperation: this.expectedOperation,
      lastReleaseOutcome: this.lastReleaseOutcomeValue
    });
  }

  whenSettled(): Promise<void> {
    if (this.isSettled()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.settleWaiters.add(resolve));
  }

  pointerEnter(
    owner: HoldOwner,
    point?: { readonly x: number; readonly y: number },
    elapsedIntentMs = 0
  ): boolean {
    if (!this.acceptOwner(owner)) {
      return false;
    }
    const lookupOwner = this.lookupOperationOwner();
    if (lookupOwner) {
      this.setHold("highlight-pointer", owner);
      if (this.stateValue === "RELEASE_PENDING") {
        this.restoreHeldStateIfPending();
      }
      return true;
    }
    this.prepareInteraction(owner);
    this.setHold("highlight-pointer", owner);
    if (this.stateValue === "RESUMING") {
      this.queuedReacquire = owner;
      return true;
    }
    if (this.stateValue === "OVERRIDDEN") {
      return true;
    }
    if (this.lease) {
      this.restoreHeldStateIfPending();
      return true;
    }
    this.arm(owner, point ?? null, elapsedIntentMs);
    return true;
  }

  pointerMove(point: { readonly x: number; readonly y: number }): boolean {
    if (this.stateValue !== "ARMING" || !this.armPoint) {
      return false;
    }
    const distance = Math.hypot(point.x - this.armPoint.x, point.y - this.armPoint.y);
    if (distance > (this.options.maxPointerDriftPx ?? MAX_POINTER_DRIFT_PX)) {
      const owner = this.armOwner;
      const pointerOwner = this.holds.get("highlight-pointer");
      if (owner && pointerOwner && sameOwner(pointerOwner, owner)) {
        // Keep the original hover intent while the pointer settles inside the
        // same logical caption target. Crossing into another target still
        // leaves the old owner and starts a fresh intent for the new target.
        this.armPoint = point;
        return true;
      }
    }
    return false;
  }

  pointerLeave(owner: HoldOwner): void {
    this.removeHold("highlight-pointer", owner);
  }

  addHold(reason: InteractionHoldReason, owner: HoldOwner, acquireImmediately = reason !== "highlight-pointer"): boolean {
    if (!this.acceptOwner(owner)) {
      return false;
    }
    const lookupOwner = this.lookupOperationOwner();
    if (lookupOwner && reason !== "lookup-operation") {
      this.setHold(reason, owner);
      if (this.stateValue === "RESUMING") {
        this.queuedReacquire = lookupOwner;
      } else if (this.stateValue === "RELEASE_PENDING") {
        this.restoreHeldStateIfPending();
      }
      return true;
    }
    this.prepareInteraction(owner);
    this.setHold(reason, owner);
    if (this.stateValue === "RESUMING") {
      this.queuedReacquire = owner;
      return true;
    }
    if (this.stateValue === "RELEASE_PENDING") {
      this.restoreHeldStateIfPending();
    }
    if (acquireImmediately && !this.lease && this.stateValue !== "OVERRIDDEN") {
      this.acquireNow(owner);
    } else if (!acquireImmediately && !this.lease && this.stateValue === "IDLE") {
      this.arm(owner, null);
    }
    return true;
  }

  removeHold(reason: InteractionHoldReason, owner?: HoldOwner): void {
    const heldBy = this.holds.get(reason);
    if (!heldBy || (owner && !sameOwner(heldBy, owner))) {
      return;
    }
    this.holds.delete(reason);
    if (this.holds.size > 0) {
      if (reason === "lookup-operation") {
        const nextOwner = Array.from(this.holds.values()).at(-1) ?? null;
        this.armOwner = nextOwner;
        if (this.lease && nextOwner) {
          this.lease.activeInteractionId = nextOwner.interactionId;
        }
      }
      this.notify();
      return;
    }
    if (this.stateValue === "ARMING") {
      this.cancelArming();
      this.transition("IDLE");
      return;
    }
    if (this.stateValue === "OVERRIDDEN") {
      this.finishOverriddenLease();
      return;
    }
    if (this.lease) {
      this.requestReleaseAfterGrace();
      return;
    }
    this.notify();
  }

  transferInteraction(nextOwner: HoldOwner): boolean {
    if (!this.acceptOwner(nextOwner)) {
      return false;
    }
    this.cancelReleaseTimer();
    this.cancelArming();
    this.holds.clear();
    this.armOwner = nextOwner;
    if (this.lease) {
      this.lease.activeInteractionId = nextOwner.interactionId;
    }
    this.notify();
    return true;
  }

  handleWindowBlur(): void {
    if (this.disposed) {
      return;
    }
    this.cancelArming();
    for (const reason of [
      "highlight-pointer",
      "highlight-focus",
      "toolbar-pointer",
      "toolbar-focus",
      "popup-pointer",
      "popup-focus"
    ] as const) {
      this.holds.delete(reason);
    }
    if (this.holds.size > 0) {
      if (this.lease && this.stateValue !== "OVERRIDDEN" && this.stateValue !== "RESUMING") {
        this.restoreHeldStateIfPending();
      } else {
        this.notify();
      }
      return;
    }
    if (this.stateValue === "ARMING") {
      this.transition("IDLE");
    } else if (this.stateValue === "OVERRIDDEN") {
      this.finishOverriddenLease();
    } else if (this.lease) {
      this.requestReleaseAfterGrace();
    } else {
      this.transition("IDLE");
    }
  }

  acquireNow(owner: HoldOwner): boolean {
    if (!this.acceptOwner(owner) || this.disposed || this.stateValue === "OVERRIDDEN") {
      return false;
    }
    this.cancelArming();
    this.cancelReleaseTimer();
    if (this.lease) {
      this.lease.activeInteractionId = owner.interactionId;
      this.restoreHeldStateIfPending();
      return true;
    }

    const wasPlayingBeforeAcquire = !this.media.paused;
    const lease: PauseLease = {
      leaseId: this.options.createLeaseId?.(++this.leaseOrdinal) ?? `playback-lease:${this.leaseOrdinal}`,
      provenance: this.provenance,
      video: this.media,
      wasPlayingBeforeAcquire,
      activeInteractionId: owner.interactionId,
      pausedByExtension: false,
      userOverrodePlayback: false,
      releaseRequested: false,
      released: false
    };
    this.lease = lease;
    this.armOwner = owner;
    this.overrideReasonValue = null;

    if (!wasPlayingBeforeAcquire) {
      this.transition("HELD_PASSIVE");
      return true;
    }

    this.transition("ACQUIRING_PAUSE");
    const operation = this.beginOperation("pause", lease);
    try {
      this.media.pause();
    } catch {
      this.rejectOperation(operation);
      this.lease = null;
      this.transition("IDLE");
      return false;
    }

    if (!this.isCurrentLease(lease) || lease.userOverrodePlayback || !this.sameCurrentBinding()) {
      return false;
    }
    if (!this.media.paused) {
      this.rejectOperation(operation);
      this.lease = null;
      this.transition("IDLE");
      return false;
    }
    lease.pausedByExtension = true;
    this.transition("HELD_OWNED");
    if (lease.releaseRequested && !this.expectedOperation) {
      this.beginConditionalRelease("release-during-acquire");
    }
    return true;
  }

  release(reason = "released", immediate = true): void {
    if (this.disposed) {
      return;
    }
    this.holds.clear();
    this.cancelArming();
    this.cancelReleaseTimer();
    if (!this.lease) {
      this.transition("IDLE");
      return;
    }
    this.lease.releaseRequested = true;
    if (this.expectedOperation?.type === "pause") {
      if (immediate) {
        this.notify();
      } else {
        this.requestReleaseAfterGrace();
      }
      return;
    }
    if (immediate) {
      this.beginConditionalRelease(reason);
    } else {
      this.requestReleaseAfterGrace();
    }
  }

  override(reason: string): void {
    if (this.disposed || (!this.lease && this.stateValue === "IDLE")) {
      return;
    }
    this.cancelArming();
    this.cancelReleaseTimer();
    if (this.expectedOperation) {
      this.rejectOperation(this.expectedOperation);
    }
    if (this.lease) {
      this.lease.userOverrodePlayback = true;
      this.lease.pausedByExtension = false;
    }
    this.overrideReasonValue = reason;
    this.transition("OVERRIDDEN");
    this.options.onOverride?.(reason);
    if (this.holds.size === 0) {
      this.finishOverriddenLease();
    }
  }

  abandon(reason = "abandoned"): void {
    if (this.disposed) {
      return;
    }
    this.abandonInternal(reason);
    this.transition("IDLE");
  }

  dispose(reason = "disposed"): void {
    if (this.disposed) {
      return;
    }
    this.abandonInternal(reason);
    this.disposed = true;
    this.media.removeEventListener("pause", this.handlePause);
    this.media.removeEventListener("play", this.handlePlay);
    this.media.removeEventListener("seeking", this.handleSeeking);
    this.media.removeEventListener("ended", this.handleTerminalMedia);
    this.media.removeEventListener("error", this.handleTerminalMedia);
    this.transition("DISPOSED");
  }

  private readonly handlePause: EventListener = (event): void => {
    if (event.target && event.target !== (this.media as unknown as EventTarget)) {
      return;
    }
    if (!this.sameCurrentBinding()) {
      this.abandon("stale-media-binding");
      return;
    }
    const operation = this.expectedOperation;
    if (operation?.type === "play") {
      this.rejectOperation(operation);
      if (this.lease) {
        this.lease.userOverrodePlayback = true;
      }
      this.overrideReasonValue = "external-pause";
      this.options.onOverride?.("external-pause");
      this.finishRelease(false);
      return;
    }
    if (!operation) {
      return;
    }
    this.consumeOperation(operation);
    if (this.lease?.releaseRequested && this.releaseTimer === null) {
      this.beginConditionalRelease("pause-operation-complete");
    }
  };

  private readonly handlePlay: EventListener = (event): void => {
    if (event.target && event.target !== (this.media as unknown as EventTarget)) {
      return;
    }
    if (!this.sameCurrentBinding()) {
      this.abandon("stale-media-binding");
      return;
    }
    const operation = this.expectedOperation;
    if (operation?.type === "play") {
      this.consumeOperation(operation);
      this.finishRelease(!this.media.paused);
      return;
    }
    if (operation?.type === "pause") {
      this.rejectOperation(operation);
    }
    if (
      this.stateValue === "ARMING" ||
      this.stateValue === "ACQUIRING_PAUSE" ||
      this.stateValue === "HELD_OWNED" ||
      this.stateValue === "HELD_PASSIVE" ||
      this.stateValue === "RELEASE_PENDING"
    ) {
      this.override("external-play");
    }
  };

  private readonly handleSeeking: EventListener = (): void => {
    this.override("seeking");
  };

  private readonly handleTerminalMedia: EventListener = (event): void => {
    this.abandon(event.type === "ended" ? "ended" : "media-error");
  };

  private acceptOwner(owner: HoldOwner): boolean {
    return !this.disposed && sameProvenance(owner, this.provenance);
  }

  private lookupOperationOwner(): HoldOwner | null {
    return this.holds.get("lookup-operation") ?? null;
  }

  private prepareInteraction(owner: HoldOwner): void {
    const currentId = this.lease?.activeInteractionId ?? this.armOwner?.interactionId;
    if (currentId && currentId !== owner.interactionId) {
      this.transferInteraction(owner);
    } else {
      this.armOwner = owner;
    }
  }

  private setHold(reason: InteractionHoldReason, owner: HoldOwner): void {
    this.holds.set(reason, Object.freeze({ ...owner }));
    this.cancelReleaseTimer();
    this.notify();
  }

  private arm(
    owner: HoldOwner,
    point: { readonly x: number; readonly y: number } | null,
    elapsedIntentMs = 0
  ): void {
    if (this.disposed || this.lease || this.stateValue === "OVERRIDDEN") {
      return;
    }
    this.cancelArming();
    this.armOwner = owner;
    this.armPoint = point;
    const ordinal = ++this.armOrdinal;
    this.transition("ARMING");
    const elapsed = Number.isFinite(elapsedIntentMs) ? Math.max(0, elapsedIntentMs) : 0;
    const delayMs = Math.max(0, (this.options.hoverIntentMs ?? PAUSE_HOVER_INTENT_MS) - elapsed);
    if (delayMs === 0) {
      this.acquireNow(owner);
      return;
    }
    this.armTimer = this.clock.setTimeout(() => {
      this.armTimer = null;
      if (
        this.disposed ||
        ordinal !== this.armOrdinal ||
        this.stateValue !== "ARMING" ||
        this.armOwner?.interactionId !== owner.interactionId ||
        !this.holds.has("highlight-pointer")
      ) {
        return;
      }
      this.acquireNow(owner);
    }, delayMs);
  }

  private cancelArming(): void {
    this.armOrdinal += 1;
    if (this.armTimer !== null) {
      this.clock.clearTimeout(this.armTimer);
      this.armTimer = null;
    }
    this.armOwner = null;
    this.armPoint = null;
  }

  private requestReleaseAfterGrace(): void {
    if (!this.lease || this.releaseTimer !== null) {
      return;
    }
    this.lease.releaseRequested = true;
    this.transition("RELEASE_PENDING");
    const lease = this.lease;
    this.releaseTimer = this.clock.setTimeout(() => {
      this.releaseTimer = null;
      if (!this.isCurrentLease(lease) || this.holds.size > 0) {
        return;
      }
      if (this.expectedOperation?.type === "pause") {
        lease.releaseRequested = true;
        return;
      }
      this.beginConditionalRelease("leave-grace-expired");
    }, this.options.leaveGraceMs ?? INTERACTION_LEAVE_GRACE_MS);
  }

  private restoreHeldStateIfPending(): void {
    this.cancelReleaseTimer();
    if (!this.lease) {
      return;
    }
    this.lease.releaseRequested = false;
    this.transition(this.lease.pausedByExtension ? "HELD_OWNED" : "HELD_PASSIVE");
  }

  private beginConditionalRelease(_reason: string): void {
    const lease = this.lease;
    if (!lease || lease.released || this.holds.size > 0) {
      if (this.holds.size > 0) {
        this.restoreHeldStateIfPending();
      }
      return;
    }
    if (this.expectedOperation) {
      lease.releaseRequested = true;
      return;
    }
    if (!this.shouldResume(lease)) {
      this.finishRelease(false);
      return;
    }

    this.transition("RESUMING");
    const operation = this.beginOperation("play", lease);
    let playResult: Promise<void> | void;
    try {
      playResult = this.media.play();
    } catch {
      this.rejectOperation(operation);
      this.finishRelease(false);
      return;
    }
    Promise.resolve(playResult).then(
      () => {
        if (
          this.expectedOperation === operation &&
          operation.state === "pending" &&
          this.isCurrentLease(lease) &&
          this.sameCurrentBinding()
        ) {
          this.consumeOperation(operation);
          this.finishRelease(!this.media.paused);
        }
      },
      () => {
        if (this.expectedOperation === operation && this.isCurrentLease(lease) && this.sameCurrentBinding()) {
          this.rejectOperation(operation);
          this.finishRelease(false);
        }
      }
    );
  }

  private shouldResume(lease: PauseLease): boolean {
    return (
      lease.pausedByExtension &&
      lease.wasPlayingBeforeAcquire &&
      !lease.userOverrodePlayback &&
      !lease.released &&
      this.sameCurrentBinding() &&
      this.media.paused &&
      !this.media.ended &&
      !this.media.seeking &&
      (this.options.isDocumentVisible?.() ?? true) &&
      this.holds.size === 0 &&
      this.expectedOperation === null
    );
  }

  private sameCurrentBinding(): boolean {
    const binding = this.options.getCurrentBinding
      ? this.options.getCurrentBinding()
      : { media: this.media, provenance: this.provenance };
    return Boolean(
      binding && binding.media === this.media && sameProvenance(binding.provenance, this.provenance)
    );
  }

  private beginOperation(type: "pause" | "play", lease: PauseLease): ExpectedMediaOperation {
    if (this.expectedOperation) {
      throw new Error("Playback media operations must not overlap");
    }
    const issuedAt = this.clock.now();
    const operation: ExpectedMediaOperation = {
      operationId: ++this.operationOrdinal,
      type,
      leaseId: lease.leaseId,
      video: this.media,
      videoGeneration: this.provenance.videoGeneration,
      mediaEpoch: this.provenance.mediaEpoch,
      issuedAt,
      expiresAt: issuedAt + (this.options.operationTimeoutMs ?? MEDIA_OPERATION_EVENT_TIMEOUT_MS),
      state: "pending"
    };
    this.expectedOperation = operation;
    this.expectedOperationTimer = this.clock.setTimeout(
      () => this.expireOperation(operation),
      this.options.operationTimeoutMs ?? MEDIA_OPERATION_EVENT_TIMEOUT_MS
    );
    this.notify();
    return operation;
  }

  private consumeOperation(operation: ExpectedMediaOperation): void {
    if (this.expectedOperation !== operation || operation.state !== "pending") {
      return;
    }
    operation.state = "consumed";
    this.clearOperationSlot(operation);
  }

  private rejectOperation(operation: ExpectedMediaOperation): void {
    if (this.expectedOperation !== operation || operation.state !== "pending") {
      return;
    }
    operation.state = "rejected";
    this.clearOperationSlot(operation);
  }

  private expireOperation(operation: ExpectedMediaOperation): void {
    if (this.expectedOperation !== operation || operation.state !== "pending") {
      return;
    }
    operation.state = "expired";
    this.clearOperationSlot(operation);
    if (!this.sameCurrentBinding()) {
      this.abandon("stale-media-binding");
      return;
    }
    if (operation.type === "pause") {
      if (this.lease?.releaseRequested && this.releaseTimer === null) {
        this.beginConditionalRelease("pause-operation-timeout");
      }
      return;
    }
    this.finishRelease(false);
  }

  private clearOperationSlot(operation: ExpectedMediaOperation): void {
    if (this.expectedOperation !== operation) {
      return;
    }
    this.expectedOperation = null;
    if (this.expectedOperationTimer !== null) {
      this.clock.clearTimeout(this.expectedOperationTimer);
      this.expectedOperationTimer = null;
    }
    this.notify();
  }

  private finishRelease(resumed: boolean): void {
    const lease = this.lease;
    if (lease) {
      lease.released = true;
    }
    if (this.expectedOperation) {
      this.rejectOperation(this.expectedOperation);
    }
    this.lease = null;
    this.armOwner = null;
    this.lastReleaseOutcomeValue = resumed ? "resumed" : "paused";
    this.transition(resumed ? "IDLE" : "RELEASED_PAUSED");
    const reacquire = this.queuedReacquire ?? this.firstHoldOwner();
    this.queuedReacquire = null;
    if (this.stateValue === "RELEASED_PAUSED") {
      this.transition("IDLE");
    }
    if (reacquire && this.holds.size > 0 && !this.disposed) {
      this.acquireNow(reacquire);
    }
  }

  private finishOverriddenLease(): void {
    if (this.expectedOperation) {
      this.rejectOperation(this.expectedOperation);
    }
    this.lease = null;
    this.armOwner = null;
    this.queuedReacquire = null;
    this.transition("IDLE");
  }

  private firstHoldOwner(): HoldOwner | null {
    return this.holds.values().next().value ?? null;
  }

  private isCurrentLease(lease: PauseLease): boolean {
    return this.lease === lease && lease.video === this.media && sameProvenance(lease.provenance, this.provenance);
  }

  private cancelReleaseTimer(): void {
    if (this.releaseTimer !== null) {
      this.clock.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
  }

  private abandonInternal(_reason: string): void {
    this.cancelArming();
    this.cancelReleaseTimer();
    if (this.expectedOperation) {
      this.rejectOperation(this.expectedOperation);
    }
    this.holds.clear();
    this.lease = null;
    this.armOwner = null;
    this.queuedReacquire = null;
    this.lastReleaseOutcomeValue = "abandoned";
  }

  private transition(state: PlaybackLeaseState): void {
    this.stateValue = state;
    this.notify();
    if (this.isSettled()) {
      for (const resolve of this.settleWaiters) {
        resolve();
      }
      this.settleWaiters.clear();
    }
  }

  private notify(): void {
    this.options.onStateChange?.(this.snapshot);
  }

  private isSettled(): boolean {
    return (
      this.stateValue === "DISPOSED" ||
      (this.stateValue === "IDLE" && this.lease === null && this.expectedOperation === null)
    );
  }
}

export function createPlaybackLeaseController(options: PlaybackLeaseControllerOptions): PlaybackLeaseController {
  return new PlaybackLeaseController(options);
}
