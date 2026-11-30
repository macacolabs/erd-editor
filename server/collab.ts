// Real-time rooms on /ws/diagram/:id — relays ops, keeps the latest snapshot and persists it.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import type { Db } from "./db.ts";
import { userFromRequest, type User } from "./auth.ts";
import { canEdit, diagramRole, type Role } from "./access.ts";
import { fromFile, isDiagramFile, isEditorDoc, toFile, type EditorDoc } from "./doc-format.ts";

interface Client {
  ws: WebSocket;
  clientId: string;
  user: User;
  role: Role;
  /** entity this client has selected (shown to others as "editing …") */
  focus: string | null;
}

interface Room {
  id: number;
  clients: Set<Client>;
  doc: EditorDoc | null;
  saveTimer: NodeJS.Timeout | null;
}

const SAVE_DEBOUNCE_MS = 1000;
const MAX_FRAME = 8 * 1024 * 1024;
const PATH = /^\/ws\/diagram\/(\d+)$/;

export interface Collab {
  /** true if the request was a collab upgrade and has been handled */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** REST save by the owner: make it the live document of an open room */
  replaceDoc(id: number, doc: EditorDoc): void;
  /** diagram deleted: drop everyone */
  closeRoom(id: number): void;
  shutdown(): Promise<void>;
}

export function createCollab(db: Db, log: (msg: string) => void = () => {}): Collab {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const rooms = new Map<number, Room>();

  const send = (c: Client, frame: unknown) => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(frame));
  };
  const participants = (room: Room) =>
    [...room.clients].map((c) => ({
      clientId: c.clientId,
      id: c.user.id,
      username: c.user.username,
      role: c.role,
      focus: c.focus,
    }));
  const broadcast = (room: Room, frame: unknown, except?: Client) => {
    for (const c of room.clients) if (c !== except) send(c, frame);
  };

  async function loadDoc(room: Room): Promise<EditorDoc | null> {
    if (room.doc) return room.doc;
    const rows = await db.query<{ data: unknown }>(`SELECT data FROM diagrams WHERE id = $1`, [room.id]);
    const data = rows[0]?.data;
    room.doc = isDiagramFile(data) ? fromFile(data) : null;
    return room.doc;
  }

  async function persist(room: Room) {
    room.saveTimer = null;
    if (!room.doc) return;
    try {
      await db.query(`UPDATE diagrams SET data = $2, updated_at = now() WHERE id = $1`, [room.id, JSON.stringify(toFile(room.doc))]);
    } catch (e) {
      log(`collab: save failed for diagram ${room.id}: ${(e as Error).message}`);
    }
  }
  const scheduleSave = (room: Room) => {
    if (room.saveTimer) clearTimeout(room.saveTimer);
    room.saveTimer = setTimeout(() => void persist(room), SAVE_DEBOUNCE_MS);
  };

  function leave(room: Room, client: Client) {
    room.clients.delete(client);
    broadcast(room, { type: "presence", participants: participants(room) });
    if (room.clients.size === 0) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        void persist(room);
      }
      rooms.delete(room.id);
    }
  }

  function onMessage(room: Room, client: Client, raw: string) {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null) return;
    const m = msg as { type?: unknown; op?: unknown; args?: unknown; doc?: unknown; entityId?: unknown };
    if (m.type === "focus") {
      // any role may share what it is looking at
      const focus = typeof m.entityId === "string" && m.entityId.length <= 200 ? m.entityId : null;
      if (client.focus !== focus) {
        client.focus = focus;
        broadcast(room, { type: "presence", participants: participants(room) });
      }
      return;
    }
    if (!canEdit(client.role)) return; // viewers are read-only
    if (m.type === "op" && typeof m.op === "string") {
      broadcast(room, { type: "op", op: m.op, args: m.args ?? [], from: client.clientId }, client);
    } else if (m.type === "snapshot" && isEditorDoc(m.doc)) {
      room.doc = m.doc;
      broadcast(room, { type: "snapshot", doc: m.doc, from: client.clientId }, client);
      scheduleSave(room);
    }
  }

  async function accept(ws: WebSocket, req: IncomingMessage, id: number, share: string | null) {
    const user = await userFromRequest(db, req);
    const role = user ? await diagramRole(db, user, id, share) : null;
    if (!user || !role) {
      ws.send(JSON.stringify({ type: "error", code: "forbidden", message: user ? "no access" : "login required" }));
      ws.close(4403, "forbidden");
      return;
    }
    let room = rooms.get(id);
    if (!room) {
      room = { id, clients: new Set(), doc: null, saveTimer: null };
      rooms.set(id, room);
    }
    const r = room;
    const client: Client = { ws, clientId: randomUUID(), user, role, focus: null };
    r.clients.add(client);
    ws.on("message", (data) => onMessage(r, client, data.toString()));
    ws.on("close", () => leave(r, client));
    ws.on("error", () => ws.close());
    const doc = await loadDoc(r);
    send(client, {
      type: "init",
      you: { clientId: client.clientId, id: user.id, username: user.username, role },
      participants: participants(r),
      doc: doc ?? { entities: [], relationships: [], nodePositions: {}, memos: [] },
    });
    broadcast(r, { type: "presence", participants: participants(r) }, client);
    log(`collab: ${user.username} joined diagram ${id} as ${role} (${r.clients.size} online)`);
  }

  return {
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url ?? "/", "http://localhost");
      const m = PATH.exec(url.pathname);
      if (!m) return false;
      const id = Number(m[1]);
      const share = url.searchParams.get("share");
      wss.handleUpgrade(req, socket, head, (ws) => {
        accept(ws, req, id, share).catch((e: Error) => {
          log(`collab: join failed: ${e.message}`);
          ws.close(1011, "server error");
        });
      });
      return true;
    },
    replaceDoc(id, doc) {
      const room = rooms.get(id);
      if (!room) return;
      room.doc = doc;
      broadcast(room, { type: "snapshot", doc, from: "server" });
    },
    closeRoom(id) {
      const room = rooms.get(id);
      if (!room) return;
      if (room.saveTimer) clearTimeout(room.saveTimer);
      for (const c of room.clients) {
        send(c, { type: "error", code: "forbidden", message: "diagram deleted" });
        c.ws.close(4404, "deleted");
      }
      rooms.delete(id);
    },
    async shutdown() {
      await Promise.all(
        [...rooms.values()].map(async (room) => {
          if (room.saveTimer) {
            clearTimeout(room.saveTimer);
            await persist(room);
          }
          for (const c of room.clients) c.ws.close(1001, "server shutdown");
        }),
      );
      wss.close();
    },
  };
}
