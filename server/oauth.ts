// OAuth 2.1 authorization server for MCP clients (claude.ai custom connectors), per the MCP authorization spec:
// protected-resource and authorization-server metadata, dynamic client registration (RFC 7591), client ID metadata
// documents, authorization code + PKCE (S256), refresh token rotation, revocation (RFC 7009). People sign in with
// their ERD account and approve on the consent page (/oauth/consent). Issued tokens only work on /mcp.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Db } from "./db.ts";
import type { Collab } from "./collab.ts";
import { randomToken, sha256 } from "./auth.ts";
import { clientIp, createLimiter } from "./rate-limit.ts";
import type { McpAuth } from "./mcp.ts";
import type { Scope } from "./mcp-tools.ts";
import type { EditLocks } from "./edit-locks.ts";

export const SCOPES = ["erd:read", "erd:write"] as const;

export interface OAuthClient {
  id: string;
  kind: "dcr" | "cimd";
  name: string;
  redirectUris: string[];
  /** set for confidential (client_secret_post) DCR clients */
  secretHash: string | null;
}

export interface OAuthDeps {
  db: Db;
  collab: Collab;
  publicUrl: () => string | null;
  /** edit locks: disconnecting an app ends the editing sessions it holds */
  locks?: EditLocks | null;
  /** fetches a client ID metadata document (injectable for tests); the default refuses non-public addresses */
  fetchMetadata?: (url: string) => Promise<unknown>;
  now?: () => number;
  /** abuse limits for an internet-facing server (defaults: 60 authorize and 60 token calls per minute per address, 1000 waiting consents) */
  limits?: { authorizePerMin?: number; tokenPerMin?: number; maxPending?: number };
}

/** a client ID metadata document that failed to load is not fetched again for this long */
const CIMD_FAILURE_TTL_MS = 5 * 60_000;
const MAX_STATE = 1024;

const CIMD_TTL_MS = 24 * 3600_000;
const MAX_METADATA_BYTES = 64 * 1024;
const registerByIp = createLimiter(20, 60 * 60_000);

// ---------------- helpers ----------------

/** true when `origin` (an Origin header) is the origin of `url` (scheme, host and port; case and default ports ignored) */
export function sameOrigin(origin: string | undefined, url: string | null): boolean {
  if (!origin || !url) return false;
  try {
    return new URL(origin).origin === new URL(url).origin;
  } catch {
    return false;
  }
}

/** https anywhere, plain http only for a loopback host (native / local clients) */
export function isAllowedRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 2000) return false;
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** false for loopback, private, link-local, CGNAT (incl. Tailscale), multicast and reserved addresses */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPublicAddress(mapped[1]);
    if (s === "::" || s === "::1") return false;
    if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s)) return false;
    return true;
  }
  return false;
}

/** Default CIMD fetch: https only, every resolved address public, no redirects, 5 s, 64 KB. */
async function fetchPublicJson(url: string): Promise<unknown> {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("not https");
  const addrs = await lookup(u.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => !isPublicAddress(a.address))) throw new Error("not a public address");
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return JSON.parse(await readCapped(res, MAX_METADATA_BYTES));
}

