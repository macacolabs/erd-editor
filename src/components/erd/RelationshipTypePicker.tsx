"use client";
// Relationship type picker modal, type icon and labels.
import { useT, type TFn } from "./i18n";
import type { RelationshipSides, RelationshipType } from "./types";

export const RELATIONSHIP_TYPES: RelationshipType[] = [
  "ONE_TO_MANY_IDENTIFYING",
  "ONE_TO_MANY_IDENTIFYING_SOLID",
  "ONE_TO_MANY_NON_IDENTIFYING",
  "ONE_TO_MANY_OPTIONAL",
  "ONE_TO_ONE_IDENTIFYING",
  "ONE_TO_ONE_IDENTIFYING_SOLID",
  "ONE_TO_ONE_NON_IDENTIFYING",
  "ONE_TO_ONE_OPTIONAL",
];

const HIDDEN_IN_PICKER: RelationshipType[] = ["ONE_TO_ONE_IDENTIFYING_SOLID", "ONE_TO_ONE_OPTIONAL"];

/** Short description of a relationship's sides (e.g. "1:M · 식별 · …"). */
export function relationshipSideLabel(s: RelationshipSides, t: TFn) {
  return t("rel.sideLabel", {
    card: s.childCardinality === "many" ? "1:M" : "1:1",
    kind: t(s.identifying ? "rel.identifying" : "rel.nonIdentifying"),
    parent: t(s.parentOptional ? "rel.dashed" : "rel.solid"),
    child: t(s.childOptional ? "rel.dashed" : "rel.solid"),
  });
}

export function relationshipTypeDescription(type: RelationshipType, t: TFn) {
  return t(`relTypeDesc.${type}`);
}

export function RelationshipTypePicker({
  onSelect,
  onCancel,
  title,
  current,
}: {
  onSelect: (type: RelationshipType) => void;
  onCancel: () => void;
  title?: string;
  current?: RelationshipType;
}) {
  const t = useT();
  const heading = title ?? t("relType.modalTitle");
  const types = RELATIONSHIP_TYPES.filter((x) => !HIDDEN_IN_PICKER.includes(x));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onCancel}>
      <div
        className="rounded-xl shadow-2xl overflow-hidden min-w-72 max-w-[66vw] bg-surface-container border border-outline-variant"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-outline-variant flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px] text-primary">mediation</span>
          <h3 className="text-sm font-semibold text-on-surface m-0">{heading}</h3>
        </div>
        <div className="p-2">
          {types.map((type) => (
            <button
              key={type}
              className={`w-full text-left px-4 py-2.5 text-sm text-on-surface hover:bg-surface-variant rounded-lg transition-colors cursor-pointer group ${current === type ? `bg-surface-variant border border-primary/40` : ``}`}
              onClick={() => onSelect(type)}
            >
              <div className="font-mono text-xs font-bold group-hover:text-primary transition-colors flex items-center gap-2">
                <span>{t(`relType.${type}`)}</span>
                {current === type && (
                  <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[9px] uppercase tracking-wider font-sans">
                    {t("relType.current")}
                  </span>
                )}
                <RelationshipTypeIcon type={type} className="ml-auto shrink-0" />
              </div>
              <div className="text-[11px] text-on-surface-variant mt-0.5">{relationshipTypeDescription(type, t)}</div>
            </button>
          ))}
        </div>
        <div className="px-4 pb-3">
          <button
            className="w-full text-xs text-on-surface-variant hover:text-on-surface py-1.5 cursor-pointer transition-colors"
            onClick={onCancel}
          >
            {t("common.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Small line preview of a relationship type. */
export function RelationshipTypeIcon({ type, className }: { type: RelationshipType; className?: string }) {
  const stroke = "#a8a7b8";
  const w = 1.5;
  const mid = 67 / 2;
  const solid = type === "ONE_TO_MANY_IDENTIFYING_SOLID" || type === "ONE_TO_ONE_IDENTIFYING_SOLID";
  const optional = type === "ONE_TO_MANY_OPTIONAL" || type === "ONE_TO_ONE_OPTIONAL";
  const many = type.startsWith("ONE_TO_MANY");
  const identifying =
    type === "ONE_TO_MANY_IDENTIFYING" ||
    type === "ONE_TO_MANY_IDENTIFYING_SOLID" ||
    type === "ONE_TO_ONE_IDENTIFYING" ||
    type === "ONE_TO_ONE_IDENTIFYING_SOLID";
  return (
    <svg width={68} height={22} viewBox="0 0 68 22" className={className} aria-hidden="true">
      {solid ? (
        <line x1={2} y1={11} x2={65} y2={11} stroke={stroke} strokeWidth={w} />
      ) : optional ? (
        <line x1={2} y1={11} x2={65} y2={11} stroke={stroke} strokeWidth={w} strokeDasharray="3 3" />
      ) : (
        <>
          <line x1={2} y1={11} x2={mid} y2={11} stroke={stroke} strokeWidth={w} strokeDasharray="5 3" />
          <line x1={mid} y1={11} x2={65} y2={11} stroke={stroke} strokeWidth={w} />
        </>
      )}
      {many ? (
        <>
          <line x1={53} y1={11} x2={65} y2={6} stroke={stroke} strokeWidth={w} />
          <line x1={53} y1={11} x2={65} y2={11} stroke={stroke} strokeWidth={w} />
          <line x1={53} y1={11} x2={65} y2={16} stroke={stroke} strokeWidth={w} />
        </>
      ) : null}
      {identifying && (
        <line x1={many ? 47 : 59} y1={6} x2={many ? 47 : 59} y2={16} stroke={stroke} strokeWidth={w} />
      )}
    </svg>
  );
}
