import { describe, expect, test, vi } from "vitest";
import {
  fetchDictionaryAudioPayload,
  resolveDictionaryAudioRequestUrl
} from "../../apps/extension/src/background/lookup/dictionary-audio.js";
import {
  createDictionaryAudioPlayer,
  normalizeDictionaryEntryAudio,
  resolveDictionaryAudioUrl
} from "../../apps/extension/src/content/lookup/dictionary-audio.js";

describe("dictionary audio", () => {
  test("maps regional pronunciation audio and de-duplicates top-level references", () => {
    const audio = normalizeDictionaryEntryAudio(
      {
        pronunciations: [
          {
            value: "hjuːmænɪti",
            region: "uk",
            audio: {
              api_url: "/api/dictionary/sources/local_ldoce/assets/hwd/bre/humanity.mp3"
            }
          },
          {
            value: "hjuˈmænəti",
            region: "us",
            audio: {
              api_url: "/api/dictionary/sources/local_ldoce/assets/hwd/ame/humanity.mp3"
            }
          }
        ],
        audio: [
          {
            api_url: "/api/dictionary/sources/local_ldoce/assets/hwd/bre/humanity.mp3"
          },
          {
            api_url: "https://cdn.example.com/humanity-general.mp3",
            label: "General audio"
          }
        ]
      },
      [
        {
          value: "hjuːmænɪti",
          region: "uk",
          audio: {
            api_url: "/api/dictionary/sources/local_ldoce/assets/hwd/bre/humanity.mp3"
          }
        },
        {
          value: "hjuˈmænəti",
          region: "us",
          audio: {
            api_url: "/api/dictionary/sources/local_ldoce/assets/hwd/ame/humanity.mp3"
          }
        }
      ],
      "https://app.example.com"
    );

    expect(resolveDictionaryAudioUrl(audio.uk)).toBe(
      "https://app.example.com/api/dictionary/sources/local_ldoce/assets/hwd/bre/humanity.mp3"
    );
    expect(resolveDictionaryAudioUrl(audio.us)).toBe(
      "https://app.example.com/api/dictionary/sources/local_ldoce/assets/hwd/ame/humanity.mp3"
    );
    expect(audio.other).toHaveLength(1);
    expect(resolveDictionaryAudioUrl(audio.other[0])).toBe(
      "https://cdn.example.com/humanity-general.mp3"
    );
  });

  test("supports legacy regional audio maps and rejects non-media URL schemes", () => {
    const audio = normalizeDictionaryEntryAudio(
      {
        audio: {
          bre_url: "/dict/resource?path=hwd/bre/run.mp3",
          ame_url: "/dict/resource?path=hwd/ame/run.mp3"
        }
      },
      [],
      "https://app.example.com"
    );

    expect(resolveDictionaryAudioUrl(audio.uk)).toBe(
      "https://app.example.com/dict/resource?path=hwd/bre/run.mp3"
    );
    expect(resolveDictionaryAudioUrl(audio.us)).toBe(
      "https://app.example.com/dict/resource?path=hwd/ame/run.mp3"
    );
    expect(resolveDictionaryAudioUrl({ apiUrl: "javascript:alert(1)" })).toBeUndefined();
    expect(resolveDictionaryAudioUrl({ originalPath: "sound://run.mp3" })).toBeUndefined();
  });

  test("decodes audio outside the host media element and stops the previous clip", async () => {
    class FakeBufferSource {
      buffer: unknown = null;
      onended: (() => void) | null = null;
      readonly connect = vi.fn();
      readonly disconnect = vi.fn();
      readonly start = vi.fn();
      readonly stop = vi.fn();
    }

    class FakeAudioContext {
      static instances: FakeAudioContext[] = [];
      readonly destination = {};
      state = "suspended";
      readonly sources: FakeBufferSource[] = [];
      readonly resume = vi.fn(async () => {
        this.state = "running";
      });
      readonly decodeAudioData = vi.fn(async (audioData: ArrayBuffer) => ({
        byteLength: audioData.byteLength
      }));

      constructor() {
        FakeAudioContext.instances.push(this);
      }

      createBufferSource() {
        const source = new FakeBufferSource();
        this.sources.push(source);
        return source;
      }
    }

    const loadAudioData = vi.fn(async () => Uint8Array.from([1, 2, 3]).buffer);
    const player = createDictionaryAudioPlayer({
      AudioContextConstructor: FakeAudioContext,
      loadAudioData
    });
    await player.play({ apiUrl: "https://cdn.example.com/uk.mp3" });
    await player.play({ apiUrl: "https://cdn.example.com/us.mp3" });

    expect(loadAudioData).toHaveBeenNthCalledWith(1, "https://cdn.example.com/uk.mp3");
    expect(loadAudioData).toHaveBeenNthCalledWith(2, "https://cdn.example.com/us.mp3");
    expect(FakeAudioContext.instances).toHaveLength(1);
    const [firstSource, secondSource] = FakeAudioContext.instances[0].sources;
    expect(firstSource.stop).toHaveBeenCalledOnce();
    expect(firstSource.disconnect).toHaveBeenCalledOnce();
    expect(secondSource.start).toHaveBeenCalledWith(0);
  });

  test("does not start a superseded audio request after a newer clip", async () => {
    let resolveFirst: ((value: ArrayBuffer) => void) | undefined;
    const firstAudioData = new Promise<ArrayBuffer>((resolve) => {
      resolveFirst = resolve;
    });
    const sources: Array<{ start: ReturnType<typeof vi.fn> }> = [];
    class FakeAudioContext {
      readonly destination = {};
      readonly state = "running";
      resume() {}
      async decodeAudioData(audioData: ArrayBuffer) {
        return audioData;
      }
      createBufferSource() {
        const source = {
          buffer: null,
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn()
        };
        sources.push(source);
        return source;
      }
    }
    const loadAudioData = vi.fn((url: string) =>
      url.endsWith("uk.mp3") ? firstAudioData : Promise.resolve(Uint8Array.of(2).buffer)
    );
    const player = createDictionaryAudioPlayer({
      AudioContextConstructor: FakeAudioContext,
      loadAudioData
    });

    const firstPlay = player.play({ apiUrl: "https://cdn.example.com/uk.mp3" });
    await player.play({ apiUrl: "https://cdn.example.com/us.mp3" });
    resolveFirst?.(Uint8Array.of(1).buffer);
    await firstPlay;

    expect(sources).toHaveLength(1);
    expect(sources[0].start).toHaveBeenCalledOnce();
  });
});

