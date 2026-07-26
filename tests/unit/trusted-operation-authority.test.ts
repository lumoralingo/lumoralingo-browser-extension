import { describe, expect, test } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { createTrustedOperationAuthority } from "../../apps/extension/src/content/interaction/trusted-operation-authority.js";

describe("trusted operation authority", () => {
  test("issues one-shot capabilities only for trusted input", () => {
    let now = 10;
    const authority = createTrustedOperationAuthority({ maxAgeMs: 20, now: () => now });

    expect(authority.issue({ isTrusted: false }, "lookup")).toBeNull();
    const capability = authority.issue({ isTrusted: true }, "lookup");
    expect(authority.isValid(capability, "lookup")).toBe(true);
    expect(authority.isValid(capability, "learning")).toBe(false);
    expect(authority.consume(capability, "lookup")).toBe(true);
    expect(authority.consume(capability, "lookup")).toBe(false);

    const expired = authority.issue({ isTrusted: true }, "learning");
    now = 31;
    expect(authority.isValid(expired, "learning")).toBe(false);
  });
});
