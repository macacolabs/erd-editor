// Edit locks: one Claude per diagram, extended by each write, released by finishing, expiry or the stop button.
// Run: npm test
import assert from "node:assert/strict";
const root = new URL("..", import.meta.url).href.slice(0, -1);
const { createEditLocks } = await import(`${root}/server/edit-locks.ts`);

let t = 1_000_000;
const changes: [number, unknown][] = [];
const L = createEditLocks({ ttlMs: 1000, now: () => t, onChange: (id: number, l: unknown) => changes.push([id, l]) });
const A = { userId: 1, username: "alice", clientName: "Claude" };
const B = { userId: 2, username: "bob", clientName: "Claude" };

const a = L.start(1, A);
assert.ok(a.ok && a.fresh, "first start is fresh");
const again = L.start(1, A, a.token);
assert.ok(again.ok && !again.fresh && again.token === a.token, "same token renews, not fresh");
const b = L.start(1, B);
assert.equal(b.ok, false, "second Claude refused");
assert.equal(b.lock.holder.username, "alice");
const sameUserOtherChat = L.start(1, A);
assert.equal(sameUserOtherChat.ok, false, "same user without the token is another session");
assert.ok(L.start(2, B).ok, "another diagram is free");

t += 900;
assert.equal(L.touch(1, a.token), "ok");
t += 900;
assert.ok(L.current(1), "touch extended the lock");
assert.equal(L.touch(1, "other"), "missing");
t += 1100;
assert.equal(L.current(1), null, "expired");
assert.equal(L.touch(1, a.token), "missing", "expired token is gone");

const c = L.start(1, A);
assert.ok(c.ok);
assert.equal(L.release(1), true, "stop button");
assert.equal(L.current(1), null);
assert.equal(L.touch(1, c.token), "stopped", "the stopped session is told so");
assert.equal(L.release(1), false, "nothing to release");
const d = L.start(1, B);
assert.ok(d.ok && d.fresh, "a new session may start after a stop");
assert.equal(L.finish(1, "wrong"), false);
assert.equal(L.finish(1, d.token), true);
assert.equal(L.current(1), null);

assert.ok(changes.some(([id, l]) => id === 1 && l === null), "release and finish announce null");
assert.ok(changes.some(([id, l]) => id === 1 && (l as { holder: { username: string } } | null)?.holder.username === "alice"));
console.log("edit-locks ok");
