// Field-level view of edit ops, to notice when someone else overwrites a value this user just set.
// Pure, loadable by Node.
import { sameValue } from "./sync.ts";

export interface FieldChange {
  /** "<op>|<target ids>|<field>" */
  key: string;
  op: string;
  /** ids the op addresses (entity, column, …) */
  target: string[];
  field: string;
  value: unknown;
}

/** Ops whose last argument is a patch object, with how many id arguments come first. */
const PATCH_OPS: Record<string, number> = {
  updateEntity: 1,
  updateColumn: 2,
  updateMemo: 1,
  updateSubtypeGroup: 2,
  updateSubtype: 2,
  updateSubtypeColumn: 3,
};

/** Layout and collection fields are not "values someone typed": moving things around is not a conflict. */
const IGNORED = new Set(["x", "y", "width", "height", "uniques", "checks", "indexes"]);

export function fieldChanges(op: string, args: readonly unknown[]): FieldChange[] {
  const n = PATCH_OPS[op];
  if (n === undefined || !Array.isArray(args)) return [];
  const target = args.slice(0, n).map(String);
  const patch = args[n];
  if (!patch || typeof patch !== "object") return [];
  return Object.entries(patch as Record<string, unknown>)
    .filter(([field]) => !IGNORED.has(field))
    .map(([field, value]) => ({ key: `${op}|${target.join("/")}|${field}`, op, target, field, value }));
}

export interface RecentEdit {
  value: unknown;
  at: number;
}

/** How long after my edit someone else's different value counts as overwriting it. */
export const CONFLICT_WINDOW_MS = 15_000;

/**
 * Changes in a remote op that overwrite a value this user set within the window, and that will stand
 * (no newer own op for the same field is still on its way, which would win instead).
 */
export function overwrites(
  recent: ReadonlyMap<string, RecentEdit>,
  pendingOps: readonly { op: string; args: readonly unknown[] }[],
  op: string,
  args: readonly unknown[],
  now: number,
): { change: FieldChange; mine: unknown }[] {
  const out: { change: FieldChange; mine: unknown }[] = [];
  for (const c of fieldChanges(op, args)) {
    const r = recent.get(c.key);
    if (!r || now - r.at > CONFLICT_WINDOW_MS || sameValue(r.value, c.value)) continue;
    if (pendingOps.some((p) => fieldChanges(p.op, p.args).some((x) => x.key === c.key))) continue;
    out.push({ change: c, mine: r.value });
  }
  return out;
}
