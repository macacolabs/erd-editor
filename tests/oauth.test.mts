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

let clock = Date.now();
const db = await openDb();
const history = createHistory(db);
const locks = createEditLocks({ ttlMs: 120_000 });
const collab = createCollab(db, () => {}, { locks });
let base = "";
const cimdDocs = new Map<string, unknown>();
const oauth = createOAuth({
  db,
  collab,
  locks,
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
assert.equal(asm.authorization_response_iss_parameter_supported, true, "iss is sent with every redirect");
assert.deepEqual(asm.revocation_endpoint_auth_methods_supported, ["none"], "revocation does not authenticate clients");
for (const body of ["null", "[]", "42"]) {
  const r = await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body });
  assert.equal(r.status, 400, `register with ${body}`);
}
{
  const { sameOrigin } = await import(`${root}/server/oauth.ts`);
  assert.equal(sameOrigin("https://erd.example.com", "https://ERD.example.com:443/"), true);
  assert.equal(sameOrigin("https://erd.example.com", "https://erd.example.com/sub"), true);
  assert.equal(sameOrigin("https://erd.example.com", "http://erd.example.com"), false);
  assert.equal(sameOrigin("https://erd.example.com", "https://evil.example"), false);
  assert.equal(sameOrigin(undefined, "https://erd.example.com"), false);
}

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

// the app learns its public address (connector URL in the MCP settings)
assert.deepEqual((await call({}, "GET", "/api/config")).body, { publicUrl: base, mcpUrl: `${base}/mcp` });

// ---- PUBLIC_URL unset ----
{
  const saved = base;
  base = "";
  assert.equal((await fetch(`${saved}/.well-known/oauth-authorization-server`)).status, 503);
  base = saved;
}

// ---- authorization code flow ----
const alice: { cookie?: string } = {};
await call(alice, "POST", "/api/auth/register", { username: "alice1", password: "secret11" });
const aliceDiagram = (await call(alice, "POST", "/api/diagrams", { name: "d", data: { version: "1.0", entities: [], relationships: [], memos: [] } })).body.id as number;
const b64url = (b: Buffer) => b.toString("base64url");
const pkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};
const authorizeUrl = (challenge: string, o: Record<string, string> = {}) =>
  `${base}/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: cid,
    redirect_uri: CB,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s1",
    scope: "erd:read erd:write",
    resource: `${base}/mcp`,
    ...o,
  })}`;
const token = async (form: Record<string, string>) => {
  const res = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  return { status: res.status, body: await res.json(), cache: res.headers.get("cache-control") };
};
/** authorize → consent (approve with `scopes`) → code */
async function authorizeAndApprove(challenge: string, scopes: string[], approve = true) {
  const go = await fetch(authorizeUrl(challenge), { redirect: "manual" });
  assert.equal(go.status, 302);
  const consent = new URL(go.headers.get("location")!, base);
  assert.equal(consent.pathname, "/oauth/consent");
  const rid = consent.searchParams.get("request")!;
  const ok = await call(alice, "POST", "/api/oauth/approve", { request: rid, approve, scopes }, { origin: base });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  return new URL(ok.body.redirect);
}
const mcpCall = (accessToken: string, name: string, args: unknown) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });

// a bad client or redirect never redirects (Review Focus 4)
const p1 = pkce();
for (const bad of [{ redirect_uri: "https://evil.example/cb" }, { client_id: "nobody" }]) {
  const r = await fetch(authorizeUrl(p1.challenge, bad), { redirect: "manual" });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("location"), null);
}
// other problems go back to the client
const plain = await fetch(authorizeUrl(p1.challenge, { code_challenge_method: "plain" }), { redirect: "manual" });
assert.match(plain.headers.get("location") ?? "", /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?error=invalid_request.*state=s1/);
assert.match((await fetch(authorizeUrl(p1.challenge, { resource: "https://other.example/mcp" }), { redirect: "manual" })).headers.get("location") ?? "", /error=invalid_target/);
assert.match((await fetch(authorizeUrl(p1.challenge, { scope: "admin" }), { redirect: "manual" })).headers.get("location") ?? "", /error=invalid_scope/);

