import { languageForHandle, lexicalSelection } from "../language-context.js";
import { extensionI18n } from "../../i18n.js";

const t = (key, values) => extensionI18n.t(key, values);

export function logLearningEvent(event, details = {}) {
  console.info(`[LumoraLingo][learning] ${event}`, details);
}

export function createLearningController(options) {
  const isHighlightingDisabled = options.isHighlightingDisabled;
  const {
    diagnostics,
    legacyHandleByElement,
    legacyHandleUnregister,
    wordbook
  } = options;
  const HIGHLIGHT_CLASS = options.highlightClass;
  const consumeTrustedOperationCapability = options.trustedOperationAuthority.consume;
  const {
    canRemoveLocalWord,
    captionLookupOperationIsActive,
    isPopupWordbookAction,
    promotePopupWordbookToggle,
    refreshPopupLocalWordbookActions,
    setPopupWordbookToggleError,
    setPopupWordbookTogglePending,
    setPopupWordbookToggleSaved,
    setPopupWordbookToggleState
  } = options.lookupPopup;
  const { closeInvalidInteractionTargets } = options.captionInteraction;
  const { collectMatchingElements, rescanForCanonical } = options.highlighter;
  const {
    applyHighlightStateUpdate,
    arrayOfStrings,
    captureCaptionLearningSelection,
    forgetCaptionLearningSelection,
    interactionHandleIsCurrent,
    interactionOriginForHandle,
    normalize,
    retainCaptionLearningSelection,
    sendMessage,
    validateTargetAction
  } = options.actions;
  function learningFields(handle, surface) {
    const context = languageForHandle(handle);
    return {
      ...context, itemType: lexicalSelection(surface, context.learningLanguage)?.itemType,
      opaqueWordbookKey: wordbook.opaqueWordbookKey, sessionVersion: options.runtimeConfigState?.lumoraSessionVersion
    };
  }
  async function runLearningAction(action, input) {
    if (!consumeTrustedOperationCapability(input.capability, "learning")) {
      return false;
    }
    const handle = input.handle;
    const lookupOperation = input.lookupOperation ?? null;
    const subject = lookupOperation?.actionSubject ?? handle;
    if (subject?.completeTokens === false || !languageForHandle(subject).learningLanguage) return false;
    const interactionOrigin = input.interactionOrigin ?? interactionOriginForHandle(handle);
    const dictionaryTarget = input.learningTarget?.kind === "dictionary"
      ? normalize(input.learningTarget.canonical)
      : "";
    const removesLocalWord = action === "remove-local-learning";
    if (dictionaryTarget || removesLocalWord) {
      const inputCanonical = normalize(input.canonical ?? input.surface ?? "");
      const subject = lookupOperation?.actionSubject ?? handle;
      const sourceIsCurrent = lookupOperation
        ? captionLookupOperationIsActive(lookupOperation) && subject?.getActionPolicy?.()?.allowLookup !== false
        : validateTargetAction(handle, "lookup", handle?.token);
      const targetCanonical = dictionaryTarget || normalize(subject?.canonical ?? subject?.matchedText);
      if (!sourceIsCurrent || inputCanonical !== targetCanonical) {
        return false;
      }
      if (removesLocalWord) {
        if (!isPopupWordbookToggle(input.button) || !canRemoveLocalWord(inputCanonical)) {
          return false;
        }
        return removeLocallySavedWord(inputCanonical, interactionOrigin, input);
      }
      const targetPolicy = wordbook.actionPolicy(dictionaryTarget, interactionOrigin);
      if (!learningPolicyAllowsAction(targetPolicy, action)) {
        return false;
      }
    } else if (lookupOperation) {
      const policy = lookupOperation.actionSubject?.getActionPolicy?.() ?? {};
      const allowed = captionLookupOperationIsActive(lookupOperation) && (
        (action === "lookup" && policy.allowLookup !== false) ||
        (action === "mark-known" && policy.allowMarkKnown === true) ||
        (action === "mark-learning" && policy.allowMarkLearning === true) ||
        (action === "add-learning" && policy.allowAddLearning === true)
      );
      if (!allowed) {
        return false;
      }
    } else {
      const expectedToken = handle?.token;
      if (!validateTargetAction(handle, action, expectedToken)) {
        return false;
      }
    }
    if (action === "add-learning") {
      return addLookupResultToUnknown(
        input.surface,
        input.result,
        input.button,
        input.context,
        interactionOrigin,
        handle,
        lookupOperation
      );
    }
    if (action === "mark-known") {
      return markWordKnown(input.surface, input.canonical, input.button, {
        quickAction: Boolean(input.quickAction),
        interactionOrigin,
        handle, subject
      });
    }
    if (action === "mark-learning") {
      return markWordLearning(input.surface, input.canonical, input.button, {
        interactionOrigin,
        handle, subject
      });
    }
  }

  function learningPolicyAllowsAction(policy, action) {
    return (
      (action === "mark-known" && policy.allowMarkKnown === true) ||
      (action === "mark-learning" && policy.allowMarkLearning === true) ||
      (action === "add-learning" && policy.allowAddLearning === true)
    );
  }

  async function addLookupResultToUnknown(
    surface,
    result,
    button,
    context = "",
    interactionOrigin = "manual-page",
    handle = null,
    lookupOperation = null
  ) {
    const operationId = nextLearningOperationId();
    const requestedCanonical = normalize(surface);
    const fields = learningFields(lookupOperation?.actionSubject ?? handle, surface);
    const requestedKind = fields.itemType;
    if (!requestedKind) return false;
    const captionLearningSelection = captureCaptionLearningSelection(handle);
    logLearningEvent("add:start", {
      operationId,
      canonical: requestedCanonical,
      currentRevision: diagnostics.revision,
      wordbookSource: wordbook.wordbookSource,
      highlightingDisabled: isHighlightingDisabled()
    });
    const popupToggle = isPopupWordbookToggle(button);
    const previousAction = button.dataset.owhLearningAction ?? "add-learning";
    const previousLabel = button.textContent;
    if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = t("learning.adding");
    }
    retainCaptionLearningSelection(captionLearningSelection, requestedCanonical);
    const releaseTargetRetention = retainTargetAcrossHighlightMutation(handle);
    const showAddFailure = () => {
      if (!canUpdateLearningUi(handle, button, lookupOperation)) {
        return false;
      }
      if (popupToggle) {
        setPopupWordbookToggleError(button, previousAction, t("learning.addFailed"));
      } else {
        button.disabled = false;
        button.textContent = previousLabel
          ? t("learning.retry", { action: previousLabel })
          : t("learning.retryAdd");
        button.title = t("learning.addFailed");
      }
      return false;
    };
    let response;
    try {
      response = await sendMessage({
        type: "OWH_ADD_UNKNOWN_WORD", ...fields,
        word: surface,
        canonical: requestedCanonical,
        definition: result,
        context,
        contextSentence: context,
        pageUrl: location.href,
        pageTitle: document.title,
        sourceId: location.href,
        sourceTitle: document.title,
        operationId,
        interactionOrigin
      });
    } catch {
      forgetCaptionLearningSelection(requestedCanonical);
      showAddFailure();
      releaseTargetRetention();
      return false;
    }

    logLearningEvent("add:response", {
      operationId,
      ok: Boolean(response?.ok),
      mode: response?.mode ?? null,
      status: response?.status ?? response?.category ?? null,
      syncStatus: response?.syncStatus ?? null,
      responseRevision: response?.revision ?? null,
      stale: Boolean(response?.stale),
      refreshError: response?.refreshError ?? null,
      hasWordbook: Boolean(response?.wordbook)
    });

    if (!response?.ok) {
      forgetCaptionLearningSelection(requestedCanonical);
      showAddFailure();
      releaseTargetRetention();
      return false;
    }

    if (
      response.mode !== "lumoralingo" &&
      popupToggle &&
      canUpdateLearningUi(handle, button, lookupOperation)
    ) {
      setPopupWordbookToggleSaved(button, response.syncStatus, response.entry?.canonical ?? requestedCanonical);
    }

    try {
      const siteHighlightingEnabled = await enableSiteHighlightingForLearning(operationId);
      if (response.mode === "lumoralingo") {
        wordbook.setSource("lumoralingo");
        const entry = response.entry ?? {
          id: `unfamiliar:${requestedKind}:${requestedCanonical}`,
          surface: surface || requestedCanonical,
          canonical: requestedCanonical,
          variants: [surface, requestedCanonical].filter(Boolean),
          source: "unfamiliar",
          kind: requestedKind
        };
        const canonical = normalize(entry.canonical ?? result?.word ?? surface);
        wordbook.pendingLearningMutations.set(canonical, {
          state: "learning",
          entry,
          operationId,
          opaqueWordbookKey: wordbook.opaqueWordbookKey
        });
        if (response.wordbook && !response.stale && !response.refreshError) {
          await applyHighlightStateUpdate({
            source: "lumoralingo",
            wordbook: response.wordbook,
            operationId,
            opaqueWordbookKey: response.opaqueWordbookKey
          });
        }
        wordbook.addVocabularyEntry(entry, operationId);
        retainCaptionLearningSelection(captionLearningSelection, canonical);
        await rescanForCanonical(canonical);
        if (canUpdateLearningUi(handle, button, lookupOperation)) {
          if (button.hasAttribute("data-owh-quick-add-status-button")) {
            button.disabled = true;
            button.textContent = t("learning.added");
            button.removeAttribute("title");
          } else {
            setLearningActionButton(button, "mark-known", t("lookup.markKnown"));
          }
        }
        if (response.refreshError && button.isConnected) {
          button.title = t("learning.refreshFailed");
        }
        const finalHighlightCount = highlightCountForCanonical(canonical);
        const completionDetails = {
          operationId,
          canonical,
          revision: diagnostics.revision,
          matcherHasCanonical:
            wordbook.vocabulary.has(canonical) || wordbook.highlightMatcher.phrases.has(canonical),
          highlightCount: finalHighlightCount,
          pendingSnapshotConfirmation: wordbook.pendingLearningMutations.has(canonical),
          highlightingDisabled: isHighlightingDisabled(),
          siteHighlightingEnabled
        };
        logLearningEvent("add:complete", completionDetails);
        if (finalHighlightCount === 0) {
          console.warn("[LumoraLingo][learning] add:no-highlights", completionDetails);
        }
        return true;
      }
      const localEntry = response.entry ?? {
        id: `local:${requestedKind}:${requestedCanonical}`,
        surface: surface || requestedCanonical,
        canonical: requestedCanonical,
        variants: [surface, requestedCanonical].filter(Boolean),
        source: "local",
        kind: requestedKind
      };
      // Guest highlights follow the stored wordbook so a cancelled save cannot be replayed as an overlay.
      if (response.syncStatus !== "waiting-for-sign-in") {
        wordbook.addVocabularyEntry(localEntry, operationId);
        retainCaptionLearningSelection(
          captionLearningSelection,
          localEntry.canonical ?? requestedCanonical
        );
      }
      await rescanForCanonical(localEntry.canonical ?? requestedCanonical);
      if (!popupToggle && canUpdateLearningUi(handle, button, lookupOperation)) {
        button.textContent = response.added ? t("learning.added") : t("learning.alreadyAdded");
        button.removeAttribute("title");
      }
      if (response.refreshError && button.isConnected) {
        button.title = t("learning.refreshFailed");
      }
      logLearningEvent("add:complete", {
        operationId,
        canonical: normalize(localEntry.canonical ?? requestedCanonical),
        revision: diagnostics.revision,
        highlightCount: highlightCountForCanonical(localEntry.canonical ?? requestedCanonical),
        highlightingDisabled: isHighlightingDisabled(),
        siteHighlightingEnabled,
        syncStatus: response.syncStatus ?? "local"
      });
      return true;
    } finally {
      releaseTargetRetention();
    }
  }

  async function removeLocallySavedWord(canonical, interactionOrigin, { button, handle, lookupOperation }) {
    setPopupWordbookTogglePending(button);
    const releaseTargetRetention = retainTargetAcrossHighlightMutation(handle);
    try {
      const response = await sendMessage({
        type: "OWH_REMOVE_LOCALLY_SAVED_WORD", ...learningFields(lookupOperation?.actionSubject ?? handle, canonical),
        canonical,
        interactionOrigin
      }).catch(() => null);
      if (!response?.ok) {
        if (canUpdateLearningUi(handle, button, lookupOperation)) {
          setPopupWordbookToggleError(button, "remove-local-learning");
        }
        return false;
      }
      forgetCaptionLearningSelection(canonical);
      if (canUpdateLearningUi(handle, button, lookupOperation)) {
        setPopupWordbookToggleState(button, "add-learning");
        await refreshPopupLocalWordbookActions(button.closest("[data-owh-popup]"));
      }
      return true;
    } finally {
      releaseTargetRetention();
    }
  }

  async function markWordKnown(surface, canonical, button, options = {}) {
    const operationId = nextLearningOperationId();
    const popupToggle = isPopupWordbookToggle(button);
    const previousAction = button.dataset.owhLearningAction ?? "mark-known";
    const previousLabel = button.textContent;
    if (options.quickAction) {
      button.disabled = true;
      setQuickMarkKnownButtonState(button, t("learning.saving"), "saving");
    } else if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = t("learning.saving");
    }
    const releaseTargetRetention = retainTargetAcrossHighlightMutation(options.handle);
    let response;
    try {
      response = await sendMessage({
        type: "OWH_MARK_KNOWN", ...learningFields(options.subject ?? options.handle, surface),
        word: surface,
        canonical: normalize(canonical ?? surface),
        operationId,
        interactionOrigin: options.interactionOrigin ?? "legacy-dom"
      });
    } catch {
      response = { ok: false };
    }
    if (!response?.ok) {
      if (!canUpdateLearningUi(options.handle, button)) {
        releaseTargetRetention();
        return false;
      }
      button.disabled = false;
      const retryLabel = previousLabel
        ? t("learning.retry", { action: previousLabel })
        : t("learning.retryMarkKnown");
      if (options.quickAction) {
        setQuickMarkKnownButtonState(button, retryLabel, "error");
      } else if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.textContent = retryLabel;
      }
      button.title = t("learning.markKnownFailed");
      if (response?.category === "signed_out" && button.hasAttribute("data-owh-quick-add-status-button")) {
        button.dataset.signInRequired = "true";
        button.textContent = t("options.account.signIn");
        button.title = t("history.signInSummary");
      }
      releaseTargetRetention();
      return false;
    }
    try {
      const normalized = normalize(response.canonicalText || canonical || surface);
      if (response.mode === "lumoralingo") {
        wordbook.pendingLearningMutations.set(normalized, {
          state: "mastered",
          operationId,
          opaqueWordbookKey: wordbook.opaqueWordbookKey
        });
        if (response.wordbook && !response.stale && !response.refreshError) {
          await applyHighlightStateUpdate({
            source: "lumoralingo",
            wordbook: response.wordbook,
            operationId,
            opaqueWordbookKey: response.opaqueWordbookKey
          });
        }
        wordbook.removeVocabularyEntry(normalized, operationId);
        forgetCaptionLearningSelection(normalized);
        unwrapHighlightsForCanonical(normalized);
        if (!options.quickAction && canUpdateLearningUi(options.handle, button)) {
          setLearningActionButton(button, "mark-learning", t("lookup.markLearning"));
        }
        if (response.refreshError && button.isConnected) {
          button.title = t("learning.refreshFailed");
        }
        return true;
      }
      wordbook.removeVocabularyEntry(normalized, operationId);
      forgetCaptionLearningSelection(normalized);
      unwrapHighlightsForCanonical(normalized);
      if (!options.quickAction && canUpdateLearningUi(options.handle, button)) {
        button.textContent = t("learning.markedKnown");
      }
      if (response.refreshError && button.isConnected) {
        button.title = t("learning.refreshFailed");
      }
      return true;
    } finally {
      releaseTargetRetention();
    }
  }

  async function markWordLearning(surface, canonical, button, options = {}) {
    const operationId = nextLearningOperationId();
    const captionLearningSelection = captureCaptionLearningSelection(options.handle);
    const popupToggle = isPopupWordbookToggle(button);
    const previousAction = button.dataset.owhLearningAction ?? "mark-learning";
    const previousLabel = button.textContent;
    if (popupToggle) {
      setPopupWordbookTogglePending(button);
    } else {
      button.disabled = true;
      button.textContent = t("learning.saving");
    }
    const releaseTargetRetention = retainTargetAcrossHighlightMutation(options.handle);
    let response;
    try {
      response = await sendMessage({
        type: "OWH_MARK_LEARNING", ...learningFields(options.subject ?? options.handle, surface),
        word: surface,
        canonical: normalize(canonical ?? surface),
        operationId,
        interactionOrigin: options.interactionOrigin ?? "legacy-dom"
      });
    } catch {
      response = { ok: false };
    }
    if (!response?.ok) {
      if (!canUpdateLearningUi(options.handle, button)) {
        releaseTargetRetention();
        return false;
      }
      if (popupToggle) {
        setPopupWordbookToggleState(button, previousAction);
      } else {
        button.disabled = false;
        button.textContent = previousLabel
          ? t("learning.retry", { action: previousLabel })
          : t("learning.retryMarkLearning");
      }
      button.title = t("learning.markLearningFailed");
      releaseTargetRetention();
      return;
    }
    try {
      const normalized = normalize(response.canonicalText || canonical || surface);
      wordbook.clearMasteryOverride(normalized, operationId);
      if (response.wordbook && !response.stale && !response.refreshError) {
        await applyHighlightStateUpdate({
          source: "lumoralingo",
          wordbook: response.wordbook,
          operationId,
          opaqueWordbookKey: response.opaqueWordbookKey
        });
      }
      if (wordbook.containsCanonical(normalized)) {
        retainCaptionLearningSelection(captionLearningSelection, normalized);
        await rescanForCanonical(normalized);
      } else {
        forgetCaptionLearningSelection(normalized);
      }
      if (canUpdateLearningUi(options.handle, button)) {
        setLearningActionButton(button, "mark-known", t("lookup.markKnown"));
      }
      if (response.refreshError && button.isConnected) {
        button.title = t("learning.refreshFailed");
      }
      return true;
    } finally {
      releaseTargetRetention();
    }
  }

  function setQuickMarkKnownButtonState(button, label, state) {
    button.dataset.owhState = state;
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  function isPopupWordbookToggle(button) {
    return button.hasAttribute("data-owh-popup-wordbook-toggle") ||
      button.hasAttribute("data-owh-wordbook-choice-toggle");
  }

  function setLearningActionButton(button, action, label) {
    if (isPopupWordbookToggle(button)) {
      setPopupWordbookToggleState(button, action);
      return;
    }
    if (isPopupWordbookAction(action) && promotePopupWordbookToggle(button, action)) {
      return;
    }
    button.disabled = false;
    button.dataset.owhLearningAction = action;
    button.textContent = label;
    button.removeAttribute("title");
  }

  function retainTargetAcrossHighlightMutation(handle) {
    if (typeof handle?.retainAcrossHighlightMutation !== "function") {
      return () => {};
    }
    const release = handle.retainAcrossHighlightMutation();
    return typeof release === "function" ? release : () => {};
  }

  function canUpdateLearningUi(handle, button, lookupOperation = null) {
    return Boolean(
      button?.isConnected &&
      (
        lookupOperation
          ? captionLookupOperationIsActive(lookupOperation)
          : interactionHandleIsCurrent(handle)
      )
    );
  }

  function unwrapHighlightsForCanonical(value) {
    const canonical = normalize(value);
    if (!canonical) {
      return;
    }
    const highlights = collectMatchingElements(`.${HIGHLIGHT_CLASS}`);
    for (const highlight of highlights) {
      const nodeCanonical = normalize(highlight.getAttribute("data-owh-canonical") ?? "");
      if (nodeCanonical === canonical) {
        legacyHandleUnregister.get(highlight)?.();
        legacyHandleUnregister.delete(highlight);
        legacyHandleByElement.delete(highlight);
        const parent = highlight.parentNode;
        highlight.replaceWith(document.createTextNode(highlight.textContent ?? ""));
        parent?.normalize?.();
      }
    }
    closeInvalidInteractionTargets("canonical-unwrapped");
  }

  function highlightCountForCanonical(value) {
    const canonical = normalize(value);
    return collectMatchingElements(`.${HIGHLIGHT_CLASS}`).filter(
      (node) => normalize(node.getAttribute("data-owh-canonical") ?? "") === canonical
    ).length;
  }

  async function enableSiteHighlightingForLearning(operationId) {
    if (!isHighlightingDisabled()) {
      return true;
    }
    const configResponse = await sendMessage({ type: "OWH_GET_CONFIG" });
    const blocked = arrayOfStrings(configResponse?.config?.siteBlocklist).includes(location.hostname);
    if (blocked) {
      console.warn("[LumoraLingo][learning] site-activation:blocked", {
        operationId,
        host: location.hostname,
        reason: "site-is-explicitly-blocked"
      });
      return false;
    }

    options.setHighlightingDisabled(false);
    const response = await sendMessage({
      type: "OWH_ENABLE_HIGHLIGHTING_FOR_SITE",
      site: location.href
    });
    if (!response?.ok) {
      options.setHighlightingDisabled(true);
      console.warn("[LumoraLingo][learning] site-activation:failed", {
        operationId,
        host: location.hostname,
        error: response?.error ?? "Unable to enable highlighting."
      });
      return false;
    }
    logLearningEvent("site-activation:enabled", {
      operationId,
      host: location.hostname,
      allowlisted: Boolean(response.siteAllowlist?.includes?.(location.hostname))
    });
    return true;
  }

  function nextLearningOperationId() {
    return `learning-${Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-")}`;
  }

  return Object.freeze({ highlightCountForCanonical, runLearningAction });
}
