import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, rm, writeFile, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildExtension } from "./build-extension.js";
import { extensionDistDir, workspaceRoot } from "../packages/test-harness/src/paths.js";

const artifactsDir = join(workspaceRoot, "artifacts");
const packageManifestPath = join(artifactsDir, "extension-package-manifest.json");
const packageBaseName = "lumoralingo-learn-languages-in-context";
const previousPackageZipPattern = new RegExp(`^(?:${packageBaseName}|lumoralingo-word-highlighter)-.*\\.zip$`, "i");
export const PROD_CONTENT_SCRIPT_FILES = [
  "build-config.js",
  "core-highlighter.js",
  "text-source-runtime.js",
  "content-script.js"
] as const;
export const TEST_BRIDGE_FILE = "text-source-test-bridge.js";
export const TEST_BRIDGE_GLOBAL = "__OWH_TEXT_SOURCE_TEST_BRIDGE__";
export const YOUTUBE_FIXTURE_MARKER = "data-owh-youtube-test-fixture";
export const SYNTHETIC_ACTIVATION_MARKER = "synthetic-test";
export const EXTENSION_VERSION = "1.1.0";
const RUNTIME_FILE = "text-source-runtime.js";
const RUNTIME_GLOBAL = "__OWH_TEXT_SOURCE_RUNTIME__";
const broadHostPatterns = new Set(["<all_urls>", "*://*/*", "http://*/*", "https://*/*"]);
const knownTestSecretPattern = /test-token|refresh-token|custom-provider-token|secret-token/;
let crcTable: Uint32Array | null = null;

export interface ExtensionManifest {
  name?: string;
  version?: string;
  manifest_version?: number;
  permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
  content_scripts?: Array<{
    matches?: string[];
    js?: string[];
  }>;
}

export interface PackageFile {
  path: string;
  text: string;
}

export interface PackagedProdDefaults {
  enableAllSites: boolean;
  youtubeCaptionsEnabled: boolean;
  youtubePlaybackTrackingEnabled: boolean;
}

export interface ProductionPackageValidation {
  prodBuildMode: boolean;
  diagnosticsDefaultOff: boolean;
  localhostDefaultOff: boolean;
  noDefaultAccessToken: boolean;
  runtimeBundlePresent: boolean;
  runtimeGlobalPresent: boolean;
  manifestContentScriptOrderExact: boolean;
  staticContentScriptMatchesExact: boolean;
  testBridgeFileAbsent: boolean;
  testBridgeManifestEntryAbsent: boolean;
  fixtureSourceAbsent: boolean;
  fixtureMarkerAbsent: boolean;
  testBridgeGlobalAbsent: boolean;
  syntheticActivationBranchAbsent: boolean;
  enableAllSitesDefaultOn: boolean;
  youtubeCaptionsDefaultOn: boolean;
  youtubePlaybackTrackingDefaultOn: boolean;
  broadStaticContentScriptAccess: boolean;
  broadRequiredProviderHostPermissions: boolean;
  broadAccessDisclosed: boolean;
  optionalProviderHostPermissionsDeclared: boolean;
  knownTestSecretsAbsent: boolean;
  manifestVersionCurrent: boolean;
  runtimeVersionMatchesManifest: boolean;
  workspaceVersionMatchesManifest: boolean;
  benchmarkReportVersionMatchesManifest: boolean;
  productionJavaScriptScanned: boolean;
}

export interface ProductionPackageInspection {
  validation: ProductionPackageValidation;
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
  errors: string[];
}

export interface ProductionPackageInput {
  manifest: ExtensionManifest;
  buildConfig: string;
  files: PackageFile[];
  prodDefaults?: PackagedProdDefaults;
  workspaceVersion?: string;
  benchmarkExtensionVersions?: string[];
  requireBenchmarkVersionEvidence?: boolean;
  readme: string;
  privacy: string;
}

export interface ProductionTestResidue {
  bridgeGlobalFiles: string[];
  fixtureMarkerFiles: string[];
  syntheticActivationFiles: string[];
}

