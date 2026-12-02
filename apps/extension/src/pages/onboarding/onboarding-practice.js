import { onboardingPracticeScenario } from "../../../runtime-src/onboarding-document.js";
import { startContentApplication } from "../../content/application.js";
import { extensionI18n } from "../../i18n.js";
import { installPracticeCaptions } from "./practice-captions.js";
import { createPracticeServices } from "./practice-services.js";

const scenario = onboardingPracticeScenario(document.location);
if (scenario) {
  const stored = await chrome.storage.local.get(["uiLocale", "explanationLocale"]).catch(() => ({}));
  const uiLocale = extensionI18n.setLocale(stored.uiLocale);
  const surface = document.getElementById("practice-surface");
  surface.append(document.getElementById(`practice-${scenario}`).content.cloneNode(true));
  if (scenario === "captions") installPracticeCaptions(surface);
  const application = startContentApplication(createPracticeServices(scenario, uiLocale, stored.explanationLocale));
  if (scenario === "lookup") {
    installGuidedSelection(surface, application.scheduleSelectionLookupTrigger);
  } else if (scenario === "wordwise") {
    const signal = window.frameElement?.wordWiseInputSignal;
    if (signal) application.listenForWordWiseShortcuts(window.parent, signal);
  }
}

function installGuidedSelection(surface, scheduleLookup) {
  const targets = surface.querySelectorAll("[data-practice-select]");
  const allowMotion = window.matchMedia("(prefers-reduced-motion: no-preference)");
  let animating = null;

  function stopAnimation() {
    animating?.classList.remove("is-selecting");
    animating = null;
  }

  function selectTarget(target, selection) {
    if (!selection || target.getAttribute("role") !== "button") return;
    const range = document.createRange();
    range.selectNodeContents(target);
    selection.removeAllRanges();
    selection.addRange(range);

    const restart = animating === target;
    stopAnimation();
    target.classList.remove("is-cued");
    if (allowMotion.matches) {
      if (restart) void target.offsetWidth;
      animating = target;
      target.classList.add("is-selecting");
    }
    // Let the regular content application present the toolbar for the real selection.
    scheduleLookup();
  }

  const observer = new MutationObserver(() => {
    for (const target of targets) {
      // Once saved, the real highlight owns focus and activation.
      if (target.querySelector(".owh-highlight")) {
        target.classList.remove("is-cued");
        if (animating === target) stopAnimation();
        target.removeAttribute("role");
        target.removeAttribute("tabindex");
      } else {
        target.setAttribute("role", "button");
        target.tabIndex = 0;
      }
    }
  });
  for (const target of targets) {
    observer.observe(target, { childList: true, subtree: true });
    target.addEventListener("click", (event) => {
      if (!isPlainActivation(event) || event.button !== 0 || event.detail > 1) return;
      const selection = window.getSelection();
      // Don't replace a manually dragged selection.
      if (selection?.isCollapsed || selection?.toString() === target.textContent) {
        selectTarget(target, selection);
      }
    });
    target.addEventListener("keydown", (event) => {
      if (!isPlainActivation(event) || event.repeat || event.target !== target ||
          (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      selectTarget(target, window.getSelection());
    });
    target.addEventListener("animationend", (event) => {
      if (event.animationName === "practice-target-pulse") {
        target.classList.remove("is-cued");
      } else if (animating === target && event.animationName === "practice-selection-sweep") {
        stopAnimation();
      }
    });
  }
  document.addEventListener("selectionchange", () => {
    if (animating && window.getSelection()?.toString() !== animating.textContent) stopAnimation();
  });
}

function isPlainActivation(event) {
  return event.isTrusted && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}
