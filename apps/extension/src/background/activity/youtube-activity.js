const MAX_ACTIVITY_SECONDS = 300;
const YOUTUBE_WATCH_ORIGIN = "https://www.youtube.com";
const YOUTUBE_WATCH_PATH = "/watch";

class ActivityScopeError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "ActivityScopeError";
    this.reason = reason;
  }
}

export function createYoutubeActivityService(options) {
  const {
    getConfig,
    lumoraSessionService,
    createClient,
    isSyntheticSenderUrl
  } = options;
  const {
    readLumoraSession,
    runLumoraAuthenticated,
    withValidLumoraClient
  } = lumoraSessionService;

  function isAllowedSender(sender) {
    return isAllowedYoutubeActivitySender(sender, { isSyntheticSenderUrl });
  }

  async function recordYoutubeActivity(message, sender) {
    if (!isAllowedSender(sender)) {
      return rejected("sender_not_allowed");
    }

    const input = parseActivityInput(message);
    if (!input) {
      return rejected("invalid_request");
    }

    const initialConfig = await getConfig();
    if (!initialConfig.youtubePlaybackTrackingEnabled) {
      return rejected("disabled");
    }

    const initialSession = await readLumoraSession();
    if (!initialSession) {
      return rejected("signed_out");
    }
    if (String(initialSession.sessionVersion ?? "") !== input.sessionVersion) {
      return rejected("stale_session");
    }

    const authenticated = await withValidLumoraClient();
    if (!authenticated.ok || !authenticated.session) {
      return rejected("signed_out");
    }
    if (String(authenticated.session.sessionVersion ?? "") !== input.sessionVersion) {
      return rejected("stale_session");
    }

    try {
      await runLumoraAuthenticated(authenticated.session, async (activeSession) => {
        await assertCurrentScope(activeSession, input.sessionVersion);
        const client = createClient(activeSession.backendOrigin);
        return client.recordContentActivity(activeSession.accessToken, {
          localDate: input.localDate,
          activeSecondsDelta: input.activeSecondsDelta
        });
      });
      return { ok: true };
    } catch (error) {
      if (error instanceof ActivityScopeError) {
        return rejected(error.reason);
      }
      return rejected(requestFailureReason(error));
    }
  }

  async function assertCurrentScope(activeSession, expectedSessionVersion) {
    const [config, storedSession] = await Promise.all([getConfig(), readLumoraSession()]);
    if (!config.youtubePlaybackTrackingEnabled) {
      throw new ActivityScopeError("disabled");
    }
    if (!storedSession) {
      throw new ActivityScopeError("signed_out");
    }
    if (
      String(activeSession?.sessionVersion ?? "") !== expectedSessionVersion ||
      String(storedSession.sessionVersion ?? "") !== expectedSessionVersion
    ) {
      throw new ActivityScopeError("stale_session");
    }
  }

  return Object.freeze({
    isAllowedSender,
    recordYoutubeActivity
  });
}

export function isAllowedYoutubeActivitySender(sender, options = {}) {
  if (sender?.frameId !== 0 || typeof sender?.url !== "string") {
    return false;
  }

  const documentUrl = parseUrl(sender.url);
  if (!documentUrl) {
    return false;
  }

  if (
    typeof options.isSyntheticSenderUrl === "function" &&
    options.isSyntheticSenderUrl(documentUrl)
  ) {
    return true;
  }

  if (isExactYoutubeWatchUrl(documentUrl)) {
    return true;
  }

  // Chrome keeps MessageSender.url pinned to the document's initial URL across
  // YouTube History API navigation. The tab URL reflects the current SPA route.
  if (documentUrl.origin !== YOUTUBE_WATCH_ORIGIN) {
    return false;
  }
  return isExactYoutubeWatchUrl(parseUrl(sender?.tab?.url));
}

function parseUrl(value) {
  if (typeof value !== "string") {
    return null;
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isExactYoutubeWatchUrl(url) {
  return Boolean(
    url &&
    url.origin === YOUTUBE_WATCH_ORIGIN &&
    url.pathname === YOUTUBE_WATCH_PATH
  );
}

function parseActivityInput(message) {
  const sessionVersion = typeof message?.sessionVersion === "string"
    ? message.sessionVersion.trim()
    : "";
  const localDate = message?.localDate;
  const activeSecondsDelta = message?.activeSecondsDelta;
  if (
    !sessionVersion ||
    sessionVersion.length > 128 ||
    !isValidLocalDate(localDate) ||
    !Number.isSafeInteger(activeSecondsDelta) ||
    activeSecondsDelta < 1 ||
    activeSecondsDelta > MAX_ACTIVITY_SECONDS
  ) {
    return null;
  }
  return { sessionVersion, localDate, activeSecondsDelta };
}

function isValidLocalDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function requestFailureReason(error) {
  const status = Number(error?.status);
  if (status === 404 || status === 405 || status === 422) {
    return "unsupported_backend";
  }
  if (status === 401 || error?.category === "signed_out") {
    return "signed_out";
  }
  return "request_failed";
}

function rejected(reason) {
  return { ok: false, reason };
}
