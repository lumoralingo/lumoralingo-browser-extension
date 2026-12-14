import { resolveLanguageContext } from "@lumoralingo/language-core";
import {
  normalizeSurface,
  tokenizeWithSpans,
  type TextMatch
} from "../../../packages/core-highlighter/src/index.js";
import {
  createRangesForRawMatch,
  validateCaptionFrameSurface,
  type CaptionFrameSnapshot,
  type CaptionHandleBinding,
  type CaptionMatchUnit,
  type CaptionOverlayRenderer,
  type CaptionUiPortal,
  type CoreHighlighterApi,
  type GeometryController,
  type GeometrySnapshot,
  type LocalPoint,
  type LocalQuad,
  type LookupTargetHandle,
  type MatcherSnapshot,
  type RebindResult,
  type RendererUpdateResult,
  type SegmentCoordinator,
  type SourceSessionToken,
  type TextSourceDelta,
  type UiAnchor,
  type UnitMatches,
  type WordActionPolicy,
  type YouTubeLocator
} from "../../../packages/text-source-adapters/src/index.js";
import {
  CaptionLookupTargetHandle,
  InteractionTargetRegistryImpl,
  captionActionPolicy
} from "./interaction.js";
import type { AnimationFrameClock } from "./scheduling.js";

export interface AffineCalibration {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
  readonly determinant: number;
  readonly axisAligned: boolean;
}

export function calibrationFromProbes(
  origin: LocalPoint,
  xProbe: LocalPoint,
  yProbe: LocalPoint,
  probeDistance = 100,
  epsilon = 0.0001
): AffineCalibration | null {
  if (!Number.isFinite(probeDistance) || probeDistance <= 0) {
    return null;
  }
  const a = (xProbe.x - origin.x) / probeDistance;
  const b = (xProbe.y - origin.y) / probeDistance;
  const c = (yProbe.x - origin.x) / probeDistance;
  const d = (yProbe.y - origin.y) / probeDistance;
  const determinant = a * d - b * c;
  if (![a, b, c, d, determinant].every(Number.isFinite) || Math.abs(determinant) <= epsilon) {
    return null;
  }
  return Object.freeze({
    a,
    b,
    c,
    d,
    e: origin.x,
    f: origin.y,
    determinant,
    axisAligned: Math.abs(b) <= epsilon && Math.abs(c) <= epsilon
  });
}

export function viewportPointToLocal(calibration: AffineCalibration, point: LocalPoint): LocalPoint {
  const x = point.x - calibration.e;
  const y = point.y - calibration.f;
  return Object.freeze({
    x: (calibration.d * x - calibration.c * y) / calibration.determinant,
    y: (-calibration.b * x + calibration.a * y) / calibration.determinant
  });
}

export function viewportRectToLocalQuad(calibration: AffineCalibration, rect: DOMRectReadOnly): LocalQuad {
  return Object.freeze({
    p1: viewportPointToLocal(calibration, { x: rect.left, y: rect.top }),
    p2: viewportPointToLocal(calibration, { x: rect.right, y: rect.top }),
    p3: viewportPointToLocal(calibration, { x: rect.right, y: rect.bottom }),
    p4: viewportPointToLocal(calibration, { x: rect.left, y: rect.bottom })
  });
}

export class UnsupportedCaptionGeometryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedCaptionGeometryError";
  }
}

const CAPTION_HITBOX_HORIZONTAL_PADDING_PX = 8;
const CAPTION_HITBOX_VERTICAL_PADDING_PX = 5;

let captionPortalOrdinal = 0;

export interface CaptionUiPortalOptions {
  readonly document: Document;
  readonly player: HTMLElement;
  readonly locator: YouTubeLocator;
}

export class LightDomCaptionUiPortal implements CaptionUiPortal {
  readonly id: string;
  readonly mode: "document" | "fullscreen";
  readonly host: HTMLElement;
  readonly root: HTMLElement;
  private readonly document: Document;
  private calibration: AffineCalibration | null = null;
  private disposed = false;

  constructor(options: CaptionUiPortalOptions) {
    this.document = options.document;
    this.id = `caption-portal:${++captionPortalOrdinal}`;
    const fullscreenElement = options.document.fullscreenElement;
    if (fullscreenElement) {
      const host = options.locator.findFullscreenPortalHost(fullscreenElement, options.player);
      if (!host) {
        throw new UnsupportedCaptionGeometryError("No safe fullscreen portal host is available");
      }
      this.mode = "fullscreen";
      this.host = host;
    } else {
      const host = options.document.documentElement;
      if (!host) {
        throw new UnsupportedCaptionGeometryError("The document has no portal host");
      }
      this.mode = "document";
      this.host = host;
    }
    const root = options.document.createElement("div");
    root.setAttribute("data-owh-caption-portal", this.mode);
    root.setAttribute("data-owh-portal-id", this.id);
    root.style.all = "initial";
    root.style.display = "block";
    root.style.position = this.mode === "document" ? "fixed" : "absolute";
    root.style.inset = "0";
    root.style.pointerEvents = "none";
    root.style.zIndex = "2147483000";
    setImportantStyles(root, {
      all: "initial",
      display: "block",
      position: this.mode === "document" ? "fixed" : "absolute",
      inset: "0",
      "pointer-events": "none",
      "z-index": "2147483000"
    });
    this.root = root;
    this.host.append(root);
    if (this.mode === "fullscreen") {
      if (!this.recalibrate()) {
        this.dispose();
        throw new UnsupportedCaptionGeometryError("Fullscreen rotation or skew is unsupported");
      }
    }
  }

  viewportToLocal(rect: DOMRectReadOnly): LocalQuad {
    if (this.disposed) {
      throw new UnsupportedCaptionGeometryError("The caption portal is disposed");
    }
    if (this.mode === "document") {
      return Object.freeze({
        p1: Object.freeze({ x: rect.left, y: rect.top }),
        p2: Object.freeze({ x: rect.right, y: rect.top }),
        p3: Object.freeze({ x: rect.right, y: rect.bottom }),
        p4: Object.freeze({ x: rect.left, y: rect.bottom })
      });
    }
    if (!this.calibration || !this.calibration.axisAligned) {
      throw new UnsupportedCaptionGeometryError("The fullscreen coordinate transform is invalid");
    }
    return viewportRectToLocalQuad(this.calibration, rect);
  }

  mountOverlay(node: HTMLElement): void {
    this.mount(node, "overlay");
  }

  mountToolbar(node: HTMLElement): void {
    this.mount(node, "toolbar");
  }

  mountPopup(node: HTMLElement): void {
    this.mount(node, "popup");
  }

  recalibrate(): boolean {
    if (this.disposed) {
      return false;
    }
    if (this.mode === "document") {
      return true;
    }
    const calibration = this.measureCalibration();
    if (!calibration?.axisAligned) {
      this.calibration = null;
      return false;
    }
    this.calibration = calibration;
    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.root.remove();
  }

