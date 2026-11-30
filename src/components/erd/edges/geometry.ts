// Relationship-edge geometry. Pure functions, flow-space coordinates.
import { Position } from "@xyflow/react";
import type { Anchor, AnchorSide, MidOffset, Relationship } from "../types";

/** Max spacing between parallel edges on one side. */
const FAN_SPACING = 28;
/** Min distance of an edge endpoint from a node corner. */
const CORNER_MARGIN = 12;
/** Length of the straight stub leaving a node before bending. */
const STUB = 24;

export interface NodeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type NodeRects = Record<string, NodeRect>;

export interface XYP {
  x: number;
  y: number;
}

export interface Endpoint extends XYP {
  position: Position;
}

export type Axis = "x" | "y";
export type SegmentPart = "sourceLeg" | "channel" | "targetLeg";

export interface Segment {
  part: SegmentPart;
  orientation: "h" | "v";
  a: XYP;
  b: XYP;
}

function center(r: NodeRect): XYP {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function clamp(v: number, min: number, max: number) {
  return Math.min(Math.max(v, min), max);
}

const SIDE_POSITION: Record<AnchorSide, Position> = {
  top: Position.Top,
  bottom: Position.Bottom,
  left: Position.Left,
  right: Position.Right,
};

/** Point on a node border for a stored anchor. */
export function anchorPoint(r: NodeRect, a: Anchor): Endpoint {
  const o = clamp(a.offset, 0, 1);
  const position = SIDE_POSITION[a.side];
  switch (a.side) {
    case "left":
      return { x: r.x, y: r.y + r.h * o, position };
    case "right":
      return { x: r.x + r.w, y: r.y + r.h * o, position };
    case "top":
      return { x: r.x + r.w * o, y: r.y, position };
    case "bottom":
      return { x: r.x + r.w * o, y: r.y + r.h, position };
  }
}

/** Nearest border anchor for a flow-space point. */
export function anchorFromPoint(r: NodeRect, p: XYP): Anchor {
  const dl = Math.abs(p.x - r.x);
  const dr = Math.abs(p.x - (r.x + r.w));
  const dt = Math.abs(p.y - r.y);
  const db = Math.abs(p.y - (r.y + r.h));
  const min = Math.min(dl, dr, dt, db);
  let side: AnchorSide;
  let offset: number;
  if (min === dl) {
    side = "left";
    offset = r.h ? (p.y - r.y) / r.h : 0.5;
  } else if (min === dr) {
    side = "right";
    offset = r.h ? (p.y - r.y) / r.h : 0.5;
  } else if (min === dt) {
    side = "top";
    offset = r.w ? (p.x - r.x) / r.w : 0.5;
  } else {
    side = "bottom";
    offset = r.w ? (p.x - r.x) / r.w : 0.5;
  }
  const len = side === "left" || side === "right" ? r.h : r.w;
  const m = len > 0 ? CORNER_MARGIN / len : 0;
  return { side, offset: clamp(offset, m, 1 - m) };
}

function hasAnchorAt(rel: Relationship, nodeId: string) {
  return (nodeId === rel.sourceId && !!rel.sourceAnchor) || (nodeId === rel.targetId && !!rel.targetAnchor);
}

function facingSide(a: NodeRect, b: NodeRect): Position {
  const ca = center(a);
  const cb = center(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? Position.Right : Position.Left) : dy > 0 ? Position.Bottom : Position.Top;
}

/** Spread edges that leave the same side of a node. */
function fannedPoint(nodeId: string, side: Position, relId: string, rels: Relationship[], rects: NodeRects): XYP {
  const r = rects[nodeId];
  const vertical = side === Position.Left || side === Position.Right;
  const same = rels.filter((rel) => {
    const other = rel.sourceId === nodeId ? rel.targetId : rel.targetId === nodeId ? rel.sourceId : null;
    if (!other || hasAnchorAt(rel, nodeId)) return false;
    const or = rects[other];
    return !!or && facingSide(r, or) === side;
  });
  same.sort((a, b) => {
    const ca = center(rects[a.sourceId === nodeId ? a.targetId : a.sourceId]);
    const cb = center(rects[b.sourceId === nodeId ? b.targetId : b.sourceId]);
    return (vertical ? ca.y : ca.x) - (vertical ? cb.y : cb.x) || a.id.localeCompare(b.id);
  });
  const n = same.length;
  const idx = Math.max(
    0,
    same.findIndex((x) => x.id === relId),
  );
  const len = vertical ? r.h : r.w;
  const step = n > 1 ? Math.min(FAN_SPACING, (len - CORNER_MARGIN * 2) / (n - 1)) : 0;
  const off = clamp(len / 2 + (idx - (n - 1) / 2) * step, CORNER_MARGIN, len - CORNER_MARGIN);
  switch (side) {
    case Position.Left:
      return { x: r.x, y: r.y + off };
    case Position.Right:
      return { x: r.x + r.w, y: r.y + off };
    case Position.Top:
      return { x: r.x + off, y: r.y };
    case Position.Bottom:
      return { x: r.x + off, y: r.y + r.h };
  }
}

export interface EdgeEnds {
  sourceX: number;
  sourceY: number;
  sourcePosition: Position;
  targetX: number;
  targetY: number;
  targetPosition: Position;
}

/** Endpoints for a relationship, honoring anchors and fan-out. */
export function computeEdgeEnds(relId: string, rels: Relationship[], rects: NodeRects): EdgeEnds | null {
  const rel = rels.find((r) => r.id === relId);
  if (!rel) return null;
  const s = rects[rel.sourceId];
  const t = rects[rel.targetId];
  if (!s || !t) return null;
  if (rel.sourceId === rel.targetId)
    return {
      sourceX: s.x + s.w,
      sourceY: s.y + s.h * 0.33,
      sourcePosition: Position.Right,
      targetX: s.x + s.w * 0.67,
      targetY: s.y + s.h,
      targetPosition: Position.Bottom,
    };
  const se: Endpoint = rel.sourceAnchor
    ? anchorPoint(s, rel.sourceAnchor)
    : (() => {
        const side = facingSide(s, t);
        const p = fannedPoint(rel.sourceId, side, relId, rels, rects);
        return { x: p.x, y: p.y, position: side };
      })();
  const te: Endpoint = rel.targetAnchor
    ? anchorPoint(t, rel.targetAnchor)
    : (() => {
        const side = facingSide(t, s);
        const p = fannedPoint(rel.targetId, side, relId, rels, rects);
        return { x: p.x, y: p.y, position: side };
      })();
  return {
    sourceX: se.x,
    sourceY: se.y,
    sourcePosition: se.position,
    targetX: te.x,
    targetY: te.y,
    targetPosition: te.position,
  };
}

const DIR: Record<Position, [number, number]> = {
  [Position.Left]: [-1, 0],
  [Position.Right]: [1, 0],
  [Position.Top]: [0, -1],
  [Position.Bottom]: [0, 1],
};

function legOf(m: MidOffset, axis: Axis, end: "source" | "target") {
  const dflt = axis === "y" ? m.x : m.y;
  return (end === "source" ? m.sourceLeg : m.targetLeg) ?? dflt;
}

/** Apply a drag delta to one part of the bend. */
export function dragMidOffset(m: MidOffset, axis: Axis, part: SegmentPart, dx: number, dy: number): MidOffset {
  const n: MidOffset = { ...m };
  if (part === "channel") {
    if (axis === "y") n.y = m.y + dy;
    else n.x = m.x + dx;
    return n;
  }
  const d = axis === "y" ? dx : dy;
  const end = part === "sourceLeg" ? "source" : "target";
  const v = legOf(m, axis, end) + d;
  if (end === "source") n.sourceLeg = v;
  else n.targetLeg = v;
  return n;
}

/** Nearest segment to a flow-space point. */
export function nearestSegment(segs: Segment[], p: XYP): Segment | null {
  let best: Segment | null = null;
  let bestD = Infinity;
  for (const s of segs) {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? clamp(((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2, 0, 1) : 0;
    const d = Math.hypot(p.x - (s.a.x + dx * t), p.y - (s.a.y + dy * t));
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

export function dominantAxis(a: XYP, b: XYP): Axis {
  return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? "y" : "x";
}

/** Drop duplicate and collinear points. */
function simplify(pts: XYP[]): XYP[] {
  const dedup: XYP[] = [];
  for (const p of pts) {
    const last = dedup[dedup.length - 1];
    if (!(last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01)) dedup.push(p);
  }
  const out: XYP[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const prev = out[out.length - 1];
    const cur = dedup[i];
    const next = dedup[i + 1];
    if (prev && next) {
      const cross = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
      if (Math.abs(cross) < 0.01) continue;
    }
    out.push(cur);
  }
  return out;
}

/** Polyline → SVG path with rounded corners. */
function roundedPath(pts: XYP[], radius: number) {
  if (pts.length < 2) return "";
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1];
    const c = pts[i];
    const n = pts[i + 1];
    const l1 = Math.hypot(c.x - p.x, c.y - p.y);
    const l2 = Math.hypot(n.x - c.x, n.y - c.y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    if (r < 0.5) {
      d += ` L ${c.x} ${c.y}`;
      continue;
    }
    d += ` L ${c.x + ((p.x - c.x) / l1) * r} ${c.y + ((p.y - c.y) / l1) * r}`;
    d += ` Q ${c.x} ${c.y} ${c.x + ((n.x - c.x) / l2) * r} ${c.y + ((n.y - c.y) / l2) * r}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

export interface BentPath {
  path: string;
  labelX: number;
  labelY: number;
  axis: Axis;
  segments: Segment[];
}

/** Orthogonal path with a user-adjusted channel / legs. */
export function bentPath(s: Endpoint, t: Endpoint, m: MidOffset, radius = 8): BentPath {
  const axis = dominantAxis(s, t);
  const [sdx, sdy] = DIR[s.position] ?? [1, 0];
  const [tdx, tdy] = DIR[t.position] ?? [-1, 0];
  const ss = { x: s.x + sdx * STUB, y: s.y + sdy * STUB };
  const ts = { x: t.x + tdx * STUB, y: t.y + tdy * STUB };
  const baseY = sdy > 0 && tdy > 0 ? Math.max(ss.y, ts.y) : sdy < 0 && tdy < 0 ? Math.min(ss.y, ts.y) : (s.y + t.y) / 2;
  const chX =
    (sdx > 0 && tdx > 0 ? Math.max(ss.x, ts.x) : sdx < 0 && tdx < 0 ? Math.min(ss.x, ts.x) : (s.x + t.x) / 2) + m.x;
  const chY = baseY + m.y;
  const keepOut = (v: number, edge: number, dir: number) =>
    dir > 0 ? Math.max(edge + 8, v) : dir < 0 ? Math.min(edge - 8, v) : v;
  const sl = legOf(m, axis, "source");
  const tl = legOf(m, axis, "target");
  const sx = keepOut(ss.x + sl, s.x, sdx);
  const tx = keepOut(ts.x + tl, t.x, tdx);
  const sy = keepOut(ss.y + sl, s.y, sdy);
  const ty = keepOut(ts.y + tl, t.y, tdy);
  const pts: XYP[] =
    axis === "y"
      ? [s, ss, { x: sx, y: ss.y }, { x: sx, y: chY }, { x: tx, y: chY }, { x: tx, y: ts.y }, ts, t]
      : [s, ss, { x: ss.x, y: sy }, { x: chX, y: sy }, { x: chX, y: ty }, { x: ts.x, y: ty }, ts, t];
  const segments: Segment[] =
    axis === "y"
      ? [
          { part: "sourceLeg", orientation: "v", a: { x: sx, y: ss.y }, b: { x: sx, y: chY } },
          { part: "channel", orientation: "h", a: { x: sx, y: chY }, b: { x: tx, y: chY } },
          { part: "targetLeg", orientation: "v", a: { x: tx, y: chY }, b: { x: tx, y: ts.y } },
        ]
      : [
          { part: "sourceLeg", orientation: "h", a: { x: ss.x, y: sy }, b: { x: chX, y: sy } },
          { part: "channel", orientation: "v", a: { x: chX, y: sy }, b: { x: chX, y: ty } },
          { part: "targetLeg", orientation: "h", a: { x: chX, y: ty }, b: { x: ts.x, y: ty } },
        ];
  return {
    path: roundedPath(simplify(pts), radius),
    labelX: axis === "y" ? (sx + tx) / 2 : chX,
    labelY: axis === "y" ? chY : (sy + ty) / 2,
    axis,
    segments,
  };
}

/** Self-referencing loop path. */
export function selfLoopPath(sx: number, sy: number, tx: number, ty: number) {
  const rx = Math.max(sx, tx) + 50;
  const by = Math.max(sy, ty) + 50;
  return [
    `M ${sx} ${sy}`,
    `L ${rx - 8} ${sy}`,
    `Q ${rx} ${sy} ${rx} ${sy + 8}`,
    `L ${rx} ${by - 8}`,
    `Q ${rx} ${by} ${rx - 8} ${by}`,
    `L ${tx + 8} ${by}`,
    `Q ${tx} ${by} ${tx} ${by - 8}`,
    `L ${tx} ${ty}`,
  ].join(" ");
}
