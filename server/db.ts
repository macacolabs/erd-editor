// Database access: PostgreSQL via DATABASE_URL, otherwise an embedded PGlite (PostgreSQL in WASM) stored on disk.
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  query: Query;
  /** Run `fn` in one transaction on one connection (committed if it resolves, rolled back if it throws). */
  transaction<T>(fn: (query: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS diagrams (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS diagrams_owner_idx ON diagrams(owner_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS diagram_shares (
  id SERIAL PRIMARY KEY,
  diagram_id INTEGER NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
`;

async function openPostgres(url: string): Promise<Db> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url });
  return {
    kind: "postgres",
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[]);
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir);
  await db.waitReady;
  // PGlite runs one statement at a time; serialize callers so concurrent requests never interleave.
  let chain: Promise<unknown> = Promise.resolve();
  const run = <T>(fn: () => Promise<T>) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => undefined);
    return p;
  };
  return {
    kind: `pglite (${dir})`,
    query: <T>(sql: string, params: unknown[] = []) => run(async () => (await db.query<T>(sql, params)).rows),
    transaction: (fn) =>
      run(() => db.transaction((tx) => fn(async <T>(sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows))),
    close: () => db.close(),
  };
}

/**
 * Numbered schema migrations, applied once each in order and recorded in `schema_migrations`.
 * Never edit a released step; append a new one.
 */
export const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: "diagram versions and op log",
    sql: `
ALTER TABLE diagrams ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS diagram_ops (
  diagram_id INTEGER NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
  version BIGINT NOT NULL,
  op_id TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  op TEXT NOT NULL,
  args JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (diagram_id, version),
  UNIQUE (diagram_id, op_id)
)`,
  },
  {
    id: 2,
    name: "version history and trash",
    sql: `
ALTER TABLE diagrams ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS diagram_versions (
  id SERIAL PRIMARY KEY,
  diagram_id INTEGER NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
  version BIGINT NOT NULL,
  data JSONB NOT NULL,
  reason TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS diagram_versions_idx ON diagram_versions(diagram_id, created_at DESC)`,
  },
  {
    id: 3,
    name: "share link expiry",
    sql: `ALTER TABLE diagram_shares ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`,
  },
  {
    id: 4,
    name: "version labels",
    sql: `ALTER TABLE diagram_versions ADD COLUMN IF NOT EXISTS label TEXT`,
  },
  {
    id: 5,
    name: "workspaces",
    // every diagram belongs to a workspace: one personal workspace per user, or a team.
    // diagrams.owner_id now only records who created it.
    sql: `
CREATE TABLE workspaces (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE workspace_members (
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members(user_id);
CREATE UNIQUE INDEX workspaces_personal_once ON workspaces(created_by) WHERE kind = 'personal';
INSERT INTO workspaces (kind, name, created_by)
  SELECT 'personal', u.username, u.id FROM users u
  WHERE NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.kind = 'personal' AND w.created_by = u.id);
INSERT INTO workspace_members (workspace_id, user_id, role)
  SELECT w.id, w.created_by, 'admin' FROM workspaces w WHERE w.kind = 'personal'
  ON CONFLICT DO NOTHING;
ALTER TABLE diagrams ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id) ON DELETE RESTRICT;
UPDATE diagrams d SET workspace_id = w.id FROM workspaces w
  WHERE w.kind = 'personal' AND w.created_by = d.owner_id AND d.workspace_id IS NULL;
ALTER TABLE diagrams ALTER COLUMN workspace_id SET NOT NULL;
CREATE INDEX diagrams_workspace_idx ON diagrams(workspace_id, updated_at DESC);
ALTER TABLE diagrams ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE diagrams DROP CONSTRAINT diagrams_owner_id_fkey;
ALTER TABLE diagrams ADD CONSTRAINT diagrams_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL`,
  },
  {
    id: 6,
    name: "share link creator",
    // links a member created are revoked when they leave the workspace
    sql: `
ALTER TABLE diagram_shares ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
UPDATE diagram_shares s SET created_by = d.owner_id FROM diagrams d WHERE d.id = s.diagram_id AND s.created_by IS NULL`,
  },
  {
    id: 7,
    name: "oauth for mcp clients",
    // clients (dynamically registered or client ID metadata documents), one-time codes, grants ("connected apps")
    // and access / refresh tokens; codes and tokens are stored as sha256
    sql: `
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  name TEXT NOT NULL,
  redirect_uris JSONB NOT NULL,
  secret_hash TEXT,
  metadata JSONB NOT NULL,
  fetched_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  scope TEXT NOT NULL,
  grant_id INTEGER,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE TABLE oauth_grants (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX oauth_grants_user_idx ON oauth_grants(user_id);
CREATE TABLE oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE INDEX oauth_tokens_grant_idx ON oauth_tokens(grant_id)`,
  },
  {
    id: 8,
    name: "refresh retry used once",
    // a refresh token presented again within the grace period is honoured once; this records that it was
    sql: `ALTER TABLE oauth_tokens ADD COLUMN IF NOT EXISTS grace_used_at TIMESTAMPTZ`,
  },
];

async function migrate(db: Db, upTo = Infinity) {
  for (const stmt of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) await db.query(stmt);
  await db.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  );
  const done = new Set((await db.query<{ id: number }>(`SELECT id FROM schema_migrations`)).map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id) || m.id > upTo) continue;
    try {
      await db.transaction(async (q) => {
        for (const stmt of m.sql.split(";").map((s) => s.trim()).filter(Boolean)) await q(stmt);
        await q(`INSERT INTO schema_migrations (id, name) VALUES ($1, $2)`, [m.id, m.name]);
      });
    } catch (e) {
      throw new Error(`migration ${m.id} (${m.name}) failed: ${(e as Error).message}`);
    }
  }
}

/** `migrateUpTo`: apply only migrations up to this id (tests of later migrations on older data). */
export async function openDb(opts: { migrateUpTo?: number } = {}): Promise<Db> {
  const url = process.env.DATABASE_URL;
  const db = url ? await openPostgres(url) : await openPglite(resolve(process.env.PGLITE_DIR ?? "data/pglite"));
  await migrate(db, opts.migrateUpTo);
  return db;
}
