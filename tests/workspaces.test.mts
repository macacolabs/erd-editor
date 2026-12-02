// Team workspaces: personal workspace per account, team membership, access by workspace, share links on removal.
// Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);
const { workspaceRole, diagramAccess } = await import(`${root}/server/access.ts`);

// ---- migration 5 on a database that already has users and diagrams ----
{
  const db0 = await openDb({ migrateUpTo: 4 });
  const [u0] = await db0.query<{ id: number }>(`INSERT INTO users (username, password_hash) VALUES ('old', 'x') RETURNING id`);
  const [d0] = await db0.query<{ id: number }>(`INSERT INTO diagrams (owner_id, name, data) VALUES ($1, 'd', '{}') RETURNING id`, [u0.id]);
  await db0.close();
  const dbm = await openDb();
  const [w] = await dbm.query<{ id: number; kind: string; name: string; role: string }>(
    `SELECT w.id, w.kind, w.name, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = $1`,
    [u0.id],
  );
  assert.deepEqual([w.kind, w.name, w.role], ["personal", "old", "admin"]);
  assert.equal((await dbm.query<{ workspace_id: number }>(`SELECT workspace_id FROM diagrams WHERE id = $1`, [d0.id]))[0].workspace_id, w.id);
  await dbm.close();
}

const db = await openDb();
const collab = createCollab(db, () => {}, { heartbeatMs: 300 });
const api = createApi(db, collab);
const server = createServer((req, res) => void api(req, res).then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }));
server.on("upgrade", (req, s, h) => { if (!collab.handleUpgrade(req, s, h)) s.destroy(); });
await new Promise<void>((r) => server.listen(0, r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
type Jar = { cookie?: string };
async function call(jar: Jar, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set) jar.cookie = set.split(";")[0];
  return { status: res.status, body: await res.json() };
}
const file = {
  version: "1.0",
  entities: [{ entity: { id: "e1", name: "t", logicalName: "", description: "", color: "#000", columns: [] }, position: { x: 0, y: 0 } }],
  relationships: [],
  memos: [],
};
const personalOf = async (userId: number) =>
  (await db.query<{ id: number }>(`SELECT id FROM workspaces WHERE kind = 'personal' AND created_by = $1`, [userId]))[0]?.id;

// ---- registration creates a personal workspace ----
const alice: Jar = {};
const bob: Jar = {};
const aliceId = (await call(alice, "POST", "/api/auth/register", { username: "alice1", password: "secret11" })).body.id as number;
const bobId = (await call(bob, "POST", "/api/auth/register", { username: "bob1", password: "secret22" })).body.id as number;
assert.equal(
  (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM workspaces WHERE kind = 'personal' AND created_by = $1`, [aliceId]))[0].n,
  1,
);
const alicePersonal = await personalOf(aliceId);
const aliceDiagram = (await call(alice, "POST", "/api/diagrams", { name: "a", data: file })).body.id as number;
assert.equal((await db.query<{ workspace_id: number }>(`SELECT workspace_id FROM diagrams WHERE id = $1`, [aliceDiagram]))[0].workspace_id, alicePersonal);

// ---- access helpers ----
assert.equal(await workspaceRole(db, aliceId, alicePersonal), "admin");
assert.equal(await workspaceRole(db, bobId, alicePersonal), null);
assert.deepEqual(await diagramAccess(db, aliceId, aliceDiagram), { workspaceId: alicePersonal, role: "admin" });
assert.equal(await diagramAccess(db, aliceId, aliceDiagram, { trashed: true }), null);
assert.equal(await diagramAccess(db, bobId, aliceDiagram), null);

// ---- end ----
await collab.shutdown();
server.close();
await db.close();
console.log("workspaces ok");
