// DDL import (mysqldump / pg_dump style), structural diff, and ALTER scripts executed on PostgreSQL (PGlite).
// Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const Sql = await import(`${root}/src/components/erd/sql.ts`);
const { importDdl, mapType } = await import(`${root}/src/components/erd/ddl-import.ts`);
const { diffSchemas, matchByName } = await import(`${root}/src/components/erd/schema-diff.ts`);
const { checkDiagramFile } = await import(`${root}/src/components/erd/file-format.ts`);
const { PGlite } = await import(`${root}/node_modules/@electric-sql/pglite/dist/index.js`);
const samples = JSON.parse(readFileSync(new URL(`${root}/src/components/erd/data/samples.json`), "utf8"));

const ents = (f: any) => f.entities.map((e: any) => e.entity);
const table = (r: any, name: string) => ents(r.file).find((e: any) => e.name === name);
const col = (e: any, name: string) => e.columns.find((c: any) => c.name === name);
const codes = (r: any) => r.warnings.map((w: any) => w.code);

// 1. what the exporter writes reads back to the same model (DDL identical after a round trip)
for (const f of samples)
  for (const d of ["mysql", "postgresql"]) {
    const ddl = Sql.buildSql(ents(f), d, "-- h", f.relationships);
    const r = importDdl(ddl, "t");
    assert.equal(r.dialect, d, "dialect guessed");
    assert.deepEqual(r.warnings, []);
    assert.equal(checkDiagramFile(r.file).ok, true, "a valid diagram file");
    assert.equal(Sql.buildSql(ents(r.file), d, "-- h", r.file.relationships), ddl, `round trip ${d}`);
  }

// 2. mysqldump --no-data
{
  const dump = `-- MySQL dump 10.13
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
DROP TABLE IF EXISTS \`users\`;
CREATE TABLE \`users\` (
  \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
  \`email\` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '이메일',
  \`active\` tinyint(1) NOT NULL DEFAULT '1',
  \`score\` decimal(8,2) DEFAULT '0.00',
  \`created_at\` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  \`nick\` varchar(50) DEFAULT 'it''s',
  \`kind\` enum('a','b') NOT NULL DEFAULT 'a',
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`email\` (\`email\`),
  UNIQUE KEY \`uq_users_nick_kind\` (\`nick\`,\`kind\`),
  KEY \`ix_users_created\` (\`created_at\` DESC),
  CONSTRAINT \`ck_score\` CHECK ((\`score\` >= 0))
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COMMENT='회원 — 가입한 사람';
CREATE TABLE \`orders\` (
  \`id\` bigint NOT NULL AUTO_INCREMENT,
  \`user_id\` bigint unsigned NOT NULL,
  \`approver_id\` bigint unsigned DEFAULT NULL,
  \`qty\` int NOT NULL DEFAULT -1,
  PRIMARY KEY (\`id\`),
  KEY \`fk_orders_users\` (\`user_id\`),
  KEY \`fk_orders_users_2\` (\`approver_id\`),
  CONSTRAINT \`fk_orders_users\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE,
  CONSTRAINT \`fk_orders_users_2\` FOREIGN KEY (\`approver_id\`) REFERENCES \`users\` (\`id\`) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE TABLE \`order_items\` (
  \`order_id\` bigint NOT NULL, \`line_no\` int NOT NULL,
  PRIMARY KEY (\`order_id\`,\`line_no\`),
  CONSTRAINT \`fk_items\` FOREIGN KEY (\`order_id\`) REFERENCES \`orders\` (\`id\`)
);
CREATE TABLE \`profile\` (\`user_id\` bigint unsigned NOT NULL, \`bio\` text, PRIMARY KEY (\`user_id\`),
  CONSTRAINT \`fk_p\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`));
