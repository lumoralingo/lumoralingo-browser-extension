export function createEmptyYouTubeCaptionDiagnostics() {
  return {
    activation: {
      activationKind: "none",
      routeEligible: false,
      syntheticBoundaryEligible: false,
      siteEnabled: false,
      featureEnabled: false,
      effectiveSourceDesired: false,
      reason: "bootstrap"
    },
    source: {
      adapterId: null,
      rendererId: null,
      health: "idle",
      sourceSessionId: null
    },
    sessions: {
      pageGeneration: 1,
      videoGeneration: 0,
      mediaEpoch: 0,
      sourceGeneration: 0,
      lastAcceptedSequence: 0
    },
    guard: {
      boundaryState: "not-applicable",
      playerReserved: false,
      claimedRootCount: 0
    },
    frame: {
      segmentId: null,
      revision: null,
      surfaceEpoch: null,
      matchUnitCount: 0,
      textLength: 0
    },
    overlay: {
      logicalHandleCount: 0,
      visualRectCount: 0,
      hitboxCount: 0
    },
    playback: {
      leaseState: "IDLE",
      owned: false,
      holdReasons: [],
      overrideReason: null
    },
    activity: {
      trackingEnabled: false,
      signedIn: false,
      sessionVersionPresent: false,
      started: false,
      routeEligible: false,
      lifecycleSuspended: false,
      scopeEligible: false,
      playerBound: false,
      videoBound: false,
      observedPlaying: false,
      adShowing: false,
      countable: false,
      pendingMilliseconds: 0,
      generation: 0,
      dispatchAttemptCount: 0,
      uploadSuccessCount: 0,
      uploadRejectedCount: 0,
      lastUploadResult: "idle",
      lastRejectionReason: null,
      lastActiveSecondsDelta: null
    },
    lookupTimeline: {
      schemaVersion: 1,
      buildId: "unknown",
      extensionVersion: "unknown",
      contentScriptInstanceId: "unknown",
      lastSequence: 0,
      events: [],
      lastLookupIncident: null
    },
    resources: {
      sessionObservers: 0,
      sessionListeners: 0,
      pendingRaf: 0,
      geometryLoopActive: false
    },
    counters: {
      reconcileCount: 0,
      reservedPlayerPruneCount: 0,
      reservedPlayerLegacyTextNodesVisited: 0,
      reservedPlayerLegacyWrapCount: 0,
      staleLookupMessagesDropped: 0
    },
    metrics: {
      reconcileSampleCount: 0,
      reconcileP50Ms: 0,
      reconcileP95Ms: 0,
      geometrySampleCount: 0,
      geometryMeasureP95Ms: 0,
      pauseIntentSampleCount: 0,
      pauseIntentP95Ms: 0,
      pauseEventSampleCount: 0,
      pauseEventLatencyP95Ms: 0,
      resumeSampleCount: 0,
      resumeLatencyP95Ms: 0,
      maxLogicalHandles: 0,
      maxHitboxes: 0,
      maxPendingRafPerScheduler: 0,
      nativeCaptionDomInvariantPassed: true,
      disposedSessionCount: 0
    },
    teardown: {
      lastDisposedSessionResidue: {
        observers: 0,
        listeners: 0,
        timers: 0,
        raf: 0,
        overlayNodes: 0,
        activeLease: 0
      }
    }
  };
}

export function isExactTextSourceTestFixture(bridge) {
  if (typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__) {
    try {
      return Boolean(bridge?.activation === "synthetic-test" && bridge.isFixture(document));
    } catch {
      return false;
    }
  }
  return false;
}

