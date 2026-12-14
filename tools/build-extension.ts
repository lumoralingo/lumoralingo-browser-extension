import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build as esbuild, type Plugin } from "esbuild";
import * as languageCore from "@lumoralingo/language-core";
import {
  extensionConfigDefaultsForMode,
  type ExtensionConfigMode
} from "../packages/extension-config/src/index.js";
import { extensionDistDir, extensionSourceDir, workspaceRoot } from "../packages/test-harness/src/paths.js";

const execFileAsync = promisify(execFile);

export type ExtensionBuildMode = ExtensionConfigMode;

export interface ExtensionBuildConfig {
  mode: ExtensionBuildMode;
  buildId: string;
  diagnosticsEnabledDefault: boolean;
  enableLocalhostByDefaultDefault: boolean;
  authTokenDefault: string;
  authRefreshTokenDefault: string;
}

const textSourceRuntimeEntry = resolve(workspaceRoot, "apps/extension/runtime-src/index.ts");
const textSourceTestBridgeEntry = resolve(workspaceRoot, "tests/fixtures/extension/youtube-test-bridge-entry.ts");
const extensionConfigEntry = resolve(workspaceRoot, "packages/extension-config/src/index.ts");
const providerSdkEntry = resolve(workspaceRoot, "packages/provider-sdk/src/index.ts");
const contentScriptEntry = resolve(extensionSourceDir, "entries/content-script.js");
const onboardingPracticeEntry = resolve(extensionSourceDir, "pages/onboarding/onboarding-practice.js");
const serviceWorkerEntry = resolve(extensionSourceDir, "entries/service-worker.js");
const sourceOnlyDirectories = ["background", "content", "entries", "pages"]
  .map((directory) => resolve(extensionSourceDir, directory));
const flattenedStaticSources = [
  ["content/styles/content-style.css", "content-style.css"],

  ["pages/history/history.css", "history.css"],
  ["pages/history/history.html", "history.html"],
  ["pages/history/history.js", "history.js"],
  ["pages/onboarding/onboarding.css", "onboarding.css"],
  ["pages/onboarding/onboarding.html", "onboarding.html"],
  ["pages/onboarding/onboarding.js", "onboarding.js"],
  ["pages/onboarding/onboarding-practice.html", "onboarding-practice.html"],
  ["pages/onboarding/onboarding-practice.css", "onboarding-practice.css"],
  ["pages/options/options.css", "options.css"],
  ["pages/options/options.html", "options.html"],
  ["pages/options/options.js", "options.js"]
] as const;
const generatedRuntimeModuleNames = new Set([
  "build-config.js",
  "extension-config.js",
  "llm-provider-config.js",
  "local-wordbook.js",
  "lumoralingo-api.js",
  "provider-sdk.js"
]);

export async function buildExtension(mode = readBuildMode()): Promise<void> {
  await validateBuildEntryPoints(mode);
  await rm(extensionDistDir, { recursive: true, force: true });
  await mkdir(extensionDistDir, { recursive: true });
  await cp(extensionSourceDir, extensionDistDir, {
    recursive: true,
    filter: (source) => shouldCopyStaticExtensionSource(source)
  });
  await cp(resolve(workspaceRoot, "LICENSE"), resolve(extensionDistDir, "LICENSE"));
  await copyFlattenedStaticSources();
  await bundleBrowserEntry("@lumoralingo/language-core", "language-core.js", "esm", mode);
  await bundleBrowserEntry(resolve(extensionSourceDir, "pages/history/history-model.js"), "history-model.js", "esm", mode, {
    plugins: [externalGeneratedRuntimeModules(["i18n.js"])]
  });
  for (const name of ["local-wordbook", "llm-provider-config", "lumoralingo-api"]) {
    await bundleBrowserEntry(resolve(workspaceRoot, `packages/${name}/src/index.ts`), `${name}.js`, "esm", mode);
  }
  await bundleProviderSdk(mode);
  await bundleBrowserEntry(resolve(workspaceRoot, "packages/core-highlighter/src/index.ts"), "core-highlighter.js", "iife", mode, {
    globalName: "__OWH_CORE_HIGHLIGHTER__"
  });
  await bundleExtensionConfig(mode);
  await bundleTextSourceRuntime(mode);
  if (mode === "test") {
    await bundleTextSourceTestBridge(mode);
  }
  await bundleContentScript(mode);
  await bundleBrowserEntry(onboardingPracticeEntry, "onboarding-practice.js", "esm", "prod", {
    plugins: [externalGeneratedRuntimeModules(["i18n.js"])]
  });
  await bundleServiceWorker(mode);
  const buildId = await computeDistBuildId(mode);
  await writeBuildConfig(mode, buildId);
  await writeDistManifest(mode);
  await validateJavaScriptSyntax();
}

