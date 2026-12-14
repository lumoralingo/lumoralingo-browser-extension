import { normalizeSurface } from "../../../../../packages/core-highlighter/src/index.js";
import { identifyLexicalItem, matchEntries } from "@lumoralingo/language-core";
import { handleLookupStreamPort } from "../../background/lookup/lookup-stream.js";
import { resolveSupportedLocale, translate } from "../../i18n.js";
import { PRACTICE_CAPTION_CUES } from "./practice-captions.js";
import { practiceExplanationNotes } from "./practice-explanations.js";

const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" });
const CONTEXT_LIMIT = 280;

const SAMPLE_ENTRIES = new Map([
  ["curiosity", ["noun", "A strong desire to learn or know something."]],
  ["detour", ["noun", "A different route taken instead of the usual or direct one."]],
  ["change of plans", ["phrase", "A decision to do something different from what you had planned."]],
  ["improvise", ["verb", "To make or do something without preparing it in advance."]],
  ["resilient", ["adjective", "Able to recover after something difficult happens."]],
  ["little garden", ["phrase", "A small area where plants are grown."]],
  ["stay", ["verb", "To continue in the same place or condition."]],
  ["stay curious", ["phrase", "Keep asking questions and wanting to learn more."]],
  ["look out the window", ["phrase", "Look through a window at what is outside."]],
  ["winds through", ["phrase", "Follows a route that bends or curves through a place."]],
  ["at dusk", ["phrase", "Around the time when daylight fades in the evening."]],
  ...PRACTICE_CAPTION_CUES.map(({ word, definition }) => [word, definition])
]);
const PRACTICE_GLOSSES = new Map([
  ["detour", "a different route"],
  ["improvise", "find a way without a plan"],
  ["change of plans", "a switch to another plan"]
]);
const SEED_WORDS = {
  welcome: ["curiosity"],
  wordbook: ["resilient"],
  wordwise: [...PRACTICE_GLOSSES.keys()],
  captions: PRACTICE_CAPTION_CUES.map(({ word }) => word)
};
const PROVIDER_ID = "practice-dictionary";
// Use the account wordbook's learning/mastery policy, but keep all data in this frame.
const SOURCE = "lumoralingo";
const OPAQUE_KEY = "onboarding-practice";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createPracticeServices(scenario, uiLocale, explanationLocale) {
  const learning = new Map((SEED_WORDS[scenario] ?? []).map((term) => [term, entryFor(term)]));
  const mastered = new Set();
  let revision = 1;
  const config = {
    siteEnabled: true,
    youtubeCaptionsEnabled: scenario === "captions",
    youtubePlaybackTrackingEnabled: false,
    lumoraSignedIn: false,
    // Collect the sample sentence for in-document lookup and glosses, not for a provider.
    sendContext: true,
    accountExplanationsEnabled: false,
    llmEnabled: false,
    inlineGlossEnabled: scenario === "wordwise",
    // Practice serves glosses locally and does not have an account session.
    inlineGlossSource: "custom",
    diagnosticsEnabled: false,
    runtimeDiagnosticsEnabled: false,
    opaqueWordbookKey: OPAQUE_KEY,
    uiLocale
  };

  function wordbook() {
    return {
      lang: "en", revision: `practice-${revision}`,
      words: Array.from(learning.values()).filter((entry) => entry.kind === "word"),
      phrases: Array.from(learning.values()).filter((entry) => entry.kind === "phrase"),
      mastered: {
        words: Array.from(mastered).filter((term) => !term.includes(" ")),
        phrases: Array.from(mastered).filter((term) => term.includes(" "))
      }
    };
  }

  async function sendMessage(message) {
    switch (message.type) {
      case "OWH_GET_CONFIG":
        return { ok: true, config };
      case "OWH_GET_WORDBOOK":
        return { ok: true, config, source: SOURCE, wordbook: wordbook(), opaqueWordbookKey: OPAQUE_KEY };
      case "OWH_GET_REMOVABLE_LOCAL_WORDS":
        return { ok: true, canonicals: [] };
      case "OWH_GENERATE_INLINE_GLOSSES":
        return config.inlineGlossEnabled ? practiceGlosses(message.items) : { ok: false, status: "disabled" };
      case "OWH_ADD_UNKNOWN_WORD":
      case "OWH_MARK_KNOWN":
      case "OWH_MARK_LEARNING":
        break;
      default:
        // Practice never delegates to the extension worker or a provider.
        return { ok: false, status: "unavailable-in-practice" };
    }
    const canonical = normalizeSurface(message.canonical || message.word);
    if (!canonical) {
      return { ok: false, status: "missing-term" };
    }
    await delay(220);
    let entry;
    if (message.type === "OWH_MARK_KNOWN") {
      learning.delete(canonical);
      mastered.add(canonical);
    } else {
      mastered.delete(canonical);
      entry = entryFor(canonical);
      learning.set(canonical, entry);
    }
    revision += 1;
    return {
      ok: true,
      mode: SOURCE,
      canonicalText: canonical,
      entry,
      wordbook: wordbook(),
      opaqueWordbookKey: OPAQUE_KEY
    };
  }

  const contextSettings = { uiLocale, locale: resolveSupportedLocale(explanationLocale, uiLocale) };
  return Object.freeze({ sendMessage, connectLookup: () => connectPracticeLookup(contextSettings) });
}

