// React Flow node/edge typings for the ERD canvas.
import type { Edge, Node } from "@xyflow/react";
import type { Entity, Memo, Relationship } from "./types";

export type EntityNodeData = Entity & Record<string, unknown>;
export type MemoNodeData = Memo & Record<string, unknown>;
export type RelationshipEdgeData = Relationship & Record<string, unknown>;

export type EntityFlowNode = Node<EntityNodeData, "entity">;
export type MemoFlowNode = Node<MemoNodeData, "memo">;
export type ErdFlowNode = EntityFlowNode | MemoFlowNode;
export type RelationshipFlowEdge = Edge<RelationshipEdgeData, "relationship">;
