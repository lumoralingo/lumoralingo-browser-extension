import { extensionI18n, translate } from "../../i18n.js";

export const CONTEXT_MENU_DISABLE_SITE_ID = "owh-disable-highlighting-site";

export function createSiteAccessService(options) {
  const { ensureConfigReady, getConfig, clearMemoryLookupCache } = options;

  function registerContextMenus() {
    if (!chrome.contextMenus?.removeAll || !chrome.contextMenus?.create) {
      return;
    }
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create(
        {
          id: CONTEXT_MENU_DISABLE_SITE_ID,
          title: extensionI18n.t("contextMenu.disable"),
          enabled: true,
          contexts: ["page"]
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    });
  }

  async function updateContextMenuForSite(site) {
    await ensureConfigReady();
    if (!chrome.contextMenus?.update) {
      return;
    }
    const config = await getConfig();
    const hostname = hostnameForSite(site);
    if (!hostname) {
      chrome.contextMenus.update(
        CONTEXT_MENU_DISABLE_SITE_ID,
        { title: translate(config.uiLocale, "contextMenu.disable"), enabled: false },
        () => {
          void chrome.runtime.lastError;
          chrome.contextMenus?.refresh?.();
        }
      );
      return;
    }

    const isBlocked = arrayOfStrings(config.siteBlocklist).includes(hostname);
    chrome.contextMenus.update(
      CONTEXT_MENU_DISABLE_SITE_ID,
      {
        title: translate(
          config.uiLocale,
          isBlocked ? "contextMenu.enable" : "contextMenu.disable"
        ),
        enabled: true
      },
      () => {
        void chrome.runtime.lastError;
        chrome.contextMenus?.refresh?.();
      }
    );
  }

  async function toggleHighlightingForSite(site, tabId) {
    await ensureConfigReady();
    const hostname = hostnameForSite(site);
    if (!hostname) {
      return { ok: false, status: "site-unavailable" };
    }
    const config = await getConfig();
    return arrayOfStrings(config.siteBlocklist).includes(hostname)
      ? enableHighlightingForSite(site, tabId)
      : disableHighlightingForSite(site, tabId);
  }

  async function disableHighlightingForSite(site, tabId) {
    await ensureConfigReady();
    const hostname = hostnameForSite(site);
    if (!hostname) {
      return { ok: false, status: "site-unavailable" };
    }
    const config = await getConfig();
    const siteBlocklist = uniqueStrings([...arrayOfStrings(config.siteBlocklist), hostname]).sort();
    await chrome.storage.local.set({ siteBlocklist });
    clearMemoryLookupCache();
    await updateContextMenuForSite(site);
    if (typeof tabId === "number") {
      chrome.tabs?.sendMessage?.(tabId, { type: "OWH_SITE_HIGHLIGHTING_DISABLED", host: hostname }, () => {
        void chrome.runtime.lastError;
      });
    }
    return { ok: true, action: "disabled", host: hostname, siteBlocklist };
  }

  async function enableHighlightingForSite(site, tabId) {
    await ensureConfigReady();
    const hostname = hostnameForSite(site);
    if (!hostname) {
      return { ok: false, status: "site-unavailable" };
    }
    const config = await getConfig();
    const siteBlocklist = arrayOfStrings(config.siteBlocklist).filter((host) => host !== hostname).sort();
    const localhostEnabled =
      config.enableLocalhostByDefault && (hostname === "127.0.0.1" || hostname === "localhost");
    const siteAllowlist = config.enableAllSites || localhostEnabled
      ? arrayOfStrings(config.siteAllowlist)
      : uniqueStrings([...arrayOfStrings(config.siteAllowlist), hostname]).sort();
    await chrome.storage.local.set({ siteAllowlist, siteBlocklist });
    clearMemoryLookupCache();
    await updateContextMenuForSite(site);
    if (typeof tabId === "number") {
      chrome.tabs?.sendMessage?.(tabId, { type: "OWH_SITE_HIGHLIGHTING_ENABLED", host: hostname }, () => {
        void chrome.runtime.lastError;
      });
    }
    return { ok: true, action: "enabled", host: hostname, siteAllowlist, siteBlocklist };
  }

  function isSiteEnabled(site, config) {
    try {
      const url = new URL(site);
      const blocklist = arrayOfStrings(config.siteBlocklist);
      if (blocklist.includes(url.hostname)) {
        return false;
      }
      if (config.enableAllSites) {
        return true;
      }
      if (config.enableLocalhostByDefault && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) {
        return true;
      }
      return arrayOfStrings(config.siteAllowlist).includes(url.hostname);
    } catch {
      return false;
    }
  }

  return Object.freeze({
    disableHighlightingForSite,
    enableHighlightingForSite,
    isSiteEnabled,
    registerContextMenus,
    toggleHighlightingForSite,
    updateContextMenuForSite
  });
}

function hostnameForSite(site) {
  try {
    const url = new URL(site);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : "";
  } catch {
    return "";
  }
}

function arrayOfStrings(value) {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

function uniqueStrings(value) {
  return Array.from(new Set(value));
}
