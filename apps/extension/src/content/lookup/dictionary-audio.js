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
  let activeAudio = null;

  function stop() {
    const audio = activeAudio;
    activeAudio = null;
    if (!audio) {
      return;
    }
    try {
      audio.pause();
    } catch {
      // A short clip can finish while another click is stopping it.
    }
  }

  function play(audioRef) {
    const url = resolveDictionaryAudioUrl(audioRef);
    const AudioConstructor = options.AudioConstructor ?? globalThis.Audio;
    if (!url || typeof AudioConstructor !== "function") {
      return Promise.reject(new Error("Dictionary audio is unavailable."));
    }

    stop();
    let audio;
    try {
      audio = new AudioConstructor(url);
      activeAudio = audio;
      const release = () => {
        if (activeAudio === audio) {
          activeAudio = null;
        }
      };
      audio.addEventListener?.("ended", release, { once: true });
      audio.addEventListener?.("error", release, { once: true });
      return Promise.resolve(audio.play()).catch((error) => {
        release();
        throw error;
      });
    } catch (error) {
      if (activeAudio === audio) {
        activeAudio = null;
      }
      return Promise.reject(error);
    }
  }

  return Object.freeze({ play, stop });
}
