// A client sends "hello" as soon as the socket opens, while the server is still looking up the session and
// loading the room. With a database that answers slowly (PostgreSQL over the network) that first frame must not
// be lost. Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { default: WebSocket } = await import(`${root}/node_modules/ws/wrapper.mjs`);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const db = await openDb();
// every query of the collaboration server takes 40 ms, like a database on another host
const slowDb = { ...db, query: async (sql: string, params?: unknown[]) => (await sleep(40), db.query(sql, params)) };
const collab = createCollab(slowDb as typeof db);
const api = createApi(db, collab);
const server = createServer((req, res) => void api(req, res).then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }));
server.on("upgrade", (req, s, h) => { if (!collab.handleUpgrade(req, s, h)) s.destroy(); });
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;

const reg = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ username: "slowpoke", password: "secret11" }),
});
const cookie = reg.headers.get("set-cookie")!.split(";")[0];
const file = { version: "1.0", entities: [], relationships: [], memos: [] };
const d = await (
  await fetch(`http://127.0.0.1:${port}/api/diagrams`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ name: "d", data: file }),
  })
).json();

const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/diagram/${d.id}`, { headers: { cookie } });
const frames: { type: string }[] = [];
ws.on("message", (b: Buffer) => frames.push(JSON.parse(b.toString())));
ws.on("open", () => ws.send(JSON.stringify({ type: "hello", pending: [] })));
for (let i = 0; i < 300 && !frames.some((f) => f.type === "init"); i++) await sleep(10);
assert.ok(frames.some((f) => f.type === "init"), "hello sent right after open is answered with init");

ws.close();

// frames buffered before the session is checked are capped by size: an unauthenticated client cannot make the
// server hold more than one maximum-size frame while it waits for the database
// a made-up session cookie makes the server wait for the (slow) session lookup
const flood = new WebSocket(`ws://127.0.0.1:${port}/ws/diagram/${d.id}`, { headers: { cookie: "erd_sid=not-a-real-session" } });
let floodClose: number | null = null;
flood.on("close", (code: number) => (floodClose = code));
flood.on("error", () => {});
await new Promise<void>((r) => flood.on("open", () => r()));
const chunk = "x".repeat(5 * 1024 * 1024);
flood.send(chunk);
flood.send(chunk);
for (let i = 0; i < 300 && floodClose === null; i++) await sleep(10);
assert.equal(floodClose, 1009, "connection closed as 'message too big' once the pre-setup buffer is full");

await collab.shutdown();
server.close();
await db.close();
console.log("collab-join ok");
