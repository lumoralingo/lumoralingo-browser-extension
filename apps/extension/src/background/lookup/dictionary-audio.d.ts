export const MAX_DICTIONARY_AUDIO_BYTES: number;
export const DICTIONARY_AUDIO_TIMEOUT_MS: number;

export interface DictionaryAudioFetchResponse {
  readonly ok: boolean;
  readonly status: string;
  readonly error?: string;
  readonly base64?: string;
  readonly byteLength?: number;
  readonly mediaType?: string;
}

export function resolveDictionaryAudioRequestUrl(value: unknown): URL | undefined;

export function fetchDictionaryAudioPayload(
  value: unknown,
  options?: {
    fetchFn?: typeof fetch;
    maxBytes?: number;
    timeoutMs?: number;
  }
): Promise<DictionaryAudioFetchResponse>;
