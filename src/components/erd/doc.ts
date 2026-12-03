// Pure document operations.
import type {
  Anchor,
  Column,
  DiagramFile,
  Doc,
  Entity,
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
import { estimateNodeSize } from "./node-size.ts";

export const COLUMN_TYPES = [
  "VARCHAR",
  "INT",
  "BIGINT",
  "BOOLEAN",
  "TEXT",
  "DATE",
  "DATETIME",
  "TIMESTAMP",
  "TIME",
  "DECIMAL",
  "FLOAT",
  "DOUBLE",
  "CHAR",
  "SMALLINT",
  "TINYINT",
  "UUID",
  "JSON",
  "BLOB",
] as const;

export const MEMO_COLORS = ["#fef08a", "#bbf7d0", "#bae6fd", "#fecaca", "#e9d5ff", "#fed7aa"];

export const ENTITY_COLORS = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#f59e0b",
  "#10b981",
  "#06b6d4",
  "#f97316",
  "#84cc16",
  "#6366f1",
  "#14b8a6",
  "#e11d48",
  "#a855f7",
];

const IDENTIFYING_TYPES: RelationshipType[] = [
  "ONE_TO_MANY_IDENTIFYING",
  "ONE_TO_MANY_IDENTIFYING_SOLID",
  "ONE_TO_ONE_IDENTIFYING",
  "ONE_TO_ONE_IDENTIFYING_SOLID",
];

export const genId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export function sidesFromType(type: RelationshipType): RelationshipSides {
  return {
    childCardinality: type.startsWith("ONE_TO_MANY") ? "many" : "one",
    identifying: IDENTIFYING_TYPES.includes(type),
    parentOptional: !type.endsWith("_IDENTIFYING_SOLID"),
    childOptional: type.endsWith("_OPTIONAL"),
  };
}

export function relationshipSides(rel: Relationship): RelationshipSides {
  const d = sidesFromType(rel.type);
  return {
    parentOptional: rel.parentOptional ?? d.parentOptional,
    childOptional: rel.childOptional ?? d.childOptional,
    childCardinality: rel.childCardinality ?? d.childCardinality,
    identifying: rel.identifying ?? d.identifying,
  };
}

export function typeFromSides(s: RelationshipSides): RelationshipType {
  const card = s.childCardinality === "many" ? "ONE_TO_MANY" : "ONE_TO_ONE";
  const kind = s.childOptional
    ? "OPTIONAL"
    : s.identifying
      ? s.parentOptional
        ? "IDENTIFYING"
        : "IDENTIFYING_SOLID"
      : "NON_IDENTIFYING";
  return `${card}_${kind}` as RelationshipType;
}

function fkFlagsFromSides(s: RelationshipSides) {
  return { isPK: s.identifying, isNN: !s.childOptional };
}

function withSides(rel: Relationship, patch: Partial<RelationshipSides>): Relationship {
  const s = { ...relationshipSides(rel), ...patch };
  if (s.childOptional) s.identifying = false;
  return {
    ...rel,
    parentOptional: s.parentOptional,
    childOptional: s.childOptional,
    childCardinality: s.childCardinality,
    identifying: s.identifying,
    type: typeFromSides(s),
  };
}

export function isIdentifyingType(t: RelationshipType) {
  return IDENTIFYING_TYPES.includes(t);
}

const EMPTY_COLUMN = {
  logicalName: "",
  type: "",
  size: "",
  isPK: false,
  isFK: false,
  isNN: false,
  isUnique: false,
};

function buildFkColumns(
  parent: Entity,
  parentId: string,
  flags: { isPK: boolean; isNN: boolean },
  prefix = "",
  ids?: string[],
  relationshipId?: string,
): Column[] {
  return parent.columns
    .filter((c) => c.isPK)
    .map((c, i) => ({
      id: ids?.[i] ?? genId(),
      name: prefix + c.name,
      logicalName: c.logicalName ?? "",
      type: c.type,
      size: c.size,
      isPK: flags.isPK,
      isFK: true,
      isNN: flags.isNN,
      isUnique: false,
      refEntityId: parentId,
      refColumnId: c.id,
      ...(relationshipId ? { fkRelationshipId: relationshipId } : {}),
    }));
}

/**
 * Put a new FK constraint's columns into a child column list.
 * - a plain (non-FK) column with the same name becomes the FK column (keeps its id and position);
 * - the child's own key column is only taken over when that leaves a sensible key (see `canTakeKey`);
 * - a name already used by another column gets the parent name in front (`users_id`, then `users_id_2` …),
 *   so two FKs to the same table (created_by / approved_by) stay separate constraints.
 */
