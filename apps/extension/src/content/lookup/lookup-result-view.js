import { extensionI18n, localeDirection } from "../../i18n.js";
import {
  createDictionaryAudioPlayer,
  normalizeDictionaryEntryAudio,
  resolveDictionaryAudioUrl
} from "./dictionary-audio.js";

const t = (key, values) => extensionI18n.t(key, values);

export function createLookupResultView(options) {
  const { appendLearningActionButtons, issueTrustedOperationCapability, popupAnchorRects, positionPopup } = options;
  const dictionaryAudioPlayer = options.dictionaryAudioPlayer ?? createDictionaryAudioPlayer();
  const { popupMarkdownNode } = options.markdown;
  const {
    applyButtonStyle,
    applyContextStageActionsStyle,
    applyContextStageToggleIconStyle,
    applyContextStageToggleStyle,
    applyPopupContentStyle,
    applyPopupSectionStyle,
    applyPopupStageStyle
  } = options.styles;
  let contextExplanationInstance = 0;
  let dictionaryResultInstance = 0;
  function resultNode(result, options = {}) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);

    if (result.contextExplanation?.text) {
      wrapper.append(contextExplanationNode(result.contextExplanation));
    }

    const providerResults =
      Array.isArray(result.providerResults) && result.providerResults.length > 0 ? result.providerResults : [result];
    for (const providerResult of providerResults) {
      const node = singleProviderResultNode(providerResult);
      if (node) {
        wrapper.append(node);
      }
    }
    syncProviderDictionaryAccordion(wrapper);

    const providerIssues = actionableProviderErrors(result.errors);
    if (providerIssues.length > 0) {
      wrapper.append(providerErrorsNode(providerIssues));
    }

    appendLearningActionButtons(wrapper, options);
    return wrapper;
  }

  function contextExplanationNode(explanation, options = {}) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-context-explanation", "");
    if (options.streaming) {
      section.setAttribute("data-owh-streaming", "");
    }
    const title = document.createElement("strong");
    title.textContent = t("lookup.context.title");
    if (options.showTitle !== false) {
      section.append(title);
    }
    const stages = Array.isArray(explanation.stages) && explanation.stages.length > 0 ? explanation.stages : null;
    const expandedStageIds = options.expandedStageIds instanceof Set ? options.expandedStageIds : new Set();
    const supplementalStages = [];
    if (stages) {
      for (const stage of stages) {
        const stageNode = document.createElement("div");
        stageNode.setAttribute("data-owh-context-stage", stage.id ?? "stage");
        const supplementalKind = supplementalContextStageKind(stage);
        const stageTitle = document.createElement("b");
        stageTitle.textContent = contextStageDisplayName(stage);
        const stageText = popupMarkdownNode(stage.text);
        if (typeof stage.lang === "string" && stage.lang) {
          stageText.lang = stage.lang;
          stageText.dir = localeDirection(stage.lang);
        }
        stageNode.append(...(supplementalKind ? [stageText] : [stageTitle, stageText]));
        applyPopupStageStyle(stageNode);
        if (supplementalKind) {
          contextExplanationInstance += 1;
          stageNode.id = `owh-context-${supplementalKind}-${contextExplanationInstance}`;
          stageNode.setAttribute("data-owh-context-supplemental", supplementalKind);
          if (supplementalKind === "localized") {
            stageNode.setAttribute("data-owh-context-localized", "");
          }
          setContextStageExpanded(stageNode, expandedStageIds.has(supplementalKind));
          supplementalStages.push({ kind: supplementalKind, node: stageNode });
          continue;
        }
        section.append(stageNode);
      }
    } else {
      const text = popupMarkdownNode(explanation.text);
      section.append(text);
    }
    const source = document.createElement("small");
    source.setAttribute("data-owh-context-status", "");
    source.textContent = t("lookup.context.source", {
      source: explanation.source || t("common.unknown"),
      model: explanation.model ? ` / ${explanation.model}` : "",
      status: options.streaming
        ? t("lookup.context.generating")
        : explanation.incomplete
          ? t("lookup.context.incomplete")
          : ""
    });
    if (explanation.incomplete) {
      const warning = document.createElement("p");
      warning.setAttribute("data-owh-context-incomplete", "");
      warning.setAttribute("data-owh-progress-error", "");
      warning.textContent =
        explanation.errorStatus === "timeout"
          ? t("lookup.context.incompleteTimeout")
          : t("lookup.context.incompleteGeneric");
      warning.style.setProperty("margin", "2px 0", "important");
      warning.style.setProperty("color", "var(--owh-popup-warning)", "important");
      section.append(warning);
    }
    section.append(source);
    if (supplementalStages.length > 0) {
      const controls = document.createElement("div");
      controls.setAttribute("data-owh-context-stage-actions", "");
      applyContextStageActionsStyle(controls);
      for (const stage of supplementalStages) {
        controls.append(contextStageToggleNode(stage.node, stage.kind, expandedStageIds.has(stage.kind)));
      }
      section.append(controls, ...supplementalStages.map((stage) => stage.node));
    }
    applyPopupSectionStyle(section);
    return section;
  }

  function supplementalContextStageKind(stage) {
    const id = String(stage?.id ?? "").toLowerCase();
    if (id === "simple-english" || id === "simple_english" || id === "simple") {
      return "simple-english";
    }
    if (id === "localized" || id === "local" || id === "explanation-locale") {
      return "localized";
    }
    return null;
  }

  function contextStageDisplayName(stage) {
    const kind = supplementalContextStageKind(stage);
    if (kind === "simple-english") {
      return t("lookup.context.simpleEnglish");
    }
    if (kind === "localized") {
      return t("lookup.context.localized");
    }
    return String(stage?.id ?? "").toLowerCase() === "english"
      ? t("lookup.context.english")
      : t("lookup.context.title");
  }

  function expandedContextStageIds(container) {
    return new Set(
      Array.from(container.querySelectorAll("[data-owh-context-stage-toggle][aria-expanded='true']"))
        .map((button) => button.getAttribute("data-owh-context-stage-toggle"))
        .filter(Boolean)
    );
  }

  function setContextStageExpanded(stage, expanded) {
    stage.hidden = !expanded;
    if (expanded) {
      stage.removeAttribute("aria-hidden");
      applyPopupStageStyle(stage);
      stage.style.setProperty("margin-top", "8px", "important");
      return;
    }
    stage.setAttribute("aria-hidden", "true");
    stage.style.setProperty("display", "none", "important");
  }

  function contextStageToggleNode(stage, kind, expanded) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-context-stage-toggle", kind);
    if (kind === "localized") {
      button.setAttribute("data-owh-context-localized-toggle", "");
    } else {
      button.setAttribute("data-owh-context-simple-toggle", "");
    }
    button.setAttribute("aria-controls", stage.id);
    button.setAttribute("aria-expanded", String(expanded));

    const label = document.createElement("span");
    const name = kind === "localized" ? t("lookup.context.localized") : t("lookup.context.simpleEnglish");
    label.textContent = name;
    const updateState = (nextExpanded) => {
      button.setAttribute("aria-expanded", String(nextExpanded));
      const actionLabel = t(nextExpanded ? "lookup.context.hideStage" : "lookup.context.showStage", { name });
      button.setAttribute("aria-label", actionLabel);
      button.title = actionLabel;
      setContextStageExpanded(stage, nextExpanded);
    };

    button.append(kind === "localized" ? contextLocalizedToggleIcon() : contextSimpleEnglishToggleIcon(), label);
    applyContextStageToggleStyle(button);
    updateState(expanded);
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      updateState(button.getAttribute("aria-expanded") !== "true");
      const popup = button.closest("[data-owh-popup]");
      const anchorRect = popup ? popupAnchorRects.get(popup) : null;
      if (popup && anchorRect) {
        positionPopup(popup, anchorRect);
      }
    });
    return button;
  }

  function contextSimpleEnglishToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    for (const data of ["M4 19 9.5 5h2L17 19", "M6 14h9", "m18 5 .7 1.6L20.5 7l-1.8.5L18 9l-.7-1.5L15.5 7l1.8-.4Z"]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function contextLocalizedToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const paths = ["m5 8 6 6", "m4 14 6-6 2-3", "M2 5h12", "M7 2h1", "m22 22-5-10-5 10", "M14 18h6"];
    for (const data of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function singleProviderResultNode(result, options = {}) {
    const providerId = options.providerId ?? result?.providerId;
    const translationSource = standaloneTranslationSource(result, providerId);
    if (translationSource) {
      return richTranslationResultNode(translationSource);
    }

    const dictionarySources = dictionaryDisplaySources(result);
    const genericSource = dictionarySources.length > 0 ? null : genericDictionarySource(result, providerId);
    const sources =
      dictionarySources.length > 0 ? dictionarySources : genericSource?.entries.length > 0 ? [genericSource] : [];
    return sources.length > 0 ? richDictionaryResultNode(sources) : null;
  }

  function standaloneTranslationSource(result, providerId) {
    const translationRecords = Array.isArray(result?.translations) ? result.translations.map(dictionaryRecord) : [];
    const translations = [];
    const seen = new Set();
    for (const translation of translationRecords) {
      const text = dictionaryText(translation.text);
      if (!text || seen.has(text)) {
        continue;
      }
      seen.add(text);
      translations.push({
        text,
        provider: dictionaryText(translation.provider),
        sourceLang: dictionaryText(translation.sourceLang),
        targetLang: dictionaryText(translation.targetLang)
      });
    }
    if (translations.length === 0) {
      return null;
    }

    const definitions = Array.isArray(result?.definitions) ? result.definitions.map(dictionaryRecord) : [];
    const hasDictionaryDefinition = definitions.some((definition) => {
      const meaning = dictionaryText(definition.meaning);
      return meaning && meaning.toLowerCase() !== "translation";
    });
    const hasDictionaryContent = Boolean(
      dictionaryText(result?.phonetic) ||
      hasDictionaryDefinition ||
      (Array.isArray(result?.examples) && result.examples.length > 0) ||
      (Array.isArray(result?.dictionarySources) && result.dictionarySources.length > 0)
    );
    if (hasDictionaryContent) {
      return null;
    }

    const sourceId =
      dictionaryText(providerId) ??
      translations.find((translation) => translation.provider)?.provider ??
      dictionaryText(result?.source) ??
      "translation";
    return {
      sourceId,
      displayName: dictionaryProviderDisplayName(sourceId),
      translations
    };
  }

  function genericDictionarySource(result, providerId) {
    const sourceId = dictionaryText(providerId) ?? dictionaryText(result?.source) ?? "provider";
    const definitions = Array.isArray(result?.definitions)
      ? result.definitions
          .map((definition) => dictionaryRecord(definition))
          .filter((definition) => dictionaryText(definition.meaning))
      : [];
    const examples = Array.isArray(result?.examples)
      ? result.examples.map((text) => ({ text: dictionaryText(text) })).filter((example) => example.text)
      : [];
    const translations = Array.isArray(result?.translations)
      ? result.translations.map((translation) => dictionaryText(dictionaryRecord(translation).text)).filter(Boolean)
      : [];
    const entry = dictionaryDisplayEntry(
      {
        word: dictionaryText(result?.word) ?? "lookup",
        headword: dictionaryText(result?.word) ?? "lookup",
        pronunciation: dictionaryText(result?.phonetic),
        senses: definitions.map((definition, index) => ({
          index: index + 1,
          part_of_speech: dictionaryText(definition.pos),
          definitions: [
            {
              text: dictionaryText(definition.meaning),
              translation: dictionaryText(definition.translation),
              markdown: true
            }
          ],
          examples: index === 0 ? examples : []
        })),
        translations,
        examples,
        extra_examples: definitions.length === 0 ? examples : []
      },
      sourceId
    );
    return {
      sourceId,
      displayName: dictionaryProviderDisplayName(sourceId),
      entries: entry ? [entry] : []
    };
  }

  function dictionaryProviderDisplayName(sourceId) {
    const names = {
      "free-dictionary-api": "Free Dictionary API",
      datamuse: "Datamuse",
      backend: t("lookup.provider.backendDictionary"),
      mock: t("lookup.provider.mockDictionary"),
      "custom-http": t("lookup.provider.customDictionary"),
      "mymemory-translate": "MyMemory",
      "google-translate": "Google Translate",
      "microsoft-translator": "Microsoft Translator",
      deepl: "DeepL",
      deeplx: "DeepLX"
    };
    return (
      names[sourceId] ??
      sourceId
        .split(/[-_]+/)
        .filter(Boolean)
        .map((part) => (part.length <= 3 ? part.toUpperCase() : `${part[0].toUpperCase()}${part.slice(1)}`))
        .join(" ")
    );
  }

  const ECDICT_POS_LABELS = {
    a: "adjective",
    adj: "adjective",
    adv: "adverb",
    art: "article",
    c: "conjunction",
    conj: "conjunction",
    d: "determiner",
    e: "exclamation",
    i: "preposition",
    int: "interjection",
    interj: "interjection",
    j: "adjective",
    m: "numeral",
    n: "noun",
    num: "numeral",
    o: "pronoun",
    p: "pronoun",
    prep: "preposition",
    pron: "pronoun",
    q: "quantifier",
    r: "adverb",
    t: "article",
    u: "interjection",
    v: "verb",
    vi: "intransitive verb",
    vt: "transitive verb",
    x: "unknown"
  };
  const ECDICT_SPACE_ONLY_POS_PREFIXES = new Set(["n", "v", "vi", "vt"]);

  function dictionaryDisplaySources(result) {
    if (!Array.isArray(result?.dictionarySources)) {
      return [];
    }
    const resourceBaseUrl = dictionaryText(result.resourceBaseUrl);
    return result.dictionarySources
      .map((rawSource) => {
        const source = dictionaryRecord(rawSource);
        const sourceId = dictionaryText(source.sourceId);
        const entries = Array.isArray(source.entries)
          ? source.entries.map((entry) => dictionaryDisplayEntry(entry, sourceId, resourceBaseUrl)).filter(Boolean)
          : [];
        if (!sourceId || entries.length === 0) {
          return null;
        }
        return {
          sourceId,
          displayName: dictionaryText(source.displayName) ?? sourceId,
          entries
        };
      })
      .filter(Boolean);
  }

  function dictionaryDisplayEntry(value, sourceId, resourceBaseUrl) {
    const entry = dictionaryRecord(value);
    if (Object.keys(entry).length === 0) {
      return null;
    }
    const definitions = dictionaryDefinitions(entry.definitions, sourceId);
    const translations = dictionaryUniqueStrings([
      ...dictionaryStrings(entry.translations),
      ...definitions.map((definition) => definition.translation)
    ]);
    const senses = dictionarySenses(entry, sourceId, definitions, translations);
    const pronunciations = Array.isArray(entry.pronunciations) ? entry.pronunciations.map(dictionaryRecord) : [];
    const regionalPronunciation = (region) =>
      pronunciations.find((pronunciation) => dictionaryText(pronunciation.region)?.toLowerCase() === region);
    const primaryPronunciation = pronunciations[0] ?? {};
    const ukPronunciation = regionalPronunciation("uk") ?? {};
    const usPronunciation = regionalPronunciation("us") ?? {};
    const phrases = dictionaryPhrases(entry.phrases, sourceId);
    const audio = normalizeDictionaryEntryAudio(entry, pronunciations, resourceBaseUrl);

    const displayEntry = {
      sourceId,
      word: dictionaryText(entry.word),
      headword: dictionaryText(entry.headword) ?? dictionaryText(entry.word) ?? "lookup",
      homnum: typeof entry.homnum === "string" || typeof entry.homnum === "number" ? entry.homnum : undefined,
      partOfSpeech: dictionaryText(entry.part_of_speech) ?? senses.find((sense) => sense.partOfSpeech)?.partOfSpeech,
      pronunciation: dictionaryText(entry.pronunciation) ?? dictionaryText(primaryPronunciation.value),
      pronunciationUk: dictionaryText(entry.pronunciation_uk) ?? dictionaryText(ukPronunciation.value),
      pronunciationUs: dictionaryText(entry.pronunciation_us) ?? dictionaryText(usPronunciation.value),
      audio,
      frequency: typeof entry.frequency === "number" && Number.isFinite(entry.frequency) ? entry.frequency : undefined,
      inflections: dictionaryInflections(
        Array.isArray(entry.inflections) || typeof entry.inflections === "string" ? entry.inflections : entry.forms
      ),
      senses,
      definitions,
      translations,
      tags: dictionaryStrings(entry.tags),
      labels: dictionaryStrings(entry.labels),
      phrasalVerbs: [
        ...dictionaryPhrases(entry.phrasal_verbs, sourceId),
        ...phrases.filter((phrase) => phrase.type === "phrasal_verb")
      ],
      phrases: phrases.filter((phrase) => phrase.type !== "phrasal_verb"),
      idioms: dictionaryPhrases(entry.idioms, sourceId),
      collocations: [
        ...dictionaryPhrases(entry.collocations, sourceId),
        ...senses.flatMap((sense) => sense.collocations)
      ],
      relatedTerms: dictionaryRelatedTerms(entry.related_terms),
      links: dictionaryLinks(entry.links),
      etymology: entry.etymology,
      verbTable: entry.verb_table,
      thesaurus: entry.thesaurus,
      extraExamples: dictionaryExamples(entry.extra_examples ?? entry.examples)
    };
    return dictionaryEntryHasDisplayContent(displayEntry) ? displayEntry : null;
  }

  function dictionaryEntryHasDisplayContent(entry) {
    return Boolean(
      entry.partOfSpeech ||
      entry.pronunciation ||
      entry.pronunciationUk ||
      entry.pronunciationUs ||
      entry.audio?.uk ||
      entry.audio?.us ||
      entry.audio?.other?.length > 0 ||
      entry.frequency !== undefined ||
      (typeof entry.inflections === "string" ? entry.inflections.trim() : entry.inflections.length > 0) ||
      [
        "senses",
        "definitions",
        "translations",
        "tags",
        "labels",
        "phrasalVerbs",
        "phrases",
        "idioms",
        "collocations",
        "relatedTerms",
        "links",
        "extraExamples"
      ].some((field) => entry[field].length > 0) ||
      dictionaryStructuredValueHasContent(entry.etymology) ||
      dictionaryStructuredValueHasContent(entry.verbTable) ||
      dictionaryStructuredValueHasContent(entry.thesaurus)
    );
  }

  function dictionaryStructuredValueHasContent(value) {
    if (typeof value === "string") {
      return Boolean(value.trim());
    }
    if (Array.isArray(value)) {
      return value.some(dictionaryStructuredValueHasContent);
    }
    if (value && typeof value === "object") {
      return Object.values(value).some(dictionaryStructuredValueHasContent);
    }
    return false;
  }

  function dictionarySenses(entry, sourceId, entryDefinitions, entryTranslations) {
    if (Array.isArray(entry.senses) && entry.senses.length > 0) {
      return entry.senses.map((rawSense, index) => {
        const sense = dictionaryRecord(rawSense);
        const definitions = dictionaryDefinitions(sense.definitions, sourceId);
        const translations = dictionaryUniqueStrings([
          ...dictionaryStrings(sense.translations),
          ...definitions.map((definition) => definition.translation)
        ]);
        const firstRawDefinition = dictionaryRecord(
          Array.isArray(sense.definitions) ? sense.definitions[0] : undefined
        );
        const rawDefinition =
          dictionaryText(sense.definition) ??
          dictionaryText(firstRawDefinition.text) ??
          dictionaryText(firstRawDefinition.meaning) ??
          definitions[0]?.text;
        const ecdictDefinition = sourceId === "free_ecdict" ? parseEcdictDefinition(rawDefinition) : null;
        const definition = ecdictDefinition?.text ?? rawDefinition ?? translations[0];
        const translation =
          dictionaryText(sense.definition_cn) ??
          translations[0] ??
          definitions.find((item) => item.translation)?.translation;
        const metadata = dictionaryRecord(sense.metadata);
        const relatedTerms = dictionaryRelatedTerms(sense.related_terms);
        return {
          index: typeof sense.index === "number" || typeof sense.index === "string" ? sense.index : index + 1,
          grammar: dictionaryText(sense.grammar),
          partOfSpeech: dictionaryText(sense.part_of_speech) ?? ecdictDefinition?.partOfSpeech,
          domain: dictionaryText(sense.domain) ?? dictionaryText(metadata.domain) ?? dictionaryText(metadata.topic),
          definition,
          definitionMarkdown: Boolean(definitions.find((item) => item.text === definition)?.markdown),
          translation: translation && translation !== definition ? translation : undefined,
          definitions,
          examples: dictionaryExamples(sense.examples),
          synonyms: dictionaryUniqueStrings([
            ...dictionaryStrings(sense.synonyms),
            ...relatedTerms.filter((term) => term.relation === "synonym").map((term) => term.term)
          ]),
          relatedTerms,
          labels: dictionaryStrings(sense.labels),
          tags: dictionaryStrings(sense.tags),
          note: dictionaryText(sense.note) ?? dictionaryText(metadata.note) ?? dictionaryText(metadata.usage_note),
          noteExamples: dictionaryExamples(sense.note_examples),
          collocations: dictionaryPhrases(sense.collocations, sourceId)
        };
      });
    }

    const examples = dictionaryExamples(entry.examples);
    if (entryDefinitions.length > 0) {
      return entryDefinitions.map((definition, index) => ({
        index: index + 1,
        definition: definition.text,
        definitionMarkdown: Boolean(definition.markdown),
        translation: definition.translation,
        definitions: [definition],
        examples,
        synonyms: [],
        relatedTerms: [],
        labels: definition.labels,
        tags: dictionaryStrings(entry.tags),
        noteExamples: [],
        collocations: []
      }));
    }
    if (entryTranslations.length > 0) {
      return [
        {
          index: 1,
          definition: entryTranslations.join("; "),
          definitionMarkdown: false,
          definitions: [],
          examples,
          synonyms: [],
          relatedTerms: [],
          labels: dictionaryStrings(entry.labels),
          tags: dictionaryStrings(entry.tags),
          noteExamples: [],
          collocations: []
        }
      ];
    }
    return [];
  }

  function dictionaryDefinitions(value, sourceId) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawDefinition) => {
        if (typeof rawDefinition === "string") {
          const text = rawDefinition.trim();
          return text ? { text, labels: [] } : null;
        }
        const definition = dictionaryRecord(rawDefinition);
        const rawText =
          dictionaryText(definition.text) ??
          dictionaryText(definition.meaning) ??
          dictionaryText(definition.definition);
        if (!rawText) {
          return null;
        }
        const ecdictDefinition = sourceId === "free_ecdict" ? parseEcdictDefinition(rawText) : null;
        return {
          text: ecdictDefinition?.text ?? rawText,
          translation: dictionaryText(definition.translation),
          language: dictionaryText(definition.language),
          labels: dictionaryStrings(definition.labels),
          markdown: definition.markdown === true
        };
      })
      .filter(Boolean);
  }

  function dictionaryExamples(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawExample) => {
        if (typeof rawExample === "string") {
          const text = rawExample.trim();
          return text ? { text, labels: [] } : null;
        }
        const example = dictionaryRecord(rawExample);
        const metadata = dictionaryRecord(example.metadata);
        const text = dictionaryText(example.text);
        const translation = dictionaryText(example.translation);
        if (!text && !translation) {
          return null;
        }
        return {
          text,
          translation,
          source: dictionaryText(example.source),
          grammarPattern: dictionaryText(example.grammar_pattern) ?? dictionaryText(metadata.grammar_pattern),
          labels: dictionaryStrings(example.labels)
        };
      })
      .filter(Boolean);
  }

  function dictionaryRelatedTerms(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawTerm) => {
        if (typeof rawTerm === "string") {
          const term = rawTerm.trim();
          return term ? { term, labels: [] } : null;
        }
        const item = dictionaryRecord(rawTerm);
        const term = dictionaryText(item.term) ?? dictionaryText(item.word);
        if (!term) {
          return null;
        }
        return {
          term,
          relation: dictionaryText(item.relation),
          definition: dictionaryText(item.definition),
          translation: dictionaryText(item.translation),
          labels: dictionaryStrings(item.labels)
        };
      })
      .filter(Boolean);
  }

  function dictionaryLinks(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawLink) => {
        const link = dictionaryRecord(rawLink);
        const text =
          dictionaryText(link.label) ??
          dictionaryText(link.source_text) ??
          dictionaryText(link.target) ??
          dictionaryText(link.href);
        return text
          ? {
              text,
              relation: dictionaryText(link.relation),
              target: dictionaryText(link.target)
            }
          : null;
      })
      .filter(Boolean);
  }

  function dictionaryPhrases(value, sourceId) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawPhrase) => {
        if (typeof rawPhrase === "string") {
          const phrase = rawPhrase.trim();
          return phrase ? { phrase, type: "phrase", examples: [], labels: [] } : null;
        }
        const item = dictionaryRecord(rawPhrase);
        const definitions = dictionaryDefinitions(item.definitions, sourceId);
        const translations = dictionaryUniqueStrings([
          ...dictionaryStrings(item.translations),
          ...definitions.map((definition) => definition.translation)
        ]);
        const phrase = dictionaryText(item.phrase) ?? dictionaryText(item.pattern) ?? dictionaryText(item.word);
        const definition = dictionaryText(item.definition) ?? definitions[0]?.text;
        const translation = dictionaryText(item.definition_cn) ?? translations[0] ?? definitions[0]?.translation;
        if (!phrase && !definition && !translation) {
          return null;
        }
        return {
          phrase,
          pattern: dictionaryText(item.pattern),
          type: dictionaryText(item.type),
          partOfSpeech: dictionaryText(item.part_of_speech),
          definition,
          translation,
          examples: dictionaryExamples(item.examples),
          labels: dictionaryStrings(item.labels)
        };
      })
      .filter(Boolean);
  }

  function dictionaryInflections(value) {
    if (typeof value === "string") {
      return value.trim();
    }
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawForm) => {
        if (typeof rawForm === "string") {
          const form = rawForm.trim();
          return form ? { form, tags: [] } : null;
        }
        const item = dictionaryRecord(rawForm);
        const form = dictionaryText(item.form);
        const label = dictionaryText(item.label);
        return form || label ? { form, label, tags: dictionaryStrings(item.tags) } : null;
      })
      .filter(Boolean);
  }

  function parseEcdictDefinition(value) {
    const text = dictionaryText(value);
    if (!text) {
      return null;
    }
    const match = text.match(/^\s*([A-Za-z][A-Za-z-]*)\.?\s+(.+?)\s*$/);
    if (!match) {
      return null;
    }
    const prefix = match[1]?.toLowerCase();
    const definition = dictionaryText(match[2]);
    if (!prefix || !definition || !ECDICT_POS_LABELS[prefix]) {
      return null;
    }
    const hasDot = text.slice(0, match[1].length + 1).includes(".");
    if (!hasDot && !ECDICT_SPACE_ONLY_POS_PREFIXES.has(prefix)) {
      return null;
    }
    return { text: definition, partOfSpeech: ECDICT_POS_LABELS[prefix] };
  }

  function dictionaryRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function dictionaryText(value) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  function dictionaryStrings(value) {
    return Array.isArray(value) ? dictionaryUniqueStrings(value) : [];
  }

  function dictionaryUniqueStrings(values) {
    const result = [];
    const seen = new Set();
    for (const value of values) {
      const text = dictionaryText(value);
      if (!text || seen.has(text)) {
        continue;
      }
      seen.add(text);
      result.push(text);
    }
    return result;
  }

  function richDictionaryResultNode(sources) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-rich-dictionary", "");
    applyPopupSectionStyle(section);
    applyImportantStyles(section, { gap: "0" });

    dictionaryResultInstance += 1;
    const resultId = `owh-dictionary-result-${dictionaryResultInstance}`;
    const items = sources.map((source, index) => dictionarySourceAccordionNode(source, index, resultId));
    section.append(...items);
    return section;
  }

  function richTranslationResultNode(source) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-rich-translation", "");
    applyPopupSectionStyle(section);
    applyImportantStyles(section, { gap: "0" });

    dictionaryResultInstance += 1;
    const resultId = `owh-translation-result-${dictionaryResultInstance}`;
    section.append(dictionarySourceAccordionNode(source, 0, resultId));
    return section;
  }

  function syncProviderDictionaryAccordion(container) {
    const toggles = Array.from(container.querySelectorAll("[data-owh-dictionary-source-toggle]"));
    if (toggles.length === 0) {
      return;
    }
    const activeToggle = toggles.find((toggle) => toggle.getAttribute("aria-expanded") === "true");
    const shouldRemainCollapsed = container.dataset.owhDictionaryAccordionCollapsed === "true";
    setProviderDictionaryAccordionActive(
      container,
      activeToggle ?? (shouldRemainCollapsed ? null : toggles[0]),
      container
    );
  }

  function toggleProviderDictionaryAccordion(toggle) {
    const container =
      toggle.closest("[data-owh-slot-body]") ??
      toggle.closest("[data-owh-popup-content]") ??
      toggle.closest("[data-owh-rich-dictionary]");
    if (!container) {
      return;
    }
    const collapse = toggle.getAttribute("aria-expanded") === "true";
    container.dataset.owhDictionaryAccordionCollapsed = String(collapse);
    setProviderDictionaryAccordionActive(container, collapse ? null : toggle, toggle);
  }

  function setProviderDictionaryAccordionActive(container, activeToggle, trigger) {
    const roots = Array.from(container.querySelectorAll("[data-owh-dictionary-source-item]"));
    for (const root of roots) {
      const item = dictionarySourceItemParts(root);
      if (!item) {
        continue;
      }
      const active = item.toggle === activeToggle;
      root.setAttribute("data-active", String(active));
      item.heading.setAttribute("data-active", String(active));
      item.toggle.setAttribute("aria-expanded", String(active));
      item.indicator.textContent = active ? "-" : "+";
      item.panel.hidden = !active;
      item.panel.setAttribute("aria-hidden", String(!active));
      item.panel.style.setProperty("display", active ? "grid" : "none", "important");
      applyDictionarySourceState(item, active);
    }
    repositionDictionaryPopup(trigger);
  }

  function dictionarySourceItemParts(root) {
    const heading = root.querySelector("[data-owh-dictionary-source-heading]");
    const toggle = root.querySelector("[data-owh-dictionary-source-toggle]");
    const dot = root.querySelector("[data-owh-dictionary-source-dot]");
    const indicator = root.querySelector("[data-owh-dictionary-source-indicator]");
    const panel = root.querySelector("[data-owh-dictionary-source]");
    return heading && toggle && dot && indicator && panel ? { heading, toggle, dot, indicator, panel } : null;
  }

  function dictionarySourceAccordionNode(source, index, resultId) {
    const root = document.createElement("section");
    root.setAttribute("data-owh-dictionary-source-item", source.sourceId);
    applyImportantStyles(root, {
      display: "grid",
      gap: "0",
      margin: "0",
      padding: index === 0 ? "0" : "9px 0 0",
      border: "0",
      "border-top": index === 0 ? "0" : "1px solid var(--owh-popup-divider)",
      "min-width": "0"
    });

    const heading = document.createElement("div");
    heading.setAttribute("data-owh-dictionary-source-heading", source.sourceId);
    heading.setAttribute("data-active", "false");
    applyImportantStyles(heading, {
      display: "flex",
      "align-items": "center",
      gap: "8px",
      width: "100%",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = `${resultId}-source-${index}`;
    toggle.setAttribute("data-owh-dictionary-control", "source");
    toggle.setAttribute("data-owh-dictionary-source-toggle", source.sourceId);
    toggle.setAttribute("aria-expanded", "false");
    applyDictionaryControlStyle(toggle, "source");
    toggle.addEventListener("click", (event) => {
      if (event.isTrusted) {
        toggleProviderDictionaryAccordion(toggle);
      }
    });

    const dot = document.createElement("span");
    dot.setAttribute("data-owh-dictionary-source-dot", "");
    dot.setAttribute("aria-hidden", "true");
    applyImportantStyles(dot, {
      display: "block",
      width: "7px",
      height: "7px",
      flex: "0 0 7px",
      "border-radius": "999px",
      background: "var(--owh-popup-muted)"
    });
    const label = document.createElement("span");
    label.textContent = source.displayName;
    applyImportantStyles(label, {
      overflow: "hidden",
      "min-width": "0",
      "text-overflow": "ellipsis",
      "white-space": "nowrap"
    });
    const indicator = document.createElement("span");
    indicator.setAttribute("data-owh-dictionary-source-indicator", "");
    indicator.setAttribute("aria-hidden", "true");
    applyImportantStyles(indicator, {
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      width: "18px",
      height: "18px",
      flex: "0 0 18px",
      margin: "0 0 0 auto",
      color: "var(--owh-popup-muted)",
      font: "700 15px/1 system-ui, sans-serif"
    });
    toggle.append(dot, label, indicator);
    heading.append(toggle);

    const panel = dictionarySourcePanelNode(source, index);
    panel.id = `${resultId}-panel-${index}`;
    panel.setAttribute("aria-labelledby", toggle.id);
    toggle.setAttribute("aria-controls", panel.id);
    root.append(heading, panel);
    const item = { heading, toggle, dot, indicator, panel };
    panel.hidden = true;
    panel.setAttribute("aria-hidden", "true");
    panel.style.setProperty("display", "none", "important");
    indicator.textContent = "+";
    applyDictionarySourceState(item, false);
    return root;
  }

  function applyDictionarySourceState(item, active) {
    item.toggle.style.setProperty("color", active ? "var(--owh-popup-text)" : "var(--owh-popup-muted)", "important");
    item.dot.style.setProperty(
      "background",
      active ? "var(--owh-popup-dictionary-accent)" : "var(--owh-popup-muted)",
      "important"
    );
    item.dot.style.setProperty("opacity", active ? "1" : "0.55", "important");
  }

  function dictionarySourcePanelNode(source, index) {
    const panel = document.createElement("div");
    panel.setAttribute("role", "region");
    panel.setAttribute("data-owh-dictionary-source", source.sourceId);
    panel.setAttribute("data-owh-dictionary-source-index", String(index));
    applyImportantStyles(panel, {
      display: "grid",
      gap: "8px",
      margin: "0",
      padding: "9px 0 0",
      "min-width": "0"
    });
    if (Array.isArray(source.translations) && source.translations.length > 0) {
      panel.setAttribute("data-owh-translation-source", source.sourceId);
      panel.append(...source.translations.map(translationEntryNode));
    } else {
      panel.append(...source.entries.map(dictionaryEntryNode));
    }
    return panel;
  }

  function translationEntryNode(translation, index) {
    const card = document.createElement("article");
    card.setAttribute("data-owh-translation-entry", String(index));
    applyImportantStyles(card, {
      display: "grid",
      gap: "0",
      overflow: "hidden",
      margin: "0",
      padding: "11px",
      border: "1px solid var(--owh-popup-divider)",
      "border-radius": "12px",
      background: "color-mix(in srgb, var(--owh-popup-surface) 72%, transparent)",
      color: "var(--owh-popup-text)",
      "min-width": "0"
    });
    const text = dictionaryParagraphNode(translation.text);
    text.setAttribute("data-owh-translation-text", "");
    applyImportantStyles(text, {
      font: '14px/1.55 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    });
    card.append(text);
    return card;
  }

  function dictionaryEntryNode(entry) {
    const card = document.createElement("article");
    card.setAttribute("data-owh-dictionary-entry", entry.headword);
    applyImportantStyles(card, {
      display: "grid",
      gap: "0",
      overflow: "hidden",
      margin: "0",
      padding: "0",
      border: "1px solid var(--owh-popup-divider)",
      "border-radius": "12px",
      background: "color-mix(in srgb, var(--owh-popup-surface) 72%, transparent)",
      color: "var(--owh-popup-text)",
      "min-width": "0"
    });
    card.append(dictionaryEntryHeaderNode(entry));

    const body = document.createElement("div");
    applyImportantStyles(body, {
      display: "grid",
      gap: "12px",
      margin: "0",
      padding: "11px",
      "min-width": "0"
    });
    entry.senses.forEach((sense) => body.append(dictionarySenseNode(sense)));
    appendDictionaryPhraseSection(body, t("lookup.dictionary.phrasalVerbs"), entry.phrasalVerbs);
    appendDictionaryPhraseSection(body, t("lookup.dictionary.phrases"), entry.phrases);
    appendDictionaryPhraseSection(body, t("lookup.dictionary.idioms"), entry.idioms);
    appendDictionaryExtendedSections(body, entry);
    if (body.childNodes.length > 0) {
      card.append(body);
    }
    return card;
  }

  function dictionaryEntryHeaderNode(entry) {
    const header = document.createElement("header");
    applyImportantStyles(header, {
      display: "grid",
      gap: "7px",
      margin: "0",
      padding: "10px 11px",
      border: "0",
      "border-bottom": "1px solid var(--owh-popup-divider)",
      background: "var(--owh-popup-surface)",
      color: "var(--owh-popup-text)"
    });
    const row = document.createElement("div");
    row.setAttribute("data-owh-dictionary-entry-heading", "");
    applyImportantStyles(row, {
      display: "flex",
      "align-items": "center",
      "flex-wrap": "wrap",
      gap: "6px",
      margin: "0",
      padding: "0"
    });
    const headword = document.createElement("b");
    headword.setAttribute("data-owh-entry-title", "");
    headword.textContent = entry.headword;
    applyImportantStyles(headword, {
      margin: "0",
      color: "var(--owh-popup-text)",
      font: "700 15px/1.3 ui-serif, Georgia, Cambria, serif"
    });
    row.append(headword);
    if (entry.homnum !== undefined) {
      row.append(dictionaryMetaText(`#${entry.homnum}`));
    }
    if (entry.frequency !== undefined) {
      row.append(dictionaryChip(t("lookup.dictionary.frequency", { value: entry.frequency }), true));
    }
    if (entry.partOfSpeech) {
      row.append(dictionaryChip(entry.partOfSpeech, true));
    }
    const labels = dictionaryChipsNode([...entry.labels, ...entry.tags]);
    if (labels) {
      row.append(labels);
    }
    header.append(row);

    const pronunciation = dictionaryPronunciationNode(entry);
    if (pronunciation) {
      header.append(pronunciation);
    }
    const inflections = dictionaryInflectionsNode(entry.inflections);
    if (inflections) {
      header.append(inflections);
    }
    return header;
  }

  function dictionaryPronunciationNode(entry) {
    const audio = entry.audio ?? { other: [] };
    const regionalValues = new Set(
      [entry.pronunciationUk, entry.pronunciationUs].map(cleanDictionaryPronunciation).filter(Boolean)
    );
    const primary = cleanDictionaryPronunciation(entry.pronunciation);
    const standalonePrimary = primary && !regionalValues.has(primary) ? primary : undefined;
    const hasRegionalPronunciation = Boolean(entry.pronunciationUk || entry.pronunciationUs || audio.uk || audio.us);
    const items = [];
    if (hasRegionalPronunciation) {
      if (entry.pronunciationUk || audio.uk) {
        items.push({
          marker: "UK",
          value: entry.pronunciationUk,
          audio: audio.uk,
          audioLabel: t("lookup.dictionary.ukAudio")
        });
      }
      if (entry.pronunciationUs || audio.us) {
        items.push({
          marker: "US",
          value: entry.pronunciationUs,
          audio: audio.us,
          audioLabel: t("lookup.dictionary.usAudio")
        });
      }
      if (standalonePrimary) {
        items.push({ marker: "IPA", value: standalonePrimary });
      }
    } else if (primary || audio.other[0]) {
      items.push({
        marker: "",
        value: primary,
        audio: audio.other[0],
        audioLabel: audio.other[0]?.label ?? t("lookup.dictionary.pronunciationAudio")
      });
    }
    const extraAudio = hasRegionalPronunciation ? audio.other : audio.other.slice(1);
    if (items.length === 0 && extraAudio.length === 0) {
      return null;
    }

    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "flex",
      "flex-wrap": "wrap",
      "align-items": "center",
      gap: "5px 12px",
      margin: "0",
      padding: "0"
    });
    items.forEach((itemValue) => {
      const item = document.createElement("span");
      applyImportantStyles(item, {
        display: "inline-flex",
        "align-items": "center",
        gap: "5px",
        margin: "0",
        color: "var(--owh-popup-muted)",
        font: "12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace"
      });
      if (itemValue.marker) {
        item.append(dictionaryAudioMarker(itemValue.marker));
      }
      const phonetic = cleanDictionaryPronunciation(itemValue.value);
      if (phonetic) {
        item.append(document.createTextNode(`/${phonetic}/`));
      }
      const audioButton = dictionaryAudioButton(itemValue.audio, itemValue.audioLabel);
      if (audioButton) {
        item.append(audioButton);
      }
      if (item.childNodes.length > 0) {
        row.append(item);
      }
    });
    if (extraAudio.length > 0) {
      const extras = document.createElement("span");
      applyImportantStyles(extras, {
        display: "inline-flex",
        "align-items": "center",
        gap: "5px",
        margin: "0"
      });
      extras.append(dictionaryAudioMarker(t("lookup.dictionary.audio")));
      extraAudio.forEach((audioRef, index) => {
        const button = dictionaryAudioButton(
          audioRef,
          audioRef.label ?? t("lookup.dictionary.audioNumber", { number: index + 1 })
        );
        if (button) {
          extras.append(button);
        }
      });
      if (extras.childNodes.length > 1) {
        row.append(extras);
      }
    }
    return row.childNodes.length > 0 ? row : null;
  }

  function dictionaryAudioMarker(value) {
    const label = document.createElement("b");
    label.textContent = value;
    applyImportantStyles(label, {
      margin: "0",
      color: "var(--owh-popup-muted)",
      font: "700 9px/1.3 system-ui, sans-serif",
      "letter-spacing": "0.06em",
      "text-transform": "uppercase"
    });
    return label;
  }

  function dictionaryAudioButton(audio, fallbackLabel) {
    if (!resolveDictionaryAudioUrl(audio)) {
      return null;
    }
    const label = dictionaryText(audio?.label) ?? fallbackLabel ?? t("lookup.dictionary.pronunciationAudio");
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-dictionary-audio", "");
    button.setAttribute("aria-label", t("lookup.dictionary.playAudio", { label }));
    button.title = t("lookup.dictionary.playAudio", { label });
    applyImportantStyles(button, {
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      width: "24px",
      height: "24px",
      "min-width": "24px",
      margin: "0",
      padding: "0",
      border: "1px solid color-mix(in srgb, var(--owh-popup-accent) 28%, transparent)",
      "border-radius": "999px",
      background: "color-mix(in srgb, var(--owh-popup-accent) 10%, transparent)",
      color: "var(--owh-popup-accent)",
      cursor: "pointer",
      font: "inherit",
      "box-shadow": "none"
    });
    button.append(dictionaryAudioIcon());
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      button.title = t("lookup.dictionary.playAudio", { label });
      button.setAttribute("aria-busy", "true");
      button.setAttribute("data-owh-audio-state", "loading");
      void dictionaryAudioPlayer
        .play(audio)
        .then(() => {
          button.removeAttribute("aria-busy");
          button.removeAttribute("data-owh-audio-state");
        })
        .catch(() => {
          button.removeAttribute("aria-busy");
          button.setAttribute("data-owh-audio-state", "error");
          button.title = t("lookup.dictionary.audioUnavailable", { label });
        });
    });
    return button;
  }

  function dictionaryAudioIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    applyImportantStyles(svg, {
      display: "block",
      width: "14px",
      height: "14px",
      margin: "0",
      padding: "0",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "pointer-events": "none"
    });
    const speaker = document.createElementNS("http://www.w3.org/2000/svg", "path");
    speaker.setAttribute("d", "M11 5 6 9H2v6h4l5 4Z");
    const wave = document.createElementNS("http://www.w3.org/2000/svg", "path");
    wave.setAttribute("d", "M15.5 8.5a5 5 0 0 1 0 7");
    const outerWave = document.createElementNS("http://www.w3.org/2000/svg", "path");
    outerWave.setAttribute("d", "M19 5a10 10 0 0 1 0 14");
    svg.append(speaker, wave, outerWave);
    return svg;
  }

  function cleanDictionaryPronunciation(value) {
    return dictionaryText(value)?.replace(/^\/+|\/+$/g, "");
  }

  function dictionaryInflectionsNode(inflections) {
    if (typeof inflections === "string") {
      const text = dictionaryMetaText(inflections);
      text.style.setProperty("font-style", "italic", "important");
      return text;
    }
    if (!Array.isArray(inflections) || inflections.length === 0) {
      return null;
    }
    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "flex",
      "align-items": "center",
      "flex-wrap": "wrap",
      gap: "5px 8px",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-muted)",
      font: "11px/1.4 system-ui, sans-serif"
    });
    const title = dictionaryMetaText(t("lookup.dictionary.forms"));
    title.style.setProperty("font-weight", "700", "important");
    title.style.setProperty("text-transform", "uppercase", "important");
    title.style.setProperty("letter-spacing", "0.06em", "important");
    row.append(title);
    inflections.forEach((inflection) => {
      const value = [
        inflection.form,
        inflection.label ? `(${inflection.label})` : "",
        inflection.tags.length > 0 ? `[${inflection.tags.map(dictionaryLabelText).join(", ")}]` : ""
      ]
        .filter(Boolean)
        .join(" ");
      if (value) {
        const form = dictionaryMetaText(value);
        form.style.setProperty("color", "var(--owh-popup-text)", "important");
        form.style.setProperty("font-family", "ui-serif, Georgia, Cambria, serif", "important");
        row.append(form);
      }
    });
    return row;
  }

  function dictionarySenseNode(sense) {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-owh-dictionary-sense", String(sense.index));
    applyImportantStyles(wrapper, {
      display: "grid",
      gap: "7px",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });
    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "grid",
      "grid-template-columns": "23px minmax(0, 1fr)",
      gap: "8px",
      "align-items": "start",
      margin: "0",
      padding: "0"
    });
    const index = document.createElement("span");
    index.textContent = String(sense.index);
    applyImportantStyles(index, {
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      width: "22px",
      height: "22px",
      margin: "0",
      padding: "0",
      "border-radius": "999px",
      background: "color-mix(in srgb, var(--owh-popup-accent) 14%, transparent)",
      color: "var(--owh-popup-accent)",
      font: "700 10px/1 system-ui, sans-serif"
    });
    const content = document.createElement("div");
    applyImportantStyles(content, {
      display: "grid",
      gap: "5px",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });
    const partOfSpeech = sense.partOfSpeech ?? sense.grammar;
    if (partOfSpeech || sense.domain || sense.definition) {
      const definitionLine = document.createElement("div");
      definitionLine.setAttribute("data-owh-dictionary-definition-line", "");
      applyImportantStyles(definitionLine, {
        display: "block",
        margin: "0",
        padding: "0",
        "min-width": "0"
      });
      const tags = [];
      if (partOfSpeech) {
        const tag = dictionaryChip(dictionaryLabelText(partOfSpeech), true);
        tag.setAttribute("data-owh-dictionary-part-of-speech", "");
        applyImportantStyles(tag, {
          margin: "0",
          "margin-inline-end": "6px",
          padding: "1px 6px",
          "border-radius": "999px",
          font: "600 9.5px/1.35 system-ui, sans-serif",
          "vertical-align": "0.05em",
          "white-space": "nowrap"
        });
        tags.push(tag);
      }
      if (sense.domain) {
        const tag = dictionaryChip(dictionaryLabelText(sense.domain));
        tag.setAttribute("data-owh-dictionary-domain", "");
        applyImportantStyles(tag, {
          margin: "0",
          "margin-inline-end": "6px",
          padding: "1px 6px",
          "border-radius": "999px",
          font: "500 9.5px/1.35 system-ui, sans-serif",
          "vertical-align": "0.05em",
          "white-space": "nowrap"
        });
        tags.push(tag);
      }
      if (sense.definition) {
        const definition = sense.definitionMarkdown
          ? popupMarkdownNode(sense.definition)
          : dictionaryParagraphNode(sense.definition);
        definition.setAttribute("data-owh-dictionary-definition", "");
        applyImportantStyles(definition, {
          "min-width": "0"
        });
        const inlineHost = definition.matches("p, h1, h2, h3, h4, h5, h6, li")
          ? definition
          : definition.querySelector("p, h1, h2, h3, h4, h5, h6, li");
        if (inlineHost) {
          inlineHost.prepend(...tags);
        } else {
          definitionLine.append(...tags);
        }
        definitionLine.append(definition);
      } else {
        definitionLine.append(...tags);
      }
      content.append(definitionLine);
    }
    if (sense.translation) {
      content.append(dictionaryTranslationNode(sense.translation));
    }
    const additionalDefinitions = sense.definitions
      .filter((definition) => definition.text !== sense.definition)
      .slice(0, 4);
    additionalDefinitions.forEach((definition) => {
      const text = definition.markdown ? popupMarkdownNode(definition.text) : dictionaryParagraphNode(definition.text);
      text.style.setProperty("color", "var(--owh-popup-muted)", "important");
      text.style.setProperty("font-size", "12px", "important");
      content.append(text);
      if (definition.translation) {
        content.append(dictionaryTranslationNode(definition.translation));
      }
    });
    const labels = dictionaryChipsNode([...sense.labels, ...sense.tags]);
    if (labels) {
      content.append(labels);
    }
    const synonymChips = dictionaryChipsNode(sense.synonyms.map((synonym) => `synonym: ${synonym}`));
    if (synonymChips) {
      content.append(synonymChips);
    }
    row.append(index, content);
    wrapper.append(row);

    if (sense.examples.length > 0) {
      const examples = dictionaryExamplesNode(sense.examples.slice(0, 1));
      examples.style.setProperty("margin-inline-start", "31px", "important");
      wrapper.append(examples);
    }
    if (sense.collocations.length > 0) {
      const collocations = dictionaryChipsNode(
        sense.collocations.slice(0, 8).map((phrase) => phrase.phrase ?? phrase.pattern)
      );
      if (collocations) {
        collocations.style.setProperty("margin-inline-start", "31px", "important");
        wrapper.append(collocations);
      }
    }
    return wrapper;
  }

  function dictionaryExamplesNode(examples) {
    const list = document.createElement("div");
    applyImportantStyles(list, {
      display: "grid",
      gap: "6px",
      margin: "0",
      padding: "0",
      "min-width": "0"
    });
    examples.forEach((example) => {
      const item = document.createElement("div");
      applyImportantStyles(item, {
        display: "grid",
        gap: "2px",
        margin: "0",
        padding: "0",
        "padding-inline-start": "9px",
        border: "0",
        "border-inline-start": "2px solid var(--owh-popup-divider)"
      });
      if (example.grammarPattern) {
        const grammar = dictionaryMetaText(example.grammarPattern);
        grammar.style.setProperty("font-family", "ui-monospace, SFMono-Regular, Consolas, monospace", "important");
        item.append(grammar);
      }
      if (example.text) {
        const text = dictionaryParagraphNode(example.text);
        text.style.setProperty("font-style", "italic", "important");
        item.append(text);
      }
      if (example.translation) {
        item.append(dictionaryTranslationNode(example.translation));
      }
      list.append(item);
    });
    return list;
  }

  function dictionaryTranslationNode(text) {
    const wrapper = document.createElement("div");
    applyImportantStyles(wrapper, {
      display: "grid",
      gap: "2px",
      margin: "0",
      padding: "0"
    });
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-dictionary-control", "translation");
    button.setAttribute("aria-expanded", "false");
    button.textContent = t("lookup.dictionary.translate");
    applyDictionaryControlStyle(button, "link");
    const translation = dictionaryParagraphNode(text);
    translation.setAttribute("data-owh-dictionary-translation", "");
    translation.hidden = true;
    applyImportantStyles(translation, {
      display: "none",
      color: "var(--owh-popup-muted)",
      font: "12px/1.45 system-ui, sans-serif"
    });
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const expanded = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(expanded));
      button.textContent = expanded ? t("lookup.dictionary.hideTranslation") : t("lookup.dictionary.translate");
      translation.hidden = !expanded;
      translation.style.setProperty("display", expanded ? "block" : "none", "important");
      repositionDictionaryPopup(button);
    });
    wrapper.append(button, translation);
    return wrapper;
  }

  function appendDictionaryPhraseSection(parent, title, phrases) {
    if (!Array.isArray(phrases) || phrases.length === 0) {
      return;
    }
    const section = dictionarySubsectionNode(title);
    const list = document.createElement("div");
    applyImportantStyles(list, {
      display: "grid",
      gap: "6px",
      margin: "0",
      padding: "0"
    });
    phrases.slice(0, 12).forEach((phrase) => {
      const item = document.createElement("div");
      applyImportantStyles(item, {
        display: "grid",
        gap: "4px",
        margin: "0",
        padding: "7px 8px",
        "border-radius": "8px",
        background: "var(--owh-popup-surface)"
      });
      const line = document.createElement("p");
      applyImportantStyles(line, {
        margin: "0",
        padding: "0",
        color: "var(--owh-popup-text)"
      });
      if (phrase.phrase || phrase.pattern) {
        const phraseName = document.createElement("b");
        phraseName.textContent = phrase.phrase ?? phrase.pattern;
        applyImportantStyles(phraseName, {
          display: "inline",
          margin: "0",
          "margin-inline-end": "6px",
          color: "var(--owh-popup-accent)",
          font: "700 12px/1.45 system-ui, sans-serif"
        });
        line.append(phraseName);
      }
      if (phrase.definition) {
        line.append(document.createTextNode(phrase.definition));
      }
      if (line.textContent) {
        item.append(line);
      }
      if (phrase.translation) {
        item.append(dictionaryTranslationNode(phrase.translation));
      }
      const labels = dictionaryChipsNode(phrase.labels);
      if (labels) {
        item.append(labels);
      }
      if (phrase.examples.length > 0) {
        item.append(dictionaryExamplesNode(phrase.examples.slice(0, 3)));
      }
      list.append(item);
    });
    section.append(list);
    parent.append(section);
  }

  function appendDictionaryExtendedSections(parent, entry) {
    const etymology = dictionaryEtymologyNode(entry.etymology);
    if (etymology) {
      parent.append(dictionaryCollapsibleSectionNode(t("lookup.dictionary.wordOrigin"), etymology));
    }
    const verbTable = dictionaryVerbTableNode(entry.verbTable);
    if (verbTable) {
      parent.append(dictionaryCollapsibleSectionNode(t("lookup.dictionary.verbTable"), verbTable));
    }
    const thesaurus = dictionaryThesaurusNode(entry.thesaurus);
    if (thesaurus) {
      parent.append(dictionaryCollapsibleSectionNode(t("lookup.dictionary.thesaurus"), thesaurus));
    }
    if (entry.collocations.length > 0) {
      const content = document.createElement("div");
      applyImportantStyles(content, {
        display: "grid",
        gap: "6px",
        margin: "0",
        padding: "0"
      });
      entry.collocations.slice(0, 12).forEach((collocation) => {
        const phrase = collocation.phrase ?? collocation.pattern;
        const details = [phrase, collocation.partOfSpeech, collocation.definition].filter(Boolean).join(" · ");
        if (details) {
          content.append(dictionaryParagraphNode(details));
        }
        if (collocation.examples.length > 0) {
          content.append(dictionaryExamplesNode(collocation.examples.slice(0, 3)));
        }
      });
      parent.append(
        dictionaryCollapsibleSectionNode(t("lookup.dictionary.collocations"), content, entry.collocations.length)
      );
    }
    if (entry.extraExamples.length > 0) {
      parent.append(
        dictionaryCollapsibleSectionNode(
          t("lookup.dictionary.extraExamples"),
          dictionaryExamplesNode(entry.extraExamples.slice(0, 8)),
          entry.extraExamples.length
        )
      );
    }
  }

  function dictionaryEtymologyNode(value) {
    const directText = dictionaryText(value);
    if (directText) {
      return dictionaryParagraphNode(directText);
    }
    const etymology = dictionaryRecord(value);
    const fields = [
      dictionaryText(etymology.century),
      dictionaryText(etymology.origin) ? `from ${dictionaryText(etymology.origin)}` : undefined,
      dictionaryText(etymology.meaning),
      dictionaryText(etymology.note)
    ].filter(Boolean);
    return fields.length > 0 ? dictionaryParagraphNode(fields.join(" · ")) : null;
  }

  function dictionaryVerbTableNode(value) {
    const table = dictionaryRecord(value);
    const simpleForms = dictionaryVerbForms(table.simple_forms);
    const continuousForms = dictionaryVerbForms(table.continuous_forms);
    const lemma = dictionaryText(table.lemma);
    if (!lemma && simpleForms.length === 0 && continuousForms.length === 0) {
      return null;
    }
    const content = document.createElement("div");
    applyImportantStyles(content, {
      display: "grid",
      gap: "7px",
      margin: "0",
      padding: "0"
    });
    if (lemma) {
      content.append(dictionaryParagraphNode(`Base form: ${lemma}`));
    }
    if (simpleForms.length > 0) {
      content.append(dictionaryVerbFormsNode(t("lookup.dictionary.simpleForms"), simpleForms));
    }
    if (continuousForms.length > 0) {
      content.append(dictionaryVerbFormsNode(t("lookup.dictionary.continuousForms"), continuousForms));
    }
    return content;
  }

  function dictionaryVerbForms(value) {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((rawForm) => {
        const form = dictionaryRecord(rawForm);
        const valueText = dictionaryText(form.form);
        if (!valueText) {
          return null;
        }
        return {
          tense: dictionaryText(form.tense),
          auxiliary: dictionaryText(form.auxiliary),
          form: valueText
        };
      })
      .filter(Boolean);
  }

  function dictionaryVerbFormsNode(title, forms) {
    const section = document.createElement("div");
    applyImportantStyles(section, {
      display: "grid",
      gap: "3px",
      margin: "0",
      padding: "0"
    });
    section.append(dictionarySectionLabel(title));
    forms.slice(0, 8).forEach((form) => {
      section.append(
        dictionaryMetaText([form.tense ? `${form.tense}:` : "", form.auxiliary, form.form].filter(Boolean).join(" "))
      );
    });
    return section;
  }

  function dictionaryThesaurusNode(value) {
    const thesaurus = dictionaryRecord(value);
    const entries = Array.isArray(thesaurus.entries) ? thesaurus.entries : [];
    const wordSets = dictionaryStrings(thesaurus.word_sets);
    if (entries.length === 0 && wordSets.length === 0) {
      return null;
    }
    const content = document.createElement("div");
    applyImportantStyles(content, {
      display: "grid",
      gap: "7px",
      margin: "0",
      padding: "0"
    });
    const topic = dictionaryText(thesaurus.topic);
    if (topic) {
      content.append(dictionaryMetaText(topic));
    }
    entries.slice(0, 8).forEach((rawEntry) => {
      const entry = dictionaryRecord(rawEntry);
      const word = dictionaryText(entry.word);
      const definition = dictionaryText(entry.definition);
      if (word || definition) {
        content.append(dictionaryParagraphNode([word, definition].filter(Boolean).join(" · ")));
      }
      const examples = dictionaryStrings(entry.examples);
      if (examples.length > 0) {
        content.append(dictionaryExamplesNode(examples.map((text) => ({ text }))));
      }
    });
    const chips = dictionaryChipsNode(wordSets.slice(0, 20));
    if (chips) {
      content.append(chips);
    }
    return content;
  }

  function dictionaryCollapsibleSectionNode(title, content, count) {
    const section = dictionarySubsectionNode();
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-owh-dictionary-control", "details");
    button.setAttribute("aria-expanded", "false");
    button.textContent = `${title}${count ? ` (${count})` : ""}`;
    applyDictionaryControlStyle(button, "details");
    content.hidden = true;
    content.style.setProperty("display", "none", "important");
    content.style.setProperty("margin-top", "7px", "important");
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        return;
      }
      const expanded = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(expanded));
      content.hidden = !expanded;
      content.style.setProperty("display", expanded ? "grid" : "none", "important");
      repositionDictionaryPopup(button);
    });
    section.append(button, content);
    return section;
  }

  function dictionarySubsectionNode(title) {
    const section = document.createElement("section");
    applyImportantStyles(section, {
      display: "grid",
      gap: "7px",
      margin: "2px 0 0",
      padding: "10px 0 0",
      border: "0",
      "border-top": "1px solid var(--owh-popup-divider)"
    });
    if (title) {
      section.append(dictionarySectionLabel(title));
    }
    return section;
  }

  function dictionarySectionLabel(text) {
    const label = document.createElement("span");
    label.textContent = text;
    applyImportantStyles(label, {
      display: "block",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-muted)",
      font: "700 10px/1.3 system-ui, sans-serif",
      "text-transform": "uppercase",
      "letter-spacing": "0.08em"
    });
    return label;
  }

  function dictionaryChipsNode(values) {
    const labels = dictionaryUniqueStrings(values);
    if (labels.length === 0) {
      return null;
    }
    const row = document.createElement("div");
    applyImportantStyles(row, {
      display: "flex",
      "flex-wrap": "wrap",
      gap: "4px",
      margin: "0",
      padding: "0"
    });
    labels.forEach((label) => row.append(dictionaryChip(dictionaryLabelText(label))));
    return row;
  }

  function dictionaryChip(text, emphasized = false) {
    const chip = document.createElement("span");
    chip.textContent = text;
    applyImportantStyles(chip, {
      display: "inline-flex",
      "align-items": "center",
      margin: "0",
      padding: "2px 6px",
      border: "1px solid var(--owh-popup-divider)",
      "border-radius": "5px",
      background: emphasized
        ? "color-mix(in srgb, var(--owh-popup-accent) 11%, transparent)"
        : "var(--owh-popup-surface)",
      color: emphasized ? "var(--owh-popup-accent)" : "var(--owh-popup-muted)",
      font: "10px/1.3 system-ui, sans-serif"
    });
    return chip;
  }

  function dictionaryLabelText(value) {
    return String(value ?? "").replace(/_/g, " ");
  }

  function dictionaryParagraphNode(text) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    applyImportantStyles(paragraph, {
      display: "block",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-text)",
      font: '13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "overflow-wrap": "anywhere",
      "white-space": "normal"
    });
    return paragraph;
  }

  function dictionaryMetaText(text) {
    const meta = document.createElement("span");
    meta.textContent = text;
    applyImportantStyles(meta, {
      display: "inline",
      margin: "0",
      padding: "0",
      color: "var(--owh-popup-muted)",
      font: "10.5px/1.4 system-ui, sans-serif"
    });
    return meta;
  }

  function applyDictionaryControlStyle(button, kind) {
    const base = {
      appearance: "none",
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      position: "relative",
      inset: "auto",
      margin: "0",
      border: "0",
      color: "var(--owh-popup-muted)",
      cursor: "pointer",
      font: "600 10.5px/1.3 system-ui, sans-serif"
    };
    if (kind === "source") {
      Object.assign(base, {
        "justify-content": "flex-start",
        flex: "1 1 auto",
        gap: "8px",
        "min-width": "0",
        width: "auto",
        padding: "3px 0",
        background: "transparent",
        font: '700 14px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
      });
    } else if (kind === "details") {
      Object.assign(base, {
        "justify-content": "flex-start",
        width: "100%",
        padding: "0",
        background: "transparent",
        "text-transform": "uppercase",
        "letter-spacing": "0.08em"
      });
    } else {
      Object.assign(base, {
        "justify-content": "flex-start",
        width: "fit-content",
        padding: "0",
        background: "transparent",
        color: "var(--owh-popup-accent)",
        font: "600 10px/1.35 system-ui, sans-serif"
      });
    }
    applyImportantStyles(button, base);
  }

  function applyImportantStyles(node, values) {
    for (const [property, value] of Object.entries(values)) {
      node.style.setProperty(property, value, "important");
    }
  }

  function repositionDictionaryPopup(node) {
    const popup = node.closest("[data-owh-popup]");
    const anchorRect = popup ? popupAnchorRects.get(popup) : null;
    if (popup && anchorRect) {
      positionPopup(popup, anchorRect);
    }
  }

  function actionableProviderErrors(errors) {
    if (!Array.isArray(errors)) {
      return [];
    }
    return errors.filter((error) => {
      if (error?.notFound === true || ["not-found", "not_found"].includes(String(error?.status ?? "").toLowerCase())) {
        return false;
      }
      const message = String(error?.message ?? error?.error ?? "");
      return !(Number(error?.status) === 404 && /\bno definitions? (?:were )?found\b/i.test(message));
    });
  }

  function providerErrorsNode(errors) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-provider-errors", "");
    const title = document.createElement("strong");
    title.textContent = t("lookup.providerIssues");
    const list = document.createElement("ul");
    for (const error of errors.slice(0, 3)) {
      const item = document.createElement("li");
      item.textContent = error.status === "ai-consent-required"
        ? t("lookup.context.consentRequired")
        : t("lookup.providerIssue", { source: error.source || t("common.unknown") });
      list.append(item);
    }
    section.append(title, list);
    applyPopupSectionStyle(section);
    applyProviderErrorsStyle(section);
    return section;
  }

  function applyProviderErrorsStyle(section) {
    const style = section.style;
    style.setProperty("gap", "4px", "important");
    style.setProperty("margin", "6px 0 0", "important");
    style.setProperty("padding", "8px 10px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-inline-start", "2px solid var(--owh-popup-warning)", "important");
    style.setProperty("border-radius", "8px", "important");
    style.setProperty("background", "var(--owh-popup-warning-surface)", "important");
    style.setProperty("color", "var(--owh-popup-muted)", "important");
    const title = section.querySelector("strong");
    if (title) {
      title.style.setProperty("margin", "0", "important");
      title.style.setProperty("color", "var(--owh-popup-warning)", "important");
      title.style.setProperty(
        "font",
        '600 11px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        "important"
      );
    }
    const list = section.querySelector("ul");
    if (list) {
      list.style.setProperty(
        "font",
        '12px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        "important"
      );
    }
  }

  function errorNode(response, onRetry) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);
    const message = document.createElement("p");
    if (response.status === "ai-consent-required") {
      message.textContent = t("lookup.context.consentRequired");
    } else if (response.status === 401) {
      message.textContent = t("lookup.authRequired");
    } else if (response.status === "timeout") {
      message.textContent = t("lookup.timedOut");
    } else if (response.status === "extension-context") {
      message.textContent = t("lookup.reloaded");
    } else {
      message.textContent = t("lookup.failed");
    }
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = t("lookup.retry");
    applyButtonStyle(retry);
    retry.addEventListener("click", (event) => {
      const capability = issueTrustedOperationCapability(event, "lookup");
      if (capability) {
        onRetry(capability);
      }
    });

    const actions = document.createElement("div");
    actions.style.setProperty("display", "flex", "important");
    actions.style.setProperty("gap", "8px", "important");
    actions.append(retry);
    wrapper.append(message);
    const errors = actionableProviderErrors(response.errors).filter((error) =>
      response.status !== "ai-consent-required" || error.status !== response.status);
    if (errors.length > 0) wrapper.append(providerErrorsNode(errors));
    wrapper.append(actions);
    return wrapper;
  }

  return Object.freeze({
    actionableProviderErrors,
    contextExplanationNode,
    errorNode,
    expandedContextStageIds,
    providerErrorsNode,
    resultNode,
    singleProviderResultNode,
    syncProviderDictionaryAccordion
  });
}
