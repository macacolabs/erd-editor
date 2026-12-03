// ERD checks for the Problems panel. Pure: (doc) -> problems; quick fixes are described, applied by the caller.
import type { Doc, Entity } from "./types";

export type Severity = "error" | "warning" | "info";

export type QuickFix =
  | { kind: "addPk"; entityId: string }
  | { kind: "dropColumn"; entityId: string; subtypeId?: string; columnId: string }
  | { kind: "addDiscriminator"; entityId: string; name: string };

export interface Problem {
  id: string;
  severity: Severity;
  /** i18n key + vars */
  code: string;
  vars: Record<string, string | number>;
  entityId?: string;
  relationshipId?: string;
  /** where, e.g. "orders.customer_id" */
  where: string;
  fix?: QuickFix;
}

const findSubtype = (e: Entity, id: string) => (e.subtypeGroups ?? []).some((g) => g.subtypes.some((x) => x.id === id));

const NUMERIC = new Set(["INT", "BIGINT", "SMALLINT", "TINYINT", "DECIMAL", "FLOAT", "DOUBLE"]);
/** A typed default that clearly cannot fit the type: words for numbers, anything but 0/1/TRUE/FALSE for booleans.
 *  Keywords, function calls and quoted/parenthesized values are left to the database. */
function badDefault(type: string, raw: string | undefined): boolean {
  const v = (raw ?? "").trim();
  if (!v || /^(NULL|TRUE|FALSE|CURRENT_\w+|LOCAL\w+)$/i.test(v) || /^[A-Za-z_][\w.]*\s*\([\s\S]*\)$/.test(v)) return false;
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith("(") && v.endsWith(")"))) return false;
  const num = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(v);
  if (NUMERIC.has(type)) return !num;
  if (type === "BOOLEAN") return !/^[01]$/.test(v);
  return false;
}

const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
const hasSpace = (s: string) => /\s/.test(s);

function columnsOf(e: Entity) {
  const own = e.columns.map((c) => ({ c, subtypeId: undefined as string | undefined, owner: e.name }));
  const sub = (e.subtypeGroups ?? []).flatMap((g) =>
    g.subtypes.flatMap((s) => s.columns.map((c) => ({ c, subtypeId: s.id as string | undefined, owner: `${e.name}.${s.name}` }))),
  );
  return [...own, ...sub];
}

