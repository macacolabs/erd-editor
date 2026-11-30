// End-to-end test of server/api.ts + server/collab.ts without Next.js.
// Run: PGLITE_DIR=<tmp> node scratchpad/server-test.mts <project root URL>
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);


const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);

const db = await openDb();
const collab = createCollab(db);
const api = createApi(db, collab, console.log);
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

const file = (name: string) => ({
  version: "1.0",
  entities: [{ entity: { id: "e1", name, logicalName: "", description: "", color: "#000", columns: [] }, position: { x: 1, y: 2 } }],
  relationships: [],
  memos: [],
});

const alice: Jar = {};
const bob: Jar = {};
const u = `alice${Date.now() % 100000}`;
assert.equal((await call(alice, "GET", "/api/auth/me")).status, 401);
assert.equal((await call(alice, "POST", "/api/auth/register", { username: "x", password: "12345678" })).body.error, "invalid_input");
const reg = await call(alice, "POST", "/api/auth/register", { username: u, password: "secret11" });
assert.equal(reg.status, 200);
assert.equal(reg.body.username, u);
assert.equal((await call({}, "POST", "/api/auth/register", { username: u.toUpperCase(), password: "secret11" })).status, 409);
assert.equal((await call(alice, "GET", "/api/auth/me")).body.username, u);
assert.equal((await call({}, "POST", "/api/auth/login", { username: u, password: "wrong!!!" })).status, 401);
await call(bob, "POST", "/api/auth/register", { username: `bob${Date.now() % 100000}`, password: "secret22" });

// diagrams
const created = await call(alice, "POST", "/api/diagrams", { name: "결제", data: file("payment") });
assert.equal(created.status, 200);
const id = created.body.id;
assert.equal((await call(alice, "GET", "/api/diagrams")).body[0].name, "결제");
assert.equal((await call(alice, "GET", `/api/diagrams/${id}`)).body.data.entities[0].entity.name, "payment");
assert.equal((await call(bob, "GET", `/api/diagrams/${id}`)).status, 404, "not owner");
assert.equal((await call(alice, "PATCH", `/api/diagrams/${id}`, { name: "결제관리" })).body.name, "결제관리");
assert.equal((await call(alice, "PUT", `/api/diagrams/${id}`, { data: { bad: true } })).status, 400);
assert.equal((await call(alice, "GET", `/api/diagrams/abc`)).status, 404, "non-integer id -> 404, not 500");

// shares
assert.equal((await call(alice, "POST", `/api/diagrams/${id}/shares`, { role: "owner" })).status, 400);
const share = (await call(alice, "POST", `/api/diagrams/${id}/shares`, { role: "editor", label: "팀" })).body;
const viewShare = (await call(alice, "POST", `/api/diagrams/${id}/shares`, { role: "viewer" })).body;
assert.equal((await call(alice, "GET", `/api/diagrams/${id}/shares`)).body.length, 2);
assert.equal((await call({}, "GET", `/api/shared/${share.token}`)).status, 401);
const shared = await call(bob, "GET", `/api/shared/${share.token}`);
assert.equal(shared.body.role, "editor");
assert.equal((await call(bob, "GET", `/api/shared/nope`)).status, 403);
assert.ok((await call(alice, "GET", `/api/diagrams/${id}/shares`)).body.find((s: { id: number }) => s.id === share.id).last_used_at);

// mcp tokens
const tok = (await call(alice, "POST", "/api/mcp-tokens", { label: "cli" })).body;
assert.match(tok.token, /^erd_/);
const toks = (await call(alice, "GET", "/api/mcp-tokens")).body;
assert.equal(toks.length, 1);
assert.equal("token" in toks[0], false, "raw token never listed");
assert.equal((await call(alice, "DELETE", `/api/mcp-tokens/${tok.id}`)).status, 200);

