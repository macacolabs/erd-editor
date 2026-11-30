// Noticing that someone else overwrote a value this user just set (src/components/erd/conflicts.ts). Run: npm test
import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const C = await import(`${root}/src/components/erd/conflicts.ts`);

const now = 1_000_000;
const recent = new Map<string, any>();
for (const c of C.fieldChanges("updateColumn", ["e1", "c1", { name: "status", type: "VARCHAR" }])) recent.set(c.key, { value: c.value, at: now - 2000 });
for (const c of C.fieldChanges("updateEntity", ["e1", { description: "mine" }])) recent.set(c.key, { value: c.value, at: now - 60_000 });

assert.deepEqual(C.fieldChanges("updateColumn", ["e1", "c1", { name: "x" }]).map((c: any) => c.key), ["updateColumn|e1/c1|name"]);
assert.deepEqual(C.fieldChanges("updateMemo", ["m1", { x: 5, y: 6 }]), [], "moving is not a conflict");
assert.deepEqual(C.fieldChanges("addEntity", [{ id: "x" }]), []);

// their different value for a field I just set: reported, with my value
let hit = C.overwrites(recent, [], "updateColumn", ["e1", "c1", { name: "state" }], now);
assert.equal(hit.length, 1);
assert.equal(hit[0].mine, "status");
assert.equal(hit[0].change.value, "state");
// the same value, another column, another field: nothing
assert.equal(C.overwrites(recent, [], "updateColumn", ["e1", "c1", { name: "status" }], now).length, 0);
assert.equal(C.overwrites(recent, [], "updateColumn", ["e1", "c2", { name: "state" }], now).length, 0);
assert.equal(C.overwrites(recent, [], "updateColumn", ["e1", "c1", { isNN: true }], now).length, 0);
// my edit is too old
assert.equal(C.overwrites(recent, [], "updateEntity", ["e1", { description: "theirs" }], now).length, 0);
// my newer edit of that field is still on its way: it will win, so no notice
hit = C.overwrites(recent, [{ op: "updateColumn", args: ["e1", "c1", { name: "status2" }] }], "updateColumn", ["e1", "c1", { name: "state" }], now);
assert.equal(hit.length, 0);
// two fields at once
assert.equal(C.overwrites(recent, [], "updateColumn", ["e1", "c1", { name: "a", type: "INT" }], now).length, 2);

console.log("conflict notice tests: all passed");
