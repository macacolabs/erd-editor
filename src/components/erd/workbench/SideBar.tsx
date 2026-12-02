"use client";
// Side bar views: explorer (diagrams + current diagram tree), samples, collaboration.
import { useState, type ReactNode } from "react";
import { useReactFlow } from "@xyflow/react";
import { useErdStore } from "../store";
import { alertDialog, SAMPLE_KEYS, useAuthStore, useDiagramStore, useShareStore, useWorkspaceStore, type SampleKey } from "../app-stores";
import { api, errorMessage } from "../api";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { useCollabStore } from "../collab";
import { useT } from "../i18n";
import { useWorkbenchStore } from "../workbench";
import { participantColor } from "./participants";
import { useCanvasActions } from "../canvas-actions";
import { HistoryView } from "./HistoryView";

const SAMPLE_ICONS: Record<SampleKey, string> = { payment: "payments", membership: "account_tree", library: "local_library" };

const rowBase = "h-6 flex items-center gap-1.5 pr-2 text-[13px] cursor-pointer select-none";
const iconBtn =
  "w-6 h-6 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-variant hover:text-on-surface cursor-pointer";

function SectionHeader({
  title,
  open,
  onToggle,
  actions,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className="group h-[22px] flex items-center pr-1 text-[11px] font-bold tracking-wide uppercase text-on-surface">
      <button className="flex-1 h-full flex items-center gap-0.5 pl-1 text-left cursor-pointer" onClick={onToggle} aria-expanded={open}>
        <span className="material-symbols-outlined text-[16px]">{open ? "expand_more" : "chevron_right"}</span>
        {title}
      </button>
      <div className="flex items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100">{actions}</div>
    </div>
  );
}

