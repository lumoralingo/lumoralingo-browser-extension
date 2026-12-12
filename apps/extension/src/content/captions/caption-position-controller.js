const POSITION_PROPERTIES = [
  "top",
  "bottom",
  "marginTop",
  "marginBottom",
  "paddingTop",
  "paddingBottom",
  "transform",
  "translate"
];

export function createCaptionPositionController({ document, window, onChange }) {
  let frame = null;
  let active = false;
  let records = [];
  let layoutFrame = 0;
  let observedPlayer = null;
  let playerSize = "";
  const resizeObserver = window.ResizeObserver
    ? new window.ResizeObserver(() => {
        const size = observedPlayer ? sizeOf(observedPlayer) : "";
        if (size !== playerSize) {
          playerSize = size;
          refresh();
        }
      })
    : null;

  function sizeOf(player) {
    return `${player.clientWidth}:${player.clientHeight}`;
  }

  function capturePosition(element, container) {
    const computed = window.getComputedStyle(element);
    const properties = container ? [...POSITION_PROPERTIES, "height"] : POSITION_PROPERTIES;
    return Object.fromEntries(properties.map((property) => [property, computed[property]]));
  }

  function release() {
    if (layoutFrame) {
      window.cancelAnimationFrame(layoutFrame);
      layoutFrame = 0;
    }
    if (records.length === 0) {
      return;
    }
    for (const record of records) {
      record.animation.cancel();
    }
    records = [];
    onChange?.("caption-position-released");
  }

  function hold() {
    if (!active || layoutFrame || !frame?.surface.playerRoot.isConnected) {
      return;
    }
    const player = frame.surface.playerRoot;
    const targets = new Map();
    for (const [index, root] of frame.surface.captionRoots.entries()) {
      if (!root.isConnected || !player.contains(root)) {
        continue;
      }
      const container = root.closest(".ytp-caption-window-container");
      if (container && player.contains(container) && !targets.has(container)) {
        targets.set(container, { key: `container:${index}`, container: true });
      }
      if (!targets.has(root)) {
        targets.set(root, { key: `window:${index}`, container: false });
      }
    }
    if (targets.size === 0) {
      release();
      return;
    }
    if (
      records.length === targets.size &&
      records.every((record) => targets.has(record.element))
    ) {
      return;
    }

    const previousByKey = new Map(records.map((record) => [record.key, record]));
    for (const record of records) {
      if (!targets.has(record.element)) {
        record.animation.cancel();
      }
    }
    records = Array.from(targets, ([element, target]) => {
      const existing = records.find((record) => record.element === element);
      if (existing) {
        return existing;
      }
      const position = previousByKey.get(target.key)?.position ?? capturePosition(element, target.container);
      // A paused effect pins this exact node without changing native attributes or inline styles.
      // Cancel only our effect on release, revealing the player's latest layout.
      const animation = element.animate([position, position], { id: "owh-caption-position", duration: Infinity });
      animation.pause();
      return { element, key: target.key, position, animation };
    });
    onChange?.("caption-position-held");
  }

  function setFrame(value) {
    const sameCaption = frame && value &&
      frame.surface.playerRoot === value.surface.playerRoot &&
      frame.segmentId === value.segmentId &&
      frame.revision === value.revision;
    if (!sameCaption) {
      release();
    }
    frame = value;
    const player = frame?.surface.playerRoot ?? null;
    if (player !== observedPlayer) {
      resizeObserver?.disconnect();
      observedPlayer = player;
      playerSize = player ? sizeOf(player) : "";
      if (player) {
        resizeObserver?.observe(player);
      }
    }
    hold();
  }

  function setPlayback(snapshot) {
    active = Boolean(snapshot?.holdReasons?.length) || snapshot?.state === "RELEASE_PENDING";
    if (active) {
      hold();
    } else {
      // Playback ownership can clear and rebind synchronously when lookup arms.
      // Release after that handoff only if no interaction has taken over.
      queueMicrotask(() => {
        if (!active) {
          release();
        }
      });
    }
  }

  function refresh() {
    release();
    if (active && frame) {
      layoutFrame = window.requestAnimationFrame(() => {
        layoutFrame = 0;
        hold();
      });
    }
  }

  function reset() {
    active = false;
    setFrame(null);
  }

  window.addEventListener("resize", refresh, true);
  window.visualViewport?.addEventListener("resize", refresh);
  document.addEventListener("fullscreenchange", refresh, true);
  window.addEventListener("pagehide", reset, true);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      reset();
    }
  }, true);

  return Object.freeze({ setFrame, setPlayback, refresh });
}
