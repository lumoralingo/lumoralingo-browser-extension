import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extensionDistDir, extensionSourceDir, reportsDir, workspaceRoot } from "../packages/test-harness/src/paths.js";
import { buildExtension } from "./build-extension.js";
import {
  EXTENSION_VERSION,
  findProductionTestResidue,
  inspectProductionPackage,
  readPackagedProdDefaults,
  type ExtensionManifest,
  type PackageFile
} from "./package-extension.js";

const runtimeSourceDir = join(workspaceRoot, "apps/extension/runtime-src");
const securityReportPath = join(reportsDir, "security-audit.json");
const knownSecretPattern = /test-token|refresh-token|custom-provider-token|secret-token|secret-access-token|secret-refresh-token/;
const codePatterns = [
  { id: "eval", pattern: /\beval\s*\(/, reason: "eval is not allowed in MV3 extension code." },
  {
    id: "new-function",
    pattern: /\bnew\s+Function\s*\(/,
    reason: "new Function is remote-code-equivalent and not allowed."
  },
  {
    id: "remote-script",
    pattern: /<script[^>]+src=["']https?:\/\//i,
    reason: "remote script URLs are not allowed."
  },
  {
    id: "remote-import-scripts",
    pattern: /importScripts\s*\(\s*["']https?:\/\//i,
    reason: "remote importScripts URLs are not allowed."
  },
  {
    id: "remote-dynamic-import",
    pattern: /\bimport\s*\(\s*["']https?:\/\//i,
    reason: "remote dynamic imports are not allowed."
  }
] as const;

export interface SecurityScanFile {
  path: string;
  text: string;
  scanKnownSecrets: boolean;
}

export interface SecurityFinding {
  path: string;
  rule: string;
  reason: string;
}

export interface ArtifactTextFile {
  path: string;
  text: string;
}

export interface SecurityAuditReport {
  version: typeof EXTENSION_VERSION;
  status: "pass" | "fail";
  generatedAt: string;
  scannedRoots: string[];
  scannedFiles: {
    productionJavaScript: string[];
  };
  access: {
    staticContentScriptMatches: string[];
    requiredProviderHostPermissions: string[];
    optionalHostPermissions: string[];
  };
  versions: {
    workspace?: string;
    manifest?: string;
    runtime?: string;
    benchmark: string[];
  };
  productionTestResidue: {
    bridgeGlobalFiles: string[];
    fixtureMarkerFiles: string[];
    syntheticActivationFiles: string[];
  };
  validation: {
    runtimeSourceScanned: boolean;
    productionDistScanned: boolean;
    productionJavaScriptScanned: boolean;
    remoteCodePolicyPassed: boolean;
    knownTestTokensAbsent: boolean;
    artifactRedactionPassed: boolean;
    traceArtifactsAbsent: boolean;
    playwrightTraceDisabled: boolean;
    broadStaticContentScriptAccess: boolean;
    broadRequiredProviderHostPermissions: boolean;
    broadAccessDisclosed: boolean;
    productionTestBridgeAbsent: boolean;
  };
  findings: SecurityFinding[];
  redaction: {
    checkedRoots: string[];
    forbiddenTraceFiles: string[];
    binaryZipFilesSkipped: string[];
    failures: string[];
  };
  failures: string[];
}

export function scanSecurityFiles(files: readonly SecurityScanFile[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const file of files) {
    for (const { id, pattern, reason } of codePatterns) {
      if (pattern.test(file.text)) {
        findings.push({ path: normalizePath(file.path), rule: id, reason });
      }
    }
    if (file.scanKnownSecrets && knownSecretPattern.test(file.text)) {
      findings.push({
        path: normalizePath(file.path),
        rule: "known-test-token",
        reason: "Known test tokens or secrets must not be present in production/runtime code."
      });
    }
  }
  return findings;
}

export function findArtifactRedactionFailures(files: readonly ArtifactTextFile[]): string[] {
  const failures = new Set<string>();
  for (const file of files) {
    const path = normalizePath(file.path);
    if (knownSecretPattern.test(file.text)) {
      failures.add(`${path}: contains a known unredacted test token or secret.`);
    }
    if (!/(^|\/)backend-requests\.json$/i.test(path)) {
      continue;
    }
    try {
      inspectSensitiveJson(JSON.parse(file.text) as unknown, path, "$", failures);
    } catch {
      failures.add(`${path}: request artifact is not valid JSON and cannot be checked for redaction.`);
    }
  }
  return [...failures].sort();
}

export async function runSecurityAudit(): Promise<SecurityAuditReport> {
  await buildExtension("prod");

  const scanRootOptions = [
    { root: extensionSourceDir, scanKnownSecrets: false },
    { root: runtimeSourceDir, scanKnownSecrets: true },
    { root: extensionDistDir, scanKnownSecrets: true }
  ];
  const scannedRoots = scanRootOptions.map(({ root }) => relativePath(root));
  const scanFiles = (
    await Promise.all(
      scanRootOptions.map(async ({ root, scanKnownSecrets }) =>
        (await listFiles(root, /\.(?:js|mjs|ts|json|html|css)$/i)).map(async (file) => ({
          path: relativePath(file),
          text: await readFile(file, "utf8").catch(() => ""),
          scanKnownSecrets
        }))
      )
    )
  ).flat();
  const securityFiles = await Promise.all(scanFiles);
  const findings = scanSecurityFiles(securityFiles);

  const distFiles = await listFiles(extensionDistDir);
  const packageFiles: PackageFile[] = await Promise.all(
    distFiles.map(async (file) => ({
      path: relative(extensionDistDir, file).replaceAll("\\", "/"),
      text: await readFile(file, "utf8").catch(() => "")
    }))
  );
  const [manifest, buildConfig, prodDefaults, workspacePackage, readme, privacy, playwrightConfig] = await Promise.all([
    readJson<ExtensionManifest>(join(extensionDistDir, "manifest.json")),
    readFile(join(extensionDistDir, "build-config.js"), "utf8"),
    readPackagedProdDefaults(join(extensionDistDir, "extension-config.js")),
    readJson<{ version?: string }>(join(workspaceRoot, "package.json")),
    readFile(join(workspaceRoot, "README.md"), "utf8"),
    readFile(join(workspaceRoot, "PRIVACY.md"), "utf8"),
    readFile(join(workspaceRoot, "playwright.config.ts"), "utf8")
  ]);
  const packageInspection = inspectProductionPackage({
    manifest,
    buildConfig,
    files: packageFiles,
    prodDefaults,
    workspaceVersion: workspacePackage.version,
    readme,
    privacy
  });
  const productionTestResidue = findProductionTestResidue(
    packageFiles.filter((file) => /\.js$/i.test(file.path))
  );

  const redactionRoots = ["reports", "artifacts"];
  const artifactFiles: ArtifactTextFile[] = [];
  const forbiddenTraceFiles: string[] = [];
  const binaryZipFilesSkipped: string[] = [];
  for (const root of redactionRoots) {
    const absoluteRoot = join(workspaceRoot, root);
    if (!existsSync(absoluteRoot)) {
      continue;
    }
    for (const file of await listFiles(absoluteRoot)) {
      const path = relativePath(file);
      if (resolve(file) === resolve(securityReportPath)) {
        continue;
      }
      if (/(^|\/)trace\.zip$/i.test(path)) {
        forbiddenTraceFiles.push(path);
        continue;
      }
      if (/\.zip$/i.test(path)) {
        binaryZipFilesSkipped.push(path);
        continue;
      }
      artifactFiles.push({
        path,
        text: await readFile(file, "utf8").catch(() => "")
      });
    }
  }
  const redactionFailures = [
    ...findArtifactRedactionFailures(artifactFiles),
    ...forbiddenTraceFiles.map(
      (path) => `${path}: Playwright trace archives are forbidden because captured authorization headers cannot be reliably redacted.`
    )
  ].sort();
  const productionJavaScriptFiles = packageFiles
    .filter((file) => /\.js$/i.test(file.path))
    .map((file) => `apps/extension/dist/${file.path}`)
    .sort();
  const scannedProductionFiles = new Set(
    securityFiles
      .filter((file) => file.path.startsWith("apps/extension/dist/") && file.path.endsWith(".js"))
      .map((file) => file.path)
  );
  const remoteCodePolicyPassed = findings.every((finding) => finding.rule === "known-test-token");
  const knownTestTokensAbsent = findings.every((finding) => finding.rule !== "known-test-token");
  const productionTestBridgeAbsent =
    packageInspection.validation.testBridgeFileAbsent &&
    packageInspection.validation.testBridgeManifestEntryAbsent &&
    packageInspection.validation.fixtureSourceAbsent &&
    packageInspection.validation.fixtureMarkerAbsent &&
    packageInspection.validation.testBridgeGlobalAbsent &&
    packageInspection.validation.syntheticActivationBranchAbsent;
  const validation = {
    runtimeSourceScanned: securityFiles.some((file) => file.path.startsWith("apps/extension/runtime-src/") && file.path.endsWith(".ts")),
    productionDistScanned: securityFiles.some((file) => file.path.startsWith("apps/extension/dist/")),
    productionJavaScriptScanned:
      productionJavaScriptFiles.length > 0 &&
      productionJavaScriptFiles.every((file) => scannedProductionFiles.has(file)),
    remoteCodePolicyPassed,
    knownTestTokensAbsent,
    artifactRedactionPassed: redactionFailures.length === 0,
    traceArtifactsAbsent: forbiddenTraceFiles.length === 0,
    playwrightTraceDisabled: /\btrace\s*:\s*["']off["']/.test(playwrightConfig),
    broadStaticContentScriptAccess: packageInspection.validation.broadStaticContentScriptAccess,
    broadRequiredProviderHostPermissions: packageInspection.validation.broadRequiredProviderHostPermissions,
    broadAccessDisclosed: packageInspection.validation.broadAccessDisclosed,
    productionTestBridgeAbsent
  };

  const failures = [
    ...findings.map((finding) => `${finding.path}: ${finding.reason}`),
    ...packageInspection.errors.map((error) => `production package: ${error}`),
    ...redactionFailures
  ];
  if (!validation.runtimeSourceScanned) {
    failures.push("apps/extension/runtime-src: no TypeScript runtime source was scanned.");
  }
  if (!validation.productionDistScanned) {
    failures.push("apps/extension/dist: no production output was scanned.");
  }
  if (!validation.productionJavaScriptScanned) {
    failures.push("apps/extension/dist: not every production JavaScript file was scanned.");
  }
  if (!validation.playwrightTraceDisabled) {
    failures.push("playwright.config.ts: Playwright trace must remain off to avoid retaining authorization headers.");
  }

  const report: SecurityAuditReport = {
    version: EXTENSION_VERSION,
    status: failures.length === 0 ? "pass" : "fail",
    generatedAt: new Date().toISOString(),
    scannedRoots,
    scannedFiles: {
      productionJavaScript: productionJavaScriptFiles
    },
    access: packageInspection.access,
    versions: packageInspection.versions,
    productionTestResidue,
    validation,
    findings,
    redaction: {
      checkedRoots: redactionRoots,
      forbiddenTraceFiles: forbiddenTraceFiles.sort(),
      binaryZipFilesSkipped: binaryZipFilesSkipped.sort(),
      failures: redactionFailures
    },
    failures
  };

  await mkdir(reportsDir, { recursive: true });
  await writeFile(securityReportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  if (report.status === "fail") {
    throw new Error(`Security audit failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  }

  console.log(`Security audit passed. Report: ${relativePath(securityReportPath)}`);
  return report;
}

function inspectSensitiveJson(value: unknown, filePath: string, jsonPath: string, failures: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => inspectSensitiveJson(item, filePath, `${jsonPath}[${index}]`, failures));
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }
  for (const [key, nestedValue] of Object.entries(value)) {
    const normalizedKey = key.toLocaleLowerCase("en-US");
    const nestedPath = `${jsonPath}.${key}`;
    const sensitive =
      ["authorization", "x-api-key", "api-key"].includes(normalizedKey) ||
      normalizedKey.includes("token") ||
      normalizedKey.includes("password") ||
      normalizedKey.includes("secret");
    if (sensitive && nestedValue !== undefined && nestedValue !== null && nestedValue !== "[redacted]") {
      failures.add(`${filePath}: sensitive request field ${nestedPath} is not redacted.`);
      continue;
    }
    inspectSensitiveJson(nestedValue, filePath, nestedPath, failures);
  }
}

async function listFiles(root: string, include?: RegExp): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolutePath = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolutePath, include)));
    } else if (entry.isFile() && (!include || include.test(entry.name))) {
      files.push(absolutePath);
    }
  }
  return files;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

function relativePath(path: string): string {
  return relative(workspaceRoot, path).replaceAll("\\", "/");
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function isMainModule(): boolean {
  return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  await runSecurityAudit();
}
