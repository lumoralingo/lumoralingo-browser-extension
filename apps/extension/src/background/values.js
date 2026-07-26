export function arrayOfStrings(value) {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
}

export function uniqueStrings(value) {
  return Array.from(new Set(value));
}

export function hashString(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16);
}

export function trimTrailingSlash(value) {
  return String(value).replace(/\/$/, "");
}

export async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}
