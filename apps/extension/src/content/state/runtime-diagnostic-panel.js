import { extensionI18n } from "../../i18n.js";

const PANEL_ID = "__owh_runtime_diagnostics_panel__";
const t = (key, values) => extensionI18n.t(key, values);
const STATUS_REFRESH_MS = 5000;

export function createRuntimeDiagnosticPanel(options = {}) {
  const buildMode =
    options.buildMode === "dev" || options.buildMode === "test" || options.buildMode === "prod"
      ? options.buildMode
      : "prod";
  const available = (buildMode === "dev" || buildMode === "test") && options.topFrame === true;
  const documentObject = options.document ?? globalThis.document;
  const windowObject = options.window ?? globalThis.window;
  const sendMessage = options.sendMessage;
  let enabled = false;
  let expanded = false;
  let host = null;
  let drawer = null;
  let toggleButton = null;
  let summaryNode = null;
  let messageNode = null;
  let refreshTimer = null;
  let hostObserver = null;

  function setEnabled(value) {
    const next = available && value === true;
    if (next === enabled) {
      if (next) ensureMounted();
      return enabled;
    }
    enabled = next;
    if (enabled) {
      mount();
    } else {
      unmount();
    }
    return enabled;
  }

  function mount() {
    if (!available || !documentObject?.documentElement || host?.isConnected) {
      return;
    }
    host = documentObject.createElement("div");
    host.id = PANEL_ID;
    host.setAttribute("data-owh-owned-ui", "runtime-diagnostics");
    host.setAttribute("dir", extensionI18n.direction);
    setImportantHostStyle(host);
    const shadow = host.attachShadow({ mode: "closed" });
    const style = documentObject.createElement("style");
    style.textContent = panelStyles();
    shadow.append(style);

    drawer = element("aside", "drawer");
    drawer.setAttribute("aria-label", t("diagnostic.drawerAria"));
    toggleButton = element("button", "rail-button", t("diagnostic.toggle"));
    toggleButton.type = "button";
    toggleButton.setAttribute("aria-expanded", "false");
    toggleButton.addEventListener("click", () => setExpanded(!expanded));

    const card = element("div", "card");
    const header = element("div", "header");
    const headingGroup = element("div", "heading-group");
    const eyebrow = element("span", "eyebrow", t("diagnostic.eyebrow"));
    const heading = element("strong", "heading", t("diagnostic.heading"));
    headingGroup.append(eyebrow, heading);
    const closeButton = element("button", "icon-button", "×");
    closeButton.type = "button";
    closeButton.title = t("diagnostic.collapse");
    closeButton.setAttribute("aria-label", t("diagnostic.collapse"));
    closeButton.addEventListener("click", () => setExpanded(false));
    header.append(headingGroup, closeButton);

    const stateLine = element("div", "state-line");
    const stateDot = element("span", "state-dot");
    stateDot.setAttribute("aria-hidden", "true");
    summaryNode = element("span", "summary", t("diagnostic.readingStatus"));
    stateLine.append(stateDot, summaryNode);

    const rotation = element("p", "rotation", t("diagnostic.rotation"));
    messageNode = element("p", "message", t("diagnostic.reproduce"));
    messageNode.setAttribute("aria-live", "polite");

    const actions = element("div", "actions");
    const markButton = element("button", "button primary", t("diagnostic.mark"));
    markButton.type = "button";
    markButton.addEventListener("click", () => runPanelAction(markButton, markIncident));
    const exportButton = element("button", "button", t("diagnostic.export"));
    exportButton.type = "button";
    exportButton.addEventListener("click", () => runPanelAction(exportButton, openExportPage));
    const stopButton = element("button", "button danger", t("diagnostic.stop"));
    stopButton.type = "button";
    stopButton.addEventListener("click", () => runPanelAction(stopButton, stopDiagnose));
    actions.append(markButton, exportButton, stopButton);

    card.append(header, stateLine, rotation, messageNode, actions);
    drawer.append(toggleButton, card);
    shadow.append(drawer);
    documentObject.documentElement.append(host);
    setExpanded(false);
    installHostObserver();
    void refreshStatus();
    refreshTimer = windowObject?.setInterval?.(() => void refreshStatus(), STATUS_REFRESH_MS) ?? null;
  }

  function unmount() {
    if (refreshTimer !== null) {
      windowObject?.clearInterval?.(refreshTimer);
      refreshTimer = null;
    }
    hostObserver?.disconnect?.();
    hostObserver = null;
    host?.remove?.();
    host = null;
    drawer = null;
    toggleButton = null;
    summaryNode = null;
    messageNode = null;
    expanded = false;
  }

  function ensureMounted() {
    if (!enabled || !host || host.isConnected || !documentObject?.documentElement) {
      return;
    }
    documentObject.documentElement.append(host);
  }

  function installHostObserver() {
    const Observer = options.MutationObserver ?? windowObject?.MutationObserver;
    if (typeof Observer !== "function" || !documentObject?.documentElement) {
      return;
    }
    hostObserver = new Observer(() => ensureMounted());
    hostObserver.observe(documentObject.documentElement, { childList: true });
  }

  function setExpanded(value) {
    expanded = value === true;
    drawer?.toggleAttribute?.("data-expanded", expanded);
    toggleButton?.setAttribute?.("aria-expanded", String(expanded));
  }

  async function refreshStatus() {
    if (!enabled || typeof sendMessage !== "function") {
      return;
    }
    try {
      const response = await sendMessage({
        type: "OWH_GET_RUNTIME_DIAGNOSTIC_STATUS"
      });
      if (!response?.ok || !response.status) {
        throw new Error("status-unavailable");
      }
      if (!response.status.enabled) {
        setEnabled(false);
        return;
      }
      if (summaryNode) {
        summaryNode.textContent = statusSummary(response.status);
      }
    } catch {
      if (summaryNode) {
        summaryNode.textContent = t("diagnostic.statusUnavailable");
      }
    }
  }

  async function markIncident() {
    const response = await sendMessage({
      type: "OWH_MARK_RUNTIME_DIAGNOSTIC_INCIDENT"
    });
    if (!response?.ok) {
      throw new Error(response?.status ?? "mark-failed");
    }
    if (messageNode) {
      messageNode.textContent = t("diagnostic.issueMarked", {
        time: extensionI18n.date(new Date(), {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit"
        })
      });
    }
    await refreshStatus();
  }

  async function openExportPage() {
    const response = await sendMessage({
      type: "OWH_OPEN_RUNTIME_DIAGNOSTICS"
    });
    if (!response?.ok) {
      throw new Error(response?.status ?? "open-failed");
    }
    if (messageNode) {
      messageNode.textContent = t("diagnostic.exportOpened");
    }
  }

  async function stopDiagnose() {
    const response = await sendMessage({
      type: "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED",
      enabled: false
    });
    if (!response?.ok) {
      throw new Error(response?.status ?? "stop-failed");
    }
    setEnabled(false);
  }

  async function runPanelAction(button, action) {
    button.disabled = true;
    try {
      await action();
    } catch {
      if (messageNode) {
        messageNode.textContent = t("diagnostic.actionFailed");
      }
    } finally {
      if (button.isConnected) {
        button.disabled = false;
      }
    }
  }

  function refreshLocale() {
    if (!enabled) {
      return;
    }
    const restoreExpanded = expanded;
    unmount();
    mount();
    setExpanded(restoreExpanded);
  }

  return Object.freeze({
    get available() {
      return available;
    },
    get enabled() {
      return enabled;
    },
    dispose: unmount,
    refreshLocale,
    refreshStatus,
    setEnabled
  });

  function element(tagName, className, text) {
    const node = documentObject.createElement(tagName);
    node.className = className;
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }
}

