"use client";
// Right-hand properties panel: the editor for the current selection, or a diagram summary.
import { useErdStore } from "../store";
import { useDiagramStore } from "../app-stores";
import { useT } from "../i18n";
import { EntityEditor } from "../EntityEditor";
import { RelationshipEditor } from "../RelationshipEditor";
import { MemoEditor } from "../MemoEditor";
import { MultiSelectPanel } from "../MultiSelectPanel";

function Summary() {
  const t = useT();
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  const memos = useErdStore((s) => s.memos);
  const currentId = useDiagramStore((s) => s.currentId);
  const list = useDiagramStore((s) => s.list);
  const name = list.find((d) => d.id === currentId)?.name ?? t("diagram.defaultName");
  const subtypeCount = entities.reduce((n, e) => n + (e.subtypeGroups ?? []).reduce((m, g) => m + g.subtypes.length, 0), 0);
  const stat = (label: string, value: number) => (
    <div className="flex items-center justify-between h-7 text-[13px]">
      <span className="text-on-surface-variant">{label}</span>
      <span className="font-mono text-on-surface">{value}</span>
    </div>
  );
  return (
    <div className="flex flex-col min-h-0 flex-1" data-testid="properties-summary">
      <div className="h-9 px-4 flex items-center border-b border-outline-variant shrink-0">
        <h3 className="m-0 text-[13px] font-semibold text-on-surface truncate">{name}</h3>
      </div>
      <div className="p-4 flex flex-col gap-1">
        {stat(t("props.entities"), entities.length)}
        {stat(t("props.subtypes"), subtypeCount)}
        {stat(t("props.relationships"), relationships.length)}
        {stat(t("props.memos"), memos.length)}
        <p className="mt-3 mb-0 text-[12px] leading-relaxed text-on-surface-variant">{t("props.empty")}</p>
      </div>
    </div>
  );
}

export function PropertiesPanel() {
  const t = useT();
  const entityId = useErdStore((s) => s.selectedEntityId);
  const edgeId = useErdStore((s) => s.selectedEdgeId);
  const memoId = useErdStore((s) => s.selectedMemoId);
  const multi = useErdStore((s) => s.selectedEntityIds.length + s.selectedMemoIds.length > 1);
  return (
    <aside
      aria-label={t("props.title")}
      data-testid="properties-panel"
      className="w-[320px] shrink-0 flex flex-col min-h-0 bg-side border-l border-outline-variant"
    >
      <div className="h-9 shrink-0 flex items-center px-4 text-[11px] font-semibold tracking-wider uppercase text-on-surface-variant">
        {t("props.title")}
      </div>
      <div className="flex-1 min-h-0 flex flex-col border-t border-outline-variant">
        {multi ? (
          <MultiSelectPanel />
        ) : entityId ? (
          <EntityEditor />
        ) : edgeId ? (
          <RelationshipEditor />
        ) : memoId ? (
          <MemoEditor />
        ) : (
          <Summary />
        )}
      </div>
    </aside>
  );
}
