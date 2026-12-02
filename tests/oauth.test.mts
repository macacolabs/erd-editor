// OAuth for MCP clients (claude.ai connectors): metadata, client registration (DCR, CIMD), authorization code with
// PKCE, tokens, refresh rotation, revocation, and what /mcp accepts. Run: npm test
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { openDb } = await import(`${root}/server/db.ts`);
const { createCollab } = await import(`${root}/server/collab.ts`);
const { createApi } = await import(`${root}/server/api.ts`);
const { createHistory } = await import(`${root}/server/history.ts`);
const { createEditLocks } = await import(`${root}/server/edit-locks.ts`);
const { createMcpHandler, staticTokenAuth } = await import(`${root}/server/mcp.ts`);
const { createOAuth, isPublicAddress } = await import(`${root}/server/oauth.ts`);

const clock = Date.now();
const db = await openDb();
const history = createHistory(db);
const locks = createEditLocks({ ttlMs: 120_000 });
const collab = createCollab(db, () => {}, { locks });
let base = "";
const cimdDocs = new Map<string, unknown>();
const oauth = createOAuth({
  db,
  collab,
  publicUrl: () => base,
  now: () => clock,
  fetchMetadata: async (url: string) => {
    if (!cimdDocs.has(url)) throw new Error("not found");
    return cimdDocs.get(url);
  },
});
const api = createApi(db, collab, () => {}, history, locks, oauth);
const statics = staticTokenAuth(db);
const mcp = createMcpHandler({
  db, collab, history, locks,
  authenticate: async (t: string) => (await oauth.authenticate(t)) ?? (await statics(t)),
  publicUrl: () => base,
});
const server = createServer((req, res) =>
  void oauth.handle(req, res)
    .then((h: boolean) => h || mcp(req, res))
    .then((h: boolean) => h || api(req, res))
    .then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }),
);
await new Promise<void>((r) => server.listen(0, r));
base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

type Jar = { cookie?: string };
async function call(jar: Jar, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get("set-cookie");
  if (set) jar.cookie = set.split(";")[0];
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* HTML or empty */ }
  return { status: res.status, body: parsed, headers: res.headers };
}
const postJson = (path: string, body: unknown) => call({}, "POST", path, body);

// ---- metadata ----
const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
assert.equal(prm.resource, `${base}/mcp`);
assert.deepEqual(prm.authorization_servers, [base]);
assert.deepEqual(prm.scopes_supported, ["erd:read", "erd:write"]);
assert.deepEqual(await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json(), prm, "root form too");
const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
assert.equal(asm.issuer, base);
assert.equal(asm.authorization_endpoint, `${base}/oauth/authorize`);
assert.equal(asm.token_endpoint, `${base}/oauth/token`);
assert.equal(asm.registration_endpoint, `${base}/oauth/register`);
assert.equal(asm.revocation_endpoint, `${base}/oauth/revoke`);
assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
assert.deepEqual(asm.response_types_supported, ["code"]);
assert.equal(asm.client_id_metadata_document_supported, true);

// ---- dynamic client registration ----
const CB = "https://claude.ai/api/mcp/auth_callback";
const reg = await postJson("/oauth/register", { client_name: "Claude", redirect_uris: [CB] });
assert.equal(reg.status, 201);
assert.ok(reg.body.client_id);
assert.equal(reg.body.token_endpoint_auth_method, "none");
assert.equal(reg.body.client_secret, undefined);
const cid = reg.body.client_id as string;
assert.equal((await postJson("/oauth/register", { redirect_uris: ["http://evil.example/cb"] })).status, 400, "plain http only for localhost");
assert.equal((await postJson("/oauth/register", { redirect_uris: [] })).status, 400);
assert.equal((await postJson("/oauth/register", { redirect_uris: ["http://localhost:4567/cb"] })).status, 201, "localhost is fine");
const confidential = await postJson("/oauth/register", { client_name: "Server app", redirect_uris: [CB], token_endpoint_auth_method: "client_secret_post" });
assert.ok(confidential.body.client_secret, "a secret only when asked for");

// ---- client ID metadata documents ----
assert.equal(isPublicAddress("10.1.2.3"), false);
assert.equal(isPublicAddress("127.0.0.1"), false);
assert.equal(isPublicAddress("100.100.1.1"), false, "CGNAT / Tailscale");
assert.equal(isPublicAddress("169.254.169.254"), false, "cloud metadata");
assert.equal(isPublicAddress("192.168.0.5"), false);
assert.equal(isPublicAddress("::1"), false);
assert.equal(isPublicAddress("fd00::1"), false);
assert.equal(isPublicAddress("::ffff:10.0.0.1"), false);
assert.equal(isPublicAddress("8.8.8.8"), true);
assert.equal(isPublicAddress("2606:4700::1111"), true);
const cimdUrl = "https://client.example/meta.json";
cimdDocs.set(cimdUrl, { client_id: cimdUrl, client_name: "Doc client", redirect_uris: ["https://client.example/cb"] });
const cimd = await oauth.clients.resolve(cimdUrl);
assert.equal(cimd?.name, "Doc client");
assert.equal(cimd?.kind, "cimd");
cimdDocs.set("https://client.example/liar.json", { client_id: "https://other.example/x", redirect_uris: ["https://client.example/cb"] });
assert.equal(await oauth.clients.resolve("https://client.example/liar.json"), null, "client_id must match the URL");
assert.equal(await oauth.clients.resolve("https://client.example/missing.json"), null);
assert.equal((await oauth.clients.resolve(cid))?.kind, "dcr");
assert.equal(await oauth.clients.resolve("unknown"), null);

// ---- PUBLIC_URL unset ----
{
  const saved = base;
  base = "";
  assert.equal((await fetch(`${saved}/.well-known/oauth-authorization-server`)).status, 503);
  base = saved;
}

/*__TASK5__*/

await collab.shutdown();
server.close();
await db.close();
console.log("oauth ok");
void createHash; void randomBytes; void call;
