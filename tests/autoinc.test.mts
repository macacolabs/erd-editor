import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const L = await import(`${root}/src/components/erd/lint.ts`);
const Sql = await import(`${root}/src/components/erd/sql.ts`);
const { PGlite } = await import(`${root}/node_modules/@electric-sql/pglite/dist/index.js`);
const c = (name: string, type: string, o: any = {}) => ({ id: name, name, logicalName: "", type, size: "", isPK: !!o.pk, isFK: false, isNN: true, isUnique: !!o.uq, autoIncrement: !!o.ai });
const ent = (name: string, columns: any[]) => ({ id: name, name, logicalName: "", description: "", color: "", columns });
const codes = (e: any) => L.lintDoc({ entities: [e], relationships: [] }).map((p: any) => p.code).filter((x: string) => x.startsWith("lint.autoInc"));

assert.deepEqual(codes(ent("ok", [c("id", "BIGINT", { pk: true, ai: true })])), []);
assert.deepEqual(codes(ent("uq", [c("id", "BIGINT", { pk: true }), c("seq", "INT", { uq: true, ai: true })])), []);
assert.deepEqual(codes(ent("txt", [c("id", "VARCHAR", { pk: true, ai: true })])), ["lint.autoIncNotInteger"]);
assert.deepEqual(codes(ent("nokey", [c("id", "BIGINT", { pk: true }), c("seq", "INT", { ai: true })])), ["lint.autoIncNotKey"]);
assert.deepEqual(codes(ent("two", [c("a", "INT", { pk: true, ai: true }), c("b", "INT", { uq: true, ai: true })])).sort(), ["lint.autoIncMultiple"]);

// PostgreSQL identity really numbers rows
const db = new PGlite();
await db.exec(Sql.buildSql([ent("item", [c("id", "BIGINT", { pk: true, ai: true }), { ...c("name", "VARCHAR"), size: "20" }])], "postgresql", "--"));
await db.exec(`INSERT INTO "item" ("name") VALUES ('a'), ('b');`);
assert.deepEqual((await db.query(`SELECT "id"::int AS id FROM "item" ORDER BY "id"`)).rows.map((r: any) => r.id), [1, 2]);
await db.close();
console.log("auto increment tests: all passed");
