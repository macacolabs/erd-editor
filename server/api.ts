// REST endpoints under /api (docs/collab-protocol.md).
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "./db.ts";
import {
  createSession,
  destroySession,
  hashPassword,
  parseCookies,
  randomToken,
  SESSION_COOKIE,
  sessionCookie,
  sha256,
  userFromRequest,
  verifyPassword,
  type User,
} from "./auth.ts";
import { activeShare, createPersonalWorkspace, personalWorkspaceId } from "./access.ts";
import { VersionConflict, type Collab } from "./collab.ts";
import { createHistory, type History } from "./history.ts";
import { clientIp, createLimiter } from "./rate-limit.ts";

// sign-in: 10 failures per 15 min per account and 30 per IP; sign-up: 10 per hour per IP
const loginByUser = createLimiter(10, 15 * 60_000);
const loginByIp = createLimiter(30, 15 * 60_000);
const registerByIp = createLimiter(10, 60 * 60_000);
import { fromFile, isDiagramFile, toFile, type EditorDoc } from "./doc-format.ts";
import { checkDiagramFile } from "../src/components/erd/file-format.ts";

const MAX_BODY = 8 * 1024 * 1024;
const USERNAME = /^[A-Za-z0-9_.-]{3,32}$/;

class HttpError extends Error {
  status: number;
  retryAfter?: number;
  /** what exactly was wrong (validation), sent as `detail` */
  detail?: string;
  constructor(status: number, code: string, extra?: number | string) {
    super(code);
    this.status = status;
    if (typeof extra === "number") this.retryAfter = extra;
    else this.detail = extra;
  }
}

const tooMany = (seconds: number) => new HttpError(429, "too_many_attempts", seconds);

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  db: Db;
  collab: Collab;
  history: History;
  params: string[];
  body: () => Promise<Record<string, unknown>>;
  user: () => Promise<User>;
  secure: boolean;
  ip: string;
}