// websocket
function open(jar: Jar, q = "") {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws/diagram/${id}${q}`, { headers: jar.cookie ? { cookie: jar.cookie } : {} });
  const frames: Record<string, unknown>[] = [];
  const waiters: [(f: Record<string, unknown>) => boolean, (f: Record<string, unknown>) => void][] = [];
  ws.on("message", (d) => {
    const f = JSON.parse(d.toString());
    frames.push(f);
    for (const w of [...waiters]) if (w[0](f)) { waiters.splice(waiters.indexOf(w), 1); w[1](f); }
  });
  const next = (pred: (f: Record<string, unknown>) => boolean) =>
    new Promise<Record<string, unknown>>((res, rej) => {
      const hit = frames.find(pred);
      if (hit) return res(hit);
      waiters.push([pred, res]);
      setTimeout(() => rej(new Error("timeout waiting for frame")), 3000);
    });
  return { ws, frames, next };
}
const a = open(alice);
a.ws.on("open", () => a.ws.send(JSON.stringify({ type: "hello", pending: [] })));
const ainit = await a.next((f) => f.type === "init");
assert.equal((ainit.you as { role: string }).role, "owner");
assert.equal(((ainit.doc as { entities: { name: string }[] }).entities[0]).name, "payment");
assert.equal(typeof ainit.version, "number");

const stranger = open(bob); // no share token -> forbidden
assert.equal((await stranger.next((f) => f.type === "error")).code, "forbidden");

const b = open(bob, `?share=${share.token}`);
b.ws.on("open", () => b.ws.send(JSON.stringify({ type: "hello", pending: [] })));
const binit = await b.next((f) => f.type === "init");
assert.equal((binit.you as { role: string }).role, "editor");
assert.equal((binit.participants as unknown[]).length, 2);
await a.next((f) => f.type === "presence" && (f.participants as unknown[]).length === 2);

b.ws.send(JSON.stringify({ type: "op", opId: "b-1", op: "addEntity", args: [{ id: "e2" }] }));
const ack = await b.next((f) => f.type === "ack" && f.opId === "b-1");
assert.equal(ack.version, (ainit.version as number) + 1);
const op = await a.next((f) => f.type === "op");
assert.equal(op.op, "addEntity");
assert.equal(op.version, ack.version);
assert.equal(op.from, (binit.you as { clientId: string }).clientId);
assert.equal(b.frames.filter((f) => f.type === "op").length, 0, "no echo to the sender");

b.ws.send(JSON.stringify({ type: "focus", entityId: "e1" }));
const focused = await a.next((f) => f.type === "presence" && (f.participants as { focus?: string }[]).some((p) => p.focus === "e1"));
assert.ok(focused, "focus relayed in presence");

const v = open(bob, `?share=${viewShare.token}`);
v.ws.on("open", () => v.ws.send(JSON.stringify({ type: "hello", pending: [] })));
await v.next((f) => f.type === "init");
v.ws.send(JSON.stringify({ type: "op", opId: "v-1", op: "deleteEntity", args: ["e1"] })); // viewer -> refused
assert.equal((await v.next((f) => f.type === "nack")).code, "forbidden");
v.ws.send(JSON.stringify({ type: "focus", entityId: "e2" })); // viewers may share focus
await a.next((f) => f.type === "presence" && (f.participants as { role: string; focus?: string }[]).some((p) => p.role === "viewer" && p.focus === "e2"));

// full snapshots from clients are no longer accepted
b.ws.send(JSON.stringify({ type: "snapshot", doc: { entities: [], relationships: [], nodePositions: {}, memos: [] } }));
assert.equal((await b.next((f) => f.type === "error")).code, "unsupported");

b.ws.send(JSON.stringify({ type: "op", opId: "b-2", op: "setNodePosition", args: ["e1", { x: 5, y: 6 }] }));
await b.next((f) => f.type === "ack" && f.opId === "b-2");
await new Promise((r) => setTimeout(r, 1400)); // debounced snapshot save
const saved = (await call(alice, "GET", `/api/diagrams/${id}`)).body.data;
assert.equal(saved.entities.length, 2);
assert.deepEqual(saved.entities[0].position, { x: 5, y: 6 });
assert.equal(a.frames.filter((f) => f.type === "op" && f.op === "deleteEntity").length, 0, "viewer op not relayed");

// a late joiner gets the room's latest doc
const c = open(alice);
c.ws.on("open", () => c.ws.send(JSON.stringify({ type: "hello", pending: ["b-1", "nope"] })));
const cinit = await c.next((f) => f.type === "init");
assert.equal((cinit.doc as { entities: unknown[] }).entities.length, 2);
assert.deepEqual(cinit.applied, ["b-1"], "init tells which of the listed op ids are already applied");

// owner REST save goes through the op log and reaches live clients as an op
const cur = (await call(alice, "GET", `/api/diagrams/${id}`)).body;
const put = await call(alice, "PUT", `/api/diagrams/${id}`, { data: file("restSaved"), baseVersion: cur.version });
assert.equal(put.status, 200);
assert.equal(put.body.version, cur.version + 1);
const restOp = await b.next((f) => f.type === "op" && f.from === "server");
assert.equal(restOp.op, "patch");
assert.equal((await call(alice, "PUT", `/api/diagrams/${id}`, { data: file("stale"), baseVersion: cur.version })).status, 409);

// revoke + delete
assert.equal((await call(alice, "DELETE", `/api/diagrams/${id}/shares/${share.id}`)).status, 200);
assert.equal((await call(bob, "GET", `/api/shared/${share.token}`)).status, 403);
assert.equal((await call(alice, "DELETE", `/api/diagrams/${id}`)).status, 200);
await b.next((f) => f.type === "error");
await call(alice, "POST", "/api/auth/logout");
assert.equal((await call(alice, "GET", "/api/auth/me")).status, 401);

for (const x of [a, b, v, c, stranger]) x.ws.close();
await collab.shutdown();
server.close();
await db.close();
console.log("server api + collab tests: all passed");
