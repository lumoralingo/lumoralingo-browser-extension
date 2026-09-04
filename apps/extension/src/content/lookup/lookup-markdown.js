export function createLookupMarkdownRenderer() {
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
      {
        type: "autolink",
        match: /<((?:https?:\/\/|mailto:)[^<>\s]+)>/i.exec(markdown)
      },
      { type: "strong", match: /\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(markdown) },
      { type: "strong", match: /__(?=\S)([\s\S]*?\S)__/.exec(markdown) },
      { type: "strikethrough", match: /~~(?=\S)([\s\S]*?\S)~~/.exec(markdown) },
      {
        type: "emphasis",
        match: /\*(?!\*)(?=\S)([\s\S]*?\S)\*(?!\*)/.exec(markdown)
      },
      {
        type: "emphasis",
        match: /_(?!_)(?=\S)([\s\S]*?\S)_(?!_)/.exec(markdown)
      }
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
      style.setProperty(
        "font",
        `700 ${level <= 2 ? "14px" : "13px"}/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`,
        "important"
      );
    } else if (kind === "unordered-list" || kind === "ordered-list") {
      style.setProperty("display", "block", "important");
      style.setProperty("margin", "0", "important");
      style.setProperty("padding", "0", "important");
      style.setProperty("padding-inline-start", "18px", "important");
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
      style.setProperty("padding", "0", "important");
      style.setProperty("padding-inline-start", "9px", "important");
      style.setProperty("border", "0", "important");
      style.setProperty("border-inline-start", "2px solid var(--owh-popup-divider)", "important");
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

  return Object.freeze({ popupMarkdownNode });
}