describe("dictionary audio background fetch", () => {
  test("returns a bounded base64 payload for a valid audio response", async () => {
    const bytes = Uint8Array.from([82, 73, 70, 70, 1, 2, 3]);
    const fetchFn = vi.fn(async () => new Response(bytes, {
      status: 200,
      headers: {
        "content-length": String(bytes.byteLength),
        "content-type": "audio/wav; charset=binary"
      }
    }));

    const result = await fetchDictionaryAudioPayload("https://audio.example.com/word.wav", {
      fetchFn: fetchFn as unknown as typeof fetch
    });

    expect(result).toMatchObject({
      ok: true,
      status: "ok",
      byteLength: bytes.byteLength,
      mediaType: "audio/wav"
    });
    expect(Array.from(Uint8Array.from(atob(result.base64!), (value) => value.charCodeAt(0)))).toEqual(
      Array.from(bytes)
    );
    expect(fetchFn).toHaveBeenCalledWith(
      "https://audio.example.com/word.wav",
      expect.objectContaining({ credentials: "omit", method: "GET", redirect: "follow" })
    );
  });

  test("rejects oversized and non-audio responses", async () => {
    const oversized = await fetchDictionaryAudioPayload("https://audio.example.com/large.mp3", {
      maxBytes: 3,
      fetchFn: (async () => new Response(Uint8Array.of(1, 2, 3, 4), {
        headers: { "content-type": "audio/mpeg" }
      })) as typeof fetch
    });
    const wrongType = await fetchDictionaryAudioPayload("https://audio.example.com/error.mp3", {
      fetchFn: (async () => new Response("upstream error", {
        headers: { "content-type": "text/plain" }
      })) as typeof fetch
    });

    expect(oversized).toMatchObject({ ok: false, status: "too-large" });
    expect(wrongType).toMatchObject({ ok: false, status: "unsupported-media" });
  });

  test("accepts only credential-free HTTP(S) request URLs", () => {
    expect(resolveDictionaryAudioRequestUrl("https://audio.example.com/word.mp3")?.href).toBe(
      "https://audio.example.com/word.mp3"
    );
    expect(resolveDictionaryAudioRequestUrl("https://user:secret@audio.example.com/word.mp3")).toBeUndefined();
    expect(resolveDictionaryAudioRequestUrl("file:///tmp/word.mp3")).toBeUndefined();
  });
});
