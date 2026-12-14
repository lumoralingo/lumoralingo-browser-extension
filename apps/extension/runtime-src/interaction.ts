import type { HighlightMatcher, TextMatch, VocabularyMatch } from "../../../packages/core-highlighter/src/index.js";
import {
  type CaptionHandleBinding,
  type CoreHighlighterApi,
  type ElementLookupTargetHandle,
  type InteractionOrigin,
  type InteractionTargetRegistry,
  type LearningStateSnapshot,
  type LookupEnvelope,
  type LookupToken,
  type LookupTargetHandle,
  type MatcherSnapshot,
  type TargetToken,
  type WordActionPolicy
} from "../../../packages/text-source-adapters/src/index.js";

class ImmutableMap<K, V> extends Map<K, V> {
  constructor(entries: Iterable<readonly [K, V]>) {
    super();
    for (const [key, value] of entries) {
      Map.prototype.set.call(this, key, value);
    }
  }

  override set(_key: K, _value: V): this {
    throw new TypeError("Published matcher maps are immutable");
  }

  override delete(_key: K): boolean {
    throw new TypeError("Published matcher maps are immutable");
  }

  override clear(): void {
    throw new TypeError("Published matcher maps are immutable");
  }
}

class ImmutableSet<T> extends Set<T> {
  constructor(values: Iterable<T>) {
    super();
    for (const value of values) {
      Set.prototype.add.call(this, value);
    }
  }

  override add(_value: T): this {
    throw new TypeError("Published learning-state sets are immutable");
  }

  override delete(_value: T): boolean {
    throw new TypeError("Published learning-state sets are immutable");
  }

  override clear(): void {
    throw new TypeError("Published learning-state sets are immutable");
  }
}

function immutableVocabularyMap(source: Map<string, VocabularyMatch>): Map<string, VocabularyMatch> {
  return new ImmutableMap(
    Array.from(source, ([key, value]) => [key, Object.freeze({ ...value })] as const)
  );
}

export function immutableMatcher(matcher: HighlightMatcher): HighlightMatcher {
  return Object.freeze({
    words: immutableVocabularyMap(matcher.words),
    phrases: immutableVocabularyMap(matcher.phrases)
  });
}

function immutableLearningState(state: LearningStateSnapshot): LearningStateSnapshot {
  const mastered = new ImmutableSet(state.masteredCanonicals);
  return Object.freeze({
    wordbookSource: state.wordbookSource,
    masteredCanonicals: mastered,
    policyFor: (canonical: string, origin: InteractionOrigin) =>
      Object.freeze({ ...state.policyFor(canonical, origin) })
  });
}

export interface MatcherRequestToken {
  readonly requestEpoch: number;
  readonly configGeneration: number;
  readonly opaqueWordbookKey: string;
}

export class ImmutableMatcherController {
  private snapshot: MatcherSnapshot | null = null;
  private requestEpoch = 0;
  private activeRequest: MatcherRequestToken | null = null;
  private readonly listeners = new Set<(snapshot: MatcherSnapshot) => void>();

  constructor(private readonly core: CoreHighlighterApi) {}

  get current(): MatcherSnapshot | null {
    return this.snapshot;
  }

  beginRequest(configGeneration: number, opaqueWordbookKey: string): MatcherRequestToken {
    const token = Object.freeze({
      requestEpoch: ++this.requestEpoch,
      configGeneration,
      opaqueWordbookKey
    });
    this.activeRequest = token;
    return token;
  }

  invalidateRequests(): void {
    this.requestEpoch += 1;
    this.activeRequest = null;
  }

  acceptRequest(token: MatcherRequestToken, snapshot: MatcherSnapshot): boolean {
    const active = this.activeRequest;
    if (
      !active ||
      active.requestEpoch !== token.requestEpoch ||
      active.configGeneration !== token.configGeneration ||
      active.opaqueWordbookKey !== token.opaqueWordbookKey ||
      snapshot.opaqueWordbookKey !== token.opaqueWordbookKey
    ) {
      return false;
    }
    this.activeRequest = null;
    return this.setMatcher(snapshot);
  }

  setMatcher(next: MatcherSnapshot): boolean {
    if (this.snapshot && next.matcherGeneration <= this.snapshot.matcherGeneration) {
      return false;
    }
    const published: MatcherSnapshot = Object.freeze({
      matcherGeneration: next.matcherGeneration,
      wordbookRevision: next.wordbookRevision,
      opaqueWordbookKey: next.opaqueWordbookKey,
      matcher: immutableMatcher(next.matcher),
      learningState: immutableLearningState(next.learningState)
    });
    this.snapshot = published;
    for (const listener of this.listeners) {
      listener(published);
    }
    return true;
  }