function placeFkColumns(cols: Column[], fks: Column[], parentName: string, many: boolean): Column[] {
  const out = [...cols];
  // A key column may become the FK only in an identifying relationship. With many children per parent the key
  // also needs a column besides this FK (order_menu: order_code + menu_code), or each parent gets one child.
  const names = new Set(fks.map((c) => c.name));
  const canTakeKey =
    fks.every((c) => c.isPK) &&
    (!many || cols.some((c) => c.isPK && !names.has(c.name) && !(c.isFK && c.fkRelationshipId === fks[0]?.fkRelationshipId)));
  const taken = new Set(out.map((c) => c.name));
  for (const fk of fks) {
    const i = out.findIndex((c) => c.name === fk.name && !c.isFK && (!c.isPK || canTakeKey));
    if (i >= 0) {
      out[i] = { ...fk, id: out[i].id, logicalName: out[i].logicalName || fk.logicalName };
      continue;
    }
    let name = fk.name;
    if (taken.has(name)) {
      const base = `${parentName}_${fk.name}`;
      name = base;
      for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    }
    taken.add(name);
    out.push({ ...fk, name });
  }
  return out;
}

/**
 * Relationships that feed the same FK columns: lines from different subtypes of one supertype into the same
 * child (an exclusive arc over subtypes). Every other pair of relationships has its own FK constraint.
 */
export function sharesFk(a: Relationship, b: Relationship): boolean {
  return (
    a.id !== b.id &&
    a.sourceId === b.sourceId &&
    a.targetId === b.targetId &&
    (a.targetSubtypeId ?? "") === (b.targetSubtypeId ?? "") &&
    !!a.sourceSubtypeId &&
    !!b.sourceSubtypeId
  );
}

/** Is `c` one of the FK columns of `rel`? Untagged (older) FK columns belong to every relationship from that parent. */
export function isFkColumnOf(c: Column, rel: Relationship, rels: Relationship[]): boolean {
  if (!c.isFK || c.refEntityId !== rel.sourceId) return false;
  if (!c.fkRelationshipId) return true;
  if (c.fkRelationshipId === rel.id) return true;
  const owner = rels.find((r) => r.id === c.fkRelationshipId);
  return !!owner && sharesFk(owner, rel);
}

// ---- subtype-aware column access ----

/** Apply `fn` to every subtype of an entity. */
function mapSubtypes(e: Entity, fn: (s: Subtype) => Subtype): Entity {
  if (!e.subtypeGroups?.length) return e;
  return { ...e, subtypeGroups: e.subtypeGroups.map((g) => ({ ...g, subtypes: g.subtypes.map(fn) })) };
}

export function findSubtype(e: Entity, subtypeId: string | undefined): Subtype | undefined {
  if (!subtypeId) return undefined;
  for (const g of e.subtypeGroups ?? []) {
    const s = g.subtypes.find((x) => x.id === subtypeId);
    if (s) return s;
  }
  return undefined;
}

/** All subtype ids nested in an entity. */
export function subtypeIdsOf(e: Entity): string[] {
  return (e.subtypeGroups ?? []).flatMap((g) => g.subtypes.map((s) => s.id));
}

/** Edit the columns that receive a relationship's FKs: the target subtype's, or the entity's own. */
function editChildColumns(e: Entity, subtypeId: string | undefined, fn: (cols: Column[]) => Column[]): Entity {
  if (!subtypeId) return { ...e, columns: fn(e.columns) };
  return mapSubtypes(e, (s) => (s.id === subtypeId ? { ...s, columns: fn(s.columns) } : s));
}

/** Drop FK columns that point at `refEntityId`, in the entity and all of its subtypes. */
function dropFksTo(e: Entity, refEntityId: string): Entity {
  const keep = (cols: Column[]) => cols.filter((c) => !(c.isFK && c.refEntityId === refEntityId));
  const own = keep(e.columns);
  const next = own.length === e.columns.length ? e : pruneColumnRefs({ ...e, columns: own });
  return mapSubtypes(next, (s) => {
    const cols = keep(s.columns);
    return cols.length === s.columns.length ? s : { ...s, columns: cols };
  });
}

/** Next free cell of a 4-column grid, keeping `ENTITY_GAP` to every box (cells are wider than a new box, so it can grow). */
const ENTITY_GAP = 60;
function nextEntityPosition(doc: Doc, entity: Entity): Position {
  const pos = doc.entities.map((e) => doc.nodePositions[e.id]).filter((p): p is Position => !!p);
  const minX = pos.length ? Math.min(...pos.map((p) => p.x)) : 80;
  const minY = pos.length ? Math.min(...pos.map((p) => p.y)) : 80;
  const size = estimateNodeSize(entity);
  const boxes = doc.entities.flatMap((e) => {
    const p = doc.nodePositions[e.id];
    return p ? [{ ...p, ...estimateNodeSize(e) }] : [];
  });
  const free = (p: Position) =>
    boxes.every(
      (b) =>
        p.x >= b.x + b.width + ENTITY_GAP ||
        b.x >= p.x + size.width + ENTITY_GAP ||
        p.y >= b.y + b.height + ENTITY_GAP ||
        b.y >= p.y + size.height + ENTITY_GAP,
    );
  // every box is finite, so rows further down are free
  for (let n = doc.entities.length; ; n++) {
    const p = { x: minX + (n % 4) * 380, y: minY + Math.floor(n / 4) * 240 };
    if (free(p)) return p;
  }
}

