import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const L = await import(`${root}/src/components/erd/lint.ts`);
const col = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: o.type ?? "BIGINT", size: o.size ?? "", isPK: !!o.pk, isFK: !!o.fk, isNN: true, isUnique: false, ...(o.ref ?? {}) });
const ent = (id: string, name: string, columns: any[], extra: any = {}) => ({ id, name, logicalName: "", description: "", color: "#000", columns, ...extra });
const codes = (doc: any) => L.lintDoc(doc).map((p: any) => p.code);

// clean doc -> no problems
const clean = {
  entities: [ent("a", "customer", [col("a1", "customer_id", { pk: true })]), ent("b", "orders", [col("b1", "order_id", { pk: true }), col("b2", "customer_id", { fk: true, ref: { refEntityId: "a", refColumnId: "a1" } })])],
  relationships: [{ id: "r", sourceId: "a", targetId: "b", type: "ONE_TO_MANY_NON_IDENTIFYING" }],
};
assert.deepEqual(codes(clean), []);

// each rule
const bad = {
  entities: [
    ent("a", "customer", [col("a1", "customer_id", { pk: true })]),
    ent("c", "Customer", [col("c1", "x"), col("c2", "X"), col("c3", "", { type: "" })]),
    ent("d", "my table", [col("d1", "id", { pk: true }), col("d2", "gone_id", { fk: true, ref: { refEntityId: "zz", refColumnId: "q" } }), col("d3", "customer_id", { fk: true, type: "INT", ref: { refEntityId: "a", refColumnId: "a1" } })],
      { subtypeGroups: [{ id: "g", name: "구분", exclusive: true, subtypes: [{ id: "s", name: "S", logicalName: "", columns: [] }] }] }),
  ],
  relationships: [{ id: "r2", sourceId: "a", targetId: "nope", type: "ONE_TO_MANY_NON_IDENTIFYING" }],
};
const got = codes(bad);
for (const c of ["lint.duplicateEntity", "lint.noPk", "lint.duplicateColumn", "lint.emptyColumnName", "lint.noType", "lint.spaceInName",
  "lint.brokenFk", "lint.fkWithoutRelationship", "lint.fkTypeMismatch", "lint.singleSubtype", "lint.noDiscriminator", "lint.danglingRelationship"])
  assert.ok(got.includes(c), `expected ${c}`);
// errors sort first
const sev = L.lintDoc(bad).map((p: any) => p.severity);
assert.deepEqual([...sev].sort((x: string, y: string) => ["error", "warning", "info"].indexOf(x) - ["error", "warning", "info"].indexOf(y)), sev);
// fixes present
const fixes = L.lintDoc(bad).filter((p: any) => p.fix).map((p: any) => p.fix.kind).sort();
assert.deepEqual(fixes, ["addDiscriminator", "addPk", "dropColumn"]);
console.log("lint tests: all passed");
