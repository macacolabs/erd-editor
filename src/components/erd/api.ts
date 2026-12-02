// REST client for the server. Contract: docs/collab-protocol.md.
import { getT } from "./i18n";
import type { DiagramFile } from "./types";

/** Non-2xx response: HTTP status plus the server's `error` code. */
export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: init.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? body?.message ?? `HTTP ${res.status}`);
  return body as T;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export interface User {
  id: number;
  username: string;
}
export interface DiagramMeta {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  workspace_id: number;
  /** who created it (list rows only) */
  owner_name?: string | null;
}
export type WorkspaceRole = "admin" | "member";
export interface Workspace {
  id: number;
  kind: "personal" | "team";
  name: string;
  role: WorkspaceRole;
  memberCount: number;
  diagramCount: number;
  /** diagrams of this workspace in the trash (a team can be deleted only when both counts are 0) */
  trashCount: number;
}
export interface WorkspaceMember {
  userId: number;
  username: string;
  role: WorkspaceRole;
  addedAt: string;
}
export interface DiagramFull extends DiagramMeta {
  data: DiagramFile;
  /** server document version (see docs/collab-protocol.md) */
  version: number;
}
export type VersionReason = "auto" | "manual" | "before_restore" | "restore" | "before_mcp";
export interface AppConfig {
  publicUrl: string | null;
  mcpUrl: string | null;
}
export interface ConsentView {
  clientName: string;
  clientHost: string;
  registered: "dcr" | "cimd";
  scopes: ("erd:read" | "erd:write")[];
  user: { username: string } | null;
}
export interface ConnectedApp {
  id: number;
  clientName: string;
  kind: "dcr" | "cimd";
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface DiagramVersion {
  id: number;
  version: number;
  reason: VersionReason;
  label: string | null;
  created_at: string;
  username: string | null;
  entity_count: number;
}
export interface TrashedDiagram extends DiagramMeta {
  deleted_at: string;
  purge_at: string;
}
export type ShareRole = "viewer" | "editor";
export type CollabRole = "owner" | ShareRole;
export interface ShareLink {
  id: number;
  token: string;
  label: string | null;
  role: ShareRole;
  created_at: string;
  last_used_at: string | null;
  /** null = until revoked */
  expires_at?: string | null;
  /** never sent by the server (it lists active links only) */
  revoked_at?: string | null;
  /** username of the member who made the link */
  created_by_name?: string | null;
}
export interface SharedDiagram {
  id: number;
  name: string;
  role: CollabRole;
  data: DiagramFile;
}
export interface McpToken {
  id: number;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
}
export interface IssuedMcpToken extends McpToken {
  token: string;
}
interface Ok {
  ok: true;
}

const wsQuery = (workspaceId?: number) => (workspaceId === undefined ? "" : `?workspace=${workspaceId}`);

export const api = {
  register: (username: string, password: string) =>
    request<User>("/api/auth/register", json("POST", { username, password })),
  login: (username: string, password: string) => request<User>("/api/auth/login", json("POST", { username, password })),
  logout: () => request<Ok>("/api/auth/logout", json("POST")),
  me: () => request<User>("/api/auth/me"),
  /** diagrams of a workspace (default: the personal one) */
  listDiagrams: (workspaceId?: number) => request<DiagramMeta[]>(`/api/diagrams${wsQuery(workspaceId)}`),
  getDiagram: (id: number) => request<DiagramFull>(`/api/diagrams/${id}`),
  createDiagram: (name: string, data: DiagramFile, workspaceId?: number) =>
    request<DiagramMeta>("/api/diagrams", json("POST", { name, data, workspaceId })),
  moveDiagram: (id: number, workspaceId: number) =>
    request<DiagramMeta>(`/api/diagrams/${id}/move`, json("POST", { workspaceId })),
  listWorkspaces: () => request<Workspace[]>("/api/workspaces"),
  createWorkspace: (name: string) => request<Workspace>("/api/workspaces", json("POST", { name })),
  renameWorkspace: (id: number, name: string) => request<Pick<Workspace, "id" | "name">>(`/api/workspaces/${id}`, json("PATCH", { name })),
  deleteWorkspace: (id: number) => request<Ok>(`/api/workspaces/${id}`, json("DELETE")),
  listMembers: (id: number) => request<WorkspaceMember[]>(`/api/workspaces/${id}/members`),
  addMember: (id: number, username: string) => request<WorkspaceMember>(`/api/workspaces/${id}/members`, json("POST", { username })),
  setMemberRole: (id: number, userId: number, role: WorkspaceRole) =>
    request<Ok>(`/api/workspaces/${id}/members/${userId}`, json("PATCH", { role })),
  /** remove a member, or leave when `userId` is yourself; `revokeEditorLinks`: also revoke every editor link of the team */
  removeMember: (id: number, userId: number, revokeEditorLinks = false) =>
    request<Ok>(`/api/workspaces/${id}/members/${userId}${revokeEditorLinks ? "?revokeEditorLinks=1" : ""}`, json("DELETE")),
  /** `baseVersion`: refuse (409 version_conflict) if the server document has changed since that version */
  updateDiagram: (id: number, data: DiagramFile, opts: { name?: string; baseVersion?: number } = {}) =>
    request<Pick<DiagramMeta, "id" | "name" | "updated_at"> & { version: number }>(
      `/api/diagrams/${id}`,
      json("PUT", { name: opts.name, data, baseVersion: opts.baseVersion }),
    ),
  renameDiagram: (id: number, name: string) =>
    request<Pick<DiagramMeta, "id" | "name" | "updated_at">>(`/api/diagrams/${id}`, json("PATCH", { name })),
  /** moves the diagram to the trash */
  deleteDiagram: (id: number) => request<Ok>(`/api/diagrams/${id}`, json("DELETE")),
  listVersions: (id: number) => request<DiagramVersion[]>(`/api/diagrams/${id}/versions`),
  createVersion: (id: number, label?: string) => request<DiagramVersion>(`/api/diagrams/${id}/versions`, json("POST", { label })),
  getVersion: (id: number, versionId: number) =>
    request<DiagramVersion & { data: DiagramFile }>(`/api/diagrams/${id}/versions/${versionId}`),
  restoreVersion: (id: number, versionId: number) =>
    request<{ version: number }>(`/api/diagrams/${id}/versions/${versionId}/restore`, json("POST")),
  listTrash: (workspaceId?: number) => request<TrashedDiagram[]>(`/api/trash${wsQuery(workspaceId)}`),
  restoreFromTrash: (id: number) => request<DiagramMeta>(`/api/trash/${id}/restore`, json("POST")),
  purgeFromTrash: (id: number) => request<Ok>(`/api/trash/${id}`, json("DELETE")),
  listMcpTokens: () => request<McpToken[]>("/api/mcp-tokens"),
  createMcpToken: (label?: string) => request<IssuedMcpToken>("/api/mcp-tokens", json("POST", { label })),
  deleteMcpToken: (id: number) => request<Ok>(`/api/mcp-tokens/${id}`, json("DELETE")),
  listShares: (diagramId: number) => request<ShareLink[]>(`/api/diagrams/${diagramId}/shares`),
  createShare: (diagramId: number, role: ShareRole, label?: string, expiresInDays?: number) =>
    request<ShareLink>(`/api/diagrams/${diagramId}/shares`, json("POST", { role, label, expiresInDays })),
  revokeShare: (diagramId: number, shareId: number) =>
    request<Ok>(`/api/diagrams/${diagramId}/shares/${shareId}`, json("DELETE")),
  getSharedDiagram: (token: string) => request<SharedDiagram>(`/api/shared/${encodeURIComponent(token)}`),
  /** the editor's stop button: end Claude's editing session */
  releaseLock: (diagramId: number) => request<{ released: boolean }>(`/api/diagrams/${diagramId}/lock/release`, json("POST")),
  getConfig: () => request<AppConfig>("/api/config"),
  getConsent: (requestId: string) => request<ConsentView>(`/api/oauth/request?id=${encodeURIComponent(requestId)}`),
  answerConsent: (requestId: string, approve: boolean, scopes: string[]) =>
    request<{ redirect: string }>("/api/oauth/approve", json("POST", { request: requestId, approve, scopes })),
  listConnectedApps: () => request<ConnectedApp[]>("/api/oauth/grants"),
  disconnectApp: (id: number) => request<Ok>(`/api/oauth/grants/${id}`, json("DELETE")),
};

/** Server error code → i18n key. */
const ERROR_KEYS: Record<string, string> = {
  username_taken: "error.usernameTaken",
  invalid_credentials: "error.invalidCredentials",
  not_found: "error.notFound",
  name_required: "error.nameRequired",
  login_required: "error.loginRequired",
  invalid_or_revoked_share: "error.invalidShare",
  invalid_token: "error.invalidToken",
  version_conflict: "diagram.versionConflict",
  invalid_document: "error.invalidDocument",
  unsupported_version: "error.unsupportedVersion",
  too_many_attempts: "error.tooManyAttempts",
  forbidden: "error.forbidden",
  locked: "error.locked",
  user_not_found: "error.userNotFound",
  already_member: "error.alreadyMember",
  last_admin: "error.lastAdmin",
  not_empty: "error.workspaceNotEmpty",
  personal_workspace: "error.personalWorkspace",
  Unauthorized: "error.unauthorized",
  unauthorized: "error.unauthorized", // the local server's 401 code
};

/** User-facing message for an API / network error. */
export function errorMessage(e: unknown): string {
  const t = getT();
  if (e instanceof ApiError) {
    const key = ERROR_KEYS[e.code];
    return key ? t(key) : e.status === 400 ? t("error.badRequest") : t("error.generic", { code: e.code });
  }
  return e instanceof Error && e.message ? e.message : t("error.network");
}
