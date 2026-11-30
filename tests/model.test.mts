// Composite UNIQUE, CHECK, indexes, schemas and the SQL notes for rules the DDL cannot express.
// PostgreSQL output is executed on PGlite. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);
const { applyOp } = await import(`${root}/src/components/erd/ops.ts`);
const { buildSql } = await import(`${root}/src/components/erd/sql.ts`);
const { validateDoc, validateOp } = await import(`${root}/src/components/erd/validate.ts`);
const { sqlNotes } = await import(`${root}/src/components/erd/sql-notes.ts`);
const L = await import(`${root}/src/components/erd/lint.ts`);
const { PGlite } = await import(`${root}/node_modules/@electric-sql/pglite/dist/index.js`);

const col = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: "BIGINT", size: "", isPK: false, isFK: false, isNN: true, isUnique: false, ...o });
const empty = { entities: [], relationships: [], nodePositions: {}, memos: [] };
const E = (doc: any, id: string) => doc.entities.find((e: any) => e.id === id);

// users in schema core, order_line in schema sales with composite UNIQUE, CHECK and indexes
let doc: any = D.addEntity(empty, { id: "u", name: "users", columns: [col("u1", "user_id", { isPK: true })] }).doc;
doc = D.addEntity(doc, {
  id: "l",
  name: "order_line",
  columns: [
    col("l1", "line_id", { isPK: true }),
    col("l2", "order_no"),
    col("l3", "line_no"),
    col("l4", "price", { type: "DECIMAL", size: "10,2" }),
    col("l5", "sku", { type: "VARCHAR", size: "20" }),
  ],
}).doc;
doc = applyOp(doc, "addRelationship", ["u", "l", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r", fkColumnIds: ["l6"] }, null]);
const patchU = { schema: "core" };
const patchL = {
  schema: "sales",
  uniques: [{ id: "q1", columnIds: ["l2", "l3"] }],
  checks: [{ id: "k1", expression: "price >= 0" }, { id: "k2", name: "ck_line_no_positive", expression: "line_no > 0" }],
  indexes: [
    { id: "i1", columns: [{ columnId: "l5" }, { columnId: "l4", desc: true }] },
    { id: "i2", unique: true, name: "ux_line_sku_user", columns: [{ columnId: "l5" }, { columnId: "l6" }] },
  ],
};
assert.equal(validateOp(doc, "updateEntity", ["u", patchU]), null);
assert.equal(validateOp(doc, "updateEntity", ["l", patchL]), null);
assert.equal(validateOp(doc, "updateEntity", ["l", { uniques: [{ id: "x", columnIds: [5] }] }])?.code, "invalid");
doc = applyOp(doc, "updateEntity", ["u", patchU]);
doc = applyOp(doc, "updateEntity", ["l", patchL]);
assert.equal(validateDoc(doc), null);
assert.match(validateDoc({ ...doc, entities: doc.entities.map((e: any) => (e.id === "l" ? { ...e, uniques: [{ id: "q", columnIds: ["nope"] }] } : e)) }) ?? "", /unknown column nope/);

const pg = buildSql(doc.entities, "postgresql", "-- test", doc.relationships);
assert.match(pg, /CREATE SCHEMA IF NOT EXISTS "sales";/);
assert.match(pg, /CREATE TABLE "sales"\."order_line"/);
assert.match(pg, /CONSTRAINT "uq_order_line_order_no_line_no" UNIQUE \("order_no", "line_no"\)/);
assert.match(pg, /CONSTRAINT "ck_order_line_1" CHECK \(price >= 0\)/);
assert.match(pg, /CONSTRAINT "ck_line_no_positive" CHECK \(line_no > 0\)/);
assert.match(pg, /CREATE INDEX "ix_order_line_sku_price" ON "sales"\."order_line" \("sku", "price" DESC\);/);
assert.match(pg, /CREATE UNIQUE INDEX "ux_line_sku_user" ON "sales"\."order_line" \("sku", "user_id"\);/);
assert.match(pg, /REFERENCES "core"\."users" \("user_id"\)/);

async function runPg(sql: string, after = "") {
  const db = new PGlite();
  try {
    await db.exec(sql + "\n" + after);
    return db.query.bind(db);
  } finally {
    await db.close();
  }
}
const db = new PGlite();
await db.exec(pg);
await db.exec(`INSERT INTO core.users VALUES (1); INSERT INTO sales.order_line VALUES (1, 100, 1, 9.5, 'A', 1);`);
const idx = (await db.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'sales' ORDER BY indexname`)).rows as any[];
assert.ok(idx.some((r) => r.indexname === "ix_order_line_sku_price" && /price DESC/.test(r.indexdef)));
await assert.rejects(db.exec(`INSERT INTO sales.order_line VALUES (2, 100, 1, 1, 'B', 1);`), /duplicate key/, "composite UNIQUE");
await assert.rejects(db.exec(`INSERT INTO sales.order_line VALUES (3, 100, 2, -1, 'C', 1);`), /check constraint "ck_order_line_1"/, "CHECK");
await assert.rejects(db.exec(`INSERT INTO sales.order_line VALUES (4, 100, 0, 1, 'D', 1);`), /ck_line_no_positive/);
await assert.rejects(db.exec(`INSERT INTO sales.order_line VALUES (5, 101, 1, 1, 'A', 1);`), /duplicate key/, "unique index");
await db.close();
await runPg(buildSql(doc.entities, "postgresql", "--", doc.relationships)); // whole script runs twice-free

// MySQL shape (executed in mysql.test.mts when Docker is available)
const my = buildSql(doc.entities, "mysql", "-- test", doc.relationships);
assert.match(my, /CREATE DATABASE IF NOT EXISTS `sales`/);
assert.match(my, /CREATE TABLE `sales`\.`order_line`/);
assert.match(my, /CREATE INDEX `ix_order_line_sku_price` ON `sales`\.`order_line` \(`sku`, `price` DESC\);/);

// ---- MySQL prefix length on TEXT index columns ----
{
  let t: any = applyOp(doc, "updateColumn", ["l", "l5", { type: "TEXT" }]);
  t = applyOp(t, "updateEntity", ["l", { indexes: [{ id: "i1", columns: [{ columnId: "l5", length: 12 }, { columnId: "l4", desc: true }] }] }]);
  assert.match(buildSql(t.entities, "mysql", "--", t.relationships), /\(`sku`\(12\), `price` DESC\)/);
  assert.match(buildSql(t.entities, "postgresql", "--", t.relationships), /\("sku", "price" DESC\)/, "PostgreSQL ignores the prefix");
  assert.equal(L.lintDoc(t).some((p: any) => p.code === "lint.indexLongType"), false, "prefix satisfies the MySQL rule");
  const noPrefix = applyOp(t, "updateEntity", ["l", { indexes: [{ id: "i1", columns: [{ columnId: "l5" }] }] }]);
  assert.equal(L.lintDoc(noPrefix).some((p: any) => p.code === "lint.indexLongType"), true);
}

// ---- removing columns keeps constraints / indexes valid ----
let d2 = applyOp(doc, "deleteColumn", ["l", "l3"]);
assert.deepEqual(E(d2, "l").uniques[0].columnIds, ["l2"], "column dropped from the UNIQUE");
d2 = applyOp(d2, "deleteRelationship", ["r"]); // removes FK column l6, which is in ux_line_sku_user
assert.deepEqual(E(d2, "l").indexes.map((x: any) => x.columns.map((c: any) => c.columnId)), [["l5", "l4"], ["l5"]]);
d2 = applyOp(d2, "deleteColumn", ["l", "l5"]);
assert.deepEqual(E(d2, "l").indexes.map((x: any) => x.id), ["i1"], "an index left without columns is removed");
assert.equal(validateDoc(d2), null);
// round trip keeps everything
const back = D.deserialize(D.serialize(doc.entities, doc.relationships, doc.nodePositions, doc.memos));
assert.deepEqual(back.entities[1].indexes, patchL.indexes);
assert.equal(back.entities[0].schema, "core");

// ---- generated names fit PostgreSQL's 63-byte limit and stay unique ----
const longName = "주문상세내역관리테이블이름이아주길어서제한을넘는경우";
let d3: any = D.addEntity(empty, { id: "a", name: longName, columns: [col("a1", "첫번째컬럼", { isPK: true }), col("a2", "두번째컬럼"), col("a3", "세번째컬럼")] }).doc;
d3 = applyOp(d3, "updateEntity", ["a", { uniques: [{ id: "u1", columnIds: ["a2", "a3"] }, { id: "u2", columnIds: ["a3", "a2"] }] }]);
const longSql = buildSql(d3.entities, "postgresql", "--", []);
const names = [...longSql.matchAll(/CONSTRAINT "([^"]+)"/g)].map((m) => m[1]);
assert.equal(names.length, 2);
assert.notEqual(names[0], names[1]);
for (const n of names) assert.ok(new TextEncoder().encode(n).length <= 63, n);
await runPg(longSql);

// ---- lint ----
let d4 = applyOp(doc, "updateEntity", ["l", { uniques: [{ id: "q", columnIds: ["l1"] }], checks: [{ id: "c", name: "dup", expression: "" }], indexes: [{ id: "x", name: "DUP", columns: [] }] }]);
d4 = applyOp(d4, "updateColumn", ["l", "l5", { type: "TEXT" }]);
d4 = applyOp(d4, "updateEntity", ["l", { indexes: [{ id: "x", name: "DUP", columns: [{ columnId: "l5" }] }] }]);
const codes = L.lintDoc(d4).map((p: any) => p.code);
for (const c of ["lint.uniqueSameAsPk", "lint.emptyCheck", "lint.duplicateConstraintName", "lint.indexLongType"]) assert.ok(codes.includes(c), c);

// ---- notes for rules the DDL does not enforce ----
const samples = JSON.parse(readFileSync(new URL(`${root}/src/components/erd/data/samples.json`), "utf8"));
const member = D.deserialize(samples[1]);
const rollup = sqlNotes(member.entities, member.relationships, "rollup").map((n: any) => n.key);
const separate = sqlNotes(member.entities, member.relationships, "separate").map((n: any) => n.key);
assert.deepEqual(rollup, ["sqlNote.rollupExclusive", "sqlNote.rollupNotNull", "sqlNote.rollupNoDiscriminator", "sqlNote.rollupInclusive", "sqlNote.rollupNotNull", "sqlNote.arc"]);
assert.deepEqual(separate, ["sqlNote.separateExclusive", "sqlNote.arc"]);
assert.match(String(sqlNotes(member.entities, member.relationships, "separate")[1].vars.parents), /^member\.\S+, member\.\S+$/, "subtype ends named");
assert.deepEqual(sqlNotes(D.deserialize(samples[0]).entities, D.deserialize(samples[0]).relationships, "rollup"), [], "no notes without subtypes / arcs");
let arc: any = D.addEntity(empty, { id: "p1", name: "person", columns: [col("p", "person_id", { isPK: true })] }).doc;
arc = D.addEntity(arc, { id: "p2", name: "company", columns: [col("c", "company_id", { isPK: true })] }).doc;
arc = D.addEntity(arc, { id: "ac", name: "account", columns: [col("a", "account_id", { isPK: true })] }).doc;
arc = applyOp(arc, "addRelationship", ["p1", "ac", "ONE_TO_MANY_OPTIONAL", null, { relationshipId: "x1", fkColumnIds: ["f1"] }, null]);
arc = applyOp(arc, "addRelationship", ["p2", "ac", "ONE_TO_MANY_OPTIONAL", null, { relationshipId: "x2", fkColumnIds: ["f2"] }, null]);
arc = applyOp(arc, "setExclusiveArc", ["x1", ["x2"], "arc1"]);
const arcNotes = sqlNotes(arc.entities, arc.relationships, "rollup");
assert.deepEqual(arcNotes, [{ key: "sqlNote.arc", vars: { child: "account", parents: "person, company" } }]);
assert.match(buildSql(arc.entities, "mysql", "--", arc.relationships, ["note text"]), /^-- NOTE: note text$/m, "notes become SQL comments");

console.log("modeling (unique / check / index / schema / notes) tests: all passed");
