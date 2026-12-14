import { resolveContentLanguage } from "@lumoralingo/language-core";
import type { TextMatch } from "../../core-highlighter/src/index.js";
import type {
  AdapterRuntimeContext,
  CaptionFrameSnapshot,
  CaptionMatchUnit,
  CaptionSourceHealth,
  ClaimOwner,
  MediaBinding,
  PageContext,
  ParsedCaptionFrame,
  RawTextRun,
  ReconcileTicket,
  SourceSessionToken,
  SupportDecision,
  TextSourceAdapter,
  TextSourceDelta,
  TextSourceSession,
  YouTubeCaptionSource,
  YouTubeCaptionToggleState,
  YouTubeLocator,
  YouTubeRouteClassification
} from "./contracts.js";

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
export const CAPTION_SURFACE_REBIND_GRACE_MS = 100;

export interface RouteClassificationInput {
  readonly location: {
    readonly protocol: string;
    readonly hostname: string;
    readonly pathname: string;
    readonly search: string;
  };
  readonly isTopFrame: boolean;
}

export function classifyYouTubeRoute(input: RouteClassificationInput): YouTubeRouteClassification {
  const protocol = input.location.protocol.toLowerCase();
  const hostname = input.location.hostname.toLowerCase();
  const pathname = input.location.pathname;
  const videoId = new URLSearchParams(input.location.search).get("v") ?? "";
  return Object.freeze({
    protocol,
    isHttps: protocol === "https:",
    isTopFrame: input.isTopFrame,
    isWwwYouTube: hostname === "www.youtube.com",
    isExactWatchRoute: pathname === "/watch",
    routeKey: `${protocol}//${hostname}${pathname}?v=${videoId}`
  });
}

export function isLiveYouTubeRoute(route: YouTubeRouteClassification): boolean {
  return route.isHttps && route.isTopFrame && route.isWwwYouTube && route.isExactWatchRoute;
}

export function decideYouTubeSupport(context: PageContext): SupportDecision {
  const route = classifyYouTubeRoute(context);
  if (!route.isTopFrame) {
    return { supported: false, reason: "not-top-frame" };
  }
  if (!route.isHttps) {
    return { supported: false, reason: "unsupported-protocol" };
  }
  if (!route.isWwwYouTube) {
    return { supported: false, reason: "unsupported-host" };
  }
  if (!route.isExactWatchRoute) {
    return { supported: false, reason: "unsupported-path" };
  }
  if (!context.siteEnabled) {
    return { supported: false, reason: "site-disabled" };
  }
  if (!context.features.youtubeCaptionsEnabled) {
    return { supported: false, reason: "feature-disabled" };
  }
  return { supported: true, activation: "live" };
}

function queryElements<T extends Element>(root: ParentNode, selector: string): T[] {
  return Array.from(root.querySelectorAll(selector)) as T[];
}

function safeRect(element: Element): DOMRectReadOnly | null {
  try {
    return element.getBoundingClientRect();
  } catch {
    return null;
  }
}

function visibleArea(element: Element): number {
  const rect = safeRect(element);
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return 0;
  }
  const view = element.ownerDocument?.defaultView;
  if (view) {
    try {
      const style = view.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
        return 0;
      }
    } catch {
      return 0;
    }
  }
  return rect.width * rect.height;
}

function pickLargestVisible<T extends Element>(elements: readonly T[]): T | null {
  let selected: T | null = null;
  let selectedArea = 0;
  for (const element of elements) {
    const area = visibleArea(element);
    if (area > selectedArea) {
      selected = element;
      selectedArea = area;
    }
  }
  return selected;
}

function isActivelyPlaying(video: HTMLVideoElement | null): boolean {
  if (!video) {
    return false;
  }
  try {
    return video.paused === false && video.ended !== true;
  } catch {
    return false;
  }
}

export class ProductionYouTubeLocator implements YouTubeLocator {
  findPrimaryPlayer(document: Document): HTMLElement | null {
    const preferred = queryElements<HTMLElement>(document, "#movie_player");
    const fallback = queryElements<HTMLElement>(document, ".html5-video-player").filter(
      (element) => !preferred.includes(element)
    );
    for (const candidates of [preferred, fallback]) {
      const viable = candidates.filter(
        (player) => visibleArea(player) > 0 && this.findPrimaryVideo(player) !== null
      );
      const selected = pickLargestVisible(viable);
      if (selected) {
        return selected;
      }
    }
    for (const candidates of [preferred, fallback]) {
      const selected = pickLargestVisible(candidates);
      if (selected) {
        return selected;
      }
    }
    return null;
  }

