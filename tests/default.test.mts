import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const Sql = await import(`${root}/src/components/erd/sql.ts`);
const L = await import(`${root}/src/components/erd/lint.ts`);
const { PGlite } = await import(`${root}/node_modules/@electric-sql/pglite/dist/index.js`);

const c = (name: string, type: string, def: string, o: any = {}) => ({ id: name, name, logicalName: "", type, size: o.size ?? "", isPK: !!o.pk, isFK: false, isNN: !!o.nn, isUnique: false, defaultValue: def, autoIncrement: !!o.ai });
const ent = { id: "t", name: "item", logicalName: "", description: "", color: "", columns: [
  c("id", "BIGINT", "5", { pk: true, ai: true }),           // identity: default ignored
  c("status", "VARCHAR", "READY", { size: "20", nn: true }),  // text -> quoted
  c("note", "VARCHAR", "it's", { size: "20" }),               // quote escaping
  c("qty", "INT", "0", { nn: true }),                          // number
  c("price", "DECIMAL", "1.50"),
  c("active", "BOOLEAN", "TRUE"),                              // keyword
  c("created_at", "DATETIME", "CURRENT_TIMESTAMP", { nn: true }),
  c("day", "DATE", "CURRENT_DATE"),
  c("code", "VARCHAR", "'X1'", { size: "5" }),                 // already quoted
  c("body", "TEXT", "hello"),                                  // MySQL: parenthesized
  c("meta", "JSON", "'{}'"),
  c("ref", "UUID", "gen_random_uuid()"),                       // function call
  c("empty", "VARCHAR", "", { size: "5" }),                    // no default
]};

// PostgreSQL: run it and insert a row with only the identity column defaulted
const pg = Sql.buildSql([ent], "postgresql", "-- t");
const db = new PGlite();
await db.exec(pg);
await db.exec(`INSERT INTO "item" DEFAULT VALUES;`);
const row = (await db.query(`SELECT * FROM "item"`)).rows[0] as Record<string, unknown>;
assert.equal(row.status, "READY");
assert.equal(row.note, "it's");
assert.equal(row.qty, 0);
assert.equal(String(row.price), "1.50");
assert.equal(row.active, true);
assert.ok(row.created_at instanceof Date);
assert.ok(row.day instanceof Date);
assert.equal(row.code, "X1");
assert.equal(row.body, "hello");
assert.deepEqual(row.meta, {});
assert.match(String(row.ref), /^[0-9a-f-]{36}$/);
assert.equal(row.empty, null);
assert.equal(row.id, 1, "identity column ignores the typed default");
await db.close();

// MySQL text
const my = Sql.buildSql([ent], "mysql", "-- t");
const line = (n: string) => my.split("\n").find((l: string) => l.includes(`\`${n}\``)) ?? "";
assert.match(line("status"), /DEFAULT 'READY'/);
assert.match(line("note"), /DEFAULT 'it''s'/);
assert.match(line("qty"), /DEFAULT 0/);
assert.match(line("created_at"), /DEFAULT CURRENT_TIMESTAMP/);
assert.match(line("body"), /DEFAULT \('hello'\)/);
assert.match(line("meta"), /DEFAULT \('\{\}'\)/);
assert.match(line("ref"), /DEFAULT \(gen_random_uuid\(\)\)/);
assert.doesNotMatch(line("id"), /DEFAULT/);
assert.doesNotMatch(line("empty"), /DEFAULT/);

// Problems panel rule
const bad = { entities: [{ ...ent, columns: [c("id", "BIGINT", "", { pk: true }), c("qty", "INT", "many"), c("flag", "BOOLEAN", "yes"), c("ok1", "INT", "-3"), c("ok2", "BOOLEAN", "1"), c("ok3", "INT", "nextval('s')")] }], relationships: [] };
const probs = L.lintDoc(bad).filter((p: any) => p.code === "lint.badDefault").map((p: any) => p.vars.name).sort();
assert.deepEqual(probs, ["flag", "qty"]);
console.log("default value tests: all passed");
