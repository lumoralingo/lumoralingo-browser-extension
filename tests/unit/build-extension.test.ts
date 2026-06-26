import { describe, expect, test } from "vitest";
import { buildConfigForMode, readBuildMode } from "../../tools/build-extension.js";

describe("extension build modes", () => {
  test("test build defaults support automation", () => {
    expect(buildConfigForMode("test")).toEqual({
      mode: "test",
      diagnosticsEnabledDefault: true,
      enableLocalhostByDefaultDefault: true,
      authTokenDefault: "test-token",
      authRefreshTokenDefault: ""
    });
  });

  test("prod build defaults protect diagnostics and site activation", () => {
    expect(buildConfigForMode("prod")).toEqual({
      mode: "prod",
      diagnosticsEnabledDefault: false,
      enableLocalhostByDefaultDefault: false,
      authTokenDefault: "",
      authRefreshTokenDefault: ""
    });
  });

  test("mode can be read from argv or environment", () => {
    expect(readBuildMode(["node", "build", "--mode=dev"], {})).toBe("dev");
    expect(readBuildMode(["node", "build"], { OWH_EXTENSION_BUILD_MODE: "prod" })).toBe("prod");
  });
});
