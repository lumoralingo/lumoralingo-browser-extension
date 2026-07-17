import { describe, expect, test, vi } from "vitest";
import {
  LumoraApiError,
  LumoraAuthClient,
  buildEffectiveHighlightSets,
  buildHighlightSnapshotCache,
  buildSession,
  buildWordbookFromHighlightSnapshot,
  countHighlightSnapshot,
  normalizeBackendOrigin,
  parseHighlightStateResponse,
  parseTokenResponse,
  parseUserResponse,
  publicHighlightCache,
  sessionIdentity,
  shouldRefreshAccessToken,
  toPublicSession
} from "../../packages/lumoralingo-api/src/index.js";

describe("normalizeBackendOrigin", () => {
  test("accepts https origin and strips trailing slash via URL.origin", () => {
    expect(normalizeBackendOrigin("https://app.example.com/")).toBe("https://app.example.com");
  });

  test("allows http localhost", () => {
    expect(normalizeBackendOrigin("http://127.0.0.1:8000")).toBe("http://127.0.0.1:8000");
  });

  test("rejects path, credentials, and non-https remote http", () => {
    expect(() => normalizeBackendOrigin("https://app.example.com/api")).toThrow(LumoraApiError);
    expect(() => normalizeBackendOrigin("https://user:pass@app.example.com")).toThrow(LumoraApiError);
    expect(() => normalizeBackendOrigin("http://app.example.com")).toThrow(LumoraApiError);
  });
});

describe("token and user parsing", () => {
  test("parses snake_case token pair", () => {
    expect(
      parseTokenResponse({
        access_token: "a",
        refresh_token: "r",
        token_type: "bearer",
        expires_in: 3600
      })
    ).toEqual({
      accessToken: "a",
      refreshToken: "r",
      tokenType: "bearer",
      expiresIn: 3600
    });
  });

  test("builds identity-scoped session and public view", () => {
    const session = buildSession({
      backendOrigin: "https://app.example.com",
      user: { id: "42", email: "user@example.com", isActive: true },
      tokens: {
        accessToken: "a",
        refreshToken: "r",
        tokenType: "bearer",
        expiresIn: 60
      },
      now: 1_000_000
    });

    expect(sessionIdentity(session.backendOrigin, session.userId)).toBe(
      JSON.stringify(["https://app.example.com", "42"])
    );
    expect(toPublicSession(session)).toEqual({
      backendOrigin: "https://app.example.com",
      userId: "42",
      email: "user@example.com",
      accessTokenExpiresAt: 1_060_000,
      signedIn: true
    });
    expect(shouldRefreshAccessToken(session, { now: 1_010_000, skewMs: 60_000 })).toBe(true);
    expect(parseUserResponse({ id: 7, email: "a@b.c", is_active: true }).id).toBe("7");
  });
});

