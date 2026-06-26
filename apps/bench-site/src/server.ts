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

      if (requestUrl.pathname === "/favicon.ico") {
        response.writeHead(204);
        response.end();
        return;
      }

      if (!requestUrl.pathname.startsWith("/cases/")) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      if (requestUrl.pathname === "/cases/large-static-100k.html") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(generateLargeStatic100kHtml());
        return;
      }

      if (requestUrl.pathname === "/cases/large-static-100k.expected.json") {
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify(generateLargeStatic100kExpected(), null, 2));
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

function generateLargeStatic100kHtml(): string {
  const expected = generateLargeStatic100kExpected();
  const filler =
    "This deterministic filler sentence avoids vocabulary terms while keeping the paragraph large enough for traversal measurement. ";
  const paragraphs = Array.from({ length: 120 }, (_, index) => {
    const repeatedFiller = filler.repeat(8);
    return `<p>${index + 1}. ${repeatedFiller} Resilient context studies art and ran. ${repeatedFiller}</p>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Large Static 100k Case</title>
  </head>
  <body data-owh-case-id="large-static-100k">
    <main data-owh-container-id="large-static-100k">
      ${paragraphs}
    </main>
    <script id="owh-expected" type="application/json">${JSON.stringify(expected)}</script>
  </body>
</html>`;
}

function generateLargeStatic100kExpected(): {
  caseId: string;
  expectedHighlights: Array<{ canonical: string; text: string; containerTestId: string }>;
  mustNotHighlight: unknown[];
} {
  const expectedHighlights = [];
  for (let index = 0; index < 120; index += 1) {
    expectedHighlights.push(
      { canonical: "resilient", text: "Resilient", containerTestId: "large-static-100k" },
      { canonical: "context", text: "context", containerTestId: "large-static-100k" },
      { canonical: "study", text: "studies", containerTestId: "large-static-100k" },
      { canonical: "art", text: "art", containerTestId: "large-static-100k" },
      { canonical: "run", text: "ran", containerTestId: "large-static-100k" }
    );
  }
  return {
    caseId: "large-static-100k",
    expectedHighlights,
    mustNotHighlight: []
  };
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
