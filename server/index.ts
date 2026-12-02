// One process for the app: Next.js pages, REST /api/* and WebSocket /ws/diagram/:id.
// Run with `node server/index.ts` (Node >= 23.6 strips the TypeScript types).
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { EventEmitter } from "node:events";
import next from "next";
import { openDb } from "./db.ts";
import { createCollab } from "./collab.ts";
import { createApi } from "./api.ts";
import { createHistory } from "./history.ts";
import { createEditLocks, type LockInfo } from "./edit-locks.ts";
import { createMcpHandler, publicUrlFromEnv, staticTokenAuth } from "./mcp.ts";
import { createOAuth } from "./oauth.ts";

const dev = process.env.NODE_ENV !== "production" && !process.argv.includes("--production");
if (!dev) Object.assign(process.env, { NODE_ENV: "production" });
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";
const log = (msg: string) => console.log(`[erd] ${msg}`);

const db = await openDb();
log(`database: ${db.kind}`);
// version list changes are announced to the diagram's room ({type: "versions"})
let notifyVersions: (id: number) => void = () => {};
const history = createHistory(db, undefined, log, (id) => notifyVersions(id));
// Claude edit locks; open editors hear about every change ({type: "lock"})
let notifyLock: (id: number, lock: LockInfo | null) => void = () => {};
const locks = createEditLocks({
  ttlMs: Math.max(10, Number(process.env.MCP_LOCK_SECONDS ?? 120)) * 1000,
  onChange: (id, lock) => notifyLock(id, lock),
});
const collab = createCollab(db, log, { onSaved: (id, version, data) => history.autoCheckpoint(id, version, data), locks });
notifyVersions = (id) => collab.notify(id, { type: "versions" });
notifyLock = (id, lock) => collab.notify(id, { type: "lock", lock });
const oauth = createOAuth({ db, collab, locks, publicUrl: publicUrlFromEnv });
// OAuth housekeeping: spent codes, expired tokens, long-revoked grants
void oauth.cleanup().catch((e: Error) => log(`oauth cleanup failed: ${e.message}`));
setInterval(() => void oauth.cleanup().catch(() => {}), 24 * 3600 * 1000).unref();
const api = createApi(db, collab, log, history, locks, oauth);
const staticTokens = staticTokenAuth(db);
// claude.ai connectors bring OAuth access tokens; Claude Code / Desktop may use a static token from the settings
const mcp = createMcpHandler({
  db,
  collab,
  history,
  locks,
  authenticate: async (bearer) => (await oauth.authenticate(bearer)) ?? (await staticTokens(bearer)),
  publicUrl: publicUrlFromEnv,
});
if (!publicUrlFromEnv()) log("PUBLIC_URL is not set: /mcp and OAuth answer 503 until it is");
// trash retention: once at start, then daily
void history.purgeTrash().catch((e: Error) => log(`trash purge failed: ${e.message}`));
setInterval(() => void history.purgeTrash().catch(() => {}), 24 * 3600 * 1000).unref();
// sessions that expire and shares that time out while connected: re-check open connections every 30 s
setInterval(() => void collab.revalidate().catch(() => {}), 30_000).unref();
setInterval(() => void db.query(`DELETE FROM sessions WHERE expires_at < now()`).catch(() => {}), 3600_000).unref();

// Next.js otherwise attaches its own "upgrade" listener to the real server on the first request, which would
// also see (and end) /ws/diagram sockets and double-handle HMR. Give it a decoy so upgrades are routed only below.
const upgradeDecoy = new EventEmitter() as unknown as Server;
const app = next({ dev, dir: process.cwd(), port, httpServer: upgradeDecoy });
const handle = app.getRequestHandler();
await app.prepare();
// `app.getUpgradeHandler()` reaches the page server only; HMR (/_next/hmr) and rewrites are handled by the
// router-level handler that Next would have attached itself (NextCustomServer#upgradeHandler, Next 16).
type UpgradeFn = (req: IncomingMessage, socket: Duplex, head: Buffer) => Promise<void>;
const routerUpgrade = (app as unknown as { upgradeHandler?: UpgradeFn }).upgradeHandler ?? app.getUpgradeHandler();
const nextUpgrade: UpgradeFn = (req, socket, head) => routerUpgrade(req, socket, head);

const server = createServer((req, res) => {
  oauth
    .handle(req, res)
    .then((handled) => handled || mcp(req, res))
    .then((handled) => handled || api(req, res))
    .then((handled) => {
      if (!handled) return handle(req, res);
    })
    .catch((e: Error) => {
      log(`request failed: ${e.message}`);
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
});

server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy()); // a browser tab closing mid-handshake must not crash the server
  if (!collab.handleUpgrade(req, socket, head)) void nextUpgrade(req, socket, head);
});

server.listen(port, hostname, () => log(`ready on http://localhost:${port} (${dev ? "dev" : "production"})`));

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  log("shutting down");
  await collab.shutdown();
  server.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
