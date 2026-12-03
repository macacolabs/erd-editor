"use client";
// Bottom panel: Problems (ERD checks with quick fixes) and a live SQL preview.
import { useMemo, useState } from "react";
import { useErdStore } from "../store";
import { useT } from "../i18n";
import { lintDoc, type Problem, type QuickFix, type Severity } from "../lint";
import { generateSql } from "../export";
import { DIALECT_LABEL, SQL_DIALECTS } from "../sql";
import { useSqlDialectStore } from "../notation";
import { hasSubtypes, toPhysical, type SubtypeMode } from "../subtype-physical";
import { sqlNotes } from "../sql-notes";
import { useCanvasActions } from "../canvas-actions";
import { useWorkbenchStore, type PanelTab } from "../workbench";

const SEV_ICON: Record<Severity, string> = { error: "error", warning: "warning", info: "info" };
const SEV_COLOR: Record<Severity, string> = {
  error: "var(--erd-error)",
  warning: "var(--erd-warning)",
  info: "var(--erd-info)",
};

/** Apply a quick fix through the store so it is undoable and synced like any edit. */
function applyFix(fix: QuickFix) {
  const st = useErdStore.getState();
  if (fix.kind === "dropColumn") {
    if (fix.subtypeId) st.deleteSubtypeColumn(fix.entityId, fix.subtypeId, fix.columnId);
    else st.deleteColumn(fix.entityId, fix.columnId);
    return;
  }
  st.addColumn(fix.entityId);
  const e = useErdStore.getState().entities.find((x) => x.id === fix.entityId);
  const col = e?.columns[e.columns.length - 1];
  if (!e || !col) return;
  if (fix.kind === "addPk") {
    const base = e.name.replace(/s$/, "").replace(/[^A-Za-z0-9_]/g, "_") || "id";
    const taken = new Set(e.columns.map((c) => c.name));
    const name = taken.has(`${base}_id`) ? "id" : `${base}_id`;
    st.updateColumn(e.id, col.id, { name, type: "BIGINT", size: "", isPK: true, isNN: true, isUnique: false });
    st.moveColumn(e.id, e.columns.length - 1, 0);
  } else {
    st.updateColumn(e.id, col.id, { name: fix.name, type: "VARCHAR", size: "20", isNN: true });
  }
}

