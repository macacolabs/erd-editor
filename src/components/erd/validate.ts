// Structural validation of documents and collaboration ops, shared by the server (before anything is stored or
// relayed) and the editor (file import). Pure and dependency-free so Node can load it directly.
// Every check returns null when valid, otherwise a short reason such as "entities[2].columns[0].type".
import type { Doc } from "./types";
import type { PatchEntry } from "./sync";

export const RELATIONSHIP_TYPES = [
  "ONE_TO_MANY_IDENTIFYING",
  "ONE_TO_MANY_IDENTIFYING_SOLID",
  "ONE_TO_MANY_NON_IDENTIFYING",
  "ONE_TO_MANY_OPTIONAL",
  "ONE_TO_ONE_IDENTIFYING",
  "ONE_TO_ONE_IDENTIFYING_SOLID",
  "ONE_TO_ONE_NON_IDENTIFYING",
  "ONE_TO_ONE_OPTIONAL",
] as const;
const REL_TYPES = new Set<string>(RELATIONSHIP_TYPES);
export const FK_ACTIONS = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"] as const;
const FK_ACTION_SET = new Set<string>(FK_ACTIONS);

const LIMIT = { id: 100, name: 1000, text: 20000, list: 5000, coord: 1e7 } as const;

type V = (v: unknown, path: string) => string | null;
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const fail = (path: string, why = "invalid") => `${path}: ${why}`;

const id: V = (v, p) => (typeof v === "string" && v.length > 0 && v.length <= LIMIT.id ? null : fail(p, "id"));
const str =
  (max: number): V =>
  (v, p) =>
    typeof v === "string" && v.length <= max ? null : fail(p, "string");
const bool: V = (v, p) => (typeof v === "boolean" ? null : fail(p, "boolean"));
const num: V = (v, p) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= LIMIT.coord ? null : fail(p, "number"));
const oneOf =
  (set: Set<string>): V =>
  (v, p) =>
    typeof v === "string" && set.has(v) ? null : fail(p, "value");
const opt =
  (f: V): V =>
  (v, p) =>
    v === undefined || v === null ? null : f(v, p);
const list =
  (f: V, max: number = LIMIT.list): V =>
  (v, p) => {
    if (!Array.isArray(v) || v.length > max) return fail(p, "array");
    for (let i = 0; i < v.length; i++) {
      const r = f(v[i], `${p}[${i}]`);
      if (r) return r;
    }
    return null;
  };

type Shape = Record<string, V>;
/** Object with known fields; `partial` = every field optional (patches). Unknown fields are rejected. */
const shape =
  (fields: Shape, required: string[] = [], partial = false): V =>
  (v, p) => {
    if (!isObj(v)) return fail(p, "object");
    for (const k of Object.keys(v)) {
      const f = fields[k];
      if (!f) return fail(`${p}.${k}`, "unknown field");
      if (v[k] === undefined) continue;
      const r = f(v[k], `${p}.${k}`);
      if (r) return r;
    }
    if (!partial) for (const k of required) if (v[k] === undefined) return fail(`${p}.${k}`, "required");
    return null;
  };

const positionFields: Shape = { x: num, y: num };
export const checkPosition = shape(positionFields, ["x", "y"]);

const columnFields: Shape = {
  id,
  name: str(LIMIT.name),
  logicalName: opt(str(LIMIT.name)),
  type: str(LIMIT.name),
  size: str(LIMIT.name),
  isPK: bool,
  isFK: bool,
  isNN: bool,
  isUnique: bool,
  refEntityId: opt(id),
  refColumnId: opt(id),
  defaultValue: opt(str(LIMIT.text)),
  comment: opt(str(LIMIT.text)),
  autoIncrement: opt(bool),
  fkRelationshipId: opt(id),
};
export const checkColumn = shape(columnFields, ["id", "name", "type", "size", "isPK", "isFK", "isNN", "isUnique"]);
const columnPatch = shape(columnFields, [], true);
/** Column as sent by `addColumn` (defaults fill the rest). */
const columnInit = shape(columnFields, ["id"], true);

