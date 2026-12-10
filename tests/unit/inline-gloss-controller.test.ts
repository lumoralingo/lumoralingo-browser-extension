import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createInlineGlossController } from "../../apps/extension/src/content/gloss/inline-gloss-controller.js";

type Input = { isTrusted?: boolean; target?: unknown; relatedTarget?: unknown; key?: string; clientX?: number; clientY?: number; composedPath?: () => unknown[] };

function eventHub() {
  const listeners = new Map<string, Array<(event: Input) => void>>();
  return {
    addEventListener(name: string, listener: (event: Input) => void) {
      listeners.set(name, [...(listeners.get(name) ?? []), listener]);
    },
    emit(name: string, event: Input = {}) {
      for (const listener of listeners.get(name) ?? []) {
        listener({ isTrusted: true, target: this, ...event });
      }
    }
  };
}

class FakeHighlight {
  isConnected = true;
  children: FakeHighlight[] = [];
  childNodes = [];
  firstChild = null;
  parent: FakeHighlight | null = null;
  textContent = "";
  dataset: Record<string, string> = {};
  get parentNode() { return this.parent; }
  ownerDocument = { createElement: () => new FakeHighlight() };
  classList = { contains: () => true };
  styles = new Map<string, string>();
  style = {
    setProperty: (name: string, value: string) => { this.styles.set(name, value); },
    removeProperty: (name: string) => { this.styles.delete(name); }
  };
  attributes = new Map<string, string>();
  hasAttribute(name: string) { return this.attributes.has(name); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  matches() { return false; }
  contains(node: FakeHighlight): boolean { return node === this || this.children.some((child) => child.contains(node)); }
  append(child: FakeHighlight) { child.remove(); this.children.push(child); child.parent = this; child.isConnected = true; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
    this.isConnected = false;
  }
  replaceWith() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
    }
  }
}

