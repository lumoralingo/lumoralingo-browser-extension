import { describe, expect, test, vi } from "vitest";
import {
  createYoutubeActivityService,
  isAllowedYoutubeActivitySender
} from "../../apps/extension/src/background/activity/youtube-activity.js";

const WATCH_SENDER = {
  frameId: 0,
  url: "https://www.youtube.com/watch?v=abc123"
};
const MESSAGE = {
  type: "OWH_RECORD_YOUTUBE_ACTIVITY",
  sessionVersion: "session-v1",
  localDate: "2026-07-25",
  activeSecondsDelta: 60
};

describe("YouTube activity worker", () => {
  test("accepts only a top-level YouTube watch sender", () => {
    expect(isAllowedYoutubeActivitySender(WATCH_SENDER)).toBe(true);
    expect(isAllowedYoutubeActivitySender({ ...WATCH_SENDER, frameId: 1 })).toBe(false);
    expect(isAllowedYoutubeActivitySender({ ...WATCH_SENDER, url: "https://youtube.com/watch?v=x" })).toBe(false);
    expect(isAllowedYoutubeActivitySender({ ...WATCH_SENDER, url: "https://www.youtube.com/shorts/x" })).toBe(false);
    expect(isAllowedYoutubeActivitySender({ ...WATCH_SENDER, url: "https://www.youtube.com.evil.test/watch" })).toBe(false);
    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "http://127.0.0.1:4173/cases/youtube-captions.html"
    })).toBe(false);
    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "http://127.0.0.1:4173/cases/youtube-captions.html"
    }, {
      isSyntheticSenderUrl: (url) =>
        url.hostname === "127.0.0.1" && url.pathname === "/cases/youtube-captions.html"
    })).toBe(true);
  });

  test("accepts a current watch tab after same-document YouTube SPA navigation", () => {
    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "https://www.youtube.com/",
      tab: { url: "https://www.youtube.com/watch?v=spa-video" }
    })).toBe(true);
    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "https://www.youtube.com/shorts/entry-video",
      tab: { url: "https://www.youtube.com/watch?v=spa-video" }
    })).toBe(true);

    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "https://www.youtube.com/",
      tab: { url: "https://www.youtube.com/" }
    })).toBe(false);
    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "https://www.youtube.com.evil.test/",
      tab: { url: "https://www.youtube.com/watch?v=spa-video" }
    })).toBe(false);
    expect(isAllowedYoutubeActivitySender({
      frameId: 0,
      url: "https://www.youtube.com/",
      tab: { url: "not a URL" }
    })).toBe(false);
  });

  test("rejects malformed payloads before reading configuration", async () => {
    const harness = createHarness();

    await expect(harness.service.recordYoutubeActivity({
      ...MESSAGE,
      localDate: "2026-02-29"
    }, WATCH_SENDER)).resolves.toEqual({ ok: false, reason: "invalid_request" });
    await expect(harness.service.recordYoutubeActivity({
      ...MESSAGE,
      activeSecondsDelta: 301
    }, WATCH_SENDER)).resolves.toEqual({ ok: false, reason: "invalid_request" });
    expect(harness.getConfig).not.toHaveBeenCalled();
    expect(harness.recordContentActivity).not.toHaveBeenCalled();
  });

  test("requires tracking to remain enabled and a matching signed-in session", async () => {
    const disabled = createHarness({ enabled: false });
    await expect(disabled.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)).resolves.toEqual({
      ok: false,
      reason: "disabled"
    });

    const signedOut = createHarness({ session: null });
    await expect(signedOut.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)).resolves.toEqual({
      ok: false,
      reason: "signed_out"
    });

    const stale = createHarness({ sessionVersion: "session-v2" });
    await expect(stale.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)).resolves.toEqual({
      ok: false,
      reason: "stale_session"
    });
  });

  test("rechecks enablement and session immediately before the authenticated post", async () => {
    const disabledBeforePost = createHarness({ configSequence: [true, false] });
    await expect(
      disabledBeforePost.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)
    ).resolves.toEqual({ ok: false, reason: "disabled" });
    expect(disabledBeforePost.recordContentActivity).not.toHaveBeenCalled();

    const changedSession = createHarness({
      sessionSequence: [session("session-v1"), session("session-v2")]
    });
    await expect(
      changedSession.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)
    ).resolves.toEqual({ ok: false, reason: "stale_session" });
    expect(changedSession.recordContentActivity).not.toHaveBeenCalled();
  });

  test("posts only fixed YouTube activity fields through the active auth session", async () => {
    const harness = createHarness({ runSession: session("session-v1", "access-refreshed") });

    await expect(harness.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)).resolves.toEqual({
      ok: true
    });
    expect(harness.createClient).toHaveBeenCalledWith("https://app.example.com");
    expect(harness.recordContentActivity).toHaveBeenCalledWith("access-refreshed", {
      localDate: "2026-07-25",
      activeSecondsDelta: 60
    });
  });

  test("normalizes unsupported and ordinary backend failures", async () => {
    const unsupported = createHarness({ requestError: Object.assign(new Error("validation"), { status: 422 }) });
    await expect(unsupported.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)).resolves.toEqual({
      ok: false,
      reason: "unsupported_backend"
    });

    const failed = createHarness({ requestError: new Error("offline") });
    await expect(failed.service.recordYoutubeActivity(MESSAGE, WATCH_SENDER)).resolves.toEqual({
      ok: false,
      reason: "request_failed"
    });
  });
});

function createHarness(options: {
  enabled?: boolean;
  configSequence?: boolean[];
  session?: ReturnType<typeof session> | null;
  sessionSequence?: Array<ReturnType<typeof session> | null>;
  sessionVersion?: string;
  runSession?: ReturnType<typeof session>;
  requestError?: Error;
} = {}) {
  const configuredSession = options.session === undefined
    ? session(options.sessionVersion ?? "session-v1")
    : options.session;
  const configs = [...(options.configSequence ?? [])];
  const sessions = [...(options.sessionSequence ?? [])];
  const getConfig = vi.fn(async () => ({
    youtubePlaybackTrackingEnabled: configs.length > 0
      ? configs.shift()
      : options.enabled ?? true
  }));
  const readLumoraSession = vi.fn(async () =>
    sessions.length > 0 ? sessions.shift() ?? null : configuredSession
  );
  const authenticatedSession = options.runSession ?? configuredSession;
  const withValidLumoraClient = vi.fn(async () => authenticatedSession
    ? { ok: true, session: authenticatedSession, client: {} }
    : { ok: false, session: null, client: null });
  const runLumoraAuthenticated = vi.fn(async (activeSession, operation) => ({
    value: await operation(options.runSession ?? activeSession),
    session: options.runSession ?? activeSession
  }));
  const recordContentActivity = vi.fn(async () => {
    if (options.requestError) {
      throw options.requestError;
    }
    return { status: "ok" };
  });
  const createClient = vi.fn(() => ({ recordContentActivity }));
  const service = createYoutubeActivityService({
    getConfig,
    lumoraSessionService: {
      readLumoraSession,
      runLumoraAuthenticated,
      withValidLumoraClient
    },
    createClient
  });

  return {
    service,
    createClient,
    getConfig,
    readLumoraSession,
    recordContentActivity
  };
}

function session(sessionVersion: string, accessToken = "access-1") {
  return {
    backendOrigin: "https://app.example.com",
    userId: "42",
    accessToken,
    sessionVersion
  };
}
