export interface LookupTimelineContext {
  [key: string]: unknown;
}

export interface LookupTimelineOptions {
  diagnostics: { youtubeCaptions: Record<string, unknown> };
  buildId?: string;
  extensionVersion?: string;
  contentScriptInstanceId?: string;
  eventLimit?: number;
  incidentEventLimit?: number;
  getContext?: () => LookupTimelineContext;
  onRecord?: (entry: Record<string, unknown>) => void;
  onIncident?: (incident: Record<string, unknown>) => void;
  writeDiagnostics?: () => void;
}

export interface LookupTimelineController {
  readonly state: {
    schemaVersion: number;
    buildId: string;
    extensionVersion: string;
    contentScriptInstanceId: string;
    lastSequence: number;
    events: Array<Record<string, unknown>>;
    lastLookupIncident: {
      reasonCode: string;
      frozenAtSequence: number;
      attemptId: string | null;
      operationId: string | null;
      requestId: string | null;
      events: Array<Record<string, unknown>>;
    } | null;
  };
  record(event: string, detail?: Record<string, unknown>): Record<string, unknown>;
  freezeIncident(reasonCode: string, identity?: Record<string, unknown>): void;
}

export function hashDiagnosticIdentity(value: unknown): string;
export function createLookupTimeline(options: LookupTimelineOptions): LookupTimelineController;
