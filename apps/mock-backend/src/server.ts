import { createServer, type IncomingMessage, type Server } from "node:http";

export interface BackendRequestLog {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  receivedAt: string;
}

export interface StartedMockBackend {
  baseUrl: string;
  apiBaseUrl: string;
  port: number;
  requests: BackendRequestLog[];
  close: () => Promise<void>;
}

export interface StartMockBackendOptions {
  host?: string;
  port?: number;
  token?: string;
}

const DEFAULT_TOKEN = "test-token";

const wordbook = {
  revision: "mock-v0.1",
  lang: "en",
  words: [
    {
      id: "w_resilient",
      surface: "resilient",
      variants: ["resilience", "resiliency"],
      status: "learning",
      priority: 0.9,
      highlight: true
    },
    {
      id: "w_study",
      surface: "study",
      variants: ["studies", "studied", "studying"],
      status: "learning",
      priority: 0.8,
      highlight: true
    },
    {
      id: "w_run",
      surface: "run",
      variants: ["ran"],
      status: "learning",
      priority: 0.7,
      highlight: true
    },
    {
      id: "w_art",
      surface: "art",
      variants: [],
      status: "learning",
      priority: 0.6,
      highlight: true
    },
    {
      id: "w_context",
      surface: "context",
      variants: ["contexts"],
      status: "learning",
      priority: 0.5,
      highlight: true
    },
    {
      id: "w_timeout",
      surface: "timeout",
      variants: [],
      status: "learning",
      priority: 0.4,
      highlight: true
    },
    {
      id: "w_mastered",
      surface: "mastered",
      variants: ["mastery"],
      status: "mastered",
      priority: 0.1,
      highlight: false
    }
  ]
};

export async function startMockBackend(options: StartMockBackendOptions = {}): Promise<StartedMockBackend> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 5123;
  const token = options.token ?? DEFAULT_TOKEN;
  const requests: BackendRequestLog[] = [];
  const lookupCounts = new Map<string, number>();

  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", `http://${host}`);
    const body = await readJsonBody(request);
    requests.push({
      method: request.method ?? "GET",
      path: requestUrl.pathname,
      headers: request.headers,
      body,
      receivedAt: new Date().toISOString()
    });

    if (requestUrl.pathname === "/__health") {
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/__requests") {
      writeJson(response, 200, { requests });
      return;
    }

    if (requestUrl.pathname === "/__reset" && request.method === "POST") {
      requests.length = 0;
      lookupCounts.clear();
      writeJson(response, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === "/v1/auth/refresh" && request.method === "POST") {
      const refreshBody = body as { refreshToken?: string };
      if (refreshBody.refreshToken !== "refresh-token") {
        writeJson(response, 401, {
          error: "invalid_refresh_token",
          message: "Refresh token is invalid."
        });
        return;
      }
      writeJson(response, 200, {
        accessToken: token,
        expiresIn: 3600
      });
      return;
    }

    if (requestUrl.pathname === "/v1/custom-provider/lookup" && request.method === "POST") {
      if (request.headers.authorization !== "Bearer custom-provider-token") {
        writeJson(response, 401, {
          error: "custom_provider_unauthorized",
          message: "Custom provider token is invalid."
        });
        return;
      }
      const lookupBody = body as { query?: string; language?: string; sentence?: string };
      const lookupWord = lookupBody.query ?? "";
      writeJson(response, 200, {
        payload: {
          word: lookupWord,
          phonetic: "/custom/",
          definitions: [
            {
              pos: "adjective",
              meaning: `custom provider definition for ${lookupWord}`,
              translation: `${lookupWord} 的自定义释义`
            }
          ],
          examples: [lookupBody.sentence ?? ""]
        },
        meta: {
          source: "custom-http"
        }
      });
      return;
    }

    if (requestUrl.pathname === "/translate" && request.method === "POST") {
      const translateBody = body as { text?: string };
      writeJson(response, 200, {
        code: 200,
        data: `translated: ${translateBody.text ?? ""}`
      });
      return;
    }

    if (requestUrl.pathname === "/v1/llm/chat/completions" && request.method === "POST") {
      if (request.headers.authorization !== "Bearer llm-profile-key") {
        writeJson(response, 401, {
          error: { message: "The LLM profile key is invalid." }
        });
        return;
      }
      const llmBody = body as { model?: string; stream?: boolean };
      if (llmBody.stream) {
        await writeOpenAIStream(response, llmBody.model);
        return;
      }
      writeJson(response, 200, {
        id: "mock-context-explanation",
        model: llmBody.model,
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({
                english: "In this context, resilient means able to recover after difficulty.",
                simple_english: "It can become strong again after a problem.",
                chinese: "在这里，resilient 表示遇到困难后能够恢复。"
              })
            }
          }
        ]
      });
      return;
    }

    if (!isAuthorized(request, token)) {
      writeJson(response, 401, {
        error: "unauthorized",
        message: "Missing or invalid bearer token."
      });
      return;
    }

    if (requestUrl.pathname === "/v1/wordbook" && request.method === "GET") {
      writeJson(response, 200, wordbook);
      return;
    }

    if (requestUrl.pathname === "/v1/lookup" && request.method === "POST") {
      const lookupBody = body as { word?: string; lang?: string; sentence?: string };
      const lookupWord = lookupBody.word ?? "";
      const lookupCount = (lookupCounts.get(lookupWord) ?? 0) + 1;
      lookupCounts.set(lookupWord, lookupCount);
      if (lookupWord === "timeout" && lookupCount === 1) {
        await delay(1500);
      }

      writeJson(response, 200, lookupResultFor(lookupWord));
      return;
    }

    writeJson(response, 404, { error: "not_found" });
  });

  await listen(server, requestedPort, host);
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Mock backend did not bind to a TCP port.");
  }

  const baseUrl = `http://${host}:${address.port}`;
  return {
    baseUrl,
    apiBaseUrl: `${baseUrl}/v1`,
    port: address.port,
    requests,
    close: () => close(server)
  };
}