export function defaultIdColumn(id = genId()): Column {
  return { id, name: "id", type: "INT", size: "", isPK: true, isFK: false, isNN: true, isUnique: false };
}

export interface AddEntityOpts {
  id?: string;
  name?: string;
  logicalName?: string;
  description?: string;
  color?: string;
  columns?: Column[];
  withDefaultId?: boolean;
  position?: Position;
}

export function addEntity(doc: Doc, o: AddEntityOpts = {}) {
  const id = o.id ?? genId();
  const n = doc.entities.length + 1;
  const withId = o.withDefaultId ?? true;
  const entity: Entity = {
    id,
    name: o.name ?? `Entity${n}`,
    logicalName: o.logicalName ?? "",
    description: o.description ?? "",
    color: o.color ?? "#3b82f6",
    columns: o.columns ?? (withId ? [defaultIdColumn()] : []),
  };
  const position = o.position ?? nextEntityPosition(doc, entity);
  return {
    doc: { ...doc, entities: [...doc.entities, entity], nodePositions: { ...doc.nodePositions, [id]: position } },
    entityId: id,
  };
}

export function updateEntity(doc: Doc, id: string, patch: Partial<Entity>): Doc {
  return { ...doc, entities: doc.entities.map((e) => (e.id === id ? { ...e, ...patch } : e)) };
}

export function deleteEntity(doc: Doc, id: string): Doc {
  return {
    ...doc,
    entities: doc.entities.filter((e) => e.id !== id).map((e) => dropFksTo(e, id)),
    relationships: normalizeArcs(doc.relationships.filter((r) => r.sourceId !== id && r.targetId !== id)),
  };
}

export function addColumn(doc: Doc, entityId: string, o: Partial<Column> = {}) {
  const col: Column = { ...EMPTY_COLUMN, name: "column", ...o, id: o.id ?? genId() };
  const next = {
    ...doc,
    entities: doc.entities.map((e) => (e.id === entityId ? { ...e, columns: [...e.columns, col] } : e)),
  };
  return { doc: col.isPK ? propagateKeys(next, entityId) : next, columnId: col.id };
}

export function updateColumn(doc: Doc, entityId: string, columnId: string, patch: Partial<Column>): Doc {
  const before = doc.entities.find((e) => e.id === entityId)?.columns.find((c) => c.id === columnId);
  const next = {
    ...doc,
    entities: doc.entities.map((e) =>
      e.id === entityId ? { ...e, columns: e.columns.map((c) => (c.id === columnId ? { ...c, ...patch } : c)) } : e,
    ),
  };
  // a key column changed: children's FK columns follow (type, size, name, added / removed key columns)
  const keyChange = before && (before.isPK || patch.isPK) && ("isPK" in patch || "type" in patch || "size" in patch || "name" in patch);
  if (!keyChange) return next;
  const renames = new Map<string, { from: string; to: string }>();
  if (before && patch.name !== undefined && patch.name !== before.name) renames.set(columnId, { from: before.name, to: patch.name });
  return propagateKeys(next, entityId, renames);
}

/** Deterministic id of the FK column a relationship gets for a parent key column (same on every client). */
export const fkColumnId = (relationshipId: string, parentColumnId: string) => `fk:${relationshipId}:${parentColumnId}`;

/**
 * Make every child FK follow its parent's key: same type / size as the referenced column, renamed along with it
 * when it still carries the parent column's name, removed when the parent column is no longer a key, added for a
 * new key column. Identifying relationships pass the change on to grandchildren.
 * `renames`: parent column id -> old / new name, for the rename rule.
 */
