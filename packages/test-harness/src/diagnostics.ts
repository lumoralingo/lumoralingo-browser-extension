import type { Page } from "@playwright/test";

export interface Diagnostics {
  revision: string | null;
  caseId: string | null;
  expected: unknown[];
  actualHighlights: unknown[];
  correctness: {
    expected: number;
    actual: number;
    missing: unknown[];
    falsePositive: unknown[];
    wrongContainer: unknown[];
    duplicateWrap: unknown[];
  };
  timing: {
    wordbookFetchMs: number;
    vocabBuildMs: number;
    initialScanMs: number;
    wrapMs: number;
    totalMs: number;
  };
  workload: {
    textNodesVisited: number;
    charactersScanned: number;
    matches: number;
    domNodesInserted: number;
  };
  errors: unknown[];
}

export async function readDiagnostics(page: Page): Promise<Diagnostics> {
  const locator = page.locator("#__owh_diagnostics__");
  await locator.waitFor({ state: "attached", timeout: 5000 });
  await page.waitForFunction(() => {
    const node = document.getElementById("__owh_diagnostics__");
    if (!node?.textContent) {
      return false;
    }
    const diagnostics = JSON.parse(node.textContent);
    return diagnostics.revision || diagnostics.errors?.length;
  });

  const raw = await locator.textContent();
  if (!raw) {
    throw new Error("Diagnostics node is empty.");
  }
  return JSON.parse(raw) as Diagnostics;
}

export function assertCleanDiagnostics(diagnostics: Diagnostics): void {
  const correctness = diagnostics.correctness;
  const failures = [
    ...diagnostics.errors.map((error) => `error:${JSON.stringify(error)}`),
    ...correctness.missing.map((item) => `missing:${JSON.stringify(item)}`),
    ...correctness.falsePositive.map((item) => `falsePositive:${JSON.stringify(item)}`),
    ...correctness.wrongContainer.map((item) => `wrongContainer:${JSON.stringify(item)}`),
    ...correctness.duplicateWrap.map((item) => `duplicateWrap:${JSON.stringify(item)}`)
  ];

  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }
}
