// Version history (diagram_versions) and trash retention. Policy from the environment:
//   HISTORY_INTERVAL_MIN  automatic checkpoint at most this often while a diagram is edited (default 10)
//   HISTORY_KEEP          versions kept per diagram, newest first; manual ones count too (default 200)
//   HISTORY_DAYS          automatic checkpoints older than this are removed (default 90; 0 = keep)
//   TRASH_DAYS            deleted diagrams are purged after this many days (default 30; 0 = never)
import type { Db } from "./db.ts";

export type VersionReason = "auto" | "manual" | "before_restore" | "restore" | "before_mcp";

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : d;
};

export interface HistoryPolicy {
  intervalMin: number;
  keep: number;
  days: number;
  trashDays: number;
}

export function historyPolicy(env: NodeJS.ProcessEnv = process.env): HistoryPolicy {
  return {
    intervalMin: num(env.HISTORY_INTERVAL_MIN, 10),
    keep: Math.max(1, num(env.HISTORY_KEEP, 200)),
    days: num(env.HISTORY_DAYS, 90),
    trashDays: num(env.TRASH_DAYS, 30),
  };
}

export interface History {
  /** Store a version and apply the retention policy. Returns its id. */
  checkpoint(id: number, version: number, data: unknown, reason: VersionReason, userId?: number | null, label?: string | null): Promise<number>;
  /** After a snapshot write: checkpoint if the newest stored version is older than the interval. */
  autoCheckpoint(id: number, version: number, data: unknown): Promise<void>;
  /** Permanently remove diagrams that have been in the trash longer than the policy allows. */
  purgeTrash(): Promise<number>;
  readonly policy: HistoryPolicy;
}

export function createHistory(
  db: Db,
  policy = historyPolicy(),
  log: (msg: string) => void = () => {},
  /** called after a version was stored (rooms tell their clients to refresh the list) */
  onStored: (id: number) => void = () => {},
): History {
  async function prune(id: number) {
    await db.query(
      `DELETE FROM diagram_versions WHERE diagram_id = $1 AND id NOT IN (
         SELECT id FROM diagram_versions WHERE diagram_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2)`,
      [id, policy.keep],
    );
    if (policy.days > 0)
      await db.query(
        `DELETE FROM diagram_versions WHERE diagram_id = $1 AND reason = 'auto' AND created_at < now() - make_interval(days => $2)`,
        [id, policy.days],
      );
  }
  const checkpoint: History["checkpoint"] = async (id, version, data, reason, userId = null, label = null) => {
    const [row] = await db.query<{ id: number }>(
      `INSERT INTO diagram_versions (diagram_id, version, data, reason, user_id, label) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [id, version, JSON.stringify(data), reason, userId, label],
    );
    await prune(id);
    onStored(id);
    return row.id;
  };
  return {
    policy,
    checkpoint,
    async autoCheckpoint(id, version, data) {
      try {
        const [last] = await db.query<{ version: string; age_min: number }>(
          `SELECT version, EXTRACT(EPOCH FROM (now() - created_at)) / 60 AS age_min
           FROM diagram_versions WHERE diagram_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
          [id],
        );
        if (last && (Number(last.version) >= version || Number(last.age_min) < policy.intervalMin)) return;
        await checkpoint(id, version, data, "auto");
      } catch (e) {
        log(`history: checkpoint failed for diagram ${id}: ${(e as Error).message}`);
      }
    },
    async purgeTrash() {
      if (policy.trashDays <= 0) return 0;
      const rows = await db.query(
        `DELETE FROM diagrams WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(days => $1) RETURNING id`,
        [policy.trashDays],
      );
      if (rows.length) log(`history: purged ${rows.length} diagram(s) from the trash`);
      return rows.length;
    },
  };
}
