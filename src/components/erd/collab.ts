"use client";
// Real-time collaboration over /ws/diagram/:id. Contract: docs/collab-protocol.md.
// The sync rules (server-confirmed document + pending local ops, rebase, ack / nack, resend on reconnect)
// live in sync-engine.ts; this module wires them to the WebSocket, localStorage and the editor store.
// Pending ops are kept in localStorage, so a reload or a dropped connection does not lose them.
import { create } from "zustand";
import { deserialize } from "./doc";
import { docKey, shareStructure } from "./sync";
import { SyncEngine, type PendingOp } from "./sync-engine";
import { fieldChanges, overwrites, type FieldChange, type RecentEdit } from "./conflicts";
import { setOpEmitter, useErdStore } from "./store";
import type { CollabRole } from "./api";
import type { DiagramFile, Doc } from "./types";

export interface Participant {
  clientId: string;
  id: number;
  username: string;
  role: CollabRole;
  /** entity this participant has selected */
  focus?: string | null;
}

/** Claude holds this diagram: the editor is read-only until the lock ends (server/edit-locks.ts) */
export interface EditLock {
  holder: { userId: number; username: string; clientName: string };
  /** epoch ms */
  expiresAt: number;
}

type ServerFrame =
  | { type: "init"; you: Participant; participants: Participant[]; doc: unknown; version: number; applied?: string[]; lock?: EditLock | null }
  | { type: "lock"; lock: EditLock | null }
  | { type: "op"; opId: string; op: string; args: unknown; version: number; from: string }
  | { type: "ack"; opId: string; version: number; dup?: boolean }
  | { type: "nack"; opId: string; code: string; reason?: string }
  | { type: "presence"; participants: Participant[] }
  | { type: "versions" }
  | { type: "error"; code: string; message?: string };

type ClientFrame =
  | { type: "hello"; pending: string[] }
  | { type: "op"; opId: string; op: string; args: readonly unknown[] }
  | { type: "focus"; entityId: string | null };

interface SocketOpts {
  onOpen: () => void;
  onFrame: (f: ServerFrame) => void;
  /** `closed`: true when closed on purpose (no reconnect follows) */
  onClose: (closed: boolean) => void;
}

/** WebSocket with exponential reconnect backoff, 1 s doubling up to 10 s. */
export class CollabSocket {
  private ws: WebSocket | null = null;
  private closed = false;
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private readonly url: string,
    private readonly opts: SocketOpts,
  ) {}

  connect() {
    this.closed = false;
    this.open();
  }

  private open() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retries = 0;
      this.opts.onOpen();
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (this.ws !== ws) return;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(typeof ev.data === "string" ? ev.data : "") as ServerFrame;
      } catch {
        return;
      }
      this.opts.onFrame(frame);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.opts.onClose(this.closed);
      if (!this.closed) this.scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  private scheduleReconnect(delay?: number) {
    this.retries += 1;
    const d = delay ?? Math.min(1000 * 2 ** (this.retries - 1), 10000);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.closed) this.open();
    }, d);
  }

  /** Drop the connection and open a new one right away (state resync). */
  reconnectNow() {
    if (this.closed) return;
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // already closed
    }
    this.opts.onClose(false);
    this.retries = 0;
    if (this.timer) clearTimeout(this.timer);
    this.scheduleReconnect(50);
  }

  send(frame: ClientFrame) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
  }

  close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
    this.ws = null;
  }
}

/** Roles allowed to send ops. */
export function canEditRole(role: CollabRole | null | undefined): boolean {
  return role === "owner" || role === "editor";
}

const VERIFY_DELAY_MS = 800;

let socket: CollabSocket | null = null;

// Development hot reload evaluates this module again; close the connection the previous copy left open so it
// does not linger as a second participant.
const HOT_KEY = "__erdCollabSocket";
const hotHolder = globalThis as unknown as Record<string, CollabSocket | null | undefined>;
hotHolder[HOT_KEY]?.close();
hotHolder[HOT_KEY] = null;
function trackSocket(s: CollabSocket | null) {
  socket = s;
  hotHolder[HOT_KEY] = s;
}
let engine: SyncEngine | null = null;
/** at least one `init` for the current diagram (later ones are reconnects) */
let joinedOnce = false;
/** a remote change is being applied */
let applying = false;
/** the server refused access: stop reconnecting */
let fatal = false;
let verifyTimer: ReturnType<typeof setTimeout> | null = null;
/** values this user set recently, by field key (for overwrite notices) */
const recentEdits = new Map<string, RecentEdit>();
let unsubscribeFocus: (() => void) | null = null;
let lastFocus: string | null | undefined;

