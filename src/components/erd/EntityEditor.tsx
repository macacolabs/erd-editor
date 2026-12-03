"use client";
// Entity editor modal + column row.
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useErdStore } from "./store";
import { useT } from "./i18n";
import { COLUMN_TYPES, ENTITY_COLORS } from "./doc";
import { EditorModal } from "./EditorModal";
import { confirmDeleteEntity } from "./actions";
import type { Column } from "./types";

const INTEGER_TYPES = new Set(["INT", "BIGINT", "SMALLINT", "TINYINT"]);
import { SubtypeSection } from "./SubtypeSection";
import { ConstraintsSection } from "./ConstraintsSection";

export function EntityEditor() {
  const t = useT();
  const { entities, selectedEntityId, closeEditor, updateEntity, addColumn, updateColumn, deleteColumn, moveColumn } =
    useErdStore(
      useShallow((s) => ({
        entities: s.entities,
        selectedEntityId: s.selectedEntityId,
        closeEditor: s.closeEditor,
        updateEntity: s.updateEntity,
        addColumn: s.addColumn,
        updateColumn: s.updateColumn,
        deleteColumn: s.deleteColumn,
        moveColumn: s.moveColumn,
      })),
    );
  const entity = entities.find((e) => e.id === selectedEntityId);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const resetDrag = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  if (!entity) return null;

  return (
    <EditorModal
      title={entity.name}
      icon="table_rows"
      onClose={closeEditor}
      testId="entity-editor-modal"
      headerActions={
        <button
          className="text-on-surface-variant hover:text-error transition-colors flex items-center cursor-pointer"
          onClick={() => {
            void confirmDeleteEntity(entity.id);
          }}
          title={t("delete.entity.title")}
          data-testid="entity-editor-delete"
        >
          <span className="material-symbols-outlined text-[18px]">delete</span>
        </button>
      }
    >
      <div className="p-4 flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">
              {t("entity.tableName")}
            </label>
            <input
              className="bg-input-bg border border-outline-variant rounded px-3 py-2 text-on-surface font-mono text-xs focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/50 transition-all"
              type="text"
              value={entity.name}
              onChange={(e) => updateEntity(entity.id, { name: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">{t("entity.schema")}</label>
            <input
              className="bg-input-bg border border-outline-variant rounded px-3 py-2 text-on-surface font-mono text-xs focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/50 transition-all"
              type="text"
              placeholder={t("entity.schemaPlaceholder")}
              value={entity.schema ?? ""}
              maxLength={128}
              data-testid="entity-schema"
              onChange={(e) => updateEntity(entity.id, { schema: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">
              {t("entity.logicalName")}
            </label>
            <input
              className="bg-input-bg border border-outline-variant rounded px-3 py-2 text-on-surface font-sans text-xs focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/50 transition-all"
              type="text"
              placeholder={t("entity.logicalNamePlaceholder")}
              value={entity.logicalName ?? ""}
              onChange={(e) => updateEntity(entity.id, { logicalName: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">
              {t("entity.description")}
            </label>
            <textarea
              className="bg-input-bg border border-outline-variant rounded px-3 py-2 text-on-surface font-sans text-xs h-20 resize-none focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/50 transition-all custom-scrollbar"
              placeholder={t("entity.descriptionPlaceholder")}
              value={entity.description ?? ""}
              onChange={(e) => updateEntity(entity.id, { description: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-2 mt-1">
            <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">
              {t("entity.color")}
            </label>
            <div className="grid grid-cols-6 gap-2">
              {ENTITY_COLORS.map((c) => (
                <button
                  key={c}
                  className={`w-6 h-6 rounded-full cursor-pointer hover:scale-110 transition-transform ${entity.color === c ? "ring-2 ring-primary ring-offset-2 ring-offset-surface-container-low" : ""}`}
                  style={{ background: c }}
                  title={c}
                  onClick={() => updateEntity(entity.id, { color: c })}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="w-full h-px bg-outline-variant/50" />
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">{t("entity.columns")}</label>
            <button
              className="text-primary hover:text-inverse-primary text-[11px] font-mono flex items-center gap-1 transition-colors cursor-pointer"
              onClick={() => addColumn(entity.id)}
              data-testid="add-column"
            >
              <span className="material-symbols-outlined text-[14px]">add</span> {t("entity.addColumn")}
            </button>
          </div>
          <div className="flex flex-col gap-2">
            {entity.columns.map((col, i) => (
              <ColumnRow
                key={col.id}
                col={col}
                onUpdate={(patch) => updateColumn(entity.id, col.id, patch)}
                onDelete={() => deleteColumn(entity.id, col.id)}
                dragging={dragIndex === i}
                dragOver={overIndex === i && dragIndex !== null && dragIndex !== i}
                onDragStart={() => setDragIndex(i)}
                onDragEnd={resetDrag}
                onDragOver={() => {
                  if (dragIndex !== null) setOverIndex(i);
                }}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== i) moveColumn(entity.id, dragIndex, i);
                  resetDrag();
                }}
              />
            ))}
          </div>
        </div>
        <div className="w-full h-px bg-outline-variant/50" />
        <ConstraintsSection entity={entity} />
        <div className="w-full h-px bg-outline-variant/50" />
        <SubtypeSection entity={entity} />
      </div>
    </EditorModal>
  );
}

interface ColumnRowProps {
  col: Column;
  onUpdate: (patch: Partial<Column>) => void;
  onDelete: () => void;
  dragging?: boolean;
  dragOver?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onDragOver?: () => void;
  onDrop?: () => void;
}

export function ColumnRow({ col, onUpdate, onDelete, dragging, dragOver, onDragStart, onDragEnd, onDragOver, onDrop }: ColumnRowProps) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const canAutoIncrement = INTEGER_TYPES.has(col.type);
  const autoIncrementOn = !!col.autoIncrement && canAutoIncrement;
  return (
    <div
      className={`rounded p-3 flex flex-col gap-3 group transition-colors ${expanded ? "bg-surface-variant border border-outline-variant" : "bg-surface-container border border-transparent hover:border-outline-variant"} ${dragging ? "opacity-40" : ""} ${dragOver ? "ring-1 ring-primary border-primary" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        onDragOver?.();
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDrop?.();
      }}
    >
      <div className="flex items-center justify-between cursor-pointer" onClick={() => setExpanded((v) => !v)}>
        <span
          className="material-symbols-outlined text-[16px] text-outline-variant hover:text-on-surface cursor-grab active:cursor-grabbing shrink-0 mr-1 opacity-40 group-hover:opacity-100 transition-opacity"
          title={t("column.dragReorder")}
          draggable={!!onDragStart}
          data-testid={`col-drag-${col.name}`}
          onClick={(e) => e.stopPropagation()}
          onDragStart={(e) => {
            e.dataTransfer.setData("text/plain", col.id);
            e.dataTransfer.effectAllowed = "move";
            onDragStart?.();
          }}
          onDragEnd={onDragEnd}
        >
          drag_indicator
        </span>
        <div className={`flex items-center gap-2 w-full min-w-0 ${col.isPK || col.isFK ? "" : "pl-6"}`}>
          {col.isPK && (
            <span className="material-symbols-outlined text-[16px] text-pk-color shrink-0" title="Primary Key">
              key
            </span>
          )}
          {!col.isPK && col.isFK && (
            <span className="material-symbols-outlined text-[16px] text-fk-color shrink-0" title="Foreign Key">
              link
            </span>
          )}
          <span className="flex-1 flex items-baseline gap-1.5 min-w-0">
            <span className="text-on-surface font-mono text-xs truncate">{col.name || t("column.unnamed")}</span>
            {col.logicalName && (
              <span className="text-on-surface-variant font-sans text-[10px] truncate shrink-0 max-w-20">
                {col.logicalName}
              </span>
            )}
          </span>
          <span className="text-on-surface-variant font-mono text-[11px] shrink-0">
            {col.type}
            {col.size ? `(${col.size})` : ""}
          </span>
        </div>
        <button
          className="text-outline-variant hover:text-error opacity-0 group-hover:opacity-100 transition-opacity ml-2 flex items-center cursor-pointer shrink-0"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          title={t("column.delete")}
        >
          <span className="material-symbols-outlined text-[16px]">delete</span>
        </button>
      </div>
      {expanded && (
        <div className="flex flex-col gap-2 border-t border-outline-variant/50 pt-3">
          <div className="flex items-center gap-2 w-full">
            <button
              className={`shrink-0 flex items-center cursor-pointer transition-opacity ${col.isPK ? "text-pk-color" : "text-outline-variant hover:text-pk-color"}`}
              title={t("column.togglePk")}
              onClick={() => onUpdate({ isPK: !col.isPK })}
            >
              <span className="material-symbols-outlined text-[18px]">key</span>
            </button>
            <button
              className={`shrink-0 flex items-center cursor-pointer transition-opacity ${col.isFK ? "text-fk-color" : "text-outline-variant hover:text-fk-color"}`}
              title={t("column.toggleFk")}
              onClick={() => onUpdate({ isFK: !col.isFK })}
            >
              <span className="material-symbols-outlined text-[18px]">link</span>
            </button>
            <input
              className="flex-1 min-w-0 bg-input-bg border border-outline-variant rounded px-2 py-1.5 text-on-surface font-mono text-xs focus:outline-none focus:border-primary"
              type="text"
              placeholder={t("column.namePlaceholder")}
              value={col.name}
              onChange={(e) => onUpdate({ name: e.target.value })}
            />
          </div>
          <input
            className="w-full bg-input-bg border border-outline-variant rounded px-2 py-1.5 text-on-surface font-sans text-xs focus:outline-none focus:border-primary"
            type="text"
            placeholder={t("column.logicalPlaceholder")}
            value={col.logicalName ?? ""}
            onChange={(e) => onUpdate({ logicalName: e.target.value })}
          />
          <div className="flex items-center gap-2 w-full">
            <select
              className="flex-1 min-w-0 bg-input-bg border border-outline-variant rounded px-2 py-1.5 text-on-surface font-mono text-xs focus:outline-none focus:border-primary appearance-none cursor-pointer"
              value={col.type}
              onChange={(e) => onUpdate({ type: e.target.value })}
            >
              {!col.type && <option value="">{t("column.selectType")}</option>}
              {/* types outside the list (imported DDL, Claude) must not show up as another type */}
              {col.type && !(COLUMN_TYPES as readonly string[]).includes(col.type) && <option value={col.type}>{col.type}</option>}
              {COLUMN_TYPES.map((ty) => (
                <option key={ty} value={ty}>
                  {ty}
                </option>
              ))}
            </select>
            <input
              className="w-16 bg-input-bg border border-outline-variant rounded px-2 py-1.5 text-on-surface font-mono text-xs focus:outline-none focus:border-primary"
              value={col.size}
              placeholder={t("column.sizePlaceholder")}
              onChange={(e) => onUpdate({ size: e.target.value })}
            />
          </div>
          <div className="flex items-center gap-2 w-full">
            <label className="flex items-center gap-1.5 cursor-pointer bg-input-bg border border-outline-variant rounded px-2 py-1.5 flex-1 justify-center">
              <input
                type="checkbox"
                className="rounded border-outline-variant accent-primary w-3.5 h-3.5 cursor-pointer"
                checked={col.isNN}
                onChange={(e) => onUpdate({ isNN: e.target.checked })}
              />
              <span className="font-mono text-[11px] text-on-surface-variant">NOT NULL</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer bg-input-bg border border-outline-variant rounded px-2 py-1.5 flex-1 justify-center">
              <input
                type="checkbox"
                className="rounded border-outline-variant accent-primary w-3.5 h-3.5 cursor-pointer"
                checked={col.isUnique}
                onChange={(e) => onUpdate({ isUnique: e.target.checked })}
              />
              <span className="font-mono text-[11px] text-on-surface-variant">UNIQUE</span>
            </label>
          </div>
          <label
            className={`flex items-center gap-1.5 bg-input-bg border border-outline-variant rounded px-2 py-1.5 w-full justify-center ${canAutoIncrement ? "cursor-pointer" : "opacity-50 cursor-not-allowed"}`}
            title={t(canAutoIncrement ? "column.autoIncrementHint" : "column.autoIncrementIntOnly")}
          >
            <input
              type="checkbox"
              className="rounded border-outline-variant accent-primary w-3.5 h-3.5 cursor-pointer disabled:cursor-not-allowed"
              checked={!!col.autoIncrement && canAutoIncrement}
              disabled={!canAutoIncrement}
              onChange={(e) => onUpdate(e.target.checked ? { autoIncrement: true, isNN: true } : { autoIncrement: false })}
              data-testid="column-auto-increment"
            />
            <span className="font-mono text-[11px] text-on-surface-variant">AUTO INCREMENT</span>
          </label>
          <label className="flex items-center gap-2 w-full" title={t(autoIncrementOn ? "column.defaultDisabledByAuto" : "column.defaultHint")}>
            <span className="shrink-0 font-mono text-[11px] text-on-surface-variant">DEFAULT</span>
            <input
              className="flex-1 min-w-0 bg-input-bg border border-outline-variant rounded px-2 py-1.5 text-on-surface font-mono text-xs focus:outline-none focus:border-primary disabled:opacity-50"
              value={autoIncrementOn ? "" : (col.defaultValue ?? "")}
              placeholder={t(autoIncrementOn ? "column.defaultAutoPlaceholder" : "column.defaultPlaceholder")}
              aria-label={t("column.defaultValue")}
              disabled={autoIncrementOn}
              onChange={(e) => onUpdate({ defaultValue: e.target.value })}
              data-testid="column-default"
            />
          </label>
        </div>
      )}
    </div>
  );
}
