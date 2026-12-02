"use client";
// ERD editor store, with collaboration hooks:
// every document-mutating action emits `{op, args}` through the installed emitter,
// and `applyRemote` replays an op from another client without history or re-emission.
// All ids an action creates are generated here, before emitting, so replays are deterministic.
// Undo history is record-level (see sync.ts): each step remembers which entities / relationships / memos /
// positions the user's own actions changed, and undo restores only records that still hold the value that
// action left, so undoing never overwrites someone else's later edit. Undo / redo travel as `patch` ops.
import { create } from "zustand";
import * as D from "./doc";
import { applyOp, type OpArgs, type OpEmitter, type OpName } from "./ops";
import { applyPatch, diffDocs, docKey, invertPatch, mergeChanges, type PatchEntry } from "./sync";
import type {
  Anchor,
  Doc,
  EditorKind,
  Entity,
  Column,
  FkAction,
  Memo,
  MidOffset,
  NodePositions,
  Position,
  Relationship,
  RelationshipEnds,
  RelationshipSides,
  RelationshipType,
  Subtype,
  SubtypeGroup,
} from "./types";

const HISTORY_LIMIT = 50;
const MERGE_WINDOW_MS = 800;

let opEmitter: OpEmitter | null = null;
/** Install (or remove with `null`) the op sink; the collab store sets it while live. */
export function setOpEmitter(fn: OpEmitter | null) {
  opEmitter = fn;
}

/** One undo step: the records it changed, `from` = before the step, `to` = after it. */
export type HistoryStep = PatchEntry[];

/** Result of the last undo / redo: records skipped because someone else changed them since. */
export interface UndoReport {
  applied: number;
  skipped: number;
  at: number;
}

export interface PendingConnection {
  sourceId: string;
  targetId: string;
}

