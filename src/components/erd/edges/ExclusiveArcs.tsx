"use client";
// Barker exclusive arc: a bar across mutually exclusive lines near their common child, with a dot on each line.
import { memo, useMemo } from "react";
import { Position, ViewportPortal } from "@xyflow/react";
import { useErdStore } from "../store";
import { computeEdgeEnds, type XYP } from "./geometry";
import { useEdgeGeometry } from "./use-edge-geometry";

const COLOR = "var(--erd-outline)";
const COLOR_ACTIVE = "var(--erd-primary)";
/** Distance from the child end; must stay on the first straight leg (geometry STUB = 24). */
const ARC_DIST = 22;
const OVERHANG = 9;
const LABEL = "Exclusive";

const DIR: Record<Position, [number, number]> = {
  [Position.Left]: [-1, 0],
  [Position.Right]: [1, 0],
  [Position.Top]: [0, -1],
  [Position.Bottom]: [0, 1],
};

interface Arc {
  id: string;
  points: XYP[];
  /** direction the lines leave the child entity (arc label goes further out this way) */
  out: [number, number];
  active: boolean;
}

function ExclusiveArcsImpl() {
  const { rects, endpointRels } = useEdgeGeometry();
  const selectedEdgeId = useErdStore((s) => s.selectedEdgeId);

  const arcs = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const r of endpointRels)
      if (r.exclusiveArcId) groups.set(r.exclusiveArcId, [...(groups.get(r.exclusiveArcId) ?? []), r.id]);
    const out: Arc[] = [];
    for (const [arcId, ids] of groups) {
      if (ids.length < 2) continue;
      const ends = ids.map((id) => computeEdgeEnds(id, endpointRels, rects)).filter((e) => e !== null);
      if (ends.length < 2) continue;
      const dir = DIR[ends[0].targetPosition] ?? [-1, 0];
      const points = ends.map((e) => {
        const [dx, dy] = DIR[e.targetPosition] ?? dir;
        return { x: e.targetX + dx * ARC_DIST, y: e.targetY + dy * ARC_DIST };
      });
      // order along the side the lines leave from
      points.sort((a, b) => (dir[0] !== 0 ? a.y - b.y : a.x - b.x));
      out.push({ id: arcId, points, out: dir, active: !!selectedEdgeId && ids.includes(selectedEdgeId) });
    }
    return out;
  }, [endpointRels, rects, selectedEdgeId]);

  if (arcs.length === 0) return null;
  return (
    <ViewportPortal>
      <svg
        style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, overflow: "visible", pointerEvents: "none" }}
        data-testid="exclusive-arcs"
      >
        {arcs.map((a) => (
          <ArcShape key={a.id} arc={a} />
        ))}
      </svg>
    </ViewportPortal>
  );
}

function ArcShape({ arc }: { arc: Arc }) {
  const { points, out, active } = arc;
  const color = active ? COLOR_ACTIVE : COLOR;
  const first = points[0];
  const last = points[points.length - 1];
  const len = Math.hypot(last.x - first.x, last.y - first.y) || 1;
  const ux = (last.x - first.x) / len;
  const uy = (last.y - first.y) / len;
  const start = { x: first.x - ux * OVERHANG, y: first.y - uy * OVERHANG };
  const end = { x: last.x + ux * OVERHANG, y: last.y + uy * OVERHANG };
  const d = [start, ...points, end].map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  // label just outside the bar, centred; vertical bars read top-to-bottom like the reference notation
  const vertical = Math.abs(uy) > Math.abs(ux);
  const mx = (start.x + end.x) / 2 + out[0] * 10;
  const my = (start.y + end.y) / 2 + out[1] * 10 - (vertical ? 0 : 2);
  return (
    <g data-testid="exclusive-arc">
      <path d={d} fill="none" stroke={color} strokeWidth={active ? 2 : 1.5} />
      {points.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={4} fill="var(--color-surface, #fff)" stroke={color} strokeWidth={1.5} />
      ))}
      <text
        x={mx}
        y={my}
        fill={color}
        fontSize={9.5}
        fontFamily="Inter, sans-serif"
        stroke="var(--color-background, #fff)"
        strokeWidth={3}
        paintOrder="stroke"
        textAnchor="middle"
        dominantBaseline={vertical ? "middle" : "auto"}
        transform={vertical ? `rotate(90 ${mx} ${my})` : undefined}
      >
        {LABEL}
      </text>
    </g>
  );
}

export const ExclusiveArcs = memo(ExclusiveArcsImpl);
