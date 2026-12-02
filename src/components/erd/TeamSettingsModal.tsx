"use client";
// Team settings: name, members (add by username, role, remove), leave, delete.
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, type WorkspaceMember, type WorkspaceRole } from "./api";
import { alertDialog, confirmDialog, promptDialog, useAuthStore, useDiagramStore, useWorkspaceStore } from "./app-stores";
import { useT } from "./i18n";

const btn =
  "h-7 px-2.5 rounded text-[12px] border border-outline-variant text-on-surface hover:bg-surface-variant cursor-pointer disabled:opacity-40 disabled:cursor-default";
const dangerBtn = `${btn} text-[var(--erd-error)]`;
const head = "text-[11px] font-bold tracking-[0.05em] uppercase text-on-surface-variant";

export function TeamSettingsModal() {
  const t = useT();
  const id = useWorkspaceStore((s) => s.settingsId);
  const close = useWorkspaceStore((s) => s.closeSettings);
  const team = useWorkspaceStore((s) => s.list.find((w) => w.id === s.settingsId));
  const me = useAuthStore((s) => s.user);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  /** member awaiting removal confirmation, and whether to revoke every editor link too */
  const [removing, setRemoving] = useState<{ member: WorkspaceMember; revokeEditorLinks: boolean } | null>(null);

  const isAdmin = team?.role === "admin";
  const reload = useCallback(async () => {
    if (id === null) return;
    try {
      setMembers(await api.listMembers(id));
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  }, [id]);
  useEffect(() => {
    if (id === null) return;
    api
      .listMembers(id)
      .then(setMembers)
      .catch((e) => alertDialog(errorMessage(e)));
  }, [id]);

  if (id === null || !team) return null;

  /** run an API call, then refresh members and the workspace list */
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await reload();
      await useWorkspaceStore.getState().refresh();
    } catch (e) {
      await alertDialog(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    run(async () => {
      await api.addMember(team.id, username.trim());
      setUsername("");
    });
  const rename = async () => {
    const name = await promptDialog({ title: t("workspace.renameTitle"), message: t("workspace.renamePrompt"), defaultValue: team.name });
    if (name) await run(() => api.renameWorkspace(team.id, name));
  };
  const setRole = (m: WorkspaceMember, role: WorkspaceRole) => run(() => api.setMemberRole(team.id, m.userId, role));
  const confirmRemove = async () => {
    if (!removing) return;
    const { member, revokeEditorLinks } = removing;
    setRemoving(null);
    await run(() => api.removeMember(team.id, member.userId, revokeEditorLinks));
  };
  /** leaving or deleting: the team disappears from this user's list */
  const leaveTeam = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      close();
      await useWorkspaceStore.getState().refresh();
      await useDiagramStore.getState().fetchList();
    } catch (e) {
      await alertDialog(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const leave = async () => {
    const ok = await confirmDialog({ title: t("workspace.leaveTitle"), message: t("workspace.leaveMessage", { name: team.name }), confirmText: t("workspace.leave"), danger: true });
    if (ok && me) await leaveTeam(() => api.removeMember(team.id, me.id));
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: t("workspace.deleteTitle"), message: t("workspace.deleteMessage", { name: team.name }), confirmText: t("common.delete"), danger: true });
    if (ok) await leaveTeam(() => api.deleteWorkspace(team.id));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={close}>
      <div
        data-testid="team-settings"
        className="rounded-xl shadow-2xl overflow-hidden w-[520px] max-w-[92vw] max-h-[88vh] flex flex-col bg-surface-container border border-outline-variant"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">groups</span>
          <h3 className="text-sm font-semibold text-on-surface m-0 flex-1 truncate">{team.name}</h3>
          {isAdmin && (
            <button className={btn} onClick={() => void rename()} disabled={busy}>
              {t("workspace.rename")}
            </button>
          )}
          <button className="material-symbols-outlined text-[18px] text-on-surface-variant hover:text-on-surface cursor-pointer" onClick={close} aria-label={t("common.close")}>
            close
          </button>
        </div>

        <div className="p-5 flex flex-col gap-4 overflow-y-auto custom-scrollbar">
          {isAdmin && (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (username.trim()) void add();
              }}
            >
              <label className="flex flex-col gap-1 flex-1">
                <span className={head}>{t("workspace.addMember")}</span>
                <input
                  className="h-8 px-2 rounded border border-outline-variant bg-surface text-[13px] text-on-surface outline-none focus:border-primary"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t("workspace.usernamePlaceholder")}
                  data-testid="add-member-input"
                />
              </label>
              <button type="submit" className={btn} disabled={busy || !username.trim()}>
                {t("workspace.add")}
              </button>
            </form>
          )}

          <div className="flex flex-col gap-1">
            <span className={head}>{t("workspace.membersTitle", { n: members.length })}</span>
            {members.map((m) => (
              <div key={m.userId} className="flex items-center gap-2 px-3 py-1.5 rounded border border-outline-variant text-[13px] text-on-surface" data-testid="member-row">
                <span className="material-symbols-outlined text-[16px] text-on-surface-variant">person</span>
                <span className="flex-1 min-w-0 truncate">
                  {m.username}
                  {m.userId === me?.id && <span className="text-on-surface-variant"> {t("workspace.you")}</span>}
                </span>
                {isAdmin ? (
                  <select
                    className="h-7 px-1 rounded border border-outline-variant bg-surface text-[12px] text-on-surface cursor-pointer"
                    value={m.role}
                    disabled={busy}
                    onChange={(e) => void setRole(m, e.target.value as WorkspaceRole)}
                    aria-label={t("workspace.role")}
                  >
                    <option value="admin">{t("workspace.roleAdmin")}</option>
                    <option value="member">{t("workspace.roleMember")}</option>
                  </select>
                ) : (
                  <span className="text-[12px] text-on-surface-variant">{t(m.role === "admin" ? "workspace.roleAdmin" : "workspace.roleMember")}</span>
                )}
                {isAdmin && m.userId !== me?.id && (
                  <button
                    className="material-symbols-outlined text-[16px] text-on-surface-variant hover:text-red-400 cursor-pointer"
                    onClick={() => setRemoving({ member: m, revokeEditorLinks: false })}
                    title={t("workspace.remove")}
                    aria-label={`${t("workspace.remove")}: ${m.username}`}
                  >
                    person_remove
                  </button>
                )}
              </div>
            ))}
          </div>

          {removing && (
            <div className="flex flex-col gap-2 p-3 rounded border border-[var(--erd-error)] text-[13px] text-on-surface" data-testid="remove-confirm">
              <span>{t("workspace.removeMessage", { name: removing.member.username })}</span>
              <span className="text-[12px] text-on-surface-variant">{t("workspace.removeLinksNote")}</span>
              <label className="flex items-center gap-2 text-[12px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={removing.revokeEditorLinks}
                  onChange={(e) => setRemoving({ ...removing, revokeEditorLinks: e.target.checked })}
                  data-testid="revoke-editor-links"
                />
                {t("workspace.revokeEditorLinks")}
              </label>
              <div className="flex justify-end gap-2">
                <button className={btn} onClick={() => setRemoving(null)}>
                  {t("common.cancel")}
                </button>
                <button className={dangerBtn} onClick={() => void confirmRemove()} disabled={busy}>
                  {t("workspace.remove")}
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 pt-2 border-t border-outline-variant">
            <button className={dangerBtn} onClick={() => void leave()} disabled={busy}>
              {t("workspace.leave")}
            </button>
            <span className="flex-1" />
            {isAdmin && (
              <>
                {team.diagramCount + team.trashCount > 0 && (
                  <span className="text-[11px] text-on-surface-variant">{t(team.diagramCount > 0 ? "workspace.deleteBlocked" : "workspace.deleteBlockedTrash")}</span>
                )}
                <button className={dangerBtn} onClick={() => void remove()} disabled={busy || team.diagramCount + team.trashCount > 0}>
                  {t("workspace.delete")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
