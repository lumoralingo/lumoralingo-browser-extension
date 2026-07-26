export function normalizeContentValue(core, value) {
  if (core?.normalizeSurface) {
    return core.normalizeSurface(value);
  }
  return String(value ?? "")
    .trim()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("en-US");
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
