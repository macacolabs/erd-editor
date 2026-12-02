// /mcp over HTTP: bearer auth, JSON-RPC initialize / tools/list / tools/call. Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);
const { createHistory } = await import(`${root}/server/history.ts`);
const { createEditLocks } = await import(`${root}/server/edit-locks.ts`);
const { createMcpHandler, staticTokenAuth } = await import(`${root}/server/mcp.ts`);

const db = await openDb();
const history = createHistory(db);
const locks = createEditLocks({ ttlMs: 120_000 });
const collab = createCollab(db, () => {}, { locks });
const api = createApi(db, collab, () => {}, history, locks);
let publicUrl: string | null = null;
const mcp = createMcpHandler({ db, collab, history, locks, authenticate: staticTokenAuth(db), publicUrl: () => publicUrl });
const server = createServer((req, res) =>
  void mcp(req, res)
    .then((h: boolean) => h || api(req, res))
    .then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }),
);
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
const alice: Jar = {};
await call(alice, "POST", "/api/auth/register", { username: "alice1", password: "secret11" });
await call(alice, "POST", "/api/diagrams", { name: "d", data: { version: "1.0", entities: [], relationships: [], memos: [] } });
const tok = (await call(alice, "POST", "/api/mcp-tokens", { label: "test" })).body.token as string;

const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
const rpc = (body: unknown, auth: string | null = tok) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
    body: JSON.stringify(body),
  });

// without PUBLIC_URL the endpoint says so
const unset = await rpc(init);
assert.equal(unset.status, 503);
assert.equal((await unset.json()).error, "public_url_not_set");
publicUrl = base;

const noAuth = await rpc(init, null);
assert.equal(noAuth.status, 401);
const challenge = noAuth.headers.get("www-authenticate") ?? "";
assert.match(challenge, new RegExp(`^Bearer resource_metadata="${base}/\\.well-known/oauth-protected-resource/mcp", scope="erd:read erd:write"$`));
const bad = await rpc(init, "wrong");
assert.equal(bad.status, 401);
assert.match(bad.headers.get("www-authenticate") ?? "", /error="invalid_token"/);

const started = await rpc(init);
assert.equal(started.status, 200);
const initBody = await started.json();
assert.equal(initBody.result.serverInfo.name, "erd");
const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
const names = list.result.tools.map((t: { name: string }) => t.name);
for (const n of ["list_diagrams", "get_diagram", "start_editing", "add_entity", "apply_ddl"]) assert.ok(names.includes(n), n);
assert.ok(list.result.tools.find((t: { name: string }) => t.name === "add_entity").inputSchema.properties.edit_token, "schemas are published");
const got = await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_diagrams", arguments: {} } })).json();
assert.equal(got.result.isError ?? false, false);
assert.ok(Array.isArray(got.result.structuredContent?.workspaces), "structured result alongside the text");
assert.match(got.result.content[0].text, /1 diagram/);
const failed = await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_diagram", arguments: { diagram_id: 999 } } })).json();
assert.equal(failed.result.isError, true, "tool errors come back as results");
assert.equal((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${tok}` } })).status, 405, "no SSE stream (stateless)");
// the SDK's own client (what Claude Code / Desktop use) talks to it
{
  const { Client } = await import(`${root}/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { StreamableHTTPClientTransport } = await import(`${root}/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js`);
  const client = new Client({ name: "sdk-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok}` } } }));
  const r = await client.callTool({ name: "list_diagrams", arguments: {} });
  assert.match(r.content[0].text, /1 diagram/);
  await client.close();
}
// an MCP token is not a session
assert.equal((await fetch(`${base}/api/diagrams`, { headers: { authorization: `Bearer ${tok}` } })).status, 401);
// a deleted token stops working
const [{ id: tokenId }] = (await call(alice, "GET", "/api/mcp-tokens")).body;
await call(alice, "DELETE", `/api/mcp-tokens/${tokenId}`);
assert.equal((await rpc(init)).status, 401);

await collab.shutdown();
server.close();
await db.close();
console.log("mcp ok");
