// Turn supertype/subtype entities into plain tables for DDL export (local extension).
import type { Column, Entity, Relationship } from "./types";
import { sharesFk } from "./doc.ts";

/**
 * - `rollup`: one table per supertype; subtype attributes become NULL-able columns of it
 *   (the discriminator column, e.g. 회원구분, tells the subtypes apart).
 * - `separate`: supertype table plus one table per subtype; each subtype table's PK is the supertype's PK
 *   and also an FK to it. Lines drawn from a single subtype then reference that subtype's table.
 */
export type SubtypeMode = "rollup" | "separate";

export function hasSubtypes(entities: Entity[]) {
  return entities.some((e) => e.subtypeGroups?.some((g) => g.subtypes.length > 0));
}

const subtypeTag = (col: Column, subtype: string) => `${col.logicalName?.trim() || col.name} [${subtype}]`;

function rollup(entities: Entity[]): Entity[] {
  return entities.map((e) => {
    if (!e.subtypeGroups?.length) return e;
    const names = new Set(e.columns.map((c) => c.name));
    const extra: Column[] = [];
    for (const g of e.subtypeGroups)
      for (const st of g.subtypes)
        for (const c of st.columns) {
          if (names.has(c.name)) continue; // shared FK added by several subtypes, or a duplicate name
          names.add(c.name);
          extra.push({ ...c, isPK: false, isNN: false, logicalName: subtypeTag(c, st.name) });
        }
    const { subtypeGroups: _drop, ...rest } = e;
    void _drop;
    return { ...rest, columns: [...e.columns, ...extra] };
  });
}

function separate(entities: Entity[], relationships: Relationship[]): Entity[] {
  const out: Entity[] = [];
  /** supertype pk column id -> copied column id, per subtype id */
  const pkCopy = new Map<string, Map<string, string>>();
  for (const e of entities) {
    const { subtypeGroups, ...base } = e;
    out.push(base);
    for (const g of subtypeGroups ?? [])
      for (const st of g.subtypes) {
        const map = new Map<string, string>();
        const pks = e.columns
          .filter((c) => c.isPK)
          .map((c): Column => {
            const id = `${st.id}:${c.id}`;
            map.set(c.id, id);
            return { ...c, id, isPK: true, isFK: true, isNN: true, isUnique: false, refEntityId: e.id, refColumnId: c.id };
          });
        pkCopy.set(st.id, map);
        const own = st.columns.filter((c) => !pks.some((p) => p.name === c.name));
        out.push({
          id: st.id,
          name: st.name,
          logicalName: st.logicalName,
          description: `${e.name} ${g.name}${g.exclusive ? "" : " (inclusive)"}`,
          color: e.color,
          columns: [...pks, ...own],
        });
      }
  }
  // An FK whose relationships all start at one subtype references that subtype's table instead.
  const subtypeOwner = new Map<string, string>(); // subtype id -> owning table id (entity or the subtype itself)
  for (const e of entities) for (const g of e.subtypeGroups ?? []) for (const st of g.subtypes) subtypeOwner.set(st.id, e.id);
  const retarget = (table: Entity): Entity => {
    const childEntityId = subtypeOwner.get(table.id) ?? table.id;
    const childSubtype = subtypeOwner.has(table.id) ? table.id : undefined;
    let changed = false;
    const columns = table.columns.map((c) => {
      if (!c.isFK || !c.refEntityId || c.id.startsWith(`${table.id}:`)) return c;
      const tagged = c.fkRelationshipId ? relationships.find((r) => r.id === c.fkRelationshipId) : undefined;
      const rels = tagged
        ? relationships.filter((r) => r.id === tagged.id || sharesFk(r, tagged))
        : relationships.filter((r) => r.sourceId === c.refEntityId && r.targetId === childEntityId && r.targetSubtypeId === childSubtype);
      const sources = new Set(rels.map((r) => r.sourceSubtypeId));
      const [only] = [...sources];
      const copy = only ? pkCopy.get(only)?.get(c.refColumnId ?? "") : undefined;
      if (sources.size !== 1 || !only || !copy) return c;
      changed = true;
      return { ...c, refEntityId: only, refColumnId: copy };
    });
    return changed ? { ...table, columns } : table;
  };
  return out.map(retarget);
}

export function toPhysical(entities: Entity[], relationships: Relationship[], mode: SubtypeMode): Entity[] {
  return mode === "rollup" ? rollup(entities) : separate(entities, relationships);
}
