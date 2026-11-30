"use client";
// Supertype/subtype editing inside the entity editor.
import { useErdStore } from "./store";
import { useT } from "./i18n";
import { ColumnRow } from "./EntityEditor";
import type { Entity, Subtype, SubtypeGroup } from "./types";

const LABEL = "font-mono text-[11px] text-on-surface-variant uppercase tracking-wider";
const INPUT =
  "bg-input-bg border border-outline-variant rounded px-2 py-1.5 text-on-surface text-xs focus:outline-none focus:border-primary";
const LINK_BTN =
  "text-primary hover:text-inverse-primary text-[11px] font-mono flex items-center gap-1 transition-colors cursor-pointer";
const ICON_BTN = "text-outline-variant hover:text-error flex items-center cursor-pointer shrink-0";

export function SubtypeSection({ entity }: { entity: Entity }) {
  const t = useT();
  const addSubtypeGroup = useErdStore((s) => s.addSubtypeGroup);
  const groups = entity.subtypeGroups ?? [];
  return (
    <div className="flex flex-col gap-3" data-testid="subtype-section">
      <div className="flex items-center justify-between">
        <label className={LABEL}>{t("subtype.section")}</label>
        <button className={LINK_BTN} onClick={() => addSubtypeGroup(entity.id)} data-testid="add-subtype-group">
          <span className="material-symbols-outlined text-[14px]">add</span> {t("subtype.addGroup")}
        </button>
      </div>
      {groups.length === 0 ? (
        <p className="text-[11px] text-outline m-0">{t("subtype.empty")}</p>
      ) : (
        <>
          {groups.map((g) => (
            <GroupEditor key={g.id} entityId={entity.id} group={g} />
          ))}
          <p className="text-[10px] text-outline m-0">{t("subtype.relHint")}</p>
        </>
      )}
    </div>
  );
}

function GroupEditor({ entityId, group }: { entityId: string; group: SubtypeGroup }) {
  const t = useT();
  const updateSubtypeGroup = useErdStore((s) => s.updateSubtypeGroup);
  const deleteSubtypeGroup = useErdStore((s) => s.deleteSubtypeGroup);
  const addSubtype = useErdStore((s) => s.addSubtype);
  return (
    <div className="erd-subtype-area flex flex-col gap-2" style={{ margin: 0 }} data-testid="subtype-group-editor">
      <div className="flex items-center gap-2">
        <input
          className={`${INPUT} flex-1 min-w-0 font-sans`}
          value={group.name}
          placeholder={t("subtype.groupNamePlaceholder")}
          title={t("subtype.groupName")}
          onChange={(e) => updateSubtypeGroup(entityId, group.id, { name: e.target.value })}
        />
        <div className="flex rounded border border-outline-variant overflow-hidden shrink-0">
          {([true, false] as const).map((ex) => (
            <button
              key={String(ex)}
              className={`px-2 py-1 text-[11px] font-sans cursor-pointer transition-colors ${group.exclusive === ex ? "bg-primary text-on-primary" : "text-on-surface-variant hover:bg-surface-variant"}`}
              title={t(ex ? "subtype.exclusiveHint" : "subtype.inclusiveHint")}
              onClick={() => updateSubtypeGroup(entityId, group.id, { exclusive: ex })}
            >
              {t(ex ? "subtype.exclusive" : "subtype.inclusive")}
            </button>
          ))}
        </div>
        <button className={ICON_BTN} title={t("subtype.deleteGroup")} onClick={() => deleteSubtypeGroup(entityId, group.id)}>
          <span className="material-symbols-outlined text-[16px]">delete</span>
        </button>
      </div>
      {group.subtypes.map((st) => (
        <SubtypeEditor key={st.id} entityId={entityId} subtype={st} />
      ))}
      <button className={`${LINK_BTN} self-start`} onClick={() => addSubtype(entityId, group.id)} data-testid="add-subtype">
        <span className="material-symbols-outlined text-[14px]">add</span> {t("subtype.addSubtype")}
      </button>
    </div>
  );
}

function SubtypeEditor({ entityId, subtype }: { entityId: string; subtype: Subtype }) {
  const t = useT();
  const updateSubtype = useErdStore((s) => s.updateSubtype);
  const deleteSubtype = useErdStore((s) => s.deleteSubtype);
  const addSubtypeColumn = useErdStore((s) => s.addSubtypeColumn);
  const updateSubtypeColumn = useErdStore((s) => s.updateSubtypeColumn);
  const deleteSubtypeColumn = useErdStore((s) => s.deleteSubtypeColumn);
  return (
    <div className="erd-subtype-box flex flex-col gap-2" style={{ marginTop: 0, padding: 8 }} data-testid="subtype-editor">
      <div className="flex items-center gap-2">
        <input
          className={`${INPUT} flex-1 min-w-0 font-mono`}
          value={subtype.name}
          placeholder={t("subtype.namePlaceholder")}
          onChange={(e) => updateSubtype(entityId, subtype.id, { name: e.target.value })}
        />
        <input
          className={`${INPUT} flex-1 min-w-0 font-sans`}
          value={subtype.logicalName}
          placeholder={t("subtype.logicalPlaceholder")}
          onChange={(e) => updateSubtype(entityId, subtype.id, { logicalName: e.target.value })}
        />
        <button className={ICON_BTN} title={t("subtype.deleteSubtype")} onClick={() => deleteSubtype(entityId, subtype.id)}>
          <span className="material-symbols-outlined text-[16px]">delete</span>
        </button>
      </div>
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] text-on-surface-variant">{t("subtype.attributes")}</span>
        <button className={LINK_BTN} onClick={() => addSubtypeColumn(entityId, subtype.id)} data-testid="add-subtype-column">
          <span className="material-symbols-outlined text-[14px]">add</span> {t("subtype.addAttribute")}
        </button>
      </div>
      {subtype.columns.map((col) => (
        <ColumnRow
          key={col.id}
          col={col}
          onUpdate={(patch) => updateSubtypeColumn(entityId, subtype.id, col.id, patch)}
          onDelete={() => deleteSubtypeColumn(entityId, subtype.id, col.id)}
        />
      ))}
    </div>
  );
}