  private mount(node: HTMLElement, kind: string): void {
    if (this.disposed) {
      throw new Error("Cannot mount UI into a disposed caption portal");
    }
    node.setAttribute("data-owh-caption-portal-child", kind);
    if (kind !== "overlay") {
      node.style.setProperty("pointer-events", "auto", "important");
    }
    this.root.append(node);
  }

  private measureCalibration(): AffineCalibration | null {
    const createProbe = (left: number, top: number): HTMLElement => {
      const probe = this.document.createElement("span");
      setImportantStyles(probe, {
        display: "block",
        position: "absolute",
        left: `${left}px`,
        top: `${top}px`,
        width: "1px",
        height: "1px",
        visibility: "hidden",
        "pointer-events": "none"
      });
      return probe;
    };
    const origin = createProbe(0, 0);
    const xProbe = createProbe(100, 0);
    const yProbe = createProbe(0, 100);
    this.root.append(origin, xProbe, yProbe);
    try {
      const p0 = origin.getBoundingClientRect();
      const px = xProbe.getBoundingClientRect();
      const py = yProbe.getBoundingClientRect();
      return calibrationFromProbes(
        { x: p0.left, y: p0.top },
        { x: px.left, y: px.top },
        { x: py.left, y: py.top }
      );
    } finally {
      origin.remove();
      xProbe.remove();
      yProbe.remove();
    }
  }
}

export function createCaptionUiPortal(options: CaptionUiPortalOptions): CaptionUiPortal {
  return new LightDomCaptionUiPortal(options);
}

function readonlyRect(left: number, top: number, right: number, bottom: number): DOMRectReadOnly {
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return Object.freeze({
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width,
    height,
    toJSON: () => ({ x: left, y: top, width, height, left, top, right, bottom })
  }) as DOMRectReadOnly;
}

function clipRect(rect: DOMRectReadOnly, clip: DOMRectReadOnly): DOMRectReadOnly | null {
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);
  return right > left && bottom > top ? readonlyRect(left, top, right, bottom) : null;
}

export function measureRawMatchRects(
  document: Document,
  frame: CaptionFrameSnapshot,
  unit: CaptionMatchUnit,
  match: TextMatch,
  context: {
    readonly surfaceValidated?: boolean;
    readonly playerRect?: DOMRectReadOnly;
  } = {}
): readonly DOMRectReadOnly[] {
  if (!context.surfaceValidated && !validateCaptionFrameSurface(frame)) {
    return [];
  }
  const ranges = createRangesForRawMatch(document, frame, unit, match, {
    surfaceValidated: context.surfaceValidated
  });
  if (ranges.length === 0) {
    return [];
  }
  const rects: DOMRectReadOnly[] = [];
  try {
    for (const range of ranges) {
      rects.push(...Array.from(range.getClientRects()));
    }
  } catch {
    return [];
  } finally {
    for (const range of ranges) {
      try {
        range.detach();
      } catch {
        // Range.detach is optional in modern engines.
      }
    }
  }
  let playerRect = context.playerRect;
  if (!playerRect) {
    try {
      playerRect = frame.surface.playerRoot.getBoundingClientRect();
    } catch {
      return [];
    }
  }
  let captionRootRect: DOMRectReadOnly;
  try {
    const captionRoot = frame.surface.captionRoots[unit.windowOrdinal];
    if (!captionRoot) {
      return [];
    }
    captionRootRect = captionRoot.getBoundingClientRect();
  } catch {
    return [];
  }
  return rects
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => clipRect(rect, playerRect))
    .filter((rect): rect is DOMRectReadOnly => rect !== null)
    .filter(
      (rect) =>
        rect.left + rect.width / 2 >= captionRootRect.left &&
        rect.left + rect.width / 2 <= captionRootRect.right &&
        rect.top + rect.height / 2 >= captionRootRect.top &&
        rect.top + rect.height / 2 <= captionRootRect.bottom
    )
    .map((rect) => clipRect(rect, captionRootRect))
    .filter((rect): rect is DOMRectReadOnly => rect !== null);
}

class RawRangeUiAnchor implements UiAnchor {
  constructor(
    private readonly document: Document,
    private readonly getFrame: () => CaptionFrameSnapshot | null,
    private readonly unit: CaptionMatchUnit,
    private readonly match: TextMatch,
    private readonly measureRects: typeof measureRawMatchRects = measureRawMatchRects
  ) {}

  getClientRects(): readonly DOMRectReadOnly[] {
    const frame = this.getFrame();
    return frame ? this.measureRects(this.document, frame, this.unit, this.match) : [];
  }

  getHighlightRanges(): readonly Range[] {
    const frame = this.getFrame();
    if (!frame || !validateCaptionFrameSurface(frame)) {
      return [];
    }
    return createRangesForRawMatch(this.document, frame, this.unit, this.match, {
      surfaceValidated: true
    });
  }

  getPreferredRect(pointer?: { readonly x: number; readonly y: number }): DOMRectReadOnly | null {
    const rects = this.getClientRects();
    if (pointer) {
      const underPointer = rects.find(
        (rect) =>
          pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom
      );
      if (underPointer) {
        return underPointer;
      }
    }
    return rects[0] ?? null;
  }

  isValid(): boolean {
    return this.getClientRects().length > 0;
  }
}

interface RenderedMatch {
  unit: CaptionMatchUnit;
  match: TextMatch;
  highlighted: boolean;
  interactive: boolean;
  readonly handle: CaptionLookupTargetHandle;
  visualElements: readonly HTMLElement[];
  hitboxElements: readonly HTMLElement[];
  bindingGeneration: number;
  clipped: boolean;
}

interface OverlayBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface RenderPlan {
  readonly unit: CaptionMatchUnit;
  readonly match: TextMatch;
  readonly highlighted: boolean;
  readonly interactive: boolean;
  readonly matchId: string;
  readonly interactionId: string;
  readonly boxes: readonly OverlayBox[];
}

export interface RangeCaptionOverlayRendererOptions {
  readonly document: Document;
  readonly portal: CaptionUiPortal;
  readonly registry: InteractionTargetRegistryImpl;
  readonly session: SourceSessionToken;
  readonly getActionPolicy: (canonical: string) => WordActionPolicy;
  readonly onInvalidSurface?: (reason: string) => void;
  readonly measureRects?: typeof measureRawMatchRects;
}

export class RangeCaptionOverlayRenderer implements CaptionOverlayRenderer {
  readonly id = "range-overlay" as const;
  private portal: CaptionUiPortal;
  private readonly overlay: HTMLElement;
  private frame: CaptionFrameSnapshot | null = null;
  private rendered: RenderedMatch[] = [];
  private surfaceSuspended = true;
  private interactionsSuspended = true;
  private disposed = false;