const subtypeFields: Shape = { id, name: str(LIMIT.name), logicalName: opt(str(LIMIT.name)), columns: list(checkColumn) };
const checkSubtype = shape(subtypeFields, ["id", "name", "columns"]);
const groupFields: Shape = { id, name: str(LIMIT.name), exclusive: bool, subtypes: list(checkSubtype) };
const checkGroup = shape(groupFields, ["id", "name", "exclusive", "subtypes"]);

const uniqueFields: Shape = { id, name: opt(str(128)), columnIds: list(id, 64) };
const checkFields: Shape = { id, name: opt(str(128)), expression: str(4000) };
const indexFields: Shape = {
  id,
  name: opt(str(128)),
  unique: opt(bool),
  columns: list(shape({ columnId: id, desc: opt(bool), length: opt(num) }, ["columnId"]), 64),
};
const entityFields: Shape = {
  id,
  name: str(LIMIT.name),
  logicalName: str(LIMIT.name),
  description: str(LIMIT.text),
  color: str(64),
  columns: list(checkColumn),
  subtypeGroups: opt(list(checkGroup, 100)),
  schema: opt(str(128)),
  uniques: opt(list(shape(uniqueFields, ["id", "columnIds"]), 200)),
  checks: opt(list(shape(checkFields, ["id", "expression"]), 200)),
  indexes: opt(list(shape(indexFields, ["id", "columns"]), 200)),
};
export const checkEntity = shape(entityFields, ["id", "name", "columns"]);
const entityPatch = shape(
  {
    name: entityFields.name,
    logicalName: entityFields.logicalName,
    description: entityFields.description,
    color: entityFields.color,
    schema: entityFields.schema,
    uniques: entityFields.uniques,
    checks: entityFields.checks,
    indexes: entityFields.indexes,
  },
  [],
  true,
);

const anchor = shape({ side: oneOf(new Set(["top", "right", "bottom", "left"])), offset: num }, ["side", "offset"]);
const midOffset = shape({ x: num, y: num, sourceLeg: opt(num), targetLeg: opt(num) }, ["x", "y"]);
const sidesFields: Shape = {
  parentOptional: opt(bool),
  childOptional: opt(bool),
  childCardinality: opt(oneOf(new Set(["one", "many"]))),
  identifying: opt(bool),
};
const relationshipFields: Shape = {
  id,
  sourceId: id,
  targetId: id,
  type: oneOf(REL_TYPES),
  ...sidesFields,
  sourceAnchor: opt(anchor),
  targetAnchor: opt(anchor),
  midOffset: opt(midOffset),
  sourceSubtypeId: opt(id),
  targetSubtypeId: opt(id),
  exclusiveArcId: opt(id),
  onDelete: opt(oneOf(FK_ACTION_SET)),
  onUpdate: opt(oneOf(FK_ACTION_SET)),
};
export const checkRelationship = shape(relationshipFields, ["id", "sourceId", "targetId", "type"]);

const memoFields: Shape = {
  id,
  text: str(LIMIT.text),
  x: num,
  y: num,
  width: num,
  height: num,
  color: str(64),
};
export const checkMemo = shape(memoFields, ["id", "text", "x", "y", "width", "height", "color"]);
const memoPatch = shape(memoFields, [], true);
const memoInit = shape(memoFields, ["id"], true);

