import type { ReconcileTicket } from "../../../packages/text-source-adapters/src/index.js";

export interface AnimationFrameClock {
  request(callback: FrameRequestCallback): number;
  cancel(handle: number): void;
}

function animationFrameClock(window: Window): AnimationFrameClock {
  return {
    request: (callback) => window.requestAnimationFrame(callback),
    cancel: (handle) => window.cancelAnimationFrame(handle)
  };
}

export class ReconcileScheduler {
  private sequence = 0;
  private pending:
    | { readonly ticket: ReconcileTicket; readonly work: (ticket: ReconcileTicket) => void }
    | null = null;
  private frameHandle: number | null = null;
  private maxPendingRaf = 0;
  private disposed = false;

  constructor(
    readonly sourceGeneration: number,
    private readonly frames: AnimationFrameClock
  ) {}

  static forWindow(sourceGeneration: number, window: Window): ReconcileScheduler {
    return new ReconcileScheduler(sourceGeneration, animationFrameClock(window));
  }

  get pendingRafCount(): number {
    return this.frameHandle === null ? 0 : 1;
  }

  get maxPendingRafCount(): number {
    return this.maxPendingRaf;
  }

  allocateTicket(): ReconcileTicket {
    return Object.freeze({ sourceGeneration: this.sourceGeneration, sequence: ++this.sequence });
  }

  schedule(ticket: ReconcileTicket, work: (ticket: ReconcileTicket) => void): void {
    if (this.disposed || ticket.sourceGeneration !== this.sourceGeneration) {
      return;
    }
    if (!this.pending || ticket.sequence >= this.pending.ticket.sequence) {
      this.pending = { ticket, work };
    }
    if (this.frameHandle !== null) {
      return;
    }
    this.frameHandle = this.frames.request(() => {
      this.frameHandle = null;
      const pending = this.pending;
      this.pending = null;
      if (!this.disposed && pending) {
        pending.work(pending.ticket);
      }
    });
    this.maxPendingRaf = Math.max(this.maxPendingRaf, this.pendingRafCount);
  }

  flushNow(): void {
    if (this.frameHandle !== null) {
      this.frames.cancel(this.frameHandle);
      this.frameHandle = null;
    }
    const pending = this.pending;
    this.pending = null;
    if (!this.disposed && pending) {
      pending.work(pending.ticket);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.frameHandle !== null) {
      this.frames.cancel(this.frameHandle);
      this.frameHandle = null;
    }
    this.pending = null;
  }
}

export interface SemanticMediaTuple {
  readonly routeKey: string;
  readonly playerIdentity: object | null;
  readonly videoIdentity: object | null;
  readonly adPhase: "content" | "ad";
  readonly metadataCycle: number;
  readonly currentSrcHint: string;
}

export interface MediaEpochTransition {
  readonly changed: boolean;
  readonly mediaEpoch: number;
  readonly tuple: SemanticMediaTuple;
}

export interface MediaEpochControllerOptions {
  readonly initial?: Partial<SemanticMediaTuple>;
  readonly schedule?: (callback: () => void) => unknown;
  readonly cancelScheduled?: (handle: unknown) => void;
  readonly onTransition?: (transition: MediaEpochTransition) => void;
}

const EMPTY_MEDIA_TUPLE: SemanticMediaTuple = Object.freeze({
  routeKey: "",
  playerIdentity: null,
  videoIdentity: null,
  adPhase: "content",
  metadataCycle: 0,
  currentSrcHint: ""
});

function freezeTuple(tuple: SemanticMediaTuple): SemanticMediaTuple {
  return Object.freeze({ ...tuple });
}

function mediaTuplesEqual(a: SemanticMediaTuple, b: SemanticMediaTuple): boolean {
  return (
    a.routeKey === b.routeKey &&
    a.playerIdentity === b.playerIdentity &&
    a.videoIdentity === b.videoIdentity &&
    a.adPhase === b.adPhase &&
    a.metadataCycle === b.metadataCycle &&
    a.currentSrcHint === b.currentSrcHint
  );
}

export class MediaEpochController {
  private accepted: SemanticMediaTuple | null = null;
  private pending: SemanticMediaTuple;
  private epoch = 0;
  private scheduled = false;
  private scheduledHandle: unknown = null;
  private maxPendingScheduled = 0;
  private disposed = false;

  constructor(private readonly options: MediaEpochControllerOptions = {}) {
    this.pending = freezeTuple({ ...EMPTY_MEDIA_TUPLE, ...options.initial });
  }

  get mediaEpoch(): number {
    return this.epoch;
  }

  get currentTuple(): SemanticMediaTuple {
    return this.accepted ?? this.pending;
  }

  get pendingScheduledCount(): number {
    return this.scheduled ? 1 : 0;
  }

  get maxPendingScheduledCount(): number {
    return this.maxPendingScheduled;
  }

  signal(change: Partial<SemanticMediaTuple>): void {
    if (this.disposed) {
      return;
    }
    this.pending = freezeTuple({ ...this.pending, ...change });
    if (this.scheduled) {
      return;
    }
    this.scheduled = true;
    this.scheduledHandle = (this.options.schedule ?? queueMicrotask)(() => {
      this.scheduled = false;
      this.scheduledHandle = null;
      if (!this.disposed) {
        this.flush();
      }
    });
    this.maxPendingScheduled = Math.max(this.maxPendingScheduled, this.pendingScheduledCount);
  }

  markMetadataSignal(): void {
    this.signal({ metadataCycle: this.pending.metadataCycle + 1 });
  }

  flush(): MediaEpochTransition {
    const next = this.pending;
    const changed = !this.accepted || !mediaTuplesEqual(this.accepted, next);
    if (changed) {
      this.epoch += 1;
      this.accepted = next;
    }
    const transition = Object.freeze({ changed, mediaEpoch: this.epoch, tuple: this.accepted ?? next });
    if (changed) {
      this.options.onTransition?.(transition);
    }
    return transition;
  }

  accept(tuple: SemanticMediaTuple): MediaEpochTransition {
    this.pending = freezeTuple(tuple);
    return this.flush();
  }

  dispose(): void {
    this.disposed = true;
    if (this.scheduled && this.scheduledHandle !== null) {
      this.options.cancelScheduled?.(this.scheduledHandle);
    }
    this.scheduled = false;
    this.scheduledHandle = null;
  }
}
