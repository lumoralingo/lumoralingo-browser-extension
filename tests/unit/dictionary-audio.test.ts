import { describe, expect, test, vi } from "vitest";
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

  test("stops the previous pronunciation before playing another clip", async () => {
    class FakeAudio {
      static instances: FakeAudio[] = [];
      readonly pause = vi.fn();
      readonly play = vi.fn(async () => undefined);
      readonly listeners = new Map<string, () => void>();

      constructor(readonly src: string) {
        FakeAudio.instances.push(this);
      }

      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
      }
    }

    const player = createDictionaryAudioPlayer({ AudioConstructor: FakeAudio });
    await player.play({ apiUrl: "https://cdn.example.com/uk.mp3" });
    await player.play({ apiUrl: "https://cdn.example.com/us.mp3" });

    expect(FakeAudio.instances.map((audio) => audio.src)).toEqual([
      "https://cdn.example.com/uk.mp3",
      "https://cdn.example.com/us.mp3"
    ]);
    expect(FakeAudio.instances[0].pause).toHaveBeenCalledOnce();
    expect(FakeAudio.instances[1].play).toHaveBeenCalledOnce();
  });
});