  findPrimaryVideo(player: HTMLElement): HTMLVideoElement | null {
    const preferred = queryElements<HTMLVideoElement>(player, "video.html5-main-video");
    const fallback = queryElements<HTMLVideoElement>(player, "video").filter((video) => !preferred.includes(video));
    return pickLargestVisible(preferred.filter(isActivelyPlaying)) ??
      pickLargestVisible(fallback.filter(isActivelyPlaying)) ??
      pickLargestVisible(preferred) ??
      pickLargestVisible(fallback);
  }

  findVisibleCaptionWindows(player: HTMLElement): readonly HTMLElement[] {
    const windows = queryElements<HTMLElement>(player, ".caption-window");
    if (windows.length > 0) {
      return windows.filter((window) => visibleArea(window) > 0);
    }
    return queryElements<HTMLElement>(player, ".ytp-caption-window-container").filter(
      (window) => visibleArea(window) > 0
    );
  }

  findVisualLines(window: HTMLElement): readonly HTMLElement[] {
    const lines = queryElements<HTMLElement>(window, ".caption-visual-line");
    if (lines.length > 0) {
      return lines;
    }
    return queryElements<HTMLElement>(window, ".ytp-caption-segment").length > 0
      ? [window]
      : [];
  }

  getCaptionToggleState(player: HTMLElement): YouTubeCaptionToggleState {
    let disabledControlFound = false;
    for (const button of queryElements<HTMLElement>(player, ".ytp-subtitles-button")) {
      const pressed = button.getAttribute("aria-pressed");
      if (pressed === "true") {
        return "enabled";
      }
      if (pressed === "false") {
        disabledControlFound = true;
      }
    }
    return disabledControlFound ? "disabled" : "unknown";
  }

  isAdShowing(player: HTMLElement): boolean {
    return player.matches(".ad-showing");
  }

  findFullscreenPortalHost(fullscreenElement: Element, player: HTMLElement): HTMLElement | null {
    if (!fullscreenElement.contains(player) && fullscreenElement !== player && !player.contains(fullscreenElement)) {
      return null;
    }
    if (fullscreenElement === player) {
      return player;
    }
    if (fullscreenElement.nodeType === ELEMENT_NODE && !isReplacedElement(fullscreenElement)) {
      return fullscreenElement as HTMLElement;
    }
    return fullscreenElement.contains(player) ? player : null;
  }
}

function isReplacedElement(element: Element): boolean {
  return new Set(["VIDEO", "IMG", "CANVAS", "IFRAME", "OBJECT", "EMBED"]).has(element.tagName);
}

function collectTextNodes(root: Node): Text[] {
  const result: Text[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === TEXT_NODE) {
      result.push(node as Text);
      return;
    }
    for (const child of Array.from(node.childNodes)) {
      visit(child);
    }
  };
  visit(root);
  return result;
}

function createRawLineUnit(
  root: HTMLElement,
  windowOrdinal: number,
  lineOrdinal: number
): CaptionMatchUnit | null {
  const nodes = collectTextNodes(root);
  const runs: RawTextRun[] = [];
  let rawText = "";
  for (const node of nodes) {
    const data = node.data;
    if (data.length === 0) {
      continue;
    }
    const start = rawText.length;
    rawText += data;
    runs.push(
      Object.freeze({
        node,
        unitStart: start,
        unitEnd: start + data.length,
        nodeStart: 0,
        nodeEnd: data.length,
        expectedNodeData: data
      })
    );
  }
  if (rawText.length === 0) {
    return null;
  }
  return Object.freeze({
    snapshotUnitId: `window-${windowOrdinal}:line-${lineOrdinal}`,
    windowOrdinal,
    lineOrdinal,
    rawText,
    runs: Object.freeze(runs)
  });
}