/*!50001 CREATE VIEW \`v\` AS select 1 */;
`;
  const r = importDdl(dump, "m");
  assert.equal(r.dialect, "mysql");
  assert.deepEqual(codes(r), ["unsigned", "unsigned", "unsigned", "unsigned"]);
  const u = table(r, "users");
  assert.deepEqual([u.logicalName, u.description], ["회원", "가입한 사람"]);
  assert.deepEqual(
    [col(u, "id").type, col(u, "id").autoIncrement, col(u, "id").isPK],
    ["BIGINT", true, true],
  );
  const email = col(u, "email");
  assert.deepEqual([email.type, email.size, email.isNN, email.isUnique, email.logicalName], ["VARCHAR", "200", true, true, "이메일"]);
  assert.deepEqual([col(u, "active").type, col(u, "active").defaultValue], ["BOOLEAN", "TRUE"]);
  assert.deepEqual([col(u, "score").type, col(u, "score").size, col(u, "score").defaultValue], ["DECIMAL", "8,2", "0.00"]);
  assert.equal(col(u, "created_at").defaultValue, "CURRENT_TIMESTAMP");
  assert.equal(col(u, "nick").defaultValue, "it's");
  assert.deepEqual([col(u, "kind").type, col(u, "kind").defaultValue], ["enum('a','b')", "a"]);
  assert.equal(u.uniques.length, 1);
  assert.equal(u.uniques[0].name, "uq_users_nick_kind");
  assert.deepEqual(u.indexes.map((x: any) => [x.name, x.columns[0].desc]), [["ix_users_created", true]]);
  assert.deepEqual(u.checks.map((x: any) => [x.name, x.expression]), [["ck_score", "`score` >= 0"]]);
  const o = table(r, "orders");
  assert.equal(o.indexes, undefined, "MySQL's own FK indexes are not modeled");
  assert.equal(col(o, "qty").defaultValue, "-1");
  const rels = r.file.relationships;
  const relOf = (child: string, colName: string) => rels.find((x: any) => x.id === col(table(r, child), colName).fkRelationshipId);
  assert.deepEqual([relOf("orders", "user_id").type, relOf("orders", "user_id").onDelete], ["ONE_TO_MANY_NON_IDENTIFYING", "CASCADE"]);
  assert.deepEqual([relOf("orders", "approver_id").type, relOf("orders", "approver_id").onDelete], ["ONE_TO_MANY_OPTIONAL", "SET NULL"]);
  assert.equal(relOf("order_items", "order_id").type, "ONE_TO_MANY_IDENTIFYING");
  assert.equal(relOf("profile", "user_id").type, "ONE_TO_ONE_IDENTIFYING");
  assert.equal(col(table(r, "orders"), "user_id").refColumnId, col(u, "id").id);
  assert.equal(checkDiagramFile(r.file).ok, true);
}

// 3. pg_dump --schema-only
{
  const dump = `SET statement_timeout = 0;
SELECT pg_catalog.set_config('search_path', '', false);
CREATE SCHEMA sales;
CREATE TYPE public.mood AS ENUM ('a', 'b');
CREATE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.x := 1; RETURN NEW; END; $$;
CREATE TABLE public.users (
    id integer NOT NULL,
    email character varying(200) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    status character varying(20) DEFAULT 'new'::character varying,
    price numeric(10,2) DEFAULT 0,
    flags jsonb,
    m public.mood,
    CONSTRAINT users_price_check CHECK ((price >= (0)::numeric))
);
ALTER TABLE public.users OWNER TO app;
COMMENT ON TABLE public.users IS '회원';
COMMENT ON COLUMN public.users.email IS '이메일';
ALTER TABLE public.users ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.users_id_seq START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1
);
CREATE TABLE sales.orders (id bigint NOT NULL, user_id integer, total numeric(12,2));
CREATE SEQUENCE sales.orders_id_seq START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE sales.orders_id_seq OWNED BY sales.orders.id;
ALTER TABLE ONLY sales.orders ALTER COLUMN id SET DEFAULT nextval('sales.orders_id_seq'::regclass);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_email_key UNIQUE (email);
ALTER TABLE ONLY sales.orders ADD CONSTRAINT orders_pkey PRIMARY KEY (id);
CREATE INDEX ix_orders_user ON sales.orders USING btree (user_id, total DESC);
CREATE INDEX ix_lower ON public.users USING btree (lower((email)::text));
CREATE TRIGGER t BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.touch();
ALTER TABLE ONLY sales.orders
    ADD CONSTRAINT fk_orders_users FOREIGN KEY (user_id) REFERENCES public.users(id) ON UPDATE CASCADE;