export function inspectProductionPackage(input: ProductionPackageInput): ProductionPackageInspection {
  const {
    manifest,
    buildConfig,
    prodDefaults,
    workspaceVersion,
    benchmarkExtensionVersions = [],
    requireBenchmarkVersionEvidence = false,
    readme,
    privacy
  } = input;
  const files = input.files.map((file) => ({ ...file, path: normalizePath(file.path) }));
  const fileByPath = new Map(files.map((file) => [file.path, file]));
  const contentScripts = manifest.content_scripts ?? [];
  const manifestScriptEntries = contentScripts.flatMap((entry) => entry.js ?? []);
  const staticContentScriptMatches = contentScripts.flatMap((entry) => entry.matches ?? []);
  const requiredProviderHostPermissions = manifest.host_permissions ?? [];
  const optionalHostPermissions = manifest.optional_host_permissions ?? [];
  const runtimeText = fileByPath.get(RUNTIME_FILE)?.text ?? "";
  const allPackageText = files.map((file) => file.text).join("\n");
  const javaScriptFiles = files.filter((file) => /\.js$/i.test(file.path));
  const testResidue = findProductionTestResidue(javaScriptFiles);
  const runtimeVersion = readRuntimeVersion(runtimeText);
  const bridgeFiles = files.filter((file) => /(^|\/)text-source-test-bridge(?:\.[^/]*)?$/i.test(file.path));
  const fixtureSources = files.filter(
    (file) => /(^|\/)tests?\/fixtures?\//i.test(file.path) || /youtube-test-bridge-entry\.ts$/i.test(file.path)
  );
  const broadStaticContentScriptAccess = staticContentScriptMatches.some(isBroadHostPattern);
  const broadRequiredProviderHostPermissions = requiredProviderHostPermissions.some(isBroadHostPattern);

  const validation: ProductionPackageValidation = {
    prodBuildMode: buildConfig.includes('"mode": "prod"'),
    diagnosticsDefaultOff:
      !buildConfig.includes("diagnosticsEnabledDefault: true") &&
      buildConfig.includes('"diagnosticsEnabledDefault": false'),
    localhostDefaultOff:
      !buildConfig.includes("enableLocalhostByDefaultDefault: true") &&
      buildConfig.includes('"enableLocalhostByDefaultDefault": false'),
    noDefaultAccessToken: buildConfig.includes('"authTokenDefault": ""'),
    runtimeBundlePresent: fileByPath.has(RUNTIME_FILE),
    runtimeGlobalPresent: new RegExp(`globalThis\\.${RUNTIME_GLOBAL}\\s*=`).test(runtimeText),
    manifestContentScriptOrderExact:
      contentScripts.length === 1 && arraysEqual(contentScripts[0]?.js ?? [], PROD_CONTENT_SCRIPT_FILES),
    staticContentScriptMatchesExact:
      contentScripts.length === 1 &&
      arraysEqual(contentScripts[0]?.matches ?? [], ["http://*/*", "https://*/*"]),
    testBridgeFileAbsent: bridgeFiles.length === 0,
    testBridgeManifestEntryAbsent: !manifestScriptEntries.some((entry) =>
      /(^|\/)text-source-test-bridge(?:\.[^/]*)?$/i.test(normalizePath(entry))
    ),
    fixtureSourceAbsent: fixtureSources.length === 0,
    fixtureMarkerAbsent:
      !allPackageText.includes(YOUTUBE_FIXTURE_MARKER) && testResidue.fixtureMarkerFiles.length === 0,
    testBridgeGlobalAbsent:
      !allPackageText.includes(TEST_BRIDGE_GLOBAL) && testResidue.bridgeGlobalFiles.length === 0,
    syntheticActivationBranchAbsent: testResidue.syntheticActivationFiles.length === 0,
    enableAllSitesDefaultOn: prodDefaults?.enableAllSites === true,
    youtubeCaptionsDefaultOn: prodDefaults?.youtubeCaptionsEnabled === true,
    youtubePlaybackTrackingDefaultOn:
      prodDefaults?.youtubePlaybackTrackingEnabled === true,
    broadStaticContentScriptAccess,
    broadRequiredProviderHostPermissions,
    broadAccessDisclosed:
      documentDisclosesBroadStaticAccess(readme) && documentDisclosesBroadStaticAccess(privacy),
    optionalProviderHostPermissionsDeclared:
      optionalHostPermissions.includes("http://*/*") && optionalHostPermissions.includes("https://*/*"),
    knownTestSecretsAbsent: !knownTestSecretPattern.test(allPackageText),
    manifestVersionCurrent: manifest.version === EXTENSION_VERSION,
    runtimeVersionMatchesManifest: runtimeVersion !== undefined && runtimeVersion === manifest.version,
    workspaceVersionMatchesManifest:
      workspaceVersion !== undefined && workspaceVersion === manifest.version,
    benchmarkReportVersionMatchesManifest:
      !requireBenchmarkVersionEvidence ||
      (benchmarkExtensionVersions.length > 0 &&
        benchmarkExtensionVersions.every((version) => version === manifest.version)),
    productionJavaScriptScanned: javaScriptFiles.length > 0
  };

  const errors: string[] = [];
  if (manifest.manifest_version !== 3) {
    errors.push("manifest_version must be 3.");
  }
  if (!manifest.version) {
    errors.push("manifest.version is required.");
  }
  if (!validation.prodBuildMode) {
    errors.push("build-config.js must be generated in prod mode.");
  }
  if (!validation.diagnosticsDefaultOff) {
    errors.push("prod build must default diagnostics off.");
  }
  if (!validation.localhostDefaultOff) {
    errors.push("prod build must default localhost auto-enable off.");
  }
  if (!validation.noDefaultAccessToken) {
    errors.push("prod build must not include a default access token.");
  }
  if (!validation.runtimeBundlePresent) {
    errors.push(`${RUNTIME_FILE} must exist in the production package.`);
  }
  if (!validation.runtimeGlobalPresent) {
    errors.push(`${RUNTIME_FILE} must publish globalThis.${RUNTIME_GLOBAL}.`);
  }
  if (!validation.manifestContentScriptOrderExact) {
    errors.push(`manifest content script order must be exactly: ${PROD_CONTENT_SCRIPT_FILES.join(", ")}.`);
  }
  if (!validation.staticContentScriptMatchesExact) {
    errors.push("manifest content_scripts.matches must explicitly contain all HTTP and HTTPS pages in that order.");
  }
  if (!validation.testBridgeFileAbsent) {
    errors.push(`production package contains test bridge file(s): ${bridgeFiles.map((file) => file.path).join(", ")}`);
  }
  if (!validation.testBridgeManifestEntryAbsent) {
    errors.push("production manifest must not load the text source test bridge.");
  }
  if (!validation.fixtureSourceAbsent) {
    errors.push(`production package contains fixture source(s): ${fixtureSources.map((file) => file.path).join(", ")}`);
  }
  if (!validation.fixtureMarkerAbsent) {
    errors.push(
      `production package contains the test fixture marker ${YOUTUBE_FIXTURE_MARKER}${formatFileSuffix(testResidue.fixtureMarkerFiles)}.`
    );
  }
  if (!validation.testBridgeGlobalAbsent) {
    errors.push(
      `production package contains the test bridge global ${TEST_BRIDGE_GLOBAL}${formatFileSuffix(testResidue.bridgeGlobalFiles)}.`
    );
  }
  if (!validation.syntheticActivationBranchAbsent) {
    errors.push(
      `production JavaScript contains synthetic activation code in: ${testResidue.syntheticActivationFiles.join(", ")}.`
    );
  }
  if (!validation.enableAllSitesDefaultOn) {
    errors.push("production extension config must enable all-sites highlighting on new installs.");
  }
  if (!validation.youtubeCaptionsDefaultOn) {
    errors.push("production extension config must enable YouTube caption highlighting on new installs.");
  }
  if (!validation.youtubePlaybackTrackingDefaultOn) {
    errors.push("production extension config must default YouTube playback tracking on.");
  }
  if (!validation.broadStaticContentScriptAccess) {
    errors.push("production access report must account for broad static content script access.");
  }
  if (validation.broadRequiredProviderHostPermissions) {
    errors.push("broad HTTP(S) provider host permissions must not be required.");
  }
  if (!validation.broadAccessDisclosed) {
    errors.push("README.md and PRIVACY.md must disclose broad static HTTP(S) content script access and non-revoking feature switches.");
  }
  if (!validation.optionalProviderHostPermissionsDeclared) {
    errors.push("optional host permissions should include HTTP(S) origins for user-configured providers.");
  }
  if (!validation.knownTestSecretsAbsent) {
    errors.push("production package contains a known test secret string.");
  }
  if (!validation.manifestVersionCurrent) {
    errors.push(`production manifest version must be ${EXTENSION_VERSION}.`);
  }
  if (!validation.runtimeVersionMatchesManifest) {
    errors.push(
      `text source runtime version ${runtimeVersion ?? "<missing>"} must match manifest version ${manifest.version ?? "<missing>"}.`
    );
  }
  if (!validation.workspaceVersionMatchesManifest) {
    errors.push(
      `workspace version ${workspaceVersion ?? "<missing>"} must match manifest version ${manifest.version ?? "<missing>"}.`
    );
  }
  if (!validation.benchmarkReportVersionMatchesManifest) {
    const reported = benchmarkExtensionVersions.length > 0
      ? [...new Set(benchmarkExtensionVersions)].join(", ")
      : "<missing>";
    errors.push(
      `benchmark report extension version(s) ${reported} must match manifest version ${manifest.version ?? "<missing>"}.`
    );
  }
  if (!validation.productionJavaScriptScanned) {
    errors.push("production package contains no JavaScript files to scan.");
  }
  for (const file of files) {
    if (/(^|\/)reports(\/|$)|(^|\/)test-results(\/|$)|(^|\/)node_modules(\/|$)/.test(file.path)) {
      errors.push(`unexpected generated dependency/report file in package: ${file.path}`);
    }
  }

  return {
    validation,
    access: {
      staticContentScriptMatches,
      requiredProviderHostPermissions: [...requiredProviderHostPermissions],
      optionalHostPermissions: [...optionalHostPermissions]
    },
    versions: {
      workspace: workspaceVersion,
      manifest: manifest.version,
      runtime: runtimeVersion,
      benchmark: [...new Set(benchmarkExtensionVersions)].sort()
    },
    errors
  };
}

