import { createLookupMarkdownRenderer } from "./lookup-markdown.js";
import { createLookupResultView } from "./lookup-result-view.js";
import { createLookupViewStyles } from "./lookup-view-styles.js";

export function createLookupView(options) {
  const styles = createLookupViewStyles({
    highlightClass: options.highlightClass,
    shadowStyleId: options.shadowStyleId
  });
  const markdown = createLookupMarkdownRenderer();
  const results = createLookupResultView({
    appendLearningActionButtons: options.appendLearningActionButtons,
    issueTrustedOperationCapability: options.issueTrustedOperationCapability,
    markdown,
    popupAnchorRects: options.popupAnchorRects,
    positionPopup: options.positionPopup,
    styles
  });

  return Object.freeze({ ...styles, ...results });
}