export function propagateKeys(doc: Doc, startId: string, renames = new Map<string, { from: string; to: string }>()): Doc {
  let d = doc;
  const queue = [startId];
  const seen = new Map<string, number>();
  while (queue.length) {
    const parentId = queue.shift() as string;
    const n = (seen.get(parentId) ?? 0) + 1;
    if (n > 3) continue; // identifying cycles: stop
    seen.set(parentId, n);
    const parent = d.entities.find((e) => e.id === parentId);
    if (!parent) continue;
    const keys = parent.columns.filter((c) => c.isPK);
    const done: Relationship[] = [];
    for (const rel of d.relationships) {
      if (rel.sourceId !== parentId || done.some((x) => sharesFk(x, rel))) continue;
      done.push(rel);
      const flags = fkFlagsFromSides(relationshipSides(rel));
      const prefix = rel.sourceId === rel.targetId ? "parent_" : "";
      let childKeyChanged = false;
      d = {
        ...d,
        entities: d.entities.map((e) => {
          if (e.id !== rel.targetId) return e;
          const updated = editChildColumns(e, rel.targetSubtypeId, (cols) => {
            const owns = (c: Column) => isFkColumnOf(c, rel, d.relationships);
            let changed = false;
            const out: Column[] = [];
            for (const c of cols) {
              if (!owns(c)) {
                out.push(c);
                continue;
              }
              const ref = keys.find((k) => k.id === c.refColumnId);
              if (!ref) {
                changed = true; // the parent column is gone or no longer a key
                if (c.isPK) childKeyChanged = true;
                continue;
              }
              let name = c.name;
              const rn = renames.get(ref.id);
              if (rn) {
                for (const p of ["", "parent_", `${parent.name}_`])
                  if (c.name === p + rn.from) name = p + rn.to;
              }
              if (c.type !== ref.type || c.size !== ref.size || name !== c.name) {
                changed = true;
                if (c.isPK) childKeyChanged = true;
                out.push({ ...c, type: ref.type, size: ref.size, name });
              } else out.push(c);
            }
            const have = new Set(out.filter(owns).map((c) => c.refColumnId));
            const missing = keys.filter((k) => !have.has(k.id));
            if (missing.length) {
              changed = true;
              if (flags.isPK) childKeyChanged = true;
              const fks = buildFkColumns({ ...parent, columns: missing }, parentId, flags, prefix, missing.map((k) => fkColumnId(rel.id, k.id)), rel.id);
              return placeFkColumns(out, fks, parent.name, relationshipSides(rel).childCardinality === "many");
            }
            return changed ? out : cols;
          });
          return updated === e ? e : pruneColumnRefs(updated);
        }),
      };
      if (childKeyChanged && rel.targetId !== parentId) queue.push(rel.targetId);
    }
  }
  return d;
}

/**
 * Drop references to columns the entity no longer has from its UNIQUE constraints and indexes
 * (ones left without columns go too). Returns `e` itself when nothing refers to a missing column.
 */
export function pruneColumnRefs(e: Entity): Entity {
  if (!e.uniques?.length && !e.indexes?.length) return e;
  const own = new Set(e.columns.map((c) => c.id));
  const badU = e.uniques?.some((u) => u.columnIds.some((x) => !own.has(x)));
  const badI = e.indexes?.some((x) => x.columns.some((c) => !own.has(c.columnId)));
  if (!badU && !badI) return e;
  const out: Entity = { ...e };
  if (badU && e.uniques)
    out.uniques = e.uniques
      .map((u) => ({ ...u, columnIds: u.columnIds.filter((x) => own.has(x)) }))
      .filter((u) => u.columnIds.length > 0);
  if (badI && e.indexes)
    out.indexes = e.indexes
      .map((x) => ({ ...x, columns: x.columns.filter((c) => own.has(c.columnId)) }))
      .filter((x) => x.columns.length > 0);
  return out;
}

export function deleteColumn(doc: Doc, entityId: string, columnId: string): Doc {
  const wasKey = doc.entities.find((e) => e.id === entityId)?.columns.find((c) => c.id === columnId)?.isPK;
  const next = {
    ...doc,
    entities: doc.entities.map((e) =>
      e.id === entityId ? pruneColumnRefs({ ...e, columns: e.columns.filter((c) => c.id !== columnId) }) : e,
    ),
  };
  return wasKey ? propagateKeys(next, entityId) : next;
}

export function moveColumn(doc: Doc, entityId: string, from: number, to: number): Doc {
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.id !== entityId) return e;
      const cols = [...e.columns];
      const [c] = cols.splice(from, 1);
      cols.splice(to, 0, c);
      return { ...e, columns: cols };
    }),
  };
}

