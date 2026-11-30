"use client";
// Notice shown when someone else overwrites a value this user set a moment ago, with a way to put it back.
import { useEffect } from "react";
import { useCollabStore } from "../collab";
import { useErdStore } from "../store";
import { useT } from "../i18n";

const AUTO_HIDE_MS = 20_000;

const show = (v: unknown) => {
  if (v === undefined || v === null || v === "") return "∅";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
};

export function ConflictToast() {
  const t = useT();
  const conflict = useCollabStore((s) => s.conflict);
  const keepMine = useCollabStore((s) => s.keepMine);
  const dismiss = useCollabStore((s) => s.dismissConflict);
  const entities = useErdStore((s) => s.entities);
  const memos = useErdStore((s) => s.memos);
  const readOnly = useErdStore((s) => s.readOnly);

  useEffect(() => {
    if (!conflict) return;
    const id = window.setTimeout(dismiss, AUTO_HIDE_MS);
    return () => window.clearTimeout(id);
  }, [conflict, dismiss]);

  if (!conflict) return null;
  const { change } = conflict;
  const [a, b, c] = change.target;
  const entity = entities.find((e) => e.id === a);
  const subtype = entity?.subtypeGroups?.flatMap((g) => g.subtypes).find((s) => s.id === b);
  let where = "?";
  if (change.op === "updateMemo") where = t("conflict.memo");
  else if (change.op === "updateColumn") where = `${entity?.name ?? "?"}.${entity?.columns.find((x) => x.id === b)?.name ?? "?"}`;
  else if (change.op === "updateSubtypeColumn") where = `${entity?.name ?? "?"}.${subtype?.name ?? "?"}.${subtype?.columns.find((x) => x.id === c)?.name ?? "?"}`;
  else if (change.op === "updateSubtype") where = `${entity?.name ?? "?"}.${subtype?.name ?? "?"}`;
  else where = entity?.name ?? (memos.some((m) => m.id === a) ? t("conflict.memo") : "?");

  const labelKey = `conflict.field.${change.field}`;
  const fieldLabel = t(labelKey) === labelKey ? change.field : t(labelKey);

  return (
    <div
      role="alert"
      data-testid="conflict-toast"
      className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 max-w-[560px] w-[calc(100%-24px)] rounded-lg border border-outline-variant bg-surface-container shadow-xl px-3 py-2 flex items-start gap-2 text-[12px] text-on-surface"
    >
      <span className="material-symbols-outlined text-[18px]" style={{ color: "var(--erd-warning)" }}>
        group
      </span>
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <span>
          {t("conflict.message", { name: conflict.by || t("conflict.someone"), where, field: fieldLabel })}
          {conflict.count > 1 && ` ${t("conflict.more", { n: conflict.count - 1 })}`}
        </span>
        <span className="font-mono text-[11px] text-on-surface-variant truncate">
          {t("conflict.values", { mine: show(conflict.mine), theirs: show(change.value) })}
        </span>
      </div>
      {!readOnly && (
        <button className="shrink-0 h-6 px-2 rounded text-[12px] text-primary hover:bg-selection cursor-pointer" onClick={keepMine} data-testid="conflict-keep-mine">
          {t("conflict.keepMine")}
        </button>
      )}
      <button className="shrink-0 h-6 w-6 rounded flex items-center justify-center text-on-surface-variant hover:bg-surface-variant cursor-pointer" onClick={dismiss} aria-label={t("common.close")}>
        <span className="material-symbols-outlined text-[16px]">close</span>
      </button>
    </div>
  );
}
