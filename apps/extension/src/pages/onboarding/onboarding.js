import { extensionI18n, localizeDocument } from "./i18n.js";
import { signInOnWebsite } from "./website-sign-in.js";

const stored = await chrome.storage.local.get(["uiLocale", "lumoraBackendOrigin"]).catch(() => ({}));
extensionI18n.setLocale(stored.uiLocale);
localizeDocument(document);

const t = (key, values) => extensionI18n.t(key, values);
const steps = Array.from(document.querySelectorAll("[data-tour-step]"));
const practiceHints = Array.from(document.querySelectorAll("[data-practice-step]"));
const practiceStage = document.getElementById("tour-practice-stage");
const accountStep = document.getElementById("tour-account-step");
const progress = document.getElementById("tour-progress");
const meter = document.getElementById("tour-meter");
const back = document.getElementById("tour-back");
const start = document.getElementById("tour-start");
const next = document.getElementById("tour-next");
const accountActions = document.getElementById("tour-account-actions");
const loginForm = document.getElementById("tour-login-form");
const backendInput = document.getElementById("tour-backend-origin");
const signInButton = document.getElementById("tour-login");
const accountStatus = document.getElementById("tour-account-status");
const finish = document.getElementById("tour-finish");
backendInput.value = stored.lumoraBackendOrigin ?? "";
const useCommand = /^mac/i.test(navigator.userAgentData?.platform || navigator.platform);
for (const tip of document.querySelectorAll("[data-i18n-keycap]")) {
  const keycap = tip.querySelector("kbd");
  keycap.textContent = useCommand ? "⌘" : "Ctrl";
  keycap.title = useCommand ? "Command" : "Control";
  const [before, after] = t(tip.dataset.i18nKeycap).split("{modifier}");
  tip.replaceChildren(before, keycap, after);
}
const frameSlot = document.getElementById("practice-frame");
let stepIndex = 0;
let modifierKeycap = null;
let guideInput = null;

function clearModifierKeycap() {
  modifierKeycap?.removeAttribute("data-pressed");
}

function syncModifierKeycap(event) {
  if (event.isTrusted) {
    modifierKeycap?.toggleAttribute("data-pressed", useCommand ? event.metaKey : event.ctrlKey);
  }
}

function watchModifierInput(view) {
  for (const type of ["keydown", "keyup", "pointerdown"]) {
    view.addEventListener(type, syncModifierKeycap, true);
  }
  view.addEventListener("blur", () => {
    // Moving between the guide and the iframe should not release a held key.
    window.setTimeout(() => {
      if (!document.hasFocus()) clearModifierKeycap();
    }, 0);
  });
}

function setAccountStatus(message, { state }) {
  accountStatus.textContent = message;
  accountStatus.dataset.state = state;
}

function setAccountSignedIn(signedIn) {
  loginForm.hidden = signedIn;
  signInButton.hidden = signedIn;
  finish.classList.toggle("primary", signedIn);
}

async function refreshAccountStep() {
  if (signInButton.disabled) return;
  signInButton.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: "OWH_GET_LUMORA_SESSION" }).catch(() => null);
    if (!response?.ok) return;
    const signedIn = Boolean(response.session?.signedIn);
    setAccountSignedIn(signedIn);
    if (signedIn) {
      setAccountStatus(t("common.signedIn"), { state: "success" });
    } else if (accountStatus.dataset.state === "success") {
      setAccountStatus("", { state: "" });
    }
  } finally {
    signInButton.disabled = false;
  }
}

function showStep(index, focusHeading = false) {
  stepIndex = index;
  const isFirst = index === 0;
  const isLast = index === steps.length - 1;
  const scenario = steps[index].dataset.tourStep;
  const heading = steps[index].querySelector("h2");
  const practiceHint = practiceHints.find((hint) => hint.dataset.practiceStep === scenario);
  steps.forEach((step, position) => { step.inert = position !== index; });
  practiceHints.forEach((hint) => { hint.inert = hint !== practiceHint; });
  practiceStage.hidden = !practiceHint;
  accountStep.hidden = !isLast;
  accountActions.hidden = !isLast;
  if (isLast) void refreshAccountStep();
  progress.textContent = t("onboarding.progress", {
    current: extensionI18n.number(index + 1),
    total: extensionI18n.number(steps.length)
  });
  meter.max = steps.length;
  meter.value = index + 1;
  back.inert = isFirst;
  start.inert = !isFirst;
  next.inert = isFirst || isLast;

  clearModifierKeycap();
  modifierKeycap = steps[index].querySelector(".practice-key");
  guideInput?.abort();
  guideInput = null;
  // Replacing or removing the frame drops its listeners, popups, and practice state.
  if (practiceHint) {
    const frame = document.createElement("iframe");
    frame.title = `${t("onboarding.practice")}: ${heading.textContent}`;
    guideInput = new AbortController();
    frame.guideInputSignal = guideInput.signal;
    if (modifierKeycap) {
      frame.addEventListener("load", () => {
        const view = frame.contentDocument?.defaultView;
        if (frame.isConnected && view) watchModifierInput(view);
      }, { once: true });
    }
    frame.src = `onboarding-practice.html#${scenario}`;
    frameSlot.replaceChildren(frame);
  } else {
    frameSlot.replaceChildren();
  }
  if (focusHeading) {
    heading.focus({ preventScroll: true });
  }
}

watchModifierInput(window);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearModifierKeycap();
});
loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await signInOnWebsite({ backendInput, submitButton: signInButton, setStatus: setAccountStatus });
  if (response?.ok) {
    setAccountSignedIn(true);
    if (!accountStep.hidden) finish.focus();
  }
});
back.addEventListener("click", () => showStep(stepIndex - 1, true));
start.addEventListener("click", () => showStep(1, true));
next.addEventListener("click", () => showStep(stepIndex + 1, true));
showStep(0);
start.disabled = false;
