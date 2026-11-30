// Record-level diff / patch of documents, shared by the editor (undo, rebase) and the server (op `patch`).
// Pure and dependency-free so Node can load it directly.
//
// A document is seen as four keyed collections: entities (`e`), relationships (`r`), memos (`m`) and node
// positions (`p`). A patch entry replaces one record: `from` is the value it is expected to have (null = absent),
// `to` the new value (null = remove). Applied without `force`, an entry whose record no longer equals `from`
// is skipped, so an undo or a stale edit never overwrites someone else's newer change to that record.
import type { Doc } from "./types";

export type RecordKind = "e" | "r" | "m" | "p";

export interface PatchEntry {
  k: RecordKind;
  id: string;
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

function diffArray(k: RecordKind, a: readonly Keyed[], b: readonly Keyed[], out: PatchEntry[]) {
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

/** Records that differ between `a` and `b` (unchanged object references are skipped cheaply). */
export function diffDocs(a: Doc, b: Doc): PatchEntry[] {
  const out: PatchEntry[] = [];
  diffArray("e", a.entities, b.entities, out);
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

/** Current value of a record (null if absent). */
export function recordOf(doc: Doc, k: RecordKind, id: string): unknown {
  if (k === "p") return doc.nodePositions[id] ?? null;
  return (doc[ARRAYS[k]] as Keyed[]).find((x) => x.id === id) ?? null;
}

export interface PatchResult {
  doc: Doc;
  applied: PatchEntry[];
  skipped: PatchEntry[];
}

/** Apply entries in order. Without `force`, entries whose record ≠ `from` are skipped (conflict). */
export function applyPatch(doc: Doc, entries: readonly PatchEntry[], force = false): PatchResult {
  let d = doc;
  const applied: PatchEntry[] = [];
  const skipped: PatchEntry[] = [];
  for (const e of entries) {
    const cur = recordOf(d, e.k, e.id);
    if (!force && !sameValue(cur, e.from)) {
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
  return [...entries].reverse().map((e) => ({ k: e.k, id: e.id, from: e.to, to: e.from, at: e.at }));
}

/**
 * Fold `next` into an accumulated change set: a record keeps its earliest `from` and takes the latest `to`;
 * records that end up unchanged are dropped.
 */
export function mergeChanges(acc: readonly PatchEntry[], next: readonly PatchEntry[]): PatchEntry[] {
  const map = new Map(acc.map((e) => [`${e.k}:${e.id}`, { ...e }]));
  for (const e of next) {
    const key = `${e.k}:${e.id}`;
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
