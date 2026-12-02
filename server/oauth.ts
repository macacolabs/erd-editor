// OAuth 2.1 authorization server for MCP clients (claude.ai custom connectors), per the MCP authorization spec:
// protected-resource and authorization-server metadata, dynamic client registration (RFC 7591), client ID metadata
// documents, authorization code + PKCE (S256), refresh token rotation, revocation (RFC 7009). People sign in with
// their ERD account and approve on the consent page (/oauth/consent). Issued tokens only work on /mcp.
import type { IncomingMessage, ServerResponse } from "node:http";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Db } from "./db.ts";
import type { Collab } from "./collab.ts";
import { randomToken, sha256 } from "./auth.ts";
import { clientIp, createLimiter } from "./rate-limit.ts";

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
  /** fetches a client ID metadata document (injectable for tests); the default refuses non-public addresses */
  fetchMetadata?: (url: string) => Promise<unknown>;
  now?: () => number;
}

const CIMD_TTL_MS = 24 * 3600_000;
const MAX_METADATA_BYTES = 64 * 1024;
const registerByIp = createLimiter(20, 60 * 60_000);

// ---------------- helpers ----------------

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
  const text = await res.text();
  if (Buffer.byteLength(text) > MAX_METADATA_BYTES) throw new Error("too large");
  return JSON.parse(text);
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
    let doc: unknown;
    try {
      doc = await fetchMetadata(clientId);
    } catch {
      return row ? rowToClient(row) : null;
    }
    const d = doc as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
    if (!d || d.client_id !== clientId || !Array.isArray(d.redirect_uris) || !d.redirect_uris.length || !d.redirect_uris.every(isAllowedRedirect))
      return null;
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
        revocation_endpoint_auth_methods_supported: ["none", "client_secret_post"],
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
      b = JSON.parse(await readBody(req));
    } catch {
      return oauthError(res, 400, "invalid_client_metadata", "body must be JSON");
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
    else if (isWellKnown) send(res, 404, { error: "not_found" });
    else send(res, 405, { error: "method_not_allowed" });
    return true;
  }

  return {
    handle,
    clients: { resolve: resolveClient },
  };
}

export type OAuth = ReturnType<typeof createOAuth>;