export interface ErdState extends Doc {
  selectedEntityId: string | null;
  selectedEdgeId: string | null;
  selectedMemoId: string | null;
  editorOpen: EditorKind | null;
  selectedEntityIds: string[];
  selectedMemoIds: string[];
  collapsedEntityIds: string[];
  pendingConnection: PendingConnection | null;
  /** true when either the share permission or the device (phone-sized screen) forbids editing */
  readOnly: boolean;
  shareReadOnly: boolean;
  deviceReadOnly: boolean;
  /** Claude holds the edit lock of this diagram */
  lockReadOnly: boolean;
  past: HistoryStep[];
  future: HistoryStep[];
  lastUndo: UndoReport | null;
  /** read-only from the share permission (collaboration) */
  setReadOnly: (v: boolean) => void;
  /** read-only because the screen is phone-sized (view-only mobile layout) */
  setDeviceReadOnly: (v: boolean) => void;
  /** read-only while Claude edits the diagram */
  setLockReadOnly: (v: boolean) => void;
  /** Replay an op received from another client (no history, no emit). */
  applyRemote: (op: string, args: readonly unknown[]) => void;
  /** Replace the document with one received from another client (no history, keeps valid selection). */
  replaceDocRemote: (doc: Doc) => void;
  undo: () => void;
  redo: () => void;
  addEntity: () => void;
  updateEntity: (id: string, patch: Partial<Entity>) => void;
  deleteEntity: (id: string) => void;
  selectEntity: (id: string | null) => void;
  selectEdge: (id: string | null) => void;
  selectMemo: (id: string | null) => void;
  setSelection: (entityIds: string[], memoIds: string[]) => void;
  openEntityEditor: (id: string) => void;
  openRelationshipEditor: (id: string) => void;
  openMemoEditor: (id: string) => void;
  closeEditor: () => void;
  toggleEntityCollapse: (id: string) => void;
  setAllEntitiesCollapsed: (collapsed: boolean) => void;
  addMemo: (pos?: { x: number; y: number }) => void;
  updateMemo: (id: string, patch: Partial<Memo>) => void;
  deleteMemo: (id: string) => void;
  updateMemoSize: (id: string, width: number, height: number) => void;
  addColumn: (entityId: string) => void;
  updateColumn: (entityId: string, columnId: string, patch: Partial<Column>) => void;
  deleteColumn: (entityId: string, columnId: string) => void;
  moveColumn: (entityId: string, from: number, to: number) => void;
  addRelationship: (sourceId: string, targetId: string, type: RelationshipType, ends?: RelationshipEnds) => void;
  setExclusiveArc: (relId: string, partnerIds: string[]) => void;
  addSubtypeGroup: (entityId: string) => void;
  updateSubtypeGroup: (entityId: string, groupId: string, patch: Partial<Pick<SubtypeGroup, "name" | "exclusive">>) => void;
  deleteSubtypeGroup: (entityId: string, groupId: string) => void;
  addSubtype: (entityId: string, groupId: string) => void;
  updateSubtype: (entityId: string, subtypeId: string, patch: Partial<Pick<Subtype, "name" | "logicalName">>) => void;
  deleteSubtype: (entityId: string, subtypeId: string) => void;
  addSubtypeColumn: (entityId: string, subtypeId: string) => void;
  updateSubtypeColumn: (entityId: string, subtypeId: string, columnId: string, patch: Partial<Column>) => void;
  deleteSubtypeColumn: (entityId: string, subtypeId: string, columnId: string) => void;
  updateRelationshipType: (id: string, type: RelationshipType) => void;
  updateRelationshipSides: (id: string, patch: Partial<RelationshipSides>) => void;
  updateRelationshipAnchor: (id: string, end: "source" | "target", anchor: Anchor | null) => void;
  updateRelationshipMidOffset: (id: string, mid: MidOffset | null) => void;
  updateRelationshipFkActions: (id: string, actions: { onDelete?: FkAction | null; onUpdate?: FkAction | null }) => void;
  deleteRelationship: (id: string) => void;
  moveNodes: (entities: { id: string; pos: Position }[], memos: { id: string; x: number; y: number }[]) => void;
  setAllPositions: (positions: NodePositions) => void;
  deleteMany: (entityIds: string[], memoIds: string[]) => void;
  setPendingConnection: (c: PendingConnection | null) => void;
  loadData: (
    entities: Entity[],
    relationships: Relationship[],
    positions: NodePositions,
    memos?: Memo[],
    opts?: { silent?: boolean; resetHistory?: boolean },
  ) => void;
}

const docOf = (s: Doc): Doc => ({
  entities: s.entities,
  relationships: s.relationships,
  nodePositions: s.nodePositions,
  memos: s.memos,
});

/** Drop selections / open editors whose target no longer exists in `d` (after a remote change). */
function pruneSelection(s: ErdState, d: Doc): Partial<ErdState> {
  const ents = new Set(d.entities.map((e) => e.id));
  const rels = new Set(d.relationships.map((r) => r.id));
  const memos = new Set(d.memos.map((m) => m.id));
  const entityId = s.selectedEntityId && ents.has(s.selectedEntityId) ? s.selectedEntityId : null;
  const edgeId = s.selectedEdgeId && rels.has(s.selectedEdgeId) ? s.selectedEdgeId : null;
  const memoId = s.selectedMemoId && memos.has(s.selectedMemoId) ? s.selectedMemoId : null;
  const editorGone =
    (s.editorOpen === "entity" && !entityId) ||
    (s.editorOpen === "relationship" && !edgeId) ||
    (s.editorOpen === "memo" && !memoId);
  return {
    selectedEntityId: entityId,
    selectedEdgeId: edgeId,
    selectedMemoId: memoId,
    editorOpen: editorGone ? null : s.editorOpen,
    selectedEntityIds: s.selectedEntityIds.filter((x) => ents.has(x)),
    selectedMemoIds: s.selectedMemoIds.filter((x) => memos.has(x)),
    collapsedEntityIds: s.collapsedEntityIds.filter((x) => ents.has(x)),
    pendingConnection:
      s.pendingConnection && ents.has(s.pendingConnection.sourceId) && ents.has(s.pendingConnection.targetId)
        ? s.pendingConnection
        : null,
  };
}

