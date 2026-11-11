import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error Extension worker helpers are shipped as browser-native JS modules.
import { authorizationWindowBounds, launchExtensionWebAuthFlow } from "../../apps/extension/src/background/session/authorization-window.js";

const requestUrl = "http://localhost:5173/auth/extension/authorize?state=attempt-state&code_challenge=challenge";
const screen = { left: 0, top: 0, width: 1920, height: 1080 };
const callback = "https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.chromiumapp.org/oauth/callback?code=result";
type Tab = { windowId: number; url?: string; pendingUrl?: string };
type Window = { id: number; type: string; tabs?: Tab[] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function event<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>();
  return {
    listeners,
    addListener: (listener: (...args: Args) => void) => listeners.add(listener),
    removeListener: (listener: (...args: Args) => void) => listeners.delete(listener),
    emit: (...args: Args) => { for (const listener of listeners) listener(...args); }
  };
}

function setup() {
  const flow = deferred<string>();
  const windows = new Map<number, Window>();
  const onCreated = event<[Window]>();
  const tabCreated = event<[Tab]>();
  const tabUpdated = event<[number, object, Tab]>();
  const get = vi.fn(async (id: number) => windows.get(id));
  const update = vi.fn(async () => ({}));
  const launch = vi.fn((_details: { url: string; interactive: boolean }) => flow.promise);
  vi.stubGlobal("chrome", {
    identity: { launchWebAuthFlow: launch },
    windows: { onCreated, get, update },
    tabs: { onCreated: tabCreated, onUpdated: tabUpdated }
  });
  const result = launchExtensionWebAuthFlow(requestUrl, screen);
  const launchedUrl = new URL(launch.mock.calls[0][0].url);
  const rewrittenUrl = `${launchedUrl.origin}${launchedUrl.pathname}?transaction=opaque${launchedUrl.hash}`;
  const observerCount = () => onCreated.listeners.size + tabCreated.listeners.size + tabUpdated.listeners.size;
  return { flow, windows, get, update, launch, onCreated, tabCreated, tabUpdated,
    result, launchedUrl, rewrittenUrl, observerCount };
}

afterEach(() => vi.unstubAllGlobals());

describe("authorization popup sizing", () => {
  test("centers a portrait window and fits the available work area, including a secondary monitor", () => {
    expect(authorizationWindowBounds(screen)).toEqual({ width: 560, height: 640, left: 680, top: 220 });
    expect(authorizationWindowBounds({ left: -1280, top: -60, width: 1280, height: 600 }))
      .toEqual({ width: 560, height: 568, left: -920, top: -44 });
    expect(authorizationWindowBounds({ left: 0, top: 0, width: 500, height: 600 }))
      .toEqual({ width: 468, height: 568, left: 16, top: 16 });
    expect(authorizationWindowBounds(undefined)).toEqual({ width: 560, height: 640 });
  });

  test("sizes only the matching popup after tab attachment and the transaction URL rewrite, once", async () => {
    const app = setup();
    expect(app.launchedUrl.search).toBe(new URL(requestUrl).search);
    expect(app.launchedUrl.hash).toMatch(/^#extension-window=[a-f0-9-]{36}$/);
    for (const [id, type, url] of [
      [1, "normal", app.rewrittenUrl],
      [2, "popup", app.rewrittenUrl.replace("localhost:5173", "unrelated.example")],
      [3, "popup", app.rewrittenUrl.replace("/auth/extension/authorize", "/other")],
      [4, "popup", app.rewrittenUrl.replace(app.launchedUrl.hash, "#extension-window=another-attempt")]
    ] as const) {
      app.windows.set(id, { id, type, tabs: [{ windowId: id, url }] });
      app.onCreated.emit({ id, type });
      app.tabUpdated.emit(id, {}, { windowId: id, url });
    }
    app.windows.set(5, { id: 5, type: "popup", tabs: [] });
    app.onCreated.emit({ id: 5, type: "popup" });
    await Promise.resolve();
    expect(app.update).not.toHaveBeenCalled();

    const tab = { windowId: 5, url: app.rewrittenUrl };
    app.windows.set(5, { id: 5, type: "popup", tabs: [tab] });
    app.tabCreated.emit(tab);
    app.tabUpdated.emit(5, {}, tab);
    await vi.waitFor(() => expect(app.update).toHaveBeenCalledExactlyOnceWith(5, {
      state: "normal", width: 560, height: 640, left: 680, top: 220
    }));
    expect(app.observerCount()).toBe(0);
    app.flow.resolve(callback);
    await expect(app.result).resolves.toBe(callback);
  });

  test("keeps the identity result when Chrome refuses a resize", async () => {
    const app = setup();
    app.update.mockRejectedValueOnce(new Error("Cannot resize"));
    app.windows.set(5, { id: 5, type: "popup", tabs: [{ windowId: 5, pendingUrl: app.launchedUrl.href }] });
    app.onCreated.emit({ id: 5, type: "popup" });
    await vi.waitFor(() => expect(app.update).toHaveBeenCalledTimes(1));
    app.flow.resolve(callback);
    await expect(app.result).resolves.toBe(callback);
    expect(app.observerCount()).toBe(0);
  });

  test("removes observers on cancellation and ignores a late window lookup", async () => {
    const app = setup();
    const lookup = deferred<Window>();
    app.get.mockImplementationOnce(() => lookup.promise);
    app.onCreated.emit({ id: 5, type: "popup" });
    const rejection = expect(app.result).rejects.toThrow("User cancelled");
    app.flow.reject(new Error("User cancelled"));
    await rejection;
    lookup.resolve({ id: 5, type: "popup", tabs: [{ windowId: 5, url: app.rewrittenUrl }] });
    await Promise.resolve();
    expect(app.observerCount()).toBe(0);
    expect(app.update).not.toHaveBeenCalled();
  });
});
