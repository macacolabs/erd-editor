// Collaboration consistency: two editors, dropped connections, duplicate frames, server restart, stale saves.
// Clients use the real SyncEngine (src/components/erd/sync-engine.ts) against the real server room code.
// Run: npm test
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);
const { SyncEngine } = await import(`${root}/src/components/erd/sync-engine.ts`);
const { applyOp } = await import(`${root}/src/components/erd/ops.ts`);
const S = await import(`${root}/src/components/erd/sync.ts`);

const db = await openDb();

async function start(opts = {}) {
  const collab = createCollab(db, () => {}, opts);
  const api = createApi(db, collab);
  const server: Server = createServer((req, res) => void api(req, res).then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }));
  server.on("upgrade", (req, s, h) => { if (!collab.handleUpgrade(req, s, h)) s.destroy(); });
  await new Promise<void>((r) => server.listen(0, r));
  return { collab, server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}
let srv = await start({ saveDelayMs: 60_000 }); // snapshots effectively never written: the op log must carry everything

type Jar = { cookie?: string };
async function call(jar: Jar, method: string, path: string, body?: unknown) {
  const res = await fetch(srv.base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set) jar.cookie = set.split(";")[0];
  return { status: res.status, body: await res.json() };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms = 4000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
    await sleep(10);
  }
}

const col = (id: string, name: string, pk = false) => ({ id, name, logicalName: "", type: "BIGINT", size: "", isPK: pk, isFK: false, isNN: pk, isUnique: pk });
const file = {
  version: "1.0",
  entities: [
    { entity: { id: "u", name: "users", logicalName: "", description: "", color: "#000", columns: [col("u1", "id", true)] }, position: { x: 0, y: 0 } },
    { entity: { id: "o", name: "orders", logicalName: "", description: "", color: "#000", columns: [col("o1", "id", true)] }, position: { x: 300, y: 0 } },
  ],
  relationships: [],
  memos: [],
};

const alice: Jar = {};
const bob: Jar = {};
const tag = Date.now() % 100000;
await call(alice, "POST", "/api/auth/register", { username: `ca${tag}`, password: "secret11" });
await call(bob, "POST", "/api/auth/register", { username: `cb${tag}`, password: "secret22" });
const id = (await call(alice, "POST", "/api/diagrams", { name: "sync", data: file })).body.id;
const share = (await call(alice, "POST", `/api/diagrams/${id}/shares`, { role: "editor" })).body;

/** An editor: SyncEngine + the document it shows, over a real WebSocket. */
function editor(jar: Jar, q = "", name = "client") {
  const c = {
    name,
    ws: null as any,
    shown: null as any,
    notices: [] as string[],
    resyncs: 0,
    frames: [] as any[],
    engine: null as any,
    /** ignore incoming frames (to lose an ack on purpose) */
    deaf: false,
    open() {
      const ws = new WebSocket(`${srv.base.replace("http", "ws")}/ws/diagram/${id}${q}`, { headers: { cookie: jar.cookie } });
      c.ws = ws;
      ws.on("open", () => c.engine.hello());
      c.deaf = false;
      ws.on("message", (d: Buffer) => {
        if (c.deaf) return;
        const f = JSON.parse(d.toString());
        c.frames.push(f);
        if (f.type === "init") c.shown = c.engine.init(f.doc, f.version, f.applied ?? [], f.you.role !== "viewer");
        else if (f.type === "op") c.engine.remoteOp(f.op, f.args, f.version);
        else if (f.type === "ack") c.engine.ack(f.opId, f.version, !!f.dup);
        else if (f.type === "nack") c.engine.nack(f.opId, f.code);
      });
      ws.on("close", () => c.engine.closed());
      return c;
    },
    /** simulate a dropped connection (no close handshake) */
    drop() {
      c.ws.terminate();
      c.engine.closed();
    },
    edit(op: string, args: unknown[]) {
      c.shown = applyOp(c.shown, op, JSON.parse(JSON.stringify(args)));
      c.engine.emit(op, args);
    },
    get live() {
      return c.engine.live;
    },
  };
  c.engine = new SyncEngine(
    {
      send: (f: unknown) => c.ws?.readyState === 1 && c.ws.send(JSON.stringify(f)),
      show: (doc: any, fast?: { op: string; args: unknown[] }) => (c.shown = fast ? applyOp(c.shown, fast.op, fast.args) : doc),
      resync: () => {
        c.resyncs++;
        c.ws.terminate();
        setTimeout(() => c.open(), 20);
      },
      savePending: () => {},
      notify: (code: string) => c.notices.push(code),
    },
    name,
  );
  return c;
}
const settled = (...cs: any[]) => until(() => cs.every((c) => c.live && c.engine.pending.length === 0), "pending ops acknowledged");
const key = (d: any) => S.docKey(d);
const serverDoc = async () => (await srv.collab.current(id)).doc;
const entity = (d: any, eid: string) => d.entities.find((e: any) => e.id === eid);

