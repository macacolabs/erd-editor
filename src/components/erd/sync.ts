// Record-level diff / patch of documents, shared by the editor (undo, rebase) and the server (op `patch`).
// Pure and dependency-free so Node can load it directly.
//
// A document is seen as keyed records:
//   `e`  a whole entity (added / removed)          `ef` an entity's own fields (everything but `columns`)
//   `c`  one column of an entity (`parent` = entity id)   `co` the column order of an entity (array of ids)
//   `r`  relationship   `m` memo   `p` node position
// A patch entry replaces one record: `from` is the value it is expected to have (null = absent), `to` the new
// value (null = remove). Applied without `force`, an entry whose record no longer equals `from` is skipped, so an
// undo or a stale edit never overwrites someone else's newer change to that record. Because columns are their own
// records, undoing a change to one column works even when someone else edited another column of the same entity.
import type { Column, Doc, Entity } from "./types";

export type RecordKind = "e" | "ef" | "c" | "co" | "r" | "m" | "p";

export interface PatchEntry {
  k: RecordKind;
  id: string;
  /** owning entity, for `c` */
  parent?: string;
  from: unknown;
  to: unknown;
  /** index to insert at when the record is (re)created in an array collection */
  at?: number;
}

/** JSON with sorted keys and `undefined` dropped, so equal content compares equal after a JSON round trip. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : stableStringify(x))).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null) ?? "null";
}

export const sameValue = (a: unknown, b: unknown) => a === b || stableStringify(a ?? null) === stableStringify(b ?? null);

/** Comparable form of a whole document; positions of deleted entities don't count. */
export function docKey(d: Doc): string {
  const positions = Object.fromEntries(d.entities.map((e) => [e.id, d.nodePositions[e.id]]));
  return stableStringify({ e: d.entities, r: d.relationships, m: d.memos, p: positions });
}

type Keyed = { id: string };
const ARRAYS = { e: "entities", r: "relationships", m: "memos" } as const;

/** An entity without its columns. */
const fieldsOf = (e: Entity) => {
  const { columns: _c, ...rest } = e;
  void _c;
  return rest;
};
const orderOf = (cols: readonly Column[]) => cols.map((c) => c.id);

function diffArray(k: "r" | "m", a: readonly Keyed[], b: readonly Keyed[], out: PatchEntry[]) {
  if (a === b) return;
  const ai = new Map(a.map((x, i) => [x.id, i]));
  const bi = new Map(b.map((x, i) => [x.id, i]));
  for (const [id, i] of ai) {
    const j = bi.get(id);
    if (j === undefined) out.push({ k, id, from: a[i], to: null, at: i });
    else if (a[i] !== b[j] && !sameValue(a[i], b[j])) out.push({ k, id, from: a[i], to: b[j], at: j });
  }
  for (const [id, j] of bi) if (!ai.has(id)) out.push({ k, id, from: null, to: b[j], at: j });
}

function diffEntity(x: Entity, y: Entity, out: PatchEntry[]) {
  if (x === y) return;
  const fx = fieldsOf(x);
  const fy = fieldsOf(y);
  if (!sameValue(fx, fy)) out.push({ k: "ef", id: x.id, from: fx, to: fy });
  if (x.columns === y.columns) return;
  const xi = new Map(x.columns.map((c, i) => [c.id, i]));
  const yi = new Map(y.columns.map((c, i) => [c.id, i]));
  for (const [id, i] of xi) {
    const j = yi.get(id);
    if (j === undefined) out.push({ k: "c", parent: x.id, id, from: x.columns[i], to: null, at: i });
    else if (x.columns[i] !== y.columns[j] && !sameValue(x.columns[i], y.columns[j]))
      out.push({ k: "c", parent: x.id, id, from: x.columns[i], to: y.columns[j], at: j });
  }
  for (const [id, j] of yi) if (!xi.has(id)) out.push({ k: "c", parent: x.id, id, from: null, to: y.columns[j], at: j });
  // relative order of the columns both sides have
  const common = (cols: readonly Column[], other: Map<string, number>) => orderOf(cols).filter((id) => other.has(id));
  const ox = common(x.columns, yi);
  const oy = common(y.columns, xi);
  if (ox.join("\u0000") !== oy.join("\u0000")) out.push({ k: "co", id: x.id, from: ox, to: oy });
}

