// Auto layout with dagre.
import dagre from "@dagrejs/dagre";
import { estimateNodeSize } from "./node-size.ts";
import type { Entity, NodePositions, Relationship } from "./types";

export interface LayoutNode {
  id: string;
  measured?: { width?: number; height?: number };
}

/** Layout nodes for entities no browser has measured. */
export const estimatedNodes = (entities: Entity[]): LayoutNode[] => entities.map((e) => ({ id: e.id, measured: estimateNodeSize(e) }));

/** Left-to-right layered layout; returns top-left positions per node id. */
export function autoLayout(nodes: LayoutNode[], relationships: Relationship[]): NodePositions {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 60, ranksep: 140, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.measured?.width ?? 250, height: n.measured?.height ?? 100 });
  for (const r of relationships)
    if (r.sourceId !== r.targetId && g.hasNode(r.sourceId) && g.hasNode(r.targetId)) g.setEdge(r.sourceId, r.targetId);
  dagre.layout(g);
  const out: NodePositions = {};
  for (const n of nodes) {
    const p = g.node(n.id);
    if (p) out[n.id] = { x: Math.round(p.x - p.width / 2), y: Math.round(p.y - p.height / 2) };
  }
  return out;
}
