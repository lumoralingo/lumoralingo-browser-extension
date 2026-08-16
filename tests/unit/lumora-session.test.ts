import { describe, expect, test } from "vitest";
import {
  LumoraApiError,
  isTerminalLumoraRefreshError
} from "../../packages/lumoralingo-api/src/index.js";

describe("Lumora session refresh failure policy", () => {
  test("clears the session only when refresh credentials are explicitly rejected", () => {
    expect(
      isTerminalLumoraRefreshError(
        new LumoraApiError("auth_failed", "Refresh token is invalid.", 401)
      )
    ).toBe(true);
    expect(
      isTerminalLumoraRefreshError(
        new LumoraApiError("account_unavailable", "Account is unavailable.", 403)
      )
    ).toBe(true);
  });

  test("preserves the session for retryable transport and backend failures", () => {
    expect(
      isTerminalLumoraRefreshError(
        new LumoraApiError("network", "Request timed out.")
      )
    ).toBe(false);
    expect(
      isTerminalLumoraRefreshError(
        new LumoraApiError("network", "Backend is unavailable.", 503)
      )
    ).toBe(false);
    expect(
      isTerminalLumoraRefreshError(
        new LumoraApiError("protocol", "Backend returned malformed JSON.", 200)
      )
    ).toBe(false);
    expect(isTerminalLumoraRefreshError(new Error("Failed to fetch"))).toBe(false);
  });
});
