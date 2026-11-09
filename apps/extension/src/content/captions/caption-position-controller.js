const HELD_ATTRIBUTE = "data-owh-caption-position-held";
const POSITION_PROPERTIES = [
  "top",
  "bottom",
  "margin-top",
  "margin-bottom",
  "padding-top",
  "padding-bottom",
  "transform",
  "translate"
];

export function createCaptionPositionController({ document, window, onChange }) {
  let frame = null;
  let active = false;
  let records = [];
  let stylesheet = null;
  let ordinal = 0;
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

  function restoreAttribute(record) {
    if (record.element.getAttribute(HELD_ATTRIBUTE) !== record.id) {
      return;
    }
    if (record.previousAttribute === null) {
      record.element.removeAttribute(HELD_ATTRIBUTE);
    } else {
      record.element.setAttribute(HELD_ATTRIBUTE, record.previousAttribute);
    }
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
      restoreAttribute(record);
    }
    records = [];
    stylesheet?.remove();
    stylesheet = null;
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
    // Keep native text in place so the Range overlay and history card share its position.
    // Stylesheet overrides leave YouTube's inline styles intact for release.
    const nextRecords = Array.from(targets, ([element, target]) => {
      const existing = records.find((record) => record.element === element);
      if (existing) {
        return existing;
      }
      const previous = previousByKey.get(target.key);
      const currentAttribute = element.getAttribute(HELD_ATTRIBUTE);
      const computed = window.getComputedStyle(element);
      const properties = target.container
        ? [...POSITION_PROPERTIES, "height"]
        : POSITION_PROPERTIES;
      const declarations = previous?.declarations ?? properties
        .map((property) => [property, computed.getPropertyValue(property)])
        .filter(([, value]) => value)
        .map(([property, value]) => `${property}: ${value} !important;`)
        .join("\n");
      return {
        element,
        key: target.key,
        id: String(++ordinal),
        // A same-text clone can inherit our marker; restore the original value.
        previousAttribute: previous && currentAttribute === previous.id
          ? previous.previousAttribute
          : currentAttribute,
        declarations
      };
    });
    for (const record of records) {
      if (!targets.has(record.element)) {
        restoreAttribute(record);
      }
    }
    for (const record of nextRecords) {
      record.element.setAttribute(HELD_ATTRIBUTE, record.id);
    }
    stylesheet ??= document.createElement("style");
    stylesheet.setAttribute("data-owh-caption-position-style", "");
    stylesheet.textContent = nextRecords.map((record) =>
      `[${HELD_ATTRIBUTE}="${record.id}"] {\n${record.declarations}\ntransition: none !important;\n}`
    ).join("\n");
    if (!stylesheet.isConnected) {
      document.documentElement.append(stylesheet);
    }
    records = nextRecords;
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
