// FK constraints as their own model: several FKs to one table, composite FK order, ON DELETE / ON UPDATE,
// older files without FK links. PostgreSQL output is executed on a real engine (PGlite). Run: npm test
import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);
const { applyOp } = await import(`${root}/src/components/erd/ops.ts`);
const { buildSql } = await import(`${root}/src/components/erd/sql.ts`);
const { validateDoc } = await import(`${root}/src/components/erd/validate.ts`);
const L = await import(`${root}/src/components/erd/lint.ts`);
const { PGlite } = await import(`${root}/node_modules/@electric-sql/pglite/dist/index.js`);

const col = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: "BIGINT", size: "", isPK: false, isFK: false, isNN: true, isUnique: false, ...o });
const empty = { entities: [], relationships: [], nodePositions: {}, memos: [] };
const ent = (doc: any, id: string, name: string, columns: any[]) => D.addEntity(doc, { id, name, columns }).doc;
const E = (doc: any, id: string) => doc.entities.find((e: any) => e.id === id);
const fkCols = (doc: any, id: string) => E(doc, id).columns.filter((c: any) => c.isFK);
async function runPg(sql: string, after = "") {
  const pg = new PGlite();
  try {
    await pg.exec(sql + "\n" + after);
  } finally {
    await pg.close();
  }
}
const pgSql = (doc: any) => buildSql(doc.entities, "postgresql", "-- test", doc.relationships);
const mySql = (doc: any) => buildSql(doc.entities, "mysql", "-- test", doc.relationships);

