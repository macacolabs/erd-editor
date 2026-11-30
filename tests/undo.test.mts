// Undo with column-level records: my change is undone even when someone else edited another column (or the
// fields) of the same entity, and never overwrites their newer change. Run: npm test
import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const D = await import(`${root}/src/components/erd/doc.ts`);
const { applyOp } = await import(`${root}/src/components/erd/ops.ts`);
const S = await import(`${root}/src/components/erd/sync.ts`);
const { validateOp } = await import(`${root}/src/components/erd/validate.ts`);

const col = (id: string, name: string, o: any = {}) => ({ id, name, logicalName: "", type: "INT", size: "", isPK: false, isFK: false, isNN: false, isUnique: false, ...o });
const empty = { entities: [], relationships: [], nodePositions: {}, memos: [] };
const base: any = D.addEntity(empty, { id: "e", name: "orders", columns: [col("a", "id", { isPK: true }), col("b", "status"), col("c", "amount")] }).doc;
const E = (d: any) => d.entities[0];
const C = (d: any, id: string) => E(d).columns.find((x: any) => x.id === id);
/** my action (returns the undo step) */
const act = (d: any, op: string, args: unknown[]) => {
  const next = applyOp(d, op, args);
  return { doc: next, step: S.diffDocs(d, next) };
};
const undo = (d: any, step: any[]) => S.applyPatch(d, S.invertPatch(step));

// 1. I change column b; someone changes column c and the description; my undo restores only b
{
  const mine = act(base, "updateColumn", ["e", "b", { type: "VARCHAR", size: "20" }]);
  assert.deepEqual(mine.step.map((x: any) => x.k), ["c"], "a column record, not the whole entity");
  let d = applyOp(mine.doc, "updateColumn", ["e", "c", { name: "total" }]);
  d = applyOp(d, "updateEntity", ["e", { description: "theirs" }]);
  const r = undo(d, mine.step);
  assert.equal(r.skipped.length, 0);
  assert.equal(C(r.doc, "b").type, "INT", "mine undone");
  assert.equal(C(r.doc, "c").name, "total", "their column kept");
  assert.equal(E(r.doc).description, "theirs", "their field kept");
}

// 2. someone changed the same column after me: my undo leaves it alone
{
  const mine = act(base, "updateColumn", ["e", "b", { name: "state" }]);
  const d = applyOp(mine.doc, "updateColumn", ["e", "b", { isNN: true }]);
  const r = undo(d, mine.step);
  assert.equal(r.applied.length, 0);
  assert.equal(C(r.doc, "b").name, "state");
  assert.equal(C(r.doc, "b").isNN, true);
}

// 3. undo of an added column while someone added another one: only mine goes
{
  const mine = act(base, "addColumn", ["e", { id: "x", name: "mine" }]);
  const d = applyOp(mine.doc, "addColumn", ["e", { id: "y", name: "theirs" }]);
  const r = undo(d, mine.step);
  assert.deepEqual(E(r.doc).columns.map((c: any) => c.id), ["a", "b", "c", "y"]);
}

// 4. undo of a deleted column puts it back at its place, next to columns others added
{
  const mine = act(base, "deleteColumn", ["e", "b"]);
  const d = applyOp(mine.doc, "addColumn", ["e", { id: "y", name: "theirs" }]);
  const r = undo(d, mine.step);
  assert.deepEqual(E(r.doc).columns.map((c: any) => c.id), ["a", "b", "c", "y"]);
}

// 5. column order: my move is undone without dropping their new column
{
  const mine = act(base, "moveColumn", ["e", 2, 1]);
  assert.deepEqual(mine.step.map((x: any) => x.k), ["co"]);
  const d = applyOp(mine.doc, "addColumn", ["e", { id: "y", name: "theirs" }]);
  const r = undo(d, mine.step);
  assert.deepEqual(E(r.doc).columns.map((c: any) => c.id), ["a", "b", "c", "y"]);
}

// 6. entity fields and columns of one action, then redo
{
  const mine = act(base, "updateEntity", ["e", { name: "order_header", color: "#123456" }]);
  assert.deepEqual(mine.step.map((x: any) => x.k), ["ef"]);
  const d = applyOp(mine.doc, "updateColumn", ["e", "c", { name: "total" }]);
  const r = undo(d, mine.step);
  assert.equal(E(r.doc).name, "orders");
  assert.equal(C(r.doc, "c").name, "total");
  const redo = S.applyPatch(r.doc, r.applied.length ? mine.step : []);
  assert.equal(E(redo.doc).name, "order_header");
}

// 7. records of a deleted entity cannot be applied, even when forced
{
  const mine = act(base, "updateColumn", ["e", "b", { name: "state" }]);
  const gone = applyOp(mine.doc, "deleteEntity", ["e"]);
  assert.equal(S.applyPatch(gone, S.invertPatch(mine.step), true).skipped.length, 1);
}

// 8. the server accepts the new record kinds and rejects malformed ones
{
  const mine = act(base, "updateColumn", ["e", "b", { name: "state" }]);
  assert.equal(validateOp(mine.doc, "patch", [S.invertPatch(mine.step), null]), null);
  assert.equal(validateOp(mine.doc, "patch", [[{ k: "c", id: "b", from: null, to: col("b", "x") }], null])?.code, "invalid", "column without parent");
  assert.equal(validateOp(mine.doc, "patch", [[{ k: "co", id: "e", from: ["a"], to: [5] }], null])?.code, "invalid");
}

console.log("column-level undo tests: all passed");
