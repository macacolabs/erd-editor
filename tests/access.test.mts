// Access revocation takes effect on open connections; share expiry; WebSocket Origin; sign-in rate limits.
// Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);

const db = await openDb();
const collab = createCollab(db, () => {}, { heartbeatMs: 300 });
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
  return { status: res.status, body: await res.json(), headers: res.headers };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const file = {
  version: "1.0",
  entities: [{ entity: { id: "e1", name: "t", logicalName: "", description: "", color: "#000", columns: [] }, position: { x: 0, y: 0 } }],
  relationships: [],
  memos: [],
};

/** Connect, say hello, wait for init. */
async function join(jar: Jar, id: number, q = "", headers: Record<string, string> = {}, autoPong = true) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/diagram/${id}${q}`, { autoPong, headers: { ...(jar.cookie ? { cookie: jar.cookie } : {}), ...headers } });
  const frames: any[] = [];
  let closed = false;
  ws.on("message", (d: Buffer) => frames.push(JSON.parse(d.toString())));
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", pending: [] })));
  ws.on("close", () => (closed = true));
  ws.on("error", () => {});
  for (let i = 0; i < 300 && !frames.some((f) => f.type === "init" || f.type === "error") && !closed; i++) await sleep(10);
  return { ws, frames, isClosed: () => closed };
}
const waitClosed = async (c: { isClosed: () => boolean }) => {
  for (let i = 0; i < 300 && !c.isClosed(); i++) await sleep(10);
  return c.isClosed();
};

const owner: Jar = {};
const guest: Jar = {};
const tag = Date.now() % 100000;
await call(owner, "POST", "/api/auth/register", { username: `ao${tag}`, password: "secret11" });
await call(guest, "POST", "/api/auth/register", { username: `ag${tag}`, password: "secret22" });
const id = (await call(owner, "POST", "/api/diagrams", { name: "acl", data: file })).body.id;
const versionNow = async () => (await collab.current(id)).version;

// ---- revoking a share link drops the people who joined with it, at once ----
const share = (await call(owner, "POST", `/api/diagrams/${id}/shares`, { role: "editor" })).body;
const g = await join(guest, id, `?share=${share.token}`);
assert.ok(g.frames.some((f) => f.type === "init"));
const o = await join(owner, id);
assert.equal((await call(owner, "DELETE", `/api/diagrams/${id}/shares/${share.id}`)).status, 200);
assert.ok(await waitClosed(g), "guest connection closed");
assert.equal(g.frames.find((f) => f.type === "error")?.code, "forbidden");
assert.equal(o.isClosed(), false, "owner unaffected");
const v0 = await versionNow();
try {
  g.ws.send(JSON.stringify({ type: "op", opId: "after-revoke", op: "updateEntity", args: ["e1", { name: "hacked" }] }));
} catch {
  // socket already closed: nothing can be sent
}
await sleep(100);
assert.equal(await versionNow(), v0, "nothing stored after revocation");
assert.equal((await collab.current(id)).doc.entities[0].name, "t");
const again = await join(guest, id, `?share=${share.token}`);
assert.equal(again.frames.find((f) => f.type === "error")?.code, "forbidden", "revoked link cannot reconnect");

// ---- signing out drops that session's connections ----
await call(owner, "POST", "/api/auth/logout");
assert.ok(await waitClosed(o), "owner connection closed on sign-out");
await call(owner, "POST", "/api/auth/login", { username: `ao${tag}`, password: "secret11" });

// ---- share expiry ----
const short = (await call(owner, "POST", `/api/diagrams/${id}/shares`, { role: "editor", expiresInDays: 1 })).body;
assert.ok(short.expires_at, "expiry returned");
assert.equal((await call(owner, "POST", `/api/diagrams/${id}/shares`, { role: "editor", expiresInDays: 0 })).status, 400);
const live = await join(guest, id, `?share=${short.token}`);
assert.ok(live.frames.some((f) => f.type === "init"));
await db.query(`UPDATE diagram_shares SET expires_at = now() - interval '1 minute' WHERE id = $1`, [short.id]);
assert.equal((await call(guest, "GET", `/api/shared/${short.token}`)).status, 403, "expired link refused");
assert.equal(await collab.revalidate(), 1, "periodic check drops the expired link's connection");
assert.ok(await waitClosed(live));
assert.equal((await call(owner, "GET", `/api/diagrams/${id}/shares`)).body.some((s: any) => s.id === short.id), false, "expired links not listed");

// ---- an expired session is dropped by the periodic check ----
const o2 = await join(owner, id);
assert.ok(o2.frames.some((f) => f.type === "init"));
await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE username = $1)`, [`ao${tag}`]);
assert.equal(await collab.revalidate(), 1);
assert.ok(await waitClosed(o2));
await call(owner, "POST", "/api/auth/login", { username: `ao${tag}`, password: "secret11" });

// ---- trashing the diagram drops everyone ----
const s3 = (await call(owner, "POST", `/api/diagrams/${id}/shares`, { role: "viewer" })).body;
const v = await join(guest, id, `?share=${s3.token}`);
await call(owner, "DELETE", `/api/diagrams/${id}`);
assert.ok(await waitClosed(v));
assert.equal((await join(guest, id, `?share=${s3.token}`)).frames.find((f) => f.type === "error")?.code, "forbidden");
await call(owner, "POST", `/api/trash/${id}/restore`);

// ---- WebSocket Origin ----
const evil = await join(owner, id, "", { origin: "http://evil.example" });
assert.ok(evil.isClosed() && !evil.frames.length, "cross-site origin refused");
const same = await join(owner, id, "", { origin: `http://127.0.0.1:${port}` });
assert.ok(same.frames.some((f) => f.type === "init"), "same-origin accepted");
same.ws.close();

// ---- a connection that stops answering pings is removed (no ghost participants) ----
const quiet = await join(owner, id, "", {}, false);
const watcher = await join(owner, id);
assert.ok(quiet.frames.some((f) => f.type === "init"));
assert.ok(await waitClosed(quiet), "silent connection dropped by the heartbeat");
await sleep(50);
const last = watcher.frames.filter((f) => f.type === "presence").pop();
assert.equal(last.participants.length, 1, "others see it leave");
assert.equal(watcher.isClosed(), false, "answering connections stay");
watcher.ws.close();

// ---- sign-in attempts are limited ----
const victim = `ag${tag}`;
for (let i = 0; i < 10; i++) assert.equal((await call({}, "POST", "/api/auth/login", { username: victim, password: `wrong-${i}` })).status, 401);
const blocked = await call({}, "POST", "/api/auth/login", { username: victim, password: "secret22" });
assert.equal(blocked.status, 429, "locked after 10 failures even with the right password");
assert.equal(blocked.body.error, "too_many_attempts");
assert.ok(Number(blocked.headers.get("retry-after")) > 0);
assert.equal((await call({}, "POST", "/api/auth/login", { username: `ao${tag}`, password: "secret11" })).status, 200, "other accounts unaffected");

await collab.shutdown();
server.close();
await db.close();
console.log("access tests: all passed");
