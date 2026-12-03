// REST endpoints under /api (docs/collab-protocol.md).
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db, Query } from "./db.ts";
import type { EditLocks } from "./edit-locks.ts";
import { sameOrigin, type OAuth } from "./oauth.ts";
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
import { activeShare, createPersonalWorkspace, diagramAccess, personalWorkspaceId, workspaceRole, type WsRole } from "./access.ts";
import { VersionConflict, type Collab } from "./collab.ts";
import { createHistory, type History } from "./history.ts";
import { clientIp, createLimiter, limitFromEnv } from "./rate-limit.ts";

// sign-in: 10 failures per 15 min per account and 30 per IP; sign-up: 10 per hour per IP
const loginByUser = createLimiter(10, 15 * 60_000);
const loginByIp = createLimiter(30, 15 * 60_000);
// a classroom behind one router shares an address: raise REGISTER_PER_HOUR for the lesson
const registerByIp = createLimiter(limitFromEnv("REGISTER_PER_HOUR", 10), 60 * 60_000);
import { fromFile, isDiagramFile, toFile, type EditorDoc } from "./doc-format.ts";
import { checkDiagramFile } from "../src/components/erd/file-format.ts";

const MAX_BODY = 8 * 1024 * 1024;
const USERNAME = /^[A-Za-z0-9_.-]{3,32}$/;

/** PostgreSQL error code (pg and PGlite both expose it as `code`) */
const pgCode = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : null);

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
  locks: EditLocks | null;
  oauth: OAuth | null;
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

/**
 * A diagram in a workspace the signed-in user belongs to (404 otherwise, so its existence stays hidden);
 * trashed ones only with `trashed`; `need: "admin"` also requires the workspace admin role (403).
 */
async function diagramIn(c: Ctx, idParam: string, o: { trashed?: boolean; need?: WsRole } = {}) {
  const user = await c.user();
  const id = intParam(idParam);
  const access = await diagramAccess(c.db, user.id, id, { trashed: o.trashed });
  if (!access) throw new HttpError(404, "not_found");
  if (o.need === "admin" && access.role !== "admin") throw new HttpError(403, "forbidden");
  return { user, id, workspaceId: access.workspaceId, role: access.role };
}

/** `?workspace=<id>` (must be a member, 404 otherwise) or the user's personal workspace. */
async function workspaceParam(c: Ctx, userId: number, raw: unknown): Promise<number> {
  if (raw === undefined || raw === null || raw === "") return personalWorkspaceId(c.db.query, userId);
  const id = intParam(String(raw));
  if (!(await workspaceRole(c.db, userId, id))) throw new HttpError(404, "not_found");
  return id;
}
const queryParam = (c: Ctx, name: string) => new URL(c.req.url ?? "/", "http://x").searchParams.get(name) ?? undefined;

const VERSION_COLS = `v.id, v.version, v.reason, v.label, v.created_at, u.username,
  COALESCE(jsonb_array_length(v.data->'entities'), 0) AS entity_count`;

async function login(c: Ctx, user: User) {
  const token = await createSession(c.db, user.id);
  c.res.setHeader("Set-Cookie", sessionCookie(token, c.secure));
  return { id: user.id, username: user.username };
}

const DIAGRAM_META = `id, name, created_at, updated_at, workspace_id`;
/** list rows: meta plus who created the diagram */
const DIAGRAM_LIST = `SELECT d.id, d.name, d.created_at, d.updated_at, d.workspace_id, u.username AS owner_name
  FROM diagrams d LEFT JOIN users u ON u.id = d.owner_id`;
