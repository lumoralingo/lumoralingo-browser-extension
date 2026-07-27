import type { Frame, Page } from "@playwright/test";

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

export interface LookupTimelineEvent {
  sequence: number;
  performanceNow: number;
  buildId: string;
  extensionVersion: string;
  contentScriptInstanceId: string;
  event: string;
  reasonCode: string | null;
  invalidationClass: string | null;
  attemptId: string | null;
  operationId: string | null;
  requestId: string | null;
  viewId: string | null;
  selectionId: string | null;
  buttonId: string | null;
  pointerId: number | null;
  pointerType: string | null;
  button: number | null;
  isPrimary: boolean | null;
  isTrusted: boolean | null;
  movementDistance: number | null;
  insideFrozenRect: boolean | null;
  snapshotAvailable: boolean | null;
  targetConnected: boolean | null;
  operationMediaKeyHash: string | null;
  currentMediaKeyHash: string | null;
  pageGeneration: number | null;
  playerGeneration: number | null;
  videoGeneration: number | null;
  mediaEpoch: number | null;
  sourceGeneration: number | null;
  portalId: string | null;
  portalConnected: boolean | null;
  popupConnected: boolean | null;
  toolbarConnected: boolean | null;
  intentState: string | null;
  requestState: string | null;
  viewState: string | null;
  visualState: string | null;
  playbackIntentState: string | null;
  playbackState: string | null;
  playbackOwned: boolean | null;
  holdReasons: string[];
  videoPaused: boolean | null;
}

export interface YouTubeCaptionDiagnostics {
  activation: {
    activationKind: "none" | "live" | "synthetic-test";
    routeEligible: boolean;
    syntheticBoundaryEligible: boolean;
    siteEnabled: boolean;
    featureEnabled: boolean;
    effectiveSourceDesired: boolean;
    reason: string;
  };
  source: {
    adapterId: "youtube-captions" | null;
    rendererId: "range-overlay" | null;
    health: CaptionSourceHealth;
    sourceSessionId: string | null;
  };
  sessions: {
    pageGeneration: number;
    videoGeneration: number;
    mediaEpoch: number;
    sourceGeneration: number;
    lastAcceptedSequence: number;
  };
  guard: {
    boundaryState: "not-applicable" | "pending" | "reserved";
    playerReserved: boolean;
    claimedRootCount: number;
  };
  frame: {
    segmentId: string | null;
    revision: number | null;
    surfaceEpoch: number | null;
    matchUnitCount: number;
    textLength: number;
  };
  overlay: {
    logicalHandleCount: number;
    visualRectCount: number;
    hitboxCount: number;
  };
  playback: {
    leaseState: string;
    owned: boolean;
    holdReasons: string[];
    overrideReason: string | null;
  };
  activity: {
    trackingEnabled: boolean;
    signedIn: boolean;
    sessionVersionPresent: boolean;
    started: boolean;
    routeEligible: boolean;
    lifecycleSuspended: boolean;
    scopeEligible: boolean;
    playerBound: boolean;
    videoBound: boolean;
    observedPlaying: boolean;
    adShowing: boolean;
    countable: boolean;
    pendingMilliseconds: number;
    generation: number;
    dispatchAttemptCount: number;
    uploadSuccessCount: number;
    uploadRejectedCount: number;
    lastUploadResult: "idle" | "attempt" | "success" | "rejected" | "transport-error";
    lastRejectionReason: string | null;
    lastActiveSecondsDelta: number | null;
  };
  lookupTimeline: {
    schemaVersion: number;
    buildId: string;
    extensionVersion: string;
    contentScriptInstanceId: string;
    lastSequence: number;
    events: LookupTimelineEvent[];
    lastLookupIncident: {
      reasonCode: string;
      frozenAtSequence: number;
      attemptId: string | null;
      operationId: string | null;
      requestId: string | null;
      events: LookupTimelineEvent[];
    } | null;
  };
  resources: {
    sessionObservers: number;
    sessionListeners: number;
    pendingRaf: number;
    geometryLoopActive: boolean;
  };
  counters: {
    reconcileCount: number;
    reservedPlayerPruneCount: number;
    reservedPlayerLegacyTextNodesVisited: number;
    reservedPlayerLegacyWrapCount: number;
    staleLookupMessagesDropped: number;
  };
  metrics: {
    reconcileSampleCount: number;
    reconcileP50Ms: number;
    reconcileP95Ms: number;
    geometrySampleCount: number;
    geometryMeasureP95Ms: number;
    pauseIntentSampleCount: number;
    pauseIntentP95Ms: number;
    pauseEventSampleCount: number;
    pauseEventLatencyP95Ms: number;
    resumeSampleCount: number;
    resumeLatencyP95Ms: number;
    maxLogicalHandles: number;
    maxHitboxes: number;
    maxPendingRafPerScheduler: number;
    nativeCaptionDomInvariantPassed: boolean;
    disposedSessionCount: number;
  };
  teardown: {
    lastDisposedSessionResidue: {
      observers: number;
      listeners: number;
      timers: number;
      raf: number;
      overlayNodes: number;
      activeLease: number;
    };
  };
}

