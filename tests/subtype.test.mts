// Run: npm test
import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);

let doc = { entities: [], relationships: [], nodePositions: {}, memos: [] };
doc = D.addEntity(doc, { id: "m", name: "회원", columns: [{ id: "mk", name: "회원번호", type: "BIGINT", size: "", isPK: true, isFK: false, isNN: true, isUnique: true }] }).doc;
doc = D.addEntity(doc, { id: "o", name: "주문", columns: [{ id: "ok", name: "주문번호", type: "BIGINT", size: "", isPK: true, isFK: false, isNN: true, isUnique: true }] }).doc;
doc = D.addSubtypeGroup(doc, "m", { id: "g", name: "회원구분", subtypeId: "s1" }).doc;
doc = D.addSubtype(doc, "m", "g", { id: "s2" }).doc;
doc = D.addSubtypeColumn(doc, "m", "s2", { id: "c1", name: "직급명" }).doc;
const m = () => doc.entities.find((e) => e.id === "m");
const o = () => doc.entities.find((e) => e.id === "o");
assert.equal(m().subtypeGroups[0].subtypes.length, 2);
assert.equal(m().subtypeGroups[0].subtypes[1].columns[0].name, "직급명");

// two subtypes -> same child: one shared FK
const r = D.addRelationship(doc, "m", "o", "ONE_TO_MANY_NON_IDENTIFYING", undefined, { relationshipId: "r1" }, { sourceSubtypeId: "s1" });
doc = r.doc;
doc = D.addRelationship(doc, "m", "o", "ONE_TO_MANY_NON_IDENTIFYING", undefined, { relationshipId: "r2" }, { sourceSubtypeId: "s2" }).doc;
assert.equal(o().columns.filter((c) => c.isFK).length, 1, "shared FK once");
assert.equal(doc.relationships.find((x) => x.id === "r1").sourceSubtypeId, "s1");

// deleting one line keeps the shared FK, deleting both removes it
doc = D.deleteRelationship(doc, "r1").doc;
assert.equal(o().columns.filter((c) => c.isFK).length, 1, "FK kept while r2 exists");
doc = D.deleteRelationship(doc, "r2").doc;
assert.equal(o().columns.filter((c) => c.isFK).length, 0, "FK removed");

// child subtype receives the FK
doc = D.addRelationship(doc, "o", "m", "ONE_TO_MANY_NON_IDENTIFYING", undefined, { relationshipId: "r3" }, { targetSubtypeId: "s2" }).doc;
assert.equal(m().columns.filter((c) => c.isFK).length, 0, "not on supertype");
assert.equal(m().subtypeGroups[0].subtypes[1].columns.filter((c) => c.isFK).length, 1, "on subtype s2");
doc = D.updateRelationshipType(doc, "r3", "ONE_TO_MANY_OPTIONAL").doc;
assert.equal(m().subtypeGroups[0].subtypes[1].columns.find((c) => c.isFK).isNN, false, "sync flags in subtype");

// deleting a subtype removes its lines and their FKs
doc = D.deleteSubtype(doc, "m", "s2");
assert.equal(doc.relationships.length, 0);
assert.equal(m().subtypeGroups[0].subtypes.length, 1);

// deleting the child entity drops FKs inside subtypes too
doc = D.addSubtype(doc, "m", "g", { id: "s3" }).doc;
doc = D.addRelationship(doc, "o", "m", "ONE_TO_MANY_NON_IDENTIFYING", undefined, { relationshipId: "r4" }, { targetSubtypeId: "s3" }).doc;
doc = D.deleteEntity(doc, "o");
assert.equal(m().subtypeGroups[0].subtypes[1].columns.length, 0);

// serialize / deserialize round trip keeps subtypes; plain entities stay as before
doc = D.addEntity(doc, { id: "p", name: "plain" }).doc;
doc = D.addRelationship(doc, "m", "p", "ONE_TO_MANY_NON_IDENTIFYING", undefined, { relationshipId: "r5" }, { sourceSubtypeId: "s1" }).doc;
const file = D.serialize(doc.entities, doc.relationships, doc.nodePositions, doc.memos);
assert.equal(file.version, "1.0");
const back = D.deserialize(JSON.parse(JSON.stringify(file)));
assert.deepEqual(back.entities.find((e) => e.id === "m").subtypeGroups, m().subtypeGroups);
assert.equal(back.relationships[0].sourceSubtypeId, "s1");
assert.equal("subtypeGroups" in file.entities.find((e) => e.entity.id === "p").entity, false);

// group delete
doc = D.deleteSubtypeGroup(doc, "m", "g");
assert.equal(m().subtypeGroups.length, 0);
assert.equal(doc.relationships.length, 0);
console.log("subtype doc tests: all passed");