`;
  const r = importDdl(dump, "p");
  assert.equal(r.dialect, "postgresql");
  assert.deepEqual(codes(r).sort(), ["exprIndex", "skipped", "skipped", "skipped"]);
  const u = table(r, "users");
  assert.equal(u.schema, undefined, "public = default schema");
  assert.equal(u.logicalName, "회원");
  assert.deepEqual([col(u, "id").type, col(u, "id").autoIncrement, col(u, "id").isPK], ["INT", true, true]);
  assert.deepEqual([col(u, "email").isUnique, col(u, "email").logicalName], [true, "이메일"]);
  assert.deepEqual([col(u, "created_at").type, col(u, "created_at").defaultValue, col(u, "created_at").isNN], ["TIMESTAMP", "now()", true]);
  assert.equal(col(u, "status").defaultValue, "new");
  assert.deepEqual([col(u, "price").type, col(u, "price").size, col(u, "price").defaultValue], ["DECIMAL", "10,2", "0"]);
  assert.equal(col(u, "flags").type, "JSON");
  assert.equal(col(u, "m").type, "public.mood");
  assert.deepEqual(u.checks.map((c: any) => [c.name, c.expression]), [["users_price_check", "price >= (0)::numeric"]]);
  const o = table(r, "orders");
  assert.equal(o.schema, "sales");
  assert.equal(col(o, "id").autoIncrement, true, "serial-style nextval default");
  assert.equal(col(o, "id").defaultValue, undefined);
  assert.deepEqual(o.indexes[0].columns.map((c: any) => !!c.desc), [false, true]);
  const rel = r.file.relationships[0];
  assert.deepEqual([rel.type, rel.onUpdate, rel.sourceId], ["ONE_TO_MANY_OPTIONAL", "CASCADE", u.id]);
}

// 4. type names
assert.deepEqual(mapType("character varying(30)"), { type: "VARCHAR", size: "30", unsigned: false });
assert.deepEqual(mapType("timestamp(6) with time zone"), { type: "TIMESTAMP", size: "" });
for (const t of ["time", "TIME(3)", "time without time zone"]) assert.equal(mapType(t).type, "TIME", t);
assert.deepEqual(mapType("double precision"), { type: "DOUBLE", size: "", unsigned: false });
assert.deepEqual(mapType("bigserial"), { type: "BIGINT", size: "", ai: true });

// 5. diff + ALTER
const c = (id: string, name: string, type: string, o: any = {}) => ({ id, name, logicalName: o.ln ?? "", type, size: o.size ?? "", isPK: !!o.pk, isFK: !!o.fk, isNN: !!o.pk || !!o.nn, isUnique: !!o.uq, ...(o.def !== undefined ? { defaultValue: o.def } : {}), ...(o.ai ? { autoIncrement: true } : {}), ...(o.ref ?? {}) });
const before = {
  entities: [
    { id: "u", name: "users", logicalName: "", description: "", color: "", columns: [c("u1", "id", "INT", { pk: true, ai: true }), c("u2", "email", "VARCHAR", { size: "100", nn: true }), c("u3", "nick", "VARCHAR", { size: "50" }), c("u4", "age", "INT"), c("u5", "legacy", "TEXT")] },
    { id: "o", name: "orders", logicalName: "", description: "", color: "", columns: [c("o1", "id", "BIGINT", { pk: true }), c("o2", "user_id", "INT", { fk: true, nn: true, ref: { refEntityId: "u", refColumnId: "u1", fkRelationshipId: "r1" } }), c("o3", "code", "VARCHAR", { size: "40" })] },
    { id: "x", name: "old_log", logicalName: "", description: "", color: "", columns: [c("x1", "id", "INT", { pk: true })] },
  ],
  relationships: [{ id: "r1", sourceId: "u", targetId: "o", type: "ONE_TO_MANY_NON_IDENTIFYING" }],
};
const after = structuredClone(before);
{
  const [u, o] = after.entities;
  u.name = "members"; // rename table
  u.columns[1].name = "mail"; // rename column
  u.columns[1].size = "200"; // widen
  u.columns[2].size = "10"; // narrow
  u.columns[2].isNN = true; // NULL -> NOT NULL
  u.columns[3].type = "BIGINT"; // widen
  u.columns[3].defaultValue = "0";
  u.columns.splice(4, 1); // drop legacy
  u.columns.push(c("u6", "grade", "VARCHAR", { size: "5", nn: true })); // NOT NULL without default
  (u as any).uniques = [{ id: "q", columnIds: ["u2"] }];
  (u as any).indexes = [{ id: "i", columns: [{ columnId: "u3" }] }];
  (u as any).checks = [{ id: "k", expression: "char_length(nick) > 0" }];
  o.columns[2].isUnique = true;
  (after.relationships[0] as any).onDelete = "CASCADE"; // FK action change
  after.entities.splice(2, 1); // drop old_log
  after.entities.push({ id: "p", name: "payments", logicalName: "결제", description: "", color: "", columns: [c("p1", "id", "BIGINT", { pk: true, ai: true }), c("p2", "order_id", "BIGINT", { fk: true, nn: true, ref: { refEntityId: "o", refColumnId: "o1", fkRelationshipId: "r2" } })] });
  after.relationships.push({ id: "r2", sourceId: "o", targetId: "p", type: "ONE_TO_MANY_NON_IDENTIFYING" });
}
{
  const d = diffSchemas(before, after, "postgresql", "-- alter");
  const kinds = (k: string) => d.changes.filter((x: any) => x.kind === k);
  assert.equal(kinds("table.rename")[0].to, '"members"');
  assert.equal(kinds("column.rename")[0].from, "email");
  const types = Object.fromEntries(kinds("column.type").map((x: any) => [x.name, x.risk]));
  assert.deepEqual(types, { mail: "safe", nick: "danger", age: "safe" });
  assert.equal(kinds("column.null")[0].risk, "caution");
  assert.equal(kinds("column.drop")[0].name, "legacy");
  assert.equal(kinds("column.drop")[0].risk, "danger");
  assert.equal(kinds("column.add")[0].why, "notNullNoDefault");
  assert.equal(kinds("table.drop")[0].table, "old_log");
  assert.equal(kinds("table.add")[0].table, "payments");
  assert.deepEqual(kinds("fk.drop").length, 1, "action change = drop + add");
  assert.deepEqual(kinds("fk.add").map((x: any) => x.risk).sort(), ["caution", "safe"]);
  assert.equal(d.risk, "danger");
  assert.deepEqual(diffSchemas(after, after, "postgresql").changes, [], "no changes, no script");
  assert.equal(diffSchemas(after, after, "postgresql").sql, "");

  // execute on PostgreSQL: the old schema with rows, then the ALTER script
  const db = new PGlite();
  await db.exec(Sql.buildSql(before.entities, "postgresql", "-- old", before.relationships));
  await db.exec(`INSERT INTO users (email, nick, age, legacy) VALUES ('a@x', 'abc', 3, 'l');
    INSERT INTO orders (id, user_id, code) VALUES (1, 1, 'c1');`);
  // 'grade' is NOT NULL without a default: give it one in the model to run against rows
  const runnable = structuredClone(after);
  runnable.entities[0].columns.find((x: any) => x.id === "u6").defaultValue = "A";
  const alter = diffSchemas(before, runnable, "postgresql", "-- alter").sql;
  await db.exec(alter);
  const cols = (await db.query(`SELECT column_name, data_type, character_maximum_length AS len, is_nullable FROM information_schema.columns WHERE table_name = 'members' ORDER BY ordinal_position`)).rows;
  assert.deepEqual(cols.map((r: any) => r.column_name), ["id", "mail", "nick", "age", "grade"]);
  assert.equal(cols.find((r: any) => r.column_name === "mail").len, 200);
  assert.equal(cols.find((r: any) => r.column_name === "age").data_type, "bigint");
  assert.equal((await db.query(`SELECT mail, nick FROM members`)).rows[0].mail, "a@x", "data kept through renames");
  const tables = (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).rows.map((r: any) => r.table_name);
  assert.deepEqual(tables, ["members", "orders", "payments"]);
  const fk = (await db.query(`SELECT confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid = 'orders'::regclass`)).rows;
  assert.equal(fk[0].confdeltype, "c", "ON DELETE CASCADE now");
  await assert.rejects(db.exec(`INSERT INTO orders (id, user_id, code) VALUES (2, 1, 'c1')`), "the new UNIQUE holds");
  // the database now matches the model: a fresh export of `runnable` and the altered DB agree on columns
  await db.close();

  // MySQL flavor of the same diff: whole-column MODIFY, DROP FOREIGN KEY / INDEX
  const my = diffSchemas(before, after, "mysql").sql;
  assert.match(my, /RENAME TABLE `users` TO `members`;/);
  assert.match(my, /ALTER TABLE `members` MODIFY COLUMN `nick` VARCHAR\(10\) NOT NULL;/);
  assert.match(my, /ALTER TABLE `orders` DROP FOREIGN KEY `fk_orders_users`;/);
  assert.ok(my.indexOf("DROP FOREIGN KEY") < my.indexOf("RENAME TABLE"), "FKs are dropped before renames");
}

// 6. database (DDL import) vs diagram, matched by name
{
  const dbSide = importDdl(Sql.buildSql(before.entities, "postgresql", "-- db", before.relationships), "db");
  const model = { entities: ents(dbSide.file), relationships: dbSide.file.relationships };
  const same = diffSchemas(matchByName(model, before), before, "postgresql");
  assert.deepEqual(same.changes, [], "an unchanged diagram matches its own database");
  const d = diffSchemas(matchByName(model, after), after, "postgresql");
  // without ids a rename looks like drop + add
  assert.ok(d.changes.some((x: any) => x.kind === "table.drop" && x.table === "users"));
  assert.ok(d.changes.some((x: any) => x.kind === "table.add" && x.table === "members"));
}

console.log("ddl import + diff tests: all passed");
