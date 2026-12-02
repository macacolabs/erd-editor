// POST /mcp: MCP over Streamable HTTP, stateless (a fresh server per request, JSON responses, no SSE stream).
// Requests carry `Authorization: Bearer <token>`: an OAuth access token (claude.ai connectors) or a static token
// from the MCP settings (Claude Code / Desktop). These tokens never authorize the REST API.
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Db } from "./db.ts";
import type { Collab } from "./collab.ts";
import type { History } from "./history.ts";
import type { EditLocks } from "./edit-locks.ts";
import { sha256 } from "./auth.ts";
import { callTool, tools, type Scope } from "./mcp-tools.ts";

export interface McpAuth {
  user: { id: number; username: string };
  scopes: Set<Scope>;
  /** who holds an edit lock, as people see it */
  clientName: string;
  /** OAuth grant (absent for static tokens) */
  grantId?: number;
}

export const MCP_SCOPES = "erd:read erd:write";
const MAX_BODY = 4 * 1024 * 1024;

/** `${PUBLIC_URL}` without a trailing slash, or null when unset */
export const publicUrlFromEnv = () => process.env.PUBLIC_URL?.trim().replace(/\/+$/, "") || null;

export function bearerOf(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  const m = typeof h === "string" ? /^Bearer\s+(\S+)$/i.exec(h) : null;
  return m ? m[1] : null;
}

/** Static tokens issued in the MCP settings (`mcp_tokens`): full access for their owner. */
export function staticTokenAuth(db: Db) {
  return async (token: string): Promise<McpAuth | null> => {
    const rows = await db.query<{ id: number; label: string | null; user_id: number; username: string }>(
      `SELECT t.id, t.label, u.id AS user_id, u.username FROM mcp_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1`,
      [sha256(token)],
    );
    const t = rows[0];
    if (!t) return null;
    await db.query(
      `UPDATE mcp_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
      [t.id],
    );
    return { user: { id: t.user_id, username: t.username }, scopes: new Set<Scope>(["erd:read", "erd:write"]), clientName: t.label || "Claude Code" };
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("payload_too_large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

export function createMcpHandler(deps: {
  db: Db;
  collab: Collab;
  history: History;
  locks: EditLocks;
  authenticate: (bearer: string) => Promise<McpAuth | null>;
  publicUrl: () => string | null;
}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== "/mcp") return false;
    const base = deps.publicUrl();
    if (!base) {
      sendJson(res, 503, { error: "public_url_not_set", message: "set PUBLIC_URL to the address people use to reach this server" });
      return true;
    }
    const bearer = bearerOf(req);
    const auth = bearer ? await deps.authenticate(bearer) : null;
    if (!auth) {
      const challenge = `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="${MCP_SCOPES}"`;
      sendJson(res, 401, { error: bearer ? "invalid_token" : "unauthorized" }, {
        "www-authenticate": bearer ? `${challenge}, error="invalid_token"` : challenge,
      });
      return true;
    }
    if (req.method !== "POST") {
      // stateless: no server-initiated stream, no sessions to delete
      sendJson(res, 405, { error: "method_not_allowed" }, { allow: "POST" });
      return true;
    }
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (e) {
      sendJson(res, (e as Error).message === "payload_too_large" ? 413 : 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: (e as Error).message } });
      return true;
    }

    const ctx = { db: deps.db, collab: deps.collab, history: deps.history, locks: deps.locks, ...auth };
    const server = new McpServer({ name: "erd", version: "1.0.0" });
    for (const [name, tool] of Object.entries(tools)) {
      server.registerTool(name, { description: tool.description, inputSchema: tool.input }, async (args: unknown) => {
        const r = await callTool(ctx, name, args);
        // structured copy of the result for clients that read it (objects only, per the MCP spec)
        const structured = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : undefined;
        return { content: [{ type: "text" as const, text: r.text }], structuredContent: structured, isError: r.isError || undefined };
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    return true;
  };
}
