export const MAX_DICTIONARY_AUDIO_BYTES = 5 * 1024 * 1024;
export const DICTIONARY_AUDIO_TIMEOUT_MS = 10_000;

const FALLBACK_AUDIO_MEDIA_TYPES = new Set([
  "application/octet-stream",
  "binary/octet-stream"
]);

class DictionaryAudioFetchError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "DictionaryAudioFetchError";
    this.status = status;
  }
}

export function resolveDictionaryAudioRequestUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

export async function fetchDictionaryAudioPayload(value, options = {}) {
  const url = resolveDictionaryAudioRequestUrl(value);
  if (!url) {
    return audioError("invalid-url", "Dictionary audio URL is invalid.");
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    return audioError("fetch-unavailable", "Dictionary audio is unavailable.");
  }
  const maxBytes = positiveInteger(options.maxBytes) ?? MAX_DICTIONARY_AUDIO_BYTES;
  const timeoutMs = positiveInteger(options.timeoutMs) ?? DICTIONARY_AUDIO_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timeout = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(url.href, {
      method: "GET",
      cache: "force-cache",
      credentials: "omit",
      redirect: "follow",
      signal: controller.signal
    });
    if (!response?.ok) {
      return audioError(
        "http-error",
        `Dictionary audio request failed with status ${Number(response?.status) || 0}.`
      );
    }

    const mediaType = normalizeMediaType(response.headers?.get?.("content-type"));
    if (mediaType && !mediaType.startsWith("audio/") && !FALLBACK_AUDIO_MEDIA_TYPES.has(mediaType)) {
      return audioError("unsupported-media", "Dictionary audio returned an unsupported media type.");
    }

    const declaredLength = contentLength(response.headers?.get?.("content-length"));
    if (declaredLength !== undefined && declaredLength > maxBytes) {
      return audioError("too-large", "Dictionary audio exceeds the playback size limit.");
    }

    const bytes = await readLimitedResponseBytes(response, maxBytes);
    if (bytes.byteLength === 0) {
      return audioError("empty-response", "Dictionary audio returned no data.");
    }
    return {
      ok: true,
      status: "ok",
      base64: bytesToBase64(bytes),
      byteLength: bytes.byteLength,
      mediaType: mediaType ?? "application/octet-stream"
    };
  } catch (error) {
    if (error instanceof DictionaryAudioFetchError) {
      return audioError(error.status, error.message);
    }
    if (timedOut || error?.name === "AbortError") {
      return audioError("timeout", "Dictionary audio request timed out.");
    }
    return audioError("fetch-error", "Dictionary audio could not be loaded.");
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

async function readLimitedResponseBytes(response, maxBytes) {
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new DictionaryAudioFetchError(
        "too-large",
        "Dictionary audio exceeds the playback size limit."
      );
    }
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      byteLength += chunk.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new DictionaryAudioFetchError(
          "too-large",
          "Dictionary audio exceeds the playback size limit."
        );
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock?.();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function bytesToBase64(bytes) {
  const chunks = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return globalThis.btoa(chunks.join(""));
}

function normalizeMediaType(value) {
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  return value.split(";", 1)[0].trim().toLowerCase() || undefined;
}

function contentLength(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    return undefined;
  }
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : undefined;
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function audioError(status, error) {
  return { ok: false, status, error };
}
