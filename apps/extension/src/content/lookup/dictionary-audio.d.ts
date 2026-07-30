export interface DictionaryAudioRef {
  apiUrl?: string;
  originalPath?: string;
  mediaType?: string;
  label?: string;
  resourceBaseUrl?: string;
  region?: "uk" | "us";
}

export interface DictionaryAudioGroups {
  uk?: DictionaryAudioRef;
  us?: DictionaryAudioRef;
  other: DictionaryAudioRef[];
}

export interface DictionaryAudioElement {
  pause(): void;
  play(): Promise<void> | void;
  addEventListener?(
    type: string,
    listener: () => void,
    options?: { once?: boolean }
  ): void;
}

export interface DictionaryAudioPlayer {
  play(audio: DictionaryAudioRef): Promise<void>;
  stop(): void;
}

export function normalizeDictionaryEntryAudio(
  entry: unknown,
  pronunciations: unknown,
  resourceBaseUrl?: string
): DictionaryAudioGroups;

export function resolveDictionaryAudioUrl(audio?: DictionaryAudioRef): string | undefined;

export function createDictionaryAudioPlayer(options?: {
  AudioConstructor?: new (src: string) => DictionaryAudioElement;
}): DictionaryAudioPlayer;
