// Version history, restore and trash. Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);
const { createHistory } = await import(`${root}/server/history.ts`);

const db = await openDb();
let announce: (id: number) => void = () => {};
const history = createHistory(db, { intervalMin: 0, keep: 5, days: 90, trashDays: 30 }, () => {}, (id: number) => announce(id));
const collab = createCollab(db, () => {}, { saveDelayMs: 30, onSaved: (id: number, v: number, data: unknown) => history.autoCheckpoint(id, v, data) });
const api = createApi(db, collab, () => {}, history);
announce = (id) => collab.notify(id, { type: "versions" });
const server = createServer((req, res) => void api(req, res).then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }));
server.on("upgrade", (req, s, h) => { if (!collab.handleUpgrade(req, s, h)) s.destroy(); });
await new Promise<void>((r) => server.listen(0, r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const jar: { cookie?: string } = {};
async function call(method: string, path: string, body?: unknown, j = jar) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(j.cookie ? { cookie: j.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set) j.cookie = set.split(";")[0];
  return { status: res.status, body: await res.json() };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const file = (name: string) => ({
  version: "1.0",
  entities: [{ entity: { id: "e1", name, logicalName: "", description: "", color: "#000", columns: [] }, position: { x: 0, y: 0 } }],
  relationships: [],
  memos: [],
});
const nameOf = async (id: number) => (await call("GET", `/api/diagrams/${id}`)).body.data.entities[0].entity.name;

await call("POST", "/api/auth/register", { username: `h${Date.now() % 100000}`, password: "secret11" });
const id = (await call("POST", "/api/diagrams", { name: "hist", data: file("first") })).body.id;

// manual version, then edits that create automatic checkpoints
const manual = await call("POST", `/api/diagrams/${id}/versions`, { label: "처음 상태" });
assert.equal(manual.status, 200);
assert.equal(manual.body.reason, "manual");
assert.equal(manual.body.label, "처음 상태");
assert.equal(manual.body.entity_count, 1);
await call("PUT", `/api/diagrams/${id}`, { data: file("second") });
await sleep(100);
let list = (await call("GET", `/api/diagrams/${id}/versions`)).body;
assert.ok(list.length >= 2, "manual + checkpoint after the save");
assert.equal(list[list.length - 1].label, "처음 상태", "oldest last");

// restore keeps the replaced state, and reaches a live client as an op
const ws = new WebSocket(`${base.replace("http", "ws")}/ws/diagram/${id}`, { headers: { cookie: jar.cookie } });
const frames: any[] = [];
ws.on("message", (d: Buffer) => frames.push(JSON.parse(d.toString())));
ws.on("open", () => ws.send(JSON.stringify({ type: "hello", pending: [] })));
while (!frames.some((f) => f.type === "init")) await sleep(10);
const before0 = frames.filter((f) => f.type === "versions").length;
await call("POST", `/api/diagrams/${id}/versions`, { label: "live" });
while (frames.filter((f) => f.type === "versions").length === before0) await sleep(10);
assert.ok(true, "open editors are told to refresh the version list");
const r = await call("POST", `/api/diagrams/${id}/versions/${manual.body.id}/restore`);
assert.equal(r.status, 200);
assert.equal(await nameOf(id), "first", "restored");
while (!frames.some((f) => f.type === "op" && f.from === "server")) await sleep(10);
list = (await call("GET", `/api/diagrams/${id}/versions`)).body;
const before = list.find((v: any) => v.id === r.body.beforeRestoreId);
assert.equal(before.reason, "before_restore");
const beforeFull = (await call("GET", `/api/diagrams/${id}/versions/${before.id}`)).body;
assert.equal(beforeFull.data.entities[0].entity.name, "second", "the state before the restore is kept");
assert.equal(list.find((v: any) => v.id === r.body.restoredId).reason, "restore");
// ...so the restore can be undone by restoring that one
await call("POST", `/api/diagrams/${id}/versions/${before.id}/restore`);
assert.equal(await nameOf(id), "second");
ws.close();

// retention: at most `keep` versions
for (let i = 0; i < 6; i++) await call("POST", `/api/diagrams/${id}/versions`, { label: `m${i}` });
list = (await call("GET", `/api/diagrams/${id}/versions`)).body;
assert.equal(list.length, 5);
assert.equal(list[0].label, "m5");

// trash: delete moves it, restore brings it back, purge removes it
assert.equal((await call("DELETE", `/api/diagrams/${id}`)).status, 200);
assert.equal((await call("GET", "/api/diagrams")).body.length, 0);
assert.equal((await call("GET", `/api/diagrams/${id}`)).status, 404);
const trash = (await call("GET", "/api/trash")).body;
assert.equal(trash.length, 1);
assert.ok(new Date(trash[0].purge_at) > new Date(trash[0].deleted_at));
assert.equal((await call("POST", `/api/trash/${id}/restore`)).status, 200);
assert.equal(await nameOf(id), "second", "content intact after restore");
assert.equal((await call("GET", `/api/diagrams/${id}/versions`)).body.length, 5, "history intact");
await call("DELETE", `/api/diagrams/${id}`);
assert.equal((await call("DELETE", `/api/trash/${id}`)).status, 200);
assert.equal((await call("GET", "/api/trash")).body.length, 0);
assert.equal((await db.query(`SELECT count(*)::int AS n FROM diagram_versions WHERE diagram_id = $1`, [id]))[0].n, 0);

// automatic purge of old trash
const id2 = (await call("POST", "/api/diagrams", { name: "old", data: file("x") })).body.id;
await db.query(`UPDATE diagrams SET deleted_at = now() - interval '31 days' WHERE id = $1`, [id2]);
assert.equal(await history.purgeTrash(), 1);

await collab.shutdown();
server.close();
await db.close();
console.log("history + trash tests: all passed");
