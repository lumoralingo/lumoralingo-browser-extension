export interface YoutubeActivitySender {
  frameId?: number;
  url?: string;
  tab?: { url?: string };
}

export interface YoutubeActivityService {
  isAllowedSender(sender: YoutubeActivitySender): boolean;
  recordYoutubeActivity(
    message: unknown,
    sender: YoutubeActivitySender
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
}

export interface YoutubeActivityServiceOptions {
  getConfig(): Promise<{ youtubePlaybackTrackingEnabled?: boolean }>;
  lumoraSessionService: {
    readLumoraSession(): Promise<Record<string, unknown> | null>;
    withValidLumoraClient(): Promise<{
      ok: boolean;
      session: Record<string, unknown> | null;
      client: unknown;
    }>;
    runLumoraAuthenticated(
      session: Record<string, unknown>,
      operation: (session: Record<string, unknown>) => Promise<unknown>
    ): Promise<unknown>;
  };
  createClient(backendOrigin: string): {
    recordContentActivity(
      accessToken: string,
      input: { localDate: string; activeSecondsDelta: number }
    ): Promise<unknown>;
  };
  isSyntheticSenderUrl?: (url: URL) => boolean;
}

export function createYoutubeActivityService(
  options: YoutubeActivityServiceOptions
): YoutubeActivityService;

export function isAllowedYoutubeActivitySender(
  sender: YoutubeActivitySender,
  options?: { isSyntheticSenderUrl?: (url: URL) => boolean }
): boolean;
