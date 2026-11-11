const AUTH_WINDOW_WIDTH = 560;
const AUTH_WINDOW_HEIGHT = 640;
const SCREEN_MARGIN = 16;

export function authorizationWindowBounds(screen) {
  const { left, top, width, height } = screen ?? {};
  if (![left, top, width, height].every(Number.isFinite) || width < 320 || height < 320) {
    return { width: AUTH_WINDOW_WIDTH, height: AUTH_WINDOW_HEIGHT };
  }
  const windowWidth = Math.min(AUTH_WINDOW_WIDTH, Math.floor(width) - SCREEN_MARGIN * 2);
  const windowHeight = Math.min(AUTH_WINDOW_HEIGHT, Math.floor(height) - SCREEN_MARGIN * 2);
  return {
    width: windowWidth,
    height: windowHeight,
    left: Math.round(left + (width - windowWidth) / 2),
    top: Math.round(top + (height - windowHeight) / 2)
  };
}

export async function launchExtensionWebAuthFlow(url, screen) {
  const authorizationUrl = new URL(url);
  // The website retains this non-credential marker while replacing the request
  // URL with its tab-local transaction. Chrome may show the popup after that.
  authorizationUrl.hash = `extension-window=${crypto.randomUUID()}`;
  const stopObserving = observeAuthorizationWindow(authorizationUrl, authorizationWindowBounds(screen));
  try {
    return await chrome.identity.launchWebAuthFlow({ url: authorizationUrl.href, interactive: true });
  } finally {
    stopObserving();
  }
}

function observeAuthorizationWindow(authorizationUrl, bounds) {
  const windows = chrome.windows;
  const tabs = chrome.tabs;
  if (!windows?.onCreated || !windows.get || !windows.update) return () => {};
  let stopped = false;

  function stop() {
    stopped = true;
    windows.onCreated.removeListener(onWindowCreated);
    tabs?.onCreated?.removeListener(onTabCreated);
    tabs?.onUpdated?.removeListener(onTabUpdated);
  }

  function matches(tab) {
    return [tab?.url, tab?.pendingUrl].some((value) => {
      if (!value) return false;
      try {
        const candidate = new URL(value);
        return candidate.origin === authorizationUrl.origin &&
          candidate.pathname === authorizationUrl.pathname &&
          candidate.hash === authorizationUrl.hash;
      } catch {
        return false;
      }
    });
  }

  async function resize(windowId) {
    if (stopped || !Number.isInteger(windowId) || windowId < 0) return;
    try {
      const candidate = await windows.get(windowId, { populate: true });
      if (stopped || candidate.type !== "popup" || !candidate.tabs?.some(matches)) return;
      // Stop before the async update: several window/tab events may refer to
      // this popup. Never resize it again after the user adjusts its bounds.
      stop();
      await windows.update(windowId, { state: "normal", ...bounds });
    } catch {
      // Sizing is optional. Closing a window or an unavailable windows API must
      // not interrupt Chrome's redirect handling or the authorization result.
    }
  }

  function onWindowCreated(window) {
    if (window.type === "popup") void resize(window.id);
  }
  function onTabCreated(tab) {
    if (matches(tab)) void resize(tab.windowId);
  }
  function onTabUpdated(_tabId, _change, tab) {
    if (matches(tab)) void resize(tab.windowId);
  }

  windows.onCreated.addListener(onWindowCreated);
  // Window creation can precede tab attachment. Tab events cover that race and
  // URL changes while Chrome finishes making the auth WebContents visible.
  tabs?.onCreated?.addListener(onTabCreated);
  tabs?.onUpdated?.addListener(onTabUpdated);
  return stop;
}
