"use client";
// Relationship editor modal.
import { useShallow } from "zustand/react/shallow";
import { useErdStore } from "./store";
import { useT } from "./i18n";
import { arcCandidates, findSubtype, relationshipSides } from "./doc";
import { EditorModal } from "./EditorModal";
import { confirmDeleteRelationship } from "./actions";
import { RelPreview, Segmented, relationshipSummary } from "./editors/rel-preview";
import type { Cardinality, Entity, FkAction, RelationshipSides } from "./types";

type Participation = "mandatory" | "optional";

/** "회원.고객" style end label (entity, plus the subtype when the line attaches to one). */
function endLabel(entities: Entity[], entityId: string, subtypeId?: string) {
  const e = entities.find((x) => x.id === entityId);
  if (!e) return "?";
  const st = findSubtype(e, subtypeId);
  return st ? `${e.name}.${st.name}` : e.name;
}

const FK_ACTIONS: FkAction[] = ["RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT", "NO ACTION"];

/** ON DELETE / ON UPDATE of the FK constraint this relationship stands for. */
function FkActionsSection({ relId }: { relId: string }) {
  const t = useT();
  const rel = useErdStore((s) => s.relationships.find((r) => r.id === relId));
  const update = useErdStore((s) => s.updateRelationshipFkActions);
  const readOnly = useErdStore((s) => s.readOnly);
  if (!rel) return null;
  const select = (key: "onDelete" | "onUpdate") => (
    <label className="flex items-center gap-2 text-[12px] text-on-surface">
      <span className="w-[120px] shrink-0 text-on-surface-variant">{t(`relationship.${key}`)}</span>
      <select
        value={rel[key] ?? ""}
        disabled={readOnly}
        data-testid={`rel-${key}`}
        onChange={(e) => update(rel.id, { [key]: (e.target.value || null) as FkAction | null })}
        className="flex-1 min-w-0 bg-surface border border-outline-variant rounded px-2 py-1 text-[12px] font-mono text-on-surface focus:border-primary outline-none"
      >
        <option value="">{t("relationship.fkDefault")}</option>
        {FK_ACTIONS.filter((a) => a !== "NO ACTION").map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="flex flex-col gap-2" data-testid="rel-fk-actions">
      <span className="font-mono text-[11px] text-primary tracking-wider">{t("relationship.fkActions")}</span>
      {select("onDelete")}
      {select("onUpdate")}
      <p className="text-[10px] text-outline italic m-0">{t("relationship.fkActionsHint")}</p>
    </div>
  );
}

/** Choose which other lines into the same child are mutually exclusive with this one (local extension). */
function ExclusiveArcSection({ relId }: { relId: string }) {
  const t = useT();
  const relationships = useErdStore((s) => s.relationships);
  const entities = useErdStore((s) => s.entities);
  const setExclusiveArc = useErdStore((s) => s.setExclusiveArc);
  const rel = relationships.find((r) => r.id === relId);
  if (!rel) return null;
  const candidates = arcCandidates(relationships, rel);
  const members = rel.exclusiveArcId
    ? relationships.filter((r) => r.id !== rel.id && r.exclusiveArcId === rel.exclusiveArcId).map((r) => r.id)
    : [];
  const toggle = (id: string, on: boolean) =>
    setExclusiveArc(rel.id, on ? [...members, id] : members.filter((m) => m !== id));
  return (
    <div className="flex flex-col gap-2" data-testid="rel-exclusive-arc">
      <span className="font-mono text-[11px] text-primary tracking-wider">{t("arc.section")}</span>
      {candidates.length === 0 ? (
        <p className="text-[10px] text-outline italic m-0">{t("arc.noCandidates")}</p>
      ) : (
        <>
          {candidates.map((c) => (
            <label
              key={c.id}
              className="flex items-center gap-2 bg-input-bg border border-outline-variant rounded px-3 py-2 cursor-pointer"
            >
              <input
                type="checkbox"
                className="rounded border-outline-variant accent-primary w-3.5 h-3.5 cursor-pointer"
                checked={members.includes(c.id)}
                onChange={(e) => toggle(c.id, e.target.checked)}
              />
              <span className="font-mono text-[11px] text-on-surface-variant truncate">
                {endLabel(entities, c.sourceId, c.sourceSubtypeId)} → {endLabel(entities, c.targetId, c.targetSubtypeId)}
              </span>
            </label>
          ))}
          <p className="text-[10px] text-outline italic m-0">{t("arc.hint")}</p>
        </>
      )}
    </div>
  );
}

export function RelationshipEditor() {
  const { relationships, entities, selectedEdgeId, closeEditor, updateRelationshipSides, updateRelationshipMidOffset } =
    useErdStore(
      useShallow((s) => ({
        relationships: s.relationships,
        entities: s.entities,
        selectedEdgeId: s.selectedEdgeId,
        closeEditor: s.closeEditor,
        updateRelationshipSides: s.updateRelationshipSides,
        updateRelationshipMidOffset: s.updateRelationshipMidOffset,
      })),
    );
  const t = useT();
  const rel = relationships.find((r) => r.id === selectedEdgeId);
  const sides = rel ? relationshipSides(rel) : null;
  const parent = rel ? entities.find((e) => e.id === rel.sourceId) : undefined;
  const child = rel ? entities.find((e) => e.id === rel.targetId) : undefined;
  if (!rel || !sides) return null;
  const patch = (p: Partial<RelationshipSides>) => {
    updateRelationshipSides(rel.id, p);
  };

  const participationOptions = (prefix: string) => [
    { value: "mandatory" as Participation, label: t("relEdit.mandatory"), testid: `${prefix}-mandatory` },
    { value: "optional" as Participation, label: t("relEdit.optional"), testid: `${prefix}-optional` },
  ];

  return (
    <EditorModal title={t("relEdit.title")} icon="mediation" onClose={closeEditor} testId="rel-panel">
      <div className="p-4 flex flex-col gap-6" data-testid="rel-panel-content">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs font-mono">
            <span
              className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant truncate max-w-[130px]"
              title={parent?.name}
              data-testid="rel-parent-label"
            >
              {parent?.name ?? "?"}
            </span>
            <span className="material-symbols-outlined text-[16px] text-on-surface-variant">arrow_forward</span>
            <span
              className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant truncate max-w-[130px]"
              title={child?.name}
              data-testid="rel-child-label"
            >
              {child?.name ?? "?"}
            </span>
          </div>
          <div
            className="rounded border border-outline-variant bg-input-bg p-3 flex items-center justify-center"
            data-testid="rel-preview"
          >
            <RelPreview sides={sides} />
          </div>
          <p className="text-[11px] text-on-surface-variant font-mono m-0 text-center" data-testid="rel-summary">
            {relationshipSummary(sides, t)}
          </p>
        </div>
        <div className="w-full h-px bg-outline-variant/50" />
        <div className="flex flex-col gap-3">
          <label className="font-mono text-[11px] text-primary tracking-wider flex items-baseline gap-1.5">
            {t("relEdit.parentSide")}{" "}
            <span className="text-on-surface-variant normal-case truncate">· {parent?.name ?? "?"}</span>
          </label>
          <Segmented<Participation>
            label={t("relEdit.participation")}
            value={sides.parentOptional ? "optional" : "mandatory"}
            options={participationOptions("rel-parent")}
            onChange={(v) => patch({ parentOptional: v === "optional" })}
          />
        </div>
        <div className="w-full h-px bg-outline-variant/50" />
        <div className="flex flex-col gap-3">
          <label className="font-mono text-[11px] text-primary tracking-wider flex items-baseline gap-1.5">
            {t("relEdit.childSide")}{" "}
            <span className="text-on-surface-variant normal-case truncate">· {child?.name ?? "?"}</span>
          </label>
          <Segmented<Participation>
            label={t("relEdit.participation")}
            value={sides.childOptional ? "optional" : "mandatory"}
            options={participationOptions("rel-child")}
            onChange={(v) => patch({ childOptional: v === "optional" })}
          />
          <Segmented<Cardinality>
            label={t("relEdit.cardinality")}
            value={sides.childCardinality}
            options={[
              { value: "one", label: t("relEdit.cardOne"), testid: "rel-card-one" },
              { value: "many", label: t("relEdit.cardMany"), testid: "rel-card-many" },
            ]}
            onChange={(v) => patch({ childCardinality: v })}
          />
          <label
            className={`flex items-center gap-2 bg-input-bg border border-outline-variant rounded px-3 py-2 ${sides.childOptional ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
            data-testid="rel-identifying"
          >
            <input
              type="checkbox"
              className="rounded border-outline-variant accent-primary w-3.5 h-3.5 cursor-pointer disabled:cursor-not-allowed"
              checked={sides.identifying}
              disabled={sides.childOptional}
              onChange={(e) => patch({ identifying: e.target.checked })}
            />
            <span className="font-mono text-[11px] text-on-surface-variant">{t("relEdit.identifying")}</span>
          </label>
          <p className="text-[10px] text-outline italic m-0">
            {sides.childOptional
              ? t("relEdit.identHintOptional")
              : sides.identifying
                ? t("relEdit.identHintOn")
                : t("relEdit.identHintOff")}
          </p>
        </div>
        <div className="w-full h-px bg-outline-variant/50" />
        <FkActionsSection relId={rel.id} />
        <div className="w-full h-px bg-outline-variant/50" />
        <ExclusiveArcSection relId={rel.id} />
        {!!rel.midOffset && (
          <>
            <div className="w-full h-px bg-outline-variant/50" />
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-mono text-on-surface-variant">{t("relEdit.linePath")}</span>
              <button
                className="flex items-center justify-center gap-1.5 rounded px-3 py-2 text-[12px] font-mono text-on-surface-variant border border-outline-variant hover:bg-surface-variant transition-colors cursor-pointer"
                data-testid="rel-reset-bend"
                onClick={() => updateRelationshipMidOffset(rel.id, null)}
              >
                <span className="material-symbols-outlined text-[16px]">restart_alt</span> {t("relEdit.clearBend")}
              </button>
              <p className="text-[10px] text-outline italic m-0">{t("relEdit.bendHint")}</p>
            </div>
          </>
        )}
        <div className="w-full h-px bg-outline-variant/50" />
        <button
          className="flex items-center justify-center gap-1.5 rounded px-3 py-2 text-[12px] font-mono text-error border border-error/40 hover:bg-error-container/30 transition-colors cursor-pointer"
          data-testid="rel-delete"
          onClick={() => {
            void confirmDeleteRelationship(rel.id);
          }}
        >
          <span className="material-symbols-outlined text-[16px]">delete</span> {t("delete.relationship.title")}
        </button>
      </div>
    </EditorModal>
  );
}
