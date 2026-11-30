"use client";
// Command palette: Ctrl+P jumps to an entity / subtype / memo, Ctrl+Shift+P (or a leading ">") runs a command.
import { useEffect, useMemo, useRef, useState } from "react";
import { useErdStore } from "../store";
import { useAuthStore, useDiagramStore, useShareStore, useThemeStore } from "../app-stores";
import { useLocaleStore, useT } from "../i18n";
import { useNotationStore, useSqlDialectStore } from "../notation";
import { DIALECT_LABEL, SQL_DIALECTS } from "../sql";
import { useCanvasActions } from "../canvas-actions";
import { exportDiagramJson } from "../file-io";
import { useWorkbenchStore } from "../workbench";

interface Item {
  key: string;
  icon: string;
  label: string;
  detail?: string;
  shortcut?: string;
  run: () => void;
}

/** Case-insensitive subsequence match; lower score = better (earlier, tighter). */
function score(text: string, q: string): number | null {
  if (!q) return 0;
  const s = text.toLowerCase();
  const needle = q.toLowerCase();
  const direct = s.indexOf(needle);
  if (direct >= 0) return direct;
  let pos = -1;
  let gaps = 0;
  for (const ch of needle) {
    const next = s.indexOf(ch, pos + 1);
    if (next < 0) return null;
    gaps += next - pos - 1;
    pos = next;
  }
  return 100 + gaps;
}

