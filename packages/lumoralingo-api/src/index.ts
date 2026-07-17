export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
}

export interface LumoraUser {
  id: string;
  email: string;
  username?: string | null;
  isActive: boolean;
}

export interface LumoraSession {
  backendOrigin: string;
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
}

export interface PublicLumoraSession {
  backendOrigin: string;
  userId: string;
  email: string;
  accessTokenExpiresAt: number;
  signedIn: boolean;
}

export interface NormalizeBackendOriginOptions {
  allowHttpLocalhost?: boolean;
  requireHttps?: boolean;
}

export type LumoraAuthErrorCategory =
  | "invalid_origin"
  | "permission_denied"
  | "auth_failed"
  | "account_unavailable"
  | "network"
  | "protocol"
  | "signed_out";

export class LumoraApiError extends Error {
  readonly category: LumoraAuthErrorCategory;
  readonly status?: number;

  constructor(category: LumoraAuthErrorCategory, message: string, status?: number) {
    super(message);
    this.name = "LumoraApiError";
    this.category = category;
    this.status = status;
  }
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

export interface LumoraAuthClientOptions {
  backendOrigin: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeBackendOrigin(
  value: string,
  options: NormalizeBackendOriginOptions = {}
): string {
  const raw = String(value ?? "").trim();
  if (!raw) {
    throw new LumoraApiError("invalid_origin", "Backend URL is required.");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LumoraApiError("invalid_origin", "Backend URL must be an absolute URL.");
  }

  if (url.username || url.password) {
    throw new LumoraApiError("invalid_origin", "Backend URL must not include credentials.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new LumoraApiError("invalid_origin", "Backend URL must use http or https.");
  }

  const allowHttpLocalhost = options.allowHttpLocalhost ?? true;
  const requireHttps = options.requireHttps ?? false;
  const isLocalhost = LOCALHOST_HOSTS.has(url.hostname);

  if (url.protocol === "http:" && !(allowHttpLocalhost && isLocalhost)) {
    throw new LumoraApiError("invalid_origin", "Backend URL must use HTTPS outside localhost.");
  }

  if (requireHttps && url.protocol !== "https:" && !isLocalhost) {
    throw new LumoraApiError("invalid_origin", "Backend URL must use HTTPS.");
  }

  if (url.pathname !== "/" || url.search || url.hash) {
    throw new LumoraApiError(
      "invalid_origin",
      "Backend URL must be an origin only (no path, query, or fragment)."
    );
  }

  return url.origin;
}

export function sessionIdentity(backendOrigin: string, userId: string | number): string {
  return JSON.stringify([normalizeBackendOrigin(backendOrigin), String(userId)]);
}

export function toPublicSession(session: LumoraSession | null | undefined): PublicLumoraSession | null {
  if (!session?.userId || !session.backendOrigin) {
    return null;
  }
  return {
    backendOrigin: session.backendOrigin,
    userId: String(session.userId),
    email: session.email ?? "",
    accessTokenExpiresAt: Number(session.accessTokenExpiresAt) || 0,
    signedIn: Boolean(session.accessToken || session.refreshToken)
  };
}

export function parseTokenResponse(body: unknown): TokenPair {
  if (!body || typeof body !== "object") {
    throw new LumoraApiError("protocol", "Token response was empty.");
  }
  const record = body as Record<string, unknown>;
  const accessToken = stringField(record, "access_token") ?? stringField(record, "accessToken");
  const refreshToken = stringField(record, "refresh_token") ?? stringField(record, "refreshToken");
  const tokenType = stringField(record, "token_type") ?? stringField(record, "tokenType") ?? "bearer";
  const expiresInRaw = record.expires_in ?? record.expiresIn;
  const expiresIn = typeof expiresInRaw === "number" ? expiresInRaw : Number(expiresInRaw);

  if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new LumoraApiError("protocol", "Token response is missing required fields.");
  }

  return {
    accessToken,
    refreshToken,
    tokenType,
    expiresIn
  };
}

export function parseUserResponse(body: unknown): LumoraUser {
  if (!body || typeof body !== "object") {
    throw new LumoraApiError("protocol", "User response was empty.");
  }
  const record = body as Record<string, unknown>;
  const id = record.id;
  const email = stringField(record, "email");
  if ((typeof id !== "string" && typeof id !== "number") || !email) {
    throw new LumoraApiError("protocol", "User response is missing id or email.");
  }
  return {
    id: String(id),
    email,
    username: stringField(record, "username"),
    isActive: record.is_active === undefined && record.isActive === undefined
      ? true
      : Boolean(record.is_active ?? record.isActive)
  };
}

export function buildSession(input: {
  backendOrigin: string;
  user: LumoraUser;
  tokens: TokenPair;
  now?: number;
}): LumoraSession {
  const now = input.now ?? Date.now();
  return {
    backendOrigin: normalizeBackendOrigin(input.backendOrigin),
    userId: String(input.user.id),
    email: input.user.email,
    accessToken: input.tokens.accessToken,
    refreshToken: input.tokens.refreshToken,
    accessTokenExpiresAt: now + input.tokens.expiresIn * 1000
  };
}

export function shouldRefreshAccessToken(
  session: Pick<LumoraSession, "accessTokenExpiresAt"> | null | undefined,
  options: { now?: number; skewMs?: number } = {}
): boolean {
  if (!session?.accessTokenExpiresAt) {
    return true;
  }
  const now = options.now ?? Date.now();
  const skewMs = options.skewMs ?? 60_000;
  return session.accessTokenExpiresAt - skewMs <= now;
}

export class LumoraAuthClient {
  readonly backendOrigin: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private refreshPromise: Promise<TokenPair> | null = null;

