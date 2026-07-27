export interface LookupStreamDiagnosticOptions {
  onEvent?: (
    event: string,
    context?: Record<string, unknown>,
    level?: "debug" | "info" | "warning" | "error" | string
  ) => void;
}

export function handleLookupStreamPort(
  port: any,
  lookupWord: (message: any, options: any) => Promise<any>,
  options?: LookupStreamDiagnosticOptions
): void;
