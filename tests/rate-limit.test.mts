// Sign-up limit per address, set with REGISTER_PER_HOUR. Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
process.env.REGISTER_PER_HOUR = "12"; // read when server/api.ts loads
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { limitFromEnv } = await import(`${root}/server/rate-limit.ts`);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);

assert.equal(limitFromEnv("X", 10, { X: "40" }), 40);
for (const bad of [undefined, "", " ", "0", "-3", "abc", "1.5"]) assert.equal(limitFromEnv("X", 10, { X: bad }), 10, String(bad));

const db = await openDb();
const api = createApi(db, createCollab(db), () => {});
const server = createServer((req, res) => void api(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/auth/register`;
// every attempt counts, also one with bad input
const attempt = async () => (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status;
for (let i = 1; i <= 12; i++) assert.equal(await attempt(), 400, `attempt ${i} is let through`);
assert.equal(await attempt(), 429, "the 13th is refused");

console.log("rate limit tests: all passed");
process.exit(0);
