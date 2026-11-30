import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);
const pk = (id: string, name: string) => [{ id, name, type: "BIGINT", size: "", isPK: true, isFK: false, isNN: true, isUnique: true }];
let doc: any = { entities: [], relationships: [], nodePositions: {}, memos: [] };
doc = D.addEntity(doc, { id: "a", name: "고객", columns: pk("ak", "고객번호") }).doc;
doc = D.addEntity(doc, { id: "b", name: "직원", columns: pk("bk", "직원번호") }).doc;
doc = D.addEntity(doc, { id: "c", name: "법인", columns: pk("ck", "법인번호") }).doc;
doc = D.addEntity(doc, { id: "o", name: "주문", columns: pk("ok", "주문번호") }).doc;
doc = D.addEntity(doc, { id: "x", name: "기타", columns: pk("xk", "기타번호") }).doc;
for (const [id, s, t] of [["r1", "a", "o"], ["r2", "b", "o"], ["r3", "c", "o"], ["r4", "a", "x"]])
  doc = D.addRelationship(doc, s, t, "ONE_TO_MANY_OPTIONAL", undefined, { relationshipId: id }).doc;
const arc = (id: string) => doc.relationships.find((r: any) => r.id === id).exclusiveArcId;

assert.deepEqual(D.arcCandidates(doc.relationships, doc.relationships[0]).map((r: any) => r.id), ["r2", "r3"]);
doc = D.setExclusiveArc(doc, "r1", ["r2", "r4"], "A"); // r4 ends elsewhere -> ignored
assert.equal(arc("r1"), "A"); assert.equal(arc("r2"), "A"); assert.equal(arc("r4"), undefined);
doc = D.setExclusiveArc(doc, "r2", ["r1", "r3"], "B"); // existing arc keeps its id and grows
assert.equal(arc("r3"), "A");
doc = D.setExclusiveArc(doc, "r1", ["r2"], "C"); // shrink: r3 leaves
assert.equal(arc("r3"), undefined); assert.equal(arc("r1"), "A");
doc = D.deleteRelationship(doc, "r2").doc; // arc with one member disappears
assert.equal(arc("r1"), undefined);
doc = D.setExclusiveArc(doc, "r1", ["r3"], "D");
doc = D.deleteEntity(doc, "c"); // removing r3 via entity delete also clears the arc
assert.equal(arc("r1"), undefined);
doc = D.setExclusiveArc(doc, "r1", [], "E");
assert.equal(arc("r1"), undefined);
// round trip
doc = D.addEntity(doc, { id: "c2", name: "법인2", columns: pk("c2k", "법인번호2") }).doc;
doc = D.addRelationship(doc, "c2", "o", "ONE_TO_MANY_OPTIONAL", undefined, { relationshipId: "r5" }).doc;
doc = D.setExclusiveArc(doc, "r1", ["r5"], "F");
const back = D.deserialize(JSON.parse(JSON.stringify(D.serialize(doc.entities, doc.relationships, doc.nodePositions, doc.memos))));
assert.equal(back.relationships.find((r: any) => r.id === "r5").exclusiveArcId, "F");
console.log("exclusive arc doc tests: all passed");
