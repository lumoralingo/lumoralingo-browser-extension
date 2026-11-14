import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import { startMockBackend } from "../../apps/mock-backend/src/server.js";
import {
  createExtensionAuthorizationRequest,
  readExtensionAuthorizationCode,
  LumoraAuthClient
} from "../../packages/lumoralingo-api/src/index.js";

const callback = "https://oepfaknlnkaiomcgnmllleebdedfbajh.chromiumapp.org/oauth/callback";
const code = "c".repeat(43);
const tokenResponse = () => new Response(JSON.stringify({
  access_token: "access", refresh_token: "refresh", token_type: "bearer", expires_in: 900
}), { headers: { "content-type": "application/json" } });

describe("extension authorization", () => {
  test("binds each attempt to fresh state and a SHA-256 challenge without exposing the verifier", async () => {
    const first = await createExtensionAuthorizationRequest("http://localhost:5173", callback);
    const second = await createExtensionAuthorizationRequest("http://localhost:5173", callback);
    const url = new URL(first.url);
    expect(url.origin + url.pathname).toBe("http://localhost:5173/auth/extension/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "lumoralingo-extension", redirect_uri: callback, response_type: "code",
      code_challenge_method: "S256", state: first.state,
      code_challenge: createHash("sha256").update(first.verifier).digest("base64url")
    });
    expect(first.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.url).not.toContain(first.verifier);
    expect(first.state).not.toBe(second.state);
    expect(first.verifier).not.toBe(second.verifier);
    expect(readExtensionAuthorizationCode(`${callback}?code=${code}&state=${first.state}`, first)).toBe(code);
  });

  test("the mock website explicitly clears the authorization window fragment on redirect", async () => {
    const backend = await startMockBackend({ port: 0 });
    try {
      const request = await createExtensionAuthorizationRequest(backend.baseUrl, callback);
      const authorizationUrl = new URL(request.url);
      authorizationUrl.hash = "extension-window=test-attempt";
      const response = await fetch(authorizationUrl, { redirect: "manual" });
      expect(response.status).toBe(302);
      const location = response.headers.get("location")!;
      // A Location without any fragment inherits the request's fragment in
      // the browser. An explicit empty fragment prevents that inheritance.
      expect(location.endsWith("#")).toBe(true);
      const returnedCode = readExtensionAuthorizationCode(location, request);
      const client = new LumoraAuthClient({ backendOrigin: backend.baseUrl });
      await expect(client.exchangeExtensionCode(returnedCode, request)).resolves.toMatchObject({
        tokenType: "bearer"
      });
    } finally {
      await backend.close();
    }
  });

  test("rejects mismatched origins, paths, state, duplicates, expired attempts and malformed codes", async () => {
    const request = await createExtensionAuthorizationRequest("http://localhost:5173", callback);
    const query = `?code=${code}&state=${request.state}`;
    for (const invalid of [
      `https://attacker.example/oauth/callback${query}`,
      `${callback}/extra${query}`,
      `${callback}${query}&state=${request.state}`,
      `${callback}${query}&code=${code}`,
      `${callback}?error=access_denied&state=wrong`,
      `${callback}${query}#fragment`,
      `${callback}?code=short&state=${request.state}`
    ]) {
      expect(() => readExtensionAuthorizationCode(invalid, request)).toThrow();
    }
    expect(() => readExtensionAuthorizationCode(`${callback}${query}`, { ...request, expiresAt: 0 })).toThrow();
    expect(() => readExtensionAuthorizationCode(`${callback}?error=access_denied&state=${request.state}`, request))
      .toThrow(expect.objectContaining({ category: "auth_cancelled" }));
  });

  test("exchanges and rotates using form bodies without website cookies or redirects, and revokes independently", async () => {
    const request = await createExtensionAuthorizationRequest("http://localhost:5173", callback);
    const requests: Array<{ url: string; fields: Record<string, string> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      expect(init?.cache).toBe("no-store");
      expect(new Headers(init?.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
      requests.push({ url, fields: Object.fromEntries(new URLSearchParams(String(init?.body))) });
      return url.endsWith("/revoke") ? new Response(null, { status: 204 }) : tokenResponse();
    });
    const client = new LumoraAuthClient({ backendOrigin: "http://localhost:5173", fetchImpl });
    await client.exchangeExtensionCode(code, request);
    await Promise.all([client.refreshExtension("first-refresh"), client.refreshExtension("first-refresh")]);
    await client.revokeExtension("current-refresh");
    expect(requests).toEqual([
      { url: "http://localhost:5173/api/auth/extension/token", fields: {
        client_id: "lumoralingo-extension", grant_type: "authorization_code", code,
        redirect_uri: callback, code_verifier: request.verifier
      } },
      { url: "http://localhost:5173/api/auth/extension/token", fields: {
        client_id: "lumoralingo-extension", grant_type: "refresh_token", refresh_token: "first-refresh"
      } },
      { url: "http://localhost:5173/api/auth/extension/revoke", fields: {
        client_id: "lumoralingo-extension", token: "current-refresh"
      } }
    ]);
  });

  test("classifies invalid grants without surfacing server payload secrets", async () => {
    const client = new LumoraAuthClient({ backendOrigin: "http://localhost:5173", fetchImpl: async () =>
      new Response(JSON.stringify({ error: "invalid_grant", detail: "secret-response" }), { status: 400 })
    });
    await expect(client.refreshExtension("old-refresh")).rejects.toMatchObject({ category: "auth_failed", status: 400 });
    await expect(client.refreshExtension("old-refresh")).rejects.not.toThrow("secret-response");
  });
});
