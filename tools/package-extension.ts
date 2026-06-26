import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { buildExtension } from "./build-extension.js";
import { extensionDistDir, workspaceRoot } from "../packages/test-harness/src/paths.js";

const artifactsDir = join(workspaceRoot, "artifacts");
const packageManifestPath = join(artifactsDir, "extension-package-manifest.json");
let crcTable: Uint32Array | null = null;

await buildExtension("prod");
await mkdir(artifactsDir, { recursive: true });

const manifest = JSON.parse(await readFile(join(extensionDistDir, "manifest.json"), "utf8")) as {
  name?: string;
  version?: string;
  manifest_version?: number;
  permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
};
const buildConfig = await readFile(join(extensionDistDir, "build-config.js"), "utf8");
const files = await listFiles(extensionDistDir);
const validationErrors = await validatePackageInputs(manifest, buildConfig, files);

if (validationErrors.length > 0) {
  throw new Error(`Extension package validation failed:\n${validationErrors.map((error) => `- ${error}`).join("\n")}`);
}

const packageName = `lumoralingo-word-highlighter-${manifest.version ?? "0.0.0"}.zip`;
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
  validation: {
    diagnosticsDefaultOff: !buildConfig.includes("diagnosticsEnabledDefault: true") && buildConfig.includes('"diagnosticsEnabledDefault": false'),
    localhostDefaultOff:
      !buildConfig.includes("enableLocalhostByDefaultDefault: true") &&
      buildConfig.includes('"enableLocalhostByDefaultDefault": false'),
    noDefaultAccessToken: buildConfig.includes('"authTokenDefault": ""'),
    noBroadHostPermissions: !(manifest.host_permissions ?? []).some((permission) => permission === "http://*/*" || permission === "https://*/*")
  }
};

await writeFile(packageManifestPath, `${JSON.stringify(packageManifest, null, 2)}\n`, "utf8");
console.log(`Packaged extension: ${packageManifest.packagePath}`);
console.log(`sha256: ${packageManifest.sha256}`);

async function validatePackageInputs(
  manifest: {
    name?: string;
    version?: string;
    manifest_version?: number;
    permissions?: string[];
    host_permissions?: string[];
    optional_host_permissions?: string[];
  },
  buildConfig: string,
  files: string[]
): Promise<string[]> {
  const errors = [];
  if (manifest.manifest_version !== 3) {
    errors.push("manifest_version must be 3.");
  }
  if (!manifest.version) {
    errors.push("manifest.version is required.");
  }
  if (!buildConfig.includes('"mode": "prod"')) {
    errors.push("build-config.js must be generated in prod mode.");
  }
  if (!buildConfig.includes('"diagnosticsEnabledDefault": false')) {
    errors.push("prod build must default diagnostics off.");
  }
  if (!buildConfig.includes('"enableLocalhostByDefaultDefault": false')) {
    errors.push("prod build must default localhost auto-enable off.");
  }
  if (!buildConfig.includes('"authTokenDefault": ""')) {
    errors.push("prod build must not include a default access token.");
  }
  if ((manifest.host_permissions ?? []).some((permission) => permission === "http://*/*" || permission === "https://*/*")) {
    errors.push("broad host permissions must remain optional, not required.");
  }
  if (!manifest.optional_host_permissions?.includes("http://*/*") || !manifest.optional_host_permissions?.includes("https://*/*")) {
    errors.push("optional host permissions should include http/https for user activation.");
  }
  for (const file of files) {
    if (/(^|[\\/])reports([\\/]|$)|(^|[\\/])test-results([\\/]|$)|(^|[\\/])node_modules([\\/]|$)/.test(file)) {
      errors.push(`unexpected generated dependency/report file in package: ${file}`);
    }
    const text = await readFile(file, "utf8").catch(() => "");
    for (const disallowed of ["test-token", "refresh-token", "custom-provider-token", "secret-token"]) {
      if (text.includes(disallowed)) {
        errors.push(`prod package contains disallowed test secret string ${disallowed} in ${relative(extensionDistDir, file)}`);
      }
    }
  }
  return errors;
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

async function createStoredZip(root: string, files: string[]): Promise<Buffer> {
  const localFileParts: Buffer[] = [];
  const centralDirectoryParts: Buffer[] = [];
  let offset = 0;

  for (const file of files.sort()) {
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
