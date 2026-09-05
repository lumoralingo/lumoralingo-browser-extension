import {
  ProductionYouTubeLocator,
  classifyYouTubeRoute,
  isLiveYouTubeRoute,
  parseCaptionFrame,
  type ClaimOwner,
  type ClaimResult,
  type LegacyScanDecision,
  type LegacyScanGuard,
  type SourceClaimRegistry,
  type YouTubeLocator,
  type YouTubeRouteClassification
} from "../../../packages/text-source-adapters/src/index.js";

interface ClaimRecord {
  readonly owner: ClaimOwner;
  count: number;
}

const YOUTUBE_PLAYER_ROOT_SELECTOR = "#movie_player, .html5-video-player";

function enclosingYouTubePlayer(node: Node): HTMLElement | null {
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  if (!element) {
    return null;
  }
  try {
    return (element.matches(YOUTUBE_PLAYER_ROOT_SELECTOR)
      ? element
      : element.closest(YOUTUBE_PLAYER_ROOT_SELECTOR)) as HTMLElement | null;
  } catch {
    return null;
  }
}

function sameOwner(a: ClaimOwner, b: ClaimOwner): boolean {
  return a.sourceId === b.sourceId && a.sourceSessionId === b.sourceSessionId;
}

function contains(container: Node, node: Node): boolean {
  try {
    return container === node || container.contains(node);
  } catch {
    return false;
  }
}

export class SourceClaimRegistryImpl implements SourceClaimRegistry {
  private readonly claims = new Map<Element, ClaimRecord>();

  get claimedRootCount(): number {
    return this.claims.size;
  }

  claim(root: Element, owner: ClaimOwner): ClaimResult {
    const exact = this.claims.get(root);
    if (exact) {
      if (!sameOwner(exact.owner, owner)) {
        return { acquired: false, owner: exact.owner };
      }
      exact.count += 1;
      return this.releaseHandle(root, exact);
    }

    for (const [claimedRoot, record] of this.claims) {
      if (!sameOwner(record.owner, owner) && (contains(claimedRoot, root) || contains(root, claimedRoot))) {
        return { acquired: false, owner: record.owner };
      }
    }

    const record: ClaimRecord = { owner: Object.freeze({ ...owner }), count: 1 };
    this.claims.set(root, record);
    return this.releaseHandle(root, record);
  }

  getOwner(node: Node): ClaimOwner | null {
    for (const [root, record] of this.claims) {
      if (contains(root, node)) {
        return record.owner;
      }
    }
    return null;
  }

  clear(): void {
    this.claims.clear();
  }

  private releaseHandle(root: Element, record: ClaimRecord): ClaimResult & { acquired: true } {
    let released = false;
    return {
      acquired: true,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        const current = this.claims.get(root);
        if (current !== record) {
          return;
        }
        current.count -= 1;
        if (current.count === 0) {
          this.claims.delete(root);
        }
      }
    };
  }
}

export type BoundaryState = "not-applicable" | "pending" | "reserved";

export interface YouTubeRouteBoundaryControllerOptions {
  readonly document: Document;
  readonly window?: Window;
  readonly locator?: YouTubeLocator;
  readonly claims?: SourceClaimRegistryImpl;
  readonly isTopFrame?: boolean;
  readonly getLocation?: () => {
    readonly protocol: string;
    readonly hostname: string;
    readonly pathname: string;
    readonly search: string;
  };
  readonly onChange?: (route: YouTubeRouteClassification) => void;
  readonly onBoundaryChange?: (previousState: BoundaryState, currentState: BoundaryState) => void;
  readonly onPlayerChange?: (previousPlayer: HTMLElement | null, currentPlayer: HTMLElement | null) => void;
  readonly syntheticBoundaryEligible?: boolean;
}

