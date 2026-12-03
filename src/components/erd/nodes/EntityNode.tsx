"use client";
// Entity (table) node with inline editing and hover preview.
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useErdStore } from "../store";
import { useT, type TFn } from "../i18n";
import { ENTITY_COLORS, relationshipSides } from "../doc";
import { relationshipSideLabel } from "../RelationshipTypePicker";
import type { Column, Entity, Relationship, Subtype, SubtypeGroup } from "../types";
import { useSubtypeLayout, type SubtypeBox } from "../subtype-layout";
import { useNotationStore } from "../notation";
import { useCollabStore } from "../collab";
import { participantColor } from "../workbench/participants";
import type { EntityFlowNode } from "../flow-types";

const HANDLE_STYLE: CSSProperties = {
  width: 16,
  height: 16,
  background: "var(--erd-primary)",
  border: "2px solid var(--erd-surface-bright)",
  borderRadius: "50%",
};

const SUBTYPE_HANDLE_STYLE: CSSProperties = { ...HANDLE_STYLE, width: 12, height: 12 };
const SUBTYPE_SIDES: [Position, string][] = [
  [Position.Top, "top"],
  [Position.Right, "right"],
  [Position.Bottom, "bottom"],
  [Position.Left, "left"],
];

/** Parse "VARCHAR(255)" into type + size. */
export function parseColumnType(input: string): { type: string; size: string } {
  const v = input.trim();
  if (!v) return { type: "VARCHAR", size: "255" };
  const m = v.match(/^([a-zA-Z0-9_\s]+)(?:\(([^)]*)\))?$/);
  return m ? { type: m[1].trim().toUpperCase(), size: m[2] ? m[2].trim() : "" } : { type: v.toUpperCase(), size: "" };
}