type Handler = (c: Ctx) => Promise<unknown>;

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "payload_too_large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
        resolve(v as Record<string, unknown>);
      } catch {
        reject(new HttpError(400, "invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);
const optLabel = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 100) : null);
const intParam = (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(404, "not_found");
  return n;
};

/** A diagram of the signed-in user; trashed ones only with `trashed`. */
async function ownDiagram(c: Ctx, idParam: string, trashed = false) {
  const user = await c.user();
  const id = intParam(idParam);
  const rows = await c.db.query<{ id: number }>(
    `SELECT id FROM diagrams WHERE id = $1 AND owner_id = $2 AND deleted_at IS ${trashed ? "NOT NULL" : "NULL"}`,
    [id, user.id],
  );
  if (!rows[0]) throw new HttpError(404, "not_found");
  return { user, id };
}

const VERSION_COLS = `v.id, v.version, v.reason, v.label, v.created_at, u.username,
  COALESCE(jsonb_array_length(v.data->'entities'), 0) AS entity_count`;

async function login(c: Ctx, user: User) {
  const token = await createSession(c.db, user.id);
  c.res.setHeader("Set-Cookie", sessionCookie(token, c.secure));
  return { id: user.id, username: user.username };
}

const DIAGRAM_META = `id, name, created_at, updated_at`;
const SHARE_COLS = `id, token, label, role, created_at, last_used_at, expires_at`;
const SHARE_ACTIVE = `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`;

const routes: [string, RegExp, Handler][] = [
  [
    "POST",
    /^\/api\/auth\/register$/,
    async (c) => {
      if (!registerByIp.allowed(c.ip)) throw tooMany(registerByIp.retryAfter(c.ip));
      registerByIp.hit(c.ip);
      const b = await c.body();
      const username = typeof b.username === "string" ? b.username.trim() : "";
      const password = typeof b.password === "string" ? b.password : "";
      if (!USERNAME.test(username) || password.length < 8 || password.length > 200) throw new HttpError(400, "invalid_input");
      const exists = await c.db.query(`SELECT 1 FROM users WHERE lower(username) = lower($1)`, [username]);
      if (exists.length) throw new HttpError(409, "username_taken");
      const passwordHash = await hashPassword(password);
      const user = await c.db.transaction(async (q) => {
        const [u] = await q<User>(`INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username`, [
          username,
          passwordHash,
        ]);
        await createPersonalWorkspace(q, u.id, u.username);
        return u;
      });
      return login(c, user);
    },
  ],
  [
    "POST",
    /^\/api\/auth\/login$/,
    async (c) => {
      const b = await c.body();
      const username = typeof b.username === "string" ? b.username.trim() : "";
      const password = typeof b.password === "string" ? b.password : "";
      const userKey = username.toLowerCase();
      if (!loginByUser.allowed(userKey)) throw tooMany(loginByUser.retryAfter(userKey));
      if (!loginByIp.allowed(c.ip)) throw tooMany(loginByIp.retryAfter(c.ip));
      const [row] = await c.db.query<User & { password_hash: string }>(
        `SELECT id, username, password_hash FROM users WHERE lower(username) = lower($1)`,
        [username],
      );
      if (!row || !(await verifyPassword(password, row.password_hash))) {
        loginByUser.hit(userKey);
        loginByIp.hit(c.ip);
        throw new HttpError(401, "invalid_credentials");
      }
      loginByUser.reset(userKey);
      return login(c, { id: row.id, username: row.username });
    },
  ],
  [
    "POST",
    /^\/api\/auth\/logout$/,
    async (c) => {
      const token = parseCookies(c.req)[SESSION_COOKIE];
      await destroySession(c.db, token);
      // connections opened with this session lose access right away
      if (token) {
        const hash = sha256(token);
        c.collab.dropClients((x) => x.sessionHash === hash, "signed out");
      }
      c.res.setHeader("Set-Cookie", sessionCookie(null, c.secure));
      return { ok: true };
    },
  ],
  [
    "GET",
    /^\/api\/auth\/me$/,
    async (c) => {
      const { id, username } = await c.user();
      return { id, username };
    },
  ],
  [
    "GET",
    /^\/api\/diagrams$/,
    async (c) => {
      const user = await c.user();
      return c.db.query(`SELECT ${DIAGRAM_META} FROM diagrams WHERE owner_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC`, [user.id]);
    },
  ],
  [
    "POST",
    /^\/api\/diagrams$/,
    async (c) => {
      const user = await c.user();
      const b = await c.body();
      const name = str(b.name);
      if (!name) throw new HttpError(400, "invalid_input");
      const checked = checkDiagramFile(b.data);
      if (!checked.ok) throw new HttpError(400, checked.code === "unsupported_version" ? "unsupported_version" : "invalid_document", checked.detail);
      const workspaceId = await personalWorkspaceId(c.db.query, user.id);
      const [row] = await c.db.query(
        `INSERT INTO diagrams (owner_id, workspace_id, name, data) VALUES ($1, $2, $3, $4) RETURNING ${DIAGRAM_META}`,
        [user.id, workspaceId, name, JSON.stringify(checked.file)],
      );
      return row;
    },
  ],
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      const [row] = await c.db.query<Record<string, unknown>>(`SELECT ${DIAGRAM_META} FROM diagrams WHERE id = $1`, [id]);
      const live = await c.collab.current(id);
      return { ...row, data: live ? toFile(live.doc) : null, version: live?.version ?? 0 };
    },
  ],
  [
    "PUT",
    /^\/api\/diagrams\/([^/]+)$/,
    async (c) => {
      const { id, user } = await ownDiagram(c, c.params[0]);
      const b = await c.body();
      const checked = checkDiagramFile(b.data);
      if (!checked.ok) throw new HttpError(400, checked.code === "unsupported_version" ? "unsupported_version" : "invalid_document", checked.detail);
      const name = b.name === undefined ? null : str(b.name);
      if (b.name !== undefined && !name) throw new HttpError(400, "invalid_input");
      const baseVersion = b.baseVersion === undefined ? undefined : Number(b.baseVersion);
      if (baseVersion !== undefined && !Number.isSafeInteger(baseVersion)) throw new HttpError(400, "invalid_input");
      let version: number;
      try {
        version = await c.collab.commitDoc(id, checked.doc as unknown as EditorDoc, { baseVersion, userId: user.id });
      } catch (e) {
        if (e instanceof VersionConflict) throw new HttpError(409, "version_conflict");
        throw e;
      }
      const [row] = await c.db.query<Record<string, unknown>>(
        `UPDATE diagrams SET name = COALESCE($2, name), updated_at = now() WHERE id = $1 RETURNING id, name, updated_at`,
        [id, name],
      );
      return { ...row, version };
    },
  ],
  [
    "PATCH",
    /^\/api\/diagrams\/([^/]+)$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      const name = str((await c.body()).name);
      if (!name) throw new HttpError(400, "invalid_input");
      const [row] = await c.db.query(
        `UPDATE diagrams SET name = $2, updated_at = now() WHERE id = $1 RETURNING id, name, updated_at`,
        [id, name],
      );
      return row;
    },
  ],
  [
    "DELETE",
    /^\/api\/diagrams\/([^/]+)$/,
    async (c) => {
      // to the trash: restorable until the retention period ends
      const { id } = await ownDiagram(c, c.params[0]);
      await c.db.query(`UPDATE diagrams SET deleted_at = now() WHERE id = $1`, [id]);
      c.collab.closeRoom(id);
      return { ok: true };
    },
  ],
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)\/shares$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      return c.db.query(
        `SELECT ${SHARE_COLS} FROM diagram_shares WHERE diagram_id = $1 AND ${SHARE_ACTIVE} ORDER BY created_at DESC`,
        [id],
      );
    },
  ],
  [
    "POST",
    /^\/api\/diagrams\/([^/]+)\/shares$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      const b = await c.body();
      if (b.role !== "viewer" && b.role !== "editor") throw new HttpError(400, "invalid_input");
      // optional lifetime in days (1..365); none = until revoked
      const days = b.expiresInDays === undefined || b.expiresInDays === null ? null : Number(b.expiresInDays);
      if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) throw new HttpError(400, "invalid_input");
      const [row] = await c.db.query(
        `INSERT INTO diagram_shares (diagram_id, token, role, label, expires_at)
         VALUES ($1, $2, $3, $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END)
         RETURNING ${SHARE_COLS}`,
        [id, randomToken(18), b.role, optLabel(b.label), days],
      );
      return row;
    },
  ],
  [
    "DELETE",
    /^\/api\/diagrams\/([^/]+)\/shares\/([^/]+)$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      const rows = await c.db.query(
        `UPDATE diagram_shares SET revoked_at = now() WHERE id = $1 AND diagram_id = $2 AND revoked_at IS NULL RETURNING id`,
        [intParam(c.params[1]), id],
      );
      if (!rows.length) throw new HttpError(404, "not_found");
      // people who joined through this link lose access right away
      const shareId = intParam(c.params[1]);
      c.collab.dropClients((x) => x.diagramId === id && x.shareId === shareId, "share link revoked");
      return { ok: true };
    },
  ],
  [
    "GET",
    /^\/api\/shared\/([^/]+)$/,
    async (c) => {
      const user = await c.user();
      const share = await activeShare(c.db, decodeURIComponent(c.params[0]));
      if (!share) throw new HttpError(403, "invalid_or_revoked_share");
      await c.db.query(`UPDATE diagram_shares SET last_used_at = now() WHERE id = $1`, [share.id]);
      const [d] = await c.db.query<{ id: number; name: string; data: unknown; owner_id: number }>(
        `SELECT id, name, data, owner_id FROM diagrams WHERE id = $1 AND deleted_at IS NULL`,
        [share.diagram_id],
      );
      if (!d) throw new HttpError(403, "invalid_or_revoked_share");
      return { id: d.id, name: d.name, role: d.owner_id === user.id ? "owner" : share.role, data: d.data };
    },
  ],
  // ---- version history ----
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)\/versions$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      return c.db.query(
        `SELECT ${VERSION_COLS} FROM diagram_versions v LEFT JOIN users u ON u.id = v.user_id
         WHERE v.diagram_id = $1 ORDER BY v.created_at DESC, v.id DESC`,
        [id],
      );
    },
  ],
  [
    "POST",
    /^\/api\/diagrams\/([^/]+)\/versions$/,
    async (c) => {
      const { id, user } = await ownDiagram(c, c.params[0]);
      const label = optLabel((await c.body()).label);
      const cur = await c.collab.current(id);
      if (!cur) throw new HttpError(404, "not_found");
      const vid = await c.history.checkpoint(id, cur.version, toFile(cur.doc), "manual", user.id, label);
      const [row] = await c.db.query(`SELECT ${VERSION_COLS} FROM diagram_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.id = $1`, [vid]);
      return row;
    },
  ],
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)\/versions\/([^/]+)$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0]);
      const [row] = await c.db.query(
        `SELECT ${VERSION_COLS}, v.data FROM diagram_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.id = $1 AND v.diagram_id = $2`,
        [intParam(c.params[1]), id],
      );
      if (!row) throw new HttpError(404, "not_found");
      return row;
    },
  ],
  [
    "POST",
    /^\/api\/diagrams\/([^/]+)\/versions\/([^/]+)\/restore$/,
    async (c) => {
      const { id, user } = await ownDiagram(c, c.params[0]);
      const [v] = await c.db.query<{ data: unknown; version: string }>(
        `SELECT data, version FROM diagram_versions WHERE id = $1 AND diagram_id = $2`,
        [intParam(c.params[1]), id],
      );
      if (!v || !isDiagramFile(v.data)) throw new HttpError(404, "not_found");
      const cur = await c.collab.current(id);
      if (!cur) throw new HttpError(404, "not_found");
      // the state being replaced stays in the history, so a restore can itself be undone
      const before = await c.history.checkpoint(id, cur.version, toFile(cur.doc), "before_restore", user.id, null);
      const version = await c.collab.commitDoc(id, fromFile(v.data), { userId: user.id });
      const restored = await c.history.checkpoint(id, version, v.data, "restore", user.id, `v${v.version}`);
      await c.db.query(`UPDATE diagrams SET updated_at = now() WHERE id = $1`, [id]);
      return { version, beforeRestoreId: before, restoredId: restored };
    },
  ],
  // ---- trash ----
  [
    "GET",
    /^\/api\/trash$/,
    async (c) => {
      const user = await c.user();
      return c.db.query(
        `SELECT ${DIAGRAM_META}, deleted_at, deleted_at + make_interval(days => $2) AS purge_at
         FROM diagrams WHERE owner_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
        [user.id, c.history.policy.trashDays || 36500],
      );
    },
  ],
  [
    "POST",
    /^\/api\/trash\/([^/]+)\/restore$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0], true);
      const [row] = await c.db.query(`UPDATE diagrams SET deleted_at = NULL WHERE id = $1 RETURNING ${DIAGRAM_META}`, [id]);
      return row;
    },
  ],
  [
    "DELETE",
    /^\/api\/trash\/([^/]+)$/,
    async (c) => {
      const { id } = await ownDiagram(c, c.params[0], true);
      await c.db.query(`DELETE FROM diagrams WHERE id = $1`, [id]);
      return { ok: true };
    },
  ],
  [
    "GET",
    /^\/api\/mcp-tokens$/,
    async (c) => {
      const user = await c.user();
      return c.db.query(
        `SELECT id, label, created_at, last_used_at FROM mcp_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
        [user.id],
      );
    },
  ],
  [
    "POST",
    /^\/api\/mcp-tokens$/,
    async (c) => {
      const user = await c.user();
      const token = `erd_${randomToken(24)}`;
      const [row] = await c.db.query(
        `INSERT INTO mcp_tokens (user_id, token_hash, label) VALUES ($1, $2, $3) RETURNING id, label, created_at, last_used_at`,
        [user.id, sha256(token), optLabel((await c.body()).label)],
      );
      return { ...row, token };
    },
  ],
  [
    "DELETE",
    /^\/api\/mcp-tokens\/([^/]+)$/,
    async (c) => {
      const user = await c.user();
      const rows = await c.db.query(`DELETE FROM mcp_tokens WHERE id = $1 AND user_id = $2 RETURNING id`, [
        intParam(c.params[0]),
        user.id,
      ]);
      if (!rows.length) throw new HttpError(404, "not_found");
      return { ok: true };
    },
  ],
];

