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

// ---- teams and members ----
const carol: Jar = {};
const carolId = (await call(carol, "POST", "/api/auth/register", { username: "carol1", password: "secret33" })).body.id as number;
const team = (await call(alice, "POST", "/api/workspaces", { name: "결제팀" })).body;
assert.equal(team.kind, "team");
assert.equal(team.role, "admin");
assert.equal((await call(alice, "POST", "/api/workspaces", { name: "  " })).body.error, "invalid_input");
assert.equal((await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "nobody" })).body.error, "user_not_found");
assert.equal((await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "BOB1" })).status, 200, "username is case-insensitive");
assert.equal((await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" })).body.error, "already_member");
assert.equal(await workspaceRole(db, bobId, team.id), "member");
assert.equal((await call(bob, "PATCH", `/api/workspaces/${team.id}`, { name: "x" })).status, 403, "member cannot rename");
assert.equal((await call(bob, "POST", `/api/workspaces/${team.id}/members`, { username: "carol1" })).status, 403, "member cannot add");
assert.equal((await call(carol, "GET", `/api/workspaces/${team.id}/members`)).status, 404, "outsider sees nothing");
assert.equal((await call(carol, "PATCH", `/api/workspaces/${team.id}`, { name: "x" })).status, 404);
const members = (await call(bob, "GET", `/api/workspaces/${team.id}/members`)).body;
assert.deepEqual(members.map((m: { username: string; role: string }) => [m.username, m.role]).sort(), [["alice1", "admin"], ["bob1", "member"]]);
assert.equal((await call(alice, "PATCH", `/api/workspaces/${team.id}`, { name: "결제 개발팀" })).body.name, "결제 개발팀");
// the last admin is protected
assert.equal((await call(alice, "PATCH", `/api/workspaces/${team.id}/members/${aliceId}`, { role: "member" })).body.error, "last_admin");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${aliceId}`)).body.error, "last_admin");
assert.equal((await call(alice, "PATCH", `/api/workspaces/${team.id}/members/${bobId}`, { role: "boss" })).body.error, "invalid_input");
// promote bob; now alice may step down, and bob may not remove the last admin (himself) after that
assert.equal((await call(alice, "PATCH", `/api/workspaces/${team.id}/members/${bobId}`, { role: "admin" })).status, 200);
assert.equal((await call(alice, "PATCH", `/api/workspaces/${team.id}/members/${aliceId}`, { role: "member" })).status, 200);
assert.equal((await call(bob, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`)).body.error, "last_admin");
assert.equal((await call(bob, "PATCH", `/api/workspaces/${team.id}/members/${aliceId}`, { role: "admin" })).status, 200);
// a member leaves; an outsider cannot remove anyone
assert.equal((await call(carol, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`)).status, 404);
assert.equal((await call(bob, "PATCH", `/api/workspaces/${team.id}/members/${bobId}`, { role: "member" })).status, 200);
assert.equal((await call(bob, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`)).status, 200, "member leaves");
assert.equal(await workspaceRole(db, bobId, team.id), null);
assert.equal((await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${carolId}`)).body.error, "not_found");
// personal workspaces are closed
assert.equal((await call(alice, "POST", `/api/workspaces/${alicePersonal}/members`, { username: "bob1" })).body.error, "personal_workspace");
assert.equal((await call(alice, "PATCH", `/api/workspaces/${alicePersonal}`, { name: "x" })).body.error, "personal_workspace");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${alicePersonal}`)).body.error, "personal_workspace");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${alicePersonal}/members/${aliceId}`)).body.error, "personal_workspace");
// list: personal first, with counts
const wsList = (await call(alice, "GET", "/api/workspaces")).body;
assert.equal(wsList[0].kind, "personal");
assert.equal(wsList[0].diagramCount, 1);
assert.deepEqual(
  wsList.map((w: { name: string; role: string; memberCount: number }) => [w.name, w.role, w.memberCount]),
  [["alice1", "admin", 1], ["결제 개발팀", "admin", 1]],
);
// deleting an empty team works; a non-admin cannot
const spare = (await call(alice, "POST", "/api/workspaces", { name: "임시" })).body;
await call(alice, "POST", `/api/workspaces/${spare.id}/members`, { username: "bob1" });
assert.equal((await call(bob, "DELETE", `/api/workspaces/${spare.id}`)).status, 403);
assert.equal((await call(alice, "DELETE", `/api/workspaces/${spare.id}`)).status, 200);
assert.equal((await call(alice, "GET", `/api/workspaces/${spare.id}/members`)).status, 404);
// two admins removing each other at the same time: at least one admin survives
await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1", role: "admin" });
await Promise.all([
  call(alice, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`),
  call(bob, "DELETE", `/api/workspaces/${team.id}/members/${aliceId}`),
]);
assert.ok(
  (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM workspace_members WHERE workspace_id = $1 AND role = 'admin'`, [team.id]))[0].n >= 1,
);
// restore: alice admin, bob member
if ((await workspaceRole(db, aliceId, team.id)) === null) {
  await call(bob, "POST", `/api/workspaces/${team.id}/members`, { username: "alice1", role: "admin" });
  await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`);
}
if ((await workspaceRole(db, bobId, team.id)) === null) await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" });
else await call(alice, "PATCH", `/api/workspaces/${team.id}/members/${bobId}`, { role: "member" });
assert.equal(await workspaceRole(db, aliceId, team.id), "admin");
assert.equal(await workspaceRole(db, bobId, team.id), "member");

// ---- end ----
await collab.shutdown();
server.close();
await db.close();
console.log("workspaces ok");