const pendingKey = (diagramId: number) => `erd-pending:${diagramId}`;
function savePending(diagramId: number | null, userId: number | undefined, ops: readonly PendingOp[]) {
  if (diagramId === null) return;
  try {
    if (ops.length === 0) localStorage.removeItem(pendingKey(diagramId));
    else localStorage.setItem(pendingKey(diagramId), JSON.stringify({ userId, ops }));
  } catch {
    // storage full or unavailable: ops still live in memory
  }
}
function loadPending(diagramId: number): { userId?: number; ops: PendingOp[] } {
  try {
    const raw = localStorage.getItem(pendingKey(diagramId));
    if (!raw) return { ops: [] };
    const v = JSON.parse(raw) as { userId?: number; ops?: PendingOp[] };
    const ops = Array.isArray(v.ops)
      ? v.ops.filter((o) => typeof o?.opId === "string" && typeof o.op === "string" && Array.isArray(o.args))
      : [];
    return { userId: v.userId, ops };
  } catch {
    return { ops: [] };
  }
}

/** Share the selected entity with the room (all roles) while connected. */
function watchFocus() {
  stopFocus();
  lastFocus = undefined;
  const sendFocus = (id: string | null) => {
    if (id === lastFocus || !engine?.live || !socket) return;
    lastFocus = id;
    socket.send({ type: "focus", entityId: id });
  };
  sendFocus(useErdStore.getState().selectedEntityId);
  unsubscribeFocus = useErdStore.subscribe((s, p) => {
    if (s.selectedEntityId !== p.selectedEntityId) sendFocus(s.selectedEntityId);
  });
}
function stopFocus() {
  if (unsubscribeFocus) {
    unsubscribeFocus();
    unsubscribeFocus = null;
  }
}

/** True while a change received from the server is being written to the editor store. */
export function isApplyingRemote(): boolean {
  return applying;
}

/** Current editor document. */
function currentDoc(): Doc {
  const s = useErdStore.getState();
  return { entities: s.entities, relationships: s.relationships, nodePositions: s.nodePositions, memos: s.memos };
}

/** Accept the editor-store shape (protocol) and, defensively, the stored file shape. */
function toDoc(raw: unknown): Doc | null {
  if (typeof raw !== "object" || raw === null) return null;
  const v = raw as Partial<Doc> & Partial<DiagramFile>;
  if (!Array.isArray(v.entities) || !Array.isArray(v.relationships)) return null;
  if (typeof v.version === "string") {
    const d = deserialize(v as DiagramFile);
    return { entities: d.entities, relationships: d.relationships, nodePositions: d.positions, memos: d.memos };
  }
  return {
    entities: v.entities as Doc["entities"],
    relationships: v.relationships,
    nodePositions: v.nodePositions ?? {},
    memos: v.memos ?? [],
  };
}

function wsUrl(diagramId: number, share?: string) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const q = share ? `?share=${encodeURIComponent(share)}` : "";
  return `${proto}//${window.location.host}/ws/diagram/${diagramId}${q}`;
}

export type CollabStatus = "idle" | "connecting" | "live" | "error";

/** Last thing the server refused, for the status bar. */
export interface CollabNotice {
  code: string;
  at: number;
}

/** Someone else just overwrote a value this user had set. */
export interface CollabConflict {
  by: string;
  change: FieldChange;
  /** the value this user had set */
  mine: unknown;
  /** how many fields that op overwrote */
  count: number;
  at: number;
}

interface CollabState {
  status: CollabStatus;
  diagramId: number | null;
  role: CollabRole | null;
  you: Participant | null;
  participants: Participant[];
  /** local ops the server has not acknowledged yet */
  pendingCount: number;
  /** server document version this client is in sync with */
  version: number;
  notice: CollabNotice | null;
  /** bumped when the server stored a new version of this diagram (history list refresh) */
  versionsTick: number;
  conflict: CollabConflict | null;
  /** Claude's edit lock on this diagram, if any */
  lock: EditLock | null;
  /** Put this user's value back (a normal edit, so it is undoable and synced). */
  keepMine: () => void;
  dismissConflict: () => void;
  connect: (diagramId: number, share?: string) => void;
  disconnect: () => void;
  emitOp: (op: string, args: readonly unknown[]) => void;
  isLive: () => boolean;
  /** true while connected (or reconnecting) to `diagramId`: the server saves its edits */
  isAttached: (diagramId: number | null) => boolean;
}