  match(text: string, options: { readonly onlyCanonical?: string | null } = {}): readonly TextMatch[] {
    if (!this.snapshot) {
      return [];
    }
    return this.core.findTextMatches(text, this.snapshot.matcher, options);
  }

  subscribe(listener: (snapshot: MatcherSnapshot) => void): () => void {
    this.listeners.add(listener);
    if (this.snapshot) {
      listener(this.snapshot);
    }
    return () => this.listeners.delete(listener);
  }
}

export function captionActionPolicy(base: WordActionPolicy): WordActionPolicy {
  return Object.freeze({
    allowLookup: true,
    allowMarkKnown: base.allowMarkKnown,
    allowMarkLearning: base.allowMarkLearning,
    allowAddLearning: base.allowAddLearning,
    allowCaptionContextForLearning: base.allowCaptionContextForLearning
  });
}

export function policyForInteractionOrigin(base: WordActionPolicy, origin: InteractionOrigin): WordActionPolicy {
  if (origin === "youtube-caption" || origin === "reserved-player-selection") {
    return captionActionPolicy(base);
  }
  return Object.freeze({ ...base });
}

export type WordAction = "lookup" | "mark-known" | "mark-learning" | "add-learning";

export function allowsWordAction(policy: WordActionPolicy, action: WordAction): boolean {
  switch (action) {
    case "lookup":
      return policy.allowLookup;
    case "mark-known":
      return policy.allowMarkKnown;
    case "mark-learning":
      return policy.allowMarkLearning;
    case "add-learning":
      return policy.allowAddLearning;
  }
}

export function targetTokensEqual(a: TargetToken, b: TargetToken): boolean {
  if (a.source !== b.source || a.interactionId !== b.interactionId || a.matchId !== b.matchId) {
    return false;
  }
  if (a.source === "youtube-caption" && b.source === "youtube-caption") {
    return (
      a.sourceSessionId === b.sourceSessionId &&
      a.sourceGeneration === b.sourceGeneration &&
      a.segmentId === b.segmentId &&
      a.segmentRevision === b.segmentRevision
    );
  }
  if (a.source === "reserved-player-selection" && b.source === "reserved-player-selection") {
    return a.playerGeneration === b.playerGeneration && a.selectionSurfaceEpoch === b.selectionSurfaceEpoch;
  }
  if (a.source === "youtube-caption-operation" && b.source === "youtube-caption-operation") {
    return a.operationId === b.operationId && a.mediaKeyHash === b.mediaKeyHash;
  }
  return true;
}

export function lookupTokensEqual(a: LookupToken, b: LookupToken): boolean {
  return a.popupGeneration === b.popupGeneration && targetTokensEqual(a.target, b.target);
}

export interface ActiveLookupIdentity {
  readonly transportRequestId: string;
  readonly lookupToken: LookupToken;
}

export function isCurrentLookupEnvelope(
  envelope: LookupEnvelope,
  active: ActiveLookupIdentity | null,
  registry: InteractionTargetRegistryImpl
): boolean {
  if (
    !active ||
    envelope.transportRequestId !== active.transportRequestId ||
    !lookupTokensEqual(envelope.lookupToken, active.lookupToken)
  ) {
    return false;
  }
  const handle = registry.get(envelope.lookupToken.target.interactionId);
  return Boolean(handle && targetTokensEqual(handle.token, envelope.lookupToken.target));
}

interface RegistryRecord {
  readonly handle: LookupTargetHandle;
  bindingGeneration: number;
  elements: readonly HTMLElement[];
}

interface ReplaceableCaptionHandle extends ElementLookupTargetHandle {
  replaceBinding(binding: CaptionHandleBinding): boolean;
}

function interactionIdFor(handle: LookupTargetHandle): string {
  return handle.token.interactionId;
}

function targetElements(handle: LookupTargetHandle): readonly HTMLElement[] {
  return handle.targetKind === "element"
    ? Array.from(new Set([handle.primaryElement, ...handle.hitboxElements]))
    : [];
}

function asEventTarget(value: unknown): EventTarget | null {
  return value !== null && (typeof value === "object" || typeof value === "function")
    ? (value as EventTarget)
    : null;
}