function setup(highlightCount = 1) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const window = Object.assign(eventHub(), {
    setTimeout, clearTimeout,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16),
    cancelAnimationFrame: clearTimeout,
    innerWidth: 1024,
    innerHeight: 768
  });
  const document = Object.assign(eventHub(), {
    hidden: false,
    documentElement: new FakeHighlight(),
    createElement: () => Object.assign(new FakeHighlight(), {
      offsetWidth: 140,
      offsetHeight: 32,
      getBoundingClientRect: () => ({ width: 140, height: 32 })
    })
  });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("HTMLElement", FakeHighlight);
  vi.stubGlobal("Node", FakeHighlight);
  let notifyIntersection: (entries: unknown[]) => void = () => {};
  vi.stubGlobal("IntersectionObserver", class {
    constructor(readonly callback: (entries: unknown[]) => void) { notifyIntersection = callback; }
    observe(target: FakeHighlight) {
      this.callback([{ target, isIntersecting: true, intersectionRatio: 1 }]);
    }
    unobserve() {}
    disconnect() {}
  });
  const highlights = Array.from({ length: highlightCount }, () => new FakeHighlight());
  const highlight = highlights[0];
  const sendMessage = vi.fn(async (message: { items: Array<{ id: string }> }) => ({
    results: message.items.map(({ id }) => ({ id, gloss: "able to recover" }))
  }));
  const controller = createInlineGlossController({
    highlightClass: "owh-highlight",
    collectLegacyHighlights: () => highlights,
    resolveLegacyHandle: (element: FakeHighlight) => ({
      isValid: () => true,
      matchedText: element === highlight ? "resilient" : "context",
      contextText: "A resilient team.",
      anchor: { getClientRects: () => [{ left: 10, right: 70, top: 10, bottom: 30, width: 60, height: 20 }] }
    }),
    sendMessage
  });
  const config = { siteEnabled: true, inlineGlossEnabled: true, sendContext: true };
  controller.applyConfiguration(config);
  const tap = (key = "Control") => {
    window.emit("keydown", { key });
    vi.advanceTimersByTime(35);
    window.emit("keyup", { key });
  };
  const doubleTap = (key = "Control") => {
    tap(key);
    vi.advanceTimersByTime(70);
    tap(key);
  };
  const settle = () => vi.advanceTimersByTimeAsync(250);
  const tooltip = () => document.documentElement.children.find((element) =>
    element.getAttribute("data-owh-inline-gloss-layout") === "hover"
  );
  const isShown = () => highlight.hasAttribute("data-owh-inline-gloss") || Boolean(tooltip());
  const setIntersecting = (visible: boolean) => notifyIntersection([
    { target: highlight, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }
  ]);
  const addCaption = (history = false, highlighted = true) => {
    const target = new FakeHighlight();
    target.setAttribute("data-owh-interaction-target", history
      ? highlighted ? "caption-history-highlight" : "caption-history-word"
      : "caption-highlight");
    const root = new FakeHighlight();
    document.documentElement.append(root);
    const portal = {
      root,
      mountOverlay: (layer: FakeHighlight) => root.append(layer),
      viewportToLocal: ({ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }) => ({
        p1: { x: left, y: top }, p2: { x: right, y: top },
        p3: { x: right, y: bottom }, p4: { x: left, y: bottom }
      })
    };
    const handle = {
      primaryElement: target,
      captionHistory: history,
      isValid: () => true,
      matchedText: "resilient",
      contextText: "A resilient team.",
      anchor: { getClientRects: () => [{ left: 100, right: 180, top: 100, bottom: 120, width: 80, height: 20 }] }
    };
    controller.setCaptionPortal(portal);
    if (history) {
      controller.registerCaptionHistoryTarget(handle);
    } else {
      controller.setCaptionHandles([handle]);
    }
    const label = () => root.children[0]?.children[0];
    return { target, root, portal, handle, label };
  };
  return { window, document, highlight, highlights, controller, config, sendMessage, tap, doubleTap, settle, isShown, setIntersecting, tooltip, addCaption };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Word Wise interaction lifecycle", () => {
  test("tracks page-wide and hover presentation and clears layout on dismissal", async () => {
    const app = setup();
    app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    await app.settle();
    expect(app.tooltip()?.textContent).toBe("able to recover");
    expect(app.highlight.hasAttribute("data-owh-inline-gloss")).toBe(false);
    expect(app.highlight.styles.size).toBe(0);
    expect(app.highlight.children).toHaveLength(0);

    app.doubleTap();
    await app.settle();
    expect(app.highlight.attributes.get("data-owh-inline-gloss-layout")).toBe("page");
    expect(app.tooltip()).toBeUndefined();
    expect(app.highlight.styles.get("display")).toBe("inline-grid");
    expect(app.highlight.children[0].styles.get("display")).toBe("block");
    app.doubleTap();
    await app.settle();
    expect(app.highlight.hasAttribute("data-owh-inline-gloss-layout")).toBe(false);
    expect(app.highlight.children).toHaveLength(0);
    expect(app.tooltip()?.textContent).toBe("able to recover");
    expect(app.sendMessage).toHaveBeenCalledTimes(1);

    app.window.emit("blur");
    expect(app.highlight.hasAttribute("data-owh-inline-gloss-layout")).toBe(false);
  });

  test("keeps account hover and the show-all gesture inactive until sign-in", async () => {
    const app = setup(2);
    const accountConfig = { ...app.config, inlineGlossSource: "account" };
    const hover = () => app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    app.controller.applyConfiguration({ ...accountConfig, lumoraSignedIn: false, lumoraSessionVersion: "" });
    hover();
    app.doubleTap();
    await app.settle();
    expect(app.sendMessage).not.toHaveBeenCalled();
    expect(app.isShown()).toBe(false);

    app.controller.applyConfiguration({ ...accountConfig, lumoraSignedIn: true, lumoraSessionVersion: "s1" });
    await app.settle();
    expect(app.sendMessage).not.toHaveBeenCalled();
    hover();
    await app.settle();
    expect(app.tooltip()?.textContent).toBe("able to recover");
    app.doubleTap();
    await app.settle();
    expect(app.highlights.every((highlight) => highlight.hasAttribute("data-owh-inline-gloss"))).toBe(true);
    expect(app.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      source: "account", lumoraSessionVersion: "s1"
    }));
  });

  test("clears cached hints and requires a new gesture when the source changes", async () => {
    const app = setup();
    app.doubleTap();
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);

    app.controller.applyConfiguration({
      ...app.config, inlineGlossSource: "account", lumoraSignedIn: true, lumoraSessionVersion: "s1"
    });
    await app.settle();
    expect(app.isShown()).toBe(false);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      source: "account", lumoraSessionVersion: "s1"
    }));
  });

  test("discards an in-flight hint when the account session changes", async () => {
    const app = setup();
    const accountConfig = { ...app.config, inlineGlossSource: "account", lumoraSignedIn: true, lumoraSessionVersion: "s1" };
    app.controller.applyConfiguration(accountConfig);
    let finish!: () => void;
    app.sendMessage.mockImplementationOnce(({ items }) => new Promise((resolve) => {
      finish = () => resolve({ results: [{ id: items[0].id, gloss: "previous account hint" }] });
    }));
    app.doubleTap();
    await app.settle();
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    expect(app.isShown()).toBe(false);
    app.controller.applyConfiguration({ ...accountConfig, lumoraSessionVersion: "s2" });
    finish();
    await app.settle();
    expect(app.isShown()).toBe(false);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    await app.settle();
    expect(app.tooltip()?.textContent).toBe("able to recover");
    expect(app.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      source: "account", lumoraSessionVersion: "s2"
    }));
  });

  test("shows one gloss per hovered highlight and toggles all glosses with a modifier double-tap", async () => {
    const app = setup(2);
    const [one, two] = app.highlights;
    const inlineGlosses = () => app.highlights.filter((highlight) => highlight.hasAttribute("data-owh-inline-gloss"));
    for (const [target, term] of [[one, "resilient"], [two, "context"]] as const) {
      const pointer = { composedPath: () => [target] };
      app.window.emit("pointerover", pointer);
      await app.settle();
      expect(app.tooltip()?.getAttribute("data-owh-gloss-term")).toBe(term);
      expect(inlineGlosses()).toHaveLength(0);
      app.window.emit("pointerout", pointer);
      expect(app.tooltip()).toBeUndefined();
    }

    app.doubleTap("Meta");
    await app.settle();
    expect(inlineGlosses()).toEqual([one, two]);
    app.doubleTap("Meta");
    expect(inlineGlosses()).toHaveLength(0);
  });

  test("positions the tooltip near trusted pointer input and clears it on Escape and disable", async () => {
    const app = setup();
    const path = { composedPath: () => [app.highlight] };
    app.window.emit("pointerover", { ...path, clientX: 30, clientY: 20 });
    await app.settle();
    expect(app.tooltip()?.styles.get("left")).toBe("40px");
    expect(app.tooltip()?.styles.get("top")).toBe("44px");
    expect(app.tooltip()?.styles.get("pointer-events")).toBe("none");
    app.window.emit("pointermove", { ...path, clientX: 50, clientY: 22 });
    await app.settle();
    expect(app.tooltip()?.styles.get("left")).toBe("60px");
    app.window.emit("pointermove", { ...path, isTrusted: false, clientX: 999, clientY: 999 });
    await app.settle();
    expect(app.tooltip()?.styles.get("left")).toBe("60px");
    app.window.emit("keydown", { key: "Escape" });
    expect(app.tooltip()).toBeUndefined();
    app.window.emit("pointermove", { ...path, clientX: 55, clientY: 22 });
    await app.settle();
    expect(app.tooltip()).toBeUndefined();
    app.window.emit("pointerover", path);
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.controller.applyConfiguration({ ...app.config, inlineGlossEnabled: false });
    expect(app.tooltip()).toBeUndefined();
  });

  test("caption hover follows the cursor in the portal and uses the shared tooltip lifecycle", async () => {
    const app = setup();
    const caption = app.addCaption();
    const path = { composedPath: () => [caption.target] };
    app.window.emit("pointerover", { ...path, clientX: 120, clientY: 110 });
    await app.settle();
    expect(caption.label()?.textContent).toBe("able to recover");
    expect(caption.label()?.getAttribute("data-owh-inline-gloss-layout")).toBe("hover");
    expect(caption.label()?.styles.get("left")).toBe("130px");
    expect(caption.label()?.styles.get("top")).toBe("134px");
    expect(caption.label()?.styles.get("background")).toBe("#fafafa");
    expect(caption.label()?.getAttribute("data-owh-gloss-source")).toBe("caption");
    expect(caption.label()?.styles.get("pointer-events")).toBe("none");
    expect(app.tooltip()).toBeUndefined();

    app.window.emit("pointermove", { ...path, clientX: 150, clientY: 115 });
    await app.settle();
    expect(caption.label()?.styles.get("left")).toBe("160px");
    expect(caption.label()?.styles.get("top")).toBe("139px");
    app.window.emit("pointermove", { ...path, isTrusted: false, clientX: 900, clientY: 700 });
    await app.settle();
    expect(caption.label()?.styles.get("left")).toBe("160px");

    app.window.emit("keydown", { key: "Escape" });
    expect(caption.label()).toBeUndefined();
    app.window.emit("pointerover", { ...path, clientX: 120, clientY: 110 });
    await app.settle();
    expect(caption.label()?.textContent).toBe("able to recover");
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.window.emit("pointerout", path);
    expect(caption.label()).toBeUndefined();
  });

  test("highlighted previous-caption words keep hover support across frame updates and clear on disposal", async () => {
    const app = setup();
    const caption = app.addCaption(true);
    const path = { composedPath: () => [caption.target], clientX: 120, clientY: 110 };
    app.window.emit("pointerover", path);
    await app.settle();
    expect(caption.label()?.textContent).toBe("able to recover");
    expect(caption.label()?.getAttribute("data-owh-gloss-source")).toBe("caption-history");
    expect(caption.label()?.getAttribute("data-owh-inline-gloss-layout")).toBe("hover");
    expect(caption.label()?.styles.get("left")).toBe("130px");
    expect(caption.label()?.styles.get("top")).toBe("134px");
    app.controller.setCaptionHandles([]);
    await app.settle();
    expect(caption.label()?.textContent).toBe("able to recover");
    app.doubleTap();
    await app.settle();
    expect(caption.label()?.getAttribute("data-owh-inline-gloss-layout")).toBe("page");
    app.doubleTap();
    await app.settle();
    expect(caption.label()?.getAttribute("data-owh-inline-gloss-layout")).toBe("hover");
    app.controller.unregisterCaptionHistoryTarget(caption.handle);
    expect(caption.label()).toBeUndefined();
    expect(caption.target.hasAttribute("aria-description")).toBe(false);
    app.window.emit("pointerover", path);
    await app.settle();
    expect(caption.label()).toBeUndefined();
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("previous-caption words without highlights do not request Word Wise meanings", async () => {
    const app = setup();
    const caption = app.addCaption(true, false);
    app.window.emit("pointerover", {
      composedPath: () => [caption.target], clientX: 120, clientY: 110
    });
    await app.settle();
    expect(caption.label()).toBeUndefined();
    expect(app.sendMessage).not.toHaveBeenCalled();
  });

  test("caption show-all switches back to the hovered tooltip without another pointerover or request", async () => {
    const app = setup();
    const caption = app.addCaption();
    app.window.emit("pointerover", {
      composedPath: () => [caption.target], clientX: 120, clientY: 110
    });
    await app.settle();
    const hoverLabel = caption.label();
    app.doubleTap();
    await app.settle();
    expect(caption.label()?.getAttribute("data-owh-inline-gloss-layout")).toBe("page");
    expect(caption.label()).not.toBe(hoverLabel);
    expect(caption.label()?.styles.get("background")).toBe("transparent");
    app.doubleTap();
    await app.settle();
    expect(caption.label()?.getAttribute("data-owh-inline-gloss-layout")).toBe("hover");
    expect(caption.label()?.styles.get("left")).toBe("130px");
    expect(caption.label()?.styles.get("top")).toBe("134px");
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.controller.applyConfiguration({ ...app.config, inlineGlossEnabled: false });
    expect(caption.label()).toBeUndefined();
  });

  test("caption hover converts viewport coordinates when remounted in a scaled fullscreen portal", async () => {
    const app = setup();
    const caption = app.addCaption();
    app.window.emit("pointerover", {
      composedPath: () => [caption.target], clientX: 120, clientY: 110
    });
    await app.settle();
    const oldLabel = caption.label();
    const root = new FakeHighlight();
    app.document.documentElement.append(root);
    const viewportToLocal = vi.fn(({ left, top }: { left: number; top: number }) => ({
      p1: { x: (left - 40) / 2, y: (top - 60) / 2 }
    }));
    app.controller.setCaptionPortal({
      root,
      mountOverlay: (layer: FakeHighlight) => root.append(layer),
      viewportToLocal
    });
    await app.settle();
    const label = root.children[0]?.children[0];
    expect(label).toBe(oldLabel);
    expect(caption.root.children).toHaveLength(0);
    expect(label?.getAttribute("data-owh-inline-gloss-layout")).toBe("hover");
    expect(label?.styles.get("left")).toBe("45px");
    expect(label?.styles.get("top")).toBe("37px");
    expect(viewportToLocal).toHaveBeenCalled();
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("caption rebinding releases the old hitbox hover and listens to the replacement", async () => {
    const app = setup();
    const caption = app.addCaption();
    const oldPath = { composedPath: () => [caption.target], clientX: 120, clientY: 110 };
    app.window.emit("pointerover", oldPath);
    await app.settle();
    expect(caption.label()?.textContent).toBe("able to recover");

    const replacement = new FakeHighlight();
    replacement.setAttribute("data-owh-interaction-target", "caption-highlight");
    caption.handle.primaryElement = replacement;
    app.controller.setCaptionHandles([caption.handle]);
    await app.settle();
    expect(caption.label()).toBeUndefined();
    app.window.emit("pointerover", oldPath);
    await app.settle();
    expect(caption.label()).toBeUndefined();
    app.window.emit("pointerover", { ...oldPath, composedPath: () => [replacement] });
    await app.settle();
    expect(caption.label()?.textContent).toBe("able to recover");
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.controller.setCaptionHandles([]);
    expect(caption.label()).toBeUndefined();
  });

  test("does not show a late hover response after the pointer has left", async () => {
    const app = setup();
    let resolve!: (result: { results: Array<{ id: string; gloss: string }> }) => void;
    app.sendMessage.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pointer = { composedPath: () => [app.highlight], clientX: 30, clientY: 20 };
    app.window.emit("pointerover", pointer);
    await app.settle();
    expect(app.tooltip()?.getAttribute("data-owh-inline-gloss-state")).toBe("loading");
    expect(app.tooltip()?.styles.get("left")).toBe("40px");
    expect(app.tooltip()?.styles.get("top")).toBe("44px");
    app.window.emit("pointerout", pointer);
    expect(app.tooltip()).toBeUndefined();
    resolve({ results: [{ id: app.sendMessage.mock.calls[0][0].items[0].id, gloss: "able to recover" }] });
    await app.settle();
    expect(app.tooltip()).toBeUndefined();
    expect(app.highlight.hasAttribute("aria-description")).toBe(false);
    app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    await app.settle();
    expect(app.tooltip()?.textContent).toBe("able to recover");
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.controller.unregisterLegacyTarget(app.highlight);
    expect(app.tooltip()).toBeUndefined();
  });

  test("gives only the last hovered or clicked page-wide tip foreground priority", async () => {
    const app = setup(2);
    const [left, right] = app.highlights;
    const foreground = () => app.highlights.filter((element) => element.hasAttribute("data-owh-inline-gloss-foreground"));
    app.doubleTap();
    await app.settle();
    expect(foreground()).toEqual([]);

    app.window.emit("pointerover", { composedPath: () => [left.children[0], left] });
    expect(foreground()).toEqual([left]);
    app.window.emit("pointerout", { composedPath: () => [left], relatedTarget: right });
    expect(foreground()).toEqual([left]);
    app.window.emit("pointerover", { composedPath: () => [right] });
    expect(foreground()).toEqual([right]);
    app.window.emit("pointerout", { composedPath: () => [right] });

    // A trusted click/down can activate a different word without pointerover.
    app.window.emit("pointerdown", { composedPath: () => [left] });
    expect(foreground()).toEqual([left]);
    app.window.emit("click", { composedPath: () => [right] });
    expect(foreground()).toEqual([right]);
    for (const event of ["pointerover", "pointerdown", "click"]) {
      app.window.emit(event, { isTrusted: false, composedPath: () => [left] });
      expect(foreground()).toEqual([right]);
    }
    await app.settle();
    expect(app.sendMessage).toHaveBeenCalledTimes(1);

    app.window.emit("keydown", { key: "Escape" });
    expect(foreground()).toEqual([]);
    app.doubleTap();
    await app.settle();
    expect(foreground()).toEqual([]);
    app.window.emit("pointerover", { composedPath: () => [left] });
    expect(foreground()).toEqual([left]);
    app.controller.unregisterLegacyTarget(left);
    expect(foreground()).toEqual([]);
    app.window.emit("pointerover", { composedPath: () => [right] });
    expect(foreground()).toEqual([right]);
    app.controller.applyConfiguration({ ...app.config, inlineGlossEnabled: false });
    expect(foreground()).toEqual([]);
  });

  test.each(["blur-first", "hidden-first"])("retains page-wide DOM while hidden (%s)", async (order) => {
    const app = setup();
    app.doubleTap();
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);

    app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    expect(app.highlight.hasAttribute("data-owh-inline-gloss-foreground")).toBe(true);
    const base = app.highlight.children[0];
    if (order === "blur-first") app.window.emit("blur");
    app.document.hidden = true;
    app.document.emit("visibilitychange");
    if (order === "hidden-first") app.window.emit("blur");
    app.setIntersecting(false);
    expect(app.isShown()).toBe(true);
    expect(app.highlight.children[0]).toBe(base);
    await vi.advanceTimersByTimeAsync(2000);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    app.document.hidden = false;
    app.document.emit("visibilitychange");
    app.window.emit("focus");
    // There must be no collapsed DOM between returning and the next timer/frame.
    expect(app.isShown()).toBe(true);
    expect(app.highlight.children[0]).toBe(base);
    expect(app.highlight.hasAttribute("data-owh-inline-gloss-foreground")).toBe(true);
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.highlight.children[0]).toBe(base);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    app.doubleTap();
    expect(app.isShown()).toBe(false);
  });

  test("caches an in-flight result without rendering or scheduling work while hidden", async () => {
    const app = setup();
    let resolve!: (result: { results: Array<{ id: string; gloss: string }> }) => void;
    app.sendMessage.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    app.doubleTap();
    await app.settle();
    app.document.hidden = true;
    app.document.emit("visibilitychange");
    const id = app.sendMessage.mock.calls[0][0].items[0].id;
    resolve({ results: [{ id, gloss: "able to recover" }] });
    await app.settle();
    expect(app.isShown()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    app.document.hidden = false;
    app.document.emit("visibilitychange");
    expect(app.isShown()).toBe(true);
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("still removes page-wide DOM when disabled while hidden", async () => {
    const app = setup();
    app.doubleTap();
    await app.settle();
    app.document.hidden = true;
    app.document.emit("visibilitychange");
    expect(app.isShown()).toBe(true);
    app.controller.applyConfiguration({ ...app.config, inlineGlossEnabled: false });
    expect(app.isShown()).toBe(false);
    app.document.hidden = false;
    app.document.emit("visibilitychange");
    await app.settle();
    expect(app.isShown()).toBe(false);
  });

  test.each([["Alt", "Tab"], ["Meta", "1"]])("%s+%s does not change page-wide mode across visibility transitions", async (modifier, key) => {
    const app = setup();
    app.doubleTap();
    await app.settle();
    app.window.emit("keydown", { key: modifier });
    app.window.emit("keydown", { key });
    app.document.hidden = true;
    app.document.emit("visibilitychange");
    app.window.emit("blur");
    expect(app.isShown()).toBe(true);
    app.document.hidden = false;
    app.document.emit("visibilitychange");
    app.window.emit("focus");
    app.window.emit("keyup", { key });
    app.window.emit("keyup", { key: modifier });
    await app.settle();
    expect(app.isShown()).toBe(true);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("clears transient hover on window blur without enabling show-all on return", async () => {
    const app = setup();
    app.window.emit("pointerover", { composedPath: () => [app.highlight] });
    await app.settle();
    expect(app.isShown()).toBe(true);
    app.window.emit("blur");
    expect(app.isShown()).toBe(false);
    app.window.emit("focus");
    await app.settle();
    expect(app.isShown()).toBe(false);
  });

  test.each(["Control", "Meta"])("element blur does not unblock a %s pointer gesture", async (key) => {
    const app = setup();
    app.doubleTap(key);
    await app.settle();
    app.window.emit("keydown", { key });
    app.window.emit("pointerdown");
    app.window.emit("blur", { target: app.highlight });
    app.window.emit("keyup", { key });
    app.tap(key);
    expect(app.isShown()).toBe(true);
    app.window.emit("keydown", { key: "Escape" });
    expect(app.isShown()).toBe(false);
  });

  test.each(["blur", "visibilitychange"])("%s clears held keys and unfinished taps, not show-all", async (eventName) => {
    const app = setup();
    app.doubleTap();
    await app.settle();
    app.tap();
    app.window.emit("keydown", { key: "Control" });
    if (eventName === "blur") {
      app.window.emit("blur");
    } else {
      app.document.hidden = true;
      app.document.emit("visibilitychange");
      app.document.hidden = false;
      app.document.emit("visibilitychange");
    }
    // The key can be released outside the browser. A lone tap after returning
    // must not combine with the previous tap or leave the modifier stuck.
    app.tap();
    await app.settle();
    expect(app.isShown()).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    app.doubleTap();
    expect(app.isShown()).toBe(false);
  });

  test("ignores untrusted lifecycle resets but resets on real navigation and disable", async () => {
    const app = setup();
    app.doubleTap();
    await app.settle();
    app.window.emit("pagehide", { isTrusted: false });
    app.window.emit("blur", { isTrusted: false });
    app.document.hidden = true;
    app.document.emit("visibilitychange", { isTrusted: false });
    expect(app.isShown()).toBe(true);
    app.document.hidden = false;
    app.window.emit("pagehide");
    app.window.emit("focus");
    await app.settle();
    expect(app.isShown()).toBe(false);
    app.doubleTap();
    await app.settle();
    expect(app.isShown()).toBe(true);
    app.controller.applyConfiguration({ ...app.config, inlineGlossEnabled: false });
    app.controller.applyConfiguration(app.config);
    await app.settle();
    expect(app.isShown()).toBe(false);
  });
});
