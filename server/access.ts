// Who may do what with a diagram.
import type { Db, Query } from "./db.ts";

/** Role inside a workspace (personal workspaces have one admin: their user). */
export type WsRole = "admin" | "member";

export async function workspaceRole(db: Db, userId: number, workspaceId: number): Promise<WsRole | null> {
  const rows = await db.query<{ role: WsRole }>(
    `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
    [workspaceId, userId],
  );
  return rows[0]?.role ?? null;
}

/** The user's role in the workspace a diagram belongs to; `trashed` selects diagrams in the trash instead. */
export async function diagramAccess(
  db: Db,
  userId: number,
  diagramId: number,
  o: { trashed?: boolean } = {},
): Promise<{ workspaceId: number; role: WsRole } | null> {
  const rows = await db.query<{ workspace_id: number; role: WsRole }>(
    `SELECT d.workspace_id, m.role FROM diagrams d
     JOIN workspace_members m ON m.workspace_id = d.workspace_id AND m.user_id = $2
     WHERE d.id = $1 AND d.deleted_at IS ${o.trashed ? "NOT NULL" : "NULL"}`,
    [diagramId, userId],
  );
  return rows[0] ? { workspaceId: rows[0].workspace_id, role: rows[0].role } : null;
}

export async function personalWorkspaceId(q: Query, userId: number): Promise<number> {
  const rows = await q<{ id: number }>(`SELECT id FROM workspaces WHERE kind = 'personal' AND created_by = $1`, [userId]);
  if (!rows[0]) throw new Error(`user ${userId} has no personal workspace`);
  return rows[0].id;
}

export async function createPersonalWorkspace(q: Query, userId: number, username: string): Promise<number> {
  const [w] = await q<{ id: number }>(`INSERT INTO workspaces (kind, name, created_by) VALUES ('personal', $1, $2) RETURNING id`, [username, userId]);
  await q(`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'admin')`, [w.id, userId]);
  return w.id;
}
import type { User } from "./auth.ts";

export type Role = "owner" | "editor" | "viewer";

export const canEdit = (r: Role | null) => r === "owner" || r === "editor";

export interface ShareRow {
  id: number;
  diagram_id: number;
  role: "viewer" | "editor";
}

export async function activeShare(db: Db, token: string): Promise<ShareRow | null> {
  const rows = await db.query<ShareRow>(
    `SELECT id, diagram_id, role FROM diagram_shares WHERE token = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
    [token],
  );
  return rows[0] ?? null;
}

export interface Access {
  role: Role;
  /** share link that granted the role (null for the owner) */
  shareId: number | null;
}

/** Role of `user` on diagram `id`: owner, else the role granted by `shareToken` when it belongs to this diagram. */
export async function diagramRole(db: Db, user: User, id: number, shareToken?: string | null): Promise<Access | null> {
  const exists = await db.query(`SELECT 1 FROM diagrams WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!exists[0]) return null;
  // members of the diagram's workspace have full rights ("owner")
  if (await diagramAccess(db, user.id, id)) return { role: "owner", shareId: null };
  if (!shareToken) return null;
  const share = await activeShare(db, shareToken);
  return share && share.diagram_id === id ? { role: share.role, shareId: share.id } : null;
}