export class InteractionTargetRegistryImpl implements InteractionTargetRegistry {
  private readonly records = new Map<string, RegistryRecord>();
  private readonly elementIds = new WeakMap<EventTarget, string>();
  private readonly uiRoots = new Map<EventTarget, number>();
  private readonly generations = new Map<string, number>();

  get trackedGenerationCount(): number {
    return this.generations.size;
  }

  register(handle: LookupTargetHandle): () => void {
    const interactionId = interactionIdFor(handle);
    const existing = this.records.get(interactionId);
    if (existing && existing.handle !== handle) {
      this.invalidate(interactionId, "replaced-registration");
    }
    const generation = (this.generations.get(interactionId) ?? 0) + 1;
    this.generations.set(interactionId, generation);
    const elements = targetElements(handle);
    const record: RegistryRecord = { handle, bindingGeneration: generation, elements };
    this.records.set(interactionId, record);
    this.bindElements(interactionId, elements);
    let unregistered = false;
    return () => {
      if (unregistered) {
        return;
      }
      unregistered = true;
      const current = this.records.get(interactionId);
      if (current !== record || current.bindingGeneration !== generation) {
        return;
      }
      this.removeRecord(interactionId, current, "unregistered");
    };
  }

  replaceBinding(
    interactionId: string,
    expectedBindingGeneration: number,
    binding: CaptionHandleBinding
  ): { readonly replaced: true; readonly bindingGeneration: number } | { readonly replaced: false } {
    const record = this.records.get(interactionId);
    if (!record || record.bindingGeneration !== expectedBindingGeneration || record.handle.targetKind !== "element") {
      return { replaced: false };
    }
    const replaceable = record.handle as Partial<ReplaceableCaptionHandle>;
    if (typeof replaceable.replaceBinding !== "function" || !replaceable.replaceBinding(binding)) {
      return { replaced: false };
    }
    this.unbindElements(interactionId, record.elements);
    const elements = targetElements(record.handle);
    const bindingGeneration = expectedBindingGeneration + 1;
    record.elements = elements;
    record.bindingGeneration = bindingGeneration;
    this.generations.set(interactionId, bindingGeneration);
    this.bindElements(interactionId, elements);
    return { replaced: true, bindingGeneration };
  }

  getBindingGeneration(interactionId: string): number | null {
    return this.records.get(interactionId)?.bindingGeneration ?? null;
  }

  resolvePath(path: readonly EventTarget[]): LookupTargetHandle | null {
    for (const item of path) {
      const interactionId = this.elementIds.get(item) ?? this.attributeInteractionId(item);
      if (!interactionId) {
        continue;
      }
      const record = this.records.get(interactionId);
      if (record && record.elements.some((element) => element === item) && record.handle.isValid()) {
        return record.handle;
      }
    }
    return null;
  }

  resolveRelatedTarget(target: EventTarget | null): LookupTargetHandle | "ui" | null {
    let current = target;
    while (current) {
      if (this.uiRoots.has(current)) {
        return "ui";
      }
      const resolved = this.resolvePath([current]);
      if (resolved) {
        return resolved;
      }
      current = asEventTarget((current as { parentNode?: unknown }).parentNode);
    }
    return null;
  }

  isUiPath(path: readonly EventTarget[]): boolean {
    return path.some((item) => this.uiRoots.has(item));
  }