export function lintDoc(doc: Pick<Doc, "entities" | "relationships">): Problem[] {
  const out: Problem[] = [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const push = (p: Omit<Problem, "id">) => out.push({ ...p, id: `${p.code}:${p.where}:${out.length}` });

  // duplicate entity names
  const names = new Map<string, number>();
  for (const e of doc.entities) names.set(e.name.toLowerCase(), (names.get(e.name.toLowerCase()) ?? 0) + 1);

  for (const e of doc.entities) {
    if (!e.name.trim()) push({ severity: "error", code: "lint.emptyEntityName", vars: {}, entityId: e.id, where: "?" });
    else if ((names.get(e.name.toLowerCase()) ?? 0) > 1)
      push({ severity: "error", code: "lint.duplicateEntity", vars: { name: e.name }, entityId: e.id, where: e.name });
    if (hasSpace(e.name)) push({ severity: "warning", code: "lint.spaceInName", vars: { name: e.name }, entityId: e.id, where: e.name });

    if (!e.columns.some((c) => c.isPK))
      push({ severity: "warning", code: "lint.noPk", vars: { name: e.name }, entityId: e.id, where: e.name, fix: { kind: "addPk", entityId: e.id } });

    // auto increment: integer only; MySQL also wants it indexed and only one per table
    const autos = e.columns.filter((c) => c.autoIncrement);
    for (const c of autos) {
      const where = `${e.name}.${c.name}`;
      if (!["INT", "BIGINT", "SMALLINT", "TINYINT"].includes(c.type))
        push({ severity: "warning", code: "lint.autoIncNotInteger", vars: { name: c.name, type: c.type || "?" }, entityId: e.id, where });
      else if (!c.isPK && !c.isUnique)
        push({ severity: "warning", code: "lint.autoIncNotKey", vars: { name: c.name }, entityId: e.id, where });
    }
    if (autos.length > 1)
      push({ severity: "warning", code: "lint.autoIncMultiple", vars: { name: e.name, n: autos.length }, entityId: e.id, where: e.name });

    // UNIQUE / CHECK / index definitions
    const colById = new Map(e.columns.map((c) => [c.id, c]));
    const pkKey = e.columns.filter((c) => c.isPK).map((c) => c.id).sort().join(",");
    const cnames = new Map<string, number>();
    for (const x of [...(e.uniques ?? []), ...(e.checks ?? []), ...(e.indexes ?? [])])
      if (x.name?.trim()) cnames.set(x.name.trim().toLowerCase(), (cnames.get(x.name.trim().toLowerCase()) ?? 0) + 1);
    for (const [n, k] of cnames)
      if (k > 1) push({ severity: "error", code: "lint.duplicateConstraintName", vars: { name: n }, entityId: e.id, where: `${e.name}.${n}` });
    for (const u of e.uniques ?? []) {
      const label = u.name || u.columnIds.map((id) => colById.get(id)?.name ?? "?").join(", ");
      if (u.columnIds.length === 0) push({ severity: "warning", code: "lint.emptyUnique", vars: {}, entityId: e.id, where: e.name });
      else if (pkKey && [...u.columnIds].sort().join(",") === pkKey)
        push({ severity: "info", code: "lint.uniqueSameAsPk", vars: { name: label }, entityId: e.id, where: `${e.name} (${label})` });
    }
    for (const ck of e.checks ?? [])
      if (!ck.expression.trim()) push({ severity: "warning", code: "lint.emptyCheck", vars: {}, entityId: e.id, where: e.name });
    for (const x of e.indexes ?? []) {
      if (x.columns.length === 0) push({ severity: "warning", code: "lint.emptyIndex", vars: {}, entityId: e.id, where: e.name });
    }
    // index columns with a prefix length are fine for TEXT / BLOB (JSON still cannot be indexed directly)
    const keyed = [
      ...(e.uniques ?? []).flatMap((u) => u.columnIds.map((columnId) => ({ columnId, length: undefined as number | undefined }))),
      ...(e.indexes ?? []).flatMap((x) => x.columns),
    ];
    const flagged = new Set<string>();
    for (const k of keyed) {
      const c = colById.get(k.columnId);
      if (!c || flagged.has(c.id)) continue;
      const needs = c.type === "JSON" || (["TEXT", "BLOB"].includes(c.type) && !k.length);
      if (needs) flagged.add(c.id);
      if (needs)
        push({ severity: "warning", code: "lint.indexLongType", vars: { name: c.name, type: c.type }, entityId: e.id, where: `${e.name}.${c.name}` });
    }

    const seen = new Map<string, number>();
    for (const c of e.columns) seen.set(c.name.toLowerCase(), (seen.get(c.name.toLowerCase()) ?? 0) + 1);
    for (const [n, k] of seen)
      if (k > 1) push({ severity: "error", code: "lint.duplicateColumn", vars: { name: n }, entityId: e.id, where: `${e.name}.${n}` });

    for (const { c, subtypeId, owner } of columnsOf(e)) {
      const where = `${owner}.${c.name || "?"}`;
      if (!c.name.trim()) push({ severity: "error", code: "lint.emptyColumnName", vars: {}, entityId: e.id, where });
      if (!c.type) push({ severity: "error", code: "lint.noType", vars: { name: c.name }, entityId: e.id, where });
      else if (badDefault(c.type, c.defaultValue))
        push({ severity: "warning", code: "lint.badDefault", vars: { name: c.name, value: (c.defaultValue ?? "").trim(), type: c.type }, entityId: e.id, where });
      if (c.isFK) {
        const ref = c.refEntityId ? byId.get(c.refEntityId) : undefined;
        const refCol = ref?.columns.find((x) => x.id === c.refColumnId);
        if (!ref || !refCol)
          push({
            severity: "error",
            code: "lint.brokenFk",
            vars: { name: c.name },
            entityId: e.id,
            where,
            fix: { kind: "dropColumn", entityId: e.id, subtypeId, columnId: c.id },
          });
        else {
          const linked = doc.relationships.some(
            (r) => r.sourceId === ref.id && r.targetId === e.id && (r.targetSubtypeId ?? undefined) === subtypeId,
          );
          if (!linked) push({ severity: "warning", code: "lint.fkWithoutRelationship", vars: { name: c.name, ref: ref.name }, entityId: e.id, where });
          if (refCol.type && c.type && (refCol.type !== c.type || (refCol.size || "") !== (c.size || "")))
            push({
              severity: "warning",
              code: "lint.fkTypeMismatch",
              vars: { name: c.name, type: `${c.type}${c.size ? `(${c.size})` : ""}`, refType: `${refCol.type}${refCol.size ? `(${refCol.size})` : ""}` },
              entityId: e.id,
              where,
            });
        }
      }
    }

    for (const g of e.subtypeGroups ?? []) {
      if (g.subtypes.length < 2)
        push({ severity: "info", code: "lint.singleSubtype", vars: { group: g.name }, entityId: e.id, where: `${e.name} · ${g.name}` });
      if (g.exclusive && !e.columns.some((c) => c.name === g.name))
        push({
          severity: "info",
          code: "lint.noDiscriminator",
          vars: { group: g.name },
          entityId: e.id,
          where: `${e.name} · ${g.name}`,
          fix: { kind: "addDiscriminator", entityId: e.id, name: g.name },
        });
    }
  }

  for (const r of doc.relationships) {
    const s = byId.get(r.sourceId);
    const t = byId.get(r.targetId);
    if (!s || !t) {
      push({ severity: "error", code: "lint.danglingRelationship", vars: {}, relationshipId: r.id, where: r.id });
      continue;
    }
    // SET NULL needs NULL-able FK columns (MySQL refuses the table, PostgreSQL fails on delete)
    if (r.onDelete === "SET NULL" || r.onUpdate === "SET NULL") {
      const cols = [...t.columns, ...(t.subtypeGroups ?? []).flatMap((g) => g.subtypes.flatMap((x) => x.columns))].filter(
        (c) => c.isFK && c.refEntityId === s.id && (!c.fkRelationshipId || c.fkRelationshipId === r.id),
      );
      const nn = cols.find((c) => c.isNN || c.isPK);
      if (nn) push({ severity: "warning", code: "lint.setNullNotNull", vars: { name: nn.name }, relationshipId: r.id, where: `${s.name} → ${t.name}` });
    }
    if (r.onDelete === "SET DEFAULT" || r.onUpdate === "SET DEFAULT")
      push({ severity: "info", code: "lint.setDefaultMysql", vars: {}, relationshipId: r.id, where: `${s.name} → ${t.name}` });
    if ((r.sourceSubtypeId && !findSubtype(s, r.sourceSubtypeId)) || (r.targetSubtypeId && !findSubtype(t, r.targetSubtypeId)))
      push({ severity: "error", code: "lint.danglingRelationship", vars: {}, relationshipId: r.id, where: `${s.name} → ${t.name}` });
  }

  return out.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
}
