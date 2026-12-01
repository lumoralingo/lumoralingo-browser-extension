export function sendMessage(message: unknown): Promise<unknown>;
export function lookupTokensEqual(left: unknown, right: unknown): boolean;
export function targetTokensEqual(left: unknown, right: unknown): boolean;

export interface LookupPort {
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage(message: unknown): void;
  disconnect(): void;
}

export function createLookupTransport(options: {
  cancelScheduledContextProgress: (...args: unknown[]) => void;
  connectLookup?: () => LookupPort;
  diagnostics: { youtubeCaptions: { counters: { staleLookupMessagesDropped: number } } };
  getLatestPopupRequestId: () => number;
  interactionHandleIsCurrent: (...args: unknown[]) => boolean;
  onTransportEvent?: (event: string, detail: Record<string, unknown>) => void;
  writeDiagnostics: () => void;
}): {
  readonly activeIdentity: unknown;
  cancelActiveLookup(reason?: string): void;
  dropStaleLookupMessage(): void;
  lookupEnvelopeIsCurrent(envelope: unknown, expected: unknown, freshness?: unknown): boolean;
  lookupMessage(
    message: unknown,
    identity: unknown,
    freshness: unknown,
    onProgress?: (update: unknown) => void
  ): Promise<unknown>;
  startLookup(
    message: unknown,
    identity: { transportRequestId: string; lookupToken: unknown },
    freshness: unknown,
    onProgress?: (update: unknown) => void
  ): {
    readonly requestId: string;
    readonly started: boolean;
    readonly response: Promise<any>;
    cancel(reason?: string): void;
  };
};
