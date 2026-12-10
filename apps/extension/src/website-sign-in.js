import { extensionI18n } from "./i18n.js";
import { normalizeBackendOrigin } from "./lumoralingo-api.js";

const t = (key, values) => extensionI18n.t(key, values);

export async function signInOnWebsite({ backendInput, submitButton, setStatus }) {
  if (submitButton.disabled) return;

  const rawBackendOrigin = backendInput.value.trim();
  if (!rawBackendOrigin) {
    setStatus(t("options.status.loginRequired"), { state: "error", dismissAfterMs: 0 });
    return;
  }

  let backendOrigin;
  try {
    backendOrigin = normalizeBackendOrigin(rawBackendOrigin);
    backendInput.value = backendOrigin;
  } catch {
    backendInput.focus();
    setStatus(t("options.status.backendOriginInvalid"), { state: "error", dismissAfterMs: 0 });
    return;
  }

  submitButton.disabled = true;
  setStatus(t("options.status.signingIn"), { state: "pending", dismissAfterMs: 0 });
  try {
    const originPattern = originPatternForUrl(backendOrigin);
    if (originPattern && chrome.permissions?.request) {
      // Request access during the form submission's user gesture.
      const granted = await chrome.permissions.request({ origins: [originPattern] }).catch(() => false);
      if (!granted) {
        setStatus(t("options.status.hostPermissionDenied"), { state: "error", dismissAfterMs: 0 });
        return;
      }
    }
    await chrome.storage.local.set({ lumoraBackendOrigin: backendOrigin });
    const response = await chrome.runtime.sendMessage({
      type: "OWH_LUMORA_LOGIN",
      backendOrigin,
      authScreen: {
        left: window.screen.availLeft,
        top: window.screen.availTop,
        width: window.screen.availWidth,
        height: window.screen.availHeight
      }
    });
    if (!response?.ok) {
      const cancelled = response?.category === "auth_cancelled";
      setStatus(t(cancelled ? "options.status.signInCancelled" : "options.status.signInFailed"), {
        state: cancelled ? "warning" : "error", dismissAfterMs: 0
      });
    } else {
      const email = response.session?.email;
      setStatus(email ? t("options.status.signedInAs", { email }) : t("common.signedIn"), { state: "success" });
    }
    return response;
  } catch {
    setStatus(t("options.status.signInFailed"), { state: "error", dismissAfterMs: 0 });
  } finally {
    submitButton.disabled = false;
  }
}

export function originPatternForUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    if (isRequiredHost(url)) {
      return "";
    }
    return `${url.origin}/*`;
  } catch {
    return "";
  }
}

function isRequiredHost(url) {
  return (
    url.hostname === "127.0.0.1" ||
    url.hostname === "localhost" ||
    [
      "api.dictionaryapi.dev",
      "api.datamuse.com",
      "api.mymemory.translated.net",
      "translation.googleapis.com",
      "api.cognitive.microsofttranslator.com",
      "api.deepl.com",
      "api-free.deepl.com",
      "api.deeplx.org",
      "api.openai.com",
      "generativelanguage.googleapis.com"
    ].includes(url.hostname)
  );
}