export function findProductionTestResidue(files: readonly PackageFile[]): ProductionTestResidue {
  const bridgeGlobalFiles: string[] = [];
  const fixtureMarkerFiles: string[] = [];
  const syntheticActivationFiles: string[] = [];
  for (const file of files) {
    const path = normalizePath(file.path);
    if (containsDedicatedToken(file.text, TEST_BRIDGE_GLOBAL)) {
      bridgeGlobalFiles.push(path);
    }
    if (containsDedicatedToken(file.text, YOUTUBE_FIXTURE_MARKER)) {
      fixtureMarkerFiles.push(path);
    }
    if (containsDedicatedToken(file.text, SYNTHETIC_ACTIVATION_MARKER)) {
      syntheticActivationFiles.push(path);
    }
  }
  return {
    bridgeGlobalFiles: bridgeGlobalFiles.sort(),
    fixtureMarkerFiles: fixtureMarkerFiles.sort(),
    syntheticActivationFiles: syntheticActivationFiles.sort()
  };
}

export function containsDedicatedToken(text: string, token: string): boolean {
  const decoded = text
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  if (decoded.includes(token)) {
    return true;
  }
  const withoutComments = stripJavaScriptComments(decoded);
  const withoutStringJoinSyntax = withoutComments.replace(/[\s"'`+$\{\}\\()\[\],.;:?]/g, "");
  return withoutStringJoinSyntax.includes(token);
}

export function readRuntimeVersion(runtimeText: string): string | undefined {
  return /\bTEXT_SOURCE_RUNTIME_VERSION\s*=\s*["']([^"']+)["']/.exec(runtimeText)?.[1];
}

export function documentDisclosesBroadStaticAccess(text: string): boolean {
  const normalized = text.toLocaleLowerCase("en-US");
  const explainsNonRevocation =
    normalized.includes("do not revoke") ||
    normalized.includes("does not revoke") ||
    normalized.includes("do not remove") ||
    normalized.includes("does not remove");
  return (
    normalized.includes("content_scripts.matches") &&
    normalized.includes("http://*/*") &&
    normalized.includes("https://*/*") &&
    normalized.includes("static") &&
    explainsNonRevocation
  );
}

export function isBroadHostPattern(pattern: string): boolean {
  return broadHostPatterns.has(pattern);
}

export async function readPackagedProdDefaults(path: string): Promise<PackagedProdDefaults | undefined> {
  try {
    const moduleUrl = pathToFileURL(path);
    moduleUrl.searchParams.set("package-audit", `${process.pid}-${Date.now()}`);
    const configModule = (await import(moduleUrl.href)) as {
      normalizeExtensionConfig?: (stored: Record<string, unknown>, mode: "prod") => Partial<PackagedProdDefaults>;
    };
    const defaults = configModule.normalizeExtensionConfig?.({}, "prod");
    if (
      typeof defaults?.enableAllSites !== "boolean" ||
      typeof defaults.youtubeCaptionsEnabled !== "boolean" ||
      typeof defaults.youtubePlaybackTrackingEnabled !== "boolean"
    ) {
      return undefined;
    }
    return {
      enableAllSites: defaults.enableAllSites,
      youtubeCaptionsEnabled: defaults.youtubeCaptionsEnabled,
      youtubePlaybackTrackingEnabled: defaults.youtubePlaybackTrackingEnabled
    };
  } catch {
    return undefined;
  }
}

export async function packageExtension(): Promise<void> {
  await mkdir(artifactsDir, { recursive: true });
  await cleanPreviousPackageArtifacts();
  await buildExtension("prod");

  const manifest = JSON.parse(await readFile(join(extensionDistDir, "manifest.json"), "utf8")) as ExtensionManifest;
  const buildConfig = await readFile(join(extensionDistDir, "build-config.js"), "utf8");
  const files = await listFiles(extensionDistDir);
  const [packageFiles, prodDefaults, workspacePackage, benchmarkReport, readme, privacy] = await Promise.all([
    readPackageFiles(files),
    readPackagedProdDefaults(join(extensionDistDir, "extension-config.js")),
    readFile(join(workspaceRoot, "package.json"), "utf8").then(
      (text) => JSON.parse(text) as { version?: string }
    ),
    readFile(join(workspaceRoot, "reports/benchmark-current.json"), "utf8")
      .then((text) => JSON.parse(text) as { cases?: Array<{ extensionVersion?: unknown }> })
      .catch(() => undefined),
    readFile(join(workspaceRoot, "README.md"), "utf8"),
    readFile(join(workspaceRoot, "PRIVACY.md"), "utf8")
  ]);
  const inspection = inspectProductionPackage({
    manifest,
    buildConfig,
    files: packageFiles,
    prodDefaults,
    workspaceVersion: workspacePackage.version,
    benchmarkExtensionVersions: (benchmarkReport?.cases ?? [])
      .map((testCase) =>
        typeof testCase.extensionVersion === "string" ? testCase.extensionVersion : "<missing>"
      ),
    requireBenchmarkVersionEvidence: true,
    readme,
    privacy
  });

  if (inspection.errors.length > 0) {
    throw new Error(`Extension package validation failed:\n${inspection.errors.map((error) => `- ${error}`).join("\n")}`);
  }

  const packageName = `${packageBaseName}-${manifest.version ?? "0.0.0"}.zip`;
  const packagePath = join(artifactsDir, packageName);
  const zipBuffer = await createStoredZip(extensionDistDir, files);
  await writeFile(packagePath, zipBuffer);

  const packageManifest = {
    name: manifest.name,
    version: manifest.version,
    manifestVersion: manifest.manifest_version,
    generatedAt: new Date().toISOString(),
    packagePath: `artifacts/${packageName}`,
    sizeBytes: zipBuffer.length,
    sha256: createHash("sha256").update(zipBuffer).digest("hex"),
    files: files.map((filePath) => relative(extensionDistDir, filePath).replaceAll("\\", "/")).sort(),
    access: inspection.access,
    versions: inspection.versions,
    validation: inspection.validation
  };

  await writeFile(packageManifestPath, `${JSON.stringify(packageManifest, null, 2)}\n`, "utf8");
  console.log(`Packaged extension: ${packageManifest.packagePath}`);
  console.log(`sha256: ${packageManifest.sha256}`);
}

async function cleanPreviousPackageArtifacts(): Promise<void> {
  const entries = await readdir(artifactsDir, { withFileTypes: true });
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isFile() &&
          (entry.name === "extension-package-manifest.json" ||
            previousPackageZipPattern.test(entry.name))
      )
      .map((entry) => rm(join(artifactsDir, entry.name), { force: true }))
  );
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolutePath = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolutePath)));
    } else if (entry.isFile()) {
      files.push(absolutePath);
    }
  }
  return files;
}

