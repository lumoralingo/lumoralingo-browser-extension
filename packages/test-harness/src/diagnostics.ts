import type { Frame, Page } from "@playwright/test";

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
    mutationScanP95Ms: number;
    hoverLookupP95Ms: number;
    popupRenderP95Ms: number;
    totalMs: number;
  };
  workload: {
    textNodesVisited: number;
    charactersScanned: number;
    matches: number;
    domNodesInserted: number;
    mutationBatches: number;
  };
  errors: unknown[];
}

export async function readDiagnostics(page: Page | Frame): Promise<Diagnostics> {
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

export async function waitForCleanDiagnostics(page: Page | Frame, timeout = 5000): Promise<Diagnostics> {
  await page.waitForFunction(
    () => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      const diagnostics = JSON.parse(node.textContent);
      const correctness = diagnostics.correctness;
      return Boolean(
        diagnostics.revision &&
          diagnostics.errors.length === 0 &&
          correctness.missing.length === 0 &&
          correctness.falsePositive.length === 0 &&
          correctness.wrongContainer.length === 0 &&
          correctness.duplicateWrap.length === 0 &&
          correctness.expected === correctness.actual
      );
    },
    undefined,
    { timeout }
  );

  return readDiagnostics(page);
}

export async function waitForCleanDiagnosticsCount(page: Page | Frame, expectedCount: number, timeout = 5000): Promise<Diagnostics> {
  await page.waitForFunction(
    (count) => {
      const node = document.getElementById("__owh_diagnostics__");
      if (!node?.textContent) {
        return false;
      }
      const diagnostics = JSON.parse(node.textContent);
      const correctness = diagnostics.correctness;
      return Boolean(
        diagnostics.revision &&
          correctness.expected === count &&
          correctness.actual === count &&
          diagnostics.errors.length === 0 &&
          correctness.missing.length === 0 &&
          correctness.falsePositive.length === 0 &&
          correctness.wrongContainer.length === 0 &&
          correctness.duplicateWrap.length === 0
      );
    },
    expectedCount,
    { timeout }
  );

  return readDiagnostics(page);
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