/** Fresh ids for the FK columns a relationship from `parentId` may create. */
function fkIdsFor(entities: Entity[], parentId: string): string[] {
  return (entities.find((e) => e.id === parentId)?.columns ?? []).filter((c) => c.isPK).map(() => D.genId());
}

export const useErdStore = create<ErdState>((set, get) => {
  let lastKey = "";
  let lastAt = 0;
  /** document before the action in progress */
  let pre: Doc | null = null;
  /** Start an undo step (or continue the last one for rapid repeats of the same action key). */
  const snapshot = (key: string) => {
    const now = Date.now();
    pre = docOf(get());
    if (key === lastKey && now - lastAt < MERGE_WINDOW_MS && get().past.length > 0) {
      lastAt = now;
      return;
    }
    lastKey = key;
    lastAt = now;
    set((s) => ({ past: [...s.past.slice(-(HISTORY_LIMIT - 1)), []], future: [] }));
  };
  /** Fold what the action in progress changed into the current undo step. */
  const record = () => {
    if (!pre) return;
    const changes = diffDocs(pre, docOf(get()));
    pre = docOf(get());
    if (changes.length === 0) return;
    set((s) => {
      const past = s.past.length ? s.past : [[]];
      return { past: [...past.slice(0, -1), mergeChanges(past[past.length - 1], changes)] };
    });
  };
  /** Record the action for undo, then send it to the room. */
  const emit = <K extends OpName>(op: K, args: OpArgs[K]) => {
    record();
    opEmitter?.(op, args);
  };
  /**
   * Undo (`forward` = false) or redo one step against the current document.
   * Returns the part that was actually restored, in the step's own direction.
   */
  const replay = (step: HistoryStep, forward: boolean): HistoryStep => {
    const entries = forward ? step : invertPatch(step);
    const s = get();
    const r = applyPatch(docOf(s), entries);
    lastKey = "";
    pre = null;
    if (r.applied.length) {
      set({ ...r.doc, ...pruneSelection(s, r.doc) });
      opEmitter?.("patch", [r.applied, null]);
    }
    set({ lastUndo: { applied: r.applied.length, skipped: r.skipped.length, at: Date.now() } });
    return forward ? r.applied : invertPatch(r.applied);
  };
  const ro = () => get().readOnly;

  return {
    entities: [],
    relationships: [],
    nodePositions: {},
    memos: [],
    selectedEntityId: null,
    selectedEdgeId: null,
    selectedMemoId: null,
    editorOpen: null,
    selectedEntityIds: [],
    selectedMemoIds: [],
    collapsedEntityIds: [],
    pendingConnection: null,
    readOnly: false,
    shareReadOnly: false,
    deviceReadOnly: false,
    lockReadOnly: false,
    past: [],
    future: [],
    lastUndo: null,
    setReadOnly: (v) => set((s) => ({ shareReadOnly: v, readOnly: v || s.deviceReadOnly || s.lockReadOnly })),
    setDeviceReadOnly: (v) => set((s) => ({ deviceReadOnly: v, readOnly: v || s.shareReadOnly || s.lockReadOnly })),
    setLockReadOnly: (v) => set((s) => ({ lockReadOnly: v, readOnly: v || s.shareReadOnly || s.deviceReadOnly })),
    applyRemote: (op, args) =>
      set((s) => {
        const d = applyOp(docOf(s), op, Array.isArray(args) ? args : []);
        return { ...d, ...pruneSelection(s, d) };
      }),
    replaceDocRemote: (doc) =>
      set((s) => {
        const d: Doc = {
          entities: doc.entities ?? [],
          relationships: doc.relationships ?? [],
          nodePositions: doc.nodePositions ?? {},
          memos: doc.memos ?? [],
        };
        const same =
          d.entities === s.entities && d.relationships === s.relationships && d.nodePositions === s.nodePositions && d.memos === s.memos;
        // nothing changed: keep object identities (and the UI) untouched
        if (same || docKey(d) === docKey(docOf(s))) return {};
        return { ...d, ...pruneSelection(s, d) };
      }),
    undo: () => {
      if (ro()) return;
      let past = get().past;
      // steps whose actions changed nothing are skipped
      while (past.length && past[past.length - 1].length === 0) past = past.slice(0, -1);
      const step = past[past.length - 1];
      if (!step) return set({ past });
      const done = replay(step, false);
      set((s) => ({ past: past.slice(0, -1), future: done.length ? [done, ...s.future].slice(0, HISTORY_LIMIT) : s.future }));
    },
    redo: () => {
      if (ro()) return;
      const step = get().future[0];
      if (!step) return;
      const done = replay(step, true);
      set((s) => ({ future: s.future.slice(1), past: done.length ? [...s.past.slice(-(HISTORY_LIMIT - 1)), done] : s.past }));
    },
    addEntity: () => {
      if (ro()) return;
      const id = D.genId();
      const opts: D.AddEntityOpts = { id, columns: [D.defaultIdColumn()] };
      snapshot("addEntity");
      set((s) => ({ ...D.addEntity(docOf(s), opts).doc, selectedEntityId: id }));
      emit("addEntity", [opts]);
    },
    updateEntity: (id, patch) => {
      if (ro()) return;
      snapshot(`updateEntity:${id}:${Object.keys(patch).join(",")}`);
      set((s) => D.updateEntity(docOf(s), id, patch));
      emit("updateEntity", [id, patch]);
    },
    deleteEntity: (id) => {
      if (ro()) return;
      snapshot("deleteEntity");
      set((s) => {
        const d = D.deleteEntity(docOf(s), id);
        return {
          ...d,
          selectedEntityId: s.selectedEntityId === id ? null : s.selectedEntityId,
          selectedEdgeId: d.relationships.some((r) => r.id === s.selectedEdgeId) ? s.selectedEdgeId : null,
          editorOpen: s.editorOpen === "entity" && s.selectedEntityId === id ? null : s.editorOpen,
          selectedEntityIds: s.selectedEntityIds.filter((x) => x !== id),
        };
      });
      emit("deleteEntity", [id]);
    },
    selectEntity: (id) =>
      set({ selectedEntityId: id, selectedEdgeId: null, selectedMemoId: null, selectedEntityIds: [], selectedMemoIds: [] }),
    selectEdge: (id) =>
      set({ selectedEdgeId: id, selectedEntityId: null, selectedMemoId: null, selectedEntityIds: [], selectedMemoIds: [] }),
    selectMemo: (id) =>
      set({ selectedMemoId: id, selectedEntityId: null, selectedEdgeId: null, selectedEntityIds: [], selectedMemoIds: [] }),
    setSelection: (entityIds, memoIds) =>
      set((s) => ({
        selectedEntityIds: entityIds,
        selectedMemoIds: memoIds,
        selectedEntityId: entityIds.length === 1 ? entityIds[0] : null,
        selectedMemoId: memoIds.length === 1 ? memoIds[0] : null,
        selectedEdgeId: entityIds.length + memoIds.length > 0 ? null : s.selectedEdgeId,
      })),
    openEntityEditor: (id) =>
      set({ selectedEntityId: id, selectedEdgeId: null, selectedMemoId: null, editorOpen: "entity" }),
    openRelationshipEditor: (id) =>
      set({ selectedEdgeId: id, selectedEntityId: null, selectedMemoId: null, editorOpen: "relationship" }),
    openMemoEditor: (id) =>
      set({ selectedMemoId: id, selectedEntityId: null, selectedEdgeId: null, editorOpen: "memo" }),
    // docked properties panel: "closing" an editor clears the selection it shows
    closeEditor: () =>
      set({ editorOpen: null, selectedEntityId: null, selectedEdgeId: null, selectedMemoId: null }),
    toggleEntityCollapse: (id) =>
      set((s) => ({
        collapsedEntityIds: s.collapsedEntityIds.includes(id)
          ? s.collapsedEntityIds.filter((x) => x !== id)
          : [...s.collapsedEntityIds, id],
      })),
    setAllEntitiesCollapsed: (c) => set((s) => ({ collapsedEntityIds: c ? s.entities.map((e) => e.id) : [] })),
    addMemo: (pos) => {
      if (ro()) return;
      const id = D.genId();
      const memo = { id, ...(pos ?? { x: 200, y: 200 }) };
      snapshot("addMemo");
      set((s) => ({
        ...D.addMemo(docOf(s), memo).doc,
        selectedMemoId: id,
        selectedEntityId: null,
        selectedEdgeId: null,
      }));
      emit("addMemo", [memo]);
    },
    updateMemo: (id, patch) => {
      if (ro()) return;
      snapshot(`updateMemo:${id}:${Object.keys(patch).join(",")}`);
      set((s) => D.updateMemo(docOf(s), id, patch));
      emit("updateMemo", [id, patch]);
    },
    deleteMemo: (id) => {
      if (ro()) return;
      snapshot("deleteMemo");
      set((s) => ({
        ...D.deleteMemo(docOf(s), id),
        selectedMemoId: s.selectedMemoId === id ? null : s.selectedMemoId,
        editorOpen: s.editorOpen === "memo" && s.selectedMemoId === id ? null : s.editorOpen,
        selectedMemoIds: s.selectedMemoIds.filter((x) => x !== id),
      }));
      emit("deleteMemo", [id]);
    },
    updateMemoSize: (id, width, height) => {
      if (ro()) return;
      snapshot(`resizeMemo:${id}`);
      set((s) => D.updateMemo(docOf(s), id, { width, height }));
      emit("updateMemo", [id, { width, height }]);
    },
    addColumn: (entityId) => {
      if (ro()) return;
      const col = { id: D.genId() };
      snapshot("addColumn");
      set((s) => D.addColumn(docOf(s), entityId, col).doc);
      emit("addColumn", [entityId, col]);
    },
    updateColumn: (entityId, columnId, patch) => {
      if (ro()) return;
      snapshot(`updateColumn:${columnId}:${Object.keys(patch).join(",")}`);
      set((s) => D.updateColumn(docOf(s), entityId, columnId, patch));
      emit("updateColumn", [entityId, columnId, patch]);
    },
    deleteColumn: (entityId, columnId) => {
      if (ro()) return;
      snapshot("deleteColumn");
      set((s) => D.deleteColumn(docOf(s), entityId, columnId));
      emit("deleteColumn", [entityId, columnId]);
    },
    moveColumn: (entityId, from, to) => {
      if (ro()) return;
      snapshot("moveColumn");
      set((s) => D.moveColumn(docOf(s), entityId, from, to));
      emit("moveColumn", [entityId, from, to]);
    },
    addRelationship: (sourceId, targetId, type, ends) => {
      if (ro()) return;
      const { entities } = get();
      const parent = entities.find((e) => e.id === sourceId);
      if (!parent || !entities.find((e) => e.id === targetId)) return;
      const ids = { relationshipId: D.genId(), fkColumnIds: parent.columns.filter((c) => c.isPK).map(() => D.genId()) };
      snapshot("addRelationship");
      set((s) => D.addRelationship(docOf(s), sourceId, targetId, type, undefined, ids, ends).doc);
      emit("addRelationship", [sourceId, targetId, type, null, ids, ends ?? null]);
    },
    setExclusiveArc: (relId, partnerIds) => {
      if (ro() || !get().relationships.find((r) => r.id === relId)) return;
      const arcId = D.genId();
      snapshot(`exclusiveArc:${relId}`);
      set((s) => D.setExclusiveArc(docOf(s), relId, partnerIds, arcId));
      emit("setExclusiveArc", [relId, partnerIds, arcId]);
    },
    addSubtypeGroup: (entityId) => {
      if (ro()) return;
      const ids = { id: D.genId(), subtypeId: D.genId() };
      snapshot("addSubtypeGroup");
      set((s) => D.addSubtypeGroup(docOf(s), entityId, ids).doc);
      emit("addSubtypeGroup", [entityId, ids]);
    },
    updateSubtypeGroup: (entityId, groupId, patch) => {
      if (ro()) return;
      snapshot(`updateSubtypeGroup:${groupId}:${Object.keys(patch).join(",")}`);
      set((s) => D.updateSubtypeGroup(docOf(s), entityId, groupId, patch));
      emit("updateSubtypeGroup", [entityId, groupId, patch]);
    },
    deleteSubtypeGroup: (entityId, groupId) => {
      if (ro()) return;
      snapshot("deleteSubtypeGroup");
      set((s) => D.deleteSubtypeGroup(docOf(s), entityId, groupId));
      emit("deleteSubtypeGroup", [entityId, groupId]);
    },
    addSubtype: (entityId, groupId) => {
      if (ro()) return;
      const ids = { id: D.genId() };
      snapshot("addSubtype");
      set((s) => D.addSubtype(docOf(s), entityId, groupId, ids).doc);
      emit("addSubtype", [entityId, groupId, ids]);
    },
    updateSubtype: (entityId, subtypeId, patch) => {
      if (ro()) return;
      snapshot(`updateSubtype:${subtypeId}:${Object.keys(patch).join(",")}`);
      set((s) => D.updateSubtype(docOf(s), entityId, subtypeId, patch));
      emit("updateSubtype", [entityId, subtypeId, patch]);
    },
    deleteSubtype: (entityId, subtypeId) => {
      if (ro()) return;
      snapshot("deleteSubtype");
      set((s) => D.deleteSubtype(docOf(s), entityId, subtypeId));
      emit("deleteSubtype", [entityId, subtypeId]);
    },
    addSubtypeColumn: (entityId, subtypeId) => {
      if (ro()) return;
      const col = { id: D.genId() };
      snapshot("addSubtypeColumn");
      set((s) => D.addSubtypeColumn(docOf(s), entityId, subtypeId, col).doc);
      emit("addSubtypeColumn", [entityId, subtypeId, col]);
    },
    updateSubtypeColumn: (entityId, subtypeId, columnId, patch) => {
      if (ro()) return;
      snapshot(`updateSubtypeColumn:${columnId}:${Object.keys(patch).join(",")}`);
      set((s) => D.updateSubtypeColumn(docOf(s), entityId, subtypeId, columnId, patch));
      emit("updateSubtypeColumn", [entityId, subtypeId, columnId, patch]);
    },
    deleteSubtypeColumn: (entityId, subtypeId, columnId) => {
      if (ro()) return;
      snapshot("deleteSubtypeColumn");
      set((s) => D.deleteSubtypeColumn(docOf(s), entityId, subtypeId, columnId));
      emit("deleteSubtypeColumn", [entityId, subtypeId, columnId]);
    },
    updateRelationshipType: (id, type) => {
      if (ro()) return;
      const s = get();
      const rel = s.relationships.find((r) => r.id === id);
      if (!rel || rel.type === type || !s.entities.find((e) => e.id === rel.sourceId)) return;
      const fkIds = fkIdsFor(s.entities, rel.sourceId);
      snapshot(`relType:${id}`);
      set((st) => D.updateRelationshipType(docOf(st), id, type, fkIds).doc);
      emit("updateRelationshipType", [id, type, fkIds]);
    },
    updateRelationshipSides: (id, patch) => {
      if (ro()) return;
      const s = get();
      const rel = s.relationships.find((r) => r.id === id);
      if (!rel || !s.entities.find((e) => e.id === rel.sourceId)) return;
      const fkIds = fkIdsFor(s.entities, rel.sourceId);
      snapshot(`relSides:${id}`);
      set((st) => D.updateRelationshipSides(docOf(st), id, patch, fkIds).doc);
      emit("updateRelationshipSides", [id, patch, fkIds]);
    },
    updateRelationshipAnchor: (id, end, anchor) => {
      if (ro() || !get().relationships.find((r) => r.id === id)) return;
      snapshot(`relAnchor:${id}:${end}`);
      set((s) => D.updateRelationshipAnchor(docOf(s), id, end, anchor));
      emit("updateRelationshipAnchor", [id, end, anchor]);
    },
    updateRelationshipMidOffset: (id, mid) => {
      if (ro() || !get().relationships.find((r) => r.id === id)) return;
      snapshot(`relMid:${id}`);
      set((s) => D.updateRelationshipMidOffset(docOf(s), id, mid));
      emit("updateRelationshipMidOffset", [id, mid]);
    },
    updateRelationshipFkActions: (id, actions) => {
      if (ro() || !get().relationships.find((r) => r.id === id)) return;
      snapshot(`relFkActions:${id}`);
      set((s) => D.updateRelationshipFkActions(docOf(s), id, actions));
      emit("updateRelationshipFkActions", [id, actions]);
    },
    deleteRelationship: (id) => {
      if (ro() || !get().relationships.find((r) => r.id === id)) return;
      snapshot("deleteRelationship");
      set((s) => ({
        ...D.deleteRelationship(docOf(s), id).doc,
        selectedEdgeId: s.selectedEdgeId === id ? null : s.selectedEdgeId,
        editorOpen: s.editorOpen === "relationship" && s.selectedEdgeId === id ? null : s.editorOpen,
      }));
      emit("deleteRelationship", [id]);
    },
    moveNodes: (ents, memos) => {
      if (ro() || (ents.length === 0 && memos.length === 0)) return;
      snapshot(`moveNodes:${[...ents.map((e) => e.id), ...memos.map((m) => m.id)].sort().join(",")}`);
      set((s) => ({
        nodePositions: ents.length
          ? { ...s.nodePositions, ...Object.fromEntries(ents.map((e) => [e.id, e.pos])) }
          : s.nodePositions,
        memos: memos.length
          ? s.memos.map((m) => {
              const t = memos.find((x) => x.id === m.id);
              return t ? { ...m, x: t.x, y: t.y } : m;
            })
          : s.memos,
      }));
      ents.forEach(({ id, pos }) => emit("setNodePosition", [id, pos]));
      memos.forEach(({ id, x, y }) => emit("updateMemo", [id, { x, y }]));
    },
    setAllPositions: (positions) => {
      if (ro()) return;
      snapshot("autoLayout");
      set({ nodePositions: positions });
      emit("setAllPositions", [positions]);
    },
    deleteMany: (entityIds, memoIds) => {
      if (ro() || (entityIds.length === 0 && memoIds.length === 0)) return;
      snapshot("deleteMany");
      set((s) => {
        let d = docOf(s);
        entityIds.forEach((id) => (d = D.deleteEntity(d, id)));
        memoIds.forEach((id) => (d = D.deleteMemo(d, id)));
        return {
          ...d,
          selectedEntityId: s.selectedEntityId && entityIds.includes(s.selectedEntityId) ? null : s.selectedEntityId,
          selectedMemoId: s.selectedMemoId && memoIds.includes(s.selectedMemoId) ? null : s.selectedMemoId,
          selectedEdgeId: d.relationships.some((r) => r.id === s.selectedEdgeId) ? s.selectedEdgeId : null,
          selectedEntityIds: [],
          selectedMemoIds: [],
        };
      });
      entityIds.forEach((id) => emit("deleteEntity", [id]));
      memoIds.forEach((id) => emit("deleteMemo", [id]));
    },
    setPendingConnection: (c) => set({ pendingConnection: c }),
    loadData: (entities, relationships, positions, memos = [], opts) => {
      if (!opts?.silent) snapshot("loadData");
      else pre = null;
      set({
        entities,
        relationships,
        nodePositions: positions,
        memos,
        selectedEntityId: null,
        selectedEdgeId: null,
        selectedMemoId: null,
        selectedEntityIds: [],
        selectedMemoIds: [],
        collapsedEntityIds: [],
        ...(opts?.resetHistory ? { past: [], future: [], lastUndo: null } : {}),
      });
      if (!opts?.silent) {
        const before = pre;
        record();
        // while connected, a whole-document load replaces the shared document as one op
        if (before && opEmitter) {
          const changes = diffDocs(before, docOf(get()));
          if (changes.length) opEmitter("patch", [changes, { force: true }]);
        }
      }
      pre = null;
    },
  };
});
