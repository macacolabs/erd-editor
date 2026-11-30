// Document, file and op validation (src/components/erd/validate.ts, file-format.ts). Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const V = await import(`${root}/src/components/erd/validate.ts`);
const F = await import(`${root}/src/components/erd/file-format.ts`);

const col = (id: string, name: string, o: any = {}) => ({ id, name, type: "BIGINT", size: "", isPK: false, isFK: false, isNN: false, isUnique: false, ...o });
const ent = (id: string, name: string, columns: any[] = [], o: any = {}) => ({ id, name, logicalName: "", description: "", color: "#000", columns, ...o });
const doc = (o: any = {}) => ({
  entities: [ent("a", "users", [col("a1", "id", { isPK: true })]), ent("b", "orders", [col("b1", "id", { isPK: true }), col("b2", "user_id", { isFK: true, refEntityId: "a", refColumnId: "a1" })])],
  relationships: [{ id: "r1", sourceId: "a", targetId: "b", type: "ONE_TO_MANY_NON_IDENTIFYING" }],
  nodePositions: { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } },
  memos: [{ id: "m1", text: "", x: 0, y: 0, width: 100, height: 50, color: "#fff" }],
  ...o,
});

// ---- documents ----
assert.equal(V.validateDoc(doc()), null);
const samples = JSON.parse(readFileSync(new URL(`${root}/src/components/erd/data/samples.json`), "utf8"));
for (const s of samples) assert.equal(F.checkDiagramFile(s).ok, true, "bundled samples are valid");

const bad = (d: any, re: RegExp) => assert.match(V.validateDoc(d) ?? "(valid)", re);
bad(doc({ entities: [ent("a", "x"), ent("a", "y")] }), /duplicate id a/);
bad(doc({ entities: [ent("a", "users", [col("c", "x"), col("c", "y")])], relationships: [] }), /duplicate column id/);
bad(doc({ relationships: [{ id: "r1", sourceId: "a", targetId: "zz", type: "ONE_TO_MANY_NON_IDENTIFYING" }] }), /unknown entity/);
bad(doc({ relationships: [{ id: "r1", sourceId: "a", targetId: "b", type: "MANY_TO_MANY" }] }), /type: value/);
bad(doc({ relationships: [{ id: "r1", sourceId: "a", targetId: "b", type: "ONE_TO_MANY_NON_IDENTIFYING", targetSubtypeId: "s9" }] }), /unknown target subtype/);
bad(doc({ nodePositions: { a: { x: "10", y: 0 } } }), /nodePositions.a.x: number/);
bad(doc({ nodePositions: { a: { x: Infinity, y: 0 } } }), /number/);
bad(doc({ memos: [{ id: "m1", text: "", x: 0, y: 0, width: 100, height: 50 }] }), /color: required/);
bad(doc({ entities: [ent("a", "users", [col("a1", "id", { isPK: "yes" })])], relationships: [] }), /isPK: boolean/);
bad(doc({ entities: [ent("a", "users", [], { evil: 1 })], relationships: [] }), /unknown field/);
bad(doc({ entities: [ent("b", "orders", [col("b2", "user_id", { isFK: true, refEntityId: "gone" })])], relationships: [] }), /FK to unknown entity/);
bad({ entities: "x", relationships: [], nodePositions: {}, memos: [] }, /entities: array/);

// ---- files ----
const file = { version: "1.0", entities: [{ entity: ent("a", "users"), position: { x: 1, y: 2 } }], relationships: [], memos: [] };
const ok = F.checkDiagramFile(file);
assert.equal(ok.ok, true);
assert.deepEqual(ok.doc.nodePositions.a, { x: 1, y: 2 });
assert.equal(F.checkDiagramFile({ ...file, version: "9.0" }).code, "unsupported_version");
assert.equal(F.checkDiagramFile({ hello: 1 }).code, "not_a_diagram");
assert.equal(F.checkDiagramFile({ ...file, entities: [{ entity: ent("a", "x") }] }).code, "invalid", "position required");
assert.equal(F.checkDiagramFile({ ...file, entities: [...file.entities, ...file.entities] }).code, "invalid", "duplicate ids");

// ---- ops ----
const d = doc();
const code = (op: string, args: unknown) => V.validateOp(d, op, args)?.code ?? null;
assert.equal(code("updateEntity", ["a", { name: "members" }]), null);
assert.equal(code("updateEntity", ["a", { name: 5 }]), "invalid");
assert.equal(code("updateEntity", ["a", { columns: [] }]), "invalid", "columns cannot be replaced through updateEntity");
assert.equal(code("updateEntity", ["zz", { name: "x" }]), "conflict");
assert.equal(code("addEntity", [{ id: "a" }]), "conflict");
assert.equal(code("addEntity", [{ id: "n1", name: "new" }]), null);
assert.equal(code("addEntity", [{}]), "invalid");
assert.equal(code("addColumn", ["a", { id: "a1" }]), "conflict");
assert.equal(code("updateColumn", ["a", "a1", { type: "INT", isNN: true }]), null);
assert.equal(code("updateColumn", ["a", "a1", { id: "x" }]), "invalid");
assert.equal(code("moveColumn", ["b", 0, 5]), "conflict");
assert.equal(code("moveColumn", ["b", 0, 1]), null);
assert.equal(code("addRelationship", ["a", "b", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r2", fkColumnIds: ["f"] }, null]), null);
assert.equal(code("addRelationship", ["a", "b", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r1", fkColumnIds: [] }, null]), "conflict");
assert.equal(code("addRelationship", ["a", "zz", "ONE_TO_MANY_NON_IDENTIFYING", null, { relationshipId: "r2", fkColumnIds: [] }, null]), "conflict");
assert.equal(code("setNodePosition", ["a", { x: 1, y: NaN }]), "invalid");
assert.equal(code("setAllPositions", [{ a: { x: 1, y: 2 } }]), null);
assert.equal(code("deleteMemo", ["nope"]), "conflict");
assert.equal(code("dropDatabase", []), "invalid");
assert.equal(code("updateEntity", "a"), "invalid", "args must be an array");
assert.equal(code("patch", [[{ k: "e", id: "a", from: null, to: ent("a", "x") }], null]), null);
assert.equal(code("patch", [[{ k: "e", id: "a", from: null, to: ent("b", "x") }], null]), "invalid", "record id must match");
assert.equal(code("patch", [[{ k: "q", id: "a", from: null, to: null }], null]), "invalid");

console.log("validation tests: all passed");
