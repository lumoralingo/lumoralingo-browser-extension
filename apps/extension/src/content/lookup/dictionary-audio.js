import { sendMessage } from "./lookup-transport.js";

const MAX_DICTIONARY_AUDIO_BYTES = 5 * 1024 * 1024;

function audioRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function audioText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeAudioRef(value, fallbackLabel, resourceBaseUrl, region) {
  const audio = audioRecord(value);
  const apiUrl = audioText(audio.api_url) ?? audioText(audio.apiUrl);
  const originalPath = audioText(audio.original_path) ?? audioText(audio.originalPath);
  if (!apiUrl && !originalPath) {
    return null;
  }
  return {
    apiUrl,
    originalPath,
    mediaType: audioText(audio.media_type) ?? audioText(audio.mediaType),
    label: audioText(audio.label) ?? audioText(audio.role) ?? fallbackLabel,
    resourceBaseUrl,
    region
  };
}

function audioIdentity(audio) {
  return [audio.apiUrl ?? "", audio.originalPath ?? ""].join("|");
}

function inferAudioRegion(audio) {
  const value = [audio.label, audio.originalPath, audio.apiUrl]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (
    /\b(u\.?s\.?|american)\b/.test(value) ||
    value.includes("en_us") ||
    value.includes("hwd/ame") ||
    value.includes("/ame/")
  ) {
    return "us";
  }
  if (
    /\b(u\.?k\.?|british)\b/.test(value) ||
    value.includes("hwd/bre") ||
    value.includes("/bre/")
  ) {
    return "uk";
  }
  return undefined;
}

export function normalizeDictionaryEntryAudio(entryValue, pronunciationValues, resourceBaseUrl) {
  const entry = audioRecord(entryValue);
  const pronunciations = Array.isArray(pronunciationValues)
    ? pronunciationValues.map(audioRecord)
    : [];
  const candidates = [];
  const seen = new Set();

  const addAudio = (value, fallbackLabel, region) => {
    const audio = normalizeAudioRef(value, fallbackLabel, resourceBaseUrl, region);
    if (!audio) {
      return;
    }
    const key = audioIdentity(audio);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    candidates.push(audio);
  };

  const ukPronunciation = pronunciations.find(
    (pronunciation) => audioText(pronunciation.region)?.toLowerCase() === "uk"
  );
  const usPronunciation = pronunciations.find(
    (pronunciation) => audioText(pronunciation.region)?.toLowerCase() === "us"
  );

  addAudio(entry.audio_uk, "UK audio", "uk");
  addAudio(entry.audio_us, "US audio", "us");
  addAudio(ukPronunciation?.audio, "UK audio", "uk");
  addAudio(usPronunciation?.audio, "US audio", "us");

  pronunciations.forEach((pronunciation) => {
    const region = audioText(pronunciation.region)?.toLowerCase();
    addAudio(
      pronunciation.audio,
      region === "uk" || region === "us" ? `${region.toUpperCase()} audio` : "Pronunciation audio",
      region === "uk" || region === "us" ? region : undefined
    );
  });

  if (Array.isArray(entry.audio)) {
    entry.audio.forEach((audio, index) => addAudio(audio, `Audio ${index + 1}`));
  } else {
    const entryAudio = audioRecord(entry.audio);
    addAudio(entryAudio, "Audio");
    addAudio({ api_url: entryAudio.bre_url }, "UK audio", "uk");
    addAudio({ api_url: entryAudio.ame_url }, "US audio", "us");
  }

  const grouped = { uk: undefined, us: undefined, other: [] };
  for (const audio of candidates) {
    const region = audio.region ?? inferAudioRegion(audio);
    if (region === "uk" && !grouped.uk) {
      grouped.uk = { ...audio, label: audio.label ?? "UK audio", region: "uk" };
      continue;
    }
    if (region === "us" && !grouped.us) {
      grouped.us = { ...audio, label: audio.label ?? "US audio", region: "us" };
      continue;
    }
    grouped.other.push(audio);
  }
  return grouped;
}