  registerUiElement(root: EventTarget): () => void {
    this.uiRoots.set(root, (this.uiRoots.get(root) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const count = this.uiRoots.get(root) ?? 0;
      if (count <= 1) {
        this.uiRoots.delete(root);
      } else {
        this.uiRoots.set(root, count - 1);
      }
    };
  }

  invalidate(interactionId: string, reason: string): void {
    const record = this.records.get(interactionId);
    if (record) {
      this.removeRecord(interactionId, record, reason);
    }
  }

  get(interactionId: string): LookupTargetHandle | null {
    const handle = this.records.get(interactionId)?.handle ?? null;
    return handle?.isValid() ? handle : null;
  }

  clear(reason = "registry-cleared"): void {
    for (const interactionId of Array.from(this.records.keys())) {
      this.invalidate(interactionId, reason);
    }
    this.uiRoots.clear();
  }

  private bindElements(interactionId: string, elements: readonly HTMLElement[]): void {
    for (const element of elements) {
      this.elementIds.set(element, interactionId);
      try {
        element.setAttribute("data-owh-interaction-id", interactionId);
      } catch {
        // WeakMap lookup remains available for minimal DOM implementations.
      }
    }
  }

  private unbindElements(interactionId: string, elements: readonly HTMLElement[]): void {
    for (const element of elements) {
      if (this.elementIds.get(element) === interactionId) {
        this.elementIds.delete(element);
      }
      try {
        if (element.getAttribute("data-owh-interaction-id") === interactionId) {
          element.removeAttribute("data-owh-interaction-id");
        }
      } catch {
        // The element may already be detached or supplied by a structural test double.
      }
    }
  }

  private attributeInteractionId(item: EventTarget): string | null {
    try {
      return (item as Element).getAttribute?.("data-owh-interaction-id") ?? null;
    } catch {
      return null;
    }
  }

  private removeRecord(interactionId: string, record: RegistryRecord, reason: string): void {
    if (this.records.get(interactionId) !== record) {
      return;
    }
    this.records.delete(interactionId);
    this.generations.delete(interactionId);
    this.unbindElements(interactionId, record.elements);
    record.handle.dispose(reason);
  }
}

export interface CaptionLookupTargetHandleOptions {
  readonly languageContext?: { contentLanguage: string; learningLanguage: string | null; contentRevision?: string };
  readonly token: Extract<TargetToken, { readonly source: "youtube-caption" }>;
  readonly wordId: string;
  readonly canonical: string;
  readonly matchedText: string;
  readonly matchKind: "word" | "phrase";
  readonly contextText: string;
  readonly binding: CaptionHandleBinding;
  readonly getActionPolicy: (canonical: string) => WordActionPolicy;
  readonly isCurrent: () => boolean;
  readonly onDispose?: (reason: string) => void;
}

export class CaptionLookupTargetHandle implements ElementLookupTargetHandle {
  readonly targetKind = "element" as const;
  readonly token: Extract<TargetToken, { readonly source: "youtube-caption" }>;
  wordId: string;
  canonical: string;
  matchedText: string;
  matchKind: "word" | "phrase";
  contextText: string;
  private binding: CaptionHandleBinding;
  private disposed = false;

  constructor(private readonly options: CaptionLookupTargetHandleOptions) {
    this.token = Object.freeze({ ...options.token });
    this.wordId = options.wordId;
    this.canonical = options.canonical;
    this.matchedText = options.matchedText;
    this.matchKind = options.matchKind;
    this.contextText = options.contextText;
    this.binding = options.binding;
  }

  get languageContext() { return this.options.languageContext; }

  get anchor() {
    return this.binding.anchor;
  }

  get primaryElement(): HTMLElement {
    return this.binding.primaryElement;
  }

  get hitboxElements(): readonly HTMLElement[] {
    return this.binding.hitboxElements;
  }

  get highlightRanges(): readonly Range[] {
    const anchor = this.binding.anchor as typeof this.binding.anchor & {
      getHighlightRanges?: () => readonly Range[];
    };
    return anchor.getHighlightRanges?.() ?? [];
  }

  getActionPolicy(): WordActionPolicy {
    return captionActionPolicy(this.options.getActionPolicy(this.canonical));
  }

  updateMatchMetadata(match: TextMatch, contextText: string, matchedText = match.text): void {
    this.wordId = match.wordId;
    this.canonical = match.canonical;
    this.matchedText = matchedText;
    this.matchKind = match.kind;
    this.contextText = contextText;
    this.binding = { ...this.binding, match };
  }

  isValid(): boolean {
    return (
      !this.disposed &&
      this.options.isCurrent() &&
      this.binding.primaryElement.isConnected &&
      this.binding.frame.surface.playerRoot.isConnected &&
      this.binding.frame.surface.captionRoots.every((root) => root.isConnected)
    );
  }

  replaceBinding(binding: CaptionHandleBinding): boolean {
    if (this.disposed || !this.options.isCurrent() || !binding.primaryElement.isConnected) {
      return false;
    }
    this.binding = binding;
    return true;
  }

  dispose(reason: string): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const element of this.binding.hitboxElements) {
      try {
        element.style.setProperty("pointer-events", "none", "important");
        element.tabIndex = -1;
      } catch {
        // Disposal remains idempotent when a host removed the element first.
      }
    }
    this.options.onDispose?.(reason);
  }
}

export function validateTargetAction(
  registry: InteractionTargetRegistryImpl,
  token: TargetToken,
  action: WordAction
): LookupTargetHandle | null {
  const handle = registry.get(token.interactionId);
  if (!handle || !targetTokensEqual(handle.token, token) || !allowsWordAction(handle.getActionPolicy(), action)) {
    return null;
  }
  return handle;
}
