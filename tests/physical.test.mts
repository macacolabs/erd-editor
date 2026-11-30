import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const P = await import(`${root}/src/components/erd/subtype-physical.ts`);
const c = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: "BIGINT", size: "", isPK: !!o.pk, isFK: !!o.fk, isNN: o.nn ?? !!o.pk, isUnique: false, ...(o.ref ?? {}) });
const member = {
  id: "m", name: "회원", logicalName: "", description: "", color: "#000",
  columns: [c("m1", "회원번호", { pk: true }), c("m5", "회원구분", { nn: true })],
  subtypeGroups: [{ id: "g", name: "회원구분", exclusive: true, subtypes: [
    { id: "s1", name: "고객", logicalName: "", columns: [c("s11", "국적구분", { nn: true })] },
    { id: "s2", name: "직원", logicalName: "", columns: [c("s21", "직급명", { nn: true }), c("s22", "부서번호", { fk: true, nn: true, ref: { refEntityId: "d", refColumnId: "d1" } })] },
  ] }],
};
const dept = { id: "d", name: "부서", logicalName: "", description: "", color: "#000", columns: [c("d1", "부서번호", { pk: true })] };
const order = { id: "o", name: "주문", logicalName: "", description: "", color: "#000", columns: [c("o1", "주문번호", { pk: true }), c("o4", "회원번호", { fk: true, nn: true, ref: { refEntityId: "m", refColumnId: "m1" } })] };
const pay = { id: "p", name: "급여", logicalName: "", description: "", color: "#000", columns: [c("p1", "급여번호", { pk: true }), c("p4", "회원번호", { fk: true, nn: true, ref: { refEntityId: "m", refColumnId: "m1" } })] };
const rel = (id: string, s: string, t: string, extra: any = {}) => ({ id, sourceId: s, targetId: t, type: "ONE_TO_MANY_NON_IDENTIFYING", ...extra });
const rels = [
  rel("r1", "m", "o", { sourceSubtypeId: "s1", exclusiveArcId: "A" }),
  rel("r2", "m", "o", { sourceSubtypeId: "s2", exclusiveArcId: "A" }),
  rel("r3", "m", "p", { sourceSubtypeId: "s2" }),
  rel("r4", "d", "m", { targetSubtypeId: "s2" }),
];
const ents = [member, dept, order, pay];
assert.equal(P.hasSubtypes(ents), true);
assert.equal(P.hasSubtypes([dept]), false);

// rollup
const R = P.toPhysical(ents, rels, "rollup");
const rm = R.find((e: any) => e.id === "m");
assert.equal(rm.subtypeGroups, undefined);
assert.deepEqual(rm.columns.map((x: any) => x.name), ["회원번호", "회원구분", "국적구분", "직급명", "부서번호"]);
assert.ok(rm.columns.slice(2).every((x: any) => !x.isNN && !x.isPK), "subtype attrs NULL-able");
assert.equal(rm.columns[4].refEntityId, "d", "subtype FK kept");
assert.equal(rm.columns[2].logicalName, "국적구분 [고객]");

// separate
const S = P.toPhysical(ents, rels, "separate");
assert.deepEqual(S.map((e: any) => e.id), ["m", "s1", "s2", "d", "o", "p"]);
const s2 = S.find((e: any) => e.id === "s2");
assert.equal(s2.columns[0].name, "회원번호");
assert.ok(s2.columns[0].isPK && s2.columns[0].isFK && s2.columns[0].refEntityId === "m");
assert.equal(s2.columns.find((x: any) => x.name === "부서번호").refEntityId, "d");
assert.equal(S.find((e: any) => e.id === "o").columns[1].refEntityId, "m", "exclusive arc from 2 subtypes -> supertype");
const pp = S.find((e: any) => e.id === "p").columns[1];
assert.equal(pp.refEntityId, "s2", "single subtype source -> subtype table");
assert.equal(pp.refColumnId, "s2:m1");
assert.equal(S.find((e: any) => e.id === "m").columns.length, 2, "supertype keeps own columns only");
console.log("subtype physical tests: all passed");
