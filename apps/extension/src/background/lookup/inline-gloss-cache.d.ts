export interface InlineGlossCacheResult {
  gloss: string;
  source: string;
  model?: string;
}

export interface InlineGlossCacheEntry {
  cachedAt: number;
  result: InlineGlossCacheResult;
}

export interface InlineGlossCacheWrite {
  cacheKey: string;
  cachedAt?: number;
  result: unknown;
}

export const INLINE_GLOSS_CACHE_STORAGE_KEY: "inlineGlossCacheV1";
export const INLINE_GLOSS_CACHE_MAX_ENTRIES: number;
export const INLINE_GLOSS_CACHE_TTL_MS: number;

export function createInlineGlossCacheService(): {
  readonly generation: number;
  clearAll(): Promise<{ ok: true }>;
  getMany(cacheKeys: Iterable<string>): Promise<Map<string, InlineGlossCacheEntry>>;
  writeMany(entries: InlineGlossCacheWrite[], expectedGeneration?: number): Promise<void>;
};

export function normalizeInlineGlossCacheResult(value: unknown): InlineGlossCacheResult | null;
