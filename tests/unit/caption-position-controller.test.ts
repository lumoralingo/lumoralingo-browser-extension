import { describe, expect, test, vi } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createCaptionPositionController } from "../../apps/extension/src/content/captions/caption-position-controller.js";

const HELD_ATTRIBUTE = "data-owh-caption-position-held";

function eventHub() {
  const listeners = new Map<string, Array<() => void>>();
  return {
    addEventListener(name: string, listener: () => void) {
      listeners.set(name, [...(listeners.get(name) ?? []), listener]);
    },
    emit(name: string) {
      for (const listener of listeners.get(name) ?? []) listener();
    }
  };
}

class ElementStub {
  isConnected = true;
  parent: ElementStub | null = null;
  children: ElementStub[] = [];
  attributes = new Map<string, string>();
  computed: Record<string, string> = { top: "auto", bottom: "76px", transform: "none" };
  textContent = "";
  clientWidth = 960;
  clientHeight = 540;

  constructor(readonly tagName = "DIV", readonly captionContainer = false) {}

  contains(node: ElementStub): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }
  closest(): ElementStub | null {
    return this.captionContainer ? this : this.parent?.closest() ?? null;
  }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  append(child: ElementStub) {
    child.remove();
    child.parent = this;
    child.isConnected = true;
    this.children.push(child);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
    this.isConnected = false;
  }
}

function setup() {
  const animationFrames = new Map<number, () => void>();
  let ordinal = 0;
  let notifyResize = () => {};
  const document = Object.assign(eventHub(), {
    hidden: false,
    documentElement: new ElementStub("HTML"),
    createElement: (tagName: string) => Object.assign(new ElementStub(tagName.toUpperCase()), { isConnected: false })
  });
  const window = Object.assign(eventHub(), {
    visualViewport: eventHub(),
    requestAnimationFrame(callback: () => void) {
      const id = ++ordinal;
      animationFrames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id: number) { animationFrames.delete(id); },
    getComputedStyle: (element: ElementStub) => ({
      getPropertyValue: (property: string) => element.computed[property] ?? ""
    }),
    ResizeObserver: class {
      constructor(callback: () => void) { notifyResize = callback; }
      observe() {}
      disconnect() {}
    }
  });
  const player = new ElementStub();
  const container = new ElementStub("DIV", true);
  const root = new ElementStub();
  document.documentElement.append(player);
  player.append(container);
  container.append(root);
  const frame = { segmentId: "cue-1", revision: 1, surface: { playerRoot: player, captionRoots: [root] } };
  const onChange = vi.fn();
  const controller = createCaptionPositionController({ document, window, onChange });
  const styles = () => document.documentElement.children.filter((node) => node.tagName === "STYLE");
  const flushLayout = () => {
    const pending = Array.from(animationFrames.values());
    animationFrames.clear();
    for (const callback of pending) callback();
  };
  const hold = () => controller.setPlayback({ state: "HELD_PASSIVE", holdReasons: ["highlight-pointer"] });
  const leave = async () => {
    controller.setPlayback({ state: "IDLE", holdReasons: [] });
    await Promise.resolve();
  };
  return { document, window, player, container, root, frame, controller, styles, flushLayout,
    notifyResize: () => notifyResize(), pendingFrames: () => animationFrames.size, onChange, hold, leave };
}

