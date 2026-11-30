// Who may do what with a diagram.
import type { Db } from "./db.ts";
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
  const own = await db.query<{ owner_id: number }>(`SELECT owner_id FROM diagrams WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!own[0]) return null;
  if (own[0].owner_id === user.id) return { role: "owner", shareId: null };
  if (!shareToken) return null;
  const share = await activeShare(db, shareToken);
  return share && share.diagram_id === id ? { role: share.role, shareId: share.id } : null;
}