function createRawWindowUnit(
  lineUnits: readonly CaptionMatchUnit[],
  windowOrdinal: number
) {
  let rawText = "";
  const runs: RawTextRun[] = [];
  for (const lineUnit of lineUnits) {
    if (rawText.length > 0) {
      // This virtual separator lets the phrase tokenizer cross visual wrapping
      // without pretending that a Text node exists between the two lines.
      rawText += "\n";
    }
    const lineStart = rawText.length;
    rawText += lineUnit.rawText;
    runs.push(
      ...lineUnit.runs.map((run) =>
        Object.freeze({
          ...run,
          unitStart: run.unitStart + lineStart,
          unitEnd: run.unitEnd + lineStart
        })
      )
    );
  }

  return Object.freeze({
    unit: Object.freeze({
      snapshotUnitId: lineUnits[0].lineOrdinal ? `window-${windowOrdinal}:line-${lineUnits[0].lineOrdinal}` : `window-${windowOrdinal}`,
      trackId: lineUnits[0].trackId,
      contentLanguage: lineUnits[0].contentLanguage,
      startTime: lineUnits[0].startTime,
      endTime: lineUnits[0].endTime,
      windowOrdinal,
      lineOrdinal: lineUnits[0].lineOrdinal,
      rawText,
      runs: Object.freeze(runs)
    }),
    rawLines: Object.freeze(lineUnits.map((unit) => unit.rawText))
  });
}

function lengthPrefixed(value: string): string {
  return `${value.length}:${value}`;
}

export function frameFingerprintForUnits(units: readonly CaptionMatchUnit[]): string {
  return units
    .map(
      (unit) =>
        `${unit.windowOrdinal}/${unit.lineOrdinal}/${lengthPrefixed(unit.trackId ?? "")}/${unit.contentLanguage}/${lengthPrefixed(unit.rawText)}`
    )
    .join("|");
}

