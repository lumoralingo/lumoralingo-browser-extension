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

export interface DictionaryAudioBufferSource {
  buffer: unknown;
  onended: (() => void) | null;
  connect(destination: unknown): void;
  disconnect(): void;
  start(when?: number): void;
  stop(): void;
}

export interface DictionaryAudioContext {
  readonly destination: unknown;
  readonly state: string;
  resume(): Promise<void> | void;
  decodeAudioData(audioData: ArrayBuffer): Promise<unknown>;
  createBufferSource(): DictionaryAudioBufferSource;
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
  AudioContextConstructor?: new () => DictionaryAudioContext;
  loadAudioData?: (url: string) => Promise<ArrayBuffer> | ArrayBuffer;
}): DictionaryAudioPlayer;