export function addRelationship(
  doc: Doc,
  sourceId: string,
  targetId: string,
  type: RelationshipType,
  sidesPatch?: Partial<RelationshipSides>,
  ids?: { relationshipId?: string; fkColumnIds?: string[] },
  ends: RelationshipEnds = {},
) {
  const parent = doc.entities.find((e) => e.id === sourceId);
  const child = doc.entities.find((e) => e.id === targetId);
  const none = { doc, relationshipId: null as string | null, fkColumnsAdded: [] as Column[] };
  if (!parent || !child) return none;
  if (ends.sourceSubtypeId && !findSubtype(parent, ends.sourceSubtypeId)) return none;
  if (ends.targetSubtypeId && !findSubtype(child, ends.targetSubtypeId)) return none;
  const sides = { ...sidesFromType(type), ...sidesPatch };
  const self = sourceId === targetId;
  const id = ids?.relationshipId ?? genId();
  // A subtype shares its supertype's identifier, so the FK always references the supertype's PK.
  const fks = buildFkColumns(parent, sourceId, fkFlagsFromSides(sides), self ? "parent_" : "", ids?.fkColumnIds, id);
  const rel: Relationship = {
    id,
    sourceId,
    targetId,
    type: typeFromSides(sides),
    parentOptional: sides.parentOptional,
    childOptional: sides.childOptional,
    childCardinality: sides.childCardinality,
    identifying: sides.identifying,
    ...(ends.sourceSubtypeId ? { sourceSubtypeId: ends.sourceSubtypeId } : {}),
    ...(ends.targetSubtypeId ? { targetSubtypeId: ends.targetSubtypeId } : {}),
  };
  // lines from two subtypes of one supertype into the same child share one FK
  const shared = doc.relationships.some((r) => sharesFk(r, rel));
  const entities = shared
    ? doc.entities
    : doc.entities.map((e) => (e.id !== targetId ? e : editChildColumns(e, ends.targetSubtypeId, (cols) => placeFkColumns(cols, fks, parent.name, sides.childCardinality === "many"))));
  // as placed: names may differ from the parent's
  const placed = entities.find((e) => e.id === targetId);
  const childColumns = placed ? (findSubtype(placed, ends.targetSubtypeId) ?? placed).columns : [];
  return {
    doc: { ...doc, entities, relationships: [...doc.relationships, rel] },
    relationshipId: id as string | null,
    fkColumnsAdded: childColumns.filter((c) => c.isFK && c.fkRelationshipId === id),
  };
}

function syncChildFks(
  doc: Doc,
  rel: Relationship,
  parent: Entity,
  sides: RelationshipSides,
  fkColumnIds?: string[],
) {
  const flags = fkFlagsFromSides(sides);
  const owns = (c: Column) => isFkColumnOf(c, rel, doc.relationships);
  return doc.entities.map((e) => {
    if (e.id !== rel.targetId) return e;
    return editChildColumns(e, rel.targetSubtypeId, (cols) => {
      const add = (to: Column[]) => {
        const fks = buildFkColumns(parent, rel.sourceId, flags, rel.sourceId === rel.targetId ? "parent_" : "", fkColumnIds, rel.id);
        return placeFkColumns(to, fks, parent.name, sides.childCardinality === "many");
      };
      if (!cols.some(owns)) return add(cols);
      // A key shared 1:1 with the parent that no longer is one: the child keeps it as its own key and the FK gets
      // its own column (otherwise the child has no key left, or room for only one child per parent).
      const key = cols.filter((c) => c.isPK);
      const before = relationshipSides(rel);
      const wasShared = before.identifying && before.childCardinality === "one" && key.length > 0 && key.every(owns);
      if (wasShared && !rel.targetSubtypeId && (!sides.identifying || sides.childCardinality === "many"))
        return add(
          cols.map((c) => {
            if (!owns(c)) return c;
            const { refEntityId: _e, refColumnId: _c, fkRelationshipId: _r, ...own } = c;
            void [_e, _c, _r];
            return { ...own, isFK: false };
          }),
        );
      return cols.map((c) => (owns(c) ? { ...c, isPK: flags.isPK, isNN: flags.isNN } : c));
    });
  });
}

/** `fkColumnIds`: ids for FK columns this creates, see `syncChildFks` (keeps remote replays identical). */
export function updateRelationshipType(doc: Doc, relId: string, type: RelationshipType, fkColumnIds?: string[]) {
  const rel = doc.relationships.find((r) => r.id === relId);
  if (!rel || rel.type === type) return { doc, changed: false };
  const parent = doc.entities.find((e) => e.id === rel.sourceId);
  if (!parent) return { doc, changed: false };
  const entities = syncChildFks(doc, rel, parent, sidesFromType(type), fkColumnIds);
  return {
    doc: { ...doc, entities, relationships: doc.relationships.map((r) => (r.id === relId ? { ...r, type, ...sidesFromType(type) } : r)) },
    changed: true,
  };
}

export function updateRelationshipSides(
  doc: Doc,
  relId: string,
  patch: Partial<RelationshipSides>,
  fkColumnIds?: string[],
) {
  const rel = doc.relationships.find((r) => r.id === relId);
  if (!rel) return { doc, changed: false };
  const parent = doc.entities.find((e) => e.id === rel.sourceId);
  if (!parent) return { doc, changed: false };
  const next = withSides(rel, patch);
  const entities = syncChildFks(doc, rel, parent, relationshipSides(next), fkColumnIds);
  return {
    doc: { ...doc, entities, relationships: doc.relationships.map((r) => (r.id === relId ? next : r)) },
    changed: true,
  };
}