export function createRuntimeDiagnostics(options) {
  const {
    diagnostics,
    fallbackFindTextMatches,
    invalidateCaptionInteractions,
    normalize,
    percentile,
    recordLookupTimeline,
    recordRuntimeMetric,
    refreshDiagnostics,
    repositionActiveInteractionUi,
    requestDocumentRescan,
    restoreCaptionHoverContinuation,
    runtimeConfigState,
    scanGuard,
    state,
    textSourceRuntime,
    textSourceTestBridge,
    writeDiagnostics
  } = options;
  const CORE = options.core;
  const DISPOSE_DIAGNOSTICS_POLL_MS = options.disposePollMs;
  const DISPOSE_DIAGNOSTICS_SETTLE_TIMEOUT_MS = options.disposeSettleTimeoutMs;
  const GEOMETRY_DIAGNOSTICS_INTERVAL_MS = options.geometryIntervalMs;
  const HIGHLIGHT_CLASS = options.highlightClass;
  const captionReconcileDurations = [];
  const captionGeometryDurations = [];
  const captionPauseIntentDurations = [];
  const captionPauseEventDurations = [];
  const captionResumeDurations = [];
  let lastPlaybackState = "IDLE";
  let lastPlaybackOwned = false;
  let lastCaptionSessionState = "ELIGIBLE_DISABLED";
  let disposeDiagnosticsTimer = 0;
  let disposeDiagnosticsDeadline = 0;
  let runtimeDiagnosticsSourceGeneration = -1;
  let runtimeDiagnosticsSourceReady = false;
  let lastRuntimeBoundaryState = scanGuard.boundaryState ?? "not-applicable";
  let lastGeometryDiagnosticsSyncAt = 0;
  let lastLookupPlaybackTimelineSignature = "";

  function syncRuntimeDiagnosticsPublicationGeneration() {
    const snapshot = textSourceRuntime?.snapshot ?? null;
    const sourceGeneration = Number(snapshot?.sourceGeneration ?? 0);
    if (sourceGeneration !== runtimeDiagnosticsSourceGeneration) {
      runtimeDiagnosticsSourceGeneration = sourceGeneration;
      runtimeDiagnosticsSourceReady = !snapshot?.effectiveSourceDesired;
    }
    return snapshot;
  }

  function handleRuntimeUiEvent(type, value, detail) {
    const startedAt = performance.now();
    syncRuntimeDiagnosticsPublicationGeneration();
    if (type === "frame" || type === "health") {
      runtimeDiagnosticsSourceReady = true;
    }
    if (type === "portal") {
      state.currentCaptionPortal = value ?? null;
      recordLookupTimeline?.(value ? "portal-mounted" : "portal-detached", {
        reasonCode: detail?.reason ?? null
      });
      document.documentElement.toggleAttribute("data-owh-caption-active", Boolean(state.currentCaptionPortal));
      repositionActiveInteractionUi();
    } else if (type === "frame") {
      state.currentCaptionFrame = value ?? null;
      recordLookupTimeline?.(value ? "caption-frame" : "caption-frame-cleared", {
        reasonCode: detail?.reason ?? null
      });
      if (detail?.handles) {
        state.currentCaptionHandles = Array.from(detail.handles);
      } else if (!value) {
        state.currentCaptionHandles = [];
      }
      if (value) {
        restoreCaptionHoverContinuation();
      }
      state.captionActualHighlights = value
        ? serializeCaptionActualHighlights(value, state.currentCaptionHandles)
        : [];
      const youtube = diagnostics.youtubeCaptions;
      if (detail) {
        youtube.overlay.logicalHandleCount = detail.handles?.length ?? 0;
        youtube.overlay.visualRectCount = Number(detail.visualRectCount ?? 0);
        youtube.overlay.hitboxCount = Number(detail.hitboxCount ?? 0);
        youtube.metrics.maxLogicalHandles = Math.max(
          youtube.metrics.maxLogicalHandles,
          youtube.overlay.logicalHandleCount
        );
        youtube.metrics.maxHitboxes = Math.max(youtube.metrics.maxHitboxes, youtube.overlay.hitboxCount);
      } else if (!value) {
        youtube.overlay.logicalHandleCount = 0;
        youtube.overlay.visualRectCount = 0;
        youtube.overlay.hitboxCount = 0;
      }
      if (value) {
        youtube.source.health = "active";
        youtube.source.adapterId = "youtube-captions";
        youtube.source.rendererId = "range-overlay";
      } else {
        invalidateCaptionInteractions("caption-frame-cleared");
      }
      recordRuntimeMetric(captionReconcileDurations, performance.now() - startedAt);
      refreshDiagnostics();
    } else if (type === "geometry") {
      recordRuntimeGeometrySample(value, detail);
      repositionActiveInteractionUi();
      const now = performance.now();
      if (
        !state.diagnosticsEnabled ||
        now - lastGeometryDiagnosticsSyncAt < GEOMETRY_DIAGNOSTICS_INTERVAL_MS
      ) {
        return;
      }
      lastGeometryDiagnosticsSyncAt = now;
    } else if (type === "boundary") {
      handleRuntimeBoundaryChange(value, detail);
    } else if (type === "invalidate") {
      recordLookupTimeline?.("invalidation", {
        reasonCode: String(value ?? "runtime-invalidated"),
        invalidationClass: detail?.classification ?? null
      });
      invalidateCaptionInteractions(String(value ?? "runtime-invalidated"), detail);
    } else if (type === "health") {
      diagnostics.youtubeCaptions.source.health = value ?? "idle";
    } else if (type === "playback") {
      updatePlaybackDiagnostics(value);
      const timelineSignature = JSON.stringify([
        value?.state ?? null,
        value?.owned === true,
        Array.from(value?.holdReasons ?? []).sort(),
        value?.overrideReason ?? null,
        value?.lastReleaseOutcome ?? null,
        value?.pendingOperation?.type ?? null,
        value?.pendingOperation?.state ?? null
      ]);
      if (timelineSignature !== lastLookupPlaybackTimelineSignature) {
        lastLookupPlaybackTimelineSignature = timelineSignature;
        recordLookupTimeline?.("playback-state", {
          reasonCode: value?.overrideReason ?? value?.lastReleaseOutcome ?? null
        });
      }
    } else if (type === "activity") {
      updateActivityDiagnostics(value);
      options.recordActivitySnapshot?.(value, "state-change");
    } else if (type === "session") {
      updateSessionDiagnostics(String(value ?? "ELIGIBLE_DISABLED"));
      recordLookupTimeline?.("session-state", {
        reasonCode: String(value ?? "ELIGIBLE_DISABLED")
      });
    } else if (type === "error") {
      diagnostics.errors.push({
        phase: "youtube-runtime",
        message: value instanceof Error ? value.message : String(value)
      });
      options.recordError?.("youtube-runtime", value);
    }
    syncYouTubeRuntimeDiagnostics(type);
    writeDiagnostics();
  }

  function recordRuntimeGeometrySample(sample, detail) {
    const durationMs = Number(
      sample?.durationMs ??
      sample?.measureDurationMs ??
      (typeof detail === "number" ? detail : detail?.durationMs) ??
      sample
    );
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      recordRuntimeMetric(captionGeometryDurations, durationMs);
    }
  }

  function handleRuntimeBoundaryChange(value, detail) {
    const previousState = typeof value === "object" && value
      ? value.previousState ?? value.previous ?? lastRuntimeBoundaryState
      : typeof detail === "string"
        ? value
        : lastRuntimeBoundaryState;
    const currentState = typeof value === "object" && value
      ? value.currentState ?? value.current ?? value.state
      : typeof detail === "string"
        ? detail
        : value;
    if (typeof currentState !== "string") {
      return;
    }
    lastRuntimeBoundaryState = currentState;
    if (previousState !== "pending" || currentState !== "reserved" || !document.body) {
      return;
    }
    requestDocumentRescan(document.body);
  }

  function syncYouTubeRuntimeDiagnostics(reason = "reconcile", options = {}) {
    const youtube = diagnostics.youtubeCaptions;
    const snapshot = textSourceRuntime?.snapshot ?? null;
    const synthetic = isSyntheticCaptionFixture();
    const routeEligible = Boolean(snapshot?.routeEligible);
    youtube.activation.activationKind = routeEligible ? "live" : "none";
    if (typeof __OWH_TEST_BUILD__ !== "undefined" && __OWH_TEST_BUILD__ && synthetic) {
      youtube.activation.activationKind = "synthetic-test";
    }
    youtube.activation.routeEligible = routeEligible;
    youtube.activation.syntheticBoundaryEligible = synthetic;
    youtube.activation.siteEnabled = runtimeConfigState.siteEnabled;
    youtube.activation.featureEnabled = runtimeConfigState.youtubeCaptionsEnabled;
    youtube.activation.effectiveSourceDesired = Boolean(snapshot?.effectiveSourceDesired);
    youtube.activation.reason = String(reason);
    updateActivityDiagnostics(snapshot?.activity);
    youtube.sessions.pageGeneration = Number(snapshot?.pageGeneration ?? youtube.sessions.pageGeneration);
    youtube.sessions.videoGeneration = Number(snapshot?.videoGeneration ?? 0);
    youtube.sessions.mediaEpoch = Number(snapshot?.mediaEpoch ?? 0);
    youtube.sessions.sourceGeneration = Number(snapshot?.sourceGeneration ?? 0);
    youtube.sessions.lastAcceptedSequence = Number(snapshot?.lastAcceptedSequence ?? 0);
    const boundaryState = scanGuard.boundaryState ?? "not-applicable";
    if (boundaryState !== lastRuntimeBoundaryState) {
      handleRuntimeBoundaryChange(lastRuntimeBoundaryState, boundaryState);
    }
    youtube.guard.boundaryState = boundaryState;
    youtube.guard.playerReserved = Boolean(snapshot?.playerReserved ?? scanGuard.player);
    youtube.guard.claimedRootCount = Number(snapshot?.claimedRootCount ?? 0);
    youtube.counters.reconcileCount = Number(snapshot?.counters?.reconcileCount ?? 0);
    youtube.counters.reservedPlayerPruneCount = Number(
      snapshot?.counters?.reservedPlayerPruneCount ?? scanGuard.reservedPlayerPruneCount ?? 0
    );
    const frame = state.currentCaptionFrame;
    youtube.frame.segmentId = frame?.segmentId ?? null;
    youtube.frame.revision = frame?.revision ?? null;
    youtube.frame.surfaceEpoch = frame?.surfaceEpoch ?? null;
    youtube.frame.matchUnitCount = frame?.matchUnits?.length ?? 0;
    youtube.frame.textLength = frame?.matchUnits?.reduce((sum, unit) => sum + unit.rawText.length, 0) ?? 0;
    youtube.source.sourceSessionId = lastCaptionSessionState === "DISPOSED"
      ? null
      : (snapshot?.sourceSessionId ?? state.currentCaptionHandles.find(
          (handle) => handle?.token?.source === "youtube-caption"
        )?.token?.sourceSessionId ?? (
          snapshot?.sourceGeneration > 0
            ? `youtube:${snapshot.pageGeneration}:${snapshot.videoGeneration}:${snapshot.mediaEpoch}:${snapshot.sourceGeneration}`
            : null
        ));
    if (snapshot?.effectiveSourceDesired && !state.currentCaptionFrame) {
      const healthByState = {
        DISCOVERING_PLAYER: "discovering-player",
        PLAYER_BOUND: "player-bound",
        DISCOVERING_VIDEO: "discovering-video",
        SUSPENDED_AD: "suspended-ad",
        SUSPENDED_PIP: "suspended-pip",
        SUSPENDED_HIDDEN: "suspended-hidden"
      };
      youtube.source.health = healthByState[snapshot.state] ?? youtube.source.health;
    }
    if (snapshot?.sourceGeneration > 0 && lastCaptionSessionState !== "DISPOSED") {
      youtube.source.adapterId = "youtube-captions";
      youtube.source.rendererId = "range-overlay";
    }
    if (!snapshot?.effectiveSourceDesired) {
      youtube.source.adapterId = null;
      youtube.source.rendererId = null;
      youtube.source.sourceSessionId = null;
      if (youtube.source.health !== "disposed") {
        youtube.source.health = "idle";
      }
    }
    if (lastCaptionSessionState === "DISPOSED") {
      youtube.source.adapterId = null;
      youtube.source.rendererId = null;
      youtube.source.sourceSessionId = null;
    }
    const runtimeResources = snapshot?.resources;
    youtube.resources.sessionObservers = Number(runtimeResources?.sessionObservers ?? 0);
    youtube.resources.sessionListeners = Number(runtimeResources?.sessionListeners ?? 0);
    youtube.resources.pendingRaf = Number(runtimeResources?.pendingRaf ?? 0);
    youtube.resources.geometryLoopActive = Boolean(runtimeResources?.geometryLoopActive);
    youtube.metrics.maxPendingRafPerScheduler = Math.max(
      youtube.metrics.maxPendingRafPerScheduler,
      Number(snapshot?.counters?.maxPendingRafPerScheduler ?? 0)
    );
    const runtimeDisposedSessionCount = Number(snapshot?.counters?.disposedSessionCount ?? 0);
    const runtimeTeardown = snapshot?.teardown;
    const runtimeResidue = runtimeTeardown?.lastDisposedSessionResidue;
    const teardownIsSettling = Boolean(
      runtimeResidue &&
      runtimeDisposedSessionCount > youtube.metrics.disposedSessionCount &&
      (
        Number(runtimeResidue.activeLease ?? 0) > 0 ||
        Number(runtimeResidue.timers ?? 0) > 0
      ) &&
      !options.forceTeardownPublication
    );
    if (teardownIsSettling) {
      scheduleDisposedDiagnosticsSettlement();
    } else if (runtimeResidue) {
      youtube.metrics.disposedSessionCount = runtimeDisposedSessionCount;
      youtube.teardown = {
        ...runtimeTeardown,
        lastDisposedSessionResidue: {
          observers: Number(runtimeResidue.observers ?? 0),
          listeners: Number(runtimeResidue.listeners ?? 0),
          timers: Number(runtimeResidue.timers ?? 0),
          raf: Number(runtimeResidue.raf ?? 0),
          overlayNodes: Number(runtimeResidue.overlayNodes ?? 0),
          activeLease: Number(runtimeResidue.activeLease ?? 0)
        }
      };
      window.clearTimeout(disposeDiagnosticsTimer);
      disposeDiagnosticsTimer = 0;
      disposeDiagnosticsDeadline = 0;
    }
    youtube.metrics.reconcileSampleCount = captionReconcileDurations.length;
    youtube.metrics.reconcileP50Ms = percentile(captionReconcileDurations, 50);
    youtube.metrics.reconcileP95Ms = percentile(captionReconcileDurations, 95);
    youtube.metrics.geometrySampleCount = captionGeometryDurations.length;
    youtube.metrics.geometryMeasureP95Ms = percentile(captionGeometryDurations, 95);
    youtube.metrics.pauseIntentSampleCount = captionPauseIntentDurations.length;
    youtube.metrics.pauseIntentP95Ms = percentile(captionPauseIntentDurations, 95);
    youtube.metrics.pauseEventSampleCount = captionPauseEventDurations.length;
    youtube.metrics.pauseEventLatencyP95Ms = percentile(captionPauseEventDurations, 95);
    youtube.metrics.resumeSampleCount = captionResumeDurations.length;
    youtube.metrics.resumeLatencyP95Ms = percentile(captionResumeDurations, 95);
    const playerHasLegacyWrap = Boolean(scanGuard.player?.querySelector?.(`.${HIGHLIGHT_CLASS}`));
    const sourceHasLegacyWrap = Boolean(frame?.surface?.captionRoots?.some((root) =>
      root.matches?.(`.${HIGHLIGHT_CLASS}`) || root.querySelector?.(`.${HIGHLIGHT_CLASS}`)
    ));
    youtube.metrics.nativeCaptionDomInvariantPassed =
      !playerHasLegacyWrap &&
      !sourceHasLegacyWrap &&
      youtube.counters.reservedPlayerLegacyTextNodesVisited === 0 &&
      youtube.counters.reservedPlayerLegacyWrapCount === 0;
  }

  function scheduleDisposedDiagnosticsSettlement() {
    if (!disposeDiagnosticsDeadline) {
      disposeDiagnosticsDeadline = performance.now() + DISPOSE_DIAGNOSTICS_SETTLE_TIMEOUT_MS;
    }
    if (disposeDiagnosticsTimer) {
      return;
    }
    disposeDiagnosticsTimer = window.setTimeout(() => {
      disposeDiagnosticsTimer = 0;
      const residue = textSourceRuntime?.snapshot?.teardown?.lastDisposedSessionResidue;
      const settled = Number(residue?.activeLease ?? 0) === 0 && Number(residue?.timers ?? 0) === 0;
      const timedOut = performance.now() >= disposeDiagnosticsDeadline;
      if (!settled && !timedOut) {
        scheduleDisposedDiagnosticsSettlement();
        return;
      }
      syncYouTubeRuntimeDiagnostics("dispose-settled", {
        forceTeardownPublication: timedOut
      });
      writeDiagnostics();
    }, DISPOSE_DIAGNOSTICS_POLL_MS);
  }

  function serializeCaptionActualHighlights(frame, handles) {
    const handleCounts = new Map();
    for (const handle of handles) {
      const key = [
        handle.wordId ?? "",
        normalize(handle.canonical),
        normalize(handle.matchedText ?? "")
      ].join("|");
      handleCounts.set(key, (handleCounts.get(key) ?? 0) + 1);
    }
    const records = [];
    for (const unit of frame.matchUnits ?? []) {
      const matches = CORE?.findTextMatches
        ? CORE.findTextMatches(unit.rawText, state.highlightMatcher)
        : fallbackFindTextMatches(unit.rawText, state.highlightMatcher);
      for (const match of matches) {
        const key = [
          match.wordId ?? "",
          normalize(match.canonical),
          normalize(match.text ?? "")
        ].join("|");
        const remaining = handleCounts.get(key) ?? 0;
        if (remaining <= 0) {
          continue;
        }
        handleCounts.set(key, remaining - 1);
        const captionRoot = frame.surface?.captionRoots?.[unit.windowOrdinal];
        const containerTestId = captionRoot?.closest?.("[data-owh-container-id]")
          ?.getAttribute("data-owh-container-id") ?? "body";
        records.push({
          sourceId: "youtube-captions",
          rendererId: "range-overlay",
          wordId: match.wordId,
          canonical: match.canonical,
          matchKind: match.kind ?? "word",
          containerTestId,
          text: isSyntheticCaptionFixture() ? match.text : "",
          ...(isSyntheticCaptionFixture() ? { matchedText: match.text } : {}),
          segmentId: frame.segmentId,
          revision: frame.revision,
          unitId: unit.snapshotUnitId,
          start: match.start,
          end: match.end,
          occurrenceId: `${frame.segmentId}:${frame.revision}:${unit.snapshotUnitId}:${match.start}`
        });
      }
    }
    return records;
  }

  function updatePlaybackDiagnostics(snapshot) {
    if (!snapshot) {
      return;
    }
    const now = performance.now();
    const youtube = diagnostics.youtubeCaptions;
    youtube.playback.leaseState = snapshot.state;
    youtube.playback.owned = Boolean(snapshot.owned);
    youtube.playback.holdReasons = Array.from(snapshot.holdReasons ?? []);
    youtube.playback.overrideReason = snapshot.overrideReason ?? null;
    if ((snapshot.state === "HELD_OWNED" || snapshot.state === "HELD_PASSIVE") && state.captionPauseIntentStartedAt) {
      recordRuntimeMetric(captionPauseIntentDurations, now - state.captionPauseIntentStartedAt);
      if (snapshot.owned) {
        recordRuntimeMetric(captionPauseEventDurations, now - state.captionPauseIntentStartedAt);
      }
      state.captionPauseIntentStartedAt = 0;
    }
    const previousWasHeld = lastPlaybackState === "HELD_OWNED" || lastPlaybackState === "HELD_PASSIVE";
    if (
      snapshot.state === "RELEASE_PENDING" &&
      previousWasHeld &&
      lastPlaybackOwned &&
      (snapshot.holdReasons?.length ?? 0) === 0
    ) {
      state.captionResumeStartedAt = now;
    } else if (
      (snapshot.state === "HELD_OWNED" || snapshot.state === "HELD_PASSIVE") &&
      state.captionResumeStartedAt
    ) {
      state.captionResumeStartedAt = 0;
    } else if (snapshot.state === "IDLE" && state.captionResumeStartedAt) {
      if (snapshot.lastReleaseOutcome === "resumed") {
        recordRuntimeMetric(captionResumeDurations, now - state.captionResumeStartedAt);
      }
      state.captionResumeStartedAt = 0;
    } else if (
      state.captionResumeStartedAt &&
      ["RELEASED_PAUSED", "OVERRIDDEN", "DISPOSED"].includes(snapshot.state)
    ) {
      state.captionResumeStartedAt = 0;
    }
    lastPlaybackState = snapshot.state;
    lastPlaybackOwned = Boolean(snapshot.owned);
  }

  function updateActivityDiagnostics(snapshot) {
    const activity = diagnostics.youtubeCaptions.activity;
    activity.trackingEnabled = Boolean(runtimeConfigState.youtubePlaybackTrackingEnabled);
    activity.signedIn = Boolean(runtimeConfigState.lumoraSignedIn);
    activity.sessionVersionPresent = Boolean(
      String(runtimeConfigState.lumoraSessionVersion ?? "").trim()
    );
    if (!snapshot) {
      return;
    }
    activity.started = Boolean(snapshot.started);
    activity.routeEligible = Boolean(snapshot.routeEligible);
    activity.lifecycleSuspended = Boolean(snapshot.lifecycleSuspended);
    activity.scopeEligible = Boolean(snapshot.scopeEligible);
    activity.playerBound = Boolean(snapshot.playerBound);
    activity.videoBound = Boolean(snapshot.videoBound);
    activity.observedPlaying = Boolean(snapshot.observedPlaying);
    activity.adShowing = Boolean(snapshot.adShowing);
    activity.countable = Boolean(snapshot.countable);
    activity.pendingMilliseconds = Math.max(0, Number(snapshot.pendingMilliseconds) || 0);
    activity.generation = Math.max(0, Number(snapshot.generation) || 0);
  }

  function updateSessionDiagnostics(sessionState) {
    const youtube = diagnostics.youtubeCaptions;
    const healthByState = {
      DISCOVERING_PLAYER: "discovering-player",
      PLAYER_BOUND: "player-bound",
      DISCOVERING_VIDEO: "discovering-video",
      VIDEO_ACTIVE: state.currentCaptionFrame ? "active" : "captions-hidden",
      SUSPENDED_AD: "suspended-ad",
      SUSPENDED_PIP: "suspended-pip",
      SUSPENDED_HIDDEN: "suspended-hidden",
      ELIGIBLE_DISABLED: "idle",
      DISPOSED: "disposed"
    };
    youtube.source.health = healthByState[sessionState] ?? youtube.source.health;
    lastCaptionSessionState = sessionState;
  }

  function isSyntheticCaptionFixture() {
    return isExactTextSourceTestFixture(textSourceTestBridge);
  }

  return Object.freeze({
    get sourceReady() {
      return runtimeDiagnosticsSourceReady;
    },
    handleRuntimeUiEvent,
    syncRuntimeDiagnosticsPublicationGeneration,
    syncYouTubeRuntimeDiagnostics
  });
}