export function readBuildMode(
  argv = process.argv,
  env: Partial<Pick<NodeJS.ProcessEnv, "OWH_EXTENSION_BUILD_MODE">> = process.env
): ExtensionBuildMode {
  const explicitMode = argv.find((arg) => arg.startsWith("--mode="))?.split("=")[1] ?? env.OWH_EXTENSION_BUILD_MODE ?? "test";
  if (explicitMode === "test" || explicitMode === "dev" || explicitMode === "prod") {
    return explicitMode;
  }
  throw new Error(`Unsupported extension build mode: ${explicitMode}`);
}

export function buildConfigForMode(mode: ExtensionBuildMode, buildId = `${mode}-source`): ExtensionBuildConfig {
  const configDefaults = extensionConfigDefaultsForMode(mode);
  return {
    mode,
    buildId,
    diagnosticsEnabledDefault: mode === "test",
    enableLocalhostByDefaultDefault: configDefaults.enableLocalhostByDefault,
    authTokenDefault: mode === "test" ? "test-token" : "",
    authRefreshTokenDefault: ""
  };
}

export function compileTimeDefinesForMode(mode: ExtensionBuildMode): Record<"__OWH_TEST_BUILD__", string> {
  return {
    __OWH_TEST_BUILD__: mode === "test" ? "true" : "false"
  };
}

export function shouldCopyStaticExtensionSource(sourcePath: string): boolean {
  const resolvedSource = resolve(sourcePath);
  return !sourceOnlyDirectories.some(
    (directory) => resolvedSource === directory || resolvedSource.startsWith(`${directory}${sep}`)
  );
}

export function contentScriptFilesForMode(mode: ExtensionBuildMode): string[] {
  return [
    "build-config.js",
    "core-highlighter.js",
    "text-source-runtime.js",
    ...(mode === "test" ? ["text-source-test-bridge.js"] : []),
    "content-script.js"
  ];
}

export function createDistManifest(sourceManifest: unknown, mode: ExtensionBuildMode): Record<string, unknown> {
  if (!isRecord(sourceManifest) || !Array.isArray(sourceManifest.content_scripts)) {
    throw new Error("Extension manifest must contain content_scripts");
  }

  let rewrittenContentScriptCount = 0;
  const contentScripts = sourceManifest.content_scripts.map((entry) => {
    if (!isRecord(entry) || !Array.isArray(entry.js) || !entry.js.includes("content-script.js")) {
      return entry;
    }
    rewrittenContentScriptCount += 1;
    return {
      ...entry,
      js: contentScriptFilesForMode(mode)
    };
  });

  if (rewrittenContentScriptCount !== 1) {
    throw new Error(
      `Expected one content script entry containing content-script.js, found ${rewrittenContentScriptCount}`
    );
  }

  return {
    ...sourceManifest,
    content_scripts: contentScripts
  };
}

async function copyFlattenedStaticSources(): Promise<void> {
  await Promise.all(
    flattenedStaticSources.map(([sourcePath, outputPath]) =>
      cp(resolve(extensionSourceDir, sourcePath), resolve(extensionDistDir, outputPath))
    )
  );
}

async function writeBuildConfig(mode: ExtensionBuildMode, buildId: string): Promise<void> {
  await writeFile(
    `${extensionDistDir}/build-config.js`,
    `globalThis.__OWH_BUILD_CONFIG__ = ${JSON.stringify(buildConfigForMode(mode, buildId), null, 2)};\n`,
    "utf8"
  );
}

async function computeDistBuildId(mode: ExtensionBuildMode): Promise<string> {
  const hash = createHash("sha256");
  hash.update(`lumoralingo-extension:${mode}:lookup-trace-v1\0`);
  const files = await collectFiles(extensionDistDir);
  for (const relativePath of files.filter((file) => file !== "build-config.js").sort()) {
    hash.update(relativePath);
    hash.update("\0");
    hash.update(await readFile(resolve(extensionDistDir, relativePath)));
    hash.update("\0");
  }
  return `${mode}-${hash.digest("hex").slice(0, 16)}`;
}

async function collectFiles(root: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(resolve(root, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await collectFiles(root, relativePath));
    } else if (entry.isFile()) {
      files.push(relativePath);
    }
  }
  return files;
}

async function bundleExtensionConfig(mode: ExtensionBuildMode): Promise<void> {
  await bundleBrowserEntry(extensionConfigEntry, "extension-config.js", "esm", mode);
}

async function bundleProviderSdk(mode: ExtensionBuildMode): Promise<void> {
  await bundleBrowserEntry(providerSdkEntry, "provider-sdk.js", "esm", mode, { minify: true });
}

async function bundleTextSourceRuntime(mode: ExtensionBuildMode): Promise<void> {
  await bundleBrowserEntry(textSourceRuntimeEntry, "text-source-runtime.js", "iife", mode);
}