/** The body as text, reading at most `max` bytes (a larger body is cancelled, not buffered). */
export async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error("too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    // metadata and token endpoints carry no cookies; browser-based MCP clients may call them
    "access-control-allow-origin": "*",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

const oauthError = (res: ServerResponse, status: number, error: string, description?: string) =>
  send(res, status, description ? { error, error_description: description } : { error });

function readBody(req: IncomingMessage, max = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// ---------------- the server ----------------

export function createOAuth(deps: OAuthDeps) {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const fetchMetadata = deps.fetchMetadata ?? fetchPublicJson;
  const authorizeByIp = createLimiter(deps.limits?.authorizePerMin ?? 60, 60_000, now);
  const tokenByIp = createLimiter(deps.limits?.tokenPerMin ?? 60, 60_000, now);
  const maxPending = deps.limits?.maxPending ?? 1000;
  /** CIMD URL → until when a failed fetch is remembered */
  const cimdFailures = new Map<string, number>();
  /** count a call against `limiter` for this address; false = over the limit */
  const allow = (limiter: ReturnType<typeof createLimiter>, req: IncomingMessage) => {
    const ip = clientIp(req.headers, req.socket.remoteAddress);
    if (!limiter.allowed(ip)) return false;
    limiter.hit(ip);
    return true;
  };

  const rowToClient = (r: { id: string; kind: "dcr" | "cimd"; name: string; redirect_uris: string[]; secret_hash: string | null }): OAuthClient => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    redirectUris: r.redirect_uris,
    secretHash: r.secret_hash,
  });

  /** A registered client, or a client ID metadata document fetched (and cached for a day) from its URL. */
  async function resolveClient(clientId: string): Promise<OAuthClient | null> {
    if (!clientId || clientId.length > 2000) return null;
    const [row] = await db.query<{ id: string; kind: "dcr" | "cimd"; name: string; redirect_uris: string[]; secret_hash: string | null; fetched_at: string | null }>(
      `SELECT id, kind, name, redirect_uris, secret_hash, fetched_at FROM oauth_clients WHERE id = $1`,
      [clientId],
    );
    if (row && (row.kind === "dcr" || (row.fetched_at && now() - new Date(row.fetched_at).getTime() < CIMD_TTL_MS))) return rowToClient(row);
    if (!clientId.startsWith("https://")) return null;
    // a document that failed recently is not fetched again (each attempt is an outbound request)
    const failedUntil = cimdFailures.get(clientId);
    if (failedUntil !== undefined && failedUntil > now()) return row ? rowToClient(row) : null;
    const failed = () => {
      if (cimdFailures.size > 10_000) cimdFailures.clear();
      cimdFailures.set(clientId, now() + CIMD_FAILURE_TTL_MS);
      return row ? rowToClient(row) : null;
    };
    let doc: unknown;
    try {
      doc = await fetchMetadata(clientId);
    } catch {
      return failed();
    }
    const d = doc as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
    if (!d || d.client_id !== clientId || !Array.isArray(d.redirect_uris) || !d.redirect_uris.length || !d.redirect_uris.every(isAllowedRedirect)) {
      failed();
      return null;
    }
    const name = typeof d.client_name === "string" && d.client_name.trim() ? d.client_name.trim().slice(0, 200) : new URL(clientId).host;
    const [saved] = await db.query<{ id: string; kind: "dcr" | "cimd"; name: string; redirect_uris: string[]; secret_hash: string | null }>(
      `INSERT INTO oauth_clients (id, kind, name, redirect_uris, metadata, fetched_at) VALUES ($1, 'cimd', $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET name = $2, redirect_uris = $3, metadata = $4, fetched_at = $5
       RETURNING id, kind, name, redirect_uris, secret_hash`,
      [clientId, name, JSON.stringify(d.redirect_uris), JSON.stringify(doc), new Date(now()).toISOString()],
    );
    return rowToClient(saved);
  }

  function metadata(base: string) {
    return {
      resource: {
        resource: `${base}/mcp`,
        authorization_servers: [base],
        scopes_supported: [...SCOPES],
        bearer_methods_supported: ["header"],
        resource_name: "ERD editor",
      },
      server: {
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        revocation_endpoint: `${base}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        revocation_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
        scopes_supported: [...SCOPES],
        client_id_metadata_document_supported: true,
      },
    };
  }

  async function register(req: IncomingMessage, res: ServerResponse) {
    const ip = clientIp(req.headers, req.socket.remoteAddress);
    if (!registerByIp.allowed(ip)) return oauthError(res, 429, "too_many_requests");
    registerByIp.hit(ip);
    let b: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(await readBody(req));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
      b = parsed as Record<string, unknown>;
    } catch {
      return oauthError(res, 400, "invalid_client_metadata", "body must be a JSON object");
    }
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(isAllowedRedirect))
      return oauthError(res, 400, "invalid_redirect_uri", "redirect_uris: https URLs (or http on localhost)");
    const method = b.token_endpoint_auth_method ?? "none";
    if (method !== "none" && method !== "client_secret_post") return oauthError(res, 400, "invalid_client_metadata", "token_endpoint_auth_method");
    const name = typeof b.client_name === "string" && b.client_name.trim() ? b.client_name.trim().slice(0, 200) : "MCP client";
    const id = `dcr_${randomToken(18)}`;
    const secret = method === "client_secret_post" ? randomToken(32) : null;
    await db.query(
      `INSERT INTO oauth_clients (id, kind, name, redirect_uris, secret_hash, metadata) VALUES ($1, 'dcr', $2, $3, $4, $5)`,
      [id, name, JSON.stringify(uris), secret ? sha256(secret) : null, JSON.stringify(b)],
    );
    send(res, 201, {
      client_id: id,
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    });
  }

  // ---------- authorization request → consent ----------

  interface PendingRequest {
    client: OAuthClient;
    redirectUri: string;
    codeChallenge: string;
    state: string | null;
    scopes: Scope[];
    resource: string;
    expiresAt: number;
  }
  /** consent requests waiting for the user, by random id (one process; a restart only asks to sign in again) */
  const pending = new Map<string, PendingRequest>();
  const prune = () => {
    for (const [id, p] of pending) if (p.expiresAt <= now()) pending.delete(id);
  };

  const errorPage = (res: ServerResponse, message: string, status = 400) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>Authorization error</title><body style="font-family:sans-serif;padding:2rem"><h1>Cannot connect</h1><p>${message
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")}</p></body>`,
    );
  };

  const withParams = (uri: string, params: Record<string, string | null>) => {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
    return u.toString();
  };

  async function authorize(req: IncomingMessage, res: ServerResponse, base: string) {
    if (!allow(authorizeByIp, req)) return send(res, 429, { error: "too_many_requests" });
    const q = new URL(req.url ?? "/", "http://localhost").searchParams;
    const clientId = q.get("client_id") ?? "";
    const client = await resolveClient(clientId);
    // unknown client or redirect: never redirect anywhere (open redirect)
    if (!client) return errorPage(res, "Unknown client. Add the connector again.");
    const redirectUri = q.get("redirect_uri") ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
    if (!client.redirectUris.includes(redirectUri)) return errorPage(res, "The redirect address does not belong to this client.");
    const rawState = q.get("state");
    // a huge state is not echoed back or kept
    const state = rawState !== null && rawState.length > MAX_STATE ? null : rawState;
    const back = (error: string, description: string) => {
      res.writeHead(302, { location: withParams(redirectUri, { error, error_description: description, state, iss: base }), "cache-control": "no-store" });
      res.end();
    };
    if (state === null && rawState !== null) return back("invalid_request", `state longer than ${MAX_STATE} characters`);
    if (q.get("response_type") !== "code") return back("unsupported_response_type", "only response_type=code");
    const challenge = q.get("code_challenge") ?? "";
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge))
      return back("invalid_request", "PKCE with code_challenge_method=S256 is required");
    const resource = q.get("resource") ?? `${base}/mcp`;
    if (resource !== `${base}/mcp` && resource !== base) return back("invalid_target", `resource must be ${base}/mcp`);
    const requested = (q.get("scope") ?? SCOPES.join(" ")).split(/\s+/).filter(Boolean);
    if (!requested.every((s) => (SCOPES as readonly string[]).includes(s))) return back("invalid_scope", `scopes: ${SCOPES.join(" ")}`);
    const scopes = SCOPES.filter((s) => s === "erd:read" || requested.includes(s));
    prune();
    // consent requests wait in memory: refuse new ones rather than grow without bound
    if (pending.size >= maxPending) return errorPage(res, "Too many sign-in requests are waiting. Try again in a few minutes.", 503);
    const id = randomToken(24);
    pending.set(id, { client, redirectUri, codeChallenge: challenge, state, scopes, resource: `${base}/mcp`, expiresAt: now() + 10 * 60_000 });
    res.writeHead(302, { location: `/oauth/consent?request=${encodeURIComponent(id)}`, "cache-control": "no-store" });
    res.end();
  }

  const consent = {
    /** what the consent page shows; null when the request is unknown or expired */
    describe(requestId: string, user: { username: string } | null) {
      prune();
      const p = pending.get(requestId);
      if (!p) return null;
      return {
        clientName: p.client.name,
        clientHost: new URL(p.client.kind === "cimd" ? p.client.id : p.redirectUri).host,
        registered: p.client.kind,
        scopes: p.scopes,
        user: user ? { username: user.username } : null,
      };
    },
    /** the user's answer: a redirect back to the client with a code (or access_denied); throws "invalid_request" */
    async decide(requestId: string, user: { id: number }, approve: boolean, scopes: unknown): Promise<{ redirect: string }> {
      prune();
      const p = pending.get(requestId);
      if (!p) throw new Error("invalid_request");
      const base = deps.publicUrl() ?? "";
      if (!approve) {
        pending.delete(requestId);
        return { redirect: withParams(p.redirectUri, { error: "access_denied", state: p.state, iss: base }) };
      }
      const chosen = Array.isArray(scopes) ? scopes : [];
      if (!chosen.every((s) => p.scopes.includes(s as Scope))) throw new Error("invalid_scope");
      pending.delete(requestId);
      const granted = SCOPES.filter((s) => s === "erd:read" || chosen.includes(s));
      const [g] = await db.query<{ id: number }>(
        `INSERT INTO oauth_grants (user_id, client_id, scope, resource) VALUES ($1, $2, $3, $4) RETURNING id`,
        [user.id, p.client.id, granted.join(" "), p.resource],
      );
      const code = randomToken(32);
      await db.query(
        `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope, grant_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [sha256(code), p.client.id, user.id, p.redirectUri, p.codeChallenge, p.resource, granted.join(" "), g.id, new Date(now() + 60_000).toISOString()],
      );
      return { redirect: withParams(p.redirectUri, { code, state: p.state, iss: base }) };
    },
  };

  // ---------- tokens ----------

  const accessTtlMs = () => Math.max(1, Number(process.env.MCP_ACCESS_TTL_MIN ?? 60)) * 60_000;
  const refreshTtlMs = () => Math.max(1, Number(process.env.MCP_REFRESH_TTL_DAYS ?? 30)) * 86400_000;
  /** end a grant; editing sessions that came through it end too */
  const revokeGrant = async (grantId: number) => {
    await db.query(`UPDATE oauth_grants SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [grantId]);
    deps.locks?.releaseWhere((h) => h.grantId === grantId);
  };

  async function issue(grantId: number, scope: string) {
    const access = `erd_at_${randomToken(32)}`;
    const refresh = `erd_rt_${randomToken(32)}`;
    await db.query(`INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES ($1, $2, 'access', $3), ($4, $2, 'refresh', $5)`, [
      sha256(access),
      grantId,
      new Date(now() + accessTtlMs()).toISOString(),
      sha256(refresh),
      new Date(now() + refreshTtlMs()).toISOString(),
    ]);
    return { access_token: access, token_type: "Bearer", expires_in: Math.floor(accessTtlMs() / 1000), refresh_token: refresh, scope };
  }

  const pkceMatches = (verifier: string, challenge: string) =>
    /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && createHash("sha256").update(verifier).digest("base64url") === challenge;

  async function parseForm(req: IncomingMessage): Promise<Record<string, string>> {
    const raw = await readBody(req);
    if ((req.headers["content-type"] ?? "").includes("application/json")) {
      const j = JSON.parse(raw) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, String(v)]));
    }
    return Object.fromEntries(new URLSearchParams(raw));
  }

  /** client_id (+ client_secret for confidential clients); null when authentication fails */
  async function authClient(f: Record<string, string>) {
    const client = await resolveClient(f.client_id ?? "");
    if (!client) return null;
    if (client.secretHash && (!f.client_secret || sha256(f.client_secret) !== client.secretHash)) return null;
    return client;
  }

  async function tokenEndpoint(req: IncomingMessage, res: ServerResponse) {
    if (!allow(tokenByIp, req)) return oauthError(res, 429, "too_many_requests");
    let f: Record<string, string>;
    try {
      f = await parseForm(req);
    } catch {
      return oauthError(res, 400, "invalid_request", "form body expected");
    }
    const client = await authClient(f);
    if (!client) return oauthError(res, 401, "invalid_client");
    const base = deps.publicUrl() ?? "";

    if (f.grant_type === "authorization_code") {
      const [c] = await db.query<{ client_id: string; redirect_uri: string; code_challenge: string; resource: string; scope: string; grant_id: number; expires_at: string; used_at: string | null }>(
        `SELECT client_id, redirect_uri, code_challenge, resource, scope, grant_id, expires_at, used_at FROM oauth_codes WHERE code_hash = $1`,
        [sha256(f.code ?? "")],
      );
      if (!c || c.client_id !== client.id) return oauthError(res, 400, "invalid_grant", "unknown code");
      if (c.used_at) {
        // a code presented twice may have been intercepted: end what it granted
        await revokeGrant(c.grant_id);
        return oauthError(res, 400, "invalid_grant", "code already used");
      }
      if (new Date(c.expires_at).getTime() <= now()) return oauthError(res, 400, "invalid_grant", "code expired");
      if ((f.redirect_uri ?? c.redirect_uri) !== c.redirect_uri) return oauthError(res, 400, "invalid_grant", "redirect_uri mismatch");
      if (!pkceMatches(f.code_verifier ?? "", c.code_challenge)) return oauthError(res, 400, "invalid_grant", "code_verifier does not match");
      if (f.resource && f.resource !== c.resource && f.resource !== base) return oauthError(res, 400, "invalid_target");
      const used = await db.query(`UPDATE oauth_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL RETURNING code_hash`, [sha256(f.code)]);
      if (!used.length) {
        await revokeGrant(c.grant_id);
        return oauthError(res, 400, "invalid_grant", "code already used");
      }
      const [g] = await db.query<{ revoked_at: string | null }>(`SELECT revoked_at FROM oauth_grants WHERE id = $1`, [c.grant_id]);
      if (!g || g.revoked_at) return oauthError(res, 400, "invalid_grant", "access was withdrawn");
      return send(res, 200, await issue(c.grant_id, c.scope));
    }

    if (f.grant_type === "refresh_token") {
      const hash = sha256(f.refresh_token ?? "");
      const [t] = await db.query<{ grant_id: number; expires_at: string; used_at: string | null; client_id: string; scope: string; resource: string; revoked_at: string | null }>(
        `SELECT t.grant_id, t.expires_at, t.used_at, g.client_id, g.scope, g.resource, g.revoked_at
         FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = $1 AND t.kind = 'refresh'`,
        [hash],
      );
      if (!t || t.client_id !== client.id || t.revoked_at) return oauthError(res, 400, "invalid_grant");
      if (new Date(t.expires_at).getTime() <= now()) return oauthError(res, 400, "invalid_grant", "refresh token expired");
      if (f.resource && f.resource !== t.resource && f.resource !== base) return oauthError(res, 400, "invalid_target");
      if (t.used_at) {
        // one retry right after a lost response is fine; a late or repeated replay means the token leaked
        if (now() - new Date(t.used_at).getTime() <= 30_000) {
          const first = await db.query(`UPDATE oauth_tokens SET grace_used_at = $2 WHERE token_hash = $1 AND grace_used_at IS NULL RETURNING token_hash`, [
            hash,
            new Date(now()).toISOString(),
          ]);
          if (first.length) return send(res, 200, await issue(t.grant_id, t.scope));
        }
        await revokeGrant(t.grant_id);
        return oauthError(res, 400, "invalid_grant", "refresh token reused");
      }
      await db.query(`UPDATE oauth_tokens SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL`, [hash, new Date(now()).toISOString()]);
      return send(res, 200, await issue(t.grant_id, t.scope));
    }
    return oauthError(res, 400, "unsupported_grant_type");
  }

  async function revokeEndpoint(req: IncomingMessage, res: ServerResponse) {
    if (!allow(tokenByIp, req)) return oauthError(res, 429, "too_many_requests");
    let f: Record<string, string> = {};
    try {
      f = await parseForm(req);
    } catch {
      // RFC 7009: answer 200 regardless
    }
    const [t] = await db.query<{ grant_id: number }>(`SELECT grant_id FROM oauth_tokens WHERE token_hash = $1`, [sha256(f.token ?? "")]);
    if (t) await revokeGrant(t.grant_id);
    send(res, 200, {});
  }

  /** /mcp: an unexpired access token of a live grant issued for this server's resource */
  async function authenticate(bearer: string): Promise<McpAuth | null> {
    if (!bearer.startsWith("erd_at_")) return null;
    const base = deps.publicUrl();
    if (!base) return null;
    const [t] = await db.query<{ grant_id: number; expires_at: string; scope: string; resource: string; revoked_at: string | null; user_id: number; username: string; client_name: string; last_used_at: string | null }>(
      `SELECT t.grant_id, t.expires_at, g.scope, g.resource, g.revoked_at, u.id AS user_id, u.username, c.name AS client_name, g.last_used_at
       FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id JOIN oauth_clients c ON c.id = g.client_id
       WHERE t.token_hash = $1 AND t.kind = 'access'`,
      [sha256(bearer)],
    );
    if (!t || t.revoked_at || new Date(t.expires_at).getTime() <= now() || t.resource !== `${base}/mcp`) return null;
    if (!t.last_used_at || now() - new Date(t.last_used_at).getTime() > 60_000)
      await db.query(`UPDATE oauth_grants SET last_used_at = $2 WHERE id = $1`, [t.grant_id, new Date(now()).toISOString()]);
    const scopes = new Set(t.scope.split(" ").filter((s): s is Scope => (SCOPES as readonly string[]).includes(s)));
    return { user: { id: t.user_id, username: t.username }, scopes, clientName: t.client_name, grantId: t.grant_id };
  }

  const grants = {
    list: (userId: number) =>
      db.query(
        `SELECT g.id, c.name AS "clientName", c.kind, g.scope, g.created_at AS "createdAt", g.last_used_at AS "lastUsedAt"
         FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
         WHERE g.user_id = $1 AND g.revoked_at IS NULL ORDER BY g.created_at DESC`,
        [userId],
      ),
    async revoke(userId: number, grantId: number) {
      const rows = await db.query(`UPDATE oauth_grants SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [grantId, userId]);
      if (rows.length) deps.locks?.releaseWhere((h) => h.grantId === grantId);
      return rows.length > 0;
    },
  };

  /** Handles /.well-known/oauth-* and /oauth/* (except the consent page, served by Next). */
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const isWellKnown = path.startsWith("/.well-known/oauth-");
    const isOauth = path === "/oauth/register" || path === "/oauth/token" || path === "/oauth/revoke" || path === "/oauth/authorize";
    if (!isWellKnown && !isOauth) return false;
    const base = deps.publicUrl();
    if (!base) {
      send(res, 503, { error: "public_url_not_set" });
      return true;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, authorization, mcp-protocol-version",
      });
      res.end();
      return true;
    }
    const m = metadata(base);
    if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") send(res, 200, m.resource);
    else if (path === "/.well-known/oauth-authorization-server") send(res, 200, m.server);
    else if (path === "/oauth/register" && req.method === "POST") await register(req, res);
    else if (path === "/oauth/authorize" && req.method === "GET") await authorize(req, res, base);
    else if (path === "/oauth/token" && req.method === "POST") await tokenEndpoint(req, res);
    else if (path === "/oauth/revoke" && req.method === "POST") await revokeEndpoint(req, res);
    else if (isWellKnown) send(res, 404, { error: "not_found" });
    else send(res, 405, { error: "method_not_allowed" });
    return true;
  }

  /** daily housekeeping: spent codes, expired tokens, grants revoked more than 30 days ago */
  async function cleanup() {
    const day = new Date(now() - 86400_000).toISOString();
    await db.query(`DELETE FROM oauth_codes WHERE expires_at < $1`, [day]);
    await db.query(`DELETE FROM oauth_tokens WHERE expires_at < $1`, [new Date(now()).toISOString()]);
    await db.query(`DELETE FROM oauth_grants WHERE revoked_at < $1`, [new Date(now() - 30 * 86400_000).toISOString()]);
  }

  return {
    handle,
    authenticate,
    cleanup,
    consent,
    grants,
    publicUrl: deps.publicUrl,
    clients: { resolve: resolveClient },
  };
}

export type OAuth = ReturnType<typeof createOAuth>;
