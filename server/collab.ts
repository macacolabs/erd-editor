// Real-time rooms on /ws/diagram/:id. The server owns the document: it validates every op, applies it, numbers
// it with the next document version, logs it durably and only then acknowledges and relays it.
// Contract: docs/collab-protocol.md.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import type { Db } from "./db.ts";
import type { EditLocks } from "./edit-locks.ts";
import { userFromRequest, type User } from "./auth.ts";
import { canEdit, diagramRole, type Role } from "./access.ts";
import { fromFile, isDiagramFile, toFile, type EditorDoc } from "./doc-format.ts";
import { applyOp } from "../src/components/erd/ops.ts";
import { diffDocs } from "../src/components/erd/sync.ts";
import { linkLegacyFks } from "../src/components/erd/doc.ts";
import { validateDoc, validateOp } from "../src/components/erd/validate.ts";
import type { Doc } from "../src/components/erd/types.ts";

interface Client {
  ws: WebSocket;
  clientId: string;
  user: User;
  role: Role;
  /** share link this connection was admitted with (null = owner) */
  shareId: number | null;
  /** sha256 of the session cookie the connection was opened with */
  sessionHash: string | null;
  /** entity this client has selected (shown to others as "editing …") */
  focus: string | null;
  /** `hello` answered with `init` */
  joined: boolean;
}

interface Room {
  id: number;
  clients: Set<Client>;
  doc: Doc;
  version: number;
  savedVersion: number;
  saveTimer: NodeJS.Timeout | null;
  /** frames are processed one at a time, in arrival order */
  queue: Promise<unknown>;
  /** opId → version, for cheap duplicate detection of recent ops */
  recent: Map<string, number>;
  /** the current document passes validateDoc (ops may not break a valid document) */
  valid: boolean | null;
}

export interface CollabOptions {
  /** debounce of the document snapshot write; ops themselves are logged before they are acknowledged */
  saveDelayMs?: number;
  /** ops kept in `diagram_ops` behind the saved snapshot (duplicate detection across restarts) */
  keepOps?: number;
  /** called after a snapshot write (version history hooks in here) */
  onSaved?: (id: number, version: number, data: unknown) => void | Promise<void>;
  /** ping interval for dead-connection detection */
  heartbeatMs?: number;
  /** Claude edit locks: while one is held, people's ops are refused (nack "locked") */
  locks?: EditLocks | null;
}

const MAX_FRAME = 8 * 1024 * 1024;
const RECENT = 2000;
const HELLO_TIMEOUT_MS = 10_000;
const PATH = /^\/ws\/diagram\/(\d+)$/;
const OP_ID = /^[A-Za-z0-9_:.-]{1,100}$/;

/** commitDoc's `guard` said no (e.g. the Claude session lost its edit lock): nothing was committed */
export class CommitRefused extends Error {
  constructor() {
    super("commit_refused");
  }
}

export class VersionConflict extends Error {
  readonly version: number;
  constructor(version: number) {
    super("version_conflict");
    this.version = version;
  }
}

export interface Collab {
  /** true if the request was a collab upgrade and has been handled */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /**
   * Replace the whole document through the op log (REST save, restore). With `baseVersion`, refuses with
   * VersionConflict when the document has moved on. Returns the new version.
   */
  commitDoc(
    id: number,
    doc: EditorDoc,
    opts?: {
      baseVersion?: number;
      userId?: number;
      /** checked inside the room queue, right before committing; false → CommitRefused */
      guard?: () => boolean;
    },
  ): Promise<number>;
  /** live document and version of a diagram (from memory when a room is open) */
  current(id: number): Promise<{ doc: EditorDoc; version: number } | null>;
  /** diagram deleted: drop everyone */
  closeRoom(id: number, reason?: string): void;
  /** re-check every connection's session and access; drops the ones that lost it. Returns how many. */
  revalidate(scope?: { diagramId?: number; userId?: number }): Promise<number>;
  /** send a frame to everyone in an open room */
  notify(id: number, frame: unknown): void;
  /** drop connections that match (revoked share, ended session) */
  dropClients(match: (c: { diagramId: number; userId: number; shareId: number | null; sessionHash: string | null }) => boolean, reason: string): number;
  shutdown(): Promise<void>;
}