export function resolveDictionaryAudioUrl(audio) {
  if (!audio || typeof audio !== "object") {
    return undefined;
  }
  const rawUrl = audioText(audio.apiUrl) ?? (
    /^https?:\/\//i.test(audioText(audio.originalPath) ?? "")
      ? audioText(audio.originalPath)
      : undefined
  );
  if (!rawUrl) {
    return undefined;
  }

  try {
    const baseUrl = audioText(audio.resourceBaseUrl);
    const parsed = baseUrl
      ? new URL(rawUrl, `${baseUrl.replace(/\/+$/, "")}/`)
      : new URL(rawUrl);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function createDictionaryAudioPlayer(options = {}) {
  const loadAudioData = options.loadAudioData ?? requestDictionaryAudioData;
  let audioContext = null;
  let activeSource = null;
  let requestGeneration = 0;

  function stop() {
    requestGeneration += 1;
    const source = activeSource;
    activeSource = null;
    if (!source) {
      return;
    }
    source.onended = null;
    try {
      source.stop();
    } catch {
      // A short clip can finish while another click is stopping it.
    }
    try {
      source.disconnect();
    } catch {
      // The source can already be disconnected after playback completes.
    }
  }

  function play(audioRef) {
    const url = resolveDictionaryAudioUrl(audioRef);
    const AudioContextConstructor = options.AudioContextConstructor ?? globalThis.AudioContext;
    if (!url || typeof AudioContextConstructor !== "function") {
      return Promise.reject(new Error("Dictionary audio is unavailable."));
    }

    stop();
    const generation = requestGeneration;
    try {
      if (!audioContext || audioContext.state === "closed") {
        audioContext = new AudioContextConstructor();
      }
      const context = audioContext;
      const resume = context.state === "running"
        ? Promise.resolve()
        : Promise.resolve(context.resume());
      return startDecodedAudio(url, context, generation, resume);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  async function startDecodedAudio(url, context, generation, resume) {
    try {
      const [audioData] = await Promise.all([loadAudioData(url), resume.then(() => null)]);
      if (generation !== requestGeneration) {
        return;
      }
      if (!(audioData instanceof ArrayBuffer) || audioData.byteLength === 0) {
        throw new Error("Dictionary audio returned invalid data.");
      }
      const decoded = await context.decodeAudioData(audioData);
      if (generation !== requestGeneration) {
        return;
      }

      const source = context.createBufferSource();
      source.buffer = decoded;
      source.connect(context.destination);
      source.onended = () => releaseSource(source);
      activeSource = source;
      try {
        source.start(0);
      } catch (error) {
        releaseSource(source);
        throw error;
      }
    } catch (error) {
      if (generation !== requestGeneration) {
        return;
      }
      throw error;
    }
  }

  function releaseSource(source) {
    if (activeSource === source) {
      activeSource = null;
    }
    source.onended = null;
    try {
      source.disconnect();
    } catch {
      // The audio graph can already be disconnected during page teardown.
    }
  }

  return Object.freeze({ play, stop });
}

async function requestDictionaryAudioData(url) {
  const response = await sendMessage({
    type: "OWH_FETCH_DICTIONARY_AUDIO",
    url
  });
  if (
    !response?.ok ||
    typeof response.base64 !== "string" ||
    !Number.isSafeInteger(response.byteLength) ||
    response.byteLength <= 0 ||
    response.byteLength > MAX_DICTIONARY_AUDIO_BYTES
  ) {
    throw new Error(
      typeof response?.error === "string" ? response.error : "Dictionary audio is unavailable."
    );
  }

  let binary;
  try {
    binary = globalThis.atob(response.base64);
  } catch {
    throw new Error("Dictionary audio returned invalid data.");
  }
  if (binary.length !== response.byteLength) {
    throw new Error("Dictionary audio returned invalid data.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}