function setImportantHostStyle(host) {
  const styles = {
    position: "fixed",
    top: "22%",
    insetInlineEnd: "0",
    width: "310px",
    height: "auto",
    margin: "0",
    padding: "0",
    border: "0",
    display: "block",
    visibility: "visible",
    opacity: "1",
    zIndex: "2147483647",
    pointerEvents: "none",
    colorScheme: "light",
    contain: "layout style"
  };
  for (const [property, value] of Object.entries(styles)) {
    host.style.setProperty(camelToKebab(property), value, "important");
  }
}

function statusSummary(status) {
  const events = Number(status?.eventCount ?? 0);
  const maxEvents = Number(status?.maxEventCount ?? 2500);
  const bytes = formatBytes(status?.approximateBytes);
  const maxBytes = formatBytes(status?.maxBytes ?? 1_500_000);
  const rotated = Number(status?.droppedEventCount ?? 0);
  return t("diagnostic.summary", {
    events: extensionI18n.number(events),
    maxEvents: extensionI18n.number(maxEvents),
    bytes,
    maxBytes,
    rotated: rotated > 0 ? t("diagnostic.rotated", { count: extensionI18n.number(rotated) }) : ""
  });
}

function formatBytes(value) {
  const bytes = Number(value ?? 0);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 KB";
  }
  if (bytes < 1_000_000) {
    return `${extensionI18n.number(Math.max(1, Math.round(bytes / 1000)))} KB`;
  }
  return `${extensionI18n.number(Math.round((bytes / 1_000_000) * 10) / 10, {
    maximumFractionDigits: 1
  })} MB`;
}