/** Structure plus integrity: unique ids, relationships and FKs that point at existing records. */
export function validateDoc(doc: unknown): string | null {
  if (!isObj(doc)) return "doc: object";
  const s =
    list(checkEntity)(doc.entities, "entities") ??
    list(checkRelationship, LIMIT.list * 4)(doc.relationships, "relationships") ??
    list(checkMemo)(doc.memos, "memos");
  if (s) return s;
  if (!isObj(doc.nodePositions)) return "nodePositions: object";
  for (const [k, p] of Object.entries(doc.nodePositions)) {
    const r = checkPosition(p, `nodePositions.${k}`);
    if (r) return r;
  }
  const d = doc as unknown as Doc;
  const seen = new Set<string>();
  const unique = (x: string, path: string) => {
    if (seen.has(x)) return fail(path, `duplicate id ${x}`);
    seen.add(x);
    return null;
  };
  const entityIds = new Map(d.entities.map((e) => [e.id, e]));
  for (const [i, e] of d.entities.entries()) {
    const r = unique(e.id, `entities[${i}]`);
    if (r) return r;
    const colIds = new Set<string>();
    const cols = [...e.columns, ...(e.subtypeGroups ?? []).flatMap((g) => g.subtypes.flatMap((st) => st.columns))];
    for (const c of cols) {
      if (colIds.has(c.id)) return fail(`entities[${i}]`, `duplicate column id ${c.id}`);
      colIds.add(c.id);
    }
    // constraints and indexes refer to the entity's own columns
    const own = new Set(e.columns.map((c) => c.id));
    const parts = new Set<string>();
    const part = (pid: string, p: string) => {
      if (parts.has(pid)) return fail(p, `duplicate id ${pid}`);
      parts.add(pid);
      return null;
    };
    for (const [j, u] of (e.uniques ?? []).entries()) {
      const p = `entities[${i}].uniques[${j}]`;
      const r0 = part(u.id, p);
      if (r0) return r0;
      for (const cid of u.columnIds) if (!own.has(cid)) return fail(p, `unknown column ${cid}`);
    }
    for (const [j, x] of (e.indexes ?? []).entries()) {
      const p = `entities[${i}].indexes[${j}]`;
      const r0 = part(x.id, p);
      if (r0) return r0;
      for (const ic of x.columns) if (!own.has(ic.columnId)) return fail(p, `unknown column ${ic.columnId}`);
    }
    for (const [j, ck] of (e.checks ?? []).entries()) {
      const r0 = part(ck.id, `entities[${i}].checks[${j}]`);
      if (r0) return r0;
    }
    for (const g of e.subtypeGroups ?? []) {
      const rg = unique(g.id, `entities[${i}].subtypeGroups`);
      if (rg) return rg;
      for (const st of g.subtypes) {
        const rs = unique(st.id, `entities[${i}].subtypes`);
        if (rs) return rs;
      }
    }
  }
  const subtypeIn = (eid: string, sid: string) =>
    (entityIds.get(eid)?.subtypeGroups ?? []).some((g) => g.subtypes.some((s) => s.id === sid));
  for (const [i, r] of d.relationships.entries()) {
    const u = unique(r.id, `relationships[${i}]`);
    if (u) return u;
    if (!entityIds.has(r.sourceId) || !entityIds.has(r.targetId)) return fail(`relationships[${i}]`, "unknown entity");
    if (r.sourceSubtypeId && !subtypeIn(r.sourceId, r.sourceSubtypeId)) return fail(`relationships[${i}]`, "unknown source subtype");
    if (r.targetSubtypeId && !subtypeIn(r.targetId, r.targetSubtypeId)) return fail(`relationships[${i}]`, "unknown target subtype");
  }
  // FK columns must point at an existing entity (a missing parent column is reported by the Problems panel instead)
  for (const [i, e] of d.entities.entries()) {
    const cols = [...e.columns, ...(e.subtypeGroups ?? []).flatMap((g) => g.subtypes.flatMap((s) => s.columns))];
    for (const c of cols)
      if (c.isFK && c.refEntityId && !entityIds.has(c.refEntityId)) return fail(`entities[${i}].columns.${c.name}`, "FK to unknown entity");
  }
  for (const [i, m] of d.memos.entries()) {
    const u = unique(m.id, `memos[${i}]`);
    if (u) return u;
  }
  return null;
}

// ---------------- ops ----------------

