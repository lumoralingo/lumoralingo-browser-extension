import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { extensionDistDir, extensionSourceDir } from "../packages/test-harness/src/paths.js";

const execFileAsync = promisify(execFile);

export type ExtensionBuildMode = "test" | "dev" | "prod";

export interface ExtensionBuildConfig {
  mode: ExtensionBuildMode;
  diagnosticsEnabledDefault: boolean;
  enableLocalhostByDefaultDefault: boolean;
  authTokenDefault: string;
  authRefreshTokenDefault: string;
}

export async function buildExtension(mode = readBuildMode()): Promise<void> {
  await rm(extensionDistDir, { recursive: true, force: true });
  await mkdir(extensionDistDir, { recursive: true });
  await cp(extensionSourceDir, extensionDistDir, { recursive: true });
  await writeRuntimeModule("packages/local-wordbook/src/index.ts", "local-wordbook.js");
  await writeRuntimeModule("packages/provider-sdk/src/index.ts", "provider-sdk.js");
  await writeRuntimeModule("packages/llm-provider-config/src/index.ts", "llm-provider-config.js");
  await writeRuntimeModule("packages/lumoralingo-api/src/index.ts", "lumoralingo-api.js");
  await writeRuntimeModule("packages/core-highlighter/src/index.ts", "core-highlighter.js", {
    globalName: "__OWH_CORE_HIGHLIGHTER__"
  });
  await writeBuildConfig(mode);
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

export function buildConfigForMode(mode: ExtensionBuildMode): ExtensionBuildConfig {
  return {
    mode,
    diagnosticsEnabledDefault: mode === "test",
    enableLocalhostByDefaultDefault: mode === "test" || mode === "dev",
    authTokenDefault: mode === "prod" ? "" : "test-token",
    authRefreshTokenDefault: ""
  };
}

async function writeBuildConfig(mode: ExtensionBuildMode): Promise<void> {
  await writeFile(
    `${extensionDistDir}/build-config.js`,
    `globalThis.__OWH_BUILD_CONFIG__ = ${JSON.stringify(buildConfigForMode(mode), null, 2)};\n`,
    "utf8"
  );
}

async function writeRuntimeModule(
  sourcePath: string,
  outputFileName: string,
  options: { globalName?: string } = {}
): Promise<void> {
  const source = await readFile(sourcePath, "utf8");
  const prepared = options.globalName
    ? source
        .replace(/^export type[^\n]*\n/gm, "")
        .replace(/^export interface[\s\S]*?^}\n/gm, "")
        .replace(/^export /gm, "")
    : source;
  const transpiled = ts.transpileModule(prepared, {
    compilerOptions: {
      module: options.globalName ? ts.ModuleKind.None : ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022
    }
  });
  const body = options.globalName
    ? `${transpiled.outputText}\nglobalThis.${options.globalName} = {\n  buildVocabulary,\n  buildHighlightMatcher,\n  findTextMatches,\n  compareHighlights,\n  normalizeSurface,\n  highlightKey\n};\n`
    : transpiled.outputText;
  await writeFile(`${extensionDistDir}/${outputFileName}`, body, "utf8");
}

async function validateJavaScriptSyntax(): Promise<void> {
  const entries = await readdir(extensionDistDir, { recursive: true });
  const scripts = entries.filter((entry) => entry.endsWith(".js"));
  await Promise.all(
    scripts.map((entry) => execFileAsync(process.execPath, ["--check", resolve(extensionDistDir, entry)]))
  );
}

function isMainModule(): boolean {
  return resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const mode = readBuildMode();
  await buildExtension(mode);
  console.log(`Built extension: ${extensionDistDir} (${mode})`);
}