describe("caption position lifecycle", () => {
  test("leaves captions alone until an interaction starts and releases on the final hold", async () => {
    const app = setup();
    app.controller.setFrame(app.frame);
    expect(app.styles()).toHaveLength(0);
    app.hold();
    expect(app.root.getAttribute(HELD_ATTRIBUTE)).not.toBeNull();
    expect(app.container.getAttribute(HELD_ATTRIBUTE)).not.toBeNull();
    expect(app.styles()).toHaveLength(1);
    app.controller.setPlayback({ state: "RELEASE_PENDING", holdReasons: [] });
    expect(app.styles()).toHaveLength(1);
    await app.leave();
    expect(app.styles()).toHaveLength(0);
    expect(app.root.getAttribute(HELD_ATTRIBUTE)).toBeNull();
    expect(app.container.getAttribute(HELD_ATTRIBUTE)).toBeNull();
    expect(app.onChange.mock.calls.map(([reason]) => reason)).toEqual([
      "caption-position-held", "caption-position-released"
    ]);
  });

  test("continues holding while interaction ownership moves to the toolbar and lookup", async () => {
    const app = setup();
    app.hold();
    app.controller.setFrame(app.frame);
    const stylesheet = app.styles()[0];
    for (const reason of ["toolbar-focus", "popup-open", "lookup-operation"]) {
      app.controller.setPlayback({ state: "HELD_OWNED", holdReasons: [reason] });
      expect(app.styles()).toEqual([stylesheet]);
    }
    await app.leave();
    expect(app.styles()).toHaveLength(0);
  });

  test("preserves coordinates through an empty hold notification while lookup takes ownership", async () => {
    const app = setup();
    app.controller.setFrame(app.frame);
    app.hold();
    const stylesheet = app.styles()[0];
    app.root.computed.bottom = "20px";
    app.controller.setPlayback({ state: "HELD_PASSIVE", holdReasons: [] });
    app.controller.setPlayback({ state: "HELD_PASSIVE", holdReasons: ["lookup-operation"] });
    await Promise.resolve();
    expect(app.styles()).toEqual([stylesheet]);
    expect(app.styles()[0].textContent).toContain("bottom: 76px !important");
    expect(app.onChange).toHaveBeenCalledTimes(1);
    await app.leave();
    expect(app.styles()).toHaveLength(0);
  });

  test("cleans up inherited position markers after a same-text caption clone", async () => {
    const app = setup();
    app.controller.setFrame(app.frame);
    app.hold();
    const replacement = new ElementStub();
    replacement.attributes = new Map(app.root.attributes);
    replacement.computed = { ...app.root.computed, bottom: "20px" };
    app.root.remove();
    app.container.append(replacement);
    app.controller.setFrame({ ...app.frame, surface: { ...app.frame.surface, captionRoots: [replacement] } });
    expect(app.root.getAttribute(HELD_ATTRIBUTE)).toBeNull();
    expect(replacement.getAttribute(HELD_ATTRIBUTE)).not.toBeNull();
    await app.leave();
    expect(replacement.getAttribute(HELD_ATTRIBUTE)).toBeNull();
    expect(app.styles()).toHaveLength(0);
  });

  test("captures the next caption at its own position instead of reusing the previous cue", () => {
    const app = setup();
    app.controller.setFrame(app.frame);
    app.hold();
    app.root.computed.bottom = "20px";
    app.controller.setFrame({ ...app.frame, revision: 2 });
    expect(app.styles()[0].textContent).toContain("bottom: 20px !important");
    app.controller.setFrame(null);
    expect(app.styles()).toHaveLength(0);
    expect(app.root.getAttribute(HELD_ATTRIBUTE)).toBeNull();
  });

  test.each(["resize", "fullscreenchange", "visual-viewport", "player-size"])(
    "releases old coordinates before recalibrating after %s",
    async (event) => {
      const app = setup();
      app.controller.setFrame(app.frame);
      app.hold();
      if (event === "fullscreenchange") app.document.emit(event);
      else if (event === "visual-viewport") app.window.visualViewport.emit("resize");
      else if (event === "player-size") {
        app.player.clientWidth = 800;
        app.notifyResize();
      } else app.window.emit(event);
      expect(app.styles()).toHaveLength(0);
      expect(app.pendingFrames()).toBe(1);
      app.root.computed.bottom = "40px";
      app.flushLayout();
      expect(app.styles()[0].textContent).toContain("bottom: 40px !important");
      await app.leave();
      expect(app.styles()).toHaveLength(0);
    }
  );

  test.each(["pagehide", "visibilitychange"])("clears pending layout work on %s", (event) => {
    const app = setup();
    app.controller.setFrame(app.frame);
    app.hold();
    app.controller.refresh();
    expect(app.pendingFrames()).toBe(1);
    if (event === "pagehide") app.window.emit(event);
    else {
      app.document.hidden = true;
      app.document.emit(event);
    }
    expect(app.pendingFrames()).toBe(0);
    app.flushLayout();
    expect(app.styles()).toHaveLength(0);
    expect(app.root.getAttribute(HELD_ATTRIBUTE)).toBeNull();
  });
});