// ---- 1. concurrent edits by two users converge, nothing lost ----
const A = editor(alice, "", "A").open();
const B = editor(bob, `?share=${share.token}`, "B").open();
await until(() => A.live && B.live, "both joined");
for (let i = 0; i < 20; i++) {
  A.edit("updateEntity", ["u", { description: `a${i}` }]);
  B.edit("updateEntity", ["u", { logicalName: `b${i}` }]);
  if (i % 5 === 0) {
    A.edit("addColumn", ["u", { id: `ua${i}`, name: `a_col${i}` }]);
    B.edit("addColumn", ["o", { id: `ob${i}`, name: `b_col${i}` }]);
  }
}
B.edit("setNodePosition", ["o", { x: 900, y: 40 }]);
await settled(A, B);
await sleep(50);
const s1 = await serverDoc();
assert.equal(key(A.shown), key(s1), "A shows the server document");
assert.equal(key(B.shown), key(s1), "B shows the server document");
assert.equal(entity(s1, "u").description, "a19");
assert.equal(entity(s1, "u").logicalName, "b19");
assert.equal(entity(s1, "u").columns.length, 1 + 4, "all of A's columns");
assert.equal(entity(s1, "o").columns.length, 1 + 4, "all of B's columns");
assert.deepEqual(s1.nodePositions.o, { x: 900, y: 40 });

// ---- 2. edits made while disconnected are kept and sent on reconnect; the other side's edits survive ----
B.drop();
B.edit("updateEntity", ["o", { name: "orders_offline" }]);
B.edit("addColumn", ["o", { id: "off1", name: "made_offline" }]);
A.edit("updateEntity", ["u", { name: "members" }]);
await settled(A);
assert.equal(B.engine.pending.length, 2, "offline edits are pending");
B.open();
await settled(A, B);
await sleep(50);
const s2 = await serverDoc();
assert.equal(entity(s2, "o").name, "orders_offline");
assert.ok(entity(s2, "o").columns.some((c: any) => c.id === "off1"));
assert.equal(entity(s2, "u").name, "members", "A's edit made meanwhile is kept");
assert.equal(key(A.shown), key(s2));
assert.equal(key(B.shown), key(s2));

// ---- 3. duplicate frames are applied once ----
const v3 = (await srv.collab.current(id)).version;
const dupFrame = JSON.stringify({ type: "op", opId: "dup-test-1", op: "addColumn", args: ["u", { id: "dupc", name: "dup" }] });
A.ws.send(dupFrame);
A.ws.send(dupFrame);
await until(() => A.frames.filter((f) => f.opId === "dup-test-1").length === 2, "two answers");
const answers = A.frames.filter((f) => f.opId === "dup-test-1");
assert.equal(answers[0].dup, false);
assert.equal(answers[1].dup, true);
assert.equal(answers[1].version, answers[0].version, "duplicate reports the original version");
assert.equal((await srv.collab.current(id)).version, v3 + 1);
assert.equal(entity(await serverDoc(), "u").columns.filter((c: any) => c.id === "dupc").length, 1);
await until(() => entity(B.shown, "u").columns.some((c: any) => c.id === "dupc"), "B got it once");
assert.equal(entity(B.shown, "u").columns.filter((c: any) => c.id === "dupc").length, 1);
// A sent that frame by hand, outside its engine: bring A back in line the way a real client would
A.drop();
A.open();
await settled(A, B);

// ---- 4. ack lost with the connection: the op is not applied twice after reconnect ----
const v4 = (await srv.collab.current(id)).version;
B.deaf = true;
B.edit("addColumn", ["o", { id: "lost-ack", name: "lost_ack" }]);
await until(() => srv.collab.current(id) && true, "");
for (let i = 0; i < 200 && (await srv.collab.current(id)).version === v4; i++) await sleep(10);
assert.equal((await srv.collab.current(id)).version, v4 + 1, "server applied the op");
B.drop(); // ...but B never saw the ack
assert.equal(B.engine.pending.length, 1, "B still thinks it is pending");
B.open();
await settled(A, B);
const s4 = await serverDoc();
assert.equal(entity(s4, "o").columns.filter((c: any) => c.id === "lost-ack").length, 1, "applied exactly once");
assert.equal(key(B.shown), key(s4));

// ---- 5. invalid and conflicting ops are refused before they are stored or relayed ----
const v5 = (await srv.collab.current(id)).version;
B.edit("updateColumn", ["o", "nope", { name: "x" }]);
B.edit("addEntity", [{ id: "u" }]); // id taken
B.edit("updateEntity", ["o", { name: 42 }]);
// well-formed, but would leave a relationship pointing at an entity that does not exist
B.edit("patch", [[{ k: "r", id: "rx", from: null, to: { id: "rx", sourceId: "u", targetId: "ghost", type: "ONE_TO_MANY_NON_IDENTIFYING" } }], null]);
await until(() => B.notices.length >= 4, "four refusals");
assert.deepEqual(B.notices.slice(-4), ["conflict", "conflict", "invalid", "invalid"]);
assert.equal((await srv.collab.current(id)).version, v5, "nothing stored");
assert.equal(key(B.shown), key(await serverDoc()), "B rolled back its refused edits");

