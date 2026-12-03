// Structural diff between two versions of a model, and the ALTER script that turns the old database into the
// new one. Pure (no DOM).
//
// Tables and columns are matched by id (versions of one diagram keep their ids, so renames are recognized).
// `matchByName` re-keys a model read from a database (DDL import) onto the diagram's ids first.
import {
  addFkSql,
  checkLine,
  columnDef,
  createIndexSql,
  createTableSql,
  defaultClause,
  dialectTarget,
  isAutoIncrement,
  physicalModel,
  quoteIdent,
  quoteString,
  sqlType,
  tableComment,
  uniqueLine,
  type ForeignKey,
  type PhysCheck,
  type PhysIndex,
  type PhysTable,
  type PhysUnique,
  type SqlDialect,
} from "./sql.ts";
import type { Column, Entity, Relationship } from "./types";

export type Risk = "safe" | "caution" | "danger";

export type ChangeKind =
  | "table.add"
  | "table.drop"
  | "table.rename"
  | "table.comment"
  | "column.add"
  | "column.drop"
  | "column.rename"
  | "column.type"
  | "column.null"
  | "column.default"
  | "column.autoinc"
  | "column.unique"
  | "column.comment"
  | "pk"
  | "unique.add"
  | "unique.drop"
  | "check.add"
  | "check.drop"
  | "index.add"
  | "index.drop"
  | "fk.add"
  | "fk.drop";

export interface Change {
  kind: ChangeKind;
  /** table name (the new one when it exists) */
  table: string;
  /** column / constraint / index name */
  name?: string;
  from?: string;
  to?: string;
  risk: Risk;
  /** i18n key under `diff.why.` explaining the risk */
  why?: "dataLoss" | "narrowing" | "typeChange" | "notNull" | "notNullNoDefault" | "duplicates" | "existingRows" | "orphans" | "pk" | "identity";
}

export interface SchemaDiff {
  changes: Change[];
  /** the ALTER script, or "" when nothing changed */
  sql: string;
  risk: Risk;
}

export interface Model {
  entities: Entity[];
  relationships: Relationship[];
}

// ---------------- name matching ----------------

/**
 * Re-key `from` (e.g. read from the database) onto the ids of `onto` (the diagram), matching tables by
 * schema + name and columns by name, case-insensitively. Unmatched ones keep their ids (they become drops).
 */
export function matchByName(from: Model, onto: Model): Model {
  const key = (e: Entity) => `${(e.schema ?? "").trim().toLowerCase()}.${e.name.toLowerCase()}`;
  const target = new Map(onto.entities.map((e) => [key(e), e]));
  const eid = new Map<string, string>();
  const cid = new Map<string, string>();
  for (const e of from.entities) {
    const t = target.get(key(e)) ?? (!e.schema ? onto.entities.find((x) => x.name.toLowerCase() === e.name.toLowerCase()) : undefined);
    if (!t) continue;
    eid.set(e.id, t.id);
    for (const c of e.columns) {
      const tc = t.columns.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
      if (tc) cid.set(c.id, tc.id);
    }
  }
  const E = (id: string) => eid.get(id) ?? id;
  const C = (id: string) => cid.get(id) ?? id;
  const ontoById = new Map(onto.entities.map((e) => [e.id, e]));
  const entities = from.entities.map((e) => {
    const t = ontoById.get(E(e.id));
    // A one-column UNIQUE the diagram writes as the column flag: the database may keep an older automatic name
    // (PostgreSQL does not rename `users_email_key` when the table or column is renamed). Same constraint.
    const asFlag = new Set<string>();
    const uniques = (e.uniques ?? [])
      .map((u) => ({ ...u, columnIds: u.columnIds.map(C) }))
      .filter((u) => {
        if (u.columnIds.length !== 1 || !t) return true;
        const id = u.columnIds[0];
        const tc = t.columns.find((c) => c.id === id);
        const declared = (t.uniques ?? []).some((x) => x.columnIds.length === 1 && x.columnIds[0] === id);
        if (tc?.isUnique && !tc.isPK && !declared) {
          asFlag.add(id);
          return false;
        }
        return true;
      });
    return {
      ...e,
      id: E(e.id),
      columns: e.columns.map((c) => ({
        ...c,
        id: C(c.id),
        ...(asFlag.has(C(c.id)) ? { isUnique: true } : {}),
        ...(c.refEntityId ? { refEntityId: E(c.refEntityId) } : {}),
        ...(c.refColumnId ? { refColumnId: C(c.refColumnId) } : {}),
      })),
      ...(e.uniques ? { uniques } : {}),
      ...(e.indexes ? { indexes: e.indexes.map((x) => ({ ...x, columns: x.columns.map((ic) => ({ ...ic, columnId: C(ic.columnId) })) })) } : {}),
    };
  });
  const relationships = from.relationships.map((r) => ({ ...r, sourceId: E(r.sourceId), targetId: E(r.targetId) }));
  return { entities, relationships };
}

