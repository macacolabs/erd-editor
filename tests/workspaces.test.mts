// Team workspaces: personal workspace per account, team membership, access by workspace, share links on removal.
// Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);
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
// lets a test run something at the moment the collaboration server issues a matching query
let hook: { match: RegExp; run: () => Promise<void> } | null = null;
const hookedDb = {
  ...db,
  query: async (sql: string, params?: unknown[]) => {
    if (hook && hook.match.test(sql)) {
      const h = hook;
      hook = null;
      await h.run();
    }
    return db.query(sql, params);
  },
};
const collab = createCollab(hookedDb as typeof db, () => {}, { heartbeatMs: 300 });
const api = createApi(db, collab);
const server = createServer((req, res) => void api(req, res).then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }));
server.on("upgrade", (req, s, h) => { if (!collab.handleUpgrade(req, s, h)) s.destroy(); });
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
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

// ---- diagrams belong to workspaces ----
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function join(jar: Jar, id: number, q = "") {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/diagram/${id}${q}`, { headers: jar.cookie ? { cookie: jar.cookie } : {} });
  const frames: any[] = [];
  let closed = false;
  ws.on("message", (d: Buffer) => frames.push(JSON.parse(d.toString())));
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", pending: [] })));
  ws.on("close", () => (closed = true));
  ws.on("error", () => {});
  for (let i = 0; i < 300 && !frames.some((f) => f.type === "init" || f.type === "error") && !closed; i++) await sleep(10);
  return { ws, frames, isClosed: () => closed, init: frames.find((f) => f.type === "init") };
}
const bobPersonal = await personalOf(bobId);
const td = (await call(bob, "POST", "/api/diagrams", { name: "주문", data: file, workspaceId: team.id })).body;
assert.equal(td.workspace_id, team.id);
const teamList = (await call(alice, "GET", `/api/diagrams?workspace=${team.id}`)).body;
assert.deepEqual(teamList.map((d: { name: string; owner_name: string }) => [d.name, d.owner_name]), [["주문", "bob1"]]);
assert.equal((await call(alice, "GET", "/api/diagrams")).body.length, 1, "no parameter: personal workspace");
assert.equal((await call(carol, "GET", `/api/diagrams?workspace=${team.id}`)).status, 404);
assert.equal((await call(alice, "GET", `/api/diagrams/${td.id}`)).body.workspace_id, team.id);
assert.equal((await call(alice, "PUT", `/api/diagrams/${td.id}`, { data: file })).status, 200, "teammate edits");
assert.equal((await call(alice, "PATCH", `/api/diagrams/${td.id}`, { name: "주문2" })).status, 200);
assert.equal((await call(carol, "GET", `/api/diagrams/${td.id}`)).status, 404);
assert.equal((await call(carol, "PUT", `/api/diagrams/${td.id}`, { data: file })).status, 404);
assert.equal((await call(carol, "POST", "/api/diagrams", { name: "x", data: file, workspaceId: team.id })).status, 404);
assert.equal((await call(alice, "GET", `/api/diagrams/${td.id}/versions`)).status, 200);
assert.equal((await call(alice, "GET", `/api/diagrams/${td.id}/shares`)).status, 200);
// collaboration: a teammate joins with full rights, an outsider is refused
const sAlice = await join(alice, td.id);
assert.equal(sAlice.init?.you.role, "owner", `frames: ${JSON.stringify(sAlice.frames)} closed: ${sAlice.isClosed()}`);
const sCarol = await join(carol, td.id);
assert.ok(sCarol.frames.some((f) => f.type === "error" && f.code === "forbidden"));
sAlice.ws.close();
// trash: members trash and restore, only admins purge
assert.equal((await call(bob, "DELETE", `/api/diagrams/${td.id}`)).status, 200);
assert.equal((await call(alice, "GET", `/api/trash?workspace=${team.id}`)).body[0].id, td.id);
assert.equal((await call(carol, "GET", `/api/trash?workspace=${team.id}`)).status, 404);
assert.equal((await call(alice, "GET", "/api/trash")).body.length, 0, "personal trash is separate");
assert.equal((await call(bob, "POST", `/api/trash/${td.id}/restore`)).status, 200);
const doomed = (await call(bob, "POST", "/api/diagrams", { name: "버릴것", data: file, workspaceId: team.id })).body;
await call(bob, "DELETE", `/api/diagrams/${doomed.id}`);
assert.equal((await call(bob, "DELETE", `/api/trash/${doomed.id}`)).status, 403, "purge is admin only");
assert.equal((await call(alice, "DELETE", `/api/trash/${doomed.id}`)).status, 200);
assert.equal((await call(alice, "DELETE", `/api/workspaces/${team.id}`)).body.error, "not_empty");
// moving between workspaces
const bobOwn = (await call(bob, "POST", "/api/diagrams", { name: "밥개인", data: file })).body;
assert.equal(bobOwn.workspace_id, bobPersonal);
assert.equal((await call(bob, "POST", `/api/diagrams/${bobOwn.id}/move`, {})).status, 400, "a move needs a target");
assert.equal((await call(bob, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: alicePersonal })).status, 404, "target not mine");
assert.equal((await call(bob, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: team.id })).status, 200, "personal -> team");
assert.equal((await call(alice, "GET", `/api/diagrams/${bobOwn.id}`)).status, 200);
assert.equal((await call(bob, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: bobPersonal })).status, 403, "out of a team: admin only");
const sBob = await join(bob, bobOwn.id);
assert.equal((await call(alice, "POST", `/api/diagrams/${bobOwn.id}/move`, { workspaceId: alicePersonal })).status, 200);
for (let i = 0; i < 100 && !sBob.isClosed(); i++) await sleep(10);
assert.ok(sBob.isClosed(), "bob's editor closes when the diagram leaves the team");
assert.equal((await call(bob, "GET", `/api/diagrams/${bobOwn.id}`)).status, 404);

// ---- share links when a member leaves ----
const bobLink = (await call(bob, "POST", `/api/diagrams/${td.id}/shares`, { role: "editor" })).body;
const aliceLink = (await call(alice, "POST", `/api/diagrams/${td.id}/shares`, { role: "editor" })).body;
const viewLink = (await call(alice, "POST", `/api/diagrams/${td.id}/shares`, { role: "viewer" })).body;
assert.equal(bobLink.created_by_name, "bob1");
const shares = (await call(alice, "GET", `/api/diagrams/${td.id}/shares`)).body;
assert.equal(shares.find((s: { id: number }) => s.id === bobLink.id).created_by_name, "bob1");
assert.equal(shares.find((s: { id: number }) => s.id === aliceLink.id).created_by_name, "alice1");
const sBob2 = await join(bob, td.id);
assert.equal(sBob2.init?.you.role, "owner");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${bobId}`)).status, 200);
for (let i = 0; i < 100 && !sBob2.isClosed(); i++) await sleep(10);
assert.ok(sBob2.isClosed(), "removed member's editor closes within a second, not at the 30 s check");
assert.equal((await call(bob, "GET", `/api/shared/${bobLink.token}`)).status, 403, "links he created are revoked");
assert.equal((await call(bob, "GET", `/api/shared/${aliceLink.token}`)).body.role, "editor", "others' links stay");
const sBob3 = await join(bob, td.id, `?share=${bobLink.token}`);
assert.ok(sBob3.frames.some((f) => f.type === "error"), "cannot rejoin with his revoked link");
// with "revoke editor links" ticked: every editor link of the team goes, viewer links stay
await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" });
const sBob4 = await join(bob, td.id, `?share=${aliceLink.token}`);
assert.ok(sBob4.init, "joined through alice's editor link");
assert.equal((await call(alice, "DELETE", `/api/workspaces/${team.id}/members/${bobId}?revokeEditorLinks=1`)).status, 200);
for (let i = 0; i < 100 && !sBob4.isClosed(); i++) await sleep(10);
assert.ok(sBob4.isClosed(), "connection through a revoked editor link closes");
assert.equal((await call(bob, "GET", `/api/shared/${aliceLink.token}`)).status, 403);
assert.equal((await call(bob, "GET", `/api/shared/${viewLink.token}`)).body.role, "viewer");
// moving a diagram keeps its links
await call(alice, "POST", `/api/diagrams/${td.id}/move`, { workspaceId: alicePersonal });
assert.equal((await call(carol, "GET", `/api/shared/${viewLink.token}`)).status, 200);

