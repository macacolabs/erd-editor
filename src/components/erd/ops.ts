// Collaboration ops: `{op, args}` emitted by the editor store and replayed by `applyRemote`
// (document ops plus subtype / exclusive-arc / layout ops).
// Every id an op creates travels in its args, so a replay on another client builds the same document.
// Args go through JSON, so `undefined` arrives as `null`: optional args are normalized with `opt()`.
import * as D from "./doc.ts";
import { applyPatch, type PatchEntry } from "./sync.ts";
import type {
  Anchor,
  Column,
  Doc,
  Entity,
  FkAction,
  Memo,
  MidOffset,
  NodePositions,
  Position,
  RelationshipEnds,
  RelationshipSides,
  RelationshipType,
  Subtype,
  SubtypeGroup,
} from "./types.ts";

export interface RelationshipIds {
  relationshipId: string;
  fkColumnIds: string[];
}

type SubtypeGroupPatch = Partial<Pick<SubtypeGroup, "name" | "exclusive">>;
type SubtypePatch = Partial<Pick<Subtype, "name" | "logicalName">>;

/** Op name → positional args. */
export interface OpArgs {
  addEntity: [opts: D.AddEntityOpts];
  updateEntity: [entityId: string, patch: Partial<Entity>];
  deleteEntity: [entityId: string];
  addColumn: [entityId: string, column: Partial<Column> & { id: string }];
  updateColumn: [entityId: string, columnId: string, patch: Partial<Column>];
  deleteColumn: [entityId: string, columnId: string];
  moveColumn: [entityId: string, from: number, to: number];
  addRelationship: [
    sourceId: string,
    targetId: string,
    type: RelationshipType,
    sidesPatch: Partial<RelationshipSides> | null,
    ids: RelationshipIds,
    ends: RelationshipEnds | null,
  ];
  updateRelationshipType: [relId: string, type: RelationshipType, fkColumnIds: string[]];
  updateRelationshipSides: [relId: string, patch: Partial<RelationshipSides>, fkColumnIds: string[]];
  updateRelationshipAnchor: [relId: string, end: "source" | "target", anchor: Anchor | null];
  updateRelationshipFkActions: [relId: string, actions: { onDelete?: FkAction | null; onUpdate?: FkAction | null }];
  updateRelationshipMidOffset: [relId: string, mid: MidOffset | null];
  deleteRelationship: [relId: string];
  setExclusiveArc: [relId: string, partnerIds: string[], arcId: string];
  addMemo: [memo: Partial<Memo> & { id: string }];
  updateMemo: [memoId: string, patch: Partial<Memo>];
  deleteMemo: [memoId: string];
  setNodePosition: [nodeId: string, pos: Position];
  setAllPositions: [positions: NodePositions];
  addSubtypeGroup: [entityId: string, ids: { id: string; subtypeId: string }];
  updateSubtypeGroup: [entityId: string, groupId: string, patch: SubtypeGroupPatch];
  deleteSubtypeGroup: [entityId: string, groupId: string];
  addSubtype: [entityId: string, groupId: string, ids: { id: string }];
  updateSubtype: [entityId: string, subtypeId: string, patch: SubtypePatch];
  deleteSubtype: [entityId: string, subtypeId: string];
  addSubtypeColumn: [entityId: string, subtypeId: string, column: Partial<Column> & { id: string }];
  updateSubtypeColumn: [entityId: string, subtypeId: string, columnId: string, patch: Partial<Column>];
  deleteSubtypeColumn: [entityId: string, subtypeId: string, columnId: string];
  /** record-level replace (undo / redo / restore / import); entries that no longer match `from` are skipped unless `force` */
  patch: [entries: PatchEntry[], opts: { force?: boolean } | null];
}

export type OpName = keyof OpArgs;

export type OpEmitter = <K extends OpName>(op: K, args: OpArgs[K]) => void;

const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);

