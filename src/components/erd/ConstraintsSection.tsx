"use client";
// Composite UNIQUE constraints, CHECK constraints and indexes of an entity (inside the entity editor).
import { useErdStore } from "./store";
import { useT } from "./i18n";
import { genId } from "./doc";
import type { CheckConstraint, Entity, IndexColumn, TableIndex, UniqueConstraint } from "./types";

const LABEL = "font-mono text-[11px] text-on-surface-variant uppercase tracking-wider";
const INPUT =
  "bg-input-bg border border-outline-variant rounded px-2 py-1 text-on-surface text-xs focus:outline-none focus:border-primary min-w-0";
const LINK_BTN =
  "text-primary hover:text-inverse-primary text-[11px] font-mono flex items-center gap-0.5 transition-colors cursor-pointer disabled:opacity-40";
const ICON_BTN = "text-outline-variant hover:text-error flex items-center cursor-pointer shrink-0";
const CARD = "rounded border border-outline-variant p-2 flex flex-col gap-1.5";
const TAG = "shrink-0 px-1.5 py-0.5 rounded bg-surface-variant text-[10px] font-mono uppercase tracking-wide text-on-surface-variant";

/** Ordered column chips with remove / move earlier, plus a picker for the columns not used yet. */
function ColumnPicker({
  entity,
  items,
  onChange,
  withOrder,
}: {
  entity: Entity;
  items: IndexColumn[];
  onChange: (next: IndexColumn[]) => void;
  /** index columns: ASC / DESC toggle */
  withOrder?: boolean;
}) {
  const t = useT();
  const readOnly = useErdStore((s) => s.readOnly);
  const nameOf = (id: string) => entity.columns.find((c) => c.id === id)?.name ?? "?";
  const free = entity.columns.filter((c) => !items.some((i) => i.columnId === c.id));
  return (
    <div className="flex flex-wrap items-center gap-1">
      {items.map((it, i) => (
        <span key={it.columnId} className="flex items-center gap-0.5 pl-1.5 pr-0.5 py-0.5 rounded border border-outline-variant text-[11px] font-mono text-on-surface">
          {nameOf(it.columnId)}
          {withOrder && ["TEXT", "BLOB", "VARCHAR", "CHAR"].includes(entity.columns.find((c) => c.id === it.columnId)?.type ?? "") && (
            <input
              type="number"
              min={1}
              max={3072}
              className="w-10 bg-transparent border-b border-outline-variant text-[10px] text-center focus:outline-none focus:border-primary"
              placeholder={t("constraint.prefix")}
              title={t("constraint.prefixHint")}
              disabled={readOnly}
              value={it.length ?? ""}
              data-testid="index-prefix"
              onChange={(e) => {
                const n = Number(e.target.value);
                onChange(items.map((x, j) => (j === i ? { ...x, length: Number.isInteger(n) && n > 0 ? n : undefined } : x)));
              }}
            />
          )}
          {withOrder && (
            <button
              className={`px-1 rounded text-[10px] cursor-pointer ${it.desc ? "text-primary" : "text-outline"}`}
              title={t("constraint.desc")}
              disabled={readOnly}
              onClick={() => onChange(items.map((x, j) => (j === i ? { ...x, desc: !x.desc || undefined } : x)))}
            >
              {it.desc ? "DESC" : "ASC"}
            </button>
          )}
          {i > 0 && (
            <button
              className="text-outline hover:text-on-surface cursor-pointer flex"
              title={t("constraint.moveUp")}
              disabled={readOnly}
              onClick={() => {
                const next = [...items];
                [next[i - 1], next[i]] = [next[i], next[i - 1]];
                onChange(next);
              }}
            >
              <span className="material-symbols-outlined text-[13px]">arrow_back</span>
            </button>
          )}
          <button
            className="text-outline hover:text-error cursor-pointer flex"
            title={t("constraint.removeColumn")}
            disabled={readOnly}
            onClick={() => onChange(items.filter((_, j) => j !== i))}
          >
            <span className="material-symbols-outlined text-[13px]">close</span>
          </button>
        </span>
      ))}
      {free.length > 0 && !readOnly && (
        <select
          className={`${INPUT} py-0.5 text-[11px]`}
          value=""
          onChange={(e) => e.target.value && onChange([...items, { columnId: e.target.value }])}
          data-testid="constraint-add-column"
        >
          <option value="">{t("constraint.addColumn")}</option>
          {free.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function ConstraintsSection({ entity }: { entity: Entity }) {
  const t = useT();
  const updateEntity = useErdStore((s) => s.updateEntity);
  const readOnly = useErdStore((s) => s.readOnly);
  const uniques = entity.uniques ?? [];
  const checks = entity.checks ?? [];
  const indexes = entity.indexes ?? [];
  const setUniques = (u: UniqueConstraint[]) => updateEntity(entity.id, { uniques: u });
  const setChecks = (c: CheckConstraint[]) => updateEntity(entity.id, { checks: c });
  const setIndexes = (x: TableIndex[]) => updateEntity(entity.id, { indexes: x });
  const nameInput = (value: string | undefined, onChange: (v: string) => void) => (
    <input
      className={`${INPUT} flex-1 font-mono`}
      value={value ?? ""}
      placeholder={t("constraint.namePlaceholder")}
      disabled={readOnly}
      maxLength={128}
      onChange={(e) => onChange(e.target.value)}
    />
  );
  const removeBtn = (onClick: () => void) => (
    <button className={ICON_BTN} onClick={onClick} disabled={readOnly} title={t("constraint.remove")}>
      <span className="material-symbols-outlined text-[16px]">delete</span>
    </button>
  );

  return (
    <div className="flex flex-col gap-3" data-testid="constraints-section">
      <div className="flex items-center justify-between gap-2">
        <label className={LABEL}>{t("constraint.section")}</label>
        <div className="flex items-center gap-2">
          {(
            [
              ["unique", "constraint.addUnique", () => setUniques([...uniques, { id: genId(), columnIds: [] }])],
              ["check", "constraint.addCheck", () => setChecks([...checks, { id: genId(), expression: "" }])],
              ["index", "constraint.addIndex", () => setIndexes([...indexes, { id: genId(), columns: [] }])],
            ] as const
          ).map(([k, label, add]) => (
            <button key={k} className={LINK_BTN} onClick={add} disabled={readOnly} data-testid={`add-${k}`}>
              <span className="material-symbols-outlined text-[14px]">add</span>
              {t(label)}
            </button>
          ))}
        </div>
      </div>
      {uniques.length + checks.length + indexes.length === 0 && <p className="text-[11px] text-outline m-0">{t("constraint.empty")}</p>}
      {uniques.map((u) => (
        <div key={u.id} className={CARD} data-testid="unique-editor">
          <div className="flex items-center gap-2">
            <span className={TAG}>{t("constraint.unique")}</span>
            {nameInput(u.name, (v) => setUniques(uniques.map((x) => (x.id === u.id ? { ...x, name: v || undefined } : x))))}
            {removeBtn(() => setUniques(uniques.filter((x) => x.id !== u.id)))}
          </div>
          <ColumnPicker
            entity={entity}
            items={u.columnIds.map((columnId) => ({ columnId }))}
            onChange={(cols) => setUniques(uniques.map((x) => (x.id === u.id ? { ...x, columnIds: cols.map((c) => c.columnId) } : x)))}
          />
        </div>
      ))}
      {checks.map((ck) => (
        <div key={ck.id} className={CARD} data-testid="check-editor">
          <div className="flex items-center gap-2">
            <span className={TAG}>{t("constraint.check")}</span>
            {nameInput(ck.name, (v) => setChecks(checks.map((x) => (x.id === ck.id ? { ...x, name: v || undefined } : x))))}
            {removeBtn(() => setChecks(checks.filter((x) => x.id !== ck.id)))}
          </div>
          <input
            className={`${INPUT} font-mono`}
            value={ck.expression}
            placeholder={t("constraint.expressionPlaceholder")}
            disabled={readOnly}
            maxLength={4000}
            data-testid="check-expression"
            onChange={(e) => setChecks(checks.map((x) => (x.id === ck.id ? { ...x, expression: e.target.value } : x)))}
          />
        </div>
      ))}
      {indexes.map((ix) => (
        <div key={ix.id} className={CARD} data-testid="index-editor">
          <div className="flex items-center gap-2">
            <button
              className={`${TAG} cursor-pointer ${ix.unique ? "text-primary" : ""}`}
              disabled={readOnly}
              onClick={() => setIndexes(indexes.map((x) => (x.id === ix.id ? { ...x, unique: !x.unique || undefined } : x)))}
              title={t("constraint.uniqueIndex")}
            >
              {t(ix.unique ? "constraint.uniqueIndex" : "constraint.index")}
            </button>
            {nameInput(ix.name, (v) => setIndexes(indexes.map((x) => (x.id === ix.id ? { ...x, name: v || undefined } : x))))}
            {removeBtn(() => setIndexes(indexes.filter((x) => x.id !== ix.id)))}
          </div>
          <ColumnPicker
            entity={entity}
            items={ix.columns}
            withOrder
            onChange={(cols) => setIndexes(indexes.map((x) => (x.id === ix.id ? { ...x, columns: cols } : x)))}
          />
        </div>
      ))}
    </div>
  );
}
