// MCP tools: reading and editing diagrams in the user's workspaces, edit locks. Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);
const { createHistory } = await import(`${root}/server/history.ts`);
const { callTool, resolveEntity } = await import(`${root}/server/mcp-tools.ts`);

const db = await openDb();
const history = createHistory(db);
let locks: any = null;
try {
  const { createEditLocks } = await import(`${root}/server/edit-locks.ts`);
  locks = createEditLocks({ ttlMs: 120_000, onChange: (id: number, lock: unknown) => collab.notify(id, { type: "lock", lock }) });
} catch {
  // edit locks arrive in a later step
}
const collab = createCollab(db, () => {}, { locks });
const api = createApi(db, collab, () => {}, history, locks);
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const col = (id: string, name: string, pk = false) => ({ id, name, logicalName: "", type: "BIGINT", size: "", isPK: pk, isFK: false, isNN: pk, isUnique: false });
const ent = (id: string, name: string, x: number) => ({
  entity: { id, name, logicalName: "", description: "", color: "#000", columns: [col(`${id}-c`, "id", true)] },
  position: { x, y: 0 },
});
const file = { version: "1.0", entities: [ent("e1", "orders", 0), ent("e2", "Orders2", 300), ent("e3", "customer", 600)], relationships: [], memos: [] };

const alice: Jar = {};
const bob: Jar = {};
const carol: Jar = {};
const A = (await call(alice, "POST", "/api/auth/register", { username: "alice1", password: "secret11" })).body;
const B = (await call(bob, "POST", "/api/auth/register", { username: "bob1", password: "secret22" })).body;
const C = (await call(carol, "POST", "/api/auth/register", { username: "carol1", password: "secret33" })).body;
const team = (await call(alice, "POST", "/api/workspaces", { name: "팀" })).body;
await call(alice, "POST", `/api/workspaces/${team.id}/members`, { username: "bob1" });
const td = (await call(alice, "POST", "/api/diagrams", { name: "주문", data: file, workspaceId: team.id })).body.id as number;
const ctx = (u: { id: number; username: string }, scopes = ["erd:read", "erd:write"]) => ({
  db, collab, history, locks, user: u, scopes: new Set(scopes), clientName: "test",
});

// ---- read tools ----
const l = await callTool(ctx(A), "list_diagrams", {});
assert.ok(l.data.workspaces.some((w: any) => w.diagrams.some((d: any) => d.id === td)), "team diagram listed");
assert.equal((await callTool(ctx(C), "get_diagram", { diagram_id: td })).isError, true, "outsider");
const g = await callTool(ctx(B), "get_diagram", { diagram_id: td });
assert.deepEqual(g.data.entities.map((e: any) => e.name).sort(), ["Orders2", "customer", "orders"]);
assert.equal(g.data.entities[0].position, undefined, "no layout unless asked");
assert.ok((await callTool(ctx(B), "get_diagram", { diagram_id: td, include_layout: true })).data.entities[0].position);
assert.match((await callTool(ctx(A), "get_sql", { diagram_id: td, dialect: "postgresql" })).text, /CREATE TABLE/);
assert.ok(Array.isArray((await callTool(ctx(A), "check_diagram", { diagram_id: td })).data.problems));
assert.equal((await callTool(ctx(A), "get_sql", { diagram_id: td, dialect: "oracle" })).isError, true, "input validated");
assert.equal((await callTool(ctx(A), "nope", {})).isError, true, "unknown tool");
const doc0 = (await collab.current(td))!.doc;
assert.equal(resolveEntity(doc0, "customer").id, "e3");
assert.equal(resolveEntity(doc0, "e1").name, "orders", "by id");
assert.equal(resolveEntity(doc0, "Orders2").id, "e2", "exact name wins over case-insensitive matches");
assert.throws(() => resolveEntity({ ...doc0, entities: [...doc0.entities, { ...doc0.entities[0], id: "e9", name: "ORDERS" }] }, "Orders"), /e1.*e9|e9.*e1/);
assert.throws(() => resolveEntity(doc0, "nothing"), /no entity/);

// ---- end ----
await collab.shutdown();
server.close();
await db.close();
console.log("mcp-tools ok");
void bob; void sleep; void WebSocket;