export function normalizeCaptionContext(
  windows: readonly (readonly string[])[],
  maximumCodePoints = 280
): string {
  const normalized = windows
    .map((lines) => lines.map((line) => line.replace(/\s+/gu, " ").trim()).filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
  return Array.from(normalized).slice(0, maximumCodePoints).join("");
}

export function parseCaptionFrame(
  playerRoot: HTMLElement,
  locator: YouTubeLocator
): ParsedCaptionFrame | null {
  const captionRoots = Array.from(locator.findVisibleCaptionWindows(playerRoot));
  if (captionRoots.length === 0) {
    return null;
  }

  // The player UI's document language is not evidence for a subtitle track.
  const video = playerRoot.querySelector?.("video");
  const track = Array.from(video?.textTracks ?? []).find((entry) => entry.mode === "showing");
  const activeCue = track?.activeCues?.[0];
  const matchUnits: CaptionMatchUnit[] = [];
  const contextWindows: string[][] = [];
  for (let windowOrdinal = 0; windowOrdinal < captionRoots.length; windowOrdinal += 1) {
    const lines = Array.from(locator.findVisualLines(captionRoots[windowOrdinal]));
    const groups: CaptionMatchUnit[][] = [];
    for (const [lineOrdinal, line] of lines.entries()) {
      const unit = createRawLineUnit(line, windowOrdinal, lineOrdinal);
      if (!unit) continue;
      const tagged = line.closest?.("[lang], [srclang], [data-language]");
      const rawTag = tagged && playerRoot.contains(tagged)
        ? tagged.getAttribute("srclang") || tagged.getAttribute("data-language") || tagged.getAttribute("lang")
        : track?.language;
      const { contentLanguage } = resolveContentLanguage({ rawTag, text: unit.rawText });
      const trackId = line.closest?.("[data-track-id]")?.getAttribute("data-track-id") ||
        track?.id || track?.label || rawTag || "captions";
      const previous = groups.at(-1)?.[0];
      if (previous?.trackId !== trackId || previous?.contentLanguage !== contentLanguage) groups.push([]);
      groups[groups.length - 1].push({
        ...unit, trackId, contentLanguage, startTime: activeCue?.startTime ?? video?.currentTime,
        endTime: activeCue?.endTime
      });
    }
    for (const group of groups) {
      const windowUnit = createRawWindowUnit(group, windowOrdinal);
      matchUnits.push(windowUnit.unit);
      contextWindows.push(Array.from(windowUnit.rawLines));
    }
  }
  if (matchUnits.length === 0) {
    return null;
  }

  const textNodesInOrder = captionRoots.flatMap((root) => collectTextNodes(root));
  return Object.freeze({
    frameFingerprint: frameFingerprintForUnits(matchUnits),
    matchUnits: Object.freeze(matchUnits),
    contextText: normalizeCaptionContext(contextWindows),
    surface: Object.freeze({
      playerRoot,
      captionRoots: Object.freeze(captionRoots),
      textNodesInOrder: Object.freeze(textNodesInOrder)
    })
  });
}

function sameNodeOrder(a: readonly Node[], b: readonly Node[]): boolean {
  return a.length === b.length && a.every((node, index) => node === b[index]);
}

function sameSurface(a: ParsedCaptionFrame, b: ParsedCaptionFrame): boolean {
  return (
    a.surface.playerRoot === b.surface.playerRoot &&
    sameNodeOrder(a.surface.captionRoots, b.surface.captionRoots) &&
    sameNodeOrder(a.surface.textNodesInOrder, b.surface.textNodesInOrder)
  );
}

export interface CaptionFrameRevisionControllerOptions {
  readonly session: SourceSessionToken;
  readonly createSegmentId?: (ordinal: number, session: SourceSessionToken) => string;
}

export class CaptionFrameRevisionController {
  private current: CaptionFrameSnapshot | null = null;
  private parsed: ParsedCaptionFrame | null = null;
  private segmentOrdinal = 0;

  constructor(private readonly options: CaptionFrameRevisionControllerOptions) {}

  get activeFrame(): CaptionFrameSnapshot | null {
    return this.current;
  }

  accept(parsed: ParsedCaptionFrame, media: MediaBinding): CaptionFrameSnapshot {
    const previous = this.current;
    const previousParsed = this.parsed;
    const sameMedia =
      previous?.media.video === media.video &&
      previous.media.videoGeneration === media.videoGeneration &&
      previous.media.mediaEpoch === media.mediaEpoch;

    let segmentId: string;
    let revision: number;
    let surfaceEpoch: number;
    if (!previous || !previousParsed || !sameMedia) {
      this.segmentOrdinal += 1;
      segmentId =
        this.options.createSegmentId?.(this.segmentOrdinal, this.options.session) ??
        `${this.options.session.sourceSessionId}:segment:${this.segmentOrdinal}`;
      revision = 1;
      surfaceEpoch = 1;
    } else if (previous.frameFingerprint === parsed.frameFingerprint) {
      segmentId = previous.segmentId;
      revision = previous.revision;
      surfaceEpoch = sameSurface(previousParsed, parsed) ? previous.surfaceEpoch : previous.surfaceEpoch + 1;
    } else {
      segmentId = previous.segmentId;
      revision = previous.revision + 1;
      surfaceEpoch = previous.surfaceEpoch + 1;
    }

    const frame = Object.freeze({
      segmentId,
      revision,
      surfaceEpoch,
      frameFingerprint: parsed.frameFingerprint,
      matchUnits: Object.freeze(parsed.matchUnits.map((unit, index) => Object.freeze({
        ...unit,
        contentRevision: JSON.stringify([segmentId, revision, media.videoGeneration, media.mediaEpoch,
          index, unit.trackId, unit.startTime]).slice(0, 256)
      }))),
      contextText: parsed.contextText,
      surface: parsed.surface,
      media
    });
    this.current = frame;
    this.parsed = parsed;
    return frame;
  }

  clear(): CaptionFrameSnapshot | null {
    const previous = this.current;
    this.current = null;
    this.parsed = null;
    return previous;
  }
}

function nodeBelongsToCaptionRoot(node: Node, roots: readonly HTMLElement[]): boolean {
  return roots.some((root) => {
    try {
      return root === node || root.contains(node);
    } catch {
      return false;
    }
  });
}

export function validateCaptionFrameSurface(frame: CaptionFrameSnapshot): boolean {
  const { captionRoots, textNodesInOrder } = frame.surface;
  if (!frame.surface.playerRoot.isConnected || captionRoots.some((root) => !root.isConnected)) {
    return false;
  }
  const liveNodes = captionRoots.flatMap((root) => collectTextNodes(root));
  if (!sameNodeOrder(liveNodes, textNodesInOrder)) {
    return false;
  }
  for (const unit of frame.matchUnits) {
    let unitOffset = 0;
    for (const run of unit.runs) {
      const virtualSeparator = unit.rawText.slice(unitOffset, run.unitStart);
      if (
        (virtualSeparator.length > 0 && !/^\n+$/u.test(virtualSeparator)) ||
        !run.node.isConnected ||
        !nodeBelongsToCaptionRoot(run.node, captionRoots) ||
        run.node.data !== run.expectedNodeData ||
        run.nodeStart < 0 ||
        run.nodeEnd > run.node.data.length ||
        run.nodeStart > run.nodeEnd ||
        run.unitStart < unitOffset ||
        run.unitEnd < run.unitStart ||
        run.unitEnd - run.unitStart !== run.nodeEnd - run.nodeStart ||
        unit.rawText.slice(run.unitStart, run.unitEnd) !==
          run.node.data.slice(run.nodeStart, run.nodeEnd)
      ) {
        return false;
      }
      unitOffset = run.unitEnd;
    }
    const trailingSeparator = unit.rawText.slice(unitOffset);
    if (trailingSeparator.length > 0 && !/^\n+$/u.test(trailingSeparator)) {
      return false;
    }
  }
  return true;
}

export interface RawRangeBoundary {
  readonly startNode: Text;
  readonly startOffset: number;
  readonly endNode: Text;
  readonly endOffset: number;
}

export function mapRawMatchToBoundaries(
  unit: CaptionMatchUnit,
  match: Pick<TextMatch, "start" | "end">
): readonly RawRangeBoundary[] {
  if (match.start < 0 || match.end <= match.start || match.end > unit.rawText.length) {
    return [];
  }

  const boundaries: RawRangeBoundary[] = [];
  let current: {
    startNode: Text;
    startOffset: number;
    endNode: Text;
    endOffset: number;
  } | null = null;
  let previousRunEnd: number | null = null;
  for (const run of unit.runs) {
    const overlapStart = Math.max(match.start, run.unitStart);
    const overlapEnd = Math.min(match.end, run.unitEnd);
    if (overlapEnd <= overlapStart) {
      continue;
    }
    const startOffset = run.nodeStart + overlapStart - run.unitStart;
    const endOffset = run.nodeStart + overlapEnd - run.unitStart;
    if (!current || previousRunEnd !== run.unitStart) {
      if (current) {
        boundaries.push(Object.freeze(current));
      }
      current = {
        startNode: run.node,
        startOffset,
        endNode: run.node,
        endOffset
      };
    } else {
      current.endNode = run.node;
      current.endOffset = endOffset;
    }
    previousRunEnd = run.unitEnd;
  }
  if (current) {
    boundaries.push(Object.freeze(current));
  }
  return Object.freeze(boundaries);
}

export function mapRawMatchToBoundary(
  unit: CaptionMatchUnit,
  match: Pick<TextMatch, "start" | "end">
): RawRangeBoundary | null {
  const boundaries = mapRawMatchToBoundaries(unit, match);
  const first = boundaries[0];
  const last = boundaries[boundaries.length - 1];
  return first && last
    ? {
        startNode: first.startNode,
        startOffset: first.startOffset,
        endNode: last.endNode,
        endOffset: last.endOffset
      }
    : null;
}

export function createRangesForRawMatch(
  document: Document,
  frame: CaptionFrameSnapshot,
  unit: CaptionMatchUnit,
  match: Pick<TextMatch, "start" | "end">,
  options: { readonly surfaceValidated?: boolean } = {}
): readonly Range[] {
  if (!options.surfaceValidated && !validateCaptionFrameSurface(frame)) {
    return [];
  }
  const boundaries = mapRawMatchToBoundaries(unit, match);
  if (boundaries.length === 0) {
    return [];
  }
  const ranges: Range[] = [];
  try {
    for (const boundary of boundaries) {
      const range = document.createRange();
      range.setStart(boundary.startNode, boundary.startOffset);
      range.setEnd(boundary.endNode, boundary.endOffset);
      ranges.push(range);
    }
    return Object.freeze(ranges);
  } catch {
    for (const range of ranges) {
      try {
        range.detach();
      } catch {
        // Range.detach is optional.
      }
    }
    return [];
  }
}

export function createRangeForRawMatch(
  document: Document,
  frame: CaptionFrameSnapshot,
  unit: CaptionMatchUnit,
  match: Pick<TextMatch, "start" | "end">,
  options: { readonly surfaceValidated?: boolean } = {}
): Range | null {
  if (!options.surfaceValidated && !validateCaptionFrameSurface(frame)) {
    return null;
  }
  const boundary = mapRawMatchToBoundary(unit, match);
  if (!boundary) {
    return null;
  }
  try {
    const range = document.createRange();
    range.setStart(boundary.startNode, boundary.startOffset);
    range.setEnd(boundary.endNode, boundary.endOffset);
    return range;
  } catch {
    return null;
  }
}

export interface YouTubeCaptionSourceOptions {
  readonly onSurfaceMutation?: (kind?: "content" | "geometry") => boolean | void;
  readonly hiddenGraceMs?: number;
}

function readCaptionToggleState(
  locator: YouTubeLocator,
  player: HTMLElement
): YouTubeCaptionToggleState {
  try {
    const state = locator.getCaptionToggleState?.(player);
    return state === "enabled" || state === "disabled" ? state : "unknown";
  } catch {
    return "unknown";
  }
}

class BrowserYouTubeCaptionSource implements YouTubeCaptionSource {
  constructor(
    private readonly context: AdapterRuntimeContext,
    private readonly options: YouTubeCaptionSourceOptions = {}
  ) {}

  start(emit: (delta: TextSourceDelta) => void): TextSourceSession {
    const { context } = this;
    const token = context.session;
    const tracker = new CaptionFrameRevisionController({ session: token });
    const owner: ClaimOwner = {
      sourceId: token.sourceId,
      sourceSessionId: token.sourceSessionId
    };
    let disposed = false;
    let observer: MutationObserver | null = null;
    let observedRoot: Node | null = null;
    let boundPlayer: HTMLElement | null = null;
    let claimReleases: Array<() => void> = [];
    let claimedRoots: readonly HTMLElement[] = [];
    let hiddenTimer: number | null = null;
    let hiddenTicket: ReconcileTicket | null = null;
    let captionsDisabled = false;
    let listenerCount = 0;
    let reconcileCount = 0;
    let mutationBatchCount = 0;
    let relevantMutationBatchCount = 0;
    let ignoredMutationBatchCount = 0;

    const isActive = (): boolean => !disposed && !context.signal.aborted && !context.page.signal.aborted;
    const releaseClaims = (): void => {
      for (const release of claimReleases.splice(0)) {
        release();
      }
      claimedRoots = [];
    };
    const cancelHidden = (): void => {
      if (hiddenTimer !== null) {
        context.page.window.clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
      hiddenTicket = null;
    };
    const emitHealth = (ticket: ReconcileTicket, health: CaptionSourceHealth): void => {
      if (isActive()) {
        emit({ type: "health", session: token, sequence: ticket.sequence, health });
      }
    };
    const bindObserver = (root: Node, player: HTMLElement | null = null): void => {
      if (observedRoot === root) {
        boundPlayer = player ?? boundPlayer;
        return;
      }
      observer?.disconnect();
      observedRoot = root;
      boundPlayer = player;
      const Observer = (context.page.window as Window & { MutationObserver?: typeof MutationObserver })
        .MutationObserver;
      if (typeof Observer !== "function") {
        observer = null;
        return;
      }
      const nextObserver = new Observer((records) => {
        if (!isActive()) {
          return;
        }
        mutationBatchCount += 1;
        const captionRoots = tracker.activeFrame?.surface.captionRoots ?? claimedRoots;
        const player = boundPlayer && boundPlayer.isConnected !== false
          ? boundPlayer
          : context.locator.findPrimaryPlayer(context.page.document);
        if (!player || !isYouTubeCaptionMutationRelevant(records, player, context.locator, captionRoots)) {
          ignoredMutationBatchCount += 1;
          return;
        }
        relevantMutationBatchCount += 1;
        const kind = captionMutationKind(records, captionRoots, player, context.locator);
        const reconcileImmediately = this.options.onSurfaceMutation?.(kind) === true;
        if (kind === "geometry") {
          return;
        }
        if (reconcileImmediately) {
          reconcile(context.allocateTicket());
          return;
        }
        queueReconcile();
      });
      nextObserver.observe(root, {
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "aria-hidden", "aria-pressed", "lang", "srclang", "data-language", "data-track-id"],
        subtree: true
      });
      observer = nextObserver;
    };
    const claim = (roots: readonly HTMLElement[]): boolean => {
      if (sameNodeOrder(claimedRoots, roots)) {
        return true;
      }
      releaseClaims();
      const acquired: Array<() => void> = [];
      for (const root of roots) {
        const result = context.claims.claim(root, owner);
        if (!result.acquired) {
          for (const release of acquired) {
            release();
          }
          return false;
        }
        acquired.push(result.release);
      }
      claimReleases = acquired;
      claimedRoots = roots;
      return true;
    };
    const removeAfterGrace = (): void => {
      if (hiddenTimer !== null || !tracker.activeFrame) {
        return;
      }
      hiddenTicket = context.allocateTicket();
      const ticket = hiddenTicket;
      hiddenTimer = context.page.window.setTimeout(() => {
        hiddenTimer = null;
        if (!isActive() || hiddenTicket !== ticket) {
          return;
        }
        hiddenTicket = null;
        const player = boundPlayer && boundPlayer.isConnected !== false
          ? boundPlayer
          : context.locator.findPrimaryPlayer(context.page.document);
        if (player && parseCaptionFrame(player, context.locator)) {
          return;
        }
        const removed = tracker.clear();
        releaseClaims();
        if (removed) {
          emit({
            type: "remove",
            session: token,
            sequence: ticket.sequence,
            segmentId: removed.segmentId,
            lastRevision: removed.revision,
            reason: "captions-hidden"
          });
        }
      }, this.options.hiddenGraceMs ?? CAPTION_SURFACE_REBIND_GRACE_MS);
    };
    const reconcile = (ticket: ReconcileTicket): void => {
      if (!isActive() || ticket.sourceGeneration !== token.sourceGeneration) {
        return;
      }
      reconcileCount += 1;
      const player = boundPlayer && boundPlayer.isConnected !== false
        ? boundPlayer
        : context.locator.findPrimaryPlayer(context.page.document);
      if (!player) {
        releaseClaims();
        emitHealth(ticket, "discovering-player");
        return;
      }
      bindObserver(player, player);
      if (context.locator.isAdShowing(player)) {
        cancelHidden();
        tracker.clear();
        releaseClaims();
        emit({ type: "reset", session: token, sequence: ticket.sequence, reason: "ad-start" });
        return;
      }
      if (readCaptionToggleState(context.locator, player) === "disabled") {
        cancelHidden();
        tracker.clear();
        releaseClaims();
        if (!captionsDisabled) {
          captionsDisabled = true;
          emit({
            type: "reset",
            session: token,
            sequence: ticket.sequence,
            reason: "captions-disabled"
          });
        }
        return;
      }
      captionsDisabled = false;
      const parsed = parseCaptionFrame(player, context.locator);
      if (!parsed) {
        if (tracker.activeFrame) {
          removeAfterGrace();
        } else {
          emitHealth(ticket, "captions-hidden");
        }
        return;
      }
      cancelHidden();
      if (!claim(parsed.surface.captionRoots)) {
        emitHealth(ticket, "adapter-unhealthy");
        return;
      }
      const frame = tracker.accept(parsed, context.media);
      emit({ type: "upsert", session: token, sequence: ticket.sequence, frame });
    };
    const queueReconcile = (): void => {
      if (!isActive()) {
        return;
      }
      const ticket = context.allocateTicket();
      context.scheduleReconcile(ticket, reconcile);
    };
    const abort = (): void => dispose("aborted");
    const dispose = (_reason: string): void => {
      if (disposed) {
        return;
      }
      disposed = true;
      cancelHidden();
      observer?.disconnect();
      observer = null;
      boundPlayer = null;
      releaseClaims();
      tracker.clear();
      context.media.video.textTracks?.removeEventListener?.("change", queueReconcile);
      context.signal.removeEventListener("abort", abort);
      context.page.signal.removeEventListener("abort", abort);
      listenerCount = 0;
    };

    context.media.video.textTracks?.addEventListener?.("change", queueReconcile);
    context.signal.addEventListener("abort", abort, { once: true });
    context.page.signal.addEventListener("abort", abort, { once: true });
    listenerCount = 2;
    const initialRoot = context.page.document.documentElement;
    if (initialRoot) {
      bindObserver(initialRoot);
    }
    queueReconcile();

    return Object.freeze({
      token,
      get diagnostics() {
        return Object.freeze({
          observers: observer ? 1 : 0,
          listeners: listenerCount,
          pendingTimers: hiddenTimer === null ? 0 : 1,
          reconcileCount,
          mutationBatchCount,
          relevantMutationBatchCount,
          ignoredMutationBatchCount
        });
      },
      requestReconcile: queueReconcile,
      dispose
    });
  }
}

export function isYouTubeCaptionMutationRelevant(
  records: readonly MutationRecord[],
  player: HTMLElement,
  locator: YouTubeLocator,
  previousRoots: readonly HTMLElement[]
): boolean {
  if (records.some((record) => mutationTouchesCaptionToggle(record, player))) {
    return true;
  }
  if (!records.some((record) => mutationTouchesCaption(record, previousRoots))) {
    return false;
  }
  const liveRoots = Array.from(locator.findVisibleCaptionWindows(player));
  if (!sameNodeOrder(previousRoots, liveRoots)) {
    const changedRoots = [...previousRoots, ...liveRoots];
    return records.some((record) =>
      changedRoots.some(
        (root) =>
          containsNode(root, record.target) ||
          [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
            (node) => containsNode(root, node) || containsNode(node, root)
          )
      )
    );
  }
  const roots = previousRoots.length > 0 ? previousRoots : liveRoots;
  return records.some((record) => mutationAffectsCaptionSurface(record, roots));
}

function captionMutationKind(
  records: readonly MutationRecord[],
  roots: readonly HTMLElement[],
  player: HTMLElement,
  locator: YouTubeLocator
): "content" | "geometry" {
  const liveRoots = Array.from(locator.findVisibleCaptionWindows(player));
  if (!sameNodeOrder(roots, liveRoots)) {
    return "content";
  }
  const relevantRecords = records.filter((record) => mutationAffectsCaptionSurface(record, roots));
  const geometryOnly = relevantRecords.length > 0 && relevantRecords.every((record) => {
    if (
      record.type !== "attributes" ||
      (record.attributeName !== "class" && record.attributeName !== "style")
    ) {
      return false;
    }
    return roots.some(
      (root) =>
        root === record.target ||
        containsNode(root, record.target) ||
        containsNode(record.target, root)
    );
  });
  return geometryOnly ? "geometry" : "content";
}

function mutationAffectsCaptionSurface(
  record: MutationRecord,
  roots: readonly HTMLElement[]
): boolean {
  if (isCaptionSurfaceNode(record.target) || roots.some((root) => containsNode(root, record.target))) {
    return true;
  }
  return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
    (node) =>
      isCaptionSurfaceNode(node) ||
      roots.some((root) => containsNode(root, node) || containsNode(node, root))
  );
}