// ---------------- comparison helpers ----------------

const INT_RANK: Record<string, number> = { BOOLEAN: 0, TINYINT: 1, SMALLINT: 2, INT: 3, BIGINT: 4 };
const sizeNums = (s: string) => s.split(",").map((x) => Number(x.trim()));

/** Is changing the column type from `a` to `b` widening (no data can be lost)? */
export function typeChangeRisk(a: Column, b: Column, dialect: SqlDialect): { risk: Risk; why: Change["why"] } {
  const ta = a.type;
  const tb = b.type;
  if (ta in INT_RANK && tb in INT_RANK && ta !== "BOOLEAN" && tb !== "BOOLEAN")
    return INT_RANK[tb] >= INT_RANK[ta] ? { risk: "safe", why: undefined } : { risk: "danger", why: "narrowing" };
  const text = (t: string) => t === "VARCHAR" || t === "CHAR";
  if (text(ta) && (text(tb) || tb === "TEXT")) {
    if (tb === "TEXT") return { risk: "safe", why: undefined };
    const na = Number(sqlType(a, dialect).replace(/\D/g, ""));
    const nb = Number(sqlType(b, dialect).replace(/\D/g, ""));
    return nb >= na ? { risk: "safe", why: undefined } : { risk: "danger", why: "narrowing" };
  }
  if (ta === "DECIMAL" && tb === "DECIMAL") {
    const pa = sizeNums(sqlType(a, dialect).replace(/^[^(]*\(|\)$/g, ""));
    const pb = sizeNums(sqlType(b, dialect).replace(/^[^(]*\(|\)$/g, ""));
    const [p1, s1 = 0] = pa;
    const [p2, s2 = 0] = pb;
    return p2 - s2 >= p1 - s1 && s2 >= s1 ? { risk: "safe", why: undefined } : { risk: "danger", why: "narrowing" };
  }
  if (ta === "FLOAT" && tb === "DOUBLE") return { risk: "safe", why: undefined };
  if (ta in INT_RANK && ta !== "BOOLEAN" && (tb === "DECIMAL" || tb === "FLOAT" || tb === "DOUBLE")) return { risk: "caution", why: "typeChange" };
  if (tb === "TEXT" && ta !== "BLOB" && ta !== "JSON") return { risk: "caution", why: "typeChange" };
  return { risk: "danger", why: "typeChange" };
}

/** comparable form of a type: FLOAT(25–53) is what both databases store as a double (older imports wrote FLOAT(53)) */
const normType = (type: string, dialect: SqlDialect) => {
  const m = /^FLOAT\((\d+)\)$/.exec(type);
  return m && Number(m[1]) > 24 ? (dialect === "mysql" ? "DOUBLE" : "DOUBLE PRECISION") : type;
};

/** comparable form of a DEFAULT clause ('x' and x, now() and CURRENT_TIMESTAMP are the same) */
const normDefault = (c: Column, dialect: SqlDialect) => {
  let v = (defaultClause(c, dialect) ?? "").replace(/^DEFAULT /, "").trim();
  for (let prev = ""; prev !== v; ) {
    prev = v;
    if (/^\([\s\S]*\)$/.test(v) && !/^\([\s\S]*\)\s*\S[\s\S]*\([\s\S]*\)$/.test(v)) v = v.slice(1, -1).trim();
    if (/^'[\s\S]*'$/.test(v)) v = v.slice(1, -1);
  }
  if (/^(now\(\s*\)|CURRENT_TIMESTAMP(\(\s*\))?)$/i.test(v)) return "CURRENT_TIMESTAMP";
  return /^(TRUE|FALSE|NULL)$/i.test(v) ? v.toUpperCase() : v;
};

const nullable = (c: Column) => !(c.isNN || c.isPK);
const inlineUnique = (c: Column) => c.isUnique && !c.isPK;
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** what the database calls an inline UNIQUE: MySQL uses the column name, PostgreSQL `<table>_<col>_key` */
const inlineUniqueName = (table: string, col: string, dialect: SqlDialect) =>
  dialect === "mysql" ? col : `${table}_${col}_key`.slice(0, 63);
/** PostgreSQL names an unnamed primary key `<table>_pkey` */
const pkName = (table: string) => `${table}_pkey`.slice(0, 63);

// definitions without names: a name only counts when both sides chose it (see `pairUp`)
const uniqueSig = (u: PhysUnique) => u.columnIds.join(",");
/** databases restate CHECK expressions (MySQL adds backticks and parentheses): compare a loose form */
export const checkCore = (expr: string) => {
  let s = expr
    .replace(/[`"]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    // PostgreSQL adds casts to constants: (0)::numeric, 'a'::text, 'x'::character varying(10)
    .replace(/\((-?[\d.]+)\)::[a-z_][a-z_ ]*?(\(\d+(,\d+)?\))?(?=$|[\s),])/g, "$1")
    .replace(/('(?:[^']|'')*')::[a-z_][a-z_ ]*?(\(\d+(,\d+)?\))?(?=$|[\s),])/g, "$1");
  for (let prev = ""; prev !== s; ) {
    prev = s;
    if (s.startsWith("(") && s.endsWith(")")) {
      let depth = 0;
      let wraps = true;
      for (let i = 0; i < s.length - 1; i++) {
        if (s[i] === "(") depth++;
        else if (s[i] === ")") depth--;
        if (depth === 0) {
          wraps = false;
          break;
        }
      }
      if (wraps) s = s.slice(1, -1).trim();
    }
  }
  return s;
};
const checkSig = (c: PhysCheck) => checkCore(c.expression);
const indexSig = (x: PhysIndex) =>
  `${x.unique ? "U" : ""}:${x.columns.map((c) => `${c.columnId}${c.desc ? " d" : ""}${c.length ? `(${c.length})` : ""}`).join(",")}`;

/**
 * Pair old and new items by definition. A pair whose names were both chosen (typed, or read from the database)
 * and differ counts as dropped + added; a generated name never causes a change.
 */
function pairUp<X extends { name: string; given: boolean }>(xa: X[], xb: X[], sig: (x: X) => string) {
  const left = [...xa];
  const added: X[] = [];
  for (const b of xb) {
    const i = left.findIndex((a) => sig(a) === sig(b) && !(a.given && b.given && a.name !== b.name));
    if (i >= 0) left.splice(i, 1);
    else added.push(b);
  }
  return { gone: left, added };
}
const fkSig = (f: ForeignKey) =>
  `${f.table.id}:${f.cols.map((c) => c.id).join(",")}>${f.parent.id}:${f.refCols.map((c) => c.id).join(",")}:${f.onDelete ?? ""}:${f.onUpdate ?? ""}`;

const RANK: Record<Risk, number> = { safe: 0, caution: 1, danger: 2 };
const worst = (a: Risk, b: Risk): Risk => (RANK[b] > RANK[a] ? b : a);

// ---------------- diff ----------------

/**
 * Changes from `before` to `after`, and the ALTER script for `dialect`.
 * `header` / `notes`: comment lines on top of the script (already localized).
 */
export function diffSchemas(before: Model, after: Model, dialect: SqlDialect, header = "", notes: string[] = []): SchemaDiff {
  const A = physicalModel(before.entities, dialect, before.relationships);
  const B = physicalModel(after.entities, dialect, after.relationships);
  const q = (s: string) => quoteIdent(s, dialect);
  const str = (s: string) => quoteString(s, dialect);
  const my = dialect === "mysql";
  const aT = new Map(A.tables.map((t) => [t.entity.id, t]));
  const bT = new Map(B.tables.map((t) => [t.entity.id, t]));
  const changes: Change[] = [];
  const add = (c: Change) => changes.push(c);

  // statement buckets, in execution order
  const dropFk: string[] = [];
  const dropIdx: string[] = [];
  const dropPk: string[] = [];
  const renames: string[] = [];
  const colRenames: string[] = [];
  const dropTables: string[] = [];
  const createTables: string[] = [];
  const colAdds: string[] = [];
  const colAlters: string[] = [];
  const colDrops: string[] = [];
  const addPk: string[] = [];
  const addCons: string[] = [];
  const createIdx: string[] = [];
  const addFk: string[] = [];
  const comments: string[] = [];

  // -- tables
  for (const a of A.tables)
    if (!bT.has(a.entity.id)) {
      add({ kind: "table.drop", table: a.entity.name, risk: "danger", why: "dataLoss" });
      dropTables.push(`DROP TABLE ${a.qname};`);
    }
  for (const b of B.tables) {
    const a = aT.get(b.entity.id);
    if (!a) {
      add({ kind: "table.add", table: b.entity.name, risk: "safe" });
      createTables.push(createTableSql(b, dialect));
      for (const x of b.indexes) createIdx.push(createIndexSql(b, x, dialect));
      continue;
    }
    const ea = a.entity;
    const eb = b.entity;
    const tname = eb.name;
    if (a.qname !== b.qname) {
      add({ kind: "table.rename", table: tname, from: a.qname, to: b.qname, risk: "safe" });
      if (my) renames.push(`RENAME TABLE ${a.qname} TO ${b.qname};`);
      else {
        const sa = ea.schema?.trim() ?? "";
        const sb = eb.schema?.trim() ?? "";
        if (ea.name !== eb.name) renames.push(`ALTER TABLE ${a.qname} RENAME TO ${q(eb.name)};`);
        if (sa !== sb) {
          const mid = sa ? `${q(sa)}.${q(eb.name)}` : q(eb.name);
          renames.push(`ALTER TABLE ${mid} SET SCHEMA ${sb ? q(sb) : "public"};`);
        }
      }
    }
    // statements after the renames use the new name
    const T = b.qname;
    if (tableComment(ea) !== tableComment(eb)) {
      add({ kind: "table.comment", table: tname, from: tableComment(ea), to: tableComment(eb), risk: "safe" });
      comments.push(my ? `ALTER TABLE ${T} COMMENT = ${str(tableComment(eb))};` : `COMMENT ON TABLE ${T} IS ${tableComment(eb) ? str(tableComment(eb)) : "NULL"};`);
    }

    // -- columns
    const aCols = new Map(ea.columns.map((c) => [c.id, c]));
    const bCols = new Map(eb.columns.map((c) => [c.id, c]));
    for (const ca of ea.columns)
      if (!bCols.has(ca.id)) {
        add({ kind: "column.drop", table: tname, name: ca.name, risk: "danger", why: "dataLoss" });
        colDrops.push(`ALTER TABLE ${T} DROP COLUMN ${q(ca.name)};`);
      }
    for (const cb of eb.columns) {
      const ca = aCols.get(cb.id);
      if (!ca) {
        const noDefault = !nullable(cb) && !defaultClause(cb, dialect) && !isAutoIncrement(cb);
        add({ kind: "column.add", table: tname, name: cb.name, to: sqlType(cb, dialect), risk: noDefault ? "caution" : "safe", ...(noDefault ? { why: "notNullNoDefault" as const } : {}) });
        // the primary key is added separately (it may span old columns)
        colAdds.push(`ALTER TABLE ${T} ADD COLUMN ${columnDef({ ...cb, isUnique: false }, dialect)};`);
        if (inlineUnique(cb)) addCons.push(`ALTER TABLE ${T} ADD CONSTRAINT ${q(inlineUniqueName(eb.name, cb.name, dialect))} UNIQUE (${q(cb.name)});`);
        if (!my && cb.logicalName?.trim()) comments.push(`COMMENT ON COLUMN ${T}.${q(cb.name)} IS ${str(cb.logicalName.trim())};`);
        continue;
      }
      if (ca.name !== cb.name) {
        add({ kind: "column.rename", table: tname, name: cb.name, from: ca.name, to: cb.name, risk: "safe" });
        colRenames.push(`ALTER TABLE ${T} RENAME COLUMN ${q(ca.name)} TO ${q(cb.name)};`);
      }
      const typeA = sqlType(ca, dialect);
      const typeB = sqlType(cb, dialect);
      const typeChanged = normType(typeA, dialect) !== normType(typeB, dialect);
      const nullChanged = nullable(ca) !== nullable(cb);
      const defChanged = normDefault(ca, dialect) !== normDefault(cb, dialect);
      const aiChanged = isAutoIncrement(ca) !== isAutoIncrement(cb);
      const commentChanged = (ca.logicalName ?? "").trim() !== (cb.logicalName ?? "").trim();
      if (typeChanged) {
        const r = typeChangeRisk(ca, cb, dialect);
        add({ kind: "column.type", table: tname, name: cb.name, from: typeA, to: typeB, risk: r.risk, ...(r.why ? { why: r.why } : {}) });
      }
      if (nullChanged)
        add({ kind: "column.null", table: tname, name: cb.name, from: nullable(ca) ? "NULL" : "NOT NULL", to: nullable(cb) ? "NULL" : "NOT NULL", risk: nullable(cb) ? "safe" : "caution", ...(nullable(cb) ? {} : { why: "notNull" as const }) });
      if (defChanged)
        add({ kind: "column.default", table: tname, name: cb.name, from: defaultClause(ca, dialect)?.replace(/^DEFAULT /, "") ?? "", to: defaultClause(cb, dialect)?.replace(/^DEFAULT /, "") ?? "", risk: "safe" });
      if (aiChanged)
        add({ kind: "column.autoinc", table: tname, name: cb.name, from: String(isAutoIncrement(ca)), to: String(isAutoIncrement(cb)), risk: "caution", why: "identity" });
      if (commentChanged)
        add({ kind: "column.comment", table: tname, name: cb.name, from: ca.logicalName ?? "", to: cb.logicalName ?? "", risk: "safe" });
      if (my) {
        // MySQL restates the whole column (MODIFY keeps nothing that is not written)
        if (typeChanged || nullChanged || defChanged || aiChanged || commentChanged)
          colAlters.push(`ALTER TABLE ${T} MODIFY COLUMN ${columnDef({ ...cb, isUnique: false, isPK: false, isNN: !nullable(cb) }, dialect)};`);
      } else {
        const C = `ALTER TABLE ${T} ALTER COLUMN ${q(cb.name)}`;
        if (aiChanged && !isAutoIncrement(cb)) colAlters.push(`${C} DROP IDENTITY IF EXISTS;`);
        if (typeChanged) colAlters.push(`${C} TYPE ${typeB} USING ${q(cb.name)}::${typeB};`);
        if (defChanged) {
          const d = defaultClause(cb, dialect);
          colAlters.push(d ? `${C} SET ${d};` : `${C} DROP DEFAULT;`);
        }
        if (nullChanged) colAlters.push(`${C} ${nullable(cb) ? "DROP" : "SET"} NOT NULL;`);
        if (aiChanged && isAutoIncrement(cb)) colAlters.push(`${C} ADD GENERATED BY DEFAULT AS IDENTITY;`);
        if (commentChanged)
          comments.push(`COMMENT ON COLUMN ${T}.${q(cb.name)} IS ${cb.logicalName?.trim() ? str(cb.logicalName.trim()) : "NULL"};`);
      }
      if (inlineUnique(ca) !== inlineUnique(cb)) {
        add({ kind: "column.unique", table: tname, name: cb.name, from: String(inlineUnique(ca)), to: String(inlineUnique(cb)), risk: inlineUnique(cb) ? "caution" : "safe", ...(inlineUnique(cb) ? { why: "duplicates" as const } : {}) });
        if (inlineUnique(ca)) {
          const n = inlineUniqueName(ea.name, ca.name, dialect);
          dropIdx.push(my ? `ALTER TABLE ${a.qname} DROP INDEX ${q(n)};` : `ALTER TABLE ${a.qname} DROP CONSTRAINT ${q(n)};`);
        } else addCons.push(`ALTER TABLE ${T} ADD CONSTRAINT ${q(inlineUniqueName(eb.name, cb.name, dialect))} UNIQUE (${q(cb.name)});`);
      }
    }

    // -- primary key
    const pkA = ea.columns.filter((c) => c.isPK).map((c) => c.id);
    const pkB = eb.columns.filter((c) => c.isPK).map((c) => c.id);
    if (!sameList(pkA, pkB)) {
      const names = (e: Entity, ids: string[]) => ids.map((id) => e.columns.find((c) => c.id === id)?.name ?? "?").join(", ");
      add({ kind: "pk", table: tname, from: names(ea, pkA), to: names(eb, pkB), risk: "caution", why: "pk" });
      if (pkA.length) dropPk.push(my ? `ALTER TABLE ${a.qname} DROP PRIMARY KEY;` : `ALTER TABLE ${a.qname} DROP CONSTRAINT ${q(pkName(ea.name))};`);
      if (pkB.length) addPk.push(`ALTER TABLE ${T} ADD PRIMARY KEY (${eb.columns.filter((c) => c.isPK).map((c) => q(c.name)).join(", ")});`);
      // PostgreSQL: a column leaving the key keeps NOT NULL unless the model says otherwise
      if (!my)
        for (const id of pkA)
          if (!pkB.includes(id)) {
            const cb = bCols.get(id);
            if (cb && nullable(cb)) colAlters.push(`ALTER TABLE ${T} ALTER COLUMN ${q(cb.name)} DROP NOT NULL;`);
          }
    }

    // -- unique / check / index (matched by definition; names stay what the database has)
    const u = pairUp(a.uniques, b.uniques, uniqueSig);
    for (const x of u.gone) {
      add({ kind: "unique.drop", table: tname, name: x.name, from: x.columns.join(", "), risk: "safe" });
      dropIdx.push(my ? `ALTER TABLE ${a.qname} DROP INDEX ${q(x.name)};` : `ALTER TABLE ${a.qname} DROP CONSTRAINT ${q(x.name)};`);
    }
    for (const x of u.added) {
      add({ kind: "unique.add", table: tname, name: x.name, to: x.columns.join(", "), risk: "caution", why: "duplicates" });
      addCons.push(`ALTER TABLE ${T} ADD ${uniqueLine(x, dialect)};`);
    }
    const ck = pairUp(a.checks, b.checks, checkSig);
    for (const x of ck.gone) {
      add({ kind: "check.drop", table: tname, name: x.name, from: x.expression, risk: "safe" });
      dropIdx.push(my ? `ALTER TABLE ${a.qname} DROP CHECK ${q(x.name)};` : `ALTER TABLE ${a.qname} DROP CONSTRAINT ${q(x.name)};`);
    }
    for (const x of ck.added) {
      add({ kind: "check.add", table: tname, name: x.name, to: x.expression, risk: "caution", why: "existingRows" });
      addCons.push(`ALTER TABLE ${T} ADD ${checkLine(x, dialect)};`);
    }
    const ix = pairUp(a.indexes, b.indexes, indexSig);
    const schemaOf = (t: PhysTable) => t.entity.schema?.trim();
    for (const x of ix.gone) {
      add({ kind: "index.drop", table: tname, name: x.name, from: x.columns.map((c) => c.name).join(", "), risk: "safe" });
      dropIdx.push(my ? `DROP INDEX ${q(x.name)} ON ${a.qname};` : `DROP INDEX ${schemaOf(a) ? `${q(schemaOf(a) as string)}.` : ""}${q(x.name)};`);
    }
    for (const x of ix.added) {
      add({ kind: "index.add", table: tname, name: x.name, to: x.columns.map((c) => c.name).join(", "), risk: x.unique ? "caution" : "safe", ...(x.unique ? { why: "duplicates" as const } : {}) });
      createIdx.push(createIndexSql(b, x, dialect));
    }
  }

  // -- foreign keys (by definition; a table rename does not touch them)
  const fa = new Map(A.fks.map((f) => [fkSig(f), f]));
  const fb = new Map(B.fks.map((f) => [fkSig(f), f]));
  for (const [s, f] of fa)
    if (!fb.has(s)) {
      add({ kind: "fk.drop", table: f.table.name, name: f.name, from: `${f.cols.map((c) => c.name).join(", ")} → ${f.parent.name}`, risk: "safe" });
      const t = A.tables.find((x) => x.entity === f.table) as PhysTable;
      dropFk.push(my ? `ALTER TABLE ${t.qname} DROP FOREIGN KEY ${q(f.name)};` : `ALTER TABLE ${t.qname} DROP CONSTRAINT ${q(f.name)};`);
    }
  for (const [s, f] of fb)
    if (!fa.has(s)) {
      const isNew = !aT.has(f.table.id);
      add({ kind: "fk.add", table: f.table.name, name: f.name, to: `${f.cols.map((c) => c.name).join(", ")} → ${f.parent.name}`, risk: isNew ? "safe" : "caution", ...(isNew ? {} : { why: "orphans" as const }) });
      addFk.push(addFkSql(f, dialect));
    }

  const body = [
    ...dropFk,
    ...dropIdx,
    ...dropPk,
    ...renames,
    ...colRenames,
    ...dropTables,
    ...createTables,
    ...colAdds,
    ...colAlters,
    ...colDrops,
    ...addPk,
    ...addCons,
    ...createIdx,
    ...addFk,
    ...comments,
  ];
  const risk = changes.reduce<Risk>((r, c) => worst(r, c.risk), "safe");
  if (body.length === 0) return { changes, sql: "", risk };
  const schemas = B.schemas.filter((s) => !A.schemas.includes(s));
  const head = [...(header ? [header] : []), dialectTarget(dialect), ...notes.map((n) => `-- NOTE: ${n.replace(/\n/g, " ")}`), ""];
  const createSchemas = schemas.map((s) => (my ? `CREATE DATABASE IF NOT EXISTS ${q(s)} DEFAULT CHARACTER SET utf8mb4;` : `CREATE SCHEMA IF NOT EXISTS ${q(s)};`));
  // MySQL DDL commits each statement; PostgreSQL runs the whole script in one transaction
  const sql = my
    ? [...head, ...createSchemas, ...(createSchemas.length ? [""] : []), body.join("\n\n"), ""].join("\n")
    : [...head, "BEGIN;", "", ...createSchemas, ...(createSchemas.length ? [""] : []), body.join("\n\n"), "", "COMMIT;", ""].join("\n");
  return { changes, sql, risk };
}

export const RISK_ORDER: Risk[] = ["danger", "caution", "safe"];