export const useCollabStore = create<CollabState>((set, get) => {
  const remote = (fn: () => void) => {
    applying = true;
    try {
      fn();
    } finally {
      applying = false;
    }
  };
  const syncCount = () => set({ pendingCount: engine?.pending.length ?? 0, version: engine?.version ?? 0 });
  /** Once nothing is pending, the editor must equal the server document; repair silently if not. */
  const scheduleVerify = () => {
    if (verifyTimer) clearTimeout(verifyTimer);
    verifyTimer = setTimeout(() => {
      verifyTimer = null;
      const c = engine?.confirmed;
      if (!c || !engine?.live || engine.pending.length > 0) return;
      if (docKey(c) !== docKey(currentDoc())) {
        console.warn("[collab] local document diverged from the server; resynced");
        remote(() => useErdStore.getState().replaceDocRemote(shareStructure(currentDoc(), c)));
      }
    }, VERIFY_DELAY_MS);
  };
  const stopTimers = () => {
    if (verifyTimer) {
      clearTimeout(verifyTimer);
      verifyTimer = null;
    }
  };

  const makeEngine = () =>
    new SyncEngine({
      send: (frame) => socket?.send(frame),
      show: (doc, fast) => {
        if (fast) remote(() => useErdStore.getState().applyRemote(fast.op, fast.args));
        else remote(() => useErdStore.getState().replaceDocRemote(shareStructure(currentDoc(), doc)));
      },
      resync: (why) => {
        console.warn("[collab] resync:", why);
        socket?.reconnectNow();
      },
      savePending: (ops) => {
        savePending(get().diagramId, get().you?.id, ops);
        syncCount();
        if (ops.length === 0) scheduleVerify();
      },
      notify: (code) => set({ notice: { code, at: Date.now() } }),
    });

  const onFrame = (f: ServerFrame) => {
    const e = engine;
    if (!e) return;
    switch (f.type) {
      case "init": {
        const doc = toDoc(f.doc);
        if (!doc) return socket?.reconnectNow();
        const stored = loadPending(get().diagramId ?? -1);
        // ops saved by another account in this browser are not ours to send
        if (stored.userId !== undefined && stored.userId !== f.you.id) e.pending = [];
        const editable = canEditRole(f.you.role);
        set({ role: f.you.role, you: f.you });
        const local = e.init(doc, Number(f.version) || 0, f.applied ?? [], editable);
        if (!joinedOnce)
          remote(() =>
            useErdStore.getState().loadData(local.entities, local.relationships, local.nodePositions, local.memos, {
              silent: true,
              resetHistory: true,
            }),
          );
        else remote(() => useErdStore.getState().replaceDocRemote(shareStructure(currentDoc(), local)));
        joinedOnce = true;
        useErdStore.getState().setReadOnly(!editable);
        useErdStore.getState().setLockReadOnly(!!f.lock);
        set({ status: "live", participants: f.participants ?? [], lock: f.lock ?? null });
        syncCount();
        watchFocus();
        scheduleVerify();
        break;
      }
      case "op": {
        const args = Array.isArray(f.args) ? f.args : [];
        const lost = overwrites(recentEdits, e.pending, f.op, args, Date.now());
        if (lost.length) {
          const who = get().participants.find((p) => p.clientId === f.from)?.username ?? "";
          set({ conflict: { by: who, change: lost[0].change, mine: lost[0].mine, count: lost.length, at: Date.now() } });
          for (const l of lost) recentEdits.delete(l.change.key);
        }
        e.remoteOp(f.op, args, f.version);
        syncCount();
        if (e.pending.length === 0) scheduleVerify();
        break;
      }
      case "ack":
        e.ack(f.opId, f.version, !!f.dup);
        syncCount();
        break;
      case "nack":
        console.warn("[collab] op rejected:", f.code, f.reason ?? "");
        e.nack(f.opId, f.code);
        break;
      case "presence":
        set({ participants: f.participants ?? [] });
        break;
      case "versions":
        set({ versionsTick: get().versionsTick + 1 });
        break;
      case "lock":
        // Claude started or stopped editing: people watch read-only meanwhile
        useErdStore.getState().setLockReadOnly(!!f.lock);
        set({ lock: f.lock ?? null });
        break;
      case "error":
        if (f.code === "forbidden") {
          fatal = true;
          e.revoke();
          set({ status: "error", notice: { code: "forbidden", at: Date.now() } });
          socket?.close();
        }
        console.warn("[collab]", f.code, f.message);
        break;
      default:
        break;
    }
  };

  return {
    status: "idle",
    diagramId: null,
    role: null,
    you: null,
    participants: [],
    pendingCount: 0,
    version: 0,
    notice: null,
    versionsTick: 0,
    conflict: null,
    lock: null,
    keepMine: () => {
      const c = get().conflict;
      set({ conflict: null });
      if (!c) return;
      const st = useErdStore.getState();
      const [a, b, x] = c.change.target;
      const patch = { [c.change.field]: c.mine };
      switch (c.change.op) {
        case "updateEntity":
          return st.updateEntity(a, patch);
        case "updateColumn":
          return st.updateColumn(a, b, patch);
        case "updateMemo":
          return st.updateMemo(a, patch);
        case "updateSubtypeGroup":
          return st.updateSubtypeGroup(a, b, patch);
        case "updateSubtype":
          return st.updateSubtype(a, b, patch);
        case "updateSubtypeColumn":
          return st.updateSubtypeColumn(a, b, x, patch);
      }
    },
    dismissConflict: () => set({ conflict: null }),
    connect: (diagramId, share) => {
      const s = get();
      if (socket && s.diagramId === diagramId && (s.status === "live" || s.status === "connecting")) return;
      get().disconnect();
      joinedOnce = false;
      fatal = false;
      const eng = makeEngine();
      eng.pending = loadPending(diagramId).ops;
      engine = eng;
      recentEdits.clear();
      set({ status: "connecting", diagramId, participants: [], role: null, you: null, notice: null, conflict: null, lock: null });
      useErdStore.getState().setLockReadOnly(false);
      syncCount();
      // edits made while connecting are queued and rebased onto the server document on `init`
      setOpEmitter((op, args) => get().emitOp(op, args));
      const sock: CollabSocket = new CollabSocket(wsUrl(diagramId, share), {
        onOpen: () => {
          if (socket === sock) eng.hello();
        },
        onFrame: (f) => {
          if (socket === sock) onFrame(f);
        },
        onClose: (closed) => {
          if (socket !== sock) return; // replaced or disconnected on purpose
          eng.closed();
          stopFocus();
          stopTimers();
          if (closed) {
            trackSocket(null);
            setOpEmitter(null);
            // access ended (revoked link, signed out): keep the document visible but stop local edits
            useErdStore.getState().setReadOnly(fatal);
            useErdStore.getState().setLockReadOnly(false);
            set({ status: fatal ? "error" : "idle", participants: [], lock: null });
          } else set({ status: "connecting", participants: [] });
        },
      });
      trackSocket(sock);
      sock.connect();
    },
    disconnect: () => {
      setOpEmitter(null);
      stopFocus();
      stopTimers();
      if (engine) savePending(get().diagramId, get().you?.id, engine.pending);
      engine = null;
      joinedOnce = false;
      fatal = false;
      const sock = socket;
      trackSocket(null);
      sock?.close();
      useErdStore.getState().setReadOnly(false);
      useErdStore.getState().setLockReadOnly(false);
      recentEdits.clear();
      set({ status: "idle", diagramId: null, role: null, you: null, participants: [], pendingCount: 0, version: 0, conflict: null, lock: null });
    },
    emitOp: (op, args) => {
      const role = get().role;
      if (!engine || (role !== null && !canEditRole(role))) return;
      engine.emit(op, args);
      const now = Date.now();
      for (const c of fieldChanges(op, args)) recentEdits.set(c.key, { value: c.value, at: now });
    },
    isLive: () => get().status === "live" && !!engine?.live,
    isAttached: (diagramId) => diagramId !== null && get().diagramId === diagramId && socket !== null && !fatal,
  };
});
