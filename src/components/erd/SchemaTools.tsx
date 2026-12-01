"use client";
// DDL import, and structure comparison (a saved version or a database dump vs the current diagram) with the
// ALTER script that applies the difference.
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { create } from "zustand";
import { useDiagramStore } from "./app-stores";
import { deserialize } from "./doc";
import { importDdl, type ImportResult } from "./ddl-import";
import { useT, type TFn } from "./i18n";
import { legacyCopy } from "./McpModal";
import { useSqlDialectStore } from "./notation";
import { diffSchemas, matchByName, RISK_ORDER, type Change, type Model, type Risk } from "./schema-diff";
import { DIALECT_LABEL, SQL_DIALECTS, type SqlDialect } from "./sql";
import { useErdStore } from "./store";
import { hasSubtypes, toPhysical, type SubtypeMode } from "./subtype-physical";
import type { DiagramFile } from "./types";

type Mode = { kind: "import" } | { kind: "db" } | { kind: "version"; label: string; file: DiagramFile };

export const useSchemaToolStore = create<{ mode: Mode | null; open: (m: Mode) => void; close: () => void }>((set) => ({
  mode: null,
  open: (mode) => set({ mode }),
  close: () => set({ mode: null }),
}));

const today = () => new Date().toISOString().slice(0, 10);
const btn = "h-7 px-3 rounded text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-default";
const primary = `${btn} bg-primary text-on-primary hover:bg-inverse-primary hover:text-white`;
const ghost = `${btn} text-primary hover:bg-selection`;
const seg = (on: boolean) =>
  `h-6 px-2 text-[11px] cursor-pointer ${on ? "bg-primary-container text-on-primary-container" : "text-on-surface-variant hover:bg-surface-variant"}`;

const RISK_COLOR: Record<Risk, string> = { danger: "var(--erd-error)", caution: "var(--erd-warning)", safe: "var(--erd-info)" };
const RISK_ICON: Record<Risk, string> = { danger: "dangerous", caution: "warning", safe: "check_circle" };

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) => {
    const done = () => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    };
    if (navigator.clipboard?.writeText)
      navigator.clipboard.writeText(text).then(done, () => {
        if (legacyCopy(text)) done();
      });
    else if (legacyCopy(text)) done();
  };
  return { copied, copy };
}

const modelOf = (file: DiagramFile): Model => {
  const d = deserialize(file);
  return { entities: d.entities, relationships: d.relationships };
};
/** the tables the DDL is written for (subtypes converted like the SQL export) */
const physical = (m: Model, mode: SubtypeMode): Model =>
  hasSubtypes(m.entities) ? { entities: toPhysical(m.entities, m.relationships, mode), relationships: m.relationships } : m;

const warningText = (t: TFn, w: ImportResult["warnings"][number]) => t(`ddl.warn.${w.code}`, w.vars);

/** source text area with a file picker */
function SourceInput({ value, onChange, placeholder }: { value: string; onChange: (s: string) => void; placeholder: string }) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) onChange(await f.text());
    e.target.value = "";
  };
  return (
    <div className="flex flex-col gap-1 min-h-0">
      <div className="flex items-center gap-2">
        <span className="text-[12px] text-on-surface-variant flex-1">{placeholder}</span>
        <input ref={fileRef} type="file" accept=".sql,.txt,.ddl" className="hidden" onChange={(e) => void onFile(e)} />
        <button className={ghost} onClick={() => fileRef.current?.click()} data-testid="ddl-file">
          {t("ddl.pickFile")}
        </button>
      </div>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        placeholder="CREATE TABLE …"
        data-testid="ddl-source"
        className="h-40 resize-y bg-surface border border-outline-variant rounded px-2 py-1.5 font-mono text-[12px] leading-[18px] text-on-surface focus:border-primary outline-none custom-scrollbar"
      />
    </div>
  );
}

function Warnings({ result }: { result: ImportResult }) {
  const t = useT();
  if (result.warnings.length === 0) return null;
  return (
    <ul className="m-0 p-0 list-none max-h-24 overflow-y-auto custom-scrollbar text-[12px] text-on-surface-variant" data-testid="ddl-warnings">
      {result.warnings.map((w, i) => (
        <li key={i} className="flex gap-1.5 leading-[18px]">
          <span className="material-symbols-outlined text-[14px] leading-[18px]" style={{ color: "var(--erd-warning)" }}>
            warning
          </span>
          {warningText(t, w)}
        </li>
      ))}
    </ul>
  );
}

