// Modeling rules that the generated DDL does not enforce, shown next to the SQL (and as comments in the file).
// Pure: (entities, relationships, mode) -> notes as i18n keys + vars.
import type { Entity, Relationship } from "./types";
import type { SubtypeMode } from "./subtype-physical";

export interface SqlNote {
  key: string;
  vars: Record<string, string | number>;
}

export function sqlNotes(entities: Entity[], relationships: Relationship[], mode: SubtypeMode): SqlNote[] {
  const out: SqlNote[] = [];
  for (const e of entities)
    for (const g of e.subtypeGroups ?? []) {
      if (g.subtypes.length === 0) continue;
      const vars = { entity: e.name, group: g.name };
      if (mode === "rollup") {
        const discriminator = e.columns.some((c) => c.name === g.name);
        if (!discriminator) out.push({ key: "sqlNote.rollupNoDiscriminator", vars });
        else if (g.exclusive) out.push({ key: "sqlNote.rollupExclusive", vars });
        if (!g.exclusive) out.push({ key: "sqlNote.rollupInclusive", vars });
        const required = g.subtypes.flatMap((s) => s.columns.filter((c) => c.isNN).map((c) => `${s.name}.${c.name}`));
        if (required.length) out.push({ key: "sqlNote.rollupNotNull", vars: { ...vars, columns: required.join(", ") } });
      } else if (g.exclusive) out.push({ key: "sqlNote.separateExclusive", vars });
    }
  const byId = new Map(entities.map((e) => [e.id, e]));
  const arcs = new Map<string, Relationship[]>();
  for (const r of relationships) if (r.exclusiveArcId) arcs.set(r.exclusiveArcId, [...(arcs.get(r.exclusiveArcId) ?? []), r]);
  for (const rels of arcs.values()) {
    if (rels.length < 2) continue;
    const child = byId.get(rels[0].targetId)?.name ?? "?";
    const label = (r: Relationship) => {
      const e = byId.get(r.sourceId);
      const st = e?.subtypeGroups?.flatMap((g) => g.subtypes).find((x) => x.id === r.sourceSubtypeId);
      return st ? `${e?.name}.${st.name}` : (e?.name ?? "?");
    };
    const parents = rels.map(label).join(", ");
    out.push({ key: "sqlNote.arc", vars: { child, parents } });
  }
  return out;
}