// ---- races answer with proper codes, never 500 ----
{
  const same = await Promise.all([
    call({}, "POST", "/api/auth/register", { username: "racer1", password: "secret11" }),
    call({}, "POST", "/api/auth/register", { username: "racer1", password: "secret11" }),
  ]);
  assert.deepEqual(same.map((r) => r.status).sort(), [200, 409], "losing a registration race is username_taken");
  const t4 = (await call(alice, "POST", "/api/workspaces", { name: "삭제경쟁" })).body;
  const [del, made] = await Promise.all([
    call(alice, "DELETE", `/api/workspaces/${t4.id}`),
    call(alice, "POST", "/api/diagrams", { name: "끼어들기", data: file, workspaceId: t4.id }),
  ]);
  assert.ok(del.status !== 500 && made.status !== 500, `delete ${del.status}, create ${made.status}`);
  assert.ok((del.status === 200) !== (made.status === 200), "exactly one of them wins");
}
// the team list says how many diagrams sit in the trash (deleting a team needs both at zero)
{
  const t5 = (await call(alice, "POST", "/api/workspaces", { name: "휴지통팀" })).body;
  const d5 = (await call(alice, "POST", "/api/diagrams", { name: "버림", data: file, workspaceId: t5.id })).body;
  await call(alice, "DELETE", `/api/diagrams/${d5.id}`);
  const row = (await call(alice, "GET", "/api/workspaces")).body.find((w: { id: number }) => w.id === t5.id);
  assert.equal(row.diagramCount, 0);
  assert.equal(row.trashCount, 1);
}

// ---- removal while a join is still loading the room: the join must not slip through ----
{
  const t3 = (await call(alice, "POST", "/api/workspaces", { name: "경쟁" })).body;
  await call(alice, "POST", `/api/workspaces/${t3.id}/members`, { username: "bob1" });
  const fresh = (await call(alice, "POST", "/api/diagrams", { name: "새것", data: file, workspaceId: t3.id })).body.id as number;
  hook = {
    match: /FROM diagram_ops/,
    run: async () => {
      await db.query(`DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [t3.id, bobId]);
    },
  };
  const s = await join(bob, fresh);
  assert.equal(s.init, undefined, "no init for someone removed during the join");
  assert.ok(s.frames.some((f) => f.type === "error" && f.code === "forbidden"));
}

// ---- end ----
await collab.shutdown();
server.close();
await db.close();
console.log("workspaces ok");
