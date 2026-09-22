export const RUNTIME_DIAGNOSTIC_STORAGE_KEY: "owhRuntimeDiagnosticJournalV1";
export const RUNTIME_DIAGNOSTIC_EXPORT_KIND: "lumoralingo-runtime-diagnostics";

export interface RuntimeDiagnosticStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
}

export interface RuntimeDiagnosticEventInput {
  timestamp?: number;
  source?: "service-worker" | "content-script" | "options" | "history" | string;
  category?: string;
  event?: string;
  level?: "debug" | "info" | "warning" | "error" | string;
  context?: Record<string, unknown>;
}

export interface RuntimeDiagnosticEvent {
  sequence: number;
  timestamp: string;
  source: string;
  category: string;
  event: string;
  level: string;
  context: Record<string, unknown>;
}

export interface RuntimeDiagnosticStatus {
  available: boolean;
  enabled: boolean;
  buildMode: "dev" | "test" | "prod";
  buildId: string;
  extensionVersion: string;
  captureId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  eventCount: number;
  droppedEventCount: number;
  approximateBytes: number;
  maxEventCount: number;
  maxBytes: number;
  retentionHours: number;
}

export interface RuntimeDiagnosticBundle {
  schemaVersion: number;
  kind: string;
  exportedAt: string;
  privacy: Record<string, boolean>;
  build: {
    mode: string;
    id: string;
    extensionVersion: string;
  };
  capture: {
    id: string;
    createdAt: string;
    updatedAt: string;
    eventCount: number;
    recordingEnabled: boolean;
    droppedEventCount: number;
    maxEventCount: number;
    maxBytes: number;
    retentionHours: number;
  };
  configuration: Record<string, unknown>;
  events: RuntimeDiagnosticEvent[];
  liveSnapshots: Array<Record<string, unknown>>;
}

export type RuntimeDiagnosticExportResult =
  | {
      ok: true;
      status: "ready";
      fileName: string;
      bundle: RuntimeDiagnosticBundle;
    }
  | ({
      ok: false;
      status: "diagnostics-disabled-in-production";
    } & RuntimeDiagnosticStatus);

export interface RuntimeDiagnosticJournal {
  readonly available: boolean;
  readonly enabled: boolean;
  record(input: RuntimeDiagnosticEventInput): Promise<{ accepted: number; enabled: boolean }>;
  recordBatch(inputs: RuntimeDiagnosticEventInput[]): Promise<{ accepted: number; enabled: boolean }>;
  getStatus(): Promise<RuntimeDiagnosticStatus>;
  clear(): Promise<RuntimeDiagnosticStatus>;
  exportBundle(input?: {
    configuration?: Record<string, unknown>;
    liveSnapshots?: unknown[];
  }): Promise<RuntimeDiagnosticExportResult>;
  sanitizeLiveSnapshot(input: unknown): Record<string, unknown> | null;
  setRecordingEnabled(value: boolean): boolean;
}

export function createRuntimeDiagnosticJournal(options?: {
  storage?: RuntimeDiagnosticStorage;
  buildConfig?: Record<string, unknown>;
  extensionVersion?: string;
  eventLimit?: number;
  byteLimit?: number;
  retentionMs?: number;
  batchLimit?: number;
  now?: () => number;
  createId?: () => string;
  recordingEnabled?: boolean;
}): RuntimeDiagnosticJournal;

export function sanitizeRuntimeDiagnosticEvent(
  input: unknown,
  metadata?: { sequence?: number; timestamp?: number }
): RuntimeDiagnosticEvent | null;
export function sanitizeLiveSnapshot(input: unknown): Record<string, any> | null;
export function sanitizeConfigurationSummary(input: unknown): Record<string, unknown>;
export function diagnosticMessageCategory(messageType: unknown): string;
export function diagnosticResponseContext(response: unknown): Record<string, unknown>;
export function diagnosticLearningContext(details?: Record<string, unknown>): Record<string, unknown>;
export function runtimeDiagnosticSenderContext(sender: any, runtimeId: string): {
  pageKind: string;
  topFrame: boolean;
};
export function isAllowedDiagnosticContentSender(sender: any, runtimeId: string): boolean;