/** "Move to another workspace…": only workspaces the user may move this diagram into. */
function MoveButton({ diagramId, name }: { diagramId: number; name: string }) {
  const t = useT();
  const list = useWorkspaceStore((s) => s.list);
  const currentId = useWorkspaceStore((s) => s.currentId);
  const [open, setOpen] = useState(false);
  const current = list.find((w) => w.id === currentId);
  // taking a diagram out of a team is for that team's admins
  const targets = current && (current.kind === "personal" || current.role === "admin") ? list.filter((w) => w.id !== currentId) : [];
  if (!targets.length) return null;
  const move = async (to: number) => {
    setOpen(false);
    try {
      await api.moveDiagram(diagramId, to);
      await useWorkspaceStore.getState().refresh();
      await useDiagramStore.getState().fetchList();
    } catch (e) {
      await alertDialog(errorMessage(e));
    }
  };
  return (
    <span className="relative">
      <button
        className={iconBtn}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={t("sidebar.move")}
        aria-label={`${t("sidebar.move")}: ${name}`}
      >
        <span className="material-symbols-outlined text-[14px]">drive_file_move</span>
      </button>
      {open && (
        <span
          className="absolute right-0 top-full mt-1 z-30 min-w-44 py-1 flex flex-col rounded-md border border-outline-variant bg-surface-container-low shadow-lg"
          onClick={(e) => e.stopPropagation()}
          onMouseLeave={() => setOpen(false)}
        >
          <span className="px-3 py-1 text-[11px] text-on-surface-variant">{t("sidebar.moveTo")}</span>
          {targets.map((w) => (
            <button key={w.id} className="h-7 px-3 flex items-center gap-2 text-[12px] text-on-surface text-left hover:bg-surface-variant cursor-pointer" onClick={() => void move(w.id)}>
              <span className="material-symbols-outlined text-[14px]">{w.kind === "personal" ? "person" : "groups"}</span>
              <span className="truncate">{w.kind === "personal" ? t("workspace.personal") : w.name}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function Explorer() {
  const t = useT();
  const rf = useReactFlow();
  const status = useAuthStore((s) => s.status);
  const openAuth = useAuthStore((s) => s.openModal);
  const list = useDiagramStore((s) => s.list);
  const currentId = useDiagramStore((s) => s.currentId);
  const open = useDiagramStore((s) => s.open);
  const startNew = useDiagramStore((s) => s.startNew);
  const rename = useDiagramStore((s) => s.rename);
  const duplicate = useDiagramStore((s) => s.duplicate);
  const remove = useDiagramStore((s) => s.remove);
  const phone = useErdStore((s) => s.deviceReadOnly);
  const inTeam = useWorkspaceStore((s) => s.list.find((w) => w.id === s.currentId)?.kind === "team");
  const entities = useErdStore((s) => s.entities);
  const memos = useErdStore((s) => s.memos);
  const selectedEntityId = useErdStore((s) => s.selectedEntityId);
  const selectEntity = useErdStore((s) => s.selectEntity);
  const selectMemo = useErdStore((s) => s.selectMemo);
  const addEntity = useErdStore((s) => s.addEntity);
  const addMemo = useErdStore((s) => s.addMemo);
  const readOnly = useErdStore((s) => s.readOnly);
  const openProperties = useWorkbenchStore((s) => s.openProperties);
  const [openDiagrams, setOpenDiagrams] = useState(true);
  const [openTree, setOpenTree] = useState(true);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const currentName = list.find((d) => d.id === currentId)?.name ?? t("diagram.defaultName");

  /** Select a node and bring it into view. */
  const reveal = (id: string, kind: "entity" | "memo") => {
    if (kind === "entity") selectEntity(id);
    else selectMemo(id);
    openProperties();
    const n = rf.getNode(id);
    if (n) {
      const w = n.measured?.width ?? 200;
      const h = n.measured?.height ?? 100;
      void rf.setCenter(n.position.x + w / 2, n.position.y + h / 2, { zoom: Math.max(rf.getZoom(), 0.9), duration: 250 });
    }
  };

  return (
    <>
      {status === "authed" && <WorkspaceSwitcher compact={phone} />}
      <SectionHeader
        title={t(status === "authed" ? "sidebar.diagrams" : "sidebar.myDiagrams")}
        open={openDiagrams}
        onToggle={() => setOpenDiagrams((v) => !v)}
        actions={
          status === "authed" && !phone && (
            <button className={iconBtn} onClick={() => void startNew()} title={t("sidebar.newDiagram")} aria-label={t("sidebar.newDiagram")}>
              <span className="material-symbols-outlined text-[16px]">add</span>
            </button>
          )
        }
      />
      {openDiagrams && (
        <div className="pb-2" data-testid="my-diagrams">
          {status !== "authed" ? (
            <div className="px-5 py-1 text-[12px] text-on-surface-variant leading-relaxed">
              {t("explorer.loginHint")}{" "}
              <button className="text-primary hover:underline cursor-pointer" onClick={openAuth}>
                {t("toolbar.login")}
              </button>
            </div>
          ) : list.length === 0 ? (
            <div className="px-5 py-1 text-[12px] text-on-surface-variant">{t("sidebar.emptyDiagrams")}</div>
          ) : (
            list.map((d) => {
              const active = d.id === currentId;
              return (
                <div
                  key={d.id}
                  className={`group ${rowBase} pl-5 ${active ? "bg-selection text-on-surface" : "text-on-surface hover:bg-surface-variant"}`}
                  onClick={() => {
                    if (!active) void open(d.id);
                  }}
                >
                  <span className="material-symbols-outlined text-[15px] text-on-surface-variant shrink-0">schema</span>
                  <span className="truncate flex-1">{d.name}</span>
                  {inTeam && d.owner_name && (
                    <span className="shrink-0 max-w-20 truncate text-[11px] text-on-surface-variant group-hover:hidden" title={t("sidebar.createdBy", { name: d.owner_name })}>
                      {d.owner_name}
                    </span>
                  )}
                  {/* hover-only actions: invisible but tappable on phones, so hidden there */}
                  <span className={`${phone ? "hidden" : "flex"} opacity-0 group-hover:opacity-100 focus-within:opacity-100`}>
                    <MoveButton diagramId={d.id} name={d.name} />
                    <button
                      className={iconBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        void rename(d.id);
                      }}
                      title={t("sidebar.rename")}
                      aria-label={`${t("sidebar.rename")}: ${d.name}`}
                    >
                      <span className="material-symbols-outlined text-[14px]">edit</span>
                    </button>
                    <button
                      className={iconBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        void duplicate(d.id);
                      }}
                      title={t("sidebar.duplicate")}
                      aria-label={`${t("sidebar.duplicate")}: ${d.name}`}
                    >
                      <span className="material-symbols-outlined text-[14px]">content_copy</span>
                    </button>
                    <button
                      className={iconBtn}
                      onClick={(e) => {
                        e.stopPropagation();
                        void remove(d.id);
                      }}
                      title={t("common.delete")}
                      aria-label={`${t("common.delete")}: ${d.name}`}
                    >
                      <span className="material-symbols-outlined text-[14px]">delete</span>
                    </button>
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}

      <SectionHeader
        title={currentName}
        open={openTree}
        onToggle={() => setOpenTree((v) => !v)}
        actions={
          !readOnly && (
            <>
              <button className={iconBtn} onClick={addEntity} title={t("menu.addEntity")} aria-label={t("menu.addEntity")} data-testid="explorer-add-entity">
                <span className="material-symbols-outlined text-[16px]">add_box</span>
              </button>
              <button className={iconBtn} onClick={() => addMemo()} title={t("menu.addMemo")} aria-label={t("menu.addMemo")} data-testid="add-memo-btn">
                <span className="material-symbols-outlined text-[16px]">note_add</span>
              </button>
            </>
          )
        }
      />
      {openTree && (
        <div className="pb-2" data-testid="entity-tree">
          {entities.length === 0 && memos.length === 0 && (
            <div className="px-5 py-1 text-[12px] text-on-surface-variant">{t("sidebar.emptyEntities")}</div>
          )}
          {entities.map((e) => {
            const subtypes = (e.subtypeGroups ?? []).flatMap((g) => g.subtypes);
            const folded = collapsed.includes(e.id);
            const sel = e.id === selectedEntityId;
            return (
              <div key={e.id}>
                <div
                  className={`${rowBase} pl-2 ${sel ? "bg-selection" : "hover:bg-surface-variant"}`}
                  onClick={() => reveal(e.id, "entity")}
                  title={e.logicalName ? `${e.name} — ${e.logicalName}` : e.name}
                >
                  <button
                    className={`w-4 h-4 flex items-center justify-center text-on-surface-variant shrink-0 ${subtypes.length ? "cursor-pointer" : "invisible"}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setCollapsed((c) => (c.includes(e.id) ? c.filter((x) => x !== e.id) : [...c, e.id]));
                    }}
                    aria-label={folded ? t("node.expand") : t("node.collapse")}
                    tabIndex={subtypes.length ? 0 : -1}
                  >
                    <span className="material-symbols-outlined text-[16px]">{folded ? "chevron_right" : "expand_more"}</span>
                  </button>
                  <span className="w-2 h-2 rounded-sm shrink-0" style={{ background: e.color }} />
                  <span className="font-mono text-[12px] truncate text-on-surface">{e.name}</span>
                  {e.logicalName && (
                    <span className="ml-auto pl-2 text-[11px] text-on-surface-variant truncate shrink-0 max-w-24">{e.logicalName}</span>
                  )}
                </div>
                {!folded &&
                  subtypes.map((s) => (
                    <div
                      key={s.id}
                      className={`${rowBase} pl-10 hover:bg-surface-variant`}
                      onClick={() => reveal(e.id, "entity")}
                    >
                      <span className="w-1.5 h-1.5 rounded-full shrink-0 border border-on-surface-variant" />
                      <span className="text-[12px] truncate text-on-surface">{s.name}</span>
                      <span className="ml-auto pl-2 text-[11px] text-on-surface-variant shrink-0">{t("explorer.subtype")}</span>
                    </div>
                  ))}
              </div>
            );
          })}
          {memos.length > 0 && (
            <div className={`${rowBase} pl-2 text-on-surface-variant`} onClick={() => reveal(memos[0].id, "memo")}>
              <span className="w-4 shrink-0" />
              <span className="material-symbols-outlined text-[14px]">sticky_note_2</span>
              <span className="text-[12px]">{t("explorer.memoCount", { n: memos.length })}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Samples() {
  const t = useT();
  const loadSample = useDiagramStore((s) => s.loadSample);
  const startNew = useDiagramStore((s) => s.startNew);
  // a view-only share session must not be replaced; on a phone, opening a sample is just viewing
  const shareReadOnly = useErdStore((s) => s.shareReadOnly);
  const phone = useErdStore((s) => s.deviceReadOnly);
  return (
    <div className="px-3 py-2 flex flex-col gap-1" data-testid="sample-diagrams">
      <p className="text-[12px] text-on-surface-variant m-0 mb-2 leading-relaxed">{t("sidebar.samplesHint")}</p>
      {!phone && (
        <button
          className="h-8 px-2 rounded flex items-center gap-2 text-[13px] text-on-surface hover:bg-surface-variant cursor-pointer disabled:opacity-40"
          onClick={() => void startNew()}
          disabled={shareReadOnly}
        >
          <span className="material-symbols-outlined text-[18px] text-on-surface-variant">draft</span>
          {t("menu.newDiagram")}
        </button>
      )}
      {SAMPLE_KEYS.map((key) => (
        <button
          key={key}
          data-testid={`sample-${key}`}
          className="h-8 px-2 rounded flex items-center gap-2 text-[13px] text-on-surface hover:bg-surface-variant cursor-pointer disabled:opacity-40"
          onClick={() => void loadSample(key)}
          disabled={shareReadOnly}
        >
          <span className="material-symbols-outlined text-[18px] text-primary">{SAMPLE_ICONS[key]}</span>
          {t(`sample.${key}`)}
        </button>
      ))}
    </div>
  );
}

function Collaboration() {
  const t = useT();
  const status = useCollabStore((s) => s.status);
  const participants = useCollabStore((s) => s.participants);
  const you = useCollabStore((s) => s.you);
  const authed = useAuthStore((s) => s.status) === "authed";
  const currentId = useDiagramStore((s) => s.currentId);
  const readOnly = useErdStore((s) => s.readOnly);
  const openShare = useShareStore((s) => s.openModal);
  const entities = useErdStore((s) => s.entities);
  const { reveal } = useCanvasActions();
  const roleLabel = (r: string) => t(`collab.role.${r}`);
  return (
    <div className="px-3 py-2 flex flex-col gap-3">
      <div className="flex items-center gap-2 text-[13px]">
        <span
          className="w-2 h-2 rounded-full"
          style={{ background: status === "live" ? "#22c55e" : status === "connecting" ? "var(--erd-warning)" : "var(--erd-outline)" }}
        />
        <span className="text-on-surface">
          {status === "live" ? t("collab.live") : status === "connecting" ? t("collab.connecting") : t("collab.notLive")}
        </span>
      </div>
      {status === "live" && (
        <div className="flex flex-col gap-1">
          <div className="text-[11px] font-bold tracking-wide uppercase text-on-surface-variant">
            {t("collab.participants", { n: participants.length })}
          </div>
          {participants.map((p) => (
            <div key={p.clientId} className="h-7 flex items-center gap-2 text-[13px]">
              <span
                className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0"
                style={{ background: participantColor(p) }}
              >
                {(p.username || "?").charAt(0).toUpperCase()}
              </span>
              <span className="truncate text-on-surface">
                {p.username}
                {you?.clientId === p.clientId && <span className="text-on-surface-variant"> {t("collab.you")}</span>}
              </span>
              <span className="ml-auto text-[11px] text-on-surface-variant shrink-0">{roleLabel(p.role)}</span>
            </div>
          ))}
          {participants.filter((p) => p.focus && entities.some((e) => e.id === p.focus)).map((p) => (
            <button
              key={`f-${p.clientId}`}
              className="h-6 -mt-1 pl-7 flex items-center gap-1 text-[12px] text-on-surface-variant hover:text-on-surface cursor-pointer text-left"
              onClick={() => p.focus && reveal("entity", p.focus)}
            >
              {t("collab.focusLine", { name: p.username, entity: entities.find((e) => e.id === p.focus)?.name ?? "" })}
            </button>
          ))}
        </div>
      )}
      {authed && currentId !== null && !readOnly && (
        <button
          className="h-8 rounded bg-primary-container text-on-primary-container text-[13px] font-semibold hover:opacity-90 cursor-pointer flex items-center justify-center gap-1.5"
          onClick={openShare}
        >
          <span className="material-symbols-outlined text-[16px]">share</span>
          {t("toolbar.createShareLink")}
        </button>
      )}
      {!authed && <p className="text-[12px] text-on-surface-variant m-0 leading-relaxed">{t("collab.loginHint")}</p>}
    </div>
  );
}

export function SideBar() {
  const t = useT();
  const view = useWorkbenchStore((s) => s.sideView);
  const title =
    view === "explorer"
      ? t("activity.explorer")
      : view === "samples"
        ? t("activity.samples")
        : view === "history"
          ? t("activity.history")
          : t("activity.collab");
  return (
    <aside
      data-testid="sidebar"
      aria-label={title}
      className="w-[260px] shrink-0 flex flex-col bg-side border-r border-outline-variant min-h-0"
    >
      <div className="h-9 shrink-0 flex items-center px-4 text-[11px] font-semibold tracking-wider uppercase text-on-surface-variant">
        {title}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        {view === "explorer" ? <Explorer /> : view === "samples" ? <Samples /> : view === "history" ? <HistoryView /> : <Collaboration />}
      </div>
    </aside>
  );
}
