import { canonicalizeText } from "@lumoralingo/language-core";

export function normalizeContentValue(core, value) {
  return core?.normalizeSurface ? core.normalizeSurface(value) : canonicalizeText(String(value ?? ""));
}

export function isTopFrame(targetWindow = window) {
  try {
    return targetWindow.top === targetWindow;
  } catch {
    return false;
  }
}

export function percentile(values, p) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

export function recordRuntimeMetric(samples, value, limit = 512) {
  samples.push(value);
  if (samples.length > limit) {
    samples.splice(0, samples.length - limit);
  }
}
