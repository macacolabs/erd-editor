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

// ---- edit locks and write tools ----
async function join(jar: Jar, id: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/diagram/${id}`, { headers: jar.cookie ? { cookie: jar.cookie } : {} });
  const frames: any[] = [];
  ws.on("message", (d: Buffer) => frames.push(JSON.parse(d.toString())));
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", pending: [] })));
  ws.on("error", () => {});
  for (let i = 0; i < 300 && !frames.some((f) => f.type === "init"); i++) await sleep(10);
  return { ws, frames, init: frames.find((f) => f.type === "init") };
}
const watcher = await join(bob, td);
assert.equal(watcher.init.lock, null, "no lock yet");
const s = await callTool(ctx(A), "start_editing", { diagram_id: td });
assert.equal(s.isError ?? false, false, s.text);
const tok = s.data.edit_token as string;
for (let i = 0; i < 100 && !watcher.frames.some((f) => f.type === "lock" && f.lock); i++) await sleep(10);
assert.equal(watcher.frames.find((f) => f.type === "lock" && f.lock).lock.holder.username, "alice1", "open editors hear about the lock");
assert.equal(
  (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM diagram_versions WHERE diagram_id = $1 AND reason = 'before_mcp'`, [td]))[0].n,
  1,
  "state before Claude's session is kept",
);
const other = await callTool(ctx(B), "start_editing", { diagram_id: td });
assert.equal(other.isError, true);
assert.match(other.text, /alice1/, "second Claude is told who holds the diagram");
const beforeB = JSON.stringify((await collab.current(td))!.doc);
assert.match((await callTool(ctx(B), "add_entity", { diagram_id: td, edit_token: "x", name: "z" })).text, /alice1/, "a wrong token on a held diagram names the holder");
assert.equal(JSON.stringify((await collab.current(td))!.doc), beforeB, "the refused write changed nothing");
assert.match((await callTool(ctx(A, ["erd:read"]), "add_entity", { diagram_id: td, edit_token: tok, name: "z" })).text, /read-only/);
assert.equal((await callTool(ctx(C), "start_editing", { diagram_id: td })).isError, true, "outsider cannot lock");
const added = await callTool(ctx(A), "add_entity", {
  diagram_id: td,
  edit_token: tok,
  name: "payment",
  logical_name: "결제",
  columns: [{ name: "payment_id", type: "BIGINT", pk: true }, { name: "amount", type: "DECIMAL", size: "12,2", not_null: true }],
});
assert.equal(added.isError ?? false, false, added.text);
const rel = await callTool(ctx(A), "add_relationship", { diagram_id: td, edit_token: tok, parent: "customer", child: "payment", type: "ONE_TO_MANY_NON_IDENTIFYING" });
assert.equal(rel.isError ?? false, false, rel.text);
let live = (await collab.current(td))!.doc as any;
const payment = live.entities.find((e: any) => e.name === "payment");
assert.equal(payment.logicalName, "결제");
assert.ok(payment.columns.some((c: any) => c.isFK), "relationship added the FK column");
assert.equal(payment.columns.find((c: any) => c.name === "amount").size, "12,2");
for (let i = 0; i < 100 && !watcher.frames.some((f) => f.type === "op" && f.from === "server"); i++) await sleep(10);
assert.ok(watcher.frames.some((f) => f.type === "op" && f.from === "server"), "edits reach open editors live");
assert.equal((await callTool(ctx(A), "add_column", { diagram_id: td, edit_token: tok, entity: "payment", column: { name: "paid_at", type: "DATETIME" } })).isError ?? false, false);
assert.equal((await callTool(ctx(A), "update_column", { diagram_id: td, edit_token: tok, entity: "payment", column_name: "paid_at", changes: { not_null: true } })).isError ?? false, false);
assert.equal((await callTool(ctx(A), "update_entity", { diagram_id: td, edit_token: tok, entity: "Orders2", name: "order_items" })).isError ?? false, false);
assert.match((await callTool(ctx(A), "add_column", { diagram_id: td, edit_token: tok, entity: "nothing", column: { name: "x", type: "INT" } })).text, /no entity/, "unknown names fail clearly");
assert.equal((await callTool(ctx(A), "add_column", { diagram_id: td, edit_token: tok, entity: "ORDERS", column: { name: "note", type: "TEXT" } })).isError ?? false, false, "case-insensitive single match");
assert.equal((await callTool(ctx(A), "add_memo", { diagram_id: td, edit_token: tok, text: "Claude 메모" })).isError ?? false, false);
const sub = await callTool(ctx(A), "add_subtype_group", {
  diagram_id: td,
  edit_token: tok,
  entity: "customer",
  name: "customer_type",
  exclusive: true,
  subtypes: [{ name: "개인", columns: [{ name: "birth_date", type: "DATE" }] }],
});
assert.equal(sub.isError ?? false, false, sub.text);
assert.equal((await callTool(ctx(A), "add_subtype", { diagram_id: td, edit_token: tok, entity: "customer", group: "customer_type", name: "법인" })).isError ?? false, false);
assert.equal((await callTool(ctx(A), "auto_layout", { diagram_id: td, edit_token: tok })).isError ?? false, false);
live = (await collab.current(td))!.doc as any;
const subtypes = live.entities.find((e: any) => e.name === "customer").subtypeGroups[0].subtypes;
assert.deepEqual(subtypes.map((x: any) => x.name), ["개인", "법인"]);
assert.ok(subtypes[0].columns.some((c: any) => c.name === "birth_date"));
assert.ok(live.entities.some((e: any) => e.name === "order_items"));
assert.equal(live.memos.length, 1);
// people are read-only while Claude holds the diagram (Review Focus 3)
watcher.ws.send(JSON.stringify({ type: "op", opId: "human-1", op: "updateEntity", args: ["e1", { name: "renamed" }] }));
for (let i = 0; i < 100 && !watcher.frames.some((f) => f.type === "nack"); i++) await sleep(10);
assert.equal(watcher.frames.find((f) => f.type === "nack").code, "locked");
assert.ok(!(await collab.current(td))!.doc.entities.some((e: any) => e.name === "renamed"), "nothing half-applied");
assert.equal((await call(bob, "PUT", `/api/diagrams/${td}`, { data: file })).status, 423);
const versionsNow = (await call(bob, "GET", `/api/diagrams/${td}/versions`)).body;
assert.equal((await call(bob, "POST", `/api/diagrams/${td}/versions/${versionsNow[0].id}/restore`)).status, 423, "restoring a version waits for Claude too");
const late = await join(bob, td);
assert.equal(late.init.lock.holder.username, "alice1", "editors joining later see the lock");
// the stop button
assert.equal((await call(carol, "POST", `/api/diagrams/${td}/lock/release`)).status, 404);
assert.equal((await call(bob, "POST", `/api/diagrams/${td}/lock/release`)).status, 200);
assert.match((await callTool(ctx(A), "add_memo", { diagram_id: td, edit_token: tok, text: "x" })).text, /stopped/);
// a new session; apply_ddl only adds new tables
const t2 = (await callTool(ctx(A), "start_editing", { diagram_id: td })).data.edit_token;
const ddl = await callTool(ctx(A), "apply_ddl", {
  diagram_id: td,
  edit_token: t2,
  ddl: "CREATE TABLE customer (id INT PRIMARY KEY); CREATE TABLE refund (id INT PRIMARY KEY, payment_id BIGINT REFERENCES payment(payment_id));",
});
assert.equal(ddl.isError ?? false, false, ddl.text);
assert.match(ddl.text, /customer/, "skipped table is reported");
live = (await collab.current(td))!.doc as any;
assert.equal(live.entities.filter((e: any) => e.name === "customer").length, 1);
assert.ok(live.entities.some((e: any) => e.name === "refund"));
assert.equal((await callTool(ctx(A), "delete_entity", { diagram_id: td, edit_token: t2, entity: "refund" })).isError ?? false, false);
assert.equal((await callTool(ctx(A), "finish_editing", { diagram_id: td, edit_token: t2 })).isError ?? false, false);
assert.equal((await call(bob, "PUT", `/api/diagrams/${td}`, { data: file })).status, 200, "unlocked again");
assert.match((await callTool(ctx(A), "add_memo", { diagram_id: td, edit_token: t2, text: "x" })).text, /start_editing/, "finished session must lock again");
// the stop button pressed while an edit is already under way wins: the edit is not committed
{
  const t3 = (await callTool(ctx(A), "start_editing", { diagram_id: td })).data.edit_token;
  const memos = (await collab.current(td))!.doc.memos.length;
  const racing = { ...collab, current: async (id: number) => (locks.release(id), collab.current(id)) };
  const r = await callTool({ ...ctx(A), collab: racing }, "add_memo", { diagram_id: td, edit_token: t3, text: "late" });
  assert.match(r.text, /stopped/);
  assert.equal((await collab.current(td))!.doc.memos.length, memos, "nothing committed after the stop");
}
// names are never guessed, and renames never create duplicates
{
  // people may have made columns that differ only in case
  const cur = (await collab.current(td))!;
  const doc = cur.doc as any;
  const pay = doc.entities.find((e: any) => e.name === "customer");
  const twin = { ...pay.columns[0], id: "twin-1", name: "CODE", isPK: false, isFK: false, isNN: false };
  const twin2 = { ...twin, id: "twin-2", name: "code" };
  await collab.commitDoc(td, { ...doc, entities: doc.entities.map((e: any) => (e.id === pay.id ? { ...e, columns: [...e.columns, twin, twin2] } : e)) }, { userId: A.id });
  const t4 = (await callTool(ctx(A), "start_editing", { diagram_id: td })).data.edit_token;
  const amb = await callTool(ctx(A), "update_column", { diagram_id: td, edit_token: t4, entity: "customer", column_name: "Code", changes: { not_null: true } });
  assert.equal(amb.isError, true);
  assert.match(amb.text, /CODE.*code|code.*CODE/, "both candidates are named");
  assert.equal((await callTool(ctx(A), "update_column", { diagram_id: td, edit_token: t4, entity: "customer", column_name: "code", changes: { not_null: true } })).isError ?? false, false, "an exact match is fine");
  const dupEntity = await callTool(ctx(A), "update_entity", { diagram_id: td, edit_token: t4, entity: "customer", name: "ORDERS" });
  assert.equal(dupEntity.isError, true, "renaming onto another entity's name is refused");
  const dupColumn = await callTool(ctx(A), "update_column", { diagram_id: td, edit_token: t4, entity: "customer", column_name: "code", changes: { name: "ID" } });
  assert.equal(dupColumn.isError, true, "renaming onto another column's name is refused");
  assert.equal((await callTool(ctx(A), "update_entity", { diagram_id: td, edit_token: t4, entity: "customer", name: "Customer" })).isError ?? false, false, "changing only the case of its own name is fine");
  await callTool(ctx(A), "finish_editing", { diagram_id: td, edit_token: t4 });
}
// create_diagram hands out a lock on the new diagram
const fromDdl = await callTool(ctx(B), "create_diagram", { name: "DDL에서", ddl: "CREATE TABLE a (id INT PRIMARY KEY); CREATE TABLE b (id INT PRIMARY KEY, a_id INT REFERENCES a(id));" });
assert.equal(fromDdl.isError ?? false, false, fromDdl.text);
const ddlDoc = (await collab.current(fromDdl.data.diagram_id))!.doc as any;
assert.deepEqual(ddlDoc.entities.map((e: any) => e.name).sort(), ["a", "b"], "a diagram can start from DDL");
assert.equal(ddlDoc.relationships.length, 1);
const cd = await callTool(ctx(B), "create_diagram", { name: "새 ERD", workspace_id: team.id });
assert.equal(cd.isError ?? false, false, cd.text);
assert.equal((await callTool(ctx(B), "add_entity", { diagram_id: cd.data.diagram_id, edit_token: cd.data.edit_token, name: "t" })).isError ?? false, false);
assert.equal((await callTool(ctx(C), "create_diagram", { name: "x", workspace_id: team.id })).isError, true, "not a member");
watcher.ws.close();
late.ws.close();

// ---- end ----
await collab.shutdown();
server.close();
await db.close();
console.log("mcp-tools ok");
void bob; void sleep; void WebSocket;
