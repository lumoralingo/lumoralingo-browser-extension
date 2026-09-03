export interface RuntimeDiagnosticPanel {
  readonly available: boolean;
  readonly enabled: boolean;
  setEnabled(value: boolean): boolean;
  refreshLocale(): void;
  refreshStatus(): Promise<void>;
  dispose(): void;
}

export function createRuntimeDiagnosticPanel(options?: {
  buildMode?: "dev" | "test" | "prod";
  topFrame?: boolean;
  document?: any;
  window?: any;
  MutationObserver?: any;
  sendMessage?: (message: unknown) => Promise<any> | any;
}): RuntimeDiagnosticPanel;