export function updateRelationshipAnchor(doc: Doc, relId: string, end: "source" | "target", anchor: Anchor | null): Doc {
  return {
    ...doc,
    relationships: doc.relationships.map((r) => {
      if (r.id !== relId) return r;
      const n = { ...r };
      if (end === "source") {
        if (anchor) n.sourceAnchor = anchor;
        else delete n.sourceAnchor;
      } else if (anchor) n.targetAnchor = anchor;
      else delete n.targetAnchor;
      return n;
    }),
  };
}

export function updateRelationshipMidOffset(doc: Doc, relId: string, mid: MidOffset | null): Doc {
  return {
    ...doc,
    relationships: doc.relationships.map((r) => {
      if (r.id !== relId) return r;
      const n = { ...r };
      if (mid) n.midOffset = mid;
      else delete n.midOffset;
      return n;
    }),
  };
}

/** ON DELETE / ON UPDATE of the relationship's FK constraint (`null` = database default). */
export function updateRelationshipFkActions(
  doc: Doc,
  relId: string,
  actions: { onDelete?: FkAction | null; onUpdate?: FkAction | null },
): Doc {
  return {
    ...doc,
    relationships: doc.relationships.map((r) => {
      if (r.id !== relId) return r;
      const n = { ...r };
      for (const k of ["onDelete", "onUpdate"] as const) {
        if (!(k in actions)) continue;
        const v = actions[k];
        if (v) n[k] = v;
        else delete n[k];
      }
      return n;
    }),
  };
}

/**
 * Older files have FK columns without `fkRelationshipId`: attach each to the relationship it came from
 * (same parent and child, same target subtype). Returns the same document when there is nothing to do.
 */
export function linkLegacyFks(doc: Doc): Doc {
  let changed = false;
  const tag = (cols: Column[], childId: string, subtypeId: string | undefined) => {
    let local = false;
    const out = cols.map((c) => {
      if (!c.isFK || !c.refEntityId || c.fkRelationshipId) return c;
      const rel = doc.relationships.find(
        (r) => r.sourceId === c.refEntityId && r.targetId === childId && (r.targetSubtypeId ?? undefined) === subtypeId,
      );
      if (!rel) return c;
      local = true;
      return { ...c, fkRelationshipId: rel.id };
    });
    return local ? out : cols;
  };
  const entities = doc.entities.map((e) => {
    const columns = tag(e.columns, e.id, undefined);
    const groups = e.subtypeGroups?.map((g) => {
      const subtypes = g.subtypes.map((s) => {
        const cols = tag(s.columns, e.id, s.id);
        return cols === s.columns ? s : { ...s, columns: cols };
      });
      return subtypes.every((s, i) => s === g.subtypes[i]) ? g : { ...g, subtypes };
    });
    const groupsChanged = !!groups && groups.some((g, i) => g !== e.subtypeGroups?.[i]);
    if (columns === e.columns && !groupsChanged) return e;
    changed = true;
    return { ...e, columns, ...(groupsChanged ? { subtypeGroups: groups } : {}) };
  });
  return changed ? { ...doc, entities } : doc;
}

export function deleteRelationship(doc: Doc, relId: string) {
  const rel = doc.relationships.find((r) => r.id === relId);
  if (!rel) return { doc, removed: false };
  // Two subtypes of one supertype may feed the same FK (exclusive relationships): keep it while another line
  // still does, and hand the columns over to that line.
  const heir = doc.relationships.find((r) => sharesFk(r, rel));
  const owns = (c: Column) => isFkColumnOf(c, rel, doc.relationships);
  // untagged (older) columns are shared by every relationship from that parent: keep them while one is left
  const otherFromParent = doc.relationships.some(
    (r) => r.id !== relId && r.sourceId === rel.sourceId && r.targetId === rel.targetId && (r.targetSubtypeId ?? "") === (rel.targetSubtypeId ?? ""),
  );
  const drop = (c: Column) => owns(c) && (c.fkRelationshipId ? c.fkRelationshipId === rel.id || !heir : !otherFromParent);
  return {
    doc: {
      ...doc,
      entities: doc.entities.map((e) =>
        e.id === rel.targetId
          ? pruneColumnRefs(
              editChildColumns(e, rel.targetSubtypeId, (cols) =>
                heir
                  ? cols.map((c) => (owns(c) && c.fkRelationshipId === rel.id ? { ...c, fkRelationshipId: heir.id } : c))
                  : cols.filter((c) => !drop(c)),
              ),
            )
          : e,
      ),
      relationships: normalizeArcs(doc.relationships.filter((r) => r.id !== relId)),
    },
    removed: true,
  };
}

// ---- exclusive arcs (local extension) ----

/** Drop arc ids that no longer join at least two relationships. */
export function normalizeArcs(rels: Relationship[]): Relationship[] {
  const count = new Map<string, number>();
  for (const r of rels) if (r.exclusiveArcId) count.set(r.exclusiveArcId, (count.get(r.exclusiveArcId) ?? 0) + 1);
  if ([...count.values()].every((n) => n >= 2)) return rels;
  return rels.map((r) => {
    if (!r.exclusiveArcId || (count.get(r.exclusiveArcId) ?? 0) >= 2) return r;
    const { exclusiveArcId: _drop, ...rest } = r;
    void _drop;
    return rest;
  });
}