export class YouTubeRouteBoundaryController implements LegacyScanGuard {
  readonly claims: SourceClaimRegistryImpl;
  private readonly document: Document;
  private readonly window: Window;
  private readonly locator: YouTubeLocator;
  private readonly isTopFrame: boolean;
  private readonly getLocation: () => {
    readonly protocol: string;
    readonly hostname: string;
    readonly pathname: string;
    readonly search: string;
  };
  private readonly onChange?: YouTubeRouteBoundaryControllerOptions["onChange"];
  private readonly onBoundaryChange?: YouTubeRouteBoundaryControllerOptions["onBoundaryChange"];
  private readonly onPlayerChange?: YouTubeRouteBoundaryControllerOptions["onPlayerChange"];
  private readonly syntheticBoundaryEligible: boolean;
  private readonly reservedPlayers = new Set<HTMLElement>();
  private currentPlayer: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private routeTimer: number | null = null;
  private started = false;
  private disposed = false;
  private lastRouteKey = "";
  private routeCache: {
    protocol: string;
    hostname: string;
    pathname: string;
    search: string;
    classification: YouTubeRouteClassification;
  } | null = null;
  private _playerGeneration = 0;
  private _selectionSurfaceEpoch = 0;
  private _reservedPlayerPruneCount = 0;
  private listenerCountValue = 0;
  private lastBoundaryState: BoundaryState | null = null;

  constructor(options: YouTubeRouteBoundaryControllerOptions) {
    this.document = options.document;
    const view = options.window ?? options.document.defaultView;
    if (!view) {
      throw new Error("YouTubeRouteBoundaryController requires a Window");
    }
    this.window = view;
    this.locator = options.locator ?? new ProductionYouTubeLocator();
    this.claims = options.claims ?? new SourceClaimRegistryImpl();
    this.isTopFrame = options.isTopFrame ?? safeIsTopFrame(view);
    this.getLocation = options.getLocation ?? (() => this.document.location);
    this.onChange = options.onChange;
    this.onBoundaryChange = options.onBoundaryChange;
    this.onPlayerChange = options.onPlayerChange;
    this.syntheticBoundaryEligible = options.syntheticBoundaryEligible === true;
    this.refreshSynchronously();
  }

  get route(): YouTubeRouteClassification {
    const { protocol, hostname, pathname, search } = this.getLocation();
    const cached = this.routeCache;
    if (cached && cached.protocol === protocol && cached.hostname === hostname &&
        cached.pathname === pathname && cached.search === search) {
      return cached.classification;
    }
    // shouldSkip runs for every scanned node, including on non-YouTube pages.
    // Cache parsing, not Location itself: SPA navigation mutates it in place and
    // must affect the guard synchronously, before the next lifecycle signal.
    const location = { protocol, hostname, pathname, search };
    const classification = classifyYouTubeRoute({ location, isTopFrame: this.isTopFrame });
    this.routeCache = { ...location, classification };
    return classification;
  }

  get player(): HTMLElement | null {
    return this.currentPlayer;
  }

  get playerGeneration(): number {
    return this._playerGeneration;
  }

  get selectionSurfaceEpoch(): number {
    return this._selectionSurfaceEpoch;
  }

  get reservedPlayerPruneCount(): number {
    return this._reservedPlayerPruneCount;
  }

  get observerCount(): number {
    return this.observer ? 1 : 0;
  }

  get listenerCount(): number {
    return this.listenerCountValue;
  }

  get timerCount(): number {
    return this.routeTimer === null ? 0 : 1;
  }

  get boundaryState(): BoundaryState {
    const route = this.route;
    if (!route.isWwwYouTube && !this.syntheticBoundaryEligible) {
      return "not-applicable";
    }
    if (this.currentPlayer || this.reservedPlayers.size > 0) {
      return "reserved";
    }
    return (route.isTopFrame && route.isExactWatchRoute) || this.syntheticBoundaryEligible
      ? "pending"
      : "not-applicable";
  }

