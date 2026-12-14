import { expect, test } from "vitest";
import { startMockBackend } from "../../apps/mock-backend/src/server.js";
import { LumoraAuthClient } from "../../packages/lumoralingo-api/src/index.js";

test("the mock replays a frozen operation, refuses changed payloads and rejects unsupported writes", async () => {
  const backend = await startMockBackend({ port: 0 });
  try {
    const client = new LumoraAuthClient({ backendOrigin: backend.baseUrl });
    const request = {
      source_type: "browser_extension", source_id: "https://example.test/",
      word: "CAFE\u0301", item_type: "word", learning_language: "en", content_language: "en-US",
      operation_id: "first"
    } as const;
    const token = "lumora-access-token";
    const first = await client.logVocabulary(token, request);
    expect(first).toMatchObject({ status: "logged", canonical_text: "café", operation_id: "first" });
    expect(await client.logVocabulary(token, request)).toEqual(first);
    await expect(client.logVocabulary(token, { ...request, source_id: "other" })).rejects.toMatchObject({ status: 409 });
    const result = await fetch(`${backend.baseUrl}/api/vocabulary/log`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...request, content_language: "es", learning_language: "es", word: "pan", operation_id: "second" })
    });
    expect(result.status).toBe(422);
    const { snapshot } = await client.getHighlightState(token);
    expect(snapshot?.unfamiliar.words).toContain("café");
    expect(snapshot?.unfamiliar.words).not.toContain("pan");
    const uploads = (await client.listVocabularyLogs(token)).filter((entry) => entry.id === first.id);
    expect(uploads).toMatchObject([{ lookupCount: 1, canonicalText: "café", sourceId: request.source_id }]);
  } finally {
    await backend.close();
  }
});