async function bundleTextSourceTestBridge(mode: ExtensionBuildMode): Promise<void> {
  await bundleBrowserEntry(textSourceTestBridgeEntry, "text-source-test-bridge.js", "iife", mode);
}

async function bundleContentScript(mode: ExtensionBuildMode): Promise<void> {
  await bundleBrowserEntry(contentScriptEntry, "content-script.js", "iife", mode);
}

async function bundleServiceWorker(mode: ExtensionBuildMode): Promise<void> {
  await bundleBrowserEntry(serviceWorkerEntry, "service-worker.js", "esm", mode, {
    plugins: [externalGeneratedRuntimeModules()]
  });
}

async function bundleBrowserEntry(
  entryPoint: string,
  outputFileName: string,
  format: "esm" | "iife",
  mode: ExtensionBuildMode,
  options: { plugins?: Plugin[]; define?: Record<string, string>; minify?: boolean; globalName?: string } = {}
): Promise<void> {
  await esbuild({
    entryPoints: [entryPoint],
    outfile: resolve(extensionDistDir, outputFileName),
    bundle: true,
    define: {
      ...compileTimeDefinesForMode(mode),
      ...options.define
    },
    format,
    legalComments: "none",
    minify: options.minify,
    minifySyntax: true,
    platform: "browser",
    globalName: options.globalName,
    plugins: [
      ...(options.plugins ?? []),
      languageCorePlugin(outputFileName, format === "iife" || outputFileName === "onboarding-practice.js")
    ],
    target: "es2022",
    treeShaking: true
  });
}

function externalGeneratedRuntimeModules(additionalModules: string[] = []): Plugin {
  const externalModules = new Set([...generatedRuntimeModuleNames, ...additionalModules]);
  return {
    name: "external-generated-extension-runtime-modules",
    setup(build) {
      build.onResolve({ filter: /\.js$/ }, (args) => {
        const moduleName = basename(args.path);
        if (!externalModules.has(moduleName)) {
          return undefined;
        }
        const expectedSourcePath = resolve(extensionSourceDir, moduleName);
        if (resolve(args.resolveDir, args.path) !== expectedSourcePath) {
          return undefined;
        }
        return {
          external: true,
          path: `./${moduleName}`
        };
      });
    }
  };
}

async function writeDistManifest(mode: ExtensionBuildMode): Promise<void> {
  const manifestPath = resolve(extensionDistDir, "manifest.json");
  const sourceManifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(manifestPath, `${JSON.stringify(createDistManifest(sourceManifest, mode), null, 2)}\n`, "utf8");
}

// One rules table per JS world. Content scripts and practice load the classic
// highlighter first; worker modules share a locally bundled ESM dependency.
function languageCorePlugin(output: string, classic: boolean): Plugin {
  return {
    name: "bundled-language-core",
    setup(build) {
      if (output === "core-highlighter.js" || output === "language-core.js") return;
      build.onResolve({ filter: /^@lumoralingo\/language-core$/ }, () => classic
        ? { path: "language-core", namespace: "classic-core" }
        : { path: "./language-core.js", external: true });
      build.onLoad({ filter: /.*/, namespace: "classic-core" }, () => ({
        contents: `export const { ${Object.keys(languageCore).join(", ")} } = globalThis.__OWH_CORE_HIGHLIGHTER__.languageCore;`
      }));
    }
  };
}

async function validateBuildEntryPoints(mode: ExtensionBuildMode): Promise<void> {
  const entries: ReadonlyArray<readonly [string, string]> = [
    [contentScriptEntry, "content script"],
    [onboardingPracticeEntry, "onboarding practice"],
    [serviceWorkerEntry, "service worker"],
    [textSourceRuntimeEntry, "text source runtime"],
    [extensionConfigEntry, "extension config"],
    ...flattenedStaticSources.map(
      ([sourcePath]) => [resolve(extensionSourceDir, sourcePath), `static extension source ${sourcePath}`] as const
    ),
    ...(mode === "test" ? ([[textSourceTestBridgeEntry, "text source test bridge"]] as const) : [])
  ];
  for (const [entryPoint, label] of entries) {
    try {
      await access(entryPoint);
    } catch {
      throw new Error(`Missing ${label} entry point: ${entryPoint}`);
    }
  }
}

async function validateJavaScriptSyntax(): Promise<void> {
  const entries = await readdir(extensionDistDir, { recursive: true });
  const scripts = entries.filter((entry) => entry.endsWith(".js"));
  await Promise.all(
    scripts.map((entry) => execFileAsync(process.execPath, ["--check", resolve(extensionDistDir, entry)]))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMainModule(): boolean {
  return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const mode = readBuildMode();
  await buildExtension(mode);
  console.log(`Built extension: ${extensionDistDir} (${mode})`);
}
