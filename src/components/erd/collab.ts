"use client";
// Real-time collaboration over /ws/diagram/:id.
// Contract: docs/collab-protocol.md. Notes:
// - on `init` every client (editors too) loads `init.doc` silently instead of pushing its own snapshot;
// - editors send a `snapshot` 1.5 s after the last local document change, so actions without an op converge;
// - a `forbidden` error stops reconnecting; callbacks of a replaced socket are ignored.
import { create } from "zustand";
import { deserialize } from "./doc";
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

type ServerFrame =
  | { type: "init"; you: Participant; participants: Participant[]; doc: unknown }
  | { type: "op"; op: string; args: unknown; from: string }
  | { type: "snapshot"; doc: unknown; from: string }
  | { type: "presence"; participants: Participant[] }
  | { type: "error"; code: string; message?: string };

type ClientFrame =
  | { type: "op"; op: string; args: readonly unknown[] }
  | { type: "snapshot"; doc: Doc }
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
      let frame: ServerFrame;
      try {
        frame = JSON.parse(typeof ev.data === "string" ? ev.data : "") as ServerFrame;
      } catch {
        return;
      }
      this.opts.onFrame(frame);
    };
    ws.onclose = () => {
      this.opts.onClose(this.closed);
      if (!this.closed) this.scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  private scheduleReconnect() {
    this.retries += 1;
    const delay = Math.min(1000 * 2 ** (this.retries - 1), 10000);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.closed) this.open();
    }, delay);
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

/** Roles allowed to send ops / snapshots. */
export function canEditRole(role: CollabRole | null | undefined): boolean {
  return role === "owner" || role === "editor";
}

const SNAPSHOT_DELAY_MS = 1500;

let socket: CollabSocket | null = null;
/** `init` received on the current connection */
let initialized = false;
/** a remote change is being applied */
let applying = false;
/** the server refused access: stop reconnecting */
let fatal = false;
let unsubscribeDoc: (() => void) | null = null;
let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeFocus: (() => void) | null = null;
let lastFocus: string | null | undefined;

/** Share the selected entity with the room (all roles) while connected. */
function watchFocus() {
  stopFocus();
  lastFocus = undefined;
  const sendFocus = (id: string | null) => {
    if (id === lastFocus || !initialized || !socket) return;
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

interface CollabState {
  status: CollabStatus;
  diagramId: number | null;
  role: CollabRole | null;
  you: Participant | null;
  participants: Participant[];
  connect: (diagramId: number, share?: string) => void;
  disconnect: () => void;
  emitOp: (op: string, args: readonly unknown[]) => void;
  isLive: () => boolean;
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
  const scheduleSnapshot = () => {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      if (initialized && socket) socket.send({ type: "snapshot", doc: currentDoc() });
    }, SNAPSHOT_DELAY_MS);
  };
  /** Stop emitting ops and snapshots. */
  const teardown = () => {
    setOpEmitter(null);
    if (unsubscribeDoc) {
      unsubscribeDoc();
      unsubscribeDoc = null;
    }
    if (snapshotTimer) {
      clearTimeout(snapshotTimer);
      snapshotTimer = null;
    }
  };
  /** Editors: forward ops and snapshot local document changes. */
  const install = () => {
    teardown();
    setOpEmitter((op, args) => get().emitOp(op, args));
    unsubscribeDoc = useErdStore.subscribe((s, p) => {
      if (applying) return;
      if (
        s.entities !== p.entities ||
        s.relationships !== p.relationships ||
        s.nodePositions !== p.nodePositions ||
        s.memos !== p.memos
      )
        scheduleSnapshot();
    });
  };

  const onFrame = (f: ServerFrame) => {
    switch (f.type) {
      case "init": {
        initialized = true;
        const editable = canEditRole(f.you.role);
        const doc = toDoc(f.doc);
        if (doc)
          remote(() =>
            useErdStore
              .getState()
              .loadData(doc.entities, doc.relationships, doc.nodePositions, doc.memos, {
                silent: true,
                resetHistory: true,
              }),
          );
        useErdStore.getState().setReadOnly(!editable);
        set({ status: "live", role: f.you.role, you: f.you, participants: f.participants ?? [] });
        if (editable) install();
        else teardown();
        watchFocus();
        break;
      }
      case "op":
        if (typeof f.op === "string")
          remote(() => useErdStore.getState().applyRemote(f.op, Array.isArray(f.args) ? f.args : []));
        break;
      case "snapshot": {
        const doc = toDoc(f.doc);
        if (doc) remote(() => useErdStore.getState().replaceDocRemote(doc));
        break;
      }
      case "presence":
        set({ participants: f.participants ?? [] });
        break;
      case "error":
        if (f.code === "forbidden") {
          fatal = true;
          set({ status: "error" });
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
    connect: (diagramId, share) => {
      const s = get();
      if (socket && s.diagramId === diagramId && (s.status === "live" || s.status === "connecting")) return;
      get().disconnect();
      initialized = false;
      fatal = false;
      set({ status: "connecting", diagramId, participants: [], role: null, you: null });
      const sock: CollabSocket = new CollabSocket(wsUrl(diagramId, share), {
        onOpen: () => {},
        onFrame: (f) => {
          if (socket === sock) onFrame(f);
        },
        onClose: (closed) => {
          if (socket !== sock) return; // replaced or disconnected on purpose
          initialized = false;
          teardown();
          stopFocus();
          if (closed) {
            socket = null;
            useErdStore.getState().setReadOnly(false);
            set({ status: fatal ? "error" : "idle", participants: [] });
          } else set({ status: "connecting" });
        },
      });
      socket = sock;
      sock.connect();
    },
    disconnect: () => {
      teardown();
      stopFocus();
      initialized = false;
      fatal = false;
      const sock = socket;
      socket = null;
      sock?.close();
      useErdStore.getState().setReadOnly(false);
      set({ status: "idle", diagramId: null, role: null, you: null, participants: [] });
    },
    emitOp: (op, args) => {
      if (get().isLive() && canEditRole(get().role)) socket?.send({ type: "op", op, args });
    },
    isLive: () => get().status === "live" && initialized,
  };
});