  constructor(private readonly options: RangeCaptionOverlayRendererOptions) {
    this.portal = options.portal;
    this.overlay = options.document.createElement("div");
    this.overlay.setAttribute("data-owh-caption-overlay", "range-overlay");
    this.overlay.style.all = "initial";
    this.overlay.style.display = "block";
    this.overlay.style.position = "absolute";
    this.overlay.style.inset = "0";
    this.overlay.style.pointerEvents = "none";
    this.overlay.style.visibility = "hidden";
    this.overlay.setAttribute("aria-hidden", "true");
    setImportantStyles(this.overlay, {
      all: "initial",
      display: "block",
      position: "absolute",
      inset: "0",
      "pointer-events": "none",
      visibility: "hidden"
    });
    this.overlay.addEventListener?.("pointerdown", this.blockNativeCaptionDrag, true);
    this.overlay.addEventListener?.("mousedown", this.blockNativeCaptionDrag, true);
    this.overlay.addEventListener?.("dragstart", this.blockNativeCaptionDrag, true);
    this.portal.mountOverlay(this.overlay);
  }

  get mountedNodeCount(): number {
    return (this.overlay.isConnected ? 1 : 0) + this.rendered.reduce(
      (count, record) =>
        count +
        record.visualElements.filter((element) => element.isConnected).length +
        record.hitboxElements.filter((element) => element.isConnected).length,
      0
    );
  }

  update(frame: CaptionFrameSnapshot, matches: readonly UnitMatches[]): RendererUpdateResult {
    if (this.disposed) {
      return { handles: [], visualRectCount: 0, hitboxCount: 0 };
    }
    const sameFrame = this.frame === frame;
    const previouslyRendered = Array.from(this.rendered);
    const removedInteractionIds: string[] = [];
    if (!validateCaptionFrameSurface(frame)) {
      this.suspendSurface("invalid-snapshot");
      this.options.onInvalidSurface?.("invalid-snapshot");
      removedInteractionIds.push(...previouslyRendered.map((record) => record.handle.token.interactionId));
      this.clear("invalid-snapshot");
      return { handles: [], visualRectCount: 0, hitboxCount: 0, removedInteractionIds };
    }
    if (!this.prepareMeasurement()) {
      this.suspendSurface("unsupported-transform");
      removedInteractionIds.push(...previouslyRendered.map((record) => record.handle.token.interactionId));
      this.clear("unsupported-transform");
      return { handles: [], visualRectCount: 0, hitboxCount: 0, removedInteractionIds };
    }
    const measurementContext = this.measurementContext(frame);
    const occurrences = new Map<string, number>();
    const preservableInteractionIds = new Set(
      (sameFrame ? previouslyRendered : []).map((record) => record.handle.token.interactionId)
    );
    const plans: RenderPlan[] = [];
    for (const unitMatches of matches) {
      const unit = frame.matchUnits.find((candidate) => candidate.snapshotUnitId === unitMatches.unitId);
      if (!unit) {
        continue;
      }
      for (const { match, highlighted, interactive } of interactionMatchesForUnit(unit, unitMatches.matches)) {
        const baseKey = matchContentSignature(unit, match);
        const ordinal = occurrences.get(baseKey) ?? 0;
        occurrences.set(baseKey, ordinal + 1);
        const matchId = `caption-match:${stableOpaqueId(baseKey)}:${ordinal}`;
        const interactionId = `${this.options.session.sourceSessionId}:${frame.segmentId}:${frame.revision}:${matchId}`;
        if (!interactive && !preservableInteractionIds.has(interactionId)) {
          continue;
        }
        let rects: readonly DOMRectReadOnly[];
        try {
          rects = this.measureRects(frame, unit, match, measurementContext);
        } catch {
          this.suspendSurface("invalid-geometry");
          this.options.onInvalidSurface?.("invalid-geometry");
          removedInteractionIds.push(
            ...previouslyRendered.map((record) => record.handle.token.interactionId)
          );
          this.clear("invalid-geometry");
          return { handles: [], visualRectCount: 0, hitboxCount: 0, removedInteractionIds };
        }
        const boxes = this.localBoxes(rects);
        if (!boxes) {
          const reason = "unsupported-transform";
          this.suspendSurface(reason);
          removedInteractionIds.push(
            ...previouslyRendered.map((record) => record.handle.token.interactionId)
          );
          this.clear(reason);
          return { handles: [], visualRectCount: 0, hitboxCount: 0, removedInteractionIds };
        }
        if (boxes.length === 0) {
          continue;
        }
        plans.push({ unit, match, highlighted, interactive, matchId, interactionId, boxes });
      }
    }

    if (!sameFrame) {
      removedInteractionIds.push(...previouslyRendered.map((record) => record.handle.token.interactionId));
      this.clear("renderer-update");
    }
    this.frame = frame;
    const existingById = new Map(
      (sameFrame ? previouslyRendered : []).map((record) => [record.handle.token.interactionId, record])
    );
    const nextRendered: RenderedMatch[] = [];
    for (const plan of plans) {
      const existing = existingById.get(plan.interactionId);
      if (existing) {
        existingById.delete(plan.interactionId);
        existing.unit = plan.unit;
        existing.match = plan.match;
        existing.highlighted = plan.highlighted;
        const interactiveChanged = existing.interactive !== plan.interactive;
        existing.interactive = plan.interactive;
        existing.handle.updateMatchMetadata(
          plan.match,
          frame.contextText,
          captionDisplayText(plan.match.text)
        );
        if (this.updateRecordGeometry(existing, frame, plan.boxes)) {
          if (interactiveChanged) {
            this.applyRecordHitboxState(existing);
          }
          nextRendered.push(existing);
        } else {
          removedInteractionIds.push(plan.interactionId);
          this.options.registry.invalidate(plan.interactionId, "geometry-binding-replacement-failed");
        }
        continue;
      }
      const created = this.createRenderedRecord(frame, plan);
      if (created) {
        nextRendered.push(created);
      }
    }
    for (const record of existingById.values()) {
      const interactionId = record.handle.token.interactionId;
      removedInteractionIds.push(interactionId);
      this.options.registry.invalidate(interactionId, "matcher-target-removed");
    }
    this.rendered = nextRendered;
    this.setSurfaceSuspended(false);
    this.setInteractionsSuspended(false);
    return {
      handles: Object.freeze(this.rendered.map((record) => record.handle)),
      visualRectCount: this.rendered.reduce((count, record) => count + record.visualElements.length, 0),
      hitboxCount: this.rendered.reduce((count, record) => count + record.hitboxElements.length, 0),
      removedInteractionIds: Object.freeze(removedInteractionIds)
    };
  }