/** Relationships that may share an exclusive arc with `rel`: other lines into the same child entity. */
export function arcCandidates(rels: Relationship[], rel: Relationship): Relationship[] {
  return rels.filter((r) => r.id !== rel.id && r.targetId === rel.targetId);
}

/**
 * Make `relId` exclusive with exactly `partnerIds` (empty: take it out of its arc).
 * Partners must end at the same child entity; others are ignored.
 */
export function setExclusiveArc(doc: Doc, relId: string, partnerIds: string[], newArcId = genId()): Doc {
  const rel = doc.relationships.find((r) => r.id === relId);
  if (!rel) return doc;
  const valid = new Set(arcCandidates(doc.relationships, rel).map((r) => r.id));
  const partners = partnerIds.filter((id) => valid.has(id));
  const old = rel.exclusiveArcId;
  const arcId = partners.length === 0 ? undefined : (old ?? newArcId);
  const members = new Set(arcId ? [relId, ...partners] : []);
  const rels = doc.relationships.map((r) => {
    if (members.has(r.id)) return { ...r, exclusiveArcId: arcId };
    if (r.id === relId || (old && r.exclusiveArcId === old)) {
      const { exclusiveArcId: _drop, ...rest } = r;
      void _drop;
      return rest;
    }
    return r;
  });
  return { ...doc, relationships: normalizeArcs(rels) };
}

// ---- subtypes (local extension) ----

function editEntity(doc: Doc, entityId: string, fn: (e: Entity) => Entity): Doc {
  return { ...doc, entities: doc.entities.map((e) => (e.id === entityId ? fn(e) : e)) };
}

function editGroups(doc: Doc, entityId: string, fn: (gs: SubtypeGroup[]) => SubtypeGroup[]): Doc {
  return editEntity(doc, entityId, (e) => ({ ...e, subtypeGroups: fn(e.subtypeGroups ?? []) }));
}

function editSubtype(doc: Doc, entityId: string, subtypeId: string, fn: (s: Subtype) => Subtype): Doc {
  return editEntity(doc, entityId, (e) => mapSubtypes(e, (s) => (s.id === subtypeId ? fn(s) : s)));
}

/** Remove relationships attached to the given subtypes (and the FKs they created). */
function dropSubtypeRelationships(doc: Doc, subtypeIds: string[]): Doc {
  const gone = new Set(subtypeIds);
  return doc.relationships
    .filter((r) => (r.sourceSubtypeId && gone.has(r.sourceSubtypeId)) || (r.targetSubtypeId && gone.has(r.targetSubtypeId)))
    .reduce((d, r) => deleteRelationship(d, r.id).doc, doc);
}

export function addSubtypeGroup(doc: Doc, entityId: string, o: { id?: string; name?: string; subtypeId?: string } = {}) {
  const id = o.id ?? genId();
  const group: SubtypeGroup = {
    id,
    name: o.name ?? "구분",
    exclusive: true,
    subtypes: [{ id: o.subtypeId ?? genId(), name: "Subtype1", logicalName: "", columns: [] }],
  };
  return { doc: editGroups(doc, entityId, (gs) => [...gs, group]), groupId: id };
}

export function updateSubtypeGroup(
  doc: Doc,
  entityId: string,
  groupId: string,
  patch: Partial<Pick<SubtypeGroup, "name" | "exclusive">>,
): Doc {
  return editGroups(doc, entityId, (gs) => gs.map((g) => (g.id === groupId ? { ...g, ...patch } : g)));
}

export function deleteSubtypeGroup(doc: Doc, entityId: string, groupId: string): Doc {
  const group = doc.entities.find((e) => e.id === entityId)?.subtypeGroups?.find((g) => g.id === groupId);
  if (!group) return doc;
  const d = dropSubtypeRelationships(doc, group.subtypes.map((s) => s.id));
  return editGroups(d, entityId, (gs) => gs.filter((g) => g.id !== groupId));
}

export function addSubtype(doc: Doc, entityId: string, groupId: string, o: { id?: string } = {}) {
  const id = o.id ?? genId();
  return {
    doc: editGroups(doc, entityId, (gs) =>
      gs.map((g) =>
        g.id === groupId
          ? { ...g, subtypes: [...g.subtypes, { id, name: `Subtype${g.subtypes.length + 1}`, logicalName: "", columns: [] }] }
          : g,
      ),
    ),
    subtypeId: id,
  };
}

