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
  parseDictionaryLookupResponse,
  parseDictionarySelectionResponses,
  parseHighlightStateResponse,
  parseTokenResponse,
  parseUserResponse,
  parseVocabularyLogsResponse,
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

  test("lists and mutates shared wordbooks using their lifetime ids", async () => {
    const coreLifetimeId = "d9b1dd40-8597-4117-a88f-34c7c25c9840";
    const uploadLifetimeId = "8aa1912f-c04a-42ba-89fe-5e6cecf73a85";
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/settings/wordbooks?learning_language=en") && (!init?.method || init.method === "GET")) {
        return jsonResponse({
          learning_language: "en", items: [
            {
              id: 3, learning_language: "en",
              lifetime_id: coreLifetimeId,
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
        expect((init?.body as FormData).get("learning_language")).toBe("en");
        return jsonResponse({
          item: {
            id: 4, learning_language: "en",
            lifetime_id: uploadLifetimeId,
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
        expect(JSON.parse(String(init?.body))).toEqual({
          learning_language: "en", book_lifetime_id: coreLifetimeId,
          is_active: false
        });
        return jsonResponse({
          item: {
            id: 3, learning_language: "en",
            lifetime_id: coreLifetimeId,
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
      if (url.endsWith(`/api/settings/wordbooks/3?book_lifetime_id=${coreLifetimeId}&learning_language=en`) && init?.method === "DELETE") {
        return jsonResponse({ status: "ok", learning_language: "en", book_id: 3, book_lifetime_id: coreLifetimeId });
      }
      throw new Error(`Unexpected url: ${url}`);
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    await expect(client.listWordbooks("access-1")).resolves.toEqual([
      {
        id: 3, learningLanguage: "en",
        lifetimeId: coreLifetimeId,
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
        fileName: "upload.txt", learningLanguage: "en",
        content: new TextEncoder().encode("apple\n")
      })
    ).resolves.toMatchObject({
      created: true,
      importedCount: 1,
      item: { id: 4, lifetimeId: uploadLifetimeId, name: "upload" }
    });
    await expect(client.setWordbookActive("access-1", 3, coreLifetimeId, false)).resolves.toMatchObject({
      id: 3,
      lifetimeId: coreLifetimeId,
      isActive: false
    });
    await expect(client.deleteWordbook("access-1", 3, coreLifetimeId)).resolves.toBeUndefined();
  });

  test("records fixed-shape YouTube content activity", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(String(input)).toBe("https://app.example.com/api/content/activity");
      expect(init?.method).toBe("POST");
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer access-1");
      expect(headers.get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({
        source_type: "youtube",
        source_id: "youtube",
        mode: "youtube",
        local_date: "2026-07-25",
        active_seconds_delta: 60
      });
      return jsonResponse({ status: "ok" });
    });
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });

    await expect(
      client.recordContentActivity("access-1", {
        localDate: "2026-07-25",
        activeSecondsDelta: 60
      })
    ).resolves.toEqual({ status: "ok" });
  });

  test("rejects malformed YouTube activity before fetching", async () => {
    const fetchImpl = vi.fn();
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });

    await expect(
      client.recordContentActivity("access-1", {
        localDate: "2026-02-29",
        activeSecondsDelta: 60
      })
    ).rejects.toMatchObject({ category: "protocol" });
    await expect(
      client.recordContentActivity("access-1", {
        localDate: "2026-07-25",
        activeSecondsDelta: 301
      })
    ).rejects.toMatchObject({ category: "protocol" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("rejects malformed content activity responses", async () => {
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl: async () => jsonResponse({ status: "accepted" })
    });

    await expect(
      client.recordContentActivity("access-1", {
        localDate: "2026-07-25",
        activeSecondsDelta: 1
      })
    ).rejects.toMatchObject({ category: "protocol" });
  });

  test("lists paginated vocabulary history with content metadata", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(String(input)).toBe("https://app.example.com/api/vocabulary/logs?limit=25&learning_language=en&offset=50");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-1");
      return jsonResponse([
        {
          id: 31, learning_language: "en", canonical_text: "resilient", item_type: "word",
          word: "resilient",
          source_type: "epub",
          source_id: "epub:0123456789abcdef@u4:2",
          source_title: "The Resilient Reader",
          chapter_title: "Chapter Two",
          source_label: "Chapter Two",
          context_sentence: "A resilient system can recover.",
          created_at: "2026-07-20T10:15:00Z",
          lookup_count: 3,
          first_looked_up_at: "2026-07-18T09:00:00Z",
          last_looked_up_at: "2026-07-20T10:15:00Z",
          is_mastered: true
        }
      ]);
    });
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });

    await expect(client.listVocabularyLogs("access-1", { limit: 25, offset: 50 })).resolves.toEqual([
      {
        id: 31, learningLanguage: "en", canonicalText: "resilient", itemType: "word",
        word: "resilient",
        sourceType: "epub",
        sourceId: "epub:0123456789abcdef@u4:2",
        sourceTitle: "The Resilient Reader",
        chapterTitle: "Chapter Two",
        sourceLabel: "Chapter Two",
        contextSentence: "A resilient system can recover.",
        createdAt: "2026-07-20T10:15:00Z",
        lookupCount: 3,
        firstLookedUpAt: "2026-07-18T09:00:00Z",
        lastLookedUpAt: "2026-07-20T10:15:00Z",
        isMastered: true
      }
    ]);
  });

  test("uses a stable timestamp/id cursor for vocabulary history", async () => {
    const fetchImpl = vi.fn(async (input: string) => {
      expect(String(input)).toBe(
        "https://app.example.com/api/vocabulary/logs?limit=25&learning_language=en&before_created_at=2026-07-20T10%3A15%3A00.000Z&before_id=31"
      );
      return jsonResponse([]);
    });
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });

    await expect(client.listVocabularyLogs("access-1", {
      limit: 25,
      offset: 0,
      beforeCreatedAt: "2026-07-20T10:15:00.000Z",
      beforeId: 31
    })).resolves.toEqual([]);
  });

  test("rejects malformed vocabulary history cursors before fetching", async () => {
    const fetchImpl = vi.fn();
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });

    await expect(client.listVocabularyLogs("access-1", {
      beforeCreatedAt: "2026-07-20T10:15:00.000Z"
    })).rejects.toMatchObject({ category: "protocol" });
    await expect(client.listVocabularyLogs("access-1", {
      offset: 10,
      beforeCreatedAt: "2026-07-20T10:15:00.000Z",
      beforeId: 31
    })).rejects.toMatchObject({ category: "protocol" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("rejects malformed vocabulary history", () => {
    expect(() => parseVocabularyLogsResponse({ items: [] })).toThrow(/malformed/);
    expect(() => parseVocabularyLogsResponse([{ id: 1, word: "missing date", source_type: "epub" }]))
      .toThrow(/required fields/);
  });

  test("logs vocabulary and updates explicit lexical mastery", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/vocabulary/log")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          operation_id: "save", learning_language: "en", item_type: "phrase", word: "Take  Care",
          source_type: "browser_extension",
          source_id: "https://example.com/page"
        });
        return jsonResponse({
          status: "repeat_recorded", operation_id: "save",
          learning_language: "en", item_type: "phrase", canonical_text: "take care",
          id: 12,
          lookup_count: 2,
          first_looked_up_at: "2026-07-20T10:15:00Z",
          last_looked_up_at: "2026-07-20T10:17:00Z"
        });
      }
      if (url.endsWith("/api/vocabulary/mastery")) {
        expect(init?.method).toBe("PUT");
        const mastery = JSON.parse(String(init?.body)) as {
          text: string;
          mastered: boolean;
        };
        if (mastery.mastered) {
          expect(mastery).toEqual({ operation_id: "known", learning_language: "en", item_type: "word", text: "Apple", mastered: true });
          return jsonResponse({
            operation_id: "known", learning_language: "en", canonical_text: "apple",
            item_type: "word",
            mastered: true
          });
        }
        expect(mastery).toEqual({ operation_id: "reset", learning_language: "en", item_type: "phrase", text: "Take Care", mastered: false });
        return jsonResponse({
          operation_id: "reset", learning_language: "en", canonical_text: "take care",
          item_type: "phrase",
          mastered: false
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
        word: "Take  Care", learning_language: "en", item_type: "phrase", operation_id: "save",
        source_type: "browser_extension", source_id: "https://example.com/page",
        source_title: "Example", context_sentence: "Please take care of it."
      })
    ).resolves.toEqual({
      status: "repeat_recorded", operation_id: "save", learning_language: "en", item_type: "phrase",
      id: 12, canonical_text: "take care", lookup_count: 2,
      first_looked_up_at: "2026-07-20T10:15:00Z",
      last_looked_up_at: "2026-07-20T10:17:00Z"
    });
    await expect(
      client.setLexicalMastery("access-1", {
        text: "Apple", operation_id: "known", learning_language: "en", item_type: "word",
        mastered: true
      })
    ).resolves.toEqual({
      canonicalText: "apple", operationId: "known", learningLanguage: "en",
      itemType: "word",
      mastered: true
    });
    await expect(
      client.setLexicalMastery("access-1", {
        text: "Take Care", operation_id: "reset", learning_language: "en", item_type: "phrase",
        mastered: false
      })
    ).resolves.toEqual({
      canonicalText: "take care", operationId: "reset", learningLanguage: "en",
      itemType: "phrase",
      mastered: false
    });
  });

  test("rejects inconsistent vocabulary and mastery receipts before local confirmation", async () => {
    const request = {
      operation_id: "save", word: "CAFÉ", item_type: "word", learning_language: "en",
      source_type: "browser_extension"
    } as const;
    const identity = { operation_id: "save", learning_language: "en", item_type: "word", canonical_text: "café" };
    const receipt = {
      ...identity, id: 1, status: "logged", lookup_count: 1,
      first_looked_up_at: "2026-07-20T10:15:00Z", last_looked_up_at: "2026-07-20T10:15:00Z"
    };
    for (const mismatch of [
      { operation_id: "another" }, { learning_language: "es" }, { item_type: "phrase" },
      { canonical_text: "cafe" }, { lookup_count: 0 }
    ]) {
      const client = new LumoraAuthClient({
        backendOrigin: "https://app.example.com", fetchImpl: async () => jsonResponse({ ...receipt, ...mismatch })
      });
      await expect(client.logVocabulary("access", request)).rejects.toMatchObject({ category: "protocol" });
    }
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com", fetchImpl: async () => jsonResponse({ ...identity, mastered: false })
    });
    await expect(client.setLexicalMastery("access", {
      text: request.word, operation_id: "save", learning_language: "en", item_type: "word", mastered: true
    })).rejects.toMatchObject({ category: "protocol" });
  });

  test("looks up words and phrases through structured dictionary sources", async () => {
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access-1");
      if (url.endsWith("/api/settings/preferences")) {
        return jsonResponse({
          schema_version: 1,
          revision: 9,
          preferences: {
            enabledDictionarySourceIds: [
              "free_wiktextract_en",
              "missing_source",
              "free_ecdict"
            ]
          }
        });
      }
      if (url.endsWith("/api/dictionary/sources")) {
        return jsonResponse({
          items: [
            dictionarySource("free_ecdict", "free"),
            dictionarySource("free_wiktextract_en", "free"),
            dictionarySource("local_private", "local")
          ],
          runtime: { state: "ready" }
        });
      }
      expect(url).toBe(
        "https://app.example.com/api/dictionary/sources/lookup/take%20care" +
          "?learning_language=en&source_id=free_wiktextract_en&source_id=free_ecdict"
      );
      return jsonResponse({
        word: "take care",
        found: true,
        results: [
          {
            source_id: "free_ecdict",
            word: "take care",
            found: true,
            entry: {
              source_id: "free_ecdict",
              word: "take care",
              headword: "take care",
              pronunciations: [{
                value: "/teɪk keə/",
                system: "ipa",
                region: "uk",
                audio: {
                  api_url: "/api/dictionary/sources/free_ecdict/assets/audio/take-care-uk.wav",
                  media_type: "audio/wav"
                }
              }],
              senses: [
                {
                  part_of_speech: "phrase",
                  definitions: [
                    {
                      text: "to be careful or remain safe",
                      translation: "小心；保重"
                    }
                  ],
                  translations: ["小心；保重"],
                  examples: [{ text: "Take care on your way home." }]
                }
              ],
              definitions: [{ text: "to be careful or remain safe" }],
              translations: ["小心；保重"],
              examples: []
            }
          },
          {
            source_id: "free_wiktextract_en",
            word: "take care",
            found: true,
            entry: {
              source_id: "free_wiktextract_en",
              word: "take care",
              headword: "take care",
              pronunciations: [],
              senses: [
                {
                  part_of_speech: "verb",
                  definitions: [{ text: "To act cautiously." }],
                  examples: []
                }
              ],
              definitions: [],
              translations: [],
              examples: []
            }
          }
        ]
      });
    });
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    const selection = await client.getDictionarySelection("access-1");
    expect(selection).toMatchObject({
      revision: 9,
      sourceIds: ["free_wiktextract_en", "free_ecdict"],
      configuredSourceIds: [
        "free_wiktextract_en",
        "missing_source",
        "free_ecdict"
      ],
      usesDefaults: false
    });
    expect(selection.sources).toEqual([
      expect.objectContaining({
        sourceId: "free_ecdict",
        enabled: true,
        queryable: true
      }),
      expect.objectContaining({
        sourceId: "free_wiktextract_en",
        enabled: true,
        queryable: true
      }),
      expect.objectContaining({
        sourceId: "local_private",
        enabled: false,
        queryable: true
      })
    ]);

    const lookup = await client.lookupDictionary("access-1", "Take  Care", {
      sourceIds: selection.sourceIds,
      sourceDisplayNames: Object.fromEntries(
        selection.sources.map((source) => [source.sourceId, source.displayName])
      )
    });
    expect(lookup).toMatchObject({
      word: "take care",
      phonetic: "/teɪk keə/",
      resourceBaseUrl: "https://app.example.com",
      definitions: [
        {
          pos: "phrase",
          meaning: "to be careful or remain safe",
          translation: "小心；保重"
        },
        { pos: "verb", meaning: "To act cautiously.", translation: undefined }
      ],
      examples: ["Take care on your way home."],
      translations: [{ text: "小心；保重", provider: "lumoralingo:free_ecdict" }],
      source: "lumoralingo:free_ecdict,free_wiktextract_en"
    });
    expect(lookup.dictionarySources).toEqual([
      {
        sourceId: "free_ecdict",
        displayName: "free_ecdict",
        entries: [expect.objectContaining({
          headword: "take care",
          pronunciations: [expect.objectContaining({
            audio: expect.objectContaining({
              api_url: "/api/dictionary/sources/free_ecdict/assets/audio/take-care-uk.wav"
            })
          })],
          senses: [expect.objectContaining({ part_of_speech: "phrase" })]
        })]
      },
      {
        sourceId: "free_wiktextract_en",
        displayName: "free_wiktextract_en",
        entries: [expect.objectContaining({
          headword: "take care",
          senses: [expect.objectContaining({ part_of_speech: "verb" })]
        })]
      }
    ]);
  });

  test("loads highlight-state and respects 304", async () => {
    const digest = "a".repeat(64);
    const tag = `W/"highlight-state-v3-${digest}"`;
    const snapshotBody = {
      schema_version: 3, learning_language: "en",
      revision: `v3:sha256:${digest}`,
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: { words: ["Apple"], phrases: ["take care"] },
      unfamiliar: { words: ["banana"], phrases: [] },
      mastered: { words: ["apple"], phrases: [] }
    };
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      expect(String(input)).toBe("https://app.example.com/api/learning/highlight-state?learning_language=en");
      const headers = new Headers(init?.headers);
      if (headers.get("if-none-match") === tag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: tag
          }
        });
      }
      return jsonResponse(snapshotBody, 200, {
        ETag: tag
      });
    });

    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl
    });
    const first = await client.getHighlightState("access-1");
    expect(first.notModified).toBe(false);
    expect(first.etag).toBe(tag);
    expect(first.snapshot?.wordbook.words).toEqual(["apple"]);
    expect(first.snapshot?.mastered.words).toEqual(["apple"]);

    const second = await client.getHighlightState("access-1", tag);
    expect(second).toEqual({
      notModified: true,
      etag: tag
    });

    await client.getHighlightState("access-1", null, { bypassCache: true });
    expect(fetchImpl.mock.calls[2]?.[1]?.cache).toBe("no-store");
  });
});