// ---- two FKs from orders to users stay two constraints ----
let doc: any = ent(empty, "u", "users", [col("u1", "user_id", { isPK: true, isUnique: true })]);
doc = ent(doc, "o", "orders", [col("o1", "order_id", { isPK: true, isUnique: true })]);
doc = applyOp(doc, "addRelationship", ["u", "o", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r1", fkColumnIds: ["f1"] }, null]);
doc = applyOp(doc, "addRelationship", ["u", "o", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r2", fkColumnIds: ["f2"] }, null]);
assert.deepEqual(fkCols(doc, "o").map((c: any) => [c.id, c.name, c.fkRelationshipId]), [["f1", "user_id", "r1"], ["f2", "users_user_id", "r2"]]);
doc = applyOp(doc, "updateColumn", ["o", "f1", { name: "created_by" }]);
doc = applyOp(doc, "updateColumn", ["o", "f2", { name: "approved_by" }]);
assert.equal(validateDoc(doc), null);
let sql = pgSql(doc);
assert.match(sql, /ADD CONSTRAINT "fk_orders_users" FOREIGN KEY \("created_by"\) REFERENCES "users" \("user_id"\);/);
assert.match(sql, /ADD CONSTRAINT "fk_orders_users_2" FOREIGN KEY \("approved_by"\) REFERENCES "users" \("user_id"\);/);
assert.doesNotMatch(sql, /FOREIGN KEY \("created_by", "approved_by"\)/, "never merged into one composite FK");
await runPg(sql, `INSERT INTO users VALUES (1), (2); INSERT INTO orders VALUES (10, 1, 2);`);
await assert.rejects(runPg(sql, `INSERT INTO users VALUES (1); INSERT INTO orders VALUES (10, 1, 99);`), /foreign key/, "approved_by is enforced on its own");
assert.equal((mySql(doc).match(/FOREIGN KEY/g) ?? []).length, 2);

// relationship changes touch only their own columns
doc = applyOp(doc, "updateRelationshipSides", ["r2", { childOptional: true }, []]);
assert.equal(E(doc, "o").columns.find((c: any) => c.id === "f2").isNN, false);
assert.equal(E(doc, "o").columns.find((c: any) => c.id === "f1").isNN, true);
doc = applyOp(doc, "deleteRelationship", ["r1"]);
assert.deepEqual(fkCols(doc, "o").map((c: any) => c.name), ["approved_by"], "deleting one FK keeps the other");

// ---- ON DELETE / ON UPDATE ----
doc = applyOp(doc, "updateRelationshipFkActions", ["r2", { onDelete: "SET NULL", onUpdate: "CASCADE" }]);
sql = pgSql(doc);
assert.match(sql, /FOREIGN KEY \("approved_by"\) REFERENCES "users" \("user_id"\) ON DELETE SET NULL ON UPDATE CASCADE;/);
assert.match(mySql(doc), /REFERENCES `users` \(`user_id`\) ON DELETE SET NULL ON UPDATE CASCADE/);
await runPg(
  sql,
  `INSERT INTO users VALUES (1); INSERT INTO orders VALUES (10, 1);
   DELETE FROM users WHERE user_id = 1;
   DO $$ BEGIN IF (SELECT approved_by FROM orders WHERE order_id = 10) IS NOT NULL THEN RAISE EXCEPTION 'SET NULL did not run'; END IF; END $$;`,
);
doc = applyOp(doc, "updateRelationshipFkActions", ["r2", { onDelete: null }]);
assert.equal(doc.relationships[0].onDelete, undefined, "null clears the action");
assert.equal(doc.relationships[0].onUpdate, "CASCADE");
// lint: SET NULL on a NOT NULL FK
doc = applyOp(doc, "updateRelationshipFkActions", ["r2", { onDelete: "SET NULL" }]);
doc = applyOp(doc, "updateColumn", ["o", "f2", { isNN: true }]);
assert.ok(L.lintDoc(doc).some((p: any) => p.code === "lint.setNullNotNull"));
// survives a save / load round trip
const back = D.deserialize(D.serialize(doc.entities, doc.relationships, doc.nodePositions, doc.memos));
assert.equal(back.relationships[0].onDelete, "SET NULL");
assert.equal(back.entities[1].columns.find((c: any) => c.id === "f2").fkRelationshipId, "r2");

// ---- composite FK: constraint order follows the parent key, whatever the child column order ----
let c2: any = ent(empty, "p", "line_parent", [col("pa", "order_no", { isPK: true }), col("pb", "line_no", { isPK: true })]);
c2 = ent(c2, "c", "line_note", [col("c1", "note_id", { isPK: true })]);
c2 = applyOp(c2, "addRelationship", ["p", "c", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "rc", fkColumnIds: ["ka", "kb"] }, null]);
c2 = applyOp(c2, "moveColumn", ["c", 2, 1]); // child: note_id, line_no, order_no
assert.deepEqual(E(c2, "c").columns.map((c: any) => c.name), ["note_id", "line_no", "order_no"]);
const csql = pgSql(c2);
assert.match(csql, /FOREIGN KEY \("order_no", "line_no"\) REFERENCES "line_parent" \("order_no", "line_no"\)/);
await runPg(csql, `INSERT INTO line_parent VALUES (1, 2); INSERT INTO line_note VALUES (5, 2, 1);`);
await assert.rejects(runPg(csql, `INSERT INTO line_parent VALUES (1, 2); INSERT INTO line_note VALUES (5, 1, 2);`), /foreign key/, "pairs matched correctly");

// ---- a plain column with the FK's name becomes the FK (keeps its id) ----
let p3: any = ent(empty, "a", "customer", [col("a1", "customer_id", { isPK: true })]);
p3 = ent(p3, "b", "invoice", [col("b1", "invoice_id", { isPK: true }), col("b2", "customer_id")]);
p3 = applyOp(p3, "addRelationship", ["a", "b", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r", fkColumnIds: ["new"] }, null]);
assert.deepEqual(E(p3, "b").columns.map((c: any) => [c.id, c.name, c.isFK, c.fkRelationshipId]), [["b1", "invoice_id", false, undefined], ["b2", "customer_id", true, "r"]]);

// ---- older documents: FK columns without a link ----
const legacy: any = {
  entities: [
    { id: "u", name: "users", logicalName: "", description: "", color: "#000", columns: [col("u1", "id", { isPK: true })] },
    { id: "o", name: "orders", logicalName: "", description: "", color: "#000", columns: [col("o1", "id", { isPK: true }), col("x1", "user_id", { isFK: true, refEntityId: "u", refColumnId: "u1" })] },
  ],
  relationships: [{ id: "rr", sourceId: "u", targetId: "o", type: "ONE_TO_MANY_NON_IDENTIFYING" }],
  nodePositions: {},
  memos: [],
};
const linked = D.linkLegacyFks(legacy);
assert.equal(E(linked, "o").columns[1].fkRelationshipId, "rr");
assert.equal(D.linkLegacyFks(linked), linked, "idempotent");
// untagged columns referencing the same parent column twice become two constraints
const twice = structuredClone(legacy);
twice.entities[1].columns.push(col("x2", "user_id2", { isFK: true, refEntityId: "u", refColumnId: "u1" }));
assert.equal((buildSql(twice.entities, "postgresql", "--", twice.relationships).match(/ADD CONSTRAINT/g) ?? []).length, 2);
await runPg(buildSql(twice.entities, "postgresql", "--", twice.relationships));

// ---- lines from two subtypes of one supertype into one child share one FK ----
let s: any = ent(empty, "m", "member", [col("mk", "member_id", { isPK: true })]);
s = D.addSubtypeGroup(s, "m", { id: "g", name: "kind", subtypeId: "s1" }).doc;
s = D.addSubtype(s, "m", "g", { id: "s2" }).doc;
s = ent(s, "q", "coupon", [col("q1", "coupon_id", { isPK: true })]);
s = applyOp(s, "addRelationship", ["m", "q", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "ra", fkColumnIds: ["fa"] }, { sourceSubtypeId: "s1" }]);
s = applyOp(s, "addRelationship", ["m", "q", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "rb", fkColumnIds: ["fb"] }, { sourceSubtypeId: "s2" }]);
assert.deepEqual(fkCols(s, "q").map((c: any) => c.id), ["fa"], "one shared FK column");
s = applyOp(s, "deleteRelationship", ["ra"]);
assert.deepEqual(fkCols(s, "q").map((c: any) => [c.id, c.fkRelationshipId]), [["fa", "rb"]], "handed over to the remaining line");
s = applyOp(s, "deleteRelationship", ["rb"]);
assert.equal(fkCols(s, "q").length, 0);

// ---- connecting two entities never takes away the child's own primary key ----
const two = () => D.addEntity(D.addEntity(empty, { id: "e1", columns: [D.defaultIdColumn("k1")] }).doc, { id: "e2", columns: [D.defaultIdColumn("k2")] }).doc;
const link = (d: any, type: string, from = "e1", to = "e2", rid = "r") => applyOp(d, "addRelationship", [from, to, type, null, { relationshipId: rid, fkColumnIds: [`f_${rid}`] }, null]);
const shape = (d: any, id: string) => E(d, id).columns.map((c: any) => [c.name, c.isPK, c.isFK]);
for (const type of ["ONE_TO_MANY_NON_IDENTIFYING", "ONE_TO_MANY_OPTIONAL", "ONE_TO_ONE_NON_IDENTIFYING"]) {
  const d = link(two(), type);
  assert.deepEqual(shape(d, "e2"), [["id", true, false], ["Entity1_id", false, true]], type);
  assert.ok(!L.lintDoc(d).some((p: any) => p.code === "lint.noPk"));
  assert.match(pgSql(d), /CREATE TABLE "Entity2" \([^;]*PRIMARY KEY \("id"\)/);
  await runPg(pgSql(d), `INSERT INTO "Entity1" VALUES (1); INSERT INTO "Entity2" VALUES (1, 1), (2, 1);`);
}
// identifying 1:N: the parent key joins the child's own key, so one parent can have many children
const ident = link(two(), "ONE_TO_MANY_IDENTIFYING");
assert.deepEqual(shape(ident, "e2"), [["id", true, false], ["Entity1_id", true, true]]);
await runPg(pgSql(ident), `INSERT INTO "Entity1" VALUES (1); INSERT INTO "Entity2" VALUES (1, 1), (2, 1);`);
// identifying 1:1: the shared key is the point
assert.deepEqual(shape(link(two(), "ONE_TO_ONE_IDENTIFYING"), "e2"), [["id", true, true]]);
// a junction table whose key columns were typed first: both become FKs, no duplicates
let jn: any = ent(empty, "o", "orders", [col("o1", "order_code", { isPK: true })]);
jn = ent(jn, "m", "menu", [col("m1", "menu_code", { isPK: true })]);
jn = ent(jn, "x", "order_menu", [col("x1", "order_code", { isPK: true }), col("x2", "menu_code", { isPK: true })]);
jn = link(link(jn, "ONE_TO_MANY_IDENTIFYING", "o", "x", "ro"), "ONE_TO_MANY_IDENTIFYING", "m", "x", "rm");
assert.deepEqual(shape(jn, "x"), [["order_code", true, true], ["menu_code", true, true]]);
// the reported FK columns carry the names they got
assert.deepEqual(D.addRelationship(two(), "e1", "e2", "ONE_TO_MANY_NON_IDENTIFYING").fkColumnsAdded.map((c: any) => c.name), ["Entity1_id"]);
assert.equal(D.defaultIdColumn().isUnique, false, "PRIMARY KEY is enough");

// ---- a shared key (1:1 identifying) that stops being one: the child keeps its key, the FK moves to its own column ----
const shared = () => link(two(), "ONE_TO_ONE_IDENTIFYING");
for (const [patch, fkIsPk] of [[{ identifying: false }, false], [{ childOptional: true }, false], [{ childCardinality: "many" }, true]] as const) {
  const d = applyOp(shared(), "updateRelationshipSides", ["r", patch, ["nf"]]);
  assert.deepEqual(shape(d, "e2"), [["id", true, false], ["Entity1_id", fkIsPk, true]], JSON.stringify(patch));
  assert.deepEqual(E(d, "e2").columns.map((c: any) => [c.id, c.fkRelationshipId, c.refEntityId]), [["k2", undefined, undefined], ["nf", "r", "e1"]]);
  assert.equal(validateDoc(d), null);
  await runPg(pgSql(d), `INSERT INTO "Entity1" VALUES (1); INSERT INTO "Entity2" VALUES (1, 1), (2, 1);`);
}
// a child with another key column needs no split: the FK just leaves the key
let wide: any = applyOp(link(two(), "ONE_TO_MANY_IDENTIFYING"), "updateRelationshipSides", ["r", { identifying: false }, ["nf"]]);
assert.deepEqual(shape(wide, "e2"), [["id", true, false], ["Entity1_id", false, true]]);
// changing the type replaces the stored sides too, so the line is drawn as the new type
wide = D.updateRelationshipType(shared(), "r", "ONE_TO_MANY_NON_IDENTIFYING", ["nf"]).doc;
assert.deepEqual(D.relationshipSides(wide.relationships[0]), D.sidesFromType("ONE_TO_MANY_NON_IDENTIFYING"));
assert.deepEqual(shape(wide, "e2"), [["id", true, false], ["Entity1_id", false, true]]);

console.log("FK model tests: all passed");
