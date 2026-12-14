import {
  DEFAULT_LEARNING_LANGUAGE, normalizeTag, resolveContentLanguage, resolveLanguageContext, tokenize
} from "@lumoralingo/language-core";
import { lexicalSelection } from "../../../../packages/local-wordbook/src/lexical.js";

export { lexicalSelection };
let sampledDocument;
let documentDecision;
let sampledRoot;
let sampledRoute;

// A replacement article or SPA navigation starts new evidence. Ordinary
// mutations, including our own highlight wrappers, reuse the existing decision.
export function articleChanged() {
  if (!sampledDocument) return false;
  return sampledRoot?.isConnected === false || sampledRoute !== sampledDocument.URL;
}

export function invalidatePageLanguage() {
  sampledDocument = undefined;
}

export function pageLanguage(doc = document) {
  const rawTag = doc.documentElement?.lang;
  if (sampledDocument !== doc || documentDecision?.rawLanguageTag !== (rawTag ?? null)) {
    sampledDocument = doc;
    const root = doc.querySelector?.("article, main") ?? doc.body;
    sampledRoot = root;
    sampledRoute = doc.URL;
    documentDecision = resolveContentLanguage({
      rawTag, text: normalizeTag(rawTag) !== "und" ? undefined : root?.textContent?.slice(0, 12000)
    });
  }
  return resolveLanguageContext(documentDecision);
}

export function languageAtNode(node) {
  const doc = node?.ownerDocument ?? document;
  let element = node?.nodeType === 1 ? node : node?.parentElement;
  while (element) {
    const tagged = element.closest?.("[lang]");
    if (tagged) {
      if (tagged === doc.documentElement) break;
      return resolveLanguageContext(resolveContentLanguage({
        rawTag: tagged.lang, parent: pageLanguage(doc).contentLanguage
      }));
    }
    element = element.getRootNode?.()?.host;
  }
  return pageLanguage(doc);
}

export function languageForRange(range, frame) {
  function context(node) {
    if (!frame) return languageAtNode(node);
    const unit = frame.matchUnits.find((candidate) => candidate.runs.some((run) => run.node === node));
    if (!unit) return { learningLanguage: null, contentLanguage: "und" };
    return {
      ...resolveLanguageContext({ contentLanguage: unit.contentLanguage }),
      contentRevision: unit.contentRevision
    };
  }
  const start = context(range.startContainer);
  const end = context(range.endContainer);
  if (start.contentLanguage !== end.contentLanguage || start.contentRevision !== end.contentRevision) {
    return { ...start, learningLanguage: null };
  }
  if (range.startContainer !== range.endContainer) {
    if (frame) {
      // A frame may contain bilingual or overlapping tracks; never infer a
      // single lexical target from only the first and last glyphs.
      for (const unit of frame.matchUnits) {
        if (unit.contentRevision !== start.contentRevision && unit.runs.some((run) => range.intersectsNode(run.node))) {
          return { ...start, learningLanguage: null };
        }
      }
    } else {
      const root = range.commonAncestorContainer;
      for (const tagged of root.querySelectorAll?.("[lang]") ?? []) {
        if (range.intersectsNode(tagged) && languageAtNode(tagged).contentLanguage !== start.contentLanguage) {
          return { ...start, learningLanguage: null };
        }
      }
    }
  }
  return start;
}

export function completeTokenBoundaries(range) {
  const splitsToken = (node, offset) => node?.nodeType === 3 && tokenize(node.data).some(
    (token) => token.start < offset && offset < token.end
  );
  return !splitsToken(range.startContainer, range.startOffset) && !splitsToken(range.endContainer, range.endOffset);
}

export function languageForHandle(handle) {
  return handle?.languageContext ?? (handle?.primaryElement
    ? languageAtNode(handle.primaryElement)
    : resolveLanguageContext({ contentLanguage: "und", defaultLanguage: DEFAULT_LEARNING_LANGUAGE }));
}
