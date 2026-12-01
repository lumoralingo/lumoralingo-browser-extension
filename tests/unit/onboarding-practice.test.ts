import { describe, expect, test, vi } from "vitest";
import { onboardingPracticeScenario } from "../../apps/extension/runtime-src/onboarding-document.js";
import { createLookupTransport } from "../../apps/extension/src/content/lookup/lookup-transport.js";
import { installPracticeCaptions, PRACTICE_CAPTION_CUES } from "../../apps/extension/src/pages/onboarding/practice-captions.js";
import { practiceExplanationNotes } from "../../apps/extension/src/pages/onboarding/practice-explanations.js";
import { createPracticeServices } from "../../apps/extension/src/pages/onboarding/practice-services.js";

// @ts-expect-error The extension runtime is intentionally shipped as a browser-native JS module.
const { SUPPORTED_UI_LOCALES } = await import("../../apps/extension/src/i18n.js");

const runtime = { getURL: (path: string) => `chrome-extension://test/${path}` };

function practiceTransport(practice: ReturnType<typeof createPracticeServices>) {
  return createLookupTransport({
    cancelScheduledContextProgress() {},
    connectLookup: practice.connectLookup,
    diagnostics: { youtubeCaptions: { counters: { staleLookupMessagesDropped: 0 } } },
    getLatestPopupRequestId: () => 1,
    interactionHandleIsCurrent: () => false,
    writeDiagnostics() {}
  });
}