function ChangeList({ changes }: { changes: Change[] }) {
  const t = useT();
  const byTable = new Map<string, Change[]>();
  for (const c of changes) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c]);
  return (
    <div className="flex flex-col gap-2 text-[12px]" data-testid="diff-changes">
      {[...byTable].map(([table, list]) => (
        <div key={table}>
          <div className="font-mono font-semibold text-on-surface">{table}</div>
          <ul className="m-0 p-0 list-none">
            {list.map((c, i) => (
              <li key={i} className="flex items-start gap-1.5 leading-[18px] pl-2" data-risk={c.risk}>
                <span className="material-symbols-outlined text-[14px] leading-[18px] shrink-0" style={{ color: RISK_COLOR[c.risk] }} aria-label={t(`diff.risk.${c.risk}`)}>
                  {RISK_ICON[c.risk]}
                </span>
                <span className="min-w-0">
                  <span className="text-on-surface">{t(`diff.kind.${c.kind}`, { name: c.name ?? "", from: c.from || "∅", to: c.to || "∅" })}</span>
                  {c.why && <span className="block text-[11px]" style={{ color: RISK_COLOR[c.risk] }}>{t(`diff.why.${c.why}`)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** changes from `before` to the current diagram, with the ALTER script */
function DiffView({ before, title, byName, initialDialect }: { before: Model; title: string; byName: boolean; initialDialect?: SqlDialect }) {
  const t = useT();
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  const storeDialect = useSqlDialectStore((s) => s.dialect);
  const [dialect, setDialect] = useState<SqlDialect>(initialDialect ?? storeDialect);
  const [mode, setMode] = useState<SubtypeMode>("rollup");
  const { copied, copy } = useCopy();
  const withSubtypes = hasSubtypes(entities) || hasSubtypes(before.entities);
  const diff = useMemo(() => {
    const after = physical({ entities, relationships }, mode);
    const from = byName ? matchByName(before, after) : physical(before, mode);
    const notes = byName ? [t("diff.noteByName")] : [];
    return diffSchemas(from, after, dialect, t("diff.header", { what: title, date: today() }), notes);
  }, [before, entities, relationships, dialect, mode, byName, title, t]);
  const counts = RISK_ORDER.map((r) => [r, diff.changes.filter((c) => c.risk === r).length] as const);

  return (
    <div className="flex flex-col gap-2 min-h-0 flex-1">
      <div className="flex items-center gap-2 flex-wrap text-[12px]">
        <span className="flex rounded overflow-hidden border border-outline-variant" role="group" aria-label={t("sqlPreview.dialect")}>
          {SQL_DIALECTS.map((d) => (
            <button key={d} className={seg(dialect === d)} onClick={() => setDialect(d)} data-testid={`diff-dialect-${d}`}>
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
        <span className="ml-auto flex items-center gap-3" data-testid="diff-summary">
          {counts.map(([r, n]) => (
            <span key={r} className="flex items-center gap-1" style={{ color: n ? RISK_COLOR[r] : undefined }}>
              <span className="material-symbols-outlined text-[14px]">{RISK_ICON[r]}</span>
              {t(`diff.risk.${r}`)} {n}
            </span>
          ))}
        </span>
      </div>
      {diff.changes.length === 0 ? (
        <div className="py-6 text-center text-[12px] text-on-surface-variant" data-testid="diff-none">
          {t("diff.none")}
        </div>
      ) : (
        <div className="flex gap-3 min-h-0 flex-1">
          <div className="w-[42%] overflow-y-auto custom-scrollbar pr-1">
            {diff.risk === "danger" && (
              <p className="m-0 mb-2 px-2 py-1.5 rounded text-[12px] border" style={{ borderColor: RISK_COLOR.danger, color: RISK_COLOR.danger }} role="alert">
                {t("diff.dangerBanner")}
              </p>
            )}
            <ChangeList changes={diff.changes} />
          </div>
          <div className="flex-1 min-w-0 flex flex-col gap-1 min-h-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold tracking-wide uppercase text-on-surface-variant flex-1">{t("diff.script")}</span>
              <button className={ghost} onClick={() => copy(diff.sql)} data-testid="diff-copy">
                {t(copied ? "sqlPreview.copied" : "sqlPreview.copy")}
              </button>
              <button className={ghost} onClick={() => download(`erd-alter-${today()}-${dialect}.sql`, diff.sql)}>
                {t("diff.download")}
              </button>
            </div>
            <pre className="flex-1 min-h-0 m-0 p-2 overflow-auto custom-scrollbar rounded border border-outline-variant bg-surface font-mono text-[12px] leading-[18px] text-on-surface whitespace-pre" data-testid="diff-sql">
              {diff.sql}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function ImportPane() {
  const t = useT();
  const close = useSchemaToolStore((s) => s.close);
  const readOnly = useErdStore((s) => s.readOnly);
  const [src, setSrc] = useState("");
  const deferred = useDeferredValue(src);
  const result = useMemo(() => (deferred.trim() ? importDdl(deferred) : null), [deferred]);
  const tables = result?.file.entities.length ?? 0;
  const open = async () => {
    if (!result || tables === 0) return;
    close();
    await useDiagramStore.getState().importFile(result.file);
  };
  return (
    <div className="flex flex-col gap-3">
      <SourceInput value={src} onChange={setSrc} placeholder={t("ddl.importHint")} />
      {result && (
        <>
          <div className="text-[12px] text-on-surface" data-testid="ddl-summary">
            {t("ddl.summary", { tables, rels: result.file.relationships.length, dialect: DIALECT_LABEL[result.dialect] })}
          </div>
          <Warnings result={result} />
        </>
      )}
      <div className="flex justify-end gap-2">
        <button className={primary} disabled={!result || tables === 0 || readOnly} onClick={() => void open()} data-testid="ddl-open">
          {t("ddl.openAsNew")}
        </button>
      </div>
    </div>
  );
}

function DbPane() {
  const t = useT();
  const [src, setSrc] = useState("");
  const deferred = useDeferredValue(src);
  const result = useMemo(() => (deferred.trim() ? importDdl(deferred) : null), [deferred]);
  const before = useMemo(() => (result ? { entities: result.file.entities.map((e) => e.entity), relationships: result.file.relationships } : null), [result]);
  return (
    <div className="flex flex-col gap-3 min-h-0 flex-1">
      <SourceInput value={src} onChange={setSrc} placeholder={t("ddl.dbHint")} />
      {result && <Warnings result={result} />}
      {before && result && result.file.entities.length > 0 && (
        <DiffView key={result.dialect} before={before} title={t("diff.database")} byName initialDialect={result.dialect} />
      )}
    </div>
  );
}

export function SchemaToolsModal() {
  const t = useT();
  const mode = useSchemaToolStore((s) => s.mode);
  const close = useSchemaToolStore((s) => s.close);
  const before = useMemo(() => (mode?.kind === "version" ? modelOf(mode.file) : null), [mode]);
  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, close]);
  if (!mode) return null;
  const title = mode.kind === "import" ? t("ddl.importTitle") : mode.kind === "db" ? t("ddl.dbTitle") : t("diff.versionTitle", { label: mode.label });
  const wide = mode.kind !== "import";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={close}>
      <div
        className={`rounded-xl shadow-2xl overflow-hidden ${wide ? "w-[1000px] h-[82vh]" : "w-[640px]"} max-w-[94vw] max-h-[88vh] flex flex-col bg-surface-container border border-outline-variant`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={title}
        data-testid="schema-tools"
      >
        <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2 shrink-0">
          <span className="material-symbols-outlined text-[18px] text-primary">{mode.kind === "import" ? "upload_file" : "difference"}</span>
          <h3 className="text-sm font-semibold text-on-surface m-0 flex-1 truncate">{title}</h3>
          <button className="material-symbols-outlined text-[18px] text-on-surface-variant hover:text-on-surface cursor-pointer" onClick={close} aria-label={t("common.close")}>
            close
          </button>
        </div>
        <div className="p-5 flex flex-col gap-3 min-h-0 flex-1 overflow-hidden">
          {mode.kind === "import" && <ImportPane />}
          {mode.kind === "db" && <DbPane />}
          {mode.kind === "version" && before && <DiffView before={before} title={mode.label} byName={false} />}
        </div>
      </div>
    </div>
  );
}
