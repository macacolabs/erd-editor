// Executes generated MySQL DDL on a real MySQL 8 server running in Docker.
// Skipped unless MYSQL_TEST_CONTAINER names a running container, e.g.
//   docker run -d --name erd-mysql-test -e MYSQL_ROOT_PASSWORD=erdtest mysql:8.4
//   MYSQL_TEST_CONTAINER=erd-mysql-test npm test mysql
// (MYSQL_TEST_PASSWORD defaults to "erdtest".)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const container = process.env.MYSQL_TEST_CONTAINER;
if (!container) {
  console.log("mysql tests: skipped (set MYSQL_TEST_CONTAINER)");
  process.exit(0);
}
const password = process.env.MYSQL_TEST_PASSWORD ?? "erdtest";
const D = await import(`${root}/src/components/erd/doc.ts`);
const { applyOp } = await import(`${root}/src/components/erd/ops.ts`);
const { buildSql } = await import(`${root}/src/components/erd/sql.ts`);
const P = await import(`${root}/src/components/erd/subtype-physical.ts`);
const { importDdl } = await import(`${root}/src/components/erd/ddl-import.ts`);
const { diffSchemas, matchByName } = await import(`${root}/src/components/erd/schema-diff.ts`);

/** Run SQL in a fresh database; returns stdout (tab separated, no headers). Throws with MySQL's error text. */
let n = 0;
function mysql(sql: string): string {
  const db = `erd_t${++n}`;
  const script = `DROP DATABASE IF EXISTS ${db}; CREATE DATABASE ${db} CHARACTER SET utf8mb4; USE ${db};\n${sql}\nDROP DATABASE ${db};`;
  const r = spawnSync("docker", ["exec", "-i", container!, "mysql", "--default-character-set=utf8mb4", "-uroot", `-p${password}`, "-N", "-B"], { input: script, encoding: "utf8" });
  const err = (r.stderr ?? "").split("\n").filter((l) => l && !l.includes("Using a password")).join("\n");
  if (r.status !== 0) throw new Error(err || `mysql exited ${r.status}`);
  return r.stdout.trim();
}
/** run a script as is (no scratch database) */
function mysqlRaw(sql: string): string {
  const r = spawnSync("docker", ["exec", "-i", container!, "mysql", "--default-character-set=utf8mb4", "-uroot", `-p${password}`, "-N", "-B"], { input: sql, encoding: "utf8" });
  const err = (r.stderr ?? "").split("\n").filter((l) => l && !l.includes("Using a password")).join("\n");
  if (r.status !== 0) throw new Error(err || `mysql exited ${r.status}`);
  return r.stdout.trim();
}
function mysqldump(db: string): string {
  const r = spawnSync("docker", ["exec", container!, "mysqldump", "--default-character-set=utf8mb4", "-uroot", `-p${password}`, "--no-data", "--skip-comments", db], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}
const ddl = (entities: any[], rels: any[] = []) => buildSql(entities, "mysql", "-- test", rels);

// wait for the server inside the container to accept connections
for (let i = 0; ; i++) {
  try {
    mysql("SELECT 1;");
    break;
  } catch (e) {
    if (i > 60) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---- bundled samples, both subtype conversions ----
const samples = JSON.parse(readFileSync(new URL(`${root}/src/components/erd/data/samples.json`), "utf8"));
for (const [i, f] of samples.entries()) {
  const d = D.deserialize(f);
  const variants = P.hasSubtypes(d.entities) ? (["rollup", "separate"] as const).map((m) => P.toPhysical(d.entities, d.relationships, m)) : [d.entities];
  for (const tables of variants) {
    const out = mysql(`${ddl(tables, d.relationships)}\nSELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE();`);
    assert.equal(Number(out), tables.length, `sample ${i}: every table created`);
  }
}

// ---- defaults and auto increment ----
const c = (name: string, type: string, def: string, o: any = {}) => ({ id: name, name, logicalName: "", type, size: o.size ?? "", isPK: !!o.pk, isFK: false, isNN: !!o.nn, isUnique: false, defaultValue: def, autoIncrement: !!o.ai });
const item = { id: "t", name: "item", logicalName: "품목", description: "", color: "", columns: [
  c("id", "BIGINT", "", { pk: true, ai: true }),
  c("status", "VARCHAR", "READY", { size: "20", nn: true }),
  c("note", "VARCHAR", "it's", { size: "20" }),
  c("qty", "INT", "0", { nn: true }),
  c("price", "DECIMAL", "1.50"),
  c("active", "BOOLEAN", "TRUE"),
  c("created_at", "DATETIME", "CURRENT_TIMESTAMP", { nn: true }),
  c("code", "VARCHAR", "'X1'", { size: "5" }),
  c("body", "TEXT", "hello"),
  c("meta", "JSON", "'{}'"),
  c("ref", "UUID", "uuid()"),
]};
const row = mysql(`${ddl([item])}\nINSERT INTO item () VALUES (); INSERT INTO item () VALUES ();\nSELECT id, status, note, qty, price, active, created_at IS NOT NULL, code, body, meta, LENGTH(ref) FROM item ORDER BY id;`);
const [r1, r2] = row.split("\n").map((l) => l.split("\t"));
assert.deepEqual(r1, ["1", "READY", "it's", "0", "1.50", "1", "1", "X1", "hello", "{}", "36"]);
assert.equal(r2[0], "2", "AUTO_INCREMENT numbers rows");

// ---- FK constraints ----
const col = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: "BIGINT", size: "", isPK: false, isFK: false, isNN: true, isUnique: false, ...o });
const empty = { entities: [], relationships: [], nodePositions: {}, memos: [] };
let doc: any = D.addEntity(empty, { id: "u", name: "users", columns: [col("u1", "user_id", { isPK: true })] }).doc;
doc = D.addEntity(doc, { id: "o", name: "orders", columns: [col("o1", "order_id", { isPK: true })] }).doc;
doc = applyOp(doc, "addRelationship", ["u", "o", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r1", fkColumnIds: ["f1"] }, null]);
doc = applyOp(doc, "addRelationship", ["u", "o", "ONE_TO_MANY_OPTIONAL", null, { relationshipId: "r2", fkColumnIds: ["f2"] }, null]);
doc = applyOp(doc, "updateColumn", ["o", "f1", { name: "created_by" }]);
doc = applyOp(doc, "updateColumn", ["o", "f2", { name: "approved_by" }]);
doc = applyOp(doc, "updateRelationshipFkActions", ["r1", { onDelete: "CASCADE" }]);
doc = applyOp(doc, "updateRelationshipFkActions", ["r2", { onDelete: "SET NULL", onUpdate: "CASCADE" }]);
const fkSql = ddl(doc.entities, doc.relationships);
const fkOut = mysql(`${fkSql}
SELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema = DATABASE();
INSERT INTO users VALUES (1), (2);
INSERT INTO orders VALUES (10, 1, 2), (11, 2, 2);
DELETE FROM users WHERE user_id = 2;
SELECT order_id, created_by, IFNULL(approved_by, 'NULL') FROM orders ORDER BY order_id;`);
assert.deepEqual(fkOut.split("\n"), ["2", "10\t1\tNULL"], "two constraints; CASCADE removed order 11, SET NULL cleared approved_by of order 10");
assert.throws(() => mysql(`${fkSql}\nINSERT INTO users VALUES (1); INSERT INTO orders VALUES (10, 1, 99);`), /foreign key constraint fails/, "approved_by enforced");

// composite FK in parent key order, child columns in another order
let c2: any = D.addEntity(empty, { id: "p", name: "line_parent", columns: [col("pa", "order_no", { isPK: true }), col("pb", "line_no", { isPK: true })] }).doc;
c2 = D.addEntity(c2, { id: "c", name: "line_note", columns: [col("c1", "note_id", { isPK: true })] }).doc;
c2 = applyOp(c2, "addRelationship", ["p", "c", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "rc", fkColumnIds: ["ka", "kb"] }, null]);
c2 = applyOp(c2, "moveColumn", ["c", 2, 1]);
const cSql = ddl(c2.entities, c2.relationships);
assert.equal(mysql(`${cSql}\nINSERT INTO line_parent VALUES (1, 2); INSERT INTO line_note VALUES (5, 2, 1); SELECT COUNT(*) FROM line_note;`), "1");
assert.throws(() => mysql(`${cSql}\nINSERT INTO line_parent VALUES (1, 2); INSERT INTO line_note VALUES (5, 1, 2);`), /foreign key constraint fails/);

// self reference and a cycle between two tables (created with FOREIGN_KEY_CHECKS off)
let cyc: any = D.addEntity(empty, { id: "a", name: "dept", columns: [col("a1", "dept_id", { isPK: true })] }).doc;
cyc = D.addEntity(cyc, { id: "b", name: "emp", columns: [col("b1", "emp_id", { isPK: true })] }).doc;
cyc = applyOp(cyc, "addRelationship", ["a", "b", "ONE_TO_MANY_OPTIONAL", null, { relationshipId: "x1", fkColumnIds: ["k1"] }, null]);
cyc = applyOp(cyc, "addRelationship", ["b", "a", "ONE_TO_MANY_OPTIONAL", null, { relationshipId: "x2", fkColumnIds: ["k2"] }, null]);
cyc = applyOp(cyc, "addRelationship", ["b", "b", "ONE_TO_MANY_OPTIONAL", null, { relationshipId: "x3", fkColumnIds: ["k3"] }, null]);
assert.equal(mysql(`${ddl(cyc.entities, cyc.relationships)}\nSELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema = DATABASE();`), "3");

// ---- schemas (databases), composite UNIQUE, CHECK, indexes with DESC ----
let m: any = D.addEntity(empty, { id: "u", name: "users", columns: [col("u1", "user_id", { isPK: true })] }).doc;
m = D.addEntity(m, {
  id: "l",
  name: "order_line",
  columns: [col("l1", "line_id", { isPK: true }), col("l2", "order_no"), col("l3", "line_no"), col("l4", "price", { type: "DECIMAL", size: "10,2" }), col("l5", "sku", { type: "VARCHAR", size: "20" })],
}).doc;
m = applyOp(m, "addRelationship", ["u", "l", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r", fkColumnIds: ["l6"] }, null]);
m = applyOp(m, "updateEntity", ["u", { schema: "erd_core" }]);
m = applyOp(m, "updateEntity", [
  "l",
  {
    schema: "erd_sales",
    uniques: [{ id: "q1", columnIds: ["l2", "l3"] }],
    checks: [{ id: "k1", expression: "price >= 0" }],
    indexes: [{ id: "i1", columns: [{ columnId: "l5" }, { columnId: "l4", desc: true }] }, { id: "i2", unique: true, columns: [{ columnId: "l5" }, { columnId: "l6" }] }],
  },
]);
const reset = "DROP DATABASE IF EXISTS erd_sales; DROP DATABASE IF EXISTS erd_core;"; // referencing schema first
const mSql = `${reset}\n${ddl(m.entities, m.relationships)}`;
const ix = mysql(`${mSql}
INSERT INTO erd_core.users VALUES (1);
INSERT INTO erd_sales.order_line VALUES (1, 100, 1, 9.5, 'A', 1);
SELECT index_name, GROUP_CONCAT(CONCAT(column_name, ':', collation) ORDER BY seq_in_index) FROM information_schema.statistics
 WHERE table_schema = 'erd_sales' AND index_name LIKE 'i%' OR (table_schema = 'erd_sales' AND index_name LIKE 'ux%') GROUP BY index_name ORDER BY index_name;
${reset}`);
assert.deepEqual(ix.split("\n"), ["ix_order_line_sku_price\tsku:A,price:D", "ux_order_line_sku_user_id\tsku:A,user_id:A"], "index columns, order and DESC");
assert.throws(() => mysql(`${mSql}\nINSERT INTO erd_core.users VALUES (1); INSERT INTO erd_sales.order_line VALUES (1, 100, 1, 1, 'A', 1), (2, 100, 1, 1, 'B', 1);`), /Duplicate entry/, "composite UNIQUE");
assert.throws(() => mysql(`${mSql}\nINSERT INTO erd_core.users VALUES (1); INSERT INTO erd_sales.order_line VALUES (1, 100, 1, -1, 'A', 1);`), /Check constraint 'ck_order_line_1' is violated/, "CHECK");
assert.throws(() => mysql(`${mSql}\nINSERT INTO erd_sales.order_line VALUES (1, 100, 1, 1, 'A', 9);`), /foreign key constraint fails/, "FK across schemas");
mysql(reset);

// TEXT index with a prefix length
{
  let t: any = applyOp(m, "updateColumn", ["l", "l5", { type: "TEXT" }]);
  t = applyOp(t, "updateEntity", ["l", { uniques: [], indexes: [{ id: "i1", columns: [{ columnId: "l5", length: 12 }] }] }]);
  const out = mysql(`${reset}
${ddl(t.entities, t.relationships)}
SELECT sub_part FROM information_schema.statistics WHERE table_schema = 'erd_sales' AND index_name LIKE 'ix%';
${reset}`);
  assert.equal(out, "12");
}

// ---- mysqldump of an exported model reads back with no differences ----
for (const [i, f] of samples.entries()) {
  const d = D.deserialize(f);
  const tables = P.hasSubtypes(d.entities) ? P.toPhysical(d.entities, d.relationships, "rollup") : d.entities;
  const model = { entities: tables, relationships: d.relationships };
  mysqlRaw(`DROP DATABASE IF EXISTS erd_dump; CREATE DATABASE erd_dump CHARACTER SET utf8mb4; USE erd_dump;
${ddl(tables, d.relationships)}`);
  const r = importDdl(mysqldump("erd_dump"), "db");
  mysqlRaw("DROP DATABASE erd_dump;");
  assert.equal(r.dialect, "mysql");
  assert.deepEqual(r.warnings, [], `sample ${i}: dump read without warnings`);
  const fromDb = matchByName({ entities: r.file.entities.map((e: any) => e.entity), relationships: r.file.relationships }, model);
  assert.deepEqual(diffSchemas(fromDb, model, "mysql").changes, [], `sample ${i}: database = diagram`);
}

// ---- ALTER script on a database with rows ----
{
  const k = (id: string, name: string, type: string, o: any = {}) => ({ id, name, logicalName: o.ln ?? "", type, size: o.size ?? "", isPK: !!o.pk, isFK: !!o.fk, isNN: !!o.pk || !!o.nn, isUnique: !!o.uq, ...(o.def !== undefined ? { defaultValue: o.def } : {}), ...(o.ai ? { autoIncrement: true } : {}), ...(o.ref ?? {}) });
  const before = {
    entities: [
      { id: "u", name: "users", logicalName: "", description: "", color: "", columns: [k("u1", "id", "INT", { pk: true, ai: true }), k("u2", "email", "VARCHAR", { size: "100", nn: true }), k("u3", "nick", "VARCHAR", { size: "50" }), k("u4", "legacy", "TEXT")] },
      { id: "o", name: "orders", logicalName: "", description: "", color: "", columns: [k("o1", "id", "BIGINT", { pk: true }), k("o2", "user_id", "INT", { fk: true, nn: true, ref: { refEntityId: "u", refColumnId: "u1", fkRelationshipId: "r1" } }), k("o3", "code", "VARCHAR", { size: "40" })] },
    ],
    relationships: [{ id: "r1", sourceId: "u", targetId: "o", type: "ONE_TO_MANY_NON_IDENTIFYING" }],
  };
  const after: any = structuredClone(before);
  const [u, o] = after.entities;
  u.name = "members";
  u.columns[1].name = "mail";
  u.columns[1].size = "200";
  u.columns[2].isNN = true;
  u.columns[2].defaultValue = "x";
  u.columns.splice(3, 1);
  u.columns.push(k("u5", "grade", "VARCHAR", { size: "5", nn: true, def: "A", ln: "등급" }));
  u.indexes = [{ id: "i", columns: [{ columnId: "u3" }] }];
  u.checks = [{ id: "c", expression: "char_length(nick) > 0" }];
  o.columns[2].isUnique = true;
  after.relationships[0].onDelete = "CASCADE";
  const alter = diffSchemas(before, after, "mysql").sql;
  const out = mysql(`${ddl(before.entities, before.relationships)}
INSERT INTO users (email, nick, legacy) VALUES ('a@x', 'abc', 'l');
INSERT INTO orders VALUES (1, 1, 'c1');
${alter}
SELECT GROUP_CONCAT(column_name ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'members';
SELECT CONCAT(mail, '/', nick, '/', grade) FROM members;
SELECT delete_rule FROM information_schema.referential_constraints WHERE constraint_schema = DATABASE();`);
  assert.deepEqual(out.split("\n"), ["id,mail,nick,grade", "a@x/abc/A", "CASCADE"]);
  // the database after the script reads back equal to the new model
  mysqlRaw(`DROP DATABASE IF EXISTS erd_dump; CREATE DATABASE erd_dump; USE erd_dump;
${ddl(before.entities, before.relationships)}
${alter}`);
  const r = importDdl(mysqldump("erd_dump"), "db");
  mysqlRaw("DROP DATABASE erd_dump;");
  const fromDb = matchByName({ entities: r.file.entities.map((e: any) => e.entity), relationships: r.file.relationships }, after);
  const left = diffSchemas(fromDb, after, "mysql").changes;
  // MySQL keeps the index it made for the old FK; everything else matches
  assert.deepEqual(left.map((c: any) => c.kind), [], JSON.stringify(left));
}

console.log("mysql execution tests: all passed");