function InlineInput({
  value,
  onChange,
  onSubmit,
  onCancel,
  className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, []);
  return (
    <input
      ref={ref}
      className={`bg-surface-container text-on-surface border border-primary rounded px-1 py-px outline-none ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onSubmit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") onSubmit();
        if (e.key === "Escape") onCancel();
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
}

function EntityNodeImpl({ data }: NodeProps<EntityFlowNode>) {
  const t = useT();
  const entity = data;
  const updateEntity = useErdStore((s) => s.updateEntity);
  const updateColumn = useErdStore((s) => s.updateColumn);
  const openEntityEditor = useErdStore((s) => s.openEntityEditor);
  const entities = useErdStore((s) => s.entities);
  const relationships = useErdStore((s) => s.relationships);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [colorOpen, setColorOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const hideTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    },
    [],
  );

  const clearHide = () => {
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };
  const showPreview = () => {
    clearHide();
    setPreviewOpen(true);
  };
  const hidePreview = () => {
    clearHide();
    hideTimer.current = window.setTimeout(() => setPreviewOpen(false), 150);
  };

  const collapsed = useErdStore((s) => s.collapsedEntityIds.includes(entity.id));
  const toggleCollapse = useErdStore((s) => s.toggleEntityCollapse);
  const updateSubtypeGroup = useErdStore((s) => s.updateSubtypeGroup);
  const updateSubtype = useErdStore((s) => s.updateSubtype);
  const updateSubtypeColumn = useErdStore((s) => s.updateSubtypeColumn);
  const pkCols = entity.columns.filter((c) => c.isPK);
  const otherCols = entity.columns.filter((c) => !c.isPK);
  const groups = entity.subtypeGroups ?? [];
  const attrSymbols = useNotationStore((s) => s.attrSymbols);
  const participants = useCollabStore((s) => s.participants);
  const youId = useCollabStore((s) => s.you?.clientId);
  const watchers = participants.filter((p) => p.focus === entity.id && p.clientId !== youId);

  /** subtype that owns a column id (undefined: the entity's own column) */
  const subtypeOfColumn = (colId: string) =>
    groups.flatMap((g) => g.subtypes).find((s) => s.columns.some((c) => c.id === colId))?.id;
  const patchColumn = (colId: string, patch: Partial<Column>) => {
    const sid = subtypeOfColumn(colId);
    if (sid) updateSubtypeColumn(entity.id, sid, colId, patch);
    else updateColumn(entity.id, colId, patch);
  };

  // publish subtype box offsets so relationship lines can attach to them
  const rootRef = useRef<HTMLDivElement>(null);
  const setEntityBoxes = useSubtypeLayout((s) => s.setEntityBoxes);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const out: Record<string, Omit<SubtypeBox, "entityId">> = {};
      root.querySelectorAll<HTMLElement>("[data-subtype-id]").forEach((el) => {
        let dx = 0;
        let dy = 0;
        for (let n: HTMLElement | null = el; n && n !== root; n = n.offsetParent as HTMLElement | null) {
          dx += n.offsetLeft;
          dy += n.offsetTop;
        }
        out[el.dataset.subtypeId as string] = { dx, dy, w: el.offsetWidth, h: el.offsetHeight };
      });
      setEntityBoxes(entity.id, out);
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(root);
    return () => obs.disconnect();
  }, [entity, collapsed, setEntityBoxes]);
  useEffect(() => () => setEntityBoxes(entity.id, {}), [entity.id, setEntityBoxes]);

  const startEdit = (key: string, v: string) => {
    if (useErdStore.getState().readOnly) return; // view-only link or phone: no inline editing
    setEditing(key);
    setDraft(v);
  };
  const cancelEdit = () => {
    setEditing(null);
    setDraft("");
  };
  const submitEdit = () => {
    if (!editing) return;
    if (editing === "entity-name") {
      const v = draft.trim();
      if (v && v !== entity.name) updateEntity(entity.id, { name: v });
    } else if (editing === "entity-logicalName") updateEntity(entity.id, { logicalName: draft.trim() });
    else if (editing.startsWith("col-name-")) {
      const cid = editing.replace("col-name-", "");
      const v = draft.trim();
      if (v) patchColumn(cid, { name: v });
    } else if (editing.startsWith("col-logicalName-")) {
      const cid = editing.replace("col-logicalName-", "");
      patchColumn(cid, { logicalName: draft.trim() });
    } else if (editing.startsWith("col-type-")) {
      const cid = editing.replace("col-type-", "");
      const { type, size } = parseColumnType(draft);
      patchColumn(cid, { type, size });
    } else if (editing.startsWith("grp-name-")) {
      const v = draft.trim();
      if (v) updateSubtypeGroup(entity.id, editing.replace("grp-name-", ""), { name: v });
    } else if (editing.startsWith("st-name-")) {
      const v = draft.trim();
      if (v) updateSubtype(entity.id, editing.replace("st-name-", ""), { name: v });
    } else if (editing.startsWith("st-logicalName-")) {
      updateSubtype(entity.id, editing.replace("st-logicalName-", ""), { logicalName: draft.trim() });
    }
    cancelEdit();
  };

  /** Constraint / index membership of a column, for the small markers after its name. */
  const keyMarks = (col: Column): { label: string; title: string }[] => {
    const marks: { label: string; title: string }[] = [];
    const uq = (entity.uniques ?? []).filter((u) => u.columnIds.includes(col.id));
    if ((col.isUnique && !col.isPK) || uq.length)
      marks.push({ label: "U", title: [t("constraint.unique"), ...uq.map((u) => u.name || u.columnIds.map((id) => entity.columns.find((c) => c.id === id)?.name).join(", "))].join(" · ") });
    const ix = (entity.indexes ?? []).filter((x) => x.columns.some((c) => c.columnId === col.id));
    if (ix.length)
      marks.push({
        label: ix.some((x) => x.unique) ? "UX" : "IX",
        title: [t("constraint.index"), ...ix.map((x) => x.name || x.columns.map((c) => entity.columns.find((cc) => cc.id === c.columnId)?.name).join(", "))].join(" · "),
      });
    return marks;
  };

  const renderColumn = (col: Column, isPkRow: boolean) => {
    const editName = editing === `col-name-${col.id}`;
    const editLogical = editing === `col-logicalName-${col.id}`;
    const editType = editing === `col-type-${col.id}`;
    return (
      <div
        key={col.id}
        className="px-3 py-0.5 leading-[15px] flex items-center justify-between gap-2 hover:bg-surface-variant group"
      >
        <div className={`flex items-center gap-1.5 min-w-0 flex-1 ${!attrSymbols && !isPkRow && !col.isFK ? `pl-5` : ``}`}>
          {attrSymbols ? (
            <span
              className="erd-attr-symbol"
              title={t(isPkRow ? "notation.identifier" : col.isNN ? "notation.mandatory" : "notation.optional")}
              data-testid="attr-symbol"
            >
              {isPkRow ? "#" : col.isNN ? "*" : "o"}
            </span>
          ) : (
            <>
              {isPkRow && (
                <span className="material-symbols-outlined text-[14px] text-pk-color shrink-0" title="Primary Key">
                  key
                </span>
              )}
              {col.isFK && (
                <span className="material-symbols-outlined text-[14px] text-fk-color shrink-0" title="Foreign Key">
                  link
                </span>
              )}
            </>
          )}
          {editName ? (
            <InlineInput
              value={draft}
              onChange={setDraft}
              onSubmit={submitEdit}
              onCancel={cancelEdit}
              className="font-mono text-[11px] font-bold w-full min-w-[60px]"
            />
          ) : (
            <span
              className={`font-mono text-[11px] font-bold whitespace-nowrap cursor-pointer hover:text-primary hover:underline ${attrSymbols && col.isFK ? "text-fk-color" : "text-on-surface"}`}
              title={t("node.dblAttrName")}
              data-testid="col-name"
              onDoubleClick={(e) => {
                e.stopPropagation();
                startEdit(`col-name-${col.id}`, col.name);
              }}
            >
              {col.name}
              {attrSymbols && col.isFK && <span className="font-normal"> (FK)</span>}
            </span>
          )}
          {editLogical ? (
            <InlineInput
              value={draft}
              onChange={setDraft}
              onSubmit={submitEdit}
              onCancel={cancelEdit}
              className="font-sans text-[10px] w-full min-w-[50px]"
            />
          ) : (
            <span
              className="font-sans text-[10px] text-on-surface-variant whitespace-nowrap shrink-0 cursor-pointer hover:text-primary hover:underline"
              title={t("node.dblLogicalName")}
              data-testid="col-logical-name"
              onDoubleClick={(e) => {
                e.stopPropagation();
                startEdit(`col-logicalName-${col.id}`, col.logicalName || "");
              }}
            >
              {col.logicalName ? (
                col.logicalName
              ) : (
                <span className="opacity-0 group-hover:opacity-60 hover:!opacity-100 text-outline text-[9px] italic">
                  {t("node.addLogical")}
                </span>
              )}
            </span>
          )}
          {col.isNN && !attrSymbols && (
            <span className="text-on-surface-variant text-[11px] font-bold shrink-0" title="NOT NULL">
              *
            </span>
          )}
          {keyMarks(col).map((m) => (
            <span
              key={m.label}
              className="shrink-0 px-0.5 rounded-sm border border-outline-variant text-[8px] leading-[11px] font-mono font-bold text-on-surface-variant"
              title={m.title}
              data-testid="col-key-mark"
            >
              {m.label}
            </span>
          ))}
        </div>
        {editType ? (
          <InlineInput
            value={draft}
            onChange={setDraft}
            onSubmit={submitEdit}
            onCancel={cancelEdit}
            className="font-mono text-[11px] w-28 text-right"
          />
        ) : (
          <span
            className="font-mono text-[11px] text-on-surface-variant shrink-0 cursor-pointer hover:text-primary hover:underline"
            title={t("node.dblType")}
            data-testid="col-type"
            onDoubleClick={(e) => {
              e.stopPropagation();
              startEdit(`col-type-${col.id}`, `${col.type}${col.size ? `(${col.size})` : ``}`);
            }}
          >
            {col.type}
            {col.size ? `(${col.size})` : ``}
          </span>
        )}
      </div>
    );
  };

  /** Text that turns into an inline input on double-click. */
  const editable = (key: string, value: string, className: string, title: string, empty?: string) =>
    editing === key ? (
      <InlineInput value={draft} onChange={setDraft} onSubmit={submitEdit} onCancel={cancelEdit} className={className} />
    ) : (
      <span
        className={`${className} whitespace-nowrap cursor-pointer hover:text-primary hover:underline`}
        title={title}
        onDoubleClick={(e) => {
          e.stopPropagation();
          startEdit(key, value);
        }}
      >
        {value || (empty && <span className="opacity-0 hover:opacity-100 text-outline text-[9px] italic">{empty}</span>)}
      </span>
    );

  const renderSubtype = (st: Subtype) => {
    const pk = st.columns.filter((c) => c.isPK);
    const rest = st.columns.filter((c) => !c.isPK);
    return (
      <div key={st.id} className="erd-subtype-box" data-subtype-id={st.id} data-testid="subtype-box">
        {SUBTYPE_SIDES.map(([pos, side]) => (
          <Handle key={side} type="source" position={pos} id={`st:${st.id}:${side}`} style={SUBTYPE_HANDLE_STYLE} />
        ))}
        <div className="erd-subtype-title">
          {editable(`st-name-${st.id}`, st.name, "font-mono text-[11px] font-bold text-on-surface", t("node.dblPhysicalName"))}
          {editable(
            `st-logicalName-${st.id}`,
            st.logicalName,
            "font-sans text-[10px] text-on-surface-variant",
            t("node.dblLogicalName"),
            t("node.addLogical"),
          )}
        </div>
        {pk.map((c) => renderColumn(c, true))}
        {rest.map((c) => renderColumn(c, false))}
        {st.columns.length === 0 && <div className="px-3 py-0.5 text-[10px] font-mono text-outline italic">{t("subtype.noAttributes")}</div>}
      </div>
    );
  };

  const renderGroup = (g: SubtypeGroup) => (
    <div key={g.id} className="erd-subtype-area" data-testid="subtype-area">
      <div className="erd-subtype-area-label">
        {editable(`grp-name-${g.id}`, g.name, "font-sans text-[11px] font-semibold text-on-surface", t("subtype.dblGroupName"))}
        <span className={`erd-subtype-badge ${g.exclusive ? "" : "is-inclusive"}`} title={t(g.exclusive ? "subtype.exclusiveHint" : "subtype.inclusiveHint")}>
          {t(g.exclusive ? "subtype.exclusive" : "subtype.inclusive")}
        </span>
      </div>
      {g.subtypes.map(renderSubtype)}
    </div>
  );

  return (
    <div ref={rootRef} style={{ position: "relative", minWidth: 250 }}>
      <Handle type="source" position={Position.Top} id="top" style={HANDLE_STYLE} />
      <Handle type="source" position={Position.Bottom} id="bottom" style={HANDLE_STYLE} />
      <Handle type="source" position={Position.Left} id="left" style={HANDLE_STYLE} />
      <Handle type="source" position={Position.Right} id="right" style={HANDLE_STYLE} />
      <Handle type="target" position={Position.Top} id="top-t" style={HANDLE_STYLE} />
      <Handle type="target" position={Position.Bottom} id="bottom-t" style={HANDLE_STYLE} />
      <Handle type="target" position={Position.Left} id="left-t" style={HANDLE_STYLE} />
      <Handle type="target" position={Position.Right} id="right-t" style={HANDLE_STYLE} />
      <div className="entity-node bg-node-bg border border-node-border rounded-lg overflow-hidden flex flex-col">
        <div style={{ height: 3, background: entity.color, flexShrink: 0 }} />
        <div
          className="bg-node-header px-3 py-2 border-b border-node-border flex justify-between items-center cursor-pointer gap-2"
          style={{ minHeight: 36 }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="material-symbols-outlined text-[16px] shrink-0" style={{ color: entity.color }}>
              table_rows
            </span>
            {editing === "entity-name" ? (
              <InlineInput
                value={draft}
                onChange={setDraft}
                onSubmit={submitEdit}
                onCancel={cancelEdit}
                className="font-mono text-xs font-bold w-full"
              />
            ) : (
              <span
                className="font-mono text-xs font-bold text-on-surface whitespace-nowrap cursor-pointer hover:text-primary hover:underline"
                title={t("node.dblPhysicalName")}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  startEdit("entity-name", entity.name);
                }}
              >
                {entity.name}
              </span>
            )}
            {editing === "entity-logicalName" ? (
              <InlineInput
                value={draft}
                onChange={setDraft}
                onSubmit={submitEdit}
                onCancel={cancelEdit}
                className="font-sans text-[11px] w-full"
              />
            ) : (
              <span
                className="font-sans text-[11px] text-on-surface-variant whitespace-nowrap shrink-0 cursor-pointer hover:text-primary hover:underline"
                title={t("node.dblLogicalName")}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  startEdit("entity-logicalName", entity.logicalName || "");
                }}
              >
                {entity.logicalName ? (
                  entity.logicalName
                ) : (
                  <span className="opacity-0 hover:opacity-100 text-outline text-[10px] italic">{t("node.addLogical")}</span>
                )}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {watchers.map((p) => (
              <span
                key={p.clientId}
                className="h-4 px-1.5 rounded text-[10px] font-semibold text-white leading-4 whitespace-nowrap"
                style={{ background: participantColor(p) }}
                title={t("collab.focusing", { name: p.username })}
                data-testid="entity-watcher"
                data-export-hide
              >
                {p.username}
              </span>
            ))}
            {collapsed && (
              <span
                className="font-mono text-[10px] text-on-surface-variant bg-surface-variant rounded px-1.5 py-px shrink-0"
                data-testid="entity-column-count"
              >
                {entity.columns.length}
              </span>
            )}
            <button
              className="text-on-surface-variant hover:text-primary cursor-pointer flex items-center"
              title={t(collapsed ? "node.expand" : "node.collapse")}
              data-testid="entity-collapse-toggle"
              onClick={(e) => {
                e.stopPropagation();
                toggleCollapse(entity.id);
              }}
            >
              <span className="material-symbols-outlined text-[16px]">{collapsed ? "unfold_more" : "unfold_less"}</span>
            </button>
            <div className="flex items-center" onMouseEnter={showPreview} onMouseLeave={hidePreview}>
              <button
                className="text-on-surface-variant hover:text-primary cursor-pointer flex items-center"
                title={t("node.infoEdit")}
                data-testid="entity-info-icon"
                onClick={(e) => {
                  e.stopPropagation();
                  clearHide();
                  setPreviewOpen(false);
                  openEntityEditor(entity.id);
                }}
              >
                <span className="material-symbols-outlined text-[16px]">info</span>
              </button>
            </div>
            <button
              className="text-on-surface-variant hover:text-on-surface cursor-pointer flex items-center"
              title={t("memo.changeColor")}
              onClick={(e) => {
                e.stopPropagation();
                setColorOpen((v) => !v);
              }}
            >
              <span className="material-symbols-outlined text-[16px]">more_horiz</span>
            </button>
          </div>
        </div>
        {colorOpen && (
          <div
            data-export-hide
            className="absolute z-[100] top-10 right-0 p-2 rounded-lg bg-surface-container border border-outline-variant shadow-xl grid grid-cols-4 gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            {ENTITY_COLORS.map((c) => (
              <button
                key={c}
                className="w-[22px] h-[22px] rounded-full cursor-pointer hover:scale-110 transition-transform"
                style={{ background: c, border: entity.color === c ? "2px solid var(--erd-on-surface)" : "2px solid transparent" }}
                onClick={() => {
                  updateEntity(entity.id, { color: c });
                  setColorOpen(false);
                }}
              />
            ))}
          </div>
        )}
        {!collapsed && (
          <>
            {pkCols.length > 0 && (
              <div className="border-b border-node-border py-1">{pkCols.map((c) => renderColumn(c, true))}</div>
            )}
            <div className="py-1">
              {otherCols.map((c) => renderColumn(c, false))}
              {entity.columns.length === 0 && (
                <div className="px-3 py-1.5 text-[11px] font-mono text-outline italic">{t("node.noColumns")}</div>
              )}
            </div>
            {(entity.checks ?? []).some((c) => c.expression.trim()) && (
              <div className="border-t border-node-border px-3 py-1 flex flex-col gap-0.5" data-testid="entity-checks">
                {(entity.checks ?? [])
                  .filter((c) => c.expression.trim())
                  .map((c) => (
                    <div key={c.id} className="font-mono text-[10px] text-on-surface-variant truncate max-w-[260px]" title={c.name || c.expression}>
                      <span className="font-bold">CHECK</span> {c.expression}
                    </div>
                  ))}
              </div>
            )}
            {groups.map(renderGroup)}
          </>
        )}
      </div>
      {previewOpen && (
        <EntityHoverPreview
          entity={entity}
          entities={entities}
          relationships={relationships}
          onMouseEnter={showPreview}
          onMouseLeave={hidePreview}
        />
      )}
    </div>
  );
}

/** "parent.column" label for an FK column (or an error hint). */
function fkTargetLabel(col: Column, entities: Entity[], t: TFn): string | null {
  if (!col.isFK || !col.refEntityId) return null;
  const ref = entities.find((e) => e.id === col.refEntityId);
  if (!ref) return t("node.fkMissingEntity");
  const rc = ref.columns.find((c) => c.id === col.refColumnId);
  return rc ? `${ref.name}.${rc.name}` : t("node.fkBrokenRef", { name: ref.name });
}

function EntityHoverPreview({
  entity,
  entities,
  relationships,
  onMouseEnter,
  onMouseLeave,
}: {
  entity: Entity;
  entities: Entity[];
  relationships: Relationship[];
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const t = useT();
  const rels = relationships.filter((r) => r.sourceId === entity.id || r.targetId === entity.id);
  return (
    <div
      className="absolute z-[90] top-10 right-0 w-72 max-h-80 overflow-y-auto custom-scrollbar p-3 rounded-lg bg-surface-container border border-outline-variant shadow-xl flex flex-col gap-2"
      data-testid="entity-hover-preview"
      data-export-hide
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex items-baseline gap-1.5 min-w-0">
        <span className="font-mono text-xs font-bold text-on-surface whitespace-nowrap">{entity.name}</span>
        {entity.logicalName && (
          <span className="font-sans text-[11px] text-on-surface-variant whitespace-nowrap">{entity.logicalName}</span>
        )}
      </div>
      <p className="text-[11px] text-on-surface-variant m-0 whitespace-pre-line">
        {entity.description || <span className="italic text-outline">{t("preview.noDescription")}</span>}
      </p>
      <div className="w-full h-px bg-outline-variant/50" />
      <div className="flex flex-col gap-1">
        {entity.columns.map((col) => {
          const fk = fkTargetLabel(col, entities, t);
          return (
            <div key={col.id} className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1 min-w-0">
                  {col.isPK && (
                    <span className="material-symbols-outlined text-[12px] text-pk-color shrink-0" title="Primary Key">
                      key
                    </span>
                  )}
                  {col.isFK && (
                    <span className="material-symbols-outlined text-[12px] text-fk-color shrink-0" title="Foreign Key">
                      link
                    </span>
                  )}
                  <span className="font-mono text-on-surface whitespace-nowrap truncate">{col.name}</span>
                  {col.isNN && <span className="text-pk-color shrink-0">*</span>}
                  {col.isUnique && (
                    <span className="font-sans text-[9px] px-1 rounded bg-surface-variant text-on-surface-variant shrink-0">
                      UQ
                    </span>
                  )}
                </div>
                <span className="font-mono text-on-surface-variant opacity-70 shrink-0">
                  {col.type}
                  {col.size ? `(${col.size})` : ``}
                </span>
              </div>
              {fk && (
                <div
                  className="pl-4 font-mono text-[9px] text-fk-color/80 whitespace-nowrap truncate"
                  data-testid="fk-target"
                >
                  {"→ "}
                  {fk}
                </div>
              )}
            </div>
          );
        })}
        {entity.columns.length === 0 && (
          <p className="text-[11px] font-mono text-outline italic m-0">{t("node.noColumns")}</p>
        )}
      </div>
      <div className="w-full h-px bg-outline-variant/50" />
      <div className="flex flex-col gap-1" data-testid="entity-relations-summary">
        <span className="font-sans text-[10px] font-bold text-on-surface-variant">
          {t("preview.relations")} {rels.length > 0 ? `(${rels.length})` : ``}
        </span>
        {rels.map((rel) => {
          const isParent = rel.sourceId === entity.id;
          const other = entities.find((e) => e.id === (isParent ? rel.targetId : rel.sourceId));
          const role = t(isParent ? "rel.roleChild" : "rel.roleParent");
          return (
            <div key={rel.id} className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1 min-w-0">
                <span
                  className={`font-sans text-[9px] px-1 rounded shrink-0 ${isParent ? `bg-fk-color/20 text-fk-color` : `bg-pk-color/20 text-pk-color`}`}
                >
                  {role}
                </span>
                <span className="font-mono text-on-surface whitespace-nowrap truncate">{other?.name ?? "?"}</span>
                {other?.logicalName && (
                  <span className="font-sans text-[10px] text-on-surface-variant whitespace-nowrap truncate">
                    {other.logicalName}
                  </span>
                )}
              </div>
              <span className="font-sans text-[9px] text-on-surface-variant opacity-70 shrink-0 whitespace-nowrap">
                {relationshipSideLabel(relationshipSides(rel), t)}
              </span>
            </div>
          );
        })}
        {rels.length === 0 && <p className="text-[11px] font-mono text-outline italic m-0">{t("preview.noRelations")}</p>}
      </div>
    </div>
  );
}

export const EntityNode = memo(EntityNodeImpl);
