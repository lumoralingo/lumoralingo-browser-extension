export interface CaptionHistoryRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width?: number;
  readonly height?: number;
}

export interface CaptionHistoryToken {
  readonly sourceSessionId: string;
  readonly sourceGeneration: number;
  readonly segmentId: string;
  readonly segmentRevision: number;
}

export interface CaptionHistoryEntry {
  readonly id: string;
  readonly text: string;
  readonly mediaKey: string;
  readonly rollup: boolean;
  readonly token: CaptionHistoryToken;
  readonly anchorRect: CaptionHistoryRect | null;
  readonly playerRect: CaptionHistoryRect | null;
}

export interface CaptionHistoryTransition {
  readonly kind: "unchanged" | "continued" | "advanced";
  readonly retiredText: string;
}

export interface CaptionHistoryTextMatch {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly wordId: string;
  readonly canonical: string;
  readonly kind: "word" | "phrase";
}

export interface CaptionHistoryInteraction extends CaptionHistoryTextMatch {
  readonly highlighted: boolean;
}

export interface CaptionHistoryWordDescriptor {
  readonly button: HTMLButtonElement;
  readonly word: string;
  readonly wordIndex: number;
  readonly highlighted: boolean;
  readonly match: CaptionHistoryInteraction;
  readonly entry: CaptionHistoryEntry;
  readonly contextText: string;
  readonly renderGeneration: number;
  readonly isActive: () => boolean;
}

export interface CaptionHistorySnapshot {
  readonly retainedSentenceCount: number;
  readonly visible: boolean;
  readonly frameAvailable: boolean;
  readonly displayText: string;
  readonly contextText: string;
  readonly wordHandleCount: number;
}

export interface CaptionHistoryPortal {
  readonly root: HTMLElement;
  mountOverlay?(node: HTMLElement): void;
  viewportToLocal?(rect: CaptionHistoryRect): {
    readonly p1: { readonly x: number; readonly y: number };
    readonly p2: { readonly x: number; readonly y: number };
    readonly p3: { readonly x: number; readonly y: number };
    readonly p4: { readonly x: number; readonly y: number };
  };
}

export interface CaptionHistoryWindow {
  acceptFrame(input: {
    readonly text: string;
    readonly mediaKey: string;
    readonly rollup?: boolean;
    readonly token: CaptionHistoryToken;
    readonly anchorRect?: CaptionHistoryRect | null;
    readonly playerRect?: CaptionHistoryRect | null;
  }): CaptionHistorySnapshot;
  markFrameUnavailable(input?: {
    readonly anchorRect?: CaptionHistoryRect | null;
    readonly playerRect?: CaptionHistoryRect | null;
  }): CaptionHistorySnapshot;
  updateGeometry(input?: {
    readonly anchorRect?: CaptionHistoryRect | null;
    readonly playerRect?: CaptionHistoryRect | null;
  }): void;
  refreshLocale(): void;
  setPreviousCaptionCount(count: number): void;
  setPortal(portal: CaptionHistoryPortal | null): void;
  show(): boolean;
  hide(): void;
  scheduleHide(shouldKeepVisible?: () => boolean): void;
  cancelScheduledHide(): void;
  reset(): void;
  dispose(): void;
  contextText(): string;
  canRevealAt(
    point: { readonly x: number; readonly y: number },
    horizontalPadding?: number,
    verticalPadding?: number
  ): boolean;
  containsNode(node: Node | null): boolean;
  snapshot(): CaptionHistorySnapshot;
  readonly isVisible: boolean;
}

export function normalizeCaptionHistoryText(value: unknown, maximumCodePoints?: number): string;

export function resolveCaptionHistoryTransition(
  currentValue: unknown,
  nextValue: unknown,
  options?: { readonly rollup?: boolean }
): CaptionHistoryTransition;

export function mergeCaptionHistoryContext(
  values: readonly unknown[],
  maximumCodePoints?: number
): string;

export function buildCaptionHistoryInteractions(
  value: unknown,
  highlightedMatches?: readonly Partial<CaptionHistoryTextMatch>[]
): readonly CaptionHistoryInteraction[];

export function createCaptionHistoryWindow(options: {
  readonly document: Document;
  readonly window?: Window;
  readonly contextLimit?: number;
  readonly hideDelayMs?: number;
  readonly previousCaptionCount?: number;
  readonly resolveMatches?: (text: string) => readonly CaptionHistoryTextMatch[];
  readonly createWordHandle?: (descriptor: CaptionHistoryWordDescriptor) => (() => void) | void;
  readonly onContextChange?: (contextText: string) => void;
}): CaptionHistoryWindow;