describe("onboarding practice", () => {
  test("activates only the packaged practice document and its five scenarios", () => {
    for (const scenario of ["welcome", "lookup", "wordbook", "wordwise", "captions"]) {
      expect(onboardingPracticeScenario(new URL(`${runtime.getURL("onboarding-practice.html")}#${scenario}`), runtime))
        .toBe(scenario);
    }
    for (const url of [
      "https://www.youtube.com/watch?v=practice#captions",
      "https://example.com/onboarding-practice.html#wordwise",
      "chrome-extension://another/onboarding-practice.html#captions",
      "chrome-extension://test/onboarding-practice.html?other#captions",
      "chrome-extension://test/onboarding-practice.html#settings",
      "chrome-extension://test/onboarding.html#captions"
    ]) {
      expect(onboardingPracticeScenario(new URL(url), runtime)).toBeNull();
    }
  });

  test("keeps practice saves, mastery, and phrases in memory for that frame only", async () => {
    const wordbook = createPracticeServices("wordbook", "en-US");
    const send = (type: string, canonical?: string) => wordbook.sendMessage({ type, canonical, word: canonical });
    await expect(send("OWH_GET_CONFIG")).resolves.toMatchObject({
      config: {
        siteEnabled: true,
        youtubeCaptionsEnabled: false,
        youtubePlaybackTrackingEnabled: false,
        sendContext: true,
        accountExplanationsEnabled: false,
        llmEnabled: false
      }
    });
    await expect(send("OWH_ADD_UNKNOWN_WORD", "Little Garden")).resolves.toMatchObject({
      wordbook: { words: [expect.objectContaining({ canonical: "resilient" })], phrases: [expect.objectContaining({ canonical: "little garden" })] }
    });
    await expect(send("OWH_MARK_KNOWN", "resilient")).resolves.toMatchObject({
      wordbook: { words: [], mastered: { words: ["resilient"] } }
    });
    await expect(send("OWH_MARK_LEARNING", "resilient")).resolves.toMatchObject({
      wordbook: { words: [expect.objectContaining({ canonical: "resilient" })], mastered: { words: [] } }
    });
    await expect(send("OWH_RECORD_YOUTUBE_ACTIVITY")).resolves.toMatchObject({ ok: false });
    await expect(send("OWH_OPEN_ACCOUNT_SETTINGS")).resolves.toMatchObject({ ok: false });
    await expect(createPracticeServices("wordbook", "en-US").sendMessage({ type: "OWH_GET_WORDBOOK" }))
      .resolves.toMatchObject({ wordbook: { revision: "practice-1", phrases: [] } });
  });

  test("gives every Word Wise sample its own offline gloss and keeps it disabled in other steps", async () => {
    const practice = createPracticeServices("wordwise", "zh-CN");
    await expect(practice.sendMessage({ type: "OWH_GET_CONFIG" })).resolves.toMatchObject({
      config: { inlineGlossEnabled: true, sendContext: true, llmEnabled: false }
    });
    await expect(practice.sendMessage({ type: "OWH_GET_WORDBOOK" })).resolves.toMatchObject({
      wordbook: { words: [{ canonical: "detour" }, { canonical: "improvise" }], phrases: [{ canonical: "change of plans" }] }
    });
    const request = {
      type: "OWH_GENERATE_INLINE_GLOSSES",
      items: [
        { id: "one", term: "detour", context: "A detour took us past the old station.", lookupKind: "word" },
        { id: "two", term: "improvise", context: "We had to improvise when the bridge closed.", lookupKind: "word" },
        { id: "three", term: "change of plans", context: "With a change of plans, we had time to walk beside the river.", lookupKind: "phrase" },
        { id: "unknown", term: "station", context: "A detour took us past the old station.", lookupKind: "word" }
      ]
    } as const;
    const results = [
      { id: "one", gloss: "a different route" },
      { id: "two", gloss: "find a way without a plan" },
      { id: "three", gloss: "a switch to another plan" }
    ];
    for (const [index, result] of results.entries()) {
      // A single hover and a page-wide batch use the same message contract.
      await expect(practice.sendMessage({ ...request, items: [request.items[index]] }))
        .resolves.toEqual({ ok: true, results: [result] });
    }
    await expect(practice.sendMessage({ ...request, items: [...request.items] })).resolves.toEqual({ ok: true, results });
    for (const scenario of ["welcome", "lookup", "wordbook", "captions"] as const) {
      const services = createPracticeServices(scenario, "en-US");
      await expect(services.sendMessage({ type: "OWH_GET_CONFIG" })).resolves.toMatchObject({
        config: { inlineGlossEnabled: false }
      });
      await expect(services.sendMessage({ ...request, items: [...request.items] })).resolves.toEqual({ ok: false, status: "disabled" });
    }
  });

  test("changes subtitle lines with the scene but keeps the current cue while paused", () => {
    const createElement = () => ({ className: "", textContent: "", append: vi.fn() });
    const replaceChildren = vi.fn();
    const caption = { replaceChildren };
    let progress = 0;
    let animationPlayState = "running";
    const clock = {
      animationName: "practice-train-pass",
      playState: "running",
      effect: { getComputedTiming: () => ({ progress }) }
    };
    const train = { getAnimations: () => [clock] };
    const requestFrame = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(1);
    const surface = {
      querySelector: (selector: string) => selector === ".caption-window" ? caption : train,
      ownerDocument: {
        createElement,
        defaultView: {
          matchMedia: () => ({ matches: true, addEventListener: vi.fn() }),
          requestAnimationFrame: requestFrame,
          getComputedStyle: () => ({ animationPlayState })
        }
      }
    };
    const tick = () => requestFrame.mock.lastCall![0](0);
    const paintedLines = () => replaceChildren.mock.lastCall!.map((line: ReturnType<typeof createElement>) => {
      expect(line.className).toBe("caption-visual-line");
      const segment = line.append.mock.lastCall![0];
      expect(segment.className).toBe("ytp-caption-segment");
      return segment.textContent;
    });

    installPracticeCaptions(surface as unknown as HTMLElement);
    expect(paintedLines()).toEqual(["Stay curious.", "Look out the window."]);
    progress = 0.34;
    clock.playState = "paused";
    tick();
    expect(replaceChildren).toHaveBeenCalledTimes(1);
    clock.playState = "running";
    animationPlayState = "paused";
    tick();
    expect(replaceChildren).toHaveBeenCalledTimes(1);
    animationPlayState = "running";
    tick();
    expect(paintedLines()).toEqual(["The river winds", "through the valley."]);
    progress = 0.68;
    tick();
    expect(paintedLines()).toEqual(["Everything slows down at dusk."]);
    progress = 0;
    tick();
    expect(paintedLines()).toEqual(["Stay curious.", "Look out the window."]);
  });

  test("uses the production transport to look up each caption word with its own cue and cancels without Chrome APIs", async () => {
    const practice = createPracticeServices("captions", "en-US");
    await expect(practice.sendMessage({ type: "OWH_GET_WORDBOOK" })).resolves.toMatchObject({
      wordbook: { words: PRACTICE_CAPTION_CUES.map(({ word }) => ({ canonical: word })) }
    });
    const transport = practiceTransport(practice);
    const identity = {
      transportRequestId: "practice-lookup",
      lookupToken: {
        popupGeneration: 1,
        target: { source: "youtube-caption-operation", interactionId: "selection", matchId: "curious", operationId: "op", mediaKeyHash: "sample" }
      }
    };
    const sentences = ["Stay curious.", "The river winds through the valley.", "Everything slows down at dusk."];
    for (const [index, { word, lines, definition: [pos, meaning] }] of PRACTICE_CAPTION_CUES.entries()) {
      const progress = vi.fn();
      const cue = lines.join("\n");
      const request = transport.startLookup({
        word,
        context: `The previous cue mentioned ${word}.\n${cue}`,
        accountContext: cue
      }, identity, () => true, progress);
      expect(request.started).toBe(true);
      const notes = practiceExplanationNotes(word, "en-US");
      const text = `${notes.english}\n\n> “${sentences[index]}”`;
      const explanation = {
        source: "Quick guide",
        text,
        stages: [
          { id: "english", text, lang: "en" },
          { id: "simple-english", text: notes.simpleEnglish, lang: "en" },
          { id: "localized", text: notes.localized, lang: "en-US" }
        ]
      };
      await expect(request.response).resolves.toMatchObject({
        ok: true,
        result: { word, definitions: [{ pos, meaning }], contextExplanation: explanation }
      });
      expect(progress.mock.calls.map(([update]) => update.kind)).toEqual(["start", "provider", "context-result"]);
      expect(progress.mock.calls[0]?.[0]).toMatchObject({ plan: { includeContextExplanation: true } });
      expect(progress.mock.calls[2]?.[0]).toMatchObject({ response: { ok: true, result: explanation } });
    }

    const progress = vi.fn();
    const cancelled = transport.startLookup({ word: "curious", context: "Stay curious." }, identity, () => true, progress);
    cancelled.cancel();
    await expect(cancelled.response).resolves.toMatchObject({ ok: false, status: "cancelled" });
    expect(progress).not.toHaveBeenCalled();
  });

  test.each([
    {
      scenario: "lookup",
      word: "change of plans",
      context: "A detour took us past the old station. With a change of plans , we had time to walk beside the river.",
      text: "A **change of plans** means deciding to do something different from what you intended. Here, it leaves the group time to walk by the river.\n\n> “With a change of plans, we had time to walk beside the river.”",
      meaning: "A decision to do something different from what you had planned."
    },
    {
      scenario: "captions",
      word: "winds through",
      context: "Stay curious.\nLook out the window.\nThe river winds\nthrough the valley.",
      text: "**Winds through** describes a route that bends as it passes through a place. Here, the river curves across the valley.\n\n> “The river winds through the valley.”",
      meaning: "Follows a route that bends or curves through a place."
    },
    {
      scenario: "wordbook",
      word: "beside the path",
      context: "We had to improvise when the bridge closed. A resilient little garden grew beside the path, even after the storm.",
      text: "The quote shows the original wording. The guide has no prepared explanation for this selection.\n\n> “A resilient little garden grew beside the path, even after the storm.”",
      meaning: null
    }
  ] as const)("returns sentence context for the selection '$word' even without a dictionary entry", async ({ scenario, word, context, text, meaning }) => {
    const transport = practiceTransport(createPracticeServices(scenario, "en-US"));
    const request = transport.startLookup({ word, context, lookupKind: "selection" }, {
      transportRequestId: "practice-selection-lookup",
      lookupToken: {
        popupGeneration: 1,
        target: { source: "manual-page", interactionId: "selection", matchId: word }
      }
    }, () => true);
    const { simpleEnglish, localized } = practiceExplanationNotes(word, "en-US");
    await expect(request.response).resolves.toMatchObject({
      ok: true,
      result: {
        word,
        contextExplanation: {
          source: "Quick guide",
          text,
          stages: [
            { id: "english", text, lang: "en" },
            { id: "simple-english", text: simpleEnglish, lang: "en" },
            { id: "localized", text: localized, lang: "en-US" }
          ]
        },
        providerResults: meaning ? [{ definitions: [expect.objectContaining({ meaning })] }] : []
      }
    });
  });

  test("ships distinct detailed notes for all guide terms in every supported explanation language", () => {
    const locales: readonly string[] = SUPPORTED_UI_LOCALES;
    const terms = [
      "curiosity", "detour", "change of plans", "improvise", "resilient", "little garden",
      "stay", "stay curious", "look out the window", "winds through", "at dusk",
      ...PRACTICE_CAPTION_CUES.map(({ word }) => word),
      "beside the path" // A dictionary miss has localized, honest fallback copy.
    ];
    for (const term of terms) {
      const translations = locales.map((locale) => {
        const { english, simpleEnglish, localized } = practiceExplanationNotes(term, locale);
        expect(new Set([english, simpleEnglish, localized]).size, `${locale}: ${term}`).toBe(3);
        expect(localized.trim(), `${locale}: ${term}`).not.toBe("");
        if (term !== "beside the path") {
          expect(localized, `${locale}: ${term}`).not.toBe(practiceExplanationNotes("beside the path", locale).localized);
        }
        return localized;
      });
      expect(new Set(translations).size, term).toBe(locales.length);
    }
  });

  test.each([
    {
      uiLocale: "zh-CN", explanationLocale: "ar-EG", expectedLang: "ar-SA", detailed: "الطريق الرئيسي",
      source: "快速引导", labels: ["快速解释", "简明解释", "深度讲解"]
    },
    {
      uiLocale: "fr-FR", explanationLocale: undefined, expectedLang: "fr-FR", detailed: "quitte la route principale",
      source: "Guide rapide", labels: ["Explication rapide", "Explication simple", "Explication approfondie"]
    }
  ])("chooses $expectedLang for the final stage independently of the popup labels", async ({ uiLocale, explanationLocale, expectedLang, detailed, source, labels }) => {
    const transport = practiceTransport(createPracticeServices("welcome", uiLocale, explanationLocale));
    const request = transport.startLookup({ word: "curiosity", context: "On this walk, curiosity led me away from the main road." }, {
      transportRequestId: "localized-guide-lookup",
      lookupToken: {
        popupGeneration: 1,
        target: { source: "legacy-dom", interactionId: "highlight", matchId: "curiosity" }
      }
    }, () => true);
    const response = await request.response;
    expect(response).toMatchObject({
      ok: true,
      result: {
        contextExplanation: {
          source,
          stages: [
            { id: "english", label: labels[0], lang: "en", text: expect.stringContaining("**Curiosity** is the desire to find out more.") },
            { id: "simple-english", label: labels[1], lang: "en", text: "The walker wants to see what is off the main road. That is why they leave it." },
            { id: "localized", label: labels[2], lang: expectedLang, text: expect.stringContaining(detailed) }
          ]
        }
      }
    });
    expect(response.result.contextExplanation.stages[2].text).toContain("> Out of curiosity, I opened the old box.");
  });
});
