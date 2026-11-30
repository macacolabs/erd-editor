"use client";
// Editor tab strip and breadcrumb above the canvas.
import { useErdStore } from "../store";
import { useDiagramStore } from "../app-stores";
import { findSubtype } from "../doc";
import { useT } from "../i18n";

export function EditorHeader() {
  const t = useT();
  const currentId = useDiagramStore((s) => s.currentId);
  const list = useDiagramStore((s) => s.list);
  const dirty = useDiagramStore((s) => s.dirty);
  const readOnly = useErdStore((s) => s.readOnly);
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  const entityId = useErdStore((s) => s.selectedEntityId);
  const edgeId = useErdStore((s) => s.selectedEdgeId);
  const memoId = useErdStore((s) => s.selectedMemoId);
  const name = list.find((d) => d.id === currentId)?.name ?? t("diagram.defaultName");

  const crumbs: string[] = [name];
  const entity = entities.find((e) => e.id === entityId);
  if (entity) crumbs.push(t("props.entities"), entity.name);
  const rel = relationships.find((r) => r.id === edgeId);
  if (rel) {
    const end = (id: string, sub?: string) => {
      const e = entities.find((x) => x.id === id);
      const s = e ? findSubtype(e, sub) : undefined;
      return e ? (s ? `${e.name}.${s.name}` : e.name) : "?";
    };
    crumbs.push(t("props.relationships"), `${end(rel.sourceId, rel.sourceSubtypeId)} → ${end(rel.targetId, rel.targetSubtypeId)}`);
  }
  if (memoId) crumbs.push(t("props.memos"));

  return (
    <div className="shrink-0">
      <div role="tablist" className="h-[35px] flex bg-chrome border-b border-outline-variant">
        <div
          role="tab"
          aria-selected="true"
          className="flex items-center gap-2 px-4 text-[13px] text-on-surface bg-canvas border-t-2 border-t-primary border-r border-r-outline-variant"
        >
          <span className="material-symbols-outlined text-[15px] text-primary">{readOnly ? "groups" : "schema"}</span>
          <span className="max-w-64 truncate">{name}</span>
          {dirty && !readOnly && <span className="w-2 h-2 rounded-full bg-on-surface-variant" title={t("toolbar.unsavedChanges")} />}
        </div>
      </div>
      <nav
        aria-label={t("editor.breadcrumb")}
        className="h-[26px] flex items-center gap-1 px-4 text-[12px] text-on-surface-variant bg-canvas border-b border-outline-variant"
      >
        {crumbs.map((c, i) => (
          <span key={`${i}-${c}`} className="flex items-center gap-1 min-w-0">
            {i > 0 && <span className="material-symbols-outlined text-[14px]">chevron_right</span>}
            <span className={`truncate ${i === crumbs.length - 1 && i > 0 ? "text-on-surface font-mono" : ""}`}>{c}</span>
          </span>
        ))}
      </nav>
    </div>
  );
}