function mutationTouchesCaptionToggle(record: MutationRecord, player: HTMLElement): boolean {
  if (
    record.type !== "attributes" ||
    record.attributeName !== "aria-pressed" ||
    !containsNode(player, record.target)
  ) {
    return false;
  }
  const element = record.target.nodeType === ELEMENT_NODE
    ? record.target as Element
    : record.target.parentElement;
  try {
    return Boolean(
      element?.matches(".ytp-subtitles-button") ||
      element?.closest(".ytp-subtitles-button")
    );
  } catch {
    return false;
  }
}

function mutationTouchesCaption(record: MutationRecord, roots: readonly HTMLElement[]): boolean {
  if (
    isCaptionSurfaceNode(record.target) ||
    roots.some((root) => containsNode(root, record.target) || containsNode(record.target, root))
  ) {
    return true;
  }
  return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
    (node) =>
      isCaptionSurfaceNode(node) ||
      nodeContainsCaptionSurface(node) ||
      roots.some((root) => containsNode(root, node) || containsNode(node, root))
  );
}

const CAPTION_SURFACE_SELECTOR =
  ".ytp-caption-window-container, .caption-window, .caption-visual-line, .ytp-caption-segment";

function isCaptionSurfaceNode(node: Node): boolean {
  const element = node.nodeType === ELEMENT_NODE ? (node as Element) : node.parentElement;
  try {
    return Boolean(element?.matches(CAPTION_SURFACE_SELECTOR) || element?.closest(CAPTION_SURFACE_SELECTOR));
  } catch {
    return false;
  }
}