function practiceGlosses(items) {
  const results = (Array.isArray(items) ? items : []).flatMap((item) => {
    const gloss = PRACTICE_GLOSSES.get(normalizeSurface(item?.term ?? ""));
    return gloss && typeof item?.id === "string" ? [{ id: item.id, gloss }] : [];
  });
  return results.length ? { ok: true, results } : { ok: false, status: "invalid-request", results };
}

function entryFor(canonical) {
  const { itemType: kind, learningLanguage } = identifyLexicalItem(canonical, "en");
  return { id: `practice:${kind}:${canonical}`, learningLanguage, surface: canonical, canonical, kind, source: "unfamiliar" };
}

function connectPracticeLookup(contextSettings) {
  // Both ends stay in this document. Use the real stream handler and the real
  // content transport so loading, freshness and cancellation use the same path.
  let connected = true;
  const disconnectListeners = new Set();
  const clientMessages = new Set();
  const serverMessages = new Set();
  const port = (incoming, outgoing) => ({
    onMessage: { addListener: (listener) => incoming.add(listener) },
    onDisconnect: { addListener: (listener) => disconnectListeners.add(listener) },
    postMessage: (message) => queueMicrotask(() => {
      if (connected) {
        for (const listener of outgoing) listener(message);
      }
    }),
    disconnect() {
      if (!connected) return;
      connected = false;
      for (const listener of disconnectListeners) listener();
      disconnectListeners.clear();
      clientMessages.clear();
      serverMessages.clear();
    }
  });
  handleLookupStreamPort(port(serverMessages, clientMessages), (message, callbacks) =>
    practiceLookup(message, callbacks, contextSettings)
  );
  return port(clientMessages, serverMessages);
}

async function practiceLookup(message, { signal, onLookupStart, onProviderResult, onContextResult }, contextSettings) {
  const word = String(message.word ?? "");
  const canonical = normalizeSurface(message.canonical || word).replace(/[.,!?;:]+$/, "");
  const [pos, meaning] = SAMPLE_ENTRIES.get(canonical) ?? [];
  const contextExplanation = practiceContext(message, word, canonical, contextSettings);
  onLookupStart({
    dictionaryProviderIds: [PROVIDER_ID],
    translationProviderIds: [],
    includeContextExplanation: Boolean(contextExplanation)
  });
  await delay(160);
  if (signal.aborted) return { ok: false, status: "cancelled" };

  const result = meaning ? { word, definitions: [{ pos, meaning }] } : { word };
  onProviderResult({
    providerId: PROVIDER_ID,
    category: "dictionary",
    response: meaning ? { ok: true, result } : { ok: false, notFound: true }
  });
  if (contextExplanation) onContextResult({ ok: true, result: contextExplanation });
  return { ok: true, result: {
    ...result,
    providerResults: meaning ? [{ ...result, providerId: PROVIDER_ID }] : [],
    contextExplanation
  } };
}

function practiceContext(message, word, canonical, { uiLocale, locale }) {
  const compact = (value) => String(value ?? "").slice(0, CONTEXT_LIMIT)
    .replace(/\s+/gu, " ").replace(/\s+([,.;:!?])/gu, "$1").trim();
  const containsTerm = (text) => Boolean(canonical) &&
    matchEntries(text, { words: [canonical], phrases: [] }, { learningLanguage: "en" }).length > 0;
  // The shared caption request includes the selected cue separately from its rolling history.
  const cue = compact(message.accountContext);
  const context = (containsTerm(cue) ? cue : compact(message.context)) || compact(word);
  if (!context) return undefined;

  const matches = [...SENTENCES.segment(context)].filter(({ segment }) => containsTerm(segment));
  // Don't guess if the selection spans or appears in multiple sentences.
  const excerpt = matches.length === 1 ? matches[0].segment.trim() : context;
  const quote = `> “${excerpt.replace(/[\\`*_[\]~]/gu, "\\$&")}”`;
  const { english, simpleEnglish, localized } = practiceExplanationNotes(canonical, locale);
  const text = `${english}\n\n${quote}`;
  return {
    text,
    source: translate(uiLocale, "onboarding.title"),
    stages: [
      { id: "english", label: translate(uiLocale, "lookup.context.english"), text, lang: "en" },
      { id: "simple-english", label: translate(uiLocale, "lookup.context.simpleEnglish"), text: simpleEnglish, lang: "en" },
      { id: "localized", label: translate(uiLocale, "lookup.context.localized"), text: localized, lang: locale }
    ]
  };
}