  private createRenderedRecord(frame: CaptionFrameSnapshot, plan: RenderPlan): RenderedMatch | null {
    const { unit, match, matchId, interactionId } = plan;
    const elements = this.createElementsFromBoxes(
      plan.boxes,
      match,
      this.surfaceSuspended,
      this.interactionsSuspended,
      plan.highlighted,
      plan.interactive
    );
    const anchor = new RawRangeUiAnchor(
      this.options.document,
      () => this.frame,
      unit,
      match,
      this.options.measureRects
    );
    const binding: CaptionHandleBinding = {
      frame,
      match,
      anchor,
      primaryElement: elements.hitboxes[0],
      hitboxElements: elements.hitboxes
    };
    let renderedRecord: RenderedMatch | null = null;
    const context = resolveLanguageContext({ contentLanguage: unit.contentLanguage });
    const handle = new CaptionLookupTargetHandle({
      languageContext: Object.freeze({ ...context, contentRevision: unit.contentRevision }),
      token: {
        source: "youtube-caption",
        interactionId,
        matchId,
        sourceSessionId: this.options.session.sourceSessionId,
        sourceGeneration: this.options.session.sourceGeneration,
        segmentId: frame.segmentId,
        segmentRevision: frame.revision
      },
      wordId: match.wordId,
      canonical: match.canonical,
      matchedText: captionDisplayText(match.text),
      matchKind: match.kind,
      contextText: frame.contextText,
      binding,
      getActionPolicy: (canonical) => {
        const policy = captionActionPolicy(this.options.getActionPolicy(canonical));
        return context.learningLanguage ? policy : {
          ...policy, allowAddLearning: false, allowMarkKnown: false, allowMarkLearning: false
        };
      },
      isCurrent: () =>
        this.frame?.segmentId === frame.segmentId && this.frame.revision === frame.revision,
      onDispose: () => {
        const visuals = renderedRecord?.visualElements ?? elements.visuals;
        const hitboxes = renderedRecord?.hitboxElements ?? elements.hitboxes;
        for (const element of [...visuals, ...hitboxes]) {
          element.remove();
        }
      }
    });
    this.options.registry.register(handle);
    const bindingGeneration = this.options.registry.getBindingGeneration(interactionId);
    if (bindingGeneration === null) {
      handle.dispose("registration-failed");
      return null;
    }
    renderedRecord = {
      unit,
      match,
      highlighted: plan.highlighted,
      interactive: plan.interactive,
      handle,
      visualElements: elements.visuals,
      hitboxElements: elements.hitboxes,
      bindingGeneration,
      clipped: false
    };
    return renderedRecord;
  }

  private updateRecordGeometry(
    record: RenderedMatch,
    frame: CaptionFrameSnapshot,
    boxes: readonly OverlayBox[]
  ): boolean {
    if (
      record.hitboxElements.length === boxes.length &&
      record.visualElements.length === (record.highlighted ? boxes.length : 0)
    ) {
      boxes.forEach((box, index) => {
        if (record.highlighted) {
          applyOverlayBox(record.visualElements[index], box);
        }
        applyOverlayBox(record.hitboxElements[index], captionInteractionBox(box));
      });
      this.setRecordClipped(record, false);
      return true;
    }
    const elements = this.createElementsFromBoxes(
      boxes,
      record.match,
      this.surfaceSuspended,
      this.interactionsSuspended,
      record.highlighted,
      record.interactive
    );
    const result = this.options.registry.replaceBinding(
      record.handle.token.interactionId,
      record.bindingGeneration,
      {
        frame,
        match: record.match,
        anchor: record.handle.anchor,
        primaryElement: elements.hitboxes[0],
        hitboxElements: elements.hitboxes
      }
    );
    if (!result.replaced) {
      for (const element of [...elements.visuals, ...elements.hitboxes]) {
        element.remove();
      }
      return false;
    }
    for (const element of [...record.visualElements, ...record.hitboxElements]) {
      element.remove();
    }
    record.visualElements = elements.visuals;
    record.hitboxElements = elements.hitboxes;
    record.bindingGeneration = result.bindingGeneration;
    this.setRecordClipped(record, false);
    return true;
  }

  suspendSurface(_reason: string): void {
    this.setInteractionsSuspended(true);
    this.setSurfaceSuspended(true);
  }

  suspendForContentMutation(reason: string): void {
    const surface = this.frame?.surface;
    let remainsVisible = Boolean(
      surface?.playerRoot.isConnected &&
      surface.captionRoots.length > 0 &&
      surface.captionRoots.every((root) => root.isConnected)
    );
    if (remainsVisible) {
      try {
        remainsVisible = surface!.captionRoots.every((root) => root.getClientRects().length > 0);
      } catch {
        remainsVisible = false;
      }
    }
    if (!remainsVisible) {
      this.suspendSurface(reason);
      return;
    }
    this.setInteractionsSuspended(true);
  }

  resumeSurface(_reason: string): boolean {
    const snapshot = this.refreshGeometry();
    if (!snapshot.valid) {
      return false;
    }
    this.setSurfaceSuspended(false);
    this.setInteractionsSuspended(false);
    return true;
  }

  refreshGeometry(): GeometrySnapshot {
    const measuredAt = performance.now();
    if (this.disposed || !this.frame || !validateCaptionFrameSurface(this.frame)) {
      this.suspendSurface("invalid-geometry-surface");
      return { valid: false, measuredAt, rectCount: 0, positionSignature: "" };
    }
    if (!this.prepareMeasurement()) {
      this.suspendSurface("unsupported-transform");
      return { valid: false, measuredAt, rectCount: 0, positionSignature: "" };
    }
    const measurementContext = this.measurementContext(this.frame);
    const plans: Array<{ readonly record: RenderedMatch; readonly boxes: readonly OverlayBox[] }> = [];
    for (const record of this.rendered) {
      let rects: readonly DOMRectReadOnly[];
      try {
        rects = this.measureRects(this.frame, record.unit, record.match, measurementContext);
      } catch {
        this.suspendSurface("invalid-geometry");
        this.options.onInvalidSurface?.("invalid-geometry");
        return { valid: false, measuredAt, rectCount: 0, positionSignature: "" };
      }
      const boxes = this.localBoxes(rects);
      if (!boxes) {
        this.suspendSurface("unsupported-transform");
        return { valid: false, measuredAt, rectCount: 0, positionSignature: "" };
      }
      if (boxes.length === 0) {
        this.setRecordClipped(record, true);
        continue;
      }
      this.setRecordClipped(record, false);
      plans.push({ record, boxes });
    }

    for (const plan of plans) {
      const record = plan.record;
      if (
        record.hitboxElements.length === plan.boxes.length &&
        record.visualElements.length === (record.highlighted ? plan.boxes.length : 0)
      ) {
        plan.boxes.forEach((box, index) => {
          if (record.highlighted) {
            applyOverlayBox(record.visualElements[index], box);
          }
          applyOverlayBox(record.hitboxElements[index], captionInteractionBox(box));
        });
        continue;
      }
      const elements = this.createElementsFromBoxes(
        plan.boxes,
        record.match,
        this.surfaceSuspended,
        this.interactionsSuspended,
        record.highlighted,
        record.interactive
      );
      const restoreFocus = record.hitboxElements.some(
        (element) => element === this.options.document.activeElement
      );
      const result = this.options.registry.replaceBinding(
        record.handle.token.interactionId,
        record.bindingGeneration,
        {
          frame: this.frame,
          match: record.match,
          anchor: record.handle.anchor,
          primaryElement: elements.hitboxes[0],
          hitboxElements: elements.hitboxes
        }
      );
      if (!result.replaced) {
        for (const element of [...elements.visuals, ...elements.hitboxes]) {
          element.remove();
        }
        this.suspendSurface("geometry-binding-replacement-failed");
        this.clear("geometry-binding-replacement-failed");
        return { valid: false, measuredAt, rectCount: 0, positionSignature: "" };
      }
      for (const element of [...record.visualElements, ...record.hitboxElements]) {
        element.remove();
      }
      record.visualElements = elements.visuals;
      record.hitboxElements = elements.hitboxes;
      record.bindingGeneration = result.bindingGeneration;
      if (restoreFocus) {
        elements.hitboxes[0]?.focus({ preventScroll: true });
      }
    }
    return {
      valid: true,
      measuredAt,
      rectCount: plans.reduce((count, plan) => count + plan.boxes.length, 0),
      positionSignature: geometryPositionSignature(plans)
    };
  }