const emptyDoc = (): Doc => ({ entities: [], relationships: [], nodePositions: {}, memos: [] });

/**
 * Browsers always send Origin on WebSocket upgrades; refuse other sites (cross-site WebSocket hijacking with the
 * session cookie). Allowed: same host as the request, or one of ALLOWED_ORIGINS (comma separated).
 * Requests without Origin (non-browser clients) still need a valid session cookie.
 */
function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const extra = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (extra.includes(origin)) return true;
  try {
    const host = req.headers["x-forwarded-host"] ?? req.headers.host;
    return new URL(origin).host === (Array.isArray(host) ? host[0] : host);
  } catch {
    return false;
  }
}

export function createCollab(db: Db, log: (msg: string) => void = () => {}, opts: CollabOptions = {}): Collab {
  const saveDelay = opts.saveDelayMs ?? 1000;
  const keepOps = opts.keepOps ?? 1000;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const rooms = new Map<number, Promise<Room | null>>();
  const open = new Map<number, Room>();
  // heartbeat: a connection that does not answer a ping within one interval is dead (sleeping laptop, lost
  // network) and is removed, so it does not linger in the participant list
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const room of open.values())
      for (const c of room.clients) {
        if (alive.get(c.ws) === false) {
          c.ws.terminate();
          continue;
        }
        alive.set(c.ws, false);
        try {
          c.ws.ping();
        } catch {
          c.ws.terminate();
        }
      }
  }, opts.heartbeatMs ?? 30_000);
  heartbeat.unref();

  const send = (c: Client, frame: unknown) => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(frame));
  };
  const participants = (room: Room) =>
    [...room.clients]
      .filter((c) => c.joined)
      .map((c) => ({ clientId: c.clientId, id: c.user.id, username: c.user.username, role: c.role, focus: c.focus }));
  const broadcast = (room: Room, frame: unknown, except?: Client) => {
    for (const c of room.clients) if (c !== except && c.joined) send(c, frame);
  };
  const enqueue = <T>(room: Room, fn: () => Promise<T>): Promise<T> => {
    const p = room.queue.then(fn, fn);
    room.queue = p.catch(() => undefined);
    return p;
  };

  /** Saved snapshot plus every logged op after it (ops acknowledged before a crash are not lost). */
  async function load(id: number): Promise<Room | null> {
    const rows = await db.query<{ data: unknown; version: string | number }>(`SELECT data, version FROM diagrams WHERE id = $1`, [id]);
    if (!rows[0]) return null;
    let doc = isDiagramFile(rows[0].data) ? (fromFile(rows[0].data) as unknown as Doc) : emptyDoc();
    const saved = Number(rows[0].version);
    let version = saved;
    const ops = await db.query<{ version: string | number; op: string; args: unknown[]; op_id: string }>(
      `SELECT version, op, args, op_id FROM diagram_ops WHERE diagram_id = $1 AND version > $2 ORDER BY version`,
      [id, saved],
    );
    const recent = new Map<string, number>();
    for (const o of ops) {
      doc = applyOp(doc, o.op, o.args);
      version = Number(o.version);
      recent.set(o.op_id, version);
    }
    if (ops.length) log(`collab: diagram ${id} recovered ${ops.length} op(s) after the saved snapshot`);
    const room: Room = { id, clients: new Set(), doc, version, savedVersion: saved, saveTimer: null, queue: Promise.resolve(), recent, valid: null };
    open.set(id, room);
    // data migration: FK columns from older files get linked to their relationship, as one logged server op
    const linked = linkLegacyFks(doc);
    if (linked !== doc) {
      const entries = diffDocs(doc, linked);
      const r = await commit(room, `server:migrate-fk:${id}:${version}`, "patch", [entries, { force: true }], null);
      if (r.kind === "ack") log(`collab: diagram ${id}: linked FK columns of an older file to their relationships`);
    }
    return room;
  }
  function getRoom(id: number): Promise<Room | null> {
    let r = rooms.get(id);
    if (!r) {
      r = load(id).then((room) => {
        if (!room) rooms.delete(id);
        return room;
      });
      rooms.set(id, r);
      r.catch(() => rooms.delete(id));
    }
    return r;
  }
  function dropRoom(room: Room) {
    if (room.saveTimer) clearTimeout(room.saveTimer);
    room.saveTimer = null;
    rooms.delete(room.id);
    open.delete(room.id);
  }

  async function persist(room: Room) {
    room.saveTimer = null;
    if (room.savedVersion >= room.version) return;
    const version = room.version;
    const file = toFile(room.doc as unknown as EditorDoc);
    const data = JSON.stringify(file);
    try {
      await db.query(`UPDATE diagrams SET data = $2, version = $3, updated_at = now() WHERE id = $1 AND version <= $3`, [room.id, data, version]);
      room.savedVersion = Math.max(room.savedVersion, version);
      await db.query(`DELETE FROM diagram_ops WHERE diagram_id = $1 AND version <= $2`, [room.id, version - keepOps]);
      if (opts.onSaved) await opts.onSaved(room.id, version, file);
    } catch (e) {
      log(`collab: snapshot save failed for diagram ${room.id} at v${version}: ${(e as Error).message}`);
      // the ops are still in the log; try again later
      if (!room.saveTimer) {
        room.saveTimer = setTimeout(() => void persist(room), Math.max(saveDelay, 5000));
        room.saveTimer.unref();
      }
    }
  }
  const scheduleSave = (room: Room) => {
    if (room.saveTimer) clearTimeout(room.saveTimer);
    room.saveTimer = setTimeout(() => void persist(room), saveDelay);
    room.saveTimer.unref();
  };
  /** Room without clients: write it out and forget it. */
  async function maybeRetire(room: Room) {
    if (room.clients.size > 0) return;
    await enqueue(room, async () => {
      if (room.clients.size > 0) return;
      if (room.saveTimer) clearTimeout(room.saveTimer);
      await persist(room);
      if (room.clients.size === 0 && room.savedVersion >= room.version) dropRoom(room);
    });
  }

  type Outcome = { kind: "ack"; version: number; dup: boolean } | { kind: "nack"; code: string; reason?: string };

  /** Validate, apply, log. Must run inside the room queue. */
  async function commit(room: Room, opId: string, op: string, args: unknown[], userId: number | null): Promise<Outcome> {
    const known = room.recent.get(opId);
    if (known !== undefined) return { kind: "ack", version: known, dup: true };
    const problem = validateOp(room.doc, op, args);
    if (problem) return { kind: "nack", code: problem.code, reason: problem.reason };
    let next: Doc;
    try {
      next = applyOp(room.doc, op, args);
    } catch (e) {
      return { kind: "nack", code: "invalid", reason: (e as Error).message };
    }
    // integrity of the result (duplicate ids, dangling references, bad values); a document that was already
    // invalid before (old data) is not held against later ops
    room.valid ??= validateDoc(room.doc) === null;
    const broken = validateDoc(next);
    if (broken && room.valid) return { kind: "nack", code: "invalid", reason: broken };
    const version = room.version + 1;
    try {
      const rows = await db.query<{ version: string }>(
        `INSERT INTO diagram_ops (diagram_id, version, op_id, user_id, op, args) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (diagram_id, op_id) DO NOTHING RETURNING version`,
        [room.id, version, opId, userId, op, JSON.stringify(args)],
      );
      if (!rows[0]) {
        // applied before a restart, older than the in-memory window
        const prev = await db.query<{ version: string }>(`SELECT version FROM diagram_ops WHERE diagram_id = $1 AND op_id = $2`, [room.id, opId]);
        const v = Number(prev[0]?.version ?? room.version);
        room.recent.set(opId, v);
        return { kind: "ack", version: v, dup: true };
      }
    } catch (e) {
      log(`collab: op log write failed for diagram ${room.id}: ${(e as Error).message}`);
      return { kind: "nack", code: "server_error" };
    }
    room.doc = next;
    room.valid = broken === null;
    room.version = version;
    room.recent.set(opId, version);
    if (room.recent.size > RECENT) room.recent.delete(room.recent.keys().next().value as string);
    scheduleSave(room);
    return { kind: "ack", version, dup: false };
  }

  async function onHello(room: Room, client: Client, pending: unknown) {
    const ids = Array.isArray(pending) ? pending.filter((x): x is string => typeof x === "string" && OP_ID.test(x)).slice(0, 5000) : [];
    const applied = new Set(ids.filter((x) => room.recent.has(x)));
    const rest = ids.filter((x) => !applied.has(x));
    if (rest.length) {
      const rows = await db.query<{ op_id: string }>(`SELECT op_id FROM diagram_ops WHERE diagram_id = $1 AND op_id = ANY($2)`, [room.id, rest]);
      for (const r of rows) applied.add(r.op_id);
    }
    client.joined = true;
    send(client, {
      type: "init",
      you: { clientId: client.clientId, id: client.user.id, username: client.user.username, role: client.role, focus: null },
      participants: participants(room),
      doc: room.doc,
      version: room.version,
      applied: [...applied],
      lock: opts.locks?.current(room.id) ?? null,
    });
    broadcast(room, { type: "presence", participants: participants(room) }, client);
  }

  async function onOp(room: Room, client: Client, m: { opId?: unknown; op?: unknown; args?: unknown }) {
    const opId = typeof m.opId === "string" && OP_ID.test(m.opId) ? m.opId : null;
    if (!opId) return send(client, { type: "nack", opId: m.opId ?? null, code: "invalid", reason: "opId" });
    if (!room.clients.has(client)) return; // dropped (access revoked) while this frame was queued
    if (!client.joined) return send(client, { type: "nack", opId, code: "not_ready" });
    if (!canEdit(client.role)) return send(client, { type: "nack", opId, code: "forbidden" });
    if (opts.locks?.current(room.id)) return send(client, { type: "nack", opId, code: "locked", reason: "Claude is editing this diagram" });
    const args = Array.isArray(m.args) ? m.args : [];
    const r = await commit(room, opId, String(m.op), args, client.user.id);
    if (r.kind === "nack") return send(client, { type: "nack", opId, code: r.code, reason: r.reason });
    send(client, { type: "ack", opId, version: r.version, dup: r.dup });
    if (!r.dup) broadcast(room, { type: "op", opId, op: m.op, args, version: r.version, from: client.clientId }, client);
  }

  function onMessage(room: Room, client: Client, raw: string) {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null) return;
    const m = msg as { type?: unknown; op?: unknown; opId?: unknown; args?: unknown; entityId?: unknown; pending?: unknown };
    if (m.type === "focus") {
      if (!client.joined) return;
      const focus = typeof m.entityId === "string" && m.entityId.length <= 200 ? m.entityId : null;
      if (client.focus !== focus) {
        client.focus = focus;
        broadcast(room, { type: "presence", participants: participants(room) });
      }
      return;
    }
    if (m.type === "hello") {
      if (client.joined) return;
      void enqueue(room, () => onHello(room, client, m.pending)).catch((e: Error) => {
        log(`collab: hello failed: ${e.message}`);
        client.ws.close(1011, "server error");
      });
      return;
    }
    if (m.type === "op") {
      void enqueue(room, () => onOp(room, client, m)).catch((e: Error) => log(`collab: op failed: ${e.message}`));
      return;
    }
    if (m.type === "snapshot") send(client, { type: "error", code: "unsupported", message: "snapshots are no longer accepted; send ops" });
  }

  function leave(room: Room, client: Client) {
    if (!room.clients.delete(client)) return;
    broadcast(room, { type: "presence", participants: participants(room) });
    void maybeRetire(room).catch((e: Error) => log(`collab: retire failed: ${e.message}`));
  }

  /**
   * `early`: frames that arrived while the session and room were being looked up (a client sends "hello" as soon as
   * the socket opens); `buffer` is the listener that collected them. They are replayed once the client is set up.
   */
  async function accept(
    ws: WebSocket,
    req: IncomingMessage,
    id: number,
    share: string | null,
    early: string[],
    buffer: (data: unknown) => void,
  ) {
    const user = await userFromRequest(db, req);
    const access = user ? await diagramRole(db, user, id, share) : null;
    if (!user || !access) {
      ws.send(JSON.stringify({ type: "error", code: "forbidden", message: user ? "no access" : "login required" }));
      ws.close(4403, "forbidden");
      return;
    }
    const room = await getRoom(id);
    if (!room) {
      ws.send(JSON.stringify({ type: "error", code: "forbidden", message: "not found" }));
      ws.close(4404, "not found");
      return;
    }
    // the socket may have closed while the session / room was being looked up: its close event is already gone
    if (ws.readyState !== ws.OPEN) return;
    // access may have ended while the room loaded (removed from the team, link revoked): the immediate re-check
    // that came with it did not see this socket yet, so check again before admitting it
    const now = await diagramRole(db, user, id, share);
    if (!now) {
      ws.send(JSON.stringify({ type: "error", code: "forbidden", message: "no access" }));
      ws.close(4403, "forbidden");
      return;
    }
    if (ws.readyState !== ws.OPEN) return;
    const client: Client = {
      ws,
      clientId: randomUUID(),
      user,
      role: now.role,
      shareId: now.shareId,
      sessionHash: user.sessionHash ?? null,
      focus: null,
      joined: false,
    };
    room.clients.add(client);
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));
    // swap the buffering listener for the real one, then handle what was buffered, in order
    ws.off("message", buffer);
    ws.on("message", (data) => onMessage(room, client, data.toString()));
    for (const frame of early.splice(0)) onMessage(room, client, frame);
    ws.on("close", () => leave(room, client));
    ws.on("error", () => ws.close());
    setTimeout(() => {
      if (!client.joined && ws.readyState === ws.OPEN) ws.close(4408, "hello timeout");
    }, HELLO_TIMEOUT_MS).unref();
    log(`collab: ${user.username} connected to diagram ${id} as ${access.role} (${room.clients.size} online)`);
  }

  const kick = (room: Room, c: Client, code: string, message: string, closeCode: number) => {
    send(c, { type: "error", code, message });
    room.clients.delete(c);
    c.ws.close(closeCode, code);
  };

  return {
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url ?? "/", "http://localhost");
      const m = PATH.exec(url.pathname);
      if (!m) return false;
      if (!originAllowed(req)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        log(`collab: refused WebSocket from origin ${req.headers.origin}`);
        return true;
      }
      const id = Number(m[1]);
      const share = url.searchParams.get("share");
      wss.handleUpgrade(req, socket, head, (ws) => {
        // listen right away: frames sent before accept() finishes would otherwise be dropped
        // capped by size: before the session is checked, anyone can send; one full-size frame (a hello with its
        // pending ops) is all a well-behaved client sends at this point
        const early: string[] = [];
        let earlyBytes = 0;
        const buffer = (data: unknown) => {
          const frame = String(data);
          earlyBytes += Buffer.byteLength(frame);
          if (earlyBytes > MAX_FRAME) {
            early.length = 0;
            ws.close(1009, "too much data before setup");
            return;
          }
          early.push(frame);
        };
        ws.on("message", buffer);
        accept(ws, req, id, share, early, buffer).catch((e: Error) => {
          log(`collab: join failed: ${e.message}`);
          ws.close(1011, "server error");
        });
      });
      return true;
    },
    async commitDoc(id, doc, o = {}) {
      const room = await getRoom(id);
      if (!room) throw new Error("not_found");
      const version = await enqueue(room, async () => {
        if (o.guard && !o.guard()) throw new CommitRefused();
        if (o.baseVersion !== undefined && o.baseVersion !== room.version) throw new VersionConflict(room.version);
        const entries = diffDocs(room.doc, doc as unknown as Doc);
        if (entries.length === 0) return room.version;
        const opId = `server:${randomUUID()}`;
        const args = [entries, { force: true }];
        const r = await commit(room, opId, "patch", args, o.userId ?? null);
        if (r.kind === "nack") throw new Error(`commit rejected: ${r.code} ${r.reason ?? ""}`);
        broadcast(room, { type: "op", opId, op: "patch", args, version: r.version, from: "server" });
        if (room.saveTimer) clearTimeout(room.saveTimer);
        await persist(room);
        return r.version;
      });
      await maybeRetire(room);
      return version;
    },
    async current(id) {
      const live = open.get(id);
      if (live) return { doc: live.doc as unknown as EditorDoc, version: live.version };
      const room = await getRoom(id);
      if (!room) return null;
      const out = { doc: room.doc as unknown as EditorDoc, version: room.version };
      await maybeRetire(room);
      return out;
    },
    closeRoom(id, reason = "diagram deleted") {
      const room = open.get(id);
      if (!room) return;
      for (const c of [...room.clients]) kick(room, c, "forbidden", reason, 4404);
      dropRoom(room);
    },
    notify(id, frame) {
      const room = open.get(id);
      if (room) broadcast(room, frame);
    },
    async revalidate(scope = {}) {
      let n = 0;
      for (const room of [...open.values()]) {
        // a targeted check (one diagram moved, one member removed) leaves everyone else alone
        if (scope.diagramId !== undefined && room.id !== scope.diagramId) continue;
        for (const c of [...room.clients]) {
          if (scope.userId !== undefined && c.user.id !== scope.userId) continue;
          let ok = false;
          try {
            const s = c.sessionHash
              ? await db.query(`SELECT 1 FROM sessions WHERE token_hash = $1 AND expires_at > now()`, [c.sessionHash])
              : [];
            if (s.length) {
              if (c.shareId === null) {
                const own = await db.query(
                  `SELECT 1 FROM diagrams d JOIN workspace_members m ON m.workspace_id = d.workspace_id AND m.user_id = $2
                   WHERE d.id = $1 AND d.deleted_at IS NULL`,
                  [room.id, c.user.id],
                );
                ok = own.length > 0;
              } else {
                const sh = await db.query(
                  `SELECT 1 FROM diagram_shares s JOIN diagrams d ON d.id = s.diagram_id
                   WHERE s.id = $1 AND s.diagram_id = $2 AND s.role = $3 AND s.revoked_at IS NULL
                     AND (s.expires_at IS NULL OR s.expires_at > now()) AND d.deleted_at IS NULL`,
                  [c.shareId, room.id, c.role],
                );
                ok = sh.length > 0;
              }
            }
          } catch {
            ok = true; // database hiccup: try again next round rather than kicking everyone
          }
          if (!ok && room.clients.has(c)) {
            kick(room, c, "forbidden", "access ended", 4403);
            broadcast(room, { type: "presence", participants: participants(room) });
            n++;
          }
        }
      }
      if (n) log(`collab: revalidate dropped ${n} connection(s)`);
      return n;
    },
    dropClients(match, reason) {
      let n = 0;
      for (const room of open.values())
        for (const c of [...room.clients])
          if (match({ diagramId: room.id, userId: c.user.id, shareId: c.shareId, sessionHash: c.sessionHash })) {
            kick(room, c, "forbidden", reason, 4403);
            n++;
          }
      if (n) {
        for (const room of open.values()) {
          broadcast(room, { type: "presence", participants: participants(room) });
          void maybeRetire(room).catch(() => {});
        }
        log(`collab: dropped ${n} connection(s): ${reason}`);
      }
      return n;
    },
    async shutdown() {
      clearInterval(heartbeat);
      await Promise.all(
        [...open.values()].map(async (room) => {
          await room.queue;
          if (room.saveTimer) clearTimeout(room.saveTimer);
          await persist(room);
          for (const c of room.clients) c.ws.close(1001, "server shutdown");
        }),
      );
      wss.close();
    },
  };
}
