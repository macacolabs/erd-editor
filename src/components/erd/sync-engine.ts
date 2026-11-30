// Client side of the op protocol (docs/collab-protocol.md), free of browser APIs so it can be tested in Node.
//
// - `confirmed`: the server document at `version`, built only from server frames in server order;
// - `pending`: local ops not acknowledged yet, in the order they were made;
// - the editor shows `confirmed + pending` (rebase). A remote op is applied to `confirmed` and the pending ops
//   are replayed on top; an ack moves the head op into `confirmed`; a nack drops the op and rebases.
// - On (re)connect `hello` lists the pending op ids; `init` answers with those the server already applied,
//   and the rest are sent again with the same ids (the server ignores duplicates).
import { applyOp } from "./ops.ts";
import type { Doc } from "./types.ts";

export interface PendingOp {
  opId: string;
  op: string;
  args: unknown[];
}

export interface EngineIO {
  send(frame: { type: "op"; opId: string; op: string; args: unknown[] } | { type: "hello"; pending: string[] }): void;
  /** the editor must now show `doc`; `fast` = apply just this op to what it shows (nothing pending) */
  show(doc: Doc, fast?: { op: string; args: unknown[] }): void;
  /** state can't be trusted any more: reconnect and start over from `init` */
  resync(why: string): void;
  /** pending ops changed (persist them) */
  savePending(ops: readonly PendingOp[]): void;
  /** the server refused a change */
  notify(code: string): void;
}

export class SyncEngine {
  confirmed: Doc | null = null;
  version = 0;
  pending: PendingOp[] = [];
  /** `init` received on the current connection */
  live = false;
  private seq = 0;
  private readonly io: EngineIO;
  /** prefix of this client's op ids (unique per page load) */
  private readonly tag: string;

  constructor(io: EngineIO, tag = `c${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`) {
    this.io = io;
    this.tag = tag;
  }

  /** What the editor should show. */
  local(base: Doc | null = this.confirmed): Doc | null {
    return base ? this.pending.reduce((d, p) => applyOp(d, p.op, p.args), base) : null;
  }

  /** Connection opened. */
  hello() {
    this.live = false;
    this.io.send({ type: "hello", pending: this.pending.map((p) => p.opId) });
  }

  /** Connection lost: keep pending ops for the next `init`. */
  closed() {
    this.live = false;
  }

  /** A local edit. The args are stored exactly as they will travel (JSON). */
  emit(op: string, args: readonly unknown[]): PendingOp {
    const p: PendingOp = { opId: `${this.tag}-${++this.seq}`, op, args: JSON.parse(JSON.stringify(args)) as unknown[] };
    this.pending.push(p);
    this.io.savePending(this.pending);
    if (this.live) this.io.send({ type: "op", ...p });
    return p;
  }

  /** Returns the document to show. `editable` false drops pending ops (they would be refused). */
  init(doc: Doc, version: number, applied: readonly string[], editable: boolean): Doc {
    const done = new Set(applied);
    this.pending = this.pending.filter((p) => !done.has(p.opId));
    if (!editable && this.pending.length) {
      this.pending = [];
      this.io.notify("forbidden");
    }
    this.confirmed = doc;
    this.version = version;
    this.live = true;
    this.io.savePending(this.pending);
    for (const p of this.pending) this.io.send({ type: "op", ...p });
    return this.local() as Doc;
  }

  remoteOp(op: string, args: unknown[], version: number) {
    if (!this.confirmed || !this.live) return;
    if (version !== this.version + 1) return this.fail(`version gap ${this.version} -> ${version}`);
    this.confirmed = applyOp(this.confirmed, op, args);
    this.version = version;
    if (this.pending.length === 0) this.io.show(this.confirmed, { op, args });
    else this.io.show(this.local() as Doc);
  }

  ack(opId: string, version: number, dup: boolean) {
    if (!this.confirmed || !this.live) return;
    const i = this.pending.findIndex((p) => p.opId === opId);
    if (i < 0) return;
    if (!dup) {
      if (i !== 0 || version !== this.version + 1) return this.fail(`ack out of order (${this.version} -> ${version})`);
      this.confirmed = applyOp(this.confirmed, this.pending[0].op, this.pending[0].args);
      this.version = version;
    }
    this.pending.splice(i, 1);
    this.io.savePending(this.pending);
  }

  nack(opId: string, code: string) {
    // transient: keep the op and send everything again after a fresh init
    if (code === "server_error" || code === "not_ready") return this.fail(code);
    const i = this.pending.findIndex((p) => p.opId === opId);
    if (i >= 0) this.pending.splice(i, 1);
    this.io.savePending(this.pending);
    this.io.notify(code);
    if (this.confirmed) this.io.show(this.local() as Doc);
  }

  /** Access lost for good: pending ops can never be accepted. */
  revoke() {
    this.live = false;
    this.pending = [];
    this.io.savePending(this.pending);
  }

  private fail(why: string) {
    this.live = false;
    this.io.resync(why);
  }
}