function camelToKebab(value) {
  return value.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function panelStyles() {
  return `
    *, *::before, *::after { box-sizing: border-box; }
    .drawer {
      --collapsed-translation: 268px;
      width: 310px;
      min-height: 190px;
      display: grid;
      grid-template-columns: 42px minmax(0, 1fr);
      transform: translateX(var(--collapsed-translation));
      transition: transform 160ms ease-out;
      pointer-events: auto;
      color: #1b1f24;
      font: 12px/1.45 "Segoe UI", "Noto Sans", sans-serif;
      filter: drop-shadow(0 12px 24px rgba(15, 23, 42, 0.24));
    }
    :host([dir="rtl"]) .drawer { --collapsed-translation: -268px; }
    .drawer[data-expanded] { transform: translateX(0); }
    .rail-button {
      align-self: start;
      width: 42px;
      min-height: 112px;
      border: 1px solid rgba(148, 163, 184, 0.55);
      border-inline-end: 0;
      border-start-start-radius: 10px;
      border-end-start-radius: 10px;
      background: #111827;
      color: #fff;
      cursor: pointer;
      padding: 12px 9px;
      font: 700 11px/1 "Segoe UI", sans-serif;
      letter-spacing: 0.08em;
      writing-mode: vertical-rl;
      text-orientation: mixed;
    }
    .rail-button:focus-visible, .button:focus-visible, .icon-button:focus-visible {
      outline: 2px solid #60a5fa;
      outline-offset: 2px;
    }
    .card {
      min-height: 190px;
      border: 1px solid rgba(148, 163, 184, 0.55);
      border-inline-end: 0;
      border-start-start-radius: 10px;
      border-end-start-radius: 10px;
      background: rgba(255, 255, 255, 0.98);
      padding: 14px;
      backdrop-filter: blur(12px);
    }
    .header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .heading-group { display: grid; gap: 1px; }
    .eyebrow { color: #64748b; font-size: 9px; font-weight: 750; letter-spacing: 0.12em; }
    .heading { color: #0f172a; font-size: 14px; }
    .icon-button {
      width: 26px;
      height: 26px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: #64748b;
      cursor: pointer;
      font: 20px/1 sans-serif;
    }
    .icon-button:hover { background: #f1f5f9; color: #0f172a; }
    .state-line { display: flex; align-items: flex-start; gap: 7px; margin-top: 12px; color: #334155; }
    .state-dot { width: 8px; height: 8px; flex: 0 0 auto; margin-top: 4px; border-radius: 50%; background: #16a34a; box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.14); }
    .summary { min-width: 0; overflow-wrap: anywhere; }
    .rotation, .message { margin: 9px 0 0; color: #64748b; font-size: 10px; }
    .message { min-height: 29px; color: #475569; }
    .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; margin-top: 12px; }
    .button {
      min-height: 32px;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      background: #fff;
      color: #1e293b;
      cursor: pointer;
      padding: 6px 8px;
      font: 650 11px/1.2 "Segoe UI", sans-serif;
    }
    .button:hover { background: #f8fafc; border-color: #94a3b8; }
    .button.primary { grid-column: 1 / -1; border-color: #1d4ed8; background: #2563eb; color: #fff; }
    .button.primary:hover { background: #1d4ed8; }
    .button.danger { color: #b91c1c; }
    .button:disabled { cursor: wait; opacity: 0.58; }
    @media (prefers-reduced-motion: reduce) { .drawer { transition: none; } }
  `;
}
