"use client";
// Relationship edge: crow's-foot markers, draggable anchors and bend.
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  EdgeLabelRenderer,
  Position,
  getSmoothStepPath,
  useReactFlow,
  type EdgeProps,
} from "@xyflow/react";
import { useErdStore } from "../store";
import { useEdgeGeometry } from "./use-edge-geometry";
import { useT } from "../i18n";
import { relationshipSides, sidesFromType } from "../doc";
import type { Anchor, MidOffset } from "../types";
import type { RelationshipFlowEdge } from "../flow-types";
import {
  anchorFromPoint,
  anchorPoint,
  bentPath,
  computeEdgeEnds,
  dominantAxis,
  dragMidOffset,
  nearestSegment,
  selfLoopPath,
  type Axis,
  type Segment,
  type SegmentPart,
} from "./geometry";

const COLOR = "var(--erd-outline)";
const COLOR_ACTIVE = "var(--erd-primary)";
const CROW_LEN = 14;
const BAR_GAP = 6;

const DIR: Record<Position, [number, number]> = {
  [Position.Left]: [-1, 0],
  [Position.Right]: [1, 0],
  [Position.Top]: [0, -1],
  [Position.Bottom]: [0, 1],
};
const PERP: Record<Position, [number, number]> = {
  [Position.Left]: [0, 1],
  [Position.Right]: [0, 1],
  [Position.Top]: [1, 0],
  [Position.Bottom]: [1, 0],
};

interface MarkerProps {
  x: number;
  y: number;
  pos: Position;
  isIdentifying: boolean;
  color: string;
}

/** Crow's foot ("many") at the child end. */
function ManyMarker({ x, y, pos, isIdentifying, color }: MarkerProps) {
  const sw = 1.5;
  const [dx, dy] = DIR[pos] ?? [-1, 0];
  const [px, py] = PERP[pos] ?? [0, 1];
  const fx = x + dx * CROW_LEN;
  const fy = y + dy * CROW_LEN;
  const bx = x + dx * 20;
  const by = y + dy * 20;
  return (
    <g>
      <line x1={fx} y1={fy} x2={x + px * CROW_LEN * 0.6} y2={y + py * CROW_LEN * 0.6} stroke={color} strokeWidth={sw} />
      <line x1={fx} y1={fy} x2={x} y2={y} stroke={color} strokeWidth={sw} />
      <line x1={fx} y1={fy} x2={x - px * CROW_LEN * 0.6} y2={y - py * CROW_LEN * 0.6} stroke={color} strokeWidth={sw} />
      {isIdentifying && (
        <line x1={bx + px * 8} y1={by + py * 8} x2={bx - px * 8} y2={by - py * 8} stroke={color} strokeWidth={sw} />
      )}
    </g>
  );
}

/** Single bar ("one") at the child end. */
function OneMarker({ x, y, pos, isIdentifying, color }: MarkerProps) {
  const [dx, dy] = DIR[pos] ?? [-1, 0];
  const [px, py] = PERP[pos] ?? [0, 1];
  const bx = x + dx * BAR_GAP;
  const by = y + dy * BAR_GAP;
  return (
    <g>
      {isIdentifying && (
        <line x1={bx + px * 8} y1={by + py * 8} x2={bx - px * 8} y2={by - py * 8} stroke={color} strokeWidth={1.5} />
      )}
    </g>
  );
}

