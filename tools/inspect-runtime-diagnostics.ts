import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_KIND = "lumoralingo-runtime-diagnostics";
const REQUIRED_PRIVACY_FLAGS = [
  "redacted",
  "containsPageText",
  "containsUrls",
  "containsTitles",
  "containsCredentials",
  "containsAccountIdentity",
  "containsMediaIdentity"
] as const;
const FORBIDDEN_KEYS = new Set([
  "authToken",
  "authRefreshToken",
  "refreshToken",
  "accessToken",
  "apiKey",
  "authorization",
  "cookie",
  "password",
  "pageUrl",
  "sourceUrl",
  "backendBaseUrl",
  "lumoraBackendOrigin",
  "title",
  "word",
  "canonical",
  "contextSentence",
  "captionText",
  "sessionVersion",
  "userId",
  "accountId",
  "email",
  "videoId",
  "mediaId",
  "channelId"
]);
const SENSITIVE_VALUE_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:sk|key|token)-[A-Za-z0-9_-]{8,}/i,
  /https?:\/\/[^\s"']+/i
];

export interface RuntimeDiagnosticEventSummary {
  sequence: number;
  timestamp: string;
  category: string;
  event: string;
  level: string;
  statusCode?: string;
  reasonCode?: string;
}

export interface RuntimeDiagnosticInspection {
  build: string;
  mode: string;
  extensionVersion: string;
  exportedAt: string;
  captureId: string;
  recordingEnabled: boolean;
  eventCount: number;
  droppedEventCount: number;
  approximateLimit: string;
  categoryCounts: Record<string, number>;
  incidentMarkers: RuntimeDiagnosticEventSummary[];
  warningAndErrorTail: RuntimeDiagnosticEventSummary[];
  validationErrors: string[];
}

export function inspectRuntimeDiagnosticBundle(value: unknown): RuntimeDiagnosticInspection {
  const validationErrors = validateRuntimeDiagnosticBundle(value);
  const bundle = isRecord(value) ? value : {};
  const build = isRecord(bundle.build) ? bundle.build : {};
  const capture = isRecord(bundle.capture) ? bundle.capture : {};
  const events = Array.isArray(bundle.events) ? bundle.events.filter(isRecord) : [];
  const categoryCounts: Record<string, number> = {};
  const summarizedEvents = events.map(summarizeEvent);
  for (const event of summarizedEvents) {
    categoryCounts[event.category] = (categoryCounts[event.category] ?? 0) + 1;
  }
  return {
    build: String(build.id ?? "unknown"),
    mode: String(build.mode ?? "unknown"),
    extensionVersion: String(build.extensionVersion ?? "unknown"),
    exportedAt: String(bundle.exportedAt ?? "unknown"),
    captureId: String(capture.id ?? "unknown"),
    recordingEnabled: capture.recordingEnabled === true,
    eventCount: safeCount(capture.eventCount ?? events.length),
    droppedEventCount: safeCount(capture.droppedEventCount),
    approximateLimit: `${safeCount(capture.maxEventCount)} events / ${formatBytes(capture.maxBytes)} / ${Number(capture.retentionHours ?? 0)}h`,
    categoryCounts: Object.fromEntries(
      Object.entries(categoryCounts).sort(([left], [right]) => left.localeCompare(right))
    ),
    incidentMarkers: summarizedEvents.filter((event) => event.event === "user-incident-marker"),
    warningAndErrorTail: summarizedEvents
      .filter((event) => event.level === "warning" || event.level === "error")
      .slice(-30),
    validationErrors
  };
}

export function validateRuntimeDiagnosticBundle(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ["Bundle root must be an object."];
  }
  if (value.kind !== EXPECTED_KIND) {
    errors.push(`Unexpected bundle kind: ${String(value.kind ?? "missing")}`);
  }
  if (value.schemaVersion !== 1) {
    errors.push(`Unsupported schema version: ${String(value.schemaVersion ?? "missing")}`);
  }
  const privacy = isRecord(value.privacy) ? value.privacy : {};
  for (const key of REQUIRED_PRIVACY_FLAGS) {
    const expected = key === "redacted";
    if (privacy[key] !== expected) {
      errors.push(`Privacy flag ${key} must be ${String(expected)}.`);
    }
  }
  if (!Array.isArray(value.events)) {
    errors.push("Bundle events must be an array.");
  }
  if (!Array.isArray(value.liveSnapshots)) {
    errors.push("Bundle liveSnapshots must be an array.");
  }
  walkValues(value, "$", errors);
  return errors;
}