  constructor(options: LumoraAuthClientOptions) {
    this.backendOrigin = normalizeBackendOrigin(options.backendOrigin);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async login(email: string, password: string): Promise<{ tokens: TokenPair; user: LumoraUser }> {
    const tokens = await this.requestTokenPair("/api/auth/login", {
      email: String(email ?? "").trim(),
      password: String(password ?? "")
    });
    const user = await this.getMe(tokens.accessToken);
    return { tokens, user };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.refreshPromise = this.requestTokenPair("/api/auth/refresh", {
      refresh_token: refreshToken
    }).finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  async getMe(accessToken: string): Promise<LumoraUser> {
    const response = await this.request("/api/auth/me", {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`
      }
    });
    return parseUserResponse(await readJson(response));
  }

  async logout(accessToken?: string): Promise<void> {
    try {
      await this.request("/api/auth/logout", {
        method: "POST",
        headers: accessToken
          ? {
              authorization: `Bearer ${accessToken}`
            }
          : undefined
      });
    } catch {
      // Logout is best-effort; local session is always cleared by the caller.
    }
  }

  private async requestTokenPair(path: string, body: Record<string, unknown>): Promise<TokenPair> {
    const response = await this.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });
    return parseTokenResponse(await readJson(response));
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.backendOrigin}${path}`, {
        ...init,
        credentials: "omit",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          ...Object.fromEntries(new Headers(init.headers ?? {}).entries())
        }
      });
      if (response.ok) {
        return response;
      }
      throw mapHttpError(response.status, await safeErrorMessage(response));
    } catch (error) {
      if (error instanceof LumoraApiError) {
        throw error;
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new LumoraApiError("network", "Request timed out.");
      }
      throw new LumoraApiError(
        "network",
        error instanceof Error ? error.message : "Network request failed."
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function mapHttpError(status: number, detail: string): LumoraApiError {
  if (status === 401) {
    return new LumoraApiError("auth_failed", detail || "Invalid email or password.", status);
  }
  if (status === 403) {
    return new LumoraApiError("account_unavailable", detail || "Account is unavailable.", status);
  }
  if (status === 404 || status === 405) {
    return new LumoraApiError("protocol", detail || "Backend does not support this auth endpoint.", status);
  }
  if (status >= 500) {
    return new LumoraApiError("network", detail || "Backend is unavailable.", status);
  }
  return new LumoraApiError("protocol", detail || `Unexpected auth response (${status}).`, status);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new LumoraApiError("protocol", "Backend returned a non-JSON response.", response.status);
  }
}

async function safeErrorMessage(response: Response): Promise<string> {
  try {
    const body = await response.json();
    if (body && typeof body === "object") {
      const detail = (body as Record<string, unknown>).detail;
      if (typeof detail === "string" && detail.trim()) {
        return detail;
      }
      if (Array.isArray(detail) && detail.length > 0) {
        return detail
          .map((item) => {
            if (typeof item === "string") {
              return item;
            }
            if (item && typeof item === "object" && "msg" in item) {
              return String((item as { msg: unknown }).msg);
            }
            return "";
          })
          .filter(Boolean)
          .join("; ");
      }
      const message = (body as Record<string, unknown>).message;
      if (typeof message === "string" && message.trim()) {
        return message;
      }
    }
  } catch {
    // Ignore body parse failures and fall back to status text.
  }
  return response.statusText || "";
}
