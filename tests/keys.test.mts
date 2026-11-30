// Parent key changes reach the children's FK columns (type, size, name, added / removed key columns),
// through identifying relationships to grandchildren, identically on every client. Run: npm test
import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);
const { applyOp } = await import(`${root}/src/components/erd/ops.ts`);
const { buildSql } = await import(`${root}/src/components/erd/sql.ts`);
const { validateDoc } = await import(`${root}/src/components/erd/validate.ts`);
const S = await import(`${root}/src/components/erd/sync.ts`);
const { PGlite } = await import(`${root}/node_modules/@electric-sql/pglite/dist/index.js`);

const col = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: "INT", size: "", isPK: false, isFK: false, isNN: true, isUnique: false, ...o });
const empty = { entities: [], relationships: [], nodePositions: {}, memos: [] };
const E = (doc: any, id: string) => doc.entities.find((e: any) => e.id === id);
const fks = (doc: any, id: string) => E(doc, id).columns.filter((c: any) => c.isFK).map((c: any) => `${c.name}:${c.type}${c.size ? `(${c.size})` : ""}${c.isPK ? ":pk" : ""}`);

// customer -> orders (non-identifying), orders -> order_item (identifying: order_id is part of the item key)
let doc: any = D.addEntity(empty, { id: "c", name: "customer", columns: [col("c1", "customer_id", { isPK: true })] }).doc;
doc = D.addEntity(doc, { id: "o", name: "orders", columns: [col("o1", "order_id", { isPK: true })] }).doc;
doc = D.addEntity(doc, { id: "i", name: "order_item", columns: [col("i1", "line_no", { isPK: true })] }).doc;
doc = applyOp(doc, "addRelationship", ["c", "o", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r1", fkColumnIds: ["of"] }, null]);
doc = applyOp(doc, "addRelationship", ["o", "i", "ONE_TO_MANY_IDENTIFYING", null, { relationshipId: "r2", fkColumnIds: ["if"] }, null]);
assert.deepEqual(fks(doc, "o"), ["customer_id:INT"]);
assert.deepEqual(fks(doc, "i"), ["order_id:INT:pk"]);

// type / size change follows
doc = applyOp(doc, "updateColumn", ["c", "c1", { type: "VARCHAR", size: "20" }]);
assert.deepEqual(fks(doc, "o"), ["customer_id:VARCHAR(20)"]);
doc = applyOp(doc, "updateColumn", ["o", "o1", { type: "BIGINT" }]);
assert.deepEqual(fks(doc, "i"), ["order_id:BIGINT:pk"], "identifying child");

// rename follows while the FK still has the parent column's name; a renamed FK keeps its own name
doc = applyOp(doc, "updateColumn", ["c", "c1", { name: "cust_no" }]);
assert.deepEqual(fks(doc, "o"), ["cust_no:VARCHAR(20)"]);
doc = applyOp(doc, "updateColumn", ["o", "of", { name: "buyer" }]);
doc = applyOp(doc, "updateColumn", ["c", "c1", { name: "customer_no" }]);
assert.deepEqual(fks(doc, "o"), ["buyer:VARCHAR(20)"]);

// a new key column of orders adds an FK column to order_item (composite key) - and further down the chain
doc = D.addEntity(doc, { id: "n", name: "item_note", columns: [col("n1", "note_id", { isPK: true })] }).doc;
doc = applyOp(doc, "addRelationship", ["i", "n", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r3", fkColumnIds: ["nf1", "nf2"] }, null]);
assert.deepEqual(fks(doc, "n"), ["line_no:INT", "order_id:BIGINT"]);
doc = applyOp(doc, "addColumn", ["o", { id: "o2", name: "order_date", type: "DATE", isPK: true, isNN: true }]);
assert.deepEqual(fks(doc, "i"), ["order_id:BIGINT:pk", "order_date:DATE:pk"]);
assert.deepEqual(fks(doc, "n"), ["line_no:INT", "order_id:BIGINT", "order_date:DATE"], "grandchild follows through the identifying relationship");
assert.equal(E(doc, "i").columns.find((c: any) => c.name === "order_date").id, D.fkColumnId("r2", "o2"), "deterministic id");
assert.equal(validateDoc(doc), null);
const pg = new PGlite();
await pg.exec(buildSql(doc.entities, "postgresql", "--", doc.relationships));
await pg.close();

// key column dropped (or no longer a key): its FK columns go, down the chain
let d2 = applyOp(doc, "updateColumn", ["o", "o2", { isPK: false }]);
assert.deepEqual(fks(d2, "i"), ["order_id:BIGINT:pk"]);
assert.deepEqual(fks(d2, "n"), ["line_no:INT", "order_id:BIGINT"]);
d2 = applyOp(doc, "deleteColumn", ["o", "o2"]);
assert.deepEqual(fks(d2, "n"), ["line_no:INT", "order_id:BIGINT"]);
// a removed FK column also leaves the child's indexes
let d3 = applyOp(doc, "updateEntity", ["n", { indexes: [{ id: "x", columns: [{ columnId: E(doc, "n").columns.find((c: any) => c.name === "order_date").id }] }] }]);
d3 = applyOp(d3, "deleteColumn", ["o", "o2"]);
assert.equal((E(d3, "n").indexes ?? []).length, 0);
assert.equal(validateDoc(d3), null);

// a relationship made when the parent had no key gets its FK once the key exists
let d4: any = D.addEntity(empty, { id: "p", name: "plan", columns: [col("p1", "name")] }).doc;
d4 = D.addEntity(d4, { id: "s", name: "subscription", columns: [col("s1", "sub_id", { isPK: true })] }).doc;
d4 = applyOp(d4, "addRelationship", ["p", "s", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "rp", fkColumnIds: [] }, null]);
assert.deepEqual(fks(d4, "s"), []);
d4 = applyOp(d4, "updateColumn", ["p", "p1", { isPK: true }]);
assert.deepEqual(fks(d4, "s"), ["name:INT"]);

// same result when replayed from JSON on another client, and undo restores parent and children together
const ops: [string, unknown[]][] = [
  ["updateColumn", ["c", "c1", { type: "BIGINT" }]],
  ["addColumn", ["o", { id: "o3", name: "branch", isPK: true, type: "INT" }]],
];
let a = doc;
let b = JSON.parse(JSON.stringify(doc));
for (const [op, args] of ops) {
  a = applyOp(a, op, args);
  b = applyOp(b, op, JSON.parse(JSON.stringify(args)));
}
assert.equal(S.docKey(a), S.docKey(b));
const step = S.diffDocs(doc, a);
assert.ok(step.some((e: any) => (e.parent ?? e.id) === "i") && step.some((e: any) => (e.parent ?? e.id) === "n"), "children are in the undo step");
assert.equal(S.docKey(S.applyPatch(a, S.invertPatch(step)).doc), S.docKey(doc));

console.log("key propagation tests: all passed");
