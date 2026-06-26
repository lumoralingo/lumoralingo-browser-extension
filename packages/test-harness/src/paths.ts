import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));

export const workspaceRoot = resolve(currentDir, "../../..");
export const extensionSourceDir = resolve(workspaceRoot, "apps/extension/src");
export const extensionDistDir = resolve(workspaceRoot, "apps/extension/dist");
export const reportsDir = resolve(workspaceRoot, "reports");
export const tempDir = resolve(workspaceRoot, ".tmp");

export function getExtensionDir(): string {
  return existsSync(resolve(extensionDistDir, "manifest.json")) ? extensionDistDir : extensionSourceDir;
}
