export interface LookupInput {
  word: string;
  lang: string;
  context?: string;
  signal?: AbortSignal;
}

export interface NormalizedDefinition {
  pos?: string;
  meaning: string;
  translation?: string;
}

export interface NormalizedLookupResult {
  word: string;
  phonetic?: string;
  definitions: NormalizedDefinition[];
  examples?: string[];
  source: string;
}

export interface DictionaryProvider {
  id: string;
  displayName: string;
  requiresAuth: boolean;
  lookup(input: LookupInput): Promise<NormalizedLookupResult>;
}

export interface HttpProviderConfig {
  id: string;
  displayName: string;
  baseUrl: string;
  requiresAuth?: boolean;
  auth?: {
    type: "bearer";
    token?: string;
  };
  lookup: {
    method?: "GET" | "POST";
    path: string;
    timeoutMs?: number;
    body?: JsonTemplate;
    responseMapping?: {
      word?: string;
      phonetic?: string;
      definitions?: string;
      examples?: string;
      source?: string;
    };
  };
}

export type JsonTemplate =
  | string
  | number
  | boolean
  | null
  | JsonTemplate[]
  | { [key: string]: JsonTemplate };

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

export function createHttpDictionaryProvider(
  config: HttpProviderConfig,
  fetchImpl: typeof fetch = fetch
): DictionaryProvider {
  return {
    id: config.id,
    displayName: config.displayName,
    requiresAuth: Boolean(config.requiresAuth ?? config.auth),
    async lookup(input) {
      const url = new URL(config.lookup.path, ensureTrailingSlash(config.baseUrl));
      const method = config.lookup.method ?? "POST";
      const headers = new Headers();
      let body: string | undefined;

      if (config.auth?.type === "bearer" && config.auth.token) {
        headers.set("authorization", `Bearer ${config.auth.token}`);
      }

      if (method === "GET") {
        url.searchParams.set("word", input.word);
        url.searchParams.set("lang", input.lang);
        if (input.context) {
          url.searchParams.set("context", input.context);
        }
      } else {
        headers.set("content-type", "application/json");
        body = JSON.stringify(renderTemplate(config.lookup.body ?? defaultLookupBody(), input));
      }

      const controller = new AbortController();
      const timeout = config.lookup.timeoutMs
        ? setTimeout(() => controller.abort(new Error("Provider lookup timed out.")), config.lookup.timeoutMs)
        : null;
      const abortInput = () => controller.abort(input.signal?.reason);
      input.signal?.addEventListener("abort", abortInput, { once: true });

      try {
        const response = await fetchImpl(url, {
          method,
          headers,
          body,
          signal: config.lookup.timeoutMs || input.signal ? controller.signal : undefined
        });
        const responseBody = await readResponseBody(response);
        if (!response.ok) {
          throw new ProviderHttpError(readErrorMessage(responseBody, response.statusText), response.status);
        }
        return normalizeLookupResult(responseBody, config, input.word);
      } finally {
        if (timeout) {
          clearTimeout(timeout);
        }
        input.signal?.removeEventListener("abort", abortInput);
      }
    }
  };
}

function normalizeLookupResult(body: unknown, config: HttpProviderConfig, fallbackWord: string): NormalizedLookupResult {
  const mapping = config.lookup.responseMapping ?? {};
  const word = String(readMappedValue(body, mapping.word, "word") ?? fallbackWord);
  const definitionsValue = readMappedValue(body, mapping.definitions, "definitions");
  const definitions = Array.isArray(definitionsValue)
    ? definitionsValue.map(normalizeDefinition).filter((definition): definition is NormalizedDefinition => Boolean(definition))
    : [];

  return {
    word,
    phonetic: optionalString(readMappedValue(body, mapping.phonetic, "phonetic")),
    definitions,
    examples: stringArray(readMappedValue(body, mapping.examples, "examples")),
    source: String(readMappedValue(body, mapping.source, "source") ?? config.id)
  };
}

function normalizeDefinition(value: unknown): NormalizedDefinition | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const meaning = optionalString(record.meaning);
  if (!meaning) {
    return null;
  }
  return {
    pos: optionalString(record.pos),
    meaning,
    translation: optionalString(record.translation)
  };
}

function renderTemplate(template: JsonTemplate, input: LookupInput): unknown {
  if (typeof template === "string") {
    return template
      .replaceAll("$word", input.word)
      .replaceAll("$lang", input.lang)
      .replaceAll("$context", input.context ?? "");
  }
  if (Array.isArray(template)) {
    return template.map((item) => renderTemplate(item, input));
  }
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, renderTemplate(value, input)]));
  }
  return template;
}

function readMappedValue(body: unknown, mappingPath: string | undefined, fallbackKey: string): unknown {
  if (mappingPath) {
    return readJsonPath(body, mappingPath);
  }
  return body && typeof body === "object" ? (body as Record<string, unknown>)[fallbackKey] : undefined;
}

function readJsonPath(value: unknown, path: string): unknown {
  if (!path.startsWith("$.")) {
    throw new Error(`Only simple $.field.path mappings are supported: ${path}`);
  }
  return path
    .slice(2)
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((current, key) => {
      if (!current || typeof current !== "object") {
        return undefined;
      }
      return (current as Record<string, unknown>)[key];
    }, value);
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function readErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    return optionalString(record.message) ?? optionalString(record.error) ?? fallback;
  }
  return optionalString(body) ?? fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => optionalString(item)).filter((item): item is string => Boolean(item)) : [];
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function defaultLookupBody(): JsonTemplate {
  return {
    word: "$word",
    lang: "$lang",
    context: "$context"
  };
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}