/** Records that differ between `a` and `b` (unchanged object references are skipped cheaply). */
export function diffDocs(a: Doc, b: Doc): PatchEntry[] {
  const out: PatchEntry[] = [];
  if (a.entities !== b.entities) {
    const ai = new Map(a.entities.map((x, i) => [x.id, i]));
    const bi = new Map(b.entities.map((x, i) => [x.id, i]));
    for (const [id, i] of ai) {
      const j = bi.get(id);
      if (j === undefined) out.push({ k: "e", id, from: a.entities[i], to: null, at: i });
      else diffEntity(a.entities[i], b.entities[j], out);
    }
    for (const [id, j] of bi) if (!ai.has(id)) out.push({ k: "e", id, from: null, to: b.entities[j], at: j });
  }
  diffArray("r", a.relationships, b.relationships, out);
  diffArray("m", a.memos, b.memos, out);
  if (a.nodePositions !== b.nodePositions) {
    const ids = new Set([...Object.keys(a.nodePositions), ...Object.keys(b.nodePositions)]);
    for (const id of ids) {
      const x = a.nodePositions[id] ?? null;
      const y = b.nodePositions[id] ?? null;
      if (x !== y && !sameValue(x, y)) out.push({ k: "p", id, from: x, to: y });
    }
  }
  return out;
}

/** Current value of a record (null if absent). `undefined` = the record cannot exist (its entity is gone). */
export function recordOf(doc: Doc, k: RecordKind, id: string, parent?: string): unknown {
  if (k === "p") return doc.nodePositions[id] ?? null;
  if (k === "ef" || k === "co" || k === "c") {
    const e = doc.entities.find((x) => x.id === (k === "c" ? parent : id));
    if (!e) return undefined;
    if (k === "ef") return fieldsOf(e);
    if (k === "co") return orderOf(e.columns);
    return e.columns.find((c) => c.id === id) ?? null;
  }
  return (doc[ARRAYS[k]] as Keyed[]).find((x) => x.id === id) ?? null;
}

export interface PatchResult {
  doc: Doc;
  applied: PatchEntry[];
  skipped: PatchEntry[];
}

const editEntity = (d: Doc, id: string, fn: (e: Entity) => Entity): Doc => ({
  ...d,
  entities: d.entities.map((e) => (e.id === id ? fn(e) : e)),
});

/** Reorder `cols` so the ids listed in `order` come in that order (others keep their slots). */
function reorder(cols: Column[], order: string[]): Column[] {
  const listed = new Set(order);
  const byId = new Map(cols.map((c) => [c.id, c]));
  const queue = order.filter((id) => byId.has(id));
  return cols.map((c) => (listed.has(c.id) ? (byId.get(queue.shift() as string) as Column) : c));
}