  start(): void {
    if (this.started || this.disposed) {
      return;
    }
    this.started = true;
    for (const eventName of ["yt-navigate-start", "yt-navigate-finish", "popstate", "pageshow"]) {
      this.window.addEventListener(eventName, this.handleRouteSignal, true);
      this.listenerCountValue += 1;
    }
    const Observer = (this.window as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver;
    if (typeof Observer === "function" && this.document.documentElement) {
      const observer = new Observer((records: MutationRecord[]) => {
        if (records.some((record) => this.mutationTouchesReservedPlayer(record))) {
          this._selectionSurfaceEpoch += 1;
        }
        const route = this.route;
        if (!this.currentPlayer || this.currentPlayer.isConnected === false || route.routeKey !== this.lastRouteKey) {
          this.refreshSynchronously();
        }
      });
      observer.observe(this.document.documentElement, {
        childList: true,
        characterData: true,
        subtree: true
      });
      this.observer = observer;
    }
    this.routeTimer = this.window.setInterval(() => this.refreshSynchronously(), 1000);
  }

  shouldSkip(node: Node): LegacyScanDecision {
    const owner = this.claims.getOwner(node);
    if (owner) {
      return { skip: true, reason: "claimed-caption" };
    }

    const route = this.route;
    if (!route.isWwwYouTube && !this.syntheticBoundaryEligible) {
      return { skip: false };
    }
    // This guard runs once per scanned DOM node. Keep global player discovery in
    // lifecycle refreshes so a player-less YouTube page cannot force layout per node.
    const enclosingPlayer = enclosingYouTubePlayer(node);
    if (enclosingPlayer) {
      if (!this.reservedPlayers.has(enclosingPlayer)) {
        this.protectPlayerRoot(enclosingPlayer);
      }
      return { skip: true, reason: "reserved-player" };
    }
    for (const player of this.reservedPlayers) {
      if (contains(player, node)) {
        return { skip: true, reason: "reserved-player" };
      }
    }
    const playerDiscoveryPending = !this.currentPlayer || this.currentPlayer.isConnected === false;
    if ((isLiveYouTubeRoute(route) || this.syntheticBoundaryEligible) && playerDiscoveryPending) {
      return { skip: true, reason: "watch-boundary-pending" };
    }
    return { skip: false };
  }

  recordReservedPlayerPrune(node: Node): boolean {
    const decision = this.shouldSkip(node);
    if (decision.reason !== "reserved-player") {
      return false;
    }
    this._reservedPlayerPruneCount += 1;
    return true;
  }

  reservePlayer(player: HTMLElement): void {
    if (this.disposed) {
      return;
    }
    this.setCurrentPlayer(player);
    this.protectPlayerRoot(player);
  }

  refreshSynchronously(): YouTubeRouteClassification {
    const route = this.route;
    this.refreshPlayer(route);
    if (route.routeKey !== this.lastRouteKey) {
      this.lastRouteKey = route.routeKey;
      this.onChange?.(route);
    }
    this.publishBoundaryState();
    return route;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    if (this.routeTimer !== null) {
      this.window.clearInterval(this.routeTimer);
      this.routeTimer = null;
    }
    for (const eventName of ["yt-navigate-start", "yt-navigate-finish", "popstate", "pageshow"]) {
      this.window.removeEventListener(eventName, this.handleRouteSignal, true);
    }
    this.listenerCountValue = 0;
    this.claims.clear();
    this.currentPlayer = null;
    this.reservedPlayers.clear();
  }

  private readonly handleRouteSignal = (): void => {
    this.refreshSynchronously();
  };

  private protectPlayerRoot(player: HTMLElement): void {
    this.reservedPlayers.add(player);
    this.publishBoundaryState();
  }

  private setCurrentPlayer(player: HTMLElement | null): void {
    if (this.currentPlayer === player) {
      return;
    }
    const previousPlayer = this.currentPlayer;
    this.currentPlayer = player;
    if (player) {
      this._playerGeneration += 1;
    }
    this.onPlayerChange?.(previousPlayer, player);
  }

  private refreshPlayer(route: YouTubeRouteClassification): void {
    for (const reserved of this.reservedPlayers) {
      if (reserved.isConnected === false) {
        this.reservedPlayers.delete(reserved);
      }
    }
    // Non-watch routes protect any encountered mini/preloaded player subtree lazily
    // in shouldSkip(), but never need a document-wide primary-player search.
    const discoveryEligible = this.syntheticBoundaryEligible || isLiveYouTubeRoute(route);
    if (this.disposed || !discoveryEligible) {
      this.setCurrentPlayer(null);
      this.publishBoundaryState();
      return;
    }
    const player = this.locator.findPrimaryPlayer(this.document);
    if (player) {
      const routeChanged = route.routeKey !== this.lastRouteKey;
      if (
        this.currentPlayer &&
        this.currentPlayer.isConnected !== false &&
        this.currentPlayer !== player &&
        !routeChanged &&
        !playerHasActiveMedia(this.locator, player)
      ) {
        return;
      }
      this.reservePlayer(player);
      return;
    }
    if (
      this.currentPlayer &&
      (this.currentPlayer.isConnected === false || route.routeKey !== this.lastRouteKey)
    ) {
      this.setCurrentPlayer(null);
    }
    this.publishBoundaryState();
  }

  private publishBoundaryState(): void {
    const currentState = this.boundaryState;
    const previousState = this.lastBoundaryState;
    this.lastBoundaryState = currentState;
    if (previousState !== null && previousState !== currentState) {
      this.onBoundaryChange?.(previousState, currentState);
    }
  }

  private mutationTouchesReservedPlayer(record: MutationRecord): boolean {
    const players = Array.from(this.reservedPlayers);
    if (
      touchesCaptionSelectionSurface(record.target) &&
      players.some((player) => contains(player, record.target))
    ) {
      return true;
    }
    return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
      (node) =>
        touchesCaptionSelectionSurface(node, true) &&
        players.some(
          (player) =>
            contains(player, node) ||
            contains(node, player) ||
            contains(player, record.target)
        )
    );
  }
}