  rebind(frame: CaptionFrameSnapshot): RebindResult {
    const previous = this.frame;
    if (
      this.disposed ||
      !previous ||
      previous.segmentId !== frame.segmentId ||
      previous.revision !== frame.revision ||
      previous.frameFingerprint !== frame.frameFingerprint
    ) {
      return { rebound: false, reason: "surface-changed" };
    }
    if (!validateCaptionFrameSurface(frame)) {
      this.suspendSurface("invalid-rebind");
      return { rebound: false, reason: "invalid" };
    }
    if (!this.prepareMeasurement()) {
      this.suspendSurface("unsupported-transform");
      return { rebound: false, reason: "invalid" };
    }
    const measurementContext = this.measurementContext(frame);

    this.suspendSurface("surface-rebind");
    const plans: Array<{
      readonly record: RenderedMatch;
      readonly unit: CaptionMatchUnit;
      readonly boxes: readonly OverlayBox[];
      readonly restoreFocus: boolean;
    }> = [];
    for (const record of this.rendered) {
      const candidates = frame.matchUnits.filter(
        (unit) => unit.rawText === record.unit.rawText && matchFitsUnit(unit, record.match)
      );
      if (candidates.length !== 1) {
        this.clear("ambiguous-rebind");
        return { rebound: false, reason: "ambiguous" };
      }
      const unit = candidates[0];
      let rects: readonly DOMRectReadOnly[];
      try {
        rects = this.measureRects(frame, unit, record.match, measurementContext);
      } catch {
        this.clear("invalid-rebind-geometry");
        return { rebound: false, reason: "invalid" };
      }
      const boxes = this.localBoxes(rects);
      if (!boxes || boxes.length === 0) {
        this.clear("invalid-rebind-geometry");
        return { rebound: false, reason: "invalid" };
      }
      plans.push({
        record,
        unit,
        boxes,
        restoreFocus: record.hitboxElements.some(
          (element) => element === this.options.document.activeElement
        )
      });
    }
    const replacements = plans.map((plan) => {
      const elements = this.createElementsFromBoxes(
        plan.boxes,
        plan.record.match,
        true,
        true,
        plan.record.highlighted,
        plan.record.interactive
      );
      const anchor = new RawRangeUiAnchor(
        this.options.document,
        () => this.frame,
        plan.unit,
        plan.record.match,
        this.options.measureRects
      );
      return {
        ...plan,
        elements,
        binding: {
          frame,
          match: plan.record.match,
          anchor,
          primaryElement: elements.hitboxes[0],
          hitboxElements: elements.hitboxes
        }
      };
    });

    this.frame = frame;
    for (const replacement of replacements) {
      const result = this.options.registry.replaceBinding(
        replacement.record.handle.token.interactionId,
        replacement.record.bindingGeneration,
        replacement.binding
      );
      if (!result.replaced) {
        for (const item of replacements) {
          for (const element of [...item.elements.visuals, ...item.elements.hitboxes]) {
            element.remove();
          }
        }
        this.clear("atomic-rebind-failed");
        return { rebound: false, reason: "invalid" };
      }
      replacement.record.bindingGeneration = result.bindingGeneration;
    }

    for (const replacement of replacements) {
      for (const element of [...replacement.record.visualElements, ...replacement.record.hitboxElements]) {
        element.remove();
      }
      replacement.record.unit = replacement.unit;
      replacement.record.visualElements = replacement.elements.visuals;
      replacement.record.hitboxElements = replacement.elements.hitboxes;
      if (replacement.restoreFocus) {
        replacement.elements.hitboxes[0]?.focus({ preventScroll: true });
      }
    }
    this.setSurfaceSuspended(false);
    this.setInteractionsSuspended(false);
    return { rebound: true, handles: Object.freeze(this.rendered.map((record) => record.handle)) };
  }

  remount(portal: CaptionUiPortal): void {
    if (this.disposed || portal === this.portal) {
      return;
    }
    this.suspendSurface("portal-remount");
    this.portal = portal;
    portal.mountOverlay(this.overlay);
  }

  clear(reason: string): void {
    const records = this.rendered;
    this.rendered = [];
    for (const record of records) {
      this.options.registry.invalidate(record.handle.token.interactionId, reason);
      for (const element of record.visualElements) {
        element.remove();
      }
    }
    this.overlay.replaceChildren();
    this.frame = null;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.overlay.removeEventListener?.("pointerdown", this.blockNativeCaptionDrag, true);
    this.overlay.removeEventListener?.("mousedown", this.blockNativeCaptionDrag, true);
    this.overlay.removeEventListener?.("dragstart", this.blockNativeCaptionDrag, true);
    this.clear("renderer-disposed");
    this.overlay.remove();
  }

  private prepareMeasurement(): boolean {
    try {
      if (this.portal.recalibrate()) {
        return true;
      }
    } catch {
      // A changing fullscreen transform is treated as an unavailable surface.
    }
    this.options.onInvalidSurface?.("unsupported-transform");
    return false;
  }

  private measureRects(
    frame: CaptionFrameSnapshot,
    unit: CaptionMatchUnit,
    match: TextMatch,
    context?: { readonly surfaceValidated?: boolean; readonly playerRect?: DOMRectReadOnly }
  ): readonly DOMRectReadOnly[] {
    return (this.options.measureRects ?? measureRawMatchRects)(
      this.options.document,
      frame,
      unit,
      match,
      context
    );
  }

  private measurementContext(
    frame: CaptionFrameSnapshot
  ): { readonly surfaceValidated: true; readonly playerRect?: DOMRectReadOnly } {
    if (this.options.measureRects) {
      return { surfaceValidated: true };
    }
    try {
      return {
        surfaceValidated: true,
        playerRect: frame.surface.playerRoot.getBoundingClientRect()
      };
    } catch {
      return { surfaceValidated: true };
    }
  }

