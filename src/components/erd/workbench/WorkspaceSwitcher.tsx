"use client";
// Top of the explorer: which workspace (personal / team) the diagram list shows, plus team settings.
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../api";
import { alertDialog, promptDialog, useWorkspaceStore } from "../app-stores";
import { useT } from "../i18n";

const iconBtn =
  "w-7 h-7 shrink-0 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-variant hover:text-on-surface cursor-pointer";

/** `compact`: phones (view only) — no team settings, no "new team" */
export function WorkspaceSwitcher({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const list = useWorkspaceStore((s) => s.list);
  const currentId = useWorkspaceStore((s) => s.currentId);
  const select = useWorkspaceStore((s) => s.select);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = list.find((w) => w.id === currentId);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  if (!current) return null;
  const label = (kind: string, name: string) => (kind === "personal" ? t("workspace.personal") : name);

  const createTeam = async () => {
    setOpen(false);
    const name = await promptDialog({ title: t("workspace.newTeamTitle"), message: t("workspace.newTeamPrompt"), placeholder: t("workspace.teamNamePlaceholder") });
    if (!name) return;
    try {
      const w = await api.createWorkspace(name);
      await useWorkspaceStore.getState().refresh();
      await select(w.id);
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  };

  return (
    <div ref={ref} className="relative flex items-center gap-1 px-2 py-1.5 border-b border-outline-variant" data-testid="workspace-switcher">
      <button
        className="flex-1 min-w-0 h-7 px-2 rounded flex items-center gap-1.5 text-[13px] text-on-surface hover:bg-surface-variant cursor-pointer"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="material-symbols-outlined text-[16px] text-primary">{current.kind === "personal" ? "person" : "groups"}</span>
        <span className="flex-1 min-w-0 truncate text-left font-semibold">{label(current.kind, current.name)}</span>
        <span className="material-symbols-outlined text-[16px] text-on-surface-variant">expand_more</span>
      </button>
      {!compact && current.kind === "team" && (
        <button className={iconBtn} onClick={() => openSettings(current.id)} title={t("workspace.settings")} aria-label={t("workspace.settings")} data-testid="team-settings-btn">
          <span className="material-symbols-outlined text-[16px]">settings</span>
        </button>
      )}
      {open && (
        <div
          role="listbox"
          className="absolute left-2 right-2 top-full mt-1 z-30 py-1 rounded-md border border-outline-variant bg-surface-container-low shadow-lg"
        >
          {list.map((w) => (
            <button
              key={w.id}
              role="option"
              aria-selected={w.id === currentId}
              className={`w-full h-8 px-3 flex items-center gap-2 text-[13px] text-left cursor-pointer hover:bg-surface-variant ${w.id === currentId ? "text-primary" : "text-on-surface"}`}
              onClick={() => {
                setOpen(false);
                void select(w.id).catch((e) => alertDialog(errorMessage(e)));
              }}
            >
              <span className="material-symbols-outlined text-[16px]">{w.kind === "personal" ? "person" : "groups"}</span>
              <span className="flex-1 min-w-0 truncate">{label(w.kind, w.name)}</span>
              {w.kind === "team" && <span className="text-[11px] text-on-surface-variant">{t("workspace.members", { n: w.memberCount })}</span>}
            </button>
          ))}
          {!compact && (
            <>
              <div className="my-1 border-t border-outline-variant" />
              <button className="w-full h-8 px-3 flex items-center gap-2 text-[13px] text-on-surface text-left cursor-pointer hover:bg-surface-variant" onClick={() => void createTeam()}>
                <span className="material-symbols-outlined text-[16px]">group_add</span>
                {t("workspace.newTeam")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