describe("LumoraAuthClient", () => {
  test("binds the default fetch implementation to the worker global", async () => {
    const fetchImpl = vi.fn(async function (this: unknown, input: string) {
      expect(this).toBe(globalThis);
      if (String(input).endsWith("/api/auth/login")) {
        return jsonResponse({
          access_token: "access-1",
          refresh_token: "refresh-1",
          token_type: "bearer",
          expires_in: 3600
        });
      }
      if (String(input).endsWith("/api/auth/me")) {
        return jsonResponse({ id: 9, email: "user@example.com", is_active: true });
      }
      throw new Error(`Unexpected url: ${input}`);
    });
    vi.stubGlobal("fetch", fetchImpl);

    try {
      const client = new LumoraAuthClient({ backendOrigin: "https://app.example.com" });
      await expect(client.login("user@example.com", "secret")).resolves.toMatchObject({
        user: { id: "9", email: "user@example.com" }
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("login uses snake_case endpoints and returns user profile", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      if (String(input).endsWith("/api/auth/login")) {
        expect(init?.credentials).toBe("omit");
        expect(JSON.parse(String(init?.body))).toEqual({
          email: "user@example.com",
          password: "secret"
        });
        return jsonResponse({
          access_token: "access-1",
          refresh_token: "refresh-1",
          token_type: "bearer",
          expires_in: 3600
        });
      }
      if (String(input).endsWith("/api/auth/me")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-1");
        return jsonResponse({
          id: 9,
          email: "user@example.com",
          is_active: true
        });
      }
      throw new Error(`Unexpected url: ${input}`);
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    const result = await client.login("user@example.com", "secret");
    expect(result.tokens.accessToken).toBe("access-1");
    expect(result.user).toEqual({
      id: "9",
      email: "user@example.com",
      username: undefined,
      isActive: true
    });
  });

  test("refresh is single-flight and rotates tokens", async () => {
    let inflight = 0;
    let maxInflight = 0;
    const fetchImpl = vi.fn(async (input: string) => {
      if (!String(input).endsWith("/api/auth/refresh")) {
        throw new Error(`Unexpected url: ${input}`);
      }
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inflight -= 1;
      return jsonResponse({
        access_token: "access-2",
        refresh_token: "refresh-2",
        token_type: "bearer",
        expires_in: 120
      });
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    const [left, right] = await Promise.all([
      client.refresh("refresh-1"),
      client.refresh("refresh-1")
    ]);
    expect(left).toEqual(right);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(maxInflight).toBe(1);
  });

  test("maps 401 and 403 to stable categories", async () => {
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl: async () =>
        jsonResponse({ detail: "Invalid email or password" }, 401)
    });
    await expect(client.login("a@b.c", "bad")).rejects.toMatchObject({
      category: "auth_failed",
      status: 401
    });

    const locked = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl: async () => jsonResponse({ detail: "Account is deactivated" }, 403)
    });
    await expect(locked.login("a@b.c", "x")).rejects.toMatchObject({
      category: "account_unavailable",
      status: 403
    });
  });

  test("lists and mutates shared wordbooks", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/settings/wordbooks") && (!init?.method || init.method === "GET")) {
        return jsonResponse({
          items: [
            {
              id: 3,
              name: "Core",
              is_active: true,
              word_count: 10,
              phrase_count: 2,
              entry_count: 12,
              created_at: "2026-07-01T00:00:00Z",
              updated_at: "2026-07-02T00:00:00Z"
            }
          ]
        });
      }
      if (url.endsWith("/api/settings/wordbooks/import")) {
        expect(init?.body).toBeInstanceOf(FormData);
        return jsonResponse({
          item: {
            id: 4,
            name: "upload",
            is_active: true,
            word_count: 1,
            phrase_count: 0,
            entry_count: 1,
            created_at: "2026-07-03T00:00:00Z",
            updated_at: "2026-07-03T00:00:00Z"
          },
          created: true,
          imported_count: 1,
          duplicate_count: 0,
          skipped_count: 0,
          total_count: 1
        });
      }
      if (url.endsWith("/api/settings/wordbooks/3/active")) {
        expect(JSON.parse(String(init?.body))).toEqual({ is_active: false });
        return jsonResponse({
          item: {
            id: 3,
            name: "Core",
            is_active: false,
            word_count: 10,
            phrase_count: 2,
            entry_count: 12,
            created_at: "2026-07-01T00:00:00Z",
            updated_at: "2026-07-04T00:00:00Z"
          }
        });
      }
      if (url.endsWith("/api/settings/wordbooks/3") && init?.method === "DELETE") {
        return jsonResponse({ status: "ok", book_id: 3 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    await expect(client.listWordbooks("access-1")).resolves.toEqual([
      {
        id: 3,
        name: "Core",
        isActive: true,
        wordCount: 10,
        phraseCount: 2,
        entryCount: 12,
        createdAt: "2026-07-01T00:00:00Z",
        updatedAt: "2026-07-02T00:00:00Z"
      }
    ]);
    await expect(
      client.importWordbook("access-1", {
        fileName: "upload.txt",
        content: new TextEncoder().encode("apple\n")
      })
    ).resolves.toMatchObject({
      created: true,
      importedCount: 1,
      item: { id: 4, name: "upload" }
    });
    await expect(client.setWordbookActive("access-1", 3, false)).resolves.toMatchObject({
      id: 3,
      isActive: false
    });
    await expect(client.deleteWordbook("access-1", 3)).resolves.toBeUndefined();
  });

  test("logs vocabulary and updates proficiency", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/vocabulary/log")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          word: "take care",
          source_type: "browser_extension",
          source_id: "https://example.com/page"
        });
        return jsonResponse({ status: "logged", id: 12 });
      }
      if (url.endsWith("/api/proficiency/word")) {
        expect(init?.method).toBe("PUT");
        expect(JSON.parse(String(init?.body))).toEqual({
          word: "apple",
          status: "mastered"
        });
        return jsonResponse({
          status: "success",
          word: "apple",
          new_status: "mastered",
          review_items_updated: 1,
          review_items_removed: 0
        });
      }
      throw new Error(`Unexpected url: ${url}`);
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    await expect(
      client.logVocabulary("access-1", {
        word: "Take  Care",
        sourceId: "https://example.com/page",
        sourceTitle: "Example",
        contextSentence: "Please take care of it."
      })
    ).resolves.toEqual({
      status: "logged",
      id: 12,
      canonical: "take care"
    });
    await expect(
      client.updateProficiency("access-1", {
        word: "Apple",
        status: "mastered"
      })
    ).resolves.toMatchObject({
      status: "success",
      word: "apple",
      newStatus: "mastered"
    });
  });

  test("loads highlight-state and respects 304", async () => {
    const snapshotBody = {
      schema_version: 1,
      revision: "sha256:abc",
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: { words: ["Apple"], phrases: ["take care"] },
      unfamiliar: { words: ["banana"], phrases: [] },
      mastered: { words: ["apple"], phrases: [] }
    };
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(String(input)).toBe("https://app.example.com/api/extension/v1/highlight-state");
      const headers = new Headers(init?.headers);
      if (headers.get("if-none-match") === 'W/"highlight-state-abc"') {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: 'W/"highlight-state-abc"'
          }
        });
      }
      return jsonResponse(snapshotBody, 200, {
        ETag: 'W/"highlight-state-abc"'
      });
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    const first = await client.getHighlightState("access-1");
    expect(first.notModified).toBe(false);
    expect(first.etag).toBe('W/"highlight-state-abc"');
    expect(first.snapshot?.wordbook.words).toEqual(["apple"]);
    expect(first.snapshot?.mastered.words).toEqual(["apple"]);

    const second = await client.getHighlightState("access-1", 'W/"highlight-state-abc"');
    expect(second).toEqual({
      notModified: true,
      etag: 'W/"highlight-state-abc"'
    });

    await client.getHighlightState("access-1", null, { bypassCache: true });
    expect(fetchImpl.mock.calls[2]?.[1]?.cache).toBe("no-store");
  });
});