const ent = (doc: Doc, x: unknown) => (typeof x === "string" ? doc.entities.find((e) => e.id === x) : undefined);
const rel = (doc: Doc, x: unknown) => (typeof x === "string" ? doc.relationships.find((r) => r.id === x) : undefined);
const memo = (doc: Doc, x: unknown) => (typeof x === "string" ? doc.memos.find((m) => m.id === x) : undefined);
const groupOf = (doc: Doc, eid: unknown, gid: unknown) => ent(doc, eid)?.subtypeGroups?.find((g) => g.id === gid);
const subtypeOf = (doc: Doc, eid: unknown, sid: unknown) =>
  ent(doc, eid)
    ?.subtypeGroups?.flatMap((g) => g.subtypes)
    .find((s) => s.id === sid);
const allColumnIds = (doc: Doc, eid: unknown) => {
  const e = ent(doc, eid);
  return new Set(e ? [...e.columns, ...(e.subtypeGroups ?? []).flatMap((g) => g.subtypes.flatMap((s) => s.columns))].map((c) => c.id) : []);
};
const anyId = (doc: Doc, x: string) =>
  doc.entities.some(
    (e) => e.id === x || (e.subtypeGroups ?? []).some((g) => g.id === x || g.subtypes.some((s) => s.id === x)),
  ) ||
  doc.relationships.some((r) => r.id === x) ||
  doc.memos.some((m) => m.id === x);

const ids = list(id, 64);
const { columns: _entityColumns, ...entityOwnFields } = entityFields;
void _entityColumns;
const checkEntityFields = shape(entityOwnFields, ["id", "name"]);
const checkRecord: Record<PatchEntry["k"], V> = {
  e: checkEntity,
  ef: checkEntityFields,
  c: checkColumn,
  co: ids2(5000),
  r: checkRelationship,
  m: checkMemo,
  p: checkPosition,
};
function ids2(max: number): V {
  return list(id, max);
}
const KINDS = new Set(["e", "ef", "c", "co", "r", "m", "p"]);
const patchEntry = (v: unknown, p: string) => {
  if (!isObj(v)) return fail(p, "object");
  if (typeof v.k !== "string" || !KINDS.has(v.k)) return fail(`${p}.k`, "value");
  const k = v.k as PatchEntry["k"];
  return (
    id(v.id, `${p}.id`) ??
    (k === "c" ? id(v.parent, `${p}.parent`) : v.parent === undefined ? null : fail(`${p}.parent`, "not allowed")) ??
    opt(checkRecord[k])(v.from, `${p}.from`) ??
    opt(checkRecord[k])(v.to, `${p}.to`) ??
    opt(num)(v.at, `${p}.at`) ??
    (isObj(v.to) && "id" in v.to && v.to.id !== v.id ? fail(`${p}.to.id`, "mismatch") : null)
  );
};

/** Problem codes: "invalid" = malformed args, "conflict" = target missing / id already taken. */
export interface OpCheck {
  code: "invalid" | "conflict";
  reason: string;
}
const invalid = (reason: string): OpCheck => ({ code: "invalid", reason });
const conflict = (reason: string): OpCheck => ({ code: "conflict", reason });