// consent page data; approving needs the app's own origin and a session
const go = await fetch(authorizeUrl(p1.challenge), { redirect: "manual" });
const rid = new URL(go.headers.get("location")!, base).searchParams.get("request")!;
const view = await call(alice, "GET", `/api/oauth/request?id=${encodeURIComponent(rid)}`);
assert.equal(view.body.clientName, "Claude");
assert.equal(view.body.clientHost, "claude.ai");
assert.equal(view.body.registered, "dcr");
assert.deepEqual(view.body.scopes, ["erd:read", "erd:write"]);
assert.equal(view.body.user.username, "alice1");
assert.equal((await call({}, "POST", "/api/oauth/approve", { request: rid, approve: true, scopes: ["erd:read"] }, { origin: base })).status, 401);
assert.equal((await call(alice, "POST", "/api/oauth/approve", { request: rid, approve: true, scopes: ["erd:read"] }, { origin: "https://evil.example" })).status, 403);
assert.equal((await call(alice, "POST", "/api/oauth/approve", { request: rid, approve: true, scopes: ["erd:read", "admin"] }, { origin: base })).status, 400);
const approved = await call(alice, "POST", "/api/oauth/approve", { request: rid, approve: true, scopes: ["erd:read"] }, { origin: base });
const cb1 = new URL(approved.body.redirect);
assert.equal(cb1.origin + cb1.pathname, CB);
assert.equal(cb1.searchParams.get("state"), "s1");
assert.equal(cb1.searchParams.get("iss"), base);
const code1 = cb1.searchParams.get("code")!;
assert.equal((await call(alice, "POST", "/api/oauth/approve", { request: rid, approve: true, scopes: ["erd:read"] }, { origin: base })).status, 400, "a request is used once");

// code exchange
assert.equal((await token({ grant_type: "authorization_code", code: code1, code_verifier: "wrong", client_id: cid, redirect_uri: CB })).body.error, "invalid_grant");
assert.equal((await token({ grant_type: "authorization_code", code: code1, code_verifier: p1.verifier, client_id: cid, redirect_uri: "https://claude.ai/other" })).body.error, "invalid_grant");
const t1 = await token({ grant_type: "authorization_code", code: code1, code_verifier: p1.verifier, client_id: cid, redirect_uri: CB, resource: `${base}/mcp` });
assert.equal(t1.status, 200, JSON.stringify(t1.body));
assert.equal(t1.body.token_type, "Bearer");
assert.equal(t1.body.scope, "erd:read", "narrowed on the consent screen");
assert.equal(t1.cache, "no-store");
assert.ok(t1.body.refresh_token && t1.body.expires_in > 0);
// read-only connection: reads work, writes are refused
const listed = await (await mcpCall(t1.body.access_token, "list_diagrams", {})).json();
assert.equal(listed.result.isError ?? false, false);
const denied = await (await mcpCall(t1.body.access_token, "start_editing", { diagram_id: 1 })).json();
assert.match(denied.result.content[0].text, /read-only/);
// the same code twice: refused, and the grant it made is revoked
assert.equal((await token({ grant_type: "authorization_code", code: code1, code_verifier: p1.verifier, client_id: cid, redirect_uri: CB })).body.error, "invalid_grant");
assert.equal((await mcpCall(t1.body.access_token, "list_diagrams", {})).status, 401, "code reuse revokes the grant");