describe("highlight-state helpers", () => {
  test("parses snapshot and applies mastery precedence", () => {
    const snapshot = parseHighlightStateResponse({
      schema_version: 1,
      revision: "sha256:xyz",
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: { words: ["Book", "Learn"], phrases: ["take care"] },
      unfamiliar: { words: ["Learn"], phrases: ["figure out"] },
      mastered: { words: ["book"], phrases: [] }
    });
    const effective = buildEffectiveHighlightSets(snapshot);
    expect(effective.studyWords).toEqual(["learn"]);
    expect(effective.wordbookWords).toEqual([]);
    expect(effective.masteredWords).toEqual(["book"]);
    expect(effective.effectiveWords).toEqual(["learn"]);
    expect(effective.effectivePhrases).toEqual(["figure out", "take care"]);

    const cache = buildHighlightSnapshotCache({
      identity: sessionIdentity("https://app.example.com", "1"),
      etag: 'W/"highlight-state-xyz"',
      snapshot,
      fetchedAt: "2026-07-14T00:00:01Z"
    });
    expect(publicHighlightCache(cache)).toMatchObject({
      identitySelected: true,
      revision: "sha256:xyz",
      stale: false,
      counts: {
        effectiveHighlights: 3
      }
    });
    expect(countHighlightSnapshot(snapshot).unfamiliarWords).toBe(1);
  });

  test("rejects malformed snapshot bodies", () => {
    expect(() => parseHighlightStateResponse({})).toThrow(LumoraApiError);
    expect(() =>
      parseHighlightStateResponse({
        schema_version: 1,
        revision: "sha256:missing-mastered",
        wordbook: { words: [], phrases: [] },
        unfamiliar: { words: [], phrases: [] }
      })
    ).toThrow(/mastered/);
    expect(() =>
      parseHighlightStateResponse({
        schema_version: 2,
        revision: "sha256:future",
        wordbook: { words: [], phrases: [] },
        unfamiliar: { words: [], phrases: [] },
        mastered: { words: [], phrases: [] }
      })
    ).toThrow(/unsupported/);
  });

  test("builds content-script wordbook entries from snapshot", () => {
    const snapshot = parseHighlightStateResponse({
      schema_version: 1,
      revision: "sha256:feed",
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: { words: ["book"], phrases: ["take care"] },
      unfamiliar: { words: ["learn"], phrases: [] },
      mastered: { words: ["book"], phrases: [] }
    });
    const wordbook = buildWordbookFromHighlightSnapshot({
      ...snapshot,
      stale: false
    });
    expect(wordbook).toMatchObject({
      revision: "sha256:feed",
      source: "lumoralingo",
      stale: false
    });
    expect(wordbook.words.map((entry) => [entry.surface, entry.source])).toEqual([
      ["learn", "unfamiliar"]
    ]);
    expect(wordbook.phrases.map((entry) => entry.surface)).toEqual(["take care"]);
    expect(wordbook.mastered).toEqual({ words: ["book"], phrases: [] });
  });
});

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers
    }
  });
}
