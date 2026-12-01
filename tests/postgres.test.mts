// Reads real pg_dump output back and runs ALTER scripts on a real PostgreSQL server running in Docker.
// Skipped unless PG_TEST_CONTAINER names a running container, e.g.
//   docker run -d --name erd-pg-test -e POSTGRES_PASSWORD=erdtest postgres:17-alpine
//   PG_TEST_CONTAINER=erd-pg-test npm test postgres
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const container = process.env.PG_TEST_CONTAINER;
if (!container) {
  console.log("postgres tests: skipped (set PG_TEST_CONTAINER)");
  process.exit(0);
}
const D = await import(`${root}/src/components/erd/doc.ts`);
const P = await import(`${root}/src/components/erd/subtype-physical.ts`);
const { buildSql } = await import(`${root}/src/components/erd/sql.ts`);
const { importDdl } = await import(`${root}/src/components/erd/ddl-import.ts`);
const { diffSchemas, matchByName } = await import(`${root}/src/components/erd/schema-diff.ts`);

const run = (args: string[], input?: string) => {
  const r = spawnSync("docker", ["exec", "-i", container!, ...args], { input, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr || `exit ${r.status}`);
  return r.stdout.trim();
};
const psql = (db: string, sql: string) => run(["psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-At", "-q"], sql);
const fresh = () => psql("postgres", "DROP DATABASE IF EXISTS erd_t; CREATE DATABASE erd_t;");
const dump = () => run(["pg_dump", "-U", "postgres", "--schema-only", "--no-owner", "--no-privileges", "erd_t"]);
const ddl = (entities: any[], rels: any[] = []) => buildSql(entities, "postgresql", "-- test", rels);
const readBack = (onto: any) => {
  const r = importDdl(dump(), "db");
  assert.equal(r.dialect, "postgresql");
  return { r, model: matchByName({ entities: r.file.entities.map((e: any) => e.entity), relationships: r.file.relationships }, onto) };
};

for (let i = 0; ; i++) {
  try {
    psql("postgres", "SELECT 1;");
    break;
  } catch (e) {
    if (i > 60) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---- pg_dump of an exported model reads back with no differences ----
const samples = JSON.parse(readFileSync(new URL(`${root}/src/components/erd/data/samples.json`), "utf8"));
for (const [i, f] of samples.entries()) {
  const d = D.deserialize(f);
  for (const tables of P.hasSubtypes(d.entities) ? (["rollup", "separate"] as const).map((m) => P.toPhysical(d.entities, d.relationships, m)) : [d.entities]) {
    const model = { entities: tables, relationships: d.relationships };
    fresh();
    psql("erd_t", ddl(tables, d.relationships));
    const { r, model: fromDb } = readBack(model);
    assert.deepEqual(r.warnings, [], `sample ${i}: dump read without warnings`);
    assert.deepEqual(diffSchemas(fromDb, model, "postgresql").changes, [], `sample ${i}: database = diagram`);
  }
}

// ---- schemas, constraints, indexes, comments, identity ----
const k = (id: string, name: string, type: string, o: any = {}) => ({ id, name, logicalName: o.ln ?? "", type, size: o.size ?? "", isPK: !!o.pk, isFK: !!o.fk, isNN: !!o.pk || !!o.nn, isUnique: !!o.uq, ...(o.def !== undefined ? { defaultValue: o.def } : {}), ...(o.ai ? { autoIncrement: true } : {}), ...(o.ref ?? {}) });
const before: any = {
  entities: [
    { id: "u", name: "users", schema: "core", logicalName: "회원", description: "", color: "", columns: [k("u1", "id", "INT", { pk: true, ai: true }), k("u2", "email", "VARCHAR", { size: "100", nn: true, uq: true, ln: "이메일" }), k("u3", "nick", "VARCHAR", { size: "50", def: "anon" }), k("u4", "legacy", "TEXT"), k("u5", "joined", "DATETIME", { def: "CURRENT_TIMESTAMP" })],
      indexes: [{ id: "i0", columns: [{ columnId: "u5", desc: true }] }] },
    { id: "o", name: "orders", logicalName: "", description: "", color: "", columns: [k("o1", "id", "BIGINT", { pk: true }), k("o2", "user_id", "INT", { fk: true, nn: true, ref: { refEntityId: "u", refColumnId: "u1", fkRelationshipId: "r1" } }), k("o3", "code", "VARCHAR", { size: "40" }), k("o4", "price", "DECIMAL", { size: "10,2", def: "0" })],
      uniques: [{ id: "q0", columnIds: ["o2", "o3"] }] },
  ],
  relationships: [{ id: "r1", sourceId: "u", targetId: "o", type: "ONE_TO_MANY_NON_IDENTIFYING", onDelete: "CASCADE" }],
};
fresh();
psql("erd_t", ddl(before.entities, before.relationships));
{
  const { r, model } = readBack(before);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(diffSchemas(model, before, "postgresql").changes, [], "schema, comments, UNIQUE, DESC index, identity, FK action");
}

// ---- ALTER on rows, then the database reads back equal to the new model ----
const after: any = structuredClone(before);
{
  const [u, o] = after.entities;
  u.name = "members";
  u.columns[1].name = "mail";
  u.columns[1].size = "200";
  u.columns[2].isNN = true;
  u.columns.splice(3, 1);
  u.columns.push(k("u6", "grade", "VARCHAR", { size: "5", nn: true, def: "A", ln: "등급" }));
  u.indexes.push({ id: "i1", columns: [{ columnId: "u3" }] });
  o.columns[3].size = "12,2";
  o.checks = [{ id: "c", expression: "price >= 0" }];
  o.uniques = [];
  after.relationships[0].onDelete = "SET NULL";
  o.columns[1].isNN = false;
}
psql("erd_t", `INSERT INTO core.users (email, nick, legacy) VALUES ('a@x', 'abc', 'l');
INSERT INTO orders VALUES (1, 1, 'c1', 9.5);`);
const alter = diffSchemas(before, after, "postgresql").sql;
psql("erd_t", alter);
assert.equal(psql("erd_t", "SELECT mail || '/' || nick || '/' || grade FROM core.members; SELECT price FROM orders;"), "a@x/abc/A\n9.50", "rows kept");
{
  const { model } = readBack(after);
  const left = diffSchemas(model, after, "postgresql").changes;
  // PostgreSQL restates the CHECK as `price >= (0)::numeric`: still the same constraint
  assert.deepEqual(left, [], JSON.stringify(left));
}
psql("postgres", "DROP DATABASE erd_t;");
console.log("postgres execution tests: all passed");
