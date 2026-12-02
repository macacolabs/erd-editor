"use client";
// Side bar view "history": saved versions of the current diagram (restore, save now) and the trash.
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, type DiagramVersion, type TrashedDiagram } from "../api";
import { alertDialog, confirmDialog, promptDialog, useAuthStore, useDiagramStore, useWorkspaceStore } from "../app-stores";
import { useCollabStore } from "../collab";
import { useLocaleStore, useT } from "../i18n";
import { useSchemaToolStore } from "../SchemaTools";

const btn =
  "h-6 px-2 rounded text-[12px] text-primary hover:bg-selection cursor-pointer disabled:opacity-40 disabled:cursor-default shrink-0";
const head = "text-[11px] font-bold tracking-wide uppercase text-on-surface-variant";

function useFormat() {
  const locale = useLocaleStore((s) => s.locale);
  return (iso: string) =>
    new Date(iso).toLocaleString(locale === "ko" ? "ko-KR" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
}

function Versions({ diagramId }: { diagramId: number }) {
  const t = useT();
  const fmt = useFormat();
  const version = useCollabStore((s) => s.version);
  // the server announces new versions (autosave, someone's manual save, a restore) to the room
  const tick = useCollabStore((s) => s.versionsTick);
  const [list, setList] = useState<DiagramVersion[] | null>(null);
  const [busy, setBusy] = useState(false);
  // no restore while Claude edits the diagram (the server answers 423 then)
  const locked = useCollabStore((s) => s.lock !== null);
  const reload = useCallback(() => {
    api
      .listVersions(diagramId)
      .then(setList)
      .catch(() => setList([]));
  }, [diagramId]);
  useEffect(reload, [reload, tick]);

  const saveNow = async () => {
    const label = await promptDialog({ title: t("history.saveTitle"), message: t("history.savePrompt"), defaultValue: "" });
    if (label === null) return;
    setBusy(true);
    try {
      await api.createVersion(diagramId, label || undefined);
      reload();
    } catch (e) {
      await alertDialog(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const restore = async (v: DiagramVersion) => {
    const ok = await confirmDialog({
      title: t("history.restoreTitle"),
      message: t("history.restoreMessage", { when: fmt(v.created_at) }),
      confirmText: t("history.restore"),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.restoreVersion(diagramId, v.id);
      reload();
    } catch (e) {
      await alertDialog(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const compare = async (v: DiagramVersion) => {
    try {
      const full = await api.getVersion(diagramId, v.id);
      const label = `${v.label || t(`history.reason.${v.reason}`)} · ${fmt(v.created_at)}`;
      useSchemaToolStore.getState().open({ kind: "version", label, file: full.data });
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  };

  return (
    <div className="flex flex-col gap-1" data-testid="history-versions">
      <div className="flex items-center gap-2">
        <span className={`${head} flex-1`}>{t("history.versions")}</span>
        <button className={btn} onClick={() => void saveNow()} disabled={busy} data-testid="history-save">
          {t("history.saveNow")}
        </button>
      </div>
      <p className="m-0 text-[11px] text-on-surface-variant leading-relaxed">{t("history.hint", { v: version })}</p>
      {list === null ? null : list.length === 0 ? (
        <div className="text-[12px] text-on-surface-variant py-1">{t("history.empty")}</div>
      ) : (
        list.map((v) => (
          <div key={v.id} className="group min-h-7 py-0.5 flex items-center gap-2 text-[12px] rounded hover:bg-surface-variant px-1" data-testid="history-row">
            <span className="material-symbols-outlined text-[15px] text-on-surface-variant shrink-0">
              {v.reason === "manual"
                ? "bookmark"
                : v.reason === "before_restore"
                  ? "history"
                  : v.reason === "restore"
                    ? "settings_backup_restore"
                    : v.reason === "before_mcp"
                      ? "smart_toy"
                      : "schedule"}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block truncate text-on-surface">
                {v.label || t(`history.reason.${v.reason}`)}
              </span>
              <span className="block truncate text-[11px] text-on-surface-variant">
                {fmt(v.created_at)} · v{v.version} · {t("history.entities", { n: v.entity_count })}
                {v.username ? ` · ${v.username}` : ""}
              </span>
            </span>
            <button className={`${btn} opacity-0 group-hover:opacity-100 focus:opacity-100`} onClick={() => void compare(v)} data-testid="history-compare">
              {t("history.compare")}
            </button>
            <button className={`${btn} opacity-0 group-hover:opacity-100 focus:opacity-100`} onClick={() => void restore(v)} disabled={busy || locked}>
              {t("history.restore")}
            </button>
          </div>
        ))
      )}
    </div>
  );
}

function Trash() {
  const t = useT();
  const fmt = useFormat();
  const fetchList = useDiagramStore((s) => s.fetchList);
  const listLen = useDiagramStore((s) => s.list.length);
  const [items, setItems] = useState<TrashedDiagram[] | null>(null);
  // the trash of the workspace the explorer shows; deleting for good is for its admins
  const workspaceId = useWorkspaceStore((s) => s.currentId);
  const isAdmin = useWorkspaceStore((s) => s.list.find((w) => w.id === s.currentId)?.role === "admin");
  const reload = useCallback(() => {
    api
      .listTrash(workspaceId ?? undefined)
      .then(setItems)
      .catch(() => setItems([]));
  }, [workspaceId]);
  // the diagram list changes when something is moved to the trash
  useEffect(reload, [reload, listLen]);

  const restore = async (d: TrashedDiagram) => {
    try {
      await api.restoreFromTrash(d.id);
      reload();
      await fetchList();
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  };
  const purge = async (d: TrashedDiagram) => {
    const ok = await confirmDialog({
      title: t("trash.purgeTitle"),
      message: t("trash.purgeMessage", { name: d.name }),
      confirmText: t("trash.purge"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.purgeFromTrash(d.id);
      reload();
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  };

  return (
    <div className="flex flex-col gap-1" data-testid="trash">
      <span className={head}>{t("trash.title")}</span>
      {items === null ? null : items.length === 0 ? (
        <div className="text-[12px] text-on-surface-variant py-1">{t("trash.empty")}</div>
      ) : (
        items.map((d) => (
          <div key={d.id} className="min-h-7 py-0.5 flex items-center gap-1 text-[12px] px-1 rounded hover:bg-surface-variant" data-testid="trash-row">
            <span className="flex-1 min-w-0">
              <span className="block truncate text-on-surface">{d.name}</span>
              <span className="block truncate text-[11px] text-on-surface-variant">
                {t("trash.deletedAt", { when: fmt(d.deleted_at) })} · {t("trash.purgeAt", { when: fmt(d.purge_at) })}
              </span>
            </span>
            <button className={btn} onClick={() => void restore(d)}>
              {t("trash.restore")}
            </button>
            {isAdmin && (
              <button className={`${btn} text-[var(--erd-error)]`} onClick={() => void purge(d)} aria-label={`${t("trash.purge")}: ${d.name}`}>
                <span className="material-symbols-outlined text-[15px]">delete_forever</span>
              </button>
            )}
          </div>
        ))
      )}
    </div>
  );
}

export function HistoryView() {
  const t = useT();
  const authed = useAuthStore((s) => s.status) === "authed";
  const currentId = useDiagramStore((s) => s.currentId);
  const role = useCollabStore((s) => s.role);
  if (!authed) return <p className="px-3 py-2 m-0 text-[12px] text-on-surface-variant">{t("history.loginHint")}</p>;
  return (
    <div className="px-3 py-2 flex flex-col gap-4">
      {currentId !== null && role !== "viewer" && role !== "editor" ? (
        <Versions diagramId={currentId} />
      ) : (
        <p className="m-0 text-[12px] text-on-surface-variant">{t("history.noDiagram")}</p>
      )}
      <Trash />
    </div>
  );
}