const SHARE_COLS = `id, token, label, role, created_at, last_used_at, expires_at`;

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
      const user = await c.db
        .transaction(async (q) => {
        const [u] = await q<User>(`INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username`, [
          username,
          passwordHash,
        ]);
        await createPersonalWorkspace(q, u.id, u.username);
        return u;
      })
        .catch((e: unknown) => {
          // two sign-ups with the same name at once: the loser gets the same answer as a later one
          if (pgCode(e) === "23505") throw new HttpError(409, "username_taken");
          throw e;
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
      const workspaceId = await workspaceParam(c, user.id, queryParam(c, "workspace"));
      return c.db.query(`${DIAGRAM_LIST} WHERE d.workspace_id = $1 AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`, [workspaceId]);
    },
  ],
  [
    "POST",
    /^\/api\/diagrams\/([^/]+)\/lock\/release$/,
    async (c) => {
      // the editor's "stop" button: any member of the diagram's workspace may end Claude's session
      const { id } = await diagramIn(c, c.params[0]);
      return { released: c.locks?.release(id) ?? false };
    },
  ],
  [
    "POST",
    /^\/api\/diagrams\/([^/]+)\/move$/,
    async (c) => {
      const { id, user, workspaceId: from, role } = await diagramIn(c, c.params[0]);
      const target = (await c.body()).workspaceId;
      if (target === undefined || target === null || target === "") throw new HttpError(400, "invalid_input");
      const to = await workspaceParam(c, user.id, target);
      if (to === from) return { ok: true };
      // taking a diagram out of a team cuts the other members off: team admins only
      const [src] = await c.db.query<{ kind: string }>(`SELECT kind FROM workspaces WHERE id = $1`, [from]);
      if (src.kind === "team" && role !== "admin") throw new HttpError(403, "forbidden");
      const [row] = await c.db.query(`UPDATE diagrams SET workspace_id = $2 WHERE id = $1 RETURNING ${DIAGRAM_META}`, [id, to]);
      // members of the old workspace who have it open lose access now
      await c.collab.revalidate({ diagramId: id });
      return row;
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
      const workspaceId = await workspaceParam(c, user.id, b.workspaceId);
      const [row] = await c.db
        .query(`INSERT INTO diagrams (owner_id, workspace_id, name, data) VALUES ($1, $2, $3, $4) RETURNING ${DIAGRAM_META}`, [
          user.id,
          workspaceId,
          name,
          JSON.stringify(checked.file),
        ])
        .catch((e: unknown) => {
          // the workspace was deleted a moment ago
          if (pgCode(e) === "23503") throw new HttpError(404, "not_found");
          throw e;
        });
      return row;
    },
  ],
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)$/,
    async (c) => {
      const { id } = await diagramIn(c, c.params[0]);
      const [row] = await c.db.query<Record<string, unknown>>(`SELECT ${DIAGRAM_META} FROM diagrams WHERE id = $1`, [id]);
      const live = await c.collab.current(id);
      return { ...row, data: live ? toFile(live.doc) : null, version: live?.version ?? 0 };
    },
  ],
  [
    "PUT",
    /^\/api\/diagrams\/([^/]+)$/,
    async (c) => {
      const { id, user } = await diagramIn(c, c.params[0]);
      // Claude is editing: people's saves wait until it finishes or someone stops it
      if (c.locks?.current(id)) throw new HttpError(423, "locked");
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
      const { id } = await diagramIn(c, c.params[0]);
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
      const { id } = await diagramIn(c, c.params[0]);
      await c.db.query(`UPDATE diagrams SET deleted_at = now() WHERE id = $1`, [id]);
      c.collab.closeRoom(id);
      return { ok: true };
    },
  ],
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)\/shares$/,
    async (c) => {
      const { id } = await diagramIn(c, c.params[0]);
      return c.db.query(
        `SELECT s.id, s.token, s.label, s.role, s.created_at, s.last_used_at, s.expires_at, u.username AS created_by_name
         FROM diagram_shares s LEFT JOIN users u ON u.id = s.created_by
         WHERE s.diagram_id = $1 AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
         ORDER BY s.created_at DESC`,
        [id],
      );
    },
  ],
  [
    "POST",
    /^\/api\/diagrams\/([^/]+)\/shares$/,
    async (c) => {
      const { id, user } = await diagramIn(c, c.params[0]);
      const b = await c.body();
      if (b.role !== "viewer" && b.role !== "editor") throw new HttpError(400, "invalid_input");
      // optional lifetime in days (1..365); none = until revoked
      const days = b.expiresInDays === undefined || b.expiresInDays === null ? null : Number(b.expiresInDays);
      if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) throw new HttpError(400, "invalid_input");
      const [row] = await c.db.query(
        `INSERT INTO diagram_shares (diagram_id, token, role, label, expires_at, created_by)
         VALUES ($1, $2, $3, $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END, $6)
         RETURNING ${SHARE_COLS}`,
        [id, randomToken(18), b.role, optLabel(b.label), days, user.id],
      );
      return { ...row, created_by_name: user.username };
    },
  ],
  [
    "DELETE",
    /^\/api\/diagrams\/([^/]+)\/shares\/([^/]+)$/,
    async (c) => {
      const { id } = await diagramIn(c, c.params[0]);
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
      const [d] = await c.db.query<{ id: number; name: string; data: unknown }>(
        `SELECT id, name, data FROM diagrams WHERE id = $1 AND deleted_at IS NULL`,
        [share.diagram_id],
      );
      if (!d) throw new HttpError(403, "invalid_or_revoked_share");
      // members of the diagram's workspace keep their full rights when they open a link
      const member = await diagramAccess(c.db, user.id, d.id);
      return { id: d.id, name: d.name, role: member ? "owner" : share.role, data: d.data };
    },
  ],
  // ---- version history ----
  [
    "GET",
    /^\/api\/diagrams\/([^/]+)\/versions$/,
    async (c) => {
      const { id } = await diagramIn(c, c.params[0]);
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
      const { id, user } = await diagramIn(c, c.params[0]);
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
      const { id } = await diagramIn(c, c.params[0]);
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
      const { id, user } = await diagramIn(c, c.params[0]);
      // replacing the document under Claude's feet would derail its session: wait for it like any save
      if (c.locks?.current(id)) throw new HttpError(423, "locked");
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
      const workspaceId = await workspaceParam(c, user.id, queryParam(c, "workspace"));
      return c.db.query(
        `SELECT ${DIAGRAM_META}, deleted_at, deleted_at + make_interval(days => $2) AS purge_at
         FROM diagrams WHERE workspace_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
        [workspaceId, c.history.policy.trashDays || 36500],
      );
    },
  ],
  [
    "POST",
    /^\/api\/trash\/([^/]+)\/restore$/,
    async (c) => {
      const { id } = await diagramIn(c, c.params[0], { trashed: true });
      const [row] = await c.db.query(`UPDATE diagrams SET deleted_at = NULL WHERE id = $1 RETURNING ${DIAGRAM_META}`, [id]);
      return row;
    },
  ],
  [
    "DELETE",
    /^\/api\/trash\/([^/]+)$/,
    async (c) => {
      // deleting for good cannot be undone: workspace admins only
      const { id } = await diagramIn(c, c.params[0], { trashed: true, need: "admin" });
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
  ...workspaceRoutes(),
  ...oauthRoutes(),
];

// ---------------- OAuth consent and connected apps (the authorization server itself is server/oauth.ts) ----------------

function requireOAuth(c: Ctx) {
  if (!c.oauth) throw new HttpError(404, "not_found");
  return c.oauth;
}

function oauthRoutes(): [string, RegExp, Handler][] {
  return [
    [
      "GET",
      /^\/api\/config$/,
      async (c) => {
        // the address people and Claude use to reach this server (null until PUBLIC_URL is set)
        const publicUrl = c.oauth?.publicUrl() || null;
        return { publicUrl, mcpUrl: publicUrl ? `${publicUrl}/mcp` : null };
      },
    ],
    [
      "GET",
      /^\/api\/oauth\/request$/,
      async (c) => {
        const oauth = requireOAuth(c);
        const user = await c.user().catch(() => null);
        const view = oauth.consent.describe(queryParam(c, "id") ?? "", user);
        if (!view) throw new HttpError(404, "not_found");
        return view;
      },
    ],
    [
      "POST",
      /^\/api\/oauth\/approve$/,
      async (c) => {
        const oauth = requireOAuth(c);
        const user = await c.user();
        // only the consent page of this app may answer (no cross-site form posts)
        if (!sameOrigin(c.req.headers.origin, oauth.publicUrl())) throw new HttpError(403, "forbidden");
        const b = await c.body();
        try {
          return await oauth.consent.decide(String(b.request ?? ""), user, b.approve === true, b.scopes);
        } catch (e) {
          const code = (e as Error).message;
          if (code === "invalid_request" || code === "invalid_scope") throw new HttpError(400, code);
          throw e;
        }
      },
    ],
    [
      "GET",
      /^\/api\/oauth\/grants$/,
      async (c) => {
        const oauth = requireOAuth(c);
        return oauth.grants.list((await c.user()).id);
      },
    ],
    [
      "DELETE",
      /^\/api\/oauth\/grants\/([^/]+)$/,
      async (c) => {
        const oauth = requireOAuth(c);
        if (!(await oauth.grants.revoke((await c.user()).id, intParam(c.params[0])))) throw new HttpError(404, "not_found");
        return { ok: true };
      },
    ],
  ];
}

// ---------------- workspaces ----------------

const WS_ROLES: readonly WsRole[] = ["admin", "member"];
const wsRole = (v: unknown, fallback?: WsRole): WsRole => {
  if (v === undefined && fallback) return fallback;
  if (typeof v === "string" && (WS_ROLES as readonly string[]).includes(v)) return v as WsRole;
  throw new HttpError(400, "invalid_input");
};

/** A workspace the signed-in user belongs to (404 otherwise); `admin` also requires that role (403). */
async function requireWorkspace(c: Ctx, idParam: string, need: WsRole | "any" = "any") {
  const user = await c.user();
  const id = intParam(idParam);
  const [w] = await c.db.query<{ kind: "personal" | "team"; role: WsRole }>(
    `SELECT w.kind, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2 WHERE w.id = $1`,
    [id, user.id],
  );
  if (!w) throw new HttpError(404, "not_found");
  if (need === "admin" && w.role !== "admin") throw new HttpError(403, "forbidden");
  return { user, id, kind: w.kind, role: w.role };
}

/** Teams only: personal workspaces have no members to manage and cannot be renamed or deleted. */
async function requireTeam(c: Ctx, idParam: string, need: WsRole | "any" = "any") {
  const w = await requireWorkspace(c, idParam, "any");
  if (w.kind === "personal") throw new HttpError(400, "personal_workspace");
  if (need === "admin" && w.role !== "admin") throw new HttpError(403, "forbidden");
  return w;
}

const WS_LIST = `SELECT w.id, w.kind, w.name, m.role,
    (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id = w.id) AS "memberCount",
    (SELECT count(*)::int FROM diagrams d WHERE d.workspace_id = w.id AND d.deleted_at IS NULL) AS "diagramCount",
    (SELECT count(*)::int FROM diagrams d WHERE d.workspace_id = w.id AND d.deleted_at IS NOT NULL) AS "trashCount"
  FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $1`;
const MEMBER_COLS = `m.user_id AS "userId", u.username, m.role, m.added_at AS "addedAt"`;

/**
 * Within a transaction: lock the team's admin rows and refuse when `userId` is the only admin
 * (so concurrent demotions or removals can never leave a team without one).
 */
/** Within a transaction: the caller is still an admin (their role may have changed since the request began). */
async function assertStillAdmin(q: Query, workspaceId: number, userId: number) {
  const [r] = await q<{ role: string }>(`SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR SHARE`, [workspaceId, userId]);
  if (r?.role !== "admin") throw new HttpError(403, "forbidden");
}

async function guardLastAdmin(q: Query, workspaceId: number, userId: number) {
  const admins = await q<{ user_id: number }>(
    `SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'admin' FOR UPDATE`,
    [workspaceId],
  );
  if (admins.length === 1 && admins[0].user_id === userId) throw new HttpError(409, "last_admin");
}

function workspaceRoutes(): [string, RegExp, Handler][] {
  return [
    [
      "GET",
      /^\/api\/workspaces$/,
      async (c) => {
        const user = await c.user();
        return c.db.query(`${WS_LIST} ORDER BY (w.kind = 'personal') DESC, lower(w.name), w.id`, [user.id]);
      },
    ],
    [
      "POST",
      /^\/api\/workspaces$/,
      async (c) => {
        const user = await c.user();
        const name = str((await c.body()).name, 100);
        if (!name) throw new HttpError(400, "invalid_input");
        const id = await c.db.transaction(async (q) => {
          const [w] = await q<{ id: number }>(`INSERT INTO workspaces (kind, name, created_by) VALUES ('team', $1, $2) RETURNING id`, [name, user.id]);
          await q(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'admin')`, [w.id, user.id]);
          return w.id;
        });
        const [row] = await c.db.query(`${WS_LIST} WHERE w.id = $2`, [user.id, id]);
        return row;
      },
    ],
    [
      "PATCH",
      /^\/api\/workspaces\/([^/]+)$/,
      async (c) => {
        const w = await requireTeam(c, c.params[0], "admin");
        const name = str((await c.body()).name, 100);
        if (!name) throw new HttpError(400, "invalid_input");
        const [row] = await c.db.query(`UPDATE workspaces SET name = $2 WHERE id = $1 RETURNING id, name`, [w.id, name]);
        return row;
      },
    ],
    [
      "DELETE",
      /^\/api\/workspaces\/([^/]+)$/,
      async (c) => {
        const w = await requireTeam(c, c.params[0], "admin");
        // diagrams in the trash count too: they would otherwise be lost with the team. The row lock makes a
        // diagram created at the same moment either land before this check or fail on the missing team.
        await c.db
          .transaction(async (q) => {
            await q(`SELECT id FROM workspaces WHERE id = $1 FOR UPDATE`, [w.id]);
            const left = await q(`SELECT 1 FROM diagrams WHERE workspace_id = $1 LIMIT 1`, [w.id]);
            if (left.length) throw new HttpError(409, "not_empty");
            await q(`DELETE FROM workspaces WHERE id = $1`, [w.id]);
          })
          .catch((e: unknown) => {
            if (pgCode(e) === "23503") throw new HttpError(409, "not_empty");
            throw e;
          });
        return { ok: true };
      },
    ],
    [
      "GET",
      /^\/api\/workspaces\/([^/]+)\/members$/,
      async (c) => {
        const w = await requireWorkspace(c, c.params[0]);
        return c.db.query(
          `SELECT ${MEMBER_COLS} FROM workspace_members m JOIN users u ON u.id = m.user_id
           WHERE m.workspace_id = $1 ORDER BY (m.role = 'admin') DESC, lower(u.username)`,
          [w.id],
        );
      },
    ],
    [
      "POST",
      /^\/api\/workspaces\/([^/]+)\/members$/,
      async (c) => {
        const w = await requireTeam(c, c.params[0], "admin");
        const b = await c.body();
        const username = str(b.username, 100);
        const role = wsRole(b.role, "member");
        if (!username) throw new HttpError(400, "invalid_input");
        const [u] = await c.db.query<{ id: number }>(`SELECT id FROM users WHERE lower(username) = lower($1)`, [username]);
        if (!u) throw new HttpError(404, "user_not_found");
        const added = await c.db.transaction(async (q) => {
          await assertStillAdmin(q, w.id, w.user.id);
          return q(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING user_id`, [
            w.id,
            u.id,
            role,
          ]);
        });
        if (!added.length) throw new HttpError(409, "already_member");
        const [row] = await c.db.query(
          `SELECT ${MEMBER_COLS} FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.user_id = $2`,
          [w.id, u.id],
        );
        return row;
      },
    ],
    [
      "PATCH",
      /^\/api\/workspaces\/([^/]+)\/members\/([^/]+)$/,
      async (c) => {
        const w = await requireTeam(c, c.params[0], "admin");
        const target = intParam(c.params[1]);
        const role = wsRole((await c.body()).role);
        await c.db.transaction(async (q) => {
          await assertStillAdmin(q, w.id, w.user.id);
          if (role === "member") await guardLastAdmin(q, w.id, target);
          const rows = await q(`UPDATE workspace_members SET role = $3 WHERE workspace_id = $1 AND user_id = $2 RETURNING user_id`, [w.id, target, role]);
          if (!rows.length) throw new HttpError(404, "not_found");
        });
        return { ok: true };
      },
    ],
    [
      "DELETE",
      /^\/api\/workspaces\/([^/]+)\/members\/([^/]+)$/,
      async (c) => {
        const target = intParam(c.params[1]);
        const w = await requireTeam(c, c.params[0]);
        // anyone may leave; removing someone else takes an admin
        if (target !== w.user.id && w.role !== "admin") throw new HttpError(403, "forbidden");
        // an admin may also revoke every editor link of the team (links someone else made can be copied)
        const allEditorLinks = w.role === "admin" && queryParam(c, "revokeEditorLinks") === "1";
        const revoked = await c.db.transaction(async (q) => {
          if (target !== w.user.id) await assertStillAdmin(q, w.id, w.user.id);
          await guardLastAdmin(q, w.id, target);
          const rows = await q(`DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 RETURNING user_id`, [w.id, target]);
          if (!rows.length) throw new HttpError(404, "not_found");
          // links the member created would let them back in
          return q<{ id: number; diagram_id: number }>(
            `UPDATE diagram_shares s SET revoked_at = now() FROM diagrams d
             WHERE d.id = s.diagram_id AND d.workspace_id = $1 AND s.revoked_at IS NULL
               AND (s.created_by = $2 OR ($3::boolean AND s.role = 'editor'))
             RETURNING s.id, s.diagram_id`,
            [w.id, target, allEditorLinks],
          );
        });
        if (revoked.length) {
          const ids = new Set(revoked.map((r) => r.id));
          c.collab.dropClients((x) => x.shareId !== null && ids.has(x.shareId), "share link revoked");
        }
        // open editors of the removed member lose access now, not at the next periodic check
        await c.collab.revalidate({ userId: target });
        return { ok: true };
      },
    ],
  ];
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

/** Handle /api/* requests. Returns false for paths that are not API routes. */
export function createApi(
  db: Db,
  collab: Collab,
  log: (msg: string) => void = () => {},
  history: History = createHistory(db),
  locks: EditLocks | null = null,
  oauth: OAuth | null = null,
) {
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
      locks,
      oauth,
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
