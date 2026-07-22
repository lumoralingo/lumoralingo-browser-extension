import { describe, expect, test } from "vitest";
import {
  findArtifactRedactionFailures,
  scanSecurityFiles
} from "../../tools/security-audit.js";

describe("security audit scanners", () => {
  test("scans runtime TypeScript and production output while allowing source test defaults", () => {
    const findings = scanSecurityFiles([
      {
        path: "apps/extension/src/build-config.js",
        text: 'globalThis.config = { authTokenDefault: "test-token" };',
        scanKnownSecrets: false
      },
      {
        path: "apps/extension/runtime-src/index.ts",
        text: "const adapter = eval(source);",
        scanKnownSecrets: true
      },
      {
        path: "apps/extension/dist/content-script.js",
        text: 'importScripts("https://example.test/remote.js"); const token = "secret-token";',
        scanKnownSecrets: true
      }
    ]);

    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "apps/extension/runtime-src/index.ts", rule: "eval" }),
        expect.objectContaining({ path: "apps/extension/dist/content-script.js", rule: "remote-import-scripts" }),
        expect.objectContaining({ path: "apps/extension/dist/content-script.js", rule: "known-test-token" })
      ])
    );
    expect(findings.some((finding) => finding.path.endsWith("src/build-config.js"))).toBe(false);
  });

  test("accepts redacted request fields", () => {
    const failures = findArtifactRedactionFailures([
      {
        path: "reports/basic/backend-requests.json",
        text: JSON.stringify({ headers: { authorization: "[redacted]", "x-api-key": "[redacted]" } })
      }
    ]);

    expect(failures).toEqual([]);
  });

  test("reports unredacted request fields without echoing their values", () => {
    const failures = findArtifactRedactionFailures([
      {
        path: "reports/basic/backend-requests.json",
        text: JSON.stringify({ headers: { authorization: "Bearer private-value" } })
      }
    ]);

    expect(failures).toEqual([
      "reports/basic/backend-requests.json: sensitive request field $.headers.authorization is not redacted."
    ]);
    expect(failures.join("\n")).not.toContain("private-value");
  });
});