async function readPackageFiles(files: string[]): Promise<PackageFile[]> {
  return Promise.all(
    files.map(async (file) => ({
      path: relative(extensionDistDir, file).replaceAll("\\", "/"),
      text: await readFile(file, "utf8").catch(() => "")
    }))
  );
}

async function createStoredZip(root: string, files: string[]): Promise<Buffer> {
  const localFileParts: Buffer[] = [];
  const centralDirectoryParts: Buffer[] = [];
  let offset = 0;

  for (const file of [...files].sort()) {
    const relativeName = relative(root, file).replaceAll("\\", "/");
    const name = Buffer.from(relativeName, "utf8");
    const data = await readFile(file);
    const crc = crc32(data);
    const fileStat = await stat(file);
    const dos = dateToDos(fileStat.mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(dos.time, 10);
    localHeader.writeUInt16LE(dos.date, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localFileParts.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(dos.time, 12);
    centralHeader.writeUInt16LE(dos.date, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralDirectoryParts.push(centralHeader, name);

    offset += localHeader.length + name.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralDirectoryParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localFileParts, centralDirectory, end]);
}

function crc32(buffer: Buffer): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getCrcTable(): Uint32Array {
  if (crcTable) {
    return crcTable;
  }
  crcTable = new Uint32Array(256);
  for (let tableIndex = 0; tableIndex < 256; tableIndex += 1) {
    let value = tableIndex;
    for (let index = 0; index < 8; index += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[tableIndex] = value >>> 0;
  }
  return crcTable;
}

function dateToDos(date: Date): { date: number; time: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  };
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function stripJavaScriptComments(text: string): string {
  let result = "";
  let quote: "\"" | "'" | "`" | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    const next = text[index + 1];
    if (lineComment) {
      if (character === "\n" || character === "\r") {
        lineComment = false;
        result += character;
      }
      continue;
    }
    if (blockComment) {
      if (character === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      result += character;
      if (character === "\\" && next !== undefined) {
        result += next;
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === "\"" || character === "'" || character === "`") {
      quote = character;
      result += character;
    } else if (character === "/" && next === "/") {
      lineComment = true;
      index += 1;
    } else if (character === "/" && next === "*") {
      blockComment = true;
      index += 1;
    } else {
      result += character;
    }
  }
  return result;
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

function formatFileSuffix(paths: readonly string[]): string {
  return paths.length > 0 ? ` in ${paths.join(", ")}` : "";
}

function isMainModule(): boolean {
  return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  await packageExtension();
}