/** Validate a collaboration op against the document it is about to be applied to. */
export function validateOp(doc: Doc, op: unknown, args: unknown): OpCheck | null {
  if (typeof op !== "string") return invalid("op");
  if (!Array.isArray(args) || args.length > 8) return invalid("args");
  const a = args as unknown[];
  const chk = (...rs: (string | null)[]) => {
    const r = rs.find((x) => x);
    return r ? invalid(r) : null;
  };
  const need = (cond: unknown, what: string) => (cond ? null : conflict(what));
  switch (op) {
    case "addEntity": {
      const o = a[0];
      const bad = chk(
        shape(
          {
            id,
            name: opt(str(LIMIT.name)),
            logicalName: opt(str(LIMIT.name)),
            description: opt(str(LIMIT.text)),
            color: opt(str(64)),
            columns: opt(list(checkColumn)),
            withDefaultId: opt(bool),
            position: opt(checkPosition),
          },
          ["id"],
        )(o, "args[0]"),
      );
      return bad ?? need(!anyId(doc, (o as Obj).id as string), "entity id taken");
    }
    case "updateEntity":
      return chk(id(a[0], "args[0]"), entityPatch(a[1], "args[1]")) ?? need(ent(doc, a[0]), "entity");
    case "deleteEntity":
      return chk(id(a[0], "args[0]")) ?? need(ent(doc, a[0]), "entity");
    case "addColumn":
      return (
        chk(id(a[0], "args[0]"), columnInit(a[1], "args[1]")) ??
        need(ent(doc, a[0]), "entity") ??
        need(!allColumnIds(doc, a[0]).has((a[1] as Obj).id as string), "column id taken")
      );
    case "updateColumn":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), columnPatch(a[2], "args[2]"), isObj(a[2]) && "id" in a[2] ? "args[2].id: not allowed" : null) ??
        need(ent(doc, a[0])?.columns.some((c) => c.id === a[1]), "column")
      );
    case "deleteColumn":
      return chk(id(a[0], "args[0]"), id(a[1], "args[1]")) ?? need(ent(doc, a[0])?.columns.some((c) => c.id === a[1]), "column");
    case "moveColumn": {
      const e = ent(doc, a[0]);
      const bad = chk(id(a[0], "args[0]"), num(a[1], "args[1]"), num(a[2], "args[2]"));
      if (bad) return bad;
      if (!e) return conflict("entity");
      const n = e.columns.length;
      const okIdx = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < n;
      return need(okIdx(a[1]) && okIdx(a[2]), "column index");
    }
    case "addRelationship": {
      const bad = chk(
        id(a[0], "args[0]"),
        id(a[1], "args[1]"),
        oneOf(REL_TYPES)(a[2], "args[2]"),
        opt(shape(sidesFields))(a[3], "args[3]"),
        shape({ relationshipId: id, fkColumnIds: ids }, ["relationshipId", "fkColumnIds"])(a[4], "args[4]"),
        opt(shape({ sourceSubtypeId: opt(id), targetSubtypeId: opt(id) }))(a[5], "args[5]"),
      );
      if (bad) return bad;
      const ends = (a[5] ?? {}) as Obj;
      return (
        need(ent(doc, a[0]) && ent(doc, a[1]), "entity") ??
        need(!anyId(doc, (a[4] as Obj).relationshipId as string), "relationship id taken") ??
        need(!ends.sourceSubtypeId || subtypeOf(doc, a[0], ends.sourceSubtypeId), "source subtype") ??
        need(!ends.targetSubtypeId || subtypeOf(doc, a[1], ends.targetSubtypeId), "target subtype")
      );
    }
    case "updateRelationshipType":
      return chk(id(a[0], "args[0]"), oneOf(REL_TYPES)(a[1], "args[1]"), opt(ids)(a[2], "args[2]")) ?? need(rel(doc, a[0]), "relationship");
    case "updateRelationshipSides":
      return chk(id(a[0], "args[0]"), shape(sidesFields)(a[1], "args[1]"), opt(ids)(a[2], "args[2]")) ?? need(rel(doc, a[0]), "relationship");
    case "updateRelationshipFkActions":
      return (
        chk(id(a[0], "args[0]"), shape({ onDelete: opt(oneOf(FK_ACTION_SET)), onUpdate: opt(oneOf(FK_ACTION_SET)) })(a[1], "args[1]")) ??
        need(rel(doc, a[0]), "relationship")
      );
    case "updateRelationshipAnchor":
      return (
        chk(id(a[0], "args[0]"), a[1] === "source" || a[1] === "target" ? null : "args[1]: value", opt(anchor)(a[2], "args[2]")) ??
        need(rel(doc, a[0]), "relationship")
      );
    case "updateRelationshipMidOffset":
      return chk(id(a[0], "args[0]"), opt(midOffset)(a[1], "args[1]")) ?? need(rel(doc, a[0]), "relationship");
    case "deleteRelationship":
      return chk(id(a[0], "args[0]")) ?? need(rel(doc, a[0]), "relationship");
    case "setExclusiveArc":
      return (
        chk(id(a[0], "args[0]"), ids(a[1], "args[1]"), id(a[2], "args[2]")) ??
        need(rel(doc, a[0]), "relationship") ??
        need((a[1] as string[]).every((x) => rel(doc, x)), "partner relationship")
      );
    case "addMemo":
      return chk(memoInit(a[0], "args[0]")) ?? need(!anyId(doc, (a[0] as Obj).id as string), "memo id taken");
    case "updateMemo":
      return chk(id(a[0], "args[0]"), memoPatch(a[1], "args[1]"), isObj(a[1]) && "id" in a[1] ? "args[1].id: not allowed" : null) ?? need(memo(doc, a[0]), "memo");
    case "deleteMemo":
      return chk(id(a[0], "args[0]")) ?? need(memo(doc, a[0]), "memo");
    case "setNodePosition":
      return chk(id(a[0], "args[0]"), checkPosition(a[1], "args[1]")) ?? need(ent(doc, a[0]), "entity");
    case "setAllPositions": {
      if (!isObj(a[0])) return invalid("args[0]: object");
      for (const [k, p] of Object.entries(a[0])) {
        const r = checkPosition(p, `args[0].${k}`);
        if (r) return invalid(r);
      }
      return null;
    }
    case "addSubtypeGroup":
      return (
        chk(id(a[0], "args[0]"), shape({ id, subtypeId: id, name: opt(str(LIMIT.name)) }, ["id", "subtypeId"])(a[1], "args[1]")) ??
        need(ent(doc, a[0]), "entity") ??
        need(!anyId(doc, (a[1] as Obj).id as string) && !anyId(doc, (a[1] as Obj).subtypeId as string), "id taken")
      );
    case "updateSubtypeGroup":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), shape({ name: str(LIMIT.name), exclusive: bool }, [], true)(a[2], "args[2]")) ??
        need(groupOf(doc, a[0], a[1]), "subtype group")
      );
    case "deleteSubtypeGroup":
      return chk(id(a[0], "args[0]"), id(a[1], "args[1]")) ?? need(groupOf(doc, a[0], a[1]), "subtype group");
    case "addSubtype":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), shape({ id }, ["id"])(a[2], "args[2]")) ??
        need(groupOf(doc, a[0], a[1]), "subtype group") ??
        need(!anyId(doc, (a[2] as Obj).id as string), "id taken")
      );
    case "updateSubtype":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), shape({ name: str(LIMIT.name), logicalName: str(LIMIT.name) }, [], true)(a[2], "args[2]")) ??
        need(subtypeOf(doc, a[0], a[1]), "subtype")
      );
    case "deleteSubtype":
      return chk(id(a[0], "args[0]"), id(a[1], "args[1]")) ?? need(subtypeOf(doc, a[0], a[1]), "subtype");
    case "addSubtypeColumn":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), columnInit(a[2], "args[2]")) ??
        need(subtypeOf(doc, a[0], a[1]), "subtype") ??
        need(!allColumnIds(doc, a[0]).has((a[2] as Obj).id as string), "column id taken")
      );
    case "updateSubtypeColumn":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), id(a[2], "args[2]"), columnPatch(a[3], "args[3]")) ??
        need(subtypeOf(doc, a[0], a[1])?.columns.some((c) => c.id === a[2]), "subtype column")
      );
    case "deleteSubtypeColumn":
      return (
        chk(id(a[0], "args[0]"), id(a[1], "args[1]"), id(a[2], "args[2]")) ??
        need(subtypeOf(doc, a[0], a[1])?.columns.some((c) => c.id === a[2]), "subtype column")
      );
    case "patch":
      return chk(list(patchEntry, 20000)(a[0], "args[0]"), opt(shape({ force: opt(bool) }))(a[1], "args[1]"));
    default:
      return invalid(`unknown op ${op}`);
  }
}