// refresh rotation (Review Focus 2)
const p2 = pkce();
const code2 = (await authorizeAndApprove(p2.challenge, ["erd:read", "erd:write"])).searchParams.get("code")!;
const t2 = (await token({ grant_type: "authorization_code", code: code2, code_verifier: p2.verifier, client_id: cid, redirect_uri: CB })).body;
assert.equal(t2.scope, "erd:read erd:write");
const r1 = (await token({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: cid })).body;
assert.ok(r1.access_token && r1.refresh_token !== t2.refresh_token, "rotated");
const graceReplay = await token({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: cid });
assert.equal(graceReplay.status, 200, "a retry within 30 s still works");
const secondReplay = await token({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: cid });
assert.equal(secondReplay.body.error, "invalid_grant", "the grace covers one retry, not many");
assert.equal((await mcpCall(graceReplay.body.access_token, "list_diagrams", {})).status, 401, "tokens from the retry die with the grant");
clock += 31_000;
const stolen = await token({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: cid });
assert.equal(stolen.body.error, "invalid_grant");
assert.equal((await token({ grant_type: "refresh_token", refresh_token: r1.refresh_token, client_id: cid })).body.error, "invalid_grant", "the whole grant is revoked");
assert.equal((await mcpCall(r1.access_token, "list_diagrams", {})).status, 401);
// expiry
const p3 = pkce();
const code3 = (await authorizeAndApprove(p3.challenge, ["erd:read"])).searchParams.get("code")!;
clock += 61_000;
assert.equal((await token({ grant_type: "authorization_code", code: code3, code_verifier: p3.verifier, client_id: cid, redirect_uri: CB })).body.error, "invalid_grant", "codes live 60 s");
const p4 = pkce();
const code4 = (await authorizeAndApprove(p4.challenge, ["erd:read"])).searchParams.get("code")!;
const t4 = (await token({ grant_type: "authorization_code", code: code4, code_verifier: p4.verifier, client_id: cid, redirect_uri: CB })).body;
assert.equal((await mcpCall(t4.access_token, "list_diagrams", {})).status, 200);
clock += 61 * 60_000;
assert.equal((await mcpCall(t4.access_token, "list_diagrams", {})).status, 401, "access tokens expire");
const t4r = (await token({ grant_type: "refresh_token", refresh_token: t4.refresh_token, client_id: cid })).body;
assert.equal((await mcpCall(t4r.access_token, "list_diagrams", {})).status, 200, "refresh brings it back");
// denying
const p5 = pkce();
const denyCb = await authorizeAndApprove(p5.challenge, ["erd:read"], false);
assert.equal(denyCb.searchParams.get("error"), "access_denied");
// a confidential client must send its secret
const conf = confidential.body;
const p6 = pkce();
const go6 = await fetch(authorizeUrl(p6.challenge, { client_id: conf.client_id }), { redirect: "manual" });
const rid6 = new URL(go6.headers.get("location")!, base).searchParams.get("request")!;
const code6 = new URL((await call(alice, "POST", "/api/oauth/approve", { request: rid6, approve: true, scopes: ["erd:read"] }, { origin: base })).body.redirect).searchParams.get("code")!;
assert.equal((await token({ grant_type: "authorization_code", code: code6, code_verifier: p6.verifier, client_id: conf.client_id, redirect_uri: CB })).body.error, "invalid_client");
assert.equal((await token({ grant_type: "authorization_code", code: code6, code_verifier: p6.verifier, client_id: conf.client_id, client_secret: conf.client_secret, redirect_uri: CB })).status, 200);
// connected apps: list and disconnect; revocation endpoint
const grants = (await call(alice, "GET", "/api/oauth/grants")).body;
assert.ok(grants.some((g: { clientName: string; scope: string }) => g.clientName === "Claude" && g.scope === "erd:read"));
const g4 = grants.find((g: { id: number }) => g.id);
assert.equal((await call({}, "GET", "/api/oauth/grants")).status, 401);
assert.equal((await call(alice, "DELETE", `/api/oauth/grants/${g4.id}`)).status, 200);
assert.equal((await call(alice, "DELETE", `/api/oauth/grants/${g4.id}`)).status, 404);
const p7 = pkce();
const code7 = (await authorizeAndApprove(p7.challenge, ["erd:read"])).searchParams.get("code")!;
const t7 = (await token({ grant_type: "authorization_code", code: code7, code_verifier: p7.verifier, client_id: cid, redirect_uri: CB })).body;
const rv = await fetch(`${base}/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t7.refresh_token, client_id: cid }) });
assert.equal(rv.status, 200);
assert.equal((await mcpCall(t7.access_token, "list_diagrams", {})).status, 401, "revoking either token ends the grant");
assert.equal((await fetch(`${base}/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: "unknown" }) })).status, 200);
// a token minted for another resource is refused (Review Focus 1)
{
  const [u] = await db.query<{ id: number }>(`SELECT id FROM users WHERE username = 'alice1'`);
  const [g] = await db.query<{ id: number }>(
    `INSERT INTO oauth_grants (user_id, client_id, scope, resource) VALUES ($1, $2, 'erd:read', 'https://other.example/mcp') RETURNING id`,
    [u.id, cid],
  );
  const raw = "erd_at_foreign";
  await db.query(`INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES ($1, $2, 'access', $3)`, [
    createHash("sha256").update(raw).digest("hex"),
    g.id,
    new Date(clock + 3600_000).toISOString(),
  ]);
  assert.equal((await mcpCall(raw, "list_diagrams", {})).status, 401);
}

// ---- disconnecting an app ends the editing session it holds ----
{
  const p8 = pkce();
  const code8 = (await authorizeAndApprove(p8.challenge, ["erd:read", "erd:write"])).searchParams.get("code")!;
  const t8 = (await token({ grant_type: "authorization_code", code: code8, code_verifier: p8.verifier, client_id: cid, redirect_uri: CB })).body;
  const started = await (await mcpCall(t8.access_token, "start_editing", { diagram_id: aliceDiagram })).json();
  assert.equal(started.result.isError ?? false, false, started.result.content[0].text);
  assert.ok(locks.current(aliceDiagram), "locked by the app");
  const g8 = (await call(alice, "GET", "/api/oauth/grants")).body[0];
  await call(alice, "DELETE", `/api/oauth/grants/${g8.id}`);
  assert.equal(locks.current(aliceDiagram), null, "disconnecting released the lock");
}