const CAPTION_SELECTION_SURFACE_SELECTOR =
  ".caption-window, .caption-visual-line, .ytp-caption-segment";

function playerHasActiveMedia(locator: YouTubeLocator, player: HTMLElement): boolean {
  try {
    const video = locator.findPrimaryVideo(player);
    return Boolean(video && video.paused === false && video.ended !== true);
  } catch {
    return false;
  }
}

function touchesCaptionSelectionSurface(node: Node, includeDescendants = false): boolean {
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  return Boolean(
    element?.matches?.(CAPTION_SELECTION_SURFACE_SELECTOR) ||
    element?.closest?.(CAPTION_SELECTION_SURFACE_SELECTOR) ||
    (includeDescendants && element?.querySelector?.(CAPTION_SELECTION_SURFACE_SELECTOR))
  );
}

function safeIsTopFrame(window: Window): boolean {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

interface LegacySurfaceIdentity {
  readonly roots: readonly HTMLElement[];
  readonly textNodes: readonly Text[];
  readonly nodeData: readonly string[];
}

export class LegacyCaptionTakeoverController {
  private awaiting: LegacySurfaceIdentity | null = null;
  private preparedPlayers = new WeakSet<HTMLElement>();

  prepare(player: HTMLElement, locator: YouTubeLocator): boolean {
    if (this.preparedPlayers.has(player)) {
      return true;
    }
    const wrapped = Array.from(
      player.querySelectorAll<HTMLElement>(
        ".owh-highlight[data-owh-word-id], .owh-highlight[data-owh-canonical]"
      )
    );
    if (wrapped.length > 0) {
      for (const highlight of wrapped) {
        highlight.replaceWith(...Array.from(highlight.childNodes));
      }
      const parsed = parseCaptionFrame(player, locator);
      this.awaiting = parsed
        ? {
            roots: parsed.surface.captionRoots,
            textNodes: parsed.surface.textNodesInOrder,
            nodeData: parsed.surface.textNodesInOrder.map((node) => node.data)
          }
        : { roots: [], textNodes: [], nodeData: [] };
      return false;
    }
    if (!this.awaiting) {
      this.preparedPlayers.add(player);
      return true;
    }
    const parsed = parseCaptionFrame(player, locator);
    if (!parsed) {
      return false;
    }
    const current = parsed.surface;
    const changed =
      !sameNodeList(this.awaiting.roots, current.captionRoots) ||
      !sameNodeList(this.awaiting.textNodes, current.textNodesInOrder) ||
      this.awaiting.nodeData.some((data, index) => current.textNodesInOrder[index]?.data !== data);
    if (changed) {
      this.awaiting = null;
      this.preparedPlayers.add(player);
      return true;
    }
    return false;
  }

  reset(): void {
    this.awaiting = null;
    this.preparedPlayers = new WeakSet<HTMLElement>();
  }
}

function sameNodeList(a: readonly Node[], b: readonly Node[]): boolean {
  return a.length === b.length && a.every((node, index) => node === b[index]);
}