export function updateSubtype(
  doc: Doc,
  entityId: string,
  subtypeId: string,
  patch: Partial<Pick<Subtype, "name" | "logicalName">>,
): Doc {
  return editSubtype(doc, entityId, subtypeId, (s) => ({ ...s, ...patch }));
}

export function deleteSubtype(doc: Doc, entityId: string, subtypeId: string): Doc {
  const d = dropSubtypeRelationships(doc, [subtypeId]);
  return editGroups(d, entityId, (gs) => gs.map((g) => ({ ...g, subtypes: g.subtypes.filter((s) => s.id !== subtypeId) })));
}

export function addSubtypeColumn(doc: Doc, entityId: string, subtypeId: string, o: Partial<Column> = {}) {
  const col: Column = { ...EMPTY_COLUMN, name: "column", ...o, id: o.id ?? genId() };
  return { doc: editSubtype(doc, entityId, subtypeId, (s) => ({ ...s, columns: [...s.columns, col] })), columnId: col.id };
}

export function updateSubtypeColumn(
  doc: Doc,
  entityId: string,
  subtypeId: string,
  columnId: string,
  patch: Partial<Column>,
): Doc {
  return editSubtype(doc, entityId, subtypeId, (s) => ({
    ...s,
    columns: s.columns.map((c) => (c.id === columnId ? { ...c, ...patch } : c)),
  }));
}

export function deleteSubtypeColumn(doc: Doc, entityId: string, subtypeId: string, columnId: string): Doc {
  return editSubtype(doc, entityId, subtypeId, (s) => ({ ...s, columns: s.columns.filter((c) => c.id !== columnId) }));
}

export function addMemo(doc: Doc, o: Partial<Memo> = {}) {
  const id = o.id ?? genId();
  const memo: Memo = {
    id,
    text: o.text ?? "",
    x: o.x ?? 100,
    y: o.y ?? 100,
    width: o.width ?? 220,
    height: o.height ?? 140,
    color: o.color ?? MEMO_COLORS[0],
  };
  return { doc: { ...doc, memos: [...doc.memos, memo] }, memoId: id };
}

export function updateMemo(doc: Doc, id: string, patch: Partial<Memo>): Doc {
  return { ...doc, memos: doc.memos.map((m) => (m.id === id ? { ...m, ...patch } : m)) };
}

export function deleteMemo(doc: Doc, id: string): Doc {
  return { ...doc, memos: doc.memos.filter((m) => m.id !== id) };
}

// ---- serialization ----
// Subtype and arc fields are optional, so files without them still load
// (subtype lines then attach to the supertype box).
function pickEntity(e: Entity): Entity {
  const { id, name, logicalName, description, color, columns, subtypeGroups, schema, uniques, checks, indexes } = e;
  return {
    id,
    name,
    logicalName,
    description,
    color,
    columns,
    ...(subtypeGroups?.length ? { subtypeGroups } : {}),
    ...(schema?.trim() ? { schema } : {}),
    ...(uniques?.length ? { uniques } : {}),
    ...(checks?.length ? { checks } : {}),
    ...(indexes?.length ? { indexes } : {}),
  };
}

function pickRelationship(r: Relationship): Relationship {
  const { id, sourceId, targetId, type, parentOptional, childOptional, childCardinality, identifying, sourceAnchor, targetAnchor, midOffset } = r;
  return {
    id,
    sourceId,
    targetId,
    type,
    parentOptional,
    childOptional,
    childCardinality,
    identifying,
    sourceAnchor,
    targetAnchor,
    midOffset,
    ...(r.sourceSubtypeId ? { sourceSubtypeId: r.sourceSubtypeId } : {}),
    ...(r.targetSubtypeId ? { targetSubtypeId: r.targetSubtypeId } : {}),
    ...(r.exclusiveArcId ? { exclusiveArcId: r.exclusiveArcId } : {}),
    ...(r.onDelete ? { onDelete: r.onDelete } : {}),
    ...(r.onUpdate ? { onUpdate: r.onUpdate } : {}),
  };
}

export function serialize(
  entities: Entity[],
  relationships: Relationship[],
  positions: NodePositions,
  memos: Memo[] = [],
): DiagramFile {
  return {
    version: "1.0",
    entities: entities.map((e) => ({ entity: pickEntity(e), position: positions[e.id] ?? { x: 0, y: 0 } })),
    relationships: relationships.map(pickRelationship),
    memos,
  };
}

export function deserialize(file: DiagramFile) {
  const positions: NodePositions = {};
  file.entities.forEach(({ entity, position }) => {
    positions[entity.id] = position;
  });
  const doc = linkLegacyFks({
    entities: file.entities.map((e) => pickEntity(e.entity)),
    relationships: file.relationships.map(pickRelationship),
    nodePositions: positions,
    memos: file.memos ?? [],
  });
  return { entities: doc.entities, relationships: doc.relationships, positions: doc.nodePositions, memos: doc.memos };
}
