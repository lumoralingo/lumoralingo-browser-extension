import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

export interface StartedBenchSite {
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

export interface StartBenchSiteOptions {
  host?: string;
  port?: number;
}

const casesDir = fileURLToPath(new URL("../cases/", import.meta.url));

export async function startBenchSite(options: StartBenchSiteOptions = {}): Promise<StartedBenchSite> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;

  const server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url ?? "/", `http://${host}`);
      if (requestUrl.pathname === "/" || requestUrl.pathname === "/cases") {
        response.writeHead(302, { location: "/cases/basic-article.html" });
        response.end();
        return;
      }

      if (!requestUrl.pathname.startsWith("/cases/")) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      const relativePath = normalize(requestUrl.pathname.replace(/^\/cases\//, ""));
      if (relativePath.startsWith("..")) {
        response.writeHead(400);
        response.end("Invalid path");
        return;
      }

      const absolutePath = join(casesDir, relativePath);
      const body = await readFile(absolutePath);
      response.writeHead(200, { "content-type": contentTypeFor(absolutePath) });
      response.end(body);
    } catch (error) {
      response.writeHead(404);
      response.end(error instanceof Error ? error.message : "Not found");
    }
  });

  await listen(server, requestedPort, host);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Bench site did not bind to a TCP port.");
  }

  return {
    baseUrl: `http://${host}:${address.port}`,
    port: address.port,
    close: () => close(server)
  };
}

function contentTypeFor(filePath: string): string {
  switch (extname(filePath)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    default:
      return "text/plain; charset=utf-8";
  }
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