function ProblemsView({ problems }: { problems: Problem[] }) {
  const t = useT();
  const { reveal } = useCanvasActions();
  const readOnly = useErdStore((s) => s.readOnly);
  if (problems.length === 0)
    return (
      <div className="h-full flex items-center gap-2 px-4 text-[13px] text-on-surface-variant" data-testid="problems-empty">
        <span className="material-symbols-outlined text-[16px] text-[#22c55e]">check_circle</span>
        {t("problems.none")}
      </div>
    );
  return (
    <ul className="m-0 p-0 list-none" data-testid="problems-list">
      {problems.map((p) => (
        <li key={p.id} className="group h-[26px] flex items-center gap-2 pl-4 pr-3 text-[13px] hover:bg-surface-variant">
          <button
            className="flex-1 min-w-0 h-full flex items-center gap-2 text-left cursor-pointer"
            onClick={() => {
              if (p.entityId) reveal("entity", p.entityId);
              else if (p.relationshipId) reveal("relationship", p.relationshipId);
            }}
          >
            <span className="material-symbols-outlined text-[16px] shrink-0" style={{ color: SEV_COLOR[p.severity] }} aria-label={t(`problems.${p.severity}`)}>
              {SEV_ICON[p.severity]}
            </span>
            <span className="truncate text-on-surface">{t(p.code, p.vars)}</span>
            <span className="shrink-0 font-mono text-[11px] text-on-surface-variant">{p.where}</span>
          </button>
          {p.fix && !readOnly && (
            <button
              className="shrink-0 h-5 px-2 rounded text-[11px] text-primary hover:bg-selection cursor-pointer"
              onClick={() => p.fix && applyFix(p.fix)}
              data-testid="problem-fix"
            >
              {t(`fix.${p.fix.kind}`)}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function SqlView() {
  const t = useT();
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  const [mode, setMode] = useState<SubtypeMode>("rollup");
  const dialect = useSqlDialectStore((s) => s.dialect);
  const setDialect = useSqlDialectStore((s) => s.setDialect);
  const [copied, setCopied] = useState(false);
  const withSubtypes = hasSubtypes(entities);
  const notes = useMemo(() => sqlNotes(entities, relationships, mode), [entities, relationships, mode]);
  const sql = useMemo(() => {
    if (entities.length === 0) return "";
    const tables = withSubtypes ? toPhysical(entities, relationships, mode) : entities;
    // drop the dated header line so the preview does not churn; notes are shown above the SQL instead
    return generateSql(tables, t, dialect, relationships).split("\n").slice(1).join("\n").trim();
  }, [entities, relationships, mode, withSubtypes, t, dialect]);
  const seg = (on: boolean) =>
    `h-5 px-2 text-[11px] cursor-pointer ${on ? "bg-primary-container text-on-primary-container" : "text-on-surface-variant hover:bg-surface-variant"}`;
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="h-7 shrink-0 flex items-center gap-2 px-4 text-[12px] text-on-surface-variant">
        <span className="flex rounded overflow-hidden border border-outline-variant" role="group" aria-label={t("sqlPreview.dialect")}>
          {SQL_DIALECTS.map((d) => (
            <button key={d} className={seg(dialect === d)} onClick={() => setDialect(d)} data-testid={`sql-dialect-${d}`}>
              {DIALECT_LABEL[d]}
            </button>
          ))}
        </span>
        {withSubtypes && (
          <span className="flex rounded overflow-hidden border border-outline-variant">
            <button className={seg(mode === "rollup")} onClick={() => setMode("rollup")}>
              {t("sqlMode.rollup")}
            </button>
            <button className={seg(mode === "separate")} onClick={() => setMode("separate")}>
              {t("sqlMode.separate")}
            </button>
          </span>
        )}
        <button
          className="ml-auto h-5 px-2 rounded text-[11px] text-primary hover:bg-selection cursor-pointer disabled:opacity-40"
          disabled={!sql}
          onClick={() => {
            void navigator.clipboard.writeText(sql).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          {t(copied ? "sqlPreview.copied" : "sqlPreview.copy")}
        </button>
      </div>
      {notes.length > 0 && entities.length > 0 && (
        <ul className="shrink-0 max-h-[72px] overflow-y-auto custom-scrollbar m-0 mx-4 mb-1 px-2 py-1 list-none rounded border border-outline-variant text-[12px] text-on-surface-variant" data-testid="sql-notes">
          {notes.map((n, i) => (
            <li key={i} className="flex gap-1.5 leading-[18px]">
              <span className="material-symbols-outlined text-[14px] leading-[18px]" style={{ color: "var(--erd-info)" }}>
                info
              </span>
              {t(n.key, n.vars)}
            </li>
          ))}
        </ul>
      )}
      <pre
        className="flex-1 min-h-0 m-0 px-4 pb-3 overflow-auto custom-scrollbar font-mono text-[12px] leading-[18px] text-on-surface whitespace-pre"
        data-testid="sql-preview"
      >
        {sql || t("sqlPreview.empty")}
      </pre>
    </div>
  );
}

export function useProblems() {
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  return useMemo(() => lintDoc({ entities, relationships }), [entities, relationships]);
}

export function BottomPanel() {
  const t = useT();
  const tab = useWorkbenchStore((s) => s.panelTab);
  const showPanel = useWorkbenchStore((s) => s.showPanel);
  const togglePanel = useWorkbenchStore((s) => s.togglePanel);
  const problems = useProblems();
  const tabs: { key: PanelTab; label: string; count?: number }[] = [
    { key: "problems", label: t("panel.problems"), count: problems.length },
    { key: "sql", label: t("panel.sql") },
  ];
  return (
    <section aria-label={t("panel.title")} className="h-[200px] shrink-0 flex flex-col bg-panel border-t border-outline-variant" data-testid="bottom-panel">
      <div role="tablist" className="h-8 shrink-0 flex items-stretch gap-4 px-4">
        {tabs.map((x) => (
          <button
            key={x.key}
            role="tab"
            aria-selected={tab === x.key}
            className={`flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase border-b cursor-pointer ${tab === x.key ? "text-on-surface border-primary" : "text-on-surface-variant border-transparent hover:text-on-surface"}`}
            onClick={() => showPanel(x.key)}
          >
            {x.label}
            {x.count !== undefined && x.count > 0 && (
              <span className="min-w-4 h-4 px-1 rounded-full bg-selection text-on-surface text-[10px] flex items-center justify-center">{x.count}</span>
            )}
          </button>
        ))}
        <button
          className="ml-auto my-auto w-6 h-6 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-variant hover:text-on-surface cursor-pointer"
          onClick={togglePanel}
          title={t("panel.hide")}
          aria-label={t("panel.hide")}
        >
          <span className="material-symbols-outlined text-[16px]">close</span>
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        {tab === "problems" ? <ProblemsView problems={problems} /> : <SqlView />}
      </div>
    </section>
  );
}