const badDoc = await call(alice, "POST", "/api/diagrams", { name: "bad", data: { ...file, entities: [...file.entities, file.entities[0]] } });
assert.equal(badDoc.status, 400);
assert.equal(badDoc.body.error, "invalid_document");
assert.match(badDoc.body.detail, /duplicate id/);
assert.equal((await call(alice, "POST", "/api/diagrams", { name: "future", data: { ...file, version: "7.0" } })).body.error, "unsupported_version");

// ---- 6. stale full-document saves are refused, current ones go through the op log ----
const live = await call(alice, "GET", `/api/diagrams/${id}`);
assert.equal(live.body.version, (await srv.collab.current(id)).version, "GET returns the live version");
assert.equal(live.body.data.entities.find((e: any) => e.entity.id === "o").entity.name, "orders_offline", "GET returns the live document");
const stale = await call(alice, "PUT", `/api/diagrams/${id}`, { data: file, baseVersion: 1 });
assert.equal(stale.status, 409);
assert.equal(stale.body.error, "version_conflict");
assert.equal(entity(await serverDoc(), "u").name, "members", "stale save did not overwrite");

// ---- 7. undo restores only what is still the undoing user's value ----
{
  const before = await serverDoc();
  const step = S.diffDocs(before, applyOp(applyOp(before, "updateEntity", ["u", { color: "#111111" }]), "updateEntity", ["o", { color: "#222222" }]));
  A.edit("updateEntity", ["u", { color: "#111111" }]);
  A.edit("updateEntity", ["o", { color: "#222222" }]);
  await settled(A, B);
  B.edit("updateEntity", ["o", { description: "B changed this after A" }]);
  await settled(A, B);
  const r = S.applyPatch(A.shown, S.invertPatch(step));
  assert.equal(r.applied.length, 1, "users is restored");
  assert.equal(r.skipped.length, 1, "orders was changed by B since: skipped");
  A.edit("patch", [r.applied, null]);
  await settled(A, B);
  const s7 = await serverDoc();
  assert.equal(entity(s7, "u").color, "#000");
  assert.equal(entity(s7, "o").color, "#222222");
  assert.equal(entity(s7, "o").description, "B changed this after A", "B's later edit survives A's undo");
}

// ---- 8. server restart: acknowledged ops survive although no snapshot was written ----
const beforeRestart = key(await serverDoc());
const versionBefore = (await srv.collab.current(id)).version;
A.ws.terminate();
B.ws.terminate();
A.engine.closed();
B.engine.closed();
srv.server.closeAllConnections?.();
srv.server.close();
// no shutdown(): simulates a crash; diagrams.data is still the original file
const row = await db.query(`SELECT version FROM diagrams WHERE id = $1`, [id]);
assert.equal(Number(row[0].version), 0, "no snapshot was saved before the crash");
srv = await start({ saveDelayMs: 50 });
const after = await srv.collab.current(id);
assert.equal(after.version, versionBefore);
assert.equal(key(after.doc), beforeRestart, "document rebuilt from the op log");
A.open();
B.open();
B.edit("updateEntity", ["o", { name: "after_restart" }]);
await settled(A, B);
await sleep(200);
assert.equal(entity(await serverDoc(), "o").name, "after_restart");
assert.equal(key(A.shown), key(B.shown));
const saved = await db.query(`SELECT version FROM diagrams WHERE id = $1`, [id]);
assert.equal(Number(saved[0].version), versionBefore + 1, "snapshot written after the restart");

// ---- 8b. an older document (FK columns without relationship links) is migrated once, through the op log ----
{
  const legacy = structuredClone(file);
  legacy.entities[1].entity.columns.push({ ...col("ou", "user_id"), isFK: true, refEntityId: "u", refColumnId: "u1" } as any);
  (legacy.relationships as any[]).push({ id: "rel1", sourceId: "u", targetId: "o", type: "ONE_TO_MANY_NON_IDENTIFYING" });
  const lid = (await call(alice, "POST", "/api/diagrams", { name: "legacy", data: legacy })).body.id;
  const cur = await srv.collab.current(lid);
  assert.equal(cur.version, 1, "migration stored as one op");
  assert.equal(cur.doc.entities[1].columns.find((c: any) => c.id === "ou").fkRelationshipId, "rel1");
  const again = await srv.collab.current(lid);
  assert.equal(again.version, 1, "not repeated");
}

// ---- 9. viewers cannot change anything ----
const view = (await call(alice, "POST", `/api/diagrams/${id}/shares`, { role: "viewer" })).body;
const V = editor(bob, `?share=${view.token}`, "V").open();
await until(() => V.live, "viewer joined");
V.ws.send(JSON.stringify({ type: "op", opId: "viewer-1", op: "deleteEntity", args: ["u"] }));
await until(() => V.frames.some((f) => f.type === "nack" && f.opId === "viewer-1"), "viewer refused");
assert.equal(V.frames.find((f) => f.opId === "viewer-1").code, "forbidden");
assert.ok(entity(await serverDoc(), "u"));

for (const c of [A, B, V]) c.ws.close();
await srv.collab.shutdown();
srv.server.close();
await db.close();
console.log("collab consistency tests: all passed");
