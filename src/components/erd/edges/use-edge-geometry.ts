"use client";
// Node and subtype-box rectangles plus relationship endpoints, shared by edges and the exclusive-arc layer.
import { useMemo } from "react";
import { useNodes } from "@xyflow/react";
import { useErdStore } from "../store";
import { useSubtypeLayout } from "../subtype-layout";
import type { Relationship } from "../types";
import type { NodeRects } from "./geometry";

export function useEdgeGeometry(): { rects: NodeRects; endpointRels: Relationship[] } {
  const nodes = useNodes();
  const relationships = useErdStore((s) => s.relationships);
  const subtypeBoxes = useSubtypeLayout((s) => s.boxes);
  const rects = useMemo(() => {
    const r: NodeRects = {};
    for (const n of nodes)
      r[n.id] = { x: n.position.x, y: n.position.y, w: n.measured?.width ?? 180, h: n.measured?.height ?? 80 };
    // subtype boxes are addressed by subtype id, positioned relative to their entity node
    for (const [sid, b] of Object.entries(subtypeBoxes)) {
      const n = r[b.entityId];
      if (n) r[sid] = { x: n.x + b.dx, y: n.y + b.dy, w: b.w, h: b.h };
    }
    return r;
  }, [nodes, subtypeBoxes]);
  // Lines attached to a subtype are laid out against that subtype's box instead of the whole entity.
  const endpointRels = useMemo(
    () =>
      relationships.map((r) => {
        const s = r.sourceSubtypeId && rects[r.sourceSubtypeId] ? r.sourceSubtypeId : r.sourceId;
        const t = r.targetSubtypeId && rects[r.targetSubtypeId] ? r.targetSubtypeId : r.targetId;
        return s === r.sourceId && t === r.targetId ? r : { ...r, sourceId: s, targetId: t };
      }),
    [relationships, rects],
  );
  return { rects, endpointRels };
}