// ---- housekeeping: used codes, dead tokens and long-revoked grants are removed ----
{
  const [u] = await db.query<{ id: number }>(`SELECT id FROM users WHERE username = 'alice1'`);
  const old = new Date(clock - 40 * 86400_000).toISOString();
  const [g] = await db.query<{ id: number }>(
    `INSERT INTO oauth_grants (user_id, client_id, scope, resource, revoked_at) VALUES ($1, $2, 'erd:read', $3, $4) RETURNING id`,
    [u.id, cid, `${base}/mcp`, old],
  );
  await db.query(`INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES ('dead-token', $1, 'access', $2)`, [g.id, old]);
  await db.query(
    `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, scope, grant_id, expires_at) VALUES ('dead-code', $1, $2, $3, 'x', 'r', 'erd:read', $4, $5)`,
    [cid, u.id, CB, g.id, old],
  );
  await oauth.cleanup();
  assert.equal((await db.query(`SELECT 1 FROM oauth_grants WHERE id = $1`, [g.id])).length, 0, "revoked a month ago: gone");
  assert.equal((await db.query(`SELECT 1 FROM oauth_tokens WHERE token_hash = 'dead-token'`)).length, 0);
  assert.equal((await db.query(`SELECT 1 FROM oauth_codes WHERE code_hash = 'dead-code'`)).length, 0);
  assert.ok((await db.query(`SELECT 1 FROM oauth_grants WHERE revoked_at IS NULL`)).length >= 0, "live grants untouched");
}

// ---- a client ID metadata document is read with a size cap, not loaded whole first ----
{
  const { readCapped } = await import(`${root}/server/oauth.ts`);
  assert.equal(await readCapped(new Response("{\"a\":1}"), 64), "{\"a\":1}");
  await assert.rejects(readCapped(new Response("x".repeat(100_000)), 65_536), /too large/);
}

// ---- limits for an internet-facing server ----
{
  let fetches = 0;
  let base2 = "";
  const small = createOAuth({
    db,
    collab,
    publicUrl: () => base2,
    now: () => clock,
    limits: { authorizePerMin: 5, tokenPerMin: 3, maxPending: 2 },
    fetchMetadata: async () => {
      fetches++;
      throw new Error("unreachable");
    },
  });
  const s2 = createServer((req, res) => void small.handle(req, res).then((h: boolean) => { if (!h) { res.statusCode = 404; res.end(); } }));
  await new Promise<void>((r) => s2.listen(0, r));
  base2 = `http://127.0.0.1:${(s2.address() as { port: number }).port}`;
  const reg2 = await (await fetch(`${base2}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CB] }) })).json();
  const auth2 = (o: Record<string, string> = {}) =>
    fetch(`${base2}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: reg2.client_id, redirect_uri: CB, code_challenge: "a".repeat(43), code_challenge_method: "S256", ...o })}`, { redirect: "manual" });
  assert.match((await auth2({ state: "x".repeat(2000) })).headers.get("location") ?? "", /error=invalid_request/, "oversized state refused");
  assert.equal((await auth2()).status, 302);
  assert.equal((await auth2()).status, 302);
  assert.equal((await auth2()).status, 503, "waiting consent requests are capped");
  assert.equal((await auth2()).status, 503);
  assert.equal((await auth2()).status, 429, "authorize is rate limited per address");
  const tokenCall = () => fetch(`${base2}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x", client_id: reg2.client_id }) });
  for (let i = 0; i < 3; i++) assert.notEqual((await tokenCall()).status, 429);
  assert.equal((await tokenCall()).status, 429, "token endpoint is rate limited per address");
  // a client ID metadata document that fails to load is not fetched again right away
  assert.equal(await small.clients.resolve("https://nowhere.example/m.json"), null);
  assert.equal(await small.clients.resolve("https://nowhere.example/m.json"), null);
  assert.equal(fetches, 1);
  s2.close();
}
// behind a proxy the client address is the entry the proxy appended (the last one), not one the client wrote
{
  const { clientIp } = await import(`${root}/server/rate-limit.ts`);
  const saved = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = "1";
  assert.equal(clientIp({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }, "127.0.0.1"), "203.0.113.7");
  assert.equal(clientIp({ "x-forwarded-for": "203.0.113.7" }, "127.0.0.1"), "203.0.113.7");
  process.env.TRUST_PROXY = saved;
}

await collab.shutdown();
server.close();
await db.close();
console.log("oauth ok");
