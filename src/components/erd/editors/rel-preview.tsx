"use client";
// Relationship editor helpers: summary text, segmented control,
// line preview SVG.
import type { TFn } from "../i18n";
import { useT } from "../i18n";
import type { RelationshipSides } from "../types";

export function relationshipSummary(s: RelationshipSides, t: TFn): string {
  return t("rel.sideLabel", {
    card: s.childCardinality === "many" ? "1:N" : "1:1",
    kind: t(s.identifying ? "rel.identifying" : "rel.nonIdentifying"),
    parent: t(s.parentOptional ? "rel.dashed" : "rel.solid"),
    child: t(s.childOptional ? "rel.dashed" : "rel.solid"),
  });
}

export interface SegmentOption<V extends string> {
  value: V;
  label: string;
  testid: string;
}

export function Segmented<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: SegmentOption<V>[];
  onChange: (v: V) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="font-mono text-[11px] text-on-surface-variant uppercase tracking-wider">{label}</label>
      <div className="flex items-center gap-1 bg-input-bg border border-outline-variant rounded p-1">
        {options.map((o) => (
          <button
            key={o.value}
            data-testid={o.testid}
            aria-pressed={value === o.value}
            className={`flex-1 px-2 py-1.5 rounded text-[11px] font-mono transition-colors cursor-pointer ${value === o.value ? "bg-primary text-on-primary" : "text-on-surface-variant hover:bg-surface-variant"}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function RelPreview({ sides }: { sides: RelationshipSides }) {
  const t = useT();
  const stroke = "#c7c4d7";
  const w = 1.5;
  const parentSolid = !sides.parentOptional;
  const childSolid = !sides.childOptional;
  return (
    <svg width={200} height={26} viewBox="0 0 200 26" role="img" aria-label={t("relEdit.previewAlt")}>
      <line x1={6} y1={13} x2={100} y2={13} stroke={stroke} strokeWidth={w} strokeDasharray={parentSolid ? undefined : "4 3"} />
      <line x1={100} y1={13} x2={178} y2={13} stroke={stroke} strokeWidth={w} strokeDasharray={childSolid ? undefined : "4 3"} />
      {sides.childCardinality === "many" ? (
        <>
          <line x1={178} y1={13} x2={194} y2={7} stroke={stroke} strokeWidth={w} />
          <line x1={178} y1={13} x2={194} y2={13} stroke={stroke} strokeWidth={w} />
          <line x1={178} y1={13} x2={194} y2={19} stroke={stroke} strokeWidth={w} />
        </>
      ) : (
        <line x1={178} y1={13} x2={194} y2={13} stroke={stroke} strokeWidth={w} />
      )}
      {sides.identifying && <line x1={172} y1={7} x2={172} y2={19} stroke={stroke} strokeWidth={w} />}
    </svg>
  );
}
