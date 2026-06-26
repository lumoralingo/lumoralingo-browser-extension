import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { extensionDistDir, extensionSourceDir, workspaceRoot } from "../packages/test-harness/src/paths.js";
import { buildExtension } from "./build-extension.js";

const roots = [extensionSourceDir, extensionDistDir];
const disallowedTextPatterns = [
  { pattern: /\beval\s*\(/, reason: "eval is not allowed in MV3 extension code." },
  { pattern: /\bnew\s+Function\s*\(/, reason: "new Function is remote-code-equivalent and not allowed." },
  { pattern: /<script[^>]+src=["']https?:\/\//i, reason: "remote script URLs are not allowed." },
  { pattern: /importScripts\s*\(\s*["']https?:\/\//i, reason: "remote importScripts URLs are not allowed." },
  { pattern: /test-token|refresh-token|custom-provider-token|secret-token/, reason: "test secrets must not be present in prod dist." }
];

await buildExtension("prod");

const failures: string[] = [];
for (const root of roots) {
  const files = await listFiles(root);
  for (const file of files) {
    const relativePath = relative(workspaceRoot, file).replaceAll("\\", "/");
    const text = await readFile(file, "utf8").catch(() => "");
    for (const { pattern, reason } of disallowedTextPatterns) {
      if (root === extensionSourceDir && /test-token|refresh-token|custom-provider-token|secret-token/.test(String(pattern))) {
        continue;
      }
      if (pattern.test(text)) {
        failures.push(`${relativePath}: ${reason}`);
      }
    }
  }
}

const manifest = JSON.parse(await readFile(join(extensionDistDir, "manifest.json"), "utf8")) as {
  host_permissions?: string[];
  optional_host_permissions?: string[];
};
if ((manifest.host_permissions ?? []).some((permission) => permission === "http://*/*" || permission === "https://*/*")) {
  failures.push("apps/extension/dist/manifest.json: broad host permissions must not be required.");
}
if (!manifest.optional_host_permissions?.includes("http://*/*") || !manifest.optional_host_permissions?.includes("https://*/*")) {
  failures.push("apps/extension/dist/manifest.json: optional http/https host permissions are required for explicit activation.");
}

if (failures.length > 0) {
  throw new Error(`Security audit failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
}

console.log("Security audit passed.");

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolutePath = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolutePath)));
    } else if (entry.isFile() && /\.(js|json|html|css)$/.test(entry.name)) {
      files.push(absolutePath);
    }
  }
  return files;
}