  private localBoxes(rects: readonly DOMRectReadOnly[]): readonly OverlayBox[] | null {
    const boxes: OverlayBox[] = [];
    for (const rect of rects) {
      let quad: LocalQuad;
      try {
        quad = this.portal.viewportToLocal(rect);
      } catch {
        this.options.onInvalidSurface?.("unsupported-transform");
        return null;
      }
      const left = Math.min(quad.p1.x, quad.p2.x, quad.p3.x, quad.p4.x);
      const top = Math.min(quad.p1.y, quad.p2.y, quad.p3.y, quad.p4.y);
      const right = Math.max(quad.p1.x, quad.p2.x, quad.p3.x, quad.p4.x);
      const bottom = Math.max(quad.p1.y, quad.p2.y, quad.p3.y, quad.p4.y);
      if (right > left && bottom > top) {
        boxes.push({ left, top, width: right - left, height: bottom - top });
      }
    }
    return boxes;
  }

  private createElementsFromBoxes(
    boxes: readonly OverlayBox[],
    match: TextMatch,
    surfaceSuspended: boolean,
    interactionsSuspended: boolean,
    highlighted: boolean,
    interactive: boolean
  ): { readonly visuals: HTMLElement[]; readonly hitboxes: HTMLElement[] } {
    const visuals: HTMLElement[] = [];
    const hitboxes: HTMLElement[] = [];
    for (const [index, box] of boxes.entries()) {
      let visual: HTMLElement | null = null;
      if (highlighted) {
        visual = this.options.document.createElement("div");
        visual.setAttribute("data-owh-caption-visual", match.canonical);
        setImportantStyles(visual, {
          display: "block",
          background: "transparent",
          opacity: "1",
          "pointer-events": "none",
          transform: "none",
          visibility: surfaceSuspended ? "hidden" : "visible"
        });
        applyOverlayBox(visual, box);
      }
      const hitbox = this.options.document.createElement("button");
      hitbox.type = "button";
      hitbox.draggable = false;
      hitbox.setAttribute(
        "data-owh-interaction-target",
        highlighted ? "caption-highlight" : "caption-word"
      );
      hitbox.setAttribute("aria-label", `Look up ${captionDisplayText(match.text)}`);
      if (!interactive) {
        hitbox.setAttribute("aria-hidden", "true");
      }
      setImportantStyles(hitbox, {
        appearance: "none",
        display: "block",
        border: "0",
        margin: "0",
        padding: "0",
        background: "transparent",
        cursor: "pointer",
        "min-width": "0",
        "min-height": "0",
        "max-width": "none",
        "max-height": "none",
        opacity: "1",
        "pointer-events": surfaceSuspended || interactionsSuspended || !interactive ? "none" : "auto",
        "touch-action": "none",
        transform: "none",
        "user-select": "none",
        "-webkit-user-drag": "none",
        visibility: surfaceSuspended || !interactive ? "hidden" : "visible"
      });
      applyOverlayBox(hitbox, captionInteractionBox(box));
      hitbox.tabIndex = surfaceSuspended || interactionsSuspended || !interactive || !highlighted
        ? -1
        : index === 0
          ? 0
          : -1;
      if (visual) {
        this.overlay.append(visual);
        visuals.push(visual);
      }
      this.overlay.append(hitbox);
      hitboxes.push(hitbox);
    }
    return { visuals, hitboxes };
  }

  private setSurfaceSuspended(suspended: boolean): void {
    if (this.surfaceSuspended === suspended) {
      return;
    }
    this.surfaceSuspended = suspended;
    this.applySurfaceState();
  }

  private setInteractionsSuspended(suspended: boolean): void {
    if (this.interactionsSuspended === suspended) {
      return;
    }
    this.interactionsSuspended = suspended;
    this.applySurfaceState();
  }

  private setRecordClipped(record: RenderedMatch, clipped: boolean): void {
    if (record.clipped === clipped) {
      return;
    }
    record.clipped = clipped;
    const visibility = this.surfaceSuspended || clipped ? "hidden" : "visible";
    for (const visual of record.visualElements) {
      visual.style.setProperty("visibility", visibility, "important");
    }
    this.applyRecordHitboxState(record);
  }

  private applyRecordHitboxState(record: RenderedMatch): void {
    const hidden = this.surfaceSuspended || record.clipped || !record.interactive;
    record.hitboxElements.forEach((hitbox, index) => {
      hitbox.style.setProperty("visibility", hidden ? "hidden" : "visible", "important");
      hitbox.style.setProperty(
        "pointer-events",
        hidden || this.interactionsSuspended ? "none" : "auto",
        "important"
      );
      if (record.interactive) {
        hitbox.removeAttribute("aria-hidden");
      } else {
        hitbox.setAttribute("aria-hidden", "true");
      }
      hitbox.tabIndex = hidden || this.interactionsSuspended || !record.highlighted
        ? -1
        : index === 0
          ? 0
          : -1;
    });
  }

  private applySurfaceState(): void {
    const visibility = this.surfaceSuspended ? "hidden" : "visible";
    this.overlay.style.setProperty("visibility", visibility, "important");
    if (this.surfaceSuspended) {
      this.overlay.setAttribute("aria-hidden", "true");
    } else {
      this.overlay.removeAttribute("aria-hidden");
    }
    for (const record of this.rendered) {
      const recordVisibility = this.surfaceSuspended || record.clipped ? "hidden" : "visible";
      for (const visual of record.visualElements) {
        visual.style.setProperty("visibility", recordVisibility, "important");
      }
      this.applyRecordHitboxState(record);
    }
  }