function json(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

/** Handle /api/* requests. Returns false for paths that are not API routes. */
export function createApi(db: Db, collab: Collab, log: (msg: string) => void = () => {}, history: History = createHistory(db)) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) return false;
    const pathMatches = routes.filter(([, re]) => re.test(url.pathname));
    const route = pathMatches.find(([m]) => m === req.method);
    if (!route) {
      json(res, pathMatches.length ? 405 : 404, { error: pathMatches.length ? "method_not_allowed" : "not_found" });
      return true;
    }
    const params = (route[1].exec(url.pathname) ?? []).slice(1);
    let cachedUser: User | null | undefined;
    const ctx: Ctx = {
      req,
      res,
      db,
      collab,
      history,
      params,
      body: () => readBody(req),
      user: async () => {
        if (cachedUser === undefined) cachedUser = await userFromRequest(db, req);
        if (!cachedUser) throw new HttpError(401, "unauthorized");
        return cachedUser;
      },
      secure: req.headers["x-forwarded-proto"] === "https",
      ip: clientIp(req.headers, req.socket.remoteAddress),
    };
    try {
      json(res, 200, await route[2](ctx));
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.retryAfter) res.setHeader("Retry-After", String(e.retryAfter));
        json(res, e.status, e.detail ? { error: e.message, detail: e.detail } : { error: e.message });
      }
      else {
        log(`api: ${req.method} ${url.pathname} failed: ${(e as Error).stack ?? e}`);
        json(res, 500, { error: "server_error" });
      }
    }
    return true;
  };
}