/** Apply entries in order. Without `force`, entries whose record ≠ `from` are skipped (conflict). */
export function applyPatch(doc: Doc, entries: readonly PatchEntry[], force = false): PatchResult {
  let d = doc;
  const applied: PatchEntry[] = [];
  const skipped: PatchEntry[] = [];
  for (const e of entries) {
    let cur = recordOf(d, e.k, e.id, e.parent);
    // column order compares only the columns the entry is about (others may have been added meanwhile)
    if (e.k === "co" && Array.isArray(cur) && Array.isArray(e.from)) {
      const about = new Set(e.from as string[]);
      cur = (cur as string[]).filter((id) => about.has(id));
    }
    // a column / field / order record of an entity that does not exist cannot be applied, even forced
    if (cur === undefined || (!force && !sameValue(cur, e.from))) {
      skipped.push(e);
      continue;
    }
    applied.push(e);
    if (e.k === "p") {
      const next = { ...d.nodePositions };
      if (e.to === null || e.to === undefined) delete next[e.id];
      else next[e.id] = e.to as Doc["nodePositions"][string];
      d = { ...d, nodePositions: next };
      continue;
    }
    if (e.k === "ef") {
      if (e.to) d = editEntity(d, e.id, (x) => ({ ...(e.to as Omit<Entity, "columns">), id: x.id, columns: x.columns }));
      continue;
    }
    if (e.k === "co") {
      if (Array.isArray(e.to)) d = editEntity(d, e.id, (x) => ({ ...x, columns: reorder(x.columns, e.to as string[]) }));
      continue;
    }
    if (e.k === "c") {
      d = editEntity(d, e.parent as string, (x) => {
        const i = x.columns.findIndex((c) => c.id === e.id);
        let cols: Column[];
        if (e.to === null || e.to === undefined) cols = i < 0 ? x.columns : x.columns.filter((_, j) => j !== i);
        else if (i >= 0) cols = x.columns.map((c, j) => (j === i ? (e.to as Column) : c));
        else {
          cols = [...x.columns];
          cols.splice(Math.max(0, Math.min(e.at ?? cols.length, cols.length)), 0, e.to as Column);
        }
        return { ...x, columns: cols };
      });
      continue;
    }
    const field = ARRAYS[e.k];
    const list = d[field] as Keyed[];
    const i = list.findIndex((x) => x.id === e.id);
    let next: Keyed[];
    if (e.to === null || e.to === undefined) next = i < 0 ? list : list.filter((_, j) => j !== i);
    else if (i >= 0) next = list.map((x, j) => (j === i ? (e.to as Keyed) : x));
    else {
      next = [...list];
      next.splice(Math.max(0, Math.min(e.at ?? next.length, next.length)), 0, e.to as Keyed);
    }
    d = { ...d, [field]: next };
  }
  return { doc: d, applied, skipped };
}

/** Patch that undoes `entries` (applied in reverse order). */
export function invertPatch(entries: readonly PatchEntry[]): PatchEntry[] {
  return [...entries].reverse().map((e) => ({ k: e.k, id: e.id, ...(e.parent ? { parent: e.parent } : {}), from: e.to, to: e.from, at: e.at }));
}

const recordKey = (e: PatchEntry) => `${e.k}:${e.parent ?? ""}:${e.id}`;

/**
 * Fold `next` into an accumulated change set: a record keeps its earliest `from` and takes the latest `to`;
 * records that end up unchanged are dropped.
 */
export function mergeChanges(acc: readonly PatchEntry[], next: readonly PatchEntry[]): PatchEntry[] {
  const map = new Map(acc.map((e) => [recordKey(e), { ...e }]));
  for (const e of next) {
    const key = recordKey(e);
    const prev = map.get(key);
    if (prev) {
      prev.to = e.to;
      if (e.to !== null) prev.at = e.at;
    } else map.set(key, { ...e });
  }
  return [...map.values()].filter((e) => !sameValue(e.from, e.to));
}

/**
 * Reuse object identities from `prev` for records whose content is unchanged in `next`, so a rebased document
 * does not re-render every node.
 */
export function shareStructure(prev: Doc, next: Doc): Doc {
  const reuse = <T extends Keyed>(a: T[], b: T[]): T[] => {
    if (a === b) return a;
    const byId = new Map(a.map((x) => [x.id, x]));
    let same = a.length === b.length;
    const out = b.map((x, i) => {
      const old = byId.get(x.id);
      const v = old && (old === x || sameValue(old, x)) ? old : x;
      if (v !== a[i]) same = false;
      return v;
    });
    return same ? a : out;
  };
  const positions = sameValue(prev.nodePositions, next.nodePositions) ? prev.nodePositions : next.nodePositions;
  return {
    entities: reuse(prev.entities, next.entities),
    relationships: reuse(prev.relationships, next.relationships),
    memos: reuse(prev.memos, next.memos),
    nodePositions: positions,
  };
}
