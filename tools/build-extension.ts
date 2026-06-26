import { cp, mkdir, rm } from "node:fs/promises";
import { extensionDistDir, extensionSourceDir } from "../packages/test-harness/src/paths.js";

await rm(extensionDistDir, { recursive: true, force: true });
await mkdir(extensionDistDir, { recursive: true });
await cp(extensionSourceDir, extensionDistDir, { recursive: true });

console.log(`Built extension: ${extensionDistDir}`);