function RelationshipEdgeImpl({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<RelationshipFlowEdge>) {
  const t = useT();
  const rel = data;
  const selectedEdgeId = useErdStore((s) => s.selectedEdgeId);
  const readOnly = useErdStore((s) => s.readOnly);
  const updateRelationshipAnchor = useErdStore((s) => s.updateRelationshipAnchor);
  const updateRelationshipMidOffset = useErdStore((s) => s.updateRelationshipMidOffset);
  const openRelationshipEditor = useErdStore((s) => s.openRelationshipEditor);
  const { screenToFlowPosition } = useReactFlow();

  const { rects, endpointRels } = useEdgeGeometry();
  const endRel = endpointRels.find((r) => r.id === id);
  const ends = useMemo(() => computeEdgeEnds(id, endpointRels, rects), [id, endpointRels, rects]);
  const srcRect = endRel ? rects[endRel.sourceId] : undefined;
  const tgtRect = endRel ? rects[endRel.targetId] : undefined;

  // ---- endpoint anchor drag ----
  const [anchorDrag, setAnchorDrag] = useState<{ end: "source" | "target"; anchor: Anchor } | null>(null);
  const startAnchorDrag = useCallback(
    (end: "source" | "target") => (e: ReactPointerEvent<HTMLDivElement>) => {
      const r = end === "source" ? srcRect : tgtRect;
      if (!r) return;
      e.stopPropagation();
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY };
      let moved = false;
      const onMove = (ev: PointerEvent) => {
        if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 3) moved = true;
        setAnchorDrag({ end, anchor: anchorFromPoint(r, screenToFlowPosition({ x: ev.clientX, y: ev.clientY })) });
      };
      const onUp = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setAnchorDrag(null);
        if (moved)
          updateRelationshipAnchor(id, end, anchorFromPoint(r, screenToFlowPosition({ x: ev.clientX, y: ev.clientY })));
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [srcRect, tgtRect, screenToFlowPosition, updateRelationshipAnchor, id],
  );
  const resetAnchor = useCallback(
    (end: "source" | "target") => (e: ReactMouseEvent) => {
      e.stopPropagation();
      updateRelationshipAnchor(id, end, null);
    },
    [updateRelationshipAnchor, id],
  );

  let sx = ends?.sourceX ?? sourceX;
  let sy = ends?.sourceY ?? sourceY;
  let tx = ends?.targetX ?? targetX;
  let ty = ends?.targetY ?? targetY;
  let sPos = ends?.sourcePosition ?? sourcePosition;
  let tPos = ends?.targetPosition ?? targetPosition;
  if (anchorDrag?.end === "source" && srcRect) {
    const p = anchorPoint(srcRect, anchorDrag.anchor);
    sx = p.x;
    sy = p.y;
    sPos = p.position;
  } else if (anchorDrag?.end === "target" && tgtRect) {
    const p = anchorPoint(tgtRect, anchorDrag.anchor);
    tx = p.x;
    ty = p.y;
    tPos = p.position;
  }

  // ---- path ----
  const isSelf = !!endRel && endRel.sourceId === endRel.targetId;
  const [midDraft, setMidDraft] = useState<MidOffset | null>(null);
  const mid = midDraft ?? rel?.midOffset ?? null;
  let path = "";
  let labelX = (sx + tx) / 2;
  let labelY = (sy + ty) / 2;
  let axis: Axis = "y";
  let segments: Segment[] = [];
  if (isSelf) {
    path = selfLoopPath(sx, sy, tx, ty);
    const rx = Math.max(sx, tx) + 50;
    const by = Math.max(sy, ty) + 50;
    labelX = rx;
    labelY = (sy + by) / 2;
  } else if (mid) {
    const b = bentPath({ x: sx, y: sy, position: sPos }, { x: tx, y: ty, position: tPos }, mid);
    path = b.path;
    labelX = b.labelX;
    labelY = b.labelY;
    axis = b.axis;
    segments = b.segments;
  } else {
    const [p, lx, ly] = getSmoothStepPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition: sPos,
      targetX: tx,
      targetY: ty,
      targetPosition: tPos,
      borderRadius: 8,
      offset: 36,
    });
    path = p;
    labelX = lx;
    labelY = ly;
    axis = dominantAxis({ x: sx, y: sy }, { x: tx, y: ty });
  }

  // ---- bend drag ----
  const canBend = !readOnly && !isSelf && !!rel;
  const lastBendAt = useRef(0);
  /** True if a bend-drag just ended (swallow the following click). */
  const justBent = () => {
    if (performance.now() - lastBendAt.current > 300) return false;
    lastBendAt.current = 0;
    return true;
  };
  const pickSegment = useCallback(
    (cx: number, cy: number): { part: SegmentPart; orientation: "h" | "v" } => {
      const p = screenToFlowPosition({ x: cx, y: cy });
      return (segments.length ? nearestSegment(segments, p) : null) ?? {
        part: "channel",
        orientation: axis === "y" ? "h" : "v",
      };
    },
    [segments, axis, screenToFlowPosition],
  );
  const [hoverCursor, setHoverCursor] = useState<string | null>(null);
  const onHitMove = useCallback(
    (e: ReactPointerEvent<SVGPathElement>) => {
      if (!canBend) return;
      const c = pickSegment(e.clientX, e.clientY).orientation === "h" ? "ns-resize" : "ew-resize";
      setHoverCursor((prev) => (prev === c ? prev : c));
    },
    [canBend, pickSegment],
  );
  const startBend = useCallback(
    (e: ReactPointerEvent<Element>) => {
      if (!canBend || e.button !== 0) return;
      e.stopPropagation();
      const base: MidOffset = rel?.midOffset ?? { x: 0, y: 0 };
      const ax = axis;
      const part = pickSegment(e.clientX, e.clientY).part;
      const cx = e.clientX;
      const cy = e.clientY;
      const start = screenToFlowPosition({ x: cx, y: cy });
      let moved = false;
      const compute = (ev: PointerEvent) => {
        const p = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
        return dragMidOffset(base, ax, part, p.x - start.x, p.y - start.y);
      };
      const onMove = (ev: PointerEvent) => {
        if (Math.abs(ev.clientX - cx) + Math.abs(ev.clientY - cy) > 3) moved = true;
        if (moved) setMidDraft(compute(ev));
      };
      const onUp = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setMidDraft(null);
        if (!moved) return;
        lastBendAt.current = performance.now();
        const next = compute(ev);
        if (JSON.stringify(next) !== JSON.stringify(base)) updateRelationshipMidOffset(id, next);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [canBend, rel, axis, pickSegment, screenToFlowPosition, updateRelationshipMidOffset, id],
  );
  const resetBend = useCallback(
    (e: ReactMouseEvent) => {
      e.stopPropagation();
      if (rel?.midOffset) updateRelationshipMidOffset(id, null);
    },
    [rel, updateRelationshipMidOffset, id],
  );

  // ---- style ----
  const sides = useMemo(() => (rel ? relationshipSides(rel) : sidesFromType("ONE_TO_MANY_NON_IDENTIFYING")), [rel]);
  const many = sides.childCardinality === "many";
  const identifying = sides.identifying;
  const parentSolid = !sides.parentOptional;
  const childSolid = !sides.childOptional;
  const allSolid = parentSolid && childSolid;
  const allDashed = !parentSolid && !childSolid;
  const active = selected || selectedEdgeId === id;
  const color = active ? COLOR_ACTIVE : COLOR;
  const width = active ? 2.5 : 1.5;
  const showAnchors = active && !isSelf && !!srcRect && !!tgtRect;

  return (
    <>
      <path
        d={path}
        data-testid={`edge-hit-${id}`}
        className={canBend ? "nopan" : undefined}
        fill="none"
        stroke="transparent"
        strokeWidth={12}
        style={{ cursor: canBend ? (hoverCursor ?? "move") : "pointer" }}
        onPointerDown={canBend ? startBend : undefined}
        onPointerMove={canBend ? onHitMove : undefined}
        onPointerLeave={canBend ? () => setHoverCursor(null) : undefined}
        onDoubleClick={canBend ? resetBend : undefined}
      >
        {canBend && (
          <title>
            {t(axis === "y" ? "edge.dragHintY" : "edge.dragHintX") + (rel?.midOffset ? t("edge.dragHintReset") : "")}
          </title>
        )}
      </path>
      {allSolid ? (
        <path
          id={id}
          d={path}
          fill="none"
          stroke={color}
          strokeWidth={width}
          strokeLinecap="butt"
          style={{ pointerEvents: "none" }}
        />
      ) : (
        <>
          <path
            id={id}
            d={path}
            fill="none"
            stroke={color}
            strokeWidth={width}
            strokeDasharray={allDashed ? "4 4" : "6 4"}
            strokeLinecap="butt"
            style={{ pointerEvents: "none" }}
          />
          {parentSolid && (
            <path
              d={path}
              fill="none"
              stroke={color}
              strokeWidth={width}
              pathLength={100}
              strokeDasharray="50 50"
              strokeLinecap="butt"
              style={{ pointerEvents: "none" }}
            />
          )}
          {childSolid && (
            <path
              d={path}
              fill="none"
              stroke={color}
              strokeWidth={width}
              pathLength={100}
              strokeDasharray="0 50 50 0"
              strokeLinecap="butt"
              style={{ pointerEvents: "none" }}
            />
          )}
        </>
      )}
      {many ? (
        <ManyMarker x={tx} y={ty} pos={tPos} isIdentifying={identifying} color={color} />
      ) : (
        <OneMarker x={tx} y={ty} pos={tPos} isIdentifying={identifying} color={color} />
      )}
      {active && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan"
            data-testid="edge-edit-icon"
            title={t(canBend ? "edge.editOrBend" : "edge.edit")}
            onClick={(e) => {
              e.stopPropagation();
              if (!(e.detail > 1 || justBent())) openRelationshipEditor(id);
            }}
            onPointerDown={canBend ? startBend : undefined}
            onDoubleClick={canBend ? resetBend : undefined}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              width: 22,
              height: 22,
              borderRadius: "50%",
              background: COLOR_ACTIVE,
              color: "var(--erd-on-primary)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              pointerEvents: "all",
              zIndex: 20,
              fontSize: 12,
              boxShadow: "0 1px 4px rgba(0,0,0,0.4)",
            }}
          >
            ✎
          </div>
          {showAnchors &&
            [
              { end: "source" as const, x: sx, y: sy },
              { end: "target" as const, x: tx, y: ty },
            ].map((a) => (
              <div
                key={a.end}
                className="nodrag nopan edge-anchor-handle"
                data-testid={`edge-anchor-${a.end}`}
                data-end={a.end}
                title={t("edge.anchorHint")}
                onPointerDown={startAnchorDrag(a.end)}
                onDoubleClick={resetAnchor(a.end)}
                style={{
                  position: "absolute",
                  transform: `translate(-50%, -50%) translate(${a.x}px, ${a.y}px)`,
                  width: 12,
                  height: 12,
                  borderRadius: "50%",
                  background: anchorDrag?.end === a.end ? COLOR_ACTIVE : "#fff",
                  border: `2px solid ${COLOR_ACTIVE}`,
                  cursor: "grab",
                  pointerEvents: "all",
                  zIndex: 10,
                }}
              />
            ))}
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const RelationshipEdge = memo(RelationshipEdgeImpl);
