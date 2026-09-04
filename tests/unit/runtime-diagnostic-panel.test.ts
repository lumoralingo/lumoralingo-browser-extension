import { describe, expect, test, vi } from "vitest";
import { createRuntimeDiagnosticPanel } from "../../apps/extension/src/content/state/runtime-diagnostic-panel.js";

class FakeStyle {
  values = new Map<string, { value: string; priority: string }>();
  setProperty(name: string, value: string, priority = "") {
    this.values.set(name, { value, priority });
  }
}

class FakeElement {
  id = "";
  className = "";
  textContent = "";
  type = "";
  title = "";
  disabled = false;
  isConnected = true;
  style = new FakeStyle();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<() => void>>();

  constructor(readonly tagName: string) {}

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parent = this;
      node.isConnected = this.isConnected;
      this.children.push(node);
    }
  }

  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
    }
    this.parent = null;
    this.isConnected = false;
  }

  attachShadow() {
    const shadow = new FakeElement("shadow-root");
    shadow.isConnected = this.isConnected;
    return shadow;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  toggleAttribute(name: string, force?: boolean) {
    const enabled = force ?? !this.attributes.has(name);
    if (enabled) this.attributes.set(name, "");
    else this.attributes.delete(name);
    return enabled;
  }

  addEventListener(name: string, listener: () => void) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }

  click() {
    for (const listener of this.listeners.get("click") ?? []) listener();
  }
}

class FakeDocument {
  documentElement = new FakeElement("html");
  created: FakeElement[] = [];

  createElement(tagName: string) {
    const element = new FakeElement(tagName);
    this.created.push(element);
    return element;
  }
}

class FakeMutationObserver {
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(_callback: () => void) {}
}

function enabledStatus() {
  return {
    available: true,
    enabled: true,
    buildMode: "dev",
    buildId: "dev-build",
    eventCount: 12,
    droppedEventCount: 2,
    approximateBytes: 48_000,
    maxEventCount: 2500,
    maxBytes: 1_500_000,
    retentionHours: 24
  };
}

describe("runtime diagnostic floating panel", () => {
  test("stays absent by default and is unavailable outside dev/test top frames", () => {
    const document = new FakeDocument();
    const devPanel = createRuntimeDiagnosticPanel({
      buildMode: "dev",
      topFrame: true,
      document,
      window: {}
    });
    expect(devPanel.available).toBe(true);
    expect(devPanel.enabled).toBe(false);
    expect(document.documentElement.children).toHaveLength(0);

    const prodPanel = createRuntimeDiagnosticPanel({
      buildMode: "prod",
      topFrame: true,
      document,
      window: {}
    });
    expect(prodPanel.setEnabled(true)).toBe(false);
    expect(document.documentElement.children).toHaveLength(0);

    const framePanel = createRuntimeDiagnosticPanel({
      buildMode: "test",
      topFrame: false,
      document,
      window: {}
    });
    expect(framePanel.setEnabled(true)).toBe(false);
    expect(document.documentElement.children).toHaveLength(0);
  });

  test("mounts a hostile-CSS-resistant inline-end drawer and exposes incident actions", async () => {
    const document = new FakeDocument();
    const sendMessage = vi.fn(async (input: unknown) => {
      const message = input as { type: string };
      if (message.type === "OWH_GET_RUNTIME_DIAGNOSTIC_STATUS") {
        return { ok: true, status: enabledStatus() };
      }
      return { ok: true, status: enabledStatus() };
    });
    const setInterval = vi.fn(() => 9);
    const clearInterval = vi.fn();
    const panel = createRuntimeDiagnosticPanel({
      buildMode: "dev",
      topFrame: true,
      document,
      window: {
        setInterval,
        clearInterval,
        MutationObserver: FakeMutationObserver
      },
      MutationObserver: FakeMutationObserver,
      sendMessage
    });

    expect(panel.setEnabled(true)).toBe(true);
    const host = document.documentElement.children[0];
    expect(host.id).toBe("__owh_runtime_diagnostics_panel__");
    expect(host.style.values.get("position")).toEqual({
      value: "fixed",
      priority: "important"
    });
    expect(host.style.values.get("inset-inline-end")).toEqual({
      value: "0",
      priority: "important"
    });
    expect(host.style.values.get("z-index")).toEqual({
      value: "2147483647",
      priority: "important"
    });

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({
        type: "OWH_GET_RUNTIME_DIAGNOSTIC_STATUS"
      });
    });
    const summary = document.created.find((node) => node.className === "summary");
    expect(summary?.textContent).toContain("12/2,500 events");
    expect(summary?.textContent).toContain("2 rotated");

    document.created.find((node) => node.textContent === "Mark issue now")?.click();
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({
        type: "OWH_MARK_RUNTIME_DIAGNOSTIC_INCIDENT"
      });
    });

    document.created.find((node) => node.textContent === "Open export page")?.click();
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({
        type: "OWH_OPEN_RUNTIME_DIAGNOSTICS"
      });
    });

    document.created.find((node) => node.textContent === "Stop Diagnose")?.click();
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({
        type: "OWH_SET_RUNTIME_DIAGNOSTICS_ENABLED",
        enabled: false
      });
    });
    expect(document.documentElement.children).toHaveLength(0);
    expect(clearInterval).toHaveBeenCalledWith(9);
  });
});