export function CommandPalette() {
  const t = useT();
  const mode = useWorkbenchStore((s) => s.palette);
  const close = useWorkbenchStore((s) => s.closePalette);
  const actions = useCanvasActions();
  const entities = useErdStore((s) => s.entities);
  const memos = useErdStore((s) => s.memos);
  const readOnly = useErdStore((s) => s.readOnly);
  const authed = useAuthStore((s) => s.status) === "authed";
  const currentId = useDiagramStore((s) => s.currentId);
  const [query, setQuery] = useState(mode === "command" ? ">" : "");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const commandMode = query.startsWith(">");
  const q = (commandMode ? query.slice(1) : query).trim();

  const items = useMemo<Item[]>(() => {
    if (commandMode) {
      const wb = useWorkbenchStore.getState();
      const all: (Item & { hidden?: boolean })[] = [
        { key: "addEntity", icon: "add_box", label: t("menu.addEntity"), run: () => useErdStore.getState().addEntity(), hidden: readOnly },
        { key: "addMemo", icon: "note_add", label: t("menu.addMemo"), run: () => useErdStore.getState().addMemo(), hidden: readOnly },
        { key: "layout", icon: "account_tree", label: t("canvas.autoLayout"), run: actions.runLayout, hidden: readOnly },
        { key: "fit", icon: "fit_screen", label: t("menu.fitView"), run: actions.fit },
        { key: "save", icon: "cloud_upload", label: t("toolbar.saveDb"), shortcut: "Ctrl+S", run: () => void useDiagramStore.getState().saveCurrent(), hidden: !authed || readOnly },
        { key: "json", icon: "download", label: t("menu.saveJson"), run: () => { const s = useErdStore.getState(); exportDiagramJson(s.entities, s.relationships, s.nodePositions, s.memos); } },
        { key: "png", icon: "image", label: t("menu.exportPng"), run: actions.exportPng },
        ...SQL_DIALECTS.map((d) => ({
          key: `sql-${d}`,
          icon: "database",
          label: t("menu.exportSqlAs", { db: DIALECT_LABEL[d] }),
          run: () => {
            useSqlDialectStore.getState().setDialect(d);
            actions.exportSql();
          },
        })),
        { key: "sqlPreview", icon: "code", label: t("palette.showSql"), run: () => wb.showPanel("sql") },
        { key: "problems", icon: "error", label: t("palette.showProblems"), run: () => wb.showPanel("problems") },
        { key: "share", icon: "share", label: t("toolbar.createShareLink"), run: () => useShareStore.getState().openModal(), hidden: !authed || currentId === null || readOnly },
        { key: "side", icon: "left_panel_open", label: t("menu.toggleSide"), shortcut: "Ctrl+B", run: wb.toggleSide },
        { key: "panel", icon: "bottom_panel_open", label: t("menu.togglePanel"), shortcut: "Ctrl+J", run: wb.togglePanel },
        { key: "props", icon: "right_panel_open", label: t("menu.toggleProperties"), run: wb.toggleProperties },
        { key: "symbols", icon: "tag", label: t("menu.attrSymbols"), run: () => useNotationStore.getState().toggleAttrSymbols() },
        { key: "theme", icon: "contrast", label: t("palette.toggleTheme"), run: () => useThemeStore.getState().toggleTheme() },
        { key: "lang", icon: "translate", label: t("menu.language"), run: () => useLocaleStore.getState().toggleLocale() },
        { key: "new", icon: "draft", label: t("menu.newDiagram"), run: () => void useDiagramStore.getState().startNew(), hidden: readOnly },
      ];
      return all.filter((i) => !i.hidden);
    }
    const out: Item[] = [];
    for (const e of entities) {
      out.push({ key: `e:${e.id}`, icon: "table_rows", label: e.name, detail: e.logicalName, run: () => actions.reveal("entity", e.id) });
      for (const g of e.subtypeGroups ?? [])
        for (const s of g.subtypes)
          out.push({
            key: `s:${s.id}`,
            icon: "subdirectory_arrow_right",
            label: `${e.name}.${s.name}`,
            detail: s.logicalName || t("explorer.subtype"),
            run: () => actions.reveal("entity", e.id),
          });
    }
    memos.forEach((m, i) =>
      out.push({
        key: `m:${m.id}`,
        icon: "sticky_note_2",
        label: (m.text.split("\n")[0] || t("props.memos")).slice(0, 60),
        detail: `${t("props.memos")} ${i + 1}`,
        run: () => actions.reveal("memo", m.id),
      }),
    );
    return out;
  }, [commandMode, entities, memos, readOnly, authed, currentId, actions, t]);

  const results = useMemo(() => {
    const scored = items
      .map((it) => {
        const a = score(it.label, q);
        const b = it.detail ? score(it.detail, q) : null;
        const best = a === null ? (b === null ? null : b + 50) : b === null ? a : Math.min(a, b + 50);
        return { it, s: best };
      })
      .filter((x): x is { it: Item; s: number } => x.s !== null);
    if (q) scored.sort((x, y) => x.s - y.s);
    return scored.map((x) => x.it).slice(0, 50);
  }, [items, q]);

  const safeActive = Math.min(active, Math.max(0, results.length - 1));

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${safeActive}"]`)?.scrollIntoView({ block: "nearest" });
  }, [safeActive]);

  const run = (it: Item | undefined) => {
    if (!it) return;
    close();
    it.run();
  };

  return (
    <div className="fixed inset-0 z-[80]" onMouseDown={close} data-testid="command-palette">
      <div
        className="absolute left-1/2 top-12 -translate-x-1/2 w-[560px] max-w-[calc(100vw-32px)] rounded-md border border-outline-variant bg-surface-container shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={t("palette.title")}
      >
        <div className="p-2 border-b border-outline-variant">
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                close();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(results[safeActive]);
              }
            }}
            placeholder={t(commandMode ? "palette.commandPlaceholder" : "palette.gotoPlaceholder")}
            aria-label={t("palette.title")}
            className="w-full h-7 px-2 rounded border border-primary bg-input-bg text-[13px] text-on-surface outline-none"
            data-testid="palette-input"
          />
        </div>
        <ul ref={listRef} className="m-0 p-1 list-none max-h-[360px] overflow-y-auto custom-scrollbar" role="listbox">
          {results.length === 0 && <li className="px-3 py-2 text-[13px] text-on-surface-variant">{t("palette.noResults")}</li>}
          {results.map((it, i) => (
            <li key={it.key} data-index={i} role="option" aria-selected={i === safeActive}>
              <button
                className={`w-full h-7 px-2 rounded flex items-center gap-2 text-left text-[13px] cursor-pointer ${i === safeActive ? "bg-selection text-on-surface" : "text-on-surface hover:bg-surface-variant"}`}
                onMouseMove={() => setActive(i)}
                onClick={() => run(it)}
              >
                <span className="material-symbols-outlined text-[16px] text-on-surface-variant">{it.icon}</span>
                <span className={commandMode ? "" : "font-mono text-[12px]"}>{it.label}</span>
                {it.detail && <span className="text-[12px] text-on-surface-variant truncate">{it.detail}</span>}
                {it.shortcut && <span className="ml-auto text-[11px] font-mono text-on-surface-variant">{it.shortcut}</span>}
              </button>
            </li>
          ))}
        </ul>
        {!commandMode && (
          <div className="px-3 py-1.5 border-t border-outline-variant text-[11px] text-on-surface-variant">{t("palette.hint")}</div>
        )}
      </div>
    </div>
  );
}
