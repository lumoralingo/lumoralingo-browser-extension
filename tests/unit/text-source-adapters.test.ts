import { describe, expect, test } from "vitest";
import {
  YouTubeCaptionAdapter,
  decideYouTubeSupport,
  type PageContext
} from "../../packages/text-source-adapters/src/index.js";

interface PageContextOptions {
  protocol?: string;
  hostname?: string;
  pathname?: string;
  search?: string;
  isTopFrame?: boolean;
  siteEnabled?: boolean;
  youtubeCaptionsEnabled?: boolean;
}

function pageContext(options: PageContextOptions = {}): PageContext {
  const protocol = options.protocol ?? "https:";
  const hostname = options.hostname ?? "www.youtube.com";
  const pathname = options.pathname ?? "/watch";
  const search = options.search ?? "?v=fixture-video";
  return {
    window: {} as Window,
    document: {} as Document,
    location: {
      href: `${protocol}//${hostname}${pathname}${search}`,
      protocol,
      hostname,
      pathname,
      search
    },
    isTopFrame: options.isTopFrame ?? true,
    buildMode: "test",
    pageGeneration: 1,
    siteEnabled: options.siteEnabled ?? true,
    features: { youtubeCaptionsEnabled: options.youtubeCaptionsEnabled ?? true },
    signal: new AbortController().signal
  };
}

describe("YouTube text source activation config", () => {
  test("accepts only the exact top-frame HTTPS YouTube watch route", () => {
    expect(decideYouTubeSupport(pageContext())).toEqual({ supported: true, activation: "live" });
    expect(decideYouTubeSupport(pageContext({ protocol: "http:" }))).toEqual({
      supported: false,
      reason: "unsupported-protocol"
    });
    expect(decideYouTubeSupport(pageContext({ hostname: "youtube.com" }))).toEqual({
      supported: false,
      reason: "unsupported-host"
    });
    expect(decideYouTubeSupport(pageContext({ hostname: "music.youtube.com" }))).toEqual({
      supported: false,
      reason: "unsupported-host"
    });
    expect(decideYouTubeSupport(pageContext({ pathname: "/shorts/fixture-video" }))).toEqual({
      supported: false,
      reason: "unsupported-path"
    });
    expect(decideYouTubeSupport(pageContext({ isTopFrame: false }))).toEqual({
      supported: false,
      reason: "not-top-frame"
    });
  });

  test("requires both site access and the YouTube feature flag", () => {
    expect(decideYouTubeSupport(pageContext({ siteEnabled: false }))).toEqual({
      supported: false,
      reason: "site-disabled"
    });
    expect(decideYouTubeSupport(pageContext({ youtubeCaptionsEnabled: false }))).toEqual({
      supported: false,
      reason: "feature-disabled"
    });
  });

  test("uses the structured source contract without a DOM-mutating highlight stub", () => {
    const adapter = new YouTubeCaptionAdapter();

    expect(adapter.canHandle(pageContext())).toEqual({ supported: true, activation: "live" });
    expect("highlight" in adapter).toBe(false);
    expect("observe" in adapter).toBe(false);
  });
});