export function formatRuntimeDiagnosticInspection(inspection: RuntimeDiagnosticInspection): string {
  const lines = [
    "LumoraLingo runtime diagnostics",
    `Build: ${inspection.build} (${inspection.mode}, extension ${inspection.extensionVersion})`,
    `Exported: ${inspection.exportedAt}`,
    `Capture: ${inspection.captureId} · recording=${inspection.recordingEnabled}`,
    `Events: ${inspection.eventCount} retained · ${inspection.droppedEventCount} rotated · limit ${inspection.approximateLimit}`,
    `Categories: ${Object.entries(inspection.categoryCounts).map(([category, count]) => `${category}=${count}`).join(", ") || "none"}`,
    `Incident markers: ${inspection.incidentMarkers.length}`,
    ...formatEventSection("Incident marker tail", inspection.incidentMarkers.slice(-10)),
    ...formatEventSection("Warning/error tail", inspection.warningAndErrorTail),
    `Validation: ${inspection.validationErrors.length === 0 ? "passed" : `FAILED (${inspection.validationErrors.length})`}`
  ];
  if (inspection.validationErrors.length > 0) {
    lines.push(...inspection.validationErrors.map((error) => `  - ${error}`));
  }
  return lines.join("\n");
}

function summarizeEvent(value: Record<string, unknown>): RuntimeDiagnosticEventSummary {
  const context = isRecord(value.context) ? value.context : {};
  return {
    sequence: safeCount(value.sequence),
    timestamp: String(value.timestamp ?? "unknown"),
    category: String(value.category ?? "unknown"),
    event: String(value.event ?? "unknown"),
    level: String(value.level ?? "info"),
    ...(typeof context.statusCode === "string" ? { statusCode: context.statusCode } : {}),
    ...(typeof context.reasonCode === "string" ? { reasonCode: context.reasonCode } : {})
  };
}

function formatEventSection(title: string, events: RuntimeDiagnosticEventSummary[]): string[] {
  if (events.length === 0) {
    return [`${title}: none`];
  }
  return [
    `${title}:`,
    ...events.map((event) => {
      const outcome = [event.statusCode, event.reasonCode].filter(Boolean).join("/");
      return `  #${event.sequence} ${event.timestamp} ${event.level} ${event.category}.${event.event}${outcome ? ` (${outcome})` : ""}`;
    })
  ];
}

function walkValues(value: unknown, path: string, errors: string[]): void {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      walkValues(value[index], `${path}[${index}]`, errors);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, nested] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        errors.push(`Forbidden key at ${path}.${key}.`);
      }
      walkValues(nested, `${path}.${key}`, errors);
    }
    return;
  }
  if (typeof value !== "string") {
    return;
  }
  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    if (pattern.test(value)) {
      errors.push(`Potential sensitive value at ${path}.`);
      break;
    }
  }
}

function formatBytes(value: unknown): string {
  const bytes = Number(value ?? 0);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 KB";
  }
  if (bytes < 1_000_000) {
    return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  }
  return `${Math.round((bytes / 1_000_000) * 10) / 10} MB`;
}

function safeCount(value: unknown): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isMainModule(): boolean {
  return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error("Usage: pnpm diagnostics:inspect <path-to-lumoralingo-diagnostics.json>");
    process.exitCode = 2;
  } else {
    try {
      const bundle = JSON.parse(await readFile(resolve(inputPath), "utf8")) as unknown;
      const inspection = inspectRuntimeDiagnosticBundle(bundle);
      console.log(formatRuntimeDiagnosticInspection(inspection));
      if (inspection.validationErrors.length > 0) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
