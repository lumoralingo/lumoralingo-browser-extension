const DEFAULT_CONFIG = {
  backendBaseUrl: "http://127.0.0.1:5123/v1",
  authToken: "test-token",
  diagnosticsEnabled: true,
  enableLocalhostByDefault: true,
  enableAllSites: false,
  lookupTimeoutMs: 900
};

const lookupCache = new Map();

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  const nextConfig = {};
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    if (existing[key] === undefined) {
      nextConfig[key] = value;
    }
  }
  if (Object.keys(nextConfig).length > 0) {
    await chrome.storage.local.set(nextConfig);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((response) => sendResponse(response))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    });
  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "OWH_GET_CONFIG":
      return { ok: true, config: publicConfig(await getConfig()) };
    case "OWH_GET_WORDBOOK":
      return getWordbook(message.site ?? sender.tab?.url ?? "");
    case "OWH_LOOKUP":
      return lookupWord(message);
    case "OWH_TEST_CONNECTION":
      return testConnection();
    case "OWH_CLEAR_CACHE":
      lookupCache.clear();
      return { ok: true };
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

async function getConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  return { ...DEFAULT_CONFIG, ...stored };
}

function publicConfig(config) {
  return {
    backendBaseUrl: config.backendBaseUrl,
    diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
    enableLocalhostByDefault: Boolean(config.enableLocalhostByDefault),
    enableAllSites: Boolean(config.enableAllSites)
  };
}

async function getWordbook(site) {
  const config = await getConfig();
  if (!isSiteEnabled(site, config)) {
    return {
      ok: false,
      disabled: true,
      diagnosticsEnabled: false,
      error: "Site is not enabled."
    };
  }

  const startedAt = performance.now();
  const url = new URL(`${trimTrailingSlash(config.backendBaseUrl)}/wordbook`);
  url.searchParams.set("lang", "en");
  url.searchParams.set("site", site);

  const response = await fetch(url, {
    method: "GET",
    headers: authHeaders(config)
  });
  const elapsedMs = performance.now() - startedAt;
  const body = await safeJson(response);

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
      wordbookFetchMs: elapsedMs,
      error: body?.message ?? body?.error ?? response.statusText
    };
  }

  return {
    ok: true,
    diagnosticsEnabled: Boolean(config.diagnosticsEnabled),
    wordbookFetchMs: elapsedMs,
    wordbook: body
  };
}

async function lookupWord(message) {
  const config = await getConfig();
  const canonical = String(message.canonical ?? message.word ?? "").toLocaleLowerCase("en-US");
  const cacheKey = `${canonical}|${message.provider ?? "mock"}`;

  if (lookupCache.has(cacheKey)) {
    return {
      ok: true,
      cacheHit: true,
      result: lookupCache.get(cacheKey)
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(config.lookupTimeoutMs));
  const startedAt = performance.now();

  try {
    const response = await fetch(`${trimTrailingSlash(config.backendBaseUrl)}/lookup`, {
      method: "POST",
      headers: {
        ...authHeaders(config),
        "content-type": "application/json"
      },
      body: JSON.stringify({
        word: canonical,
        lang: "en",
        sentence: message.context ?? "",
        provider: message.provider ?? "mock"
      }),
      signal: controller.signal
    });
    const elapsedMs = performance.now() - startedAt;
    const body = await safeJson(response);

    if (!response.ok) {
      return {
        ok: false,
        cacheHit: false,
        status: response.status,
        elapsedMs,
        error: body?.message ?? body?.error ?? response.statusText
      };
    }

    lookupCache.set(cacheKey, body);
    return {
      ok: true,
      cacheHit: false,
      elapsedMs,
      result: body
    };
  } catch (error) {
    return {
      ok: false,
      cacheHit: false,
      status: error?.name === "AbortError" ? "timeout" : "network-error",
      elapsedMs: performance.now() - startedAt,
      error: error instanceof Error ? error.message : String(error)
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function testConnection() {
  const config = await getConfig();
  const response = await fetch(`${trimTrailingSlash(config.backendBaseUrl.replace(/\/v1$/, ""))}/__health`);
  return {
    ok: response.ok,
    status: response.status
  };
}

function isSiteEnabled(site, config) {
  if (config.enableAllSites) {
    return true;
  }

  try {
    const url = new URL(site);
    return Boolean(config.enableLocalhostByDefault && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
  } catch {
    return false;
  }
}

function authHeaders(config) {
  return config.authToken
    ? {
        authorization: `Bearer ${config.authToken}`
      }
    : {};
}

function trimTrailingSlash(value) {
  return String(value).replace(/\/$/, "");
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