function nodeContainsCaptionSurface(node: Node): boolean {
  if (node.nodeType !== ELEMENT_NODE) {
    return false;
  }
  try {
    return Boolean((node as Element).querySelector(CAPTION_SURFACE_SELECTOR));
  } catch {
    return false;
  }
}

function containsNode(container: Node, node: Node): boolean {
  try {
    return container === node || container.contains(node);
  } catch {
    return false;
  }
}

export interface YouTubeCaptionAdapterOptions extends YouTubeCaptionSourceOptions {
  readonly sourceFactory?: (context: AdapterRuntimeContext) => YouTubeCaptionSource;
}

export class YouTubeCaptionAdapter implements TextSourceAdapter {
  readonly id = "youtube-captions" as const;

  constructor(private readonly options: YouTubeCaptionAdapterOptions = {}) {}

  canHandle(context: PageContext): SupportDecision {
    return decideYouTubeSupport(context);
  }

  create(context: AdapterRuntimeContext): YouTubeCaptionSource {
    return (
      this.options.sourceFactory?.(context) ??
      new BrowserYouTubeCaptionSource(context, {
        onSurfaceMutation: this.options.onSurfaceMutation,
        hiddenGraceMs: this.options.hiddenGraceMs
      })
    );
  }
}

export function createYouTubeCaptionSource(
  context: AdapterRuntimeContext,
  options: YouTubeCaptionSourceOptions = {}
): YouTubeCaptionSource {
  return new BrowserYouTubeCaptionSource(context, options);
}