describe("highlight-state helpers", () => {
  test("parses snapshot and applies mastery precedence", () => {
    const snapshot = parseHighlightStateResponse({
      schema_version: 3, learning_language: "en",
      revision: `v3:sha256:${"b".repeat(64)}`,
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
      etag: `W/"highlight-state-v3-${"b".repeat(64)}"`,
      snapshot,
      fetchedAt: "2026-07-14T00:00:01Z"
    });
    expect(publicHighlightCache(cache)).toMatchObject({
      identitySelected: true,
      revision: `v3:sha256:${"b".repeat(64)}`,
      stale: false,
      counts: {
        effectiveHighlights: 3
      }
    });
    expect(countHighlightSnapshot(snapshot).unfamiliarWords).toBe(1);
  });

  test("rejects malformed snapshot bodies", () => {
    const entries = { words: [], phrases: [] };
    const valid = {
      schema_version: 3, learning_language: "en", revision: `v3:sha256:${"b".repeat(64)}`,
      generated_at: "2026-07-14T00:00:00Z", wordbook: entries, unfamiliar: entries, mastered: entries
    };
    for (const invalid of [
      {}, { ...valid, mastered: undefined }, { ...valid, learning_language: "es" },
      { ...valid, schema_version: 2 }, { ...valid, revision: "v3:sha256:abc" },
      { ...valid, wordbook: { words: [null], phrases: [] } },
      { ...valid, wordbook: { words: ["take care"], phrases: [] } }
    ]) expect(() => parseHighlightStateResponse(invalid)).toThrow(LumoraApiError);
  });

  test("builds content-script wordbook entries from snapshot", () => {
    const snapshot = parseHighlightStateResponse({
      schema_version: 3, learning_language: "en",
      revision: `v3:sha256:${"c".repeat(64)}`,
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
      revision: `v3:sha256:${"c".repeat(64)}`,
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

describe("dictionary lookup helpers", () => {
  test("rejects malformed multi-source responses", () => {
    expect(() => parseDictionaryLookupResponse({ word: "run" }, "run")).toThrow(
      /malformed/
    );
  });

  test("uses free ready sources when the account has no explicit selection", () => {
    expect(
      parseDictionarySelectionResponses(
        {
          revision: 3,
          preferences: { enabledDictionarySourceIds: [] }
        },
        {
          items: [
            dictionarySource("local_private", "local"),
            dictionarySource("free_ecdict", "free"),
            {
              ...dictionarySource("redistributable_custom", "custom"),
              license: { redistributable: true }
            },
            {
              ...dictionarySource("not_ready", "free"),
              status: "missing"
            }
          ]
        }
      )
    ).toMatchObject({
      revision: 3,
      sourceIds: ["free_ecdict", "redistributable_custom"],
      configuredSourceIds: [],
      usesDefaults: true
    });
  });

  test("preserves an explicit empty account selection instead of restoring defaults", () => {
    const selection = parseDictionarySelectionResponses(
      {
        revision: 5,
        preferences: { enabledDictionarySourceIds: [] },
        field_updated_at: { enabledDictionarySourceIds: "2026-10-15T00:00:00Z" }
      },
      { items: [dictionarySource("free_ecdict", "free")] }
    );
    expect(selection).toMatchObject({
      sourceIds: [],
      configuredSourceIds: [],
      usesDefaults: false,
      sources: [{ sourceId: "free_ecdict", enabled: false, queryable: true }]
    });
  });

  test("does not fall back when explicitly enabled sources are unavailable", () => {
    expect(
      parseDictionarySelectionResponses(
        {
          revision: 4,
          preferences: { enabledDictionarySourceIds: ["missing_source"] }
        },
        {
          items: [dictionarySource("free_ecdict", "free")]
        }
      )
    ).toMatchObject({
      revision: 4,
      sourceIds: [],
      configuredSourceIds: ["missing_source"],
      usesDefaults: false
    });
  });
});

describe("account Word Wise requests", () => {
  const item = { id: "hint", term: "fragile", context: "This box is fragile." };

  test("rejects empty, repeated, or oversized input before making a request", async () => {
    const fetchImpl = vi.fn();
    const client = new LumoraAuthClient({ backendOrigin: "https://app.example.com", fetchImpl });
    for (const items of [[], [item, item], [{ ...item, context: "a".repeat(281) }],
      Array.from({ length: 9 }, (_, id) => ({ ...item, id: String(id) }))]) {
      await expect(client.generateWordWise("test-access", items)).rejects.toMatchObject({ category: "protocol" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test.each([
    { id: "wrong", status: "ready", gloss: "easily broken" },
    { id: item.id, status: "ready", gloss: "<b>easily broken</b>" },
    { id: item.id, status: "ready", gloss: "meaning\n" },
    { id: item.id, status: "ready", gloss: "x".repeat(81) },
    { id: item.id, status: "unavailable", gloss: "looks valid" }
  ])("rejects malformed or unexpected hints: %o", async (hint) => {
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl: async () => jsonResponse({ items: [hint] })
    });
    await expect(client.generateWordWise("test-access", [item])).rejects.toMatchObject({ category: "protocol" });
  });

  test("accepts an explicit unavailable hint without displaying text", async () => {
    const client = new LumoraAuthClient({
      backendOrigin: "https://app.example.com",
      fetchImpl: async () => jsonResponse({ items: [{ id: item.id, status: "unavailable", gloss: null }] })
    });
    await expect(client.generateWordWise("test-access", [item])).resolves.toEqual([{ id: item.id, status: "unavailable" }]);
  });
});

describe("account lookup explanations", () => {
  function makeClient(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, timeoutMs?: number) {
    return new LumoraAuthClient({ backendOrigin: "https://app.example.com", fetchImpl, timeoutMs });
  }

  test("reads current phrase consent without look-up data; other permissions do not apply", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ choices: [
      { feature: "library", enabled: true },
      { feature: "phrase", enabled: false }
    ] }));
    await expect(makeClient(fetch).hasPhraseAiConsent("test-access")).resolves.toBe(false);
    expect(fetch.mock.calls[0][0]).toBe("https://app.example.com/api/settings/ai-consent");
    expect(fetch.mock.calls[0][1]).toMatchObject({
      credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      headers: { authorization: "Bearer test-access" }
    });
    expect(fetch.mock.calls[0][1]?.body).toBeUndefined();
    fetch.mockResolvedValueOnce(jsonResponse({ choices: [{ feature: "phrase", enabled: true }] }));
    await expect(makeClient(fetch).hasPhraseAiConsent("test-access")).resolves.toBe(true);
    fetch.mockResolvedValueOnce(jsonResponse({ allowed: true }));
    await expect(makeClient(fetch).hasPhraseAiConsent("test-access")).rejects.toMatchObject({ category: "protocol" });
  });

  test("streams selection-only explanations without sending surrounding context", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(
      'data: {"type":"chunk","content":"A brief"}\n\n' +
      'data: {"type":"chunk","content":" explanation."}\n\n' +
      'data: {"type":"done"}\n\n',
      { headers: { "content-type": "text/event-stream" } }
    ));
    const progress = vi.fn();
    await expect(makeClient(fetch).explainLookup("test-access", {
      learningLanguage: "en",
      text: " take stock ", explanationLocale: "zh-CN", onProgress: progress
    })).resolves.toBe("A brief explanation.");
    expect(progress.mock.calls).toEqual([["A brief"], ["A brief explanation."]]);
    expect(fetch.mock.calls[0][0]).toBe("https://app.example.com/api/dictionary/explain-selection");
    const init = fetch.mock.calls[0][1]!;
    expect(init).toMatchObject({
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      headers: { accept: "text/event-stream; profile=lumora-context-stages-v1", authorization: "Bearer test-access" }
    });
    expect(JSON.parse(String(init.body))).toEqual({ learning_language: "en", text: "take stock", stage: "brief", explanation_locale: "zh-CN" });
  });

  test("streams text across UTF-8 and SSE frame boundaries, ending on done", async () => {
    const bytes = new TextEncoder().encode(
      'data: {"type":"chunk","content":"Déjà"}\r\n\r\n' +
      'data: {"type":"chunk","content":" vu"}\n\ndata: {"type":"done"}\n\n'
    );
    const split = bytes.indexOf(0xc3) + 1;
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split, split + 12));
        controller.enqueue(bytes.slice(split + 12));
        controller.close();
      }
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } }));
    const progress = vi.fn();
    await expect(makeClient(fetch).explainLookup("test-access", {
      learningLanguage: "en",
      text: "seen", sentence: "I've seen it before." + " ".repeat(280) + "tail",
      explanationLocale: "fr-FR", onProgress: progress
    })).resolves.toBe("Déjà vu");
    expect(progress.mock.calls).toEqual([["Déjà"], ["Déjà vu"]]);
    expect(fetch.mock.calls[0][0]).toBe("https://app.example.com/api/sentence-study/explain-word");
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ accept: "text/event-stream; profile=lumora-context-stages-v1" });
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toEqual({ text: "seen", sentence: expect.stringMatching(/^I've seen it before\. +$/),
      learning_language: "en", explanation_locale: "fr-FR" });
    expect(body.sentence).toHaveLength(280);
  });

  test("does not accept a partial stream as a completed explanation", async () => {
    const chunk = 'data: {"type":"chunk","content":"partial"}\n\n';
    const fetch = vi.fn(async () => new Response(chunk, { headers: { "content-type": "text/event-stream" } }));
    const input = { learningLanguage: "en" as const, text: "word", sentence: "A word in a sentence.", explanationLocale: "en-US" };
    await expect(makeClient(fetch).explainLookup("test-access", input)).rejects.toMatchObject({ category: "protocol" });
    fetch.mockResolvedValueOnce(new Response(
      chunk + 'data: {"type":"error","code":"word.explanation.empty"}\n\ndata: {"type":"done"}\n\n',
      { headers: { "content-type": "text/event-stream" } }
    ));
    await expect(makeClient(fetch).explainLookup("test-access", input)).rejects.toMatchObject({
      code: "word.explanation.empty"
    });
  });

  test("preserves the structured consent denial separately from other 403s", async () => {
    const fetch = vi.fn(async () => jsonResponse({ error: "ai.consent.required" }, 403));
    const input = { learningLanguage: "en" as const, text: "word", explanationLocale: "en-US" };
    await expect(makeClient(fetch).explainLookup("test-access", input)).rejects.toMatchObject({
      status: 403, code: "ai.consent.required"
    });
    fetch.mockResolvedValueOnce(jsonResponse({ detail: "Not authorized for this route" }, 403));
    await expect(makeClient(fetch).explainLookup("test-access", input)).rejects.toMatchObject({
      status: 403, code: undefined
    });
  });

  test.each(["cancel", "timeout"] as const)("%s interrupts reading the body after headers", async (mode) => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      const controller = new AbortController();
      const fetch = vi.fn(async () => new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode('data: {"type":"chunk","content":"partial"}\n\n'));
        },
        cancel
      }), { headers: { "content-type": "text/event-stream" } }));
      let receivedChunk!: (value: string) => void;
      const firstChunk = new Promise<string>((resolve) => { receivedChunk = resolve; });
      const task = makeClient(fetch, 50).explainLookup("test-access", {
      learningLanguage: "en",
        text: "word", sentence: "A word in a sentence.", explanationLocale: "en-US",
        signal: controller.signal, onProgress: receivedChunk
      });
      await expect(firstChunk).resolves.toBe("partial");
      const failure = expect(task).rejects.toMatchObject(mode === "cancel"
        ? { name: "AbortError" } : { category: "network", message: "Request timed out." });
      if (mode === "cancel") controller.abort();
      else await vi.advanceTimersByTimeAsync(50);
      await failure;
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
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

function dictionarySource(sourceId: string, kind: string): Record<string, unknown> {
  return {
    source_id: sourceId,
    display_name: sourceId,
    kind,
    format: "fixture",
    capabilities: ["entry"],
    status: "ready",
    artifact_version: 1,
    license: { redistributable: kind === "free" }
  };
}
