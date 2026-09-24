export function createLookupViewStyles(options) {
  const HIGHLIGHT_CLASS = options.highlightClass;
  const SHADOW_STYLE_ID = options.shadowStyleId;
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
          "--owh-popup-error": "#ff8a8a",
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
          "--owh-popup-error": "#b42318",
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
    style.setProperty(
      "font",
      '13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "important"
    );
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
      list.style.setProperty("padding-inline-start", "16px", "important");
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
      title.style.setProperty(
        "font",
        '600 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        "important"
      );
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
    style.setProperty(
      "font",
      '600 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "important"
    );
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
    style.setProperty(
      "font",
      '600 11.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "important"
    );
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
    const hasChoice = button.hasAttribute("data-owh-wordbook-choice");
    const expanded = hasChoice && button.dataset.owhWordbookChoiceExpanded === "true";
    button.setAttribute("data-owh-popup-wordbook-toggle", "");
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", expanded ? "flex-end" : "center", "important");
    style.setProperty("gap", expanded ? "6px" : "0", "important");
    style.setProperty("position", "absolute", "important");
    style.setProperty("z-index", "3", "important");
    style.setProperty("top", "14px", "important");
    style.setProperty("inset-inline-end", "14px", "important");
    style.setProperty("bottom", "auto", "important");
    style.setProperty("inset-inline-start", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", expanded ? "max-content" : "24px", "important");
    style.setProperty("max-width", expanded ? "calc(100% - 28px)" : "24px", "important");
    style.setProperty("min-width", "24px", "important");
    style.setProperty("height", "24px", "important");
    style.setProperty("min-height", "24px", "important");
    style.setProperty("overflow", "hidden", "important");
    style.setProperty("border", expanded ? "1px solid var(--owh-popup-button-border)" : "0", "important");
    style.setProperty("border-radius", expanded ? "12px" : "0", "important");
    style.setProperty("background", expanded ? "var(--owh-popup-surface)" : "transparent", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty(
      "font",
      '600 11.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "important"
    );
    style.setProperty("margin", "0", "important");
    style.setProperty("padding-block", "0", "important");
    style.setProperty("padding-inline", expanded ? "8px 6px" : "0", "important");
    style.setProperty("vertical-align", "middle", "important");
    style.setProperty("white-space", "nowrap", "important");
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

  function applyPopupWordbookChoiceMenuStyle(menu, expanded) {
    const style = menu.style;
    menu.hidden = !expanded;
    menu.setAttribute("aria-hidden", String(!expanded));
    style.setProperty("display", expanded ? "grid" : "none", "important");
    style.setProperty("position", "absolute", "important");
    style.setProperty("z-index", "4", "important");
    style.setProperty("top", "42px", "important");
    style.setProperty("inset-inline-end", "14px", "important");
    style.setProperty("bottom", "auto", "important");
    style.setProperty("inset-inline-start", "auto", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "max-content", "important");
    style.setProperty("max-width", "calc(100% - 28px)", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding", "3px", "important");
    style.setProperty("border", "1px solid var(--owh-popup-button-border)", "important");
    style.setProperty("border-radius", "12px", "important");
    style.setProperty("background", "var(--owh-popup-surface)", "important");
    style.setProperty("backdrop-filter", "blur(12px)", "important");
    style.setProperty("-webkit-backdrop-filter", "blur(12px)", "important");
    style.setProperty("box-shadow", "0 6px 18px rgba(0, 0, 0, 0.14)", "important");
  }

  function applyPopupWordbookChoiceButtonStyle(button) {
    const style = button.style;
    style.setProperty("appearance", "none", "important");
    style.setProperty("display", "inline-flex", "important");
    style.setProperty("align-items", "center", "important");
    style.setProperty("justify-content", "space-between", "important");
    style.setProperty("gap", "8px", "important");
    style.setProperty("box-sizing", "border-box", "important");
    style.setProperty("width", "100%", "important");
    style.setProperty("min-width", "74px", "important");
    style.setProperty("max-width", "100%", "important");
    style.setProperty("height", "26px", "important");
    style.setProperty("min-height", "26px", "important");
    style.setProperty("margin", "0", "important");
    style.setProperty("padding-block", "1px", "important");
    style.setProperty("padding-inline", "8px 5px", "important");
    style.setProperty("border", "0", "important");
    style.setProperty("border-radius", "9px", "important");
    style.setProperty("background", "transparent", "important");
    style.setProperty("box-shadow", "none", "important");
    style.setProperty("color", "var(--owh-popup-muted)", "important");
    style.setProperty("cursor", "pointer", "important");
    style.setProperty(
      "font",
      '600 11.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "important"
    );
    style.setProperty("white-space", "nowrap", "important");
  }

  function applyPopupWordbookChoiceLabelStyle(label, visible) {
    const style = label.style;
    style.setProperty("display", visible ? "block" : "none", "important");
    style.setProperty("min-width", "0", "important");
    style.setProperty("max-width", "160px", "important");
    style.setProperty("overflow", "hidden", "important");
    style.setProperty("text-overflow", "ellipsis", "important");
    style.setProperty("white-space", "nowrap", "important");
    style.setProperty("color", "currentColor", "important");
    style.setProperty("font", "inherit", "important");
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
    style.setProperty("background", dark ? "rgba(8, 14, 18, 0.46)" : "rgba(242, 248, 250, 0.56)", "important");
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
    style.setProperty(
      "font",
      '600 12px/1 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "important"
    );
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
    style.setProperty("padding-block", "0", "important");
    style.setProperty("padding-inline", expanded ? "9px 10px" : "0", "important");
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
    style.setProperty("background", dark ? "rgba(255, 255, 255, 0.14)" : "rgba(12, 24, 31, 0.12)", "important");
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
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"] {
        text-indent: 0 !important;
        z-index: 0 !important;
      }
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"] > [data-owh-inline-gloss-base] {
        display: block !important;
        grid-row: 1 !important;
        grid-column: 1 !important;
        justify-self: center !important;
        box-sizing: border-box !important;
        width: max-content !important;
        max-width: 100% !important;
        margin: 0 !important;
        padding: 0 1px !important;
        border: 0 !important;
        border-bottom: 2px solid #0f766e !important;
        border-radius: 2px !important;
        background: #ffe66d !important;
        color: inherit !important;
        font: inherit !important;
        line-height: inherit !important;
        opacity: 1 !important;
        pointer-events: none !important;
        text-align: inherit !important;
        text-indent: 0 !important;
        text-shadow: none !important;
        text-transform: inherit !important;
        white-space: inherit !important;
        -webkit-text-fill-color: currentColor !important;
      }
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"]:focus > [data-owh-inline-gloss-base],
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"]:hover > [data-owh-inline-gloss-base] {
        background: #a7f3d0 !important;
        outline: 2px solid #0f766e !important;
        outline-offset: 1px !important;
      }
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"]::after {
        content: attr(data-owh-inline-gloss-text) !important;
        display: block !important;
        grid-row: 2 !important;
        grid-column: 1 !important;
        justify-self: center !important;
        box-sizing: border-box !important;
        /* Match document labels without widening the source text. */
        width: var(--owh-inline-gloss-width, 0px) !important;
        min-width: 0 !important;
        max-width: none !important;
        margin: 1px calc(var(--owh-inline-gloss-width, 0px) * -0.5) 0 !important;
        translate: var(--owh-inline-gloss-offset, 0px) 0 !important;
        visibility: var(--owh-inline-gloss-visibility, hidden) !important;
        padding: 0 1px !important;
        overflow: hidden !important;
        border: 0 !important;
        border-radius: 0 !important;
        background: transparent !important;
        box-shadow: none !important;
        color: currentColor !important;
        direction: ltr !important;
        font-family: inherit !important;
        font-size: clamp(9px, 0.62em, 11px) !important;
        font-style: normal !important;
        font-weight: 400 !important;
        letter-spacing: 0 !important;
        line-height: 1.1 !important;
        opacity: 0.68 !important;
        pointer-events: none !important;
        text-align: center !important;
        text-decoration: none !important;
        text-indent: 0 !important;
        text-overflow: ellipsis !important;
        text-shadow: none !important;
        text-transform: none !important;
        user-select: none !important;
        white-space: nowrap !important;
        word-spacing: 0 !important;
        -webkit-text-fill-color: currentColor !important;
      }
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"][data-owh-inline-gloss-layout="hover"]::after {
        position: absolute !important;
        top: 100% !important;
        left: 50% !important;
      }
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"][data-owh-inline-gloss-layout="hover"],
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"][data-owh-inline-gloss-foreground] {
        z-index: 1 !important;
      }
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"][data-owh-inline-gloss-layout="hover"]::after,
      .${HIGHLIGHT_CLASS}[data-owh-inline-gloss-state="ready"][data-owh-inline-gloss-foreground]::after {
        background: #fffbe6 !important;
        color: #111827 !important;
        opacity: 1 !important;
      }
    `;
    root.append(style);
  }

  return Object.freeze({
    applyButtonStyle,
    applyContextStageActionsStyle,
    applyContextStageToggleIconStyle,
    applyContextStageToggleStyle,
    applyHighlightStyle,
    applyLookupActionDividerStyle,
    applyLookupActionsStyle,
    applyLookupTriggerIconStyle,
    applyLookupTriggerSheenStyle,
    applyLookupTriggerStyle,
    applyPopupContentStyle,
    applyPopupSectionStyle,
    applyPopupStageStyle,
    applyPopupStyle,
    applyPopupWordbookChoiceButtonStyle,
    applyPopupWordbookChoiceLabelStyle,
    applyPopupWordbookChoiceMenuStyle,
    applyPopupWordbookToggleIconStyle,
    applyPopupWordbookToggleStyle,
    applyQuickActionLabelStyle,
    applyQuickMarkKnownStyle,
    ensureShadowStyle
  });
}