/** Replay one op on a document. Unknown ops leave the document unchanged. */
export function applyOp(doc: Doc, op: string, args: readonly unknown[]): Doc {
  const a = args as never;
  switch (op as OpName) {
    case "addEntity": {
      const [o] = a as OpArgs["addEntity"];
      return D.addEntity(doc, o).doc;
    }
    case "updateEntity": {
      const [id, patch] = a as OpArgs["updateEntity"];
      return D.updateEntity(doc, id, patch);
    }
    case "deleteEntity": {
      const [id] = a as OpArgs["deleteEntity"];
      return D.deleteEntity(doc, id);
    }
    case "addColumn": {
      const [entityId, col] = a as OpArgs["addColumn"];
      return D.addColumn(doc, entityId, col).doc;
    }
    case "updateColumn": {
      const [entityId, columnId, patch] = a as OpArgs["updateColumn"];
      return D.updateColumn(doc, entityId, columnId, patch);
    }
    case "deleteColumn": {
      const [entityId, columnId] = a as OpArgs["deleteColumn"];
      return D.deleteColumn(doc, entityId, columnId);
    }
    case "moveColumn": {
      const [entityId, from, to] = a as OpArgs["moveColumn"];
      return D.moveColumn(doc, entityId, from, to);
    }
    case "addRelationship": {
      const [sourceId, targetId, type, sides, ids, ends] = a as OpArgs["addRelationship"];
      return D.addRelationship(doc, sourceId, targetId, type, opt(sides), ids, opt(ends)).doc;
    }
    case "updateRelationshipType": {
      const [id, type, fkIds] = a as OpArgs["updateRelationshipType"];
      return D.updateRelationshipType(doc, id, type, opt(fkIds)).doc;
    }
    case "updateRelationshipSides": {
      const [id, patch, fkIds] = a as OpArgs["updateRelationshipSides"];
      return D.updateRelationshipSides(doc, id, patch, opt(fkIds)).doc;
    }
    case "updateRelationshipAnchor": {
      const [id, end, anchor] = a as OpArgs["updateRelationshipAnchor"];
      return D.updateRelationshipAnchor(doc, id, end, anchor ?? null);
    }
    case "updateRelationshipFkActions": {
      const [id, actions] = a as OpArgs["updateRelationshipFkActions"];
      return D.updateRelationshipFkActions(doc, id, actions ?? {});
    }
    case "updateRelationshipMidOffset": {
      const [id, mid] = a as OpArgs["updateRelationshipMidOffset"];
      return D.updateRelationshipMidOffset(doc, id, mid ?? null);
    }
    case "deleteRelationship": {
      const [id] = a as OpArgs["deleteRelationship"];
      return D.deleteRelationship(doc, id).doc;
    }
    case "setExclusiveArc": {
      const [id, partners, arcId] = a as OpArgs["setExclusiveArc"];
      return D.setExclusiveArc(doc, id, partners ?? [], arcId);
    }
    case "addMemo": {
      const [memo] = a as OpArgs["addMemo"];
      return D.addMemo(doc, memo).doc;
    }
    case "updateMemo": {
      const [id, patch] = a as OpArgs["updateMemo"];
      return D.updateMemo(doc, id, patch);
    }
    case "deleteMemo": {
      const [id] = a as OpArgs["deleteMemo"];
      return D.deleteMemo(doc, id);
    }
    case "setNodePosition": {
      const [id, pos] = a as OpArgs["setNodePosition"];
      return { ...doc, nodePositions: { ...doc.nodePositions, [id]: pos } };
    }
    case "setAllPositions": {
      const [positions] = a as OpArgs["setAllPositions"];
      return { ...doc, nodePositions: positions };
    }
    case "addSubtypeGroup": {
      const [entityId, ids] = a as OpArgs["addSubtypeGroup"];
      return D.addSubtypeGroup(doc, entityId, ids).doc;
    }
    case "updateSubtypeGroup": {
      const [entityId, groupId, patch] = a as OpArgs["updateSubtypeGroup"];
      return D.updateSubtypeGroup(doc, entityId, groupId, patch);
    }
    case "deleteSubtypeGroup": {
      const [entityId, groupId] = a as OpArgs["deleteSubtypeGroup"];
      return D.deleteSubtypeGroup(doc, entityId, groupId);
    }
    case "addSubtype": {
      const [entityId, groupId, ids] = a as OpArgs["addSubtype"];
      return D.addSubtype(doc, entityId, groupId, ids).doc;
    }
    case "updateSubtype": {
      const [entityId, subtypeId, patch] = a as OpArgs["updateSubtype"];
      return D.updateSubtype(doc, entityId, subtypeId, patch);
    }
    case "deleteSubtype": {
      const [entityId, subtypeId] = a as OpArgs["deleteSubtype"];
      return D.deleteSubtype(doc, entityId, subtypeId);
    }
    case "addSubtypeColumn": {
      const [entityId, subtypeId, col] = a as OpArgs["addSubtypeColumn"];
      return D.addSubtypeColumn(doc, entityId, subtypeId, col).doc;
    }
    case "updateSubtypeColumn": {
      const [entityId, subtypeId, columnId, patch] = a as OpArgs["updateSubtypeColumn"];
      return D.updateSubtypeColumn(doc, entityId, subtypeId, columnId, patch);
    }
    case "deleteSubtypeColumn": {
      const [entityId, subtypeId, columnId] = a as OpArgs["deleteSubtypeColumn"];
      return D.deleteSubtypeColumn(doc, entityId, subtypeId, columnId);
    }
    case "patch": {
      const [entries, o] = a as OpArgs["patch"];
      return applyPatch(doc, entries ?? [], !!o?.force).doc;
    }
    default:
      return doc;
  }
}