export interface Diagnostics {
  revision: string | null;
  caseId: string | null;
  expected: unknown[];
  actualHighlights: unknown[];
  correctness: {
    expected: number;
    actual: number;
    missing: unknown[];
    falsePositive: unknown[];
    wrongContainer: unknown[];
    duplicateWrap: unknown[];
  };
  timing: {
    wordbookFetchMs: number;
    vocabBuildMs: number;
    initialScanMs: number;
    wrapMs: number;
    mutationScanP95Ms: number;
    hoverLookupP95Ms: number;
    popupRenderP95Ms: number;
    totalMs: number;
  };
  workload: {
    textNodesVisited: number;
    charactersScanned: number;
    matches: number;
    domNodesInserted: number;
    mutationBatches: number;
  };
  youtubeCaptions: YouTubeCaptionDiagnostics;
  errors: unknown[];
}

export async function readDiagnostics(page: Page | Frame): Promise<Diagnostics> {
  const locator = page.locator("#__owh_diagnostics__");
  await locator.waitFor({ state: "attached", timeout: 5000 });
  await page.waitForFunction(() => {
    const node = document.getElementById("__owh_diagnostics__");
    if (!node?.textContent) {
      return false;
    }
    const diagnostics = JSON.parse(node.textContent);
    return diagnostics.revision || diagnostics.errors?.length;
  });

  const raw = await locator.textContent();
  if (!raw) {
    throw new Error("Diagnostics node is empty.");
  }
  return JSON.parse(raw) as Diagnostics;
}

export async function waitForCleanDiagnostics(page: Page | Frame, timeout = 5000): Promise<Diagnostics> {
  await page.waitForFunction(
    () => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      const diagnostics = JSON.parse(node.textContent);
      const correctness = diagnostics.correctness;
      return Boolean(
        diagnostics.revision &&
          diagnostics.errors.length === 0 &&
          correctness.missing.length === 0 &&
          correctness.falsePositive.length === 0 &&
          correctness.wrongContainer.length === 0 &&
          correctness.duplicateWrap.length === 0 &&
          correctness.expected === correctness.actual
      );
    },
    undefined,
    { timeout }
  );

  return readDiagnostics(page);
}

export async function waitForCleanDiagnosticsCount(page: Page | Frame, expectedCount: number, timeout = 5000): Promise<Diagnostics> {
  await page.locator("#__owh_diagnostics__").waitFor({ state: "attached", timeout });
  await page.waitForFunction(
    (count) => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      const diagnostics = JSON.parse(node.textContent);
      const correctness = diagnostics.correctness;
      return Boolean(
        diagnostics.revision &&
          correctness.expected === count &&
          correctness.actual === count &&
          diagnostics.errors.length === 0 &&
          correctness.missing.length === 0 &&
          correctness.falsePositive.length === 0 &&
          correctness.wrongContainer.length === 0 &&
          correctness.duplicateWrap.length === 0
      );
    },
    expectedCount,
    { timeout }
  );

  return readDiagnostics(page);
}

export async function waitForYouTubeCaptionsActive(page: Page | Frame, timeout = 5000): Promise<Diagnostics> {
  await page.waitForFunction(
    () => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      try {
        return JSON.parse(node.textContent).youtubeCaptions?.source?.health === "active";
      } catch {
        return false;
      }
    },
    undefined,
    { timeout }
  );
  return readDiagnostics(page);
}

export async function waitForYouTubeCaptionsDisposed(
  page: Page | Frame,
  timeout = 5000,
  minimumDisposedSessionCount = 1
): Promise<Diagnostics> {
  await page.waitForFunction(
    (minimumCount) => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      try {
        const diagnostics = JSON.parse(node.textContent);
        const youtube = diagnostics.youtubeCaptions;
        const source = youtube?.source;
        const overlay = youtube?.overlay;
        const residue = youtube?.teardown?.lastDisposedSessionResidue;
        return youtube?.metrics?.disposedSessionCount >= minimumCount &&
          source?.adapterId === null &&
          source?.rendererId === null &&
          source?.sourceSessionId === null &&
          overlay?.logicalHandleCount === 0 &&
          overlay?.visualRectCount === 0 &&
          overlay?.hitboxCount === 0 &&
          residue?.observers === 0 &&
          residue?.listeners === 0 &&
          residue?.timers === 0 &&
          residue?.raf === 0 &&
          residue?.overlayNodes === 0 &&
          residue?.activeLease === 0;
      } catch {
        return false;
      }
    },
    minimumDisposedSessionCount,
    { timeout }
  );

  return readDiagnostics(page);
}

export function assertCleanDiagnostics(diagnostics: Diagnostics): void {
  const correctness = diagnostics.correctness;
  const failures = [
    ...diagnostics.errors.map((error) => `error:${JSON.stringify(error)}`),
    ...correctness.missing.map((item) => `missing:${JSON.stringify(item)}`),
    ...correctness.falsePositive.map((item) => `falsePositive:${JSON.stringify(item)}`),
    ...correctness.wrongContainer.map((item) => `wrongContainer:${JSON.stringify(item)}`),
    ...correctness.duplicateWrap.map((item) => `duplicateWrap:${JSON.stringify(item)}`)
  ];

  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }
}