  private readonly blockNativeCaptionDrag = (event: Event): void => {
    const target = event.target;
    if (
      !(target instanceof Element) ||
      !target.closest("[data-owh-interaction-target^='caption-']")
    ) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
}

const overlayBoxSignatures = new WeakMap<HTMLElement, string>();

function styleOverlayRect(element: HTMLElement, left: number, top: number, width: number, height: number): void {
  const signature = `${left}:${top}:${width}:${height}`;
  if (overlayBoxSignatures.get(element) === signature) {
    return;
  }
  setImportantStyles(element, {
    position: "absolute",
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    "box-sizing": "border-box"
  });
  overlayBoxSignatures.set(element, signature);
}

function applyOverlayBox(element: HTMLElement, box: OverlayBox): void {
  styleOverlayRect(element, box.left, box.top, box.width, box.height);
}

function captionInteractionBox(box: OverlayBox): OverlayBox {
  return {
    left: box.left - CAPTION_HITBOX_HORIZONTAL_PADDING_PX,
    top: box.top - CAPTION_HITBOX_VERTICAL_PADDING_PX,
    width: box.width + CAPTION_HITBOX_HORIZONTAL_PADDING_PX * 2,
    height: box.height + CAPTION_HITBOX_VERTICAL_PADDING_PX * 2
  };
}

function geometryPositionSignature(
  plans: readonly { readonly record: RenderedMatch; readonly boxes: readonly OverlayBox[] }[]
): string {
  const coordinate = (value: number): string => (Math.round(value * 1000) / 1000).toString();
  return plans
    .map((plan) =>
      `${plan.record.handle.token.interactionId}:${plan.boxes
        .map((box) => [box.left, box.top, box.width, box.height].map(coordinate).join(","))
        .join(";")}`
    )
    .join("|");
}

function setImportantStyles(element: HTMLElement, properties: Readonly<Record<string, string>>): void {
  for (const [property, value] of Object.entries(properties)) {
    element.style.setProperty(property, value, "important");
  }
}

function matchContentSignature(unit: CaptionMatchUnit, match: TextMatch): string {
  return JSON.stringify([
    unit.trackId, unit.contentLanguage, unit.rawText,
    match.start,
    match.end,
    match.text
  ]);
}

function captionDisplayText(value: string): string {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function interactionMatchesForUnit(
  unit: CaptionMatchUnit,
  highlightedMatches: readonly TextMatch[]
): readonly {
  readonly match: TextMatch;
  readonly highlighted: boolean;
  readonly interactive: boolean;
}[] {
  const interactions = highlightedMatches.map((match) => ({
    match,
    highlighted: true,
    interactive: true
  }));
  for (const token of tokenizeWithSpans(unit.rawText)) {
    const overlappingHighlight = highlightedMatches.find(
      (match) => token.start < match.end && token.end > match.start
    );
    const replacesToken = Boolean(
      overlappingHighlight &&
      overlappingHighlight.start === token.start &&
      overlappingHighlight.end === token.end
    );
    if (replacesToken) {
      continue;
    }
    const canonical = normalizeSurface(token.text);
    if (!canonical) {
      continue;
    }
    interactions.push({
      highlighted: false,
      // Keep covered phrase tokens registered so an open multi-token selection
      // remains valid while the new phrase matcher replaces its visible target.
      interactive: !overlappingHighlight,
      match: Object.freeze({
        start: token.start,
        end: token.end,
        text: token.text,
        lowerText: canonical,
        wordId: `caption-token:${canonical}`,
        canonical,
        kind: "word"
      })
    });
  }
  return Object.freeze(
    interactions.sort(
      (left, right) => left.match.start - right.match.start || right.match.end - left.match.end
    )
  );
}

function stableOpaqueId(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

function matchFitsUnit(unit: CaptionMatchUnit, match: TextMatch): boolean {
  return (
    match.start >= 0 &&
    match.end <= unit.rawText.length &&
    match.end > match.start &&
    unit.rawText.slice(match.start, match.end) === match.text
  );
}

export interface SegmentCoordinatorOptions {
  readonly session: SourceSessionToken;
  readonly core: CoreHighlighterApi;
  readonly renderer: CaptionOverlayRenderer;
  readonly onHealth?: (health: Extract<TextSourceDelta, { readonly type: "health" }>["health"]) => void;
  readonly onFrame?: (frame: CaptionFrameSnapshot | null, result?: RendererUpdateResult) => void;
  readonly onInvalidate?: (reason: string) => void;
  readonly onMatcherPolicyChange?: (frame: CaptionFrameSnapshot) => void;
  readonly getActiveInteractionId?: () => string | null;
}

export class SegmentCoordinatorImpl implements SegmentCoordinator {
  private matcher: MatcherSnapshot | null = null;
  private frame: CaptionFrameSnapshot | null = null;
  private handles: readonly LookupTargetHandle[] = [];
  private activeMatches: readonly UnitMatches[] = [];
  private lastSequence = 0;
  private surfaceAvailable = true;
  private pendingFrame: CaptionFrameSnapshot | null = null;
  private disposed = false;

  constructor(private readonly options: SegmentCoordinatorOptions) {}

  get activeFrame(): CaptionFrameSnapshot | null {
    return this.frame;
  }

  get lastAcceptedSequence(): number {
    return this.lastSequence;
  }

  setMatcher(snapshot: MatcherSnapshot): void {
    if (this.disposed || (this.matcher && snapshot.matcherGeneration <= this.matcher.matcherGeneration)) {
      return;
    }
    this.matcher = snapshot;
    if (this.frame) {
      const nextMatches = this.computeMatches(this.frame);
      if (unitMatchSetsEqual(this.activeMatches, nextMatches)) {
        this.options.onMatcherPolicyChange?.(this.frame);
        return;
      }
      const activeInteractionId = this.options.getActiveInteractionId?.() ?? null;
      const result = this.render(this.frame, "matcher-update", nextMatches);
      if (activeInteractionId && result.removedInteractionIds?.includes(activeInteractionId)) {
        this.options.onInvalidate?.("active-matcher-target-removed");
      }
    }
  }

  accept(delta: TextSourceDelta): void {
    if (
      this.disposed ||
      delta.session.sourceSessionId !== this.options.session.sourceSessionId ||
      delta.session.sourceGeneration !== this.options.session.sourceGeneration ||
      delta.sequence <= this.lastSequence
    ) {
      return;
    }
    this.lastSequence = delta.sequence;
    switch (delta.type) {
      case "health":
        this.options.onHealth?.(delta.health);
        return;
      case "reset":
        this.clear(delta.reason);
        return;
      case "remove":
        if (
          (this.frame?.segmentId === delta.segmentId && this.frame.revision <= delta.lastRevision) ||
          (this.pendingFrame?.segmentId === delta.segmentId && this.pendingFrame.revision <= delta.lastRevision)
        ) {
          this.clear(delta.reason);
        }
        return;
      case "upsert":
        this.acceptFrame(delta.frame);
    }
  }

  getActiveHandle(interactionId: string): LookupTargetHandle | null {
    return this.handles.find((handle) => handle.token.interactionId === interactionId && handle.isValid()) ?? null;
  }

  invalidateSurface(reason: string): void {
    if (this.disposed || !this.surfaceAvailable) {
      return;
    }
    this.surfaceAvailable = false;
    this.pendingFrame = this.frame;
    this.options.renderer.clear(reason);
    this.frame = null;
    this.handles = [];
    this.options.onInvalidate?.(reason);
    this.options.onFrame?.(null);
  }

  restoreSurface(): void {
    if (this.disposed || this.surfaceAvailable) {
      return;
    }
    this.surfaceAvailable = true;
    const frame = this.pendingFrame;
    this.pendingFrame = null;
    if (frame) {
      this.frame = frame;
      this.render(frame, "surface-restored");
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clear("coordinator-disposed");
    this.options.renderer.dispose();
  }

  private acceptFrame(frame: CaptionFrameSnapshot): void {
    if (!this.surfaceAvailable) {
      this.pendingFrame = frame;
      return;
    }
    const previous = this.frame;
    if (
      previous &&
      previous.segmentId === frame.segmentId &&
      previous.revision === frame.revision &&
      previous.surfaceEpoch !== frame.surfaceEpoch
    ) {
      const rebound = this.options.renderer.rebind(frame);
      if (rebound.rebound) {
        this.frame = frame;
        this.handles = rebound.handles;
        this.options.onFrame?.(frame, {
          handles: rebound.handles,
          visualRectCount: 0,
          hitboxCount: rebound.handles.reduce((count, handle) => count + handle.hitboxElements.length, 0)
        });
        return;
      }
      this.options.onInvalidate?.(`rebind-${rebound.reason}`);
    } else if (
      previous &&
      previous.segmentId === frame.segmentId &&
      previous.revision === frame.revision &&
      previous.surfaceEpoch === frame.surfaceEpoch
    ) {
      if (!this.options.renderer.resumeSurface("same-surface-reconcile")) {
        this.frame = frame;
        this.render(frame, "same-surface-reconcile");
      } else {
        this.options.onFrame?.(frame);
      }
      return;
    } else if (previous) {
      this.options.onInvalidate?.("caption-revision-changed");
    }
    this.frame = frame;
    this.render(frame, "frame-upsert");
  }

  private render(
    frame: CaptionFrameSnapshot,
    reason: string,
    computedMatches?: readonly UnitMatches[]
  ): RendererUpdateResult {
    if (!this.matcher) {
      this.options.renderer.clear(`${reason}-without-matcher`);
      this.handles = [];
      this.activeMatches = [];
      const result = { handles: [], visualRectCount: 0, hitboxCount: 0 };
      this.options.onFrame?.(frame, result);
      return result;
    }
    const matches = computedMatches ?? this.computeMatches(frame);
    const result = this.options.renderer.update(frame, matches);
    this.handles = result.handles;
    this.activeMatches = matches;
    this.options.onFrame?.(frame, result);
    return result;
  }

  private clear(reason: string): void {
    this.options.renderer.clear(reason);
    this.frame = null;
    this.pendingFrame = null;
    this.handles = [];
    this.activeMatches = [];
    this.options.onInvalidate?.(reason);
    this.options.onFrame?.(null);
  }

  private computeMatches(frame: CaptionFrameSnapshot): readonly UnitMatches[] {
    if (!this.matcher) {
      return [];
    }
    return Object.freeze(
      frame.matchUnits.map((unit) =>
        Object.freeze({
          unitId: unit.snapshotUnitId,
          matches: Object.freeze(
            resolveLanguageContext({ contentLanguage: unit.contentLanguage }).learningLanguage
              ? this.options.core.findTextMatches(unit.rawText, this.matcher!.matcher)
                  .map((match) => Object.freeze({ ...match }))
              : []
          )
        })
      )
    );
  }
}

function unitMatchSetsEqual(a: readonly UnitMatches[], b: readonly UnitMatches[]): boolean {
  return (
    a.length === b.length &&
    a.every((unit, unitIndex) => {
      const other = b[unitIndex];
      return (
        unit.unitId === other.unitId &&
        unit.matches.length === other.matches.length &&
        unit.matches.every((match, matchIndex) => {
          const candidate = other.matches[matchIndex];
          return (
            match.start === candidate.start &&
            match.end === candidate.end &&
            match.text === candidate.text &&
            match.wordId === candidate.wordId &&
            match.canonical === candidate.canonical &&
            match.kind === candidate.kind
          );
        })
      );
    })
  );
}

export interface CaptionGeometrySchedulerOptions {
  readonly frames: AnimationFrameClock;
  readonly now?: () => number;
  readonly measure: () => GeometrySnapshot;
  readonly isPlaying?: () => boolean;
  readonly maximumTrackingHz?: number;
  readonly onMeasure?: (
    snapshot: GeometrySnapshot,
    durationMs: number,
    reasons: readonly string[]
  ) => void;
}

export class CaptionGeometryScheduler implements GeometryController {
  private frameHandle: number | null = null;
  private readonly reasons = new Set<string>();
  private tracking = false;
  private settlingPaused = false;
  private disposed = false;
  private lastMeasuredAt = Number.NEGATIVE_INFINITY;
  private previousKey = "";
  private stablePausedMeasurements = 0;
  private maxPendingRaf = 0;

  constructor(private readonly options: CaptionGeometrySchedulerOptions) {}

  get pendingRafCount(): number {
    return this.frameHandle === null ? 0 : 1;
  }

  get maxPendingRafCount(): number {
    return this.maxPendingRaf;
  }

  get trackingActive(): boolean {
    return (this.tracking || this.settlingPaused) && !this.disposed;
  }

  invalidate(reason: string): void {
    if (this.disposed) {
      return;
    }
    this.reasons.add(reason);
    if (!(this.options.isPlaying?.() ?? this.tracking)) {
      this.stablePausedMeasurements = 0;
      this.settlingPaused = true;
    }
    this.schedule();
  }

  setTracking(active: boolean): void {
    if (this.disposed || this.tracking === active) {
      return;
    }
    this.tracking = active;
    this.stablePausedMeasurements = 0;
    this.settlingPaused = !active;
    this.schedule();
  }

  measureNow(): GeometrySnapshot {
    if (this.disposed) {
      return { valid: false, measuredAt: this.now(), rectCount: 0, positionSignature: "" };
    }
    const reasons = Object.freeze(Array.from(this.reasons));
    this.reasons.clear();
    const startedAt = this.now();
    const snapshot = this.options.measure();
    const durationMs = Math.max(0, this.now() - startedAt);
    this.lastMeasuredAt = snapshot.measuredAt;
    const key = `${snapshot.valid}:${snapshot.rectCount}:${snapshot.positionSignature}`;
    if (!(this.options.isPlaying?.() ?? this.tracking) && key === this.previousKey) {
      this.stablePausedMeasurements += 1;
    } else {
      this.stablePausedMeasurements = 0;
    }
    this.previousKey = key;
    this.options.onMeasure?.(snapshot, durationMs, reasons);
    return snapshot;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.settlingPaused = false;
    if (this.frameHandle !== null) {
      this.options.frames.cancel(this.frameHandle);
      this.frameHandle = null;
    }
    this.reasons.clear();
  }

  private schedule(): void {
    if (this.disposed || this.frameHandle !== null) {
      return;
    }
    this.frameHandle = this.options.frames.request(() => {
      this.frameHandle = null;
      if (this.disposed) {
        return;
      }
      const interval = 1000 / (this.options.maximumTrackingHz ?? 30);
      const due = this.now() - this.lastMeasuredAt >= interval;
      const dirty = this.reasons.size > 0;
      const playing = this.options.isPlaying?.() ?? this.tracking;
      if (!playing) {
        this.settlingPaused = true;
      }
      if ((dirty && !this.tracking) || due) {
        this.measureNow();
      }
      if (this.tracking && playing) {
        this.schedule();
      } else if (this.settlingPaused && this.stablePausedMeasurements < 2) {
        this.schedule();
      } else {
        this.settlingPaused = false;
      }
    });
    this.maxPendingRaf = Math.max(this.maxPendingRaf, this.pendingRafCount);
  }

  private now(): number {
    return this.options.now?.() ?? performance.now();
  }
}

export function createRangeCaptionOverlayRenderer(
  options: RangeCaptionOverlayRendererOptions
): CaptionOverlayRenderer {
  return new RangeCaptionOverlayRenderer(options);
}

export function createSegmentCoordinator(options: SegmentCoordinatorOptions): SegmentCoordinatorImpl {
  return new SegmentCoordinatorImpl(options);
}
