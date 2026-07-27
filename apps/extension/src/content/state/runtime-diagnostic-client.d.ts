export interface RuntimeDiagnosticClient {
  readonly available: boolean;
  readonly enabled: boolean;
  readonly pendingEventCount: number;
  record(category: string, event: string, context?: Record<string, unknown>, level?: string): void;
  recordLookupTimeline(entry: Record<string, unknown>): void;
  recordActivitySnapshot(snapshot: Record<string, unknown>, event?: string): void;
  recordConfiguration(configuration: Record<string, unknown>, changeSource?: string): void;
  recordError(category: string, phase: string, error: unknown): void;
  flush(): Promise<{ ok: boolean; accepted: number }>;
  installGlobalErrorBoundaries(windowObject?: any): () => void;
  setEnabled(value: boolean): boolean;
}

export function createRuntimeDiagnosticClient(options?: {
  buildConfig?: Record<string, unknown>;
  contentScriptInstanceId?: string;
  location?: { hostname?: string };
  topFrame?: boolean;
  sendMessage?: (message: unknown) => Promise<any> | any;
  flushDelayMs?: number;
  batchLimit?: number;
  queueLimit?: number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  now?: () => number;
  recordingEnabled?: boolean;
}): RuntimeDiagnosticClient;
