export function createLookupView(options) {
  const {
    appendLearningActionButtons,
    issueTrustedOperationCapability,
    popupAnchorRects,
    positionPopup
  } = options;
  const HIGHLIGHT_CLASS = options.highlightClass;
  const SHADOW_STYLE_ID = options.shadowStyleId;
  let contextExplanationInstance = 0;
  let dictionaryResultInstance = 0;

  function popupMarkdownNode(markdown) {
    const root = document.createElement("div");
    root.setAttribute("data-owh-markdown", "");
    applyPopupMarkdownRootStyle(root);
    renderPopupMarkdownBlocks(root, String(markdown ?? ""));
    return root;
  }

  function renderPopupMarkdownBlocks(root, markdown, depth = 0) {
    if (depth >= 12) {
      const paragraph = document.createElement("p");
      paragraph.textContent = markdown;
      applyPopupMarkdownElementStyle(paragraph, "paragraph");
      root.append(paragraph);
      return;
    }
    const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        index += 1;
        continue;
      }

      const fence = /^\s{0,3}(`{3,}|~{3,})\s*([^`]*)$/.exec(line);
      if (fence) {
        const fenceCharacter = fence[1][0];
        const closingFence = new RegExp(`^\\s{0,3}${fenceCharacter}{${fence[1].length},}\\s*$`);
        const codeLines = [];
        index += 1;
        while (index < lines.length && !closingFence.test(lines[index])) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) {
          index += 1;
        }
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        const language = fence[2].trim().split(/\s+/)[0];
        if (language) {
          code.dataset.language = language;
        }
        code.textContent = codeLines.join("\n");
        pre.append(code);
        applyPopupMarkdownElementStyle(pre, "pre");
        applyPopupMarkdownElementStyle(code, "block-code");
        root.append(pre);
        continue;
      }

      const heading = /^\s{0,3}(#{1,6})[\t ]+(.+)$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        const node = document.createElement(`h${level}`);
        appendPopupMarkdownInline(node, heading[2].replace(/[\t ]+#+[\t ]*$/, ""));
        applyPopupMarkdownElementStyle(node, "heading", level);
        root.append(node);
        index += 1;
        continue;
      }

      if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        const rule = document.createElement("hr");
        applyPopupMarkdownElementStyle(rule, "rule");
        root.append(rule);
        index += 1;
        continue;
      }

      if (/^\s{0,3}>/.test(line)) {
        const quoteLines = [];
        while (index < lines.length) {
          const quote = /^\s{0,3}>[\t ]?(.*)$/.exec(lines[index]);
          if (!quote) {
            break;
          }
          quoteLines.push(quote[1]);
          index += 1;
        }
        const quote = document.createElement("blockquote");
        applyPopupMarkdownElementStyle(quote, "quote");
        renderPopupMarkdownBlocks(quote, quoteLines.join("\n"), depth + 1);
        root.append(quote);
        continue;
      }

      const firstListItem = popupMarkdownListItem(line);
      if (firstListItem) {
        const list = document.createElement(firstListItem.ordered ? "ol" : "ul");
        if (firstListItem.ordered && firstListItem.start !== 1) {
          list.start = firstListItem.start;
        }
        applyPopupMarkdownElementStyle(list, firstListItem.ordered ? "ordered-list" : "unordered-list");
        while (index < lines.length) {
          const item = popupMarkdownListItem(lines[index]);
          if (!item || item.ordered !== firstListItem.ordered) {
            break;
          }
          const listItem = document.createElement("li");
          appendPopupMarkdownInline(listItem, item.text);
          applyPopupMarkdownElementStyle(listItem, "list-item");
          list.append(listItem);
          index += 1;
        }
        root.append(list);
        continue;
      }

      const paragraphLines = [line];
      index += 1;
      while (index < lines.length && lines[index].trim() && !isPopupMarkdownBlockStart(lines[index])) {
        paragraphLines.push(lines[index]);
        index += 1;
      }
      const paragraph = document.createElement("p");
      for (let lineIndex = 0; lineIndex < paragraphLines.length; lineIndex += 1) {
        const paragraphLine = paragraphLines[lineIndex];
        const hardBreak = /(?:[\t ]{2,}|\\)$/.test(paragraphLine);
        appendPopupMarkdownInline(paragraph, paragraphLine.replace(/(?:[\t ]{2,}|\\)$/, ""));
        if (lineIndex < paragraphLines.length - 1) {
          if (hardBreak) {
            const breakNode = document.createElement("br");
            applyPopupMarkdownElementStyle(breakNode, "break");
            paragraph.append(breakNode);
          } else {
            paragraph.append(document.createTextNode(" "));
          }
        }
      }
      applyPopupMarkdownElementStyle(paragraph, "paragraph");
      root.append(paragraph);
    }
  }

  function popupMarkdownListItem(line) {
    const unordered = /^\s{0,3}[-+*][\t ]+(.+)$/.exec(line);
    if (unordered) {
      return { ordered: false, start: 1, text: unordered[1] };
    }
    const ordered = /^\s{0,3}(\d{1,9})[.)][\t ]+(.+)$/.exec(line);
    if (!ordered) {
      return null;
    }
    return {
      ordered: true,
      start: Math.max(1, Number(ordered[1])),
      text: ordered[2]
    };
  }

  function isPopupMarkdownBlockStart(line) {
    return Boolean(
      /^\s{0,3}(?:`{3,}|~{3,})/.test(line) ||
      /^\s{0,3}#{1,6}[\t ]+/.test(line) ||
      /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
      /^\s{0,3}>/.test(line) ||
      popupMarkdownListItem(line)
    );
  }

  function appendPopupMarkdownInline(parent, markdown, depth = 0) {
    if (!markdown || depth >= 12) {
      parent.append(document.createTextNode(markdown));
      return;
    }

    let remaining = markdown;
    while (remaining) {
      const token = nextPopupMarkdownInlineToken(remaining);
      if (!token) {
        parent.append(document.createTextNode(remaining));
        return;
      }
      if (token.match.index > 0) {
        parent.append(document.createTextNode(remaining.slice(0, token.match.index)));
      }

      if (token.type === "escape") {
        parent.append(document.createTextNode(token.match[1]));
      } else if (token.type === "code") {
        const code = document.createElement("code");
        code.textContent = token.match[2].replace(/[\t ]*\n[\t ]*/g, " ");
        applyPopupMarkdownElementStyle(code, "inline-code");
        parent.append(code);
      } else if (token.type === "link" || token.type === "autolink") {
        const label = token.match[1];
        const rawTarget = token.type === "link" ? token.match[2] : token.match[1];
        const target = safePopupMarkdownLink(rawTarget);
        if (!target) {
          appendPopupMarkdownInline(parent, label, depth + 1);
        } else {
          const link = document.createElement("a");
          link.href = target.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.referrerPolicy = "no-referrer";
          if (target.title) {
            link.title = target.title;
          }
          appendPopupMarkdownInline(link, label, depth + 1);
          applyPopupMarkdownElementStyle(link, "link");
          parent.append(link);
        }
      } else if (token.type === "image") {
        // Provider-controlled Markdown must not trigger image requests from the current page.
        const alt = document.createElement("span");
        alt.setAttribute("role", "img");
        alt.setAttribute("aria-label", token.match[1]);
        alt.textContent = token.match[1];
        applyPopupMarkdownElementStyle(alt, "image-alt");
        parent.append(alt);
      } else {
        const tag = token.type === "strong" ? "strong" : token.type === "emphasis" ? "em" : "del";
        const element = document.createElement(tag);
        appendPopupMarkdownInline(element, token.match[1], depth + 1);
        applyPopupMarkdownElementStyle(element, token.type);
        parent.append(element);
      }
      remaining = remaining.slice(token.match.index + token.match[0].length);
    }
  }

  function nextPopupMarkdownInlineToken(markdown) {
    const candidates = [
      { type: "escape", match: /\\([\\`*{}\[\]()#+\-.!_>~|])/.exec(markdown) },
      { type: "code", match: /(`+)([^\n]*?)\1/.exec(markdown) },
      { type: "image", match: /!\[([^\]\n]*)\]\(([^)\n]*)\)/.exec(markdown) },
      { type: "link", match: /\[([^\]\n]+)\]\(([^)\n]*)\)/.exec(markdown) },
      { type: "autolink", match: /<((?:https?:\/\/|mailto:)[^<>\s]+)>/i.exec(markdown) },
      { type: "strong", match: /\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(markdown) },
      { type: "strong", match: /__(?=\S)([\s\S]*?\S)__/.exec(markdown) },
      { type: "strikethrough", match: /~~(?=\S)([\s\S]*?\S)~~/.exec(markdown) },
      { type: "emphasis", match: /\*(?!\*)(?=\S)([\s\S]*?\S)\*(?!\*)/.exec(markdown) },
      { type: "emphasis", match: /_(?!_)(?=\S)([\s\S]*?\S)_(?!_)/.exec(markdown) }
    ].filter((candidate) => candidate.match);
    candidates.sort((left, right) => left.match.index - right.match.index);
    return candidates[0] ?? null;
  }

  function safePopupMarkdownLink(rawValue) {
    const value = rawValue.trim();
    const parsed = /^(?:<([^>]+)>|(\S+?))(?:[\t ]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?$/.exec(value);
    const href = parsed?.[1] ?? parsed?.[2];
    if (!href) {
      return null;
    }
    try {
      const url = new URL(href, location.href);
      if (!["http:", "https:", "mailto:"].includes(url.protocol)) {
        return null;
      }
      return {
        href: url.href,
        title: parsed?.[3] ?? parsed?.[4] ?? parsed?.[5] ?? ""
      };
    } catch {
      return null;
    }
  }

  function applyPopupMarkdownRootStyle(root) {
    const style = root.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "5px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("overflow-wrap", "anywhere", "important");
    style.setProperty("white-space", "normal", "important");
  }

  function applyPopupMarkdownElementStyle(element, kind, level = 0) {
    const style = element.style;
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("max-width", "100%", "important");
    style.setProperty("color", "inherit", "important");
    if (kind === "paragraph") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", "inherit", "important");
    } else if (kind === "heading") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "3px 0 0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", `700 ${level <= 2 ? "14px" : "13px"}/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`, "important");
    } else if (kind === "unordered-list" || kind === "ordered-list") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0 0 0 18px", "important");
      style.setProperty("list-style-position", "outside", "important");
      style.setProperty("list-style-type", kind === "ordered-list" ? "decimal" : "disc", "important");
    } else if (kind === "list-item") {
      style.setProperty("display", "list-item", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", "inherit", "important");
    } else if (kind === "quote") {
      style.setProperty("display", "grid", "important");
      style.setProperty("gap", "5px", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0 0 0 9px", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("border-left", "2px solid var(--owh-popup-divider)", "important");
      style.setProperty("font", "inherit", "important");
    } else if (kind === "pre") {
      style.setProperty("display", "block", "important");
      style.setProperty("overflow", "auto", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "7px 8px", "important");
      style.setProperty("border", "1px solid var(--owh-popup-divider)", "important");
      style.setProperty("border-radius", "7px", "important");
      style.setProperty("background", "var(--owh-popup-surface)", "important");
      style.setProperty("white-space", "pre-wrap", "important");
      style.setProperty("overflow-wrap", "anywhere", "important");
      style.setProperty("font", "12px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace", "important");
    } else if (kind === "block-code") {
      style.setProperty("display", "inline", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("background", "transparent", "important");
      style.setProperty("color", "inherit", "important");
      style.setProperty("font", "inherit", "important");
      style.setProperty("white-space", "inherit", "important");
    } else if (kind === "inline-code") {
      style.setProperty("display", "inline", "important");
      style.setProperty("margin", "0 1px", "important");
      style.setProperty("padding", "1px 4px", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("border-radius", "4px", "important");
      style.setProperty("background", "var(--owh-popup-surface)", "important");
      style.setProperty("font", "12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace", "important");
      style.setProperty("white-space", "break-spaces", "important");
    } else if (kind === "strong" || kind === "emphasis" || kind === "strikethrough") {
      style.setProperty("display", "inline", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("font", "inherit", "important");
      if (kind === "strong") {
        style.setProperty("font-weight", "700", "important");
      } else if (kind === "emphasis") {
        style.setProperty("font-style", "italic", "important");
      } else {
        style.setProperty("text-decoration", "line-through", "important");
      }
    } else if (kind === "link") {
      style.setProperty("display", "inline", "important");
      style.setProperty("color", "var(--owh-popup-accent)", "important");
      style.setProperty("cursor", "pointer", "important");
      style.setProperty("text-decoration", "underline", "important");
      style.setProperty("text-underline-offset", "2px", "important");
    } else if (kind === "image-alt") {
      style.setProperty("display", "inline", "important");
      style.setProperty("font-style", "italic", "important");
      style.setProperty("color", "var(--owh-popup-muted)", "important");
    } else if (kind === "rule") {
      style.setProperty("display", "block", "important");
      style.setProperty("width", "100%", "important");
      style.setProperty("height", "1px", "important");
      style.setProperty("margin", "2px 0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("background", "var(--owh-popup-divider)", "important");
    } else if (kind === "break") {
      style.setProperty("display", "inline", "important");
    }
  }

  function resultNode(result, options = {}) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);

    if (result.contextExplanation?.text) {
      wrapper.append(contextExplanationNode(result.contextExplanation));
    }

    const providerResults = Array.isArray(result.providerResults) && result.providerResults.length > 0 ? result.providerResults : [result];
    for (const providerResult of providerResults) {
      wrapper.append(singleProviderResultNode(providerResult));
    }
    syncProviderDictionaryAccordion(wrapper);

    if (Array.isArray(result.errors) && result.errors.length > 0) {
      wrapper.append(providerErrorsNode(result.errors));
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
    title.textContent = "Context";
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
        stageTitle.textContent = stage.label;
        const stageText = popupMarkdownNode(stage.text);
        stageNode.append(...(supplementalKind ? [stageText] : [stageTitle, stageText]));
        applyPopupStageStyle(stageNode);
        if (supplementalKind) {
          contextExplanationInstance += 1;
          stageNode.id = `owh-context-${supplementalKind}-${contextExplanationInstance}`;
          stageNode.setAttribute("data-owh-context-supplemental", supplementalKind);
          if (supplementalKind === "chinese") {
            stageNode.setAttribute("data-owh-context-chinese", "");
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
    source.textContent = `source: ${explanation.source}${explanation.model ? ` / ${explanation.model}` : ""}${
      options.streaming ? " · generating…" : explanation.incomplete ? " · incomplete" : ""
    }`;
    if (explanation.incomplete) {
      const warning = document.createElement("p");
      warning.setAttribute("data-owh-context-incomplete", "");
      warning.setAttribute("data-owh-progress-error", "");
      warning.textContent = explanation.errorStatus === "timeout"
        ? `Response incomplete: no new stream data arrived before the timeout. ${explanation.errorMessage ?? ""}`.trim()
        : `Response incomplete. ${explanation.errorMessage ?? ""}`.trim();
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
    const lang = String(stage?.lang ?? "").toLowerCase();
    if (id === "simple-english" || id === "simple_english" || id === "simple") {
      return "simple-english";
    }
    if (id === "chinese" || lang === "zh" || lang.startsWith("zh-")) {
      return "chinese";
    }
    return null;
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
    if (kind === "chinese") {
      button.setAttribute("data-owh-context-chinese-toggle", "");
    } else {
      button.setAttribute("data-owh-context-simple-toggle", "");
    }
    button.setAttribute("aria-controls", stage.id);
    button.setAttribute("aria-expanded", String(expanded));

    const label = document.createElement("span");
    label.textContent = kind === "chinese" ? "中文解释" : "Simple English";
    const updateState = (nextExpanded) => {
      button.setAttribute("aria-expanded", String(nextExpanded));
      const name = kind === "chinese" ? "中文解释" : "Simple English";
      button.setAttribute("aria-label", `${nextExpanded ? "Hide" : "Show"} ${name}`);
      button.title = `${nextExpanded ? "Hide" : "Show"} ${name}`;
      setContextStageExpanded(stage, nextExpanded);
    };

    button.append(kind === "chinese" ? contextChineseToggleIcon() : contextSimpleEnglishToggleIcon(), label);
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

  function contextChineseToggleIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const paths = [
      "m5 8 6 6",
      "m4 14 6-6 2-3",
      "M2 5h12",
      "M7 2h1",
      "m22 22-5-10-5 10",
      "M14 18h6"
    ];
    for (const data of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", data);
      svg.append(path);
    }
    applyContextStageToggleIconStyle(svg);
    return svg;
  }

  function singleProviderResultNode(result, options = {}) {
    const dictionarySources = dictionaryDisplaySources(result);
    return richDictionaryResultNode(
      dictionarySources.length > 0
        ? dictionarySources
        : [genericDictionarySource(result, options.providerId ?? result?.providerId)]
    );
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
      ? result.translations
          .map((translation) => dictionaryText(dictionaryRecord(translation).text))
          .filter(Boolean)
      : [];
    const entry = dictionaryDisplayEntry(
      {
        word: dictionaryText(result?.word) ?? "lookup",
        headword: dictionaryText(result?.word) ?? "lookup",
        pronunciation: dictionaryText(result?.phonetic),
        senses: definitions.map((definition, index) => ({
          index: index + 1,
          part_of_speech: dictionaryText(definition.pos),
          definitions: [{
            text: dictionaryText(definition.meaning),
            translation: dictionaryText(definition.translation),
            markdown: true
          }],
          examples: index === 0 ? examples : []
        })),
        translations,
        examples,
        extra_examples: []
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
      backend: "Backend Dictionary",
      mock: "Mock Dictionary",
      "custom-http": "Custom Dictionary",
      "mymemory-translate": "MyMemory",
      "google-translate": "Google Translate",
      "microsoft-translator": "Microsoft Translator",
      deepl: "DeepL",
      deeplx: "DeepLX"
    };
    return names[sourceId] ?? sourceId
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.length <= 3 ? part.toUpperCase() : `${part[0].toUpperCase()}${part.slice(1)}`)
      .join(" ");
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
    return result.dictionarySources
      .map((rawSource) => {
        const source = dictionaryRecord(rawSource);
        const sourceId = dictionaryText(source.sourceId);
        const entries = Array.isArray(source.entries)
          ? source.entries
              .map((entry) => dictionaryDisplayEntry(entry, sourceId))
              .filter(Boolean)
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

  function dictionaryDisplayEntry(value, sourceId) {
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
    const pronunciations = Array.isArray(entry.pronunciations)
      ? entry.pronunciations.map(dictionaryRecord)
      : [];
    const regionalPronunciation = (region) =>
      pronunciations.find(
        (pronunciation) => dictionaryText(pronunciation.region)?.toLowerCase() === region
      );
    const primaryPronunciation = pronunciations[0] ?? {};
    const ukPronunciation = regionalPronunciation("uk") ?? {};
    const usPronunciation = regionalPronunciation("us") ?? {};
    const phrases = dictionaryPhrases(entry.phrases, sourceId);

    return {
      sourceId,
      word: dictionaryText(entry.word),
      headword: dictionaryText(entry.headword) ?? dictionaryText(entry.word) ?? "lookup",
      homnum: typeof entry.homnum === "string" || typeof entry.homnum === "number" ? entry.homnum : undefined,
      partOfSpeech:
        dictionaryText(entry.part_of_speech) ?? senses.find((sense) => sense.partOfSpeech)?.partOfSpeech,
      pronunciation:
        dictionaryText(entry.pronunciation) ?? dictionaryText(primaryPronunciation.value),
      pronunciationUk:
        dictionaryText(entry.pronunciation_uk) ?? dictionaryText(ukPronunciation.value),
      pronunciationUs:
        dictionaryText(entry.pronunciation_us) ?? dictionaryText(usPronunciation.value),
      frequency: typeof entry.frequency === "number" && Number.isFinite(entry.frequency)
        ? entry.frequency
        : undefined,
      inflections: dictionaryInflections(
        Array.isArray(entry.inflections) || typeof entry.inflections === "string"
          ? entry.inflections
          : entry.forms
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
        const ecdictDefinition = sourceId === "free_ecdict"
          ? parseEcdictDefinition(rawDefinition)
          : null;
        const definition = ecdictDefinition?.text ?? rawDefinition ?? translations[0];
        const translation =
          dictionaryText(sense.definition_cn) ??
          translations[0] ??
          definitions.find((item) => item.translation)?.translation;
        const metadata = dictionaryRecord(sense.metadata);
        const relatedTerms = dictionaryRelatedTerms(sense.related_terms);
        return {
          index:
            typeof sense.index === "number" || typeof sense.index === "string"
              ? sense.index
              : index + 1,
          grammar: dictionaryText(sense.grammar),
          partOfSpeech: dictionaryText(sense.part_of_speech) ?? ecdictDefinition?.partOfSpeech,
          domain:
            dictionaryText(sense.domain) ??
            dictionaryText(metadata.domain) ??
            dictionaryText(metadata.topic),
          definition,
          definitionMarkdown: Boolean(
            definitions.find((item) => item.text === definition)?.markdown
          ),
          translation: translation && translation !== definition ? translation : undefined,
          definitions,
          examples: dictionaryExamples(sense.examples),
          synonyms: dictionaryUniqueStrings([
            ...dictionaryStrings(sense.synonyms),
            ...relatedTerms
              .filter((term) => term.relation === "synonym")
              .map((term) => term.term)
          ]),
          relatedTerms,
          labels: dictionaryStrings(sense.labels),
          tags: dictionaryStrings(sense.tags),
          note:
            dictionaryText(sense.note) ??
            dictionaryText(metadata.note) ??
            dictionaryText(metadata.usage_note),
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
      return [{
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
      }];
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
        const ecdictDefinition = sourceId === "free_ecdict"
          ? parseEcdictDefinition(rawText)
          : null;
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
          grammarPattern:
            dictionaryText(example.grammar_pattern) ?? dictionaryText(metadata.grammar_pattern),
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
          ? { text, relation: dictionaryText(link.relation), target: dictionaryText(link.target) }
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
        const phrase =
          dictionaryText(item.phrase) ??
          dictionaryText(item.pattern) ??
          dictionaryText(item.word);
        const definition = dictionaryText(item.definition) ?? definitions[0]?.text;
        const translation =
          dictionaryText(item.definition_cn) ?? translations[0] ?? definitions[0]?.translation;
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
        return form || label
          ? { form, label, tags: dictionaryStrings(item.tags) }
          : null;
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
    const items = sources.map((source, index) =>
      dictionarySourceAccordionNode(source, index, resultId)
    );
    section.append(...items);
    return section;
  }

  function syncProviderDictionaryAccordion(container) {
    const toggles = Array.from(
      container.querySelectorAll("[data-owh-dictionary-source-toggle]")
    );
    if (toggles.length === 0) {
      return;
    }
    const activeToggle = toggles.find(
      (toggle) => toggle.getAttribute("aria-expanded") === "true"
    );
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
    const roots = Array.from(
      container.querySelectorAll("[data-owh-dictionary-source-item]")
    );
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
    return heading && toggle && dot && indicator && panel
      ? { heading, toggle, dot, indicator, panel }
      : null;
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
    item.toggle.style.setProperty(
      "color",
      active ? "var(--owh-popup-text)" : "var(--owh-popup-muted)",
      "important"
    );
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
    panel.append(...source.entries.map(dictionaryEntryNode));
    return panel;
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
    if (entry.senses.length > 0) {
      entry.senses.forEach((sense) => body.append(dictionarySenseNode(sense)));
    } else {
      const empty = dictionaryParagraphNode("No definition returned.");
      empty.style.setProperty("color", "var(--owh-popup-muted)", "important");
      body.append(empty);
    }

    appendDictionaryPhraseSection(body, "Phrasal Verbs", entry.phrasalVerbs);
    appendDictionaryPhraseSection(body, "Phrases", entry.phrases);
    appendDictionaryPhraseSection(body, "Idioms", entry.idioms);
    appendDictionaryExtendedSections(body, entry);
    card.append(body);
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
      row.append(dictionaryChip(`Frequency ${entry.frequency}/5`, true));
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
    const items = [];
    if (entry.pronunciationUk) {
      items.push(["UK", entry.pronunciationUk]);
    }
    if (entry.pronunciationUs) {
      items.push(["US", entry.pronunciationUs]);
    }
    const primary = cleanDictionaryPronunciation(entry.pronunciation);
    const regionalValues = new Set(
      [entry.pronunciationUk, entry.pronunciationUs]
        .map(cleanDictionaryPronunciation)
        .filter(Boolean)
    );
    if (primary && !regionalValues.has(primary)) {
      items.push([items.length > 0 ? "IPA" : "", primary]);
    }
    if (items.length === 0) {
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
    items.forEach(([marker, value]) => {
      const item = document.createElement("span");
      applyImportantStyles(item, {
        display: "inline-flex",
        "align-items": "center",
        gap: "5px",
        margin: "0",
        color: "var(--owh-popup-muted)",
        font: "12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace"
      });
      if (marker) {
        const label = document.createElement("b");
        label.textContent = marker;
        applyImportantStyles(label, {
          margin: "0",
          color: "var(--owh-popup-muted)",
          font: "700 9px/1.3 system-ui, sans-serif",
          "letter-spacing": "0.06em"
        });
        item.append(label);
      }
      const phonetic = cleanDictionaryPronunciation(value);
      item.append(document.createTextNode(`/${phonetic}/`));
      row.append(item);
    });
    return row;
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
    const title = dictionaryMetaText("Forms");
    title.style.setProperty("font-weight", "700", "important");
    title.style.setProperty("text-transform", "uppercase", "important");
    title.style.setProperty("letter-spacing", "0.06em", "important");
    row.append(title);
    inflections.forEach((inflection) => {
      const value = [
        inflection.form,
        inflection.label ? `(${inflection.label})` : "",
        inflection.tags.length > 0 ? `[${inflection.tags.map(dictionaryLabelText).join(", ")}]` : ""
      ].filter(Boolean).join(" ");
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
          margin: "0 6px 0 0",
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
          margin: "0 6px 0 0",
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
      const text = definition.markdown
        ? popupMarkdownNode(definition.text)
        : dictionaryParagraphNode(definition.text);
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
    const synonymChips = dictionaryChipsNode(
      sense.synonyms.map((synonym) => `synonym: ${synonym}`)
    );
    if (synonymChips) {
      content.append(synonymChips);
    }
    row.append(index, content);
    wrapper.append(row);

    if (sense.examples.length > 0) {
      const examples = dictionaryExamplesNode(sense.examples.slice(0, 1));
      examples.style.setProperty("margin-left", "31px", "important");
      wrapper.append(examples);
    }
    if (sense.collocations.length > 0) {
      const collocations = dictionaryChipsNode(
        sense.collocations.slice(0, 8).map((phrase) => phrase.phrase ?? phrase.pattern)
      );
      if (collocations) {
        collocations.style.setProperty("margin-left", "31px", "important");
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
        padding: "0 0 0 9px",
        border: "0",
        "border-left": "2px solid var(--owh-popup-divider)"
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
    button.textContent = "Translate";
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
      button.textContent = expanded ? "Hide translation" : "Translate";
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
    applyImportantStyles(list, { display: "grid", gap: "6px", margin: "0", padding: "0" });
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
      applyImportantStyles(line, { margin: "0", padding: "0", color: "var(--owh-popup-text)" });
      if (phrase.phrase || phrase.pattern) {
        const phraseName = document.createElement("b");
        phraseName.textContent = phrase.phrase ?? phrase.pattern;
        applyImportantStyles(phraseName, {
          display: "inline",
          margin: "0 6px 0 0",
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
      parent.append(dictionaryCollapsibleSectionNode("Word Origin", etymology));
    }
    const verbTable = dictionaryVerbTableNode(entry.verbTable);
    if (verbTable) {
      parent.append(dictionaryCollapsibleSectionNode("Verb Table", verbTable));
    }
    const thesaurus = dictionaryThesaurusNode(entry.thesaurus);
    if (thesaurus) {
      parent.append(dictionaryCollapsibleSectionNode("Thesaurus", thesaurus));
    }
    if (entry.collocations.length > 0) {
      const content = document.createElement("div");
      applyImportantStyles(content, { display: "grid", gap: "6px", margin: "0", padding: "0" });
      entry.collocations.slice(0, 12).forEach((collocation) => {
        const phrase = collocation.phrase ?? collocation.pattern;
        const details = [phrase, collocation.partOfSpeech, collocation.definition]
          .filter(Boolean)
          .join(" · ");
        if (details) {
          content.append(dictionaryParagraphNode(details));
        }
        if (collocation.examples.length > 0) {
          content.append(dictionaryExamplesNode(collocation.examples.slice(0, 3)));
        }
      });
      parent.append(
        dictionaryCollapsibleSectionNode("Collocations", content, entry.collocations.length)
      );
    }
    if (entry.extraExamples.length > 0) {
      parent.append(
        dictionaryCollapsibleSectionNode(
          "Extra Examples",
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
    applyImportantStyles(content, { display: "grid", gap: "7px", margin: "0", padding: "0" });
    if (lemma) {
      content.append(dictionaryParagraphNode(`Base form: ${lemma}`));
    }
    if (simpleForms.length > 0) {
      content.append(dictionaryVerbFormsNode("Simple Forms", simpleForms));
    }
    if (continuousForms.length > 0) {
      content.append(dictionaryVerbFormsNode("Continuous Forms", continuousForms));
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
    applyImportantStyles(section, { display: "grid", gap: "3px", margin: "0", padding: "0" });
    section.append(dictionarySectionLabel(title));
    forms.slice(0, 8).forEach((form) => {
      section.append(
        dictionaryMetaText(
          [form.tense ? `${form.tense}:` : "", form.auxiliary, form.form].filter(Boolean).join(" ")
        )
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
    applyImportantStyles(content, { display: "grid", gap: "7px", margin: "0", padding: "0" });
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
      font: "13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif",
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
        font: "700 14px/1.35 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif"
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

  function providerErrorsNode(errors) {
    const section = document.createElement("section");
    section.setAttribute("data-owh-provider-errors", "");
    const title = document.createElement("strong");
    title.textContent = "Provider issues";
    const list = document.createElement("ul");
    for (const error of errors.slice(0, 3)) {
      const item = document.createElement("li");
      item.textContent = `${error.source}: ${error.message}`;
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
    style.setProperty("border-left", "2px solid var(--owh-popup-warning)", "important");
    style.setProperty("border-radius", "8px", "important");
    style.setProperty("background", "var(--owh-popup-warning-surface)", "important");
    style.setProperty("color", "var(--owh-popup-muted)", "important");
    const title = section.querySelector("strong");
    if (title) {
      title.style.setProperty("margin", "0", "important");
      title.style.setProperty("color", "var(--owh-popup-warning)", "important");
      title.style.setProperty("font", "600 11px/1.3 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    }
    const list = section.querySelector("ul");
    if (list) {
      list.style.setProperty("font", "12px/1.45 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    }
  }

  function errorNode(response, onRetry) {
    const wrapper = document.createElement("div");
    applyPopupContentStyle(wrapper);
    const message = document.createElement("p");
    if (response.status === 401) {
      message.textContent = "Authentication required.";
    } else if (response.status === "timeout") {
      message.textContent = "Lookup timed out.";
    } else if (response.status === "extension-context") {
      message.textContent = "Extension was reloaded. Refresh this page.";
    } else {
      message.textContent = response.error ?? "Lookup failed.";
    }
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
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
    if (Array.isArray(response.errors) && response.errors.length > 0) {
      wrapper.append(providerErrorsNode(response.errors));
    }
    wrapper.append(actions);
    return wrapper;
  }

  function applyHighlightStyle(highlight) {
    const style = highlight.style;
    style.setProperty("display", "inline", "important");
    style.setProperty("pointer-events", "auto", "important");
    style.setProperty("background", "#ffe66d", "important");
    style.setProperty("border-bottom", "2px solid #0f766e", "important");
    style.setProperty("border-radius", "2px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("padding", "0 1px", "important");
  }

  function applyPopupStyle(popup, tone) {
    const style = popup.style;
    const dark = tone === "dark";
    const palette = dark
      ? {
          "--owh-popup-text": "rgba(248, 252, 253, 0.96)",
          "--owh-popup-muted": "rgba(211, 226, 232, 0.70)",
          "--owh-popup-surface": "rgba(255, 255, 255, 0.07)",
          "--owh-popup-surface-hover": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-divider": "rgba(255, 255, 255, 0.14)",
          "--owh-popup-dictionary-accent": "#aab4b9",
          "--owh-popup-border": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-button-border": "rgba(255, 255, 255, 0.18)",
          "--owh-popup-highlight": "rgba(255, 255, 255, 0.13)",
          "--owh-popup-accent": "#c5cdd1",
          "--owh-popup-warning": "#b8c0c4",
          "--owh-popup-warning-surface": "rgba(255, 255, 255, 0.055)"
        }
      : {
          "--owh-popup-text": "rgba(12, 24, 31, 0.94)",
          "--owh-popup-muted": "rgba(54, 75, 85, 0.72)",
          "--owh-popup-surface": "rgba(255, 255, 255, 0.46)",
          "--owh-popup-surface-hover": "rgba(255, 255, 255, 0.72)",
          "--owh-popup-divider": "rgba(54, 65, 72, 0.14)",
          "--owh-popup-dictionary-accent": "#7a858b",
          "--owh-popup-border": "rgba(46, 69, 79, 0.13)",
          "--owh-popup-button-border": "rgba(72, 82, 88, 0.22)",
          "--owh-popup-highlight": "rgba(255, 255, 255, 0.68)",
          "--owh-popup-accent": "#58646a",
          "--owh-popup-warning": "#687278",
          "--owh-popup-warning-surface": "rgba(80, 90, 96, 0.065)"
        };
    for (const [property, value] of Object.entries(palette)) {
      style.setProperty(property, value, "important");
    }
    style.setProperty("display", "grid", "important");
    style.setProperty("align-items", "start", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("isolation", "isolate", "important");
    style.setProperty("width", "min(420px, calc(100vw - 16px))", "important");
    style.setProperty("height", "auto", "important");
    style.setProperty("max-height", "min(560px, calc(100vh - 32px))", "important");
    style.setProperty("overflow-x", "hidden", "important");
    style.setProperty("overflow-y", "auto", "important");
    style.setProperty("overscroll-behavior", "contain", "important");
    style.setProperty("min-height", "66px", "important");
    style.setProperty("padding", "18px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-border)", "important");
    style.setProperty("border-radius", "20px", "important");
    style.setProperty("background", dark ? "rgba(18, 21, 24, 0.76)" : "rgba(236, 238, 240, 0.76)", "important");
    style.setProperty("backdrop-filter", "blur(16px) saturate(1.16) brightness(1.02)", "important");
    style.setProperty("-webkit-backdrop-filter", "blur(16px) saturate(1.16) brightness(1.02)", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "0 18px 48px rgba(0, 0, 0, 0.38), 0 3px 10px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.16)"
        : "0 18px 48px rgba(18, 37, 46, 0.20), 0 3px 10px rgba(18, 37, 46, 0.11), inset 0 1px 0 rgba(255, 255, 255, 0.82)",
      "important"
    );
    style.setProperty("color", "var(--owh-popup-text)", "important");
    style.setProperty("color-scheme", dark ? "dark" : "light", "important");
    style.setProperty("font", "13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("text-rendering", "optimizeLegibility", "important");
  }

  function applyPopupContentStyle(content) {
    const style = content.style;
    content.setAttribute("data-owh-popup-content", "");
    style.setProperty("display", "grid", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("gap", "14px", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "0", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("backdrop-filter", "none", "important");
    style.setProperty("-webkit-backdrop-filter", "none", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
  }

  function applyPopupSectionStyle(section) {
    const style = section.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "3px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
    for (const paragraph of section.querySelectorAll("p, ul")) {
      paragraph.style.setProperty("margin", "0", "important");
      paragraph.style.setProperty("padding", "0", "important");
    }
    for (const list of section.querySelectorAll("ul")) {
      list.style.setProperty("padding-left", "16px", "important");
    }
  }

  function applyPopupStageStyle(stage) {
    const style = stage.style;
    style.setProperty("display", "grid", "important");
    style.setProperty("gap", "2px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    const title = stage.querySelector("b");
    if (title) {
      title.style.setProperty("font", "600 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
      title.style.setProperty("color", "var(--owh-popup-muted)", "important");
    }
  }

  function applyButtonStyle(button) {
    const style = button.style;
    button.setAttribute("data-owh-popup-action", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("min-height", "30px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "var(--owh-popup-text)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "600 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
    style.setProperty("padding", "6px 11px", "important");
  }

  function applyContextStageActionsStyle(actions) {
    const style = actions.style;
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("gap", "8px", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("margin", "8px 0 0", "important");
    style.setProperty("padding", "0", "important");
  }

  function applyContextStageToggleStyle(button) {
    const style = button.style;
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("appearance", "none", "important");
    style.setProperty("flex", "1 1 0", "important");
    style.setProperty("gap", "6px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("min-height", "32px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "6px 10px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "var(--owh-popup-accent)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "600 11.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyContextStageToggleIconStyle(icon) {
    const style = icon.style;
    style.setProperty("display", "block", "important");
    style.setProperty("width", "14px", "important");
    style.setProperty("height", "14px", "important");
    style.setProperty("flex", "0 0 14px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "1.8", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
  }

  function applyPopupWordbookToggleStyle(button) {
    const style = button.style;
    button.setAttribute("data-owh-popup-wordbook-toggle", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("gap", "0", "important");
    style.setProperty("position", "absolute", "important");
    style.setProperty("z-index", "3", "important");
    style.setProperty("top", "14px", "important");
    style.setProperty("right", "14px", "important");
    style.setProperty("bottom", "auto", "important");
    style.setProperty("left", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "24px", "important");
    style.setProperty("min-width", "24px", "important");
    style.setProperty("height", "24px", "important");
    style.setProperty("min-height", "24px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "0", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("font", "inherit", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("vertical-align", "middle", "important");
  }

  function applyPopupWordbookToggleIconStyle(icon) {
    const style = icon.style;
    style.setProperty("display", "block", "important");
    style.setProperty("width", "18px", "important");
    style.setProperty("height", "18px", "important");
    style.setProperty("flex", "0 0 18px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("pointer-events", "none", "important");
  }

  function applyLookupActionsStyle(actions, tone, filterId, width) {
    const style = actions.style;
    const dark = tone === "dark";
    style.setProperty("display", "flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("position", "fixed", "important");
    style.setProperty("z-index", "2147483647", "important");
    style.setProperty("overflow", "hidden", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("isolation", "isolate", "important");
    style.setProperty(
      "border",
      dark ? "1px solid rgba(255, 255, 255, 0.28)" : "1px solid rgba(46, 69, 79, 0.16)",
      "important"
    );
    style.setProperty("border-radius", "999px", "important");
    style.setProperty(
      "background",
      dark
        ? "rgba(8, 14, 18, 0.46)"
        : "rgba(242, 248, 250, 0.56)",
      "important"
    );
    style.setProperty("background-clip", "padding-box", "important");
    const backdropFilter = filterId
      ? `blur(0.5px) url(#${filterId}) blur(3.5px) saturate(1.12) brightness(1.02)`
      : "blur(10px) saturate(1.18)";
    style.setProperty("backdrop-filter", backdropFilter, "important");
    style.setProperty("-webkit-backdrop-filter", backdropFilter, "important");
    style.setProperty("color", dark ? "rgba(248, 252, 253, 0.94)" : "rgba(12, 24, 31, 0.88)", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "0 5px 16px rgba(0, 0, 0, 0.28), 0 1px 2px rgba(0, 0, 0, 0.18)"
        : "0 5px 16px rgba(18, 37, 46, 0.14), 0 1px 2px rgba(18, 37, 46, 0.10)",
      "important"
    );
    style.setProperty("width", `${width}px`, "important");
    style.setProperty("height", "36px", "important");
    style.setProperty("padding", "1px", "important");
    style.setProperty("font", "600 12px/1 system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif", "important");
  }

  function applyLookupTriggerStyle(button) {
    const style = button.style;
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "center", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("inset", "auto", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("flex", "0 0 32px", "important");
    style.setProperty("width", "32px", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("max-width", "none", "important");
    style.setProperty("height", "100%", "important");
    style.setProperty("min-height", "0", "important");
    style.setProperty("max-height", "none", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty("touch-action", "manipulation", "important");
    style.setProperty("font", "inherit", "important");
  }

  function applyQuickMarkKnownStyle(button, expanded) {
    applyLookupTriggerStyle(button);
    const style = button.style;
    style.setProperty("justify-content", expanded ? "flex-start" : "center", "important");
    style.setProperty("gap", expanded ? "6px" : "0", "important");
    style.setProperty("flex-basis", expanded ? "112px" : "32px", "important");
    style.setProperty("width", expanded ? "112px" : "32px", "important");
    style.setProperty("padding", expanded ? "0 10px 0 9px" : "0", "important");
  }

  function applyQuickActionLabelStyle(label, visible) {
    const style = label.style;
    style.setProperty("display", visible ? "block" : "none", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "0", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("white-space", "nowrap", "important");
    style.setProperty("color", "inherit", "important");
    style.setProperty("font", "inherit", "important");
  }

  function applyLookupTriggerIconStyle(svg) {
    const style = svg.style;
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "1", "important");
    style.setProperty("width", "17px", "important");
    style.setProperty("height", "17px", "important");
    style.setProperty("fill", "none", "important");
    style.setProperty("stroke", "currentColor", "important");
    style.setProperty("stroke-width", "2", "important");
    style.setProperty("stroke-linecap", "round", "important");
    style.setProperty("stroke-linejoin", "round", "important");
    style.setProperty("filter", "drop-shadow(0 1px 1px rgba(0, 0, 0, 0.18))", "important");
  }

  function applyLookupActionDividerStyle(divider, tone) {
    const style = divider.style;
    const dark = tone === "dark";
    style.setProperty("display", "block", "important");
    style.setProperty("position", "relative", "important");
    style.setProperty("z-index", "2", "important");
    style.setProperty("flex", "0 0 1px", "important");
    style.setProperty("width", "1px", "important");
    style.setProperty("height", "16px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty(
      "background",
      dark
        ? "rgba(255, 255, 255, 0.14)"
        : "rgba(12, 24, 31, 0.12)",
      "important"
    );
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("pointer-events", "none", "important");
  }

  function applyLookupTriggerSheenStyle(sheen, tone) {
    const style = sheen.style;
    const dark = tone === "dark";
    style.setProperty("position", "absolute", "important");
    style.setProperty("inset", "0", "important");
    style.setProperty("border-radius", "999px", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty(
      "box-shadow",
      dark
        ? "inset 0 1px 0 rgba(255, 255, 255, 0.42), inset 0 -1px 0 rgba(0, 0, 0, 0.18)"
        : "inset 0 1px 0 rgba(255, 255, 255, 0.78), inset 0 -1px 0 rgba(14, 35, 44, 0.10)",
      "important"
    );
    style.setProperty("pointer-events", "none", "important");
  }

  function ensureShadowStyle(root) {
    if (root.getElementById?.(SHADOW_STYLE_ID)) {
      return;
    }
    const style = document.createElement("style");
    style.id = SHADOW_STYLE_ID;
    style.textContent = `
      .${HIGHLIGHT_CLASS} {
        display: inline !important;
        background: #ffe66d !important;
        border-bottom: 2px solid #0f766e !important;
        border-radius: 2px !important;
        color: #111827 !important;
        cursor: help !important;
        opacity: 1 !important;
        padding: 0 1px !important;
        text-shadow: none !important;
        -webkit-text-fill-color: #111827 !important;
      }
    `;
    root.append(style);
  }

  return Object.freeze({
    applyButtonStyle,
    applyHighlightStyle,
    applyLookupActionDividerStyle,
    applyLookupActionsStyle,
    applyLookupTriggerIconStyle,
    applyLookupTriggerSheenStyle,
    applyLookupTriggerStyle,
    applyPopupContentStyle,
    applyPopupSectionStyle,
    applyPopupStyle,
    applyPopupWordbookToggleIconStyle,
    applyPopupWordbookToggleStyle,
    applyQuickActionLabelStyle,
    applyQuickMarkKnownStyle,
    contextExplanationNode,
    ensureShadowStyle,
    errorNode,
    expandedContextStageIds,
    providerErrorsNode,
    resultNode,
    singleProviderResultNode,
    syncProviderDictionaryAccordion
  });
}