function isAuthorized(request: IncomingMessage, token: string): boolean {
  return request.headers.authorization === `Bearer ${token}`;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD") {
    return null;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function lookupResultFor(word: string): unknown {
  const lowerWord = word.toLocaleLowerCase("en-US");
  const definitions: Record<string, unknown> = {
    resilient: {
      word: lowerWord,
      phonetic: "/rɪˈzɪliənt/",
      definitions: [
        {
          pos: "adjective",
          meaning: "able to recover quickly",
          translation: "有韧性的；能恢复的"
        }
      ],
      examples: ["The system is resilient under load."],
      source: "mock"
    },
    study: {
      word: lowerWord,
      phonetic: "/ˈstʌdi/",
      definitions: [
        {
          pos: "verb",
          meaning: "to learn about a subject",
          translation: "学习；研究"
        }
      ],
      examples: ["The team studies the benchmark report."],
      source: "mock"
    }
  };

  return definitions[lowerWord] ?? {
    word: lowerWord,
    definitions: [
      {
        pos: "noun",
        meaning: `mock definition for ${lowerWord}`,
        translation: `${lowerWord} 的模拟释义`
      }
    ],
    examples: [],
    source: "mock"
  };
}

function writeJson(response: import("node:http").ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function writeOpenAIStream(
  response: import("node:http").ServerResponse,
  model = "mock-context-model"
): Promise<void> {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive"
  });
  response.flushHeaders();

  if (model === "mock-context-model") {
    await delay(450);
  }

  const contentChunks = [
    '{"english":"In this context, resilient means able to recover',
    ' after difficulty.","simple_english":"It can become strong again after a problem.',
    '","chinese":"在这里，resilient 表示遇到困难后能够恢复。"}'
  ];
  for (let index = 0; index < contentChunks.length; index += 1) {
    if (response.destroyed || response.writableEnded) {
      return;
    }
    response.write(
      `data: ${JSON.stringify({
        id: "mock-context-explanation",
        model,
        choices: [
          {
            index: 0,
            delta: { content: contentChunks[index] },
            finish_reason: null
          }
        ]
      })}\n\n`
    );
    if (index < contentChunks.length - 1) {
      await delay(300);
    }
  }
  response.end("data: [DONE]\n\n");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
